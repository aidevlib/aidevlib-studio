import { describe, expect, it } from 'vitest'
import type { TeamRunRecord } from '@shared/ipc-contract'
import {
  buildGuidedPhaseSteps,
  getGuidedPlanningPhaseLabel,
  getGuidedTestPolicyBadge
} from '../guided-phase-stepper'

function makeGuidedRun(patch: Partial<TeamRunRecord>): TeamRunRecord {
  return {
    id: 'run_1',
    projectId: 'proj_1',
    sourceThreadId: null,
    coordinatorThreadId: null,
    coordinatorProvider: 'claude',
    coordinatorModelId: 'opus',
    coordinatorEffort: 'high',
    executionMode: 'auto',
    flowKind: 'guided_plan',
    userPrompt: 'test',
    title: '测试任务',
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
    createdAt: 100,
    startedAt: 100,
    completedAt: null,
    updatedAt: 100,
    ...patch
  }
}

describe('T11 guided-phase-stepper & test policy badge (AC-23)', () => {
  it('renders Flow A applicable phases (skips requirements; includes cold_read) and marks active/done states', () => {
    const run = makeGuidedRun({
      guidedFlow: 'from_plan',
      guidedPhase: 'freezing',
      guidedTestPolicy: 'tester'
    })
    const steps = buildGuidedPhaseSteps(run)
    expect(steps.map((s) => `${s.key}:${s.state}`)).toEqual([
      'planning:done',
      'cold_read:done',
      'freezing:active',
      'implementing:pending',
      'testing:pending',
      'done:pending'
    ])
  })

  it('renders Flow B applicable phases (includes requirements; skips cold_read) and hides testing for smoke_only', () => {
    const run = makeGuidedRun({
      guidedFlow: 'from_req',
      guidedPhase: 'implementing',
      guidedTestPolicy: 'smoke_only',
      status: 'running'
    })
    const steps = buildGuidedPhaseSteps(run)
    expect(steps.map((s) => `${s.key}:${s.state}`)).toEqual([
      'requirements:done',
      'planning:done',
      'freezing:done',
      'implementing:active',
      'done:pending'
    ])
  })

  it('marks all phases done when run status is completed', () => {
    const run = makeGuidedRun({
      guidedFlow: 'from_plan',
      guidedPhase: 'testing',
      guidedTestPolicy: 'tester',
      status: 'completed'
    })
    const steps = buildGuidedPhaseSteps(run)
    expect(steps.every((s) => s.state === 'done')).toBe(true)
  })

  it('returns test policy badge with resolved reason for smoke_only and tester', () => {
    const smokeRun = makeGuidedRun({
      guidedTestPolicy: 'smoke_only',
      leadFreeze: {
        verdict: 'freeze',
        summary: 'ok',
        answers: [],
        changes: [],
        resolvedTestPolicyReason: '单文件文案微调，满足小改动硬性门槛'
      }
    })
    expect(getGuidedTestPolicyBadge(smokeRun)).toEqual({
      label: '小改动 · 仅冒烟',
      reason: '单文件文案微调，满足小改动硬性门槛',
      tone: 'smoke_only'
    })

    const testerRun = makeGuidedRun({
      guidedTestPolicy: 'tester',
      leadFreeze: {
        verdict: 'freeze',
        summary: 'ok',
        answers: [],
        changes: [],
        resolvedTestPolicyReason: '包含 P0 任务，安排测试角色验收'
      }
    })
    expect(getGuidedTestPolicyBadge(testerRun)).toEqual({
      label: '测试角色验收',
      reason: '包含 P0 任务，安排测试角色验收',
      tone: 'tester'
    })

    expect(getGuidedPlanningPhaseLabel(makeGuidedRun({ guidedPhase: 'cold_read' }))).toContain('冷读')
    expect(getGuidedPlanningPhaseLabel(makeGuidedRun({ guidedPhase: 'requirements' }))).toContain('需求文件')
  })

  it('derives /team and /do phase steps solely from wfCheckpoint.phase (ignoring guidedPhase)', () => {
    const teamCases: Array<{ phase: 'wf_plan' | 'wf_cold_read' | 'wf_cold_read_verdict' | 'wf_impl' | 'wf_test_plan' | 'wf_test_verify' | 'wf_review' | undefined; active: string }> = [
      { phase: undefined, active: 'planning' },
      { phase: 'wf_plan', active: 'planning' },
      { phase: 'wf_cold_read', active: 'cold_read' },
      { phase: 'wf_cold_read_verdict', active: 'cold_read' },
      { phase: 'wf_impl', active: 'implementing' },
      { phase: 'wf_test_plan', active: 'testing' },
      { phase: 'wf_test_verify', active: 'testing' },
      { phase: 'wf_review', active: 'review' }
    ]
    for (const tc of teamCases) {
      const steps = buildGuidedPhaseSteps(
        makeGuidedRun({
          workflowMode: 'team',
          guidedPhase: 'planning',
          guidedTestPolicy: 'tester',
          status: 'running',
          wfCheckpoint: tc.phase ? { phase: tc.phase } : null
        })
      )
      expect(steps.map((s) => s.label)).toEqual(['计划', '冷读', '实施', '测试', '评审', '完成'])
      expect(steps.find((s) => s.state === 'active')?.key).toBe(tc.active)
    }

    const doGate = buildGuidedPhaseSteps(
      makeGuidedRun({
        workflowMode: 'do',
        guidedPhase: 'planning',
        guidedTestPolicy: 'smoke_only',
        status: 'awaiting_approval',
        wfCheckpoint: { phase: 'wf_gate' }
      })
    )
    expect(doGate.map((s) => `${s.key}:${s.label}:${s.state}`)).toEqual([
      'planning:计划:done',
      'confirm:确认:active',
      'implementing:实施:pending',
      'review:评审:pending',
      'done:完成:pending'
    ])

    const stopped = buildGuidedPhaseSteps(
      makeGuidedRun({
        workflowMode: 'team',
        guidedPhase: 'planning',
        guidedTestPolicy: 'smoke_only',
        status: 'cancelled',
        wfCheckpoint: { phase: 'wf_impl' }
      })
    )
    expect(stopped.find((s) => s.state === 'active')?.key).toBe('implementing')
  })
})
