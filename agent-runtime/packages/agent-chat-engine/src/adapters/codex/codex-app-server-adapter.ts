import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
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
  type StructuredAgentAdapter
} from '../adapter-contract.js'
import { parseAcpFormElicitation } from '../acp/acp-form-elicitation.js'
import { AcpJsonRpcPeer } from '../acp/acp-json-rpc-peer.js'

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

export class CodexAppServerAdapter implements StructuredAgentAdapter {
  readonly providerId = 'codex' as const
  private cachedProbe: ProviderProbeInfo | null = null
  private cachedModels: ModelOption[] | null = null
  private cachedModelsAt = 0
  private readonly activeChildren = new Map<string, ChildProcessWithoutNullStreams>()

  async probe(): Promise<ProviderProbeInfo> {
    this.cachedProbe = await probeProviderBinary('codex')
    return this.cachedProbe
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
    const safeCwd = resolveSafeSpawnCwd(cwd ?? tmpdir())
    const child = spawn(probe.executablePath, ['app-server'], {
      cwd: safeCwd,
      env: buildSpawnEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: needsWindowsCmdShell(probe.executablePath)
    })
    child.stdin.on('error', () => {
      // Ignore EPIPE on early exit
    })
    const peer = new AcpJsonRpcPeer(child.stdout, child.stdin)
    child.on('error', () => {
      peer.close()
    })
    try {
      await peer.request(
        'initialize',
        { clientInfo: { name: 'aidevlib-studio', version: '0.1.0' } },
        8_000
      )
      peer.notify('initialized', {})
      const result = await peer.request('model/list', { includeHidden: false }, 8_000)
      const parsed = parseCodexModelListResult(result)
      if (parsed.length > 0) {
        this.cachedModels = parsed
        this.cachedModelsAt = Date.now()
        return parsed
      }
    } catch {
      // Fall back to static defaults when codex CLI is offline or unauthenticated
    } finally {
      peer.close()
      try {
        child.kill('SIGTERM')
      } catch {
        // Ignore
      }
    }
    return [...CODEX_FALLBACK_MODELS]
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

    const safeCwd = resolveSafeSpawnCwd(request.cwd)
    const child = spawn(probe.executablePath, ['app-server'], {
      cwd: safeCwd,
      env: buildSpawnEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: needsWindowsCmdShell(probe.executablePath)
    })
    this.activeChildren.set(request.threadId, child)
    child.stdin.on('error', () => {
      // Ignore EPIPE on early exit
    })

    let turnDoneResolve!: () => void
    let turnDoneReject!: (err: Error) => void
    const turnDone = new Promise<void>((res, rej) => {
      turnDoneResolve = res
      turnDoneReject = rej
    })
    child.on('error', (err) => {
      turnDoneReject(err)
    })

    let resolvedThreadId = request.nativeSessionId
    let activeTurnId: string | null = null
    let stopped = false
    let latestUsage: TurnUsage | null = null
    const codexUsageTracker: CodexUsageTracker = { turnBaselineTotalOutput: null }

    const codexPerm = resolveCodexPermissionConfig({
      executionMode: request.executionMode,
      permissionMode: request.permissionMode
    })

    const peer = new AcpJsonRpcPeer(child.stdout, child.stdin, {
      onNotification: (method, params) => {
        const rec = asRecord(params)
        if (!rec) return
        // Subagent (child thread) frames share this connection; they must not stream into the
        // main reply, move its usage, or end/fail the parent turn.
        if (isForeignCodexThreadNotification(rec, resolvedThreadId)) return
        if (method === 'item/agentMessage/delta' || method === 'codex/event/agent_message_delta') {
          const delta = typeof rec.delta === 'string' ? rec.delta : ''
          if (delta) request.callbacks.onTextDelta(delta)
        } else if (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') {
          const delta = typeof rec.delta === 'string' ? rec.delta : ''
          if (delta) request.callbacks.onThinkingDelta(delta)
        } else if (method === 'thread/tokenUsage/updated' || method === 'codex/event/token_count') {
          const parsed = parseCodexUsageNotification(rec, latestUsage, codexUsageTracker)
          if (parsed) {
            latestUsage = parsed
            request.callbacks.onUsage?.(latestUsage)
          }
        } else if (method === 'item/started' || method === 'item/completed') {
          const item = asRecord(rec.item)
          const itemType = typeof item?.type === 'string' ? item.type : ''
          if (itemType === 'commandExecution' || itemType === 'fileChange') {
            const cmd = typeof item?.command === 'string' ? item.command : undefined
            request.callbacks.onToolCall({
              toolCallId: typeof item?.id === 'string' ? item.id : randomUUID(),
              toolName: itemType,
              title: cmd ? `运行命令: ${cmd.slice(0, 60)}` : '修改文件',
              kind: itemType === 'commandExecution' ? 'execute' : 'edit',
              command: cmd,
              output: typeof item?.aggregatedOutput === 'string' ? item.aggregatedOutput : undefined,
              status: method === 'item/completed' ? 'completed' : 'running'
            })
          }
        } else if (method === 'turn/completed') {
          const parsed = parseCodexUsageNotification(rec, latestUsage, codexUsageTracker)
          if (parsed) {
            latestUsage = parsed
            request.callbacks.onUsage?.(latestUsage)
          }
          turnDoneResolve()
        } else if (method === 'error') {
          const msg = typeof rec.message === 'string' ? rec.message : 'Codex turn error'
          turnDoneReject(new Error(msg))
        }
      },
      onRequest: (method, params) => {
        if (method === 'item/tool/requestUserInput') {
          const rec = asRecord(params)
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
            request.callbacks.onQuestionRequest(meta, (answers: QuestionAnswer[] | null) => {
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
          const rec = asRecord(params)
          if (rec?.mode === 'form') {
            const parsed = parseAcpFormElicitation(params)
            if (parsed) {
              const meta: QuestionRequestMeta = {
                requestId: randomUUID(),
                ...(parsed.title ? { title: parsed.title } : {}),
                questions: parsed.questions
              }
              return new Promise((resolve) => {
                request.callbacks.onQuestionRequest(meta, (answers) => {
                  resolve({ ...parsed.formatReply(answers), _meta: null })
                })
              })
            }
          }
          return { action: 'decline', content: null, _meta: null }
        }
        if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
          if (codexPerm.effectiveMode === 'read_only' && method === 'item/fileChange/requestApproval') {
            return { decision: 'decline' }
          }
          if (codexPerm.effectiveMode === 'full_access') {
            return { decision: 'acceptForSession' }
          }
          const rec = asRecord(params)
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
            request.callbacks.onApprovalRequest(approval, (optionId) => {
              resolve({ decision: optionId === '__cancelled__' ? 'decline' : optionId })
            })
          })
        }
        return null
      },
      onClose: () => {
        turnDoneResolve()
      }
    })

    const onAbort = (): void => {
      stopped = true
      if (resolvedThreadId && activeTurnId) {
        peer.notify('turn/interrupt', { threadId: resolvedThreadId, turnId: activeTurnId })
      }
      turnDoneResolve()
    }
    request.signal.addEventListener('abort', onAbort, { once: true })

    try {
      await peer.request(
        'initialize',
        { clientInfo: { name: 'aidevlib-studio', version: '0.1.0' } },
        15_000
      )
      peer.notify('initialized', {})

      if (resolvedThreadId) {
        const resumed = asRecord(
          await peer.request(
            'thread/resume',
            {
              threadId: resolvedThreadId,
              cwd: request.cwd,
              sandbox: codexPerm.sandbox,
              approvalPolicy: codexPerm.approvalPolicy
            },
            15_000
          )
        )
        const threadObj = asRecord(resumed?.thread)
        if (typeof threadObj?.id === 'string') {
          resolvedThreadId = threadObj.id
        }
      } else {
        const started = asRecord(
          await peer.request(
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
        resolvedThreadId = typeof threadObj?.id === 'string' ? threadObj.id : randomUUID()
      }

      request.callbacks.onSessionId?.(resolvedThreadId)

      const turnResult = asRecord(
        await peer.request(
          'turn/start',
          buildCodexTurnStartParams({
            threadId: resolvedThreadId,
            text: request.text,
            attachments: request.attachments,
            modelId: request.modelId,
            effort: request.effort,
            executionMode: request.executionMode,
            permissionMode: request.permissionMode
          }),
          15_000
        )
      )
      const turnObj = asRecord(turnResult?.turn)
      activeTurnId = typeof turnObj?.id === 'string' ? turnObj.id : null

      await turnDone
      return {
        nativeSessionId: resolvedThreadId,
        usage: latestUsage,
        stopped
      }
    } finally {
      request.signal.removeEventListener('abort', onAbort)
      peer.close()
      try {
        child.kill('SIGTERM')
      } catch {
        // Ignore
      }
      if (this.activeChildren.get(request.threadId) === child) {
        this.activeChildren.delete(request.threadId)
      }
    }
  }

  async disposeThread(threadId: string): Promise<void> {
    const child = this.activeChildren.get(threadId)
    if (child) {
      this.activeChildren.delete(threadId)
      try {
        child.kill('SIGTERM')
      } catch {
        // Ignore
      }
    }
  }

  async disposeAll(): Promise<void> {
    for (const id of [...this.activeChildren.keys()]) {
      await this.disposeThread(id)
    }
  }
}
