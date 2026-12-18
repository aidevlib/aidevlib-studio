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

const TASKS = ['- [ ] **T1** Core Auth', '  - 修改：`apps/server/src/auth.ts`', '  - 冒烟：AC-01']

describe('Tester access policy (AC-22, AC-23)', () => {
  const tempDirs: string[] = []
  afterEach(() => cleanupTempDirs(tempDirs))

  const runToTester = async (verifyAccess: 'read_only' | 'run_commands') => {
    const repo = makeTriadRepoFixture(tempDirs, { taskLines: TASKS })
    const harness = createMockEngine(repo.root)
    const fx = createTriadService(harness, repo)
    const run = await fx.service.startTriadAutopilot({
      projectId: 'proj_1',
      planId: fx.planId,
      executionMode: 'auto',
      policy: { ...LEGACY_TRIAD_POLICY, runPreflight: false, verifyAccess }
    })
    await settle()
    const t1Thread = fx.service.getTeamRun(run.id)!.steps.find((s) => s.id === 'step-t1')!.threadId!
    fx.diff.files = [{ path: 'apps/server/src/auth.ts', additions: 4, deletions: 0 }]
    await replyOnThread(harness, t1Thread, '[done] auth 完成')
    const gate = fx.service.getTeamRun(run.id)!.pendingApproval!
    expect(gate.kind).toBe('verify_gate')
    await fx.service.resolveTeamApproval({ runId: run.id, requestId: gate.requestId, optionId: 'start_verify' })
    await settle()
    const verify = fx.service.getTeamRun(run.id)!.steps.find((s) => s.id === 'step-verify')!
    const turn = harness.sentTurns.find((t) => t.threadId === verify.threadId)!
    return { harness, fx, runId: run.id, repo, verify, turn }
  }

  it('run_commands: executable tester, only -accept.md writable, no double-write of evidence', async () => {
    const { harness, fx, runId, repo, verify, turn } = await runToTester('run_commands')
    expect(verify.targetFiles).toEqual([repo.acceptRelPath])
    expect(turn.executionMode).toBe('default')
    expect(turn.permissionMode).toBe('auto')
    expect(turn.text).toContain('唯一允许写入的文件是')
    expect(turn.text).toContain(repo.acceptRelPath)

    fx.diff.files = [
      { path: 'apps/server/src/auth.ts', additions: 4, deletions: 0 },
      { path: repo.acceptRelPath, additions: 6, deletions: 0 }
    ]
    await replyOnThread(harness, verify.threadId!, '[ac:AC-01:passed] 接口返回 200\n[done] 通过')
    const live = fx.service.getTeamRun(runId)!
    expect(live.status).toBe('completed')
    expect(live.acceptanceOutcomes?.map((o) => o.code)).toEqual(['AC-01'])
    expect(fx.acceptWrites).toHaveLength(0)
    fx.service.dispose()
  })

  it('run_commands: tester touching business code is parked for the user', async () => {
    const { harness, fx, runId, verify } = await runToTester('run_commands')
    fx.diff.files = [
      { path: 'apps/server/src/auth.ts', additions: 4, deletions: 0 },
      { path: 'src/service/a.ts', additions: 2, deletions: 0 }
    ]
    await replyOnThread(harness, verify.threadId!, '[done] 通过')
    const live = fx.service.getTeamRun(runId)!
    const parked = live.steps.find((s) => s.id === 'step-verify')!
    expect(parked.status).toBe('awaiting_manual')
    expect(parked.scopeViolationFiles).toEqual(['src/service/a.ts'])
    expect(live.status).not.toBe('completed')
    expect(live.boardMessages.at(-1)?.content).toContain('测试端改动了验收清单以外的文件')
    fx.service.dispose()
  })

  it('tester disputing a case escalates to the lead and re-opens the verify gate after revision', async () => {
    const { harness, fx, runId, verify } = await runToTester('run_commands')
    await replyOnThread(harness, verify.threadId!, '@lead [blocked:tier_c] AC-01 期望与契约矛盾')
    let live = fx.service.getTeamRun(runId)!
    expect(live.activeBlocker?.tier).toBe('tier_c')
    expect(live.activeBlocker?.stepId).toBe('step-verify')
    const brief = harness.sentTurns.at(-1)!
    expect(brief.text).toContain('Tier C 出方案')
    expect(brief.executionMode).toBe('plan')
    await replyOnThread(harness, brief.threadId, '无结构化方案')
    live = fx.service.getTeamRun(runId)!
    await fx.service.resolveTriadBlocker({
      runId,
      blockerId: live.activeBlocker!.id,
      action: 'apply_decision',
      decisionText: '用例期望改为 201'
    })
    await replyOnThread(harness, harness.sentTurns.at(-1)!.threadId, '[done] 已修订 accept')
    live = fx.service.getTeamRun(runId)!
    expect(live.pendingApproval?.kind).toBe('verify_gate')
    expect(live.steps.find((s) => s.id === 'step-verify')!.status).toBe('awaiting_approval')
    fx.service.dispose()
  })

  it('read_only keeps the legacy plan-mode tester and evidence write-back', async () => {
    const { harness, fx, runId, verify, turn } = await runToTester('read_only')
    expect(verify.targetFiles).toEqual([])
    expect(turn.executionMode).toBe('plan')
    expect(turn.permissionMode).toBeUndefined()
    await replyOnThread(harness, verify.threadId!, '[ac:AC-01:passed] ok\n[done] 通过')
    expect(fx.service.getTeamRun(runId)!.status).toBe('completed')
    expect(fx.acceptWrites).toHaveLength(1)
    fx.service.dispose()
  })
})
