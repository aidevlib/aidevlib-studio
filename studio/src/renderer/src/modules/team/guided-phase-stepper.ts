import type { GuidedPhase, TeamRunRecord, TeamWfPhase } from '@shared/ipc-contract'

export type GuidedPhaseStepState = 'done' | 'active' | 'pending'

export interface GuidedPhaseStep {
  key:
    | 'requirements'
    | 'planning'
    | 'confirm'
    | 'cold_read'
    | 'freezing'
    | 'implementing'
    | 'testing'
    | 'review'
    | 'done'
  label: string
  state: GuidedPhaseStepState
}

export interface GuidedTestPolicyBadge {
  label: string
  reason: string
  tone: 'smoke_only' | 'tester'
}

const PHASE_LABELS: Record<GuidedPhaseStep['key'], string> = {
  requirements: '需求',
  planning: '计划',
  confirm: '确认',
  cold_read: '冷读',
  freezing: '冻结',
  implementing: '实施',
  testing: '测试',
  review: '评审',
  done: '完成'
}

function mapWfPhase(phase: TeamWfPhase | null | undefined): GuidedPhaseStep['key'] {
  switch (phase) {
    case 'wf_gate':
      return 'confirm'
    case 'wf_cold_read':
    case 'wf_cold_read_verdict':
      return 'cold_read'
    case 'wf_impl':
      return 'implementing'
    case 'wf_test_plan':
    case 'wf_test_verify':
      return 'testing'
    case 'wf_review':
      return 'review'
    case 'wf_plan':
    default:
      return 'planning'
  }
}

function normalizeActivePhase(run: TeamRunRecord): GuidedPhaseStep['key'] {
  if (run.status === 'completed') return 'done'
  const raw: GuidedPhase | null | undefined = run.guidedPhase
  if (raw === 'awaiting_decision') return 'freezing'
  if (
    raw === 'requirements' ||
    raw === 'planning' ||
    raw === 'cold_read' ||
    raw === 'freezing' ||
    raw === 'implementing' ||
    raw === 'testing'
  ) {
    return raw
  }
  if (run.status === 'planning' || run.status === 'awaiting_run') return 'planning'
  const verifyRunning = run.steps.some((s) => s.stepKind === 'verify' && s.status === 'running')
  if (verifyRunning) return 'testing'
  return 'implementing'
}

/**
 * Computes the applicable phase steps for a guided `/dev` or unified `/do` / `/team` run
 * according to workflow mode / flow and resolved test policy (`tester` vs `smoke_only`).
 */
export function buildGuidedPhaseSteps(run: TeamRunRecord): GuidedPhaseStep[] {
  const skipTesting = run.guidedTestPolicy === 'smoke_only'
  if (run.workflowMode) {
    const secondStep: GuidedPhaseStep['key'] = run.workflowMode === 'do' ? 'confirm' : 'cold_read'
    const sequence: Array<GuidedPhaseStep['key']> = skipTesting
      ? ['planning', secondStep, 'implementing', 'review', 'done']
      : ['planning', secondStep, 'implementing', 'testing', 'review', 'done']
    const activeKey: GuidedPhaseStep['key'] =
      run.status === 'completed' ? 'done' : mapWfPhase(run.wfCheckpoint?.phase)
    let activeIdx = sequence.indexOf(activeKey)
    if (activeIdx < 0) {
      activeIdx = activeKey === 'testing' && skipTesting ? sequence.indexOf('review') : 0
    }
    return sequence.map((key, idx) => ({
      key,
      label: PHASE_LABELS[key],
      state:
        run.status === 'completed'
          ? 'done'
          : idx < activeIdx
            ? 'done'
            : idx === activeIdx
              ? 'active'
              : 'pending'
    }))
  }

  let sequence: Array<GuidedPhaseStep['key']>

  if (run.guidedFlow === 'from_plan') {
    sequence = skipTesting
      ? ['planning', 'cold_read', 'freezing', 'implementing', 'done']
      : ['planning', 'cold_read', 'freezing', 'implementing', 'testing', 'done']
  } else if (run.guidedFlow === 'from_req') {
    sequence = skipTesting
      ? ['requirements', 'planning', 'freezing', 'implementing', 'done']
      : ['requirements', 'planning', 'freezing', 'implementing', 'testing', 'done']
  } else {
    sequence = skipTesting
      ? ['planning', 'implementing', 'done']
      : ['planning', 'implementing', 'testing', 'done']
  }

  const activeKey = normalizeActivePhase(run)
  let activeIdx = sequence.indexOf(activeKey)
  if (activeIdx < 0) {
    // e.g. smoke_only run finished smoke and entered in_review ('testing' phase mapped to done/implementing)
    activeIdx = activeKey === 'testing' && skipTesting ? sequence.length - 1 : 0
  }

  return sequence.map((key, idx) => ({
    key,
    label: PHASE_LABELS[key],
    state:
      run.status === 'completed'
        ? 'done'
        : idx < activeIdx
          ? 'done'
          : idx === activeIdx
            ? 'active'
            : 'pending'
  }))
}

export function getGuidedTestPolicyBadge(run: TeamRunRecord): GuidedTestPolicyBadge | null {
  if (run.flowKind !== 'guided_plan' || !run.guidedTestPolicy) return null
  if (run.guidedTestPolicy === 'smoke_only') {
    return {
      label: '小改动 · 仅冒烟',
      reason:
        run.leadFreeze?.resolvedTestPolicyReason ||
        run.leadFreeze?.testPolicyReason ||
        '小改动仅由实施端编译与冒烟，完成后在看板验收',
      tone: 'smoke_only'
    }
  }
  return {
    label: '测试角色验收',
    reason:
      run.leadFreeze?.resolvedTestPolicyReason ||
      run.leadFreeze?.testPolicyReason ||
      '冻结后由测试角色并行编写用例并在实施完成后独立验收',
    tone: 'tester'
  }
}

export function getGuidedPlanningPhaseLabel(run: TeamRunRecord): string {
  if (run.guidedPhase === 'requirements') {
    return '主控正在只读整理结构化需求文件…'
  }
  if (run.guidedPhase === 'cold_read') {
    return '实施端正在干净上下文中只读冷读计划并输出反馈…'
  }
  if (run.guidedPhase === 'freezing') {
    return '主控正在处理反馈、优化并冻结标准实施计划…'
  }
  if (run.guidedPhase === 'awaiting_decision') {
    return '主控已整理待拍板方案，等待你的选择后输出冻结版…'
  }
  return `${run.guidedPlannerRole === 'implementer' ? '实施角色' : '主控角色'}正在依据需求执行原生 Plan 规划…`
}
