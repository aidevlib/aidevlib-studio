import { afterEach, describe, expect, it } from 'vitest'
import {
  parseAcceptanceOutcomeDirectives,
  parseWorkerBoardDirectives,
  pickConclusionDirective
} from '../services/team-orchestrator-service'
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

const conclusionOf = (text: string) => pickConclusionDirective(parseWorkerBoardDirectives(text))

describe('Directive parsing tolerance (AC-04)', () => {
  it('accepts bold, full-width brackets and glued handles', () => {
    expect(conclusionOf('**[done] 完成**')).toMatchObject({ kind: 'done', message: '完成' })
    expect(conclusionOf('【done】完成')).toMatchObject({ kind: 'done', message: '完成' })
    expect(conclusionOf('@lead【blocked:tier_b】需要改 packages/api')).toMatchObject({
      kind: 'blocked',
      blockerTier: 'tier_b'
    })
    expect(conclusionOf('- `[done] 列表里的结论`')).toMatchObject({ kind: 'done' })
  })

  it('takes the LAST conclusion directive', () => {
    expect(conclusionOf('[done] a\n中间说明\n@lead [blocked:tier_c] b')).toMatchObject({
      kind: 'blocked',
      blockerTier: 'tier_c',
      message: 'b'
    })
  })

  it('falls back to a trailing fenced block but ignores mid-reply samples', () => {
    expect(conclusionOf('改完了\n```\n[done] c\n```')).toMatchObject({ kind: 'done', message: 'c' })
    expect(
      conclusionOf('示例：\n```\n[done] sample\n```\n后面还有正文，但没有结论')
    ).toBeNull()
  })

  it('normalizes AC outcome lines too', () => {
    expect(parseAcceptanceOutcomeDirectives('**[ac:AC-01:passed] ok**\n【ac:AC-02:failed】 bad')).toEqual([
      { code: 'AC-01', status: 'passed', evidence: 'ok' },
      { code: 'AC-02', status: 'failed', evidence: 'bad' }
    ])
  })
})

describe('Strict directive mode (AC-03)', () => {
  const tempDirs: string[] = []
  afterEach(() => cleanupTempDirs(tempDirs))

  const startRun = async (strict = true) => {
    const repo = makeTriadRepoFixture(tempDirs, {
      taskLines: ['- [ ] **T1** Core Auth', '  - 修改：`apps/server/src/auth.ts`', '- [ ] **T2** Next', '  - 依赖：T1', '  - 修改：`apps/server/src/next.ts`']
    })
    const harness = createMockEngine(repo.root)
    const fx = createTriadService(harness, repo)
    const run = await fx.service.startTriadAutopilot({
      projectId: 'proj_1',
      planId: fx.planId,
      executionMode: 'auto',
      policy: { ...LEGACY_TRIAD_POLICY, runPreflight: false, strictDirectives: strict, maxDirectiveNudges: 1 }
    })
    await settle()
    const t1 = fx.service.getTeamRun(run.id)!.steps.find((s) => s.id === 'step-t1')!
    return { harness, fx, runId: run.id, t1Thread: t1.threadId! }
  }

  it('nudges once on the same thread, then parks the step for a manual decision', async () => {
    const { harness, fx, runId, t1Thread } = await startRun()

    await replyOnThread(harness, t1Thread, '我已经改好了 auth.ts，回执见 impl。')
    let live = fx.service.getTeamRun(runId)!
    let t1 = live.steps.find((s) => s.id === 'step-t1')!
    expect(t1.status).toBe('running')
    expect(t1.directiveNudgeCount).toBe(1)
    expect(lastTurnOn(harness, t1Thread)!.text).toContain('结论标签缺失')

    await replyOnThread(harness, t1Thread, '好的，已经完成。')
    live = fx.service.getTeamRun(runId)!
    t1 = live.steps.find((s) => s.id === 'step-t1')!
    expect(t1.status).toBe('awaiting_manual')
    expect(live.boardMessages.some((m) => m.content.includes('模型未给出结论'))).toBe(true)
    expect(live.steps.find((s) => s.id === 'step-t2')!.status).toBe('pending')
    expect(live.directiveMissStats).toEqual([
      expect.objectContaining({ misses: 2, recovered: 0 })
    ])
    fx.service.dispose()
  })

  it('counts a recovery when the nudge yields [done]', async () => {
    const { harness, fx, runId, t1Thread } = await startRun()
    await replyOnThread(harness, t1Thread, '改好了')
    await replyOnThread(harness, t1Thread, '[done] auth 完成')
    const live = fx.service.getTeamRun(runId)!
    expect(live.steps.find((s) => s.id === 'step-t1')!.status).toBe('completed')
    expect(live.steps.find((s) => s.id === 'step-t1')!.directiveNudgeCount).toBe(0)
    expect(live.directiveMissStats).toEqual([expect.objectContaining({ misses: 1, recovered: 1 })])
    expect(live.steps.find((s) => s.id === 'step-t2')!.status).toBe('running')
    fx.service.dispose()
  })

  it('keeps implicit completion when strictDirectives is off', async () => {
    const { harness, fx, runId, t1Thread } = await startRun(false)
    await replyOnThread(harness, t1Thread, '改好了')
    const live = fx.service.getTeamRun(runId)!
    expect(live.steps.find((s) => s.id === 'step-t1')!.status).toBe('completed')
    expect(live.directiveMissStats).toEqual([expect.objectContaining({ misses: 1 })])
    fx.service.dispose()
  })
})
