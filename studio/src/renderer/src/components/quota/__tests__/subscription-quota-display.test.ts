import { describe, expect, it } from 'vitest'
import type { ProviderSubscriptionQuota } from '@shared/ipc-contract'
import {
  formatQuotaPlanLabel,
  formatQuotaResetCountdown,
  isSubscribedQuotaVisible,
  quotaToneClass,
  sortSubscribedQuotas
} from '../SubscriptionQuotaDisplay'

function makeQuota(
  providerId: ProviderSubscriptionQuota['providerId'],
  partial: Partial<ProviderSubscriptionQuota> = {}
): ProviderSubscriptionQuota {
  return {
    providerId,
    eligibility: 'subscription',
    status: 'ok',
    planType: 'pro',
    windows: [
      {
        id: 'session',
        label: '5h 会话',
        usedPercent: 25,
        windowMinutes: 300,
        resetsAt: null
      }
    ],
    updatedAt: 1000,
    error: null,
    ...partial
  }
}

describe('SubscriptionQuotaDisplay helpers', () => {
  it('shows quotas strictly for active subscriptions with windows or error state', () => {
    expect(isSubscribedQuotaVisible(undefined)).toBe(false)
    expect(isSubscribedQuotaVisible(makeQuota('claude'))).toBe(true)
    expect(
      isSubscribedQuotaVisible(
        makeQuota('claude', { status: 'error', windows: [], error: 'Token expired' })
      )
    ).toBe(true)
    expect(isSubscribedQuotaVisible(makeQuota('claude', { status: 'ok', windows: [] }))).toBe(false)
    expect(isSubscribedQuotaVisible(makeQuota('codex', { eligibility: 'api_key' }))).toBe(false)
    expect(isSubscribedQuotaVisible(makeQuota('cursor', { eligibility: 'unauthenticated' }))).toBe(
      false
    )
    expect(isSubscribedQuotaVisible(makeQuota('opencode', { eligibility: 'unsupported' }))).toBe(
      false
    )
    expect(isSubscribedQuotaVisible(makeQuota('kimi', { eligibility: 'not_installed' }))).toBe(
      false
    )
  })

  it('formats reset countdowns accurately across minute, hour, and day ranges', () => {
    const now = 1_000_000_000
    expect(formatQuotaResetCountdown(null, now)).toBeNull()
    expect(formatQuotaResetCountdown(now + 30_000, now)).toBe('即将重置')
    expect(formatQuotaResetCountdown(now + 45 * 60_000, now)).toBe('45m 后重置')
    expect(formatQuotaResetCountdown(now + (3 * 60 + 20) * 60_000, now)).toBe('3h 20m 后重置')
    expect(formatQuotaResetCountdown(now + 4 * 60 * 60_000, now)).toBe('4h 后重置')
    expect(formatQuotaResetCountdown(now + (2 * 24 + 5) * 60 * 60_000, now)).toBe('2d 5h 后重置')
  })

  it('formats plan labels and tone classes', () => {
    expect(formatQuotaPlanLabel(null)).toBeNull()
    expect(formatQuotaPlanLabel('max_20x')).toBe('Max 20x')
    expect(formatQuotaPlanLabel('plus')).toBe('Plus')
    expect(formatQuotaPlanLabel('go')).toBe('Go')
    expect(formatQuotaPlanLabel('team_seat')).toBe('Team_seat')

    expect(quotaToneClass(30).text).toContain('emerald')
    expect(quotaToneClass(75).text).toContain('amber')
    expect(quotaToneClass(92).text).toContain('rose')
  })

  it('promotes the active provider first and follows canonical order for the rest', () => {
    const map = {
      antigravity: makeQuota('antigravity'),
      claude: makeQuota('claude'),
      codex: makeQuota('codex'),
      kimi: makeQuota('kimi')
    }
    const sorted = sortSubscribedQuotas(map, 'codex')
    expect(sorted.map((q) => q.providerId)).toEqual(['codex', 'antigravity', 'claude', 'kimi'])
  })
})
