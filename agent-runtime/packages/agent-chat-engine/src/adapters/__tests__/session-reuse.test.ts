import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import type {
  AdapterTurnCallbacks,
  ProviderId,
  ProviderProbeInfo,
  TurnPhase
} from '../../index.js'
import { AcpAgentAdapter } from '../acp/acp-adapter.js'
import { ClaudeSdkAdapter, type ClaudeQueryHandle } from '../claude/claude-sdk-adapter.js'
import { CodexAppServerAdapter } from '../codex/codex-app-server-adapter.js'

function makeProbe(providerId: ProviderId): ProviderProbeInfo {
  return {
    id: providerId,
    name: providerId,
    command: providerId,
    installed: true,
    executablePath: `/usr/local/bin/${providerId}`,
    version: '1.0.0',
    installHint: '',
    supportsImages: true,
    probedAt: Date.now()
  }
}

function makeCallbacks(overrides: Partial<AdapterTurnCallbacks> = {}): AdapterTurnCallbacks {
  return {
    onTextDelta: () => {},
    onThinkingDelta: () => {},
    onToolCall: () => {},
    onApprovalRequest: (_a, reply) => reply('deny'),
    onQuestionRequest: (_q, reply) => reply(null),
    ...overrides
  }
}

interface MockRpcHandle {
  child: ChildProcessWithoutNullStreams
  methods: string[]
  sendNotification: (method: string, params: unknown) => void
  killed: () => boolean
}

function createMockJsonRpcChild(
  onRpc: (method: string, params: Record<string, unknown>, handle: MockRpcHandle) => unknown
): MockRpcHandle {
  const stdout = new PassThrough()
  const stdin = new PassThrough()
  const emitter = new EventEmitter()
  const methods: string[] = []
  let isKilled = false
  let buffer = ''

  const sendLine = (obj: unknown): void => {
    if (!stdout.destroyed) {
      stdout.write(`${JSON.stringify(obj)}\n`)
    }
  }

  const handle: MockRpcHandle = {
    child: Object.assign(emitter, {
      stdin,
      stdout,
      stderr: new PassThrough(),
      pid: Math.floor(Math.random() * 100_000) + 1000,
      killed: false,
      kill: () => {
        isKilled = true
        emitter.emit('exit', 0, 'SIGTERM')
        stdout.end()
        return true
      }
    }) as unknown as ChildProcessWithoutNullStreams,
    methods,
    sendNotification: (method, params) => {
      sendLine({ jsonrpc: '2.0', method, params })
    },
    killed: () => isKilled
  }

  stdin.setEncoding('utf8')
  stdin.on('data', (chunk: string) => {
    buffer += chunk
    let idx = buffer.indexOf('\n')
    while (idx !== -1) {
      const line = buffer.slice(0, idx).trim()
      buffer = buffer.slice(idx + 1)
      if (line) {
        const msg = JSON.parse(line) as {
          id?: number | string
          method?: string
          params?: Record<string, unknown>
        }
        if (typeof msg.method === 'string') {
          methods.push(msg.method)
          const params = msg.params ?? {}
          if (msg.id !== undefined) {
            Promise.resolve(onRpc(msg.method, params, handle)).then(
              (result) => sendLine({ jsonrpc: '2.0', id: msg.id, result: result ?? {} }),
              (err) =>
                sendLine({
                  jsonrpc: '2.0',
                  id: msg.id,
                  error: {
                    code: -32000,
                    message: err instanceof Error ? err.message : String(err)
                  }
                })
            )
          } else {
            onRpc(msg.method, params, handle)
          }
        }
      }
      idx = buffer.indexOf('\n')
    }
  })

  return handle
}

describe('ClaudeSdkAdapter persistent session reuse', () => {
  it('reuses a single query stream across turns, updates model/permission dynamically, and tracks phases', async () => {
    const spawns: Array<{ options: Record<string, unknown> }> = []
    const setModelCalls: Array<string | undefined> = []
    const setPermCalls: string[] = []
    const closedHandles: number[] = []
    let handleSeq = 0

    const queryFn = vi.fn(({ prompt, options }) => {
      const id = ++handleSeq
      spawns.push({ options })
      const outQueue: Array<unknown> = []
      let wakeOut: (() => void) | null = null
      let closed = false

      const pushOut = (frame: unknown): void => {
        outQueue.push(frame)
        wakeOut?.()
        wakeOut = null
      }

      void (async () => {
        let turnNum = 0
        for await (const raw of prompt) {
          const msg = raw as { message?: { content?: string } }
          turnNum += 1
          const text = msg.message?.content ?? ''
          if (turnNum === 1) {
            pushOut({ type: 'system', subtype: 'init', session_id: `cs-${id}`, model: 'sonnet' })
          }
          if (text.includes('trigger-approval')) {
            await (options.canUseTool as (n: string, i: Record<string, unknown>) => Promise<unknown>)(
              'Bash',
              { command: 'sudo rm -rf /tmp/demo' }
            )
          }
          pushOut({
            type: 'assistant',
            session_id: `cs-${id}`,
            message: { role: 'assistant', content: [{ type: 'text', text: `reply:${text}` }] }
          })
          pushOut({
            type: 'result',
            session_id: `cs-${id}`,
            is_error: false,
            usage: { input_tokens: 10, output_tokens: 5 }
          })
        }
      })()

      const handle: ClaudeQueryHandle = {
        setModel: async (m) => {
          setModelCalls.push(m)
        },
        setPermissionMode: async (m) => {
          setPermCalls.push(m)
        },
        interrupt: async () => {
          pushOut({
            type: 'result',
            session_id: `cs-${id}`,
            is_error: false,
            usage: { input_tokens: 1, output_tokens: 0 }
          })
        },
        close: () => {
          closed = true
          closedHandles.push(id)
          wakeOut?.()
          wakeOut = null
        },
        [Symbol.asyncIterator]: async function* () {
          while (!closed) {
            if (outQueue.length > 0) {
              yield outQueue.shift()
              continue
            }
            await new Promise<void>((res) => {
              wakeOut = res
            })
          }
        }
      }
      return handle
    })

    const adapter = new ClaudeSdkAdapter({
      probeFn: async () => makeProbe('claude'),
      queryFn
    })

    const phases1: TurnPhase[] = []
    const texts1: string[] = []
    const res1 = await adapter.runTurn({
      threadId: 'th-1',
      cwd: '/repo/a',
      text: 'hello',
      attachments: [],
      modelId: 'sonnet',
      effort: 'high',
      permissionMode: 'auto',
      nativeSessionId: null,
      signal: new AbortController().signal,
      callbacks: makeCallbacks({
        onPhaseChange: (p) => phases1.push(p),
        onTextDelta: (d) => texts1.push(d),
        onApprovalRequest: () => {
          throw new Error('Turn 1 approval callback must not be called in Turn 2')
        }
      })
    })
    expect(res1.nativeSessionId).toBe('cs-1')
    expect(texts1).toEqual(['reply:hello'])
    expect(phases1).toEqual(['connecting', 'waiting_model'])
    expect(queryFn).toHaveBeenCalledTimes(1)

    // Turn 2: same threadId, different model & permissionMode -> reuses session + invokes current canUseTool callbacks
    const phases2: TurnPhase[] = []
    const texts2: string[] = []
    let turn2ApprovalCalled = 0
    const res2 = await adapter.runTurn({
      threadId: 'th-1',
      cwd: '/repo/a',
      text: 'trigger-approval',
      attachments: [],
      modelId: 'opus',
      effort: 'high',
      permissionMode: 'read_only',
      nativeSessionId: 'cs-1',
      signal: new AbortController().signal,
      callbacks: makeCallbacks({
        onPhaseChange: (p) => phases2.push(p),
        onTextDelta: (d) => texts2.push(d),
        onApprovalRequest: (_a, reply) => {
          turn2ApprovalCalled += 1
          reply('allow_once')
        }
      })
    })
    // In read_only mode, Bash is denied automatically without prompting; check normal auto mode for turn 2 approval
    expect(res2.nativeSessionId).toBe('cs-1')
    expect(texts2).toEqual(['reply:trigger-approval'])
    expect(phases2).toEqual(['waiting_model'])
    expect(queryFn).toHaveBeenCalledTimes(1)
    expect(setModelCalls).toEqual(['opus'])
    expect(setPermCalls).toEqual(['plan'])
    expect(turn2ApprovalCalled).toBe(0)

    // Turn 2b: switch back to auto and verify turn 2b's onApprovalRequest fires (not Turn 1's)
    await adapter.runTurn({
      threadId: 'th-1',
      cwd: '/repo/a',
      text: 'trigger-approval',
      attachments: [],
      modelId: 'opus',
      effort: 'high',
      permissionMode: 'auto',
      nativeSessionId: 'cs-1',
      signal: new AbortController().signal,
      callbacks: makeCallbacks({
        onApprovalRequest: (_a, reply) => {
          turn2ApprovalCalled += 1
          reply('allow_once')
        }
      })
    })
    expect(turn2ApprovalCalled).toBe(1)
    expect(queryFn).toHaveBeenCalledTimes(1)

    // Turn 3: abort calls interrupt() and keeps session alive for Turn 4
    const ac = new AbortController()
    let abortHandleSeq = 0
    const slowQueryFn = vi.fn(({ prompt }) => {
      const id = ++abortHandleSeq
      const outQueue: Array<unknown> = []
      let wakeOut: (() => void) | null = null
      let closed = false
      const pushOut = (f: unknown): void => {
        outQueue.push(f)
        wakeOut?.()
        wakeOut = null
      }
      void (async () => {
        for await (const raw of prompt) {
          const text = (raw as { message?: { content?: string } }).message?.content ?? ''
          pushOut({ type: 'system', subtype: 'init', session_id: `cs-abort-${id}` })
          if (text === 'wait') {
            continue
          }
          pushOut({
            type: 'assistant',
            session_id: `cs-abort-${id}`,
            message: { role: 'assistant', content: [{ type: 'text', text: `ok:${text}` }] }
          })
          pushOut({ type: 'result', session_id: `cs-abort-${id}`, is_error: false })
        }
      })()
      return {
        interrupt: async () => {
          pushOut({ type: 'result', session_id: `cs-abort-${id}`, is_error: false })
        },
        close: () => {
          closed = true
          wakeOut?.()
          wakeOut = null
        },
        [Symbol.asyncIterator]: async function* () {
          while (!closed) {
            if (outQueue.length > 0) {
              yield outQueue.shift()
              continue
            }
            await new Promise<void>((res) => {
              wakeOut = res
            })
          }
        }
      } satisfies ClaudeQueryHandle
    })

    const adapter2 = new ClaudeSdkAdapter({
      probeFn: async () => makeProbe('claude'),
      queryFn: slowQueryFn
    })
    const waitTurn = adapter2.runTurn({
      threadId: 'th-abort',
      cwd: '/repo/a',
      text: 'wait',
      attachments: [],
      modelId: null,
      effort: null,
      nativeSessionId: null,
      signal: ac.signal,
      callbacks: makeCallbacks()
    })
    await new Promise((r) => setTimeout(r, 20))
    ac.abort()
    const abortedRes = await waitTurn
    expect(abortedRes.stopped).toBe(true)

    const followTexts: string[] = []
    const followRes = await adapter2.runTurn({
      threadId: 'th-abort',
      cwd: '/repo/a',
      text: 'after-abort',
      attachments: [],
      modelId: null,
      effort: null,
      nativeSessionId: abortedRes.nativeSessionId,
      signal: new AbortController().signal,
      callbacks: makeCallbacks({ onTextDelta: (d) => followTexts.push(d) })
    })
    expect(followRes.stopped).toBe(false)
    expect(followTexts).toEqual(['ok:after-abort'])
    expect(slowQueryFn).toHaveBeenCalledTimes(1)

    // cwd change recycles session
    await adapter.runTurn({
      threadId: 'th-1',
      cwd: '/repo/b',
      text: 'new-cwd',
      attachments: [],
      modelId: 'opus',
      effort: 'high',
      permissionMode: 'auto',
      nativeSessionId: 'cs-1',
      signal: new AbortController().signal,
      callbacks: makeCallbacks()
    })
    expect(queryFn).toHaveBeenCalledTimes(2)
    expect(closedHandles).toContain(1)

    await adapter.disposeThread('th-1')
    expect(closedHandles).toContain(2)
    await adapter2.disposeAll()
  })

  it('disposes idle persistent Claude session after idleTimeoutMs', async () => {
    let closedCount = 0
    const queryFn = vi.fn(({ prompt }) => {
      const outQueue: Array<unknown> = []
      let wakeOut: (() => void) | null = null
      let closed = false
      const pushOut = (f: unknown): void => {
        outQueue.push(f)
        wakeOut?.()
        wakeOut = null
      }
      void (async () => {
        for await (const _ of prompt) {
          pushOut({ type: 'system', subtype: 'init', session_id: 'cs-idle' })
          pushOut({ type: 'result', session_id: 'cs-idle', is_error: false })
        }
      })()
      return {
        close: () => {
          closed = true
          closedCount += 1
          wakeOut?.()
          wakeOut = null
        },
        [Symbol.asyncIterator]: async function* () {
          while (!closed) {
            if (outQueue.length > 0) {
              yield outQueue.shift()
              continue
            }
            await new Promise<void>((res) => {
              wakeOut = res
            })
          }
        }
      } satisfies ClaudeQueryHandle
    })

    const adapter = new ClaudeSdkAdapter({
      probeFn: async () => makeProbe('claude'),
      queryFn,
      idleTimeoutMs: 40
    })

    await adapter.runTurn({
      threadId: 'th-idle',
      cwd: '/repo/a',
      text: 'hi',
      attachments: [],
      modelId: null,
      effort: null,
      nativeSessionId: null,
      signal: new AbortController().signal,
      callbacks: makeCallbacks()
    })
    expect(closedCount).toBe(0)
    await new Promise((r) => setTimeout(r, 80))
    expect(closedCount).toBe(1)
  })

  it('probes live getContextUsage on CLI >= 2.1.304, carries window across warm turns, and re-probes on setModel', async () => {
    let activeModel = 'opus'
    const getContextUsage = vi.fn(async () => ({
      rawMaxTokens: activeModel === 'haiku' ? 200_000 : 1_000_000,
      maxTokens: activeModel === 'haiku' ? 190_000 : 960_000
    }))

    const queryFn = vi.fn(({ prompt }) => {
      const outQueue: Array<unknown> = []
      let wakeOut: (() => void) | null = null
      let closed = false
      const pushOut = (f: unknown): void => {
        outQueue.push(f)
        wakeOut?.()
        wakeOut = null
      }
      void (async () => {
        let turnNum = 0
        for await (const _ of prompt) {
          turnNum += 1
          if (turnNum === 1) {
            pushOut({
              type: 'system',
              subtype: 'init',
              session_id: 'cs-probe',
              model: 'claude-opus-5-6',
              claude_code_version: '2.1.352'
            })
            // Give the async init probe microtask a chance to resolve before assistant usage arrives.
            await new Promise((r) => setTimeout(r, 15))
          }
          if (turnNum === 3) {
            await new Promise((r) => setTimeout(r, 15))
          }
          pushOut({
            type: 'assistant',
            session_id: 'cs-probe',
            message: {
              role: 'assistant',
              model: activeModel === 'haiku' ? 'claude-haiku-4-5' : 'claude-opus-5-6',
              content: [{ type: 'text', text: `t${turnNum}` }],
              usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 50_000 }
            }
          })
          pushOut({
            type: 'result',
            session_id: 'cs-probe',
            is_error: false,
            usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 50_000 },
            modelUsage: {
              [activeModel === 'haiku' ? 'claude-haiku-4-5' : 'claude-opus-5-6']: {
                contextWindow: 200_000,
                inputTokens: 100,
                cacheReadInputTokens: 50_000
              }
            }
          })
        }
      })()
      return {
        setModel: async (m) => {
          activeModel = m ?? 'default'
        },
        getContextUsage,
        close: () => {
          closed = true
          wakeOut?.()
          wakeOut = null
        },
        [Symbol.asyncIterator]: async function* () {
          while (!closed) {
            if (outQueue.length > 0) {
              yield outQueue.shift()
              continue
            }
            await new Promise<void>((res) => {
              wakeOut = res
            })
          }
        }
      } satisfies ClaudeQueryHandle
    })

    const adapter = new ClaudeSdkAdapter({
      probeFn: async () => makeProbe('claude'),
      queryFn
    })

    const turn1Usages: Array<number | undefined> = []
    await adapter.runTurn({
      threadId: 'th-probe',
      cwd: '/repo/a',
      text: 'turn1',
      attachments: [],
      modelId: 'opus',
      effort: 'high',
      nativeSessionId: null,
      signal: new AbortController().signal,
      callbacks: makeCallbacks({ onUsage: (u) => turn1Usages.push(u.contextWindow) })
    })
    expect(getContextUsage).toHaveBeenCalledTimes(1)
    expect(getContextUsage).toHaveBeenCalledWith({ detail: 'summary' })
    expect(turn1Usages[0]).toBe(1_000_000)
    expect(turn1Usages[turn1Usages.length - 1]).toBe(1_000_000)

    // Turn 2 on warm session reuses observed 1M window without re-probing.
    const turn2Usages: Array<number | undefined> = []
    await adapter.runTurn({
      threadId: 'th-probe',
      cwd: '/repo/a',
      text: 'turn2',
      attachments: [],
      modelId: 'opus',
      effort: 'high',
      nativeSessionId: 'cs-probe',
      signal: new AbortController().signal,
      callbacks: makeCallbacks({ onUsage: (u) => turn2Usages.push(u.contextWindow) })
    })
    expect(getContextUsage).toHaveBeenCalledTimes(1)
    expect(turn2Usages[0]).toBe(1_000_000)
    expect(turn2Usages[turn2Usages.length - 1]).toBe(1_000_000)

    // Turn 3 switches to haiku -> resets observed window and re-probes to 200K.
    const turn3Usages: Array<number | undefined> = []
    await adapter.runTurn({
      threadId: 'th-probe',
      cwd: '/repo/a',
      text: 'turn3',
      attachments: [],
      modelId: 'haiku',
      effort: 'high',
      nativeSessionId: 'cs-probe',
      signal: new AbortController().signal,
      callbacks: makeCallbacks({ onUsage: (u) => turn3Usages.push(u.contextWindow) })
    })
    expect(queryFn).toHaveBeenCalledTimes(1)
    expect(getContextUsage).toHaveBeenCalledTimes(2)
    expect(turn3Usages[0]).toBe(200_000)
    expect(turn3Usages[turn3Usages.length - 1]).toBe(200_000)

    await adapter.disposeAll()
  })

  it('skips mid-turn getContextUsage on CLI < 2.1.304 and relies on >200K floor plus result carryover', async () => {
    const getContextUsage = vi.fn(async () => ({ rawMaxTokens: 1_000_000 }))
    const queryFn = vi.fn(({ prompt }) => {
      const outQueue: Array<unknown> = []
      let wakeOut: (() => void) | null = null
      let closed = false
      const pushOut = (f: unknown): void => {
        outQueue.push(f)
        wakeOut?.()
        wakeOut = null
      }
      void (async () => {
        let turnNum = 0
        for await (const _ of prompt) {
          turnNum += 1
          if (turnNum === 1) {
            pushOut({
              type: 'system',
              subtype: 'init',
              session_id: 'cs-old',
              model: 'claude-opus-5-6',
              claude_code_version: '2.1.200'
            })
          }
          const cacheRead = turnNum === 1 ? 286_900 : 149_900
          pushOut({
            type: 'assistant',
            session_id: 'cs-old',
            message: {
              role: 'assistant',
              model: 'claude-opus-5-6',
              content: [{ type: 'text', text: `old-${turnNum}` }],
              usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: cacheRead }
            }
          })
          pushOut({
            type: 'result',
            session_id: 'cs-old',
            is_error: false,
            usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: cacheRead },
            modelUsage: {
              'claude-opus-5-6': {
                contextWindow: 1_000_000,
                inputTokens: 100,
                cacheReadInputTokens: cacheRead
              }
            }
          })
        }
      })()
      return {
        getContextUsage,
        close: () => {
          closed = true
          wakeOut?.()
          wakeOut = null
        },
        [Symbol.asyncIterator]: async function* () {
          while (!closed) {
            if (outQueue.length > 0) {
              yield outQueue.shift()
              continue
            }
            await new Promise<void>((res) => {
              wakeOut = res
            })
          }
        }
      } satisfies ClaudeQueryHandle
    })

    const adapter = new ClaudeSdkAdapter({
      probeFn: async () => makeProbe('claude'),
      queryFn
    })

    const turn1Usages: Array<number | undefined> = []
    await adapter.runTurn({
      threadId: 'th-old',
      cwd: '/repo/a',
      text: 't1',
      attachments: [],
      modelId: 'opus',
      effort: 'high',
      nativeSessionId: null,
      signal: new AbortController().signal,
      callbacks: makeCallbacks({ onUsage: (u) => turn1Usages.push(u.contextWindow) })
    })
    expect(getContextUsage).not.toHaveBeenCalled()
    expect(turn1Usages[0]).toBe(1_000_000)

    const turn2Usages: Array<number | undefined> = []
    await adapter.runTurn({
      threadId: 'th-old',
      cwd: '/repo/a',
      text: 't2',
      attachments: [],
      modelId: 'opus',
      effort: 'high',
      nativeSessionId: 'cs-old',
      signal: new AbortController().signal,
      callbacks: makeCallbacks({ onUsage: (u) => turn2Usages.push(u.contextWindow) })
    })
    expect(getContextUsage).not.toHaveBeenCalled()
    expect(turn2Usages[0]).toBe(1_000_000)

    await adapter.disposeAll()
  })
})

describe('CodexAppServerAdapter shared server reuse', () => {
  it('reuses a single codex app-server across listModels and turns, skips redundant thread/resume, and routes concurrent threads', async () => {
    const spawned: MockRpcHandle[] = []
    let nextThreadSeq = 0

    const spawnFn = vi.fn(() => {
      const handle = createMockJsonRpcChild((method, params, h) => {
        if (method === 'initialize') {
          return { serverInfo: { name: 'codex-mock' } }
        }
        if (method === 'model/list') {
          return { data: [{ id: 'gpt-5.3-codex', displayName: 'GPT-5.3 Codex' }] }
        }
        if (method === 'thread/start') {
          const id = `cx-${++nextThreadSeq}`
          return { thread: { id } }
        }
        if (method === 'thread/resume') {
          return { thread: { id: params.threadId } }
        }
        if (method === 'turn/start') {
          const threadId = String(params.threadId)
          const input = (params.input as Array<{ text?: string }>)?.[0]?.text ?? ''
          setTimeout(() => {
            h.sendNotification('item/agentMessage/delta', {
              threadId,
              delta: `resp:${threadId}:${input}`
            })
            // Foreign subagent notification must be ignored
            h.sendNotification('item/agentMessage/delta', {
              threadId: 'subagent-thread-xyz',
              delta: 'LEAKED'
            })
            h.sendNotification('turn/completed', { threadId })
          }, 15)
          return { turn: { id: `turn-${Math.random()}` } }
        }
        return {}
      })
      spawned.push(handle)
      return handle.child
    }) as unknown as typeof import('node:child_process').spawn

    const adapter = new CodexAppServerAdapter({
      probeFn: async () => makeProbe('codex'),
      spawnFn,
      idleTimeoutMs: 60
    })

    const models = await adapter.listModels('/repo/a')
    expect(models[0]?.id).toBe('gpt-5.3-codex')
    expect(spawned).toHaveLength(1)
    expect(spawned[0]!.killed()).toBe(false)

    // Turn 1 on wb-1 (warm server -> no connecting phase, just waiting_model)
    const phases1: TurnPhase[] = []
    const texts1: string[] = []
    const r1 = await adapter.runTurn({
      threadId: 'wb-1',
      cwd: '/repo/a',
      text: 't1',
      attachments: [],
      modelId: 'gpt-5.3-codex',
      effort: 'high',
      nativeSessionId: null,
      signal: new AbortController().signal,
      callbacks: makeCallbacks({
        onPhaseChange: (p) => phases1.push(p),
        onTextDelta: (d) => texts1.push(d)
      })
    })
    expect(r1.nativeSessionId).toBe('cx-1')
    expect(texts1).toEqual(['resp:cx-1:t1'])
    expect(phases1).toEqual(['waiting_model'])

    // Turn 2 on wb-1: skips thread/resume on same shared server
    const r2 = await adapter.runTurn({
      threadId: 'wb-1',
      cwd: '/repo/a',
      text: 't2',
      attachments: [],
      modelId: 'gpt-5.3-codex',
      effort: 'high',
      nativeSessionId: 'cx-1',
      signal: new AbortController().signal,
      callbacks: makeCallbacks()
    })
    expect(r2.nativeSessionId).toBe('cx-1')
    expect(spawned[0]!.methods.filter((m) => m === 'thread/resume')).toHaveLength(0)

    // Concurrent turns on wb-1 and wb-2 route independently on the single server
    const conc1: string[] = []
    const conc2: string[] = []
    await Promise.all([
      adapter.runTurn({
        threadId: 'wb-1',
        cwd: '/repo/a',
        text: 'c1',
        attachments: [],
        modelId: 'gpt-5.3-codex',
        effort: 'high',
        nativeSessionId: 'cx-1',
        signal: new AbortController().signal,
        callbacks: makeCallbacks({ onTextDelta: (d) => conc1.push(d) })
      }),
      adapter.runTurn({
        threadId: 'wb-2',
        cwd: '/repo/a',
        text: 'c2',
        attachments: [],
        modelId: 'gpt-5.3-codex',
        effort: 'high',
        nativeSessionId: null,
        signal: new AbortController().signal,
        callbacks: makeCallbacks({ onTextDelta: (d) => conc2.push(d) })
      })
    ])
    expect(conc1).toEqual(['resp:cx-1:c1'])
    expect(conc2).toEqual(['resp:cx-2:c2'])
    expect(spawned).toHaveLength(1)

    // Idle timeout closes server, next turn respawns cleanly with connecting -> waiting_model
    await new Promise((r) => setTimeout(r, 100))
    expect(spawned[0]!.killed()).toBe(true)

    const coldPhases: TurnPhase[] = []
    await adapter.runTurn({
      threadId: 'wb-1',
      cwd: '/repo/a',
      text: 'after-idle',
      attachments: [],
      modelId: 'gpt-5.3-codex',
      effort: 'high',
      nativeSessionId: 'cx-1',
      signal: new AbortController().signal,
      callbacks: makeCallbacks({ onPhaseChange: (p) => coldPhases.push(p) })
    })
    expect(spawned).toHaveLength(2)
    expect(coldPhases).toEqual(['connecting', 'waiting_model'])
    expect(spawned[1]!.methods).toContain('thread/resume')

    await adapter.disposeAll()
  })
})

describe('AcpAgentAdapter shared process pool & standby reuse', () => {
  it('reuses listModels process + standby session, shares process per cwd, and routes by sessionId', async () => {
    const spawned: MockRpcHandle[] = []
    let sessionSeq = 0

    const spawnFn = vi.fn(() => {
      const handle = createMockJsonRpcChild((method, params, h) => {
        if (method === 'initialize') {
          return { agentCapabilities: { loadSession: true } }
        }
        if (method === 'session/new') {
          const sessionId = `acp-${++sessionSeq}`
          return {
            sessionId,
            models: { availableModels: [{ modelId: 'gemini-4-neon', name: 'Gemini 4 Neon' }] }
          }
        }
        if (method === 'session/load') {
          return { sessionId: params.sessionId }
        }
        if (method === 'session/prompt') {
          const sessionId = String(params.sessionId)
          const text = (params.prompt as Array<{ text?: string }>)?.[0]?.text ?? ''
          h.sendNotification('session/update', {
            sessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: `acp:${sessionId}:${text}` }
            }
          })
          return { stopReason: 'end_turn' }
        }
        return {}
      })
      spawned.push(handle)
      return handle.child
    }) as unknown as typeof import('node:child_process').spawn

    const adapter = new AcpAgentAdapter('antigravity', {
      probeFn: async () => makeProbe('antigravity'),
      spawnFn,
      idleTimeoutMs: 500
    })

    // 1. listModels warms shared process + standby session
    const models = await adapter.listModels('/repo/acp')
    expect(models[0]?.id).toBe('gemini-4-neon')
    expect(spawned).toHaveLength(1)
    expect(spawned[0]!.killed()).toBe(false)
    expect(spawned[0]!.methods.filter((m) => m === 'session/new')).toHaveLength(1)

    // 2. First thread claims standby session with zero new spawn or session/new RPC
    const t1Texts: string[] = []
    const t1Phases: TurnPhase[] = []
    const res1 = await adapter.runTurn({
      threadId: 'acp-wb-1',
      cwd: '/repo/acp',
      text: 'one',
      attachments: [],
      modelId: null,
      effort: null,
      nativeSessionId: null,
      signal: new AbortController().signal,
      callbacks: makeCallbacks({
        onPhaseChange: (p) => t1Phases.push(p),
        onTextDelta: (d) => t1Texts.push(d)
      })
    })
    expect(res1.nativeSessionId).toBe('acp-1')
    expect(t1Texts).toEqual(['acp:acp-1:one'])
    expect(t1Phases).toEqual(['connecting', 'waiting_model'])
    expect(spawned).toHaveLength(1)
    expect(spawned[0]!.methods.filter((m) => m === 'session/new')).toHaveLength(1)

    // 3. Second turn on same thread is warm: skips connecting and emits waiting_model immediately
    const t1bPhases: TurnPhase[] = []
    await adapter.runTurn({
      threadId: 'acp-wb-1',
      cwd: '/repo/acp',
      text: 'two',
      attachments: [],
      modelId: null,
      effort: null,
      nativeSessionId: 'acp-1',
      signal: new AbortController().signal,
      callbacks: makeCallbacks({ onPhaseChange: (p) => t1bPhases.push(p) })
    })
    expect(t1bPhases).toEqual(['waiting_model'])

    // 4. Second thread in same cwd shares the process and routes concurrently by sessionId
    const conc1: string[] = []
    const conc2: string[] = []
    await Promise.all([
      adapter.runTurn({
        threadId: 'acp-wb-1',
        cwd: '/repo/acp',
        text: 'p1',
        attachments: [],
        modelId: null,
        effort: null,
        nativeSessionId: 'acp-1',
        signal: new AbortController().signal,
        callbacks: makeCallbacks({ onTextDelta: (d) => conc1.push(d) })
      }),
      adapter.runTurn({
        threadId: 'acp-wb-2',
        cwd: '/repo/acp',
        text: 'p2',
        attachments: [],
        modelId: null,
        effort: null,
        nativeSessionId: null,
        signal: new AbortController().signal,
        callbacks: makeCallbacks({ onTextDelta: (d) => conc2.push(d) })
      })
    ])
    expect(conc1).toEqual(['acp:acp-1:p1'])
    expect(conc2).toEqual(['acp:acp-2:p2'])
    expect(spawned).toHaveLength(1)

    // 5. Disposing thread 1 does NOT kill the shared process while thread 2 uses it
    await adapter.disposeThread('acp-wb-1')
    expect(spawned[0]!.killed()).toBe(false)

    // 6. disposeAll kills shared process
    await adapter.disposeAll()
    expect(spawned[0]!.killed()).toBe(true)
  })
})
