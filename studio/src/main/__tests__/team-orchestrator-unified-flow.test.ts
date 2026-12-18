import { afterEach, describe, expect, it } from 'vitest'
import type { TeamPlanStep, TeamRunRecord } from '../../shared/ipc-contract'
import {
  collapseImplementSteps,
  computeAttentionItems,
  parseLeadDecisionBlock,
  resolveTeamExecutionMode
} from '../services/team-orchestrator-service'
import {
  cleanupTempDirs,
  createMockEngine,
  createTriadService,
  makeTriadRepoFixture,
  replyOnThread,
  settle,
  type MockEngineHarness
} from './helpers/team-orchestrator-harness'

function step(partial: Partial<TeamPlanStep> & Pick<TeamPlanStep, 'id'>): TeamPlanStep {
  return {
    order: 1,
    title: partial.id,
    description: `do ${partial.id}`,
    roleKey: partial.id,
    roleName: partial.id,
    teamSlot: 'implementer',
    provider: 'claude',
    modelId: null,
    effort: null,
    dependsOn: [],
    targetFiles: [],
    acceptanceCriteria: '',
    enabled: true,
    status: 'pending',
    threadId: null,
    workItemStepId: null,
    summary: '',
    error: null,
    startedAt: null,
    completedAt: null,
    durationMs: null,
    changedFiles: [],
    ...partial
  }
}

const decisionBlock = (needsHumanDecision: boolean): string =>
  [
    '根因定位完成。',
    '```lead-decision',
    JSON.stringify({
      rootCause: '登录接口未校验空密码',
      needsHumanDecision,
      options: [
        { id: 'A', label: '补空值校验', summary: '在 auth.ts 登录入口补充空密码校验并返回 400', affectedFiles: ['apps/server/src/auth.ts'] },
        { id: 'B', label: '前端拦截', summary: '在设置页提交前拦截空密码', affectedFiles: ['apps/web/src/settings.tsx'] }
      ],
      recommendedOptionId: 'A',
      rationale: '服务端兜底最可靠',
      retestAcs: ['AC-01', 'ac-02']
    }),
    '```'
  ].join('\n')

describe('Unified flow helpers', () => {
  it('collapses front-end + back-end implementers into one and rewires the tester', () => {
    const steps = [
      step({ id: 'be', order: 1, capabilityTag: 'backend', targetFiles: ['server/a.ts'], verifyCommands: ['mvn -q compile'] }),
      step({ id: 'fe', order: 2, capabilityTag: 'frontend', dependsOn: ['be'], targetFiles: ['web/b.tsx'], smokeAcs: ['AC-02'] }),
      step({ id: 'qa', order: 3, teamSlot: 'tester', capabilityTag: 'testing', dependsOn: ['fe'] })
    ]
    const { steps: out, mergedGroups } = collapseImplementSteps(steps, { overrides: { workerHandle: 'impl' } })
    expect(out.map((s) => s.id)).toEqual(['be', 'qa'])
    const impl = out[0]!
    expect(impl.workerHandle).toBe('impl')
    expect(impl.capabilityTag).toBe('fullstack')
    expect(impl.dependsOn).toEqual([])
    expect(impl.targetFiles).toEqual(['server/a.ts', 'web/b.tsx'])
    expect(impl.verifyCommands).toEqual(['mvn -q compile'])
    expect(impl.smokeAcs).toEqual(['AC-02'])
    expect(out[1]!.dependsOn).toEqual(['be'])
    expect(mergedGroups[0]?.sourceOrders).toEqual([1, 2])
  })

  it('does not merge across a lead-owned step sandwiched between implementers', () => {
    const steps = [
      step({ id: 'a', order: 1 }),
      step({ id: 'lead', order: 2, owner: 'lead', teamSlot: 'coordinator', dependsOn: ['a'] }),
      step({ id: 'b', order: 3, dependsOn: ['lead'] })
    ]
    expect(collapseImplementSteps(steps).steps.map((s) => s.id)).toEqual(['a', 'lead', 'b'])
  })

  it('auto-approves unless the permission is read_only; explicit choices win', () => {
    expect(resolveTeamExecutionMode({ permissionMode: 'auto', projectDefault: 'confirm' })).toBe('auto')
    expect(resolveTeamExecutionMode({ permissionMode: 'full_access', projectDefault: 'confirm' })).toBe('auto')
    expect(resolveTeamExecutionMode({ permissionMode: 'read_only', projectDefault: 'auto' })).toBe('confirm')
    expect(resolveTeamExecutionMode({ explicit: 'confirm', permissionMode: 'full_access' })).toBe('confirm')
    expect(resolveTeamExecutionMode({ projectDefault: 'auto' })).toBe('auto')
    expect(resolveTeamExecutionMode({})).toBe('confirm')
  })

  it('notifies a confirm-mode run that is waiting for approval, but not an auto run', () => {
    const base = {
      id: 'team_1',
      title: 'Demo',
      status: 'awaiting_run',
      steps: [step({ id: 's1' })],
      pendingApproval: null,
      activeBlocker: null,
      startedAt: null,
      budgetPaused: false
    } as unknown as TeamRunRecord
    expect(computeAttentionItems({ ...base, executionMode: 'confirm' }).map((i) => i.key)).toEqual([
      'awaiting_run:team_1'
    ])
    expect(computeAttentionItems({ ...base, executionMode: 'auto' })).toEqual([])
  })

  it('parses retestAcs from the lead-decision block', () => {
    expect(parseLeadDecisionBlock(decisionBlock(false))?.retestAcs).toEqual(['AC-01', 'AC-02'])
  })
})

describe('Unified flow: one implementer → smoke → tester → lead triage → fix', () => {
  const tempDirs: string[] = []
  afterEach(() => cleanupTempDirs(tempDirs))

  const leadTriageTurn = (harness: MockEngineHarness) =>
    [...harness.sentTurns].reverse().find((t) => t.text.includes('[验收问题研判'))

  const start = async () => {
    const repo = makeTriadRepoFixture(tempDirs)
    const harness = createMockEngine(repo.root)
    const fx = createTriadService(harness, repo)
    // No explicit executionMode: permission "auto" (自动) must auto-approve the run
    const run = await fx.service.startTriadAutopilot({
      projectId: 'proj_1',
      planId: fx.planId,
      permissionMode: 'auto'
    })
    await settle()
    return { repo, harness, fx, runId: run.id }
  }

  const runToTesterReject = async () => {
    const ctx = await start()
    const { harness, fx, runId } = ctx
    let live = fx.service.getTeamRun(runId)!
    const impl = live.steps.find((s) => s.stepKind === 'implement')!
    await replyOnThread(harness, impl.threadId!, '[done] 三个任务包完成，冒烟通过')
    live = fx.service.getTeamRun(runId)!
    const verify = live.steps.find((s) => s.id === 'step-verify')!
    expect(verify.threadId).toBeTruthy()
    await replyOnThread(
      harness,
      verify.threadId!,
      ['[ac:AC-01:failed] 空密码返回 200', '[ac:AC-02:passed] 页面正常', '@impl [reject] AC-01 空密码未拦截'].join('\n')
    )
    return { ...ctx, implThreadId: impl.threadId!, verifyThreadId: verify.threadId! }
  }

  it('compiles ONE full-stack implementer + tester and auto-starts without a verify gate', async () => {
    const { harness, fx, runId } = await start()
    const live = fx.service.getTeamRun(runId)!
    expect(live.executionMode).toBe('auto')
    expect(live.steps.map((s) => s.stepKind)).toEqual(['implement', 'verify'])
    const impl = live.steps[0]!
    expect(impl.workerHandle).toBe('impl')
    expect(impl.title).toContain('3 个任务包')
    expect(impl.description).toContain('T1')
    expect(impl.description).toContain('T3')
    expect(impl.status).toBe('running')
    const implPrompt = harness.sentTurns.find((t) => t.threadId === impl.threadId)!.text
    expect(implPrompt).toContain('一体实施端')
    expect(implPrompt).toContain('自行冒烟')

    await replyOnThread(harness, impl.threadId!, '[done] 完成，冒烟通过')
    const after = fx.service.getTeamRun(runId)!
    expect(after.pendingApproval).toBeNull()
    expect(after.steps.find((s) => s.id === 'step-verify')!.status).toBe('running')
  })

  it('free-text /team: lead brief with split FE/BE steps still runs as ONE implementer + tester', async () => {
    const repo = makeTriadRepoFixture(tempDirs)
    const harness = createMockEngine(repo.root)
    const fx = createTriadService(harness, repo)
    const run = await fx.service.startTeamPlanning({
      projectId: 'proj_1',
      prompt: '实现导出功能',
      permissionMode: 'full_access'
    })
    expect(run.executionMode).toBe('auto')
    const planningPrompt = harness.sentTurns.find((t) => t.threadId === run.coordinatorThreadId)!.text
    expect(planningPrompt).toContain('steps 固定为 2 个')
    const plan = {
      title: '导出功能',
      summary: '实现 CSV 导出',
      kind: 'feature',
      priority: 'medium',
      complexity: 'M',
      sharedContextPack: 'server/export.ts, web/export.tsx',
      steps: [
        { id: 'step_1', workerHandle: 'csv-api', capabilityTag: 'backend', teamSlot: 'implementer', title: '导出接口', description: '加接口', dependsOn: [], targetFiles: ['server/export.ts'] },
        { id: 'step_2', workerHandle: 'export-ui', capabilityTag: 'frontend', teamSlot: 'implementer', title: '导出按钮', description: '加按钮', dependsOn: ['step_1'], targetFiles: ['web/export.tsx'] },
        { id: 'step_3', workerHandle: 'tester', capabilityTag: 'testing', teamSlot: 'tester', title: '验收', description: '按用例验收', dependsOn: ['step_2'], targetFiles: [], acceptanceCriteria: 'AC-01 导出成功' }
      ]
    }
    await replyOnThread(
      harness,
      run.coordinatorThreadId!,
      ['```workbench-team-plan', JSON.stringify(plan), '```'].join('\n')
    )
    const live = fx.service.getTeamRun(run.id)!
    expect(live.steps.map((s) => s.workerHandle)).toEqual(['impl', 'tester'])
    expect(live.steps[0]!.targetFiles).toEqual(['server/export.ts', 'web/export.tsx'])
    expect(live.steps[1]!.dependsOn).toEqual([live.steps[0]!.id])
    expect(live.status).toBe('running')
    expect(live.steps[0]!.status).toBe('running')
  })

  it('routes tester defects to the lead first, then straight to the implementer when no sign-off is needed', async () => {
    const { harness, fx, runId, implThreadId, verifyThreadId } = await runToTesterReject()

    let live = fx.service.getTeamRun(runId)!
    expect(live.steps.find((s) => s.id === 'step-verify')!.status).toBe('queued')
    const triage = leadTriageTurn(harness)!
    expect(triage.executionMode).toBe('plan')
    expect(triage.text).toContain('AC-01')
    // Implementer has not been woken yet — the lead triages first
    expect(harness.sentTurns.filter((t) => t.threadId === implThreadId)).toHaveLength(1)

    await replyOnThread(harness, triage.threadId, decisionBlock(false))
    live = fx.service.getTeamRun(runId)!
    const verify = live.steps.find((s) => s.id === 'step-verify')!
    expect(verify.status).toBe('pending')
    expect(verify.retestAcs).toEqual(['AC-01', 'AC-02'])
    expect(live.reviewRoundCount).toBe(1)
    const fixPrompt = [...harness.sentTurns].reverse().find((t) => t.threadId === implThreadId)!.text
    expect(fixPrompt).toContain('主控研判与修复建议')
    expect(fixPrompt).toContain('补空值校验')

    await replyOnThread(harness, implThreadId, '[done] 已补校验，冒烟通过')
    const retest = [...harness.sentTurns].reverse().find((t) => t.threadId === verifyThreadId)!.text
    expect(retest).toContain('本轮只复测')
    expect(retest).toContain('AC-01, AC-02')
  })

  it('asks the user when the lead flags a human decision, then dispatches the chosen fix', async () => {
    const { harness, fx, runId, implThreadId } = await runToTesterReject()
    await replyOnThread(harness, leadTriageTurn(harness)!.threadId, decisionBlock(true))

    let live = fx.service.getTeamRun(runId)!
    expect(live.activeBlocker?.source).toBe('verify_triage')
    expect(live.activeBlocker?.suggestedOptions?.map((o) => o.id)).toEqual(['A', 'B'])
    expect(live.steps.find((s) => s.id === 'step-verify')!.status).toBe('awaiting_manual')
    expect(fx.attention.some((a) => a.body.includes('Tier C 待拍板'))).toBe(true)
    expect(harness.sentTurns.filter((t) => t.threadId === implThreadId)).toHaveLength(1)

    await fx.service.resolveTriadBlocker({
      runId,
      blockerId: live.activeBlocker!.id,
      action: 'apply_decision',
      selectedOptionId: 'B'
    })
    await settle()
    live = fx.service.getTeamRun(runId)!
    expect(live.activeBlocker).toBeNull()
    const fixPrompt = [...harness.sentTurns].reverse().find((t) => t.threadId === implThreadId)!.text
    expect(fixPrompt).toContain('前端拦截')
    expect(live.steps.find((s) => s.stepKind === 'implement')!.status).toBe('running')
  })
})
