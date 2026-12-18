import { afterEach, describe, expect, it } from 'vitest'
import {
  cleanupTempDirs,
  createMockEngine,
  createTriadService,
  lastTurnOn,
  makeTriadRepoFixture,
  replyOnThread,
  settle,
  type MockEngineHarness,
  type TriadServiceFixture,
  LEGACY_TRIAD_POLICY
} from './helpers/team-orchestrator-harness'

const PARALLEL_TASKS = [
  '- [ ] **T1** Server A',
  '  - 修改：`apps/server/src/a.ts`',
  '- [ ] **T2** Web B',
  '  - 修改：`apps/web/src/b.tsx`'
]

const leadTracks = (fx: TriadServiceFixture, runId: string): number => {
  const tracks = (fx.service as unknown as { activeThreads: Map<string, { runId: string; phase: string }> })
    .activeThreads
  return Array.from(tracks.values()).filter((t) => t.runId === runId && t.phase.startsWith('lead_')).length
}

const leadTurns = (harness: MockEngineHarness, before: number) =>
  harness.sentTurns.slice(before).filter((t) => t.text.includes('[Tier A 自动自愈'))

describe('Blocker & approval queues (AC-19, AC-20)', () => {
  const tempDirs: string[] = []
  afterEach(() => cleanupTempDirs(tempDirs))

  const startParallel = async () => {
    const repo = makeTriadRepoFixture(tempDirs, { taskLines: PARALLEL_TASKS })
    const harness = createMockEngine(repo.root)
    const fx = createTriadService(harness, repo)
    const run = await fx.service.startTriadAutopilot({
      projectId: 'proj_1',
      planId: fx.planId,
      executionMode: 'auto',
      policy: { ...LEGACY_TRIAD_POLICY, runPreflight: false, autoHealTierA: true, confirmBeforeVerify: true }
    })
    await settle()
    const live = fx.service.getTeamRun(run.id)!
    const t1 = live.steps.find((s) => s.id === 'step-t1')!
    const t2 = live.steps.find((s) => s.id === 'step-t2')!
    expect(t1.status).toBe('running')
    expect(t2.status).toBe('running')
    return { harness, fx, runId: run.id, t1Thread: t1.threadId!, t2Thread: t2.threadId! }
  }

  it('serializes parallel blockers through the lead and routes results to the right steps', async () => {
    const { harness, fx, runId, t1Thread, t2Thread } = await startParallel()
    const before = harness.sentTurns.length

    await replyOnThread(harness, t1Thread, '@lead [blocked:tier_a] 漏列 a.ts')
    await replyOnThread(harness, t2Thread, '@lead [blocked:tier_a] 漏列 b.ts')

    let live = fx.service.getTeamRun(runId)!
    expect(leadTurns(harness, before)).toHaveLength(1)
    expect(leadTracks(fx, runId)).toBe(1)
    expect(live.blockerQueue).toHaveLength(1)
    expect(live.blockerQueue![0]!.stepId).toBe('step-t2')
    expect(live.steps.find((s) => s.id === 'step-t2')!.status).toBe('queued')
    expect(live.steps.find((s) => s.id === 'step-t2')!.summary).toContain('排队等待主控处理')

    // Lead heals A -> T1 resumes, B's heal is dispatched automatically
    const healA = leadTurns(harness, before)[0]!
    expect(healA.text).toContain('漏列 a.ts')
    await replyOnThread(harness, healA.threadId, '[done] 已补 a.ts')
    live = fx.service.getTeamRun(runId)!
    expect(live.steps.find((s) => s.id === 'step-t1')!.status).toBe('running')
    expect(live.blockerQueue ?? []).toHaveLength(0)
    const heals = leadTurns(harness, before)
    expect(heals).toHaveLength(2)
    expect(heals[1]!.text).toContain('漏列 b.ts')
    expect(leadTracks(fx, runId)).toBe(1)

    await replyOnThread(harness, heals[1]!.threadId, '[done] 已补 b.ts')
    live = fx.service.getTeamRun(runId)!
    expect(live.steps.find((s) => s.id === 'step-t2')!.status).toBe('running')
    const healDone = live.boardMessages.filter((m) => m.kind === 'heal' && m.content.includes('自愈完成'))
    expect(healDone.map((m) => m.stepId)).toEqual(['step-t1', 'step-t2'])
    fx.service.dispose()
  })

  it('queues a Tier A blocker behind a Tier C focus until the decision is revised', async () => {
    const { harness, fx, runId, t1Thread, t2Thread } = await startParallel()
    await replyOnThread(harness, t1Thread, '@lead [blocked:tier_c] 契约矛盾需要拍板')
    let live = fx.service.getTeamRun(runId)!
    expect(live.activeBlocker?.tier).toBe('tier_c')
    expect(live.activeBlocker?.leadBriefing).toBe(true)
    const brief = harness.sentTurns.at(-1)!
    expect(brief.text).toContain('Tier C 出方案')

    const before = harness.sentTurns.length
    await replyOnThread(harness, t2Thread, '@lead [blocked:tier_a] 漏列 b.ts')
    live = fx.service.getTeamRun(runId)!
    expect(live.blockerQueue).toHaveLength(1)
    expect(leadTurns(harness, before)).toHaveLength(0)

    // Deciding while the lead is still briefing is rejected
    await expect(
      fx.service.resolveTriadBlocker({
        runId,
        blockerId: live.activeBlocker!.id,
        action: 'apply_decision',
        decisionText: '太早了'
      })
    ).rejects.toThrow('主控正在整理推荐方案')

    // Lead brief completes (no structured block) -> blocker ready for decision, queue still waits
    await replyOnThread(harness, brief.threadId, '无法给出结构化方案')
    expect(leadTurns(harness, before)).toHaveLength(0)

    live = fx.service.getTeamRun(runId)!
    await fx.service.resolveTriadBlocker({
      runId,
      blockerId: live.activeBlocker!.id,
      action: 'apply_decision',
      decisionText: '按 A 方案'
    })
    const revise = harness.sentTurns.at(-1)!
    expect(revise.text).toContain('Tier C 人工拍板')
    expect(leadTurns(harness, before)).toHaveLength(0)
    await replyOnThread(harness, revise.threadId, '[done] 契约已修订')

    expect(leadTurns(harness, before)).toHaveLength(1)
    expect(leadTurns(harness, before)[0]!.text).toContain('漏列 b.ts')
    fx.service.dispose()
  })

  it('queues concurrent tool approvals and promotes them one at a time', async () => {
    const { harness, fx, runId, t1Thread, t2Thread } = await startParallel()
    const emitApproval = (threadId: string, requestId: string) =>
      harness.emitEvent({
        type: 'approval.requested',
        threadId,
        turnId: lastTurnOn(harness, threadId)!.turnId,
        item: {
          id: `item_${requestId}`,
          turnId: lastTurnOn(harness, threadId)!.turnId,
          seq: 1,
          kind: 'approval',
          text: 'run command',
          status: 'pending',
          meta: { requestId },
          updatedAt: Date.now()
        },
        approval: {
          requestId,
          title: `approve ${requestId}`,
          options: [
            { id: 'allow', label: '允许', kind: 'allow_once' },
            { id: 'deny', label: '拒绝', kind: 'reject_once' }
          ]
        }
      } as never)

    emitApproval(t1Thread, 'r1')
    await settle()
    emitApproval(t2Thread, 'r2')
    await settle()

    let live = fx.service.getTeamRun(runId)!
    expect(live.pendingApproval?.requestId).toBe('r1')
    expect(live.approvalQueue?.map((a) => a.requestId)).toEqual(['r2'])
    expect(live.steps.find((s) => s.id === 'step-t1')!.status).toBe('awaiting_approval')
    expect(live.steps.find((s) => s.id === 'step-t2')!.status).toBe('awaiting_approval')

    await fx.service.resolveTeamApproval({ runId, requestId: 'r1', optionId: 'allow' })
    live = fx.service.getTeamRun(runId)!
    expect(harness.resolvedApprovals.map((a) => a.requestId)).toEqual(['r1'])
    expect(live.pendingApproval?.requestId).toBe('r2')
    expect(live.approvalQueue ?? []).toHaveLength(0)

    await fx.service.resolveTeamApproval({ runId, requestId: 'r2', optionId: 'allow' })
    live = fx.service.getTeamRun(runId)!
    expect(live.pendingApproval).toBeNull()
    fx.service.dispose()
  })
})
