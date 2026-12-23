import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  AcpJsonRpcPeer,
  BACKGROUND_PROBE_NO_INSTALL_ENV,
  buildSpawnEnv,
  needsWindowsCmdShell,
  type ProviderId
} from '@aidevlib/agent-chat-engine'
import type {
  ProviderSubscriptionQuota,
  SubscriptionQuotaEligibility
} from '../../../shared/ipc-contract'
import {
  buildCursorSessionCookie,
  didAntigravityRunModelTurn,
  extractOpenCodeGoKeyFromAuthJson,
  isAntigravityApiKeyBillingText,
  isAntigravityInteractiveSignInText,
  isClaudeNonSubscriptionConfig,
  isCodexSubscriptionAuth,
  parseAntigravityUsageStdout,
  parseClaudeCredentialsJson,
  parseClaudeUsagePayload,
  parseCodexBackendUsagePayload,
  parseCodexRpcRateLimitsPayload,
  parseCursorCurrentPeriodUsage,
  parseCursorJwt,
  parseCursorUsageSummary,
  parseKimiUsageResponse,
  parseOpenCodeGoUsagePayload,
  readAntigravityErrorEnvelope,
  resolveAntigravityUsageArgs,
  resolveKimiRuntimeAuth
} from './parsers'
import {
  execFileBounded,
  extractSemver,
  fetchWithTimeout,
  readMacKeychainPassword
} from './quota-utils'

export interface ProviderQuotaFetchInput {
  executablePath: string | null
  signal?: AbortSignal
  manualRefresh?: boolean
  now?: () => number
}

export type ProviderQuotaFetcher = (
  input: ProviderQuotaFetchInput
) => Promise<ProviderSubscriptionQuota>

function quotaResult(
  providerId: ProviderId,
  partial: Partial<ProviderSubscriptionQuota> & {
    eligibility: SubscriptionQuotaEligibility
    status: ProviderSubscriptionQuota['status']
  }
): ProviderSubscriptionQuota {
  return {
    providerId,
    planType: null,
    windows: [],
    updatedAt: Date.now(),
    error: null,
    ...partial
  }
}

async function readJsonFileSafe(filePath: string): Promise<Record<string, unknown> | null> {
  try {
    const raw = await readFile(filePath, 'utf8')
    const parsed: unknown = JSON.parse(raw.replace(/^\uFEFF/, ''))
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

async function readTextFileSafe(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8')
  } catch {
    return null
  }
}

function getKeychainAccountUsername(): string {
  try {
    return userInfo().username || process.env.USER || process.env.LOGNAME || 'user'
  } catch {
    return process.env.USER || process.env.LOGNAME || 'user'
  }
}

// ============================================================================
// 1. Antigravity (`agy`)
// ============================================================================

const agyVersionCache = new Map<string, string | null>()
const agyUnsupportedLatched = new Set<string>()
const agySignInHoldLatched = new Set<string>()

export function resetAntigravityLatchesForTest(): void {
  agyVersionCache.clear()
  agyUnsupportedLatched.clear()
  agySignInHoldLatched.clear()
}

export async function fetchAntigravityQuota(
  input: ProviderQuotaFetchInput
): Promise<ProviderSubscriptionQuota> {
  const exe = input.executablePath
  if (!exe) {
    return quotaResult('antigravity', { eligibility: 'not_installed', status: 'unavailable' })
  }
  if (agyUnsupportedLatched.has(exe)) {
    return quotaResult('antigravity', { eligibility: 'unsupported', status: 'unavailable' })
  }
  if (agySignInHoldLatched.has(exe)) {
    return quotaResult('antigravity', { eligibility: 'unauthenticated', status: 'unavailable' })
  }

  let version = agyVersionCache.get(exe)
  if (version === undefined) {
    const vRun = await execFileBounded(exe, ['--version'], {
      extraEnv: { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
      timeoutMs: 5_000,
      signal: input.signal
    })
    if (input.signal?.aborted) {
      return quotaResult('antigravity', { eligibility: 'unsupported', status: 'unavailable' })
    }
    const rawVersion = vRun.code === 0 && !vRun.timedOut ? vRun.stdout || vRun.stderr : ''
    version = extractSemver(rawVersion)
    if (version !== null) {
      agyVersionCache.set(exe, version)
    }
  }

  const args = resolveAntigravityUsageArgs(version)
  if (!args) {
    return quotaResult('antigravity', { eligibility: 'unsupported', status: 'unavailable' })
  }

  const res = await execFileBounded(exe, args, {
    extraEnv: { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
    timeoutMs: 25_000,
    signal: input.signal
  })

  if (res.timedOut) {
    return quotaResult('antigravity', {
      eligibility: 'unsupported',
      status: 'error',
      error: 'Antigravity 额度查询超时'
    })
  }

  if (didAntigravityRunModelTurn(res.stdout)) {
    agyUnsupportedLatched.add(exe)
    return quotaResult('antigravity', { eligibility: 'unsupported', status: 'unavailable' })
  }

  const parsed = parseAntigravityUsageStdout(res.stdout)
  if (parsed && parsed.windows.length > 0) {
    return quotaResult('antigravity', {
      eligibility: 'subscription',
      status: 'ok',
      planType: parsed.planType,
      windows: parsed.windows
    })
  }

  const envelopeError = readAntigravityErrorEnvelope(res.stdout)
  const combinedDiag = `${envelopeError ?? ''}\n${res.stderr}`.trim()

  if (isAntigravityApiKeyBillingText(combinedDiag)) {
    return quotaResult('antigravity', { eligibility: 'api_key', status: 'unavailable' })
  }

  if (isAntigravityInteractiveSignInText(combinedDiag)) {
    agySignInHoldLatched.add(exe)
    return quotaResult('antigravity', { eligibility: 'unauthenticated', status: 'unavailable' })
  }

  if (parsed && parsed.windows.length === 0) {
    return quotaResult('antigravity', { eligibility: 'unsupported', status: 'unavailable' })
  }

  return quotaResult('antigravity', {
    eligibility: 'unsupported',
    status: 'unavailable',
    error: envelopeError ?? null
  })
}

// ============================================================================
// 2. Claude (`claude`)
// ============================================================================

const CLAUDE_OAUTH_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage'
const CLAUDE_429_BACKOFF_FLOORS_MS = [5 * 60_000, 15 * 60_000, 30 * 60_000, 60 * 60_000] as const

let claudeAuthHold: { tokenDigest: string; result: ProviderSubscriptionQuota } | null = null
let claudeRateLimitHold: {
  untilMs: number
  consecutive429s: number
  result: ProviderSubscriptionQuota
} | null = null

export function resetClaudeQuotaHoldState(): void {
  claudeAuthHold = null
  claudeRateLimitHold = null
}

export function parseRetryAfterMs(header: string | null, nowMs: number): number | null {
  if (!header) return null
  const trimmed = header.trim()
  if (!trimmed) return null
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed)
    return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds * 1000) : null
  }
  const dateMs = Date.parse(trimmed)
  if (!Number.isFinite(dateMs)) return null
  const diff = dateMs - nowMs
  return diff > 0 ? diff : null
}

export async function fetchClaudeQuota(
  input: ProviderQuotaFetchInput
): Promise<ProviderSubscriptionQuota> {
  const now = input.now ?? Date.now
  if (!input.executablePath) {
    return quotaResult('claude', { eligibility: 'not_installed', status: 'unavailable', updatedAt: now() })
  }

  const env = buildSpawnEnv()
  const configDir = env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), '.claude')
  const [credFileRaw, settingsJson, globalConfigJson, keychainRaw] = await Promise.all([
    readTextFileSafe(join(configDir, '.credentials.json')),
    readJsonFileSafe(join(configDir, 'settings.json')),
    readJsonFileSafe(join(homedir(), '.claude.json')),
    readMacKeychainPassword('Claude Code-credentials', getKeychainAccountUsername())
  ])

  const fileCreds = credFileRaw ? parseClaudeCredentialsJson(credFileRaw) : null
  const keychainCreds = keychainRaw ? parseClaudeCredentialsJson(keychainRaw) : null
  const creds =
    keychainCreds?.accessToken ? keychainCreds : fileCreds?.accessToken ? fileCreds : (keychainCreds ?? fileCreds)

  const nonSubscription = isClaudeNonSubscriptionConfig({
    env,
    settingsJson,
    globalConfigJson
  })

  if (nonSubscription && !creds?.accessToken) {
    return quotaResult('claude', { eligibility: 'api_key', status: 'unavailable', updatedAt: now() })
  }

  if (!creds?.accessToken) {
    return quotaResult('claude', { eligibility: 'unauthenticated', status: 'unavailable', updatedAt: now() })
  }

  const tokenDigest = createHash('sha256').update(creds.accessToken).digest('hex')
  if (claudeAuthHold && claudeAuthHold.tokenDigest !== tokenDigest) {
    claudeAuthHold = null
  }
  if (!input.manualRefresh) {
    if (claudeAuthHold && claudeAuthHold.tokenDigest === tokenDigest) {
      return { ...claudeAuthHold.result, updatedAt: now() }
    }
    if (claudeRateLimitHold && now() < claudeRateLimitHold.untilMs) {
      return { ...claudeRateLimitHold.result, updatedAt: now() }
    }
  }

  try {
    const res = await fetchWithTimeout(
      CLAUDE_OAUTH_USAGE_URL,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${creds.accessToken}`,
          'anthropic-beta': 'oauth-2025-04-20',
          'User-Agent': 'claude-code/2.1.0',
          Accept: 'application/json'
        },
        signal: input.signal
      },
      10_000
    )

    if (res.status === 401 || res.status === 403) {
      await res.body?.cancel().catch(() => undefined)
      const result = quotaResult('claude', {
        eligibility: 'subscription',
        status: 'error',
        planType: creds.planType,
        error: 'Claude 订阅授权已过期，请在终端运行 claude 刷新登录后重试',
        updatedAt: now()
      })
      claudeAuthHold = { tokenDigest, result }
      return result
    }

    if (res.status === 429) {
      const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'), now())
      await res.body?.cancel().catch(() => undefined)
      const result = quotaResult('claude', {
        eligibility: 'subscription',
        status: 'error',
        planType: creds.planType,
        error: 'Claude 额度查询触发限流，请稍后再试',
        updatedAt: now()
      })
      const consecutive = claudeRateLimitHold?.consecutive429s ?? 0
      const floorMs =
        CLAUDE_429_BACKOFF_FLOORS_MS[
          Math.min(consecutive, CLAUDE_429_BACKOFF_FLOORS_MS.length - 1)
        ]!
      const delayMs = Math.max(floorMs, retryAfterMs ?? 0)
      claudeRateLimitHold = {
        untilMs: now() + delayMs,
        consecutive429s: consecutive + 1,
        result
      }
      return result
    }

    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined)
      return quotaResult('claude', {
        eligibility: 'subscription',
        status: 'error',
        planType: creds.planType,
        error: `Claude 额度查询失败 (HTTP ${res.status})`,
        updatedAt: now()
      })
    }

    const body: unknown = await res.json()
    const windows = parseClaudeUsagePayload(body)
    if (windows.length === 0) {
      return quotaResult('claude', {
        eligibility: 'subscription',
        status: 'error',
        planType: creds.planType,
        error: 'Claude 未返回有效的订阅额度窗口',
        updatedAt: now()
      })
    }

    claudeAuthHold = null
    claudeRateLimitHold = null
    return quotaResult('claude', {
      eligibility: 'subscription',
      status: 'ok',
      planType: creds.planType,
      windows,
      updatedAt: now()
    })
  } catch (error) {
    return quotaResult('claude', {
      eligibility: 'subscription',
      status: 'error',
      planType: creds.planType,
      error: error instanceof Error ? '无法连接 Claude 额度接口' : 'Claude 额度查询失败',
      updatedAt: now()
    })
  }
}

// ============================================================================
// 3. Codex (`codex`)
// ============================================================================

const CODEX_BACKEND_USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage'

async function readCodexLimitsViaAppServer(
  executablePath: string,
  signal?: AbortSignal
): Promise<{
  kind: 'ok'
  windows: ReturnType<typeof parseCodexRpcRateLimitsPayload>['windows']
  planType: string | null
} | {
  kind: 'api_key'
} | {
  kind: 'unauthenticated'
} | {
  kind: 'error'
  message: string
}> {
  const child = spawn(executablePath, ['app-server'], {
    env: buildSpawnEnv(BACKGROUND_PROBE_NO_INSTALL_ENV),
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    shell: needsWindowsCmdShell(executablePath)
  })

  child.stdin.on('error', () => {
    // Ignore EPIPE on early teardown
  })

  const peer = new AcpJsonRpcPeer(child.stdout, child.stdin)
  const onAbort = (): void => {
    peer.close(new Error('Aborted'))
  }
  signal?.addEventListener('abort', onAbort, { once: true })

  try {
    await peer.request(
      'initialize',
      { clientInfo: { name: 'aidevlib-studio', version: '0.1.0' } },
      8_000
    )
    peer.notify('initialized', {})
    const rpcResult = await peer.request<unknown>('account/rateLimits/read', undefined, 10_000)
    const parsed = parseCodexRpcRateLimitsPayload(rpcResult)
    if (parsed.windows.length === 0) {
      return { kind: 'error', message: 'Codex 未返回可用的订阅额度窗口' }
    }
    return { kind: 'ok', windows: parsed.windows, planType: parsed.planType }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const lower = message.toLowerCase()
    if (
      lower.includes('api key') ||
      lower.includes('apikey') ||
      lower.includes('requires a chatgpt account')
    ) {
      return { kind: 'api_key' }
    }
    if (
      lower.includes('not logged in') ||
      lower.includes('unauthorized') ||
      lower.includes('sign in') ||
      lower.includes('unauthenticated')
    ) {
      return { kind: 'unauthenticated' }
    }
    return { kind: 'error', message: 'Codex 额度查询失败' }
  } finally {
    signal?.removeEventListener('abort', onAbort)
    peer.close()
    try {
      child.kill('SIGTERM')
    } catch {
      // Ignore already exited
    }
  }
}

export async function fetchCodexQuota(
  input: ProviderQuotaFetchInput
): Promise<ProviderSubscriptionQuota> {
  if (!input.executablePath) {
    return quotaResult('codex', { eligibility: 'not_installed', status: 'unavailable' })
  }

  const env = buildSpawnEnv()
  const codexHome = env.CODEX_HOME?.trim() || join(homedir(), '.codex')
  const authJson = await readJsonFileSafe(join(codexHome, 'auth.json'))

  if (authJson && !isCodexSubscriptionAuth(authJson)) {
    return quotaResult('codex', { eligibility: 'api_key', status: 'unavailable' })
  }

  const tokensObj =
    authJson && typeof authJson.tokens === 'object' && authJson.tokens !== null
      ? (authJson.tokens as Record<string, unknown>)
      : null
  const accessToken =
    typeof tokensObj?.access_token === 'string' && tokensObj.access_token.trim()
      ? tokensObj.access_token.trim()
      : null
  const accountId =
    typeof tokensObj?.account_id === 'string' && tokensObj.account_id.trim()
      ? tokensObj.account_id.trim()
      : null

  if (accessToken) {
    try {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${accessToken}`,
        'OpenAI-Beta': 'codex-1',
        Accept: 'application/json'
      }
      if (accountId) {
        headers['ChatGPT-Account-Id'] = accountId
      }
      const res = await fetchWithTimeout(
        CODEX_BACKEND_USAGE_URL,
        { method: 'GET', headers, signal: input.signal },
        10_000
      )
      if (res.ok) {
        const body: unknown = await res.json()
        const parsed = parseCodexBackendUsagePayload(body)
        if (parsed.windows.length > 0) {
          return quotaResult('codex', {
            eligibility: 'subscription',
            status: 'ok',
            planType: parsed.planType,
            windows: parsed.windows
          })
        }
      } else {
        await res.body?.cancel().catch(() => undefined)
      }
    } catch {
      // Fall through to app-server RPC probe
    }
  }

  const rpcOutcome = await readCodexLimitsViaAppServer(input.executablePath, input.signal)
  if (rpcOutcome.kind === 'ok') {
    return quotaResult('codex', {
      eligibility: 'subscription',
      status: 'ok',
      planType: rpcOutcome.planType,
      windows: rpcOutcome.windows
    })
  }
  if (rpcOutcome.kind === 'api_key') {
    return quotaResult('codex', { eligibility: 'api_key', status: 'unavailable' })
  }
  if (rpcOutcome.kind === 'unauthenticated') {
    return quotaResult('codex', { eligibility: 'unauthenticated', status: 'unavailable' })
  }
  if (!authJson) {
    return quotaResult('codex', { eligibility: 'unauthenticated', status: 'unavailable' })
  }
  return quotaResult('codex', {
    eligibility: 'subscription',
    status: 'error',
    error: rpcOutcome.message
  })
}

// ============================================================================
// 4. Cursor (`cursor`)
// ============================================================================

const CURSOR_USAGE_SUMMARY_URL = 'https://cursor.com/api/usage-summary'
const CURSOR_CURRENT_PERIOD_URL = 'https://cursor.com/api/dashboard/get-current-period-usage'

function getCursorConfigRoot(source: 'cli' | 'desktop'): string {
  if (process.platform === 'darwin') {
    return source === 'desktop'
      ? join(homedir(), 'Library', 'Application Support', 'Cursor')
      : join(homedir(), '.cursor')
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA?.trim() || join(homedir(), 'AppData', 'Roaming')
    return join(appData, 'Cursor')
  }
  const xdgConfig = process.env.XDG_CONFIG_HOME?.trim() || join(homedir(), '.config')
  return join(xdgConfig, source === 'desktop' ? 'Cursor' : 'cursor')
}

function readCursorTokenFromDesktopDb(dbPath: string): string | null {
  let db: DatabaseSync | null = null
  try {
    db = new DatabaseSync(dbPath, { readOnly: true })
    const row = db
      .prepare('SELECT value FROM ItemTable WHERE key = ? LIMIT 1')
      .get('cursorAuth/accessToken') as { value?: unknown } | undefined
    return typeof row?.value === 'string' && row.value.trim() ? row.value.trim() : null
  } catch {
    return null
  } finally {
    try {
      db?.close()
    } catch {
      // Ignore close error
    }
  }
}

async function resolveCursorAccessToken(): Promise<string | null> {
  const keychainToken = await readMacKeychainPassword('cursor-access-token', 'cursor-user')
  if (keychainToken) return keychainToken

  const cliAuth = await readJsonFileSafe(join(getCursorConfigRoot('cli'), 'auth.json'))
  if (typeof cliAuth?.accessToken === 'string' && cliAuth.accessToken.trim()) {
    return cliAuth.accessToken.trim()
  }

  const desktopDbPath = join(getCursorConfigRoot('desktop'), 'User', 'globalStorage', 'state.vscdb')
  return readCursorTokenFromDesktopDb(desktopDbPath)
}

export async function fetchCursorQuota(
  input: ProviderQuotaFetchInput
): Promise<ProviderSubscriptionQuota> {
  if (!input.executablePath) {
    return quotaResult('cursor', { eligibility: 'not_installed', status: 'unavailable' })
  }

  const rawToken = await resolveCursorAccessToken()
  if (!rawToken) {
    return quotaResult('cursor', { eligibility: 'unauthenticated', status: 'unavailable' })
  }

  const jwt = parseCursorJwt(rawToken)
  if (!jwt) {
    return quotaResult('cursor', { eligibility: 'unauthenticated', status: 'unavailable' })
  }
  if (jwt.expiresAtMs !== null && jwt.expiresAtMs <= Date.now()) {
    return quotaResult('cursor', {
      eligibility: 'unauthenticated',
      status: 'unavailable',
      error: 'Cursor 登录已过期，请重新登录'
    })
  }

  const cookie = buildCursorSessionCookie(jwt)
  try {
    const summaryRes = await fetchWithTimeout(
      CURSOR_USAGE_SUMMARY_URL,
      {
        method: 'GET',
        headers: { Cookie: cookie, Accept: 'application/json' },
        signal: input.signal
      },
      10_000
    )

    if (summaryRes.status === 401 || summaryRes.status === 403) {
      await summaryRes.body?.cancel().catch(() => undefined)
      return quotaResult('cursor', { eligibility: 'unauthenticated', status: 'unavailable' })
    }

    if (!summaryRes.ok) {
      await summaryRes.body?.cancel().catch(() => undefined)
      return quotaResult('cursor', {
        eligibility: 'unsupported',
        status: 'unavailable'
      })
    }

    const summaryData: unknown = await summaryRes.json()
    const parsedSummary = parseCursorUsageSummary(summaryData)
    if (parsedSummary.eligibility === 'unsupported') {
      return quotaResult('cursor', {
        eligibility: 'unsupported',
        status: 'unavailable',
        planType: parsedSummary.planType
      })
    }

    let windows = parsedSummary.windows
    const hasNonZero = windows.some((w) => w.usedPercent > 0)
    if (!hasNonZero) {
      try {
        const periodRes = await fetchWithTimeout(
          CURSOR_CURRENT_PERIOD_URL,
          {
            method: 'POST',
            headers: {
              Cookie: cookie,
              Accept: 'application/json',
              'Content-Type': 'application/json'
            },
            body: '{}',
            signal: input.signal
          },
          10_000
        )
        if (periodRes.ok) {
          const periodData: unknown = await periodRes.json()
          const periodWindows = parseCursorCurrentPeriodUsage(periodData)
          if (periodWindows.length > 0) {
            windows = periodWindows
          }
        } else {
          await periodRes.body?.cancel().catch(() => undefined)
        }
      } catch {
        // Keep summary windows
      }
    }

    return quotaResult('cursor', {
      eligibility: 'subscription',
      status: 'ok',
      planType: parsedSummary.planType,
      windows
    })
  } catch {
    return quotaResult('cursor', {
      eligibility: 'subscription',
      status: 'error',
      error: '无法连接 Cursor 额度接口'
    })
  }
}

// ============================================================================
// 5. Kimi (`kimi`)
// ============================================================================

export async function fetchKimiQuota(
  input: ProviderQuotaFetchInput
): Promise<ProviderSubscriptionQuota> {
  if (!input.executablePath) {
    return quotaResult('kimi', { eligibility: 'not_installed', status: 'unavailable' })
  }

  const env = buildSpawnEnv()
  const kimiHome = env.KIMI_HOME?.trim() || join(homedir(), '.kimi')
  const configToml = (await readTextFileSafe(join(kimiHome, 'config.toml'))) ?? ''
  const authInfo = resolveKimiRuntimeAuth(configToml, env)
  const credJson = await readJsonFileSafe(join(kimiHome, 'credentials', `${authInfo.tokenName}.json`))

  if (!credJson) {
    return quotaResult('kimi', { eligibility: 'unauthenticated', status: 'unavailable' })
  }

  const accessToken =
    typeof credJson.access_token === 'string' && credJson.access_token.trim()
      ? credJson.access_token.trim()
      : null
  if (!accessToken) {
    return quotaResult('kimi', { eligibility: 'unauthenticated', status: 'unavailable' })
  }

  const expiresAt = typeof credJson.expires_at === 'number' ? credJson.expires_at : null
  if (expiresAt !== null && expiresAt - Math.floor(Date.now() / 1000) <= 5) {
    return quotaResult('kimi', {
      eligibility: 'subscription',
      status: 'error',
      error: 'Kimi 会话已过期，请运行 kimi 后重试'
    })
  }

  try {
    const res = await fetchWithTimeout(
      authInfo.usageUrl,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json'
        },
        signal: input.signal
      },
      10_000
    )

    if (res.status === 401 || res.status === 403) {
      await res.body?.cancel().catch(() => undefined)
      return quotaResult('kimi', {
        eligibility: 'subscription',
        status: 'error',
        error: 'Kimi 会话已过期，请运行 kimi 后重试'
      })
    }

    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined)
      return quotaResult('kimi', {
        eligibility: 'subscription',
        status: 'error',
        error: `Kimi 额度查询失败 (HTTP ${res.status})`
      })
    }

    const body: unknown = await res.json()
    const windows = parseKimiUsageResponse(body)
    if (windows.length === 0) {
      return quotaResult('kimi', {
        eligibility: 'subscription',
        status: 'error',
        error: 'Kimi 未返回有效的额度窗口'
      })
    }

    return quotaResult('kimi', {
      eligibility: 'subscription',
      status: 'ok',
      windows
    })
  } catch {
    return quotaResult('kimi', {
      eligibility: 'subscription',
      status: 'error',
      error: '无法连接 Kimi 额度接口'
    })
  }
}

// ============================================================================
// 6. OpenCode (`opencode` — OpenCode Go subscription only)
// ============================================================================

const OPENCODE_GO_USAGE_URL = 'https://opencode.ai/zen/go/v1/usage'

async function resolveOpenCodeGoKey(env: NodeJS.ProcessEnv): Promise<string | null> {
  const inline = env.OPENCODE_AUTH_CONTENT?.trim()
  if (inline) {
    const key = extractOpenCodeGoKeyFromAuthJson(inline)
    if (key) return key
  }

  const xdgData = env.XDG_DATA_HOME?.trim()
  const authPath = join(xdgData || join(homedir(), '.local', 'share'), 'opencode', 'auth.json')
  const authRaw = await readTextFileSafe(authPath)
  if (authRaw) {
    const key = extractOpenCodeGoKeyFromAuthJson(authRaw)
    if (key) return key
  }

  const envKey = env.OPENCODE_API_KEY?.trim()
  return envKey || null
}

export async function fetchOpenCodeGoQuota(
  input: ProviderQuotaFetchInput
): Promise<ProviderSubscriptionQuota> {
  if (!input.executablePath) {
    return quotaResult('opencode', { eligibility: 'not_installed', status: 'unavailable' })
  }

  const env = buildSpawnEnv()
  const goKey = await resolveOpenCodeGoKey(env)
  if (!goKey) {
    return quotaResult('opencode', { eligibility: 'api_key', status: 'unavailable' })
  }

  try {
    const res = await fetchWithTimeout(
      OPENCODE_GO_USAGE_URL,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${goKey}`,
          Accept: 'application/json'
        },
        signal: input.signal
      },
      12_000
    )

    if (res.status === 403) {
      await res.body?.cancel().catch(() => undefined)
      return quotaResult('opencode', { eligibility: 'unsupported', status: 'unavailable' })
    }

    if (res.status === 401) {
      await res.body?.cancel().catch(() => undefined)
      return quotaResult('opencode', { eligibility: 'unauthenticated', status: 'unavailable' })
    }

    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined)
      return quotaResult('opencode', {
        eligibility: 'unsupported',
        status: 'unavailable'
      })
    }

    const contentType = res.headers.get('content-type') ?? ''
    if (contentType.includes('text/html')) {
      return quotaResult('opencode', { eligibility: 'unauthenticated', status: 'unavailable' })
    }

    const body: unknown = await res.json()
    const errorType =
      typeof body === 'object' &&
      body !== null &&
      'error' in body &&
      typeof (body as { error?: { type?: unknown } }).error?.type === 'string'
        ? (body as { error: { type: string } }).error.type
        : null
    if (errorType === 'EntitlementError') {
      return quotaResult('opencode', { eligibility: 'unsupported', status: 'unavailable' })
    }

    const windows = parseOpenCodeGoUsagePayload(body)
    if (windows.length === 0) {
      return quotaResult('opencode', { eligibility: 'unsupported', status: 'unavailable' })
    }

    return quotaResult('opencode', {
      eligibility: 'subscription',
      status: 'ok',
      planType: 'go',
      windows
    })
  } catch {
    return quotaResult('opencode', {
      eligibility: 'unsupported',
      status: 'unavailable'
    })
  }
}

export const DEFAULT_PROVIDER_QUOTA_FETCHERS: Record<ProviderId, ProviderQuotaFetcher> = {
  antigravity: fetchAntigravityQuota,
  claude: fetchClaudeQuota,
  codex: fetchCodexQuota,
  cursor: fetchCursorQuota,
  opencode: fetchOpenCodeGoQuota,
  kimi: fetchKimiQuota
}
