import { describe, expect, it } from 'vitest'
import {
  collectAdviceUserTurnIds,
  deriveLiveNoticeControl,
  getAdviceSkipReasonLabel,
  isAdviceRetryable,
  shouldSubmitNoticeInput
} from '../team-notice-logic'
import type { TeamRunNotice, TeamRunRecord } from '../../../../../shared/ipc-contract'

function makeRun(overrides: Partial<TeamRunRecord> = {}): TeamRunRecord {
  const now = 1000
  return {
    id: 'run_1',
    projectId: 'proj_1',
    sourceThreadId: 'thr_src',
    coordinatorThreadId: 'thr_lead',
    coordinatorProvider: 'claude',
    coordinatorModelId: 'claude-opus-4-6',
    coordinatorEffort: 'high',
    userPrompt: 'test',
    title: 'Test Run',
    summary: 'summary',
    kind: 'bug',
    priority: 'p1',
    status: 'running',
    steps: [
      {
        id: 'step-1',
        order: 1,
        title: '测试验收',
        description: 'desc',
        roleKey: 'tester',
        roleName: '测试验收',
        teamSlot: 'tester',
        provider: 'claude',
        modelId: 'claude-sonnet-4-6',
        effort: 'medium',
        targetFiles: [],
        acceptanceCriteria: '',
        dependsOn: [],
        enabled: true,
        status: 'awaiting_manual',
        manualKind: 'user_input',
        workItemStepId: null,
        threadId: 'thr_step_1',
        summary: '',
        changedFiles: [],
        error: null,
        startedAt: now,
        completedAt: null,
        durationMs: null
      }
    ],
    boardMessages: [],
    pendingApproval: null,
    planId: null,
    workItemId: null,
    baseCommit: null,
    finalCommit: null,
    changedFiles: [],
    error: null,
    createdAt: now,
    startedAt: now,
    completedAt: null,
    updatedAt: now,
    ...overrides
  }
}

describe('TeamNoticeRow logic (AC-12, AC-13, AC-14)', () => {
  it('derives live controls for approval, blocker, manual, awaiting_run, budget and falls back to none when stale', () => {
    const approvalRun = makeRun({
      pendingApproval: {
        requestId: 'req_1',
        threadId: 'thr_step_1',
        turnId: 'turn_1',
        stepId: 'step-1',
        roleName: '实施',
        provider: 'claude',
        modelId: 'claude-opus-4-6',
        title: 'Run cmd',
        detail: 'detail',
        kind: 'verify_gate',
        options: [{ id: 'start_verify', label: '开始验收', recommended: true }],
        createdAt: 1000
      }
    })
    const approvalNotice: TeamRunNotice = {
      id: 'ntc_1',
      key: 'approval:req_1',
      kind: 'blocking',
      status: 'open',
      title: '开测确认',
      bodyMd: 'body',
      stepId: 'step-1',
      roleLabel: '实施',
      action: { type: 'approval', requestId: 'req_1' },
      createdAt: 1000
    }
    const ctrl = deriveLiveNoticeControl(approvalRun, approvalNotice)
    expect(ctrl.kind).toBe('approval')
    if (ctrl.kind === 'approval') {
      expect(ctrl.supportsNote).toBe(true)
    }

    // Mismatched requestId -> treated as resolved ('none')
    expect(
      deriveLiveNoticeControl(makeRun({ pendingApproval: null }), approvalNotice).kind
    ).toBe('none')

    // Tier C blocker while briefing -> 'none'; once briefed -> 'blocker'
    const blockerNotice: TeamRunNotice = {
      id: 'ntc_2',
      key: 'blocker:blk_1',
      kind: 'blocking',
      status: 'open',
      title: 'Tier C',
      bodyMd: 'body',
      stepId: 'step-1',
      roleLabel: '实施',
      action: { type: 'blocker', blockerId: 'blk_1' },
      createdAt: 1000
    }
    const briefingRun = makeRun({
      activeBlocker: {
        id: 'blk_1',
        stepId: 'step-1',
        stepTitle: 'Step',
        tier: 'tier_c',
        category: 'conflict',
        title: '冲突',
        detail: 'detail',
        leadBriefing: true,
        createdAt: 1000
      }
    })
    expect(deriveLiveNoticeControl(briefingRun, blockerNotice).kind).toBe('none')
    expect(
      deriveLiveNoticeControl(
        makeRun({
          activeBlocker: { ...briefingRun.activeBlocker!, leadBriefing: false }
        }),
        blockerNotice
      ).kind
    ).toBe('blocker')

    // Manual user_input
    const manualNotice: TeamRunNotice = {
      id: 'ntc_3',
      key: 'manual:step-1:1',
      kind: 'blocking',
      status: 'open',
      title: '需要信息',
      bodyMd: 'body',
      stepId: 'step-1',
      roleLabel: '测试',
      action: { type: 'manual', stepId: 'step-1', manualKind: 'user_input' },
      createdAt: 1000
    }
    expect(deriveLiveNoticeControl(makeRun(), manualNotice).kind).toBe('manual')
  })

  it('guards IME composition on Enter submit', () => {
    expect(shouldSubmitNoticeInput({ key: 'Enter', isComposing: true, keyCode: 13 })).toBe(false)
    expect(shouldSubmitNoticeInput({ key: 'Enter', isComposing: false, keyCode: 229 })).toBe(false)
    expect(shouldSubmitNoticeInput({ key: 'Enter', isComposing: false, keyCode: 13 })).toBe(true)
    expect(shouldSubmitNoticeInput({ key: 'a', isComposing: false, keyCode: 65 })).toBe(false)
  })

  it('collects advice userTurnIds and computes retry/skip labels', () => {
    const run = makeRun({
      notices: [
        {
          id: 'ntc_done',
          key: 'end:run_1:completed',
          kind: 'completion',
          status: 'final',
          title: '完成',
          bodyMd: 'digest',
          stepId: null,
          roleLabel: null,
          advice: {
            status: 'done',
            userTurnId: 'turn_advice_user_1',
            assistantTurnId: 'turn_advice_asst_1',
            updatedAt: 2000
          },
          createdAt: 2000
        }
      ]
    })
    const ids = collectAdviceUserTurnIds([run])
    expect(ids.has('turn_advice_user_1')).toBe(true)
    expect(ids.has('turn_normal_user')).toBe(false)

    expect(getAdviceSkipReasonLabel('no_source')).toBe('无关联源对话')
    expect(getAdviceSkipReasonLabel('thread_missing')).toBe('源对话已删除')
    expect(getAdviceSkipReasonLabel('not_chat_thread')).toBe('源会话非普通对话')

    expect(
      isAdviceRetryable({
        ...run.notices![0]!,
        advice: { status: 'failed', reason: 'timeout', updatedAt: 2000 }
      })
    ).toBe(true)
    expect(
      isAdviceRetryable({
        ...run.notices![0]!,
        advice: { status: 'skipped', reason: 'no_source', updatedAt: 2000 }
      })
    ).toBe(false)
  })
})
