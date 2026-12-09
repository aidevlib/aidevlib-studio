import { describe, expect, it } from 'vitest'
import type { ModelOption, TurnRecord } from '@aidevlib/agent-chat-engine'
import {
  computeActiveContextUsage,
  formatCompactTokens,
  resolveFallbackContextWindow
} from '../context-usage'

function makeTurn(overrides: Partial<TurnRecord>): TurnRecord {
  return {
    id: overrides.id ?? 't1',
    threadId: 'thread-1',
    seq: overrides.seq ?? 1,
    role: overrides.role ?? 'assistant',
    provider: 'claude',
    modelId: 'sonnet',
    effort: 'high',
    status: 'completed',
    userText: overrides.userText ?? null,
    attachments: [],
    durationMs: 1000,
    usage: overrides.usage ?? null,
    createdAt: 1000,
    completedAt: 2000
  }
}

const MODELS: ModelOption[] = [
  {
    id: 'sonnet',
    label: 'Claude Sonnet',
    provider: 'claude',
    efforts: [],
    contextWindow: 200_000
  }
]

describe('context-usage', () => {
  it('formats compact token strings cleanly', () => {
    expect(formatCompactTokens(0)).toBe('0')
    expect(formatCompactTokens(840)).toBe('840')
    expect(formatCompactTokens(12_400)).toBe('12.4K')
    expect(formatCompactTokens(128_000)).toBe('128K')
    expect(formatCompactTokens(1_000_000)).toBe('1M')
  })

  it('resets active context usage right after a context_cleared system divider', () => {
    const turns: TurnRecord[] = [
      makeTurn({ id: 'u1', seq: 1, role: 'user', userText: 'first question' }),
      makeTurn({
        id: 'a1',
        seq: 2,
        role: 'assistant',
        usage: {
          inputTokens: 10_000,
          cachedInputTokens: 155_000,
          outputTokens: 1200,
          contextTokens: 165_000,
          contextWindow: 200_000
        }
      }),
      makeTurn({ id: 'sys1', seq: 3, role: 'system', userText: 'context_cleared' })
    ]

    const clearedSummary = computeActiveContextUsage(turns, 'claude', 'sonnet', MODELS)
    expect(clearedSummary.usedTokens).toBe(0)
    expect(clearedSummary.percent).toBe(0)
    expect(clearedSummary.tier).toBe('normal')
    expect(clearedSummary.hasActiveContext).toBe(false)
    expect(clearedSummary.cumulativeOutputTokens).toBe(0)

    const afterNewTurn = computeActiveContextUsage(
      [
        ...turns,
        makeTurn({ id: 'u2', seq: 4, role: 'user', userText: 'fresh question' }),
        makeTurn({
          id: 'a2',
          seq: 5,
          role: 'assistant',
          usage: {
            inputTokens: 5_000,
            cachedInputTokens: 125_000,
            outputTokens: 600,
            contextTokens: 130_000
          }
        })
      ],
      'claude',
      'sonnet',
      MODELS
    )

    expect(afterNewTurn.usedTokens).toBe(130_000)
    expect(afterNewTurn.windowTokens).toBe(200_000)
    expect(afterNewTurn.percent).toBe(65)
    expect(afterNewTurn.tier).toBe('warn')
    expect(afterNewTurn.hasActiveContext).toBe(true)
    expect(afterNewTurn.cumulativeOutputTokens).toBe(600)
  })

  it('prefers live protocol contextWindow over static model fallback and marks >=80% as danger', () => {
    const turns: TurnRecord[] = [
      makeTurn({ id: 'u1', seq: 1, role: 'user', userText: 'hi' }),
      makeTurn({
        id: 'a1',
        seq: 2,
        role: 'assistant',
        usage: {
          inputTokens: 85_000,
          contextTokens: 85_000,
          contextWindow: 100_000
        }
      })
    ]

    const summary = computeActiveContextUsage(turns, 'claude', 'sonnet', MODELS)
    expect(summary.windowTokens).toBe(100_000)
    expect(summary.percent).toBe(85)
    expect(summary.tier).toBe('danger')
  })

  it('recognizes 1M Claude models from id or model list and upgrades stale 200K historical turns when 1M is configured', () => {
    expect(resolveFallbackContextWindow('claude', 'claude-fable-5-2[1M]', [])).toBe(1_000_000)
    expect(resolveFallbackContextWindow('claude', 'claude-sonnet-5-5[1m]', [])).toBe(1_000_000)

    const oneMillionModels: ModelOption[] = [
      {
        id: 'sonnet',
        label: 'Claude Sonnet 5.5',
        provider: 'claude',
        efforts: [],
        contextWindow: 1_000_000
      }
    ]
    const historicalTurns: TurnRecord[] = [
      makeTurn({ id: 'u1', seq: 1, role: 'user', userText: 'hi' }),
      makeTurn({
        id: 'a1',
        seq: 2,
        role: 'assistant',
        usage: {
          inputTokens: 100_000,
          contextTokens: 100_000,
          contextWindow: 200_000
        }
      })
    ]

    const upgraded = computeActiveContextUsage(historicalTurns, 'claude', 'sonnet', oneMillionModels)
    expect(upgraded.windowTokens).toBe(1_000_000)
    expect(upgraded.percent).toBe(10)
    expect(upgraded.tier).toBe('normal')
  })
})
