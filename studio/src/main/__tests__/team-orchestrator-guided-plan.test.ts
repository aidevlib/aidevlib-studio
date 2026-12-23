import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

  it('Flow B confirm path: lead writes requirements (freeze unit) -> requirements_gate re-reads edited file -> implementer Plan points to file & archives -native.md -> freeze -> same thread implements & verifies (AC-19, AC-20)', async () => {
    const dataDir = makeDir()
    const repoDir = makeDir()
    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    seedProjectRoles(harness, store)
    store.upsertProjectSettings({
      projectId: 'proj_1',
      defaultExecutionMode: 'confirm',
      guidedExecutionMode: 'confirm'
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

    // 1. User triggers `/dev --confirm` (Flow B) -> lead (freeze unit) authors requirements in read-only mode
    const reqRun = await service.startGuidedDev({
      projectId: 'proj_1',
      sourceThreadId: mainChat.id,
      executionMode: 'confirm',
      supplement: '优先确保大列表不阻塞主进程'
    })

    expect(reqRun.flowKind).toBe('guided_plan')
    expect(reqRun.guidedFlow).toBe('from_req')
    expect(reqRun.guidedPhase).toBe('requirements')
    expect(reqRun.status).toBe('planning')
    expect(reqRun.leadThreadByUnit?.['freeze']).toBeTruthy()
    expect(harness.workItems.get(reqRun.workItemId!)?.status).toBe('planning')
    expect(harness.specPackages.get(reqRun.specPackageId!)?.stage).toBe('spec')

    const reqTurn = harness.sentTurns[0]!
    expect(reqTurn).toMatchObject({
      threadId: reqRun.leadThreadByUnit!['freeze'],
      provider: 'claude',
      modelId: 'opus',
      executionMode: 'plan',
      permissionMode: 'read_only',
      persistPreference: false
    })
    expect(reqTurn.text).toContain('## 功能需求（R1..Rn）')
    expect(reqTurn.text).toContain('我们需要在订单页加个导出 CSV 功能')
    expect(reqTurn.text).toContain('优先确保大列表不阻塞主进程')

    // 2. Lead outputs structured requirements -> openGuidedRequirement writes `{slug}.md` -> pauses at requirements_gate
    harness.setTranscriptReply(
      reqTurn.threadId,
      [
        '# 订单异步导出 CSV',
        '',
        '## 背景与目标',
        '支持在订单列表页异步导出 CSV 文件，避免阻塞主进程。',
        '',
        '## 功能需求（R1..Rn）',
        '- R1: 导出队列支持异步分批写入 CSV',
        '- R2: 输出带 UTF-8 BOM 头，兼容 Excel 打开',
        '',
        '## 非功能与约束',
        '- 大列表不阻塞渲染线程',
        '',
        '## 不做',
        '- 暂不支持导出 Excel (.xlsx)',
        '',
        '## 待确认',
        '- 无'
      ].join('\n')
    )
    harness.emitEvent({
      type: 'turn.completed',
      threadId: reqTurn.threadId,
      turnId: reqTurn.turnId,
      status: 'completed',
      durationMs: 25,
      usage: null
    })
    await vi.waitFor(() => {
      expect(service.getTeamRun(reqRun.id)?.pendingApproval?.kind).toBe('requirements_gate')
    })

    const atReqGate = service.getTeamRun(reqRun.id)!
    expect(atReqGate.status).toBe('awaiting_approval')
    expect(atReqGate.pendingApproval?.kind).toBe('requirements_gate')
    expect(atReqGate.pendingApproval?.options.map((o) => o.id)).toEqual([
      'continue',
      'continue_after_edit',
      'cancel'
    ])
    const specPath = atReqGate.guidedBundle!.specPath!
    expect(existsSync(join(repoDir, specPath))).toBe(true)
    expect(readFileSync(join(repoDir, specPath), 'utf8')).toContain('R1:')

    // T8.4: reviseGuidedPlan is disabled for new guided flow runs
    await expect(
      service.reviseGuidedPlan({ runId: atReqGate.id, feedback: '旧修订入口' })
    ).rejects.toThrow(/多轮计划修订/)

    // 3. User manually edits `{slug}.md` on disk and chooses "我改完文件了，继续" -> re-reads disk file
    const editedSpec = `${readFileSync(join(repoDir, specPath), 'utf8')}\n- R3: 导出支持按日期范围筛选\n`
    writeFileSync(join(repoDir, specPath), editedSpec, 'utf8')

    await service.resolveTeamApproval({
      runId: atReqGate.id,
      requestId: atReqGate.pendingApproval!.requestId,
      optionId: 'continue_after_edit'
    })
    await vi.waitFor(() => {
      expect(harness.sentTurns.length).toBeGreaterThanOrEqual(2)
    })

    const planningRun = service.getTeamRun(reqRun.id)!
    expect(planningRun.guidedPhase).toBe('planning')
    expect(planningRun.userPrompt).toContain('R3: 导出支持按日期范围筛选')
    expect(harness.specPackages.get(planningRun.specPackageId!)?.specMd).toContain(
      'R3: 导出支持按日期范围筛选'
    )

    // 4. Implementer launches native Plan turn pointing to requirementsPath (no conversation digest pasted)
    const planTurn = harness.sentTurns[1]!
    expect(planTurn).toMatchObject({
      threadId: planningRun.guidedPlannerThreadId,
      provider: 'codex',
      modelId: 'gpt-5-codex',
      executionMode: 'plan',
      permissionMode: 'read_only',
      persistPreference: false
    })
    expect(planTurn.threadId).not.toBe(mainChat.id)
    expect(planTurn.text).toContain(specPath)
    expect(planTurn.text).not.toContain('主对话需求核对记录')

    // 5. Implementer completes Plan with native `plan` item -> written to `-native.md` -> enters lead_freeze on SAME freeze thread
    harness.setThreadTurns(planTurn.threadId, [
      {
        id: planTurn.turnId,
        threadId: planTurn.threadId,
        seq: 1,
        role: 'assistant',
        status: 'completed',
        provider: 'codex',
        modelId: 'gpt-5-codex',
        effort: 'high',
        userText: '',
        attachments: [],
        usage: null,
        createdAt: 200,
        completedAt: 210,
        durationMs: 10,
        items: [
          {
            id: 'plan_item_1',
            turnId: planTurn.turnId,
            seq: 1,
            kind: 'plan',
            text: '',
            status: 'completed',
            meta: null,
            plan: {
              source: 'codex_plan_item',
              markdown: [
                '# 订单异步导出实施计划',
                '',
                '## 实施步骤',
                '- [ ] 在 `src/main/export.ts` 实现导出队列与 UTF-8 BOM',
                '- [ ] 在 `src/main/export-filter.ts` 增加日期范围过滤'
              ].join('\n')
            },
            updatedAt: 210
          },
          {
            id: 'text_item_1',
            turnId: planTurn.turnId,
            seq: 2,
            kind: 'text',
            text: '已完成规划，请主控审阅。',
            status: 'completed',
            meta: null,
            updatedAt: 210
          }
        ]
      }
    ])
    harness.emitEvent({
      type: 'turn.completed',
      threadId: planTurn.threadId,
      turnId: planTurn.turnId,
      status: 'completed',
      durationMs: 20,
      usage: null
    })
    await vi.waitFor(() => {
      expect(harness.sentTurns.length).toBeGreaterThanOrEqual(3)
    })

    const freezingRun = service.getTeamRun(reqRun.id)!
    expect(freezingRun.guidedPhase).toBe('freezing')
    expect(freezingRun.coldReadReport).toBeNull()
    const nativePath = freezingRun.guidedBundle!.nativePath!
    expect(existsSync(join(repoDir, nativePath))).toBe(true)
    expect(readFileSync(join(repoDir, nativePath), 'utf8')).toContain('src/main/export-filter.ts')

    // Lead freeze reuses the exact same `freeze` thread from requirements stage
    const freezeTurn = harness.sentTurns[2]!
    expect(freezeTurn.threadId).toBe(reqTurn.threadId)
    expect(freezeTurn.executionMode).toBe('plan')
    expect(freezeTurn.permissionMode).toBe('read_only')

    // 6. Lead outputs frozen plan -> confirm mode pauses at freeze_confirm -> approve -> implements in SAME implementer thread
    harness.setTranscriptReply(
      freezeTurn.threadId,
      [
        '```lead-freeze',
        JSON.stringify({
          verdict: 'freeze',
          summary: '已采纳实施端计划并冻结',
          answers: [],
          changes: ['补充日期范围过滤文件'],
          testPolicy: 'tester',
          testPolicyReason: '涉及异步队列与筛选逻辑，需要独立验收'
        }),
        '```',
        '```frozen-impl',
        '---',
        'title: 订单异步导出 CSV',
        `spec: ${specPath.replace(/^\.coding\/plans\//, '')}`,
        'impl_status: not_started',
        'revision: 1',
        '---',
        '# 订单异步导出 CSV · 实施任务',
        '- [ ] T1 [P1] 实现导出队列与 UTF-8 BOM',
        '  - 修改：`src/main/export.ts`',
        '  - [ ] T1.1 写入 BOM 头',
        '- [ ] T2 [P1] 支持日期范围过滤',
        '  - 修改：`src/main/export-filter.ts`',
        '```'
      ].join('\n')
    )
    harness.emitEvent({
      type: 'turn.completed',
      threadId: freezeTurn.threadId,
      turnId: freezeTurn.turnId,
      status: 'completed',
      durationMs: 25,
      usage: null
    })
    await vi.waitFor(() => {
      expect(service.getTeamRun(reqRun.id)?.pendingApproval?.kind).toBe('freeze_confirm')
    })

    const atFreezeConfirm = service.getTeamRun(reqRun.id)!
    expect(atFreezeConfirm.status).toBe('awaiting_approval')
    expect(atFreezeConfirm.pendingApproval?.kind).toBe('freeze_confirm')
    expect(atFreezeConfirm.frozenAt).toBeTruthy()
    expect(atFreezeConfirm.guidedTestPolicy).toBe('tester')

    await service.resolveTeamApproval({
      runId: atFreezeConfirm.id,
      requestId: atFreezeConfirm.pendingApproval!.requestId,
      optionId: 'confirm_start'
    })
    await vi.waitFor(() => {
      expect(harness.sentTurns.length).toBeGreaterThanOrEqual(5)
    })

    // Turn 3: Implementer executes in THE EXACT SAME thread as its Plan turn (no cold read, write mode unlocked!)
    const implTurn = harness.sentTurns[3]!
    expect(implTurn.threadId).toBe(planTurn.threadId)
    expect(implTurn.executionMode).toBe('default')
    expect(implTurn.permissionMode).toBe('auto')
    // Turn 4: Tester writes acceptance cases in parallel
    const tcTurn = harness.sentTurns[4]!
    expect(tcTurn.provider).toBe('antigravity')
    expect(tcTurn.executionMode).toBe('plan')
    expect(tcTurn.permissionMode).toBe('read_only')

    service.dispose()
  })

  it('Flow B auto path & --by=lead path: auto skips requirements_gate & freeze_confirm; --by=lead plans on lead thread and freezes directly (AC-01, AC-19, AC-20)', async () => {
    const dataDir = makeDir()
    const repoDir = makeDir()
    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    seedProjectRoles(harness, store)
    store.upsertProjectSettings({
      projectId: 'proj_1',
      guidedExecutionMode: 'auto'
    })

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: vi.fn().mockResolvedValue('base_b_auto'),
        getWorkingDiffStats: vi.fn().mockResolvedValue([])
      },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    // Part A: Flow B auto with default implementer planner (db_only tested separately; here repo_and_db)
    const autoRun = await service.startGuidedDev({
      projectId: 'proj_1',
      executionMode: 'auto',
      supplement: '给工作台按钮加上防抖节流控制'
    })
    expect(autoRun.guidedFlow).toBe('from_req')
    expect(autoRun.guidedPlannerRole).toBe('implementer')
    expect(autoRun.guidedPhase).toBe('requirements')

    const reqTurn = harness.sentTurns[0]!
    harness.setTranscriptReply(
      reqTurn.threadId,
      '# 按钮防抖节流\n\n## 背景与目标\n防止重复点击。\n\n## 功能需求（R1..Rn）\n- R1: 按钮 300ms 防抖'
    )
    harness.emitEvent({
      type: 'turn.completed',
      threadId: reqTurn.threadId,
      turnId: reqTurn.turnId,
      status: 'completed',
      durationMs: 15,
      usage: null
    })
    await vi.waitFor(() => {
      expect(harness.sentTurns.length).toBeGreaterThanOrEqual(2)
    })

    // Auto mode does NOT pause at requirements_gate -> immediately dispatches implementer Plan turn
    const afterReq = service.getTeamRun(autoRun.id)!
    expect(afterReq.pendingApproval).toBeNull()
    expect(afterReq.guidedPhase).toBe('planning')
    const implPlanTurn = harness.sentTurns[1]!
    expect(implPlanTurn.provider).toBe('codex')
    expect(implPlanTurn.executionMode).toBe('plan')
    expect(implPlanTurn.permissionMode).toBe('read_only')
    expect(implPlanTurn.text).toContain(afterReq.guidedBundle!.specPath!)

    harness.setTranscriptReply(
      implPlanTurn.threadId,
      '# 按钮防抖计划\n\n- [ ] 在 `src/hooks/useDebounce.ts` 添加防抖 Hook'
    )
    harness.emitEvent({
      type: 'turn.completed',
      threadId: implPlanTurn.threadId,
      turnId: implPlanTurn.turnId,
      status: 'completed',
      durationMs: 15,
      usage: null
    })
    await vi.waitFor(() => {
      expect(harness.sentTurns.length).toBeGreaterThanOrEqual(3)
    })

    // Lead freeze turn
    const freezeTurn = harness.sentTurns[2]!
    expect(freezeTurn.threadId).toBe(reqTurn.threadId)
    harness.setTranscriptReply(
      freezeTurn.threadId,
      [
        '```lead-freeze',
        JSON.stringify({
          verdict: 'freeze',
          summary: '冻结按钮防抖计划',
          answers: [],
          changes: [],
          testPolicy: 'smoke_only',
          testPolicyReason: '单文件小改动'
        }),
        '```',
        '```frozen-impl',
        '# 按钮防抖 · 实施任务',
        '- [ ] T1 [P1] 添加防抖 Hook',
        '  - 修改：`src/hooks/useDebounce.ts`',
        '```'
      ].join('\n')
    )
    harness.emitEvent({
      type: 'turn.completed',
      threadId: freezeTurn.threadId,
      turnId: freezeTurn.turnId,
      status: 'completed',
      durationMs: 15,
      usage: null
    })
    await vi.waitFor(() => {
      expect(harness.sentTurns.length).toBeGreaterThanOrEqual(4)
    })

    // Auto mode does NOT pause at freeze_confirm -> immediately runs implementer in SAME thread
    const runningAuto = service.getTeamRun(autoRun.id)!
    expect(runningAuto.status).toBe('running')
    expect(runningAuto.pendingApproval).toBeNull()
    const implExecTurn = harness.sentTurns[3]!
    expect(implExecTurn.threadId).toBe(implPlanTurn.threadId)
    expect(implExecTurn.executionMode).toBe('default')
    expect(implExecTurn.permissionMode).toBe('auto')
    expect(harness.clearedThreads).not.toContain(implPlanTurn.threadId)

    // Part B: Flow B `--by=lead` -> lead writes requirements, lead writes plan, lead freezes directly (no implementer planning/cold-read)
    await service.cancelTeamRun(autoRun.id)
    const leadRun = await service.startGuidedDev({
      projectId: 'proj_1',
      plannerRole: 'coordinator',
      executionMode: 'auto',
      supplement: '增加主题切换快捷键'
    })
    expect(leadRun.guidedPlannerRole).toBe('coordinator')

    const leadReqTurn = harness.sentTurns[4]!
    expect(leadReqTurn.provider).toBe('claude')
    harness.setTranscriptReply(
      leadReqTurn.threadId,
      '# 主题切换快捷键\n\n## 功能需求（R1..Rn）\n- R1: 支持 Cmd+Shift+T 切换暗色/亮色主题'
    )
    harness.emitEvent({
      type: 'turn.completed',
      threadId: leadReqTurn.threadId,
      turnId: leadReqTurn.turnId,
      status: 'completed',
      durationMs: 15,
      usage: null
    })
    await vi.waitFor(() => {
      expect(harness.sentTurns.length).toBeGreaterThanOrEqual(6)
    })

    // Lead plans on the SAME lead thread (no implementer turn yet)
    const leadPlanTurn = harness.sentTurns[5]!
    expect(leadPlanTurn.threadId).toBe(leadReqTurn.threadId)
    expect(leadPlanTurn.provider).toBe('claude')
    expect(leadPlanTurn.executionMode).toBe('plan')

    harness.setTranscriptReply(
      leadPlanTurn.threadId,
      '# 主题切换计划\n\n- [ ] 在 `src/renderer/shortcuts.ts` 绑定 Cmd+Shift+T'
    )
    harness.emitEvent({
      type: 'turn.completed',
      threadId: leadPlanTurn.threadId,
      turnId: leadPlanTurn.turnId,
      status: 'completed',
      durationMs: 15,
      usage: null
    })
    await vi.waitFor(() => {
      expect(harness.sentTurns.length).toBeGreaterThanOrEqual(7)
    })

    // Lead freezes directly (no cold read)
    const leadFreezeTurn = harness.sentTurns[6]!
    expect(leadFreezeTurn.threadId).toBe(leadReqTurn.threadId)
    expect(service.getTeamRun(leadRun.id)?.coldReadReport).toBeNull()

    harness.setTranscriptReply(
      leadFreezeTurn.threadId,
      [
        '```lead-freeze',
        JSON.stringify({
          verdict: 'freeze',
          summary: '冻结主题快捷键计划',
          answers: [],
          changes: [],
          testPolicy: 'smoke_only',
          testPolicyReason: '单文件小改动'
        }),
        '```',
        '```frozen-impl',
        '# 主题切换快捷键 · 实施任务',
        '- [ ] T1 [P1] 绑定快捷键',
        '  - 修改：`src/renderer/shortcuts.ts`',
        '```'
      ].join('\n')
    )
    harness.emitEvent({
      type: 'turn.completed',
      threadId: leadFreezeTurn.threadId,
      turnId: leadFreezeTurn.turnId,
      status: 'completed',
      durationMs: 15,
      usage: null
    })
    await vi.waitFor(() => {
      expect(harness.sentTurns.length).toBeGreaterThanOrEqual(8)
    })

    // Implementer runs on a fresh codex thread (NEVER reusing coordinator's claude thread)
    const leadImplTurn = harness.sentTurns[7]!
    expect(leadImplTurn.provider).toBe('codex')
    expect(leadImplTurn.threadId).not.toBe(leadReqTurn.threadId)
    expect(leadImplTurn.executionMode).toBe('default')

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

    // Implementer finishes on db_only direct plan run -> no test_cases_gate (T7.5), completes as unverified -> in_review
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

    const finishedDbOnly = service.getTeamRun(run.id)!
    expect(finishedDbOnly.status).toBe('completed')
    expect(finishedDbOnly.pendingApproval).toBeNull()
    expect(finishedDbOnly.verifyOutcome).toBe('unverified')
    expect(harness.workItems.get(run.workItemId!)?.status).toBe('in_review')
    expect(harness.specPackages.get(run.specPackageId!)?.stage).toBe('testing')
    expect(existsSync(join(repoDir, '.coding', 'plans'))).toBe(false)

    // Also verify explicit write test cases + confirm verify_gate works in db_only mode
    const runWithCases = await service.startGuidedPlanRun({
      projectId: 'proj_1',
      planMarkdown: '# 修复分页闪烁二\n\n- [ ] 保持页码受控'
    })
    await service.respondGuidedTestCases({ runId: runWithCases.id, decision: 'write' })
    const implTurn2 = harness.sentTurns[1]!
    const tcTurn = harness.sentTurns[2]!
    harness.setTranscriptReply(implTurn2.threadId, '[done] 已修复并冒烟验证通过')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: implTurn2.threadId,
      turnId: implTurn2.turnId,
      status: 'completed',
      durationMs: 15,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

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

    const confirmVerifyGate = service.getTeamRun(runWithCases.id)!
    expect(confirmVerifyGate.status).toBe('awaiting_approval')
    expect(confirmVerifyGate.pendingApproval?.kind).toBe('verify_gate')
    expect(confirmVerifyGate.pendingApproval?.detail).toContain('已生成 1 条测试用例')
    expect(existsSync(join(repoDir, '.coding', 'plans'))).toBe(false)

    // Approve verify_gate -> tester launches with inline testCasesMd
    await service.resolveTeamApproval({
      runId: runWithCases.id,
      requestId: confirmVerifyGate.pendingApproval!.requestId,
      optionId: 'start_verify'
    })
    const testerTurn = harness.sentTurns[3]!
    expect(testerTurn.text).toContain('切页不闪烁')

    // Also verify skip_test_cases path ends WorkItem in 'in_review'
    await service.cancelTeamRun(runWithCases.id)
    const runSkip = await service.startGuidedPlanRun({
      projectId: 'proj_1',
      planMarkdown: '# 微调文案间距\n\n- [ ] 调整 padding'
    })
    await service.respondGuidedTestCases({ runId: runSkip.id, decision: 'skip' })
    const skipImplTurn = harness.sentTurns[4]!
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
    await service.cancelTeamRun(hotRun.id)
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

  it('builds requirements digest via sourceTurnId up to finalized turn without later noise (AC-02)', async () => {
    const dataDir = makeDir()
    const repoDir = makeDir()
    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    seedProjectRoles(harness, store)

    const mainChat = harness.engine.createThread({
      projectId: 'proj_1',
      title: '需求定稿对话',
      provider: 'claude',
      modelId: 'opus',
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
        provider: 'claude',
        modelId: 'opus',
        effort: 'high',
        userText: '帮我加一个快捷键清空过滤条件',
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
            id: 'i1',
            turnId: 'a1',
            seq: 1,
            kind: 'text',
            text: '方案结论：绑定 Esc 清空搜索框，不触发关闭弹窗。',
            status: 'completed',
            meta: null,
            updatedAt: 120
          }
        ]
      },
      {
        id: 'u2',
        threadId: mainChat.id,
        seq: 3,
        role: 'user',
        status: 'completed',
        provider: 'claude',
        modelId: 'opus',
        effort: 'high',
        userText: '这是定稿后的无关追问，不应进入摘要',
        attachments: [],
        usage: null,
        createdAt: 130,
        completedAt: 130,
        durationMs: 0,
        items: []
      }
    ])

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: vi.fn().mockResolvedValue('base_t1'),
        getWorkingDiffStats: vi.fn().mockResolvedValue([])
      },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const planRun = await service.startGuidedPlanRun({
      projectId: 'proj_1',
      sourceThreadId: mainChat.id,
      sourceTurnId: 'a1',
      planMarkdown: '# 快捷键清空过滤\n\n- [ ] 在 FilterBar.tsx 监听 Esc'
    })
    expect(planRun.userPrompt).toContain('### 主对话答复')
    expect(planRun.userPrompt).toContain('方案结论：绑定 Esc 清空搜索框')
    expect(planRun.userPrompt).not.toContain('这是定稿后的无关追问')

    service.dispose()
  })
})
