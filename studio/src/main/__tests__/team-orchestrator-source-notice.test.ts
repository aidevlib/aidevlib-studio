import { afterEach, describe, expect, it } from 'vitest'
import { ThreadAttentionService } from '../services/thread-attention-service'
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

describe('Source-thread blocking notices (AC-04, AC-05, AC-06)', () => {
  const tempDirs: string[] = []
  afterEach(() => cleanupTempDirs(tempDirs))

  it('builds rich blocking notices, resolves in place without waking source AI, and dismisses on cancel', async () => {
    const repo = makeTriadRepoFixture(tempDirs, {
      taskLines: ['- [ ] **T1** Core fix', '  - 修改：`apps/server/src/core.ts`']
    })
    const harness = createMockEngine(repo.root)
    const fx = createTriadService(harness, repo)

    const sourceThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: 'Main chat',
      provider: 'claude',
      modelId: 'claude-opus-4-6',
      effort: 'high',
      threadKind: 'chat'
    })

    const initial = await fx.service.startTeamPlanning({
      projectId: 'proj_1',
      sourceThreadId: sourceThread.id,
      prompt: '修复核心缺陷并验收'
    })
    const coordThread = initial.coordinatorThreadId!
    await replyOnThread(
      harness,
      coordThread,
      `\`\`\`workbench-team-plan
{
  "title": "核心缺陷修复",
  "summary": "修复并验收",
  "kind": "bug",
  "priority": "p1",
  "steps": [
    {
      "id": "s1",
      "title": "实现修复",
      "description": "修复 core.ts",
      "roleKey": "impl",
      "teamSlot": "implementer",
      "dependsOn": []
    }
  ]
}
\`\`\``
    )

    // awaiting_run notice recorded before launch
    let live = fx.service.getTeamRun(initial.id)!
    expect(live.notices?.some((n) => n.action?.type === 'awaiting_run' && n.status === 'open')).toBe(
      true
    )
    expect(harness.sentTurns.filter((t) => t.threadId === sourceThread.id)).toHaveLength(0)

    await fx.service.approveAndRunTeamPlan(initial.id)
    await settle()
    live = fx.service.getTeamRun(initial.id)!
    const awaitingNotice = live.notices?.find((n) => n.action?.type === 'awaiting_run')
    expect(awaitingNotice?.status).toBe('resolved')
    expect(awaitingNotice?.resolution).toBe('已批准启动')

    // 1. Tool approval notice
    const s1Thread = live.steps.find((s) => s.id === 's1')!.threadId!
    harness.emitEvent({
      type: 'approval.requested',
      threadId: s1Thread,
      turnId: lastTurnOn(harness, s1Thread)!.turnId,
      item: {
        id: 'item_app_1',
        turnId: lastTurnOn(harness, s1Thread)!.turnId,
        seq: 1,
        kind: 'approval',
        text: 'rm -rf dist',
        status: 'pending',
        meta: { requestId: 'app_1' },
        updatedAt: Date.now()
      },
      approval: {
        requestId: 'app_1',
        title: '清理构建目录',
        command: 'rm -rf dist',
        options: [
          { id: 'allow', label: '允许一次', kind: 'allow_once' },
          { id: 'deny', label: '拒绝', kind: 'reject_once' }
        ]
      }
    } as never)
    await settle()

    live = fx.service.getTeamRun(initial.id)!
    const appNotice = live.notices?.find((n) => n.key === 'approval:app_1')
    expect(appNotice?.status).toBe('open')
    expect(appNotice?.bodyMd).toContain('清理构建目录')
    expect(appNotice?.bodyMd).toContain('rm -rf dist')
    expect(appNotice?.bodyMd).toContain('允许一次')

    await fx.service.resolveTeamApproval({
      runId: initial.id,
      requestId: 'app_1',
      optionId: 'allow'
    })
    await settle()
    live = fx.service.getTeamRun(initial.id)!
    const resolvedApp = live.notices?.find((n) => n.key === 'approval:app_1')
    expect(resolvedApp?.status).toBe('resolved')
    expect(resolvedApp?.resolution).toContain('允许一次')
    // Count stays 1 (in-place update, no extra notice appended)
    expect(live.notices?.filter((n) => n.key === 'approval:app_1')).toHaveLength(1)

    // 2. Manual user_input notice + direct reply in step thread (F7) resolves in place
    await replyOnThread(harness, s1Thread, '[need_input] 请提供测试账号口令')
    live = fx.service.getTeamRun(initial.id)!
    const inputNotice = live.notices?.find((n) => n.action?.type === 'manual' && n.status === 'open')
    expect(inputNotice?.title).toContain('需要你提供信息')
    expect(inputNotice?.bodyMd).toContain('测试账号口令')

    // Reply directly in step thread
    const userTurn = await harness.engine.sendTurn({
      threadId: s1Thread,
      text: 'admin / secret',
      provider: 'claude',
      modelId: 'claude-opus-4-6',
      effort: 'high'
    })
    const now = Date.now()
    harness.emitEvent({
      type: 'turn.started',
      threadId: s1Thread,
      userTurn: {
        id: userTurn.userTurnId,
        threadId: s1Thread,
        seq: 5,
        role: 'user',
        provider: 'claude',
        modelId: 'claude-opus-4-6',
        effort: 'high',
        status: 'completed',
        userText: 'admin / secret',
        attachments: [],
        usage: null,
        createdAt: now,
        completedAt: now,
        durationMs: 0
      },
      assistantTurn: {
        id: userTurn.assistantTurnId,
        threadId: s1Thread,
        seq: 6,
        role: 'assistant',
        provider: 'claude',
        modelId: 'claude-opus-4-6',
        effort: 'high',
        status: 'streaming',
        userText: null,
        attachments: [],
        usage: null,
        createdAt: now,
        completedAt: null,
        durationMs: null
      }
    })
    await settle()

    live = fx.service.getTeamRun(initial.id)!
    expect(live.notices?.find((n) => n.id === inputNotice!.id)?.status).toBe('resolved')

    // 3. Question notice -> cancel run -> dismissed
    harness.emitEvent({
      type: 'question.requested',
      threadId: s1Thread,
      turnId: userTurn.assistantTurnId,
      item: {
        id: 'item_q_9',
        turnId: userTurn.assistantTurnId,
        seq: 7,
        kind: 'question',
        status: 'running',
        text: '选哪套配置？',
        meta: null,
        updatedAt: now
      },
      question: {
        requestId: 'q_9',
        title: '配置选择',
        questions: [
          {
            id: 'env',
            prompt: '请确认测试环境域名',
            multiSelect: false,
            options: [{ id: 'staging', label: 'Staging' }],
            allowOther: true,
            required: true
          }
        ]
      }
    })
    await settle()
    live = fx.service.getTeamRun(initial.id)!
    const qNotice = live.notices?.find((n) => n.action?.type === 'manual' && n.status === 'open')
    expect(qNotice?.title).toContain('等待你回答提问')
    expect(qNotice?.bodyMd).toContain('测试环境域名')

    // AC-05: Source thread never received any AI turn during blocking flows
    expect(harness.sentTurns.filter((t) => t.threadId === sourceThread.id)).toHaveLength(0)

    await fx.service.cancelTeamRun(initial.id)
    await settle()
    live = fx.service.getTeamRun(initial.id)!
    expect(live.notices?.find((n) => n.id === qNotice!.id)?.status).toBe('dismissed')
    expect(live.notices?.find((n) => n.id === qNotice!.id)?.resolution).toBe('运行已停止')
    fx.service.dispose()
  })

  it('posts Tier C blocker notice with recommended option only after lead briefing completes', async () => {
    const repo = makeTriadRepoFixture(tempDirs, {
      taskLines: ['- [ ] **T1** Auth', '  - 修改：`apps/server/src/auth.ts`']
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
    const t1Thread = fx.service.getTeamRun(run.id)!.steps.find((s) => s.id === 'step-t1')!.threadId!

    await replyOnThread(harness, t1Thread, '@lead [blocked:tier_c] 契约与接口字段不一致')
    expect(
      (fx.service.getTeamRun(run.id)!.notices ?? []).some((n) => n.action?.type === 'blocker')
    ).toBe(false)

    // Lead finishes briefing with structured decision
    await replyOnThread(
      harness,
      harness.sentTurns.at(-1)!.threadId,
      `\`\`\`lead-decision
{
  "rootCause": "旧版接口缺少 tenantId 字段",
  "recommendedOptionId": "A",
  "rationale": "最小兼容修改",
  "options": [
    { "id": "A", "label": "补齐可选 tenantId", "description": "保持向后兼容", "risk": "low", "effort": "S", "affectedFiles": ["apps/server/src/auth.ts"] },
    { "id": "B", "label": "强制升级 v2", "description": "破坏性变更", "risk": "high", "effort": "L", "affectedFiles": ["apps/server/src/auth.ts"] }
  ]
}
\`\`\``
    )
    const live = fx.service.getTeamRun(run.id)!
    const blkNotice = live.notices?.find((n) => n.action?.type === 'blocker')
    expect(blkNotice?.status).toBe('open')
    expect(blkNotice?.bodyMd).toContain('旧版接口缺少 tenantId 字段')
    expect(blkNotice?.bodyMd).toContain('补齐可选 tenantId')
    expect(blkNotice?.bodyMd).toContain('（推荐）')

    const blocker = live.activeBlocker!
    await fx.service.resolveTriadBlocker({
      runId: run.id,
      blockerId: blocker.id,
      action: 'apply_decision',
      selectedOptionId: 'A'
    })
    const afterResolve = fx.service.getTeamRun(run.id)!
    expect(afterResolve.notices?.find((n) => n.id === blkNotice!.id)?.status).toBe('resolved')
    expect(afterResolve.notices?.find((n) => n.id === blkNotice!.id)?.resolution).toContain(
      '已拍板：A'
    )
    fx.service.dispose()
  })

  it('never leaks internal role thread turn.completed into Dock badge or OS notifications (main/index listener order)', async () => {
    const repo = makeTriadRepoFixture(tempDirs, {
      taskLines: ['- [ ] **T1** Core', '  - 修改：`apps/server/src/core.ts`']
    })
    const harness = createMockEngine(repo.root)
    // Register TeamOrchestratorService FIRST (matching main/index.ts)
    const fx = createTriadService(harness, repo)

    const osNotifications: Array<{ threadId: string; title: string; kind: string }> = []
    let focused = false
    // Register ThreadAttentionService SECOND with the exact main/index.ts predicate
    const attentionService = new ThreadAttentionService({
      engine: harness.engine,
      isWindowFocused: () => focused,
      isTeamManagedThread: (threadId) =>
        fx.service.isTrackedThread(threadId) || fx.service.isTeamInternalThread(threadId),
      onNotify: (n) => osNotifications.push({ threadId: n.threadId, title: n.title, kind: n.kind })
    })

    const sourceThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: 'Origin chat',
      provider: 'claude',
      modelId: 'claude-opus-4-6',
      effort: 'low',
      threadKind: 'chat'
    })
    attentionService.setActiveThread(sourceThread.id)

    const initial = await fx.service.startTeamPlanning({
      projectId: 'proj_1',
      sourceThreadId: sourceThread.id,
      prompt: '完成实施并检查角标'
    })
    const coordThreadId = initial.coordinatorThreadId!
    await replyOnThread(
      harness,
      coordThreadId,
      `\`\`\`workbench-team-plan
{
  "title": "角标回归",
  "summary": "s",
  "kind": "bug",
  "priority": "p1",
  "steps": [
    { "id": "s1", "title": "实施", "description": "d", "roleKey": "impl", "teamSlot": "implementer", "dependsOn": [] }
  ]
}
\`\`\``
    )
    await fx.service.approveAndRunTeamPlan(initial.id)
    await settle()

    const implThreadId = fx.service.getTeamRun(initial.id)!.steps.find((s) => s.id === 's1')!.threadId!
    await replyOnThread(harness, implThreadId, '[done] 实施完成')
    await settle()

    // activeThreads already cleared synchronously before ThreadAttentionService saw turn.completed,
    // yet internal role threads stay classified as internal and never trigger badge or OS notification
    expect(fx.service.isTrackedThread(implThreadId)).toBe(false)
    expect(fx.service.isTeamInternalThread(coordThreadId)).toBe(true)
    expect(fx.service.isTeamInternalThread(implThreadId)).toBe(true)
    expect(fx.service.isTeamInternalThread(sourceThread.id)).toBe(false)
    expect(
      osNotifications.filter((n) => n.threadId === coordThreadId || n.threadId === implThreadId)
    ).toHaveLength(0)

    // The advice turn dispatched on sourceThreadId completes while unfocused -> source badge bumps and clears on view
    const adviceTurn = harness.sentTurns.find((t) => t.threadId === sourceThread.id)!
    expect(adviceTurn).toBeDefined()
    harness.emitEvent({
      type: 'turn.completed',
      threadId: sourceThread.id,
      turnId: adviceTurn.turnId,
      status: 'completed',
      durationMs: 20,
      usage: null
    })
    await settle()
    expect(attentionService.getBadgeCount()).toBe(1)

    focused = true
    attentionService.setActiveThread(sourceThread.id)
    expect(attentionService.getBadgeCount()).toBe(0)

    attentionService.dispose()
    fx.service.dispose()
  })
})
