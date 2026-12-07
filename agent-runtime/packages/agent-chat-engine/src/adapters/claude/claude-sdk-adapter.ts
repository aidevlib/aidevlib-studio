import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type {
  ApprovalMeta,
  EffortLevel,
  ModelOption,
  ProviderProbeInfo,
  ToolCallMeta,
  TurnUsage
} from '../../types.js'
import {
  buildAugmentedPath,
  probeProviderBinary,
  type AdapterRunTurnRequest,
  type StructuredAgentAdapter
} from '../adapter-contract.js'

const STANDARD_CLAUDE_EFFORTS = [
  { value: 'low' as const, label: 'Low' },
  { value: 'medium' as const, label: 'Med' },
  { value: 'high' as const, label: 'High' },
  { value: 'xhigh' as const, label: 'XHigh' }
]

function prettyClaudeModelName(raw: string): string {
  const cleaned = raw
    .replace(/\[[^\]]+\]$/, '')
    .trim()
    .replace(/(\d+)-(\d+)/g, '$1.$2')
  return cleaned
    .split(/[-_]/)
    .map((part) => (part ? part[0]!.toUpperCase() + part.slice(1) : ''))
    .join(' ')
}

function readLocalClaudeModels(): ModelOption[] {
  let settingsEnv: Record<string, string> = {}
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
        settingsEnv = parsed.env
      }
    }
  } catch {
    // Fall back to standard Claude aliases
  }

  const sonnetLabel = settingsEnv.ANTHROPIC_DEFAULT_SONNET_MODEL_NAME
    ? prettyClaudeModelName(settingsEnv.ANTHROPIC_DEFAULT_SONNET_MODEL_NAME)
    : 'Claude Sonnet'
  const opusLabel = settingsEnv.ANTHROPIC_DEFAULT_OPUS_MODEL_NAME
    ? prettyClaudeModelName(settingsEnv.ANTHROPIC_DEFAULT_OPUS_MODEL_NAME)
    : 'Claude Opus'
  const haikuLabel = settingsEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME
    ? prettyClaudeModelName(settingsEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME)
    : 'Claude Haiku'

  const models: ModelOption[] = [
    {
      id: 'default',
      label: defaultSettingModel ? `Default (${prettyClaudeModelName(defaultSettingModel)})` : `Default (${sonnetLabel})`,
      provider: 'claude',
      efforts: STANDARD_CLAUDE_EFFORTS,
      defaultEffort: 'high'
    },
    {
      id: 'sonnet',
      label: sonnetLabel,
      provider: 'claude',
      efforts: STANDARD_CLAUDE_EFFORTS,
      defaultEffort: 'high'
    },
    {
      id: 'opus',
      label: opusLabel,
      provider: 'claude',
      efforts: STANDARD_CLAUDE_EFFORTS,
      defaultEffort: 'high'
    },
    {
      id: 'haiku',
      label: haikuLabel,
      provider: 'claude',
      efforts: STANDARD_CLAUDE_EFFORTS.slice(0, 3),
      defaultEffort: 'medium'
    }
  ]

  if (settingsEnv.ANTHROPIC_DEFAULT_FABLE_MODEL) {
    const fableName = settingsEnv.ANTHROPIC_DEFAULT_FABLE_MODEL_NAME
      ? prettyClaudeModelName(settingsEnv.ANTHROPIC_DEFAULT_FABLE_MODEL_NAME)
      : prettyClaudeModelName(settingsEnv.ANTHROPIC_DEFAULT_FABLE_MODEL)
    models.push({
      id: settingsEnv.ANTHROPIC_DEFAULT_FABLE_MODEL,
      label: fableName,
      provider: 'claude',
      efforts: STANDARD_CLAUDE_EFFORTS,
      defaultEffort: 'high'
    })
  }

  return models
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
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

export class ClaudeSdkAdapter implements StructuredAgentAdapter {
  readonly providerId = 'claude' as const
  private cachedProbe: ProviderProbeInfo | null = null
  private readonly sessionAlwaysAllowedTools = new Map<string, Set<string>>()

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
    for (const [key, val] of Object.entries(process.env)) {
      if (typeof val === 'string') {
        env[key] = val
      }
    }
    env.PATH = buildAugmentedPath()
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
    const activeTools = new Map<string, ToolCallMeta>()

    const allowedForThread = this.sessionAlwaysAllowedTools.get(request.threadId) ?? new Set<string>()
    this.sessionAlwaysAllowedTools.set(request.threadId, allowedForThread)

    const options: Record<string, unknown> = {
      cwd: request.cwd,
      env,
      pathToClaudeCodeExecutable: probe.executablePath,
      includePartialMessages: true,
      abortController,
      permissionMode: 'default',
      canUseTool: async (
        toolName: string,
        toolInput: Record<string, unknown>
      ): Promise<Record<string, unknown>> => {
        if (allowedForThread.has(toolName)) {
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

    try {
      const stream = sdk.query({
        prompt: promptInput as never,
        options: options as never
      })

      for await (const rawMessage of stream) {
        const msg = asRecord(rawMessage)
        if (!msg) continue

        if (typeof msg.session_id === 'string' && msg.session_id.length > 0) {
          resolvedSessionId = msg.session_id
          request.callbacks.onSessionId?.(resolvedSessionId)
        }

        const msgType = typeof msg.type === 'string' ? msg.type : ''

        if (msgType === 'stream_event') {
          const event = asRecord(msg.event)
          const eventType = typeof event?.type === 'string' ? event.type : ''
          if (eventType === 'content_block_delta') {
            const delta = asRecord(event?.delta)
            const deltaType = typeof delta?.type === 'string' ? delta.type : ''
            if (deltaType === 'text_delta' && typeof delta?.text === 'string') {
              streamedAnyDelta = true
              request.callbacks.onTextDelta(delta.text)
            } else if (deltaType === 'thinking_delta' && typeof delta?.thinking === 'string') {
              request.callbacks.onThinkingDelta(delta.thinking)
            }
          }
          continue
        }

        if (msgType === 'assistant') {
          const inner = asRecord(msg.message)
          const content = Array.isArray(inner?.content) ? inner.content : []
          for (const block of content) {
            const b = asRecord(block)
            if (!b) continue
            if (b.type === 'text' && typeof b.text === 'string' && !streamedAnyDelta) {
              request.callbacks.onTextDelta(b.text)
            } else if (b.type === 'tool_use') {
              const id = typeof b.id === 'string' ? b.id : randomUUID()
              const toolName = typeof b.name === 'string' ? b.name : 'Tool'
              const input = asRecord(b.input) ?? {}
              const summary = summarizeClaudeToolInput(toolName, input)
              const meta: ToolCallMeta = {
                toolCallId: id,
                toolName,
                title: summary.title,
                kind: classifyClaudeToolKind(toolName),
                command: summary.command,
                filePath: summary.filePath,
                inputSummary: summary.inputSummary
              }
              activeTools.set(id, meta)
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
          const usageRec = asRecord(msg.usage)
          if (usageRec) {
            usage = {
              inputTokens: typeof usageRec.input_tokens === 'number' ? usageRec.input_tokens : undefined,
              outputTokens: typeof usageRec.output_tokens === 'number' ? usageRec.output_tokens : undefined,
              cachedInputTokens:
                typeof usageRec.cache_read_input_tokens === 'number'
                  ? usageRec.cache_read_input_tokens
                  : undefined
            }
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
    }
  }

  async disposeThread(threadId: string): Promise<void> {
    this.sessionAlwaysAllowedTools.delete(threadId)
  }

  async disposeAll(): Promise<void> {
    this.sessionAlwaysAllowedTools.clear()
  }
}
