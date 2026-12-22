import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import { describe, expect, it, vi } from 'vitest'
import type { AdapterRunTurnRequest, SteerTurnInput } from '../adapter-contract.js'
import { ClaudeSdkAdapter } from '../claude/claude-sdk-adapter.js'

const nativeSessionId = randomUUID()
const followUp: SteerTurnInput = {
  threadId: 'thread',
  text: '补充',
  clientMessageId: randomUUID(),
  attachments: [
    { kind: 'image', id: 'a', name: 'a.png', mimeType: 'image/png', base64: 'YWJj' },
    { kind: 'file', id: 'b', name: 'b.ts', mimeType: 'text/plain', path: '/src/b.ts' }
  ]
}

function harness() {
  const messages: Array<Record<string, unknown>> = []
  const options: Array<Record<string, unknown>> = []
  const out = new PassThrough({ objectMode: true })
  const emit = (frame: Record<string, unknown>): void => {
    out.write({ session_id: nativeSessionId, parent_tool_use_id: null, ...frame })
  }
  const adapter = new ClaudeSdkAdapter({
    probeFn: async () => ({
      id: 'claude', name: 'Claude', command: 'claude', installed: true, executablePath: '/mock',
      version: null, supportsImages: true, probedAt: 0, installHint: ''
    }),
    queryFn: (args) => {
      options.push(args.options)
      void (async () => {
        for await (const message of args.prompt) {
          messages.push(message as Record<string, unknown>)
          if (messages.length === 1) {
            emit({ type: 'system', subtype: 'init', claude_code_version: '2.1.339' })
          }
        }
      })()
      return Object.assign(out, { close: () => out.end() })
    }
  })
  const start = (id: string | null = null) => {
    const controller = new AbortController()
    const text: string[] = []
    const sessions: string[] = []
    const checkpoints: string[] = []
    const ready = Promise.withResolvers<void>()
    const request: AdapterRunTurnRequest = {
      threadId: followUp.threadId, text: 'start', attachments: [], nativeSessionId: id,
      cwd: '/project', effort: 'high', modelId: 'sonnet', signal: controller.signal,
      callbacks: {
        onTextDelta: d => text.push(d),
        onThinkingDelta: () => {},
        onToolCall: () => {},
        onApprovalRequest: (_, reply) => reply('deny'),
        onQuestionRequest: (_, reply) => reply(null),
        onSteerReady: () => ready.resolve(),
        onSessionId: value => sessions.push(value),
        onCheckpoint: value => checkpoints.push(value)
      }
    }
    return { run: adapter.runTurn(request), ready: ready.promise, controller, text, sessions, checkpoints }
  }
  return { adapter, start, emit, messages, options, disconnect: () => out.end() }
}

describe('Claude chat delivery', () => {
  it('continues the root turn across a steer-induced result, acknowledging only the exact echo', async () => {
    const h = harness()
    expect(await h.adapter.steerTurn(followUp)).toBe('unavailable')
    const turn = h.start()
    await turn.ready
    expect(h.options[0]?.extraArgs).toMatchObject({ 'replay-user-messages': null })
    const settled = vi.fn()
    const delivery = h.adapter.steerTurn(followUp).then(settled)
    await setImmediate()
    expect(h.messages[1]).toMatchObject({
      uuid: followUp.clientMessageId,
      priority: 'now',
      session_id: nativeSessionId,
      message: {
        content: [
          { type: 'image', source: { data: 'YWJj' } },
          { type: 'text', text: '补充\n\n[Referenced files: /src/b.ts]' }
        ]
      }
    })
    h.emit({
      type: 'result', terminal_reason: 'aborted_streaming', user_message_uuid: h.messages[0]?.uuid,
      is_error: true, result: 'interrupted'
    })
    h.emit({ type: 'user', isReplay: true, uuid: 'different' })
    h.emit({ type: 'user', isReplay: true, uuid: followUp.clientMessageId, parent_tool_use_id: 'child' })
    h.emit({ type: 'user', isReplay: true, uuid: followUp.clientMessageId, session_id: 'unrelated' })
    h.emit({ type: 'user', isReplay: true, uuid: followUp.clientMessageId, user_message_uuid: 'different' })
    await setImmediate()
    expect(settled).not.toHaveBeenCalled()
    h.emit({ type: 'user', isReplay: true, uuid: followUp.clientMessageId })
    await delivery
    expect(settled).toHaveBeenCalledWith('accepted')
    h.emit({ type: 'assistant', uuid: 'final', message: { content: [{ type: 'text', text: '完成' }] } })
    h.emit({ type: 'assistant', uuid: 'child-msg', session_id: 'child', parent_tool_use_id: 'subtask', message: {} })
    h.emit({ type: 'result', user_message_uuid: followUp.clientMessageId })
    expect(await turn.run).toMatchObject({ nativeSessionId, stopped: false })
    expect(turn.sessions).toEqual([nativeSessionId])
    expect(turn.text).toEqual(['完成'])
    expect(turn.checkpoints).toEqual(['final'])
    expect(await h.adapter.steerTurn(followUp)).toBe('unavailable')
    await h.adapter.disposeAll()
  })

  it('preserves compaction and accepts a folded prompt via its receipt in user_message_uuids', async () => {
    const h = harness()
    const turn = h.start()
    await turn.ready
    h.emit({ type: 'system', subtype: 'status', status: 'compacting' })
    await setImmediate()
    const delivery = h.adapter.steerTurn(followUp)
    await setImmediate()
    expect(h.messages[1]?.priority).toBe('next')
    h.emit({ type: 'assistant', uuid: 'after-fold', message: { content: [{ type: 'text', text: 'hi' }] } })
    h.emit({
      type: 'result', user_message_uuid: h.messages[0]?.uuid,
      user_message_uuids: [h.messages[0]?.uuid, followUp.clientMessageId]
    })
    expect(await delivery).toBe('accepted')
    expect((await turn.run).stopped).toBe(false)
    expect(turn.checkpoints).toEqual(['after-fold'])
    await h.adapter.disposeAll()
  })

  it('drops delayed output keyed to the previous turn on a warm query', async () => {
    const h = harness()
    const first = h.start()
    await first.ready
    const previous = h.messages[0]?.uuid
    h.emit({ type: 'result', user_message_uuid: previous })
    await first.run

    const next = h.start(nativeSessionId)
    await next.ready
    await setImmediate()
    expect(h.options).toHaveLength(1)
    h.emit({ type: 'assistant', user_message_uuid: previous, message: { content: [{ type: 'text', text: 'late' }] } })
    h.emit({ type: 'result', user_message_uuid: previous })
    h.emit({ type: 'assistant', uuid: 'new', message: { content: [{ type: 'text', text: 'new' }] } })
    h.emit({ type: 'result', user_message_uuid: h.messages[1]?.uuid })
    await next.run
    expect(next.text).toEqual(['new'])
    expect(next.checkpoints).toEqual(['new'])
    await h.adapter.disposeAll()
  })

  it('discards the connection when Stop races an unconfirmed steer', async () => {
    const h = harness()
    const turn = h.start()
    await turn.ready
    const delivery = h.adapter.steerTurn(followUp)
    await setImmediate()
    turn.controller.abort()
    await expect(delivery).rejects.toThrow('无法确认')
    expect((await turn.run).stopped).toBe(true)
    expect(await h.adapter.steerTurn(followUp)).toBe('unavailable')
    await h.adapter.disposeAll()
  })

  it('rejects both pending operations if the CLI disconnects before a result', async () => {
    const h = harness()
    const turn = h.start()
    await turn.ready
    const delivery = h.adapter.steerTurn(followUp)
    await setImmediate()
    h.disconnect()
    await Promise.all([
      expect(delivery).rejects.toThrow('无法确认'),
      expect(turn.run).rejects.toThrow('Claude session ended unexpectedly')
    ])
    expect(await h.adapter.steerTurn(followUp)).toBe('unavailable')
    await h.adapter.disposeAll()
  })

  it('ends an interrupted handoff immediately if the CLI goes idle without consuming the steer', async () => {
    const h = harness()
    const turn = h.start()
    await turn.ready
    const delivery = h.adapter.steerTurn(followUp)
    await setImmediate()
    h.emit({ type: 'result', terminal_reason: 'aborted_tools', is_error: true })
    h.emit({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
    await Promise.all([
      expect(delivery).rejects.toThrow('无法确认'),
      expect(turn.run).rejects.toThrow('已空闲')
    ])
    await h.adapter.disposeAll()
  })

  it('surfaces a CLI refusal instead of accepting or silently resending the steer', async () => {
    const h = harness()
    const turn = h.start()
    await turn.ready
    const delivery = h.adapter.steerTurn(followUp)
    await setImmediate()
    h.emit({ type: 'command_lifecycle', command_uuid: followUp.clientMessageId, state: 'refused' })
    await expect(delivery).rejects.toThrow('未确认')
    h.emit({ type: 'result', user_message_uuid: h.messages[0]?.uuid })
    expect((await turn.run).stopped).toBe(false)
    expect(h.messages).toHaveLength(2)
    await h.adapter.disposeAll()
  })

  it('does not create or send an input if stopped while probing', async () => {
    const h = harness()
    const turn = h.start()
    turn.controller.abort()
    expect((await turn.run).stopped).toBe(true)
    expect(h.messages).toHaveLength(0)
    expect(h.options).toHaveLength(0)
    await h.adapter.disposeAll()
  })

  it('enables promptSuggestions and delivers post-result suggestions without mismatching turns or sessions', async () => {
    const h = harness()
    const received: Array<{ threadId: string; suggestion: string | null }> = []
    h.adapter.setPromptSuggestionHandler((threadId, suggestion) => {
      received.push({ threadId, suggestion })
    })

    const turn = h.start()
    await turn.ready
    expect(h.options[0]?.promptSuggestions).toBe(true)

    // Ignored while the active turn is still running (unsettled)
    h.emit({ type: 'prompt_suggestion', suggestion: '运行中应忽略' })
    h.emit({ type: 'assistant', uuid: 'reply-1', message: { content: [{ type: 'text', text: '已修改' }] } })
    h.emit({ type: 'result', user_message_uuid: h.messages[0]?.uuid })
    expect(await turn.run).toMatchObject({ nativeSessionId, stopped: false })
    expect(received).toEqual([])

    // Mismatched session_id is ignored
    h.emit({ type: 'prompt_suggestion', session_id: 'other-session', suggestion: '错误会话建议' })
    // Matching post-result suggestion is delivered
    h.emit({ type: 'prompt_suggestion', suggestion: '运行单测验证修复' })
    await setImmediate()

    expect(received).toEqual([{ threadId: followUp.threadId, suggestion: '运行单测验证修复' }])
    await h.adapter.disposeAll()
  })

  it('forks a local SDK transcript through the selected reply, excluding the later conversation', async () => {
    const config = realpathSync(mkdtempSync(join(tmpdir(), 'studio-claude-test-')))
    vi.stubEnv('CLAUDE_CONFIG_DIR', config)
    try {
      const cwd = join(config, 'project')
      const dir = join(config, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
      mkdirSync(cwd)
      mkdirSync(dir, { recursive: true })
      const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
      const entries = ids.map((uuid, index) => {
        const type = index % 2 ? 'assistant' : 'user'
        return JSON.stringify({
          type, uuid, parentUuid: ids[index - 1] ?? null, cwd,
          sessionId: nativeSessionId, timestamp: new Date().toISOString(), isSidechain: false,
          message: { role: type, content: [{ type: 'text', text: 'item ' + index }] }
        })
      })
      writeFileSync(join(dir, nativeSessionId + '.jsonl'), entries.join('\n') + '\n')
      const fork = await new ClaudeSdkAdapter().forkSession({ cwd, nativeSessionId, checkpoint: ids[1]! })
      const { getSessionMessages } = await import('@anthropic-ai/claude-agent-sdk')
      expect(fork).not.toBe(nativeSessionId)
      const child = await getSessionMessages(fork, { dir: cwd })
      expect(child.map(row => row.message)).toMatchObject([
        { content: [{ text: 'item 0' }] }, { content: [{ text: 'item 1' }] }
      ])
      expect(await getSessionMessages(nativeSessionId, { dir: cwd })).toHaveLength(4)
    } finally {
      vi.unstubAllEnvs()
      rmSync(config, { recursive: true })
    }
  })
})
