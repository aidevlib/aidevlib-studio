import { createHash } from 'node:crypto'
import type { SubscriptionQuotaWindow } from '../../../shared/ipc-contract'
import {
  clampPercent,
  compareSemver,
  extractSemver,
  parseEpochTimestampMs,
  parseUsageNumber
} from './quota-utils'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function isTruthyFlag(value: string | undefined): boolean {
  if (!value) return false
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase())
}

// ============================================================================
// 1. Antigravity (`agy`)
// ============================================================================

const AGY_MIN_USAGE_VERSION = '1.1.11'
const AGY_MIN_SUBCOMMAND_VERSION = '1.5.22'

export function resolveAntigravityUsageArgs(version: string | null): readonly string[] | null {
  const semver = version ? extractSemver(version) : null
  if (!semver || compareSemver(semver, AGY_MIN_USAGE_VERSION) < 0) {
    return null
  }
  if (compareSemver(semver, AGY_MIN_SUBCOMMAND_VERSION) >= 0) {
    return ['usage', '--output-format', 'json']
  }
  return ['-p', '/usage', '--output-format', 'json', '--print-timeout', '20s']
}

function parseJsonLines(stdout: string): Record<string, unknown>[] {
  const objects: Record<string, unknown>[] = []
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) continue
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (isRecord(parsed)) {
        objects.push(parsed)
      }
    } catch {
      // Ignore non-JSON log lines
    }
  }
  return objects
}

export function didAntigravityRunModelTurn(stdout: string): boolean {
  for (const obj of parseJsonLines(stdout)) {
    if (typeof obj.num_turns === 'number' && obj.num_turns > 0) return true
    if (Array.isArray(obj.denied_actions) && obj.denied_actions.length > 0) return true
    if (readNonEmptyString(obj.conversation_id) !== null) return true
  }
  return false
}

export function isAntigravityInteractiveSignInText(text: string): boolean {
  const lower = text.toLowerCase()
  return (
    lower.includes('sign in') ||
    lower.includes('login') ||
    lower.includes('not authenticated') ||
    lower.includes('oauth') ||
    lower.includes('open browser') ||
    lower.includes('please authenticate')
  )
}

export function isAntigravityApiKeyBillingText(text: string): boolean {
  const lower = text.toLowerCase()
  return (
    lower.includes('gemini-api-key') ||
    lower.includes('agent-platform') ||
    lower.includes('api key') ||
    lower.includes('apikey')
  )
}

export function readAntigravityErrorEnvelope(stdout: string): string | null {
  for (const obj of parseJsonLines(stdout)) {
    if (readNonEmptyString(obj.status) === 'ERROR') {
      const err = readNonEmptyString(obj.error)
      if (err) return err
    }
  }
  return null
}

function stripDirectionSuffix(label: string | null): string | null {
  if (!label) return null
  const stripped = label.replace(/\s*(?:remaining|left|used)\s*$/i, '').trim()
  return stripped || null
}

export function parseAntigravityUsageStdout(stdout: string): {
  windows: SubscriptionQuotaWindow[]
  planType: string | null
  emptyQuotaNote?: string | null
} | null {
  for (const obj of parseJsonLines(stdout)) {
    if (readNonEmptyString(obj.status) !== 'SUCCESS') continue
    if (!isRecord(obj.command) || readNonEmptyString(obj.command.name) !== 'usage') continue
    const data = obj.command.data
    if (!isRecord(data) || !Array.isArray(data.groups)) continue

    const windows: SubscriptionQuotaWindow[] = []
    for (const group of data.groups) {
      if (!isRecord(group)) continue
      const groupName = readNonEmptyString(group.name)
      if (!groupName || !Array.isArray(group.buckets)) continue

      const enabledBuckets = group.buckets.filter(
        (b): b is Record<string, unknown> => isRecord(b) && b.disabled !== true
      )
      for (const bucket of enabledBuckets) {
        const id = readNonEmptyString(bucket.id)
        const remaining = parseUsageNumber(bucket.remaining_fraction)
        if (!id || remaining === null) continue

        const rawWindow = readNonEmptyString(bucket.window)
        const windowMinutes = rawWindow === '5h' ? 300 : rawWindow === 'weekly' ? 10080 : 0
        const bucketLabel = stripDirectionSuffix(readNonEmptyString(bucket.name))
        const label =
          enabledBuckets.length > 1 && bucketLabel ? `${groupName} · ${bucketLabel}` : groupName

        windows.push({
          id,
          label,
          usedPercent: clampPercent((1 - remaining) * 100),
          windowMinutes,
          resetsAt: parseEpochTimestampMs(bucket.reset_time)
        })
      }
    }

    if (data.groups.length > 0 && windows.length === 0) {
      const descriptions: string[] = []
      const allDescribedEmptyGroups = data.groups.every((group) => {
        if (!isRecord(group) || !Array.isArray(group.buckets) || group.buckets.length > 0) {
          return false
        }
        const name = readNonEmptyString(group.name)
        const description = readNonEmptyString(group.description)
        if (!name || !description) return false
        if (!descriptions.includes(description)) {
          descriptions.push(description)
        }
        return true
      })
      if (allDescribedEmptyGroups && descriptions.length > 0) {
        return {
          windows: [],
          planType: readNonEmptyString(data.plan_type) ?? readNonEmptyString(data.planType),
          emptyQuotaNote: descriptions.join('；')
        }
      }
      return null
    }

    const planType = readNonEmptyString(data.plan_type) ?? readNonEmptyString(data.planType)
    return { windows, planType }
  }
  return null
}

// ============================================================================
// 2. Claude (`claude`)
// ============================================================================

const CLAUDE_NON_SUBSCRIPTION_ENV_KEYS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BEDROCK_BASE_URL',
  'ANTHROPIC_VERTEX_BASE_URL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY'
] as const

function isApiKeyRejectedInGlobalConfig(
  apiKey: string,
  globalConfigJson: Record<string, unknown> | null | undefined
): boolean {
  if (!globalConfigJson) return false
  const customResponses = globalConfigJson.customApiKeyResponses
  if (!isRecord(customResponses) || !Array.isArray(customResponses.rejected)) {
    return false
  }
  const suffix = apiKey.slice(-20)
  return customResponses.rejected.some((entry) => typeof entry === 'string' && entry === suffix)
}

export function isClaudeNonSubscriptionConfig(input: {
  env: Record<string, string | undefined>
  settingsJson?: Record<string, unknown> | null
  globalConfigJson?: Record<string, unknown> | null
}): boolean {
  if (
    readNonEmptyString(input.settingsJson?.apiKeyHelper) !== null ||
    readNonEmptyString(input.globalConfigJson?.apiKeyHelper) !== null ||
    readNonEmptyString(input.globalConfigJson?.primaryApiKey) !== null
  ) {
    return true
  }

  const merged = new Map<string, string>()
  for (const [k, v] of Object.entries(input.env)) {
    if (typeof v === 'string') {
      merged.set(process.platform === 'win32' ? k.toUpperCase() : k, v)
    }
  }
  if (isRecord(input.settingsJson?.env)) {
    for (const [k, v] of Object.entries(input.settingsJson.env)) {
      if (typeof v === 'string') {
        merged.set(process.platform === 'win32' ? k.toUpperCase() : k, v)
      }
    }
  }

  for (const key of CLAUDE_NON_SUBSCRIPTION_ENV_KEYS) {
    const val = merged.get(key)
    if (!val || !val.trim()) continue
    if (key.startsWith('CLAUDE_CODE_USE_')) {
      if (isTruthyFlag(val)) return true
      continue
    }
    if (key === 'ANTHROPIC_API_KEY') {
      if (!isApiKeyRejectedInGlobalConfig(val.trim(), input.globalConfigJson)) {
        return true
      }
      continue
    }
    return true
  }
  return false
}

export function parseClaudeCredentialsJson(raw: string): {
  accessToken: string | null
  planType: string | null
  hasRefreshToken: boolean
} {
  try {
    const parsed: unknown = JSON.parse(raw.replace(/^\uFEFF/, ''))
    if (!isRecord(parsed) || !isRecord(parsed.claudeAiOauth)) {
      return { accessToken: null, planType: null, hasRefreshToken: false }
    }
    const oauth = parsed.claudeAiOauth
    const accessToken = readNonEmptyString(oauth.accessToken)
    const hasRefreshToken = readNonEmptyString(oauth.refreshToken) !== null
    const sub = readNonEmptyString(oauth.subscriptionType)
    const tier = readNonEmptyString(oauth.rateLimitTier)
    let planType: string | null = sub
    if (sub && sub.toLowerCase() === 'max' && tier) {
      const mult = /(?:^|_)max_(\d+x)$/i.exec(tier)?.[1]
      if (mult) {
        planType = `max_${mult.toLowerCase()}`
      }
    }
    return { accessToken, planType, hasRefreshToken }
  } catch {
    return { accessToken: null, planType: null, hasRefreshToken: false }
  }
}

export function parseClaudeUsagePayload(data: unknown): SubscriptionQuotaWindow[] {
  if (!isRecord(data)) return []
  const windows: SubscriptionQuotaWindow[] = []

  const mapWindow = (
    raw: unknown,
    id: string,
    label: string,
    windowMinutes: number
  ): SubscriptionQuotaWindow | null => {
    if (!isRecord(raw)) return null
    const percent = parseUsageNumber(raw.utilization) ?? parseUsageNumber(raw.used_percentage)
    if (percent === null) return null
    return {
      id,
      label,
      usedPercent: clampPercent(percent),
      windowMinutes,
      resetsAt: parseEpochTimestampMs(raw.resets_at)
    }
  }

  const fiveHour = mapWindow(data.five_hour, 'session', '5h 会话', 300)
  if (fiveHour) windows.push(fiveHour)

  const sevenDay = mapWindow(data.seven_day, 'weekly', '7d 每周', 10080)
  if (sevenDay) windows.push(sevenDay)

  return windows
}

// ============================================================================
// 3. Codex (`codex`)
// ============================================================================

export function isCodexSubscriptionAuth(parsedAuthJson: unknown): boolean {
  if (!isRecord(parsedAuthJson)) return false
  if (parsedAuthJson.auth_mode != null) {
    return (
      parsedAuthJson.auth_mode === 'chatgpt' || parsedAuthJson.auth_mode === 'chatgptAuthTokens'
    )
  }
  if (
    parsedAuthJson.OPENAI_API_KEY != null ||
    parsedAuthJson.personal_access_token != null ||
    parsedAuthJson.bedrock_api_key != null ||
    parsedAuthJson.bedrock_access_keys != null
  ) {
    return false
  }
  return true
}

function classifyCodexWindowLabel(
  windowMinutes: number,
  fallbackKind: 'session' | 'weekly'
): { id: string; label: string } {
  if (windowMinutes > 0 && windowMinutes <= 1440) {
    if (Math.abs(windowMinutes - 300) <= 5) {
      return { id: 'session', label: '5h 会话' }
    }
    const hours = Math.max(1, Math.round(windowMinutes / 60))
    return { id: 'session', label: `${hours}h 窗口` }
  }
  if (windowMinutes >= 40260) {
    return { id: 'monthly', label: '月度额度' }
  }
  if (windowMinutes > 1440) {
    if (Math.abs(windowMinutes - 10080) <= 15) {
      return { id: 'weekly', label: '7d 每周' }
    }
    const days = Math.max(1, Math.round(windowMinutes / 1440))
    return { id: 'weekly', label: `${days}d 窗口` }
  }
  return fallbackKind === 'session'
    ? { id: 'session', label: '5h 会话' }
    : { id: 'weekly', label: '7d 每周' }
}

export function parseCodexBackendUsagePayload(data: unknown): {
  windows: SubscriptionQuotaWindow[]
  planType: string | null
} {
  if (!isRecord(data)) return { windows: [], planType: null }
  const planType = readNonEmptyString(data.plan_type)
  const windows: SubscriptionQuotaWindow[] = []
  const rateLimit = isRecord(data.rate_limit) ? data.rate_limit : null

  const pushBackendWindow = (raw: unknown, fallbackKind: 'session' | 'weekly'): void => {
    if (!isRecord(raw)) return
    const usedPercent = parseUsageNumber(raw.used_percent)
    if (usedPercent === null) return
    const seconds = parseUsageNumber(raw.limit_window_seconds)
    const windowMinutes =
      seconds !== null && seconds > 0
        ? Math.ceil(seconds / 60)
        : fallbackKind === 'session'
          ? 300
          : 10080
    const meta = classifyCodexWindowLabel(windowMinutes, fallbackKind)
    if (windows.some((w) => w.id === meta.id)) return
    windows.push({
      id: meta.id,
      label: meta.label,
      usedPercent: clampPercent(usedPercent),
      windowMinutes,
      resetsAt: parseEpochTimestampMs(raw.reset_at)
    })
  }

  pushBackendWindow(rateLimit?.primary_window, 'session')
  pushBackendWindow(rateLimit?.secondary_window, 'weekly')

  if (windows.length === 0 && isRecord(data.spend_control) && isRecord(data.spend_control.individual_limit)) {
    const ind = data.spend_control.individual_limit
    const remaining = parseUsageNumber(ind.remaining_percent)
    if (remaining !== null) {
      windows.push({
        id: 'monthly',
        label: '月度额度',
        usedPercent: clampPercent(100 - remaining),
        windowMinutes: 43200,
        resetsAt: parseEpochTimestampMs(ind.reset_at)
      })
    }
  }

  return { windows, planType }
}

export function parseCodexRpcRateLimitsPayload(data: unknown): {
  windows: SubscriptionQuotaWindow[]
  planType: string | null
} {
  if (!isRecord(data)) return { windows: [], planType: null }
  const rateLimits = isRecord(data.rateLimits) ? data.rateLimits : data
  const planType = readNonEmptyString(rateLimits.planType)
  const windows: SubscriptionQuotaWindow[] = []

  const pushRpcWindow = (raw: unknown, fallbackKind: 'session' | 'weekly'): void => {
    if (!isRecord(raw)) return
    const usedPercent = parseUsageNumber(raw.usedPercent)
    if (usedPercent === null) return
    const duration = parseUsageNumber(raw.windowDurationMins)
    const windowMinutes =
      duration !== null && duration > 0 ? duration : fallbackKind === 'session' ? 300 : 10080
    const meta = classifyCodexWindowLabel(windowMinutes, fallbackKind)
    if (windows.some((w) => w.id === meta.id)) return
    windows.push({
      id: meta.id,
      label: meta.label,
      usedPercent: clampPercent(usedPercent),
      windowMinutes,
      resetsAt: parseEpochTimestampMs(raw.resetsAt)
    })
  }

  pushRpcWindow(rateLimits.primary, 'session')
  pushRpcWindow(rateLimits.secondary, 'weekly')

  if (windows.length === 0 && isRecord(rateLimits.individualLimit)) {
    const ind = rateLimits.individualLimit
    const remaining = parseUsageNumber(ind.remainingPercent)
    if (remaining !== null) {
      windows.push({
        id: 'monthly',
        label: '月度额度',
        usedPercent: clampPercent(100 - remaining),
        windowMinutes: 43200,
        resetsAt: parseEpochTimestampMs(ind.resetsAt)
      })
    }
  }

  return { windows, planType }
}

// ============================================================================
// 4. Cursor (`cursor`)
// ============================================================================

export interface CursorSessionToken {
  raw: string
  subject: string
  expiresAtMs: number | null
}

export function parseCursorJwt(rawToken: string): CursorSessionToken | null {
  const trimmed = rawToken.trim()
  if (!trimmed) return null
  const parts = trimmed.split('.')
  if (parts.length < 2 || !parts[1]) return null
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
    const payload: unknown = JSON.parse(Buffer.from(padded, 'base64').toString('utf8'))
    if (!isRecord(payload)) return null
    const subject = readNonEmptyString(payload.sub)
    if (!subject) return null
    const exp = parseUsageNumber(payload.exp)
    return {
      raw: trimmed,
      subject,
      expiresAtMs: exp !== null ? exp * 1000 : null
    }
  } catch {
    return null
  }
}

export function buildCursorSessionCookie(token: Pick<CursorSessionToken, 'raw' | 'subject'>): string {
  return `WorkosCursorSessionToken=${encodeURIComponent(token.subject)}%3A%3A${token.raw}`
}

function readCursorPoolPercent(
  pool: Record<string, unknown>,
  field: 'totalPercentUsed' | 'autoPercentUsed' | 'apiPercentUsed'
): number | null {
  if (field === 'totalPercentUsed') {
    const used = parseUsageNumber(pool.used)
    const limit = parseUsageNumber(pool.limit)
    if (used !== null && limit !== null && limit > 0) {
      return (used / limit) * 100
    }
  }
  return parseUsageNumber(pool[field])
}

export function parseCursorUsageSummary(data: unknown): {
  eligibility: 'subscription' | 'unsupported'
  windows: SubscriptionQuotaWindow[]
  planType: string | null
} {
  if (!isRecord(data)) {
    return { eligibility: 'unsupported', windows: [], planType: null }
  }
  const membershipType = readNonEmptyString(data.membershipType)
  const startMs = parseEpochTimestampMs(data.billingCycleStart)
  const endMs = parseEpochTimestampMs(data.billingCycleEnd)
  const windowMinutes =
    startMs !== null && endMs !== null && endMs > startMs
      ? Math.max(1, Math.round((endMs - startMs) / 60_000))
      : 43200

  const individualUsage = isRecord(data.individualUsage) ? data.individualUsage : null
  const primaryPool = isRecord(individualUsage?.plan) ? individualUsage.plan : null
  const fallbackPool = isRecord(individualUsage?.overall) ? individualUsage.overall : null
  const activePool =
    primaryPool?.enabled === false && fallbackPool?.enabled === true
      ? fallbackPool
      : (primaryPool ?? fallbackPool)

  const planEnabled = activePool !== null && activePool.enabled !== false
  const windows: SubscriptionQuotaWindow[] = []

  if (planEnabled && activePool) {
    const total = readCursorPoolPercent(activePool, 'totalPercentUsed')
    const auto = parseUsageNumber(activePool.autoPercentUsed)
    const api = parseUsageNumber(activePool.apiPercentUsed)

    if (auto !== null) {
      windows.push({
        id: 'cursor_models',
        label: 'Auto / Cursor 模型',
        usedPercent: clampPercent(auto),
        windowMinutes,
        resetsAt: endMs
      })
    }
    if (api !== null) {
      windows.push({
        id: 'other_models',
        label: 'API 模型',
        usedPercent: clampPercent(api),
        windowMinutes,
        resetsAt: endMs
      })
    }
    if (windows.length === 0 && total !== null) {
      windows.push({
        id: 'monthly',
        label: '本月订阅额度',
        usedPercent: clampPercent(total),
        windowMinutes,
        resetsAt: endMs
      })
    }
  }

  if (membershipType?.toLowerCase() === 'free' && windows.length === 0) {
    return { eligibility: 'unsupported', windows: [], planType: membershipType }
  }

  return {
    eligibility: windows.length > 0 ? 'subscription' : 'unsupported',
    windows,
    planType: membershipType
  }
}

export function parseCursorCurrentPeriodUsage(data: unknown): SubscriptionQuotaWindow[] {
  if (!isRecord(data) || !isRecord(data.planUsage)) return []
  const planUsage = data.planUsage
  const startMs = parseEpochTimestampMs(data.billingCycleStart)
  const endMs = parseEpochTimestampMs(data.billingCycleEnd)
  const windowMinutes =
    startMs !== null && endMs !== null && endMs > startMs
      ? Math.max(1, Math.round((endMs - startMs) / 60_000))
      : 43200

  const windows: SubscriptionQuotaWindow[] = []
  const auto = parseUsageNumber(planUsage.autoPercentUsed)
  const api = parseUsageNumber(planUsage.apiPercentUsed)
  const total = readCursorPoolPercent(planUsage, 'totalPercentUsed')

  if (auto !== null) {
    windows.push({
      id: 'cursor_models',
      label: 'Auto / Cursor 模型',
      usedPercent: clampPercent(auto),
      windowMinutes,
      resetsAt: endMs
    })
  }
  if (api !== null) {
    windows.push({
      id: 'other_models',
      label: 'API 模型',
      usedPercent: clampPercent(api),
      windowMinutes,
      resetsAt: endMs
    })
  }
  if (windows.length === 0 && total !== null) {
    windows.push({
      id: 'monthly',
      label: '当前周期额度',
      usedPercent: clampPercent(total),
      windowMinutes,
      resetsAt: endMs
    })
  }
  return windows
}

// ============================================================================
// 5. Kimi (`kimi`)
// ============================================================================

const KIMI_DEFAULT_OAUTH_HOST = 'https://auth.kimi.com'
const KIMI_DEFAULT_BASE_URL = 'https://api.kimi.com/coding/v1'

function stripTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, '')
}

function unquoteTomlValue(raw: string): string | null {
  const trimmed = raw.trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1)
  }
  return null
}

function extractKimiManagedConfig(configToml: string): {
  baseUrl?: string
  oauthHost?: string
} {
  let currentSection = ''
  let baseUrl: string | undefined
  let oauthHost: string | undefined

  for (const rawLine of configToml.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim()
    if (!line) continue
    const sectionMatch = /^\[(.+)\]$/.exec(line)
    if (sectionMatch) {
      currentSection = sectionMatch[1]!.trim()
      continue
    }

    const isRootSection =
      currentSection === 'providers."managed:kimi-code"' ||
      currentSection === "providers.'managed:kimi-code'" ||
      currentSection === 'providers.managed:kimi-code'
    const isOAuthSection =
      currentSection === 'providers."managed:kimi-code".oauth' ||
      currentSection === "providers.'managed:kimi-code'.oauth" ||
      currentSection === 'providers.managed:kimi-code.oauth'

    if (!isRootSection && !isOAuthSection) continue

    if (isRootSection) {
      const baseMatch = /^base_url\s*=\s*(.+)$/.exec(line)
      if (baseMatch?.[1]) {
        const val = unquoteTomlValue(baseMatch[1])
        if (val) baseUrl = val
      }
      const inlineOAuthMatch = /^oauth\s*=\s*\{(.+)\}$/.exec(line)
      if (inlineOAuthMatch?.[1]) {
        const hostMatch = /oauth_host\s*=\s*("[^"]*"|'[^']*')/.exec(inlineOAuthMatch[1])
        if (hostMatch?.[1]) {
          const val = unquoteTomlValue(hostMatch[1])
          if (val) oauthHost = val
        }
      }
    }

    if (isOAuthSection) {
      const hostMatch = /^oauth_host\s*=\s*(.+)$/.exec(line)
      if (hostMatch?.[1]) {
        const val = unquoteTomlValue(hostMatch[1])
        if (val) oauthHost = val
      }
    }
  }

  return { baseUrl, oauthHost }
}

export function resolveKimiRuntimeAuth(
  configToml: string,
  env: NodeJS.ProcessEnv = process.env
): { tokenName: string; usageUrl: string } {
  const fromToml = extractKimiManagedConfig(configToml)
  const envBaseUrl = env.KIMI_CODE_BASE_URL?.trim() || undefined
  const envOAuthHost =
    env.KIMI_CODE_OAUTH_HOST?.trim() || env.KIMI_OAUTH_HOST?.trim() || undefined
  const hasEnvOverride = envBaseUrl !== undefined || envOAuthHost !== undefined

  const baseUrl = envBaseUrl !== undefined ? stripTrailingSlashes(envBaseUrl) : fromToml.baseUrl
  const oauthHost = hasEnvOverride ? envOAuthHost : fromToml.oauthHost

  const effectiveHost = stripTrailingSlashes((oauthHost ?? KIMI_DEFAULT_OAUTH_HOST).trim())
  const effectiveBaseUrl = stripTrailingSlashes((baseUrl ?? KIMI_DEFAULT_BASE_URL).trim())
  const isShared =
    effectiveHost === KIMI_DEFAULT_OAUTH_HOST && effectiveBaseUrl === KIMI_DEFAULT_BASE_URL
  const scope = JSON.stringify({ oauthHost: effectiveHost, baseUrl: effectiveBaseUrl })

  return {
    tokenName: isShared
      ? 'kimi-code'
      : `kimi-code-env-${createHash('sha256').update(scope).digest('hex').slice(0, 16)}`,
    usageUrl: `${effectiveBaseUrl}/usages`
  }
}

function kimiWindowToMinutes(window: unknown): number | null {
  if (!isRecord(window)) return null
  const duration = parseUsageNumber(window.duration)
  if (duration === null || duration <= 0) return null
  const unit = (readNonEmptyString(window.timeUnit) ?? '').toUpperCase()
  if (unit.includes('MINUTE')) return duration
  if (unit.includes('HOUR')) return duration * 60
  if (unit.includes('DAY')) return duration * 60 * 24
  if (unit.includes('SECOND')) return Math.max(1, Math.round(duration / 60))
  return duration
}

function parseKimiDetailWindow(
  detail: unknown,
  id: string,
  label: string,
  windowMinutes: number
): SubscriptionQuotaWindow | null {
  if (!isRecord(detail)) return null
  const limit = parseUsageNumber(detail.limit)
  let used = parseUsageNumber(detail.used)
  if (used === null) {
    const remaining = parseUsageNumber(detail.remaining)
    if (remaining !== null && limit !== null) {
      used = limit - remaining
    }
  }
  if (limit === null || limit <= 0 || used === null) return null
  return {
    id,
    label,
    usedPercent: clampPercent((used / limit) * 100),
    windowMinutes,
    resetsAt: parseEpochTimestampMs(detail.resetTime ?? detail.resetAt)
  }
}

export function parseKimiUsageResponse(data: unknown): SubscriptionQuotaWindow[] {
  if (!isRecord(data)) return []
  const windows: SubscriptionQuotaWindow[] = []

  // Closest rolling window to 5h
  let bestSession: { window: SubscriptionQuotaWindow; distance: number } | null = null
  if (Array.isArray(data.limits)) {
    for (const entry of data.limits) {
      if (!isRecord(entry)) continue
      const minutes = kimiWindowToMinutes(entry.window) ?? 300
      const label = minutes <= 1440 ? `${Math.max(1, Math.round(minutes / 60))}h 会话` : '周期额度'
      const mapped = parseKimiDetailWindow(entry.detail, 'session', label, minutes)
      if (!mapped) continue
      const distance = Math.abs(minutes - 300)
      if (!bestSession || distance < bestSession.distance) {
        bestSession = { window: mapped, distance }
      }
    }
  }
  if (bestSession) windows.push(bestSession.window)

  const weekly = parseKimiDetailWindow(data.usage, 'weekly', '7d 每周', 10080)
  if (weekly) windows.push(weekly)

  if (isRecord(data.usages) && isRecord(data.usages.limit_month_total)) {
    const total = data.usages.limit_month_total
    const ratio = parseUsageNumber(total.used_ratio)
    if (ratio !== null) {
      windows.push({
        id: 'monthly',
        label: '30d 月度',
        usedPercent: clampPercent(ratio * 100),
        windowMinutes: 43200,
        resetsAt: parseEpochTimestampMs(total.reset_time)
      })
    }
  }

  return windows
}

// ============================================================================
// 6. OpenCode (`opencode` — OpenCode Go subscription only)
// ============================================================================

export function extractOpenCodeGoKeyFromAuthJson(raw: string): string | null {
  try {
    const parsed: unknown = JSON.parse(raw.replace(/^\uFEFF/, ''))
    if (!isRecord(parsed)) return null
    const goEntry = parsed['opencode-go']
    if (!isRecord(goEntry) || goEntry.type !== 'api') return null
    return readNonEmptyString(goEntry.key)
  } catch {
    return null
  }
}

export function parseOpenCodeGoUsagePayload(data: unknown): SubscriptionQuotaWindow[] {
  if (!isRecord(data) || !isRecord(data.usage)) return []
  const usage = data.usage
  const windows: SubscriptionQuotaWindow[] = []

  const pushPercentMeter = (
    meter: unknown,
    id: string,
    label: string,
    windowMinutes: number
  ): void => {
    if (!isRecord(meter)) return
    const percent = parseUsageNumber(meter.percent)
    if (percent === null) return
    windows.push({
      id,
      label,
      usedPercent: clampPercent(percent),
      windowMinutes,
      resetsAt: parseEpochTimestampMs(meter.resetsAt)
    })
  }

  pushPercentMeter(usage.rolling, 'session', '5h 会话', 300)
  pushPercentMeter(usage.weekly, 'weekly', '7d 每周', 10080)
  pushPercentMeter(usage.monthly, 'monthly', '30d 月度', 43200)

  return windows
}
