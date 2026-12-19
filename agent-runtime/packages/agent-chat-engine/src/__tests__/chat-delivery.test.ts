import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentChatEngine } from '../engine.js'
import { ProviderRegistry } from '../adapters/provider-registry.js'
import type { AdapterRunTurnRequest, StructuredAgentAdapter } from '../adapters/adapter-contract.js'
import type { ChatDelivery } from '../types.js'

afterEach(() => {
  vi.restoreAllMocks()
})

function chat(dbPath = ':memory:') {
  const requests: AdapterRunTurnRequest[] = []
  const finish: Array<() => void> = []
  const steer = vi
    .fn<NonNullable<StructuredAgentAdapter['steerTurn']>>()
    .mockResolvedValue('accepted')
  const fake = {
    runTurn: async (req: AdapterRunTurnRequest) => {
      requests.push(req)
      req.callbacks.onSessionId?.(req.nativeSessionId ?? 'native')
      req.callbacks.onSteerReady?.()
      req.callbacks.onTextDelta('answer')
      await new Promise<void>((done) => {
        finish.push(done)
        req.signal.addEventListener('abort', () => done(), { once: true })
      })
      return {
        nativeSessionId: req.nativeSessionId ?? 'native',
        stopped: req.signal.aborted,
        usage: null
      }
    },
    steerTurn: steer,
    disposeAll: async () => {}
  } as unknown as StructuredAgentAdapter
  vi.spyOn(ProviderRegistry.prototype, 'get').mockReturnValue(fake)
  const engine = new AgentChatEngine({ dbPath })
  const threadId = engine.createThread({ provider: 'antigravity' }).id
  const send = (text: string, delivery: ChatDelivery = 'next') =>
    engine.submitMessage({ threadId, text, delivery, clientMessageId: text })
  return { engine, threadId, send, requests, finish, steer, fake }
}

it('accepts a queued follow-up once and releases it only after the preceding run ends', async () => {
  const { engine, threadId, send, requests, finish } = chat()
  await send('a')
  await send('b')
  await send('b')
  expect(requests.map((r) => r.text)).toEqual(['a'])
  expect(engine.listQueuedMessages(threadId).map((m) => m.text)).toEqual(['b'])
  finish[0]!()
  await vi.waitFor(() => expect(requests.map((r) => r.text)).toEqual(['a', 'b']))
  await send('b')
  expect(engine.listQueuedMessages(threadId)).toEqual([])
  finish[1]!()
  await vi.waitFor(() => expect(engine.isThreadRunning(threadId)).toBe(false))
  await engine.dispose()
})

it('delivers a supplement inside the running turn, copies only through that reply and hands off on a new session', async () => {
  const { engine, threadId, send, requests, finish, steer } = chat()
  const items: string[] = []
  engine.onEvent((event) => {
    if (event.type === 'item.updated') items.push(event.item.text)
  })
  await send('first')
  expect(items).toEqual(['answer'])
  expect(engine.getThreadTranscript(threadId)?.turns.at(-1)?.items).toMatchObject([
    { status: 'streaming', text: 'answer' }
  ])
  await send('queued')
  await send('/Users/demo 检查这个文件', 'now')
  await vi.waitFor(() => expect(items).toContain('/Users/demo 检查这个文件'))
  expect(steer).toHaveBeenCalledTimes(1)
  expect(requests).toHaveLength(1)
  requests[0]!.callbacks.onTextDelta('updated')
  finish[0]!()
  await vi.waitFor(() => expect(requests).toHaveLength(2))
  const parent = engine.getThreadTranscript(threadId)!
  expect(parent.turns[1]?.items.map((i) => i.kind)).toEqual(['text', 'steer', 'text'])
  expect(requests[1]?.text).toBe('queued')
  const fallback = requests[1]?.getHandoffText?.()
  expect(fallback).toContain('/Users/demo 检查这个文件')
  expect(fallback?.match(/queued/g)).toHaveLength(1)
  const child = await engine.forkThread(threadId)
  expect(child.forkedFrom).toEqual({ threadId, turnId: parent.turns[1]!.id, mode: 'history' })
  expect(child.nativeSessionId).toBeNull()
  const copy = engine.getThreadTranscript(child.id)!
  expect(copy.turns).toHaveLength(2)
  expect(copy.turns[1]!.items.map((i) => i.text)).toEqual([
    'answer',
    '/Users/demo 检查这个文件',
    'updated'
  ])
  expect(copy.turns[1]!.id).not.toBe(parent.turns[1]!.id)
  expect(copy.turns[1]!.items[0]!.id).not.toBe(parent.turns[1]!.items[0]!.id)
  await engine.sendTurn({ threadId: child.id, text: 'alternate' })
  expect(requests[2]?.text).toContain('检查这个文件')
  expect(requests[2]?.text).not.toContain('queued')
  expect(requests[2]?.nativeSessionId).toBeNull()
  expect(engine.getThreadTranscript(threadId)?.turns).toHaveLength(4)
  await engine.dispose()
})

it('uses the provider checkpoint only for a completed turn and never aliases the original session', async () => {
  const { engine, threadId, send, requests, finish, fake } = chat()
  fake.forkSession = vi.fn().mockResolvedValueOnce('child').mockResolvedValueOnce('native')
  await send('one')
  requests[0]!.callbacks.onCheckpoint!('checkpoint-1')
  finish[0]!()
  await vi.waitFor(() => expect(engine.isThreadRunning(threadId)).toBe(false))
  const oldId = engine.getThreadTranscript(threadId)!.turns[1]!.id
  const child = await engine.forkThread(threadId, oldId)
  expect(child.nativeSessionId).toBe('child')
  expect(fake.forkSession).toHaveBeenCalledWith(
    expect.objectContaining({ checkpoint: 'checkpoint-1', nativeSessionId: 'native' })
  )
  expect((await engine.forkThread(threadId)).nativeSessionId).toBeNull()
  await engine.clearThreadContext(threadId)
  await expect(engine.forkThread(threadId, oldId)).rejects.toThrow('当前上下文')
  await send('two')
  finish[1]!()
  await vi.waitFor(() => expect(engine.isThreadRunning(threadId)).toBe(false))
  const newer = await engine.forkThread(threadId)
  expect(engine.getThreadTranscript(newer.id)?.turns.map((t) => t.userText)).toEqual(['two', null])
  await engine.dispose()
})

it('supports editing, reordering, removing and promoting queued messages without losing attachments', async () => {
  const { engine, threadId, send, requests, finish, steer } = chat()
  await send('one')
  await send('two')
  await send('three')
  const file = {
    id: 'image',
    kind: 'image' as const,
    name: 'example.png',
    mimeType: 'image/png',
    base64: 'fixture'
  }
  engine.submitMessage({
    threadId,
    clientMessageId: 'four',
    text: 'four',
    delivery: 'next',
    attachments: [file]
  })
  engine.changeQueuedMessage({ threadId, id: 'four', action: 'up' })
  engine.changeQueuedMessage({ threadId, id: 'two', action: 'down' })
  expect(engine.listQueuedMessages(threadId).map((m) => m.text)).toEqual(['four', 'two', 'three'])
  engine.changeQueuedMessage({ threadId, id: 'three', action: 'remove' })
  engine.changeQueuedMessage({ threadId, id: 'two', action: 'now' })
  await vi.waitFor(() =>
    expect(steer).toHaveBeenCalledWith(expect.objectContaining({ text: 'two' }))
  )
  engine.changeQueuedMessage({ threadId, id: 'four', action: 'pause' })
  finish[0]!()
  await vi.waitFor(() => expect(engine.isThreadRunning(threadId)).toBe(false))
  engine.changeQueuedMessage({ threadId, id: 'four', action: 'edit', text: 'new' })
  engine.changeQueuedMessage({ threadId, id: 'four', action: 'resume' })
  expect(requests[1]?.text).toBe('new')
  expect(requests[1]?.attachments).toEqual([file])
  await engine.dispose()
})

it('does not retry an unconfirmed injection as a fresh prompt', async () => {
  const { engine, threadId, send, steer, finish, requests } = chat()
  steer.mockRejectedValueOnce(Error('dropped'))
  await send('one')
  await send('two', 'now')
  await vi.waitFor(() => expect(engine.listQueuedMessages()[0]?.state).toBe('unknown'))
  finish[0]!()
  await vi.waitFor(() => expect(engine.isThreadRunning(threadId)).toBe(false))
  expect(requests).toHaveLength(1)
  engine.changeQueuedMessage({ threadId, id: 'two', action: 'resume' })
  expect(requests[1]?.text).toBe('two')
  await engine.dispose()
})

it('only an explicit interrupt cancels the active turn, whereas stop pauses queued work', async () => {
  const { engine, threadId, requests, send } = chat()
  await send('first')
  await send('second')
  await send('urgent', 'interrupt')
  await vi.waitFor(() => expect(requests[1]?.text).toBe('urgent'))
  expect(engine.getThreadTranscript(threadId)?.turns[1]?.status).toBe('stopped')
  await engine.stopTurn(threadId)
  await vi.waitFor(() => expect(engine.isThreadRunning(threadId)).toBe(false))
  expect(engine.listQueuedMessages()[0]?.state).toBe('paused')
  expect(requests).toHaveLength(2)
  engine.changeQueuedMessage({ threadId, id: 'second', action: 'resumeAll' })
  expect(requests[2]?.text).toBe('second')
  await engine.dispose()
})

it('holds a steer until a pending user question is resolved, including an explicit unavailable response', async () => {
  const { engine, threadId, send, steer, requests, finish } = chat()
  steer.mockResolvedValueOnce('unavailable')
  await send('work')
  requests[0]!.callbacks.onQuestionRequest({ requestId: 'ask', questions: [] }, () => {})
  await send('more', 'now')
  expect(steer).not.toHaveBeenCalled()
  engine.resolveQuestion({ threadId, requestId: 'ask', cancelled: true })
  await vi.waitFor(() => expect(engine.listQueuedMessages()[0]?.delivery).toBe('next'))
  finish[0]!()
  await vi.waitFor(() => expect(requests[1]?.text).toBe('more'))
  await engine.dispose()
})

it('recovers waiting work but never retries uncertain sends or a consumed receipt at startup', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-queue-'))
  const dbPath = join(dir, 'workbench.sqlite')
  try {
    const { engine, threadId, send, requests } = chat(dbPath)
    send('first')
    send('queued')
    await engine.dispose()
    const offline = new AgentChatEngine({ dbPath })
    const saved = offline.listQueuedMessages(threadId)[0]!
    expect(saved.state).toBe('paused')
    // Simulate a crash immediately before and after dispatch to a provider.
    offline.getDb().updateQueuedMessage({ ...saved, state: 'waiting' })
    offline
      .getDb()
      .enqueueMessage({ ...saved, id: 'unsure', text: 'unsure', delivery: 'now', state: 'sending' })
    await offline.dispose()
    const restored = new AgentChatEngine({ dbPath })
    try {
      restored.submitMessage({
        threadId,
        text: 'first',
        clientMessageId: 'first',
        delivery: 'next'
      })
      expect(restored.listQueuedMessages(threadId).map((m) => m.state)).toEqual([
        'paused',
        'unknown'
      ])
      expect(requests).toHaveLength(1)
      restored.changeQueuedMessage({ threadId, id: 'queued', action: 'resumeAll' })
      expect(requests.map((r) => r.text)).toEqual(['first', 'queued'])
      expect(restored.listQueuedMessages(threadId)).toMatchObject([
        { state: 'unknown', text: 'unsure' }
      ])
      await restored.deleteThread(threadId)
      expect(restored.listQueuedMessages()).toEqual([])
    } finally {
      await restored.dispose()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('keeps a late acknowledgement in the original turn when new output arrives first', async () => {
  const { engine, threadId, send, requests, finish, steer } = chat()
  const receipt = Promise.withResolvers<'accepted'>()
  steer.mockReturnValueOnce(receipt.promise)
  send('start')
  send('supplement', 'now')
  send('later')
  requests[0]!.callbacks.onTextDelta('updated')
  finish[0]!()
  await Promise.resolve()
  expect(requests).toHaveLength(1)
  receipt.resolve('accepted')
  await vi.waitFor(() => expect(requests).toHaveLength(2))
  const turns = engine.getThreadTranscript(threadId)!.turns
  expect(turns[1]!.items.map((i) => i.text)).toEqual(['answer', 'supplement', 'updated'])
  expect(turns[2]!.userText).toBe('later')
  await engine.dispose()
})

it('does not interrupt or steer a newer turn when the renderer still shows a prior one', async () => {
  const { engine, threadId, send, requests, steer } = chat()
  send('active')
  engine.submitMessage({
    threadId,
    clientMessageId: 'urgent',
    expectedTurnId: 'previous',
    text: 'urgent',
    delivery: 'interrupt'
  })
  expect(engine.listQueuedMessages()[0]?.delivery).toBe('next')
  expect(() =>
    engine.changeQueuedMessage({
      threadId,
      id: 'urgent',
      action: 'now',
      expectedTurnId: 'previous'
    })
  ).toThrow('原回合已结束')
  expect(steer).not.toHaveBeenCalled()
  expect(requests[0]?.signal.aborted).toBe(false)
  await engine.dispose()
})
