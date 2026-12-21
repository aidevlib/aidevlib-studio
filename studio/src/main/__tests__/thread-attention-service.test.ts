import { describe, expect, it, vi } from 'vitest'
import type {
  EngineStreamEvent,
  ThreadRecord,
  ThreadTranscript
} from '@aidevlib/agent-chat-engine'
import {
  ThreadAttentionService,
  type ThreadAttentionEnginePort,
  type ThreadAttentionNotification
} from '../services/thread-attention-service'

function makeThread(id: string, title: string): ThreadRecord {
  return {
    id,
    projectId: 'proj-1',
    title,
    titleSource: 'user',
    provider: 'claude',
    modelId: null,
    effort: null,
    permissionMode: 'auto',
    nativeSessionId: null,
    pinned: false,
    archived: false,
    workItemId: null,
    threadKind: 'chat',
    createdAt: 1000,
    updatedAt: 1000
  }
}

function createHarness(options?: {
  focused?: boolean
  teamThreads?: Set<string>
  transcripts?: Map<string, ThreadTranscript>
}) {
  let focused = options?.focused ?? false
  const listeners = new Set<(event: EngineStreamEvent) => void>()
  const threads = new Map<string, ThreadRecord>([
    ['t1', makeThread('t1', '修复上下文清除')],
    ['t2', makeThread('t2', 'wf-3b 规划')]
  ])
  const transcripts = options?.transcripts ?? new Map<string, ThreadTranscript>()
  const notifications: ThreadAttentionNotification[] = []
  const badges: number[] = []
  const urgentSpy = vi.fn()
  const stopAttentionSpy = vi.fn()

  const engine: ThreadAttentionEnginePort = {
    onEvent: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getThread: (threadId) => threads.get(threadId) ?? null,
    getThreadTranscript: (threadId) => transcripts.get(threadId) ?? null
  }

  const service = new ThreadAttentionService({
    engine,
    isWindowFocused: () => focused,
    isTeamManagedThread: (id) => options?.teamThreads?.has(id) ?? false,
    onNotify: (notice) => notifications.push(notice),
    onBadgeChange: (count) => badges.push(count),
    onUrgentAttention: urgentSpy,
    onStopAttention: stopAttentionSpy
  })

  return {
    service,
    notifications,
    badges,
    urgentSpy,
    stopAttentionSpy,
    setFocused: (next: boolean) => {
      focused = next
    },
    emit: (event: EngineStreamEvent) => {
      for (const listener of listeners) listener(event)
    }
  }
}

describe('ThreadAttentionService', () => {
  it('notifies and updates badge when a turn completes while window is unfocused, and ignores manual stop', () => {
    const transcripts = new Map<string, ThreadTranscript>([
      [
        't1',
        {
          thread: makeThread('t1', '修复上下文清除'),
          turns: [
            {
              id: 'turn-a-1',
              threadId: 't1',
              seq: 2,
              role: 'assistant',
              provider: 'claude',
              modelId: null,
              effort: null,
              status: 'completed',
              userText: null,
              attachments: [],
              durationMs: 1200,
              usage: null,
              createdAt: 1000,
              completedAt: 2200,
              items: [
                {
                  id: 'item-1',
                  turnId: 'turn-a-1',
                  seq: 1,
                  kind: 'text',
                  status: 'completed',
                  text: '### 已完成\n\n修复了 `handoff.ts` 的上下文过滤问题。',
                  meta: null,
                  updatedAt: 2200
                }
              ]
            }
          ]
        }
      ]
    ])
    const h = createHarness({ focused: false, transcripts })
    h.service.setActiveThread('t1')

    h.emit({
      type: 'turn.completed',
      threadId: 't1',
      turnId: 'turn-a-1',
      status: 'completed',
      durationMs: 1200,
      usage: null
    })

    expect(h.notifications).toHaveLength(1)
    expect(h.notifications[0]).toMatchObject({
      threadId: 't1',
      kind: 'completed',
      title: '「修复上下文清除」已处理完成',
      urgent: false
    })
    expect(h.notifications[0]?.body).toContain('修复了 handoff.ts 的上下文过滤问题')
    expect(h.service.getBadgeCount()).toBe(1)
    expect(h.badges).toEqual([1])

    // Focusing window clears active thread unread & badge
    h.setFocused(true)
    h.service.onWindowFocused()
    expect(h.stopAttentionSpy).toHaveBeenCalledTimes(1)
    expect(h.service.getBadgeCount()).toBe(0)
    expect(h.badges).toEqual([1, 0])

    // Manual stop while unfocused must NOT notify or bump badge
    h.setFocused(false)
    h.emit({
      type: 'turn.completed',
      threadId: 't1',
      turnId: 'turn-a-2',
      status: 'stopped',
      durationMs: 500,
      usage: null
    })
    expect(h.notifications).toHaveLength(1)
    expect(h.service.getBadgeCount()).toBe(0)
  })

  it('fires urgent notifications for approval and question requests when unfocused and clears badge on resolve', () => {
    const h = createHarness({ focused: false })

    h.emit({
      type: 'approval.requested',
      threadId: 't1',
      turnId: 'turn-1',
      item: {
        id: 'i1',
        turnId: 'turn-1',
        seq: 1,
        kind: 'approval',
        status: 'waiting_approval',
        text: '执行命令',
        meta: null,
        updatedAt: 100
      },
      approval: {
        requestId: 'req-a1',
        title: '执行测试命令',
        command: 'pnpm test',
        options: [{ id: 'allow', label: '允许', kind: 'allow_once' }]
      }
    })

    expect(h.urgentSpy).toHaveBeenCalledTimes(1)
    expect(h.notifications[0]).toMatchObject({
      threadId: 't1',
      kind: 'approval',
      title: '「修复上下文清除」需要你的审批',
      urgent: true
    })
    expect(h.service.getBadgeCount()).toBe(1)

    h.emit({
      type: 'question.requested',
      threadId: 't2',
      turnId: 'turn-2',
      item: {
        id: 'i2',
        turnId: 'turn-2',
        seq: 1,
        kind: 'question',
        status: 'waiting_question',
        text: '请确认范围',
        meta: null,
        updatedAt: 200
      },
      question: {
        requestId: 'req-q1',
        title: '确认实施范围',
        questions: [{ id: 'q1', prompt: '先做 MVP 还是全量实现？', multiSelect: false, options: [] }]
      }
    })

    expect(h.urgentSpy).toHaveBeenCalledTimes(2)
    expect(h.notifications[1]).toMatchObject({
      threadId: 't2',
      kind: 'question',
      title: '「wf-3b 规划」等待你的回答',
      body: '先做 MVP 还是全量实现？',
      urgent: true
    })
    expect(h.service.getBadgeCount()).toBe(2)

    h.emit({
      type: 'approval.resolved',
      threadId: 't1',
      turnId: 'turn-1',
      requestId: 'req-a1',
      item: {
        id: 'i1',
        turnId: 'turn-1',
        seq: 1,
        kind: 'approval',
        status: 'completed',
        text: '执行命令',
        meta: null,
        updatedAt: 300
      }
    })
    expect(h.service.getBadgeCount()).toBe(1)

    h.emit({
      type: 'question.resolved',
      threadId: 't2',
      turnId: 'turn-2',
      requestId: 'req-q1',
      item: {
        id: 'i2',
        turnId: 'turn-2',
        seq: 1,
        kind: 'question',
        status: 'completed',
        text: '请确认范围',
        meta: null,
        updatedAt: 400
      }
    })
    expect(h.service.getBadgeCount()).toBe(0)
  })

  it('tracks unread badge for background thread in focused window without firing OS notification and deduplicates team threads', () => {
    const h = createHarness({ focused: true, teamThreads: new Set(['t2']) })
    h.service.setActiveThread('t2')

    // Foreground window on t2, t1 completes -> badge bumps, no OS notification
    h.emit({
      type: 'turn.completed',
      threadId: 't1',
      turnId: 'turn-1',
      status: 'completed',
      durationMs: 2500,
      usage: null
    })
    expect(h.notifications).toHaveLength(0)
    expect(h.service.getBadgeCount()).toBe(1)

    // Switching active thread to t1 clears badge
    h.service.setActiveThread('t1')
    expect(h.service.getBadgeCount()).toBe(0)

    // Team-managed thread t2 fails while unfocused -> skipped so TeamOrchestratorService handles it
    h.setFocused(false)
    h.emit({
      type: 'turn.failed',
      threadId: 't2',
      turnId: 'turn-2',
      message: 'step failed',
      recoverable: true
    })
    expect(h.notifications).toHaveLength(0)
    expect(h.service.getBadgeCount()).toBe(0)

    // Normal thread failure while unfocused notifies and bumps badge; clearThread resets it
    h.emit({
      type: 'turn.failed',
      threadId: 't1',
      turnId: 'turn-3',
      message: 'NOT_FOUND (code 404)',
      recoverable: true
    })
    expect(h.notifications).toHaveLength(1)
    expect(h.notifications[0]).toMatchObject({
      threadId: 't1',
      kind: 'failed',
      title: '「修复上下文清除」执行失败',
      body: 'NOT_FOUND (code 404)'
    })
    expect(h.service.getBadgeCount()).toBe(1)

    h.service.clearThread('t1')
    expect(h.service.getBadgeCount()).toBe(0)
  })

  it('tracks active thread and external team blocking/done attention badges (AC-15)', () => {
    const h = createHarness({ focused: true })
    h.service.setActiveThread('t1')
    expect(h.service.getActiveThreadId()).toBe('t1')

    // Blocking attention persists even when switching to the thread until explicitly cleared
    h.service.setExternalAttention('t1', 'approval:r1', 'blocking')
    expect(h.service.getBadgeCount()).toBe(1)
    h.service.setActiveThread('t2')
    h.service.setActiveThread('t1')
    expect(h.service.getBadgeCount()).toBe(1)

    h.service.setExternalAttention('t1', 'approval:r1', null)
    expect(h.service.getBadgeCount()).toBe(0)

    // Done attention on background thread bumps badge and clears when viewed
    h.service.setActiveThread('t2')
    h.service.setExternalAttention('t1', 'end:run_1:completed', 'done')
    expect(h.service.getBadgeCount()).toBe(1)
    h.service.setActiveThread('t1')
    expect(h.service.getBadgeCount()).toBe(0)

    // clearThread clears external blocking badge as well
    h.service.setExternalAttention('t2', 'manual:s1:1', 'blocking')
    expect(h.service.getBadgeCount()).toBe(1)
    h.service.clearThread('t2')
    expect(h.service.getBadgeCount()).toBe(0)
  })
})
