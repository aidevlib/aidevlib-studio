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
})
