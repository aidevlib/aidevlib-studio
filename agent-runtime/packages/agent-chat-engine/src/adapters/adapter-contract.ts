import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import type {
  ApprovalMeta,
  BackgroundTaskInfo,
  ChatAttachment,
  EffortLevel,
  ModelOption,
  PermissionMode,
  PlanItemPayload,
  ProviderId,
  ProviderProbeInfo,
  QuestionAnswer,
  QuestionRequestMeta,
  SlashCommandItem,
  SubagentMeta,
  ToolCallMeta,
  TurnExecutionMode,
  TurnPhase,
  TurnUsage
} from '../types.js'

const execFileAsync = promisify(execFile)

export interface ProviderMetadata {
  id: ProviderId
  name: string
  command: string
  altCommands?: readonly string[]
  installHint: string
  supportsImages: boolean
}

export const PROVIDER_METADATA: Readonly<Record<ProviderId, ProviderMetadata>> = {
  antigravity: {
    id: 'antigravity',
    name: 'Antigravity',
    command: 'agy',
    installHint: '安装 Antigravity CLI（agy）并完成本机登录',
    supportsImages: true
  },
  claude: {
    id: 'claude',
    name: 'Claude Code',
    command: 'claude',
    installHint: 'npm i -g @anthropic-ai/claude-code && claude login',
    supportsImages: true
  },
  codex: {
    id: 'codex',
    name: 'Codex',
    command: 'codex',
    installHint: 'npm i -g @openai/codex && codex login',
    supportsImages: true
  },
  cursor: {
    id: 'cursor',
    name: 'Cursor',
    command: 'cursor-agent',
    altCommands: ['agent', 'cursor'],
    installHint: '安装 Cursor Agent CLI（cursor-agent）并登录',
    supportsImages: true
  },
  opencode: {
    id: 'opencode',
    name: 'OpenCode',
    command: 'opencode',
    installHint: 'brew install opencode 或 npm i -g opencode-ai',
    supportsImages: true
  },
  kimi: {
    id: 'kimi',
    name: 'Kimi',
    command: 'kimi',
    installHint: '安装 Kimi CLI（kimi）并完成登录',
    supportsImages: false
  }
}

export interface AdapterTurnCallbacks {
  onSteerReady?: () => void
  onCheckpoint?: (id: string) => void
  onSessionId?: (nativeSessionId: string) => void
  onPhaseChange?: (phase: TurnPhase) => void
  onTextDelta: (delta: string, meta?: { streamId?: string }) => void
  onThinkingDelta: (delta: string) => void
  /** Discards previously streamed open draft items by stream/item id (Contract §12.3, D26). */
  onDiscardText?: (streamIds: string[]) => void
  onToolCall: (toolCall: ToolCallMeta & { status: 'running' | 'completed' | 'error' }) => void
  onApprovalRequest: (
    approval: ApprovalMeta,
    reply: (optionId: string) => void
  ) => void
  onQuestionRequest: (
    question: QuestionRequestMeta,
    reply: (answers: QuestionAnswer[] | null) => void
  ) => void
  onUsage?: (usage: TurnUsage) => void
  onStreamActivity?: (chars: number, meta?: { ttftMs?: number }) => void
  onApiStepEvent?: (event: { phase: 'start' | 'end'; ttftMs?: number }) => void
  /** Patch the subagent state of the Agent/Task tool call `toolUseId`. */
  onSubagentUpdate?: (update: { toolUseId: string; patch: Partial<SubagentMeta> }) => void
  /** Full live background-task set of this session; replaces any previous set. */
  onBackgroundTasks?: (tasks: BackgroundTaskInfo[]) => void
  /** Structured native plan / todo progress emitted by Claude, Codex, or ACP CLIs. */
  onPlanUpdate?: (update: PlanItemPayload) => void
  /** Emitted when a step-bounded ACP dialect settles a reply while background work keeps the turn open (Contract §12.4, D27). */
  onModelStepSettled?: (info: { backgroundTasks: BackgroundTaskInfo[] }) => void
  /** Emitted for out-of-turn reactive background reports after `end_turn` (Contract §12.4, D27). */
  onReactiveUpdate?: (update: { text: string; title?: string; source?: string }) => void
}

export interface AdapterRunTurnRequest {
  threadId: string
  cwd: string
  text: string
  /** Complete prompt to use only when the saved native session could not be resumed. */
  getHandoffText?: () => string
  attachments: ChatAttachment[]
  modelId: string | null
  effort: EffortLevel | null
  permissionMode?: PermissionMode
  executionMode?: TurnExecutionMode
  nativeSessionId: string | null
  /** Recorded parent session ID & checkpoint for native fork recovery fallback (Contract §12.5, D29). */
  forkParentNativeSessionId?: string | null
  forkCheckpoint?: string | null
  signal: AbortSignal
  callbacks: AdapterTurnCallbacks
}

export interface SteerTurnInput {
  threadId: string
  clientMessageId: string
  text: string
  attachments: ChatAttachment[]
}

export interface StructuredAgentAdapter {
  warmup?(cwd?: string): Promise<void>
  /** Only return unavailable when it is safe to send the same input as a new turn. */
  steerTurn?(input: SteerTurnInput): Promise<'accepted' | 'unavailable'>
  forkSession?(input: { cwd: string; nativeSessionId: string; checkpoint: string }): Promise<string>
  readonly providerId: ProviderId
  probe(): Promise<ProviderProbeInfo>
  listModels(cwd?: string): Promise<ModelOption[]>
  listCommands?(cwd?: string): Promise<SlashCommandItem[]>
  runTurn(request: AdapterRunTurnRequest): Promise<{
    nativeSessionId: string | null
    usage: TurnUsage | null
    stopped: boolean
  }>
  /** Stop one background task (e.g. a subagent) of the thread's running turn; false when not possible. */
  stopTask?(threadId: string, taskId: string): Promise<boolean>
  /** Optional hook for out-of-turn reactive background updates after `end_turn` (Contract §12.4, D27). */
  setReactiveUpdateHandler?(
    handler: (threadId: string, update: { text: string; title?: string; source?: string }) => void
  ): void
  /** Optional hook for predicted next-user prompt suggestions emitted after a turn settles. */
  setPromptSuggestionHandler?(
    handler: (threadId: string, suggestion: string | null) => void
  ): void
  disposeThread?(threadId: string): Promise<void>
  disposeAll(): Promise<void>
}

export function getAugmentedExtraDirs(
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform
): string[] {
  return platform === 'win32'
    ? [
        join(home, '.local', 'bin'),
        join(home, 'AppData', 'Local', 'Programs', 'agy'),
        join(home, 'AppData', 'Local', 'Programs', 'cursor', 'resources', 'app', 'bin'),
        join(home, 'AppData', 'Local', 'cursor-agent'),
        join(home, 'AppData', 'Roaming', 'npm'),
        join(home, 'AppData', 'Local', 'pnpm'),
        join(home, 'AppData', 'Local', 'Volta', 'bin'),
        join(home, '.bun', 'bin'),
        join(home, '.cargo', 'bin'),
        'C:\\Program Files\\nodejs'
      ]
    : [
        '/opt/homebrew/opt/node@24/bin',
        '/opt/homebrew/bin',
        '/usr/local/bin',
        '/Applications/Cursor.app/Contents/Resources/app/bin',
        join(home, '.cursor', 'bin'),
        join(home, '.local', 'bin'),
        join(home, '.npm-global', 'bin'),
        join(home, '.volta', 'bin'),
        join(home, '.bun', 'bin'),
        join(home, '.cargo', 'bin')
      ]
}

export const SHELL_ENV_ALLOWLIST = [
  'JAVA_HOME',
  'MAVEN_HOME',
  'M2_HOME',
  'GRADLE_HOME',
  'ANDROID_HOME',
  'GOPATH',
  'GOROOT',
  'PNPM_HOME',
  'NVM_DIR',
  'SDKMAN_DIR',
  'PYENV_ROOT',
  'VOLTA_HOME',
  'BUN_INSTALL',
  'CARGO_HOME'
] as const

const SHELL_ENV_START = '__AIDEVLIB_ENV_START__'
const SHELL_ENV_END = '__AIDEVLIB_ENV_END__'

let cachedUserShellEnv: Record<string, string> | null = null

export function resetUserShellEnvCacheForTest(): void {
  cachedUserShellEnv = null
}

export function parseShellEnvOutput(raw: string): Record<string, string> {
  const startIdx = raw.indexOf(SHELL_ENV_START)
  if (startIdx < 0) return {}
  let bodyStart = startIdx + SHELL_ENV_START.length
  if (raw[bodyStart] === '\r') bodyStart += 1
  if (raw[bodyStart] === '\n') bodyStart += 1
  const endIdx = raw.indexOf(SHELL_ENV_END, bodyStart)
  if (endIdx < 0) return {}
  const body = raw.slice(bodyStart, endIdx)
  const sep = body.includes('\0') ? '\0' : /\r?\n/
  const result: Record<string, string> = {}
  for (const entry of body.split(sep)) {
    const eq = entry.indexOf('=')
    if (eq <= 0) continue
    const key = entry.slice(0, eq)
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
    result[key] = entry.slice(eq + 1)
  }
  return result
}

export function sampleUserShellEnv(options?: {
  execFileSyncFn?: typeof execFileSync
  platform?: NodeJS.Platform
  shell?: string
}): Record<string, string> {
  const platform = options?.platform ?? process.platform
  if (platform === 'win32') return {}
  const useCache = !options?.execFileSyncFn && !options?.platform && !options?.shell
  if (useCache && cachedUserShellEnv !== null) {
    return cachedUserShellEnv
  }
  const runSync = options?.execFileSyncFn ?? execFileSync
  const shell = options?.shell ?? (process.env.SHELL || '/bin/zsh')
  let parsed: Record<string, string> = {}
  try {
    const stdout = runSync(
      shell,
      ['-ilc', `printf "${SHELL_ENV_START}\\n"; env -0; printf "${SHELL_ENV_END}\\n"`],
      {
        encoding: 'utf8',
        timeout: 5000,
        stdio: ['ignore', 'pipe', 'ignore']
      }
    )
    parsed = parseShellEnvOutput(typeof stdout === 'string' ? stdout : String(stdout ?? ''))
  } catch {
    parsed = {}
  }
  if (useCache) {
    cachedUserShellEnv = parsed
  }
  return parsed
}

export function mergePathLists(
  primary?: string,
  secondary?: string,
  platform: NodeJS.Platform = process.platform
): string {
  const sep = platform === 'win32' ? ';' : ':'
  const seen = new Set<string>()
  const merged: string[] = []
  for (const list of [primary, secondary]) {
    for (const entry of (list ?? '').split(sep)) {
      if (!entry || seen.has(entry)) continue
      seen.add(entry)
      merged.push(entry)
    }
  }
  return merged.join(sep)
}

export function buildSpawnEnv(
  extra: NodeJS.ProcessEnv = {},
  baseEnv: NodeJS.ProcessEnv = process.env,
  shellEnvOverride?: Record<string, string>
): NodeJS.ProcessEnv {
  const shellEnv = shellEnvOverride ?? sampleUserShellEnv()
  const picked: Record<string, string> = {}
  for (const key of SHELL_ENV_ALLOWLIST) {
    const val = shellEnv[key]
    if (val && !baseEnv[key]) {
      picked[key] = val
    }
  }
  const mergedPath = mergePathLists(shellEnv.PATH, baseEnv.PATH)
  return {
    ...baseEnv,
    ...picked,
    PATH: buildAugmentedPath({ PATH: mergedPath }),
    ...extra
  }
}

export function buildAugmentedPath(baseEnv: NodeJS.ProcessEnv = process.env): string {
  const sep = process.platform === 'win32' ? ';' : ':'
  const extraDirs = getAugmentedExtraDirs()
  const current = baseEnv.PATH ?? ''
  const seen = new Set(current.split(sep).filter(Boolean))
  const prefix = extraDirs.filter((dir) => !seen.has(dir) && existsSync(dir))
  return [...prefix, current].filter(Boolean).join(sep)
}

/**
 * On Windows, Node.js (post CVE-2024-27980) rejects direct execFile/spawn of `.cmd`/`.bat` shims
 * with EINVAL unless `shell: true` is enabled.
 */
export function needsWindowsCmdShell(
  executablePath: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  return platform === 'win32' && /\.(cmd|bat)$/i.test(executablePath)
}

/**
 * On Windows `where <cmd>` often outputs an extensionless Unix shim (e.g. `...\npm\codex`)
 * BEFORE the actual `...\npm\codex.cmd`. Prefer runnable `.exe` > `.cmd` > `.bat` > other files.
 */
export function pickPreferredExecutable(
  candidates: readonly string[],
  platform: NodeJS.Platform = process.platform
): string | null {
  if (candidates.length === 0) return null
  if (platform !== 'win32') return candidates[0] ?? null
  const rank = (filePath: string): number => {
    const lower = filePath.toLowerCase()
    if (lower.endsWith('.exe')) return 0
    if (lower.endsWith('.cmd')) return 1
    if (lower.endsWith('.bat')) return 2
    if (lower.endsWith('.com')) return 3
    return 4
  }
  const sorted = [...candidates].sort((a, b) => rank(a) - rank(b))
  return sorted[0] ?? null
}

export async function resolveExecutablePath(commands: readonly string[]): Promise<string | null> {
  const env = buildSpawnEnv()
  const locator = process.platform === 'win32' ? 'where' : 'which'

  for (const cmd of commands) {
    try {
      const { stdout } = await execFileAsync(locator, [cmd], {
        env,
        timeout: 3000,
        windowsHide: true
      })
      const matches = stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && existsSync(s))
      const preferred = pickPreferredExecutable(matches)
      if (preferred) {
        return preferred
      }
    } catch {
      // Try next command alias
    }
  }
  return null
}

/** Stops mise and aqua shims from downloading lazy tools during short-timeout background probes. */
export const BACKGROUND_PROBE_NO_INSTALL_ENV = {
  MISE_OFFLINE: '1',
  MISE_AUTO_INSTALL: '0',
  MISE_EXEC_AUTO_INSTALL: '0',
  MISE_NOT_FOUND_AUTO_INSTALL: '0',
  AQUA_DISABLE_LAZY_INSTALL: 'true'
} as const

export async function probeCliVersion(executablePath: string): Promise<string | null> {
  const env = buildSpawnEnv(BACKGROUND_PROBE_NO_INSTALL_ENV)
  try {
    const { stdout, stderr } = await execFileAsync(executablePath, ['--version'], {
      env,
      timeout: 4000,
      windowsHide: true,
      shell: needsWindowsCmdShell(executablePath)
    })
    const line = (stdout || stderr)
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean)
    return line ? line.slice(0, 80) : null
  } catch {
    return null
  }
}

export async function probeProviderBinary(providerId: ProviderId): Promise<ProviderProbeInfo> {
  const meta = PROVIDER_METADATA[providerId]
  const candidates = [meta.command, ...(meta.altCommands ?? [])]
  const executablePath = await resolveExecutablePath(candidates)
  const version = executablePath ? await probeCliVersion(executablePath) : null
  return {
    id: meta.id,
    name: meta.name,
    command: meta.command,
    installed: executablePath !== null,
    executablePath,
    version,
    installHint: meta.installHint,
    supportsImages: meta.supportsImages,
    probedAt: Date.now()
  }
}

/**
 * Ensures `cwd` exists on disk before spawning a CLI child process.
 * On Node.js, passing a deleted/missing `cwd` to `spawn()` emits a misleading
 * `ENOENT` naming the executable and crashes Electron if unhandled.
 */
export function resolveSafeSpawnCwd(rawCwd?: string | null): string {
  const candidate = typeof rawCwd === 'string' ? rawCwd.trim() : ''
  if (candidate && existsSync(candidate)) {
    return candidate
  }
  return homedir()
}

const HIGH_RISK_SHELL_PATTERNS: readonly RegExp[] = [
  /(?:^|\s|;|&&|\|\|)sudo\b/i,
  /\brm\s+-[a-z]*[rf][a-z]*\s+(?:\/(?:\*|\s|$)|~(?:\/|\s|$)|\$HOME\b)/i,
  /\b(?:mkfs(?:\.[a-z0-9]+)?|dd\s+if=|shutdown|reboot|halt|poweroff)\b/i,
  /\bchmod\s+-R\s+777\b/i,
  /\bgit\s+push\s+(?:--force|-f)\b/i,
  /\bgit\s+reset\s+--hard\b/i,
  /\b(?:curl|wget)\b[^|\n]*\|\s*(?:ba|z)?sh\b/i
]

/**
 * Identifies destructive or privilege-escalating shell commands that should still
 * prompt the user in `auto` mode instead of executing silently.
 */
export function isHighRiskShellCommand(command?: string): boolean {
  if (!command || typeof command !== 'string') return false
  const trimmed = command.trim()
  if (!trimmed) return false
  return HIGH_RISK_SHELL_PATTERNS.some((pattern) => pattern.test(trimmed))
}
