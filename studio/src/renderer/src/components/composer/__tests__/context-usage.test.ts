import { describe, expect, it } from 'vitest'
import type { ModelOption, TurnItemRecord, TurnRecord } from '@aidevlib/agent-chat-engine'
import {
  computeActiveContextUsage,
  computeSessionTelemetry,
  formatCompactTokens,
  resolveFallbackContextWindow,
  type TelemetryTurn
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
    attachments: overrides.attachments ?? [],
    durationMs: overrides.durationMs ?? 1000,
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

  it('computes cumulative session telemetry and normalizes active context breakdown segments', () => {
    const items = new Map<string, TurnItemRecord>([
      [
        'i-think',
        {
          id: 'i-think',
          turnId: 'a2',
          seq: 1,
          kind: 'thinking',
          status: 'completed',
          text: 't'.repeat(3_000),
          meta: null,
          updatedAt: 100
        }
      ],
      [
        'i-tool',
        {
          id: 'i-tool',
          turnId: 'a2',
          seq: 2,
          kind: 'tool_call',
          status: 'completed',
          text: 'read_file',
          meta: { output: 'x'.repeat(6_000) },
          updatedAt: 101
        }
      ],
      [
        'i-text',
        {
          id: 'i-text',
          turnId: 'a2',
          seq: 3,
          kind: 'text',
          status: 'completed',
          text: 'p'.repeat(1_500),
          meta: null,
          updatedAt: 102
        }
      ]
    ])

    const turns: TelemetryTurn[] = [
      makeTurn({
        id: 'u1',
        seq: 1,
        role: 'user',
        userText: 'old round'
      }),
      makeTurn({
        id: 'a1',
        seq: 2,
        role: 'assistant',
        durationMs: 2000,
        usage: { inputTokens: 1_000, cachedInputTokens: 9_000, outputTokens: 500 }
      }),
      makeTurn({ id: 'sys1', seq: 3, role: 'system', userText: 'context_cleared' }),
      {
        ...makeTurn({
          id: 'u2',
          seq: 4,
          role: 'user',
          userText: 'q'.repeat(600)
        }),
        attachments: [
          { id: 'img1', kind: 'image', name: 'shot.png', mimeType: 'image/png', base64: 'abc' }
        ]
      },
      {
        ...makeTurn({
          id: 'a2',
          seq: 5,
          role: 'assistant',
          durationMs: 4000,
          usage: {
            inputTokens: 4_000,
            cachedInputTokens: 16_000,
            cacheCreationInputTokens: 500,
            outputTokens: 700,
            contextTokens: 20_000,
            contextWindow: 200_000
          }
        }),
        itemIds: ['i-think', 'i-tool', 'i-text']
      }
    ]

    const contextUsage = computeActiveContextUsage(turns, 'claude', 'sonnet', MODELS)
    const tel = computeSessionTelemetry({
      turns,
      getItem: (id) => items.get(id),
      contextUsage
    })

    // Cumulative across all turns (even before context_cleared)
    expect(tel.rounds).toBe(2)
    expect(tel.toolSteps).toBe(1)
    expect(tel.totalDurationMs).toBe(6000)
    expect(tel.totalInputTokens).toBe(5_000)
    expect(tel.totalCachedReadTokens).toBe(25_000)
    expect(tel.totalCacheCreationTokens).toBe(500)
    expect(tel.totalOutputTokens).toBe(1_200)
    expect(tel.avgOutputTokensPerSec).toBe(200)
    expect(tel.cacheHitPercent).toBe(83)
    expect(tel.remainingTokens).toBe(180_000)

    // Active breakdown sums strictly to contextUsage.usedTokens (20_000)
    const sumSegTokens = tel.segments.reduce((acc, s) => acc + s.tokens, 0)
    expect(sumSegTokens).toBe(20_000)
    expect(tel.segments.map((s) => s.key)).toEqual([
      'reasoning',
      'tool_results',
      'prose',
      'attachments',
      'system'
    ])

    // Also scales proportionally when raw text exceeds usedTokens
    const tightUsage = { ...contextUsage, usedTokens: 1_000 }
    const scaled = computeSessionTelemetry({
      turns,
      getItem: (id) => items.get(id),
      contextUsage: tightUsage
    })
    expect(scaled.segments.reduce((acc, s) => acc + s.tokens, 0)).toBe(1_000)
  })
})
