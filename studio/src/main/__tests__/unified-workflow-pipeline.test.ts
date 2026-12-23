import { existsSync, mkdtempSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TeamCollabStore } from '../services/team-collab-store'
import { TeamOrchestratorService } from '../services/team-orchestrator-service'
import {
  cleanupTempDirs,
  createMockEngine,
  lastTurnOn,
  replyOnThread
} from './helpers/team-orchestrator-harness'

const tempDirs: string[] = []
afterEach(() => {
  cleanupTempDirs(tempDirs)
})
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'wb-wf-'))
  tempDirs.push(dir)
  return dir
}

describe('Unified /do & /team workflow pipeline (2026-12-22 batch 2)', () => {
  it('/do uses current thread as coordinator, delays role creation until single confirm gate, runs parallel test plan + targeted retest, appends context notes, and auto-deletes temp files on archive', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    await mkdir(join(repoDir, '.git', 'info'), { recursive: true })
    await writeFile(join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8')

    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    const chatThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: '登录优化讨论',
      provider: 'claude',
      modelId: 'claude-sonnet-4-6',
      effort: 'high'
    })

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: async () => 'abc123',
        getWorkingDiffStats: async () => [],
        getWorkingDiffPatch: async () => 'diff --git a/src/login.ts b/src/login.ts\n+ok\n'
      },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const initial = await service.startWorkflowRun({
      projectId: 'proj_1',
      sourceThreadId: chatThread.id,
      workflowMode: 'do',
      prompt: '修复登录 token 刷新竞态，凭证引用 process.env.AUTH_SECRET'
    })

    // Coordinator IS current thread — zero extra coordinator/implementer/tester threads yet!
    expect(initial.coordinatorThreadId).toBe(chatThread.id)
    expect(initial.workflowMode).toBe('do')
    expect(initial.tempPlanPaths?.implPath).toMatch(/^\.coding\/temp\/impl-plan\/.+\.md$/)
    expect(harness.sentTurns[0]?.threadId).toBe(chatThread.id)
    expect(harness.sentTurns[0]?.executionMode).toBe('plan')
    expect(harness.threads.size).toBe(1)

    // Coordinator Plan reply lands in temp file + compact summary card + single do_plan_gate approval
    await replyOnThread(
      harness,
      chatThread.id,
      [
        '# 修复登录刷新竞态',
        '- [ ] T1 增加 single-flight 锁 `src/login.ts`',
        '- [ ] T2 补充并发单测 `src/login.test.ts`',
        '- [ ] T3 验证构建通过'
      ].join('\n')
    )
    await vi.waitFor(() => {
      const r = service.getTeamRun(initial.id)
      expect(r?.status).toBe('awaiting_approval')
    })

    const gatedRun = service.getTeamRun(initial.id)!
    expect(gatedRun.pendingApproval?.kind).toBe('do_plan_gate')
    expect(existsSync(join(repoDir, gatedRun.tempPlanPaths!.implPath))).toBe(true)
    // Summary card only (must not dump raw full plan header repeatedly or extra threads)
    expect(gatedRun.boardMessages.some((m) => m.content.includes(gatedRun.tempPlanPaths!.implPath))).toBe(true)
    expect(harness.threads.size).toBe(1)
    expect(gatedRun.notices?.filter((n) => n.kind === 'blocking' && n.status === 'open')).toHaveLength(1)

    // User approves plan + tests with note -> NOW roles + context pack are created
    const approved = await service.resolveTeamApproval({
      runId: gatedRun.id,
      requestId: gatedRun.pendingApproval!.requestId,
      optionId: 'confirm_with_tests',
      note: '本地联调端口 9608'
    })
    expect(approved).toBe(true)

    const running = service.getTeamRun(gatedRun.id)!
    const implThreadId = running.roleThreads?.['implementer']
    const testerThreadId = running.roleThreads?.['tester']
    expect(implThreadId).toBeTruthy()
    expect(testerThreadId).toBeTruthy()
    expect(implThreadId).not.toBe(chatThread.id)

    const ctxPath = running.tempPlanPaths!.contextPath!
    const ctxInitial = await readFile(join(repoDir, ctxPath), 'utf8')
    expect(ctxInitial).toContain('process.env.AUTH_SECRET')
    expect(ctxInitial).toContain('本地联调端口 9608')

    // Parallel test plan finishes first
    await replyOnThread(harness, testerThreadId!, '## 测试用例\n- TC1 并发刷新只发一次请求')
    await vi.waitFor(() => {
      expect(service.getTeamRun(gatedRun.id)?.guidedTestCases?.status).toBe('ready')
    })
    expect(existsSync(join(repoDir, running.tempPlanPaths!.testPath!))).toBe(true)

    // Implementer finishes + emits [context-note]
    await replyOnThread(harness, implThreadId!, '已完成修复\n[context-note] 需先执行 pnpm build')
    await vi.waitFor(() => {
      expect(service.getTeamRun(gatedRun.id)?.steps.find((s) => s.id === 'step_verify')?.status).toBe('running')
    })
    expect(await readFile(join(repoDir, ctxPath), 'utf8')).toContain('需先执行 pnpm build')

    // Tester rejects TC1 -> implementer fixes -> targeted retest prompt ONLY asks for TC1
    await replyOnThread(harness, testerThreadId!, 'FAIL: TC1 并发第二次仍重发\n@impl [reject] 补锁边界')
    await vi.waitFor(() => {
      expect(service.getTeamRun(gatedRun.id)?.reviewRoundCount).toBe(1)
    })
    await replyOnThread(harness, implThreadId!, '已修复 TC1 并发锁')
    await vi.waitFor(() => {
      const lastTesterTurn = [...harness.sentTurns]
        .reverse()
        .find((t) => t.threadId === testerThreadId)
      expect(lastTesterTurn?.text).toContain('仅复测以下上轮失败项')
      expect(lastTesterTurn?.text).toContain('TC1')
    })

    // Targeted retest passes -> coordinator diff review on source thread
    await replyOnThread(harness, testerThreadId!, '[done] 测试全部通过')
    await vi.waitFor(() => {
      const lastCoordTurn = [...harness.sentTurns]
        .reverse()
        .find((t) => t.threadId === chatThread.id)
      expect(lastCoordTurn?.text).toContain('主控最终 Diff 评审')
    })

    await replyOnThread(harness, chatThread.id, '[done] 评审通过')
    await vi.waitFor(() => {
      expect(service.getTeamRun(gatedRun.id)?.status).toBe('completed')
    })

    // Temp plan/test/context files are auto-deleted on normal archive!
    expect(existsSync(join(repoDir, running.tempPlanPaths!.implPath))).toBe(false)
    expect(existsSync(join(repoDir, running.tempPlanPaths!.testPath!))).toBe(false)
    expect(existsSync(join(repoDir, running.tempPlanPaths!.contextPath!))).toBe(false)
    const finalRun = service.getTeamRun(gatedRun.id)!
    expect(finalRun.notices?.filter((n) => n.kind === 'completion')).toHaveLength(1)

    service.dispose()
  })

  it('/team adopts existing plan file without re-running Plan, auto-freezes, runs Markdown cold-read fast-path, and retains temp files on failure', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    await mkdir(join(repoDir, '.coding', 'plans'), { recursive: true })
    await writeFile(
      join(repoDir, '.coding', 'plans', 'existing.md'),
      '# 现有计划\n\n## 任务清单\n- [ ] T1 更新首页登录文案并核对排版\n- [ ] T2 运行基础校验确认无回归\n',
      'utf8'
    )

    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    const chatThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: '已有计划执行',
      provider: 'claude',
      modelId: 'claude-sonnet-4-6',
      effort: 'high'
    })

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: async () => 'abc123',
        getWorkingDiffStats: async () => []
      },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const run = await service.startWorkflowRun({
      projectId: 'proj_1',
      sourceThreadId: chatThread.id,
      workflowMode: 'team',
      testPolicy: 'smoke_only',
      prompt: '按 .coding/plans/existing.md 执行'
    })

    // No Plan turn fired on coordinator; auto-frozen directly into cold-read on implementer thread!
    expect(run.guidedFlow).toBe('from_plan')
    expect(run.status).toBe('running')
    expect(run.pendingApproval).toBeNull()
    const implThreadId = run.roleThreads?.['implementer'] ?? ''
    expect(implThreadId).toBeTruthy()
    expect(harness.sentTurns.some((t) => t.threadId === chatThread.id)).toBe(false)
    expect(harness.sentTurns[0]?.threadId).toBe(implThreadId)
    expect(harness.sentTurns[0]?.text).toContain('冷读校验')

    // Clean cold-read fast-path -> skips extra coordinator round-trip and starts coding directly
    await replyOnThread(harness, implThreadId, '## 理解\n更新文案\n## 疑问与风险\n无\n## 结论\n可直接实施')
    await vi.waitFor(() => {
      const implTurns = harness.sentTurns.filter((t) => t.threadId === implThreadId)
      expect(implTurns).toHaveLength(2)
      expect(implTurns[1]?.text).toContain('实施启动词')
    })

    // Simulate failure -> temp plan files MUST be retained for troubleshooting/resume!
    const failedTurn = lastTurnOn(harness, implThreadId)!
    harness.emitEvent({
      type: 'turn.failed',
      threadId: implThreadId,
      turnId: failedTurn.turnId,
      message: '模拟网络中断',
      recoverable: false
    })
    await harness.flushEvents()
    await vi.waitFor(() => {
      const paused = service.getTeamRun(run.id)
      expect(paused?.status).toBe('awaiting_approval')
      expect(paused?.pendingApproval?.kind).toBe('wf_pause')
    })
    expect(existsSync(join(repoDir, run.tempPlanPaths!.implPath))).toBe(true)
    expect(existsSync(join(repoDir, run.tempPlanPaths!.contextPath!))).toBe(true)

    service.dispose()
  })
})
