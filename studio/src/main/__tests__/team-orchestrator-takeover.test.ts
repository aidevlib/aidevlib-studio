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

const TASKS = [
  '- [ ] **T1** Core',
  '  - 修改：`apps/server/src/core.ts`',
  '- [ ] **T2** Next',
  '  - 依赖：T1',
  '  - 修改：`apps/server/src/next.ts`',
  '- [ ] **T3** Same file',
  '  - 修改：`apps/server/src/core.ts`'
]

describe('In-app takeover & handback (AC-15)', () => {
  const tempDirs: string[] = []
  afterEach(() => cleanupTempDirs(tempDirs))

  const start = async () => {
    const repo = makeTriadRepoFixture(tempDirs, { taskLines: TASKS })
    const harness = createMockEngine(repo.root)
    const fx = createTriadService(harness, repo)
    const run = await fx.service.startTriadAutopilot({
      projectId: 'proj_1',
      planId: fx.planId,
      executionMode: 'auto',
      policy: { ...LEGACY_TRIAD_POLICY, runPreflight: false }
    })
    await settle()
    const t1 = fx.service.getTeamRun(run.id)!.steps.find((s) => s.id === 'step-t1')!
    return { harness, fx, runId: run.id, t1Thread: t1.threadId! }
  }

  it('takeover stops the turn and ignores later completions on that thread', async () => {
    const { harness, fx, runId, t1Thread } = await start()
    await fx.service.takeoverTeamStep({ runId, stepId: 'step-t1' })
    let live = fx.service.getTeamRun(runId)!
    const t1 = live.steps.find((s) => s.id === 'step-t1')!
    expect(harness.stoppedThreads).toContain(t1Thread)
    expect(t1.status).toBe('awaiting_manual')
    expect(t1.takeover?.active).toBe(true)

    // A late turn.completed on the taken-over thread must not move anything
    await replyOnThread(harness, t1Thread, '[done] 用户手动聊天的回复')
    live = fx.service.getTeamRun(runId)!
    expect(live.steps.find((s) => s.id === 'step-t1')!.status).toBe('awaiting_manual')
    expect(live.steps.find((s) => s.id === 'step-t2')!.status).toBe('pending')
    // Conflicting step T3 (same file) stays blocked while taken over
    expect(live.steps.find((s) => s.id === 'step-t3')!.status).toBe('pending')
    fx.service.dispose()
  })

  it('handback mark_done runs the completion tail and schedules downstream', async () => {
    const { fx, runId } = await start()
    await fx.service.takeoverTeamStep({ runId, stepId: 'step-t1' })
    await fx.service.handbackTeamStep({ runId, stepId: 'step-t1', mode: 'mark_done', note: '手改完成' })
    await settle()
    const live = fx.service.getTeamRun(runId)!
    const t1 = live.steps.find((s) => s.id === 'step-t1')!
    expect(t1.status).toBe('completed')
    expect(t1.takeover?.active).toBe(false)
    expect(live.steps.find((s) => s.id === 'step-t2')!.status).toBe('running')
    fx.service.dispose()
  })

  it('handback resume re-dispatches on the original thread with the handback prompt', async () => {
    const { harness, fx, runId, t1Thread } = await start()
    await fx.service.takeoverTeamStep({ runId, stepId: 'step-t1' })
    await fx.service.handbackTeamStep({ runId, stepId: 'step-t1', mode: 'resume' })
    const live = fx.service.getTeamRun(runId)!
    expect(live.steps.find((s) => s.id === 'step-t1')!.status).toBe('running')
    const turn = lastTurnOn(harness, t1Thread)!
    expect(turn.text).toContain('人工接管已结束')
    expect(turn.text).toContain('git diff')
    fx.service.dispose()
  })
})
