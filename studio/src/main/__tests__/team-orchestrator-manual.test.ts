import { afterEach, describe, expect, it } from 'vitest'
import {
  cleanupTempDirs,
  createMockEngine,
  createTriadService,
  makeTriadRepoFixture,
  replyOnThread,
  settle,
  LEGACY_TRIAD_POLICY
} from './helpers/team-orchestrator-harness'

const TASKS = [
  '- [ ] **T2** Shared change',
  '  - 修改：`apps/server/src/shared.ts`',
  '  - 完成标志：`pnpm run typecheck` 通过',
  '- [ ] **T3** Downstream',
  '  - 依赖：T2',
  '  - 修改：`apps/server/src/down.ts`'
]

describe('Manual handling semantics (AC-21)', () => {
  const tempDirs: string[] = []
  afterEach(() => cleanupTempDirs(tempDirs))

  it('manual_takeover parks the step; 「我已改完」 runs the gate before completing', async () => {
    const repo = makeTriadRepoFixture(tempDirs, { taskLines: TASKS })
    const harness = createMockEngine(repo.root)
    let gateExit = 1
    const fx = createTriadService(harness, repo, {
      commandRunner: () => ({ exitCode: gateExit, output: gateExit === 0 ? 'ok' : 'TS2322 error' })
    })
    const run = await fx.service.startTriadAutopilot({
      projectId: 'proj_1',
      planId: fx.planId,
      executionMode: 'auto',
      policy: { ...LEGACY_TRIAD_POLICY, runPreflight: false, requireTierBApproval: true }
    })
    await settle()
    const t2Thread = fx.service.getTeamRun(run.id)!.steps.find((s) => s.id === 'step-t2')!.threadId!
    await replyOnThread(harness, t2Thread, '@lead [blocked:tier_b] 需要改 packages/api/x.ts')
    const plan = harness.sentTurns.at(-1)!
    await replyOnThread(harness, plan.threadId, '只读方案：修改 packages/api/x.ts')

    let live = fx.service.getTeamRun(run.id)!
    expect(live.pendingApproval?.kind).toBe('tier_b_patch')
    expect(live.pendingApproval?.options.find((o) => o.id === 'manual_takeover')?.label).toBe('改为我手动处理')

    await fx.service.resolveTeamApproval({
      runId: run.id,
      requestId: live.pendingApproval!.requestId,
      optionId: 'manual_takeover'
    })
    live = fx.service.getTeamRun(run.id)!
    const t2 = live.steps.find((s) => s.id === 'step-t2')!
    expect(t2.status).toBe('awaiting_manual')
    expect(t2.takeover?.active).toBe(true)
    expect(live.activeBlocker).toBeNull()
    expect(live.pendingApproval).toBeNull()
    expect(live.steps.find((s) => s.id === 'step-t3')!.status).toBe('pending')

    // Gate fails -> stays awaiting_manual
    await fx.service.completeTeamManualStep({ runId: run.id, stepId: 'step-t2' })
    live = fx.service.getTeamRun(run.id)!
    expect(live.steps.find((s) => s.id === 'step-t2')!.status).toBe('awaiting_manual')
    expect(live.boardMessages.some((m) => m.content.includes('手动完成前本地校验未通过'))).toBe(true)
    expect(live.steps.find((s) => s.id === 'step-t3')!.status).toBe('pending')

    // Gate passes -> completed, takeover cleared, downstream dispatched
    gateExit = 0
    await fx.service.completeTeamManualStep({ runId: run.id, stepId: 'step-t2', note: '手改完成' })
    await settle()
    live = fx.service.getTeamRun(run.id)!
    const done = live.steps.find((s) => s.id === 'step-t2')!
    expect(done.status).toBe('completed')
    expect(done.takeover?.active).toBe(false)
    expect(live.steps.find((s) => s.id === 'step-t3')!.status).toBe('running')
    fx.service.dispose()
  })
})
