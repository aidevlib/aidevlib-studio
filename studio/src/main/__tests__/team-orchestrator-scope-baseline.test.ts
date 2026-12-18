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
  '- [ ] **T0** Shared contract（主控端）',
  '  - 修改：`packages/api/a.ts`',
  '- [ ] **T1** App change',
  '  - 依赖：T0',
  '  - 修改：`apps/x/b.ts`'
]

describe('Scope guard per-step baseline (AC-14)', () => {
  const tempDirs: string[] = []
  afterEach(() => cleanupTempDirs(tempDirs))

  const run = async (t1Diff: Array<{ path: string; additions: number; deletions: number }>) => {
    const repo = makeTriadRepoFixture(tempDirs, { taskLines: TASKS })
    const harness = createMockEngine(repo.root)
    const fx = createTriadService(harness, repo)
    const started = await fx.service.startTriadAutopilot({
      projectId: 'proj_1',
      planId: fx.planId,
      executionMode: 'auto',
      policy: { ...LEGACY_TRIAD_POLICY, runPreflight: false, enforceFileScopeGuard: true }
    })
    await settle()
    const t0Thread = fx.service.getTeamRun(started.id)!.steps.find((s) => s.id === 'step-t0')!.threadId!
    // Lead (T0) changes the shared contract file
    fx.diff.files = [{ path: 'packages/api/a.ts', additions: 5, deletions: 1 }]
    await replyOnThread(harness, t0Thread, '[done] 契约已就绪')
    const t1Thread = fx.service.getTeamRun(started.id)!.steps.find((s) => s.id === 'step-t1')!.threadId!
    fx.diff.files = t1Diff
    await replyOnThread(harness, t1Thread, '[done] app 完成')
    const t1 = fx.service.getTeamRun(started.id)!.steps.find((s) => s.id === 'step-t1')!
    fx.service.dispose()
    return t1
  }

  it('does not charge upstream lead changes to the downstream step', async () => {
    const t1 = await run([
      { path: 'packages/api/a.ts', additions: 5, deletions: 1 },
      { path: 'apps/x/b.ts', additions: 3, deletions: 0 }
    ])
    expect(t1.status).toBe('completed')
    expect(t1.diffBaseline).toEqual({ 'packages/api/a.ts': { additions: 5, deletions: 1 } })
    expect(t1.scopeViolationFiles ?? []).toEqual([])
  })

  it('still reports files the step itself touched outside its scope', async () => {
    const t1 = await run([
      { path: 'packages/api/a.ts', additions: 5, deletions: 1 },
      { path: 'apps/x/b.ts', additions: 3, deletions: 0 },
      { path: 'apps/y/c.ts', additions: 1, deletions: 0 }
    ])
    expect(t1.scopeViolationFiles).toEqual(['apps/y/c.ts'])
  })
})
