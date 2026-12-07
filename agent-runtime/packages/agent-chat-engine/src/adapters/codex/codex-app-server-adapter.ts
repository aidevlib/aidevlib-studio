import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type {
  ApprovalMeta,
  ModelOption,
  ProviderProbeInfo,
  TurnUsage
} from '../../types.js'
import {
  buildAugmentedPath,
  needsWindowsCmdShell,
  probeProviderBinary,
  resolveSafeSpawnCwd,
  type AdapterRunTurnRequest,
  type StructuredAgentAdapter
} from '../adapter-contract.js'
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
    defaultEffort: 'high'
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
    defaultEffort: 'medium'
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
    defaultEffort: 'medium'
  }
]

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

/**
 * Structured adapter for OpenAI Codex CLI (`codex app-server`) over newline-delimited JSON-RPC.
 * Reuses the user's local `~/.codex` login with zero cloud proxy.
 */
export class CodexAppServerAdapter implements StructuredAgentAdapter {
  readonly providerId = 'codex' as const
  private cachedProbe: ProviderProbeInfo | null = null
  private readonly activeChildren = new Map<string, ChildProcessWithoutNullStreams>()

  async probe(): Promise<ProviderProbeInfo> {
    this.cachedProbe = await probeProviderBinary('codex')
    return this.cachedProbe
  }

  async listModels(): Promise<ModelOption[]> {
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
      env: { ...process.env, PATH: buildAugmentedPath() },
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

    const peer = new AcpJsonRpcPeer(child.stdout, child.stdin, {
      onNotification: (method, params) => {
        const rec = asRecord(params)
        if (!rec) return
        if (method === 'item/agentMessage/delta' || method === 'codex/event/agent_message_delta') {
          const delta = typeof rec.delta === 'string' ? rec.delta : ''
          if (delta) request.callbacks.onTextDelta(delta)
        } else if (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') {
          const delta = typeof rec.delta === 'string' ? rec.delta : ''
          if (delta) request.callbacks.onThinkingDelta(delta)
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
          turnDoneResolve()
        } else if (method === 'error') {
          const msg = typeof rec.message === 'string' ? rec.message : 'Codex turn error'
          turnDoneReject(new Error(msg))
        }
      },
      onRequest: (method, params) => {
        if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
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
          await peer.request('thread/resume', { threadId: resolvedThreadId, cwd: request.cwd }, 15_000)
        )
        const threadObj = asRecord(resumed?.thread)
        if (typeof threadObj?.id === 'string') {
          resolvedThreadId = threadObj.id
        }
      } else {
        const started = asRecord(
          await peer.request(
            'thread/start',
            {
              cwd: request.cwd,
              ...(request.modelId ? { model: request.modelId } : {})
            },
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
          {
            threadId: resolvedThreadId,
            input: [{ type: 'text', text: request.text }],
            ...(request.modelId ? { model: request.modelId } : {}),
            ...(request.effort ? { effort: request.effort } : {})
          },
          15_000
        )
      )
      const turnObj = asRecord(turnResult?.turn)
      activeTurnId = typeof turnObj?.id === 'string' ? turnObj.id : null

      await turnDone
      return {
        nativeSessionId: resolvedThreadId,
        usage: null,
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
