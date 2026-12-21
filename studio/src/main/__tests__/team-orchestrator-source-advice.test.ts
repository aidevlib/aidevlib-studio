import { afterEach, describe, expect, it, vi } from 'vitest'
import { TeamCollabStore } from '../services/team-collab-store'
import { TeamOrchestratorService } from '../services/team-orchestrator-service'
import {
  cleanupTempDirs,
  createMockEngine,
  createTriadService,
  makeTriadRepoFixture,
  replyOnThread,
  settle,
  LEGACY_TRIAD_POLICY
} from './helpers/team-orchestrator-harness'

describe('Source-thread short advice turns (AC-09, AC-10, AC-11)', () => {
  const tempDirs: string[] = []
  afterEach(() => cleanupTempDirs(tempDirs))

  it('dispatches read-only low-effort advice on Eco completion and restores original thread effort', async () => {
    const repo = makeTriadRepoFixture(tempDirs, {
      taskLines: ['- [ ] **T1** Core', '  - 修改：`apps/server/src/core.ts`']
    })
    const harness = createMockEngine(repo.root)
    const updateSelectionSpy = vi.fn(async (threadId: string, sel: { provider: string; modelId: string | null; effort: string | null }) => {
      const t = harness.threads.get(threadId)
      if (!t) return null
      const updated = { ...t, ...sel } as typeof t
      harness.threads.set(threadId, updated)
      return updated
    })
    harness.engine.updateThreadSelection = updateSelectionSpy as never

    const fx = createTriadService(harness, repo)
    const sourceThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: 'Eco chat',
      provider: 'claude',
      modelId: 'claude-opus-4-6',
      effort: 'high',
      threadKind: 'chat'
    })

    const initial = await fx.service.startTeamPlanning({
      projectId: 'proj_1',
      sourceThreadId: sourceThread.id,
      prompt: '省流修复缺陷',
      costProfile: 'eco'
    })
    await replyOnThread(
      harness,
      initial.coordinatorThreadId!,
      `\`\`\`workbench-team-plan
{
  "title": "Eco 修复",
  "summary": "修复",
  "kind": "bug",
  "priority": "p1",
  "steps": [
    { "id": "s1", "title": "修复", "description": "d", "roleKey": "impl", "teamSlot": "implementer", "dependsOn": [] }
  ]
}
\`\`\``
    )
    await fx.service.approveAndRunTeamPlan(initial.id)
    await settle()

    const s1Thread = fx.service.getTeamRun(initial.id)!.steps.find((s) => s.id === 's1')!.threadId!
    await replyOnThread(harness, s1Thread, '[done] 修复完成')
    await settle()

    const adviceTurn = harness.sentTurns.find((t) => t.threadId === sourceThread.id)
    expect(adviceTurn).toBeDefined()
    expect(adviceTurn?.executionMode).toBe('plan')
    expect(adviceTurn?.effort).toBe('low')
    expect(adviceTurn?.persistPreference).toBe(false)
    expect(adviceTurn?.displayText).toBe('Studio 请求下一步建议')
    expect(adviceTurn?.text).toContain('300 字以内')
    expect(adviceTurn?.text).toContain('严禁修改任何文件')

    // Original effort was restored
    expect(updateSelectionSpy).toHaveBeenCalledWith(
      sourceThread.id,
      expect.objectContaining({ effort: 'high' }),
      { persistPreference: false }
    )
    // isTrackedThread MUST return false for source_advice so unread/notifications keep working
    expect(fx.service.isTrackedThread(sourceThread.id)).toBe(false)

    // Complete advice turn -> advice.status = 'done'
    harness.emitEvent({
      type: 'turn.completed',
      threadId: sourceThread.id,
      turnId: adviceTurn!.turnId,
      status: 'completed',
      durationMs: 100,
      usage: null
    })
    await settle()
    const live = fx.service.getTeamRun(initial.id)!
    const termNotice = live.notices?.find((n) => n.kind === 'completion')
    expect(termNotice?.advice?.status).toBe('done')
    fx.service.dispose()
  })

  it('queues advice when source thread is busy and drains exactly once when idle', async () => {
    const repo = makeTriadRepoFixture(tempDirs, {
      taskLines: ['- [ ] **T1** Core', '  - 修改：`apps/server/src/core.ts`']
    })
    const harness = createMockEngine(repo.root)
    let busy = true
    harness.engine.isThreadRunning = (tid) => tid === sourceThread.id && busy
    const fx = createTriadService(harness, repo)

    const sourceThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: 'Busy chat',
      provider: 'claude',
      modelId: 'claude-opus-4-6',
      effort: 'low',
      threadKind: 'chat'
    })

    const initial = await fx.service.startTeamPlanning({
      projectId: 'proj_1',
      sourceThreadId: sourceThread.id,
      prompt: '队列测试'
    })
    await replyOnThread(
      harness,
      initial.coordinatorThreadId!,
      `\`\`\`workbench-team-plan
{
  "title": "队列测试",
  "summary": "s",
  "kind": "feature",
  "priority": "p1",
  "steps": [
    { "id": "s1", "title": "做", "description": "d", "roleKey": "impl", "teamSlot": "implementer", "dependsOn": [] }
  ]
}
\`\`\``
    )
    await fx.service.approveAndRunTeamPlan(initial.id)
    await settle()

    const s1Thread = fx.service.getTeamRun(initial.id)!.steps.find((s) => s.id === 's1')!.threadId!
    await replyOnThread(harness, s1Thread, '[done] 完成')
    await settle()

    let live = fx.service.getTeamRun(initial.id)!
    const compNotice = live.notices?.find((n) => n.kind === 'completion')
    expect(compNotice?.advice?.status).toBe('queued')
    expect(harness.sentTurns.filter((t) => t.threadId === sourceThread.id)).toHaveLength(0)

    // Source thread finishes its active turn -> drains queued advice once
    busy = false
    harness.emitEvent({
      type: 'turn.completed',
      threadId: sourceThread.id,
      turnId: 'existing_turn_1',
      status: 'completed',
      durationMs: 50,
      usage: null
    })
    await settle()
    expect(harness.sentTurns.filter((t) => t.threadId === sourceThread.id)).toHaveLength(1)

    // Another turn.completed on source thread does NOT dispatch a second time
    harness.emitEvent({
      type: 'turn.completed',
      threadId: sourceThread.id,
      turnId: harness.sentTurns.find((t) => t.threadId === sourceThread.id)!.turnId,
      status: 'completed',
      durationMs: 50,
      usage: null
    })
    await settle()
    expect(harness.sentTurns.filter((t) => t.threadId === sourceThread.id)).toHaveLength(1)
    live = fx.service.getTeamRun(initial.id)!
    expect(live.notices?.find((n) => n.id === compNotice!.id)?.advice?.status).toBe('done')
    fx.service.dispose()
  })

  it('skips when sourceThreadId is null or missing, and retries on failed advice', async () => {
    const repo = makeTriadRepoFixture(tempDirs, {
      taskLines: ['- [ ] **T1** Core', '  - 修改：`apps/server/src/core.ts`']
    })
    const harness = createMockEngine(repo.root)
    const fx = createTriadService(harness, repo)

    // No source thread (triad autopilot from board)
    const run = await fx.service.startTriadAutopilot({
      projectId: 'proj_1',
      planId: fx.planId,
      executionMode: 'auto',
      policy: { ...LEGACY_TRIAD_POLICY, runPreflight: false, confirmBeforeVerify: false }
    })
    await settle()
    const t1Thread = fx.service.getTeamRun(run.id)!.steps.find((s) => s.id === 'step-t1')!.threadId!
    await replyOnThread(harness, t1Thread, '[done] ok')
    const verifyThread = fx.service
      .getTeamRun(run.id)!
      .steps.find((s) => s.stepKind === 'verify')!.threadId!
    await replyOnThread(harness, verifyThread, '[done] verified')
    await settle()

    const noSourceNotice = fx.service.getTeamRun(run.id)!.notices?.find((n) => n.kind === 'completion')
    expect(noSourceNotice?.advice?.status).toBe('skipped')
    expect(noSourceNotice?.advice?.reason).toBe('no_source')
    fx.service.dispose()

    // Failed advice + manual retry
    const src = harness.engine.createThread({
      projectId: 'proj_1',
      title: 'Retry chat',
      provider: 'claude',
      modelId: 'claude-opus-4-6',
      effort: 'low',
      threadKind: 'chat'
    })
    const fx2 = createTriadService(harness, repo)
    const r2 = await fx2.service.startTeamPlanning({
      projectId: 'proj_1',
      sourceThreadId: src.id,
      prompt: '重试测试'
    })
    await replyOnThread(
      harness,
      r2.coordinatorThreadId!,
      `\`\`\`workbench-team-plan
{
  "title": "重试测试",
  "summary": "s",
  "kind": "bug",
  "priority": "p1",
  "steps": [
    { "id": "s1", "title": "修", "description": "d", "roleKey": "impl", "teamSlot": "implementer", "dependsOn": [] }
  ]
}
\`\`\``
    )
    await fx2.service.approveAndRunTeamPlan(r2.id)
    await settle()
    const s1t = fx2.service.getTeamRun(r2.id)!.steps.find((s) => s.id === 's1')!.threadId!
    await replyOnThread(harness, s1t, '[done] fixed')
    await settle()

    const firstAdvice = harness.sentTurns.filter((t) => t.threadId === src.id).at(-1)!
    harness.emitEvent({
      type: 'turn.failed',
      threadId: src.id,
      turnId: firstAdvice.turnId,
      message: 'CLI timeout',
      recoverable: true
    })
    await settle()
    expect(
      fx2.service.getTeamRun(r2.id)!.notices?.find((n) => n.kind === 'completion')?.advice?.status
    ).toBe('failed')

    await fx2.service.requestTeamRunAdvice(r2.id)
    await settle()
    expect(harness.sentTurns.filter((t) => t.threadId === src.id)).toHaveLength(2)
    expect(
      fx2.service.getTeamRun(r2.id)!.notices?.find((n) => n.kind === 'completion')?.advice?.status
    ).toBe('running')
    fx2.service.dispose()
  })

  it('drains persisted queued advice on service startup', async () => {
    const repo = makeTriadRepoFixture(tempDirs, {
      taskLines: ['- [ ] **T1** Core', '  - 修改：`apps/server/src/core.ts`']
    })
    const harness = createMockEngine(repo.root)
    const src = harness.engine.createThread({
      projectId: 'proj_1',
      title: 'Startup chat',
      provider: 'claude',
      modelId: 'claude-opus-4-6',
      effort: 'low',
      threadKind: 'chat'
    })
    const store = new TeamCollabStore(repo.root)
    store.saveRun({
      id: 'team_queued_boot',
      projectId: 'proj_1',
      sourceThreadId: src.id,
      coordinatorThreadId: null,
      coordinatorProvider: 'claude',
      coordinatorModelId: 'claude-opus-4-6',
      coordinatorEffort: 'low',
      userPrompt: 'boot',
      title: 'Boot Queued',
      summary: 'boot',
      kind: 'bug',
      priority: 'p1',
      status: 'completed',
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
      completedAt: 200,
      updatedAt: 200,
      notices: [
        {
          id: 'ntc_q1',
          key: 'end:team_queued_boot:completed',
          kind: 'completion',
          status: 'final',
          title: '协同执行已完成并归档',
          bodyMd: '**结论**：Bug 修复 · 已完成并归档',
          stepId: null,
          roleLabel: '协同编排器',
          advice: { status: 'queued', updatedAt: 200 },
          createdAt: 200
        }
      ]
    })

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: { getHeadCommit: async () => null, getWorkingDiffStats: async () => [] },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })
    await settle()
    expect(harness.sentTurns.filter((t) => t.threadId === src.id)).toHaveLength(1)
    expect(service.getTeamRun('team_queued_boot')?.notices?.[0]?.advice?.status).toBe('running')
    service.dispose()
  })
})
