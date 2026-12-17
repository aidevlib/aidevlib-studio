import { describe, expect, it } from 'vitest'
import type { TeamRunRecord } from '@shared/ipc-contract'
import { findActiveTeamRoleContext, formatCacheHitRate } from '../team-constants'
import {
  deriveActivityFromTurnItem,
  formatCompactModelName,
  formatEffortShortLabel,
  formatElapsedShort,
  mergeThreadLiveActivity,
  resolveRoleActivity,
  settleThreadLiveActivity
} from '../role-activity'

describe('deriveActivityFromTurnItem', () => {
  it('maps active streaming items to fine-grained role poses with file/command targets', () => {
    expect(deriveActivityFromTurnItem({ kind: 'thinking', status: 'streaming', meta: null })).toEqual({
      pose: 'thinking'
    })

    expect(deriveActivityFromTurnItem({ kind: 'text', status: 'streaming', meta: null })).toEqual({
      pose: 'writing'
    })

    expect(
      deriveActivityFromTurnItem({
        kind: 'tool_call',
        status: 'running',
        meta: {
          toolName: 'edit_file',
          title: 'Edit file',
          kind: 'edit',
          filePath: 'src/components/App.tsx'
        }
      })
    ).toEqual({
      pose: 'editing',
      detail: 'App.tsx',
      filePath: 'src/components/App.tsx'
    })

    expect(
      deriveActivityFromTurnItem({
        kind: 'tool_call',
        status: 'running',
        meta: {
          toolName: 'bash',
          title: 'Run tests',
          kind: 'execute',
          command: 'pnpm test'
        }
      })
    ).toEqual({
      pose: 'running_cmd',
      detail: 'pnpm test',
      command: 'pnpm test'
    })

    expect(
      deriveActivityFromTurnItem({
        kind: 'tool_call',
        status: 'running',
        meta: {
          toolName: 'read_file',
          title: 'Read file',
          kind: 'read',
          filePath: 'src/store/team-store.ts'
        }
      })
    ).toEqual({
      pose: 'reading',
      detail: 'team-store.ts',
      filePath: 'src/store/team-store.ts'
    })

    expect(
      deriveActivityFromTurnItem({
        kind: 'approval',
        status: 'running',
        meta: null
      })
    ).toEqual({ pose: 'waiting' })
  })

  it('ignores non-active items', () => {
    expect(
      deriveActivityFromTurnItem({
        kind: 'tool_call',
        status: 'completed',
        meta: { toolName: 'edit_file', title: 'Edit', kind: 'edit', filePath: 'a.ts' }
      })
    ).toBeNull()
  })
})

describe('mergeThreadLiveActivity and settleThreadLiveActivity', () => {
  it('skips identical updates, preserves startedAt on same pose, dedupes head, and caps at 4 actions', () => {
    const a1 = mergeThreadLiveActivity(undefined, { pose: 'thinking' }, 1000)
    expect(a1).toMatchObject({
      pose: 'thinking',
      startedAt: 1000,
      updatedAt: 1000,
      recentActions: [{ pose: 'thinking', at: 1000 }]
    })

    expect(mergeThreadLiveActivity(a1!, { pose: 'thinking' }, 1500)).toBeNull()

    const a2 = mergeThreadLiveActivity(
      a1!,
      { pose: 'reading', detail: 'App.tsx', filePath: 'src/App.tsx' },
      2000
    )
    expect(a2?.startedAt).toBe(2000)
    expect(a2?.recentActions).toHaveLength(2)

    const a2SamePoseDifferentDetail = mergeThreadLiveActivity(
      a2!,
      { pose: 'reading', detail: 'main.ts', filePath: 'src/main.ts' },
      2500
    )
    expect(a2SamePoseDifferentDetail?.startedAt).toBe(2000)
    expect(a2SamePoseDifferentDetail?.recentActions).toHaveLength(3)

    const a3 = mergeThreadLiveActivity(
      a2SamePoseDifferentDetail!,
      { pose: 'editing', detail: 'a.ts', filePath: 'a.ts' },
      3000
    )
    const a4 = mergeThreadLiveActivity(
      a3!,
      { pose: 'running_cmd', detail: 'pnpm test', command: 'pnpm test' },
      4000
    )
    expect(a4?.recentActions).toHaveLength(4)
    expect(a4?.recentActions.map((x) => x.pose)).toEqual([
      'running_cmd',
      'editing',
      'reading',
      'reading'
    ])

    const settled = settleThreadLiveActivity(a4!, 'resting', 5000)
    expect(settled).toEqual({
      pose: 'resting',
      startedAt: 5000,
      updatedAt: 5000,
      recentActions: a4!.recentActions
    })
    expect(settleThreadLiveActivity(undefined, 'resting', 5000)).toBeUndefined()
  })
})

describe('resolveRoleActivity', () => {
  it('resolves waiting, running live poses with targets, planning, completed resting, idle, and failed states', () => {
    expect(
      resolveRoleActivity({
        status: 'running',
        hasAwaitingStep: true,
        liveActivity: {
          pose: 'editing',
          detail: 'App.tsx',
          filePath: 'src/App.tsx',
          startedAt: 1,
          recentActions: [],
          updatedAt: 1
        }
      })
    ).toMatchObject({ pose: 'waiting', label: '等待确认' })

    expect(
      resolveRoleActivity({
        status: 'running',
        liveActivity: {
          pose: 'editing',
          detail: 'App.tsx',
          filePath: 'src/App.tsx',
          startedAt: 1,
          recentActions: [],
          updatedAt: 1
        }
      })
    ).toMatchObject({
      pose: 'editing',
      label: '修改中',
      detail: 'App.tsx',
      filePath: 'src/App.tsx'
    })

    expect(
      resolveRoleActivity({
        status: 'running',
        isPlanning: true,
        liveActivity: null
      })
    ).toMatchObject({ pose: 'thinking', label: '规划中' })

    expect(
      resolveRoleActivity({
        status: 'completed',
        liveActivity: null
      })
    ).toMatchObject({ pose: 'resting', label: '休息中' })

    expect(
      resolveRoleActivity({
        status: 'idle',
        liveActivity: null
      })
    ).toMatchObject({ pose: 'resting', label: '待命' })

    expect(
      resolveRoleActivity({
        status: 'failed',
        liveActivity: null
      })
    ).toMatchObject({ pose: 'blocked', label: '失败' })
  })
})

describe('formatting helpers', () => {
  it('formats compact model names, effort labels, and elapsed time', () => {
    expect(formatCompactModelName(null)).toBe('默认模型')
    expect(formatCompactModelName('models/gemini-2.5-pro')).toBe('gemini-2.5-pro')
    expect(formatCompactModelName('claude-opus-4-6-20260101')).toBe('opus-4-6')
    expect(formatCompactModelName('gpt-5.4')).toBe('gpt-5.4')

    expect(formatEffortShortLabel('low')).toBe('Low')
    expect(formatEffortShortLabel('medium')).toBe('Med')
    expect(formatEffortShortLabel('high')).toBe('High')
    expect(formatEffortShortLabel('xhigh')).toBe('XHigh')
    expect(formatEffortShortLabel(null)).toBeNull()

    expect(formatElapsedShort(1000, 1000)).toBe('0s')
    expect(formatElapsedShort(1000, 46_000)).toBe('45s')
    expect(formatElapsedShort(1000, 126_000)).toBe('2m 5s')
    expect(formatElapsedShort(1000, 121_000)).toBe('2m')
  })
})

function makeMinimalRun(partial: Partial<TeamRunRecord>): TeamRunRecord {
  return {
    id: 'run-1',
    projectId: 'proj-1',
    sourceThreadId: 'th-outer',
    coordinatorThreadId: 'th-lead',
    coordinatorProvider: 'antigravity',
    coordinatorModelId: 'gemini-4-neon',
    coordinatorEffort: 'high',
    userPrompt: 'Build feature',
    title: 'Team run',
    summary: '',
    kind: 'feature',
    priority: 'p1',
    status: 'completed',
    steps: [],
    boardMessages: [],
    pendingApproval: null,
    planId: null,
    workItemId: null,
    baseCommit: null,
    finalCommit: null,
    changedFiles: [],
    error: null,
    createdAt: 100,
    startedAt: 100,
    completedAt: 200,
    updatedAt: 200,
    ...partial
  }
}

describe('findActiveTeamRoleContext', () => {
  it('excludes outer sourceThreadId and resolves lead, worker primary, and extra sub-threads', () => {
    const olderRun = makeMinimalRun({
      id: 'run-old',
      updatedAt: 100,
      coordinatorThreadId: 'th-lead-shared',
      roleThreads: { lead: 'th-lead-shared' }
    })
    const newerRun = makeMinimalRun({
      id: 'run-new',
      updatedAt: 500,
      coordinatorThreadId: 'th-lead-shared',
      roleThreads: { lead: 'th-lead-shared', implementer: 'th-impl-main' },
      roleThreadHistory: { implementer: ['th-impl-main', 'th-impl-sub1'] },
      steps: [
        {
          id: 's1',
          order: 1,
          title: 'Implement',
          description: '',
          roleKey: 'implementer',
          roleName: '实施',
          teamSlot: 'implementer',
          provider: 'claude',
          modelId: 'claude-sonnet-4-6',
          effort: 'medium',
          dependsOn: [],
          targetFiles: [],
          acceptanceCriteria: '',
          enabled: true,
          status: 'completed',
          threadId: 'th-impl-main',
          workItemStepId: null,
          summary: '',
          error: null,
          startedAt: 100,
          completedAt: 200,
          durationMs: 100,
          changedFiles: []
        }
      ]
    })

    const runsById = { [olderRun.id]: olderRun, [newerRun.id]: newerRun }

    expect(findActiveTeamRoleContext(runsById, null)).toBeNull()
    expect(findActiveTeamRoleContext(runsById, 'th-outer')).toBeNull()
    expect(findActiveTeamRoleContext(runsById, 'th-unrelated')).toBeNull()

    const leadCtx = findActiveTeamRoleContext(runsById, 'th-lead-shared')
    expect(leadCtx?.run.id).toBe('run-new')
    expect(leadCtx?.role.roleKey).toBe('lead')
    expect(leadCtx?.isExtraSubThread).toBe(false)

    const implPrimary = findActiveTeamRoleContext(runsById, 'th-impl-main')
    expect(implPrimary?.role.roleKey).toBe('implementer')
    expect(implPrimary?.isExtraSubThread).toBe(false)
    expect(implPrimary?.subThreadIndex).toBeNull()

    const implSub = findActiveTeamRoleContext(runsById, 'th-impl-sub1')
    expect(implSub?.role.roleKey).toBe('implementer')
    expect(implSub?.isExtraSubThread).toBe(true)
    expect(implSub?.subThreadIndex).toBe(1)
  })
})

describe('formatCacheHitRate', () => {
  it('computes cache hit percentage against total input (uncached + cached)', () => {
    expect(
      formatCacheHitRate({
        inputTokens: 163_000,
        outputTokens: 24_300,
        cachedInputTokens: 1_220_000,
        totalTokens: 187_300,
        turns: 3
      })
    ).toBe('88% 缓存')

    expect(
      formatCacheHitRate({
        inputTokens: 0,
        outputTokens: 1_000,
        cachedInputTokens: 50_000,
        totalTokens: 1_000,
        turns: 1
      })
    ).toBe('99% 缓存')

    expect(
      formatCacheHitRate({
        inputTokens: 10_000,
        outputTokens: 500,
        cachedInputTokens: 0,
        totalTokens: 10_500,
        turns: 1
      })
    ).toBeNull()

    expect(formatCacheHitRate(null)).toBeNull()
    expect(formatCacheHitRate(undefined)).toBeNull()
  })
})
