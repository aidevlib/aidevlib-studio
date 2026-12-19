import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ProjectRecord,
  ThreadRecord,
  ThreadTranscript,
  TurnRecord
} from '@aidevlib/agent-chat-engine'
import { KeyedEntityStore } from '../store/keyed-entity-store'
import { splitTopLevelMarkdownBlocks } from '../components/markdown/markdown-blocks'
import {
  getComposerDraftKey,
  getOverviewAutoShowMinWidth,
  useWorkbenchStore
} from '../store/workbench-store'
import { useToastStore } from '../components/ui/toast'

describe('KeyedEntityStore', () => {
  it('only notifies subscribers for the mutated key and cleans up empty buckets', () => {
    const store = new KeyedEntityStore<string>()
    let aCalls = 0
    let bCalls = 0
    const offA = store.subscribe('a', () => {
      aCalls += 1
    })
    const offB = store.subscribe('b', () => {
      bCalls += 1
    })

    store.set('a', 'chunk-1')
    expect(aCalls).toBe(1)
    expect(bCalls).toBe(0)

    // Same reference does not re-notify
    store.set('a', 'chunk-1')
    expect(aCalls).toBe(1)

    store.set('b', 'other')
    expect(aCalls).toBe(1)
    expect(bCalls).toBe(1)

    offA()
    offB()
    store.set('a', 'chunk-2')
    expect(aCalls).toBe(1)
  })
})

describe('splitTopLevelMarkdownBlocks', () => {
  it('splits paragraphs, headings, and code fences into stable top-level blocks', () => {
    const md = [
      '# 架构说明',
      '',
      '第一段说明文本。',
      '',
      '```ts',
      'export const x = 1',
      '```',
      '',
      '尾段正在流式输出'
    ].join('\n')

    const blocks = splitTopLevelMarkdownBlocks(md)
    expect(blocks.length).toBe(4)
    expect(blocks[0]?.content).toContain('# 架构说明')
    expect(blocks[2]?.content).toContain('export const x = 1')
    expect(blocks[3]?.content).toContain('尾段正在流式输出')
  })
})

function makeThread(overrides: Partial<ThreadRecord> & { id: string }): ThreadRecord {
  const now = overrides.updatedAt ?? Date.now()
  return {
    projectId: null,
    title: '新对话',
    titleSource: 'auto',
    provider: 'antigravity',
    modelId: null,
    effort: 'high',
    nativeSessionId: null,
    pinned: false,
    archived: false,
    workItemId: null,
    threadKind: 'chat',
    createdAt: overrides.createdAt ?? now,
    updatedAt: now,
    ...overrides
  }
}

function makeTurn(overrides: Partial<TurnRecord> & { id: string; threadId: string }): TurnRecord {
  return {
    seq: 1,
    role: 'user',
    provider: 'antigravity',
    modelId: null,
    effort: 'high',
    status: 'completed',
    userText: '你好',
    attachments: [],
    durationMs: null,
    usage: null,
    createdAt: Date.now(),
    completedAt: Date.now(),
    ...overrides
  }
}

function makeProject(id: string, name: string): ProjectRecord {
  const now = Date.now()
  return {
    id,
    name,
    rootPath: `/tmp/${id}`,
    isGitRepo: true,
    sortOrder: 0,
    createdAt: now,
    lastOpenedAt: now,
    settingsJson: '{}'
  }
}

describe('useWorkbenchStore.createThreadInProject empty-chat deduplication', () => {
  let seq = 0
  let transcriptsById: Map<string, ThreadTranscript>
  let createThreadMock: ReturnType<typeof vi.fn>
  let getThreadTranscriptMock: ReturnType<typeof vi.fn>
  let sendTurnMock: ReturnType<typeof vi.fn>
  let listProviderModelsMock: ReturnType<typeof vi.fn>
  let getGitStatusMock: ReturnType<typeof vi.fn>
  const originalWindow = (globalThis as { window?: unknown }).window

  beforeEach(() => {
    seq = 0
    transcriptsById = new Map()

    createThreadMock = vi.fn(
      async (input?: { projectId?: string | null; title?: string; threadKind?: ThreadRecord['threadKind'] }) => {
        seq += 1
        const thread = makeThread({
          id: `created-${seq}`,
          projectId: input?.projectId ?? null,
          title: input?.title ?? '新对话',
          threadKind: input?.threadKind ?? 'chat',
          updatedAt: 1_700_000_000_000 + seq * 1_000
        })
        transcriptsById.set(thread.id, { thread, turns: [] })
        return thread
      }
    )

    getThreadTranscriptMock = vi.fn(async (threadId: string) => {
      return transcriptsById.get(threadId) ?? null
    })

    sendTurnMock = vi.fn(async (input: { threadId: string; text: string }) => {
      const existing = transcriptsById.get(input.threadId)
      if (existing) {
        existing.turns.push({
          ...makeTurn({
            id: `turn-u-${Date.now()}`,
            threadId: input.threadId,
            seq: existing.turns.length + 1,
            role: 'user',
            userText: input.text
          }),
          items: []
        })
      }
      return { userTurnId: 'u-1', assistantTurnId: 'a-1' }
    })

    listProviderModelsMock = vi.fn(async () => [])
    getGitStatusMock = vi.fn(async () => ({
      isGitRepo: true,
      branch: 'main',
      ahead: 0,
      behind: 0,
      changes: []
    }))

    ;(globalThis as { window?: unknown }).window = {
      workbenchApi: {
        createThread: createThreadMock,
        deleteThread: vi.fn(async () => undefined),
        getThreadTranscript: getThreadTranscriptMock,
        sendTurn: sendTurnMock,
        submitMessage: sendTurnMock,
        resolveQuestion: vi.fn(async () => true),
        listProviderModels: listProviderModelsMock,
        getGitStatus: getGitStatusMock
      }
    }

    useWorkbenchStore.setState({
      bootstrapped: true,
      projects: [makeProject('proj_1', 'Project One'), makeProject('proj_2', 'Project Two')],
      threads: [],
      activeProjectId: null,
      activeThreadId: null,
      activeTurns: [],
      transcriptLoading: false,
      turnCountByThread: {},
      composerDraftsByKey: {},
      composerDraftSeed: null,
      runningThreads: {},
      pendingApprovalThreads: {},
      pendingQuestionThreads: {},
      unreadThreads: {},
      expandedProjects: {},
      projectsSectionOpen: false,
      prototypeStudioOpen: false,
      activePrototypeIdForStudio: null,
      modelsByProvider: {},
      loadingModelsByProvider: {},
      gitStatusByProject: {}
    })
  })

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window
    } else {
      ;(globalThis as { window?: unknown }).window = originalWindow
    }
    vi.restoreAllMocks()
  })

  it('reuses the same empty chat thread on repeated and concurrent calls without calling createThread again', async () => {
    const first = await useWorkbenchStore.getState().createThreadInProject(null)
    expect(first.id).toBe('created-1')
    expect(createThreadMock).toHaveBeenCalledTimes(1)

    const second = await useWorkbenchStore.getState().createThreadInProject(null)
    const third = await useWorkbenchStore.getState().createThreadInProject(null)
    expect(second.id).toBe(first.id)
    expect(third.id).toBe(first.id)
    expect(createThreadMock).toHaveBeenCalledTimes(1)
    expect(useWorkbenchStore.getState().threads).toHaveLength(1)

    // Even concurrent rapid clicks in a fresh scope invoke createThread only once
    const [p1, p2] = await Promise.all([
      useWorkbenchStore.getState().createThreadInProject('proj_1'),
      useWorkbenchStore.getState().createThreadInProject('proj_1')
    ])
    expect(p1.id).toBe('created-2')
    expect(p2.id).toBe('created-2')
    expect(createThreadMock).toHaveBeenCalledTimes(2)
  })

  it('keeps the first draft on failure and a newer draft on a delayed queue receipt', async () => {
    const store = useWorkbenchStore.getState()
    store.setComposerDraftText(getComposerDraftKey(null, null), '初稿')
    sendTurnMock.mockRejectedValueOnce(new Error('offline'))
    await expect(store.sendTurn('初稿')).rejects.toThrow('offline')
    const threadId = useWorkbenchStore.getState().activeThreadId!
    expect(useWorkbenchStore.getState().composerDraftsByKey[threadId]?.text).toBe('初稿')
    const sending = store.sendTurn('初稿', [], undefined, 'now')
    store.setComposerDraftText(threadId, '新草稿')
    await sending
    expect(sendTurnMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        threadId,
        text: '初稿',
        delivery: 'now',
        clientMessageId: sendTurnMock.mock.calls[0]![0].clientMessageId
      })
    )
    expect(useWorkbenchStore.getState().composerDraftsByKey[threadId]?.text).toBe('新草稿')
  })

  it('orders late supplement receipts before later output and includes them in regeneration', async () => {
    const store = useWorkbenchStore.getState()
    const thread = await store.createThreadInProject(null)
    const threadId = thread.id
    const userTurn = makeTurn({ threadId, id: 'user', userText: '第一条' })
    const assistantTurn = makeTurn({ threadId, id: 'assistant', role: 'assistant', seq: 2 })
    store.handleEngineEvent({ type: 'turn.started', threadId, userTurn, assistantTurn })
    for (const [seq, kind, text] of [
      [1, 'text', '回复'],
      [3, 'text', '后续内容'],
      [2, 'steer', '补充']
    ] as const) {
      const turnId = assistantTurn.id
      store.handleEngineEvent({
        type: 'item.updated',
        threadId,
        turnId,
        item: {
          id: 'item-' + seq,
          turnId,
          seq,
          kind,
          text,
          status: 'completed',
          meta: null,
          updatedAt: Date.now()
        }
      })
    }
    expect(useWorkbenchStore.getState().activeTurns[1]?.itemIds).toEqual([
      'item-1',
      'item-2',
      'item-3'
    ])
    store.setComposerDraftText(threadId, '保留的草稿')
    await store.regenerateTurn(assistantTurn.id)
    expect(sendTurnMock).toHaveBeenCalledWith(expect.objectContaining({ text: '第一条\n\n补充' }))
    expect(useWorkbenchStore.getState().composerDraftsByKey[threadId]?.text).toBe('保留的草稿')
  })

  it('maintains general (null) and project (proj_1) empty threads independently and never reuses prototype threads', async () => {
    const protoThread = makeThread({
      id: 'proto-thread-1',
      projectId: 'proj_1',
      title: '登录原型',
      threadKind: 'prototype',
      updatedAt: 1_700_000_050_000
    })
    transcriptsById.set(protoThread.id, { thread: protoThread, turns: [] })
    useWorkbenchStore.setState({
      threads: [protoThread],
      turnCountByThread: { [protoThread.id]: 0 }
    })

    // General scope creates its own empty chat thread
    const generalEmpty = await useWorkbenchStore.getState().createThreadInProject(null)
    expect(generalEmpty.projectId).toBeNull()
    expect(createThreadMock).toHaveBeenCalledTimes(1)

    // Project scope must NOT reuse general empty thread or prototype thread
    const projEmpty = await useWorkbenchStore.getState().createThreadInProject('proj_1')
    expect(projEmpty.projectId).toBe('proj_1')
    expect(projEmpty.id).not.toBe(generalEmpty.id)
    expect(projEmpty.id).not.toBe(protoThread.id)
    expect(createThreadMock).toHaveBeenCalledTimes(2)

    // Switching back and forth reuses each scope's existing empty thread without creating new ones
    const generalAgain = await useWorkbenchStore.getState().createThreadInProject(null)
    const projAgain = await useWorkbenchStore.getState().createThreadInProject('proj_1')
    expect(generalAgain.id).toBe(generalEmpty.id)
    expect(projAgain.id).toBe(projEmpty.id)
    expect(createThreadMock).toHaveBeenCalledTimes(2)
  })

  it('creates a fresh thread once the existing thread has executed at least 1 turn', async () => {
    const first = await useWorkbenchStore.getState().createThreadInProject('proj_1')
    expect(createThreadMock).toHaveBeenCalledTimes(1)

    // Simulate turn execution via engine turn.started event
    const userTurn = makeTurn({ id: 't-u1', threadId: first.id, seq: 1, role: 'user' })
    const assistantTurn = makeTurn({
      id: 't-a1',
      threadId: first.id,
      seq: 2,
      role: 'assistant',
      status: 'streaming',
      userText: null,
      completedAt: null
    })
    useWorkbenchStore.getState().handleEngineEvent({
      type: 'turn.started',
      threadId: first.id,
      userTurn,
      assistantTurn
    })
    useWorkbenchStore.getState().handleEngineEvent({
      type: 'turn.completed',
      threadId: first.id,
      turnId: assistantTurn.id,
      status: 'completed',
      durationMs: 120,
      usage: null
    })

    const second = await useWorkbenchStore.getState().createThreadInProject('proj_1')
    expect(second.id).not.toBe(first.id)
    expect(createThreadMock).toHaveBeenCalledTimes(2)

    // Repeated call reuses the newly created empty thread
    const secondAgain = await useWorkbenchStore.getState().createThreadInProject('proj_1')
    expect(secondAgain.id).toBe(second.id)
    expect(createThreadMock).toHaveBeenCalledTimes(2)

    // Sending a turn via sendTurn also marks the thread non-empty so next New Chat creates a third thread
    await useWorkbenchStore.getState().sendTurn('帮我重构这个模块')
    const third = await useWorkbenchStore.getState().createThreadInProject('proj_1')
    expect(third.id).not.toBe(second.id)
    expect(createThreadMock).toHaveBeenCalledTimes(3)
  })

  it('reuses a persisted empty thread after app restart via getThreadTranscript and closes Prototype Studio', async () => {
    const persistedUsed = makeThread({
      id: 'persisted-used',
      projectId: 'proj_1',
      title: '排查构建失败原因',
      updatedAt: 1_700_000_020_000
    })
    const persistedEmpty = makeThread({
      id: 'persisted-empty',
      projectId: 'proj_1',
      title: '新对话',
      updatedAt: 1_700_000_010_000
    })
    transcriptsById.set(persistedUsed.id, {
      thread: persistedUsed,
      turns: [{ ...makeTurn({ id: 'old-turn-1', threadId: persistedUsed.id }), items: [] }]
    })
    transcriptsById.set(persistedEmpty.id, {
      thread: persistedEmpty,
      turns: []
    })

    // Cold cache right after restart: turnCountByThread is empty, Prototype Studio is open, project collapsed
    useWorkbenchStore.setState({
      threads: [persistedUsed, persistedEmpty],
      activeProjectId: 'proj_1',
      activeThreadId: persistedUsed.id,
      turnCountByThread: {},
      expandedProjects: { proj_1: false },
      projectsSectionOpen: false,
      prototypeStudioOpen: true,
      activePrototypeIdForStudio: 'proto-1'
    })

    const reused = await useWorkbenchStore.getState().createThreadInProject('proj_1')
    expect(reused.id).toBe(persistedEmpty.id)
    expect(createThreadMock).not.toHaveBeenCalled()
    expect(getThreadTranscriptMock).toHaveBeenCalledWith(persistedEmpty.id)

    const nextState = useWorkbenchStore.getState()
    expect(nextState.activeThreadId).toBe(persistedEmpty.id)
    expect(nextState.expandedProjects['proj_1']).toBe(true)
    expect(nextState.projectsSectionOpen).toBe(true)
    expect(nextState.prototypeStudioOpen).toBe(false)
    expect(nextState.activePrototypeIdForStudio).toBeNull()
  })

  it('does not reuse running or approval-waiting threads even when known turn count is 0', async () => {
    const busyThread = makeThread({
      id: 'busy-thread',
      projectId: null,
      title: '新对话'
    })
    transcriptsById.set(busyThread.id, { thread: busyThread, turns: [] })

    useWorkbenchStore.setState({
      threads: [busyThread],
      turnCountByThread: { [busyThread.id]: 0 },
      runningThreads: { [busyThread.id]: true }
    })

    const created = await useWorkbenchStore.getState().createThreadInProject(null)
    expect(created.id).not.toBe(busyThread.id)
    expect(createThreadMock).toHaveBeenCalledTimes(1)

    // Also test pending approval guard
    useWorkbenchStore.setState({
      threads: [busyThread],
      activeThreadId: null,
      turnCountByThread: { [busyThread.id]: 0 },
      runningThreads: {},
      pendingApprovalThreads: { [busyThread.id]: 1 }
    })
    const created2 = await useWorkbenchStore.getState().createThreadInProject(null)
    expect(created2.id).not.toBe(busyThread.id)
    expect(createThreadMock).toHaveBeenCalledTimes(2)

    // Also test pending question guard & event lifecycle
    useWorkbenchStore.setState({
      threads: [busyThread],
      activeThreadId: null,
      turnCountByThread: { [busyThread.id]: 0 },
      runningThreads: {},
      pendingApprovalThreads: {},
      pendingQuestionThreads: {}
    })
    useWorkbenchStore.getState().handleEngineEvent({
      type: 'question.requested',
      threadId: busyThread.id,
      turnId: 'turn-1',
      item: {
        id: 'q-item-1',
        turnId: 'turn-1',
        seq: 1,
        kind: 'question',
        status: 'waiting_question',
        text: '请选择',
        meta: null,
        updatedAt: Date.now()
      },
      question: {
        requestId: 'req-q-1',
        questions: [
          {
            id: 'q1',
            prompt: '请选择',
            multiSelect: false,
            options: [{ id: 'o1', label: 'A' }]
          }
        ]
      }
    })
    expect(useWorkbenchStore.getState().pendingQuestionThreads[busyThread.id]).toBe(1)

    const created3 = await useWorkbenchStore.getState().createThreadInProject(null)
    expect(created3.id).not.toBe(busyThread.id)
    expect(createThreadMock).toHaveBeenCalledTimes(3)

    useWorkbenchStore.getState().handleEngineEvent({
      type: 'question.resolved',
      threadId: busyThread.id,
      turnId: 'turn-1',
      requestId: 'req-q-1',
      item: {
        id: 'q-item-1',
        turnId: 'turn-1',
        seq: 1,
        kind: 'question',
        status: 'completed',
        text: '请选择',
        meta: null,
        updatedAt: Date.now()
      }
    })
    expect(useWorkbenchStore.getState().pendingQuestionThreads[busyThread.id]).toBeUndefined()
  })

  it('preserves composer drafts (text + attachments) per thread across thread switches and clears on send or delete', async () => {
    const threadA = await useWorkbenchStore.getState().createThreadInProject(null)
    const threadB = await useWorkbenchStore.getState().createThreadInProject('proj_1')

    expect(getComposerDraftKey(threadA.id, null)).toBe(threadA.id)
    expect(getComposerDraftKey(null, 'proj_1')).toBe('__new__:proj_1')
    expect(getComposerDraftKey(null, null)).toBe('__new__:general')

    // Type draft + add attachment in thread A
    useWorkbenchStore.getState().setComposerDraftText(threadA.id, '第一行草稿\n第二行草稿')
    useWorkbenchStore.getState().setComposerDraftAttachments(threadA.id, [
      {
        id: 'att-1',
        kind: 'file',
        name: 'README.md',
        mimeType: 'text/plain',
        path: 'README.md'
      }
    ])

    // Switch to thread B -> B has its own empty draft; A's draft remains untouched
    await useWorkbenchStore.getState().selectThread(threadB.id)
    expect(useWorkbenchStore.getState().composerDraftsByKey[threadB.id]).toBeUndefined()
    expect(useWorkbenchStore.getState().composerDraftsByKey[threadA.id]?.text).toBe(
      '第一行草稿\n第二行草稿'
    )

    // Type a different draft in thread B
    useWorkbenchStore.getState().setComposerDraftText(threadB.id, 'B 对话的草稿')

    // Switch back to thread A -> A's exact multi-line draft & attachment are still intact
    await useWorkbenchStore.getState().selectThread(threadA.id)
    expect(useWorkbenchStore.getState().composerDraftsByKey[threadA.id]).toEqual({
      text: '第一行草稿\n第二行草稿',
      attachments: [
        {
          id: 'att-1',
          kind: 'file',
          name: 'README.md',
          mimeType: 'text/plain',
          path: 'README.md'
        }
      ]
    })

    // Sending in thread A clears A's draft while keeping B's draft untouched
    await useWorkbenchStore.getState().sendTurn('第一行草稿\n第二行草稿')
    expect(useWorkbenchStore.getState().composerDraftsByKey[threadA.id]).toBeUndefined()
    expect(useWorkbenchStore.getState().composerDraftsByKey[threadB.id]?.text).toBe('B 对话的草稿')

    // Deleting thread B cleans up B's draft
    await useWorkbenchStore.getState().deleteThread(threadB.id)
    expect(useWorkbenchStore.getState().composerDraftsByKey[threadB.id]).toBeUndefined()
  })

  it('lands on a clean new-chat home stage on bootstrap without auto-opening first thread or prototype studio', async () => {
    const project = makeProject('proj_home', 'HomeProject')
    const protoThread = makeThread({
      id: 'thr_proto_first',
      projectId: project.id,
      title: 'CRM 原型设计',
      threadKind: 'prototype',
      updatedAt: 2_000_000_000_000
    })
    const chatThread = makeThread({
      id: 'thr_chat_second',
      projectId: project.id,
      title: '普通历史对话',
      threadKind: 'chat',
      updatedAt: 1_900_000_000_000
    })

    const api = (globalThis as unknown as { window: { workbenchApi: Record<string, unknown> } })
      .window.workbenchApi
    api.bootstrap = vi.fn(async () => ({
      platform: 'darwin',
      dataDir: '/tmp/aidevlib-test',
      projects: [project],
      preferences: [],
      threads: [protoThread, chatThread],
      providers: [],
      settings: {
        theme: 'dark',
        defaultProvider: 'antigravity',
        defaultModelId: null,
        defaultEffort: 'high',
        sendKey: 'enter',
        fontSize: 'default',
        chatWidth: 'wide',
        showContextUsage: true,
        showHiddenFiles: false,
        codeWordWrap: true
      }
    }))
    api.listPrototypes = vi.fn(async () => [
      {
        id: 'proto_1',
        projectId: project.id,
        workItemId: null,
        threadId: protoThread.id,
        title: 'CRM 原型设计',
        specJson: '{}',
        activeRevId: null,
        convertedCommit: null,
        linkedFilesJson: '[]',
        createdAt: 2_000_000_000_000,
        updatedAt: 2_000_000_000_000
      }
    ])

    await useWorkbenchStore.getState().bootstrap()

    const state = useWorkbenchStore.getState()
    expect(state.bootstrapped).toBe(true)
    expect(state.activeProjectId).toBe(project.id)
    expect(state.activeThreadId).toBeNull()
    expect(state.activeTurns).toEqual([])
    expect(state.prototypeStudioOpen).toBe(false)
    expect(state.activePrototypeIdForStudio).toBeNull()
    expect(getThreadTranscriptMock).not.toHaveBeenCalled()
  })
})

describe('main-stage project plugins & command center routing', () => {
  const originalWindow = (globalThis as { window?: unknown }).window

  beforeEach(() => {
    ;(globalThis as { window?: unknown }).window = {
      workbenchApi: {
        getThreadTranscript: vi.fn(async (threadId: string) => ({
          thread: makeThread({ id: threadId, projectId: 'proj_1' }),
          turns: []
        })),
        listProviderModels: vi.fn(async () => []),
        getGitStatus: vi.fn(async () => ({
          isGitRepo: true,
          branch: 'main',
          ahead: 0,
          behind: 0,
          changes: []
        })),
        countPendingBotEscalations: vi.fn(async () => 0)
      }
    }

    useWorkbenchStore.setState({
      bootstrapped: true,
      projects: [makeProject('proj_1', 'Project One'), makeProject('proj_2', 'Project Two')],
      threads: [makeThread({ id: 'thr_1', projectId: 'proj_1' })],
      activeProjectId: 'proj_1',
      activeThreadId: 'thr_1',
      activeTurns: [],
      transcriptLoading: false,
      rightDrawerOpen: false,
      rightDrawerTab: 'files',
      commandCenterOpen: false,
      commandCenterTab: 'overview',
      commandCenterProjectId: null,
      prototypeStudioOpen: false,
      activePrototypeIdForStudio: null,
      overviewPanelOpen: true,
      overviewNarrowOpen: true,
      expandedProjects: {},
      preferencesByProject: {},
      modelsByProvider: {},
      loadingModelsByProvider: {},
      gitStatusByProject: {}
    })
  })

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window
    } else {
      ;(globalThis as { window?: unknown }).window = originalWindow
    }
    vi.restoreAllMocks()
  })

  it('opens board and tracker plugins full-width in main stage without using right drawer', () => {
    useWorkbenchStore.getState().openProjectPlugin('board', 'proj_2')
    let state = useWorkbenchStore.getState()
    expect(state.commandCenterOpen).toBe(true)
    expect(state.commandCenterTab).toBe('board')
    expect(state.commandCenterProjectId).toBe('proj_2')
    expect(state.activeProjectId).toBe('proj_2')
    expect(state.rightDrawerOpen).toBe(false)
    expect(state.prototypeStudioOpen).toBe(false)

    useWorkbenchStore.getState().openProjectPlugin('tracker', 'proj_1')
    state = useWorkbenchStore.getState()
    expect(state.commandCenterOpen).toBe(true)
    expect(state.commandCenterTab).toBe('tracker')
    expect(state.commandCenterProjectId).toBe('proj_1')
    expect(state.activeProjectId).toBe('proj_1')
    expect(state.rightDrawerOpen).toBe(false)
  })

  it('redirects right-drawer plugin requests to main stage and normalizes stale drawer tabs', () => {
    useWorkbenchStore.getState().openRightDrawerTab('board')
    expect(useWorkbenchStore.getState().commandCenterOpen).toBe(true)
    expect(useWorkbenchStore.getState().commandCenterTab).toBe('board')
    expect(useWorkbenchStore.getState().rightDrawerOpen).toBe(false)

    useWorkbenchStore.getState().openRightDrawerTab('tracker')
    expect(useWorkbenchStore.getState().commandCenterOpen).toBe(true)
    expect(useWorkbenchStore.getState().commandCenterTab).toBe('tracker')
    expect(useWorkbenchStore.getState().rightDrawerOpen).toBe(false)

    useWorkbenchStore.setState({ rightDrawerTab: 'board', rightDrawerOpen: false })
    useWorkbenchStore.getState().setRightDrawerOpen(true)
    expect(useWorkbenchStore.getState().rightDrawerOpen).toBe(true)
    expect(useWorkbenchStore.getState().rightDrawerTab).toBe('files')
  })

  it('returns to chat stage by clearing commandCenterOpen and prototypeStudioOpen when selecting a thread', async () => {
    useWorkbenchStore.getState().openProjectPlugin('board', 'proj_1')
    expect(useWorkbenchStore.getState().commandCenterOpen).toBe(true)

    await useWorkbenchStore.getState().selectThread('thr_1')
    const state = useWorkbenchStore.getState()
    expect(state.commandCenterOpen).toBe(false)
    expect(state.prototypeStudioOpen).toBe(false)
    expect(state.activeThreadId).toBe('thr_1')
  })

  it('scales overview auto-show threshold with chatWidth setting', () => {
    expect(getOverviewAutoShowMinWidth('standard')).toBe(1040)
    expect(getOverviewAutoShowMinWidth('wide')).toBe(1120)
    expect(getOverviewAutoShowMinWidth('full')).toBe(1180)
  })

  it('preserves sticky overviewPanelOpen across full-stage navigation and toggles cleanly', () => {
    useWorkbenchStore.setState({
      overviewPanelOpen: true,
      overviewAutoEligible: true,
      overviewNarrowOpen: true
    })

    useWorkbenchStore.getState().openProjectPlugin('board', 'proj_1')
    let state = useWorkbenchStore.getState()
    expect(state.overviewPanelOpen).toBe(true)
    expect(state.overviewNarrowOpen).toBe(false)

    useWorkbenchStore.getState().openCommandCenter('overview', 'proj_1')
    state = useWorkbenchStore.getState()
    expect(state.overviewPanelOpen).toBe(true)
    expect(state.overviewNarrowOpen).toBe(false)

    useWorkbenchStore.getState().toggleOverviewPanel()
    expect(useWorkbenchStore.getState().overviewPanelOpen).toBe(false)

    useWorkbenchStore.getState().setOverviewPanelOpen(true)
    expect(useWorkbenchStore.getState().overviewPanelOpen).toBe(true)
  })

  it('marks background thread completed as unread and shows a 3s clickable toast that navigates and clears unread', async () => {
    vi.useFakeTimers()
    try {
      useToastStore.setState({ items: [] })
      const bgThread = makeThread({ id: 'thr_bg', projectId: 'proj_1', title: '后台编译排查' })
      const activeThread = makeThread({ id: 'thr_fg', projectId: 'proj_1', title: '当前对话' })
      useWorkbenchStore.setState({
        threads: [activeThread, bgThread],
        activeProjectId: 'proj_1',
        activeThreadId: 'thr_fg',
        commandCenterOpen: false,
        prototypeStudioOpen: false,
        runningThreads: { thr_bg: true },
        unreadThreads: {}
      })

      useWorkbenchStore.getState().handleEngineEvent({
        type: 'turn.completed',
        threadId: 'thr_bg',
        turnId: 'turn-bg-1',
        status: 'completed',
        durationMs: 4200,
        usage: null
      })

      expect(useWorkbenchStore.getState().unreadThreads.thr_bg?.kind).toBe('completed')
      const toasts = useToastStore.getState().items
      expect(toasts).toHaveLength(1)
      expect(toasts[0]?.kind).toBe('success')
      expect(toasts[0]?.message).toBe('「后台编译排查」已处理完成')
      expect(toasts[0]?.action?.label).toBe('查看')

      // Clicking the toast action switches to the background thread and clears unread
      toasts[0]?.action?.onClick()
      await vi.advanceTimersByTimeAsync(0)
      expect(useWorkbenchStore.getState().activeThreadId).toBe('thr_bg')
      expect(useWorkbenchStore.getState().unreadThreads.thr_bg).toBeUndefined()

      // Auto-dismiss after 3s on another completion
      useWorkbenchStore.setState({ activeThreadId: 'thr_fg' })
      useToastStore.setState({ items: [] })
      useWorkbenchStore.getState().handleEngineEvent({
        type: 'turn.completed',
        threadId: 'thr_bg',
        turnId: 'turn-bg-2',
        status: 'completed',
        durationMs: 3100,
        usage: null
      })
      expect(useToastStore.getState().items).toHaveLength(1)
      vi.advanceTimersByTime(3000)
      expect(useToastStore.getState().items).toHaveLength(0)

      // Manual stop does NOT mark unread or show toast
      useWorkbenchStore.setState({ unreadThreads: {} })
      useWorkbenchStore.getState().handleEngineEvent({
        type: 'turn.completed',
        threadId: 'thr_bg',
        turnId: 'turn-bg-3',
        status: 'stopped',
        durationMs: 500,
        usage: null
      })
      expect(useWorkbenchStore.getState().unreadThreads.thr_bg).toBeUndefined()
      expect(useToastStore.getState().items).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows clickable warning/error toasts for background approval, question, and failure without spamming the active thread', () => {
    useToastStore.setState({ items: [] })
    const bgThread = makeThread({ id: 'thr_bg', projectId: 'proj_1', title: '部署任务' })
    const fgThread = makeThread({ id: 'thr_fg', projectId: 'proj_1', title: '当前对话' })
    useWorkbenchStore.setState({
      threads: [fgThread, bgThread],
      activeProjectId: 'proj_1',
      activeThreadId: 'thr_fg',
      commandCenterOpen: false,
      prototypeStudioOpen: false,
      unreadThreads: {},
      pendingApprovalThreads: {},
      pendingQuestionThreads: {}
    })

    // Active thread completing in foreground must NOT mark unread or pop toast
    useWorkbenchStore.getState().handleEngineEvent({
      type: 'turn.completed',
      threadId: 'thr_fg',
      turnId: 'turn-fg-1',
      status: 'completed',
      durationMs: 1200,
      usage: null
    })
    expect(useWorkbenchStore.getState().unreadThreads.thr_fg).toBeUndefined()
    expect(useToastStore.getState().items).toHaveLength(0)

    // Background approval request pops warning toast
    useWorkbenchStore.getState().handleEngineEvent({
      type: 'approval.requested',
      threadId: 'thr_bg',
      turnId: 'turn-bg-1',
      item: {
        id: 'item-a1',
        turnId: 'turn-bg-1',
        seq: 1,
        kind: 'approval',
        status: 'waiting_approval',
        text: '运行部署脚本',
        meta: null,
        updatedAt: 100
      },
      approval: {
        requestId: 'req-a1',
        title: '运行部署脚本',
        options: [{ id: 'allow', label: '允许', kind: 'allow_once' }]
      }
    })
    expect(useWorkbenchStore.getState().pendingApprovalThreads.thr_bg).toBe(1)
    expect(useToastStore.getState().items.at(-1)).toMatchObject({
      kind: 'warning',
      message: '「部署任务」需要你的审批'
    })

    // Background question request pops warning toast
    useWorkbenchStore.getState().handleEngineEvent({
      type: 'question.requested',
      threadId: 'thr_bg',
      turnId: 'turn-bg-1',
      item: {
        id: 'item-q1',
        turnId: 'turn-bg-1',
        seq: 2,
        kind: 'question',
        status: 'waiting_question',
        text: '请选择目标环境',
        meta: null,
        updatedAt: 200
      },
      question: {
        requestId: 'req-q1',
        title: '目标环境',
        questions: [{ id: 'q1', prompt: '部署到 staging 还是 prod？', multiSelect: false, options: [] }]
      }
    })
    expect(useWorkbenchStore.getState().pendingQuestionThreads.thr_bg).toBe(1)
    expect(useToastStore.getState().items.at(-1)).toMatchObject({
      kind: 'warning',
      message: '「部署任务」等待你的回答'
    })

    // Background turn failure marks unread failed & pops error toast
    useWorkbenchStore.getState().handleEngineEvent({
      type: 'turn.failed',
      threadId: 'thr_bg',
      turnId: 'turn-bg-1',
      message: '404 Not Found',
      recoverable: true
    })
    expect(useWorkbenchStore.getState().unreadThreads.thr_bg?.kind).toBe('failed')
    expect(useToastStore.getState().items.at(-1)).toMatchObject({
      kind: 'error',
      message: '「部署任务」执行失败'
    })
  })
})
