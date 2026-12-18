import { afterEach, describe, expect, it } from 'vitest'
import { decideContextReuse } from '../services/team-orchestrator-service'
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

const policy = { cacheIdleTtlSec: 300, maxReuseContextTokens: 40_000, reworkDiffMaxLines: 200 }

describe('decideContextReuse (D5)', () => {
  it('covers thread, ttl and size boundaries', () => {
    const now = 1_000_000
    expect(decideContextReuse({ relation: 'same_unit', threadId: null, lastAssistantTurn: null, policy, now })).toBe('new_thread')
    expect(decideContextReuse({ relation: 'new_unit', threadId: 't', lastAssistantTurn: null, policy, now })).toBe('new_thread')
    expect(decideContextReuse({ relation: 'same_unit', threadId: 't', lastAssistantTurn: null, policy, now })).toBe('reuse')
    const turn = (idleSec: number, ctx: number | null) => ({
      createdAt: now - idleSec * 1000,
      completedAt: now - idleSec * 1000,
      usage: ctx === null ? null : { contextTokens: ctx }
    })
    expect(decideContextReuse({ relation: 'same_unit', threadId: 't', lastAssistantTurn: turn(60, 18_000), policy, now })).toBe('reuse')
    expect(decideContextReuse({ relation: 'same_unit', threadId: 't', lastAssistantTurn: turn(300, 40_000), policy, now })).toBe('reuse')
    expect(decideContextReuse({ relation: 'same_unit', threadId: 't', lastAssistantTurn: turn(301, 1_000), policy, now })).toBe('clear')
    expect(decideContextReuse({ relation: 'same_unit', threadId: 't', lastAssistantTurn: turn(10, 40_001), policy, now })).toBe('clear')
    expect(decideContextReuse({ relation: 'same_unit', threadId: 't', lastAssistantTurn: turn(10, null), policy, now })).toBe('reuse')
    expect(
      decideContextReuse({
        relation: 'same_unit',
        threadId: 't',
        lastAssistantTurn: { createdAt: now, completedAt: now, usage: { inputTokens: 30_000, cachedInputTokens: 20_000 } },
        policy,
        now
      })
    ).toBe('clear')
  })
})

describe('Lead work-unit threads & rework context (AC-10, AC-11)', () => {
  const tempDirs: string[] = []
  afterEach(() => cleanupTempDirs(tempDirs))

  const TASKS = [
    '- [ ] **T1** Server A',
    '  - 修改：`apps/server/src/a.ts`',
    '- [ ] **T2** Web B',
    '  - 修改：`apps/web/src/b.tsx`'
  ]

  const setup = async (clock: { now: number }) => {
    const repo = makeTriadRepoFixture(tempDirs, { taskLines: TASKS })
    const harness = createMockEngine(repo.root)
    const fx = createTriadService(harness, repo, { now: () => clock.now })
    const run = await fx.service.startTriadAutopilot({
      projectId: 'proj_1',
      planId: fx.planId,
      executionMode: 'auto',
      policy: { ...LEGACY_TRIAD_POLICY, runPreflight: false, requireTierBApproval: true }
    })
    await settle()
    const live = fx.service.getTeamRun(run.id)!
    return {
      harness,
      fx,
      runId: run.id,
      t1Thread: live.steps.find((s) => s.id === 'step-t1')!.threadId!,
      t2Thread: live.steps.find((s) => s.id === 'step-t2')!.threadId!
    }
  }

  const toTierBApproval = async (
    ctx: Awaited<ReturnType<typeof setup>>,
    threadId: string,
    detail: string,
    usage: { contextTokens: number }
  ) => {
    await replyOnThread(ctx.harness, threadId, `@lead [blocked:tier_b] ${detail}`)
    const planTurn = ctx.harness.sentTurns.at(-1)!
    expect(planTurn.executionMode).toBe('plan')
    await replyOnThread(ctx.harness, planTurn.threadId, `只读方案：修改 packages/api/${detail}.ts`, { usage })
    return planTurn.threadId
  }

  it('isolates blockers per unit and reuses a warm small context (AC-10.1/10.2)', async () => {
    const clock = { now: 1_000_000 }
    const ctx = await setup(clock)
    const leadX = await toTierBApproval(ctx, ctx.t1Thread, 'x', { contextTokens: 18_000 })
    ctx.harness.setTranscriptTurnMeta(leadX, { usage: { contextTokens: 18_000 }, completedAt: clock.now })

    let live = ctx.fx.service.getTeamRun(ctx.runId)!
    clock.now += 60_000
    await ctx.fx.service.resolveTeamApproval({
      runId: ctx.runId,
      requestId: live.pendingApproval!.requestId,
      optionId: 'approve_patch'
    })
    const patchTurn = ctx.harness.sentTurns.at(-1)!
    expect(patchTurn.threadId).toBe(leadX)
    expect(ctx.harness.clearedThreads).not.toContain(leadX)
    live = ctx.fx.service.getTeamRun(ctx.runId)!
    expect(live.boardMessages.some((m) => m.content.startsWith('主控上下文：复用'))).toBe(true)
    await replyOnThread(ctx.harness, leadX, '[done] 已打补丁')

    // Second blocker Y (another unit) gets its own lead thread
    const leadY = await toTierBApproval(ctx, ctx.t2Thread, 'y', { contextTokens: 5_000 })
    expect(leadY).not.toBe(leadX)
    live = ctx.fx.service.getTeamRun(ctx.runId)!
    expect(Object.keys(live.leadThreadByUnit ?? {})).toHaveLength(2)
    ctx.fx.service.dispose()
  })

  it('clears a stale unit context and sends a self-contained patch prompt (AC-10.3/10.4)', async () => {
    const clock = { now: 1_000_000 }
    const ctx = await setup(clock)
    const leadX = await toTierBApproval(ctx, ctx.t1Thread, 'x', { contextTokens: 18_000 })
    ctx.harness.setTranscriptTurnMeta(leadX, { usage: { contextTokens: 18_000 }, completedAt: clock.now })
    clock.now += 31 * 60_000
    const live = ctx.fx.service.getTeamRun(ctx.runId)!
    await ctx.fx.service.resolveTeamApproval({
      runId: ctx.runId,
      requestId: live.pendingApproval!.requestId,
      optionId: 'approve_patch'
    })
    expect(ctx.harness.clearedThreads).toContain(leadX)
    const patchTurn = ctx.harness.sentTurns.at(-1)!
    expect(patchTurn.text).toContain('[三件套]')
    expect(patchTurn.text).toContain('packages/api/x.ts')
    expect(ctx.fx.service.getTeamRun(ctx.runId)!.boardMessages.some((m) => m.content.startsWith('主控上下文：已清空'))).toBe(true)
    ctx.fx.service.dispose()
  })

  it('falls back to a new lead thread when the unit thread is still running (AC-10.4)', async () => {
    const clock = { now: 1_000_000 }
    const ctx = await setup(clock)
    const leadX = await toTierBApproval(ctx, ctx.t1Thread, 'x', { contextTokens: 90_000 })
    ctx.harness.setTranscriptTurnMeta(leadX, { usage: { contextTokens: 90_000 }, completedAt: clock.now })
    ctx.harness.runningThreads.add(leadX)
    const live = ctx.fx.service.getTeamRun(ctx.runId)!
    await ctx.fx.service.resolveTeamApproval({
      runId: ctx.runId,
      requestId: live.pendingApproval!.requestId,
      optionId: 'approve_patch'
    })
    const patchTurn = ctx.harness.sentTurns.at(-1)!
    expect(patchTurn.threadId).not.toBe(leadX)
    const after = ctx.fx.service.getTeamRun(ctx.runId)!
    expect(Object.values(after.leadThreadByUnit ?? {})).toContain(patchTurn.threadId)
    ctx.fx.service.dispose()
  })

  it('clears an oversized implementer context on reject and resends a full prompt + rework (AC-11)', async () => {
    const clock = { now: 1_000_000 }
    const repo = makeTriadRepoFixture(tempDirs, {
      taskLines: ['- [ ] **T1** Server A', '  - 修改：`apps/server/src/a.ts`']
    })
    const harness = createMockEngine(repo.root)
    const fx = createTriadService(harness, repo, { now: () => clock.now })
    const run = await fx.service.startTriadAutopilot({
      projectId: 'proj_1',
      planId: fx.planId,
      executionMode: 'auto',
      policy: { ...LEGACY_TRIAD_POLICY, runPreflight: false, confirmBeforeVerify: false }
    })
    await settle()
    const t1Thread = fx.service.getTeamRun(run.id)!.steps.find((s) => s.id === 'step-t1')!.threadId!
    fx.diff.files = [{ path: 'apps/server/src/a.ts', additions: 3, deletions: 0 }]
    await replyOnThread(harness, t1Thread, '[done] a 完成', { usage: { contextTokens: 120_000 } })
    harness.setTranscriptTurnMeta(t1Thread, { usage: { contextTokens: 120_000 }, completedAt: clock.now })
    const verifyThread = fx.service.getTeamRun(run.id)!.steps.find((s) => s.id === 'step-verify')!.threadId!
    const handle = fx.service.getTeamRun(run.id)!.steps.find((s) => s.id === 'step-t1')!.workerHandle!
    await replyOnThread(harness, verifyThread, `@${handle} [reject] 空指针`)

    expect(harness.clearedThreads).toContain(t1Thread)
    const fix = lastTurnOn(harness, t1Thread)!
    expect(fix.text).toContain('跨 CLI 协同板联动协议')
    expect(fix.text).toContain('空指针')
    expect(fix.text).toContain('本步骤文件当前改动')
    expect(fix.text).toContain('```diff')
    expect(fix.text).not.toMatch(/请接着已有进展|请仅复查最新改动|复用上下文/)
    fx.service.dispose()
  })

  it('keeps the short rework prompt when the context is small and warm (AC-11 control)', async () => {
    const clock = { now: 1_000_000 }
    const repo = makeTriadRepoFixture(tempDirs, {
      taskLines: ['- [ ] **T1** Server A', '  - 修改：`apps/server/src/a.ts`']
    })
    const harness = createMockEngine(repo.root)
    const fx = createTriadService(harness, repo, { now: () => clock.now })
    const run = await fx.service.startTriadAutopilot({
      projectId: 'proj_1',
      planId: fx.planId,
      executionMode: 'auto',
      policy: { ...LEGACY_TRIAD_POLICY, runPreflight: false, confirmBeforeVerify: false }
    })
    await settle()
    const t1Thread = fx.service.getTeamRun(run.id)!.steps.find((s) => s.id === 'step-t1')!.threadId!
    await replyOnThread(harness, t1Thread, '[done] a 完成')
    harness.setTranscriptTurnMeta(t1Thread, { usage: { contextTokens: 10_000 }, completedAt: clock.now - 30_000 })
    const verifyThread = fx.service.getTeamRun(run.id)!.steps.find((s) => s.id === 'step-verify')!.threadId!
    const handle = fx.service.getTeamRun(run.id)!.steps.find((s) => s.id === 'step-t1')!.workerHandle!
    await replyOnThread(harness, verifyThread, `@${handle} [reject] 空指针`)
    expect(harness.clearedThreads).not.toContain(t1Thread)
    const fix = lastTurnOn(harness, t1Thread)!
    expect(fix.text).toContain('[验收打回')
    expect(fix.text).not.toContain('跨 CLI 协同板联动协议')
    fx.service.dispose()
  })
})
