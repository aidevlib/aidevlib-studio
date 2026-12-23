import { mkdtempSync } from 'node:fs'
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
  const dir = mkdtempSync(join(tmpdir(), 'wb-wf-t9-'))
  tempDirs.push(dir)
  return dir
}

const V1_PLAN = [
  '# 订单导出优化',
  '',
  '## 目标与改动范围',
  '- 支持异步生成导出任务。',
  '',
  '## 任务清单',
  '- [ ] T1 新增导出接口 `src/export/api.ts`',
  '  - 做法：返回 taskId 并异步落盘',
  '- [ ] T2 补充接口测试 `src/export/api.test.ts`',
  '  - 做法：验证任务创建与状态查询'
].join('\n')

describe('Workflow test plan timing & targeted retest scope (T9)', () => {
  it('delays /team test plan until cold-read passes, so revised plans are used for test planning', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    await mkdir(join(repoDir, '.coding', 'plans'), { recursive: true })
    await writeFile(join(repoDir, '.coding', 'plans', 'export.md'), V1_PLAN, 'utf8')

    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    harness.engine.getEffectiveProjectPreference = () => ({
      provider: 'antigravity',
      modelId: 'gemini-helium',
      effort: 'high'
    })
    const chatThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: '测试计划时机',
      provider: 'antigravity',
      modelId: 'gemini-helium',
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
      testPolicy: 'tester',
      prompt: '按 .coding/plans/export.md 执行'
    })
    const implThreadId = run.roleThreads!['implementer']!
    const testerThreadId = run.roleThreads!['tester']!

    // BEFORE cold-read passes: NO test plan turn sent yet, status is 'pending'
    expect(run.guidedTestCases?.status).toBe('pending')
    expect(harness.sentTurns.filter((t) => t.threadId === testerThreadId)).toHaveLength(0)

    // Cold-read #1 raises concern -> coordinator revises plan to v2
    await replyOnThread(harness, implThreadId, '## 理解\n清晰\n## 疑问与风险\n缺少导出大小上限\n## 结论\n需修正计划')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_cold_read_verdict')
    })
    // Still NO test plan turn during verdict!
    expect(harness.sentTurns.filter((t) => t.threadId === testerThreadId)).toHaveLength(0)

    const v2Plan = `${V1_PLAN}\n\n## 新增约束\n- 单次导出上限 10,000 行\n\n结论：修正计划`
    await replyOnThread(harness, chatThread.id, v2Plan)
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_cold_read')
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.retryCount).toBe(1)
    })
    // Still NO test plan turn during cold-read #2!
    expect(harness.sentTurns.filter((t) => t.threadId === testerThreadId)).toHaveLength(0)

    // Cold-read #2 passes -> NOW test plan starts (and temp plan file already has v2!)
    await replyOnThread(harness, implThreadId, '## 理解\n已包含 10,000 行上限\n## 疑问与风险\n无\n## 结论\n可直接实施')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_impl')
      expect(harness.sentTurns.filter((t) => t.threadId === testerThreadId)).toHaveLength(1)
    })
    expect(service.getTeamRun(run.id)?.guidedTestCases?.status).toBe('writing')
    const planOnDisk = await readFile(join(repoDir, run.tempPlanPaths!.implPath), 'utf8')
    expect(planOnDisk).toContain('单次导出上限 10,000 行')

    service.dispose()
  })

  it('starts pending test plan on wf_proceed after cold_read_exhausted', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    await mkdir(join(repoDir, '.coding', 'plans'), { recursive: true })
    await writeFile(join(repoDir, '.coding', 'plans', 'export.md'), V1_PLAN, 'utf8')

    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    harness.engine.getEffectiveProjectPreference = () => ({
      provider: 'antigravity',
      modelId: 'gemini-helium',
      effort: 'high'
    })
    const chatThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: 'wf_proceed 测试计划',
      provider: 'antigravity',
      modelId: 'gemini-helium',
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
      testPolicy: 'tester',
      prompt: '按 .coding/plans/export.md 执行'
    })
    const testerThreadId = run.roleThreads!['tester']!
    expect(harness.sentTurns.filter((t) => t.threadId === testerThreadId)).toHaveLength(0)

    const svc = service as unknown as {
      pauseWfRun: (runId: string, input: Record<string, unknown>) => Promise<unknown>
    }
    await svc.pauseWfRun(run.id, {
      phase: 'wf_cold_read_verdict',
      reason: 'cold_read_exhausted',
      title: '冷读修订超限',
      detail: '已连续修正 2 轮',
      checkpoint: { retryCount: 2 }
    })

    const paused = service.getTeamRun(run.id)!
    await service.resolveTeamApproval({
      runId: paused.id,
      requestId: paused.pendingApproval!.requestId,
      optionId: 'wf_proceed'
    })

    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_impl')
      expect(harness.sentTurns.filter((t) => t.threadId === testerThreadId)).toHaveLength(1)
    })

    service.dispose()
  })

  it('scopes retest prompt to review issues with retestSource=review after coordinator review rejection, and preserves test failure wording', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    await mkdir(join(repoDir, '.git', 'info'), { recursive: true })
    await writeFile(join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8')

    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    harness.engine.getEffectiveProjectPreference = () => ({
      provider: 'antigravity',
      modelId: 'gemini-helium',
      effort: 'high'
    })
    const chatThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: '评审复测范围',
      provider: 'antigravity',
      modelId: 'gemini-helium',
      effort: 'high'
    })

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: async () => 'abc123',
        getWorkingDiffStats: async () => [],
        getWorkingDiffPatch: async () => 'diff --git a/src/export/api.ts b/src/export/api.ts\n+ok\n'
      },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const run = await service.startWorkflowRun({
      projectId: 'proj_1',
      sourceThreadId: chatThread.id,
      workflowMode: 'do',
      prompt: '优化导出接口'
    })
    await replyOnThread(harness, chatThread.id, V1_PLAN)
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
    const implThreadId = cur.roleThreads!['implementer']!
    const testerThreadId = cur.roleThreads!['tester']!

    // Finish test plan & impl
    await replyOnThread(harness, testerThreadId, '## 测试计划\n- TC1 创建任务\n- TC2 查询状态')
    await replyOnThread(harness, implThreadId, '[done] 实施完成')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_test_verify')
    })

    // 1) Test failure -> retestSource === 'test' with updated wording
    await replyOnThread(harness, testerThreadId, 'FAIL: TC1 缺少参数校验\n@impl [reject] 补参数校验')
    await vi.waitFor(() => {
      const verifyStep = service.getTeamRun(run.id)?.steps.find((s) => s.id === 'step_verify')
      expect(verifyStep?.retestSource).toBe('test')
    })
    await replyOnThread(harness, implThreadId, '[done] 已补参数校验')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_test_verify')
    })
    const testRetestPrompt = lastTurnOn(harness, testerThreadId)!.text
    expect(testRetestPrompt).toContain('仅复测以下上轮失败项')
    expect(testRetestPrompt).toContain('以及受本次修复直接影响的用例')

    // Pass verify -> enter review
    await replyOnThread(harness, testerThreadId, '[done] 测试通过')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_review')
    })

    // 2) Review rejects with bullet list -> step_verify pending with retestSource === 'review'
    await replyOnThread(
      harness,
      chatThread.id,
      [
        '评审发现以下必须修复的问题：',
        '- 导出路径未校验目录穿越',
        '- 临时文件句柄在异常分支未关闭',
        '',
        '@impl [reject] 修复路径校验与句柄泄漏'
      ].join('\n')
    )
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_impl')
    })
    const verifyAfterReject = service.getTeamRun(run.id)!.steps.find((s) => s.id === 'step_verify')!
    expect(verifyAfterReject.status).toBe('pending')
    expect(verifyAfterReject.retestSource).toBe('review')
    expect(verifyAfterReject.retestAcs).toEqual([
      '导出路径未校验目录穿越',
      '临时文件句柄在异常分支未关闭'
    ])

    // Impl fixes -> tester receives targeted review retest prompt (NOT full regression!)
    await replyOnThread(harness, implThreadId, '[done] 已修复路径校验与句柄关闭')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_test_verify')
    })
    const reviewRetestPrompt = lastTurnOn(harness, testerThreadId)!.text
    expect(reviewRetestPrompt).toContain('请复测以下评审问题，以及受本次修复直接影响的用例，不要重复全量回归')
    expect(reviewRetestPrompt).toContain('导出路径未校验目录穿越')
    expect(reviewRetestPrompt).toContain('临时文件句柄在异常分支未关闭')
    expect(reviewRetestPrompt).not.toContain('请逐项执行测试验收')

    service.dispose()
  })
})
