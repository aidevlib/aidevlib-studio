import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  ChangedFileStat,
  ProviderId
} from '@aidevlib/agent-chat-engine'
import type {
  PmSyncEvent,
  TeamPlanStep,
  TeamStreamEvent,
  WorkSyncEvent
} from '../../shared/ipc-contract'
import { TeamCollabStore } from '../services/team-collab-store'
import {
  TeamOrchestratorService,
  enforceDisjointParallelFileOwnership,
  extractInlineExecutionMode,
  extractInlineTeamFlags,
  extractTeamBoardMentionHandle,
  extractTeamPlanFromMarkdown,
  inferCapabilityTag,
  isSafeVerifyCommand,
  mergeSameCapabilityImplementSteps,
  mergeTokenUsage,
  parseAcceptanceOutcomeDirectives,
  parseWorkerBoardDirectives,
  resolveEffortForCostProfile
} from '../services/team-orchestrator-service'
import { createMockEngine } from './helpers/team-orchestrator-harness'

describe('TeamOrchestratorService & TeamCollabStore', () => {
  const tempDirs: string[] = []
  const makeTempDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'workbench-team-test-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('parses structured workbench-team-plan JSON and falls back cleanly on plain markdown', () => {
    const structuredMd = `
以下是分析结果：
\`\`\`workbench-team-plan
{
  "title": "修复登录白屏与会话过期问题",
  "summary": "排查前端路由守卫与后端 token 刷新竞态，并行修复并补充测试。",
  "kind": "bug",
  "priority": "urgent",
  "steps": [
    {
      "id": "s1",
      "title": "修复前端路由守卫空指针",
      "description": "修复 LoginGuard 未判空导致的白屏",
      "roleKey": "frontend",
      "teamSlot": "implementer",
      "targetFiles": ["src/renderer/LoginGuard.tsx"],
      "dependsOn": [],
      "acceptanceCriteria": "未登录访问首页正常跳转登录页"
    },
    {
      "id": "s2",
      "title": "确认第三方 OAuth 回调地址配置",
      "description": "需人工登录控制台核对白名单",
      "teamSlot": "implementer",
      "manualAction": true,
      "manualInstruction": "打开 OAuth 后台确认回调域名",
      "dependsOn": ["s1"]
    }
  ]
}
\`\`\`
`
    const parsed = extractTeamPlanFromMarkdown(structuredMd, '修复登录白屏')
    expect(parsed.title).toBe('修复登录白屏与会话过期问题')
    expect(parsed.kind).toBe('bug')
    expect(parsed.priority).toBe('p0')
    expect(parsed.steps).toHaveLength(2)
    expect(parsed.steps[0]?.targetFiles).toEqual(['src/renderer/LoginGuard.tsx'])
    expect(parsed.steps[1]?.manualAction).toBe(true)

    const checklistMd = `
- [ ] 修改前端样式对齐问题
- [ ] 补充单元测试并回归验证
`
    const fallback = extractTeamPlanFromMarkdown(checklistMd, '优化列表样式')
    expect(fallback.steps).toHaveLength(2)
    expect(fallback.steps[0]?.title).toContain('修改前端样式对齐问题')
  })

  it('enforces disjoint parallel file ownership by auto-serializing overlapping scopes', () => {
    const makeStep = (
      id: string,
      order: number,
      targetFiles: string[],
      dependsOn: string[] = []
    ): TeamPlanStep => ({
      id,
      order,
      title: `Step ${order}`,
      description: '',
      roleKey: 'dev',
      roleName: '研发',
      teamSlot: 'implementer',
      provider: 'claude',
      modelId: null,
      effort: 'high',
      dependsOn,
      targetFiles,
      acceptanceCriteria: '',
      enabled: true,
      status: 'pending',
      threadId: null,
      workItemStepId: null,
      summary: '',
      error: null,
      startedAt: null,
      completedAt: null,
      durationMs: null,
      changedFiles: []
    })

    const steps = [
      makeStep('s1', 1, ['src/renderer/Login.tsx']),
      makeStep('s2', 2, ['src/main/auth-service.ts']),
      makeStep('s3', 3, ['src/main/**'])
    ]

    const safe = enforceDisjointParallelFileOwnership(steps)
    // s1 and s2 have disjoint files -> remain parallel (no added dep)
    expect(safe[0]?.dependsOn).toEqual([])
    expect(safe[1]?.dependsOn).toEqual([])
    // s3 overlaps s2 (`src/main/**` vs `src/main/auth-service.ts`) -> auto-serialized after s2!
    expect(safe[2]?.dependsOn).toContain('s2')
  })

  it('executes full multi-CLI /team loop: plan -> edit CLI -> parallel run -> approval -> manual gate -> auto done + changelog', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    const store = new TeamCollabStore(dataDir)
    // Legacy multi-implementer /team suite (new default collapses into one full-stack implementer)
    store.upsertProjectSettings({ projectId: 'proj_1', singleImplementer: false })
    const harness = createMockEngine(repoDir)

    const teamEvents: TeamStreamEvent[] = []
    const workEvents: WorkSyncEvent[] = []
    const pmEvents: PmSyncEvent[] = []

    const diffFiles: ChangedFileStat[] = [
      { path: 'src/renderer/Login.tsx', additions: 18, deletions: 4 },
      { path: 'src/main/auth.ts', additions: 12, deletions: 2 }
    ]

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: vi
          .fn()
          .mockResolvedValueOnce('aaa11111')
          .mockResolvedValueOnce('bbb22222'),
        getWorkingDiffStats: vi.fn().mockResolvedValue(diffFiles)
      },
      onTeamEvent: (e) => teamEvents.push(e),
      onWorkEvent: (e) => workEvents.push(e),
      onPmEvent: (e) => pmEvents.push(e)
    })

    // 1. Apply the default 主控 / 实施 / 测试 preset; legacy roles are removed
    const legacy = harness.engine.upsertProjectRole({ projectId: 'proj_1', roleKey: 'product', name: '产品' })
    store.upsertRoleConfig({ projectId: 'proj_1', roleKey: 'product', teamSlot: 'coordinator' })
    const preset = await service.applyDefaultTeamPreset('proj_1')
    expect(preset.roles.map((r) => [r.roleKey, r.name])).toEqual([
      ['lead', '主控'],
      ['implementer', '实施'],
      ['tester', '测试']
    ])
    expect(preset.configs.map((c) => [c.roleKey, c.teamSlot]).sort()).toEqual([
      ['implementer', 'implementer'],
      ['lead', 'coordinator'],
      ['tester', 'tester']
    ])
    expect(pmEvents).toContainEqual({ type: 'role.deleted', projectId: 'proj_1', roleId: legacy.id })
    expect(pmEvents.some((e) => e.type === 'role.updated')).toBe(true)

    // 2. Start /team planning from a chat thread
    const initialRun = await service.startTeamPlanning({
      projectId: 'proj_1',
      sourceThreadId: 'chat_thread_1',
      prompt: '修复登录白屏 Bug，前后端分别处理并验证'
    })
    expect(initialRun.status).toBe('planning')
    expect(initialRun.coordinatorThreadId).toBeTruthy()
    expect(harness.sentTurns).toHaveLength(1)

    // Coordinator responds with 4-step plan (s1 & s2 disjoint parallel, s3 manual gate, s4 verifier)
    const coordThreadId = initialRun.coordinatorThreadId!
    const planReply = `\`\`\`workbench-team-plan
{
  "title": "修复登录白屏与鉴权超时",
  "summary": "前端修复空状态渲染，后端修复 refresh token 竞态，人工核对环境变量后验收。",
  "kind": "bug",
  "priority": "p0",
  "steps": [
    {
      "id": "s1",
      "title": "修复前端登录页空状态白屏",
      "description": "处理 session 为空时的兜底渲染",
      "roleKey": "frontend",
      "teamSlot": "implementer",
      "targetFiles": ["src/renderer/Login.tsx"],
      "dependsOn": []
    },
    {
      "id": "s2",
      "title": "修复后端 token 并发刷新锁",
      "description": "增加 singleflight 防止并发失效",
      "roleKey": "backend",
      "teamSlot": "implementer",
      "targetFiles": ["src/main/auth.ts"],
      "dependsOn": []
    },
    {
      "id": "s3",
      "title": "手动核对本地 .env 鉴权密钥",
      "description": "确认回调密钥与测试环境一致",
      "roleKey": "backend",
      "teamSlot": "implementer",
      "manualAction": true,
      "manualInstruction": "检查 .env 中 AUTH_SECRET 并点击确认",
      "dependsOn": ["s1", "s2"]
    },
    {
      "id": "s4",
      "title": "代码审查与回归测试验收",
      "description": "运行单测并检查边界回归",
      "roleKey": "verifier",
      "teamSlot": "tester",
      "dependsOn": ["s3"]
    }
  ]
}
\`\`\``

    harness.setTranscriptReply(coordThreadId, planReply)
    harness.emitEvent({
      type: 'turn.completed',
      threadId: coordThreadId,
      turnId: harness.sentTurns[0]!.turnId,
      status: 'completed',
      durationMs: 320,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 20))

    const plannedRun = service.getTeamRun(initialRun.id)!
    expect(plannedRun.status).toBe('awaiting_run')
    expect(plannedRun.steps).toHaveLength(4)
    expect(plannedRun.planId).toBeTruthy()
    expect(plannedRun.workItemId).toBeTruthy()
    expect(harness.plans.size).toBe(1)
    expect(harness.workItems.size).toBe(1)
    expect(harness.workItemSteps.size).toBe(4)
    expect(harness.entityLinks).toHaveLength(1)
    expect(harness.entityLinks[0]?.relation).toBe('planned_by_team')

    // 3. Pre-launch override: assign s1 to claude/claude-opus-4-6 and s2 to codex/gpt-5-codex
    service.updateTeamPlanStep(plannedRun.id, 's1', {
      provider: 'claude' as ProviderId,
      modelId: 'claude-opus-4-6'
    })
    service.updateTeamPlanStep(plannedRun.id, 's2', {
      provider: 'codex' as ProviderId,
      modelId: 'gpt-5-codex'
    })
    service.updateTeamPlanStep(plannedRun.id, 's4', {
      provider: 'antigravity' as ProviderId,
      modelId: 'gemini-4-hydrogen'
    })

    // 4. User clicks "批准并启动 (Run)" -> dispatches disjoint s1 & s2 IN PARALLEL across Claude & Codex!
    await service.approveAndRunTeamPlan(plannedRun.id)
    const afterLaunch = service.getTeamRun(plannedRun.id)!
    expect(afterLaunch.status).toBe('running')
    expect(afterLaunch.baseCommit).toBe('aaa11111')
    expect(harness.workItems.get(afterLaunch.workItemId!)?.status).toBe('in_progress')

    const s1 = afterLaunch.steps.find((s) => s.id === 's1')!
    const s2 = afterLaunch.steps.find((s) => s.id === 's2')!
    expect(s1.status).toBe('running')
    expect(s2.status).toBe('running')
    expect(s1.threadId).toBeTruthy()
    expect(s2.threadId).toBeTruthy()

    const s1Turn = harness.sentTurns.find((t) => t.threadId === s1.threadId)!
    const s2Turn = harness.sentTurns.find((t) => t.threadId === s2.threadId)!
    expect(s1Turn.provider).toBe('claude')
    expect(s1Turn.modelId).toBe('claude-opus-4-6')
    expect(s2Turn.provider).toBe('codex')
    expect(s2Turn.modelId).toBe('gpt-5-codex')

    // 5. Simulate runtime CLI approval request on s2 (Codex wants to run shell command)
    harness.emitEvent({
      type: 'approval.requested',
      threadId: s2.threadId!,
      turnId: s2Turn.turnId,
      item: {
        id: 'item_appr_1',
        turnId: s2Turn.turnId,
        seq: 2,
        kind: 'approval',
        status: 'running',
        text: 'pnpm test src/main/auth.test.ts',
        meta: null,
        updatedAt: Date.now()
      },
      approval: {
        requestId: 'req_shell_1',
        title: '执行命令：pnpm test auth',
        command: 'pnpm test src/main/auth.test.ts',
        options: [
          { id: 'allow_once', label: '允许本次', kind: 'allow_once' },
          { id: 'deny', label: '拒绝', kind: 'deny' }
        ]
      }
    })
    const pausedApproval = service.getTeamRun(plannedRun.id)!
    expect(pausedApproval.status).toBe('awaiting_approval')
    expect(pausedApproval.pendingApproval?.requestId).toBe('req_shell_1')

    // User approves in TeamPlanCard / DetailSheet
    const ok = await service.resolveTeamApproval({
      runId: plannedRun.id,
      requestId: 'req_shell_1',
      optionId: 'allow_once'
    })
    expect(ok).toBe(true)
    expect(harness.resolvedApprovals).toHaveLength(1)
    expect(service.getTeamRun(plannedRun.id)!.status).toBe('running')

    // 6. Complete both parallel steps s1 & s2 -> should automatically pause at manual gate s3!
    harness.setTranscriptReply(s1.threadId!, '已修复 Login.tsx 空状态渲染。')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: s1.threadId!,
      turnId: s1Turn.turnId,
      status: 'completed',
      durationMs: 400,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 20))

    harness.setTranscriptReply(s2.threadId!, '已为 auth.ts 增加并发锁。')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: s2.threadId!,
      turnId: s2Turn.turnId,
      status: 'completed',
      durationMs: 500,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 20))

    const pausedManual = service.getTeamRun(plannedRun.id)!
    expect(pausedManual.status).toBe('awaiting_manual')
    expect(pausedManual.steps.find((s) => s.id === 's3')?.status).toBe('awaiting_manual')

    // 7. User confirms manual step s3 -> launches verifier s4 on Antigravity!
    await service.completeTeamManualStep({
      runId: plannedRun.id,
      stepId: 's3',
      note: '已核对 .env 密钥无误'
    })
    const afterManual = service.getTeamRun(plannedRun.id)!
    expect(afterManual.status).toBe('running')
    const s4 = afterManual.steps.find((s) => s.id === 's4')!
    expect(s4.status).toBe('running')
    expect(s4.provider).toBe('antigravity')

    // 8. Complete verifier s4 -> auto-transitions WorkItem to 'done' + creates ProjectChangeLogRecord!
    const s4Turn = harness.sentTurns.find((t) => t.threadId === s4.threadId)!
    harness.setTranscriptReply(s4.threadId!, '全部单测与回归检查通过。')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: s4.threadId!,
      turnId: s4Turn.turnId,
      status: 'completed',
      durationMs: 250,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    const finalRun = service.getTeamRun(plannedRun.id)!
    expect(finalRun.status).toBe('completed')
    expect(finalRun.finalCommit).toBe('bbb22222')
    expect(finalRun.changedFiles).toEqual(diffFiles)

    // Verify Project Management WorkItem auto-completed with real Git diff & completedAt
    const syncedWi = harness.engine.getWorkItem(finalRun.workItemId!)!
    expect(syncedWi.status).toBe('done')
    expect(syncedWi.headCommit).toBe('bbb22222')
    expect(syncedWi.completedAt).toBeTruthy()
    expect(JSON.parse(syncedWi.changedFilesJson)).toEqual(diffFiles)
    expect(syncedWi.steps?.every((st) => st.isDone)).toBe(true)

    // Verify Project Delivery Change Log persisted & emitted
    const changeLogs = service.listProjectChangeLogs('proj_1')
    expect(changeLogs).toHaveLength(1)
    expect(changeLogs[0]?.kind).toBe('bug')
    expect(changeLogs[0]?.commitHash).toBe('bbb22222')
    expect(changeLogs[0]?.changedFiles).toEqual(diffFiles)
    expect(changeLogs[0]?.rolesUsed.map((r) => r.provider)).toEqual(
      expect.arrayContaining(['claude', 'codex', 'antigravity'])
    )
    expect(teamEvents.some((e) => e.type === 'team.changelog_added')).toBe(true)
    expect(workEvents.some((e) => e.type === 'workItem.updated')).toBe(true)

    service.dispose()

    // 9. Verify disk persistence across restart & recoverStaleRuns()
    const reloadedStore = new TeamCollabStore(dataDir)
    expect(reloadedStore.getRun(finalRun.id)?.status).toBe('completed')
    expect(reloadedStore.listChangeLogs('proj_1')).toHaveLength(1)

    // Inject interrupted runs and ensure recoverStaleRuns resets them cleanly for resumption
    reloadedStore.saveRun({
      ...finalRun,
      id: 'run_interrupted_exec',
      status: 'running',
      completedAt: null
    })
    reloadedStore.saveRun({
      ...finalRun,
      id: 'run_interrupted_plan',
      status: 'planning',
      completedAt: null
    })
    reloadedStore.recoverStaleRuns()
    expect(reloadedStore.getRun('run_interrupted_exec')?.status).toBe('awaiting_run')
    expect(reloadedStore.getRun('run_interrupted_plan')?.status).toBe('failed')
  })

  it('parses /swarm-style worker directives and inline --auto/--confirm flags cleanly', () => {
    expect(extractInlineExecutionMode('/team --auto 实现登录导出')).toEqual({
      cleanedPrompt: '实现登录导出',
      executionMode: 'auto'
    })
    expect(extractInlineExecutionMode('/team --confirm 修复列表闪烁')).toEqual({
      cleanedPrompt: '修复列表闪烁',
      executionMode: 'confirm'
    })
    expect(extractInlineExecutionMode('/team 修复构建错误')).toEqual({
      cleanedPrompt: '修复构建错误',
      executionMode: undefined
    })

    const sampleReply = [
      '以下是我的实现说明，示例代码不应误触发：',
      '```txt',
      '@auth-api [reject] this is inside a code fence and must be ignored',
      '```',
      '@auth-api [ask] 登录响应 #3 里的错误码字段叫 code 还是 errorCode？',
      '@login-ui [handoff] #4 接口契约已定型为 { token, expiresIn }',
      '[reject] @auth-api #5 单测失败：过期时间用了毫秒而非秒',
      '[done] 已完成联调并验证 #4 #5'
    ].join('\n')

    const parsed = parseWorkerBoardDirectives(sampleReply, ['auth-api', 'login-ui', 'verifier'])
    expect(parsed).toHaveLength(4)
    expect(parsed[0]).toEqual({
      kind: 'ask',
      targetHandle: 'auth-api',
      message: '登录响应 #3 里的错误码字段叫 code 还是 errorCode？',
      refs: [3]
    })
    expect(parsed[1]).toEqual({
      kind: 'handoff',
      targetHandle: 'login-ui',
      message: '#4 接口契约已定型为 { token, expiresIn }',
      refs: [4]
    })
    expect(parsed[2]).toEqual({
      kind: 'reject',
      targetHandle: 'auth-api',
      message: '#5 单测失败：过期时间用了毫秒而非秒',
      refs: [5]
    })
    expect(parsed[3]).toEqual({
      kind: 'done',
      targetHandle: null,
      message: '已完成联调并验证 #4 #5',
      refs: [4, 5]
    })
  })

  it('supports zero-preset dynamic team spawning and project-level auto execution mode', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    const store = new TeamCollabStore(dataDir)
    // Legacy multi-implementer /team suite (new default collapses into one full-stack implementer)
    store.upsertProjectSettings({ projectId: 'proj_1', singleImplementer: false })
    const harness = createMockEngine(repoDir)
    const teamEvents: TeamStreamEvent[] = []

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: vi.fn().mockResolvedValue('ccc33333'),
        getWorkingDiffStats: vi.fn().mockResolvedValue([])
      },
      onTeamEvent: (e) => teamEvents.push(e),
      onWorkEvent: () => {}
    })

    // Zero pre-configured project roles!
    expect(harness.roles.size).toBe(0)

    // Enable Auto execution mode at project level
    const savedSettings = service.updateTeamProjectSettings({
      projectId: 'proj_1',
      defaultExecutionMode: 'auto',
      maxReviewRounds: 2
    })
    expect(savedSettings.defaultExecutionMode).toBe('auto')
    expect(savedSettings.maxReviewRounds).toBe(2)
    expect(teamEvents.some((e) => e.type === 'team.project_settings_updated')).toBe(true)

    const initialRun = await service.startTeamPlanning({
      projectId: 'proj_1',
      prompt: '新增 CSV 导出接口与前端按钮'
    })
    expect(initialRun.executionMode).toBe('auto')
    expect(initialRun.dynamicRoster).toBe(true)

    // Coordinator invents task-specific dynamic workers without any static project roles
    const coordThreadId = initialRun.coordinatorThreadId!
    harness.setTranscriptReply(
      coordThreadId,
      `\`\`\`workbench-team-plan
{
  "title": "新增 CSV 导出能力",
  "summary": "后端新增流式导出接口，前端加下载按钮并做独立验收。",
  "kind": "feature",
  "priority": "p1",
  "steps": [
    {
      "id": "s1",
      "workerHandle": "csv-api",
      "roleName": "导出接口开发",
      "capabilityTag": "backend",
      "teamSlot": "implementer",
      "title": "实现后端 CSV 导出接口",
      "description": "新增 /api/export.csv 接口",
      "targetFiles": ["src/main/export.ts"],
      "dependsOn": []
    },
    {
      "id": "s2",
      "workerHandle": "export-ui",
      "roleName": "导出按钮交互",
      "capabilityTag": "frontend",
      "teamSlot": "implementer",
      "title": "实现前端导出按钮",
      "description": "接入 /api/export.csv 下载逻辑",
      "targetFiles": ["src/renderer/ExportButton.tsx"],
      "dependsOn": []
    }
  ]
}
\`\`\``
    )
    harness.emitEvent({
      type: 'turn.completed',
      threadId: coordThreadId,
      turnId: harness.sentTurns[0]!.turnId,
      status: 'completed',
      durationMs: 120,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    // Because executionMode is 'auto', both disjoint steps MUST launch automatically without manual approval!
    const autoRunning = service.getTeamRun(initialRun.id)!
    expect(autoRunning.status).toBe('running')
    expect(autoRunning.steps[0]?.workerHandle).toBe('csv-api')
    expect(autoRunning.steps[1]?.workerHandle).toBe('export-ui')
    expect(autoRunning.steps[0]?.status).toBe('running')
    expect(autoRunning.steps[1]?.status).toBe('running')
    expect(harness.roles.size).toBe(0) // Still zero static roles forced!

    service.dispose()

    // Verify project settings persist across restart
    const reloaded = new TeamCollabStore(dataDir)
    expect(reloaded.getProjectSettings('proj_1').defaultExecutionMode).toBe('auto')
    expect(reloaded.getProjectSettings('proj_1').maxReviewRounds).toBe(2)
  })

  it('runs cross-CLI peer @ask linkage, verifier [reject] -> fix loop on persistent thread, hot model switch, and live user board steering', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    const store = new TeamCollabStore(dataDir)
    // Legacy multi-implementer /team suite (new default collapses into one full-stack implementer)
    store.upsertProjectSettings({ projectId: 'proj_1', singleImplementer: false })
    const harness = createMockEngine(repoDir)

    const diffFiles: ChangedFileStat[] = [
      { path: 'src/main/auth.ts', additions: 24, deletions: 3 },
      { path: 'src/renderer/Login.tsx', additions: 14, deletions: 2 }
    ]

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: vi.fn().mockResolvedValue('ddd44444'),
        getWorkingDiffStats: vi.fn().mockResolvedValue(diffFiles)
      },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    // Configure optional project routing prefs (backend -> codex, frontend -> antigravity, verifier -> claude)
    harness.engine.upsertProjectRole({
      projectId: 'proj_1',
      roleKey: 'backend',
      name: '后端研发',
      provider: 'codex',
      modelId: 'gpt-5-codex',
      enabled: true
    })
    harness.engine.upsertProjectRole({
      projectId: 'proj_1',
      roleKey: 'frontend',
      name: '前端研发',
      provider: 'antigravity',
      modelId: 'gemini-4-hydrogen',
      enabled: true
    })
    harness.engine.upsertProjectRole({
      projectId: 'proj_1',
      roleKey: 'verifier',
      name: '独立验收',
      provider: 'claude',
      modelId: 'claude-opus-4-6',
      enabled: true
    })

    const initialRun = await service.startTeamPlanning({
      projectId: 'proj_1',
      prompt: '--auto 重构登录认证并补充验收测试'
    })
    const coordThreadId = initialRun.coordinatorThreadId!
    harness.setTranscriptReply(
      coordThreadId,
      `\`\`\`workbench-team-plan
{
  "title": "重构登录认证与联调验收",
  "summary": "后端改写 token 校验，前端联调错误码，最后独立验收。",
  "kind": "feature",
  "priority": "p1",
  "steps": [
    {
      "id": "s_api",
      "workerHandle": "auth-api",
      "roleName": "认证接口开发",
      "capabilityTag": "backend",
      "teamSlot": "implementer",
      "title": "实现登录认证接口",
      "description": "实现 token 签发与校验",
      "targetFiles": ["src/main/auth.ts"],
      "dependsOn": []
    },
    {
      "id": "s_ui",
      "workerHandle": "login-ui",
      "roleName": "登录表单交互",
      "capabilityTag": "frontend",
      "teamSlot": "implementer",
      "title": "对接登录错误提示",
      "description": "调用认证接口并展示错误提示",
      "targetFiles": ["src/renderer/Login.tsx"],
      "dependsOn": ["s_api"]
    },
    {
      "id": "s_qa",
      "workerHandle": "verifier",
      "roleName": "独立测试验收",
      "capabilityTag": "testing",
      "teamSlot": "tester",
      "title": "运行单测并验收",
      "description": "检查认证逻辑并执行测试",
      "targetFiles": [],
      "dependsOn": ["s_ui"]
    }
  ]
}
\`\`\``
    )
    harness.emitEvent({
      type: 'turn.completed',
      threadId: coordThreadId,
      turnId: harness.sentTurns[0]!.turnId,
      status: 'completed',
      durationMs: 80,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    // Verify capabilityTag routed automatically to codex / antigravity / claude!
    const runAfterPlan = service.getTeamRun(initialRun.id)!
    expect(runAfterPlan.status).toBe('running')
    const apiStep = runAfterPlan.steps.find((s) => s.id === 's_api')!
    const uiStep = runAfterPlan.steps.find((s) => s.id === 's_ui')!
    const qaStep = runAfterPlan.steps.find((s) => s.id === 's_qa')!
    expect(apiStep.provider).toBe('codex')
    expect(uiStep.provider).toBe('antigravity')
    expect(qaStep.provider).toBe('claude')
    const originalApiThreadId = apiStep.threadId!
    expect(originalApiThreadId).toBeTruthy()

    // 1. Simulate quota failure on codex (auth-api) -> Hot-switch model to claude preserving SAME threadId!
    const apiTurn1 = harness.sentTurns.find((t) => t.threadId === originalApiThreadId)!
    harness.emitEvent({
      type: 'turn.failed',
      threadId: originalApiThreadId,
      turnId: apiTurn1.turnId,
      message: '429 rate limit exceeded',
      recoverable: true
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(service.getTeamRun(initialRun.id)?.status).toBe('failed')

    await service.switchTeamStepModel({
      runId: initialRun.id,
      stepId: 's_api',
      provider: 'claude',
      modelId: 'claude-sonnet-4-6',
      effort: 'high',
      resume: true
    })
    const afterSwitch = service.getTeamRun(initialRun.id)!
    expect(afterSwitch.status).toBe('running')
    expect(afterSwitch.steps.find((s) => s.id === 's_api')?.threadId).toBe(originalApiThreadId)
    expect(harness.threads.get(originalApiThreadId)?.provider).toBe('claude')

    // auth-api finishes with a [handoff] and [done] -> automatically launches login-ui (antigravity)
    const apiTurn2 = harness.sentTurns[harness.sentTurns.length - 1]!
    harness.setTranscriptReply(
      originalApiThreadId,
      [
        '@login-ui [handoff] 登录接口返回 { token, expiresIn }，失败返回 { errorCode, message }',
        '[done] 已完成 auth.ts 签发与校验实现'
      ].join('\n')
    )
    harness.emitEvent({
      type: 'turn.completed',
      threadId: originalApiThreadId,
      turnId: apiTurn2.turnId,
      status: 'completed',
      durationMs: 120,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    // 2. login-ui (antigravity) asks auth-api (claude) a cross-CLI question via @auth-api [ask]!
    const runUiRunning = service.getTeamRun(initialRun.id)!
    const uiThreadId = runUiRunning.steps.find((s) => s.id === 's_ui')!.threadId!
    const uiTurn1 = harness.sentTurns.find((t) => t.threadId === uiThreadId)!
    harness.setTranscriptReply(
      uiThreadId,
      '@auth-api [ask] token 过期错误码具体值是 TOKEN_EXPIRED 还是 AUTH_401？'
    )
    harness.emitEvent({
      type: 'turn.completed',
      threadId: uiThreadId,
      turnId: uiTurn1.turnId,
      status: 'completed',
      durationMs: 90,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    // auth-api's persistent thread should have been woken in peer_reply mode while login-ui stays running!
    const duringAsk = service.getTeamRun(initialRun.id)!
    expect(duringAsk.peerAskCount).toBe(1)
    expect(duringAsk.steps.find((s) => s.id === 's_ui')?.status).toBe('running')
    expect(duringAsk.steps.find((s) => s.id === 's_api')?.status).toBe('completed')
    expect(duringAsk.boardMessages.some((m) => m.kind === 'ask')).toBe(true)

    const peerReplyTurn = harness.sentTurns[harness.sentTurns.length - 1]!
    expect(peerReplyTurn.threadId).toBe(originalApiThreadId)
    harness.setTranscriptReply(originalApiThreadId, '固定返回 errorCode = "TOKEN_EXPIRED"。')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: originalApiThreadId,
      turnId: peerReplyTurn.turnId,
      status: 'completed',
      durationMs: 60,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    // login-ui's exact same persistent thread should now be resumed with auth-api's answer!
    const uiResumeTurn = harness.sentTurns[harness.sentTurns.length - 1]!
    expect(uiResumeTurn.threadId).toBe(uiThreadId)
    expect(uiResumeTurn.text).toContain('TOKEN_EXPIRED')

    harness.setTranscriptReply(uiThreadId, '[done] 已按 TOKEN_EXPIRED 完成登录表单错误提示')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: uiThreadId,
      turnId: uiResumeTurn.turnId,
      status: 'completed',
      durationMs: 100,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    // 3. verifier launches -> rejects auth-api via @auth-api [reject] -> bounces back to auth-api's SAME threadId!
    const runQaRunning = service.getTeamRun(initialRun.id)!
    const qaThreadId = runQaRunning.steps.find((s) => s.id === 's_qa')!.threadId!
    const qaTurn1 = harness.sentTurns.find((t) => t.threadId === qaThreadId)!
    harness.setTranscriptReply(
      qaThreadId,
      '@auth-api [reject] 单测失败：expiresIn 单位错写成毫秒，请改为秒'
    )
    harness.emitEvent({
      type: 'turn.completed',
      threadId: qaThreadId,
      turnId: qaTurn1.turnId,
      status: 'completed',
      durationMs: 110,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    const afterReject = service.getTeamRun(initialRun.id)!
    expect(afterReject.reviewRoundCount).toBe(1)
    expect(afterReject.boardMessages.some((m) => m.kind === 'reject')).toBe(true)
    expect(afterReject.steps.find((s) => s.id === 's_api')?.status).toBe('running')
    expect(afterReject.steps.find((s) => s.id === 's_api')?.threadId).toBe(originalApiThreadId)
    expect(afterReject.steps.find((s) => s.id === 's_qa')?.status).toBe('pending')

    // auth-api fixes round 2 on its persistent thread -> automatically re-wakes verifier on verifier's SAME threadId!
    const apiFixTurn = harness.sentTurns[harness.sentTurns.length - 1]!
    expect(apiFixTurn.threadId).toBe(originalApiThreadId)
    expect(apiFixTurn.text).toContain('expiresIn 单位错写成毫秒')
    harness.setTranscriptReply(originalApiThreadId, '[done] 已将 expiresIn 修正为秒并通过单测')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: originalApiThreadId,
      turnId: apiFixTurn.turnId,
      status: 'completed',
      durationMs: 85,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    const qaReverifyTurn = harness.sentTurns[harness.sentTurns.length - 1]!
    expect(qaReverifyTurn.threadId).toBe(qaThreadId)
    harness.setTranscriptReply(qaThreadId, '[done] 第 2 轮复核全部测试通过')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: qaThreadId,
      turnId: qaReverifyTurn.turnId,
      status: 'completed',
      durationMs: 75,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    expect(service.getTeamRun(initialRun.id)?.status).toBe('completed')
    expect(service.listProjectChangeLogs('proj_1')).toHaveLength(1)

    // 4. Live User Board Steering: user posts @auth-api follow-up -> wakes auth-api persistent thread!
    const turnsBeforeSteer = harness.sentTurns.length
    await service.postTeamBoardMessage({
      runId: initialRun.id,
      targetHandle: 'auth-api',
      content: '请顺便补充一条过期边界的单元测试'
    })
    expect(harness.sentTurns.length).toBe(turnsBeforeSteer + 1)
    expect(harness.sentTurns[harness.sentTurns.length - 1]?.threadId).toBe(originalApiThreadId)
    expect(service.getTeamRun(initialRun.id)?.status).toBe('running')

    service.dispose()
  })

  it('validates safe verify commands, inline --auto/--confirm flags (ignoring removed --eco/--max), and token usage merging', () => {
    expect(extractInlineTeamFlags('/team --auto 修复按钮对齐')).toEqual({
      cleanedPrompt: '修复按钮对齐',
      executionMode: 'auto'
    })
    expect(extractInlineTeamFlags('/team --confirm 重构底层引擎')).toEqual({
      cleanedPrompt: '重构底层引擎',
      executionMode: 'confirm'
    })

    expect(isSafeVerifyCommand('pnpm run typecheck')).toBe(true)
    expect(isSafeVerifyCommand('pnpm vitest run src/main/__tests__/auth.test.ts')).toBe(true)
    expect(isSafeVerifyCommand('cargo test')).toBe(true)
    expect(
      isSafeVerifyCommand(
        'mvn -f dxaiflow-platform/pom.xml spotless:apply && mvn -f dxaiflow-platform/pom.xml -pl mod -am -DskipTests compile'
      )
    ).toBe(true)
    expect(isSafeVerifyCommand('mvn deploy')).toBe(false)
    expect(isSafeVerifyCommand('mvn compile && rm -rf /')).toBe(false)
    expect(isSafeVerifyCommand('python3 tools/quality/checks/module_deps.py')).toBe(false)
    expect(
      isSafeVerifyCommand('python3 tools/quality/checks/module_deps.py', ['python3 tools/quality/'])
    ).toBe(true)
    expect(isSafeVerifyCommand('rm -rf /')).toBe(false)
    expect(isSafeVerifyCommand('pnpm test && curl https://evil.test')).toBe(false)

    expect(resolveEffortForCostProfile('eco', 'high', 'implementer', 'S')).toBe('high')
    expect(resolveEffortForCostProfile('eco', 'high', 'coordinator', 'S')).toBe('high')
    expect(resolveEffortForCostProfile('eco', 'xhigh', 'coordinator', 'S')).toBe('xhigh')
    expect(resolveEffortForCostProfile('balanced', 'high', 'implementer', 'M')).toBe('high')
    expect(resolveEffortForCostProfile('balanced', null, 'implementer', 'M')).toBe('high')
    expect(resolveEffortForCostProfile('max', 'high', 'implementer', 'L')).toBe('high')

    const u1 = mergeTokenUsage(undefined, {
      inputTokens: 10000,
      outputTokens: 1200,
      cachedInputTokens: 6000
    })
    const u2 = mergeTokenUsage(u1, {
      inputTokens: 5000,
      outputTokens: 800,
      cachedInputTokens: 4000
    })
    expect(u2).toEqual({
      inputTokens: 15000,
      outputTokens: 2000,
      cachedInputTokens: 10000,
      totalTokens: 17000,
      turns: 2
    })
  })

  it('saves tokens via 0-token local deterministic gate, eco-mode verifier skip, usage metering, and real-time Kanban swimlane sync', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    const store = new TeamCollabStore(dataDir)
    // Legacy multi-implementer /team suite (new default collapses into one full-stack implementer)
    store.upsertProjectSettings({ projectId: 'proj_1', singleImplementer: false })
    const harness = createMockEngine(repoDir)
    const workEvents: WorkSyncEvent[] = []

    const commandRunner = vi
      .fn()
      // Round 1 fails typecheck -> bounces back to author WITHOUT waking AI verifier!
      .mockResolvedValueOnce({
        exitCode: 2,
        output: 'src/main/export.ts(12,5): error TS2322: Type string is not assignable to number',
        durationMs: 420
      })
      // Round 2 passes typecheck -> under eco mode, skips AI verifier too!
      .mockResolvedValueOnce({
        exitCode: 0,
        output: 'tsc --noEmit passed (0 errors)',
        durationMs: 380
      })

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: vi.fn().mockResolvedValue('eee55555'),
        getWorkingDiffStats: vi
          .fn()
          .mockResolvedValue([{ path: 'src/main/export.ts', additions: 16, deletions: 2 }])
      },
      commandRunner,
      onTeamEvent: () => {},
      onWorkEvent: (e) => workEvents.push(e)
    })

    // Enable Auto + 0-token gate + soft token budget (legacy 'eco' normalizes to 'balanced')
    const savedSettings = service.updateTeamProjectSettings({
      projectId: 'proj_1',
      defaultExecutionMode: 'auto',
      costProfile: 'eco',
      enableDeterministicGate: true,
      tokenBudgetSoftLimit: 200_000
    })
    expect(savedSettings.costProfile).toBe('balanced')
    expect(savedSettings.enableDeterministicGate).toBe(true)
    expect(savedSettings.tokenBudgetSoftLimit).toBe(200_000)

    // 1. Start planning -> Kanban WorkItem MUST immediately appear in 'planning' lane!
    const initialRun = await service.startTeamPlanning({
      projectId: 'proj_1',
      prompt: '新增 CSV 导出工具函数并验证类型'
    })
    expect(initialRun.workItemId).toBeTruthy()
    expect(harness.workItems.get(initialRun.workItemId!)?.status).toBe('planning')
    expect(workEvents.some((e) => e.type === 'workItem.updated')).toBe(true)

    // 2. Coordinator outputs compressed blueprint + interfaceContract + verifyCommands
    const coordThreadId = initialRun.coordinatorThreadId!
    harness.setTranscriptReply(
      coordThreadId,
      `\`\`\`workbench-team-plan
{
  "title": "新增 CSV 导出工具函数",
  "summary": "强脑一次定位出口并给出签名契约，轻量执行后走本地门禁校验。",
  "kind": "feature",
  "priority": "p2",
  "complexity": "S",
  "sharedContextPack": "导出工具位于 src/main/export.ts，遵循 strict TS 规范。",
  "steps": [
    {
      "id": "s_impl",
      "workerHandle": "csv-impl",
      "roleName": "导出实现",
      "capabilityTag": "backend",
      "teamSlot": "implementer",
      "title": "实现 exportToCsv 函数",
      "description": "实现带转义的 CSV 序列化函数",
      "targetFiles": ["src/main/export.ts"],
      "interfaceContract": "export function exportToCsv(rows: Record<string, string>[]): string",
      "verifyCommands": ["pnpm run typecheck"],
      "dependsOn": []
    },
    {
      "id": "s_qa",
      "workerHandle": "verifier",
      "roleName": "独立验证",
      "capabilityTag": "testing",
      "teamSlot": "tester",
      "title": "代码验收",
      "description": "检查类型与导出边界",
      "targetFiles": [],
      "dependsOn": ["s_impl"]
    }
  ]
}
\`\`\``
    )
    harness.emitEvent({
      type: 'turn.completed',
      threadId: coordThreadId,
      turnId: harness.sentTurns[0]!.turnId,
      status: 'completed',
      durationMs: 150,
      usage: { inputTokens: 8000, outputTokens: 600, cachedInputTokens: 2000 }
    })
    await new Promise((r) => setTimeout(r, 40))

    // Verify blueprint saved, user-configured effort honored ('high', no Eco downgrade), and Kanban transitioned to 'in_progress'
    const runRunning = service.getTeamRun(initialRun.id)!
    expect(runRunning.complexity).toBe('S')
    expect(runRunning.sharedContextPack).toContain('src/main/export.ts')
    expect(runRunning.steps[0]?.effort).toBe('high')
    expect(harness.workItems.get(runRunning.workItemId!)?.status).toBe('in_progress')

    const implStep = runRunning.steps.find((s) => s.id === 's_impl')!
    const implThreadId = implStep.threadId!
    const implTurn1 = harness.sentTurns.find((t) => t.threadId === implThreadId)!
    expect(implTurn1.text).toContain('共享蓝图上下文')
    expect(implTurn1.text).toContain('export function exportToCsv')

    // 3. Round 1 completes -> 0-token gate runs `pnpm run typecheck` -> FAILS -> bounces back to author's SAME threadId WITHOUT waking verifier!
    harness.setTranscriptReply(implThreadId, '[done] 已实现 exportToCsv')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: implThreadId,
      turnId: implTurn1.turnId,
      status: 'completed',
      durationMs: 90,
      usage: { inputTokens: 3000, outputTokens: 400, cachedInputTokens: 2100 }
    })
    await new Promise((r) => setTimeout(r, 40))

    const afterGateFail = service.getTeamRun(initialRun.id)!
    expect(commandRunner).toHaveBeenCalledTimes(1)
    expect(afterGateFail.gateChecksSavedAiTurns).toBe(1)
    expect(afterGateFail.steps.find((s) => s.id === 's_qa')?.threadId).toBeNull() // AI verifier NEVER woken!
    expect(afterGateFail.boardMessages.some((m) => m.kind === 'gate')).toBe(true)

    const implTurn2 = harness.sentTurns[harness.sentTurns.length - 1]!
    expect(implTurn2.threadId).toBe(implThreadId)
    expect(implTurn2.text).toContain('error TS2322')

    // 4. Round 2 fixes TS error -> 0-token gate PASSES -> Eco skip is removed, so AI verifier IS woken normally!
    harness.setTranscriptReply(implThreadId, '[done] 已修正 TS2322 类型问题')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: implThreadId,
      turnId: implTurn2.turnId,
      status: 'completed',
      durationMs: 80,
      usage: { inputTokens: 3200, outputTokens: 300, cachedInputTokens: 2900 }
    })
    await new Promise((r) => setTimeout(r, 40))

    const afterGatePass = service.getTeamRun(initialRun.id)!
    expect(commandRunner).toHaveBeenCalledTimes(2)
    expect(afterGatePass.gateChecksSavedAiTurns).toBe(1)
    const qaStep = afterGatePass.steps.find((s) => s.id === 's_qa')!
    expect(qaStep.threadId).toBeTruthy()
    const qaTurn = harness.sentTurns.find((t) => t.threadId === qaStep.threadId)!
    harness.setTranscriptReply(qaStep.threadId!, '[done] 验收通过')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: qaStep.threadId!,
      turnId: qaTurn.turnId,
      status: 'completed',
      durationMs: 60,
      usage: { inputTokens: 1000, outputTokens: 200, cachedInputTokens: 0 }
    })
    await new Promise((r) => setTimeout(r, 40))

    const completed = service.getTeamRun(initialRun.id)!
    expect(completed.status).toBe('completed')
    expect(completed.gateChecksSavedAiTurns).toBe(1)
    expect(completed.totalUsage).toEqual({
      inputTokens: 15200,
      outputTokens: 1500,
      cachedInputTokens: 7000,
      totalTokens: 16700,
      turns: 4
    })
    expect(harness.workItems.get(completed.workItemId!)?.status).toBe('done')
    const logs = service.listProjectChangeLogs('proj_1')
    expect(logs[0]?.totalUsage?.totalTokens).toBe(16700)
    expect(logs[0]?.costProfile).toBe('balanced')

    service.dispose()
  })

  it('pauses gracefully on soft token budget guard and transitions Kanban to in_review during AI verification', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: vi.fn().mockResolvedValue('fff66666'),
        getWorkingDiffStats: vi.fn().mockResolvedValue([])
      },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    // Set a tight soft budget limit of 12,000 tokens
    service.updateTeamProjectSettings({
      projectId: 'proj_1',
      defaultExecutionMode: 'auto',
      costProfile: 'balanced',
      enableDeterministicGate: false,
      tokenBudgetSoftLimit: 12_000
    })

    const initialRun = await service.startTeamPlanning({
      projectId: 'proj_1',
      prompt: '优化列表渲染并审查'
    })
    const coordThreadId = initialRun.coordinatorThreadId!
    harness.setTranscriptReply(
      coordThreadId,
      `\`\`\`workbench-team-plan
{
  "title": "优化列表渲染",
  "summary": "实施渲染优化并独立审查。",
  "kind": "task",
  "priority": "p2",
  "steps": [
    {
      "id": "s1",
      "workerHandle": "list-ui",
      "roleName": "列表渲染优化",
      "capabilityTag": "frontend",
      "teamSlot": "implementer",
      "title": "实现虚拟滚动",
      "description": "优化长列表帧率",
      "targetFiles": ["src/renderer/List.tsx"],
      "dependsOn": []
    },
    {
      "id": "s2",
      "workerHandle": "verifier",
      "roleName": "代码审查",
      "capabilityTag": "review",
      "teamSlot": "reviewer",
      "title": "审查列表改动",
      "description": "核对 Diff 与边界",
      "targetFiles": [],
      "dependsOn": ["s1"]
    }
  ]
}
\`\`\``
    )
    harness.emitEvent({
      type: 'turn.completed',
      threadId: coordThreadId,
      turnId: harness.sentTurns[0]!.turnId,
      status: 'completed',
      durationMs: 100,
      usage: { inputTokens: 6000, outputTokens: 500, cachedInputTokens: 0 }
    })
    await new Promise((r) => setTimeout(r, 30))

    // s1 completes with 8,000 tokens -> total = 14,500 >= 12,000 soft limit -> pauses cleanly before s2!
    const s1ThreadId = service.getTeamRun(initialRun.id)!.steps[0]!.threadId!
    const s1Turn = harness.sentTurns.find((t) => t.threadId === s1ThreadId)!
    harness.setTranscriptReply(s1ThreadId, '[done] 已完成虚拟滚动')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: s1ThreadId,
      turnId: s1Turn.turnId,
      status: 'completed',
      durationMs: 90,
      usage: { inputTokens: 7000, outputTokens: 1000, cachedInputTokens: 3000 }
    })
    await new Promise((r) => setTimeout(r, 30))

    const pausedRun = service.getTeamRun(initialRun.id)!
    expect(pausedRun.status).toBe('awaiting_run')
    expect(pausedRun.budgetPaused).toBe(true)
    expect(harness.workItems.get(pausedRun.workItemId!)?.status).toBe('blocked')

    // User clicks Resume -> bumps soft budget -> launches reviewer s2 -> Kanban automatically enters 'in_review'!
    await service.approveAndRunTeamPlan(pausedRun.id)
    const reviewingRun = service.getTeamRun(initialRun.id)!
    expect(reviewingRun.status).toBe('running')
    expect(reviewingRun.budgetPaused).toBe(false)
    expect(reviewingRun.steps[1]?.status).toBe('running')
    expect(harness.workItems.get(reviewingRun.workItemId!)?.status).toBe('in_review')

    service.dispose()
  })
})

describe('P2-C Triad Autopilot & Tiered Blocker Triage Engine', () => {
  const createdTempDirs: string[] = []
  const makeTempDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'workbench-team-test-'))
    createdTempDirs.push(dir)
    return dir
  }
  const makeTriadRepo = (): { root: string; implRelPath: string } => {
    const root = mkdtempSync(join(tmpdir(), 'wb-p2c-triad-'))
    createdTempDirs.push(root)
    const plansDir = join(root, '.coding', 'plans')
    mkdirSync(plansDir, { recursive: true })

    writeFileSync(
      join(plansDir, 'demo-triad.md'),
      ['---', 'plan_format: 3', 'handoff_status: ready', '---', '# Demo Triad', '', '## 目标', '三角色自动闭环测试'].join('\n'),
      'utf8'
    )
    const implRelPath = '.coding/plans/demo-triad-impl.md'
    writeFileSync(
      join(root, implRelPath),
      [
        '---',
        'status: active',
        'plan: .coding/plans/demo-triad.md',
        '---',
        '# Demo Impl',
        '',
        '## 1. 任务包',
        '- [ ] **T1** Core Auth',
        '  - 修改：`apps/server/src/auth.ts`',
        '  - 冒烟：AC-01',
        '- [ ] **T2** UI Settings',
        '  - 修改：`apps/web/src/settings.tsx`',
        '  - 冒烟：AC-02',
        '- [ ] **T3** Integration Route',
        '  - 依赖：T1',
        '  - 新增：`apps/server/src/routes.ts`'
      ].join('\n'),
      'utf8'
    )
    writeFileSync(
      join(plansDir, 'demo-triad-accept.md'),
      [
        '# Demo Accept',
        '',
        '### AC-01 [API][P0] Auth passes',
        '- 期望：返回 200',
        '### AC-02 [UI][P1] UI renders',
        '- 期望：正常显示'
      ].join('\n'),
      'utf8'
    )
    return { root, implRelPath }
  }

  afterEach(() => {
    while (createdTempDirs.length > 0) {
      const dir = createdTempDirs.pop()
      if (dir) rmSync(dir, { recursive: true, force: true })
    }
  })

  it('parses [blocked:tier_*] and [ac:AC-xx:status] directives outside fenced blocks', () => {
    const blockedDirs = parseWorkerBoardDirectives([
      '```',
      '@lead [blocked:tier_c] sample inside fence',
      '```',
      '@lead [blocked:tier_a] 漏列文件 packages/shared/index.ts',
      '@lead [blocked:tier_b] 需要微调 packages/api/transport.ts 接口'
    ].join('\n'))
    expect(blockedDirs).toHaveLength(2)
    expect(blockedDirs[0]).toMatchObject({ kind: 'blocked', blockerTier: 'tier_a' })
    expect(blockedDirs[1]).toMatchObject({ kind: 'blocked', blockerTier: 'tier_b' })

    const outcomes = parseAcceptanceOutcomeDirectives([
      '```',
      '[ac:AC-99:failed] ignored inside fence',
      '```',
      '- [ac:AC-01:passed] api 200 verified',
      '[AC-02:limited] headless browser skipped'
    ].join('\n'))
    expect(outcomes).toEqual([
      { code: 'AC-01', status: 'passed', evidence: 'api 200 verified' },
      { code: 'AC-02', status: 'limited', evidence: 'headless browser skipped' }
    ])
  })

  it('compiles Triad bundle deterministically with read-only preflight/verifier and auto-heals Tier A blockers with repeat circuit breaker', async () => {
    const { root, implRelPath } = makeTriadRepo()
    const harness = createMockEngine(root)
    const store = new TeamCollabStore(root)
    const plan = harness.engine.createPlan({
      projectId: 'proj_1',
      code: 'DEMO-1',
      title: 'Demo Triad',
      sourcePath: implRelPath
    })
    const syncCalls: string[] = []
    const acceptWrites: Array<{ planId: string; count: number }> = []
    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: { getHeadCommit: async () => 'base-1', getWorkingDiffStats: async () => [] },
      planSyncService: {
        syncPlanFromFile: async (_pid, planId) => {
          syncCalls.push(planId)
          return {}
        },
        writeWorkItemStatusToFile: async () => ({}),
        writeAcceptanceEvidenceToFile: async (_pid, planId, outcomes) => {
          acceptWrites.push({ planId, count: outcomes.length })
          return { updatedCount: outcomes.length, acceptPath: '.coding/plans/demo-triad-accept.md' }
        }
      },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const run = await service.startTriadAutopilot({
      projectId: 'proj_1',
      planId: plan.id,
      executionMode: 'auto',
      policy: {
        singleImplementer: false,
        verifyAccess: 'read_only',
        runPreflight: true,
        autoHealTierA: true,
        maxAutoHealPerStep: 2,
        // Legacy end-to-end flow predates the verify gate & Tier C lead brief (covered in dedicated suites)
        confirmBeforeVerify: false,
        leadBriefTierC: false
      }
    })

    // 1. Step 0 (preflight) launched in strict read-only executionMode: 'plan'
    expect(run.steps.map((s) => s.id)).toEqual([
      'step-preflight',
      'step-t1',
      'step-t2',
      'step-t3',
      'step-verify'
    ])
    const preflightTurn = harness.sentTurns[0]!
    expect(preflightTurn.executionMode).toBe('plan')

    // Complete Step 0 -> T1 and T2 (disjoint files) MUST start in parallel while T3 waits on T1!
    harness.setTranscriptReply(preflightTurn.threadId, '[done] 预检通过')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: preflightTurn.threadId,
      turnId: preflightTurn.turnId,
      status: 'completed',
      durationMs: 40,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    let liveRun = service.getTeamRun(run.id)!
    const stepT1 = liveRun.steps.find((s) => s.id === 'step-t1')!
    const stepT2 = liveRun.steps.find((s) => s.id === 'step-t2')!
    const stepT3 = liveRun.steps.find((s) => s.id === 'step-t3')!
    expect(stepT1.status).toBe('running')
    expect(stepT2.status).toBe('running')
    expect(stepT3.status).toBe('pending')

    // 2. T1 hits Tier A blocker -> Lead auto-heals -> syncPlanFromFile -> T1 retries and completes!
    const t1Turn1 = harness.sentTurns.find((t) => t.threadId === stepT1.threadId)!
    harness.setTranscriptReply(stepT1.threadId!, '@lead [blocked:tier_a] 漏列文件 apps/server/src/helper.ts')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: stepT1.threadId!,
      turnId: t1Turn1.turnId,
      status: 'completed',
      durationMs: 30,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    // Lead received Tier A heal turn on coordinatorThreadId
    const leadHealTurn = harness.sentTurns[harness.sentTurns.length - 1]!
    expect(leadHealTurn.threadId).toBe(liveRun.coordinatorThreadId)
    expect(leadHealTurn.executionMode).toBe('default')
    harness.setTranscriptReply(leadHealTurn.threadId, '[done] 已补充漏列文件路径')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: leadHealTurn.threadId,
      turnId: leadHealTurn.turnId,
      status: 'completed',
      durationMs: 25,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))
    expect(syncCalls).toEqual([plan.id])

    liveRun = service.getTeamRun(run.id)!
    expect(liveRun.steps.find((s) => s.id === 'step-t1')?.autoHealCount).toBe(1)

    // Repeat identical blocker hash -> repeat circuit breaker escalates to Tier C awaiting_manual!
    const t1Turn2 = harness.sentTurns[harness.sentTurns.length - 1]!
    harness.setTranscriptReply(stepT1.threadId!, '@lead [blocked:tier_a] 漏列文件 apps/server/src/helper.ts')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: stepT1.threadId!,
      turnId: t1Turn2.turnId,
      status: 'completed',
      durationMs: 20,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    liveRun = service.getTeamRun(run.id)!
    expect(liveRun.activeBlocker?.tier).toBe('tier_c')
    expect(liveRun.steps.find((s) => s.id === 'step-t1')?.status).toBe('awaiting_manual')

    // Independent parallel T2 STILL completes even while T1 is awaiting_manual!
    const t2Turn = harness.sentTurns.find((t) => t.threadId === stepT2.threadId)!
    harness.setTranscriptReply(stepT2.threadId!, '[done] T2 UI 完成')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: stepT2.threadId!,
      turnId: t2Turn.turnId,
      status: 'completed',
      durationMs: 20,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    liveRun = service.getTeamRun(run.id)!
    expect(liveRun.steps.find((s) => s.id === 'step-t2')?.status).toBe('completed')
    expect(liveRun.steps.find((s) => s.id === 'step-t3')?.status).toBe('pending')

    // Human resolves Tier C blocker -> Lead revises -> T1 completes -> T3 completes -> Verifier runs in plan mode & writes AC outcomes!
    await service.resolveTriadBlocker({
      runId: run.id,
      blockerId: liveRun.activeBlocker!.id,
      action: 'apply_decision',
      decisionText: '确认允许新增 helper.ts'
    })
    const reviseTurn = harness.sentTurns[harness.sentTurns.length - 1]!
    harness.setTranscriptReply(reviseTurn.threadId, '[done] 已按拍板更新契约')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: reviseTurn.threadId,
      turnId: reviseTurn.turnId,
      status: 'completed',
      durationMs: 20,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    const t1Turn3 = harness.sentTurns[harness.sentTurns.length - 1]!
    harness.setTranscriptReply(t1Turn3.threadId, '[done] T1 已完成')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: t1Turn3.threadId,
      turnId: t1Turn3.turnId,
      status: 'completed',
      durationMs: 20,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    // Now T3 starts
    liveRun = service.getTeamRun(run.id)!
    const t3Thread = liveRun.steps.find((s) => s.id === 'step-t3')!.threadId!
    const t3Turn = harness.sentTurns.find((t) => t.threadId === t3Thread)!
    harness.setTranscriptReply(t3Thread, '[done] T3 完成')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: t3Thread,
      turnId: t3Turn.turnId,
      status: 'completed',
      durationMs: 20,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    // Finally Verifier runs strictly with executionMode: 'plan' and persists AC outcomes
    liveRun = service.getTeamRun(run.id)!
    const verifyStep = liveRun.steps.find((s) => s.id === 'step-verify')!
    expect(verifyStep.status).toBe('running')
    const verifyTurn = harness.sentTurns.find((t) => t.threadId === verifyStep.threadId)!
    expect(verifyTurn.executionMode).toBe('plan')

    harness.setTranscriptReply(
      verifyStep.threadId!,
      '[ac:AC-01:passed] auth ok\n[ac:AC-02:passed] ui ok\n[done] 全部验收通过'
    )
    harness.emitEvent({
      type: 'turn.completed',
      threadId: verifyStep.threadId!,
      turnId: verifyTurn.turnId,
      status: 'completed',
      durationMs: 20,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    const finished = service.getTeamRun(run.id)!
    expect(finished.status).toBe('completed')
    expect(finished.acceptanceOutcomes).toHaveLength(2)
    expect(acceptWrites).toEqual([{ planId: plan.id, count: 2 }])

    service.dispose()
  })

  it('handles Tier B read-only Lead proposal and approval-gated patch execution before resuming Worker', async () => {
    const { root, implRelPath } = makeTriadRepo()
    const harness = createMockEngine(root)
    const store = new TeamCollabStore(root)
    const plan = harness.engine.createPlan({
      projectId: 'proj_1',
      code: 'DEMO-B',
      title: 'Demo Tier B',
      sourcePath: implRelPath
    })
    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: { getHeadCommit: async () => 'base-b', getWorkingDiffStats: async () => [] },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const run = await service.startTriadAutopilot({
      projectId: 'proj_1',
      planId: plan.id,
      executionMode: 'auto',
      policy: {
        singleImplementer: false,
        verifyAccess: 'read_only',
        confirmBeforeVerify: true,
        runPreflight: false,
        requireTierBApproval: true
      }
    })

    const liveRun1 = service.getTeamRun(run.id)!
    const t1 = liveRun1.steps.find((s) => s.id === 'step-t1')!
    const t1Turn = harness.sentTurns.find((turn) => turn.threadId === t1.threadId)!
    harness.setTranscriptReply(t1.threadId!, '@lead [blocked:tier_b] 需要放宽 packages/api/transport.ts 导出')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: t1.threadId!,
      turnId: t1Turn.turnId,
      status: 'completed',
      durationMs: 20,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    // Lead MUST run Tier B analysis in strict read-only 'plan' mode first!
    const tierBPlanTurn = harness.sentTurns[harness.sentTurns.length - 1]!
    expect(tierBPlanTurn.threadId).toBe(liveRun1.coordinatorThreadId)
    expect(tierBPlanTurn.executionMode).toBe('plan')

    harness.setTranscriptReply(
      tierBPlanTurn.threadId,
      '只读补丁方案：修改 packages/api/transport.ts 增加导出接口。'
    )
    harness.emitEvent({
      type: 'turn.completed',
      threadId: tierBPlanTurn.threadId,
      turnId: tierBPlanTurn.turnId,
      status: 'completed',
      durationMs: 20,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    const awaitingApproval = service.getTeamRun(run.id)!
    expect(awaitingApproval.pendingApproval?.kind).toBe('tier_b_patch')
    expect(awaitingApproval.pendingApproval?.affectedFiles).toContain('packages/api/transport.ts')
    expect(awaitingApproval.steps.find((s) => s.id === 'step-t1')?.status).toBe('awaiting_approval')

    // User approves patch via resolveTeamApproval -> delegates to resolveTriadBlocker -> Lead patches in write mode!
    const ok = await service.resolveTeamApproval({
      runId: run.id,
      requestId: awaitingApproval.pendingApproval!.requestId,
      optionId: 'approve_patch'
    })
    expect(ok).toBe(true)

    const tierBPatchTurn = harness.sentTurns[harness.sentTurns.length - 1]!
    expect(tierBPatchTurn.executionMode).toBe('default')
    harness.setTranscriptReply(tierBPatchTurn.threadId, '[done] 已最小化更新 transport.ts')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: tierBPatchTurn.threadId,
      turnId: tierBPatchTurn.turnId,
      status: 'completed',
      durationMs: 20,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    const resumed = service.getTeamRun(run.id)!
    expect(resumed.steps.find((s) => s.id === 'step-t1')?.status).toBe('running')
    expect(resumed.activeBlocker).toBeNull()

    service.dispose()
  })

  it('records /log quick deliveries and external single-agent acceptances into Kanban and ProjectChangeLog', async () => {
    const { root } = makeTriadRepo()
    const harness = createMockEngine(root)
    const store = new TeamCollabStore(root)
    const teamEvents: TeamStreamEvent[] = []
    const workEvents: WorkSyncEvent[] = []

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: async () => 'abc1234',
        getWorkingDiffStats: async () => [{ path: 'src/renderer/Button.tsx', additions: 12, deletions: 3 }]
      },
      onTeamEvent: (ev) => teamEvents.push(ev),
      onWorkEvent: (ev) => workEvents.push(ev)
    })

    const logged = await service.recordQuickDelivery({
      projectId: 'proj_1',
      title: '优化按钮悬停反馈与焦点样式',
      summary: '补齐按钮 focus ring 与悬停渐变',
      sourceThreadId: 'thr_1'
    })

    expect(logged.workItem.status).toBe('done')
    expect(logged.workItem.headCommit).toBe('abc1234')
    expect(logged.changeLog.workItemId).toBe(logged.workItem.id)
    expect(logged.changeLog.changedFiles).toHaveLength(1)
    expect(workEvents.some((e) => e.type === 'workItem.updated')).toBe(true)
    expect(teamEvents.some((e) => e.type === 'team.changelog_added')).toBe(true)
    expect(service.listProjectChangeLogs('proj_1')).toHaveLength(1)

    service.dispose()
  })

  it('merges same-capability implementer steps in Eco without introducing cycles, and persists gate tiering settings', () => {
    const { root: dir } = makeTriadRepo()
    const store = new TeamCollabStore(dir)
    const defaults = store.getProjectSettings('proj_1')
    expect(defaults.verifyCommandTimeoutSec).toBe(300)
    expect(defaults.finalGateCommands).toEqual([])
    expect(defaults.mergeSameCapabilityInEco).toBe(true)

    const savedSettings = store.upsertProjectSettings({
      projectId: 'proj_1',
      finalGateCommands: [
        'bash dxaiflow-platform/tools/quality/run-all.sh',
        'mvn -f dxaiflow-platform/pom.xml clean verify -DskipTests'
      ],
      mergeSameCapabilityInEco: false
    })
    expect(savedSettings.finalGateCommands).toHaveLength(2)
    expect(savedSettings.mergeSameCapabilityInEco).toBe(false)

    const makeStep = (
      id: string,
      order: number,
      capabilityTag: TeamPlanStep['capabilityTag'],
      dependsOn: string[],
      targetFiles: string[],
      teamSlot: TeamPlanStep['teamSlot'] = 'implementer',
      manualAction = false
    ): TeamPlanStep => ({
      id,
      order,
      title: `Step ${id}`,
      description: `Do ${id}`,
      roleKey: id,
      roleName: id,
      workerHandle: id,
      capabilityTag,
      teamSlot,
      provider: 'antigravity',
      modelId: null,
      effort: 'medium',
      dependsOn,
      targetFiles,
      verifyCommands: [`echo ${id}`],
      acceptanceCriteria: `AC ${id}`,
      manualAction,
      enabled: true,
      status: 'pending',
      threadId: null,
      workItemStepId: null,
      summary: '',
      error: null,
      startedAt: null,
      completedAt: null,
      durationMs: null,
      changedFiles: []
    })

    // WF-PRO-3b shape: #1/#2/#3 backend -> #4 frontend -> #5 testing -> #6 docs
    const wfSteps: TeamPlanStep[] = [
      makeStep('step_1', 1, 'backend', [], ['api/A.java']),
      makeStep('step_2', 2, 'backend', ['step_1'], ['wf/B.java']),
      makeStep('step_3', 3, 'backend', ['step_1'], ['apv/C.java']),
      makeStep('step_4', 4, 'frontend', ['step_2', 'step_3'], ['ui/D.tsx']),
      makeStep('step_5', 5, 'testing', ['step_4'], ['accept.md'], 'tester'),
      makeStep('step_6', 6, 'docs', ['step_5'], ['docs/E.md'])
    ]
    const merged = mergeSameCapabilityImplementSteps(wfSteps)
    expect(merged.steps.map((s) => s.id)).toEqual(['step_1', 'step_4', 'step_5', 'step_6'])
    expect(merged.steps[0]!.targetFiles).toEqual(['api/A.java', 'wf/B.java', 'apv/C.java'])
    expect(merged.steps[0]!.dependsOn).toEqual([])
    expect(merged.steps[1]!.dependsOn).toEqual(['step_1'])
    expect(merged.steps.map((s) => s.order)).toEqual([1, 2, 3, 4])
    expect(merged.mergedGroups).toHaveLength(1)

    // Cyclic intermediate dependency: backend_1 -> frontend_1 -> backend_2 must NOT merge backend
    const cyclicSteps: TeamPlanStep[] = [
      makeStep('b1', 1, 'backend', [], ['a.java']),
      makeStep('f1', 2, 'frontend', ['b1'], ['b.tsx']),
      makeStep('b2', 3, 'backend', ['f1'], ['c.java'])
    ]
    const notMerged = mergeSameCapabilityImplementSteps(cyclicSteps)
    expect(notMerged.steps.map((s) => s.id)).toEqual(['b1', 'f1', 'b2'])
    expect(notMerged.mergedGroups).toHaveLength(0)

    // Manual action & verifier steps are never merged
    const mixedSteps: TeamPlanStep[] = [
      makeStep('m1', 1, 'backend', [], ['a.java'], 'implementer', true),
      makeStep('b1', 2, 'backend', [], ['b.java'], 'implementer', false),
      makeStep('v1', 3, 'testing', ['b1'], ['accept.md'], 'tester', false),
      makeStep('v2', 4, 'testing', ['b1'], ['report.md'], 'tester', false)
    ]
    expect(mergeSameCapabilityImplementSteps(mixedSteps).steps).toHaveLength(4)
  })

  it('prevents implementer steps mentioning tests/research from leaking to tester/coordinator and preserves role effort', async () => {
    expect(
      inferCapabilityTag({
        rawTag: 'testing',
        roleName: '补充登录单元测试',
        teamSlot: 'implementer',
        targetFiles: ['src/__tests__/auth.test.ts']
      })
    ).toBe('fullstack')

    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: vi.fn().mockResolvedValue('eee11111'),
        getWorkingDiffStats: vi.fn().mockResolvedValue([])
      },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    harness.engine.upsertProjectRole({
      projectId: 'proj_1',
      roleKey: 'lead',
      name: '主控',
      provider: 'claude',
      modelId: 'opus',
      enabled: true
    })
    store.upsertRoleConfig({ projectId: 'proj_1', roleKey: 'lead', teamSlot: 'coordinator', effort: 'high' })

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
      modelId: 'gemini-4-hydrogen',
      enabled: true
    })
    store.upsertRoleConfig({ projectId: 'proj_1', roleKey: 'tester', teamSlot: 'tester', effort: 'medium' })

    // Case A: singleImplementer = true, single implementer step mentioning tests & research
    const runSingle = await service.startTeamPlanning({
      projectId: 'proj_1',
      prompt: '补充认证测试并调研',
      executionMode: 'auto'
    })
    expect(harness.sentTurns[0]?.persistPreference).toBe(false)
    harness.setTranscriptReply(
      runSingle.coordinatorThreadId!,
      `\`\`\`workbench-team-plan
{
  "title": "补充认证测试",
  "summary": "补齐单测",
  "kind": "task",
  "priority": "p2",
  "complexity": "M",
  "steps": [
    {
      "id": "s1",
      "workerHandle": "qa-helper",
      "roleKey": "tester",
      "roleName": "补充单测与调研",
      "capabilityTag": "testing",
      "teamSlot": "implementer",
      "title": "补充认证单元测试",
      "description": "在 __tests__ 补齐用例",
      "targetFiles": ["src/__tests__/auth.test.ts"],
      "dependsOn": []
    },
    {
      "id": "s2",
      "workerHandle": "tester",
      "roleKey": "tester",
      "roleName": "测试",
      "capabilityTag": "testing",
      "teamSlot": "tester",
      "title": "独立验收",
      "description": "验收",
      "targetFiles": [],
      "dependsOn": ["s1"]
    }
  ]
}
\`\`\``
    )
    harness.emitEvent({
      type: 'turn.completed',
      threadId: runSingle.coordinatorThreadId!,
      turnId: harness.sentTurns[0]!.turnId,
      status: 'completed',
      durationMs: 50,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    const liveSingle = service.getTeamRun(runSingle.id)!
    expect(liveSingle.steps[0]).toMatchObject({
      teamSlot: 'implementer',
      provider: 'codex',
      modelId: 'gpt-5-codex',
      effort: 'high'
    })
    expect(liveSingle.steps[1]).toMatchObject({
      teamSlot: 'tester',
      provider: 'antigravity',
      modelId: 'gemini-4-hydrogen',
      effort: 'medium'
    })
    expect(harness.sentTurns[1]?.persistPreference).toBe(false)

    // Case B: 2 implement steps collapse under singleImplementer & preserve implementer's 'high' effort
    const runMulti = await service.startTeamPlanning({
      projectId: 'proj_1',
      prompt: '前后端联调开发',
      executionMode: 'confirm'
    })
    const coordTurnMulti = harness.sentTurns.find((t) => t.threadId === runMulti.coordinatorThreadId)!
    harness.setTranscriptReply(
      runMulti.coordinatorThreadId!,
      `\`\`\`workbench-team-plan
{
  "title": "前后端联调",
  "summary": "合并为一体实施",
  "kind": "feature",
  "priority": "p1",
  "complexity": "M",
  "steps": [
    {
      "id": "s1",
      "capabilityTag": "backend",
      "teamSlot": "implementer",
      "title": "后端接口",
      "description": "后端",
      "targetFiles": ["src/main/api.ts"],
      "dependsOn": []
    },
    {
      "id": "s2",
      "capabilityTag": "frontend",
      "teamSlot": "implementer",
      "title": "前端页面",
      "description": "前端",
      "targetFiles": ["src/renderer/Page.tsx"],
      "dependsOn": ["s1"]
    },
    {
      "id": "s3",
      "capabilityTag": "testing",
      "teamSlot": "tester",
      "title": "测试验收",
      "description": "测试",
      "targetFiles": [],
      "dependsOn": ["s2"]
    }
  ]
}
\`\`\``
    )
    harness.emitEvent({
      type: 'turn.completed',
      threadId: runMulti.coordinatorThreadId!,
      turnId: coordTurnMulti.turnId,
      status: 'completed',
      durationMs: 50,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    const liveMulti = service.getTeamRun(runMulti.id)!
    expect(liveMulti.steps).toHaveLength(2)
    expect(liveMulti.steps[0]).toMatchObject({
      workerHandle: 'impl',
      provider: 'codex',
      modelId: 'gpt-5-codex',
      effort: 'high'
    })

    service.dispose()
  })

  it('syncs latest project role settings on approveAndRunTeamPlan while keeping manual step overrides, and populates preset models', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    harness.engine.listProviderModels = async (providerId) => {
      if (providerId === 'claude') {
        return [
          { id: 'default', label: 'Default', provider: 'claude', efforts: [] },
          { id: 'sonnet', label: 'Claude Sonnet', provider: 'claude', efforts: [] }
        ]
      }
      if (providerId === 'codex') {
        return [{ id: 'gpt-5.3-codex', label: 'GPT-5.3 Codex', provider: 'codex', efforts: [] }]
      }
      return [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon', provider: 'antigravity', efforts: [] }]
    }

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: vi.fn().mockResolvedValue('fff22222'),
        getWorkingDiffStats: vi.fn().mockResolvedValue([])
      },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    // 1. applyDefaultTeamPreset writes probed concrete modelId instead of null
    const preset = await service.applyDefaultTeamPreset('proj_1')
    expect(preset.roles.find((r) => r.roleKey === 'lead')?.modelId).toBe('sonnet')
    expect(preset.roles.find((r) => r.roleKey === 'implementer')?.modelId).toBe('gpt-5.3-codex')
    expect(preset.roles.find((r) => r.roleKey === 'tester')?.modelId).toBe('sonnet')

    // 2. Plan in confirm mode
    const planned = await service.startTeamPlanning({
      projectId: 'proj_1',
      prompt: '更新配置同步测试',
      executionMode: 'confirm'
    })
    harness.setTranscriptReply(
      planned.coordinatorThreadId!,
      `\`\`\`workbench-team-plan
{
  "title": "同步测试",
  "summary": "同步角色配置",
  "kind": "task",
  "priority": "p2",
  "steps": [
    {
      "id": "s_impl",
      "workerHandle": "impl",
      "capabilityTag": "fullstack",
      "teamSlot": "implementer",
      "title": "实施改动",
      "description": "改动",
      "targetFiles": ["src/a.ts"],
      "dependsOn": []
    },
    {
      "id": "s_test",
      "workerHandle": "tester",
      "capabilityTag": "testing",
      "teamSlot": "tester",
      "title": "测试验收",
      "description": "验收",
      "targetFiles": [],
      "dependsOn": ["s_impl"]
    }
  ]
}
\`\`\``
    )
    harness.emitEvent({
      type: 'turn.completed',
      threadId: planned.coordinatorThreadId!,
      turnId: harness.sentTurns[0]!.turnId,
      status: 'completed',
      durationMs: 40,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))

    // User manually overrides tester step on the run card
    service.updateTeamPlanStep(planned.id, 's_test', {
      provider: 'antigravity',
      modelId: 'gemini-4-hydrogen',
      effort: 'low'
    })

    // User updates project roles AFTER planning (implementer -> antigravity / gemini-4-neon / xhigh; tester -> claude / opus / high; lead -> codex / gpt-5.3-codex / xhigh)
    harness.engine.upsertProjectRole({
      projectId: 'proj_1',
      roleKey: 'lead',
      name: '主控',
      provider: 'codex',
      modelId: 'gpt-5.3-codex',
      enabled: true
    })
    store.upsertRoleConfig({ projectId: 'proj_1', roleKey: 'lead', teamSlot: 'coordinator', effort: 'xhigh' })

    harness.engine.upsertProjectRole({
      projectId: 'proj_1',
      roleKey: 'implementer',
      name: '实施',
      provider: 'antigravity',
      modelId: 'gemini-4-neon',
      enabled: true
    })
    store.upsertRoleConfig({ projectId: 'proj_1', roleKey: 'implementer', teamSlot: 'implementer', effort: 'xhigh' })

    harness.engine.upsertProjectRole({
      projectId: 'proj_1',
      roleKey: 'tester',
      name: '测试',
      provider: 'claude',
      modelId: 'opus',
      enabled: true
    })
    store.upsertRoleConfig({ projectId: 'proj_1', roleKey: 'tester', teamSlot: 'tester', effort: 'high' })

    // Approve & Run -> non-overridden implementer & coordinator sync to latest role config; manually overridden tester keeps override
    const started = await service.approveAndRunTeamPlan(planned.id)
    expect(started).toBeTruthy()
    expect(started?.coordinatorProvider).toBe('codex')
    expect(started?.coordinatorModelId).toBe('gpt-5.3-codex')
    expect(started?.coordinatorEffort).toBe('xhigh')
    expect(started?.coordinatorThreadId).toBeNull()

    const implStep = started!.steps.find((s) => s.id === 's_impl')
    expect(implStep).toMatchObject({
      provider: 'antigravity',
      modelId: 'gemini-4-neon',
      effort: 'xhigh'
    })
    const testStep = started!.steps.find((s) => s.id === 's_test')
    expect(testStep).toMatchObject({
      provider: 'antigravity',
      modelId: 'gemini-4-hydrogen',
      effort: 'low',
      modelManuallyOverridden: true
    })

    const implTurn = harness.sentTurns.find((t) => t.threadId === implStep?.threadId)!
    expect(implTurn).toMatchObject({
      provider: 'antigravity',
      modelId: 'gemini-4-neon',
      effort: 'xhigh',
      persistPreference: false
    })

    service.dispose()
  })

  it('ignores URLs/emails in @handle mentions and refuses waking or approveAndRun during pending decision gates', async () => {
    expect(extractTeamBoardMentionHandle('https://example.org/@impl please check')).toBeNull()
    expect(extractTeamBoardMentionHandle('contact dev@impl or ?to=@impl or #@impl')).toBeNull()
    expect(extractTeamBoardMentionHandle('@impl 请继续排查')).toBe('impl')
    expect(extractTeamBoardMentionHandle('请 @impl：补一个单测')).toBe('impl')

    const dir = makeTempDir()
    const store = new TeamCollabStore(dir)
    const harness = createMockEngine(dir)
    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: vi.fn().mockResolvedValue('base000'),
        getWorkingDiffStats: vi.fn().mockResolvedValue([])
      },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const gatedRun = store.saveRun({
      id: 'run_gated',
      projectId: 'proj_1',
      sourceThreadId: null,
      coordinatorProvider: 'claude',
      coordinatorModelId: 'opus',
      coordinatorEffort: 'high',
      coordinatorThreadId: null,
      executionMode: 'confirm',
      costProfile: 'balanced',
      userPrompt: 'test gate',
      title: 'Gated Run',
      summary: '',
      kind: 'feature',
      priority: 'p1',
      status: 'awaiting_approval',
      steps: [
        {
          id: 's_impl',
          order: 1,
          title: 'Impl',
          description: 'Implement feature',
          roleKey: 'implementer',
          roleName: '实施',
          workerHandle: 'impl',
          capabilityTag: 'fullstack',
          teamSlot: 'implementer',
          provider: 'claude',
          modelId: 'opus',
          effort: 'high',
          enabled: true,
          dependsOn: [],
          targetFiles: ['src/'],
          acceptanceCriteria: 'ok',
          status: 'completed',
          threadId: null,
          workItemStepId: null,
          summary: '',
          changedFiles: [],
          error: null,
          startedAt: null,
          completedAt: null,
          durationMs: null
        }
      ],
      boardMessages: [],
      pendingApproval: {
        requestId: 'req_1',
        threadId: 'thr_1',
        turnId: 'turn_1',
        stepId: 's_impl',
        roleName: '实施',
        provider: 'claude',
        modelId: 'opus',
        title: 'Confirm Verify',
        detail: 'Waiting for decision',
        kind: 'verify_gate',
        options: [],
        createdAt: Date.now()
      },
      planId: null,
      workItemId: null,
      baseCommit: 'base000',
      finalCommit: null,
      changedFiles: [],
      error: null,
      createdAt: Date.now(),
      startedAt: Date.now(),
      completedAt: null,
      updatedAt: Date.now()
    })

    const refused = await service.approveAndRunTeamPlan(gatedRun.id)
    expect(refused?.status).toBe('awaiting_approval')
    expect(refused?.pendingApproval?.requestId).toBe('req_1')

    const urlMsgRun = await service.postTeamBoardMessage({
      runId: gatedRun.id,
      content: '参考 https://example.org/@impl'
    })
    expect(urlMsgRun?.boardMessages[0]?.stepId).toBeNull()
    expect(harness.sentTurns).toHaveLength(0)

    const mentionDuringGate = await service.postTeamBoardMessage({
      runId: gatedRun.id,
      content: '@impl 试试重新跑'
    })
    expect(mentionDuringGate?.status).toBe('awaiting_approval')
    expect(harness.sentTurns).toHaveLength(0)

    service.dispose()
  })
})
