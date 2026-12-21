import { describe, expect, it } from 'vitest'
import type { ThreadRecord } from '@aidevlib/agent-chat-engine'
import type { TeamRunRecord } from '../ipc-contract'
import {
  collectAllTeamInternalThreadIds,
  collectRunInternalThreadIds,
  findParentSourceThreadId,
  isLegacyTeamInternalTitle,
  isTeamInternalThreadRecord,
  isTeamRunInternalThread,
  isThreadLinkedToTeamRun
} from '../team-thread-utils'

function makeThread(
  id: string,
  overrides: Partial<Pick<ThreadRecord, 'threadKind' | 'title'>> = {}
): ThreadRecord {
  return {
    id,
    projectId: 'proj-1',
    title: overrides.title ?? `Thread ${id}`,
    titleSource: 'auto',
    provider: 'claude',
    modelId: null,
    effort: null,
    nativeSessionId: null,
    pinned: false,
    archived: false,
    workItemId: null,
    threadKind: overrides.threadKind ?? 'chat',
    createdAt: 1000,
    updatedAt: 1000
  }
}

function makeRun(overrides: Partial<TeamRunRecord> = {}): TeamRunRecord {
  return {
    id: overrides.id ?? 'run-1',
    projectId: 'proj-1',
    sourceThreadId: overrides.sourceThreadId !== undefined ? overrides.sourceThreadId : 'src-1',
    coordinatorThreadId: overrides.coordinatorThreadId ?? null,
    coordinatorProvider: 'claude',
    coordinatorModelId: 'claude-sonnet-4-6',
    coordinatorEffort: 'medium',
    guidedPlannerThreadId: overrides.guidedPlannerThreadId ?? null,
    guidedTestCases: overrides.guidedTestCases ?? null,
    leadThreadByUnit: overrides.leadThreadByUnit,
    roleThreads: overrides.roleThreads,
    roleThreadHistory: overrides.roleThreadHistory,
    userPrompt: 'test',
    title: 'Demo',
    summary: '',
    kind: 'feature',
    priority: 'p1',
    status: 'running',
    steps: overrides.steps ?? [],
    boardMessages: [],
    pendingApproval: null,
    planId: null,
    workItemId: null,
    baseCommit: null,
    finalCommit: null,
    changedFiles: [],
    error: null,
    createdAt: 1000,
    startedAt: 1000,
    completedAt: null,
    updatedAt: overrides.updatedAt ?? 1000
  }
}

describe('team-thread-utils', () => {
  it('recognizes all legacy multi-role internal title prefixes', () => {
    expect(isLegacyTeamInternalTitle('Team 规划 · 登录改造')).toBe(true)
    expect(isLegacyTeamInternalTitle('Team · 研发实施 · 登录改造')).toBe(true)
    expect(isLegacyTeamInternalTitle('/dev 需求整理 · 登录改造')).toBe(true)
    expect(isLegacyTeamInternalTitle('/dev Plan (实施端) · 登录改造')).toBe(true)
    expect(isLegacyTeamInternalTitle('/dev 修订计划 (主控) · 登录改造')).toBe(true)
    expect(isLegacyTeamInternalTitle('/dev 冷读 (研发实施) · 登录改造')).toBe(true)
    expect(isLegacyTeamInternalTitle('/dev 主控冻结 · 登录改造')).toBe(true)
    expect(isLegacyTeamInternalTitle('/dev 验收用例 (测试角色) · 登录改造')).toBe(true)
    expect(isLegacyTeamInternalTitle('三角色闭环 · P1 登录改造')).toBe(true)
    expect(isLegacyTeamInternalTitle('主控处理 · 修复单测')).toBe(true)

    expect(isLegacyTeamInternalTitle('[T-001] 看板单任务执行')).toBe(false)
    expect(isLegacyTeamInternalTitle('讨论 /dev 流程怎么优化')).toBe(false)
    expect(isLegacyTeamInternalTitle('新对话')).toBe(false)
  })

  it('collects all internal role thread IDs while strictly excluding sourceThreadId', () => {
    const run = makeRun({
      sourceThreadId: 'src-chat',
      coordinatorThreadId: 'coord-1',
      guidedPlannerThreadId: 'planner-1',
      guidedTestCases: {
        status: 'writing',
        threadId: 'tester-1',
        acceptPath: null,
        testCasesMd: null,
        summary: '',
        error: null,
        decidedAt: 1000,
        completedAt: null
      },
      roleThreads: { lead: 'src-chat', implementer: 'impl-1' },
      roleThreadHistory: { lead: ['lead-hist-1', 'src-chat'], tester: ['tester-hist-1'] },
      leadThreadByUnit: { freeze: 'freeze-fork-1' },
      steps: [
        {
          id: 's1',
          order: 1,
          title: 'Impl',
          description: '',
          roleKey: 'implementer',
          roleName: '研发实施',
          teamSlot: 'implementer',
          provider: 'claude',
          modelId: null,
          effort: null,
          capabilityTag: 'fullstack',
          dependsOn: [],
          targetFiles: [],
          interfaceContract: '',
          verifyCommands: [],
          acceptanceCriteria: '',
          enabled: true,
          status: 'running',
          threadId: 'step-thr-1',
          workItemStepId: null,
          summary: '',
          error: null,
          changedFiles: [],
          startedAt: 1000,
          completedAt: null,
          durationMs: null
        }
      ]
    })

    const ids = collectRunInternalThreadIds(run)
    expect(ids.has('src-chat')).toBe(false)
    expect([...ids].sort()).toEqual([
      'coord-1',
      'freeze-fork-1',
      'impl-1',
      'lead-hist-1',
      'planner-1',
      'step-thr-1',
      'tester-1',
      'tester-hist-1'
    ])

    expect(isTeamRunInternalThread(run, 'src-chat')).toBe(false)
    expect(isTeamRunInternalThread(run, 'freeze-fork-1')).toBe(true)
    expect(isTeamRunInternalThread(run, 'planner-1')).toBe(true)
    expect(isTeamRunInternalThread(run, 'tester-1')).toBe(true)
    expect(isTeamRunInternalThread(run, 'unrelated')).toBe(false)

    expect(isThreadLinkedToTeamRun(run, 'src-chat')).toBe(true)
    expect(isThreadLinkedToTeamRun(run, 'tester-1')).toBe(true)
    expect(isThreadLinkedToTeamRun(run, 'unrelated')).toBe(false)
  })

  it('classifies team_worker, run-linked historical fork chats, and legacy task_exec titles consistently', () => {
    const run = makeRun({
      sourceThreadId: 'src-chat',
      leadThreadByUnit: { freeze: 'historical-fork-chat' }
    })
    const internalIds = collectAllTeamInternalThreadIds([run])

    // 1. First-class team_worker
    expect(isTeamInternalThreadRecord(makeThread('w1', { threadKind: 'team_worker' }))).toBe(true)

    // 2. Historical forked chat linked via run record
    expect(
      isTeamInternalThreadRecord(
        makeThread('historical-fork-chat', { threadKind: 'chat', title: '原对话标题' }),
        internalIds
      )
    ).toBe(true)

    // 3. Legacy task_exec title even when run record is missing
    expect(
      isTeamInternalThreadRecord(
        makeThread('legacy-dev', { threadKind: 'task_exec', title: '/dev 主控冻结 · Demo' })
      )
    ).toBe(true)
    expect(
      isTeamInternalThreadRecord(
        makeThread('legacy-triad', { threadKind: 'task_exec', title: '三角色闭环 · P1 Demo' })
      )
    ).toBe(true)
    expect(
      isTeamInternalThreadRecord(
        makeThread('legacy-lead', { threadKind: 'task_exec', title: '主控处理 · 阻断问题' })
      )
    ).toBe(true)

    // 4. Non-internal threads remain visible
    expect(
      isTeamInternalThreadRecord(makeThread('src-chat', { threadKind: 'chat', title: '/dev 讨论' }), internalIds)
    ).toBe(false)
    expect(
      isTeamInternalThreadRecord(
        makeThread('user-fork', { threadKind: 'chat', title: '原对话标题' }),
        internalIds
      )
    ).toBe(false)
    expect(
      isTeamInternalThreadRecord(
        makeThread('kanban-task', { threadKind: 'task_exec', title: '[T-001] 看板单任务执行' }),
        internalIds
      )
    ).toBe(false)
  })

  it('finds the most recent parent sourceThreadId for an internal sub-thread', () => {
    const olderRun = makeRun({
      id: 'run-old',
      sourceThreadId: 'src-old',
      updatedAt: 1000,
      roleThreads: { implementer: 'shared-impl' }
    })
    const newerRun = makeRun({
      id: 'run-new',
      sourceThreadId: 'src-new',
      updatedAt: 2000,
      roleThreads: { implementer: 'shared-impl' }
    })

    expect(findParentSourceThreadId([olderRun, newerRun], 'shared-impl')).toBe('src-new')
    expect(findParentSourceThreadId([olderRun, newerRun], 'src-new')).toBeNull()
    expect(findParentSourceThreadId([olderRun, newerRun], 'unknown')).toBeNull()
  })
})
