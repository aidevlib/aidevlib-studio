import { homedir } from 'node:os'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { spawn } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import type { AdapterRunTurnRequest, ProviderId, ProviderProbeInfo } from '../../index.js'
import { AcpAgentAdapter } from '../acp/acp-adapter.js'
import { CodexAppServerAdapter } from '../codex/codex-app-server-adapter.js'

type Params = Record<string, unknown>

function rpc(provider: ProviderId, answer: (method: string, params: Params) => unknown) {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const calls: { method: string; params: Params }[] = []
  const send = (obj: Record<string, unknown>) => stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n')
  const child = Object.assign(new EventEmitter(), {
    stdin, stdout, stderr: new PassThrough(), kill: () => stdout.end()
  })
  stdin.setEncoding('utf8')
  stdin.on('data', (s: string) => {
    const { id, method, params } = JSON.parse(s)
    calls.push({ method, params })
    if (id != null) {
      void Promise.resolve().then(() => answer(method, params)).then(
        result => send({ id, result: result ?? {} }),
        err => send({ id, error: { code: err.code ?? -32000, message: err.message } })
      )
    }
  })
  const options = {
    spawnFn: (() => child) as unknown as typeof spawn,
    probeFn: async (): Promise<ProviderProbeInfo> => ({
      id: provider, name: provider, command: provider, version: '1', executablePath: '/mock',
      installed: true, installHint: '', supportsImages: true, probedAt: Date.now()
    })
  }
  return {
    options, calls, close: () => stdout.end(),
    notify: (method: string, params: Params) => send({ method, params })
  }
}

function turn(nativeSessionId: string | null = null) {
  const controller = new AbortController()
  const ready = Promise.withResolvers<void>()
  const deltas: string[] = []
  const checkpoints: string[] = []
  const request: AdapterRunTurnRequest = {
    threadId: 'studio-thread', cwd: process.cwd(), nativeSessionId,
    text: 'first', attachments: [], modelId: null, effort: null, signal: controller.signal,
    callbacks: {
      onSteerReady: () => ready.resolve(),
      onCheckpoint: (id) => checkpoints.push(id),
      onTextDelta: d => deltas.push(d),
      onThinkingDelta: () => {},
      onToolCall: () => {},
      onApprovalRequest: (_a, reply) => reply('deny'),
      onQuestionRequest: (_q, reply) => reply(null)
    }
  }
  return { request, controller, ready: ready.promise, deltas, checkpoints }
}

const followUp = {
  threadId: 'studio-thread', clientMessageId: 'input-2', text: 'change',
  attachments: [
    { id: '1', kind: 'file' as const, name: 'a.ts', mimeType: 'text/plain', path: '/a.ts' },
    { id: '2', kind: 'image' as const, name: 'b.png', mimeType: 'image/png', base64: 'YWJj' }
  ]
}

describe('Codex delivery', () => {
  it('steers only the requested live turn, carrying the client id, image and file hint', async () => {
    const peer = rpc('codex', method => {
      if (method === 'thread/start') return { thread: { id: 'cx' } }
      if (method === 'turn/start') return { turn: { id: 't1' } }
      if (method === 'turn/steer') return { turnId: 't1' }
    })
    const adapter = new CodexAppServerAdapter(peer.options)
    expect(await adapter.steerTurn(followUp)).toBe('unavailable')
    const t = turn()
    const run = adapter.runTurn(t.request)
    await t.ready
    expect(t.checkpoints).toEqual(['t1'])
    expect(await adapter.steerTurn({ ...followUp, threadId: 'other' })).toBe('unavailable')
    expect(await adapter.steerTurn(followUp)).toBe('accepted')
    expect(peer.calls.filter(c => c.method === 'turn/steer').map(c => c.params)).toEqual([{
      threadId: 'cx', expectedTurnId: 't1', clientUserMessageId: 'input-2',
      input: [
        { type: 'text', text: 'change\n\n[Referenced files: /a.ts]' },
        { type: 'image', url: 'data:image/png;base64,YWJj' }
      ]
    }])
    peer.notify('turn/completed', { threadId: 'cx', turn: { id: 't1' } })
    expect((await run).stopped).toBe(false)
    expect(await adapter.steerTurn(followUp)).toBe('unavailable')
    await adapter.disposeAll()
  })
})

describe('Codex shared process isolation', () => {
  it('holds a stop during turn/start until interrupt acknowledgement and ignores old frames on restart', async () => {
    const starting = Promise.withResolvers<void>()
    const start = Promise.withResolvers<unknown>()
    const interrupted = Promise.withResolvers<void>()
    const ack = Promise.withResolvers<unknown>()
    let count = 0
    const peer = rpc('codex', method => {
      if (method === 'thread/start') return { thread: { id: 'cx' } }
      if (method === 'turn/start') {
        if (++count === 1) {
          starting.resolve()
          return start.promise
        }
        peer.notify('item/agentMessage/delta', { threadId: 'cx', turnId: 't1', delta: 'old' })
        peer.notify('turn/completed', { threadId: 'cx', turn: { id: 't1' } })
        peer.notify('item/agentMessage/delta', { threadId: 'cx', turnId: 't2', delta: 'new' })
        return { turn: { id: 't2' } }
      }
      if (method === 'turn/interrupt') {
        interrupted.resolve()
        return ack.promise
      }
    })
    const adapter = new CodexAppServerAdapter(peer.options)
    const first = turn()
    const run1 = adapter.runTurn(first.request)
    await starting.promise
    first.controller.abort()
    start.resolve({ turn: { id: 't1' } })
    expect(await Promise.race([interrupted.promise.then(() => 'sent'), run1.then(() => 'ended')])).toBe('sent')
    expect(peer.calls.at(-1)).toEqual({ method: 'turn/interrupt', params: { threadId: 'cx', turnId: 't1' } })
    ack.resolve({})
    expect((await run1).stopped).toBe(true)
    const second = turn('cx')
    const run2 = adapter.runTurn(second.request)
    await second.ready
    peer.notify('item/agentMessage/delta', { threadId: 'cx', turnId: 't1', delta: 'late' })
    peer.notify('turn/completed', { threadId: 'cx', turn: { id: 't1' } })
    peer.notify('item/agentMessage/delta', { threadId: 'cx', turnId: 't2', delta: '!' })
    peer.notify('turn/completed', { threadId: 'cx', turn: { id: 't2' } })
    expect((await run2).stopped).toBe(false)
    expect(second.deltas).toEqual(['new', '!'])
    await adapter.disposeAll()
  })

  it('never sends a prompt if interrupted while opening the thread', async () => {
    const t = turn()
    const peer = rpc('codex', method => {
      if (method === 'thread/start') {
        t.controller.abort()
        return { thread: { id: 'cx' } }
      }
      if (method === 'turn/start') throw new Error('prompt must not run')
    })
    const adapter = new CodexAppServerAdapter(peer.options)
    expect((await adapter.runTurn(t.request)).stopped).toBe(true)
    expect(peer.calls.some(c => c.method === 'turn/start')).toBe(false)
    await adapter.disposeAll()
  })
})

describe('Codex native fork', () => {
  it('verifies the selected turn prefix including paginated history before adopting a child', async () => {
    const peer = rpc('codex', (method, params) => {
      if (method === 'thread/turns/list') {
        if (params.cursor == null) return { data: [{ id: 't1' }], nextCursor: 'next' }
        return { data: params.threadId === 'cx' ? [{ id: 't2' }, { id: 't3' }] : [{ id: 't2' }] }
      }
      if (method === 'thread/fork') return { thread: { id: 'child' } }
    })
    const adapter = new CodexAppServerAdapter(peer.options)
    const input = { nativeSessionId: 'cx', cwd: process.cwd(), checkpoint: 't2' }
    expect(await adapter.forkSession(input)).toBe('child')
    expect(peer.calls.find(c => c.method === 'thread/fork')?.params).toMatchObject({
      threadId: 'cx', lastTurnId: 't2', cwd: input.cwd
    })
    await expect(adapter.forkSession({ ...input, checkpoint: 'unknown' })).rejects.toThrow()
    expect(peer.calls.filter(c => c.method === 'thread/fork')).toHaveLength(1)
    await adapter.disposeAll()
  })

  it.each([
    ['cx', ['t1', 't2']],
    ['child', ['t1', 't2', 't3']],
    ['child', ['t2']],
    ['child', ['other', 't2']]
  ] as const)('rejects an unsafe copy %s with history %s', async (id, copied) => {
    const peer = rpc('codex', (method, params) => {
      if (method === 'thread/turns/list') {
        const ids = params.threadId === 'cx' ? ['t1', 't2', 't3'] : copied
        return { data: ids.map(id => ({ id })) }
      }
      if (method === 'thread/fork') return { thread: { id } }
    })
    const adapter = new CodexAppServerAdapter(peer.options)
    await expect(adapter.forkSession({
      nativeSessionId: 'cx', cwd: process.cwd(), checkpoint: 't2'
    })).rejects.toThrow()
    await adapter.disposeAll()
  })
})

describe('ACP follow-ups', () => {
  it.each([true, false])('keeps both prompts in one turn, first prompt yields first = %s', async mainFirst => {
    const first = Promise.withResolvers<unknown>()
    const second = Promise.withResolvers<unknown>()
    const peer = rpc('antigravity', (method, params) => {
      if (method === 'session/new') return { sessionId: 'acp' }
      if (method === 'session/prompt') {
        return (params.prompt as unknown[]).length === 1 ? first.promise : second.promise
      }
    })
    const adapter = new AcpAgentAdapter('antigravity', peer.options)
    expect(await adapter.steerTurn(followUp)).toBe('unavailable')
    const t = turn()
    const ended = vi.fn()
    const run = adapter.runTurn(t.request).then(ended)
    await t.ready
    const receipt = adapter.steerTurn(followUp)
    expect(peer.calls.filter(c => c.method === 'session/prompt').map(c => c.params)).toEqual([
      { sessionId: 'acp', prompt: [{ type: 'text', text: 'first' }] },
      { sessionId: 'acp', prompt: [
        { type: 'image', mimeType: 'image/png', data: 'YWJj' },
        { type: 'text', text: 'change\n\n[Referenced files: /a.ts]' }
      ] }
    ])
    expect(peer.calls.some(c => c.method === 'session/cancel')).toBe(false)
    const [early, late] = mainFirst ? [first, second] : [second, first]
    early.resolve({ stopReason: 'end_turn' })
    await new Promise<void>(r => setImmediate(r))
    expect(ended).not.toHaveBeenCalled()
    peer.notify('session/update', {
      sessionId: 'acp',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'after' } }
    })
    expect(await receipt).toBe('accepted')
    expect(t.deltas).toEqual(['after'])
    late.resolve({ stopReason: 'end_turn' })
    await run
    expect(ended).toHaveBeenCalledWith(expect.objectContaining({ stopped: false }))
    expect(await adapter.steerTurn(followUp)).toBe('unavailable')
    await adapter.disposeAll()
  })

  it('keeps a follow-up alive when only the previous prompt is cancelled', async () => {
    const first = Promise.withResolvers<unknown>()
    const second = Promise.withResolvers<unknown>()
    let n = 0
    const peer = rpc('antigravity', method => {
      if (method === 'session/new') return { sessionId: 'acp' }
      if (method === 'session/prompt') return ++n === 1 ? first.promise : second.promise
    })
    const adapter = new AcpAgentAdapter('antigravity', peer.options)
    const t = turn()
    const run = adapter.runTurn(t.request)
    await t.ready
    const receipt = adapter.steerTurn(followUp)
    first.resolve({ stopReason: 'cancelled' })
    await new Promise<void>(r => setImmediate(r))
    expect(peer.calls.some(c => c.method === 'session/cancel')).toBe(false)
    second.resolve({ stopReason: 'end_turn' })
    expect(await receipt).toBe('accepted')
    expect((await run).stopped).toBe(false)
    await adapter.disposeAll()
  })

  it('avoids a second prompt for other ACP agents', async () => {
    const peer = rpc('cursor', method => {
      if (method === 'session/new') return { sessionId: 'a' }
      if (method === 'session/prompt') return { stopReason: 'end_turn' }
    })
    const adapter = new AcpAgentAdapter('cursor', peer.options)
    const t = turn()
    t.request.callbacks.onPhaseChange = phase => {
      if (phase === 'waiting_model') void adapter.steerTurn(followUp)
    }
    await adapter.runTurn(t.request)
    expect(await adapter.steerTurn(followUp)).toBe('unavailable')
    expect(peer.calls.filter(c => c.method === 'session/prompt')).toHaveLength(1)
    await adapter.disposeAll()
  })

  it('prevents a late send if interrupted during initialization', async () => {
    const t = turn()
    const peer = rpc('antigravity', method => {
      if (method === 'session/new') {
        t.controller.abort()
        return { sessionId: 's1' }
      }
      if (method === 'session/prompt') throw new Error('unexpected prompt')
    })
    const adapter = new AcpAgentAdapter('antigravity', peer.options)
    expect((await adapter.runTurn(t.request)).stopped).toBe(true)
    expect(peer.calls.some(c => c.method === 'session/prompt')).toBe(false)
    await adapter.disposeAll()
  })

  it('cancels both pending prompts on stop, leaving an unconfirmed steer unresolved for manual review', async () => {
    const prompts = [Promise.withResolvers<unknown>(), Promise.withResolvers<unknown>()]
    let index = 0
    const peer = rpc('antigravity', method => {
      if (method === 'session/new') return { sessionId: 's1' }
      if (method === 'session/prompt') return prompts[index++]!.promise
    })
    const adapter = new AcpAgentAdapter('antigravity', peer.options)
    expect(await adapter.steerTurn(followUp)).toBe('unavailable')
    const t = turn()
    const run = adapter.runTurn(t.request)
    await t.ready
    const receipt = adapter.steerTurn(followUp)
    t.controller.abort()
    peer.notify('session/update', {
      sessionId: 's1',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'late' } }
    })
    expect(t.deltas).toEqual([])
    prompts[0]!.resolve({ stopReason: 'end_turn' })
    await new Promise<void>(r => setImmediate(r))
    expect(peer.calls.filter(c => c.method === 'session/cancel')).toHaveLength(2)
    prompts[1]!.resolve({ stopReason: 'cancelled' })
    await expect(receipt).rejects.toThrow()
    expect((await run).stopped).toBe(true)
    await adapter.disposeAll()
  })
})

describe('ACP history after process restart', () => {
  it.each([
    { name: 'no restoration support', caps: {}, restore: [], id: 'fresh' },
    { name: 'expired session', caps: { loadSession: true }, restore: ['session/load'], id: 'fresh' },
    { name: 'recycled session ID', caps: {}, restore: [], id: 'old' },
    {
      name: 'both methods unavailable',
      caps: { loadSession: true, sessionCapabilities: { resume: {} } },
      restore: ['session/load', 'session/resume'],
      id: 'fresh'
    }
  ])('hands off once on a fresh session ($name), preserving attachments', async ({ caps, restore, id }) => {
    const peer = rpc('antigravity', method => {
      if (method === 'initialize') return { agentCapabilities: caps }
      if (method === 'session/load' || method === 'session/resume') throw new Error('expired')
      if (method === 'session/new') return { sessionId: id }
      if (method === 'session/prompt') return { stopReason: 'end_turn' }
    })
    const adapter = new AcpAgentAdapter('antigravity', peer.options)
    await adapter.warmup(process.cwd())
    const getHandoffText = vi.fn(() => 'branch history + first')
    const result = await adapter.runTurn({
      ...turn('old').request, getHandoffText, attachments: followUp.attachments
    })
    expect(result.nativeSessionId).toBe(id)
    await adapter.runTurn({ ...turn(id).request, text: 'second', getHandoffText })
    expect(getHandoffText).toHaveBeenCalledTimes(1)
    expect(peer.calls.filter(c => c.method === 'session/new')).toHaveLength(1)
    expect(peer.calls.map(c => c.method).filter(m => /session\/(load|resume)/.test(m))).toEqual(restore)
    expect(peer.calls.filter(c => c.method === 'session/prompt').map(c => c.params)).toEqual([
      { sessionId: id, prompt: [
        { type: 'image', mimeType: 'image/png', data: 'YWJj' },
        { type: 'text', text: 'branch history + first\n\n[Referenced files: /a.ts]' }
      ] },
      { sessionId: id, prompt: [{ type: 'text', text: 'second' }] }
    ])
    await adapter.disposeAll()
  })

  it.each(['load', 'resume'])('skips handoff when session/%s succeeds', async method => {
    const peer = rpc('antigravity', name => {
      if (name === 'initialize') return {
        agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } }
      }
      if (name === 'session/load' && method === 'resume') throw new Error('load not supported')
      if (name === 'session/prompt') return { stopReason: 'end_turn' }
      return {}
    })
    const adapter = new AcpAgentAdapter('antigravity', peer.options)
    const getHandoffText = vi.fn(() => 'duplicate')
    const result = await adapter.runTurn({ ...turn('old').request, getHandoffText })
    expect(result.nativeSessionId).toBe('old')
    expect(getHandoffText).not.toHaveBeenCalled()
    expect(peer.calls.some(c => c.method === 'session/new')).toBe(false)
    expect(peer.calls.some(c => c.method === 'session/resume')).toBe(method === 'resume')
    expect(peer.calls.find(c => c.method === 'session/prompt')?.params.prompt)
      .toEqual([{ type: 'text', text: 'first' }])
    await adapter.disposeAll()
  })

  it('keeps the engine prompt when the native ID is intentionally cleared', async () => {
    let seq = 0
    const peer = rpc('antigravity', name => {
      if (name === 'session/new') return { sessionId: 's' + ++seq }
      if (name === 'session/prompt') return { stopReason: 'end_turn' }
    })
    const adapter = new AcpAgentAdapter('antigravity', peer.options)
    const getHandoffText = vi.fn(() => 'must not replay old context')
    await adapter.runTurn({ ...turn().request, text: 'branch + first', getHandoffText })
    await adapter.runTurn({ ...turn().request, text: 'after clear', getHandoffText })
    expect(getHandoffText).not.toHaveBeenCalled()
    expect(peer.calls.filter(c => c.method === 'session/prompt').map(c => c.params)).toEqual([
      { sessionId: 's1', prompt: [{ type: 'text', text: 'branch + first' }] },
      { sessionId: 's2', prompt: [{ type: 'text', text: 'after clear' }] }
    ])
    await adapter.disposeAll()
  })
})

describe('ACP prewarm', () => {
  it.each([true, false])('shares an opening session with model discovery, catalog first = %s', async catalogFirst => {
    const opened = Promise.withResolvers<void>()
    const session = Promise.withResolvers<unknown>()
    const peer = rpc('antigravity', method => {
      if (method === 'session/new') {
        opened.resolve()
        return session.promise
      }
      if (method === 'session/prompt') return { stopReason: 'end_turn' }
    })
    const adapter = new AcpAgentAdapter('antigravity', peer.options)
    const t = turn()
    const catalog = () => adapter.listModels(t.request.cwd)
    const chat = () => adapter.runTurn(t.request)
    const first = catalogFirst ? catalog() : chat()
    await opened.promise
    const second = catalogFirst ? chat() : catalog()
    await new Promise<void>(r => setImmediate(r))
    session.resolve({ sessionId: 's1', models: { availableModels: [{ modelId: 'mock-model' }] } })
    await Promise.all([first, second])
    expect(peer.calls.filter(c => c.method === 'session/new')).toHaveLength(1)
    expect(peer.calls.find(c => c.method === 'session/prompt')?.params.sessionId).toBe('s1')
    await adapter.disposeAll()
  })

  it('refuses to route another conversation to the same native session', async () => {
    const peer = rpc('antigravity', method => {
      if (method === 'session/new') return { sessionId: 'reused-id' }
      if (method === 'session/prompt') return { stopReason: 'end_turn' }
    })
    const adapter = new AcpAgentAdapter('antigravity', peer.options)
    await adapter.runTurn(turn().request)
    await expect(adapter.runTurn({ ...turn().request, threadId: 'other' })).rejects.toThrow()
    expect(peer.calls.filter(c => c.method === 'session/prompt')).toHaveLength(1)
    await adapter.disposeAll()
  })
})

describe('on-demand process warmup', () => {
  it.each([true, false])('shares Codex server startup across a prompt, model listing and warmup, catalog first = %s', async catalogFirst => {
    const started = Promise.withResolvers<void>()
    const handshake = Promise.withResolvers<unknown>()
    const peer = rpc('codex', method => {
      if (method === 'initialize') {
        started.resolve()
        return handshake.promise
      }
      if (method === 'thread/start') return { thread: { id: 'cx' } }
      if (method === 'turn/start') return { turn: { id: 't1' } }
      if (method === 'model/list') return { data: [{ id: 'm', displayName: 'Model' }] }
    })
    const spawnFn = vi.fn(peer.options.spawnFn)
    const adapter = new CodexAppServerAdapter({ ...peer.options, spawnFn: spawnFn as unknown as typeof spawn })
    const t = turn()
    const catalog = () => adapter.listModels(t.request.cwd)
    const chat = () => adapter.runTurn(t.request)
    const first = catalogFirst ? catalog() : chat()
    await started.promise
    const second = catalogFirst ? chat() : catalog()
    const warm = adapter.warmup(t.request.cwd)
    await new Promise<void>(r => setImmediate(r))
    handshake.resolve({})
    await t.ready
    peer.notify('turn/completed', { threadId: 'cx', turn: { id: 't1' } })
    await Promise.all([first, second, warm])
    expect(spawnFn).toHaveBeenCalledTimes(1)
    expect(peer.calls.filter(c => c.method === 'initialize')).toHaveLength(1)
    await adapter.disposeAll()
  })

  it('prewarms the general chat cwd only once and reuses it for the first prompt', async () => {
    const peer = rpc('antigravity', method => {
      if (method === 'session/new') return { sessionId: 's1' }
      if (method === 'session/prompt') return { stopReason: 'end_turn' }
    })
    const adapter = new AcpAgentAdapter('antigravity', peer.options)
    await Promise.all([adapter.warmup(), adapter.warmup()])
    expect(peer.calls.find(c => c.method === 'session/new')?.params.cwd).toBe(homedir())
    expect(peer.calls.some(c => c.method === 'session/prompt')).toBe(false)
    await adapter.runTurn({ ...turn().request, cwd: homedir() })
    await adapter.warmup()
    expect(peer.calls.filter(c => c.method === 'session/new')).toHaveLength(1)
    await adapter.disposeAll()
  })
})

describe('delivery receipts', () => {
  it('only falls back for definitive Codex refusals and never replays a missing or wrong receipt', async () => {
    let attempt = 0
    const peer = rpc('codex', method => {
      if (method === 'thread/start') return { thread: { id: 'cx' } }
      if (method === 'turn/start') return { turn: { id: 't1' } }
      if (method === 'turn/steer') {
        attempt++
        if (attempt === 1) throw Object.assign(new Error('unsupported'), { code: -32601 })
        if (attempt === 2) return { turnId: 'other' }
        if (attempt === 3) return {}
        throw new Error('unknown status')
      }
    })
    const adapter = new CodexAppServerAdapter(peer.options)
    const t = turn()
    const run = adapter.runTurn(t.request)
    await t.ready
    expect(await adapter.steerTurn(followUp)).toBe('unavailable')
    for (const id of ['wrong', 'missing', 'unknown']) {
      await expect(adapter.steerTurn({ ...followUp, clientMessageId: id })).rejects.toThrow()
    }
    peer.notify('turn/completed', { threadId: 'cx', turn: { id: 't1' } })
    await run
    expect(attempt).toBe(4)
    expect(peer.calls.filter(c => c.method === 'turn/start')).toHaveLength(1)
    await adapter.disposeAll()
  })

  it('leaves ACP delivery unknown on transport loss and fails the turn', async () => {
    const never = Promise.withResolvers<unknown>()
    const peer = rpc('antigravity', method => {
      if (method === 'session/new') return { sessionId: 's1' }
      if (method === 'session/prompt') return never.promise
    })
    const adapter = new AcpAgentAdapter('antigravity', peer.options)
    const t = turn()
    const run = adapter.runTurn(t.request)
    await t.ready
    const receipt = adapter.steerTurn(followUp)
    peer.close()
    await Promise.all([expect(receipt).rejects.toThrow(), expect(run).rejects.toThrow()])
    await adapter.disposeAll()
  })

  it('bounds the wait for an unresponsive ACP process on Stop, without killing a sibling', async () => {
    vi.useFakeTimers()
    let n = 0
    const siblingReply = Promise.withResolvers<unknown>()
    const ignored = Promise.withResolvers<unknown>()
    const peer = rpc('antigravity', (method, params) => {
      if (method === 'session/new') return { sessionId: 's' + ++n }
      if (method === 'session/prompt') return params.sessionId === 's2' ? siblingReply.promise : ignored.promise
    })
    const adapter = new AcpAgentAdapter('antigravity', peer.options)
    try {
      const t = turn()
      const sibling = turn()
      const run = adapter.runTurn(t.request)
      await t.ready
      const runSibling = adapter.runTurn({ ...sibling.request, threadId: 'another' })
      await sibling.ready
      const receipt = expect(adapter.steerTurn(followUp)).rejects.toThrow()
      t.controller.abort()
      await vi.advanceTimersByTimeAsync(5001)
      await receipt
      expect((await run).stopped).toBe(true)
      peer.notify('session/update', {
        sessionId: 's1',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'late' } }
      })
      peer.notify('session/update', {
        sessionId: 's2',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'sibling' } }
      })
      siblingReply.resolve({ stopReason: 'end_turn' })
      expect((await runSibling).stopped).toBe(false)
      expect(sibling.deltas).toEqual(['sibling'])
    } finally {
      await adapter.disposeAll()
      vi.useRealTimers()
    }
  })
})
