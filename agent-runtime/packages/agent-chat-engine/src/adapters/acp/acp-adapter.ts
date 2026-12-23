import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type {
  ApprovalMeta,
  ApprovalOption,
  BackgroundTaskInfo,
  EffortLevel,
  EffortOption,
  ModelOption,
  PermissionMode,
  ProviderId,
  ProviderProbeInfo,
  QuestionAnswer,
  QuestionField,
  QuestionRequestMeta,
  SlashCommandItem,
  ToolCallMeta,
  TurnExecutionMode,
  TurnPhase,
  TurnUsage
} from '../../types.js'
import { parseAcpFormElicitation } from './acp-form-elicitation.js'
import { discoverLocalSlashCommands } from '../../discovery/slash-command-scanner.js'
import {
  buildSpawnEnv,
  isHighRiskShellCommand,
  needsWindowsCmdShell,
  probeProviderBinary,
  resolveSafeSpawnCwd,
  type AdapterRunTurnRequest,
  type SteerTurnInput,
  type StructuredAgentAdapter
} from '../adapter-contract.js'
import { AcpJsonRpcPeer, JsonRpcError } from './acp-json-rpc-peer.js'
import {
  advancesPastRunningExecute,
  getAcpDialectTraits,
  isAntigravityTaskKillCall,
  isAntigravityTaskKillTermination,
  matchCursorReplyNotice,
  type AcpDialectTraits
} from './acp-dialect-traits.js'
import { AcpStepBoundaryTracker } from './acp-step-boundary.js'
import { mapAcpSessionUpdateToPlan } from '../plan-capture.js'

const EFFORT_ORDER: readonly EffortLevel[] = ['low', 'medium', 'high', 'xhigh']
const EFFORT_LABELS: Readonly<Record<EffortLevel, string>> = {
  low: 'Low',
  medium: 'Med',
  high: 'High',
  xhigh: 'XHigh'
}
const MODEL_CACHE_TTL_MS = 15 * 60 * 1000

interface AcpProviderLaunchConfig {
  providerId: Exclude<ProviderId, 'claude' | 'codex'>
  args: readonly string[]
  supportsFormElicitation: boolean
  fallbackModels: readonly ModelOption[]
}

const ACP_LAUNCH_CONFIGS: Readonly<Record<AcpProviderLaunchConfig['providerId'], AcpProviderLaunchConfig>> = {
  antigravity: {
    providerId: 'antigravity',
    args: ['acp'],
    supportsFormElicitation: true,
    fallbackModels: [
      {
        id: 'gemini-4-neon',
        label: 'Gemini 4 Neon',
        provider: 'antigravity',
        efforts: EFFORT_ORDER.map((v) => ({ value: v, label: EFFORT_LABELS[v] })),
        defaultEffort: 'high',
        contextWindow: 1_000_000
      },
      {
        id: 'gemini-4-carbon',
        label: 'Gemini 4 Carbon',
        provider: 'antigravity',
        efforts: [
          { value: 'low', label: 'Low' },
          { value: 'medium', label: 'Med' },
          { value: 'high', label: 'High' }
        ],
        defaultEffort: 'high',
        contextWindow: 1_000_000
      },
      {
        id: 'gemini-4-hydrogen',
        label: 'Gemini 4 Hydrogen',
        provider: 'antigravity',
        efforts: EFFORT_ORDER.map((v) => ({ value: v, label: EFFORT_LABELS[v] })),
        defaultEffort: 'high',
        contextWindow: 1_000_000
      },
      {
        id: 'claude-opus-5-5',
        label: 'Claude Opus 5.5',
        provider: 'antigravity',
        efforts: EFFORT_ORDER.map((v) => ({ value: v, label: EFFORT_LABELS[v] })),
        defaultEffort: 'high',
        contextWindow: 200_000
      },
      {
        id: 'claude-sonnet-5-5',
        label: 'Claude Sonnet 5.5',
        provider: 'antigravity',
        efforts: EFFORT_ORDER.map((v) => ({ value: v, label: EFFORT_LABELS[v] })),
        defaultEffort: 'high',
        contextWindow: 200_000
      }
    ]
  },
  cursor: {
    providerId: 'cursor',
    args: ['acp'],
    supportsFormElicitation: false,
    fallbackModels: [
      { id: 'auto', label: 'Auto', provider: 'cursor', efforts: [], contextWindow: 200_000 },
      { id: 'claude-4.5-sonnet', label: 'Claude 4.5 Sonnet', provider: 'cursor', efforts: [], contextWindow: 200_000 },
      { id: 'gpt-5', label: 'GPT-5', provider: 'cursor', efforts: [], contextWindow: 272_000 }
    ]
  },
  opencode: {
    providerId: 'opencode',
    args: ['acp'],
    supportsFormElicitation: true,
    fallbackModels: [
      { id: 'default', label: 'OpenCode Default', provider: 'opencode', efforts: [], contextWindow: 200_000 }
    ]
  },
  kimi: {
    providerId: 'kimi',
    args: ['acp'],
    supportsFormElicitation: true,
    fallbackModels: [
      { id: 'kimi-k2', label: 'Kimi K2', provider: 'kimi', efforts: [], contextWindow: 128_000 }
    ]
  }
}

export function resolveAcpLaunchArgs(
  providerId: AcpProviderLaunchConfig['providerId'],
  executablePath: string
): string[] {
  const fileName = executablePath.split(/[\\/]/).pop() ?? executablePath
  const normalizedBase = fileName.toLowerCase().replace(/\.(exe|cmd|bat)$/i, '')
  if (providerId === 'cursor' && normalizedBase === 'cursor') {
    return ['agent', 'acp']
  }
  return [...ACP_LAUNCH_CONFIGS[providerId].args]
}

export function enrichAcpPermissionToolInfo(
  toolCall: Record<string, unknown> | null | undefined,
  knownTool: ToolCallMeta | undefined
): {
  toolName?: string
  title: string
  command?: string
  cwd?: string
  inputSummary?: string
} {
  const fields = extractCommandFields(toolCall?.rawInput)
  const rawTitle =
    typeof toolCall?.title === 'string' && toolCall.title.trim() ? toolCall.title.trim() : undefined
  const toolCallId =
    typeof toolCall?.toolCallId === 'string' && toolCall.toolCallId.trim()
      ? toolCall.toolCallId.trim()
      : undefined
  const title = rawTitle || knownTool?.title || '请求执行工具'
  const toolName = knownTool?.toolName || rawTitle || toolCallId
  return {
    toolName,
    title,
    command: fields.command ?? knownTool?.command,
    cwd: fields.cwd ?? knownTool?.cwd,
    inputSummary: fields.inputSummary ?? knownTool?.inputSummary
  }
}

interface RawConfigOption {
  id?: string
  category?: string
  currentValue?: string
  options?: Array<{ value?: string; name?: string }>
}

interface RawAvailableModel {
  modelId?: string
  name?: string
}

const DEFAULT_ACP_IDLE_TIMEOUT_MS = 15 * 60 * 1000

export interface AcpAgentAdapterOptions {
  spawnFn?: typeof spawn
  probeFn?: () => Promise<ProviderProbeInfo>
  idleTimeoutMs?: number
}

interface OpenedAcpSession {
  resumed: boolean
  sessionId: string
  sessionResult: Record<string, unknown>
}

interface SharedAcpProcess {
  cwd: string
  executablePath: string
  child: ChildProcessWithoutNullStreams
  peer: AcpJsonRpcPeer
  initCaps: Record<string, unknown> | null
  initialized: Promise<void>
  sessionsBySessionId: Map<string, ActiveAcpSession>
  standbySession: Promise<OpenedAcpSession> | null
  openingSession: Promise<OpenedAcpSession> | null
  acquiringSessions: number
  abandonedSessions: Set<string>
  idleTimer: ReturnType<typeof setTimeout> | null
  closed: boolean
}

interface ActiveAcpSession {
  threadId: string
  process: SharedAcpProcess
  child: ChildProcessWithoutNullStreams
  peer: AcpJsonRpcPeer
  sessionId: string
  cwd: string
  hasModelConfigOption: boolean
  hasThoughtLevelOption: boolean
  hasModeConfigOption: boolean
  modeConfigId: string | null
  planModeValue: string | null
  defaultModeValue: string | null
  lastAppliedExecutionMode: TurnExecutionMode | null
  currentPermissionMode: PermissionMode
  running: boolean
  needsHandoff: boolean
  prompts: AcpTurnPrompts | null
  activeTurnCallbacks: AdapterRunTurnRequest['callbacks'] | null
  activeUsage: TurnUsage | null
  lastAppliedModel: string | null
  lastAppliedEffort: EffortLevel | null
  toolTitles: Map<string, ToolCallMeta>
  runningExecutes: Map<string, ToolCallMeta>
  backgroundTasks: Map<string, BackgroundTaskInfo>
  pendingTaskKills: number
  pendingReplyNotice: { raw: string; detail: string; provisional: boolean } | null
  stepBoundary: AcpStepBoundaryTracker
}

function promptBlocks(
  input: Pick<SteerTurnInput, 'text' | 'attachments'>,
  mode: TurnExecutionMode
): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = []
  const files: string[] = []
  for (const attachment of input.attachments) {
    if (attachment.kind === 'image' && attachment.base64) {
      blocks.push({ type: 'image', mimeType: attachment.mimeType || 'image/png', data: attachment.base64 })
    } else if (attachment.kind === 'file' && attachment.path) {
      files.push(attachment.path)
    }
  }
  const text = files.length ? `${input.text}\n\n[Referenced files: ${files.join(', ')}]` : input.text
  blocks.push({ type: 'text', text: applyAcpPlanPromptPrefix(text, mode) })
  return blocks
}

interface AcpSteerReceipt {
  resolve: (value: 'accepted' | 'unavailable') => void
  reject: (error: unknown) => void
}

// agy may answer either overlapping prompt first. Keep one callback owner until both are done.
class AcpTurnPrompts {
  private readonly pending = new Map<number, AcpSteerReceipt | null>()
  private serial = 0
  private yielded = false
  private stopped = false
  private failure: unknown
  private finish!: () => void
  private stopTimer?: ReturnType<typeof setTimeout>
  private readonly done = new Promise<void>(resolve => { this.finish = resolve })

  constructor(
    private readonly session: ActiveAcpSession,
    private readonly mode: TurnExecutionMode,
    private readonly onCancelTimeout: () => void
  ) {}

  async run(request: AdapterRunTurnRequest, canSteer: boolean): Promise<boolean> {
    request.signal.addEventListener('abort', this.cancel, { once: true })
    try {
      this.send(request, null)
      if (canSteer) request.callbacks.onSteerReady?.()
      await this.done
      if (this.failure && !this.stopped) throw this.failure
      return this.stopped
    } finally {
      clearTimeout(this.stopTimer)
      request.signal.removeEventListener('abort', this.cancel)
    }
  }

  steer(input: SteerTurnInput): Promise<'accepted' | 'unavailable'> {
    if (!this.pending.size || this.stopped || this.failure) return Promise.resolve('unavailable')
    return new Promise((resolve, reject) => this.send(input, { resolve, reject }))
  }

  // Once the previous prompt yielded, fresh output from the remaining prompt confirms delivery.
  onOutput(): void {
    if (!this.yielded || this.stopped || this.pending.size !== 1) return
    for (const [id, receipt] of this.pending) {
      if (receipt) {
        receipt.resolve('accepted')
        this.pending.set(id, null)
      }
    }
  }

  get cancelled(): boolean {
    return this.stopped
  }

  get hasPendingSteer(): boolean {
    for (const receipt of this.pending.values()) {
      if (receipt) return true
    }
    return false
  }

  readonly cancel = (): void => {
    if (this.stopTimer || !this.pending.size) return
    this.stopped = true
    this.notifyCancel()
    this.stopTimer = setTimeout(() => {
      for (const receipt of this.pending.values()) receipt?.reject(new Error('未确认补充消息是否送达'))
      this.pending.clear()
      this.onCancelTimeout()
      this.finish()
    }, 5_000)
    this.stopTimer.unref?.()
  }

  private notifyCancel(): void {
    this.session.peer.notify('session/cancel', { sessionId: this.session.sessionId })
  }

  private send(input: Pick<SteerTurnInput, 'text' | 'attachments'>, receipt: AcpSteerReceipt | null): void {
    const id = ++this.serial
    this.pending.set(id, receipt)
    void this.session.peer.request('session/prompt', {
      sessionId: this.session.sessionId,
      prompt: promptBlocks(input, this.mode)
    }, null).then(
      result => this.settle(id, asRecord(result)),
      error => this.settle(id, null, error)
    )
  }

  private settle(id: number, response: Record<string, unknown> | null, error?: unknown): void {
    const receipt = this.pending.get(id)
    if (receipt === undefined) return
    this.pending.delete(id)
    if (error) {
      if (receipt) {
        if (error instanceof JsonRpcError && [-32600, -32601, -32602].includes(error.code)) {
          receipt.resolve('unavailable')
        } else {
          receipt.reject(error)
        }
      } else {
        this.failure = error
      }
    } else {
      const usage = asRecord(response?.usage)
      if (usage) this.session.activeUsage = parseAcpPromptResponseUsage(usage, this.session.activeUsage)
      const cancelled = response?.stopReason === 'cancelled'
      if (response?.stopReason === 'end_turn') this.yielded = true
      // A cancelled older prompt need not cancel the replacement that is already running.
      if (cancelled && (id === this.serial || (!this.pending.size && !this.yielded))) this.stopped = true
      if (receipt) {
        if (cancelled || this.stopped || !response?.stopReason) receipt.reject(new Error('无法确认补充消息已送达'))
        else receipt.resolve('accepted')
      }
    }
    if (!this.pending.size) this.finish()
    else if (this.stopTimer) this.notifyCancel()
    else if (this.stopped) this.cancel()
  }
}

const ACP_PLAN_PROMPT_PREFIX =
  '[PLAN MODE · STRICTLY READ-ONLY] Inspect files and dependencies only. Do NOT modify files or run mutating commands. Output your concrete plan or structured blockers.'

export function resolveAcpEffectivePermissionMode(
  executionMode?: TurnExecutionMode,
  permissionMode?: PermissionMode
): PermissionMode {
  return executionMode === 'plan' ? 'read_only' : (permissionMode ?? 'auto')
}

export function decideAcpPermissionRequest(input: {
  permissionMode: PermissionMode
  toolKind: ToolCallMeta['kind']
  title: string
  command?: string
  warning?: string
  options: readonly ApprovalOption[]
}): { action: 'auto_select'; optionId: string } | { action: 'prompt' } {
  const allowOnce = input.options.find((o) => o.kind === 'allow_once')
  const allowAlways = input.options.find((o) => o.kind === 'allow_always')
  const firstNonDeny = input.options.find((o) => o.kind !== 'deny')
  const denyOption = input.options.find((o) => o.kind === 'deny')

  if (input.permissionMode === 'read_only') {
    if ((input.toolKind === 'read' || input.toolKind === 'search') && !input.warning) {
      if (allowOnce) {
        return { action: 'auto_select', optionId: allowOnce.id }
      }
      return { action: 'prompt' }
    }
    return { action: 'auto_select', optionId: denyOption?.id ?? '__cancelled__' }
  }

  if (input.permissionMode === 'full_access') {
    const preferred = allowAlways ?? allowOnce ?? firstNonDeny
    if (preferred) {
      return { action: 'auto_select', optionId: preferred.id }
    }
    return { action: 'prompt' }
  }

  // 'auto' mode: prompt on explicit security warning or high-risk shell commands; auto-allow safe calls
  if ((input.warning && input.warning.trim().length > 0) || isHighRiskShellCommand(input.command)) {
    return { action: 'prompt' }
  }
  const safeAllow = allowOnce ?? allowAlways
  if (safeAllow) {
    return { action: 'auto_select', optionId: safeAllow.id }
  }
  return { action: 'prompt' }
}

export function applyAcpPlanPromptPrefix(text: string, executionMode?: TurnExecutionMode): string {
  if (executionMode !== 'plan') return text
  const trimmed = text.trimStart()
  if (trimmed.startsWith('/plan') || trimmed.startsWith(ACP_PLAN_PROMPT_PREFIX)) {
    return text
  }
  return `${ACP_PLAN_PROMPT_PREFIX}\n\n${text}`
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

export function parseAcpUsageUpdate(update: Record<string, unknown>): TurnUsage | null {
  const used = typeof update.used === 'number' && Number.isFinite(update.used) ? update.used : undefined
  const size =
    typeof update.size === 'number' && Number.isFinite(update.size) && update.size > 0
      ? update.size
      : undefined
  if (used === undefined && size === undefined) return null
  return {
    ...(used !== undefined ? { inputTokens: used, contextTokens: used } : {}),
    ...(size !== undefined ? { contextWindow: size } : {})
  }
}

export function parseAcpPromptResponseUsage(
  usageRec: Record<string, unknown>,
  prev: TurnUsage | null
): TurnUsage {
  const inputTokens = typeof usageRec.inputTokens === 'number' ? usageRec.inputTokens : prev?.inputTokens
  const outputTokens = typeof usageRec.outputTokens === 'number' ? usageRec.outputTokens : prev?.outputTokens
  const cachedInputTokens =
    typeof usageRec.cachedReadTokens === 'number'
      ? usageRec.cachedReadTokens
      : typeof usageRec.cachedInputTokens === 'number'
        ? usageRec.cachedInputTokens
        : prev?.cachedInputTokens
  const totalFromPrompt =
    typeof usageRec.inputTokens === 'number'
      ? usageRec.inputTokens + (typeof cachedInputTokens === 'number' ? cachedInputTokens : 0)
      : undefined
  const contextTokens = prev?.contextTokens ?? totalFromPrompt
  const contextWindow = prev?.contextWindow
  return {
    ...(prev ?? {}),
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(contextTokens !== undefined ? { contextTokens } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {})
  }
}

function normalizeEffortValue(raw: string): EffortLevel | null {
  const lower = raw.trim().toLowerCase()
  if (lower === 'low') return 'low'
  if (lower === 'med' || lower === 'medium') return 'medium'
  if (lower === 'high') return 'high'
  if (lower === 'xhigh' || lower === 'extra' || lower === 'extra_high' || lower === 'max') return 'xhigh'
  return null
}

function parseLevelSuffixedModelId(modelId: string): { family: string; effort: EffortLevel } | null {
  const match = /^(.*?)[:-](low|medium|high|xhigh)$/i.exec(modelId)
  if (!match || !match[1] || !match[2]) {
    return null
  }
  const effort = normalizeEffortValue(match[2])
  return effort ? { family: match[1], effort } : null
}

function parseModelsFromSessionResult(
  providerId: ProviderId,
  result: Record<string, unknown>
): {
  models: ModelOption[]
  hasModelConfigOption: boolean
  hasThoughtLevelOption: boolean
  hasModeConfigOption: boolean
  modeConfigId: string | null
  planModeValue: string | null
  defaultModeValue: string | null
} {
  const configOptions = Array.isArray(result.configOptions)
    ? (result.configOptions as RawConfigOption[])
    : []
  const modelConfig = configOptions.find(
    (opt) => opt.id === 'model' || opt.category === 'model'
  )
  const thoughtConfig = configOptions.find(
    (opt) => opt.id === 'thought_level' || opt.category === 'thought_level' || opt.id === 'reasoning_effort'
  )
  const modeConfig = configOptions.find(
    (opt) => opt.category === 'mode' || opt.id === 'mode'
  )
  const modeOptions = modeConfig?.options ?? []
  const planModeValue =
    modeOptions.find((o) => typeof o.value === 'string' && o.value.toLowerCase() === 'plan')?.value ??
    null
  const defaultModeValue =
    modeOptions.find((o) =>
      typeof o.value === 'string' && ['default', 'code', 'agent'].includes(o.value.toLowerCase())
    )?.value ??
    (typeof modeConfig?.currentValue === 'string' && modeConfig.currentValue !== planModeValue
      ? modeConfig.currentValue
      : null)

  const rawModelsObj = asRecord(result.models)
  const availableModels = Array.isArray(rawModelsObj?.availableModels)
    ? (rawModelsObj.availableModels as RawAvailableModel[])
    : []

  // Build wireModelByEffort map from availableModels (e.g. gemini-4-neon-high -> family gemini-4-neon, effort high)
  const familyWireMap = new Map<string, Partial<Record<EffortLevel, string>>>()
  const familyNameMap = new Map<string, string>()

  for (const entry of availableModels) {
    if (!entry.modelId) continue
    const parsed = parseLevelSuffixedModelId(entry.modelId)
    if (parsed) {
      const map = familyWireMap.get(parsed.family) ?? {}
      map[parsed.effort] = entry.modelId
      familyWireMap.set(parsed.family, map)
      if (!familyNameMap.has(parsed.family) && entry.name) {
        familyNameMap.set(parsed.family, entry.name.replace(/\s*\([^()]+\)$/, '').trim())
      }
    } else if (entry.name) {
      familyNameMap.set(entry.modelId, entry.name)
    }
  }

  const globalEfforts: EffortOption[] = []
  if (thoughtConfig?.options) {
    const seen = new Set<EffortLevel>()
    for (const opt of thoughtConfig.options) {
      if (!opt.value) continue
      const level = normalizeEffortValue(opt.value)
      if (level && !seen.has(level)) {
        seen.add(level)
        globalEfforts.push({ value: level, label: EFFORT_LABELS[level] })
      }
    }
  }

  const models: ModelOption[] = []

  if (modelConfig?.options && modelConfig.options.length > 0) {
    for (const opt of modelConfig.options) {
      if (!opt.value) continue
      const wireMap = familyWireMap.get(opt.value)
      const efforts: EffortOption[] = wireMap
        ? EFFORT_ORDER.filter((lvl) => wireMap[lvl]).map((lvl) => ({
            value: lvl,
            label: EFFORT_LABELS[lvl]
          }))
        : globalEfforts
      models.push({
        id: opt.value,
        label: opt.name?.trim() || familyNameMap.get(opt.value) || opt.value,
        provider: providerId,
        efforts,
        defaultEffort:
          (thoughtConfig?.currentValue && normalizeEffortValue(thoughtConfig.currentValue)) ||
          efforts.find((e) => e.value === 'high')?.value ||
          efforts[0]?.value,
        ...(wireMap ? { wireModelByEffort: wireMap } : {})
      })
    }
  } else if (availableModels.length > 0) {
    const seenFamilies = new Set<string>()
    for (const entry of availableModels) {
      if (!entry.modelId) continue
      const parsed = parseLevelSuffixedModelId(entry.modelId)
      const familyId = parsed ? parsed.family : entry.modelId
      if (seenFamilies.has(familyId)) continue
      seenFamilies.add(familyId)
      const wireMap = familyWireMap.get(familyId)
      const efforts: EffortOption[] = wireMap
        ? EFFORT_ORDER.filter((lvl) => wireMap[lvl]).map((lvl) => ({
            value: lvl,
            label: EFFORT_LABELS[lvl]
          }))
        : []
      models.push({
        id: familyId,
        label: familyNameMap.get(familyId) || entry.name || familyId,
        provider: providerId,
        efforts,
        defaultEffort: efforts.find((e) => e.value === 'high')?.value || efforts[0]?.value,
        ...(wireMap ? { wireModelByEffort: wireMap } : {})
      })
    }
  }

  return {
    models,
    hasModelConfigOption: Boolean(modelConfig),
    hasThoughtLevelOption: Boolean(thoughtConfig),
    hasModeConfigOption: Boolean(modeConfig),
    modeConfigId: modeConfig?.id ?? null,
    planModeValue,
    defaultModeValue
  }
}

function classifyToolKind(title: string, rawKind?: unknown): ToolCallMeta['kind'] {
  if (typeof rawKind === 'string') {
    const k = rawKind.toLowerCase()
    if (k === 'read' || k === 'search' || k === 'edit' || k === 'execute') {
      return k
    }
  }
  const lower = title.toLowerCase()
  if (/read|view|open|cat|list|stat/.test(lower)) return 'read'
  if (/search|grep|find|glob/.test(lower)) return 'search'
  if (/edit|write|patch|replace|create|delete/.test(lower)) return 'edit'
  if (/run|exec|bash|shell|command|terminal/.test(lower)) return 'execute'
  return 'other'
}

function extractCommandFields(rawInput: unknown): {
  command?: string
  cwd?: string
  filePath?: string
  inputSummary?: string
} {
  const input = asRecord(rawInput)
  if (!input) {
    return typeof rawInput === 'string' ? { inputSummary: rawInput.slice(0, 240) } : {}
  }
  const command =
    (typeof input.command === 'string' && input.command) ||
    (typeof input.CommandLine === 'string' && input.CommandLine) ||
    (typeof input.command_line === 'string' && input.command_line) ||
    (typeof input.commandLine === 'string' && input.commandLine) ||
    undefined
  const cwd =
    (typeof input.cwd === 'string' && input.cwd) ||
    (typeof input.Cwd === 'string' && input.Cwd) ||
    (typeof input.WorkingDirectory === 'string' && input.WorkingDirectory) ||
    (typeof input.working_dir === 'string' && input.working_dir) ||
    undefined
  const filePath =
    (typeof input.path === 'string' && input.path) ||
    (typeof input.file_path === 'string' && input.file_path) ||
    (typeof input.TargetFile === 'string' && input.TargetFile) ||
    (typeof input.AbsolutePath === 'string' && input.AbsolutePath) ||
    undefined
  const inputSummary = command || filePath || JSON.stringify(input).slice(0, 240)
  return { command, cwd, filePath, inputSummary }
}

function extractToolOutput(rawOutput: unknown, content: unknown): string | undefined {
  if (typeof rawOutput === 'string' && rawOutput.trim().length > 0) {
    return rawOutput.slice(0, 12_000)
  }
  const outRec = asRecord(rawOutput)
  if (outRec) {
    const stdout = typeof outRec.stdout === 'string' ? outRec.stdout : ''
    const stderr = typeof outRec.stderr === 'string' ? outRec.stderr : ''
    const combined = [stdout, stderr].filter(Boolean).join('\n').trim()
    if (combined) return combined.slice(0, 12_000)
  }
  if (Array.isArray(content)) {
    const parts: string[] = []
    for (const block of content) {
      const b = asRecord(block)
      const inner = asRecord(b?.content)
      if (typeof inner?.text === 'string') {
        parts.push(inner.text)
      } else if (typeof b?.text === 'string') {
        parts.push(b.text)
      }
    }
    if (parts.length > 0) {
      return parts.join('\n').slice(0, 12_000)
    }
  }
  return undefined
}

export interface AcpModelEffortSessionState {
  sessionId: string
  hasModelConfigOption: boolean
  hasThoughtLevelOption: boolean
  lastAppliedModel: string | null
  lastAppliedEffort: EffortLevel | null
  peer: {
    request(method: string, params: unknown, timeoutMs?: number | null): Promise<unknown>
  }
}

export async function applyAcpModelAndEffort(args: {
  providerId: ProviderId
  session: AcpModelEffortSessionState
  modelId: string | null
  effort: EffortLevel | null
  catalog: readonly ModelOption[]
}): Promise<void> {
  const { providerId, session, modelId, effort, catalog } = args
  if (!modelId && !effort) return

  const modelEntry = modelId ? catalog.find((m) => m.id === modelId) : undefined
  const modelChanged = Boolean(modelId && session.lastAppliedModel !== modelId)
  const effortChanged = Boolean(effort && session.lastAppliedEffort !== effort)
  const wireModelChangedViaEffort = Boolean(
    !session.hasModelConfigOption &&
      modelId &&
      effortChanged &&
      effort &&
      modelEntry?.wireModelByEffort?.[effort]
  )

  if (modelId && (modelChanged || wireModelChangedViaEffort)) {
    let modelApplied = false
    if (session.hasModelConfigOption) {
      try {
        await session.peer.request(
          'session/set_config_option',
          { sessionId: session.sessionId, configId: 'model', value: modelId },
          10_000
        )
        modelApplied = true
      } catch (configErr) {
        const wireModelId = (effort && modelEntry?.wireModelByEffort?.[effort]) || modelId
        try {
          await session.peer.request(
            'session/set_model',
            { sessionId: session.sessionId, modelId: wireModelId },
            10_000
          )
          modelApplied = true
        } catch (fallbackErr) {
          console.warn(
            `[acp:${providerId}] Failed to switch model to "${modelId}" (fallback "${wireModelId}"):`,
            fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr),
            '| set_config_option error:',
            configErr instanceof Error ? configErr.message : String(configErr)
          )
        }
      }
    } else {
      const wireModelId = (effort && modelEntry?.wireModelByEffort?.[effort]) || modelId
      try {
        await session.peer.request(
          'session/set_model',
          { sessionId: session.sessionId, modelId: wireModelId },
          10_000
        )
        modelApplied = true
      } catch (err) {
        console.warn(
          `[acp:${providerId}] Failed to set model "${wireModelId}":`,
          err instanceof Error ? err.message : String(err)
        )
      }
    }

    if (modelApplied) {
      session.lastAppliedModel = modelId
      if (!session.hasThoughtLevelOption && effort) {
        session.lastAppliedEffort = effort
      }
    }
  }

  if (session.hasThoughtLevelOption && effort && effortChanged) {
    try {
      await session.peer.request(
        'session/set_config_option',
        { sessionId: session.sessionId, configId: 'thought_level', value: effort },
        10_000
      )
      session.lastAppliedEffort = effort
    } catch (err) {
      console.warn(
        `[acp:${providerId}] Failed to set thought_level "${effort}":`,
        err instanceof Error ? err.message : String(err)
      )
    }
  }
}

export class AcpAgentAdapter implements StructuredAgentAdapter {
  readonly providerId: AcpProviderLaunchConfig['providerId']
  private readonly config: AcpProviderLaunchConfig
  private readonly spawnFn: typeof spawn
  private readonly probeFn?: () => Promise<ProviderProbeInfo>
  private readonly idleTimeoutMs: number
  private cachedProbe: ProviderProbeInfo | null = null
  private probing: Promise<ProviderProbeInfo> | null = null
  private cachedModels: ModelOption[] | null = null
  private cachedModelsAt = 0
  private cachedLiveCommands: SlashCommandItem[] = []
  private readonly sharedProcesses = new Map<string, SharedAcpProcess>()
  private readonly connectingProcesses = new Map<string, Promise<SharedAcpProcess>>()
  private readonly sessions = new Map<string, ActiveAcpSession>()
  private readonly traits: AcpDialectTraits
  private reactiveUpdateHandler:
    | ((threadId: string, update: { text: string; title?: string; source?: string }) => void)
    | null = null

  constructor(
    providerId: AcpProviderLaunchConfig['providerId'],
    options: AcpAgentAdapterOptions = {}
  ) {
    this.providerId = providerId
    this.config = ACP_LAUNCH_CONFIGS[providerId]
    this.spawnFn = options.spawnFn ?? spawn
    this.probeFn = options.probeFn
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_ACP_IDLE_TIMEOUT_MS
    this.traits = getAcpDialectTraits(providerId)
  }

  setReactiveUpdateHandler(
    handler: (threadId: string, update: { text: string; title?: string; source?: string }) => void
  ): void {
    this.reactiveUpdateHandler = handler
  }

  async probe(): Promise<ProviderProbeInfo> {
    if (!this.probing) {
      this.probing = this.probeFn ? this.probeFn() : probeProviderBinary(this.providerId)
    }
    try {
      this.cachedProbe = await this.probing
      return this.cachedProbe
    } finally {
      this.probing = null
    }
  }

  private clearIdleTimer(proc: SharedAcpProcess): void {
    if (proc.idleTimer) {
      clearTimeout(proc.idleTimer)
      proc.idleTimer = null
    }
  }

  private isBusy(proc: SharedAcpProcess): boolean {
    if (proc.acquiringSessions || proc.openingSession) return true
    for (const session of proc.sessionsBySessionId.values()) {
      if (session.running) return true
    }
    return false
  }

  private armIdleTimer(proc: SharedAcpProcess): void {
    this.clearIdleTimer(proc)
    if (proc.closed || proc.peer.closed || this.isBusy(proc)) {
      return
    }
    if (proc.abandonedSessions.size) {
      this.closeSharedProcess(proc)
      return
    }
    if (this.idleTimeoutMs <= 0) {
      return
    }
    proc.idleTimer = setTimeout(() => {
      proc.idleTimer = null
      if (!this.isBusy(proc)) {
        this.closeSharedProcess(proc)
      }
    }, this.idleTimeoutMs)
    proc.idleTimer.unref?.()
  }

  private closeSharedProcess(proc: SharedAcpProcess, error?: Error): void {
    if (proc.closed) return
    proc.closed = true
    this.clearIdleTimer(proc)
    if (this.sharedProcesses.get(proc.cwd) === proc) {
      this.sharedProcesses.delete(proc.cwd)
    }
    for (const session of [...proc.sessionsBySessionId.values()]) {
      if (this.sessions.get(session.threadId) === session) {
        this.sessions.delete(session.threadId)
      }
    }
    proc.sessionsBySessionId.clear()
    proc.standbySession = null
    proc.peer.close(error)
    try {
      proc.child.kill('SIGTERM')
    } catch {
      // Ignore already exited process
    }
  }

  private detachSession(threadId: string): void {
    const existing = this.sessions.get(threadId)
    if (!existing) return
    this.sessions.delete(threadId)
    existing.prompts?.cancel()
    existing.activeTurnCallbacks = null
    existing.process.sessionsBySessionId.delete(existing.sessionId)
    this.armIdleTimer(existing.process)
  }

  private async ensureSharedProcess(
    executablePath: string,
    safeCwd: string
  ): Promise<SharedAcpProcess> {
    const existing = this.sharedProcesses.get(safeCwd)
    if (
      existing &&
      !existing.closed &&
      !existing.peer.closed &&
      existing.executablePath === executablePath
    ) {
      this.clearIdleTimer(existing)
      await existing.initialized
      if (!existing.closed && !existing.peer.closed) {
        return existing
      }
    }

    if (existing) {
      this.closeSharedProcess(existing)
    }

    const inflight = this.connectingProcesses.get(safeCwd)
    if (inflight) {
      return inflight
    }

    const launchPromise = this.spawnSharedProcess(executablePath, safeCwd).finally(() => {
      if (this.connectingProcesses.get(safeCwd) === launchPromise) {
        this.connectingProcesses.delete(safeCwd)
      }
    })
    this.connectingProcesses.set(safeCwd, launchPromise)
    return launchPromise
  }

  private async spawnSharedProcess(
    executablePath: string,
    safeCwd: string
  ): Promise<SharedAcpProcess> {

    const env: NodeJS.ProcessEnv = buildSpawnEnv({
      AGY_CLI_DISABLE_AUTO_UPDATE: '1'
    })
    const launchArgs = resolveAcpLaunchArgs(this.providerId, executablePath)
    const child = this.spawnFn(executablePath, launchArgs, {
      cwd: safeCwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: needsWindowsCmdShell(executablePath)
    })

    let spawnError: Error | null = null
    let proc: SharedAcpProcess | null = null
    child.on('error', (err) => {
      spawnError = err
      if (proc) {
        this.closeSharedProcess(proc, err)
      }
    })
    child.once('exit', () => {
      if (proc) {
        this.closeSharedProcess(proc)
      }
    })
    let stderrTail = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderrTail = (stderrTail + chunk).slice(-2000)
    })
    child.stdin.on('error', () => {
      // Ignore EPIPE when child exits before stdin flush
    })

    if (child.pid === undefined) {
      await new Promise<void>((resolve) => process.nextTick(resolve))
      const errAfterTick = spawnError as Error | null
      if (errAfterTick) {
        try {
          child.kill('SIGTERM')
        } catch {
          // Ignore already exited child
        }
        const detail = stderrTail.trim() ? ` (${stderrTail.trim().slice(0, 300)})` : ''
        throw new Error(`${this.providerId} ACP 启动失败: ${errAfterTick.message}${detail}`)
      }
    }

    let resolvedProc!: SharedAcpProcess
    const peer = new AcpJsonRpcPeer(child.stdout, child.stdin, {
      onNotification: (method, params) => this.handleNotification(resolvedProc, method, params),
      onRequest: (method, params) => this.handleIncomingRequest(resolvedProc, method, params),
      onClose: (err) => this.closeSharedProcess(resolvedProc, spawnError ?? err)
    })

    const formatStartError = (err: unknown): Error => {
      const rootErr = spawnError ?? err
      const errMsg = rootErr instanceof Error ? rootErr.message : String(rootErr)
      const combined = `${errMsg}\n${stderrTail}`
      const isNetworkErr =
        /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|ECONNRESET|fetch failed|network/i.test(
          combined
        )
      const isAuthErr = /unauthorized|not logged in|please login|sign in|authentication/i.test(
        combined
      )
      const hint = isNetworkErr
        ? '（网络/DNS 连接失败，请检查网络连接或代理设置）'
        : isAuthErr
          ? '（未登录或认证已失效，请先在终端完成对应 CLI 登录）'
          : ''
      const detail = stderrTail.trim() ? ` (${stderrTail.trim().slice(0, 300)})` : ''
      return new Error(`${this.providerId} ACP 启动失败${hint}: ${errMsg}${detail}`)
    }

    const initialized = (async () => {
      try {
        if (spawnError) throw spawnError
        const initResult = (await peer.request(
          'initialize',
          {
            protocolVersion: 1,
            clientCapabilities: {
              fs: { readTextFile: false, writeTextFile: false },
              terminal: false,
              ...(this.config.supportsFormElicitation ? { elicitation: { form: {} } } : {})
            },
            clientInfo: { name: 'aidevlib-studio', version: '0.1.0' }
          },
          20_000
        )) as Record<string, unknown>
        resolvedProc.initCaps = asRecord(initResult?.agentCapabilities)
      } catch (err) {
        const formatted = formatStartError(err)
        this.closeSharedProcess(resolvedProc, formatted)
        throw formatted
      }
    })()

    resolvedProc = {
      cwd: safeCwd,
      executablePath,
      child,
      peer,
      initCaps: null,
      initialized,
      sessionsBySessionId: new Map(),
      standbySession: null,
      openingSession: null,
      acquiringSessions: 0,
      abandonedSessions: new Set(),
      idleTimer: null,
      closed: false
    }
    proc = resolvedProc
    this.sharedProcesses.set(safeCwd, resolvedProc)

    await initialized
    return resolvedProc
  }

  private newAcpSession(proc: SharedAcpProcess): Promise<OpenedAcpSession> {
    const opening = proc.peer.request('session/new', { cwd: proc.cwd, mcpServers: [] }, 20_000)
      .then(result => {
        const sessionResult = asRecord(result)
        const sessionId = sessionResult?.sessionId
        if (!sessionResult || typeof sessionId !== 'string' || !sessionId) {
          throw new Error('ACP 未返回会话 ID')
        }
        return { sessionId, sessionResult, resumed: false }
      })
    proc.openingSession = opening
    const clear = () => {
      if (proc.openingSession === opening) proc.openingSession = null
    }
    void opening.then(clear, () => {
      clear()
      if (proc.standbySession === opening) proc.standbySession = null
    })
    return opening
  }

  private async openOrResumeAcpSession(
    proc: SharedAcpProcess,
    resumeSessionId: string | null
  ): Promise<OpenedAcpSession> {
    const caps = proc.initCaps
    const sessionCaps = asRecord(caps?.sessionCapabilities)
    if (resumeSessionId) {
      if (proc.sessionsBySessionId.has(resumeSessionId) || proc.abandonedSessions.has(resumeSessionId)) {
        throw new Error('该 ACP 会话已被占用或尚未确认停止')
      }
      const methods: string[] = []
      if (caps?.loadSession === true || sessionCaps?.load) methods.push('session/load')
      if (sessionCaps?.resume) methods.push('session/resume')
      for (const method of methods) {
        try {
          const sessionResult = asRecord(await proc.peer.request(
            method,
            { cwd: proc.cwd, sessionId: resumeSessionId, mcpServers: [] },
            20_000
          ))
          if (sessionResult) return { sessionId: resumeSessionId, sessionResult, resumed: true }
        } catch (error) {
          if (proc.peer.closed) throw error
          // No prompt has been sent. Try the other advertised method before local handoff.
        }
      }
    }

    if (proc.standbySession) {
      const standby = proc.standbySession
      proc.standbySession = null
      return standby
    }
    return this.newAcpSession(proc)
  }

  async warmup(cwd?: string): Promise<void> {
    if (this.providerId !== 'antigravity') return
    const safeCwd = resolveSafeSpawnCwd(cwd)
    const probe = this.cachedProbe ?? (await this.probe())
    if (!probe.installed || !probe.executablePath || this.sharedProcesses.has(safeCwd)) return
    // Bound speculative work across project switches. Never evict a chat or an in-flight request.
    for (const other of this.sharedProcesses.values()) {
      if (other.sessionsBySessionId.size) continue
      if (!other.standbySession || this.isBusy(other)) return
      this.closeSharedProcess(other)
    }

    const proc = await this.ensureSharedProcess(probe.executablePath, safeCwd)
    try {
      if (proc.sessionsBySessionId.size || this.isBusy(proc) || proc.standbySession) return
      proc.standbySession = this.newAcpSession(proc)
      await proc.standbySession
    } finally {
      this.armIdleTimer(proc)
    }
  }

  async listModels(cwd?: string): Promise<ModelOption[]> {
    if (
      this.cachedModels &&
      this.cachedModels.length > 0 &&
      Date.now() - this.cachedModelsAt < MODEL_CACHE_TTL_MS
    ) {
      return this.cachedModels
    }
    const probe = this.cachedProbe ?? (await this.probe())
    if (!probe.installed || !probe.executablePath) {
      return [...this.config.fallbackModels]
    }
    const safeCwd = resolveSafeSpawnCwd(cwd)
    let proc: SharedAcpProcess | null = null
    try {
      proc = await this.ensureSharedProcess(probe.executablePath, safeCwd)
      // Discovery and the first send often race. Only a chat claims the standby session.
      const opening = proc.standbySession ?? proc.openingSession
      const loading = opening ?? this.newAcpSession(proc)
      if (!opening) proc.standbySession = loading
      const { sessionResult } = await loading
      if (!opening && this.cachedLiveCommands.length === 0) {
        await new Promise((r) => setTimeout(r, 180))
      }
      const parsed = parseModelsFromSessionResult(this.providerId, sessionResult)
      if (parsed.models.length > 0) {
        this.cachedModels = parsed.models
        this.cachedModelsAt = Date.now()
        return parsed.models
      }
    } catch {
      // Fall back to static defaults when offline or locked keyring
    } finally {
      if (proc) {
        this.armIdleTimer(proc)
      }
    }
    return [...this.config.fallbackModels]
  }

  async listCommands(cwd?: string): Promise<SlashCommandItem[]> {
    return discoverLocalSlashCommands(this.providerId, cwd, this.cachedLiveCommands)
  }

  async steerTurn(input: SteerTurnInput): Promise<'accepted' | 'unavailable'> {
    if (this.providerId !== 'antigravity') return 'unavailable'
    const session = this.sessions.get(input.threadId)
    if (!session?.prompts || session.peer.closed) return 'unavailable'
    return session.prompts.steer(input)
  }

  async runTurn(request: AdapterRunTurnRequest): Promise<{
    nativeSessionId: string | null
    usage: TurnUsage | null
    stopped: boolean
  }> {
    const cancelled = { nativeSessionId: request.nativeSessionId, usage: null, stopped: true }
    if (request.signal.aborted) return cancelled
    const probe = this.cachedProbe ?? (await this.probe())
    if (request.signal.aborted) return cancelled
    if (!probe.installed || !probe.executablePath) {
      throw new Error(`${probe.name} CLI (${probe.command}) 未安装。${probe.installHint}`)
    }

    const session = await this.ensureSession(
      request.threadId,
      probe.executablePath,
      request.cwd,
      request.nativeSessionId,
      request.callbacks.onPhaseChange
    )
    if (session.running) throw new Error('当前 ACP 会话仍在生成中')
    session.running = true
    const stopped = () => request.signal.aborted || this.sessions.get(request.threadId) !== session
    try {
      if (stopped()) return cancelled
      await this.applyModelAndEffort(session, request.modelId, request.effort)
      if (stopped()) return cancelled
      session.currentPermissionMode = resolveAcpEffectivePermissionMode(
        request.executionMode, request.permissionMode
      )
      const mode = session.currentPermissionMode === 'read_only' ? 'plan' : 'default'
      const applied = await this.applyExecutionMode(session, mode)
      if (stopped()) return cancelled

      // A new process may allocate the same ID as the old one. Only a successful
      // load/resume or a live session proves that the previous context is present.
      const prompt = session.needsHandoff && request.getHandoffText
        ? { ...request, text: request.getHandoffText() }
        : request
      request.callbacks.onSessionId?.(session.sessionId)
      request.callbacks.onPhaseChange?.('waiting_model')
      if (stopped()) return cancelled
      session.activeTurnCallbacks = request.callbacks
      session.activeUsage = null
      session.runningExecutes.clear()
      session.backgroundTasks.clear()
      session.pendingTaskKills = 0
      session.pendingReplyNotice = null
      session.stepBoundary.reset()
      const prompts = new AcpTurnPrompts(session, applied ? 'default' : mode, () => {
        session.process.abandonedSessions.add(session.sessionId)
        if (this.sessions.get(request.threadId) === session) this.detachSession(request.threadId)
      })
      session.prompts = prompts
      const interrupted = await prompts.run(prompt, this.providerId === 'antigravity')
      session.needsHandoff = false
      const pendingNotice = session.pendingReplyNotice as ActiveAcpSession['pendingReplyNotice']
      session.pendingReplyNotice = null
      if (pendingNotice && !interrupted && !request.signal.aborted) {
        throw new Error(pendingNotice.detail)
      }
      return {
        nativeSessionId: session.sessionId,
        usage: session.activeUsage,
        stopped: interrupted || request.signal.aborted
      }
    } finally {
      session.stepBoundary.clearTimers()
      if (session.backgroundTasks.size > 0) {
        session.backgroundTasks.clear()
        request.callbacks.onBackgroundTasks?.([])
      }
      session.runningExecutes.clear()
      session.pendingTaskKills = 0
      session.pendingReplyNotice = null
      session.running = false
      session.activeTurnCallbacks = null
      session.prompts = null
      this.armIdleTimer(session.process)
    }
  }

  async disposeThread(threadId: string): Promise<void> {
    this.detachSession(threadId)
  }

  async disposeAll(): Promise<void> {
    for (const proc of [...this.sharedProcesses.values()]) {
      this.closeSharedProcess(proc)
    }
    this.sessions.clear()
  }

  private async ensureSession(
    threadId: string,
    executablePath: string,
    cwd: string,
    nativeSessionId: string | null,
    onPhaseChange?: (phase: TurnPhase) => void
  ): Promise<ActiveAcpSession> {
    const safeCwd = resolveSafeSpawnCwd(cwd)
    const existing = this.sessions.get(threadId)
    if (
      existing &&
      !existing.process.closed &&
      !existing.peer.closed &&
      existing.process.executablePath === executablePath &&
      existing.cwd === safeCwd &&
      existing.sessionId === nativeSessionId
    ) {
      this.clearIdleTimer(existing.process)
      return existing
    }
    if (existing) {
      this.detachSession(threadId)
    }

    onPhaseChange?.('connecting')
    const proc = await this.ensureSharedProcess(executablePath, safeCwd)
    proc.acquiringSessions++
    let opened: OpenedAcpSession | undefined
    try {
      opened = await this.openOrResumeAcpSession(proc, nativeSessionId)
    } finally {
      proc.acquiringSessions--
      if (!opened) this.armIdleTimer(proc)
    }
    const { sessionId, sessionResult } = opened
    if (proc.closed || proc.sessionsBySessionId.has(sessionId) || proc.abandonedSessions.has(sessionId)) {
      this.armIdleTimer(proc)
      throw new Error('无法为当前对话分配独立的 ACP 会话')
    }

    const parsed = parseModelsFromSessionResult(this.providerId, sessionResult)
    if (parsed.models.length > 0) {
      this.cachedModels = parsed.models
      this.cachedModelsAt = Date.now()
    }

    const session: ActiveAcpSession = {
      threadId,
      process: proc,
      child: proc.child,
      peer: proc.peer,
      sessionId,
      cwd: safeCwd,
      hasModelConfigOption: parsed.hasModelConfigOption,
      hasThoughtLevelOption: parsed.hasThoughtLevelOption,
      hasModeConfigOption: parsed.hasModeConfigOption,
      modeConfigId: parsed.modeConfigId,
      planModeValue: parsed.planModeValue,
      defaultModeValue: parsed.defaultModeValue,
      lastAppliedExecutionMode: null,
      currentPermissionMode: 'auto',
      running: false,
      needsHandoff: Boolean(nativeSessionId) && !opened.resumed,
      prompts: null,
      activeTurnCallbacks: null,
      activeUsage: null,
      lastAppliedModel: null,
      lastAppliedEffort: null,
      toolTitles: new Map(),
      runningExecutes: new Map(),
      backgroundTasks: new Map(),
      pendingTaskKills: 0,
      pendingReplyNotice: null,
      stepBoundary: new AcpStepBoundaryTracker(this.traits.usageEndsModelStep)
    }
    this.sessions.set(threadId, session)
    proc.sessionsBySessionId.set(sessionId, session)

    return session
  }

  private async applyModelAndEffort(
    session: ActiveAcpSession,
    modelId: string | null,
    effort: EffortLevel | null
  ): Promise<void> {
    await applyAcpModelAndEffort({
      providerId: this.providerId,
      session,
      modelId,
      effort,
      catalog: this.cachedModels ?? this.config.fallbackModels
    })
  }

  private async applyExecutionMode(
    session: ActiveAcpSession,
    executionMode: TurnExecutionMode
  ): Promise<boolean> {
    const targetValue =
      executionMode === 'plan' ? session.planModeValue : session.defaultModeValue
    if (!session.hasModeConfigOption || !session.modeConfigId || !targetValue) {
      return false
    }
    if (session.lastAppliedExecutionMode === executionMode) {
      return true
    }
    try {
      await session.peer.request(
        'session/set_config_option',
        { sessionId: session.sessionId, configId: session.modeConfigId, value: targetValue },
        10_000
      )
      session.lastAppliedExecutionMode = executionMode
      return true
    } catch {
      return false
    }
  }

  private parseAvailableCommandsNotification(method: string, params: unknown): SlashCommandItem[] {
    if (method !== 'session/update') return []
    const rec = asRecord(params)
    const update = asRecord(rec?.update)
    if (update?.sessionUpdate !== 'available_commands_update') return []
    const raw = Array.isArray(update.availableCommands) ? update.availableCommands : []
    const items: SlashCommandItem[] = []
    for (const entry of raw) {
      const e = asRecord(entry)
      const name = typeof e?.name === 'string' ? e.name.trim() : ''
      if (!name) continue
      const description = typeof e?.description === 'string' ? e.description.trim() : ''
      const inputRec = asRecord(e?.input)
      const inputHint = typeof inputRec?.hint === 'string' ? inputRec.hint.trim() : undefined
      // Classify CLI built-ins vs skills cleanly
      const isBuiltinCli = ['goal', 'compact', 'schedule', 'browser', 'plan', 'grill-me', 'teamwork', 'learn', 'boost', 'init', 'review', 'model', 'clear'].includes(name)
      items.push({
        name,
        description,
        category: isBuiltinCli ? 'agent' : 'skill',
        source: 'acp',
        ...(inputHint ? { inputHint } : {})
      })
    }
    return items
  }

  private resolveSessionForParams(
    target: SharedAcpProcess | string,
    params: unknown
  ): ActiveAcpSession | null {
    if (typeof target === 'string') {
      return this.sessions.get(target) ?? null
    }
    const rec = asRecord(params)
    const sessionId = typeof rec?.sessionId === 'string' ? rec.sessionId : null
    if (sessionId) {
      return target.sessionsBySessionId.get(sessionId) ?? null
    }
    if (target.abandonedSessions.size || target.sessionsBySessionId.size > 1) return null
    return target.sessionsBySessionId.values().next().value ?? null
  }

  private handleNotification(
    target: SharedAcpProcess | string,
    method: string,
    params: unknown
  ): void {
    if (method !== 'session/update') return
    const acpCmds = this.parseAvailableCommandsNotification(method, params)
    if (acpCmds.length > 0) {
      this.cachedLiveCommands = acpCmds
      return
    }
    const session = this.resolveSessionForParams(target, params)
    if (!session) return

    const rec = asRecord(params)
    const update = asRecord(rec?.update)
    if (!update) return
    const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : ''

    const callbacks = session.activeTurnCallbacks
    if (!callbacks || session.prompts?.cancelled) {
      // Upstream orca `antigravity-dialect.ts` (`reactiveWakeups`): record out-of-turn reports after end_turn
      if (this.traits.reactiveWakeups && !session.running) {
        if (kind === 'agent_message_chunk') {
          const content = asRecord(update.content)
          if (content?.type === 'text' && typeof content.text === 'string' && content.text.trim()) {
            this.reactiveUpdateHandler?.(session.threadId, {
              text: content.text.trim(),
              source: 'acp_reactive'
            })
          }
        } else if (kind === 'tool_call_update') {
          const rawStatus = typeof update.status === 'string' ? update.status : ''
          if (rawStatus === 'completed' || rawStatus === 'failed' || rawStatus === 'error') {
            const output = extractToolOutput(update.rawOutput, update.content)
            const title = typeof update.title === 'string' ? update.title.trim() : '后台任务'
            const summary = output?.trim()
              ? `${title}（${rawStatus}）：${output.trim().slice(0, 500)}`
              : `${title}（${rawStatus}）`
            this.reactiveUpdateHandler?.(session.threadId, {
              text: summary,
              title,
              source: 'acp_reactive'
            })
          }
        }
      }
      return
    }

    // Upstream orca `acp-session-update.ts` (`advancesPastRunningExecute`):
    // Promote running execute calls into background tasks when model advances past them.
    if (this.traits.inTurnBackgroundExecute && advancesPastRunningExecute(update, this.traits)) {
      const incomingToolCallId =
        kind === 'tool_call' && typeof update.toolCallId === 'string' ? update.toolCallId : null
      let promoted = false
      for (const [execId, execMeta] of session.runningExecutes) {
        if (incomingToolCallId && execId === incomingToolCallId) continue
        if (!session.backgroundTasks.has(execId)) {
          session.backgroundTasks.set(execId, {
            taskId: execId,
            taskType: 'local_bash',
            description: execMeta.command || execMeta.title || '后台命令',
            toolUseId: execId
          })
          promoted = true
        }
      }
      if (promoted) {
        callbacks.onBackgroundTasks?.(Array.from(session.backgroundTasks.values()))
      }
    }

    const syncStepBoundary = (): void => {
      if (!this.traits.usageEndsModelStep) return
      session.stepBoundary.advance(update)
      session.stepBoundary.sync({
        hasBackgroundWork: session.backgroundTasks.size > 0 || session.runningExecutes.size > 0,
        hasPendingSteer: Boolean(session.prompts?.hasPendingSteer),
        onSettled: () => {
          callbacks.onModelStepSettled?.({
            backgroundTasks: Array.from(session.backgroundTasks.values())
          })
        }
      })
    }

    const flushProvisionalReplyNotice = (): void => {
      if (session.pendingReplyNotice?.provisional) {
        const { raw } = session.pendingReplyNotice
        session.pendingReplyNotice = null
        callbacks.onTextDelta(raw)
      }
    }

    if (kind === 'agent_message_chunk') {
      const content = asRecord(update.content)
      if (content?.type === 'text' && typeof content.text === 'string' && content.text.length > 0) {
        session.prompts?.onOutput()
        if (this.providerId === 'cursor') {
          flushProvisionalReplyNotice()
          const notice = matchCursorReplyNotice(content.text)
          if (notice) {
            session.pendingReplyNotice = { raw: content.text, ...notice }
            syncStepBoundary()
            return
          }
        }
        callbacks.onTextDelta(content.text)
      }
      syncStepBoundary()
      return
    }

    if (kind === 'agent_thought_chunk') {
      const content = asRecord(update.content)
      if (content?.type === 'text' && typeof content.text === 'string' && content.text.length > 0) {
        session.prompts?.onOutput()
        if (this.providerId === 'cursor') flushProvisionalReplyNotice()
        callbacks.onThinkingDelta(content.text)
      }
      syncStepBoundary()
      return
    }

    if (kind === 'tool_call' || kind === 'tool_call_update') {
      if (kind === 'tool_call') {
        session.prompts?.onOutput()
        if (this.providerId === 'cursor') flushProvisionalReplyNotice()
      }
      const toolCallId =
        typeof update.toolCallId === 'string' ? update.toolCallId : randomUUID()
      const existing = session.toolTitles.get(toolCallId)
      const title =
        (typeof update.title === 'string' && update.title.trim()) ||
        existing?.title ||
        'Tool call'
      const rawStatus = typeof update.status === 'string' ? update.status : 'in_progress'
      let status: 'running' | 'completed' | 'error' =
        rawStatus === 'completed'
          ? 'completed'
          : rawStatus === 'failed' || rawStatus === 'error'
            ? 'error'
            : 'running'

      const fields = extractCommandFields(update.rawInput)
      let output = extractToolOutput(update.rawOutput, update.content)
      const rawOutputRec = asRecord(update.rawOutput)
      const exitCodeRaw = rawOutputRec?.exitCode ?? rawOutputRec?.exit_code
      const exitCode = typeof exitCodeRaw === 'number' ? exitCodeRaw : undefined
      const toolName = existing?.toolName || title

      if (this.traits.inTurnBackgroundExecute) {
        if (isAntigravityTaskKillCall(toolName, update.rawInput, rawStatus)) {
          session.pendingTaskKills += 1
        }
        if (
          status === 'error' &&
          session.pendingTaskKills > 0 &&
          isAntigravityTaskKillTermination(rawStatus, exitCode, output)
        ) {
          session.pendingTaskKills -= 1
          status = 'completed'
          output = output ? `${output}（已停止）` : '已停止'
        }
      }

      const meta: ToolCallMeta = {
        toolCallId,
        toolName,
        title,
        kind: existing?.kind || classifyToolKind(title, update.kind),
        command: fields.command ?? existing?.command,
        cwd: fields.cwd ?? existing?.cwd,
        filePath: fields.filePath ?? existing?.filePath,
        inputSummary: fields.inputSummary ?? existing?.inputSummary,
        output: output ?? existing?.output
      }
      session.toolTitles.set(toolCallId, meta)

      if (this.traits.inTurnBackgroundExecute) {
        if (status === 'running' && meta.kind === 'execute') {
          session.runningExecutes.set(toolCallId, meta)
        } else if (status === 'completed' || status === 'error') {
          session.runningExecutes.delete(toolCallId)
          if (session.backgroundTasks.delete(toolCallId)) {
            callbacks.onBackgroundTasks?.(Array.from(session.backgroundTasks.values()))
          }
        }
      }

      callbacks.onToolCall({ ...meta, status })
      syncStepBoundary()
      return
    }

    if (
      kind === 'plan' ||
      (this.traits.structuredPlanTasks && (kind === 'plan_update' || kind === 'plan_removed'))
    ) {
      const planUpdate = mapAcpSessionUpdateToPlan(update)
      if (planUpdate) {
        session.prompts?.onOutput()
        callbacks.onPlanUpdate?.(planUpdate)
      }
      syncStepBoundary()
      return
    }

    if (kind === 'usage_update') {
      const usage = parseAcpUsageUpdate(update)
      if (usage) {
        session.activeUsage = { ...(session.activeUsage ?? {}), ...usage }
        callbacks.onUsage?.(session.activeUsage)
      }
      syncStepBoundary()
      return
    }

    syncStepBoundary()
  }

  private handleIncomingRequest(
    target: SharedAcpProcess | string,
    method: string,
    params: unknown
  ): Promise<unknown> {
    const session = this.resolveSessionForParams(target, params)
    const callbacks = session?.activeTurnCallbacks
    if (!session || !callbacks || session.prompts?.cancelled) {
      return Promise.resolve(
        method === 'elicitation/create'
          ? { action: 'cancel' }
          : { outcome: { outcome: 'cancelled' } }
      )
    }

    if (method === 'elicitation/create') {
      const parsed = parseAcpFormElicitation(params, {
        stripGenericMessage: this.providerId === 'antigravity'
      })
      if (!parsed) {
        return Promise.resolve({ action: 'decline' })
      }
      const meta: QuestionRequestMeta = {
        requestId: randomUUID(),
        ...(parsed.title ? { title: parsed.title } : {}),
        questions: parsed.questions
      }
      return new Promise<unknown>((resolve) => {
        callbacks.onQuestionRequest(meta, (answers: QuestionAnswer[] | null) => {
          resolve(parsed.formatReply(answers))
        })
      })
    }

    if (method === 'cursor/ask_question') {
      const rec = asRecord(params)
      const rawQuestions = Array.isArray(rec?.questions) ? rec.questions : []
      const questions: QuestionField[] = []
      for (const rawQ of rawQuestions) {
        const q = asRecord(rawQ)
        const id = typeof q?.id === 'string' ? q.id : ''
        const prompt = typeof q?.prompt === 'string' ? q.prompt : ''
        const rawOpts = Array.isArray(q?.options) ? q.options : []
        const options = rawOpts
          .map((rawO) => {
            const o = asRecord(rawO)
            if (!o || typeof o.id !== 'string' || typeof o.label !== 'string') return null
            return { id: o.id, label: o.label }
          })
          .filter((o): o is { id: string; label: string } => o !== null)
        if (!id || !prompt || options.length === 0) continue
        questions.push({
          id,
          prompt,
          multiSelect: q?.allowMultiple === true,
          options,
          allowOther: false,
          required: true
        })
      }
      if (questions.length === 0) {
        return Promise.resolve({ outcome: { outcome: 'cancelled' } })
      }
      const title = typeof rec?.title === 'string' && rec.title.trim() ? rec.title.trim() : undefined
      const meta: QuestionRequestMeta = {
        requestId: randomUUID(),
        ...(title ? { title } : {}),
        questions
      }
      return new Promise<unknown>((resolve) => {
        callbacks.onQuestionRequest(meta, (answers: QuestionAnswer[] | null) => {
          if (!answers || answers.length === 0) {
            resolve({ outcome: { outcome: 'cancelled' } })
            return
          }
          resolve({
            outcome: {
              outcome: 'answered',
              answers: answers.map((a) => ({
                questionId: a.questionId,
                selectedOptionIds: a.optionIds
              }))
            }
          })
        })
      })
    }

    if (method === 'session/request_permission') {
      const rec = asRecord(params)
      const toolCall = asRecord(rec?.toolCall)
      const rawOptions = Array.isArray(rec?.options) ? rec.options : []
      const toolCallId = typeof toolCall?.toolCallId === 'string' ? toolCall.toolCallId : undefined
      const knownTool = toolCallId ? session.toolTitles.get(toolCallId) : undefined
      const toolInfo = enrichAcpPermissionToolInfo(toolCall, knownTool)
      const title = toolInfo.title

      const isAntigravityQuestion =
        this.providerId === 'antigravity' &&
        typeof toolCall?.toolCallId === 'string' &&
        toolCall.toolCallId.startsWith('interaction_')
      const isCursorQuestionFallback =
        this.providerId === 'cursor' &&
        rawOptions.some((rawOpt) => asRecord(rawOpt)?.optionId === '__ask_question_skip__')

      if (isAntigravityQuestion || isCursorQuestionFallback) {
        const contentText = extractToolOutput(undefined, toolCall?.content)
        const promptText = (isCursorQuestionFallback && contentText) || title || 'Question'
        const questionOptions = rawOptions
          .map((rawOpt) => {
            const o = asRecord(rawOpt)
            if (!o || typeof o.optionId !== 'string') return null
            return {
              id: o.optionId,
              label: typeof o.name === 'string' && o.name.trim() ? o.name : o.optionId
            }
          })
          .filter((o): o is { id: string; label: string } => o !== null)

        if (questionOptions.length > 0) {
          const meta: QuestionRequestMeta = {
            requestId: randomUUID(),
            questions: [
              {
                id: 'q1',
                prompt: promptText,
                multiSelect: false,
                options: questionOptions,
                allowOther: false,
                required: true
              }
            ]
          }
          return new Promise<unknown>((resolve) => {
            callbacks.onQuestionRequest(meta, (answers: QuestionAnswer[] | null) => {
              const chosenId = answers?.[0]?.optionIds[0]
              if (!chosenId) {
                resolve({ outcome: { outcome: 'cancelled' } })
                return
              }
              resolve({ outcome: { outcome: 'selected', optionId: chosenId } })
            })
          })
        }
      }

      let warning: string | undefined
      const options: ApprovalOption[] = []
      for (const rawOpt of rawOptions) {
        const o = asRecord(rawOpt)
        if (!o || typeof o.optionId !== 'string') continue
        const metaRec = asRecord(o._meta)
        const secWarn = asRecord(metaRec?.['agy.security.warning'])
        if (!warning && secWarn) {
          warning =
            (typeof secWarn.message === 'string' && secWarn.message) ||
            (typeof secWarn.title === 'string' && secWarn.title) ||
            undefined
        }
        const kindRaw = typeof o.kind === 'string' ? o.kind : ''
        const kind: ApprovalOption['kind'] =
          kindRaw === 'allow_always'
            ? 'allow_always'
            : kindRaw === 'reject_once' || kindRaw === 'reject_always'
              ? 'deny'
              : 'allow_once'
        options.push({
          id: o.optionId,
          label: typeof o.name === 'string' ? o.name : o.optionId,
          kind
        })
      }

      if (options.length === 0) {
        options.push(
          { id: 'allow', label: '允许', kind: 'allow_once' },
          { id: 'deny', label: '拒绝', kind: 'deny' }
        )
      }

      const toolKind = classifyToolKind(title, toolCall?.kind ?? knownTool?.kind)
      const decision = decideAcpPermissionRequest({
        permissionMode: session.currentPermissionMode,
        toolKind,
        title,
        command: toolInfo.command,
        warning,
        options
      })
      if (decision.action === 'auto_select') {
        if (decision.optionId === '__cancelled__') {
          return Promise.resolve({ outcome: { outcome: 'cancelled' } })
        }
        return Promise.resolve({ outcome: { outcome: 'selected', optionId: decision.optionId } })
      }

      const requestId = randomUUID()
      const approval: ApprovalMeta = {
        requestId,
        toolName: toolInfo.toolName,
        title,
        command: toolInfo.command,
        cwd: toolInfo.cwd,
        warning,
        options
      }

      return new Promise<unknown>((resolve) => {
        callbacks.onApprovalRequest(approval, (chosenOptionId: string) => {
          if (chosenOptionId === '__cancelled__') {
            resolve({ outcome: { outcome: 'cancelled' } })
            return
          }
          resolve({ outcome: { outcome: 'selected', optionId: chosenOptionId } })
        })
      })
    }

    return Promise.resolve(null)
  }
}
