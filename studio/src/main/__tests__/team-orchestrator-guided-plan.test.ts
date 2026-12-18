import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TeamCollabStore } from '../services/team-collab-store'
import { TeamOrchestratorService } from '../services/team-orchestrator-service'
import { createMockEngine } from './helpers/team-orchestrator-harness'

describe('TeamOrchestratorService /dev Guided Plan Multi-Role Flow', () => {
  const tempDirs: string[] = []
  const makeDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'wb-guided-plan-test-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function seedProjectRoles(
    harness: ReturnType<typeof createMockEngine>,
    store: TeamCollabStore
  ): void {
    harness.engine.upsertProjectRole({
      projectId: 'proj_1',
      roleKey: 'lead',
      name: '主控',
      provider: 'claude',
      modelId: 'opus',
      enabled: true
    })
    store.upsertRoleConfig({
      projectId: 'proj_1',
      roleKey: 'lead',
      teamSlot: 'coordinator',
      effort: 'xhigh'
    })

    harness.engine.upsertProjectRole({
      projectId: 'proj_1',
      roleKey: 'implementer',
      name: '实施',
      provider: 'codex',
      modelId: 'gpt-5-codex',
      enabled: true
    })
    store.upsertRoleConfig({
      projectId: 'proj_1',
      roleKey: 'implementer',
      teamSlot: 'implementer',
      effort: 'high'
    })

    harness.engine.upsertProjectRole({
      projectId: 'proj_1',
      roleKey: 'tester',
      name: '测试',
      provider: 'antigravity',
      modelId: 'gemini-4-neon',
      enabled: true
    })
    store.upsertRoleConfig({
      projectId: 'proj_1',
      roleKey: 'tester',
      teamSlot: 'tester',
      effort: 'medium'
    })
  }

  it('orchestrates /dev with coordinator planner: extracts conversation digest -> Plan -> inline revise -> approve -> parallel test cases -> join -> verify', async () => {
    const dataDir = makeDir()
    const repoDir = makeDir()
    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    seedProjectRoles(harness, store)
    store.upsertProjectSettings({
      projectId: 'proj_1',
      defaultExecutionMode: 'auto'
    })

    const mainChat = harness.engine.createThread({
      projectId: 'proj_1',
      title: '订单导出需求讨论',
      provider: 'antigravity',
      modelId: 'gemini-4-neon',
      effort: 'high',
      threadKind: 'chat'
    })
    harness.setThreadTurns(mainChat.id, [
      {
        id: 'u1',
        threadId: mainChat.id,
        seq: 1,
        role: 'user',
        status: 'completed',
        provider: 'antigravity',
        modelId: 'gemini-4-neon',
        effort: 'high',
        userText: '我们需要在订单页加个导出 CSV 功能',
        attachments: [],
        usage: null,
        createdAt: 100,
        completedAt: 100,
        durationMs: 0,
        items: []
      },
      {
        id: 'a1',
        threadId: mainChat.id,
        seq: 2,
        role: 'assistant',
        status: 'completed',
        provider: 'antigravity',
        modelId: 'gemini-4-neon',
        effort: 'high',
        userText: '',
        attachments: [],
        usage: null,
        createdAt: 110,
        completedAt: 120,
        durationMs: 10,
        items: [
          {
            id: 'i1',
            turnId: 'a1',
            seq: 1,
            kind: 'text',
            text: '好的，已核对：需要带 UTF-8 BOM 并支持筛选条件。',
            status: 'completed',
            meta: null,
            updatedAt: 120
          }
        ]
      }
    ])

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: vi.fn().mockResolvedValue('base111'),
        getWorkingDiffStats: vi
          .fn()
          .mockResolvedValue([{ path: 'src/main/export.ts', additions: 42, deletions: 3 }])
      },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    // 1. User triggers `/dev --by=lead` from main chat -> coordinator executes Plan mode
    const planningRun = await service.startGuidedDev({
      projectId: 'proj_1',
      sourceThreadId: mainChat.id,
      plannerRole: 'coordinator',
      supplement: '优先确保大列表不阻塞主进程'
    })

    expect(planningRun.flowKind).toBe('guided_plan')
    expect(planningRun.status).toBe('planning')
    expect(planningRun.guidedPlannerRole).toBe('coordinator')
    expect(planningRun.planStorageMode).toBe('repo_and_db')
    expect(harness.workItems.get(planningRun.workItemId!)?.status).toBe('planning')

    const planTurn = harness.sentTurns[0]!
    expect(planTurn).toMatchObject({
      threadId: planningRun.guidedPlannerThreadId,
      provider: 'claude',
      modelId: 'opus',
      effort: 'xhigh',
      executionMode: 'plan',
      permissionMode: 'read_only',
      persistPreference: false
    })
    expect(planTurn.text).toContain('我们需要在订单页加个导出 CSV 功能')
    expect(planTurn.text).toContain('优先确保大列表不阻塞主进程')

    // 2. Coordinator outputs first plan -> syncs .coding/plans + PM SpecPackage(stage: 'plan') -> pauses in awaiting_run
    harness.setTranscriptReply(
      planTurn.threadId,
      [
        '# 订单异步导出实施计划',
        '',
        '## 实施步骤',
        '- [ ] 在 `src/main/export.ts` 实现导出队列',
        '',
        '## 冒烟测试清单',
        '- [ ] 启动导出并下载 CSV 文件成功'
      ].join('\n')
    )
    harness.emitEvent({
      type: 'turn.completed',
      threadId: planTurn.threadId,
      turnId: planTurn.turnId,
      status: 'completed',
      durationMs: 25,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    const awaitingApproval = service.getTeamRun(planningRun.id)!
    expect(awaitingApproval.status).toBe('awaiting_run')
    expect(awaitingApproval.guidedPlanRevisionCount).toBe(1)
    expect(awaitingApproval.guidedTestCases).toBeNull()
    expect(awaitingApproval.steps).toHaveLength(1)
    expect(awaitingApproval.steps[0]?.id).toBe('step_impl')
    expect(awaitingApproval.triadBundle?.specPath).toBeTruthy()
    expect(awaitingApproval.triadBundle?.implPath).toBeTruthy()
    expect(existsSync(join(repoDir, awaitingApproval.triadBundle!.specPath!))).toBe(true)
    expect(existsSync(join(repoDir, awaitingApproval.triadBundle!.implPath!))).toBe(true)

    const specPkg1 = harness.specPackages.get(awaitingApproval.specPackageId!)!
    expect(specPkg1.stage).toBe('plan')
    expect(harness.workItems.get(awaitingApproval.workItemId!)?.status).toBe('todo')

    // 3. User requests inline revision -> updates SAME SpecPackage, PlanRecord, WorkItem & .coding/plans files in place
    const revisingRun = await service.reviseGuidedPlan({
      runId: awaitingApproval.id,
      feedback: '请补充 UTF-8 BOM 头写入步骤'
    })
    expect(revisingRun?.status).toBe('planning')
    const revTurn = harness.sentTurns[1]!
    expect(revTurn).toMatchObject({
      threadId: awaitingApproval.guidedPlannerThreadId,
      executionMode: 'plan',
      permissionMode: 'read_only',
      persistPreference: false
    })
    expect(revTurn.text).toContain('请补充 UTF-8 BOM 头写入步骤')

    harness.setTranscriptReply(
      revTurn.threadId,
      [
        '# 订单异步导出实施计划',
        '',
        '## 实施步骤',
        '- [ ] 在 `src/main/export.ts` 实现导出队列并写入 UTF-8 BOM',
        '',
        '## 冒烟测试清单',
        '- [ ] 启动导出并下载 CSV 文件成功'
      ].join('\n')
    )
    harness.emitEvent({
      type: 'turn.completed',
      threadId: revTurn.threadId,
      turnId: revTurn.turnId,
      status: 'completed',
      durationMs: 20,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    const revised = service.getTeamRun(planningRun.id)!
    expect(revised.status).toBe('awaiting_run')
    expect(revised.guidedPlanRevisionCount).toBe(2)
    expect(revised.specPackageId).toBe(awaitingApproval.specPackageId)
    expect(revised.planId).toBe(awaitingApproval.planId)
    expect(revised.triadBundle?.implPath).toBe(awaitingApproval.triadBundle?.implPath)
    expect(readFileSync(join(repoDir, revised.triadBundle!.implPath!), 'utf8')).toContain('UTF-8 BOM')
    expect(harness.specPackages.size).toBe(1)

    // 4. User approves revised plan -> SpecPackage shifts to 'implementing', implementer launches, guidedTestCases = 'pending'
    const started = (await service.approveAndRunTeamPlan(revised.id))!
    expect(started.status).toBe('running')
    expect(started.guidedTestCases?.status).toBe('pending')
    expect(harness.specPackages.get(started.specPackageId!)?.stage).toBe('implementing')
    expect(harness.workItems.get(started.workItemId!)?.status).toBe('in_progress')

    const implTurn = harness.sentTurns[2]!
    expect(implTurn).toMatchObject({
      provider: 'codex',
      modelId: 'gpt-5-codex',
      effort: 'high',
      executionMode: 'default',
      persistPreference: false
    })

    // 5. While implementer runs, user answers YES to write test cases -> coordinator runs read-only in parallel & step_verify is appended
    const afterWriteChoice = await service.respondGuidedTestCases({
      runId: started.id,
      decision: 'write',
      note: '重点测大文件超时与编码'
    })
    expect(afterWriteChoice?.guidedTestCases?.status).toBe('writing')
    expect(afterWriteChoice?.steps).toHaveLength(2)
    expect(afterWriteChoice?.steps.find((s) => s.stepKind === 'verify')).toBeTruthy()

    const tcTurn = harness.sentTurns[3]!
    expect(tcTurn).toMatchObject({
      provider: 'claude',
      modelId: 'opus',
      effort: 'xhigh',
      executionMode: 'plan',
      permissionMode: 'read_only',
      persistPreference: false
    })

    // 6. Implementer + smoke finishes before coordinator finishes writing -> Join Barrier holds!
    harness.setTranscriptReply(
      implTurn.threadId,
      '[done] 已完成导出队列与 BOM 写入，并通过本地冒烟验证（导出 500 行耗时 12ms）'
    )
    harness.emitEvent({
      type: 'turn.completed',
      threadId: implTurn.threadId,
      turnId: implTurn.turnId,
      status: 'completed',
      durationMs: 30,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    const waitingJoin = service.getTeamRun(started.id)!
    expect(waitingJoin.steps.find((s) => s.stepKind === 'implement')?.status).toBe('completed')
    expect(waitingJoin.steps.find((s) => s.stepKind === 'verify')?.status).toBe('pending')
    expect(harness.sentTurns).toHaveLength(4)

    // 7. Coordinator finishes test cases -> writes -accept.md + SpecPackage.testMd -> in auto mode tester starts immediately!
    harness.setTranscriptReply(
      tcTurn.threadId,
      [
        '### AC-01 [导出][P0] 中文表头编码正常',
        '- 预期结果：含 UTF-8 BOM',
        '### AC-02 [导出][P1] 大文件异步任务不超时',
        '- 预期结果：返回下载链接'
      ].join('\n')
    )
    harness.emitEvent({
      type: 'turn.completed',
      threadId: tcTurn.threadId,
      turnId: tcTurn.turnId,
      status: 'completed',
      durationMs: 25,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    const afterJoin = service.getTeamRun(started.id)!
    expect(afterJoin.guidedTestCases?.status).toBe('ready')
    expect(afterJoin.guidedTestCases?.acceptPath).toBeTruthy()
    expect(existsSync(join(repoDir, afterJoin.guidedTestCases!.acceptPath!))).toBe(true)
    expect(harness.specPackages.get(started.specPackageId!)?.testMd).toContain('AC-01')
    expect(harness.specPackages.get(started.specPackageId!)?.stage).toBe('testing')

    const verifyTurn = harness.sentTurns[4]!
    expect(verifyTurn).toMatchObject({
      provider: 'antigravity',
      modelId: 'gemini-4-neon',
      effort: 'medium',
      persistPreference: false
    })
    expect(verifyTurn.text).toContain('AC-01')
    expect(verifyTurn.text).toContain('本地冒烟验证')

    // 8. Tester finishes -> run completed, WorkItem becomes done, SpecPackage becomes archived
    harness.setTranscriptReply(verifyTurn.threadId, '[ac:AC-01:passed] OK\n[done] 全部用例验收通过')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: verifyTurn.threadId,
      turnId: verifyTurn.turnId,
      status: 'completed',
      durationMs: 20,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    const finished = service.getTeamRun(started.id)!
    expect(finished.status).toBe('completed')
    expect(harness.workItems.get(started.workItemId!)?.status).toBe('done')
    expect(harness.specPackages.get(started.specPackageId!)?.stage).toBe('archived')

    service.dispose()
  })

  it('defaults /dev to implementer Plan mode, reuses the exact same thread, and never inherits read_only on implement launch', async () => {
    const dataDir = makeDir()
    const repoDir = makeDir()
    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    seedProjectRoles(harness, store)
    store.upsertProjectSettings({
      projectId: 'proj_1',
      planStorageMode: 'db_only',
      defaultExecutionMode: 'confirm'
    })
    harness.engine.getEffectiveProjectPreference = () => ({
      provider: 'claude',
      modelId: 'claude-opus-4-6',
      effort: 'high',
      permissionMode: 'read_only'
    })

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: vi.fn().mockResolvedValue('base_impl_1'),
        getWorkingDiffStats: vi.fn().mockResolvedValue([])
      },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const planningRun = await service.startGuidedDev({
      projectId: 'proj_1',
      supplement: '给工作台按钮加上防抖节流控制'
    })
    expect(planningRun.guidedPlannerRole).toBe('implementer')

    // Planner turn runs on implementer's CLI (codex / gpt-5-codex / high) in strict read-only Plan mode!
    const implPlanTurn = harness.sentTurns[0]!
    expect(implPlanTurn).toMatchObject({
      threadId: planningRun.guidedPlannerThreadId,
      provider: 'codex',
      modelId: 'gpt-5-codex',
      effort: 'high',
      executionMode: 'plan',
      permissionMode: 'read_only',
      persistPreference: false
    })

    harness.setTranscriptReply(
      implPlanTurn.threadId,
      '# 按钮防抖优化计划\n\n## 实施步骤\n- [ ] 在公共 Hook 添加防抖\n\n## 冒烟测试清单\n- [ ] 连续点击仅触发一次'
    )
    harness.emitEvent({
      type: 'turn.completed',
      threadId: implPlanTurn.threadId,
      turnId: implPlanTurn.turnId,
      status: 'completed',
      durationMs: 20,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    const awaitingApproval = service.getTeamRun(planningRun.id)!
    expect(awaitingApproval.status).toBe('awaiting_run')
    expect(awaitingApproval.steps.find((s) => s.id === 'step_impl')?.threadId).toBe(
      planningRun.guidedPlannerThreadId
    )
    expect(existsSync(join(repoDir, '.coding', 'plans'))).toBe(false)

    // User approves plan -> implementer launches in THE EXACT SAME THREAD in write mode (auto, never read_only) without clearing context!
    await service.approveAndRunTeamPlan(awaitingApproval.id)
    const implExecTurn = harness.sentTurns[1]!
    expect(implExecTurn.threadId).toBe(planningRun.guidedPlannerThreadId)
    expect(implExecTurn.executionMode).toBe('default')
    expect(implExecTurn.permissionMode).toBe('auto')
    expect(implExecTurn.text).toContain('核实通过')
    expect(harness.clearedThreads).not.toContain(planningRun.guidedPlannerThreadId!)

    service.dispose()
  })

  it('supports db_only mode, pauses at test_cases_gate if unanswered, supports confirm verify_gate and skip path -> in_review', async () => {
    const dataDir = makeDir()
    const repoDir = makeDir()
    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    seedProjectRoles(harness, store)
    store.upsertProjectSettings({
      projectId: 'proj_1',
      defaultExecutionMode: 'confirm',
      planStorageMode: 'db_only'
    })

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: vi.fn().mockResolvedValue('base222'),
        getWorkingDiffStats: vi
          .fn()
          .mockResolvedValue([{ path: 'src/renderer/Page.tsx', additions: 10, deletions: 2 }])
      },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const run = await service.startGuidedPlanRun({
      projectId: 'proj_1',
      planMarkdown: '# 修复分页闪烁\n\n- [ ] 保持页码受控'
    })

    // db_only writes NO files into .coding/plans/ and starts with only 1 step
    expect(run.planStorageMode).toBe('db_only')
    expect(run.triadBundle).toBeNull()
    expect(run.steps).toHaveLength(1)
    expect(run.steps[0]?.stepKind).toBe('implement')
    expect(existsSync(join(repoDir, '.coding', 'plans'))).toBe(false)
    expect(harness.specPackages.get(run.specPackageId!)).toBeTruthy()

    // Implementer finishes BEFORE user answers whether to write test cases -> pauses at test_cases_gate!
    const implTurn = harness.sentTurns[0]!
    harness.setTranscriptReply(implTurn.threadId, '[done] 已修复并冒烟验证通过')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: implTurn.threadId,
      turnId: implTurn.turnId,
      status: 'completed',
      durationMs: 15,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    const pausedAtCasesGate = service.getTeamRun(run.id)!
    expect(pausedAtCasesGate.status).toBe('awaiting_approval')
    expect(pausedAtCasesGate.pendingApproval?.kind).toBe('test_cases_gate')

    // Choose write_test_cases via resolveTeamApproval -> coordinator authors test cases -> in confirm mode raises verify_gate
    const approved = await service.resolveTeamApproval({
      runId: run.id,
      requestId: pausedAtCasesGate.pendingApproval!.requestId,
      optionId: 'write_test_cases'
    })
    expect(approved).toBe(true)

    const tcTurn = harness.sentTurns[1]!
    harness.setTranscriptReply(tcTurn.threadId, '### AC-01 [分页][P0] 切页不闪烁')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: tcTurn.threadId,
      turnId: tcTurn.turnId,
      status: 'completed',
      durationMs: 15,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    const confirmVerifyGate = service.getTeamRun(run.id)!
    expect(confirmVerifyGate.status).toBe('awaiting_approval')
    expect(confirmVerifyGate.pendingApproval?.kind).toBe('verify_gate')
    expect(confirmVerifyGate.pendingApproval?.detail).toContain('已生成 1 条测试用例')
    expect(existsSync(join(repoDir, '.coding', 'plans'))).toBe(false)

    // Approve verify_gate -> tester launches with inline testCasesMd
    await service.resolveTeamApproval({
      runId: run.id,
      requestId: confirmVerifyGate.pendingApproval!.requestId,
      optionId: 'start_verify'
    })
    const testerTurn = harness.sentTurns[2]!
    expect(testerTurn.text).toContain('切页不闪烁')

    // Also verify skip_test_cases path ends WorkItem in 'in_review'
    const runSkip = await service.startGuidedPlanRun({
      projectId: 'proj_1',
      planMarkdown: '# 微调文案间距\n\n- [ ] 调整 padding'
    })
    await service.respondGuidedTestCases({ runId: runSkip.id, decision: 'skip' })
    const skipImplTurn = harness.sentTurns[3]!
    harness.setTranscriptReply(skipImplTurn.threadId, '[done] 已微调并自测通过')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: skipImplTurn.threadId,
      turnId: skipImplTurn.turnId,
      status: 'completed',
      durationMs: 10,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    const skippedFinished = service.getTeamRun(runSkip.id)!
    expect(skippedFinished.status).toBe('completed')
    expect(skippedFinished.steps).toHaveLength(1)
    expect(skippedFinished.steps.find((s) => s.stepKind === 'verify')).toBeUndefined()
    expect(skippedFinished.verifyOutcome).toBe('unverified')
    expect(harness.workItems.get(runSkip.workItemId!)?.status).toBe('in_review')
    expect(harness.specPackages.get(runSkip.specPackageId!)?.stage).toBe('testing')

    service.dispose()
  })

  it('reuses idle matching sourceThread directly on startGuidedPlanRun and deduplicates planMarkdown on cold-start', async () => {
    const dataDir = makeDir()
    const repoDir = makeDir()
    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    seedProjectRoles(harness, store)

    // Matching provider (codex == implementer) & idle -> reuses hot sourceThreadId directly!
    const hotChat = harness.engine.createThread({
      projectId: 'proj_1',
      title: 'Plan 会话',
      provider: 'codex',
      modelId: 'gpt-5-codex',
      effort: 'high',
      permissionMode: 'read_only',
      threadKind: 'chat'
    })

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: vi.fn().mockResolvedValue('base_hot_1'),
        getWorkingDiffStats: vi.fn().mockResolvedValue([])
      },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const hotRun = await service.startGuidedPlanRun({
      projectId: 'proj_1',
      sourceThreadId: hotChat.id,
      planMarkdown: '# 热会话直连计划\n\n- [ ] 修改 `ProjectServiceImpl.java`'
    })

    expect(hotRun.steps).toHaveLength(1)
    expect(hotRun.steps[0]?.threadId).toBe(hotChat.id)
    const hotTurn = harness.sentTurns[0]!
    expect(hotTurn.threadId).toBe(hotChat.id)
    expect(hotTurn.permissionMode).toBe('auto')
    expect(hotTurn.displayText).toContain('按此计划启动实施')
    expect(harness.clearedThreads).not.toContain(hotChat.id)

    // Non-matching provider -> cold-starts a fresh thread with deduplicated planMarkdown
    const otherChat = harness.engine.createThread({
      projectId: 'proj_1',
      title: '跨 Provider 会话',
      provider: 'claude',
      modelId: 'opus',
      effort: 'high',
      threadKind: 'chat'
    })
    const uniqueMarker = 'UNIQUE_PLAN_MARKER_98765'
    const coldRun = await service.startGuidedPlanRun({
      projectId: 'proj_1',
      sourceThreadId: otherChat.id,
      planMarkdown: `# 冷启动精简计划\n\n- [ ] ${uniqueMarker}`
    })

    expect(coldRun.steps[0]?.threadId).not.toBe(otherChat.id)
    const coldTurn = harness.sentTurns[1]!
    expect(coldTurn.threadId).not.toBe(otherChat.id)
    expect(coldTurn.permissionMode).toBe('auto')
    expect(coldTurn.text.split(uniqueMarker).length - 1).toBe(1)

    service.dispose()
  })
})
