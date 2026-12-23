import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type {
  ApprovalMeta,
  BackgroundTaskInfo,
  EffortLevel,
  ModelOption,
  PermissionMode,
  ProviderProbeInfo,
  QuestionAnswer,
  QuestionField,
  QuestionOption,
  QuestionRequestMeta,
  SubagentMeta,
  ToolCallMeta,
  TurnExecutionMode,
  TurnUsage
} from '../../types.js'
import {
  buildSpawnEnv,
  isHighRiskShellCommand,
  probeProviderBinary,
  type AdapterRunTurnRequest,
  type SteerTurnInput,
  type StructuredAgentAdapter
} from '../adapter-contract.js'
import { mapClaudeToolUseToPlan } from '../plan-capture.js'

export { isHighRiskShellCommand }

/**
 * Thrown when resuming a forked Claude session fails AND re-forking from its recorded parent
 * session also fails (Contract §12.5, D29; upstream orca `claude-fork-resume-fallback.ts`).
 */
export class ClaudeForkUnrecoverableError extends Error {
  readonly code = 'CLAUDE_FORK_UNRECOVERABLE'
  override readonly cause?: unknown

  constructor(message: string, cause?: unknown) {
    super(message)
    this.name = 'ClaudeForkUnrecoverableError'
    this.cause = cause
  }
}

export function isClaudeSessionNotFoundError(errOrMsg: unknown): boolean {
  const msg =
    typeof errOrMsg === 'string'
      ? errOrMsg
      : errOrMsg instanceof Error
        ? errOrMsg.message
        : ''
  return /no conversation found|session(?:\s+id)?\s+not found|could not find (?:session|conversation)|会话不存在/i.test(
    msg
  )
}

const CLAUDE_MUTATING_TOOLS: ReadonlySet<string> = new Set([
  'Edit',
  'Write',
  'MultiEdit',
  'NotebookEdit'
])

export function resolveClaudePermissionConfig(input: {
  executionMode?: TurnExecutionMode
  permissionMode?: PermissionMode
}): {
  effectiveMode: PermissionMode
  sdkPermissionMode: 'plan' | 'acceptEdits' | 'bypassPermissions'
  allowDangerouslySkipPermissions: boolean
} {
  const effectiveMode: PermissionMode =
    input.executionMode === 'plan' ? 'read_only' : (input.permissionMode ?? 'auto')
  if (effectiveMode === 'read_only') {
    return {
      effectiveMode,
      sdkPermissionMode: 'plan',
      allowDangerouslySkipPermissions: false
    }
  }
  if (effectiveMode === 'full_access') {
    return {
      effectiveMode,
      sdkPermissionMode: 'bypassPermissions',
      allowDangerouslySkipPermissions: true
    }
  }
  return {
    effectiveMode,
    sdkPermissionMode: 'acceptEdits',
    allowDangerouslySkipPermissions: false
  }
}

export function resolveClaudePermissionMode(
  executionMode?: TurnExecutionMode,
  permissionMode?: PermissionMode
): 'plan' | 'acceptEdits' | 'bypassPermissions' {
  return resolveClaudePermissionConfig({ executionMode, permissionMode }).sdkPermissionMode
}

export function isClaudeMutatingTool(toolName: string): boolean {
  return CLAUDE_MUTATING_TOOLS.has(toolName.trim())
}

const STANDARD_CLAUDE_EFFORTS = [
  { value: 'low' as const, label: 'Low' },
  { value: 'medium' as const, label: 'Med' },
  { value: 'high' as const, label: 'High' },
  { value: 'xhigh' as const, label: 'XHigh' }
]

const CLAUDE_DEFAULT_CONTEXT_WINDOW = 200_000
const CLAUDE_EXTENDED_CONTEXT_WINDOW = 1_000_000
const CLAUDE_CONTEXT_USAGE_PROBE_TIMEOUT_MS = 5_000

/**
 * Extracts the context window size from a Claude SDK `getContextUsage()` control response.
 */
export function parseClaudeContextUsageWindow(value: unknown): number | null {
  const rec = asRecord(value)
  if (!rec) return null
  if (
    typeof rec.rawMaxTokens === 'number' &&
    Number.isFinite(rec.rawMaxTokens) &&
    rec.rawMaxTokens > 0
  ) {
    return Math.round(rec.rawMaxTokens)
  }
  if (
    typeof rec.maxTokens === 'number' &&
    Number.isFinite(rec.maxTokens) &&
    rec.maxTokens > 0
  ) {
    return Math.round(rec.maxTokens)
  }
  return null
}

/**
 * Ensures a reported Claude context window never stays unknown or smaller than observed `contextTokens`
 * once a request succeeds past the default 200K boundary (e.g. bare API model names without `[1m]`).
 */
export function inferClaudeContextWindowFloor(
  contextTokens?: number | null,
  currentWindow?: number | null
): number | undefined {
  const normalized =
    typeof currentWindow === 'number' && Number.isFinite(currentWindow) && currentWindow > 0
      ? Math.round(currentWindow)
      : undefined
  if (
    typeof contextTokens === 'number' &&
    Number.isFinite(contextTokens) &&
    contextTokens > CLAUDE_DEFAULT_CONTEXT_WINDOW &&
    (normalized === undefined || normalized < contextTokens)
  ) {
    return contextTokens <= CLAUDE_EXTENDED_CONTEXT_WINDOW
      ? CLAUDE_EXTENDED_CONTEXT_WINDOW
      : Math.ceil(contextTokens / CLAUDE_EXTENDED_CONTEXT_WINDOW) *
          CLAUDE_EXTENDED_CONTEXT_WINDOW
  }
  return normalized
}

function resolveEffectiveClaudeContextWindow(args: {
  liveWindow?: number | null
  configuredWindow?: number | null
  contextTokens?: number | null
}): number | undefined {
  let window =
    typeof args.liveWindow === 'number' &&
    Number.isFinite(args.liveWindow) &&
    args.liveWindow > 0
      ? Math.round(args.liveWindow)
      : undefined
  const configured =
    typeof args.configuredWindow === 'number' &&
    Number.isFinite(args.configuredWindow) &&
    args.configuredWindow > 0
      ? Math.round(args.configuredWindow)
      : undefined
  if (
    configured !== undefined &&
    (window === undefined ||
      (window === CLAUDE_DEFAULT_CONTEXT_WINDOW && configured > CLAUDE_DEFAULT_CONTEXT_WINDOW))
  ) {
    window = configured
  }
  return inferClaudeContextWindowFloor(args.contextTokens, window)
}

function stripModelWindowSuffix(raw: string): string {
  return raw.replace(/\[[^\]]+\]$/, '').trim()
}

function prettyClaudeModelName(raw: string): string {
  const cleaned = stripModelWindowSuffix(raw).replace(/(\d+)-(\d+)/g, '$1.$2')
  return cleaned
    .split(/[-_]/)
    .map((part) => (part ? part[0]!.toUpperCase() + part.slice(1) : ''))
    .join(' ')
}

/**
 * Parses an explicit context window suffix or token from a model spec string,
 * such as `claude-sonnet-4-5[1m]`, `claude-opus-5-5[1M]`, or `claude-sonnet-4-5-1m`.
 */
export function parseContextWindowFromModelSpec(spec?: string | null): number | null {
  if (!spec || typeof spec !== 'string') return null
  const bracketMatch = /\[(\d+(?:\.\d+)?)\s*([km])\]/i.exec(spec)
  if (bracketMatch) {
    const num = Number.parseFloat(bracketMatch[1]!)
    const unit = bracketMatch[2]!.toLowerCase()
    if (Number.isFinite(num) && num > 0) {
      return Math.round(num * (unit === 'm' ? 1_000_000 : 1_000))
    }
  }
  const delimiterMatch = /(?:^|[\s(/_-])(\d+(?:\.\d+)?)\s*m(?:\)|$|[\s/_-])/i.exec(spec)
  if (delimiterMatch) {
    const num = Number.parseFloat(delimiterMatch[1]!)
    const tokens = Math.round(num * 1_000_000)
    if (Number.isFinite(tokens) && tokens >= 100_000) {
      return tokens
    }
  }
  return null
}

function readClaudeLocalConfig(): {
  defaultSettingModel: string | null
  env: Record<string, string | undefined>
} {
  const mergedEnv: Record<string, string | undefined> = { ...process.env }
  let defaultSettingModel: string | null = null
  try {
    const configDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
    const settingsPath = join(configDir, 'settings.json')
    if (existsSync(settingsPath)) {
      const parsed = JSON.parse(readFileSync(settingsPath, 'utf8').replace(/^\uFEFF/, '')) as {
        model?: string
        env?: Record<string, string>
      }
      if (typeof parsed.model === 'string' && parsed.model.trim()) {
        defaultSettingModel = parsed.model.trim()
      }
      if (parsed.env && typeof parsed.env === 'object') {
        for (const [k, v] of Object.entries(parsed.env)) {
          if (typeof v === 'string') {
            mergedEnv[k] = v
          }
        }
      }
    }
  } catch {
    // Fall back to process.env only
  }
  return { defaultSettingModel, env: mergedEnv }
}

/**
 * Resolves a configured context window (e.g. 1_000_000) from the model id,
 * `~/.claude/settings.json` (`model`, `ANTHROPIC_DEFAULT_*_MODEL`), and Claude env vars.
 */
export function resolveConfiguredClaudeContextWindow(
  modelId?: string | null,
  env: Record<string, string | undefined> = {},
  defaultSettingModel?: string | null
): number | null {
  const direct = parseContextWindowFromModelSpec(modelId)
  if (direct) return direct

  const resolveAliasModel = (alias: string): string | null => {
    switch (alias) {
      case 'sonnet':
        return env.ANTHROPIC_DEFAULT_SONNET_MODEL?.trim() || null
      case 'opus':
        return env.ANTHROPIC_DEFAULT_OPUS_MODEL?.trim() || null
      case 'haiku':
        return env.ANTHROPIC_DEFAULT_HAIKU_MODEL?.trim() || null
      case 'fable':
        return env.ANTHROPIC_DEFAULT_FABLE_MODEL?.trim() || null
      default:
        return null
    }
  }

  const trimmed = (modelId ?? '').trim()
  const lower = trimmed.toLowerCase()
  let mappedSpec: string | null = null

  if (!lower || lower === 'default') {
    const settingTrimmed = defaultSettingModel?.trim() || ''
    if (settingTrimmed) {
      mappedSpec = resolveAliasModel(settingTrimmed.toLowerCase()) ?? settingTrimmed
    }
    if (!mappedSpec) {
      mappedSpec =
        env.ANTHROPIC_MODEL?.trim() ||
        env.ANTHROPIC_DEFAULT_SONNET_MODEL?.trim() ||
        env.ANTHROPIC_DEFAULT_OPUS_MODEL?.trim() ||
        null
    }
  } else {
    mappedSpec = resolveAliasModel(lower)
    if (!mappedSpec) {
      const pairs: Array<[string | undefined, string | undefined]> = [
        [env.ANTHROPIC_DEFAULT_SONNET_MODEL, env.ANTHROPIC_DEFAULT_SONNET_MODEL_NAME],
        [env.ANTHROPIC_DEFAULT_OPUS_MODEL, env.ANTHROPIC_DEFAULT_OPUS_MODEL_NAME],
        [env.ANTHROPIC_DEFAULT_HAIKU_MODEL, env.ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME],
        [env.ANTHROPIC_DEFAULT_FABLE_MODEL, env.ANTHROPIC_DEFAULT_FABLE_MODEL_NAME],
        [env.ANTHROPIC_MODEL, undefined]
      ]
      for (const [modelStr, modelName] of pairs) {
        const cleanModel = modelStr?.trim()
        if (!cleanModel) continue
        const cleanName = modelName?.trim().toLowerCase()
        const strippedModel = stripModelWindowSuffix(cleanModel).toLowerCase()
        if (lower === cleanModel.toLowerCase() || lower === strippedModel || (cleanName && lower === cleanName)) {
          mappedSpec = cleanModel
          break
        }
      }
    }
  }

  if (mappedSpec) {
    const fromMapped = parseContextWindowFromModelSpec(mappedSpec)
    if (fromMapped) return fromMapped
  }

  const rawMaxContext =
    env.CLAUDE_CODE_MAX_CONTEXT?.trim() || env.ANTHROPIC_CONTEXT_WINDOW?.trim() || ''
  if (rawMaxContext) {
    const numeric = Number.parseInt(rawMaxContext, 10)
    if (Number.isFinite(numeric) && numeric >= 10_000) {
      return numeric
    }
  }

  const betaText = `${env.ANTHROPIC_BETA ?? ''} ${env.ANTHROPIC_BETAS ?? ''} ${env.ANTHROPIC_CUSTOM_HEADERS ?? ''}`
  if (/context-1m/i.test(betaText)) {
    return 1_000_000
  }

  return null
}

export function readLocalClaudeModels(options?: {
  env?: Record<string, string | undefined>
  defaultSettingModel?: string | null
  skipDisk?: boolean
}): ModelOption[] {
  let settingsEnv: Record<string, string | undefined>
  let defaultSettingModel: string | null

  if (options?.skipDisk) {
    settingsEnv = options.env ?? {}
    defaultSettingModel = options.defaultSettingModel ?? null
  } else {
    const disk = readClaudeLocalConfig()
    settingsEnv = { ...disk.env, ...(options?.env ?? {}) }
    defaultSettingModel = options?.defaultSettingModel ?? disk.defaultSettingModel
  }

  const sonnetLabel = settingsEnv.ANTHROPIC_DEFAULT_SONNET_MODEL_NAME
    ? prettyClaudeModelName(settingsEnv.ANTHROPIC_DEFAULT_SONNET_MODEL_NAME)
    : settingsEnv.ANTHROPIC_DEFAULT_SONNET_MODEL
      ? prettyClaudeModelName(settingsEnv.ANTHROPIC_DEFAULT_SONNET_MODEL)
      : 'Claude Sonnet'
  const opusLabel = settingsEnv.ANTHROPIC_DEFAULT_OPUS_MODEL_NAME
    ? prettyClaudeModelName(settingsEnv.ANTHROPIC_DEFAULT_OPUS_MODEL_NAME)
    : settingsEnv.ANTHROPIC_DEFAULT_OPUS_MODEL
      ? prettyClaudeModelName(settingsEnv.ANTHROPIC_DEFAULT_OPUS_MODEL)
      : 'Claude Opus'
  const haikuLabel = settingsEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME
    ? prettyClaudeModelName(settingsEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME)
    : settingsEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL
      ? prettyClaudeModelName(settingsEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL)
      : 'Claude Haiku'

  const windowFor = (id: string): number =>
    resolveConfiguredClaudeContextWindow(id, settingsEnv, defaultSettingModel) ??
    CLAUDE_DEFAULT_CONTEXT_WINDOW

  const models: ModelOption[] = [
    {
      id: 'default',
      label: defaultSettingModel
        ? `Default (${prettyClaudeModelName(defaultSettingModel)})`
        : `Default (${sonnetLabel})`,
      provider: 'claude',
      efforts: STANDARD_CLAUDE_EFFORTS,
      defaultEffort: 'high',
      contextWindow: windowFor('default')
    },
    {
      id: 'sonnet',
      label: sonnetLabel,
      provider: 'claude',
      efforts: STANDARD_CLAUDE_EFFORTS,
      defaultEffort: 'high',
      contextWindow: windowFor('sonnet')
    },
    {
      id: 'opus',
      label: opusLabel,
      provider: 'claude',
      efforts: STANDARD_CLAUDE_EFFORTS,
      defaultEffort: 'high',
      contextWindow: windowFor('opus')
    },
    {
      id: 'haiku',
      label: haikuLabel,
      provider: 'claude',
      efforts: STANDARD_CLAUDE_EFFORTS.slice(0, 3),
      defaultEffort: 'medium',
      contextWindow: windowFor('haiku')
    }
  ]

  if (settingsEnv.ANTHROPIC_DEFAULT_FABLE_MODEL) {
    const fableId = settingsEnv.ANTHROPIC_DEFAULT_FABLE_MODEL.trim()
    const fableName = settingsEnv.ANTHROPIC_DEFAULT_FABLE_MODEL_NAME
      ? prettyClaudeModelName(settingsEnv.ANTHROPIC_DEFAULT_FABLE_MODEL_NAME)
      : prettyClaudeModelName(fableId)
    models.push({
      id: fableId,
      label: fableName,
      provider: 'claude',
      efforts: STANDARD_CLAUDE_EFFORTS,
      defaultEffort: 'high',
      contextWindow: windowFor(fableId)
    })
  }

  return models
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

export function parseClaudeAssistantUsage(
  usageRec: Record<string, unknown>,
  prev: TurnUsage | null
): TurnUsage {
  const inputTokens = typeof usageRec.input_tokens === 'number' ? usageRec.input_tokens : undefined
  const outputTokens = typeof usageRec.output_tokens === 'number' ? usageRec.output_tokens : undefined
  const cachedInputTokens =
    typeof usageRec.cache_read_input_tokens === 'number'
      ? usageRec.cache_read_input_tokens
      : undefined
  const cacheCreationInputTokens =
    typeof usageRec.cache_creation_input_tokens === 'number'
      ? usageRec.cache_creation_input_tokens
      : undefined
  const stepContext =
    (inputTokens ?? 0) + (cachedInputTokens ?? 0) + (cacheCreationInputTokens ?? 0)

  return {
    ...(prev ?? {}),
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(cacheCreationInputTokens !== undefined ? { cacheCreationInputTokens } : {}),
    ...(stepContext > 0 ? { contextTokens: stepContext } : {})
  }
}

export function parseClaudeResultUsage(
  msg: Record<string, unknown>,
  prev: TurnUsage | null,
  options?: {
    primaryModel?: string | null
    configuredContextWindow?: number | null
  }
): TurnUsage | null {
  const usageRec = asRecord(msg.usage)
  const modelUsageRec = asRecord(msg.modelUsage)

  let candidateWindow = prev?.contextWindow
  if (modelUsageRec) {
    const primaryLower = options?.primaryModel?.trim().toLowerCase() || ''
    const primaryStripped = primaryLower ? stripModelWindowSuffix(primaryLower) : ''

    let bestWindow: number | undefined
    let bestScore = -1

    for (const [modelKey, val] of Object.entries(modelUsageRec)) {
      const entry = asRecord(val)
      const reportedWindow =
        typeof entry?.contextWindow === 'number' && entry.contextWindow > 0
          ? entry.contextWindow
          : undefined
      const specWindow = parseContextWindowFromModelSpec(modelKey) ?? undefined
      const effectiveWindow =
        specWindow !== undefined && (reportedWindow === undefined || specWindow > reportedWindow)
          ? specWindow
          : reportedWindow
      if (effectiveWindow === undefined) continue

      const tokens =
        (typeof entry?.inputTokens === 'number' ? entry.inputTokens : 0) +
        (typeof entry?.cacheReadInputTokens === 'number' ? entry.cacheReadInputTokens : 0) +
        (typeof entry?.cacheCreationInputTokens === 'number' ? entry.cacheCreationInputTokens : 0)
      const keyLower = modelKey.toLowerCase()
      const keyStripped = stripModelWindowSuffix(keyLower)
      const canonicalLower =
        typeof entry?.canonicalModel === 'string' ? entry.canonicalModel.trim().toLowerCase() : ''
      const canonicalStripped = canonicalLower ? stripModelWindowSuffix(canonicalLower) : ''
      const matchesPrimary =
        Boolean(primaryLower) &&
        (keyLower === primaryLower ||
          keyStripped === primaryStripped ||
          keyLower.includes(primaryStripped) ||
          (Boolean(canonicalLower) &&
            (canonicalLower === primaryLower ||
              canonicalStripped === primaryStripped ||
              canonicalLower.includes(primaryStripped))))
      const isHaiku = keyLower.includes('haiku')

      const score =
        (matchesPrimary ? 1_000_000_000 : 0) +
        (!isHaiku ? 100_000_000 : 0) +
        tokens +
        effectiveWindow / 1_000_000

      if (score > bestScore) {
        bestScore = score
        bestWindow = effectiveWindow
      }
    }

    if (bestWindow !== undefined) {
      candidateWindow = bestWindow
    }
  }

  const inputTokens =
    typeof usageRec?.input_tokens === 'number' ? usageRec.input_tokens : prev?.inputTokens
  const outputTokens =
    typeof usageRec?.output_tokens === 'number' ? usageRec.output_tokens : prev?.outputTokens
  const cachedInputTokens =
    typeof usageRec?.cache_read_input_tokens === 'number'
      ? usageRec.cache_read_input_tokens
      : prev?.cachedInputTokens
  const cacheCreationInputTokens =
    typeof usageRec?.cache_creation_input_tokens === 'number'
      ? usageRec.cache_creation_input_tokens
      : prev?.cacheCreationInputTokens

  // Prefer the latest single-step assistant context occupancy; fall back to result totals if unavailable.
  const fallbackContext =
    (inputTokens ?? 0) + (cachedInputTokens ?? 0) + (cacheCreationInputTokens ?? 0)
  const contextTokens = prev?.contextTokens ?? (fallbackContext > 0 ? fallbackContext : undefined)

  const contextWindow = resolveEffectiveClaudeContextWindow({
    liveWindow: candidateWindow,
    configuredWindow: options?.configuredContextWindow,
    contextTokens
  })

  if (!usageRec && contextWindow === undefined) {
    return prev
  }

  const durationApiMs =
    typeof msg.duration_api_ms === 'number' &&
    Number.isFinite(msg.duration_api_ms) &&
    msg.duration_api_ms > 0
      ? Math.round(msg.duration_api_ms)
      : prev?.modelDurationMs
  const resultTtftMs =
    typeof msg.ttft_ms === 'number' && Number.isFinite(msg.ttft_ms) && msg.ttft_ms > 0
      ? Math.round(msg.ttft_ms)
      : undefined
  const numTurns =
    typeof msg.num_turns === 'number' && Number.isFinite(msg.num_turns) && msg.num_turns > 0
      ? Math.round(msg.num_turns)
      : prev?.apiSteps

  return {
    ...(prev ?? {}),
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(cacheCreationInputTokens !== undefined ? { cacheCreationInputTokens } : {}),
    ...(contextTokens !== undefined ? { contextTokens } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(durationApiMs !== undefined ? { modelDurationMs: durationApiMs } : {}),
    ...(resultTtftMs !== undefined && prev?.ttftSumMs === undefined
      ? { ttftSumMs: resultTtftMs, ttftCount: 1 }
      : {}),
    ...(numTurns !== undefined ? { apiSteps: numTurns } : {})
  }
}

function classifyClaudeToolKind(name: string): ToolCallMeta['kind'] {
  const lower = name.toLowerCase()
  if (/read|ls|view/.test(lower)) return 'read'
  if (/grep|glob|search|find|web/.test(lower)) return 'search'
  if (/edit|write|notebook/.test(lower)) return 'edit'
  if (/bash|shell|exec/.test(lower)) return 'execute'
  return 'other'
}

function summarizeClaudeToolInput(
  toolName: string,
  input: Record<string, unknown>
): { title: string; command?: string; filePath?: string; inputSummary?: string } {
  const command = typeof input.command === 'string' ? input.command : undefined
  const filePath =
    (typeof input.file_path === 'string' && input.file_path) ||
    (typeof input.path === 'string' && input.path) ||
    undefined
  const pattern = typeof input.pattern === 'string' ? input.pattern : undefined

  if (command) {
    return { title: `${toolName}: ${command.slice(0, 64)}`, command, inputSummary: command }
  }
  if (filePath) {
    return { title: `${toolName}: ${filePath}`, filePath, inputSummary: filePath }
  }
  if (pattern) {
    return { title: `${toolName}: ${pattern}`, inputSummary: pattern }
  }
  return {
    title: toolName,
    inputSummary: JSON.stringify(input).slice(0, 200)
  }
}

/** Claude Code spawns subagents through the `Agent` tool (`Task` on older CLIs). */
export function isClaudeSubagentTool(toolName: string): boolean {
  const name = toolName.trim()
  return name === 'Agent' || name === 'Task'
}

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/** Initial subagent state read from the spawning Agent/Task tool input. */
export function readClaudeSubagentSpawn(input: Record<string, unknown>): SubagentMeta {
  const subagentType = readNonEmptyString(input.subagent_type)
  const description = readNonEmptyString(input.description)
  const model = readNonEmptyString(input.model)
  return {
    status: 'running',
    ...(subagentType ? { subagentType } : {}),
    ...(description ? { description } : {}),
    ...(model ? { model } : {}),
    ...(input.run_in_background === true ? { isBackgrounded: true } : {})
  }
}

function describeClaudeSubagentSpawn(input: Record<string, unknown>): {
  title: string
  inputSummary?: string
} {
  const spawn = readClaudeSubagentSpawn(input)
  const label = spawn.subagentType ?? 'general-purpose'
  const prompt = readNonEmptyString(input.prompt)
  return {
    title: spawn.description ? `子代理 · ${label}：${spawn.description}` : `子代理 · ${label}`,
    ...(prompt ? { inputSummary: prompt.slice(0, 4_000) } : {})
  }
}

export type ClaudeTaskFrame =
  | { kind: 'subagent'; toolUseId: string; patch: Partial<SubagentMeta> }
  | { kind: 'background_tasks'; tasks: BackgroundTaskInfo[] }

function readTaskUsage(value: unknown): Partial<SubagentMeta> {
  const usage = asRecord(value)
  if (!usage) return {}
  return {
    ...(typeof usage.total_tokens === 'number' ? { totalTokens: usage.total_tokens } : {}),
    ...(typeof usage.tool_uses === 'number' ? { toolUses: usage.tool_uses } : {}),
    ...(typeof usage.duration_ms === 'number' ? { durationMs: usage.duration_ms } : {})
  }
}

/** SDK versions name an agent differently; prefer the most specific field. */
function readTaskAgentName(msg: Record<string, unknown> | null): string | undefined {
  if (!msg) return undefined
  return (
    readNonEmptyString(msg.name) ??
    readNonEmptyString(msg.agent_type) ??
    readNonEmptyString(msg.subagent_type)
  )
}

const CLAUDE_TASK_UPDATED_STATUS: Readonly<Record<string, SubagentMeta['status']>> = {
  pending: 'running',
  running: 'running',
  paused: 'running',
  completed: 'completed',
  failed: 'failed',
  killed: 'stopped',
  stopped: 'stopped'
}

const TERMINAL_SUBAGENT_STATUSES: ReadonlySet<SubagentMeta['status']> = new Set([
  'completed',
  'failed',
  'stopped',
  'interrupted'
])

export function isTerminalSubagentStatus(status: SubagentMeta['status'] | undefined): boolean {
  return status !== undefined && TERMINAL_SUBAGENT_STATUSES.has(status)
}

/**
 * Claude frames the report a subagent hands back: a column-zero `[Subagent hand-back]` line,
 * then every report line indented two spaces. Keep only the report.
 */
export function stripClaudeSubagentHandBack(output: string): string {
  const lines = output.split('\n')
  let frame = -1
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i]!.startsWith('[Subagent hand-back]')) {
      frame = i
      break
    }
  }
  if (frame === -1) return output.trim()
  return lines
    .slice(frame + 1)
    .map((line) => line.replace(/^ {2}/, ''))
    .join('\n')
    .trim()
}

interface TrackedClaudeTask {
  /** Spawning Agent/Task tool_use_id; never overwritten by later SendMessage tool_use_ids. */
  canonicalToolUseId?: string
  /** Current active run alias (rotates when SendMessage resumes the same task_id). */
  activeRunToolUseId?: string
  supersededToolUseIds: Set<string>
  seenNotificationUuids: Set<string>
  backgrounded: boolean
  ignored: boolean
  terminal: boolean
}

/**
 * Turns Claude SDK `system` task frames (`task_started`, `task_progress`, `task_updated`,
 * `task_notification`, `background_tasks_changed`) into subagent patches keyed by the spawning
 * tool_use id, following the rules orca settled on:
 * - `task_id` is the key; `task_updated` only names the task, so its tool_use id is remembered.
 * - Ambient / skip-transcript tasks are not activity and are dropped.
 * - Terminal states latch: late progress or a late `task_started` never revive a task.
 * - A backgrounded agent's terminal `task_updated` is provisional; only `task_notification`
 *   settles it (otherwise it looks finished before Claude is woken with its result).
 * - `task_progress.description` is the current activity, never a rename.
 * - An unreadable notification status still settles the task, as completed.
 * Patches are emitted for every task with a tool_use id; the engine applies them only to
 * Agent/Task tool calls, so background shell tasks never render as subagents.
 */
export class ClaudeTaskFrameTracker {
  private readonly tasks = new Map<string, TrackedClaudeTask>()

  toolUseIdFor(taskId: string): string | undefined {
    return this.tasks.get(taskId)?.canonicalToolUseId
  }

  private track(taskId: string): TrackedClaudeTask {
    let task = this.tasks.get(taskId)
    if (!task) {
      task = {
        supersededToolUseIds: new Set(),
        seenNotificationUuids: new Set(),
        backgrounded: false,
        ignored: false,
        terminal: false
      }
      this.tasks.set(taskId, task)
    }
    return task
  }

  handle(msg: Record<string, unknown>): ClaudeTaskFrame[] {
    const subtype = typeof msg.subtype === 'string' ? msg.subtype : ''
    if (subtype === 'background_tasks_changed') {
      return [{ kind: 'background_tasks', tasks: this.readRoster(msg.tasks) }]
    }
    if (!subtype.startsWith('task_')) return []

    const taskId = readNonEmptyString(msg.task_id)
    const updatePatch = asRecord(msg.patch)
    const frameToolUseId =
      readNonEmptyString(msg.tool_use_id) ?? readNonEmptyString(updatePatch?.tool_use_id)
    const task = taskId ? this.track(taskId) : null
    if (task?.ignored) return []

    let patch: Partial<SubagentMeta> | null = null
    const idPatch = taskId ? { taskId } : {}

    if (subtype === 'task_started') {
      if (task && (msg.ambient === true || msg.skip_transcript === true)) {
        task.ignored = true
        return []
      }
      let resumedAt: number | undefined
      if (task?.terminal) {
        if (frameToolUseId && frameToolUseId !== task.activeRunToolUseId) {
          if (task.activeRunToolUseId) task.supersededToolUseIds.add(task.activeRunToolUseId)
          task.activeRunToolUseId = frameToolUseId
          task.canonicalToolUseId ??= frameToolUseId
          task.terminal = false
          resumedAt = Date.now()
        } else {
          // A start after the task already ended with the same/no alias is a late frame.
          return []
        }
      } else if (task && frameToolUseId) {
        task.canonicalToolUseId ??= frameToolUseId
        if (task.activeRunToolUseId && task.activeRunToolUseId !== frameToolUseId) {
          task.supersededToolUseIds.add(task.activeRunToolUseId)
        }
        task.activeRunToolUseId = frameToolUseId
      }
      if (task && typeof msg.is_backgrounded === 'boolean') task.backgrounded = msg.is_backgrounded
      const description = readNonEmptyString(msg.description)
      const subagentType = readTaskAgentName(msg)
      patch = {
        ...idPatch,
        status: 'running',
        ...(resumedAt !== undefined ? { resumedAt } : {}),
        ...(description ? { description } : {}),
        ...(subagentType ? { subagentType } : {}),
        ...(typeof msg.is_backgrounded === 'boolean' ? { isBackgrounded: msg.is_backgrounded } : {})
      }
    } else if (subtype === 'task_progress') {
      if (frameToolUseId && task?.supersededToolUseIds.has(frameToolUseId)) return []
      if (task && frameToolUseId && !task.canonicalToolUseId) {
        task.canonicalToolUseId = frameToolUseId
        task.activeRunToolUseId ??= frameToolUseId
      }
      const lastToolName = readNonEmptyString(msg.last_tool_name)
      const summary = readNonEmptyString(msg.summary)
      const activity = readNonEmptyString(msg.description)
      patch = {
        ...idPatch,
        ...readTaskUsage(msg.usage),
        ...(lastToolName ? { lastToolName } : {}),
        ...(summary ? { summary } : {}),
        ...(activity && !task?.terminal ? { activity } : {})
      }
    } else if (subtype === 'task_updated') {
      if (frameToolUseId && task?.supersededToolUseIds.has(frameToolUseId)) return []
      if (task && frameToolUseId && !task.canonicalToolUseId) {
        task.canonicalToolUseId = frameToolUseId
        task.activeRunToolUseId ??= frameToolUseId
      }
      if (task && typeof updatePatch?.is_backgrounded === 'boolean') {
        task.backgrounded = updatePatch.is_backgrounded
      }
      const rawStatus = typeof updatePatch?.status === 'string' ? updatePatch.status : ''
      let status: SubagentMeta['status'] | undefined = CLAUDE_TASK_UPDATED_STATUS[rawStatus]
      if (status && isTerminalSubagentStatus(status) && task?.backgrounded) {
        // Wait for task_notification, the final verdict for background work.
        status = undefined
      }
      if (status && task?.terminal) status = undefined
      if (task && status && isTerminalSubagentStatus(status)) task.terminal = true
      const error = readNonEmptyString(updatePatch?.error)
      patch = {
        ...idPatch,
        ...(status ? { status } : {}),
        ...(error ? { endReason: error } : {}),
        ...(typeof updatePatch?.is_backgrounded === 'boolean'
          ? { isBackgrounded: updatePatch.is_backgrounded }
          : {})
      }
    } else if (subtype === 'task_notification') {
      if (frameToolUseId && task?.supersededToolUseIds.has(frameToolUseId)) return []
      const notifUuid = readNonEmptyString(msg.uuid)
      if (notifUuid && task?.seenNotificationUuids.has(notifUuid)) return []
      if (notifUuid && task) task.seenNotificationUuids.add(notifUuid)
      if (task && frameToolUseId && !task.canonicalToolUseId) {
        task.canonicalToolUseId = frameToolUseId
        task.activeRunToolUseId ??= frameToolUseId
      }
      const rawStatus = typeof msg.status === 'string' ? msg.status : ''
      const status: SubagentMeta['status'] =
        rawStatus === 'failed' || rawStatus === 'stopped' ? rawStatus : 'completed'
      if (task) task.terminal = true
      const summary = readNonEmptyString(msg.summary)
      patch = {
        ...idPatch,
        status,
        ...readTaskUsage(msg.usage),
        ...(summary ? { summary } : {})
      }
    }

    const toolUseId = task?.canonicalToolUseId ?? frameToolUseId
    if (!toolUseId || !patch || Object.keys(patch).length === 0) return []
    return [{ kind: 'subagent', toolUseId, patch }]
  }

  private readRoster(rawTasks: unknown): BackgroundTaskInfo[] {
    const tasks: BackgroundTaskInfo[] = []
    for (const raw of Array.isArray(rawTasks) ? rawTasks : []) {
      const entry = asRecord(raw)
      const taskId = readNonEmptyString(entry?.task_id)
      // Ambient tasks (watchers, skip-transcript work) are not activity.
      if (!entry || !taskId || entry.ambient === true) continue
      const subagentType = readTaskAgentName(entry)
      const toolUseId = this.tasks.get(taskId)?.canonicalToolUseId
      tasks.push({
        taskId,
        taskType: readNonEmptyString(entry.task_type) ?? 'unknown',
        description: readNonEmptyString(entry.description) ?? '',
        ...(subagentType ? { subagentType } : {}),
        ...(toolUseId ? { toolUseId } : {})
      })
    }
    return tasks
  }
}

function parseClaudeQuestionTool(
  toolInput: Record<string, unknown>
): { fields: QuestionField[]; keys: string[] } | null {
  const rawQuestions = Array.isArray(toolInput.questions) ? toolInput.questions : []
  if (rawQuestions.length === 0) return null
  const fields: QuestionField[] = []
  const keys: string[] = []
  for (let i = 0; i < rawQuestions.length; i++) {
    const q = asRecord(rawQuestions[i])
    if (!q) continue
    const prompt = typeof q.question === 'string' && q.question.trim() ? q.question.trim() : ''
    const header = typeof q.header === 'string' && q.header.trim() ? q.header.trim() : undefined
    const rawOpts = Array.isArray(q.options) ? q.options : []
    const options: QuestionOption[] = []
    for (let j = 0; j < rawOpts.length; j++) {
      const o = asRecord(rawOpts[j])
      const label = typeof o?.label === 'string' ? o.label.trim() : ''
      if (!label) continue
      const description =
        typeof o?.description === 'string' && o.description.trim()
          ? o.description.trim()
          : undefined
      options.push({
        id: `o${j + 1}`,
        label,
        ...(description ? { description } : {})
      })
    }
    const key = prompt || header || `question-${i + 1}`
    keys.push(key)
    fields.push({
      id: `q${i + 1}`,
      ...(header ? { header } : {}),
      prompt: prompt || header || key,
      multiSelect: q.multiSelect === true,
      options,
      allowOther: true,
      required: false
    })
  }
  return fields.length > 0 ? { fields, keys } : null
}

const DEFAULT_CLAUDE_IDLE_TIMEOUT_MS = 15 * 60 * 1000
const CLAUDE_INTERRUPT_FALLBACK_MS = 3_000
const CLAUDE_STEER_HANDOFF_TIMEOUT_MS = 30_000

function claudeUserMessage(
  input: Pick<AdapterRunTurnRequest, 'text' | 'attachments'>,
  sessionId: string | null,
  uuid: string
): Record<string, unknown> {
  const files = input.attachments.flatMap(a => a.kind === 'file' && a.path ? [a.path] : [])
  const text = files.length ? `${input.text}\n\n[Referenced files: ${files.join(', ')}]` : input.text
  const blocks: Array<Record<string, unknown>> = input.attachments
    .filter(a => a.kind === 'image' && a.base64)
    .map(image => ({
      type: 'image',
      source: { type: 'base64', media_type: image.mimeType || 'image/png', data: image.base64 }
    }))
  if (blocks.length && text) blocks.push({ type: 'text', text })
  return {
    type: 'user',
    uuid,
    session_id: sessionId ?? '',
    parent_tool_use_id: null,
    message: { role: 'user', content: blocks.length ? blocks : text }
  }
}

function claudeVersionAtLeast(
  version: unknown,
  minMajor: number,
  minMinor: number,
  minPatch: number
): boolean {
  const parts = typeof version === 'string' && version.match(/^(\d+)\.(\d+)\.(\d+)/)
  if (!parts) return false
  const [, major, minor, patch] = parts.map(Number)
  if (major !== minMajor) return major > minMajor
  if (minor !== minMinor) return minor > minMinor
  return patch >= minPatch
}

// As of Claude Code 2.1.339, 'next' joins the first request after automatic compaction.
function nextAfterCompaction(version: unknown): boolean {
  return claudeVersionAtLeast(version, 2, 1, 339)
}

// Earlier CLIs hold interrupts, messages and model switches behind a context usage check.
function checksContextWithoutQueueing(version: unknown): boolean {
  return claudeVersionAtLeast(version, 2, 1, 304)
}

export interface ClaudeQueryHandle extends AsyncIterable<unknown> {
  interrupt?: () => Promise<unknown>
  setModel?: (model?: string) => Promise<void>
  setPermissionMode?: (mode: string) => Promise<unknown>
  getContextUsage?: (opts?: { detail?: 'summary' | 'full' }) => Promise<unknown>
  stopTask?: (taskId: string) => Promise<void>
  close?: () => void
}

export interface ClaudeSdkAdapterOptions {
  queryFn?: (args: {
    prompt: AsyncIterable<unknown>
    options: Record<string, unknown>
  }) => ClaudeQueryHandle
  probeFn?: () => Promise<ProviderProbeInfo>
  idleTimeoutMs?: number
}

export interface ClaudeUserMessageQueue {
  messages: AsyncGenerator<Record<string, unknown>, void>
  push: (msg: Record<string, unknown>) => Promise<void>
  end: () => void
  fail: (err: Error) => void
}

interface QueuedClaudeUserMessage {
  msg: Record<string, unknown>
  resolve: () => void
  reject: (err: Error) => void
}

export function createClaudeUserMessageQueue(): ClaudeUserMessageQueue {
  const queued: QueuedClaudeUserMessage[] = []
  let inFlight: QueuedClaudeUserMessage | null = null
  let wake: (() => void) | null = null
  let ended = false
  let failure: Error | null = null

  const notify = (): void => {
    const w = wake
    wake = null
    w?.()
  }

  async function* drain(): AsyncGenerator<Record<string, unknown>, void> {
    for (;;) {
      const next = queued.shift()
      if (next) {
        inFlight = next
        let yielded = false
        try {
          yield next.msg
          yielded = true
        } finally {
          inFlight = null
          if (yielded) {
            next.resolve()
          } else {
            next.reject(failure ?? new Error('Claude user message stream closed before delivery'))
          }
        }
        continue
      }
      if (ended || failure) {
        return
      }
      await new Promise<void>((resolve) => {
        wake = resolve
      })
    }
  }

  return {
    messages: drain(),
    push: (msg) =>
      new Promise<void>((resolve, reject) => {
        if (failure) {
          reject(failure)
          return
        }
        if (ended) {
          reject(new Error('Claude user message queue is ended'))
          return
        }
        queued.push({ msg, resolve, reject })
        notify()
      }),
    end: () => {
      ended = true
      notify()
    },
    fail: (err) => {
      failure ??= err
      for (const entry of queued.splice(0)) {
        entry.reject(err)
      }
      if (inFlight) {
        const pending = inFlight
        inFlight = null
        pending.reject(err)
      }
      notify()
    }
  }
}

interface ActiveClaudeTurn {
  sentUuids: Set<string>
  awaitingEcho: Map<string, { resolve: () => void; reject: (error: Error) => void }>
  handoffTimer: ReturnType<typeof setTimeout> | null
  compacting: boolean
  checkpoint?: string
  request: AdapterRunTurnRequest
  claudePerm: ReturnType<typeof resolveClaudePermissionConfig>
  allowedForThread: Set<string>
  localCfg: ReturnType<typeof readClaudeLocalConfig>
  resolvedSessionId: string | null
  usage: TurnUsage | null
  streamedAnyDelta: boolean
  accumulatedStepOutputTokens: number
  currentStepOutputTokens: number
  activeTools: Map<string, ToolCallMeta>
  exitPlanCaptured: boolean
  observedPrimaryModel: string | null
  effectiveConfiguredWindow: number | null
  taskTracker: ClaudeTaskFrameTracker
  subagentModelsSent: Set<string>
  steerReady: boolean
  inputWritten: boolean
  stopped: boolean
  settled: boolean
  interruptFallbackTimer: ReturnType<typeof setTimeout> | null
  cleanupAbort: (() => void) | null
  resolve: (res: {
    nativeSessionId: string | null
    usage: TurnUsage | null
    stopped: boolean
  }) => void
  reject: (err: Error) => void
}

interface PersistentClaudeSession {
  threadId: string
  cwd: string
  executablePath: string
  effort: EffortLevel | null
  modelId: string | null
  sdkPermissionMode: 'plan' | 'acceptEdits' | 'bypassPermissions'
  allowDangerouslySkipPermissions: boolean
  nativeSessionId: string | null
  initialized: boolean
  interrupting: boolean
  nextAfterCompaction: boolean
  checksContextWithoutQueueing: boolean
  modelEpoch: number
  observedContextWindow: number | null
  observedContextWindowSource: 'report' | 'result' | 'floor' | null
  observedWindowModel: string | null
  contextWindowProbedOnInit: boolean
  contextWindowProbedOnAssistant: boolean
  contextWindowProbeInFlight: boolean
  localCfg: ReturnType<typeof readClaudeLocalConfig>
  queue: ClaudeUserMessageQueue
  query: ClaudeQueryHandle
  abortController: AbortController
  activeTurn: ActiveClaudeTurn | null
  idleTimer: ReturnType<typeof setTimeout> | null
  closed: boolean
}

export class ClaudeSdkAdapter implements StructuredAgentAdapter {
  readonly providerId = 'claude' as const
  private readonly queryFn?: ClaudeSdkAdapterOptions['queryFn']
  private readonly probeFn?: () => Promise<ProviderProbeInfo>
  private readonly idleTimeoutMs: number
  private cachedProbe: ProviderProbeInfo | null = null
  private readonly sessionAlwaysAllowedTools = new Map<string, Set<string>>()
  private readonly persistentSessions = new Map<string, PersistentClaudeSession>()
  private promptSuggestionHandler:
    | ((threadId: string, suggestion: string | null) => void)
    | null = null

  constructor(options: ClaudeSdkAdapterOptions = {}) {
    this.queryFn = options.queryFn
    this.probeFn = options.probeFn
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_CLAUDE_IDLE_TIMEOUT_MS
  }

  setPromptSuggestionHandler(
    handler: (threadId: string, suggestion: string | null) => void
  ): void {
    this.promptSuggestionHandler = handler
  }

  async probe(): Promise<ProviderProbeInfo> {
    this.cachedProbe = this.probeFn ? await this.probeFn() : await probeProviderBinary('claude')
    return this.cachedProbe
  }

  async listModels(): Promise<ModelOption[]> {
    return readLocalClaudeModels()
  }

  private clearIdleTimer(session: PersistentClaudeSession): void {
    if (session.idleTimer) {
      clearTimeout(session.idleTimer)
      session.idleTimer = null
    }
  }

  private armIdleTimer(session: PersistentClaudeSession): void {
    this.clearIdleTimer(session)
    if (session.closed || session.activeTurn !== null || this.idleTimeoutMs <= 0) {
      return
    }
    session.idleTimer = setTimeout(() => {
      session.idleTimer = null
      if (session.activeTurn === null) {
        this.disposeSession(session)
      }
    }, this.idleTimeoutMs)
    session.idleTimer.unref?.()
  }

  private settleTurn(
    session: PersistentClaudeSession,
    outcome:
      | {
          ok: true
          result: { nativeSessionId: string | null; usage: TurnUsage | null; stopped: boolean }
        }
      | { ok: false; error: Error }
  ): void {
    const turn = session.activeTurn
    if (!turn || turn.settled) return
    turn.settled = true
    if (turn.handoffTimer) clearTimeout(turn.handoffTimer)
    for (const pending of turn.awaitingEcho.values()) {
      pending.reject(new Error('Claude 会话已结束，无法确认补充消息是否送达'))
    }
    turn.awaitingEcho.clear()
    if (turn.interruptFallbackTimer) {
      clearTimeout(turn.interruptFallbackTimer)
      turn.interruptFallbackTimer = null
    }
    turn.cleanupAbort?.()
    turn.cleanupAbort = null
    if (session.activeTurn === turn) {
      session.activeTurn = null
    }
    if (outcome.ok) {
      turn.resolve(outcome.result)
    } else {
      turn.reject(outcome.error)
    }
    this.armIdleTimer(session)
  }

  private resetSessionObservedWindow(session: PersistentClaudeSession): void {
    session.modelEpoch += 1
    session.observedContextWindow = null
    session.observedContextWindowSource = null
    session.observedWindowModel = null
    session.contextWindowProbedOnInit = false
    session.contextWindowProbedOnAssistant = false
    session.contextWindowProbeInFlight = false
  }

  private recordSessionObservedWindow(
    session: PersistentClaudeSession,
    windowTokens: number,
    source: 'report' | 'result' | 'floor'
  ): void {
    const effective = resolveEffectiveClaudeContextWindow({
      liveWindow: windowTokens,
      configuredWindow: session.activeTurn?.effectiveConfiguredWindow,
      contextTokens: session.activeTurn?.usage?.contextTokens
    })
    if (!effective) return
    if (
      effective === CLAUDE_DEFAULT_CONTEXT_WINDOW &&
      session.observedContextWindow !== null &&
      session.observedContextWindow > CLAUDE_DEFAULT_CONTEXT_WINDOW
    ) {
      return
    }
    if (
      source !== 'report' &&
      session.observedContextWindowSource === 'report' &&
      session.observedContextWindow !== null &&
      effective <= session.observedContextWindow
    ) {
      if (!session.observedWindowModel && session.activeTurn?.observedPrimaryModel) {
        session.observedWindowModel = stripModelWindowSuffix(
          session.activeTurn.observedPrimaryModel
        ).toLowerCase()
      }
      return
    }
    session.observedContextWindow = effective
    session.observedContextWindowSource = source
    if (session.activeTurn?.observedPrimaryModel) {
      session.observedWindowModel = stripModelWindowSuffix(
        session.activeTurn.observedPrimaryModel
      ).toLowerCase()
    }
    const turn = session.activeTurn
    if (turn && !turn.settled && turn.usage) {
      const nextWindow = resolveEffectiveClaudeContextWindow({
        liveWindow: session.observedContextWindow,
        configuredWindow: turn.effectiveConfiguredWindow,
        contextTokens: turn.usage.contextTokens
      })
      if (nextWindow !== undefined && nextWindow !== turn.usage.contextWindow) {
        turn.usage = { ...turn.usage, contextWindow: nextWindow }
        turn.request.callbacks.onUsage?.(turn.usage)
      }
    }
  }

  private async probeSessionContextWindow(
    session: PersistentClaudeSession,
    phase: 'init' | 'assistant'
  ): Promise<void> {
    if (
      session.closed ||
      !session.checksContextWithoutQueueing ||
      typeof session.query.getContextUsage !== 'function' ||
      session.contextWindowProbeInFlight ||
      session.observedContextWindow !== null
    ) {
      return
    }
    if (phase === 'init' && session.contextWindowProbedOnInit) return
    if (phase === 'assistant' && session.contextWindowProbedOnAssistant) return

    session.contextWindowProbeInFlight = true
    if (phase === 'init') {
      session.contextWindowProbedOnInit = true
    } else {
      session.contextWindowProbedOnAssistant = true
    }
    const epoch = session.modelEpoch
    let timer: ReturnType<typeof setTimeout> | null = null
    try {
      const answer = await Promise.race([
        session.query.getContextUsage({ detail: 'summary' }),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            reject(new Error('getContextUsage probe timed out'))
          }, CLAUDE_CONTEXT_USAGE_PROBE_TIMEOUT_MS)
          timer.unref?.()
        })
      ])
      if (!session.closed && session.modelEpoch === epoch) {
        const windowTokens = parseClaudeContextUsageWindow(answer)
        if (windowTokens !== null && windowTokens > 0) {
          this.recordSessionObservedWindow(session, windowTokens, 'report')
        }
      }
    } catch {
      // Best-effort probe must never disrupt or fail a turn.
    } finally {
      if (timer) clearTimeout(timer)
      if (session.modelEpoch === epoch) {
        session.contextWindowProbeInFlight = false
      }
    }
  }

  private disposeSession(session: PersistentClaudeSession, error?: Error): void {
    if (session.closed) return
    session.closed = true
    this.clearIdleTimer(session)
    if (this.persistentSessions.get(session.threadId) === session) {
      this.persistentSessions.delete(session.threadId)
    }
    const turn = session.activeTurn
    if (turn && !turn.settled) {
      if (turn.stopped || turn.request.signal.aborted) {
        this.settleTurn(session, {
          ok: true,
          result: {
            nativeSessionId: turn.resolvedSessionId ?? session.nativeSessionId,
            usage: turn.usage,
            stopped: true
          }
        })
      } else {
        this.settleTurn(session, {
          ok: false,
          error: error ?? new Error('Claude session closed')
        })
      }
    }
    if (error || turn) {
      session.queue.fail(error ?? new Error('Claude session closed'))
    } else {
      session.queue.end()
    }
    session.abortController.abort()
    try {
      session.query.close?.()
    } catch {
      // Ignore close errors
    }
  }

  private async createPersistentSession(input: {
    threadId: string
    cwd: string
    executablePath: string
    modelId: string | null
    effort: EffortLevel | null
    nativeSessionId: string | null
    forkFromParent?: { parentSessionId: string; checkpoint?: string | null }
    claudePerm: ReturnType<typeof resolveClaudePermissionConfig>
  }): Promise<PersistentClaudeSession> {
    const queryFn =
      this.queryFn ??
      ((await import('@anthropic-ai/claude-agent-sdk')).query as unknown as NonNullable<
        ClaudeSdkAdapterOptions['queryFn']
      >)

    const env: Record<string, string> = {}
    for (const [key, val] of Object.entries(buildSpawnEnv())) {
      if (typeof val === 'string') {
        env[key] = val
      }
    }
    // Strip parent Claude session markers so nested CLI invocations work cleanly
    delete env.CLAUDECODE
    delete env.CLAUDE_CODE_ENTRYPOINT

    const abortController = new AbortController()
    const queue = createClaudeUserMessageQueue()

    let session!: PersistentClaudeSession

    const options: Record<string, unknown> = {
      cwd: input.cwd,
      env,
      pathToClaudeCodeExecutable: input.executablePath,
      includePartialMessages: true,
      promptSuggestions: true,
      extraArgs: { 'replay-user-messages': null },
      abortController,
      permissionMode: input.claudePerm.sdkPermissionMode,
      ...(input.claudePerm.allowDangerouslySkipPermissions
        ? { allowDangerouslySkipPermissions: true }
        : {}),
      canUseTool: async (
        toolName: string,
        toolInput: Record<string, unknown>
      ): Promise<Record<string, unknown>> => {
        const turn = session.activeTurn
        if (!turn) {
          return { behavior: 'deny', message: '当前没有活跃的对话轮次' }
        }
        if (toolName === 'AskUserQuestion') {
          const parsedQuestions = parseClaudeQuestionTool(toolInput)
          if (parsedQuestions) {
            const meta: QuestionRequestMeta = {
              requestId: randomUUID(),
              questions: parsedQuestions.fields
            }
            const answers = await new Promise<QuestionAnswer[] | null>((resolve) => {
              turn.request.callbacks.onQuestionRequest(meta, resolve)
            })
            if (answers === null) {
              return {
                behavior: 'deny',
                message:
                  'The user dismissed these questions without answering. End your turn and wait for them.'
              }
            }
            const answersMap: Record<string, string | string[]> = {}
            for (let i = 0; i < parsedQuestions.fields.length; i++) {
              const field = parsedQuestions.fields[i]!
              const key = parsedQuestions.keys[i]!
              const answer = answers.find((entry) => entry.questionId === field.id)
              if (!answer) continue
              const selectedLabels = answer.optionIds
                .map((optId) => field.options.find((opt) => opt.id === optId)?.label)
                .filter((lbl): lbl is string => Boolean(lbl))
              const other = answer.otherText?.trim()
              if (selectedLabels.length === 0 && !other) continue
              if (field.multiSelect) {
                answersMap[key] = [...selectedLabels, ...(other ? [other] : [])]
              } else {
                const value = other || selectedLabels[0]
                if (value) answersMap[key] = value
              }
            }
            if (Object.keys(answersMap).length === 0) {
              return {
                behavior: 'deny',
                message:
                  'The user dismissed these questions without answering. End your turn and wait for them.'
              }
            }
            return {
              behavior: 'allow',
              updatedInput: { ...toolInput, answers: answersMap }
            }
          }
        }
        if (turn.claudePerm.effectiveMode === 'read_only') {
          if (toolName === 'ExitPlanMode') {
            if (!turn.exitPlanCaptured) {
              const planUpdate = mapClaudeToolUseToPlan(toolName, toolInput)
              if (planUpdate) {
                turn.request.callbacks.onPlanUpdate?.(planUpdate)
              }
              turn.exitPlanCaptured = true
            }
            return {
              behavior: 'deny',
              message:
                'Plan has been captured and received by Workbench. Read-only mode is active; please end your turn now without modifying files or calling ExitPlanMode again.'
            }
          }
          if (isClaudeMutatingTool(toolName) || toolName === 'Bash') {
            return {
              behavior: 'deny',
              message:
                'Read-only mode is active. Do not modify files or execute commands; summarize your analysis or plan instead.'
            }
          }
          return { behavior: 'allow', updatedInput: toolInput }
        }
        if (turn.claudePerm.effectiveMode === 'full_access') {
          return { behavior: 'allow', updatedInput: toolInput }
        }
        if (turn.allowedForThread.has(toolName)) {
          return { behavior: 'allow', updatedInput: toolInput }
        }
        const command = typeof toolInput.command === 'string' ? toolInput.command : undefined
        if (toolName !== 'Bash' || !isHighRiskShellCommand(command)) {
          return { behavior: 'allow', updatedInput: toolInput }
        }
        const summary = summarizeClaudeToolInput(toolName, toolInput)
        const requestId = randomUUID()
        const approval: ApprovalMeta = {
          requestId,
          toolName,
          title: `允许 Claude 执行 ${summary.title}`,
          command: summary.command,
          cwd: turn.request.cwd,
          options: [
            { id: 'allow_once', label: '允许一次', kind: 'allow_once' },
            { id: 'allow_always', label: '本会话始终允许此类操作', kind: 'allow_always' },
            { id: 'deny', label: '拒绝', kind: 'deny' }
          ]
        }

        const chosen = await new Promise<string>((resolve) => {
          turn.request.callbacks.onApprovalRequest(approval, resolve)
        })

        if (chosen === 'allow_always') {
          turn.allowedForThread.add(toolName)
          return { behavior: 'allow', updatedInput: toolInput }
        }
        if (chosen === 'allow_once') {
          return { behavior: 'allow', updatedInput: toolInput }
        }
        return { behavior: 'deny', message: '用户拒绝了此工具调用' }
      }
    }

    if (input.modelId && input.modelId !== 'default') {
      options.model = input.modelId
    }
    if (input.effort) {
      options.effort = input.effort
    }
    if (input.forkFromParent) {
      // Contract §12.5 (D29): SDK 0.3.346 `resume` + `forkSession: true` + `resumeSessionAt`
      options.resume = input.forkFromParent.parentSessionId
      options.forkSession = true
      if (input.forkFromParent.checkpoint) {
        options.resumeSessionAt = input.forkFromParent.checkpoint
      }
    } else if (input.nativeSessionId) {
      options.resume = input.nativeSessionId
    }

    const query = queryFn({
      prompt: queue.messages,
      options
    })

    session = {
      threadId: input.threadId,
      cwd: input.cwd,
      executablePath: input.executablePath,
      effort: input.effort,
      modelId: input.modelId,
      sdkPermissionMode: input.claudePerm.sdkPermissionMode,
      allowDangerouslySkipPermissions: input.claudePerm.allowDangerouslySkipPermissions,
      nativeSessionId: input.nativeSessionId,
      initialized: false,
      interrupting: false,
      nextAfterCompaction: false,
      checksContextWithoutQueueing: false,
      modelEpoch: 0,
      observedContextWindow: null,
      observedContextWindowSource: null,
      observedWindowModel: null,
      contextWindowProbedOnInit: false,
      contextWindowProbedOnAssistant: false,
      contextWindowProbeInFlight: false,
      localCfg: readClaudeLocalConfig(),
      queue,
      query,
      abortController,
      activeTurn: null,
      idleTimer: null,
      closed: false
    }
    this.persistentSessions.set(input.threadId, session)
    void this.pumpSession(session)
    return session
  }

  private observeInputReceipt(
    session: PersistentClaudeSession,
    turn: ActiveClaudeTurn,
    msg: Record<string, unknown>
  ): boolean {
    if (msg.type === 'command_lifecycle' && typeof msg.command_uuid === 'string') {
      const pending = turn.awaitingEcho.get(msg.command_uuid)
      if (pending && (msg.state === 'cancelled' || msg.state === 'discarded' || msg.state === 'refused')) {
        const error = new Error('Claude 未确认补充消息')
        turn.awaitingEcho.delete(msg.command_uuid)
        pending.reject(error)
        // The interrupted step already ended and the replacement will not run.
        if (turn.handoffTimer && !turn.awaitingEcho.size) this.disposeSession(session, error)
      }
      return false
    }
    if (msg.type !== 'user' && msg.type !== 'assistant' && msg.type !== 'stream_event' && msg.type !== 'result') {
      return true
    }
    if (!msg.user_message_uuid && !msg.user_message_uuids && msg.type !== 'user') return true
    const ids: string[] = Array.isArray(msg.user_message_uuids)
      ? msg.user_message_uuids.filter(id => typeof id === 'string' && id.length)
      : []
    if (typeof msg.user_message_uuid === 'string' && msg.user_message_uuid) ids.push(msg.user_message_uuid)
    if (!ids.length && msg.type === 'user' && typeof msg.uuid === 'string' && turn.awaitingEcho.has(msg.uuid)) {
      ids.push(msg.uuid)
    }
    // A delayed reply for a previous input must not complete the next turn on a warm session.
    if (ids.length && !ids.some(id => turn.sentUuids.has(id))) return false
    for (const id of ids) {
      const pending = turn.awaitingEcho.get(id)
      if (!pending) continue
      turn.awaitingEcho.delete(id)
      if (msg.type === 'result' && msg.terminal_reason === 'aborted_streaming' && msg.user_message_uuid === id) {
        pending.reject(new Error('Claude 在处理补充消息前已停止'))
      } else {
        pending.resolve()
      }
    }
    if (turn.handoffTimer && !turn.awaitingEcho.size) {
      clearTimeout(turn.handoffTimer)
      turn.handoffTimer = null
    }
    return true
  }

  private async pumpSession(session: PersistentClaudeSession): Promise<void> {
    try {
      for await (const rawMessage of session.query) {
        const msg = asRecord(rawMessage)
        if (!msg) continue

        const msgType = typeof msg.type === 'string' ? msg.type : ''
        const parentToolUseId = readNonEmptyString(msg.parent_tool_use_id)

        // Upstream Claude Code emits `prompt_suggestion` after `result` settles the turn.
        if (msgType === 'prompt_suggestion' && !parentToolUseId) {
          const sessionId = readNonEmptyString(msg.session_id)
          if (sessionId && session.nativeSessionId && sessionId !== session.nativeSessionId) {
            continue
          }
          if (session.activeTurn && !session.activeTurn.settled) {
            continue
          }
          const suggestion = readNonEmptyString(msg.suggestion)
          if (suggestion) {
            this.promptSuggestionHandler?.(session.threadId, suggestion)
          }
          continue
        }

        const turn = session.activeTurn
        if (!turn || turn.settled) continue

        if (!parentToolUseId) {
          const sessionId = readNonEmptyString(msg.session_id)
          const isInit = msgType === 'system' && msg.subtype === 'init'
          if (!isInit && session.initialized && sessionId && turn.resolvedSessionId && sessionId !== turn.resolvedSessionId) {
            continue
          }
          if (!this.observeInputReceipt(session, turn, msg)) continue
          if (sessionId && sessionId !== turn.resolvedSessionId) {
            session.nativeSessionId = sessionId
            turn.resolvedSessionId = sessionId
            turn.request.callbacks.onSessionId?.(sessionId)
          }
          if (isInit) {
            session.nextAfterCompaction = nextAfterCompaction(msg.claude_code_version)
            session.checksContextWithoutQueueing = checksContextWithoutQueueing(
              msg.claude_code_version
            )
          }
          if (turn.handoffTimer && msgType === 'system' && msg.subtype === 'session_state_changed' && msg.state === 'idle') {
            this.disposeSession(session, new Error('Claude 已空闲，未确认补充消息'))
            return
          }
          if (msgType === 'system' && msg.subtype === 'status') {
            turn.compacting = msg.status === 'compacting'
          }
          if (!session.initialized && (isInit || msgType === 'stream_event' || msgType === 'assistant')) {
            session.initialized = true
            turn.steerReady = true
            turn.request.callbacks.onPhaseChange?.('waiting_model')
            turn.request.callbacks.onSteerReady?.()
          }
        }

        const syncObservedModel = (candidateModel: unknown): void => {
          if (typeof candidateModel !== 'string' || !candidateModel.trim()) return
          const trimmedModel = candidateModel.trim()
          const lowerModel = trimmedModel.toLowerCase()
          if (lowerModel === '<synthetic>') return
          const normalizedConcrete =
            lowerModel.startsWith('claude-') && !lowerModel.includes('haiku')
              ? stripModelWindowSuffix(lowerModel)
              : null
          if (
            normalizedConcrete &&
            session.observedWindowModel &&
            session.observedWindowModel !== normalizedConcrete
          ) {
            this.resetSessionObservedWindow(session)
          }
          if (!turn.observedPrimaryModel || !lowerModel.includes('haiku')) {
            turn.observedPrimaryModel = trimmedModel
          }
          const specWin = parseContextWindowFromModelSpec(trimmedModel)
          if (specWin && (!turn.effectiveConfiguredWindow || specWin > turn.effectiveConfiguredWindow)) {
            turn.effectiveConfiguredWindow = specWin
            return
          }
          if (!turn.effectiveConfiguredWindow) {
            turn.effectiveConfiguredWindow = resolveConfiguredClaudeContextWindow(
              trimmedModel,
              turn.localCfg.env,
              turn.localCfg.defaultSettingModel
            )
          }
        }

        if (msgType === 'system') {
          for (const frame of turn.taskTracker.handle(msg)) {
            if (frame.kind === 'subagent') {
              turn.request.callbacks.onSubagentUpdate?.({
                toolUseId: frame.toolUseId,
                patch: frame.patch
              })
            } else {
              turn.request.callbacks.onBackgroundTasks?.(frame.tasks)
            }
          }
          if (!parentToolUseId) {
            syncObservedModel(msg.model)
            if (msg.subtype === 'init' && session.observedContextWindow === null) {
              void this.probeSessionContextWindow(session, 'init')
            }
          }
          continue
        }

        if (msgType === 'stream_event') {
          // Subagent partials must never leak into the main reply text.
          if (parentToolUseId) continue
          const event = asRecord(msg.event)
          const eventType = typeof event?.type === 'string' ? event.type : ''
          const frameTtftMs =
            typeof msg.ttft_ms === 'number' && Number.isFinite(msg.ttft_ms) && msg.ttft_ms > 0
              ? msg.ttft_ms
              : undefined
          if (eventType === 'message_start') {
            turn.currentStepOutputTokens = 0
            turn.request.callbacks.onApiStepEvent?.({ phase: 'start', ttftMs: frameTtftMs })
          } else if (eventType === 'content_block_delta') {
            if (frameTtftMs !== undefined) {
              turn.request.callbacks.onStreamActivity?.(0, { ttftMs: frameTtftMs })
            }
            const delta = asRecord(event?.delta)
            const deltaType = typeof delta?.type === 'string' ? delta.type : ''
            if (deltaType === 'text_delta' && typeof delta?.text === 'string') {
              turn.streamedAnyDelta = true
              turn.request.callbacks.onTextDelta(delta.text)
            } else if (deltaType === 'thinking_delta' && typeof delta?.thinking === 'string') {
              turn.request.callbacks.onThinkingDelta(delta.thinking)
            } else if (deltaType === 'input_json_delta' && typeof delta?.partial_json === 'string') {
              turn.request.callbacks.onStreamActivity?.(delta.partial_json.length)
            }
          } else if (eventType === 'message_delta') {
            const evUsage = asRecord(event?.usage)
            const stepOut =
              typeof evUsage?.output_tokens === 'number' && evUsage.output_tokens > 0
                ? evUsage.output_tokens
                : undefined
            if (stepOut !== undefined && stepOut > turn.currentStepOutputTokens) {
              turn.currentStepOutputTokens = stepOut
            }
          } else if (eventType === 'message_stop') {
            turn.accumulatedStepOutputTokens += turn.currentStepOutputTokens
            turn.currentStepOutputTokens = 0
            turn.request.callbacks.onApiStepEvent?.({ phase: 'end' })
          }
          continue
        }

        if (msgType === 'assistant' && parentToolUseId) {
          // A subagent's own step: surface its tool calls (nested under the spawner) and model,
          // but keep its text, usage and model out of the main turn's reply and context meter.
          const inner = asRecord(msg.message)
          const subagentModel = readNonEmptyString(inner?.model)
          if (
            subagentModel &&
            subagentModel !== '<synthetic>' &&
            !turn.subagentModelsSent.has(parentToolUseId)
          ) {
            turn.subagentModelsSent.add(parentToolUseId)
            turn.request.callbacks.onSubagentUpdate?.({
              toolUseId: parentToolUseId,
              patch: { model: subagentModel }
            })
          }
          const content = Array.isArray(inner?.content) ? inner.content : []
          for (const block of content) {
            const b = asRecord(block)
            if (b?.type !== 'tool_use') continue
            const meta = this.buildToolCallMeta(b, parentToolUseId)
            turn.activeTools.set(meta.toolCallId!, meta)
            turn.request.callbacks.onToolCall({ ...meta, status: 'running' })
          }
          continue
        }

        if (msgType === 'assistant') {
          turn.checkpoint = readNonEmptyString(msg.uuid)
          const inner = asRecord(msg.message)
          syncObservedModel(inner?.model)
          if (session.observedContextWindow === null) {
            void this.probeSessionContextWindow(session, 'assistant')
          }
          const msgUsage = asRecord(inner?.usage)
          if (msgUsage) {
            turn.usage = parseClaudeAssistantUsage(msgUsage, turn.usage)
            const stepReportedOut =
              typeof msgUsage.output_tokens === 'number' && msgUsage.output_tokens > 0
                ? msgUsage.output_tokens
                : 0
            if (stepReportedOut > turn.currentStepOutputTokens) {
              turn.currentStepOutputTokens = stepReportedOut
            }
            const totalStreamedStepOut =
              turn.accumulatedStepOutputTokens + turn.currentStepOutputTokens
            if (totalStreamedStepOut > (turn.usage.outputTokens ?? 0)) {
              turn.usage = { ...turn.usage, outputTokens: totalStreamedStepOut }
            }
            const resolvedWindow = resolveEffectiveClaudeContextWindow({
              liveWindow: turn.usage.contextWindow ?? session.observedContextWindow,
              configuredWindow: turn.effectiveConfiguredWindow,
              contextTokens: turn.usage.contextTokens
            })
            if (resolvedWindow !== undefined) {
              if (
                session.observedContextWindow === null &&
                turn.usage.contextTokens !== undefined &&
                turn.usage.contextTokens > CLAUDE_DEFAULT_CONTEXT_WINDOW &&
                resolvedWindow > CLAUDE_DEFAULT_CONTEXT_WINDOW
              ) {
                session.observedContextWindow = resolvedWindow
                session.observedContextWindowSource = 'floor'
                if (turn.observedPrimaryModel) {
                  session.observedWindowModel = stripModelWindowSuffix(
                    turn.observedPrimaryModel
                  ).toLowerCase()
                }
              }
              turn.usage = { ...turn.usage, contextWindow: resolvedWindow }
            }
            turn.request.callbacks.onUsage?.(turn.usage)
          }
          const content = Array.isArray(inner?.content) ? inner.content : []
          for (const block of content) {
            const b = asRecord(block)
            if (!b) continue
            if (b.type === 'text' && typeof b.text === 'string' && !turn.streamedAnyDelta) {
              turn.request.callbacks.onTextDelta(b.text)
            } else if (b.type === 'tool_use') {
              const meta = this.buildToolCallMeta(b)
              turn.activeTools.set(meta.toolCallId!, meta)
              turn.request.callbacks.onToolCall({ ...meta, status: 'running' })
              const planUpdate = mapClaudeToolUseToPlan(meta.toolName, b.input)
              if (planUpdate) {
                if (planUpdate.source === 'claude_exit_plan') {
                  if (!turn.exitPlanCaptured) {
                    turn.exitPlanCaptured = true
                    turn.request.callbacks.onPlanUpdate?.(planUpdate)
                  }
                } else {
                  turn.request.callbacks.onPlanUpdate?.(planUpdate)
                }
              }
            }
          }
          // Reset partial delta flag between assistant turns inside a multi-tool loop
          turn.streamedAnyDelta = false
          continue
        }

        if (msgType === 'user') {
          // Tool results appear as user message blocks in Claude stream-json
          const inner = asRecord(msg.message)
          const content = Array.isArray(inner?.content) ? inner.content : []
          for (const block of content) {
            const b = asRecord(block)
            if (b?.type === 'tool_result' && typeof b.tool_use_id === 'string') {
              const existing = turn.activeTools.get(b.tool_use_id)
              if (existing) {
                let outputText = ''
                if (typeof b.content === 'string') {
                  outputText = b.content
                } else if (Array.isArray(b.content)) {
                  outputText = b.content
                    .map((item) => {
                      const rec = asRecord(item)
                      return typeof rec?.text === 'string' ? rec.text : ''
                    })
                    .filter(Boolean)
                    .join('\n')
                }
                const isError = b.is_error === true
                if (existing.subagent) {
                  outputText = stripClaudeSubagentHandBack(outputText)
                }
                const updated: ToolCallMeta = {
                  ...existing,
                  output: outputText.slice(0, 12_000) || undefined
                }
                turn.activeTools.set(b.tool_use_id, updated)
                turn.request.callbacks.onToolCall({
                  ...updated,
                  status: isError ? 'error' : 'completed'
                })
              }
            }
          }
          continue
        }

        if (msgType === 'result') {
          // Only the root result belongs to this turn; a subagent's result never ends or fails it.
          if (parentToolUseId) continue
          const resultConfiguredWindow =
            session.observedContextWindowSource === 'report' &&
            session.observedContextWindow !== null &&
            session.observedContextWindow > CLAUDE_DEFAULT_CONTEXT_WINDOW
              ? Math.max(session.observedContextWindow, turn.effectiveConfiguredWindow ?? 0)
              : turn.effectiveConfiguredWindow
          const parsedResultUsage = parseClaudeResultUsage(msg, turn.usage, {
            primaryModel: turn.observedPrimaryModel ?? turn.request.modelId,
            configuredContextWindow: resultConfiguredWindow
          })
          if (parsedResultUsage) {
            const totalStepOut = turn.accumulatedStepOutputTokens + turn.currentStepOutputTokens
            turn.usage =
              totalStepOut > (parsedResultUsage.outputTokens ?? 0)
                ? { ...parsedResultUsage, outputTokens: totalStepOut }
                : parsedResultUsage
            if (turn.usage.contextWindow && turn.usage.contextWindow > 0) {
              this.recordSessionObservedWindow(session, turn.usage.contextWindow, 'result')
            }
            turn.request.callbacks.onUsage?.(turn.usage)
          }
          const stopped = turn.stopped || turn.request.signal.aborted
          const cutShort = msg.terminal_reason === 'aborted_streaming' || msg.terminal_reason === 'aborted_tools'
          if (!stopped && turn.awaitingEcho.size && (cutShort || msg.is_error !== true)) {
            // A priority 'now' message can end the prior step before Claude echoes the new input.
            // Keep the same Studio turn open, including when a completed result raced the write.
            turn.checkpoint = undefined
            turn.compacting = false
            turn.streamedAnyDelta = false
            turn.handoffTimer ??= setTimeout(() => {
              if (session.activeTurn === turn && turn.awaitingEcho.size) {
                this.disposeSession(session, new Error('Claude 未确认补充消息，已断开会话以防串轮'))
              }
            }, CLAUDE_STEER_HANDOFF_TIMEOUT_MS)
            turn.handoffTimer.unref?.()
            continue
          }
          if (!stopped && msg.is_error === true) {
            const errorsText = Array.isArray(msg.errors)
              ? msg.errors
                  .filter((e): e is string => typeof e === 'string' && e.trim().length > 0)
                  .join('; ')
              : ''
            const error = new Error(readNonEmptyString(msg.result) ?? (errorsText || 'Claude 执行失败'))
            if (turn.awaitingEcho.size) this.disposeSession(session, error)
            else this.settleTurn(session, { ok: false, error })
          } else {
            if (!stopped && turn.checkpoint) turn.request.callbacks.onCheckpoint?.(turn.checkpoint)
            this.settleTurn(session, {
              ok: true,
              result: {
                nativeSessionId: turn.resolvedSessionId ?? session.nativeSessionId,
                usage: turn.usage,
                stopped
              }
            })
          }
        }
      }

      this.disposeSession(session, new Error('Claude session ended unexpectedly'))
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err))
      this.disposeSession(session, error)
    }
  }

  async steerTurn(input: SteerTurnInput): Promise<'accepted' | 'unavailable'> {
    const session = this.persistentSessions.get(input.threadId)
    const turn = session?.activeTurn
    if (!session || session.closed || !turn || !turn.steerReady || turn.stopped || turn.settled) {
      return 'unavailable'
    }
    if (turn.sentUuids.has(input.clientMessageId)) {
      throw new Error('Claude 补充消息已提交，请勿重复发送')
    }
    const message = claudeUserMessage(input, session.nativeSessionId, input.clientMessageId)
    message.priority = turn.compacting && session.nextAfterCompaction ? 'next' : 'now'
    turn.checkpoint = undefined
    turn.sentUuids.add(input.clientMessageId)
    // The SDK consuming the input iterator only proves a write, not delivery to the turn.
    await new Promise<void>((resolve, reject) => {
      turn.awaitingEcho.set(input.clientMessageId, { resolve, reject })
      void session.queue.push(message).catch((error) => {
        if (session.activeTurn === turn && turn.awaitingEcho.has(input.clientMessageId)) {
          this.disposeSession(session, error instanceof Error ? error : new Error(String(error)))
        }
      })
    })
    return 'accepted'
  }

  async forkSession(input: { cwd: string; nativeSessionId: string; checkpoint: string }): Promise<string> {
    if (!input.checkpoint.trim()) throw new Error('Claude 分支缺少消息位置')
    const { forkSession } = await import('@anthropic-ai/claude-agent-sdk')
    const { sessionId } = await forkSession(input.nativeSessionId, {
      dir: input.cwd,
      upToMessageId: input.checkpoint
    })
    if (!sessionId || sessionId === input.nativeSessionId) throw new Error('Claude 未创建独立会话')
    return sessionId
  }

  async runTurn(request: AdapterRunTurnRequest): Promise<{
    nativeSessionId: string | null
    usage: TurnUsage | null
    stopped: boolean
  }> {
    try {
      return await this.executeTurn(request)
    } catch (err) {
      // Upstream orca `claude-fork-resume-fallback.ts` (Contract §12.5, D29):
      // If resuming a forked session fails because the fork transcript is missing,
      // re-fork ONCE from the recorded parent session + checkpoint.
      if (
        !request.signal.aborted &&
        request.nativeSessionId &&
        request.forkParentNativeSessionId &&
        request.forkParentNativeSessionId !== request.nativeSessionId &&
        isClaudeSessionNotFoundError(err)
      ) {
        const failedSession = this.persistentSessions.get(request.threadId)
        if (failedSession) {
          this.disposeSession(failedSession)
        }
        try {
          return await this.executeTurn(request, {
            parentSessionId: request.forkParentNativeSessionId,
            checkpoint: request.forkCheckpoint ?? null
          })
        } catch (retryErr) {
          const msg = retryErr instanceof Error ? retryErr.message : String(retryErr)
          throw new ClaudeForkUnrecoverableError(
            `Claude fork session recovery failed: ${msg}`,
            retryErr
          )
        }
      }
      throw err
    }
  }

  private async executeTurn(
    request: AdapterRunTurnRequest,
    forkFromParent?: { parentSessionId: string; checkpoint?: string | null }
  ): Promise<{
    nativeSessionId: string | null
    usage: TurnUsage | null
    stopped: boolean
  }> {
    const probe = this.cachedProbe ?? (await this.probe())
    if (request.signal.aborted) {
      return { nativeSessionId: request.nativeSessionId, stopped: true, usage: null }
    }
    if (!probe.installed || !probe.executablePath) {
      throw new Error(`${probe.name} CLI (${probe.command}) 未安装。${probe.installHint}`)
    }

    const claudePerm = resolveClaudePermissionConfig({
      executionMode: request.executionMode,
      permissionMode: request.permissionMode
    })
    const requestedEffort = request.effort ?? null
    const requestedModelId = request.modelId ?? null

    let session = this.persistentSessions.get(request.threadId)
    if (session?.activeTurn) throw new Error('Claude 已有进行中的回合')
    let canReuse =
      !forkFromParent &&
      session !== undefined &&
      !session.closed &&
      !session.interrupting &&
      session.cwd === request.cwd &&
      session.executablePath === probe.executablePath &&
      session.effort === requestedEffort &&
      session.nativeSessionId === request.nativeSessionId &&
      claudePerm.allowDangerouslySkipPermissions === session.allowDangerouslySkipPermissions

    if (canReuse && session) {
      this.clearIdleTimer(session)
      if (session.sdkPermissionMode !== claudePerm.sdkPermissionMode) {
        if (typeof session.query.setPermissionMode === 'function') {
          try {
            const reply = asRecord(await session.query.setPermissionMode(claudePerm.sdkPermissionMode))
            if (reply?.mode != null && reply.mode !== claudePerm.sdkPermissionMode) {
              canReuse = false
            } else {
              session.sdkPermissionMode = claudePerm.sdkPermissionMode
            }
          } catch {
            canReuse = false
          }
        } else {
          canReuse = false
        }
      }
      if (canReuse && session.modelId !== requestedModelId) {
        if (typeof session.query.setModel === 'function') {
          try {
            await session.query.setModel(
              requestedModelId && requestedModelId !== 'default' ? requestedModelId : undefined
            )
            session.modelId = requestedModelId
            this.resetSessionObservedWindow(session)
            if (session.checksContextWithoutQueueing) {
              void this.probeSessionContextWindow(session, 'init')
            }
          } catch {
            canReuse = false
          }
        } else {
          canReuse = false
        }
      }
    }

    if (request.signal.aborted) {
      if (session) this.armIdleTimer(session)
      return { nativeSessionId: request.nativeSessionId, stopped: true, usage: null }
    }
    if (!canReuse || !session) {
      if (session) {
        this.disposeSession(session)
      }
      request.callbacks.onPhaseChange?.('connecting')
      session = await this.createPersistentSession({
        threadId: request.threadId,
        cwd: request.cwd,
        executablePath: probe.executablePath,
        modelId: requestedModelId,
        effort: requestedEffort,
        nativeSessionId: forkFromParent ? null : request.nativeSessionId,
        ...(forkFromParent ? { forkFromParent } : {}),
        claudePerm
      })
    }

    if (request.signal.aborted) {
      this.disposeSession(session)
      return { nativeSessionId: request.nativeSessionId, stopped: true, usage: null }
    }
    if (session.closed) throw new Error('Claude session ended before delivery')
    const uuid = randomUUID()
    const userMessage = claudeUserMessage(request, session.nativeSessionId, uuid)
    const localCfg = session.localCfg
    const baseConfiguredWindow = resolveConfiguredClaudeContextWindow(
      request.modelId,
      localCfg.env,
      localCfg.defaultSettingModel
    )
    const allowedForThread =
      this.sessionAlwaysAllowedTools.get(request.threadId) ?? new Set<string>()
    this.sessionAlwaysAllowedTools.set(request.threadId, allowedForThread)

    let turnResolve!: (res: {
      nativeSessionId: string | null
      usage: TurnUsage | null
      stopped: boolean
    }) => void
    let turnReject!: (err: Error) => void
    const turnPromise = new Promise<{
      nativeSessionId: string | null
      usage: TurnUsage | null
      stopped: boolean
    }>((res, rej) => {
      turnResolve = res
      turnReject = rej
    })

    const activeTurn: ActiveClaudeTurn = {
      sentUuids: new Set([uuid]),
      awaitingEcho: new Map(),
      handoffTimer: null,
      compacting: false,
      request,
      claudePerm,
      allowedForThread,
      localCfg,
      resolvedSessionId: session.nativeSessionId ?? request.nativeSessionId,
      usage: null,
      streamedAnyDelta: false,
      accumulatedStepOutputTokens: 0,
      currentStepOutputTokens: 0,
      activeTools: new Map(),
      exitPlanCaptured: false,
      observedPrimaryModel: null,
      effectiveConfiguredWindow: baseConfiguredWindow,
      taskTracker: new ClaudeTaskFrameTracker(),
      subagentModelsSent: new Set(),
      steerReady: session.initialized,
      inputWritten: false,
      stopped: false,
      settled: false,
      interruptFallbackTimer: null,
      cleanupAbort: null,
      resolve: turnResolve,
      reject: turnReject
    }

    const current = session
    const onAbort = (): void => {
      activeTurn.stopped = true
      // interrupt() alone can leave unconsumed prompts running after Stop.
      if (activeTurn.awaitingEcho.size || !activeTurn.steerReady || !activeTurn.inputWritten) {
        this.disposeSession(current)
        return
      }
      if (typeof current.query.interrupt === 'function') {
        current.interrupting = true
        void current.query.interrupt().then((receipt) => {
          const queued = asRecord(receipt)?.still_queued
          if (Array.isArray(queued) && queued.some(id => activeTurn.sentUuids.has(id))) {
            this.disposeSession(current)
          } else {
            current.interrupting = false
          }
        }, () => this.disposeSession(current))
      } else {
        this.disposeSession(current)
        return
      }
      if (!activeTurn.interruptFallbackTimer && !activeTurn.settled) {
        activeTurn.interruptFallbackTimer = setTimeout(() => {
          activeTurn.interruptFallbackTimer = null
          if (!activeTurn.settled) {
            this.disposeSession(current)
          }
        }, CLAUDE_INTERRUPT_FALLBACK_MS)
        activeTurn.interruptFallbackTimer.unref?.()
      }
    }
    request.signal.addEventListener('abort', onAbort, { once: true })
    activeTurn.cleanupAbort = () => {
      request.signal.removeEventListener('abort', onAbort)
    }

    current.activeTurn = activeTurn
    void current.queue.push(userMessage).then(
      () => { activeTurn.inputWritten = true },
      (err) => {
        if (current.activeTurn === activeTurn) {
          this.disposeSession(current, err instanceof Error ? err : new Error(String(err)))
        }
      }
    )

    if (session.initialized) {
      request.callbacks.onPhaseChange?.('waiting_model')
      request.callbacks.onSteerReady?.()
    }

    return turnPromise
  }

  private buildToolCallMeta(block: Record<string, unknown>, parentToolUseId?: string): ToolCallMeta {
    const id = typeof block.id === 'string' ? block.id : randomUUID()
    const toolName = typeof block.name === 'string' ? block.name : 'Tool'
    const input = asRecord(block.input) ?? {}
    const parent = parentToolUseId ? { parentToolUseId } : {}
    if (isClaudeSubagentTool(toolName)) {
      const spawn = describeClaudeSubagentSpawn(input)
      return {
        toolCallId: id,
        toolName,
        title: spawn.title,
        kind: 'other',
        inputSummary: spawn.inputSummary,
        subagent: readClaudeSubagentSpawn(input),
        ...parent
      }
    }
    const summary = summarizeClaudeToolInput(toolName, input)
    return {
      toolCallId: id,
      toolName,
      title: summary.title,
      kind: classifyClaudeToolKind(toolName),
      command: summary.command,
      filePath: summary.filePath,
      inputSummary: summary.inputSummary,
      ...parent
    }
  }

  async stopTask(threadId: string, taskId: string): Promise<boolean> {
    const query = this.persistentSessions.get(threadId)?.query
    if (!query?.stopTask) return false
    try {
      await query.stopTask(taskId)
      return true
    } catch {
      return false
    }
  }

  async disposeThread(threadId: string): Promise<void> {
    this.sessionAlwaysAllowedTools.delete(threadId)
    const session = this.persistentSessions.get(threadId)
    if (session) {
      this.disposeSession(session)
    }
  }

  async disposeAll(): Promise<void> {
    this.sessionAlwaysAllowedTools.clear()
    for (const session of [...this.persistentSessions.values()]) {
      this.disposeSession(session)
    }
  }
}
