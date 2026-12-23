import { describe, expect, it } from 'vitest'
import type { ModelOption, TurnItemRecord, TurnRecord } from '@aidevlib/agent-chat-engine'
import {
  computeActiveContextUsage,
  computeSessionTelemetry,
  computeTurnSpeedMetrics,
  formatCompactTokens,
  formatTelemetrySeconds,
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

  it('computes accurate DeepSeek-class speed, TTFT, model/tool durations, and per-turn latest speed without zero-output dilution', () => {
    expect(formatTelemetrySeconds(400)).toBe('0.4 秒')
    expect(formatTelemetrySeconds(26_100)).toBe('26.1 秒')
    expect(formatTelemetrySeconds(72_000)).toBe('1 分 12 秒')

    const turns: TelemetryTurn[] = [
      makeTurn({ id: 'u1', seq: 1, role: 'user', userText: 'first' }),
      makeTurn({
        id: 'a1',
        seq: 2,
        role: 'assistant',
        durationMs: 12_000,
        usage: {
          inputTokens: 1_000,
          outputTokens: 600,
          generationDurationMs: 5_000,
          modelDurationMs: 6_000,
          toolDurationMs: 6_000,
          ttftSumMs: 1_000,
          ttftCount: 2
        }
      }),
      makeTurn({ id: 'u2', seq: 3, role: 'user', userText: 'errored turn' }),
      makeTurn({
        id: 'a2',
        seq: 4,
        role: 'assistant',
        status: 'error',
        durationMs: 15_000,
        usage: null
      }),
      makeTurn({ id: 'u3', seq: 5, role: 'user', userText: '13-step deepseek turn' }),
      makeTurn({
        id: 'a3',
        seq: 6,
        role: 'assistant',
        durationMs: 60_200,
        usage: {
          inputTokens: 3_000,
          cachedInputTokens: 27_000,
          outputTokens: 7_030,
          generationDurationMs: 20_800,
          modelDurationMs: 26_100,
          toolDurationMs: 34_100,
          ttftSumMs: 5_200,
          ttftCount: 13
        }
      })
    ]

    const a3Metrics = computeTurnSpeedMetrics(turns[5]!)
    expect(a3Metrics.outputTokensPerSec).toBe(338)
    expect(a3Metrics.avgTtftMs).toBe(400)
    expect(a3Metrics.modelDurationMs).toBe(26_100)
    expect(a3Metrics.toolDurationMs).toBe(34_100)
    expect(a3Metrics.isExact).toBe(true)

    const contextUsage = computeActiveContextUsage(turns, 'claude', 'sonnet', MODELS)
    const tel = computeSessionTelemetry({
      turns,
      getItem: () => undefined,
      contextUsage
    })

    // Latest turn speed is 338 tok/s, while avg across a1 + a3 ignores errored zero-output a2:
    // (600 + 7030) / ((5000 + 20800) / 1000) = 7630 / 25.8 = 296 tok/s
    expect(tel.latestOutputTokensPerSec).toBe(338)
    expect(tel.avgOutputTokensPerSec).toBe(296)
    expect(tel.avgTtftMs).toBe(413) // (1000 + 5200) / (2 + 13) = 413.3
    // a2 errored with no modelDurationMs falls back to turn.durationMs (15000): 6000 + 15000 + 26100 = 47100
    expect(tel.totalModelDurationMs).toBe(47_100)
    expect(tel.totalToolDurationMs).toBe(40_100)
  })

  it('inherits prior 1M contextWindow during streaming for the same model, ignores cross-model carryover, and applies >200K floor', () => {
    const bareModels: ModelOption[] = [
      { id: 'opus', label: 'Claude Opus 5.6', provider: 'claude', efforts: [], contextWindow: 200_000 },
      { id: 'haiku', label: 'Claude Haiku', provider: 'claude', efforts: [], contextWindow: 200_000 }
    ]

    const streamingSameModelTurns: TelemetryTurn[] = [
      { ...makeTurn({ id: 'u1', seq: 1, role: 'user', userText: 'first' }), modelId: 'opus' },
      {
        ...makeTurn({
          id: 'a1',
          seq: 2,
          role: 'assistant',
          usage: { inputTokens: 10, cachedInputTokens: 120_000, contextTokens: 120_010, contextWindow: 1_000_000 }
        }),
        modelId: 'opus'
      },
      { ...makeTurn({ id: 'u2', seq: 3, role: 'user', userText: 'second' }), modelId: 'opus' },
      {
        ...makeTurn({
          id: 'a2',
          seq: 4,
          role: 'assistant',
          status: 'streaming',
          usage: { inputTokens: 12, cachedInputTokens: 149_988, contextTokens: 150_000 }
        }),
        modelId: 'opus'
      }
    ]
    const inherited = computeActiveContextUsage(streamingSameModelTurns, 'claude', 'opus', bareModels)
    expect(inherited.windowTokens).toBe(1_000_000)
    expect(inherited.percent).toBe(15)
    expect(inherited.tier).toBe('normal')
    const tel = computeSessionTelemetry({ turns: streamingSameModelTurns, getItem: () => undefined, contextUsage: inherited })
    expect(tel.remainingTokens).toBe(850_000)

    // Cross-model switch (opus 1M -> haiku streaming without contextWindow) must NOT inherit 1M.
    const switchedModelTurns: TelemetryTurn[] = [
      { ...makeTurn({ id: 'u1', seq: 1, role: 'user', userText: 'first' }), modelId: 'opus' },
      {
        ...makeTurn({
          id: 'a1',
          seq: 2,
          role: 'assistant',
          usage: { inputTokens: 10, cachedInputTokens: 120_000, contextTokens: 120_010, contextWindow: 1_000_000 }
        }),
        modelId: 'opus'
      },
      { ...makeTurn({ id: 'u2', seq: 3, role: 'user', userText: 'switch' }), modelId: 'haiku' },
      {
        ...makeTurn({
          id: 'a2',
          seq: 4,
          role: 'assistant',
          status: 'streaming',
          usage: { inputTokens: 10, cachedInputTokens: 60_000, contextTokens: 60_010 }
        }),
        modelId: 'haiku'
      }
    ]
    const switched = computeActiveContextUsage(switchedModelTurns, 'claude', 'haiku', bareModels)
    expect(switched.windowTokens).toBe(200_000)
    expect(switched.percent).toBe(30)

    // Single Claude turn exceeding 200K with stale 200K contextWindow upgrades to 1M floor.
    const overflowTurns: TelemetryTurn[] = [
      { ...makeTurn({ id: 'u1', seq: 1, role: 'user', userText: 'big' }), modelId: 'opus' },
      {
        ...makeTurn({
          id: 'a1',
          seq: 2,
          role: 'assistant',
          usage: { inputTokens: 10, cachedInputTokens: 286_990, contextTokens: 287_000, contextWindow: 200_000 }
        }),
        modelId: 'opus'
      }
    ]
    const floored = computeActiveContextUsage(overflowTurns, 'claude', 'opus', bareModels)
    expect(floored.windowTokens).toBe(1_000_000)
    expect(floored.percent).toBe(29)
    expect(floored.tier).toBe('normal')
    const flooredTel = computeSessionTelemetry({ turns: overflowTurns, getItem: () => undefined, contextUsage: floored })
    expect(flooredTel.remainingTokens).toBe(713_000)
  })
})
