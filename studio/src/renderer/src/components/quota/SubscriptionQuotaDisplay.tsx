import type { ProviderId } from '@aidevlib/agent-chat-engine'
import {
  CORE_PROVIDER_IDS,
  type ProviderSubscriptionQuota,
  type SubscriptionQuotaWindow
} from '@shared/ipc-contract'
import { cn } from '@/lib/cn'

export function isSubscribedQuotaVisible(
  quota: ProviderSubscriptionQuota | undefined
): quota is ProviderSubscriptionQuota {
  if (!quota || quota.eligibility !== 'subscription') return false
  return (quota.status === 'ok' && quota.windows.length > 0) || quota.status === 'error'
}

export function formatQuotaResetCountdown(
  resetsAt: number | null,
  now = Date.now()
): string | null {
  if (resetsAt === null || !Number.isFinite(resetsAt)) return null
  const remainingMs = resetsAt - now
  if (remainingMs <= 60_000) {
    return '即将重置'
  }
  const totalMinutes = Math.ceil(remainingMs / 60_000)
  if (totalMinutes < 60) {
    return `${totalMinutes}m 后重置`
  }
  const totalHours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (totalHours < 24) {
    return minutes > 0 ? `${totalHours}h ${minutes}m 后重置` : `${totalHours}h 后重置`
  }
  const days = Math.floor(totalHours / 24)
  const hours = totalHours % 24
  return hours > 0 ? `${days}d ${hours}h 后重置` : `${days}d 后重置`
}

const PLAN_LABELS: Readonly<Record<string, string>> = {
  pro: 'Pro',
  plus: 'Plus',
  team: 'Team',
  enterprise: 'Enterprise',
  max: 'Max',
  max_5x: 'Max 5x',
  max_20x: 'Max 20x',
  ultra: 'Ultra',
  go: 'Go'
}

export function formatQuotaPlanLabel(planType: string | null): string | null {
  if (!planType) return null
  const trimmed = planType.trim()
  if (!trimmed) return null
  const key = trimmed.toLowerCase()
  if (PLAN_LABELS[key]) return PLAN_LABELS[key]
  if (/^max_\d+x$/i.test(trimmed)) {
    return `Max ${trimmed.slice(4).toLowerCase()}`
  }
  return trimmed.slice(0, 1).toUpperCase() + trimmed.slice(1)
}

export function quotaToneClass(usedPercent: number): { bar: string; text: string } {
  if (usedPercent >= 90) {
    return {
      bar: 'bg-rose-500 dark:bg-rose-400',
      text: 'text-rose-600 dark:text-rose-400'
    }
  }
  if (usedPercent >= 70) {
    return {
      bar: 'bg-amber-500 dark:bg-amber-400',
      text: 'text-amber-600 dark:text-amber-400'
    }
  }
  return {
    bar: 'bg-emerald-500 dark:bg-emerald-400',
    text: 'text-emerald-600 dark:text-emerald-400'
  }
}

export function sortSubscribedQuotas(
  quotas: Partial<Record<ProviderId, ProviderSubscriptionQuota>>,
  activeProviderId?: ProviderId | null
): ProviderSubscriptionQuota[] {
  const result: ProviderSubscriptionQuota[] = []
  const seen = new Set<ProviderId>()

  if (activeProviderId && quotas[activeProviderId]) {
    seen.add(activeProviderId)
    result.push(quotas[activeProviderId])
  }

  for (const id of CORE_PROVIDER_IDS) {
    if (seen.has(id)) continue
    const item = quotas[id]
    if (item) {
      seen.add(id)
      result.push(item)
    }
  }

  return result
}

export interface QuotaWindowsListProps {
  windows: readonly SubscriptionQuotaWindow[]
  compact?: boolean
  now?: number
}

export function QuotaWindowsList({
  windows,
  compact = false,
  now
}: QuotaWindowsListProps): React.JSX.Element {
  return (
    <div className={cn('flex flex-col', compact ? 'gap-1.5' : 'gap-2')}>
      {windows.map((win) => {
        const usedPercent = Math.min(100, Math.max(0, Math.round(win.usedPercent)))
        const remainingPercent = Math.max(0, 100 - usedPercent)
        const tone = quotaToneClass(usedPercent)
        const resetLabel = formatQuotaResetCountdown(win.resetsAt, now)

        return (
          <div
            key={win.id}
            title={`已用 ${usedPercent}% · 剩余 ${remainingPercent}%`}
            className="flex flex-col gap-1"
          >
            <div className="flex items-baseline justify-between gap-2 text-[11.5px] tabular-nums">
              <span className="truncate text-[var(--text-secondary)]">{win.label}</span>
              <div className="flex shrink-0 items-baseline gap-2">
                {resetLabel && (
                  <span className="text-[10.5px] text-[var(--text-tertiary)]">{resetLabel}</span>
                )}
                <span className={cn('font-mono text-[11px] font-medium', tone.text)}>
                  剩 {remainingPercent}%
                </span>
              </div>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-pill)]">
              <div
                className={cn('h-full rounded-full transition-[width] duration-300', tone.bar)}
                style={{ width: usedPercent > 0 ? `${Math.max(2, usedPercent)}%` : '0%' }}
              />
            </div>
          </div>
        )
      })}
    </div>
  )
}
