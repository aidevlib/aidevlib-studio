import { describe, expect, it } from 'vitest'
import type { ThreadRecord } from '@aidevlib/agent-chat-engine'
import type { TeamRunRecord } from '@shared/ipc-contract'
import {
  buildRoleSessionSummaries,
  findActiveTeamRoleContext,
  formatSubThreadDropdownLabel
} from '../team-constants'

function makeThread(
  id: string,
  overrides: Partial<Pick<ThreadRecord, 'provider' | 'modelId' | 'effort' | 'title' | 'threadKind'>> = {}
): ThreadRecord {
  return {
    id,
    projectId: 'proj-1',
    title: overrides.title ?? `Thread ${id}`,
    titleSource: 'auto',
    provider: overrides.provider ?? 'claude',
    modelId: overrides.modelId ?? 'claude-sonnet-4-6',
    effort: overrides.effort ?? 'medium',
    nativeSessionId: null,
    pinned: false,
    archived: false,
    workItemId: null,
    threadKind: overrides.threadKind ?? 'team_worker',
    createdAt: 1000,
    updatedAt: 1000
  }
}

function makeGuidedRun(overrides: Partial<TeamRunRecord> = {}): TeamRunRecord {
  return {
    id: 'run-dev-1',
    projectId: 'proj-1',
    sourceThreadId: 'src-chat',
    coordinatorThreadId: 'lead-thr',
    coordinatorProvider: 'claude',
    coordinatorModelId: 'claude-opus-4-6',
    coordinatorEffort: 'high',
    flowKind: 'guided_plan',
    guidedPlannerRole: 'implementer',
    guidedPlannerThreadId: 'impl-cold-read',
    guidedPhase: 'cold_read',
    guidedTestCases: {
      status: 'writing',
      threadId: 'tester-cases-1',
      acceptPath: null,
      testCasesMd: null,
      summary: '',
      error: null,
      decidedAt: 1000,
      completedAt: null
    },
    roleThreads: {
      lead: 'lead-thr',
      implementer: 'impl-cold-read',
      tester: 'tester-cases-1'
    },
    roleThreadHistory: {
      lead: ['lead-thr', 'lead-freeze-1'],
      implementer: ['impl-cold-read', 'impl-plan-old'],
      tester: ['tester-cases-1']
    },
    userPrompt: 'build feature',
    title: '登录改造',
    summary: '',
    kind: 'feature',
    priority: 'p1',
    status: 'planning',
    steps: [],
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
    updatedAt: 2000,
    ...overrides
  }
}

describe('team-constants', () => {
  it('includes early /dev implementer and tester roles even before steps are created', () => {
    const run = makeGuidedRun()
    const threadsById = new Map<string, ThreadRecord>([
      ['lead-thr', makeThread('lead-thr', { title: '/dev 需求整理 · 登录改造' })],
      ['lead-freeze-1', makeThread('lead-freeze-1', { title: '/dev 主控冻结 · 登录改造' })],
      [
        'impl-cold-read',
        makeThread('impl-cold-read', {
          provider: 'codex',
          modelId: 'gpt-5-codex',
          effort: 'high',
          title: '/dev 冷读 (研发实施) · 登录改造'
        })
      ],
      [
        'impl-plan-old',
        makeThread('impl-plan-old', { title: '/dev Plan (研发实施) · 登录改造' })
      ],
      [
        'tester-cases-1',
        makeThread('tester-cases-1', {
          provider: 'antigravity',
          modelId: 'gemini-3-pro',
          effort: 'medium',
          title: '/dev 验收用例 (测试角色) · 登录改造'
        })
      ]
    ])

    const summaries = buildRoleSessionSummaries(run, threadsById)
    expect(summaries.map((r) => r.roleKey)).toEqual(['lead', 'implementer', 'tester'])

    const lead = summaries[0]!
    expect(lead.primaryThreadId).toBe('lead-thr')
    expect(lead.extraThreadIds).toEqual(['lead-freeze-1'])

    const impl = summaries[1]!
    expect(impl.primaryThreadId).toBe('impl-cold-read')
    expect(impl.extraThreadIds).toEqual(['impl-plan-old'])
    expect(impl.provider).toBe('codex')
    expect(impl.modelId).toBe('gpt-5-codex')
    expect(impl.status).toBe('running')

    const tester = summaries[2]!
    expect(tester.primaryThreadId).toBe('tester-cases-1')
    expect(tester.provider).toBe('antigravity')
    expect(tester.status).toBe('running')

    // findActiveTeamRoleContext recognizes early /dev sub-threads and excludes sourceThreadId
    expect(findActiveTeamRoleContext({ [run.id]: run }, 'src-chat', threadsById)).toBeNull()
    const implCtx = findActiveTeamRoleContext({ [run.id]: run }, 'impl-cold-read', threadsById)
    expect(implCtx?.role.roleKey).toBe('implementer')
    expect(implCtx?.isExtraSubThread).toBe(false)

    const freezeCtx = findActiveTeamRoleContext({ [run.id]: run }, 'lead-freeze-1', threadsById)
    expect(freezeCtx?.role.roleKey).toBe('lead')
    expect(freezeCtx?.isExtraSubThread).toBe(true)
    expect(freezeCtx?.subThreadIndex).toBe(1)

    const testerCtx = findActiveTeamRoleContext({ [run.id]: run }, 'tester-cases-1', threadsById)
    expect(testerCtx?.role.roleKey).toBe('tester')
  })

  it('formats concise sub-thread dropdown labels from internal titles', () => {
    expect(formatSubThreadDropdownLabel('/dev 需求整理 · 登录改造', 0)).toBe('需求整理')
    expect(formatSubThreadDropdownLabel('/dev 主控冻结 · 登录改造', 0)).toBe('主控冻结')
    expect(formatSubThreadDropdownLabel('/dev 冷读 (研发实施) · 登录改造', 0)).toBe('冷读 (研发实施)')
    expect(formatSubThreadDropdownLabel('/dev 验收用例 (测试角色) · 登录改造', 0)).toBe(
      '验收用例 (测试角色)'
    )
    expect(formatSubThreadDropdownLabel('Team 规划 · 登录改造', 1)).toBe('登录改造')
    expect(formatSubThreadDropdownLabel(undefined, 2)).toBe('子对话 #3')
    expect(formatSubThreadDropdownLabel('   ', 0)).toBe('子对话 #1')
  })
})
