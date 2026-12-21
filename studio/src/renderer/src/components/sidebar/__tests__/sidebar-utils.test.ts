import { describe, expect, it } from 'vitest'
import type { ModelOption, PrototypeRecord, ThreadRecord } from '@aidevlib/agent-chat-engine'
import {
  buildProjectSidebarEntries,
  formatRememberedModelLabel,
  formatRelativeThreadTime,
  groupThreadsByTime,
  partitionSidebarThreads
} from '../sidebar-utils'

function makeThread(
  id: string,
  updatedAt: number,
  overrides: Partial<Pick<ThreadRecord, 'projectId' | 'pinned' | 'threadKind' | 'title'>> = {}
): ThreadRecord {
  return {
    id,
    projectId: overrides.projectId !== undefined ? overrides.projectId : 'proj-1',
    title: overrides.title ?? `Thread ${id}`,
    titleSource: 'user',
    provider: 'claude',
    modelId: null,
    effort: null,
    nativeSessionId: null,
    pinned: overrides.pinned ?? false,
    archived: false,
    workItemId: null,
    threadKind: overrides.threadKind ?? 'chat',
    createdAt: updatedAt,
    updatedAt
  }
}

describe('sidebar-utils', () => {
  const now = new Date(2026, 11, 5, 14, 30, 0).getTime() // 2026-12-05 14:30 local

  it('groups threads by local midnight boundaries and omits empty buckets', () => {
    const todayLate = new Date(2026, 11, 5, 14, 0, 0).getTime()
    const todayEarly = new Date(2026, 11, 5, 0, 5, 0).getTime()
    const yesterdayLate = new Date(2026, 11, 4, 23, 55, 0).getTime()
    const threeDaysAgo = new Date(2026, 11, 2, 10, 0, 0).getTime()
    const sixDaysAgo = new Date(2026, 10, 29, 9, 0, 0).getTime()
    const sevenDaysAgo = new Date(2026, 10, 28, 22, 0, 0).getTime()

    const groups = groupThreadsByTime(
      [
        makeThread('older', sevenDaysAgo),
        makeThread('today-early', todayEarly),
        makeThread('week-6d', sixDaysAgo),
        makeThread('today-late', todayLate),
        makeThread('yesterday', yesterdayLate),
        makeThread('week-3d', threeDaysAgo)
      ],
      now
    )

    expect(groups.map((g) => [g.key, g.label])).toEqual([
      ['today', '今天'],
      ['yesterday', '昨天'],
      ['week', '最近 7 天'],
      ['older', '更早']
    ])

    // Sorted descending within each bucket
    expect(groups[0]?.threads.map((t) => t.id)).toEqual(['today-late', 'today-early'])
    expect(groups[1]?.threads.map((t) => t.id)).toEqual(['yesterday'])
    expect(groups[2]?.threads.map((t) => t.id)).toEqual(['week-3d', 'week-6d'])
    expect(groups[3]?.threads.map((t) => t.id)).toEqual(['older'])
  })

  it('omits empty time buckets cleanly', () => {
    const todayOnly = [makeThread('t1', new Date(2026, 11, 5, 9, 15, 0).getTime())]
    const groups = groupThreadsByTime(todayOnly, now)
    expect(groups).toHaveLength(1)
    expect(groups[0]?.key).toBe('today')
  })

  it('formats relative thread timestamps consistently with bucket boundaries', () => {
    expect(formatRelativeThreadTime(new Date(2026, 11, 5, 9, 5, 0).getTime(), now)).toBe('09:05')
    expect(formatRelativeThreadTime(new Date(2026, 11, 4, 23, 59, 0).getTime(), now)).toBe('昨天')
    expect(formatRelativeThreadTime(new Date(2026, 11, 2, 12, 0, 0).getTime(), now)).toBe('3 天前')
    expect(formatRelativeThreadTime(new Date(2026, 10, 29, 12, 0, 0).getTime(), now)).toBe('6 天前')
    expect(formatRelativeThreadTime(new Date(2026, 10, 28, 12, 0, 0).getTime(), now)).toBe('11/28')
  })

  it('strictly separates project chats and general chats with zero duplication', () => {
    const today = new Date(2026, 11, 5, 11, 0, 0).getTime()
    const yesterday = new Date(2026, 11, 4, 18, 0, 0).getTime()

    const threads: ThreadRecord[] = [
      makeThread('proj-pinned', yesterday, { projectId: 'proj-a', pinned: true }),
      makeThread('proj-recent', today, { projectId: 'proj-a', pinned: false }),
      makeThread('proj-b-1', today, { projectId: 'proj-b', pinned: false }),
      makeThread('gen-pinned', yesterday, { projectId: null, pinned: true }),
      makeThread('gen-today', today, { projectId: null, pinned: false }),
      makeThread('gen-yesterday', yesterday, { projectId: null, pinned: false })
    ]

    const result = partitionSidebarThreads(threads, now)

    // Project threads live exclusively inside their parent project, pinned first
    expect(result.threadsByProject.get('proj-a')?.map((t) => t.id)).toEqual([
      'proj-pinned',
      'proj-recent'
    ])
    expect(result.threadsByProject.get('proj-b')?.map((t) => t.id)).toEqual(['proj-b-1'])

    // General threads live exclusively in pinnedGeneralThreads / generalTimeGroups
    expect(result.pinnedGeneralThreads.map((t) => t.id)).toEqual(['gen-pinned'])
    expect(result.generalTimeGroups.map((g) => [g.key, g.threads.map((t) => t.id)])).toEqual([
      ['today', ['gen-today']],
      ['yesterday', ['gen-yesterday']]
    ])

    // Every thread appears in exactly one bucket
    const renderedIds = [
      ...(result.threadsByProject.get('proj-a') ?? []),
      ...(result.threadsByProject.get('proj-b') ?? []),
      ...result.pinnedGeneralThreads,
      ...result.generalTimeGroups.flatMap((g) => g.threads)
    ].map((t) => t.id)
    expect(new Set(renderedIds).size).toBe(threads.length)
    expect(renderedIds).toHaveLength(threads.length)
  })

  it('omits pinned and time-grouped sections when there are no general chats', () => {
    const today = new Date(2026, 11, 5, 11, 0, 0).getTime()
    const result = partitionSidebarThreads(
      [
        makeThread('p1', today, { projectId: 'proj-a', pinned: true }),
        makeThread('p2', today, { projectId: 'proj-a', pinned: false })
      ],
      now
    )

    expect(result.threadsByProject.get('proj-a')?.map((t) => t.id)).toEqual(['p1', 'p2'])
    expect(result.pinnedGeneralThreads).toEqual([])
    expect(result.generalTimeGroups).toEqual([])
  })

  it('hides internal prototype sub-session threads from the sidebar and lists 1:1 Prototype records cleanly', () => {
    const t1 = new Date(2026, 11, 5, 10, 0, 0).getTime()
    const t2 = new Date(2026, 11, 5, 11, 0, 0).getTime()
    const t3 = new Date(2026, 11, 5, 12, 0, 0).getTime()

    const threads: ThreadRecord[] = [
      makeThread('chat-pinned', t1, { projectId: 'proj-a', pinned: true }),
      makeThread('chat-normal', t2, { projectId: 'proj-a', pinned: false }),
      makeThread('proto-sub-1', t3, { projectId: 'proj-a', threadKind: 'prototype' }),
      makeThread('proto-sub-2', t3 + 1000, { projectId: 'proj-a', threadKind: 'prototype' })
    ]

    const partitioned = partitionSidebarThreads(threads, now)
    const projThreads = partitioned.threadsByProject.get('proj-a') ?? []
    expect(projThreads.map((t) => t.id)).toEqual(['chat-pinned', 'chat-normal'])

    const prototypes: PrototypeRecord[] = [
      {
        id: 'proto-1',
        projectId: 'proj-a',
        workItemId: null,
        title: 'PC 原型 2',
        specJson: '{}',
        activeRevId: null,
        threadId: 'proto-sub-1',
        convertedCommit: null,
        linkedFilesJson: '[]',
        createdAt: t3,
        updatedAt: t3 + 5000
      }
    ]
    const entries = buildProjectSidebarEntries(prototypes, projThreads)
    expect(entries.map((e) => (e.kind === 'prototype' ? `proto:${e.prototype.id}` : `chat:${e.thread.id}`))).toEqual([
      'chat:chat-pinned',
      'proto:proto-1',
      'chat:chat-normal'
    ])
  })

  it('formats remembered model labels with friendly display names and safe fallbacks', () => {
    const models: ModelOption[] = [
      {
        id: 'gemini-4-hydrogen',
        label: 'Gemini 4 Hydrogen',
        provider: 'antigravity',
        efforts: []
      }
    ]

    expect(formatRememberedModelLabel('Antigravity', null, models)).toBe('Antigravity')
    expect(formatRememberedModelLabel('Antigravity', 'gemini-4-hydrogen', models)).toBe(
      'Antigravity · Gemini 4 Hydrogen'
    )
    expect(formatRememberedModelLabel('Antigravity', 'unknown-model', models)).toBe(
      'Antigravity · unknown-model'
    )
    expect(formatRememberedModelLabel('Antigravity', 'gemini-4-hydrogen')).toBe(
      'Antigravity · gemini-4-hydrogen'
    )
  })

  it('hides team_worker, all /dev and legacy prefixes, and run-linked historical fork chats while keeping normal forks and kanban tasks', () => {
    const t = new Date(2026, 11, 5, 12, 0, 0).getTime()
    const threads: ThreadRecord[] = [
      makeThread('src-chat', t, { projectId: 'proj-a', title: '需求讨论' }),
      makeThread('user-fork', t + 1, { projectId: 'proj-a', title: '需求讨论' }),
      makeThread('kanban-task', t + 2, {
        projectId: 'proj-a',
        threadKind: 'task_exec',
        title: '[T-001] 看板单任务执行'
      }),
      makeThread('worker-new', t + 3, {
        projectId: 'proj-a',
        threadKind: 'team_worker',
        title: '任意标题'
      }),
      makeThread('legacy-dev-req', t + 4, {
        projectId: 'proj-a',
        threadKind: 'task_exec',
        title: '/dev 需求整理 · 登录'
      }),
      makeThread('legacy-dev-plan', t + 5, {
        projectId: 'proj-a',
        threadKind: 'task_exec',
        title: '/dev Plan (实施端) · 登录'
      }),
      makeThread('legacy-dev-cold', t + 6, {
        projectId: 'proj-a',
        threadKind: 'task_exec',
        title: '/dev 冷读 (研发实施) · 登录'
      }),
      makeThread('legacy-dev-freeze', t + 7, {
        projectId: 'proj-a',
        threadKind: 'task_exec',
        title: '/dev 主控冻结 · 登录'
      }),
      makeThread('legacy-dev-test', t + 8, {
        projectId: 'proj-a',
        threadKind: 'task_exec',
        title: '/dev 验收用例 (测试角色) · 登录'
      }),
      makeThread('legacy-triad', t + 9, {
        projectId: 'proj-a',
        threadKind: 'task_exec',
        title: '三角色闭环 · P1 登录'
      }),
      makeThread('legacy-lead', t + 10, {
        projectId: 'proj-a',
        threadKind: 'task_exec',
        title: '主控处理 · 修复报错'
      }),
      makeThread('hist-fork-freeze', t + 11, {
        projectId: 'proj-a',
        threadKind: 'chat',
        title: '需求讨论'
      })
    ]

    const internalIds = new Set(['hist-fork-freeze'])
    const partitioned = partitionSidebarThreads(threads, now, internalIds)
    const projThreads = partitioned.threadsByProject.get('proj-a') ?? []
    expect(projThreads.map((x) => x.id).sort()).toEqual(['kanban-task', 'src-chat', 'user-fork'])

    const entries = buildProjectSidebarEntries([], threads, internalIds)
    expect(
      entries
        .filter((e) => e.kind === 'thread')
        .map((e) => e.thread.id)
        .sort()
    ).toEqual(['kanban-task', 'src-chat', 'user-fork'])
  })
})
