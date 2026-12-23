import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type {
  ApprovalMeta,
  ChatAttachment,
  EffortLevel,
  EffortOption,
  ModelOption,
  PermissionMode,
  ProviderProbeInfo,
  QuestionAnswer,
  QuestionField,
  QuestionOption,
  QuestionRequestMeta,
  TurnExecutionMode,
  TurnUsage
} from '../../types.js'
import {
  buildSpawnEnv,
  needsWindowsCmdShell,
  probeProviderBinary,
  resolveSafeSpawnCwd,
  type AdapterRunTurnRequest,
  type SteerTurnInput,
  type StructuredAgentAdapter
} from '../adapter-contract.js'
import { parseAcpFormElicitation } from '../acp/acp-form-elicitation.js'
import { AcpJsonRpcPeer, JsonRpcError } from '../acp/acp-json-rpc-peer.js'
import { mapCodexNotificationToPlan } from '../plan-capture.js'
import { CodexOpenTextItems } from './codex-open-text-items.js'

const CODEX_FALLBACK_MODELS: readonly ModelOption[] = [
  {
    id: 'gpt-5.3-codex',
    label: 'GPT-5.3 Codex',
    provider: 'codex',
    efforts: [
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Med' },
      { value: 'high', label: 'High' },
      { value: 'xhigh', label: 'XHigh' }
    ],
    defaultEffort: 'high',
    contextWindow: 272_000
  },
  {
    id: 'gpt-5-codex',
    label: 'GPT-5 Codex',
    provider: 'codex',
    efforts: [
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Med' },
      { value: 'high', label: 'High' }
    ],
    defaultEffort: 'medium',
    contextWindow: 272_000
  },
  {
    id: 'o4-mini',
    label: 'o4-mini',
    provider: 'codex',
    efforts: [
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Med' },
      { value: 'high', label: 'High' }
    ],
    defaultEffort: 'medium',
    contextWindow: 200_000
  }
]

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

function readNum(rec: Record<string, unknown> | null, keys: readonly string[]): number | undefined {
  if (!rec) return undefined
  for (const key of keys) {
    const val = rec[key]
    if (typeof val === 'number' && Number.isFinite(val)) return val
  }
  return undefined
}

export interface CodexUsageTracker {
  turnBaselineTotalOutput: number | null
}

export function parseCodexUsageNotification(
  params: Record<string, unknown>,
  prev: TurnUsage | null,
  tracker?: CodexUsageTracker
): TurnUsage | null {
  const tokenUsage = asRecord(params.tokenUsage) ?? asRecord(params.token_usage)
  const info = asRecord(params.info)
  const directUsage = asRecord(params.usage)

  const lastUsage =
    asRecord(tokenUsage?.last) ??
    asRecord(info?.last_token_usage) ??
    asRecord(info?.lastTokenUsage) ??
    directUsage
  const totalUsage =
    asRecord(tokenUsage?.total) ??
    asRecord(info?.total_token_usage) ??
    asRecord(info?.totalTokenUsage)

  const windowVal =
    readNum(tokenUsage, ['modelContextWindow', 'model_context_window', 'contextWindow']) ??
    readNum(info, ['model_context_window', 'modelContextWindow', 'contextWindow']) ??
    readNum(params, ['modelContextWindow', 'model_context_window', 'contextWindow']) ??
    prev?.contextWindow

  const inputTokens =
    readNum(lastUsage, ['inputTokens', 'input_tokens']) ??
    readNum(totalUsage, ['inputTokens', 'input_tokens']) ??
    prev?.inputTokens
  const cachedInputTokens =
    readNum(lastUsage, ['cachedInputTokens', 'cached_input_tokens', 'cache_read_input_tokens']) ??
    readNum(totalUsage, ['cachedInputTokens', 'cached_input_tokens', 'cache_read_input_tokens']) ??
    prev?.cachedInputTokens
  const lastOut = readNum(lastUsage, ['outputTokens', 'output_tokens'])
  const totalOut = readNum(totalUsage, ['outputTokens', 'output_tokens'])
  let outputTokens: number | undefined
  if (tracker && totalOut !== undefined) {
    if (tracker.turnBaselineTotalOutput === null) {
      tracker.turnBaselineTotalOutput =
        lastOut !== undefined && totalOut >= lastOut ? totalOut - lastOut : 0
    }
    outputTokens = Math.max(0, totalOut - tracker.turnBaselineTotalOutput)
  } else {
    outputTokens = lastOut ?? totalOut ?? prev?.outputTokens
  }

  const lastTotal = readNum(lastUsage, ['totalTokens', 'total_tokens'])
  const contextTokens =
    lastTotal ??
    (inputTokens !== undefined ? inputTokens + (cachedInputTokens ?? 0) : prev?.contextTokens)

  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    cachedInputTokens === undefined &&
    contextTokens === undefined &&
    windowVal === undefined
  ) {
    return null
  }

  return {
    ...(prev ?? {}),
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(contextTokens !== undefined ? { contextTokens } : {}),
    ...(windowVal !== undefined && windowVal > 0 ? { contextWindow: windowVal } : {})
  }
}

/**
 * True when a notification names a thread other than this turn's primary thread, i.e. it
 * belongs to a subagent the turn spawned. Notifications without a thread id are kept.
 */
export function isForeignCodexThreadNotification(
  params: Record<string, unknown>,
  primaryThreadId: string | null
): boolean {
  if (!primaryThreadId) return false
  const threadId =
    typeof params.threadId === 'string'
      ? params.threadId
      : typeof params.thread_id === 'string'
        ? params.thread_id
        : null
  return threadId !== null && threadId !== primaryThreadId
}

const CODEX_PLAN_PROMPT_PREFIX =
  '[PLAN MODE · STRICTLY READ-ONLY] Analyze the codebase and formulate a concrete plan or structured blockers. Do NOT edit files or run mutating commands.'

export function resolveCodexPermissionConfig(input: {
  executionMode?: TurnExecutionMode
  permissionMode?: PermissionMode
}): {
  effectiveMode: PermissionMode
  sandbox: 'read-only' | 'workspace-write' | 'danger-full-access'
  approvalPolicy: 'on-request' | 'never'
} {
  const effectiveMode: PermissionMode =
    input.executionMode === 'plan' ? 'read_only' : (input.permissionMode ?? 'auto')
  if (effectiveMode === 'read_only') {
    return { effectiveMode, sandbox: 'read-only', approvalPolicy: 'on-request' }
  }
  if (effectiveMode === 'full_access') {
    return { effectiveMode, sandbox: 'danger-full-access', approvalPolicy: 'never' }
  }
  return { effectiveMode, sandbox: 'workspace-write', approvalPolicy: 'never' }
}

export function buildCodexThreadStartParams(input: {
  cwd: string
  modelId?: string | null
  executionMode?: TurnExecutionMode
  permissionMode?: PermissionMode
}): Record<string, unknown> {
  const perm = resolveCodexPermissionConfig(input)
  return {
    cwd: input.cwd,
    ...(input.modelId ? { model: input.modelId } : {}),
    sandbox: perm.sandbox,
    approvalPolicy: perm.approvalPolicy
  }
}

export function buildCodexTurnStartParams(input: {
  threadId: string
  text: string
  attachments?: readonly ChatAttachment[]
  modelId?: string | null
  effort?: string | null
  executionMode?: TurnExecutionMode
  permissionMode?: PermissionMode
}): Record<string, unknown> {
  const perm = resolveCodexPermissionConfig(input)
  const fileHints = (input.attachments ?? [])
    .filter((a) => a.kind === 'file' && a.path)
    .map((a) => a.path as string)
  const textWithFiles =
    fileHints.length > 0
      ? `${input.text}\n\n[Referenced files: ${fileHints.join(', ')}]`
      : input.text
  const effectiveText =
    perm.effectiveMode === 'read_only'
      ? `${CODEX_PLAN_PROMPT_PREFIX}\n\n${textWithFiles}`
      : textWithFiles
  const inputItems: Array<Record<string, unknown>> = [{ type: 'text', text: effectiveText }]
  for (const attachment of input.attachments ?? []) {
    if (attachment.kind === 'image' && attachment.base64) {
      inputItems.push({
        type: 'image',
        url: `data:${attachment.mimeType || 'image/png'};base64,${attachment.base64}`
      })
    }
  }
  return {
    threadId: input.threadId,
    input: inputItems,
    ...(input.modelId ? { model: input.modelId } : {}),
    ...(input.effort ? { effort: input.effort } : {}),
    sandbox: perm.sandbox,
    approvalPolicy: perm.approvalPolicy
  }
}

/**
 * Structured adapter for OpenAI Codex CLI (`codex app-server`) over newline-delimited JSON-RPC.
 * Reuses the user's local `~/.codex` login with zero cloud proxy.
 */
const MODEL_CACHE_TTL_MS = 15 * 60 * 1000

const CODEX_EFFORT_LABELS: Readonly<Record<EffortLevel, string>> = {
  low: 'Low',
  medium: 'Med',
  high: 'High',
  xhigh: 'XHigh'
}

const VALID_CODEX_EFFORTS = new Set<EffortLevel>(['low', 'medium', 'high', 'xhigh'])

export function parseCodexModelListResult(raw: unknown): ModelOption[] {
  const rec = asRecord(raw)
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray(rec?.data)
      ? rec.data
      : Array.isArray(rec?.models)
        ? rec.models
        : []
  const models: ModelOption[] = []
  const seen = new Set<string>()
  for (const item of list) {
    const entry = asRecord(item)
    if (!entry || entry.hidden === true) continue
    const id =
      (typeof entry.id === 'string' && entry.id.trim()) ||
      (typeof entry.model === 'string' && entry.model.trim()) ||
      ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    const label =
      (typeof entry.displayName === 'string' && entry.displayName.trim()) ||
      (typeof entry.display_name === 'string' && entry.display_name.trim()) ||
      (typeof entry.name === 'string' && entry.name.trim()) ||
      id
    const rawEfforts = Array.isArray(entry.supportedReasoningEfforts)
      ? entry.supportedReasoningEfforts
      : Array.isArray(entry.supported_reasoning_efforts)
        ? entry.supported_reasoning_efforts
        : []
    const efforts: EffortOption[] = []
    for (const rawEff of rawEfforts) {
      const effRec = asRecord(rawEff)
      const val =
        typeof rawEff === 'string'
          ? rawEff
          : (typeof effRec?.reasoningEffort === 'string' && effRec.reasoningEffort) ||
            (typeof effRec?.effort === 'string' && effRec.effort) ||
            ''
      const normalized = val.toLowerCase() as EffortLevel
      if (VALID_CODEX_EFFORTS.has(normalized) && !efforts.some((e) => e.value === normalized)) {
        efforts.push({ value: normalized, label: CODEX_EFFORT_LABELS[normalized] })
      }
    }
    const rawDefaultEffort =
      typeof entry.defaultReasoningEffort === 'string'
        ? entry.defaultReasoningEffort
        : typeof entry.default_reasoning_effort === 'string'
          ? entry.default_reasoning_effort
          : undefined
    const defaultEffort =
      rawDefaultEffort && VALID_CODEX_EFFORTS.has(rawDefaultEffort.toLowerCase() as EffortLevel)
        ? (rawDefaultEffort.toLowerCase() as EffortLevel)
        : undefined
    const contextWindow = readNum(entry, [
      'contextWindow',
      'context_window',
      'modelContextWindow',
      'model_context_window'
    ])
    models.push({
      id,
      label,
      provider: 'codex',
      efforts,
      ...(defaultEffort ? { defaultEffort } : {}),
      ...(contextWindow ? { contextWindow } : {})
    })
  }
  return models
}

const DEFAULT_CODEX_IDLE_TIMEOUT_MS = 10 * 60 * 1000

export interface CodexAppServerAdapterOptions {
  spawnFn?: typeof spawn
  probeFn?: () => Promise<ProviderProbeInfo>
  idleTimeoutMs?: number
}

interface ActiveCodexTurn {
  workbenchThreadId: string
  codexThreadId: string
  request: AdapterRunTurnRequest
  codexPerm: ReturnType<typeof resolveCodexPermissionConfig>
  latestUsage: TurnUsage | null
  codexUsageTracker: CodexUsageTracker
  openTextItems: CodexOpenTextItems
  planDraftByItemId: Map<string, string>
  activeTurnId: string | null
  openingEvents: Array<{ method: string; params: Record<string, unknown> }> | null
  interrupting: boolean
  stopped: boolean
  settled: boolean
  resolve: () => void
  reject: (err: Error) => void
}

interface SharedCodexServer {
  executablePath: string
  child: ChildProcessWithoutNullStreams
  peer: AcpJsonRpcPeer
  initialized: Promise<void>
  closed: boolean
  staleAuth?: boolean
  activeTurnsByCodexThreadId: Map<string, ActiveCodexTurn>
  activeTurnsByWorkbenchThreadId: Map<string, ActiveCodexTurn>
  loadedCodexThreads: Map<string, { cwd: string; mode: PermissionMode }>
  idleTimer: ReturnType<typeof setTimeout> | null
}

const CODEX_AUTH_ERROR_PATTERN =
  /unauthorized|notSignedIn|not signed in|http\s*401|status\s*401|authentication_error|invalid_api_key|token expired|token revoked/i

export function isCodexUnauthorizedError(source: unknown): boolean {
  if (!source) return false
  if (typeof source === 'string') {
    return CODEX_AUTH_ERROR_PATTERN.test(source)
  }
  if (source instanceof Error) {
    return CODEX_AUTH_ERROR_PATTERN.test(source.message)
  }
  const rec = asRecord(source)
  if (!rec) return false
  if (rec.codexErrorInfo === 'unauthorized') return true
  if (rec.httpStatusCode === 401 || rec.status === 401) return true
  if (typeof rec.message === 'string' && CODEX_AUTH_ERROR_PATTERN.test(rec.message)) return true
  if (
    typeof rec.additionalDetails === 'string' &&
    CODEX_AUTH_ERROR_PATTERN.test(rec.additionalDetails)
  ) {
    return true
  }
  return (
    isCodexUnauthorizedError(rec.error) ||
    isCodexUnauthorizedError(rec.turn) ||
    isCodexUnauthorizedError(rec.data)
  )
}

function codexTurnId(params: Record<string, unknown> | null): string | null {
  const id = params?.turnId ?? params?.turn_id ?? asRecord(params?.turn)?.id
  return typeof id === 'string' && id.length > 0 ? id : null
}

// Read summaries only. Older app-servers without paginated history use the local handoff.
async function codexForkHistory(
  peer: AcpJsonRpcPeer,
  threadId: string,
  boundary: { through: string } | { maxLength: number }
): Promise<string[]> {
  const ids: string[] = []
  const seen = new Set<string>()
  let cursor: string | null = null
  do {
    const page = asRecord(await peer.request('thread/turns/list', {
      threadId, cursor, sortDirection: 'asc', limit: 100, itemsView: 'summary'
    }, 10_000))
    if (!Array.isArray(page?.data)) throw new Error('无法读取 Codex 对话历史')
    for (const entry of page.data) {
      const turn = asRecord(entry)
      if (typeof turn?.id !== 'string' || !turn.id) throw new Error('无法确认 Codex 回合 ID')
      ids.push(turn.id)
      if ('through' in boundary && turn.id === boundary.through) {
        if (turn.status === 'inProgress') throw new Error('该回合尚未结束')
        return ids
      }
      if ('maxLength' in boundary && ids.length > boundary.maxLength) {
        throw new Error('Codex 分支包含目标回合之后的消息')
      }
    }
    if (page.nextCursor == null) break
    if (typeof page.nextCursor !== 'string' || !page.nextCursor || seen.has(page.nextCursor)) {
      throw new Error('无法确认 Codex 分支范围')
    }
    cursor = page.nextCursor
    seen.add(cursor)
  } while (cursor)
  if ('through' in boundary) throw new Error('找不到所选的 Codex 回合')
  return ids
}

function isCodexThreadNotLoadedError(err: unknown): boolean {
  if (err instanceof JsonRpcError) {
    return /not found|not loaded|unknown thread|no such thread|missing thread|invalid thread/i.test(
      err.message
    )
  }
  if (err instanceof Error) {
    return /not found|not loaded|unknown thread|no such thread|missing thread/i.test(err.message)
  }
  return false
}

export class CodexAppServerAdapter implements StructuredAgentAdapter {
  readonly providerId = 'codex' as const
  private readonly spawnFn: typeof spawn
  private readonly probeFn?: () => Promise<ProviderProbeInfo>
  private readonly idleTimeoutMs: number
  private cachedProbe: ProviderProbeInfo | null = null
  private probing: Promise<ProviderProbeInfo> | null = null
  private cachedModels: ModelOption[] | null = null
  private cachedModelsAt = 0
  private sharedServer: SharedCodexServer | null = null
  private connectingServer: Promise<{ server: SharedCodexServer; reused: boolean }> | null = null
  private readonly workbenchToCodexThreadId = new Map<string, string>()

  constructor(options: CodexAppServerAdapterOptions = {}) {
    this.spawnFn = options.spawnFn ?? spawn
    this.probeFn = options.probeFn
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_CODEX_IDLE_TIMEOUT_MS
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

  private clearIdleTimer(server: SharedCodexServer): void {
    if (server.idleTimer) {
      clearTimeout(server.idleTimer)
      server.idleTimer = null
    }
  }

  private finalizeServerIdle(server: SharedCodexServer): void {
    if (
      server.staleAuth &&
      server.activeTurnsByWorkbenchThreadId.size === 0 &&
      server.activeTurnsByCodexThreadId.size === 0
    ) {
      this.closeServer(server)
      return
    }
    this.armIdleTimer(server)
  }

  private armIdleTimer(server: SharedCodexServer): void {
    this.clearIdleTimer(server)
    if (
      server.closed ||
      server.peer.closed ||
      server.activeTurnsByWorkbenchThreadId.size > 0 ||
      this.idleTimeoutMs <= 0
    ) {
      return
    }
    server.idleTimer = setTimeout(() => {
      server.idleTimer = null
      if (server.activeTurnsByWorkbenchThreadId.size === 0) {
        this.closeServer(server)
      }
    }, this.idleTimeoutMs)
    server.idleTimer.unref?.()
  }

  private closeServer(server: SharedCodexServer, error?: Error): void {
    if (server.closed) return
    server.closed = true
    this.clearIdleTimer(server)
    if (this.sharedServer === server) {
      this.sharedServer = null
    }
    for (const turn of [...server.activeTurnsByWorkbenchThreadId.values()]) {
      if (turn.settled) continue
      turn.settled = true
      if (turn.stopped || turn.request.signal.aborted) {
        turn.resolve()
      } else {
        turn.reject(error ?? new Error('Codex app-server exited unexpectedly'))
      }
    }
    server.activeTurnsByWorkbenchThreadId.clear()
    server.activeTurnsByCodexThreadId.clear()
    server.loadedCodexThreads.clear()
    server.peer.close(error)
    try {
      server.child.kill('SIGTERM')
    } catch {
      // Ignore already exited child
    }
  }

  private resolveTargetTurn(
    server: SharedCodexServer,
    params: Record<string, unknown> | null
  ): ActiveCodexTurn | null {
    const threadId =
      typeof params?.threadId === 'string'
        ? params.threadId
        : typeof params?.thread_id === 'string'
          ? params.thread_id
          : null
    const turn = threadId !== null
      ? server.activeTurnsByCodexThreadId.get(threadId)
      : server.activeTurnsByCodexThreadId.size === 1
        ? server.activeTurnsByCodexThreadId.values().next().value
        : null
    const id = codexTurnId(params)
    if (!turn || (turn.activeTurnId && id && id !== turn.activeTurnId)) return null
    return turn
  }

  private handleServerNotification(
    server: SharedCodexServer,
    method: string,
    params: unknown
  ): void {
    const rec = asRecord(params)
    if (!rec) return
    const turn = this.resolveTargetTurn(server, rec)
    if (!turn || turn.settled) return
    // Notifications may precede turn/start's response, including frames from the previous turn.
    if (turn.openingEvents) {
      turn.openingEvents.push({ method, params: rec })
      return
    }
    if (turn.stopped && method !== 'turn/completed') return

    const flushDiscards = (incomingItemId: string | null, incomingType?: string): void => {
      const discarded = turn.openTextItems.consumeDiscardsForOutput(incomingItemId, incomingType)
      if (discarded.length === 0) return
      const textIds: string[] = []
      for (const entry of discarded) {
        if (entry.type === 'plan') {
          turn.planDraftByItemId.delete(entry.itemId)
          turn.request.callbacks.onPlanUpdate?.({
            source: 'codex_plan_item',
            planId: entry.itemId,
            removed: true
          })
        } else {
          textIds.push(entry.itemId)
        }
      }
      if (textIds.length > 0) {
        turn.request.callbacks.onDiscardText?.(textIds)
      }
    }

    const readItemId = (obj: Record<string, unknown>): string | undefined => {
      const direct = obj.itemId ?? obj.item_id
      if (typeof direct === 'string' && direct.trim()) return direct.trim()
      const nested = asRecord(obj.item)?.id
      return typeof nested === 'string' && nested.trim() ? nested.trim() : undefined
    }

    if (method === 'item/agentMessage/delta' || method === 'codex/event/agent_message_delta') {
      const delta = typeof rec.delta === 'string' ? rec.delta : ''
      if (delta) {
        const streamId = readItemId(rec)
        flushDiscards(streamId ?? null, 'agentMessage')
        if (streamId) turn.openTextItems.note(streamId, 'agentMessage')
        turn.request.callbacks.onTextDelta(delta, streamId ? { streamId } : undefined)
      }
    } else if (method === 'item/plan/delta') {
      // Upstream orca: `codex-structured-item-stream-events.ts` (`item/plan/delta` -> `plan`)
      if (!isForeignCodexThreadNotification(rec, turn.codexThreadId)) {
        const delta = typeof rec.delta === 'string' ? rec.delta : ''
        const itemId = readItemId(rec) ?? 'codex-plan-default'
        if (delta) {
          flushDiscards(itemId, 'plan')
          turn.openTextItems.note(itemId, 'plan')
          const next = (turn.planDraftByItemId.get(itemId) ?? '') + delta
          turn.planDraftByItemId.set(itemId, next)
          turn.request.callbacks.onPlanUpdate?.({
            source: 'codex_plan_item',
            planId: itemId,
            markdown: next
          })
        }
      }
    } else if (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') {
      const delta = typeof rec.delta === 'string' ? rec.delta : ''
      if (delta) {
        const itemId = readItemId(rec)
        flushDiscards(itemId ?? null, 'reasoning')
        if (itemId) turn.openTextItems.note(itemId, 'reasoning')
        turn.request.callbacks.onThinkingDelta(delta)
      }
    } else if (method === 'thread/tokenUsage/updated' || method === 'codex/event/token_count') {
      const parsed = parseCodexUsageNotification(rec, turn.latestUsage, turn.codexUsageTracker)
      if (parsed) {
        turn.latestUsage = parsed
        turn.request.callbacks.onUsage?.(turn.latestUsage)
      }
    } else if (method === 'item/started' || method === 'item/completed') {
      const item = asRecord(rec.item)
      const itemType = typeof item?.type === 'string' ? item.type : ''
      const itemId = typeof item?.id === 'string' && item.id.trim() ? item.id.trim() : undefined

      if (method === 'item/started' && itemId) {
        flushDiscards(itemId, itemType)
        if (CodexOpenTextItems.isTrackedType(itemType)) {
          turn.openTextItems.note(itemId, itemType)
        }
      } else if (method === 'item/completed' && itemId) {
        // Completed items are sealed and must never be discarded by later retries (Contract §12.3 rule 4)
        turn.openTextItems.complete(itemId)
        if (itemType === 'plan') {
          turn.planDraftByItemId.delete(itemId)
        }
      }

      if (itemType === 'commandExecution' || itemType === 'fileChange') {
        const cmd = typeof item?.command === 'string' ? item.command : undefined
        turn.request.callbacks.onToolCall({
          toolCallId: itemId ?? randomUUID(),
          toolName: itemType,
          title: cmd ? `运行命令: ${cmd.slice(0, 60)}` : '修改文件',
          kind: itemType === 'commandExecution' ? 'execute' : 'edit',
          command: cmd,
          output: typeof item?.aggregatedOutput === 'string' ? item.aggregatedOutput : undefined,
          status: method === 'item/completed' ? 'completed' : 'running'
        })
      } else if (!isForeignCodexThreadNotification(rec, turn.codexThreadId)) {
        const planUpdate = mapCodexNotificationToPlan(method, rec)
        if (planUpdate) {
          turn.request.callbacks.onPlanUpdate?.(planUpdate)
        }
      }
    } else if (method === 'turn/plan/updated' || method === 'codex/event/plan_update') {
      if (!isForeignCodexThreadNotification(rec, turn.codexThreadId)) {
        const planUpdate = mapCodexNotificationToPlan(method, rec)
        if (planUpdate) {
          turn.request.callbacks.onPlanUpdate?.(planUpdate)
        }
      }
    } else if (method === 'turn/completed') {
      turn.openTextItems.clear()
      turn.planDraftByItemId.clear()
      const parsed = parseCodexUsageNotification(rec, turn.latestUsage, turn.codexUsageTracker)
      if (parsed) {
        turn.latestUsage = parsed
        turn.request.callbacks.onUsage?.(turn.latestUsage)
      }
      turn.settled = true
      const completed = asRecord(rec.turn)
      if (completed?.status === 'failed' && !turn.stopped) {
        if (isCodexUnauthorizedError(rec) || isCodexUnauthorizedError(completed.error)) {
          server.staleAuth = true
        }
        const message = asRecord(completed.error)?.message
        turn.reject(new Error(typeof message === 'string' ? message : 'Codex 回合执行失败'))
      } else {
        turn.stopped ||= completed?.status === 'interrupted'
        turn.resolve()
      }
    } else if (method === 'error' && rec.willRetry === true) {
      // Upstream orca `codex-open-text-items.ts`: mark open drafts abandoned; discard only when retry produces output
      turn.openTextItems.markAbandoned()
    } else if (method === 'error' && !rec.willRetry) {
      if (isCodexUnauthorizedError(rec)) {
        server.staleAuth = true
      }
      const message = rec.message ?? asRecord(rec.error)?.message
      const msg = typeof message === 'string' ? message : 'Codex turn error'
      turn.settled = true
      turn.reject(new Error(msg))
    }
  }

  private handleServerRequest(
    server: SharedCodexServer,
    method: string,
    params: unknown
  ): Promise<unknown> | unknown {
    const rec = asRecord(params)
    const target = this.resolveTargetTurn(server, rec)
    const turn = target && !target.stopped && !target.openingEvents ? target : null

    if (method === 'item/tool/requestUserInput') {
      if (!turn || turn.settled) {
        return { answers: {} }
      }
      const rawQuestions = Array.isArray(rec?.questions) ? rec.questions : []
      const fields: QuestionField[] = []
      for (let i = 0; i < rawQuestions.length; i++) {
        const q = asRecord(rawQuestions[i])
        if (!q) continue
        const id = typeof q.id === 'string' && q.id.trim() ? q.id.trim() : `q${i + 1}`
        const prompt = typeof q.question === 'string' && q.question.trim() ? q.question.trim() : ''
        if (!prompt) continue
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
        fields.push({
          id,
          ...(header ? { header } : {}),
          prompt,
          multiSelect: false,
          options,
          allowOther: q.isOther === true || options.length === 0,
          required: true
        })
      }
      if (fields.length === 0) {
        return { answers: {} }
      }
      const meta: QuestionRequestMeta = {
        requestId: randomUUID(),
        questions: fields
      }
      return new Promise((resolve) => {
        turn.request.callbacks.onQuestionRequest(meta, (answers: QuestionAnswer[] | null) => {
          if (!answers) {
            resolve({ answers: {} })
            return
          }
          const mapped: Record<string, { answers: string[] }> = {}
          for (const field of fields) {
            const ans = answers.find((a) => a.questionId === field.id)
            if (!ans) continue
            const other = ans.otherText?.trim()
            const selectedLabel = ans.optionIds
              .map((optId) => field.options.find((opt) => opt.id === optId)?.label)
              .find((lbl): lbl is string => Boolean(lbl))
            const value = other || selectedLabel
            if (value) {
              mapped[field.id] = { answers: [value] }
            }
          }
          resolve({ answers: mapped })
        })
      })
    }

    if (method === 'mcpServer/elicitation/request') {
      if (turn && !turn.settled && rec?.mode === 'form') {
        const parsed = parseAcpFormElicitation(params)
        if (parsed) {
          const meta: QuestionRequestMeta = {
            requestId: randomUUID(),
            ...(parsed.title ? { title: parsed.title } : {}),
            questions: parsed.questions
          }
          return new Promise((resolve) => {
            turn.request.callbacks.onQuestionRequest(meta, (answers) => {
              resolve({ ...parsed.formatReply(answers), _meta: null })
            })
          })
        }
      }
      return { action: 'decline', content: null, _meta: null }
    }

    if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
      if (!turn || turn.settled) {
        return { decision: 'decline' }
      }
      if (turn.codexPerm.effectiveMode === 'read_only' && method === 'item/fileChange/requestApproval') {
        return { decision: 'decline' }
      }
      if (turn.codexPerm.effectiveMode === 'full_access') {
        return { decision: 'acceptForSession' }
      }
      const requestId = randomUUID()
      const approval: ApprovalMeta = {
        requestId,
        title: method.includes('command') ? '允许 Codex 执行命令' : '允许 Codex 修改文件',
        command: typeof rec?.command === 'string' ? rec.command : undefined,
        cwd: typeof rec?.cwd === 'string' ? rec.cwd : undefined,
        options: [
          { id: 'accept', label: '允许一次', kind: 'allow_once' },
          { id: 'acceptForSession', label: '本会话始终允许', kind: 'allow_always' },
          { id: 'decline', label: '拒绝', kind: 'deny' }
        ]
      }
      return new Promise((resolve) => {
        turn.request.callbacks.onApprovalRequest(approval, (optionId) => {
          resolve({ decision: optionId === '__cancelled__' ? 'decline' : optionId })
        })
      })
    }

    return null
  }

  private async ensureSharedServer(
    executablePath: string,
    cwd: string
  ): Promise<{ server: SharedCodexServer; reused: boolean }> {
    const existing = this.sharedServer
    if (
      existing &&
      !existing.closed &&
      !existing.peer.closed &&
      !existing.staleAuth &&
      existing.executablePath === executablePath
    ) {
      this.clearIdleTimer(existing)
      await existing.initialized
      if (!existing.closed && !existing.peer.closed && !existing.staleAuth) {
        return { server: existing, reused: true }
      }
    }

    if (existing) {
      this.closeServer(existing)
    }

    if (this.connectingServer) {
      const { server } = await this.connectingServer
      if (!server.closed && !server.peer.closed && !server.staleAuth && server.executablePath === executablePath) {
        return { server, reused: true }
      }
    }

    const launchPromise = this.spawnSharedServer(executablePath, cwd).finally(() => {
      if (this.connectingServer === launchPromise) {
        this.connectingServer = null
      }
    })
    this.connectingServer = launchPromise
    return launchPromise
  }

  private async spawnSharedServer(
    executablePath: string,
    cwd: string
  ): Promise<{ server: SharedCodexServer; reused: boolean }> {

    const safeCwd = resolveSafeSpawnCwd(cwd)
    const child = this.spawnFn(executablePath, ['app-server'], {
      cwd: safeCwd,
      env: buildSpawnEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: needsWindowsCmdShell(executablePath)
    })
    let spawnError: Error | null = null
    let server: SharedCodexServer | null = null
    child.on('error', (err) => {
      spawnError = err
      if (server) {
        this.closeServer(server, err)
      }
    })
    child.once('exit', () => {
      if (server) {
        this.closeServer(server)
      }
    })
    child.stdin.on('error', () => {
      // Ignore EPIPE on early exit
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
        throw errAfterTick
      }
    }

    let resolvedServer!: SharedCodexServer
    const peer = new AcpJsonRpcPeer(child.stdout, child.stdin, {
      onNotification: (method, params) => this.handleServerNotification(resolvedServer, method, params),
      onRequest: (method, params) => this.handleServerRequest(resolvedServer, method, params),
      onClose: (err) => this.closeServer(resolvedServer, spawnError ?? err)
    })

    const initialized = (async () => {
      if (spawnError) throw spawnError
      await peer.request(
        'initialize',
        { clientInfo: { name: 'aidevlib-studio', version: '0.1.0' }, capabilities: { experimentalApi: true } },
        15_000
      )
      peer.notify('initialized', {})
    })()

    resolvedServer = {
      executablePath,
      child,
      peer,
      initialized,
      closed: false,
      staleAuth: false,
      activeTurnsByCodexThreadId: new Map(),
      activeTurnsByWorkbenchThreadId: new Map(),
      loadedCodexThreads: new Map(),
      idleTimer: null
    }
    server = resolvedServer
    this.sharedServer = resolvedServer

    try {
      await initialized
    } catch (err) {
      const rootErr = spawnError ?? (err instanceof Error ? err : new Error(String(err)))
      this.closeServer(resolvedServer, rootErr)
      throw rootErr
    }

    return { server, reused: false }
  }

  async warmup(cwd?: string): Promise<void> {
    if (this.sharedServer && !this.sharedServer.peer.closed) return
    const probe = this.cachedProbe ?? (await this.probe())
    if (!probe.installed || !probe.executablePath) return
    const { server } = await this.ensureSharedServer(probe.executablePath, resolveSafeSpawnCwd(cwd))
    this.armIdleTimer(server)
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
      return [...CODEX_FALLBACK_MODELS]
    }
    const safeCwd = resolveSafeSpawnCwd(cwd)
    let server: SharedCodexServer | null = null
    try {
      const ensured = await this.ensureSharedServer(probe.executablePath, safeCwd)
      server = ensured.server
      const result = await server.peer.request('model/list', { includeHidden: false }, 8_000)
      const parsed = parseCodexModelListResult(result)
      if (parsed.length > 0) {
        this.cachedModels = parsed
        this.cachedModelsAt = Date.now()
        return parsed
      }
    } catch (err) {
      if (server && isCodexUnauthorizedError(err)) {
        server.staleAuth = true
      }
      // Fall back to static defaults when codex CLI is offline or unauthenticated
    } finally {
      if (server) {
        this.finalizeServerIdle(server)
      }
    }
    return [...CODEX_FALLBACK_MODELS]
  }

  async forkSession(input: { cwd: string; nativeSessionId: string; checkpoint: string }): Promise<string> {
    const probe = this.cachedProbe ?? (await this.probe())
    if (!probe.installed || !probe.executablePath) throw new Error('Codex CLI 未安装')
    const { server } = await this.ensureSharedServer(probe.executablePath, input.cwd)
    try {
      const prefix = await codexForkHistory(server.peer, input.nativeSessionId, {
        through: input.checkpoint
      })
      const copy = asRecord(await server.peer.request('thread/fork', {
        threadId: input.nativeSessionId,
        lastTurnId: input.checkpoint,
        excludeTurns: true,
        threadSource: 'user',
        cwd: input.cwd
      }, 15_000))
      const id = asRecord(copy?.thread)?.id
      if (typeof id !== 'string' || !id.trim() || id === input.nativeSessionId ||
          server.loadedCodexThreads.has(id)) {
        throw new Error('Codex 未返回独立的会话副本')
      }
      // Some versions ignore lastTurnId and copy the full conversation.
      const captured = await codexForkHistory(server.peer, id, { maxLength: prefix.length })
      if (captured.length !== prefix.length || captured.some((turn, i) => turn !== prefix[i])) {
        throw new Error('Codex 分支未保留所选回合的完整历史')
      }
      return id
    } finally {
      this.armIdleTimer(server)
    }
  }

  async steerTurn(input: SteerTurnInput): Promise<'accepted' | 'unavailable'> {
    const server = this.sharedServer
    const turn = server?.activeTurnsByWorkbenchThreadId.get(input.threadId)
    if (
      !server || server.peer.closed || !turn?.activeTurnId ||
      turn.settled || turn.stopped || turn.request.signal.aborted
    ) return 'unavailable'

    const expectedTurnId = turn.activeTurnId
    const { input: items } = buildCodexTurnStartParams({
      ...input,
      permissionMode: turn.codexPerm.effectiveMode
    })
    try {
      const reply = asRecord(await server.peer.request('turn/steer', {
        threadId: turn.codexThreadId,
        expectedTurnId,
        clientUserMessageId: input.clientMessageId,
        input: items
      }, 15_000))
      if (codexTurnId(reply) !== expectedTurnId) {
        throw new Error('Codex 未确认补充消息的目标回合')
      }
      return 'accepted'
    } catch (error) {
      // A transport failure may have happened after delivery. Never replay it automatically.
      if (error instanceof JsonRpcError && (
        [-32600, -32601, -32602].includes(error.code) ||
        asRecord(asRecord(error.data)?.codexErrorInfo)?.activeTurnNotSteerable ||
        /no active turn|turn (?:is )?not running|cannot steer/i.test(error.message)
      )) return 'unavailable'
      throw error
    }
  }

  private interrupt(server: SharedCodexServer, turn: ActiveCodexTurn): void {
    turn.stopped = true
    // If Stop won the race with turn/start, the start reply will supply the missing id.
    if (!turn.activeTurnId || turn.settled || turn.interrupting) return
    turn.interrupting = true
    void server.peer.request('turn/interrupt', {
      threadId: turn.codexThreadId,
      turnId: turn.activeTurnId
    }, 5_000).then(() => {
      if (turn.settled) return
      turn.settled = true
      turn.resolve()
    }, (error) => {
      if (turn.settled) return
      turn.settled = true
      server.loadedCodexThreads.delete(turn.codexThreadId)
      if (error instanceof JsonRpcError && error.code === -32600) {
        turn.resolve()
      } else {
        turn.reject(new Error('Codex 未确认当前回合已停止', { cause: error }))
      }
    })
  }

  async runTurn(request: AdapterRunTurnRequest): Promise<{
    nativeSessionId: string | null
    usage: TurnUsage | null
    stopped: boolean
  }> {
    const cancelled = { nativeSessionId: request.nativeSessionId, usage: null, stopped: true }
    if (request.signal.aborted) return cancelled
    const probe = this.cachedProbe ?? (await this.probe())
    if (!probe.installed || !probe.executablePath) {
      throw new Error(`${probe.name} CLI (${probe.command}) 未安装。${probe.installHint}`)
    }

    if (request.signal.aborted) return cancelled
    const existingServer = this.sharedServer
    const needsColdConnect =
      !existingServer ||
      existingServer.closed ||
      existingServer.peer.closed ||
      existingServer.staleAuth ||
      existingServer.executablePath !== probe.executablePath
    if (needsColdConnect) {
      request.callbacks.onPhaseChange?.('connecting')
    }

    const { server } = await this.ensureSharedServer(probe.executablePath, request.cwd)
    try {
      if (request.signal.aborted) return cancelled
      return await this.runServerTurn(server, request)
    } catch (err) {
      if (isCodexUnauthorizedError(err)) {
        server.staleAuth = true
      }
      throw err
    } finally {
      this.finalizeServerIdle(server)
    }
  }

  private async runServerTurn(server: SharedCodexServer, request: AdapterRunTurnRequest) {
    const cancelled = { nativeSessionId: request.nativeSessionId, usage: null, stopped: true }
    let resolvedThreadId = request.nativeSessionId
    const codexPerm = resolveCodexPermissionConfig({
      executionMode: request.executionMode,
      permissionMode: request.permissionMode
    })

    const resumeCodexThread = async (threadIdToResume: string): Promise<string> => {
      const resumed = asRecord(
        await server.peer.request(
          'thread/resume',
          {
            threadId: threadIdToResume,
            cwd: request.cwd,
            sandbox: codexPerm.sandbox,
            approvalPolicy: codexPerm.approvalPolicy
          },
          15_000
        )
      )
      const threadObj = asRecord(resumed?.thread)
      const finalId = typeof threadObj?.id === 'string' ? threadObj.id : threadIdToResume
      server.loadedCodexThreads.set(finalId, { cwd: request.cwd, mode: codexPerm.effectiveMode })
      return finalId
    }

    let skippedResume = false
    if (resolvedThreadId) {
      const loaded = server.loadedCodexThreads.get(resolvedThreadId)
      if (loaded && loaded.cwd === request.cwd && loaded.mode === codexPerm.effectiveMode) {
        skippedResume = true
      } else {
        resolvedThreadId = await resumeCodexThread(resolvedThreadId)
      }
    } else {
      const started = asRecord(
        await server.peer.request(
          'thread/start',
          buildCodexThreadStartParams({
            cwd: request.cwd,
            modelId: request.modelId,
            executionMode: request.executionMode,
            permissionMode: request.permissionMode
          }),
          15_000
        )
      )
      const threadObj = asRecord(started?.thread)
      if (typeof threadObj?.id !== 'string' || !threadObj.id) throw new Error('Codex 未返回会话 ID')
      resolvedThreadId = threadObj.id
      server.loadedCodexThreads.set(resolvedThreadId, { cwd: request.cwd, mode: codexPerm.effectiveMode })
    }
    if (request.signal.aborted) return cancelled
    if (server.activeTurnsByCodexThreadId.has(resolvedThreadId) ||
        server.activeTurnsByWorkbenchThreadId.has(request.threadId)) {
      throw new Error('Codex 当前会话仍在生成中')
    }

    this.workbenchToCodexThreadId.set(request.threadId, resolvedThreadId)
    request.callbacks.onSessionId?.(resolvedThreadId)

    let turnDoneResolve!: () => void
    let turnDoneReject!: (err: Error) => void
    const turnDone = new Promise<void>((res, rej) => {
      turnDoneResolve = res
      turnDoneReject = rej
    })

    // Connection loss can reject both turn/start and turnDone in the same tick.
    void turnDone.catch(() => {})

    const activeTurn: ActiveCodexTurn = {
      workbenchThreadId: request.threadId,
      codexThreadId: resolvedThreadId,
      request,
      codexPerm,
      latestUsage: null,
      codexUsageTracker: { turnBaselineTotalOutput: null },
      openTextItems: new CodexOpenTextItems(),
      planDraftByItemId: new Map(),
      activeTurnId: null,
      openingEvents: [],
      interrupting: false,
      stopped: false,
      settled: false,
      resolve: turnDoneResolve,
      reject: turnDoneReject
    }

    server.activeTurnsByWorkbenchThreadId.set(request.threadId, activeTurn)
    server.activeTurnsByCodexThreadId.set(resolvedThreadId, activeTurn)

    const onAbort = (): void => this.interrupt(server, activeTurn)
    request.signal.addEventListener('abort', onAbort, { once: true })

    const startTurnRpc = (codexThreadId: string): Promise<unknown> =>
      server.peer.request(
        'turn/start',
        buildCodexTurnStartParams({
          threadId: codexThreadId,
          text: request.text,
          attachments: request.attachments,
          modelId: request.modelId,
          effort: request.effort,
          executionMode: request.executionMode,
          permissionMode: request.permissionMode
        }),
        15_000
      )

    try {
      if (request.signal.aborted) return cancelled
      request.callbacks.onPhaseChange?.('waiting_model')
      if (request.signal.aborted) return cancelled
      let rawTurnResult: unknown
      try {
        rawTurnResult = await startTurnRpc(resolvedThreadId)
      } catch (err) {
        if (activeTurn.stopped) return cancelled
        if (skippedResume && isCodexThreadNotLoadedError(err)) {
          server.loadedCodexThreads.delete(resolvedThreadId)
          const reResumedId = await resumeCodexThread(resolvedThreadId)
          if (reResumedId !== resolvedThreadId) {
            server.activeTurnsByCodexThreadId.delete(resolvedThreadId)
            resolvedThreadId = reResumedId
            activeTurn.codexThreadId = resolvedThreadId
            this.workbenchToCodexThreadId.set(request.threadId, resolvedThreadId)
            server.activeTurnsByCodexThreadId.set(resolvedThreadId, activeTurn)
            request.callbacks.onSessionId?.(resolvedThreadId)
          }
          if (activeTurn.stopped) return cancelled
          rawTurnResult = await startTurnRpc(resolvedThreadId)
        } else {
          throw err
        }
      }
      activeTurn.activeTurnId = codexTurnId(asRecord(rawTurnResult))
      if (!activeTurn.activeTurnId) throw new Error('Codex 未返回回合 ID')
      const early = activeTurn.openingEvents
      activeTurn.openingEvents = null
      for (const event of early ?? []) {
        this.handleServerNotification(server, event.method, event.params)
      }
      if (activeTurn.stopped) {
        this.interrupt(server, activeTurn)
      } else {
        request.callbacks.onCheckpoint?.(activeTurn.activeTurnId)
        if (!activeTurn.settled) request.callbacks.onSteerReady?.()
      }

      await turnDone
      return {
        nativeSessionId: resolvedThreadId,
        usage: activeTurn.latestUsage,
        stopped: activeTurn.stopped
      }
    } finally {
      request.signal.removeEventListener('abort', onAbort)
      if (server.activeTurnsByWorkbenchThreadId.get(request.threadId) === activeTurn) {
        server.activeTurnsByWorkbenchThreadId.delete(request.threadId)
      }
      if (server.activeTurnsByCodexThreadId.get(activeTurn.codexThreadId) === activeTurn) {
        server.activeTurnsByCodexThreadId.delete(activeTurn.codexThreadId)
      }
    }
  }

  async disposeThread(threadId: string): Promise<void> {
    const server = this.sharedServer
    const codexThreadId = this.workbenchToCodexThreadId.get(threadId)
    this.workbenchToCodexThreadId.delete(threadId)
    if (!server) return

    const activeTurn = server.activeTurnsByWorkbenchThreadId.get(threadId)
    if (activeTurn) this.interrupt(server, activeTurn)
    const targetCodexId = codexThreadId ?? activeTurn?.codexThreadId
    if (targetCodexId) {
      server.loadedCodexThreads.delete(targetCodexId)
    }
    this.finalizeServerIdle(server)
  }

  async disposeAll(): Promise<void> {
    this.workbenchToCodexThreadId.clear()
    if (this.sharedServer) {
      this.closeServer(this.sharedServer)
    }
  }
}
