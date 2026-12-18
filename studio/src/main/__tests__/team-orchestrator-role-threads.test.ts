import { afterEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_CROSS_STEP_REUSE_MAX_TOKENS,
  decideRoleThreadHandoff,
  resolveRoleThreadKey
} from '../services/team-orchestrator-service'
import { buildRoleSessionSummaries } from '../../renderer/src/modules/team/team-constants'
import type { TeamRunRecord } from '../../shared/ipc-contract'
import {
  cleanupTempDirs,
  createMockEngine,
  createTriadService,
  makeTriadRepoFixture,
  replyOnThread,
  settle,
  LEGACY_TRIAD_POLICY
} from './helpers/team-orchestrator-harness'

describe('Role-thread reuse & context telemetry', () => {
  const tempDirs: string[] = []
  afterEach(() => cleanupTempDirs(tempDirs))

  it('decideRoleThreadHandoff handles warm reuse, heavy/stale in-place clear, busy overflow, and provider change', () => {
    const now = 2_000_000
    expect(resolveRoleThreadKey({ roleKey: 'implementer', teamSlot: 'implementer' })).toBe('implementer')
    expect(resolveRoleThreadKey({ roleKey: 'dev', teamSlot: 'implementer', owner: 'lead' })).toBe('lead')

    const makeTurn = (idleSec: number, ctx: number) => ({
      createdAt: now - idleSec * 1000,
      completedAt: now - idleSec * 1000,
      usage: { contextTokens: ctx }
    })

    expect(
      decideRoleThreadHandoff({
        threadId: null,
        isBusy: false,
        sameProvider: true,
        lastAssistantTurn: null,
        now
      })
    ).toBe('new_thread')

    expect(
      decideRoleThreadHandoff({
        threadId: 'thr_1',
        isBusy: true,
        sameProvider: true,
        lastAssistantTurn: makeTurn(10, 20_000),
        now
      })
    ).toBe('new_thread')

    expect(
      decideRoleThreadHandoff({
        threadId: 'thr_1',
        isBusy: false,
        sameProvider: false,
        lastAssistantTurn: makeTurn(10, 20_000),
        now
      })
    ).toBe('new_thread')

    expect(
      decideRoleThreadHandoff({
        threadId: 'thr_1',
        isBusy: false,
        sameProvider: true,
        lastAssistantTurn: makeTurn(60, DEFAULT_CROSS_STEP_REUSE_MAX_TOKENS),
        now
      })
    ).toBe('reuse')

    expect(
      decideRoleThreadHandoff({
        threadId: 'thr_1',
        isBusy: false,
        sameProvider: true,
        lastAssistantTurn: makeTurn(60, DEFAULT_CROSS_STEP_REUSE_MAX_TOKENS + 1),
        now
      })
    ).toBe('clear')

    expect(
      decideRoleThreadHandoff({
        threadId: 'thr_1',
        isBusy: false,
        sameProvider: true,
        lastAssistantTurn: makeTurn(301, 20_000),
        now
      })
    ).toBe('clear')
  })

  it('reuses the role primary thread across serial steps when warm and small (without clearing)', async () => {
    const clock = { now: 1_000_000 }
    const repo = makeTriadRepoFixture(tempDirs, {
      taskLines: [
        '- [ ] **T1** 后端接口实现',
        '  - 修改：`apps/server/src/api.ts`',
        '- [ ] **T2** 前端页面联调',
        '  - 依赖：T1',
        '  - 修改：`apps/web/src/page.tsx`'
      ]
    })
    const harness = createMockEngine(repo.root)
    const fx = createTriadService(harness, repo, { now: () => clock.now })
    await fx.service.applyDefaultTeamPreset('proj_1')
    const run = await fx.service.startTriadAutopilot({
      projectId: 'proj_1',
      planId: fx.planId,
      executionMode: 'auto',
      policy: { ...LEGACY_TRIAD_POLICY, runPreflight: false, confirmBeforeVerify: false }
    })
    await settle()

    const t1 = fx.service.getTeamRun(run.id)!.steps.find((s) => s.id === 'step-t1')!
    const t1Thread = t1.threadId!
    expect(fx.service.getTeamRun(run.id)!.roleThreads?.implementer).toBe(t1Thread)

    clock.now += 30_000
    harness.setTranscriptTurnMeta(t1Thread, { usage: { contextTokens: 30_000 }, completedAt: clock.now })
    await replyOnThread(harness, t1Thread, '[done] 后端接口已完成', {
      usage: { inputTokens: 25_000, outputTokens: 2_000, cachedInputTokens: 10_000, contextTokens: 30_000, contextWindow: 1_000_000 }
    })

    const live = fx.service.getTeamRun(run.id)!
    const t2 = live.steps.find((s) => s.id === 'step-t2')!
    expect(t2.status).toBe('running')
    expect(t2.threadId).toBe(t1Thread)
    expect(harness.clearedThreads).not.toContain(t1Thread)
    expect(live.roleThreadHistory?.implementer).toEqual([t1Thread])
    expect(live.threadContextStats?.[t1Thread]?.contextTokens).toBe(30_000)

    const t2Prompt = harness.sentTurns.filter((t) => t.threadId === t1Thread).at(-1)!.text
    expect(t2Prompt).toContain('前端页面联调')
    expect(t2Prompt).not.toContain('[本轮追加')
    fx.service.dispose()
  })

  it('clears the same role thread in-place when prior step context exceeds 140k', async () => {
    const clock = { now: 1_000_000 }
    const repo = makeTriadRepoFixture(tempDirs, {
      taskLines: [
        '- [ ] **T1** 大型后端模块',
        '  - 修改：`apps/server/src/big.ts`',
        '- [ ] **T2** 前端改造',
        '  - 依赖：T1',
        '  - 修改：`apps/web/src/ui.tsx`'
      ]
    })
    const harness = createMockEngine(repo.root)
    const fx = createTriadService(harness, repo, { now: () => clock.now })
    await fx.service.applyDefaultTeamPreset('proj_1')
    const run = await fx.service.startTriadAutopilot({
      projectId: 'proj_1',
      planId: fx.planId,
      executionMode: 'auto',
      policy: { ...LEGACY_TRIAD_POLICY, runPreflight: false, confirmBeforeVerify: false }
    })
    await settle()

    const t1Thread = fx.service.getTeamRun(run.id)!.steps.find((s) => s.id === 'step-t1')!.threadId!
    clock.now += 20_000
    harness.setTranscriptTurnMeta(t1Thread, { usage: { contextTokens: 200_000 }, completedAt: clock.now })
    await replyOnThread(harness, t1Thread, '[done] 大型后端已完成', {
      usage: { inputTokens: 180_000, outputTokens: 15_000, cachedInputTokens: 120_000, contextTokens: 200_000, contextWindow: 1_000_000 }
    })

    const live = fx.service.getTeamRun(run.id)!
    const t2 = live.steps.find((s) => s.id === 'step-t2')!
    expect(t2.threadId).toBe(t1Thread)
    expect(harness.clearedThreads).toContain(t1Thread)
    expect(live.threadContextStats?.[t1Thread]?.contextTokens).toBe(0)
    expect(live.boardMessages.some((m) => m.content.includes('同对话已清空上下文后承接下一步'))).toBe(true)

    const t2Prompt = harness.sentTurns.filter((t) => t.threadId === t1Thread).at(-1)!.text
    expect(t2Prompt).toContain('前端改造')
    expect(t2Prompt).not.toContain('[本轮追加')
    fx.service.dispose()
  })

  it('spawns an overflow thread when the same role runs two parallel steps concurrently', async () => {
    const repo = makeTriadRepoFixture(tempDirs, {
      taskLines: [
        '- [ ] **T1** 模块 A',
        '  - 修改：`apps/server/src/a.ts`',
        '- [ ] **T2** 模块 B',
        '  - 修改：`apps/server/src/b.ts`'
      ]
    })
    const harness = createMockEngine(repo.root)
    const fx = createTriadService(harness, repo)
    await fx.service.applyDefaultTeamPreset('proj_1')
    const run = await fx.service.startTriadAutopilot({
      projectId: 'proj_1',
      planId: fx.planId,
      executionMode: 'auto',
      policy: { ...LEGACY_TRIAD_POLICY, runPreflight: false, confirmBeforeVerify: false }
    })
    await settle()

    const live = fx.service.getTeamRun(run.id)!
    const t1 = live.steps.find((s) => s.id === 'step-t1')!
    const t2 = live.steps.find((s) => s.id === 'step-t2')!
    expect(t1.status).toBe('running')
    expect(t2.status).toBe('running')
    expect(t1.threadId).toBeTruthy()
    expect(t2.threadId).toBeTruthy()
    expect(t2.threadId).not.toBe(t1.threadId)
    expect(live.roleThreads?.implementer).toBe(t1.threadId)
    expect(live.roleThreadHistory?.implementer).toEqual([t1.threadId, t2.threadId])
    fx.service.dispose()
  })

  it('buildRoleSessionSummaries aggregates 3 roles with context watermarks, extra threads, and token totals', () => {
    const run = {
      id: 'team_test',
      projectId: 'proj_1',
      sourceThreadId: null,
      coordinatorThreadId: 'thr_lead',
      coordinatorProvider: 'antigravity',
      coordinatorModelId: 'gemini-4-neon',
      coordinatorEffort: 'high',
      coordinatorUsage: {
        inputTokens: 60_000,
        outputTokens: 10_000,
        cachedInputTokens: 30_000,
        totalTokens: 70_000,
        turns: 1,
        latestContextTokens: 70_000,
        contextWindow: 1_000_000
      },
      roleThreads: { lead: 'thr_lead', implementer: 'thr_impl', tester: 'thr_test' },
      roleThreadHistory: { lead: ['thr_lead', 'thr_lead_2'], implementer: ['thr_impl'], tester: ['thr_test'] },
      threadContextStats: {
        thr_lead: { contextTokens: 70_000, contextWindow: 1_000_000, updatedAt: 100 },
        thr_impl: { contextTokens: 115_000, contextWindow: 1_000_000, updatedAt: 200 },
        thr_test: { contextTokens: 0, contextWindow: 1_000_000, updatedAt: 300 }
      },
      userPrompt: 'test',
      title: 'Test Run',
      summary: '',
      kind: 'feature',
      priority: 'p1',
      status: 'running',
      steps: [
        {
          id: 's1',
          order: 1,
          title: '后端',
          description: '',
          roleKey: 'implementer',
          roleName: '后端开发',
          teamSlot: 'implementer',
          provider: 'antigravity',
          modelId: 'gemini-4-neon',
          effort: 'medium',
          dependsOn: [],
          targetFiles: [],
          acceptanceCriteria: '',
          enabled: true,
          status: 'completed',
          threadId: 'thr_impl',
          workItemStepId: null,
          summary: '',
          error: null,
          startedAt: 100,
          completedAt: 1100,
          durationMs: 1000,
          changedFiles: [],
          usage: { inputTokens: 100_000, outputTokens: 20_000, cachedInputTokens: 80_000, totalTokens: 120_000, turns: 1 }
        },
        {
          id: 's2',
          order: 2,
          title: '前端',
          description: '',
          roleKey: 'implementer',
          roleName: '前端开发',
          teamSlot: 'implementer',
          provider: 'antigravity',
          modelId: 'gemini-4-neon',
          effort: 'medium',
          dependsOn: ['s1'],
          targetFiles: [],
          acceptanceCriteria: '',
          enabled: true,
          status: 'running',
          threadId: 'thr_impl',
          workItemStepId: null,
          summary: '',
          error: null,
          startedAt: 1200,
          completedAt: null,
          durationMs: null,
          changedFiles: [],
          usage: { inputTokens: 50_000, outputTokens: 5_000, cachedInputTokens: 40_000, totalTokens: 55_000, turns: 1 }
        },
        {
          id: 's3',
          order: 3,
          title: '验收',
          description: '',
          roleKey: 'tester',
          roleName: '测试',
          teamSlot: 'tester',
          provider: 'antigravity',
          modelId: 'gemini-4-hydrogen',
          effort: 'low',
          dependsOn: ['s2'],
          targetFiles: [],
          acceptanceCriteria: '',
          enabled: true,
          status: 'pending',
          threadId: 'thr_test',
          workItemStepId: null,
          summary: '',
          error: null,
          startedAt: null,
          completedAt: null,
          durationMs: null,
          changedFiles: []
        }
      ],
      boardMessages: [],
      pendingApproval: null,
      planId: null,
      workItemId: null,
      baseCommit: null,
      finalCommit: null,
      changedFiles: [],
      error: null,
      createdAt: 0,
      startedAt: 0,
      completedAt: null,
      updatedAt: 0
    } as unknown as TeamRunRecord

    const summaries = buildRoleSessionSummaries(run)
    expect(summaries.map((r) => r.roleKey)).toEqual(['lead', 'implementer', 'tester'])

    const lead = summaries[0]!
    expect(lead.primaryThreadId).toBe('thr_lead')
    expect(lead.extraThreadIds).toEqual(['thr_lead_2'])
    expect(lead.usage.totalTokens).toBe(70_000)
    expect(lead.latestContextTokens).toBe(70_000)

    const impl = summaries[1]!
    expect(impl.roleName).toBe('实施')
    expect(impl.primaryThreadId).toBe('thr_impl')
    expect(impl.extraThreadIds).toEqual([])
    expect(impl.usage.totalTokens).toBe(175_000)
    expect(impl.usage.turns).toBe(2)
    expect(impl.latestContextTokens).toBe(115_000)
    expect(impl.completedStepCount).toBe(1)
    expect(impl.totalStepCount).toBe(2)
    expect(impl.status).toBe('running')

    const tester = summaries[2]!
    expect(tester.latestContextTokens).toBe(0)
    expect(tester.status).toBe('idle')
  })
})
