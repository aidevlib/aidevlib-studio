import { afterEach, describe, expect, it } from 'vitest'
import { TRIAD_PROMPT_DIVIDER } from '../services/team-orchestrator-service'
import {
  cleanupTempDirs,
  createMockEngine,
  createTriadService,
  makeTriadRepoFixture,
  replyOnThread,
  settle,
  LEGACY_TRIAD_POLICY
} from './helpers/team-orchestrator-harness'

describe('Cache-friendly triad prompt layout (AC-16)', () => {
  const tempDirs: string[] = []
  afterEach(() => cleanupTempDirs(tempDirs))

  it('keeps the prefix before the divider byte-identical across implement steps', async () => {
    const repo = makeTriadRepoFixture(tempDirs, {
      taskLines: [
        '- [ ] **T1** Server A',
        '  - 修改：`apps/server/src/a.ts`',
        '- [ ] **T2** Web B',
        '  - 修改：`apps/web/src/b.tsx`',
        '- [ ] **T3** Server C',
        '  - 依赖：T1',
        '  - 修改：`apps/server/src/c.ts`'
      ]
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
    let live = fx.service.getTeamRun(run.id)!
    const t1 = live.steps.find((s) => s.id === 'step-t1')!
    const t2 = live.steps.find((s) => s.id === 'step-t2')!
    const p1 = harness.sentTurns.find((t) => t.threadId === t1.threadId)!.text
    const p2 = harness.sentTurns.find((t) => t.threadId === t2.threadId)!.text
    await replyOnThread(harness, t1.threadId!, '[done] A 完成')
    live = fx.service.getTeamRun(run.id)!
    const t3 = live.steps.find((s) => s.id === 'step-t3')!
    expect(t3.threadId).toBe(t1.threadId)

    const p3 = harness.sentTurns.filter((t) => t.threadId === t3.threadId).at(-1)!.text
    const prefix = (p: string) => p.slice(0, p.indexOf(TRIAD_PROMPT_DIVIDER))

    expect(p1).toContain(TRIAD_PROMPT_DIVIDER)
    expect(prefix(p1)).toBe(prefix(p2))
    expect(prefix(p1)).toBe(prefix(p3))
    expect(prefix(p1)).toContain('[WORKBENCH TRIAD · 实施端协议]')
    expect(prefix(p1)).toContain(`spec=${live.triadBundle!.specPath}`)
    expect(prefix(p1)).toContain(`impl=${live.triadBundle!.implPath}`)
    expect(prefix(p1)).toContain(`accept=${live.triadBundle!.acceptPath}`)
    expect(prefix(p1)).not.toMatch(/第 \d+ 轮|#\d|running|pending|T1|T2/)

    const prior = p3.slice(p3.indexOf('[前序摘要]'))
    expect(prior).toContain('A 完成')
    const priorLines = prior.split('\n\n')[0]!.split('\n').slice(1)
    expect(priorLines.length).toBeLessThanOrEqual(5)
    fx.service.dispose()
  })

  it('injects finalGateCommands prohibition into implementer prompts and lists them in verifier prompts without breaking prefix cache', async () => {
    const repo = makeTriadRepoFixture(tempDirs, {
      taskLines: [
        '- [ ] **T1** Server A',
        '  - 修改：`apps/server/src/a.ts`',
        '- [ ] **T2** Server B',
        '  - 修改：`apps/server/src/b.ts`'
      ]
    })
    const harness = createMockEngine(repo.root)
    const fx = createTriadService(harness, repo)
    fx.store.upsertProjectSettings({
      projectId: 'proj_1',
      finalGateCommands: ['bash tools/quality/run-all.sh', 'mvn clean verify -DskipTests']
    })
    const run = await fx.service.startTriadAutopilot({
      projectId: 'proj_1',
      planId: fx.planId,
      executionMode: 'auto',
      policy: { ...LEGACY_TRIAD_POLICY, runPreflight: false, confirmBeforeVerify: false, verifyAccess: 'run_commands' }
    })
    await settle()
    const live = fx.service.getTeamRun(run.id)!
    const t1 = live.steps.find((s) => s.id === 'step-t1')!
    const t2 = live.steps.find((s) => s.id === 'step-t2')!
    const p1 = harness.sentTurns.find((t) => t.threadId === t1.threadId)!.text
    const p2 = harness.sentTurns.find((t) => t.threadId === t2.threadId)!.text
    const prefix = (p: string) => p.slice(0, p.indexOf(TRIAD_PROMPT_DIVIDER))

    expect(prefix(p1)).toBe(prefix(p2))
    expect(p1).toContain('禁止运行')
    expect(p1).toContain('bash tools/quality/run-all.sh')

    await replyOnThread(harness, t1.threadId!, '[done] A')
    await replyOnThread(harness, t2.threadId!, '[done] B')
    const verifyStep = fx.service.getTeamRun(run.id)!.steps.find((s) => s.stepKind === 'verify')!
    const pv = harness.sentTurns.find((t) => t.threadId === verifyStep.threadId)!.text
    expect(pv).toContain('仓库级全量门禁')
    expect(pv).toContain('mvn clean verify -DskipTests')
    fx.service.dispose()
  })
})
