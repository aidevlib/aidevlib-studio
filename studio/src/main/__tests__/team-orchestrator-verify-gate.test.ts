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

const SINGLE_TASK = ['- [ ] **T1** Core Auth', '  - 修改：`apps/server/src/auth.ts`', '  - 冒烟：AC-01']

describe('Verify gate before tester (AC-05 – AC-08)', () => {
  const tempDirs: string[] = []
  afterEach(() => cleanupTempDirs(tempDirs))

  const runToGate = async (policy: Record<string, unknown> = {}) => {
    const repo = makeTriadRepoFixture(tempDirs, { taskLines: SINGLE_TASK })
    const harness = createMockEngine(repo.root)
    const fx = createTriadService(harness, repo)
    fx.diff.files = [{ path: 'apps/server/src/auth.ts', additions: 10, deletions: 2 }]
    const run = await fx.service.startTriadAutopilot({
      projectId: 'proj_1',
      planId: fx.planId,
      executionMode: 'auto',
      policy: { ...LEGACY_TRIAD_POLICY, runPreflight: false, ...policy }
    })
    await settle()
    const t1 = fx.service.getTeamRun(run.id)!.steps.find((s) => s.id === 'step-t1')!
    await replyOnThread(harness, t1.threadId!, '[done] auth 完成')
    return { harness, fx, runId: run.id }
  }

  it('raises verify_gate without waking the tester (AC-05)', async () => {
    const { harness, fx, runId } = await runToGate()
    const live = fx.service.getTeamRun(runId)!
    const verify = live.steps.find((s) => s.id === 'step-verify')!
    expect(verify.status).toBe('awaiting_approval')
    expect(verify.verifyGate).toBe('pending')
    expect(verify.threadId).toBeNull()
    expect(live.pendingApproval?.kind).toBe('verify_gate')
    expect(live.pendingApproval?.verifyGate?.changedFiles).toHaveLength(1)
    expect(live.pendingApproval?.options.map((o) => o.id)).toEqual([
      'start_verify',
      'manual_fix',
      'finish_unverified'
    ])
    expect(harness.sentTurns.every((t) => !t.text.includes('只读验收'))).toBe(true)
    fx.service.dispose()
  })

  it('start_verify launches the read-only tester without engine.resolveApproval (AC-06)', async () => {
    const { harness, fx, runId } = await runToGate()
    const requestId = fx.service.getTeamRun(runId)!.pendingApproval!.requestId
    expect(await fx.service.resolveTeamApproval({ runId, requestId, optionId: 'start_verify' })).toBe(true)
    await settle()
    const live = fx.service.getTeamRun(runId)!
    const verify = live.steps.find((s) => s.id === 'step-verify')!
    expect(verify.status).toBe('running')
    expect(verify.forceAiVerify).toBe(true)
    const verifyTurn = harness.sentTurns.find((t) => t.threadId === verify.threadId)!
    expect(verifyTurn.executionMode).toBe('plan')
    expect(harness.resolvedApprovals).toHaveLength(0)

    await replyOnThread(harness, verify.threadId!, '[ac:AC-01:passed] ok\n[done] 验收通过')
    const done = fx.service.getTeamRun(runId)!
    expect(done.status).toBe('completed')
    expect(done.verifyOutcome).toBe('verified')
    expect(fx.acceptWrites).toHaveLength(1)
    fx.service.dispose()
  })

  it('manual_fix defers, and finishing the manual step re-opens a fresh gate (AC-07)', async () => {
    const { fx, runId } = await runToGate()
    const first = fx.service.getTeamRun(runId)!.pendingApproval!
    await fx.service.resolveTeamApproval({ runId, requestId: first.requestId, optionId: 'manual_fix' })
    let live = fx.service.getTeamRun(runId)!
    const verify = live.steps.find((s) => s.id === 'step-verify')!
    expect(verify.status).toBe('awaiting_manual')
    expect(verify.verifyGate).toBe('deferred')
    expect(live.status).not.toBe('completed')

    fx.diff.files = [
      { path: 'apps/server/src/auth.ts', additions: 12, deletions: 2 },
      { path: 'apps/server/src/extra.ts', additions: 3, deletions: 0 }
    ]
    await fx.service.completeTeamManualStep({ runId, stepId: 'step-verify' })
    await settle()
    live = fx.service.getTeamRun(runId)!
    expect(live.steps.find((s) => s.id === 'step-verify')!.status).toBe('awaiting_approval')
    expect(live.pendingApproval?.kind).toBe('verify_gate')
    expect(live.pendingApproval?.verifyGate?.changedFiles).toHaveLength(2)
    fx.service.dispose()
  })

  it('finish_unverified completes honestly without writing acceptance evidence (AC-08)', async () => {
    const { fx, runId } = await runToGate()
    const requestId = fx.service.getTeamRun(runId)!.pendingApproval!.requestId
    await fx.service.resolveTeamApproval({ runId, requestId, optionId: 'finish_unverified' })
    await settle()
    const live = fx.service.getTeamRun(runId)!
    expect(live.status).toBe('completed')
    expect(live.verifyOutcome).toBe('unverified')
    expect(fx.acceptWrites).toHaveLength(0)
    expect(live.boardMessages.at(-1)?.content).toContain('未经测试端验收')
    fx.service.dispose()
  })

  it('confirmBeforeVerify:false keeps launching the tester directly', async () => {
    const { harness, fx, runId } = await runToGate({ confirmBeforeVerify: false })
    const verify = fx.service.getTeamRun(runId)!.steps.find((s) => s.id === 'step-verify')!
    expect(verify.status).toBe('running')
    expect(harness.sentTurns.some((t) => t.threadId === verify.threadId)).toBe(true)
    fx.service.dispose()
  })
})
