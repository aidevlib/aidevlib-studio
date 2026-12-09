import type { ModelOption, ProviderId, TurnRecord } from '@aidevlib/agent-chat-engine'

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

  for (const turn of activeSlice) {
    if (turn.role !== 'assistant' || !turn.usage) continue
    if (typeof turn.usage.outputTokens === 'number' && turn.usage.outputTokens > 0) {
      cumulativeOutputTokens += turn.usage.outputTokens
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

  const liveWindow =
    usage?.contextWindow && usage.contextWindow > 0 ? usage.contextWindow : null
  const fallbackWindow = resolveFallbackContextWindow(provider, modelId, models)
  const windowTokens =
    provider === 'claude' &&
    liveWindow === 200_000 &&
    fallbackWindow !== null &&
    fallbackWindow > 200_000
      ? fallbackWindow
      : (liveWindow ?? fallbackWindow)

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
