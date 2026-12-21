import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  GUIDED_COMPILE_ONLY_PREFIXES,
  splitGuidedVerifyCommands
} from '../services/guided-plan-helper'
import { PlanFileSyncService, type PlanSyncRepository } from '../services/plan-file-sync'
import { importPlanFileWithSync, importPlanMarkdownWithSync } from '../services/plan-import-bridge'
import { TeamCollabStore } from '../services/team-collab-store'
import { isSafeVerifyCommand, TeamOrchestratorService } from '../services/team-orchestrator-service'
import { createMockEngine, replyOnThread } from './helpers/team-orchestrator-harness'

function createBridge(harness: ReturnType<typeof createMockEngine>) {
  const repo: PlanSyncRepository = {
    getProject: (pid) => harness.engine.getProject(pid),
    listPlans: (pid) => Array.from(harness.plans.values()).filter((p) => p.projectId === pid),
    getPlan: (planId) => harness.plans.get(planId) ?? null,
    getPlanBySourcePath: (pid, sourcePath) =>
      Array.from(harness.plans.values()).find(
        (p) => p.projectId === pid && p.sourcePath === sourcePath
      ) ?? null,
    createPlan: (input) => harness.engine.createPlan(input),
    updatePlan: (planId, patch) => harness.engine.updatePlan!(planId, patch),
    listWorkItemsByPlan: (pid, planId) => harness.engine.listWorkItems!(pid, { planId }),
    listWorkItemsByProject: (pid) => harness.engine.listWorkItems!(pid),
    createWorkItem: (input) => harness.engine.createWorkItem(input),
    updateWorkItem: (wiId, patch) => harness.engine.updateWorkItem(wiId, patch),
    createWorkItemStep: (input) => harness.engine.createWorkItemStep(input),
    updateWorkItemStep: (stepId, patch) => harness.engine.updateWorkItemStep(stepId, patch)
  }
  const planSyncService = new PlanFileSyncService({ repo })
  vi.spyOn(planSyncService, 'watchProjectPlans').mockResolvedValue(undefined)
  const deps = {
    engine: {
      getProject: (pid: string) => harness.engine.getProject(pid),
      getPlan: (planId: string) => harness.plans.get(planId) ?? null,
      updatePlan: (planId: string, patch: Parameters<NonNullable<typeof harness.engine.updatePlan>>[1]) =>
        harness.engine.updatePlan!(planId, patch),
      listSpecPackages: (pid: string) => harness.engine.listSpecPackages!(pid),
      createSpecPackage: (input: Parameters<NonNullable<typeof harness.engine.createSpecPackage>>[0]) =>
        harness.engine.createSpecPackage!(input),
      updateSpecPackage: (
        id: string,
        patch: Parameters<NonNullable<typeof harness.engine.updateSpecPackage>>[1]
      ) => harness.engine.updateSpecPackage!(id, patch)
    },
    planSyncService,
    emitWorkEvent: () => {},
    emitPmEvent: () => {}
  }
  return {
    importPlanFile: (projectId: string, relPath: string, options?: Parameters<typeof importPlanFileWithSync>[3]) =>
      importPlanFileWithSync(deps, projectId, relPath, options),
    importPlanMarkdown: (
      projectId: string,
      bundle: Parameters<typeof importPlanMarkdownWithSync>[2],
      options?: Parameters<typeof importPlanMarkdownWithSync>[3]
    ) => importPlanMarkdownWithSync(deps, projectId, bundle, options)
  }
}

describe('Guided implementation & testing role split + smoke_only path (T7, AC-17, AC-18, AC-27)', () => {
  const tempDirs: string[] = []
  const makeDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'wb-guided-roles-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function seedRoles(harness: ReturnType<typeof createMockEngine>, store: TeamCollabStore): void {
    harness.engine.upsertProjectRole({
      projectId: 'proj_1',
      roleKey: 'lead',
      name: '主控',
      provider: 'claude',
      modelId: 'opus',
      enabled: true
    })
    store.upsertRoleConfig({ projectId: 'proj_1', roleKey: 'lead', teamSlot: 'coordinator' })

    harness.engine.upsertProjectRole({
      projectId: 'proj_1',
      roleKey: 'implementer',
      name: '研发实施',
      provider: 'codex',
      modelId: 'gpt-5-codex',
      enabled: true
    })
    store.upsertRoleConfig({ projectId: 'proj_1', roleKey: 'implementer', teamSlot: 'implementer' })

    harness.engine.upsertProjectRole({
      projectId: 'proj_1',
      roleKey: 'tester',
      name: '测试角色',
      provider: 'antigravity',
      modelId: 'gemini-4-neon',
      enabled: true
    })
    store.upsertRoleConfig({ projectId: 'proj_1', roleKey: 'tester', teamSlot: 'tester' })
  }

  function seedFlowAChat(harness: ReturnType<typeof createMockEngine>, planMd: string) {
    const chat = harness.engine.createThread({
      projectId: 'proj_1',
      title: '订单导出交付',
      provider: 'claude',
      modelId: 'opus'
    })
    harness.setThreadTurns(chat.id, [
      {
        id: 'u1',
        threadId: chat.id,
        seq: 1,
        role: 'user',
        status: 'completed',
        provider: 'claude',
        modelId: 'opus',
        effort: 'high',
        userText: '帮我规划这个改动',
        attachments: [],
        usage: null,
        createdAt: 100,
        completedAt: 100,
        durationMs: 0,
        items: []
      },
      {
        id: 'a1',
        threadId: chat.id,
        seq: 2,
        role: 'assistant',
        status: 'completed',
        provider: 'claude',
        modelId: 'opus',
        effort: 'high',
        userText: '',
        attachments: [],
        usage: null,
        createdAt: 110,
        completedAt: 120,
        durationMs: 10,
        items: [
          {
            id: 'p1',
            turnId: 'a1',
            seq: 1,
            kind: 'plan',
            text: planMd,
            meta: { source: 'claude_exit_plan', markdown: planMd },
            plan: { source: 'claude_exit_plan', markdown: planMd },
            status: 'completed',
            updatedAt: 120
          }
        ]
      }
    ])
    return chat
  }

  it('filters guided gate commands to compile-only prefixes and hands test commands to tester context (T7.2, AC-17)', () => {
    expect(GUIDED_COMPILE_ONLY_PREFIXES).toContain('pnpm typecheck')
    expect(GUIDED_COMPILE_ONLY_PREFIXES).toContain('tsc')

    const commands = [
      'pnpm typecheck',
      'pnpm build',
      'pnpm lint',
      'pnpm test',
      'vitest run',
      'pytest',
      'cargo check',
      'cargo test',
      'go vet ./...',
      'go test ./...'
    ]
    const split = splitGuidedVerifyCommands(commands, (c) => isSafeVerifyCommand(c))
    expect(split.compileCommands).toEqual([
      'pnpm typecheck',
      'pnpm build',
      'pnpm lint',
      'cargo check',
      'go vet ./...'
    ])
    expect(split.testCommands).toEqual([
      'pnpm test',
      'vitest run',
      'pytest',
      'cargo test',
      'go test ./...'
    ])
  })

  it('runs Flow A with tester policy: parallel tester cases (no test_cases_gate), compile-only gate, Join Barrier, rejection loop -> returned, and final pass -> archived (AC-17, AC-18)', async () => {
    const dataDir = makeDir()
    const repoDir = makeDir()
    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    seedRoles(harness, store)
    const bridge = createBridge(harness)
    const ranGateCommands: string[] = []

    const planMd = [
      '# 订单导出改造',
      '',
      '## 实施步骤',
      '- [ ] 修改 `src/export.ts` 实现导出',
      '- [ ] 修改 `src/ui.tsx` 绑定按钮',
      '',
      '## 冒烟测试清单',
      '- [ ] 运行 `pnpm typecheck` 与 `pnpm test` 验证'
    ].join('\n')
    const chat = seedFlowAChat(harness, planMd)

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: vi.fn().mockResolvedValue('base_t7'),
        getWorkingDiffStats: vi
          .fn()
          .mockResolvedValue([{ path: 'src/export.ts', additions: 30, deletions: 2 }])
      },
      commandRunner: async (_cwd, cmd) => {
        ranGateCommands.push(cmd)
        return { exitCode: 0, output: 'ok', durationMs: 5 }
      },
      importPlanFile: bridge.importPlanFile,
      importPlanMarkdown: bridge.importPlanMarkdown,
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const run = await service.startGuidedDev({
      projectId: 'proj_1',
      sourceThreadId: chat.id,
      executionMode: 'auto'
    })

    // 1. Cold read
    const coldTurn = harness.sentTurns[0]!
    await replyOnThread(
      harness,
      coldTurn.threadId,
      '```cold-read\n{"understanding":"ok","questions":[{"id":"Q1","text":"要 BOM 吗"}],"risks":[],"suggestions":[],"readyAsIs":false}\n```'
    )

    // 2. Lead freeze with tester policy
    const freezeTurn = harness.sentTurns[1]!
    const frozenImpl = [
      '---',
      'title: 订单导出改造',
      'spec: export.md',
      'accept: export-accept.md',
      'impl_status: not_started',
      'revision: 1',
      '---',
      '# 订单导出改造 · 实施任务',
      '- [ ] T1 [P1] 后端导出服务',
      '  - 修改：`src/export.ts`',
      '- [ ] T2 [P1] 前端导出按钮',
      '  - 修改：`src/ui.tsx`',
      '- [ ] T3 [P1] 路由接入',
      '  - 修改：`src/routes.ts`',
      '',
      '## 冒烟测试清单',
      '- [ ] 运行 `pnpm typecheck` 和 `pnpm test`'
    ].join('\n')
    await replyOnThread(
      harness,
      freezeTurn.threadId,
      [
        '```lead-freeze',
        JSON.stringify({
          verdict: 'freeze',
          summary: '已冻结三项任务',
          answers: [{ id: 'Q1', text: '需要 UTF-8 BOM' }],
          changes: ['补充路由接入任务'],
          testPolicy: 'tester',
          testPolicyReason: '3 个核心任务，需测试角色验收'
        }),
        '```',
        '```frozen-impl',
        frozenImpl,
        '```'
      ].join('\n')
    )

    const afterFreeze = service.getTeamRun(run.id)!
    expect(afterFreeze.guidedTestPolicy).toBe('tester')
    expect(afterFreeze.steps).toHaveLength(2)
    expect(afterFreeze.steps.find((s) => s.id === 'step_verify')?.roleKey).toBe('tester')
    expect(afterFreeze.steps.find((s) => s.id === 'step_impl')?.verifyCommands).toEqual([
      'pnpm typecheck'
    ])
    expect(afterFreeze.steps.find((s) => s.id === 'step_verify')?.description).toContain('pnpm test')

    // Parallel turns: tester_cases (antigravity, read_only) + step_impl (codex, cold-read thread, auto)
    await vi.waitFor(() => {
      expect(
        harness.sentTurns.find((t) => t.provider === 'antigravity' && t.executionMode === 'plan')
      ).toBeTruthy()
      expect(
        harness.sentTurns.find(
          (t) => t.threadId === coldTurn.threadId && t.executionMode === 'default'
        )
      ).toBeTruthy()
    })
    const testerCasesTurn = harness.sentTurns.find(
      (t) => t.provider === 'antigravity' && t.executionMode === 'plan'
    )!
    const implTurn = harness.sentTurns.find(
      (t) => t.threadId === coldTurn.threadId && t.executionMode === 'default'
    )!
    expect(testerCasesTurn).toBeTruthy()
    expect(testerCasesTurn.permissionMode).toBe('read_only')
    expect(testerCasesTurn.text).toContain('pnpm test')

    // T7.1 implementer prompt assertions
    expect(implTurn).toBeTruthy()
    expect(implTurn.text).toContain('实施期间不写也不跑测试；全部完成后编译和冒烟一次，失败只重跑失败项')
    expect(implTurn.text).toContain('把对应的 `- [ ]` 改成 `- [x]`')
    expect(implTurn.text).toContain('需要 UTF-8 BOM')
    expect(implTurn.text).toContain('补充路由接入任务')

    // 3. Implementer finishes BEFORE tester finishes cases -> Join Barrier holds, NO test_cases_gate!
    await replyOnThread(harness, implTurn.threadId, '[done] 完成三项任务并编译冒烟通过')
    expect(ranGateCommands).toEqual(['pnpm typecheck'])
    const waitingJoin = service.getTeamRun(run.id)!
    expect(waitingJoin.pendingApproval).toBeNull()
    expect(waitingJoin.steps.find((s) => s.id === 'step_verify')?.status).toBe('pending')

    // 4. Tester finishes writing cases -> writes -accept.md + imports into SpecPackage -> launches step_verify (auto, no verify_gate!)
    await replyOnThread(
      harness,
      testerCasesTurn.threadId,
      '### AC-01 [导出][P0] CSV 含 UTF-8 BOM\n- 预期结果：BOM 正确\n### AC-02 [导出][P1] 按钮可点击\n- 预期结果：触发下载'
    )
    const duringVerify = service.getTeamRun(run.id)!
    expect(duringVerify.guidedTestCases?.status).toBe('ready')
    expect(duringVerify.guidedBundle?.acceptPath).toBeTruthy()
    expect(existsSync(join(repoDir, duringVerify.guidedBundle!.acceptPath!))).toBe(true)
    expect(harness.specPackages.get(duringVerify.specPackageId!)?.testMd).toContain('AC-01')
    expect(harness.specPackages.get(duringVerify.specPackageId!)?.stage).toBe('testing')
    expect(harness.workItems.get(duringVerify.workItemId!)?.status).toBe('in_review')

    const verifyTurn1 = harness.sentTurns[harness.sentTurns.length - 1]!
    expect(verifyTurn1.provider).toBe('antigravity')
    expect(verifyTurn1.text).toContain('AC-01')

    // 5. Tester rejects AC-01 -> startVerifyTriage + syncGuidedBoardPhase('returned') -> impl_status: returned
    await replyOnThread(
      harness,
      verifyTurn1.threadId,
      '[ac:AC-01:failed] 缺少 UTF-8 BOM\n[ac:AC-02:passed] 按钮正常\n@impl [reject] AC-01 未通过'
    )
    const specAfterReject = readFileSync(join(repoDir, duringVerify.guidedBundle!.specPath!), 'utf8')
    expect(specAfterReject).toContain('handoff_status: accepting')
    expect(specAfterReject).toContain('impl_status: returned')
    expect(harness.workItems.get(duringVerify.workItemId!)?.status).toBe('in_progress')

    // Lead triage routes fix to implementer with retestAcs: ['AC-01']
    const triageTurn = harness.sentTurns[harness.sentTurns.length - 1]!
    await replyOnThread(
      harness,
      triageTurn.threadId,
      '```verify-triage\n{"rootCause":"缺少 BOM","fixPlan":"在 export.ts 头部写入 \\uFEFF","needsHumanDecision":false,"retestAcs":["AC-01"]}\n```'
    )
    const fixTurn = harness.sentTurns[harness.sentTurns.length - 1]!
    await replyOnThread(harness, fixTurn.threadId, '[done] 已补充 UTF-8 BOM')

    // Tester retests ONLY AC-01 and passes -> run completes, SpecPackage archived, WorkItem done!
    const retestTurn = harness.sentTurns[harness.sentTurns.length - 1]!
    expect(retestTurn.text).toContain('AC-01')
    await replyOnThread(harness, retestTurn.threadId, '[ac:AC-01:passed] BOM 正确\n[done] 复测通过')

    const finished = service.getTeamRun(run.id)!
    expect(finished.status).toBe('completed')
    expect(harness.workItems.get(finished.workItemId!)?.status).toBe('done')
    expect(harness.plans.get(finished.planId!)?.status).toBe('done')
    expect(harness.specPackages.get(finished.specPackageId!)?.stage).toBe('archived')
    expect(readFileSync(join(repoDir, finished.guidedBundle!.specPath!), 'utf8')).toContain(
      'handoff_status: done'
    )

    service.dispose()
  })

  it('runs Flow A with smoke_only policy: zero tester turns, no step_verify, no -accept.md, ends in_review/accepting, and board accept archives SpecPackage (T7.7, AC-27)', async () => {
    const dataDir = makeDir()
    const repoDir = makeDir()
    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    seedRoles(harness, store)
    const bridge = createBridge(harness)

    const chat = seedFlowAChat(
      harness,
      '# 调整按钮文案\n\n- [ ] 修改 `src/Btn.tsx` 文案'
    )

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: vi.fn().mockResolvedValue('base_smoke'),
        getWorkingDiffStats: vi
          .fn()
          .mockResolvedValue([{ path: 'src/Btn.tsx', additions: 2, deletions: 2 }])
      },
      importPlanFile: bridge.importPlanFile,
      importPlanMarkdown: bridge.importPlanMarkdown,
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const run = await service.startGuidedDev({
      projectId: 'proj_1',
      sourceThreadId: chat.id,
      executionMode: 'auto'
    })

    await replyOnThread(
      harness,
      harness.sentTurns[0]!.threadId,
      '```cold-read\n{"understanding":"只改文案","questions":[],"risks":[],"suggestions":[],"readyAsIs":true}\n```'
    )

    const freezeTurn = harness.sentTurns[1]!
    await replyOnThread(
      harness,
      freezeTurn.threadId,
      [
        '```lead-freeze',
        JSON.stringify({
          verdict: 'freeze',
          summary: '仅改 1 个文件的文案',
          answers: [],
          changes: [],
          testPolicy: 'smoke_only',
          testPolicyReason: '单文件文案微调，无风险'
        }),
        '```',
        '```frozen-impl',
        '---\ntitle: 调整按钮文案\n---\n# 调整按钮文案 · 实施任务\n- [ ] T1 [P2] 修改按钮文案\n  - 修改：`src/Btn.tsx`',
        '```'
      ].join('\n')
    )

    const afterFreeze = service.getTeamRun(run.id)!
    expect(afterFreeze.guidedTestPolicy).toBe('smoke_only')
    expect(afterFreeze.steps).toHaveLength(1)
    expect(afterFreeze.steps.find((s) => s.stepKind === 'verify')).toBeUndefined()
    // ZERO tester turns sent
    expect(harness.sentTurns.filter((t) => t.provider === 'antigravity')).toHaveLength(0)

    // Implementer finishes [done]
    const implTurn = harness.sentTurns[2]!
    await replyOnThread(harness, implTurn.threadId, '[done] 文案已调整并冒烟通过')

    const completed = service.getTeamRun(run.id)!
    expect(completed.status).toBe('completed')
    expect(completed.verifyOutcome).toBe('unverified')
    expect(harness.workItems.get(completed.workItemId!)?.status).toBe('in_review')
    expect(harness.specPackages.get(completed.specPackageId!)?.stage).toBe('testing')
    expect(readFileSync(join(repoDir, completed.guidedBundle!.specPath!), 'utf8')).toContain(
      'handoff_status: accepting'
    )
    expect(existsSync(join(repoDir, completed.guidedBundle!.acceptPath!))).toBe(false)
    expect(completed.boardMessages.some((m) => m.content.includes('小改动 · 仅冒烟'))).toBe(true)
    expect(harness.sentTurns.filter((t) => t.provider === 'antigravity')).toHaveLength(0)

    // User clicks accept on Kanban board -> onWorkItemAccepted -> recordExternalDeliveryChangeLog -> archived & done!
    await service.handleWorkItemAccepted(completed.workItemId!)
    expect(readFileSync(join(repoDir, completed.guidedBundle!.specPath!), 'utf8')).toContain(
      'handoff_status: done'
    )
    expect(harness.specPackages.get(completed.specPackageId!)?.stage).toBe('archived')
    expect(harness.plans.get(completed.planId!)?.status).toBe('done')
    expect(harness.workItems.get(completed.workItemId!)?.status).toBe('done')

    service.dispose()
  })
})
