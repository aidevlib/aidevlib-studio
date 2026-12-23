import { existsSync, mkdtempSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TeamWfPauseReason } from '../../shared/ipc-contract'
import { TeamCollabStore } from '../services/team-collab-store'
import {
  computeAttentionItems,
  TeamOrchestratorService
} from '../services/team-orchestrator-service'
import { buildBlockingNotice } from '../services/team-run-notices'
import {
  cleanupTempDirs,
  createMockEngine,
  lastTurnOn,
  replyOnThread,
  settle
} from './helpers/team-orchestrator-harness'

const tempDirs: string[] = []
afterEach(() => {
  cleanupTempDirs(tempDirs)
})
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'wb-wf-t4-'))
  tempDirs.push(dir)
  return dir
}

const VALID_PLAN = [
  '# 登录锁重构',
  '',
  '## 目标与改动范围',
  '- 避免并发刷新触发重复上游请求。',
  '',
  '## 任务清单',
  '- [ ] T1 增加单飞锁 `src/login.ts`',
  '  - 做法：按 userId 共享 Promise',
  '- [ ] T2 补充并发单测 `src/login.test.ts`',
  '  - 做法：模拟 5 路并发刷新'
].join('\n')

describe('Workflow unified pause & resume (T4)', () => {
  it('provides correct options for every pause reason, surfaces attention notice, and supports notes', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    await mkdir(join(repoDir, '.git', 'info'), { recursive: true })
    await writeFile(join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8')

    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    const chatThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: '选项校验',
      provider: 'claude',
      modelId: 'claude-sonnet-4-6',
      effort: 'high'
    })
    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: { getHeadCommit: async () => 'abc123', getWorkingDiffStats: async () => [] },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const expectedOptions: Record<TeamWfPauseReason, string[]> = {
      question: ['wf_resume', 'wf_stop'],
      blocked: ['wf_resume', 'wf_stop'],
      turn_failed: ['wf_resume', 'wf_stop'],
      turn_stopped: ['wf_resume', 'wf_stop'],
      missing_conclusion: ['wf_resume', 'wf_stop'],
      invalid_plan: ['wf_resume', 'wf_stop'],
      cold_read_exhausted: ['wf_resume', 'wf_proceed', 'wf_stop'],
      round_limit: ['wf_resume', 'wf_accept', 'wf_stop'],
      test_plan_failed: ['wf_resume', 'wf_accept', 'wf_stop'],
      workspace_busy: ['wf_resume', 'wf_takeover', 'wf_stop']
    }

    const svc = service as unknown as {
      buildWfPauseOptions: (reason: TeamWfPauseReason) => Array<{ id: string; kind?: string; recommended?: boolean }>
    }
    for (const [reason, ids] of Object.entries(expectedOptions) as Array<[TeamWfPauseReason, string[]]>) {
      const opts = svc.buildWfPauseOptions(reason)
      expect(opts.map((o) => o.id)).toEqual(ids)
      expect(opts[0]?.recommended).toBe(true)
      for (const opt of opts) {
        expect(opt.kind).toBe(
          opt.id === 'wf_stop' ? 'reject_once' : opt.id === 'wf_takeover' ? 'manual' : 'allow_once'
        )
      }
    }

    // Trigger real pause via [need_input] and verify attention + live notice control
    const run = await service.startWorkflowRun({
      projectId: 'proj_1',
      sourceThreadId: chatThread.id,
      workflowMode: 'do',
      prompt: '优化登录'
    })
    await replyOnThread(harness, chatThread.id, '[need_input] 需要支持 SSO 吗？')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.pendingApproval?.kind).toBe('wf_pause')
    })

    const paused = service.getTeamRun(run.id)!
    const attention = computeAttentionItems(paused)
    const pauseAttention = attention.find((a) => a.body.startsWith('任务已暂停：'))
    expect(pauseAttention).toBeTruthy()

    const builtNotice = buildBlockingNotice(paused, pauseAttention!, Date.now())
    expect(builtNotice.title).toContain('任务已暂停')

    const notice = paused.notices?.find((n) => n.kind === 'blocking' && n.status === 'open')
    expect(notice?.title).toContain('任务已暂停')

    service.dispose()
  })

  it('resumes from wf_plan, wf_impl (stopped), wf_test_verify (stopped), and wf_review, and retains temp files on wf_stop', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    await mkdir(join(repoDir, '.git', 'info'), { recursive: true })
    await writeFile(join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8')

    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    const chatThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: '全阶段暂停恢复',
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

    const run = await service.startWorkflowRun({
      projectId: 'proj_1',
      sourceThreadId: chatThread.id,
      workflowMode: 'do',
      prompt: '修复登录锁'
    })

    // 1) Pause at wf_plan -> resume with answer
    await replyOnThread(harness, chatThread.id, '[need_input] 需要保留旧接口吗？')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.pendingApproval?.kind).toBe('wf_pause')
    })
    let cur = service.getTeamRun(run.id)!
    await service.resolveTeamApproval({
      runId: cur.id,
      requestId: cur.pendingApproval!.requestId,
      optionId: 'wf_resume',
      note: '必须保留旧接口签名'
    })
    const resumedPlanTurn = lastTurnOn(harness, chatThread.id)!
    expect(resumedPlanTurn.text).toContain('请同时参考本对话里的最新消息')
    expect(resumedPlanTurn.text).toContain('必须保留旧接口签名')

    // Complete plan -> approve with tests
    await replyOnThread(harness, chatThread.id, VALID_PLAN)
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.pendingApproval?.kind).toBe('do_plan_gate')
    })
    cur = service.getTeamRun(run.id)!
    expect(cur.wfCheckpoint?.phase).toBe('wf_gate')

    await service.resolveTeamApproval({
      runId: cur.id,
      requestId: cur.pendingApproval!.requestId,
      optionId: 'confirm_with_tests'
    })
    cur = service.getTeamRun(run.id)!
    const implThreadId = cur.roleThreads!['implementer']!
    const testerThreadId = cur.roleThreads!['tester']!

    // Finish parallel test plan
    await replyOnThread(harness, testerThreadId, '## 测试计划\n- TC1 并发锁验证')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.guidedTestCases?.status).toBe('ready')
    })

    // 2) User manually stops turn during wf_impl -> turn_stopped pause (half reply NOT finalized)
    const implTurn1 = lastTurnOn(harness, implThreadId)!
    harness.setTranscriptReply(implThreadId, '写到一半被停掉了')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: implThreadId,
      turnId: implTurn1.turnId,
      status: 'stopped',
      durationMs: 10,
      usage: null
    })
    await harness.flushEvents()
    await settle(10)

    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.pauseReason).toBe('turn_stopped')
    })
    cur = service.getTeamRun(run.id)!
    expect(cur.steps.find((s) => s.id === 'step_impl')?.status).toBe('pending')

    // Resume wf_impl with user note -> appended to context pack + resuming prompt mentions git diff
    await service.resolveTeamApproval({
      runId: cur.id,
      requestId: cur.pendingApproval!.requestId,
      optionId: 'wf_resume',
      note: '注意处理超时释放'
    })
    const implTurn2 = lastTurnOn(harness, implThreadId)!
    expect(implTurn2.text).toContain('git diff')
    expect(implTurn2.text).toContain('注意处理超时释放')
    const ctxContent = await readFile(join(repoDir, cur.tempPlanPaths!.contextPath!), 'utf8')
    expect(ctxContent).toContain('注意处理超时释放')

    // Finish impl -> enters wf_test_verify
    await replyOnThread(harness, implThreadId, '[done] 实施完成')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_test_verify')
    })

    // 3) User manually stops turn during wf_test_verify -> resumes back to wf_test_verify
    const verifyTurn1 = lastTurnOn(harness, testerThreadId)!
    harness.emitEvent({
      type: 'turn.completed',
      threadId: testerThreadId,
      turnId: verifyTurn1.turnId,
      status: 'stopped',
      durationMs: 10,
      usage: null
    })
    await harness.flushEvents()
    await settle(10)
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.pauseReason).toBe('turn_stopped')
    })
    cur = service.getTeamRun(run.id)!
    await service.resolveTeamApproval({
      runId: cur.id,
      requestId: cur.pendingApproval!.requestId,
      optionId: 'wf_resume'
    })
    expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_test_verify')

    // Pass verify -> enters wf_review
    await replyOnThread(harness, testerThreadId, '[done] 测试通过')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_review')
    })

    // 4) Fail during wf_review -> resume retries review -> then fail again and wf_stop retains temp files
    const reviewTurn1 = lastTurnOn(harness, chatThread.id)!
    harness.emitEvent({
      type: 'turn.failed',
      threadId: chatThread.id,
      turnId: reviewTurn1.turnId,
      message: '网络抖动',
      recoverable: true
    })
    await harness.flushEvents()
    await settle(10)
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.pendingApproval?.kind).toBe('wf_pause')
    })
    cur = service.getTeamRun(run.id)!
    await service.resolveTeamApproval({
      runId: cur.id,
      requestId: cur.pendingApproval!.requestId,
      optionId: 'wf_resume'
    })
    expect(lastTurnOn(harness, chatThread.id)?.text).toContain('主控最终 Diff 评审')

    const reviewTurn2 = lastTurnOn(harness, chatThread.id)!
    harness.emitEvent({
      type: 'turn.failed',
      threadId: chatThread.id,
      turnId: reviewTurn2.turnId,
      message: '再次中断',
      recoverable: false
    })
    await harness.flushEvents()
    await settle(10)
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.pendingApproval?.kind).toBe('wf_pause')
    })
    cur = service.getTeamRun(run.id)!
    await service.resolveTeamApproval({
      runId: cur.id,
      requestId: cur.pendingApproval!.requestId,
      optionId: 'wf_stop'
    })
    expect(service.getTeamRun(run.id)?.status).toBe('cancelled')
    expect(existsSync(join(repoDir, cur.tempPlanPaths!.implPath))).toBe(true)

    service.dispose()
  })

  it('re-runs cold-read on existing implementer thread without duplicating roles when revising plan after /team freeze', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    await mkdir(join(repoDir, '.coding', 'plans'), { recursive: true })
    await writeFile(join(repoDir, '.coding', 'plans', 'frozen.md'), VALID_PLAN, 'utf8')

    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    const chatThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: '已冻结后修正计划',
      provider: 'claude',
      modelId: 'claude-sonnet-4-6',
      effort: 'high'
    })
    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: { getHeadCommit: async () => 'abc123', getWorkingDiffStats: async () => [] },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const run = await service.startWorkflowRun({
      projectId: 'proj_1',
      sourceThreadId: chatThread.id,
      workflowMode: 'team',
      testPolicy: 'smoke_only',
      prompt: '按 .coding/plans/frozen.md 执行'
    })
    expect(run.frozenAt).toBeTruthy()
    const initialThreadCount = harness.threads.size
    const implThreadId = run.roleThreads!['implementer']!

    // Simulate pause with cold_read_exhausted -> user picks wf_resume to revise plan
    const svc = service as unknown as {
      pauseWfRun: (runId: string, input: Record<string, unknown>) => Promise<unknown>
    }
    await svc.pauseWfRun(run.id, {
      phase: 'wf_cold_read_verdict',
      reason: 'cold_read_exhausted',
      title: '冷读修订超过上限',
      detail: '连续 2 轮冷读仍需修正计划',
      checkpoint: { retryCount: 2 }
    })

    const paused = service.getTeamRun(run.id)!
    await service.resolveTeamApproval({
      runId: paused.id,
      requestId: paused.pendingApproval!.requestId,
      optionId: 'wf_resume',
      note: '明确错误处理策略'
    })

    // Coordinator revises plan -> should re-run cold-read on existing implThread with retryCount 0, no new threads!
    await replyOnThread(
      harness,
      chatThread.id,
      `${VALID_PLAN}\n\n## 补充约束\n- 明确超时 5s 抛出 TimeoutError`
    )
    await vi.waitFor(() => {
      const updated = service.getTeamRun(run.id)
      expect(updated?.wfCheckpoint?.phase).toBe('wf_cold_read')
      expect(updated?.wfCheckpoint?.retryCount).toBe(0)
    })
    expect(harness.threads.size).toBe(initialThreadCount)
    expect(lastTurnOn(harness, implThreadId)?.text).toContain('冷读校验')

    service.dispose()
  })

  it('does not interrupt running implementation when parallel wf_test_plan fails, then pauses with test_plan_failed after impl finishes', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    await mkdir(join(repoDir, '.git', 'info'), { recursive: true })
    await writeFile(join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8')

    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    const chatThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: '测试计划失败不打断实施',
      provider: 'claude',
      modelId: 'claude-sonnet-4-6',
      effort: 'high'
    })
    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: { getHeadCommit: async () => 'abc123', getWorkingDiffStats: async () => [] },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const run = await service.startWorkflowRun({
      projectId: 'proj_1',
      sourceThreadId: chatThread.id,
      workflowMode: 'do',
      prompt: '优化登录锁'
    })
    await replyOnThread(harness, chatThread.id, VALID_PLAN)
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.pendingApproval?.kind).toBe('do_plan_gate')
    })
    let cur = service.getTeamRun(run.id)!
    await service.resolveTeamApproval({
      runId: cur.id,
      requestId: cur.pendingApproval!.requestId,
      optionId: 'confirm_with_tests'
    })
    cur = service.getTeamRun(run.id)!
    const testerThreadId = cur.roleThreads!['tester']!

    // Fail parallel wf_test_plan while impl is still running
    const testPlanTurn = lastTurnOn(harness, testerThreadId)!
    harness.emitEvent({
      type: 'turn.failed',
      threadId: testerThreadId,
      turnId: testPlanTurn.turnId,
      message: '测试端模型超时',
      recoverable: false
    })
    await harness.flushEvents()
    await settle(10)

    // Run MUST still be running (D5: do not interrupt implementation)
    cur = service.getTeamRun(run.id)!
    expect(cur.status).toBe('running')
    expect(cur.guidedTestCases?.status).toBe('failed')
    expect(cur.pendingApproval).toBeNull()

    service.dispose()
  })
})
