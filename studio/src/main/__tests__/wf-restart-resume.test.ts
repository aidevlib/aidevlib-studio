import { existsSync, mkdtempSync, unlinkSync } from 'node:fs'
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
  const dir = mkdtempSync(join(tmpdir(), 'wb-wf-t7-'))
  tempDirs.push(dir)
  return dir
}

const VALID_PLAN = [
  '# 重启续跑测试计划',
  '',
  '## 目标与改动范围',
  '- 验证重启、取消、失败后的断点续跑。',
  '',
  '## 任务清单',
  '- [ ] T1 修改核心逻辑 `src/app.ts`',
  '  - 做法：补充容错处理',
  '- [ ] T2 补充单测 `src/app.test.ts`',
  '  - 做法：覆盖异常场景'
].join('\n')

function makeService(store: TeamCollabStore, harness: ReturnType<typeof createMockEngine>): TeamOrchestratorService {
  return new TeamOrchestratorService({
    engine: harness.engine,
    store,
    gitService: {
      getHeadCommit: async () => 'abc123',
      getWorkingDiffStats: async () => [],
      getWorkingDiffPatch: async () => 'diff --git a/src/app.ts b/src/app.ts\n+ok\n'
    },
    onTeamEvent: () => {},
    onWorkEvent: () => {}
  })
}

describe('Workflow restart, cancel & guard recovery (T7)', () => {
  it('recovers and resumes from wf_gate, wf_impl (re-writing missing plan & restarting failed test plan), and wf_review across service restarts', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    await mkdir(join(repoDir, '.git', 'info'), { recursive: true })
    await writeFile(join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8')

    // ---- Phase 1: reach wf_gate, then restart ----
    const store1 = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    const chatThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: '重启恢复',
      provider: 'claude',
      modelId: 'claude-sonnet-4-6',
      effort: 'high'
    })
    const svc1 = makeService(store1, harness)

    const run = await svc1.startWorkflowRun({
      projectId: 'proj_1',
      sourceThreadId: chatThread.id,
      workflowMode: 'do',
      prompt: '做个容错优化'
    })
    await replyOnThread(harness, chatThread.id, VALID_PLAN)
    await vi.waitFor(() => {
      expect(svc1.getTeamRun(run.id)?.pendingApproval?.kind).toBe('do_plan_gate')
    })
    svc1.dispose()

    // Restart #1: rebuild store + service from same dataDir
    const store2 = new TeamCollabStore(dataDir)
    store2.recoverStaleRuns()
    const afterRestart1 = store2.getRun(run.id)!
    // The confirm gate only waits for the user, so it survives the restart as-is
    expect(afterRestart1.status).toBe('awaiting_approval')
    expect(afterRestart1.pendingApproval?.kind).toBe('do_plan_gate')

    const svc2 = makeService(store2, harness)
    const resumedGate = svc2.getTeamRun(run.id)!
    expect(resumedGate.status).toBe('awaiting_approval')
    expect(resumedGate.pendingApproval?.kind).toBe('do_plan_gate')

    // Approve gate with tests -> enters wf_impl + parallel wf_test_plan (still writing)
    await svc2.resolveTeamApproval({
      runId: resumedGate.id,
      requestId: resumedGate.pendingApproval!.requestId,
      optionId: 'confirm_with_tests'
    })
    const implRun = svc2.getTeamRun(run.id)!
    const implThreadId = implRun.roleThreads!['implementer']!
    const testerThreadId = implRun.roleThreads!['tester']!
    expect(implRun.wfCheckpoint?.phase).toBe('wf_impl')
    expect(implRun.guidedTestCases?.status).toBe('writing')

    // Simulate temp plan file deleted before restart
    const implPlanAbs = join(repoDir, implRun.tempPlanPaths!.implPath)
    unlinkSync(implPlanAbs)
    expect(existsSync(implPlanAbs)).toBe(false)
    svc2.dispose()

    // ---- Restart #2 during wf_impl + writing wf_test_plan ----
    const store3 = new TeamCollabStore(dataDir)
    store3.recoverStaleRuns()
    const afterRestart2 = store3.getRun(run.id)!
    expect(afterRestart2.status).toBe('awaiting_run')
    expect(afterRestart2.pendingApproval).toBeNull()
    expect(afterRestart2.error).toBe('应用已重启，可点击「启动执行」从中断处继续')
    expect(afterRestart2.steps.find((s) => s.id === 'step_impl')?.status).toBe('pending')
    expect(afterRestart2.guidedTestCases?.status).toBe('failed')

    const svc3 = makeService(store3, harness)
    const sentBeforeImplResume = harness.sentTurns.length
    await svc3.approveAndRunTeamPlan(run.id)

    // Temp plan file restored from guidedPlanMarkdown!
    expect(existsSync(implPlanAbs)).toBe(true)
    // Both parallel test plan AND implementation resumed!
    const newTurns = harness.sentTurns.slice(sentBeforeImplResume)
    expect(newTurns.some((t) => t.threadId === testerThreadId && t.text.includes('测试计划'))).toBe(true)
    expect(newTurns.some((t) => t.threadId === implThreadId && t.text.includes('git diff'))).toBe(true)
    expect(svc3.getTeamRun(run.id)?.guidedTestCases?.status).toBe('writing')

    // Complete test plan, impl, and test verify -> enter wf_review
    await replyOnThread(harness, testerThreadId, '## 测试计划\n- TC1 容错校验')
    await replyOnThread(harness, implThreadId, '[done] 实施完成')
    await vi.waitFor(() => {
      expect(svc3.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_test_verify')
    })
    await replyOnThread(harness, testerThreadId, '[done] 测试通过')
    await vi.waitFor(() => {
      expect(svc3.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_review')
    })
    svc3.dispose()

    // ---- Restart #3 during wf_review ----
    const store4 = new TeamCollabStore(dataDir)
    store4.recoverStaleRuns()
    expect(store4.getRun(run.id)?.status).toBe('awaiting_run')

    const svc4 = makeService(store4, harness)
    const sentBeforeReviewResume = harness.sentTurns.length
    await svc4.approveAndRunTeamPlan(run.id)

    const reviewTurns = harness.sentTurns.slice(sentBeforeReviewResume)
    expect(reviewTurns).toHaveLength(1)
    expect(reviewTurns[0]?.threadId).toBe(chatThread.id)
    expect(reviewTurns[0]?.text).toContain('主控最终 Diff 评审')

    await replyOnThread(harness, chatThread.id, '[done] 评审通过')
    await vi.waitFor(() => {
      expect(svc4.getTeamRun(run.id)?.status).toBe('completed')
    })
    svc4.dispose()
  })

  it('resumes to interrupted step after cancelTeamRun, rejects missing checkpoint, and guards legacy step actions', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    await mkdir(join(repoDir, '.git', 'info'), { recursive: true })
    await writeFile(join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8')

    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    const chatThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: '取消后恢复与护栏',
      provider: 'claude',
      modelId: 'claude-sonnet-4-6',
      effort: 'high'
    })
    const service = makeService(store, harness)

    const run = await service.startWorkflowRun({
      projectId: 'proj_1',
      sourceThreadId: chatThread.id,
      workflowMode: 'do',
      prompt: '容错改进'
    })
    await replyOnThread(harness, chatThread.id, VALID_PLAN)
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.pendingApproval?.kind).toBe('do_plan_gate')
    })
    let cur = service.getTeamRun(run.id)!
    await service.resolveTeamApproval({
      runId: cur.id,
      requestId: cur.pendingApproval!.requestId,
      optionId: 'confirm_no_tests'
    })
    cur = service.getTeamRun(run.id)!
    const implThreadId = cur.roleThreads!['implementer']!
    expect(cur.wfCheckpoint?.phase).toBe('wf_impl')

    // Legacy manual/takeover/handback methods are blocked for wf runs
    await expect(
      service.completeTeamManualStep({ runId: cur.id, stepId: 'step_impl' })
    ).rejects.toThrow('请在该角色会话中直接作答，或停止任务后重新启动')
    await expect(
      service.takeoverTeamStep({ runId: cur.id, stepId: 'step_impl' })
    ).rejects.toThrow('请在该角色会话中直接作答，或停止任务后重新启动')
    await expect(
      service.handbackTeamStep({ runId: cur.id, stepId: 'step_impl', mode: 'resume' })
    ).rejects.toThrow('请在该角色会话中直接作答，或停止任务后重新启动')

    // postTeamBoardMessage records message + appends context pack without waking step
    const turnsBeforePost = harness.sentTurns.length
    await service.postTeamBoardMessage({
      runId: cur.id,
      targetHandle: 'impl',
      content: '请注意兼容 Node 24'
    })
    expect(harness.sentTurns.length).toBe(turnsBeforePost)
    const ctxContent = await readFile(join(repoDir, cur.tempPlanPaths!.contextPath!), 'utf8')
    expect(ctxContent).toContain('请注意兼容 Node 24')

    // Cancel and restart via approveAndRunTeamPlan -> resumes wf_impl (NOT scheduleReadySteps!)
    await service.cancelTeamRun(cur.id)
    expect(service.getTeamRun(run.id)?.status).toBe('cancelled')

    const turnsBeforeRestart = harness.sentTurns.length
    await service.approveAndRunTeamPlan(cur.id)
    expect(harness.sentTurns.length).toBe(turnsBeforeRestart + 1)
    expect(lastTurnOn(harness, implThreadId)?.text).toContain('git diff')
    expect(service.getTeamRun(run.id)?.status).toBe('running')

    // Legacy wf run without wfCheckpoint throws descriptive error
    await service.cancelTeamRun(cur.id)
    store.saveRun({ ...service.getTeamRun(run.id)!, wfCheckpoint: null })
    await expect(service.approveAndRunTeamPlan(cur.id)).rejects.toThrow(
      '该任务缺少恢复信息，请重新发起 /do 或 /team'
    )

    service.dispose()
  })
})
