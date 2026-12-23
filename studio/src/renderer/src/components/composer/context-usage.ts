import type { ModelOption, ProviderId, TurnItemRecord, TurnRecord } from '@aidevlib/agent-chat-engine'

export type ContextUsageTier = 'normal' | 'warn' | 'danger'

export interface ContextUsageSummary {
  usedTokens: number
  windowTokens: number | null
  percent: number | null
  tier: ContextUsageTier
  hasActiveContext: boolean
  inputTokens: number
  cachedInputTokens: number
  cumulativeOutputTokens: number
}

export function formatCompactTokens(tokens: number): string {
  const safe = Math.max(0, Math.round(tokens))
  if (safe >= 1_000_000) {
    const val = safe / 1_000_000
    return `${val >= 10 ? val.toFixed(1) : val.toFixed(2).replace(/\.?0+$/, '')}M`
  }
  if (safe >= 1_000) {
    const val = safe / 1_000
    return `${val >= 100 ? Math.round(val) : val.toFixed(1).replace(/\.0$/, '')}K`
  }
  return String(safe)
}

export function parseContextWindowFromModelId(modelId: string | null): number | null {
  if (!modelId || typeof modelId !== 'string') return null
  const bracketMatch = /\[(\d+(?:\.\d+)?)\s*([km])\]/i.exec(modelId)
  if (bracketMatch) {
    const num = Number.parseFloat(bracketMatch[1]!)
    const unit = bracketMatch[2]!.toLowerCase()
    if (Number.isFinite(num) && num > 0) {
      return Math.round(num * (unit === 'm' ? 1_000_000 : 1_000))
    }
  }
  const delimiterMatch = /(?:^|[\s(/_-])(\d+(?:\.\d+)?)\s*m(?:\)|$|[\s/_-])/i.exec(modelId)
  if (delimiterMatch) {
    const num = Number.parseFloat(delimiterMatch[1]!)
    const tokens = Math.round(num * 1_000_000)
    if (Number.isFinite(tokens) && tokens >= 100_000) {
      return tokens
    }
  }
  return null
}

export function resolveFallbackContextWindow(
  provider: ProviderId,
  modelId: string | null,
  models: readonly ModelOption[]
): number | null {
  const explicitFromId = parseContextWindowFromModelId(modelId)
  const matched =
    (modelId ? models.find((m) => m.id === modelId) : undefined) ?? models[0]
  if (matched?.contextWindow && matched.contextWindow > 0) {
    return explicitFromId && explicitFromId > matched.contextWindow
      ? explicitFromId
      : matched.contextWindow
  }

  if (explicitFromId) return explicitFromId

  const lower = (modelId ?? '').toLowerCase()
  if (lower.includes('gemini')) return 1_000_000
  if (lower.includes('claude') || lower.includes('sonnet') || lower.includes('opus') || lower.includes('haiku')) {
    return 200_000
  }
  if (lower.includes('gpt-5') || lower.includes('codex')) return 272_000
  if (lower.includes('kimi')) return 128_000

  switch (provider) {
    case 'antigravity':
      return 1_000_000
    case 'claude':
    case 'cursor':
    case 'opencode':
      return 200_000
    case 'codex':
      return 272_000
    case 'kimi':
      return 128_000
    default:
      return null
  }
}

function normalizeModelKey(id: string | null | undefined): string {
  return (id ?? '').trim().toLowerCase() || 'default'
}

export function computeActiveContextUsage(
  turns: readonly TurnRecord[],
  provider: ProviderId,
  modelId: string | null,
  models: readonly ModelOption[]
): ContextUsageSummary {
  let dividerIndex = -1
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]!
    if (turn.role === 'system' && turn.userText === 'context_cleared') {
      dividerIndex = i
      break
    }
  }

  const activeSlice = turns.slice(dividerIndex + 1)
  const hasActiveContext = activeSlice.some(
    (t) => t.role === 'user' || t.role === 'assistant'
  )

  let cumulativeOutputTokens = 0
  let latestUsageTurn: TurnRecord | null = null
  let latestKnownWindow: number | null = null
  let latestKnownWindowModelKey: string | null = null

  for (const turn of activeSlice) {
    if (turn.role !== 'assistant' || !turn.usage) continue
    if (typeof turn.usage.outputTokens === 'number' && turn.usage.outputTokens > 0) {
      cumulativeOutputTokens += turn.usage.outputTokens
    }
    if (
      typeof turn.usage.contextWindow === 'number' &&
      Number.isFinite(turn.usage.contextWindow) &&
      turn.usage.contextWindow > 0
    ) {
      latestKnownWindow = turn.usage.contextWindow
      latestKnownWindowModelKey = normalizeModelKey(turn.modelId ?? modelId)
    }
    const hasTokenData =
      typeof turn.usage.contextTokens === 'number' ||
      typeof turn.usage.inputTokens === 'number' ||
      typeof turn.usage.cachedInputTokens === 'number' ||
      typeof turn.usage.cacheCreationInputTokens === 'number'
    if (hasTokenData) {
      latestUsageTurn = turn
    }
  }

  const usage = latestUsageTurn?.usage ?? null
  const inputTokens = usage?.inputTokens ?? 0
  const cachedInputTokens = usage?.cachedInputTokens ?? 0
  const cacheCreationTokens = usage?.cacheCreationInputTokens ?? 0
  const usedTokens =
    usage?.contextTokens ??
    (usage ? inputTokens + cachedInputTokens + cacheCreationTokens : 0)

  const directLiveWindow =
    usage?.contextWindow && usage.contextWindow > 0 ? usage.contextWindow : null
  const currentModelKey = normalizeModelKey(latestUsageTurn?.modelId ?? modelId)
  const inheritedTurnWindow =
    latestKnownWindow !== null && latestKnownWindowModelKey === currentModelKey
      ? latestKnownWindow
      : null
  const liveWindow = directLiveWindow ?? inheritedTurnWindow
  const fallbackWindow = resolveFallbackContextWindow(provider, modelId, models)
  let windowTokens =
    provider === 'claude' &&
    liveWindow === 200_000 &&
    fallbackWindow !== null &&
    fallbackWindow > 200_000
      ? fallbackWindow
      : (liveWindow ?? fallbackWindow)

  if (
    provider === 'claude' &&
    usedTokens > 200_000 &&
    (windowTokens === null || windowTokens < usedTokens)
  ) {
    windowTokens =
      usedTokens <= 1_000_000
        ? 1_000_000
        : Math.ceil(usedTokens / 1_000_000) * 1_000_000
  }

  const percent =
    windowTokens && windowTokens > 0
      ? Math.min(100, Math.max(0, Math.round((usedTokens / windowTokens) * 100)))
      : null

  let tier: ContextUsageTier = 'normal'
  if (percent !== null) {
    if (percent >= 80) {
      tier = 'danger'
    } else if (percent >= 60) {
      tier = 'warn'
    }
  }

  return {
    usedTokens,
    windowTokens,
    percent,
    tier,
    hasActiveContext,
    inputTokens,
    cachedInputTokens,
    cumulativeOutputTokens
  }
}

export type ContextSegmentKey = 'reasoning' | 'tool_results' | 'prose' | 'attachments' | 'system'

export interface ContextBreakdownSegment {
  key: ContextSegmentKey
  label: string
  tokens: number
  percent: number
  colorClass: string
}

export interface TurnSpeedMetrics {
  outputTokens: number
  effectiveDurationMs: number
  outputTokensPerSec: number | null
  modelDurationMs: number | null
  toolDurationMs: number | null
  avgTtftMs: number | null
  isExact: boolean
}

export function formatTelemetrySeconds(ms: number): string {
  const safe = Math.max(0, ms)
  if (safe < 60_000) {
    return `${Math.max(0.1, safe / 1000).toFixed(1)} 秒`
  }
  const totalSec = Math.round(safe / 1000)
  const min = Math.floor(totalSec / 60)
  const remSec = totalSec % 60
  return remSec > 0 ? `${min} 分 ${remSec} 秒` : `${min} 分`
}

export function computeTurnSpeedMetrics(turn: TurnRecord): TurnSpeedMetrics {
  const usage = turn.usage
  const outputTokens = Math.max(0, usage?.outputTokens ?? 0)
  const generationDurationMs =
    typeof usage?.generationDurationMs === 'number' && usage.generationDurationMs >= 100
      ? usage.generationDurationMs
      : null
  const modelDurationMs =
    typeof usage?.modelDurationMs === 'number' && usage.modelDurationMs >= 100
      ? usage.modelDurationMs
      : null
  const toolDurationMs =
    typeof usage?.toolDurationMs === 'number' && usage.toolDurationMs > 0
      ? usage.toolDurationMs
      : null
  const legacyDurationMs =
    typeof turn.durationMs === 'number' && turn.durationMs >= 500 ? turn.durationMs : null

  const effectiveDurationMs = generationDurationMs ?? modelDurationMs ?? legacyDurationMs ?? 0
  const isExact = generationDurationMs !== null || modelDurationMs !== null
  const outputTokensPerSec =
    outputTokens > 0 && effectiveDurationMs >= 100
      ? Math.round(outputTokens / (effectiveDurationMs / 1000))
      : null

  const avgTtftMs =
    typeof usage?.ttftSumMs === 'number' &&
    usage.ttftSumMs > 0 &&
    typeof usage?.ttftCount === 'number' &&
    usage.ttftCount > 0
      ? Math.round(usage.ttftSumMs / usage.ttftCount)
      : null

  return {
    outputTokens,
    effectiveDurationMs,
    outputTokensPerSec,
    modelDurationMs: modelDurationMs ?? (typeof turn.durationMs === 'number' && turn.durationMs > 0 ? turn.durationMs : null),
    toolDurationMs,
    avgTtftMs,
    isExact
  }
}

export interface SessionTelemetrySummary {
  rounds: number
  toolSteps: number
  totalDurationMs: number
  totalModelDurationMs: number
  totalToolDurationMs: number
  avgTtftMs: number | null
  avgOutputTokensPerSec: number | null
  latestOutputTokensPerSec: number | null
  latestTurnMetrics: TurnSpeedMetrics | null
  totalInputTokens: number
  totalCachedReadTokens: number
  totalCacheCreationTokens: number
  totalOutputTokens: number
  cacheHitPercent: number | null
  segments: ContextBreakdownSegment[]
  remainingTokens: number | null
  remainingPercent: number | null
}

export type TelemetryTurn = TurnRecord & {
  itemIds?: readonly string[]
}

function estimateTextTokens(text: string | null | undefined): number {
  if (!text) return 0
  return Math.ceil(text.length / 3)
}

function estimateToolItemTokens(item: TurnItemRecord): number {
  let chars = item.text ? item.text.length : 0
  if (item.meta && typeof item.meta === 'object') {
    const meta = item.meta as Record<string, unknown>
    for (const key of ['output', 'inputSummary', 'command', 'title']) {
      const val = meta[key]
      if (typeof val === 'string') chars += val.length
    }
  }
  return Math.max(24, Math.ceil(chars / 3))
}

const SEGMENT_META: Readonly<
  Record<ContextSegmentKey, { label: string; colorClass: string }>
> = {
  reasoning: { label: '推理过程', colorClass: 'bg-violet-500' },
  tool_results: { label: '工具结果', colorClass: 'bg-cyan-600 dark:bg-cyan-400' },
  prose: { label: '对话正文', colorClass: 'bg-blue-500' },
  attachments: { label: '文件与图片', colorClass: 'bg-emerald-500' },
  system: { label: '系统与协议', colorClass: 'bg-amber-600/85 dark:bg-amber-400/85' }
}

/**
 * Computes cumulative session/token telemetry across the thread and normalizes an estimated
 * per-category breakdown of active context tokens against the CLI-reported `contextUsage.usedTokens`.
 */
export function computeSessionTelemetry(args: {
  turns: readonly TelemetryTurn[]
  getItem: (itemId: string) => TurnItemRecord | undefined
  contextUsage: ContextUsageSummary
}): SessionTelemetrySummary {
  const { turns, getItem, contextUsage } = args

  let rounds = 0
  let toolSteps = 0
  let totalDurationMs = 0
  let totalModelDurationMs = 0
  let totalToolDurationMs = 0
  let ttftSumMs = 0
  let ttftCount = 0
  let speedOutputTokens = 0
  let speedDurationMs = 0
  let latestTurnMetrics: TurnSpeedMetrics | null = null
  let latestOutputTokensPerSec: number | null = null
  let totalInputTokens = 0
  let totalCachedReadTokens = 0
  let totalCacheCreationTokens = 0
  let totalOutputTokens = 0

  let dividerIndex = -1
  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i]!
    if (turn.role === 'system' && turn.userText === 'context_cleared') {
      dividerIndex = i
      continue
    }
    if (turn.role === 'user') {
      rounds += 1
      continue
    }
    if (turn.role !== 'assistant') continue

    if (typeof turn.durationMs === 'number' && turn.durationMs > 0) {
      totalDurationMs += turn.durationMs
    }
    const turnMetrics = computeTurnSpeedMetrics(turn)
    if (turnMetrics.modelDurationMs !== null && turnMetrics.modelDurationMs > 0) {
      totalModelDurationMs += turnMetrics.modelDurationMs
    }
    if (turnMetrics.toolDurationMs !== null && turnMetrics.toolDurationMs > 0) {
      totalToolDurationMs += turnMetrics.toolDurationMs
    }
    if (turn.usage) {
      totalInputTokens += Math.max(0, turn.usage.inputTokens ?? 0)
      totalCachedReadTokens += Math.max(0, turn.usage.cachedInputTokens ?? 0)
      totalCacheCreationTokens += Math.max(0, turn.usage.cacheCreationInputTokens ?? 0)
      totalOutputTokens += Math.max(0, turn.usage.outputTokens ?? 0)
      if (
        typeof turn.usage.ttftSumMs === 'number' &&
        turn.usage.ttftSumMs > 0 &&
        typeof turn.usage.ttftCount === 'number' &&
        turn.usage.ttftCount > 0
      ) {
        ttftSumMs += turn.usage.ttftSumMs
        ttftCount += turn.usage.ttftCount
      }
    }
    if (turnMetrics.outputTokens > 0 && turnMetrics.effectiveDurationMs >= 100) {
      speedOutputTokens += turnMetrics.outputTokens
      speedDurationMs += turnMetrics.effectiveDurationMs
      if (turnMetrics.outputTokensPerSec !== null) {
        latestOutputTokensPerSec = turnMetrics.outputTokensPerSec
      }
    }
    if (turn.status !== 'streaming' || turnMetrics.outputTokens > 0) {
      latestTurnMetrics = turnMetrics
    }
    for (const itemId of turn.itemIds ?? []) {
      const item = getItem(itemId)
      if (item?.kind === 'tool_call') toolSteps += 1
    }
  }

  // Active slice (after latest context_cleared divider) for live context breakdown
  const activeSlice = turns.slice(dividerIndex + 1)
  let rawReasoning = 0
  let rawToolResults = 0
  let rawProse = 0
  let rawAttachments = 0

  for (const turn of activeSlice) {
    if (turn.role === 'user') {
      rawProse += estimateTextTokens(turn.promptText ?? turn.userText)
      for (const att of turn.attachments ?? []) {
        if (att.kind === 'image') {
          rawAttachments += 1000
        } else {
          rawAttachments += Math.max(200, Math.ceil((att.path?.length ?? att.name?.length ?? 24) * 10))
        }
      }
      continue
    }
    if (turn.role !== 'assistant') continue
    for (const itemId of turn.itemIds ?? []) {
      const item = getItem(itemId)
      if (!item) continue
      if (item.kind === 'thinking') {
        rawReasoning += estimateTextTokens(item.text)
      } else if (item.kind === 'tool_call') {
        rawToolResults += estimateToolItemTokens(item)
      } else if (item.kind === 'text') {
        rawProse += estimateTextTokens(item.text)
      }
    }
  }

  const used = Math.max(0, Math.round(contextUsage.usedTokens))
  const windowTokens = contextUsage.windowTokens
  const rawContentSum = rawReasoning + rawToolResults + rawProse + rawAttachments

  let tokReasoning = 0
  let tokTools = 0
  let tokProse = 0
  let tokAttachments = 0
  let tokSystem = 0

  if (used > 0) {
    if (rawContentSum === 0) {
      tokSystem = used
    } else if (rawContentSum <= used) {
      tokReasoning = rawReasoning
      tokTools = rawToolResults
      tokProse = rawProse
      tokAttachments = rawAttachments
      tokSystem = used - rawContentSum
    } else {
      tokSystem = Math.min(Math.round(used * 0.05), 2_000)
      const budget = Math.max(0, used - tokSystem)
      const scale = budget / rawContentSum
      tokReasoning = Math.round(rawReasoning * scale)
      tokTools = Math.round(rawToolResults * scale)
      tokProse = Math.round(rawProse * scale)
      tokAttachments = Math.max(0, budget - tokReasoning - tokTools - tokProse)
    }
  }

  const denom = windowTokens && windowTokens > 0 ? windowTokens : Math.max(1, used)
  const rawTokensByKey: Record<ContextSegmentKey, number> = {
    reasoning: tokReasoning,
    tool_results: tokTools,
    prose: tokProse,
    attachments: tokAttachments,
    system: tokSystem
  }
  const segments: ContextBreakdownSegment[] = (
    ['reasoning', 'tool_results', 'prose', 'attachments', 'system'] as const
  )
    .map((key) => {
      const tokens = rawTokensByKey[key]
      const percent = used > 0 ? Number(((tokens / denom) * 100).toFixed(1)) : 0
      return {
        key,
        label: SEGMENT_META[key].label,
        tokens,
        percent,
        colorClass: SEGMENT_META[key].colorClass
      }
    })
    .filter((s) => s.tokens > 0)

  const remainingTokens =
    windowTokens && windowTokens > 0 ? Math.max(0, windowTokens - used) : null
  const remainingPercent =
    windowTokens && windowTokens > 0 && remainingTokens !== null
      ? Number(((remainingTokens / windowTokens) * 100).toFixed(1))
      : null

  const totalCacheDenom = totalInputTokens + totalCachedReadTokens
  const cacheHitPercent =
    totalCacheDenom > 0 && totalCachedReadTokens > 0
      ? Math.min(99, Math.round((totalCachedReadTokens / totalCacheDenom) * 100))
      : null

  const avgOutputTokensPerSec =
    speedDurationMs >= 100 && speedOutputTokens > 0
      ? Math.round(speedOutputTokens / (speedDurationMs / 1000))
      : null
  const avgTtftMs = ttftCount > 0 && ttftSumMs > 0 ? Math.round(ttftSumMs / ttftCount) : null

  return {
    rounds,
    toolSteps,
    totalDurationMs,
    totalModelDurationMs,
    totalToolDurationMs,
    avgTtftMs,
    avgOutputTokensPerSec,
    latestOutputTokensPerSec,
    latestTurnMetrics,
    totalInputTokens,
    totalCachedReadTokens,
    totalCacheCreationTokens,
    totalOutputTokens,
    cacheHitPercent,
    segments,
    remainingTokens,
    remainingPercent
  }
}
