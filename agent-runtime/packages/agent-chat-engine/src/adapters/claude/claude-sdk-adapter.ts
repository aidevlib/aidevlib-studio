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
  type StructuredAgentAdapter
} from '../adapter-contract.js'

export { isHighRiskShellCommand }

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
      const parsed = JSON.parse(readFileSync(settingsPath, 'utf8')) as {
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

  let contextWindow = prev?.contextWindow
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
      const matchesPrimary =
        Boolean(primaryLower) &&
        (keyLower === primaryLower ||
          keyStripped === primaryStripped ||
          keyLower.includes(primaryStripped))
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
      contextWindow = bestWindow
    }
  }

  const configuredWindow = options?.configuredContextWindow
  if (
    configuredWindow &&
    configuredWindow > 0 &&
    (contextWindow === undefined ||
      (contextWindow === CLAUDE_DEFAULT_CONTEXT_WINDOW &&
        configuredWindow > CLAUDE_DEFAULT_CONTEXT_WINDOW))
  ) {
    contextWindow = configuredWindow
  }

  if (!usageRec && contextWindow === undefined) {
    return prev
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
  toolUseId?: string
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
    return this.tasks.get(taskId)?.toolUseId
  }

  private track(taskId: string): TrackedClaudeTask {
    let task = this.tasks.get(taskId)
    if (!task) {
      task = { backgrounded: false, ignored: false, terminal: false }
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
    if (task && frameToolUseId) task.toolUseId = frameToolUseId
    const toolUseId = frameToolUseId ?? task?.toolUseId
    if (task?.ignored) return []

    let patch: Partial<SubagentMeta> | null = null
    const idPatch = taskId ? { taskId } : {}

    if (subtype === 'task_started') {
      if (task && (msg.ambient === true || msg.skip_transcript === true)) {
        task.ignored = true
        return []
      }
      // A start after the task already ended is a late frame.
      if (task?.terminal) return []
      if (task && typeof msg.is_backgrounded === 'boolean') task.backgrounded = msg.is_backgrounded
      const description = readNonEmptyString(msg.description)
      const subagentType = readTaskAgentName(msg)
      patch = {
        ...idPatch,
        status: 'running',
        ...(description ? { description } : {}),
        ...(subagentType ? { subagentType } : {}),
        ...(typeof msg.is_backgrounded === 'boolean' ? { isBackgrounded: msg.is_backgrounded } : {})
      }
    } else if (subtype === 'task_progress') {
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
      const toolUseId = this.tasks.get(taskId)?.toolUseId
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

export class ClaudeSdkAdapter implements StructuredAgentAdapter {
  readonly providerId = 'claude' as const
  private cachedProbe: ProviderProbeInfo | null = null
  private readonly sessionAlwaysAllowedTools = new Map<string, Set<string>>()
  private readonly activeQueries = new Map<string, { stopTask?: (taskId: string) => Promise<void> }>()

  async probe(): Promise<ProviderProbeInfo> {
    this.cachedProbe = await probeProviderBinary('claude')
    return this.cachedProbe
  }

  async listModels(): Promise<ModelOption[]> {
    return readLocalClaudeModels()
  }

  async runTurn(request: AdapterRunTurnRequest): Promise<{
    nativeSessionId: string | null
    usage: TurnUsage | null
    stopped: boolean
  }> {
    const probe = this.cachedProbe ?? (await this.probe())
    if (!probe.installed || !probe.executablePath) {
      throw new Error(`${probe.name} CLI (${probe.command}) 未安装。${probe.installHint}`)
    }

    const sdk = await import('@anthropic-ai/claude-agent-sdk')
    const abortController = new AbortController()
    const onAbort = (): void => {
      abortController.abort()
    }
    request.signal.addEventListener('abort', onAbort, { once: true })

    const env: Record<string, string> = {}
    for (const [key, val] of Object.entries(buildSpawnEnv())) {
      if (typeof val === 'string') {
        env[key] = val
      }
    }
    // Strip parent Claude session markers so nested CLI invocations work cleanly
    delete env.CLAUDECODE
    delete env.CLAUDE_CODE_ENTRYPOINT

    const fileHints = request.attachments
      .filter((a) => a.kind === 'file' && a.path)
      .map((a) => a.path as string)

    const textBody =
      fileHints.length > 0
        ? `${request.text}\n\n[Referenced files: ${fileHints.join(', ')}]`
        : request.text

    // Build prompt input (plain string unless images are attached)
    const imageAttachments = request.attachments.filter((a) => a.kind === 'image' && a.base64)
    let promptInput: string | AsyncIterable<unknown> = textBody
    if (imageAttachments.length > 0) {
      const contentBlocks: Array<Record<string, unknown>> = imageAttachments.map((img) => ({
        type: 'image',
        source: {
          type: 'base64',
          media_type: img.mimeType || 'image/png',
          data: img.base64
        }
      }))
      contentBlocks.push({ type: 'text', text: textBody })
      promptInput = (async function* () {
        yield {
          type: 'user',
          message: { role: 'user', content: contentBlocks }
        }
      })()
    }

    let resolvedSessionId = request.nativeSessionId
    let usage: TurnUsage | null = null
    let streamedAnyDelta = false
    let accumulatedStepOutputTokens = 0
    let currentStepOutputTokens = 0
    const activeTools = new Map<string, ToolCallMeta>()
    const localCfg = readClaudeLocalConfig()
    const baseConfiguredWindow = resolveConfiguredClaudeContextWindow(
      request.modelId,
      localCfg.env,
      localCfg.defaultSettingModel
    )
    let observedPrimaryModel: string | null = null
    let effectiveConfiguredWindow = baseConfiguredWindow

    const syncObservedModel = (candidateModel: unknown): void => {
      if (typeof candidateModel !== 'string' || !candidateModel.trim()) return
      const trimmedModel = candidateModel.trim()
      if (!observedPrimaryModel || !trimmedModel.toLowerCase().includes('haiku')) {
        observedPrimaryModel = trimmedModel
      }
      const specWin = parseContextWindowFromModelSpec(trimmedModel)
      if (specWin && (!effectiveConfiguredWindow || specWin > effectiveConfiguredWindow)) {
        effectiveConfiguredWindow = specWin
        return
      }
      if (!effectiveConfiguredWindow) {
        effectiveConfiguredWindow = resolveConfiguredClaudeContextWindow(
          trimmedModel,
          localCfg.env,
          localCfg.defaultSettingModel
        )
      }
    }

    const allowedForThread = this.sessionAlwaysAllowedTools.get(request.threadId) ?? new Set<string>()
    this.sessionAlwaysAllowedTools.set(request.threadId, allowedForThread)
    const claudePerm = resolveClaudePermissionConfig({
      executionMode: request.executionMode,
      permissionMode: request.permissionMode
    })

    const options: Record<string, unknown> = {
      cwd: request.cwd,
      env,
      pathToClaudeCodeExecutable: probe.executablePath,
      includePartialMessages: true,
      abortController,
      permissionMode: claudePerm.sdkPermissionMode,
      ...(claudePerm.allowDangerouslySkipPermissions ? { allowDangerouslySkipPermissions: true } : {}),
      canUseTool: async (
        toolName: string,
        toolInput: Record<string, unknown>
      ): Promise<Record<string, unknown>> => {
        if (toolName === 'AskUserQuestion') {
          const parsedQuestions = parseClaudeQuestionTool(toolInput)
          if (parsedQuestions) {
            const meta: QuestionRequestMeta = {
              requestId: randomUUID(),
              questions: parsedQuestions.fields
            }
            const answers = await new Promise<QuestionAnswer[] | null>((resolve) => {
              request.callbacks.onQuestionRequest(meta, resolve)
            })
            if (answers === null) {
              return {
                behavior: 'deny',
                message: 'The user dismissed these questions without answering. End your turn and wait for them.'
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
                message: 'The user dismissed these questions without answering. End your turn and wait for them.'
              }
            }
            return {
              behavior: 'allow',
              updatedInput: { ...toolInput, answers: answersMap }
            }
          }
        }
        if (claudePerm.effectiveMode === 'read_only') {
          if (isClaudeMutatingTool(toolName) || toolName === 'Bash') {
            return {
              behavior: 'deny',
              message:
                'Read-only mode is active. Do not modify files or execute commands; summarize your analysis or plan instead.'
            }
          }
          return { behavior: 'allow', updatedInput: toolInput }
        }
        if (claudePerm.effectiveMode === 'full_access') {
          return { behavior: 'allow', updatedInput: toolInput }
        }
        if (allowedForThread.has(toolName)) {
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
          cwd: request.cwd,
          options: [
            { id: 'allow_once', label: '允许一次', kind: 'allow_once' },
            { id: 'allow_always', label: '本会话始终允许此类操作', kind: 'allow_always' },
            { id: 'deny', label: '拒绝', kind: 'deny' }
          ]
        }

        const chosen = await new Promise<string>((resolve) => {
          request.callbacks.onApprovalRequest(approval, resolve)
        })

        if (chosen === 'allow_always') {
          allowedForThread.add(toolName)
          return { behavior: 'allow', updatedInput: toolInput }
        }
        if (chosen === 'allow_once') {
          return { behavior: 'allow', updatedInput: toolInput }
        }
        return { behavior: 'deny', message: '用户拒绝了此工具调用' }
      }
    }

    if (request.modelId && request.modelId !== 'default') {
      options.model = request.modelId
    }
    if (request.effort) {
      options.effort = request.effort as EffortLevel
    }
    if (request.nativeSessionId) {
      options.resume = request.nativeSessionId
    }

    const taskTracker = new ClaudeTaskFrameTracker()
    const subagentModelsSent = new Set<string>()
    let stream: { stopTask?: (taskId: string) => Promise<void> } & AsyncIterable<unknown>

    try {
      stream = sdk.query({
        prompt: promptInput as never,
        options: options as never
      }) as unknown as typeof stream
      this.activeQueries.set(request.threadId, stream)

      for await (const rawMessage of stream) {
        const msg = asRecord(rawMessage)
        if (!msg) continue

        if (typeof msg.session_id === 'string' && msg.session_id.length > 0) {
          resolvedSessionId = msg.session_id
          request.callbacks.onSessionId?.(resolvedSessionId)
        }

        const msgType = typeof msg.type === 'string' ? msg.type : ''
        // Non-null on frames produced inside a subagent started by that tool_use.
        const parentToolUseId = readNonEmptyString(msg.parent_tool_use_id)

        if (msgType === 'system') {
          for (const frame of taskTracker.handle(msg)) {
            if (frame.kind === 'subagent') {
              request.callbacks.onSubagentUpdate?.({ toolUseId: frame.toolUseId, patch: frame.patch })
            } else {
              request.callbacks.onBackgroundTasks?.(frame.tasks)
            }
          }
          if (!parentToolUseId) {
            syncObservedModel(msg.model)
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
            currentStepOutputTokens = 0
            request.callbacks.onApiStepEvent?.({ phase: 'start', ttftMs: frameTtftMs })
          } else if (eventType === 'content_block_delta') {
            if (frameTtftMs !== undefined) {
              request.callbacks.onStreamActivity?.(0, { ttftMs: frameTtftMs })
            }
            const delta = asRecord(event?.delta)
            const deltaType = typeof delta?.type === 'string' ? delta.type : ''
            if (deltaType === 'text_delta' && typeof delta?.text === 'string') {
              streamedAnyDelta = true
              request.callbacks.onTextDelta(delta.text)
            } else if (deltaType === 'thinking_delta' && typeof delta?.thinking === 'string') {
              request.callbacks.onThinkingDelta(delta.thinking)
            } else if (deltaType === 'input_json_delta' && typeof delta?.partial_json === 'string') {
              request.callbacks.onStreamActivity?.(delta.partial_json.length)
            }
          } else if (eventType === 'message_delta') {
            const evUsage = asRecord(event?.usage)
            const stepOut =
              typeof evUsage?.output_tokens === 'number' && evUsage.output_tokens > 0
                ? evUsage.output_tokens
                : undefined
            if (stepOut !== undefined && stepOut > currentStepOutputTokens) {
              currentStepOutputTokens = stepOut
            }
          } else if (eventType === 'message_stop') {
            accumulatedStepOutputTokens += currentStepOutputTokens
            currentStepOutputTokens = 0
            request.callbacks.onApiStepEvent?.({ phase: 'end' })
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
            !subagentModelsSent.has(parentToolUseId)
          ) {
            subagentModelsSent.add(parentToolUseId)
            request.callbacks.onSubagentUpdate?.({
              toolUseId: parentToolUseId,
              patch: { model: subagentModel }
            })
          }
          const content = Array.isArray(inner?.content) ? inner.content : []
          for (const block of content) {
            const b = asRecord(block)
            if (b?.type !== 'tool_use') continue
            const meta = this.buildToolCallMeta(b, parentToolUseId)
            activeTools.set(meta.toolCallId!, meta)
            request.callbacks.onToolCall({ ...meta, status: 'running' })
          }
          continue
        }

        if (msgType === 'assistant') {
          const inner = asRecord(msg.message)
          syncObservedModel(inner?.model)
          const msgUsage = asRecord(inner?.usage)
          if (msgUsage) {
            usage = parseClaudeAssistantUsage(msgUsage, usage)
            const stepReportedOut =
              typeof msgUsage.output_tokens === 'number' && msgUsage.output_tokens > 0
                ? msgUsage.output_tokens
                : 0
            if (stepReportedOut > currentStepOutputTokens) {
              currentStepOutputTokens = stepReportedOut
            }
            const totalStreamedStepOut = accumulatedStepOutputTokens + currentStepOutputTokens
            if (totalStreamedStepOut > (usage.outputTokens ?? 0)) {
              usage = { ...usage, outputTokens: totalStreamedStepOut }
            }
            if (
              effectiveConfiguredWindow &&
              effectiveConfiguredWindow > 0 &&
              (usage.contextWindow === undefined ||
                (usage.contextWindow === CLAUDE_DEFAULT_CONTEXT_WINDOW &&
                  effectiveConfiguredWindow > CLAUDE_DEFAULT_CONTEXT_WINDOW))
            ) {
              usage = { ...usage, contextWindow: effectiveConfiguredWindow }
            }
            request.callbacks.onUsage?.(usage)
          }
          const content = Array.isArray(inner?.content) ? inner.content : []
          for (const block of content) {
            const b = asRecord(block)
            if (!b) continue
            if (b.type === 'text' && typeof b.text === 'string' && !streamedAnyDelta) {
              request.callbacks.onTextDelta(b.text)
            } else if (b.type === 'tool_use') {
              const meta = this.buildToolCallMeta(b)
              activeTools.set(meta.toolCallId!, meta)
              request.callbacks.onToolCall({ ...meta, status: 'running' })
            }
          }
          // Reset partial delta flag between assistant turns inside a multi-tool loop
          streamedAnyDelta = false
          continue
        }

        if (msgType === 'user') {
          // Tool results appear as user message blocks in Claude stream-json
          const inner = asRecord(msg.message)
          const content = Array.isArray(inner?.content) ? inner.content : []
          for (const block of content) {
            const b = asRecord(block)
            if (b?.type === 'tool_result' && typeof b.tool_use_id === 'string') {
              const existing = activeTools.get(b.tool_use_id)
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
                activeTools.set(b.tool_use_id, updated)
                request.callbacks.onToolCall({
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
          const parsedResultUsage = parseClaudeResultUsage(msg, usage, {
            primaryModel: observedPrimaryModel ?? request.modelId,
            configuredContextWindow: effectiveConfiguredWindow
          })
          if (parsedResultUsage) {
            const totalStepOut = accumulatedStepOutputTokens + currentStepOutputTokens
            usage =
              totalStepOut > (parsedResultUsage.outputTokens ?? 0)
                ? { ...parsedResultUsage, outputTokens: totalStepOut }
                : parsedResultUsage
            request.callbacks.onUsage?.(usage)
          }
          if (msg.is_error === true && typeof msg.result === 'string' && msg.result.trim()) {
            throw new Error(msg.result)
          }
        }
      }

      return {
        nativeSessionId: resolvedSessionId,
        usage,
        stopped: request.signal.aborted
      }
    } catch (err) {
      if (request.signal.aborted) {
        return {
          nativeSessionId: resolvedSessionId,
          usage,
          stopped: true
        }
      }
      throw err
    } finally {
      request.signal.removeEventListener('abort', onAbort)
      this.activeQueries.delete(request.threadId)
    }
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
    const query = this.activeQueries.get(threadId)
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
  }

  async disposeAll(): Promise<void> {
    this.sessionAlwaysAllowedTools.clear()
  }
}
