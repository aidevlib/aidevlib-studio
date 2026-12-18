import { afterEach, describe, expect, it } from 'vitest'
import {
  cleanupTempDirs,
  createMockEngine,
  createTriadService,
  lastTurnOn,
  makeTriadRepoFixture,
  replyOnThread,
  settle,
  LEGACY_TRIAD_POLICY
} from './helpers/team-orchestrator-harness'

describe('Attention notifications (AC-26)', () => {
  const tempDirs: string[] = []
  afterEach(() => cleanupTempDirs(tempDirs))

  it('notifies each needs-human situation exactly once', async () => {
    const repo = makeTriadRepoFixture(tempDirs, {
      taskLines: ['- [ ] **T1** Core', '  - 修改：`apps/server/src/core.ts`']
    })
    const harness = createMockEngine(repo.root)
    const fx = createTriadService(harness, repo)
    const run = await fx.service.startTriadAutopilot({
      projectId: 'proj_1',
      planId: fx.planId,
      executionMode: 'auto',
      policy: { ...LEGACY_TRIAD_POLICY, runPreflight: false }
    })
    await settle()
    const t1Thread = fx.service.getTeamRun(run.id)!.steps.find((s) => s.id === 'step-t1')!.threadId!
    const emitApproval = () =>
      harness.emitEvent({
        type: 'approval.requested',
        threadId: t1Thread,
        turnId: lastTurnOn(harness, t1Thread)!.turnId,
        item: {
          id: 'item_r1',
          turnId: lastTurnOn(harness, t1Thread)!.turnId,
          seq: 1,
          kind: 'approval',
          text: 'run',
          status: 'pending',
          meta: { requestId: 'r1' },
          updatedAt: Date.now()
        },
        approval: { requestId: 'r1', title: 'rm -rf build', options: [{ id: 'allow', label: '允许', kind: 'allow_once' }] }
      } as never)
    emitApproval()
    await settle()
    emitApproval()
    await settle()
    expect(fx.attention.filter((n) => n.key === 'approval:r1')).toHaveLength(1)
    await fx.service.resolveTeamApproval({ runId: run.id, requestId: 'r1', optionId: 'allow' })

    // Tier C (after lead brief) -> one blocker notice, not while briefing
    await replyOnThread(harness, t1Thread, '@lead [blocked:tier_c] 需要拍板')
    expect(fx.attention.some((n) => n.key.startsWith('blocker:'))).toBe(false)
    await replyOnThread(harness, harness.sentTurns.at(-1)!.threadId, '无结构化方案')
    expect(fx.attention.filter((n) => n.key.startsWith('blocker:'))).toHaveLength(1)

    const blocker = fx.service.getTeamRun(run.id)!.activeBlocker!
    await fx.service.resolveTriadBlocker({ runId: run.id, blockerId: blocker.id, action: 'apply_decision', decisionText: 'A' })
    await replyOnThread(harness, harness.sentTurns.at(-1)!.threadId, '[done] 已修订')
    await replyOnThread(harness, t1Thread, '[done] 完成')

    // Verify gate notice, then run end notice
    expect(fx.attention.some((n) => n.body.includes('等待确认开测'))).toBe(true)
    const gate = fx.service.getTeamRun(run.id)!.pendingApproval!
    await fx.service.resolveTeamApproval({ runId: run.id, requestId: gate.requestId, optionId: 'finish_unverified' })
    await settle()
    const end = fx.attention.filter((n) => n.key === `end:${run.id}:completed`)
    expect(end).toHaveLength(1)
    expect(end[0]!.body).toContain('未经测试端验收')
    fx.service.dispose()
  })
})
