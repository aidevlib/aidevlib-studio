import { describe, expect, it, vi } from 'vitest'
import type {
  EngineStreamEvent,
  ProviderId,
  ProviderProbeInfo,
  ThreadRecord
} from '@aidevlib/agent-chat-engine'
import {
  buildCursorSessionCookie,
  didAntigravityRunModelTurn,
  extractOpenCodeGoKeyFromAuthJson,
  isClaudeNonSubscriptionConfig,
  isCodexSubscriptionAuth,
  parseAntigravityUsageStdout,
  parseClaudeCredentialsJson,
  parseClaudeUsagePayload,
  parseCodexBackendUsagePayload,
  parseCodexRpcRateLimitsPayload,
  parseCursorJwt,
  parseCursorUsageSummary,
  parseKimiUsageResponse,
  parseOpenCodeGoUsagePayload,
  resolveAntigravityUsageArgs,
  resolveKimiRuntimeAuth
} from '../services/subscription-quota/parsers'
import {
  SubscriptionQuotaService,
  type SubscriptionQuotaEnginePort
} from '../services/subscription-quota/subscription-quota-service'
import type { ProviderSubscriptionQuota } from '../../shared/ipc-contract'

describe('Subscription Quota Parsers & Gates', () => {
  describe('Antigravity', () => {
    it('gates CLI version to avoid spending quota on legacy /usage builds', () => {
      expect(resolveAntigravityUsageArgs(null)).toBeNull()
      expect(resolveAntigravityUsageArgs('1.1.10')).toBeNull()
      expect(resolveAntigravityUsageArgs('1.2.11')).toEqual([
        '-p',
        '/usage',
        '--output-format',
        'json',
        '--print-timeout',
        '20s'
      ])
      expect(resolveAntigravityUsageArgs('agy 1.5.22')).toEqual([
        'usage',
        '--output-format',
        'json'
      ])
    })

    it('parses multi-group usage envelope, skips disabled buckets, and ignores 1970-01-01 resets', () => {
      const stdout = [
        'debug info line',
        JSON.stringify({
          status: 'SUCCESS',
          command: {
            name: 'usage',
            data: {
              plan_type: 'pro',
              groups: [
                {
                  name: 'Gemini',
                  buckets: [
                    {
                      id: 'gemini-weekly',
                      name: 'Weekly remaining',
                      window: 'weekly',
                      remaining_fraction: 0.72,
                      reset_time: '2026-12-20T00:00:00Z'
                    },
                    {
                      id: 'gemini-disabled',
                      name: 'Disabled pool',
                      window: '5h',
                      remaining_fraction: 0,
                      disabled: true
                    }
                  ]
                },
                {
                  name: 'Third-Party',
                  buckets: [
                    {
                      id: '3p-5h',
                      name: '5h remaining',
                      window: '5h',
                      remaining_fraction: 0.4,
                      reset_time: '1970-01-01T00:00:00Z'
                    },
                    {
                      id: '3p-weekly',
                      name: 'Weekly remaining',
                      window: 'weekly',
                      remaining_fraction: 0.9,
                      reset_time: '2026-12-21T12:00:00Z'
                    }
                  ]
                }
              ]
            }
          }
        })
      ].join('\n')

      const parsed = parseAntigravityUsageStdout(stdout)
      expect(parsed).not.toBeNull()
      expect(parsed?.planType).toBe('pro')
      expect(parsed?.windows).toEqual([
        {
          id: 'gemini-weekly',
          label: 'Gemini',
          usedPercent: 28,
          windowMinutes: 10080,
          resetsAt: Date.parse('2026-12-20T00:00:00Z')
        },
        {
          id: '3p-5h',
          label: 'Third-Party · 5h',
          usedPercent: 60,
          windowMinutes: 300,
          resetsAt: null
        },
        {
          id: '3p-weekly',
          label: 'Third-Party · Weekly',
          usedPercent: 10,
          windowMinutes: 10080,
          resetsAt: Date.parse('2026-12-21T12:00:00Z')
        }
      ])
    })

    it('detects accidental billed model turns in stdout', () => {
      expect(didAntigravityRunModelTurn('{"num_turns":1}')).toBe(true)
      expect(didAntigravityRunModelTurn('{"denied_actions":["bash"]}')).toBe(true)
      expect(didAntigravityRunModelTurn('{"conversation_id":"conv_123"}')).toBe(true)
      expect(didAntigravityRunModelTurn('{"status":"SUCCESS","num_turns":0}')).toBe(false)
    })
  })

  describe('Claude', () => {
    it('detects API-key and cloud billing configs while respecting rejected API keys', () => {
      expect(isClaudeNonSubscriptionConfig({ env: {} })).toBe(false)
      expect(isClaudeNonSubscriptionConfig({ env: { ANTHROPIC_API_KEY: 'sk-ant-12345678901234567890' } })).toBe(
        true
      )
      expect(
        isClaudeNonSubscriptionConfig({
          env: { ANTHROPIC_API_KEY: 'sk-ant-12345678901234567890' },
          globalConfigJson: {
            customApiKeyResponses: { rejected: ['12345678901234567890'] }
          }
        })
      ).toBe(false)
      expect(isClaudeNonSubscriptionConfig({ env: { CLAUDE_CODE_USE_BEDROCK: 'true' } })).toBe(true)
      expect(
        isClaudeNonSubscriptionConfig({
          env: {},
          settingsJson: { apiKeyHelper: '/usr/local/bin/get-key' }
        })
      ).toBe(true)
    })

    it('parses Claude credentials and OAuth usage windows', () => {
      const creds = parseClaudeCredentialsJson(
        JSON.stringify({
          claudeAiOauth: {
            accessToken: 'tok-abc',
            refreshToken: 'ref-xyz',
            subscriptionType: 'max',
            rateLimitTier: 'default_claude_max_20x'
          }
        })
      )
      expect(creds).toEqual({
        accessToken: 'tok-abc',
        planType: 'max_20x',
        hasRefreshToken: true
      })

      const windows = parseClaudeUsagePayload({
        five_hour: { utilization: 34.6, resets_at: '2026-12-18T16:00:00Z' },
        seven_day: { used_percentage: 81.2, resets_at: 1797724800 }
      })
      expect(windows).toEqual([
        {
          id: 'session',
          label: '5h 会话',
          usedPercent: 35,
          windowMinutes: 300,
          resetsAt: Date.parse('2026-12-18T16:00:00Z')
        },
        {
          id: 'weekly',
          label: '7d 每周',
          usedPercent: 81,
          windowMinutes: 10080,
          resetsAt: 1797724800 * 1000
        }
      ])
    })
  })

  describe('Codex', () => {
    it('distinguishes ChatGPT OAuth subscriptions from API-key auth', () => {
      expect(isCodexSubscriptionAuth({ auth_mode: 'chatgpt', tokens: { access_token: 't' } })).toBe(
        true
      )
      expect(isCodexSubscriptionAuth({ auth_mode: 'chatgptAuthTokens' })).toBe(true)
      expect(isCodexSubscriptionAuth({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-123' })).toBe(false)
      expect(isCodexSubscriptionAuth({ OPENAI_API_KEY: 'sk-123' })).toBe(false)
      expect(isCodexSubscriptionAuth({ bedrock_api_key: 'bk' })).toBe(false)
    })

    it('parses both backend HTTP and app-server RPC rate limits', () => {
      const httpParsed = parseCodexBackendUsagePayload({
        plan_type: 'plus',
        rate_limit: {
          primary_window: {
            used_percent: 22,
            limit_window_seconds: 18000,
            reset_at: 1797600000
          },
          secondary_window: {
            used_percent: 58,
            limit_window_seconds: 604800,
            reset_at: 1798100000
          }
        }
      })
      expect(httpParsed).toEqual({
        planType: 'plus',
        windows: [
          {
            id: 'session',
            label: '5h 会话',
            usedPercent: 22,
            windowMinutes: 300,
            resetsAt: 1797600000 * 1000
          },
          {
            id: 'weekly',
            label: '7d 每周',
            usedPercent: 58,
            windowMinutes: 10080,
            resetsAt: 1798100000 * 1000
          }
        ]
      })

      const rpcParsed = parseCodexRpcRateLimitsPayload({
        rateLimits: {
          planType: 'pro',
          primary: { usedPercent: 14, windowDurationMins: 300, resetsAt: 1797600000 },
          secondary: { usedPercent: 41, windowDurationMins: 10080, resetsAt: 1798100000 }
        }
      })
      expect(rpcParsed.planType).toBe('pro')
      expect(rpcParsed.windows).toHaveLength(2)
      expect(rpcParsed.windows[0]?.usedPercent).toBe(14)
      expect(rpcParsed.windows[1]?.usedPercent).toBe(41)
    })
  })

  describe('Cursor', () => {
    it('parses JWT session cookies and excludes free tier without paid pools', () => {
      const payload = Buffer.from(
        JSON.stringify({ sub: 'auth0|user_abc', exp: 1800000000 })
      ).toString('base64url')
      const jwt = `header.${payload}.sig`
      const parsedToken = parseCursorJwt(jwt)
      expect(parsedToken).toEqual({
        raw: jwt,
        subject: 'auth0|user_abc',
        expiresAtMs: 1800000000 * 1000
      })
      expect(buildCursorSessionCookie(parsedToken!)).toBe(
        `WorkosCursorSessionToken=auth0%7Cuser_abc%3A%3A${jwt}`
      )

      expect(
        parseCursorUsageSummary({
          membershipType: 'free',
          individualUsage: { plan: { enabled: false } }
        })
      ).toEqual({ eligibility: 'unsupported', windows: [], planType: 'free' })

      const proSummary = parseCursorUsageSummary({
        membershipType: 'pro',
        billingCycleStart: '2026-12-01T00:00:00Z',
        billingCycleEnd: '2026-12-31T00:00:00Z',
        individualUsage: {
          plan: { enabled: false },
          overall: { enabled: true, autoPercentUsed: 18.4, apiPercentUsed: 64.2 }
        }
      })
      expect(proSummary.eligibility).toBe('subscription')
      expect(proSummary.planType).toBe('pro')
      expect(proSummary.windows).toHaveLength(2)
      expect(proSummary.windows[0]).toMatchObject({
        id: 'cursor_models',
        label: 'Auto / Cursor 模型',
        usedPercent: 18
      })
      expect(proSummary.windows[1]).toMatchObject({
        id: 'other_models',
        label: 'API 模型',
        usedPercent: 64
      })
    })
  })

  describe('Kimi', () => {
    it('resolves default and custom TOML credential names and maps rolling/weekly/monthly pools', () => {
      expect(resolveKimiRuntimeAuth('', {})).toEqual({
        tokenName: 'kimi-code',
        usageUrl: 'https://api.kimi.com/coding/v1/usages'
      })

      const customToml = [
        '[providers."managed:kimi-code"]',
        'base_url = "https://custom.kimi.example/v1/"',
        '[providers."managed:kimi-code".oauth]',
        'oauth_host = "https://auth.custom.example/"'
      ].join('\n')
      const customAuth = resolveKimiRuntimeAuth(customToml, {})
      expect(customAuth.tokenName.startsWith('kimi-code-env-')).toBe(true)
      expect(customAuth.usageUrl).toBe('https://custom.kimi.example/v1/usages')

      const windows = parseKimiUsageResponse({
        limits: [
          {
            window: { duration: 5, timeUnit: 'HOUR' },
            detail: { limit: 100, remaining: 75, resetTime: '2026-12-18T17:00:00Z' }
          }
        ],
        usage: { limit: 1000, used: 320, resetAt: '2026-12-25T00:00:00Z' },
        usages: {
          limit_month_total: { used_ratio: 0.45, reset_time: '2027-01-01T00:00:00Z' }
        }
      })
      expect(windows).toHaveLength(3)
      expect(windows[0]).toMatchObject({ id: 'session', label: '5h 会话', usedPercent: 25 })
      expect(windows[1]).toMatchObject({ id: 'weekly', label: '7d 每周', usedPercent: 32 })
      expect(windows[2]).toMatchObject({ id: 'monthly', label: '30d 月度', usedPercent: 45 })
    })
  })

  describe('OpenCode Go', () => {
    it('ignores third-party BYOK keys and parses only opencode-go meters', () => {
      expect(
        extractOpenCodeGoKeyFromAuthJson(
          JSON.stringify({ openai: { type: 'api', key: 'sk-openai' } })
        )
      ).toBeNull()
      expect(
        extractOpenCodeGoKeyFromAuthJson(
          JSON.stringify({ 'opencode-go': { type: 'api', key: 'ocgo-secret' } })
        )
      ).toBe('ocgo-secret')

      const windows = parseOpenCodeGoUsagePayload({
        usage: {
          rolling: { percent: 12, resetsAt: '2026-12-18T15:00:00Z' },
          weekly: { percent: 44, resetsAt: '2026-12-22T00:00:00Z' },
          monthly: { percent: 67, resetsAt: '2027-01-01T00:00:00Z' }
        }
      })
      expect(windows).toHaveLength(3)
      expect(windows[0]?.usedPercent).toBe(12)
      expect(windows[1]?.usedPercent).toBe(44)
      expect(windows[2]?.usedPercent).toBe(67)
    })
  })
})

describe('SubscriptionQuotaService', () => {
  const makeProbe = (id: ProviderId, installed: boolean): ProviderProbeInfo => ({
    id,
    name: id,
    command: id,
    installed,
    executablePath: installed ? `/usr/local/bin/${id}` : null,
    version: installed ? '2.0.0' : null,
    installHint: '',
    supportsImages: true,
    probedAt: 1000
  })

  it('skips uninstalled providers, caches results within TTL, dedupes concurrent calls, and refreshes on turn.completed', async () => {
    let currentTime = 10_000
    const listeners = new Set<(event: EngineStreamEvent) => void>()
    const threads = new Map<string, ThreadRecord>([
      [
        'thr-claude',
        {
          id: 'thr-claude',
          projectId: null,
          title: 'Claude chat',
          titleSource: 'user',
          provider: 'claude',
          modelId: null,
          effort: null,
          permissionMode: 'auto',
          nativeSessionId: null,
          pinned: false,
          archived: false,
          workItemId: null,
          threadKind: 'chat',
          createdAt: 1000,
          updatedAt: 1000
        }
      ],
      [
        'thr-codex',
        {
          id: 'thr-codex',
          projectId: null,
          title: 'Codex API chat',
          titleSource: 'user',
          provider: 'codex',
          modelId: null,
          effort: null,
          permissionMode: 'auto',
          nativeSessionId: null,
          pinned: false,
          archived: false,
          workItemId: null,
          threadKind: 'chat',
          createdAt: 1000,
          updatedAt: 1000
        }
      ]
    ])

    const engine: SubscriptionQuotaEnginePort = {
      probeProviders: async () => [
        makeProbe('antigravity', false),
        makeProbe('claude', true),
        makeProbe('codex', true),
        makeProbe('cursor', false),
        makeProbe('opencode', false),
        makeProbe('kimi', false)
      ],
      onEvent: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      getThread: (id) => threads.get(id) ?? null
    }

    let claudeResolve!: (q: ProviderSubscriptionQuota) => void
    const claudeFetcher = vi.fn(
      () =>
        new Promise<ProviderSubscriptionQuota>((resolve) => {
          claudeResolve = resolve
        })
    )
    const codexFetcher = vi.fn(
      async (): Promise<ProviderSubscriptionQuota> => ({
        providerId: 'codex',
        eligibility: 'api_key',
        status: 'unavailable',
        planType: null,
        windows: [],
        updatedAt: currentTime,
        error: null
      })
    )
    const antigravityFetcher = vi.fn()
    const updates: number[] = []

    const service = new SubscriptionQuotaService({
      engine,
      cacheTtlMs: 120_000,
      now: () => currentTime,
      onUpdate: (snap) => updates.push(snap.fetchedAt),
      fetchers: {
        antigravity: antigravityFetcher,
        claude: claudeFetcher,
        codex: codexFetcher
      }
    })

    // Single-flight concurrency: two simultaneous calls share one claudeFetcher call
    const p1 = service.getQuotas()
    const p2 = service.getQuotas()
    await Promise.resolve()
    await Promise.resolve()
    expect(claudeFetcher).toHaveBeenCalledTimes(1)
    expect(codexFetcher).toHaveBeenCalledTimes(1)
    expect(antigravityFetcher).not.toHaveBeenCalled()

    claudeResolve({
      providerId: 'claude',
      eligibility: 'subscription',
      status: 'ok',
      planType: 'pro',
      windows: [{ id: 'session', label: '5h 会话', usedPercent: 25, windowMinutes: 300, resetsAt: null }],
      updatedAt: currentTime,
      error: null
    })

    const [snap1, snap2] = await Promise.all([p1, p2])
    expect(snap1.providers.antigravity.eligibility).toBe('not_installed')
    expect(snap1.providers.codex.eligibility).toBe('api_key')
    expect(snap1.providers.claude.eligibility).toBe('subscription')
    expect(snap2.providers.claude.windows[0]?.usedPercent).toBe(25)
    expect(updates.length).toBeGreaterThanOrEqual(1)

    // Within TTL cache: no extra fetch
    currentTime += 30_000
    await service.getQuotas()
    expect(claudeFetcher).toHaveBeenCalledTimes(1)
    expect(codexFetcher).toHaveBeenCalledTimes(1)

    // Post-turn refresh: triggers only for subscribed provider ('claude'), NOT api_key ('codex')
    vi.useFakeTimers()
    try {
      const nextClaudeResult: ProviderSubscriptionQuota = {
        providerId: 'claude',
        eligibility: 'subscription',
        status: 'ok',
        planType: 'pro',
        windows: [
          { id: 'session', label: '5h 会话', usedPercent: 30, windowMinutes: 300, resetsAt: null }
        ],
        updatedAt: currentTime,
        error: null
      }
      claudeFetcher.mockImplementationOnce(async () => nextClaudeResult)

      for (const listener of listeners) {
        listener({
          type: 'turn.completed',
          threadId: 'thr-codex',
          turnId: 't1',
          status: 'completed',
          durationMs: 1000,
          usage: null
        })
        listener({
          type: 'turn.completed',
          threadId: 'thr-claude',
          turnId: 't2',
          status: 'completed',
          durationMs: 1000,
          usage: null
        })
      }

      await vi.advanceTimersByTimeAsync(2_100)
      expect(codexFetcher).toHaveBeenCalledTimes(1)
      expect(claudeFetcher).toHaveBeenCalledTimes(2)
      expect(service.getSnapshot().providers.claude.windows[0]?.usedPercent).toBe(30)
    } finally {
      vi.useRealTimers()
      service.dispose()
    }
  })
})
