import { existsSync, mkdtempSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TeamCollabStore } from '../services/team-collab-store'
import { TeamOrchestratorService } from '../services/team-orchestrator-service'
import {
  buildWfFixFeedback,
  isWfColdReadCleanPass,
  listUncheckedPlanTasks,
  parseWfColdReadVerdict,
  parseWfFailedTestItems,
  stripWfColdReadVerdictLine
} from '../services/wf-reply-parsers'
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
  const dir = mkdtempSync(join(tmpdir(), 'wb-wf-t6-'))
  tempDirs.push(dir)
  return dir
}

const BASE_PLAN = [
  '# 结论判定测试计划',
  '',
  '## 目标与改动范围',
  '- 验证实施、测试、评审、冷读的边界判定逻辑。',
  '',
  '## 任务清单',
  '- [ ] T1 修改核心服务 `src/core.ts`',
  '  - 做法：补充边界判断与日志输出',
  '- [ ] T2 补充单元测试 `src/core.test.ts`',
  '  - 做法：覆盖正常与异常路径'
].join('\n')

describe('wf-reply-parsers pure helpers (T6)', () => {
  it('parseWfFailedTestItems ignores empty placeholders like 无 / 暂无 / none / 0 项', () => {
    const cleanReply = [
      '失败项：无',
      '失败项：暂无',
      '失败：没有',
      'FAIL: none',
      'FAIL: N/A',
      '失败项：0',
      '失败项：0 项',
      '[done] 测试全部通过'
    ].join('\n')
    expect(parseWfFailedTestItems(cleanReply)).toEqual([])

    const failedReply = 'FAIL: TC1 登录超时\n失败项：TC2 重试次数不对\n失败项：无'
    expect(parseWfFailedTestItems(failedReply)).toEqual(['TC1 登录超时', 'TC2 重试次数不对'])
  })

  it('isWfColdReadCleanPass handles Chinese negations properly', () => {
    expect(isWfColdReadCleanPass('## 疑问与风险\n无\n## 结论\n不可直接实施')).toBe(false)
    expect(isWfColdReadCleanPass('## 疑问与风险\n无\n## 结论\n不能直接实施')).toBe(false)
    expect(isWfColdReadCleanPass('## 疑问与风险\n无\n## 结论\n无需修正计划，可直接实施')).toBe(true)
    expect(isWfColdReadCleanPass('## 疑问与风险\n无\n## 结论\n不需要修正计划，可直接实施')).toBe(true)
    expect(isWfColdReadCleanPass('## 疑问与风险\n1. 接口未定\n## 结论\n可直接实施')).toBe(false)
  })

  it('parseWfColdReadVerdict scans bottom-up, handles negations, and returns null when ambiguous', () => {
    expect(parseWfColdReadVerdict('讨论中提到修正计划。\n\n结论：批准实施')).toBe('approve')
    expect(parseWfColdReadVerdict('# 新计划\n- [ ] T1 a `src/a.ts`\n结论：修正计划')).toBe('revise')
    expect(parseWfColdReadVerdict('本方案无需修正计划，批准实施。')).toBe('approve')
    expect(parseWfColdReadVerdict('不需要修正计划')).toBeNull()
    expect(parseWfColdReadVerdict('既可以批准实施也可以修正计划')).toBeNull()
    expect(parseWfColdReadVerdict('我看完了')).toBeNull()

    expect(stripWfColdReadVerdictLine('# 计划\n- [ ] T1 a `src/a.ts`\n\n结论：修正计划\n')).toBe(
      '# 计划\n- [ ] T1 a `src/a.ts`'
    )
  })

  it('buildWfFixFeedback includes key bullets and full report capped at 8000 chars', () => {
    const longReport = 'X'.repeat(9000)
    const fb = buildWfFixFeedback(['问题 A', '问题 B'], longReport)
    expect(fb).toContain('- 问题 A')
    expect(fb).toContain('- 问题 B')
    expect(fb).toContain('完整报告：')
    expect(fb.length).toBeLessThan(8100)
  })

  it('listUncheckedPlanTasks excludes checked tasks, code fences, and smoke sections', () => {
    const md = [
      '# 计划',
      '- [x] T1 已完成',
      '- [ ] T2 未完成',
      '```md',
      '- [ ] 代码块里的任务',
      '```',
      '## 冒烟测试',
      '- [ ] 冒烟项不算'
    ].join('\n')
    expect(listUncheckedPlanTasks(md)).toEqual(['T2 未完成'])
  })
})

describe('Workflow conclusions, retries, and round limits (T6)', () => {
  it('handles impl [need_input]/[blocked], reports unchecked tasks to tester/review, and pauses on test_plan_failed after impl', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    await mkdir(join(repoDir, '.git', 'info'), { recursive: true })
    await writeFile(join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8')

    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    const chatThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: '实施结论测试',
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
        getWorkingDiffPatch: async () => 'diff --git a/src/core.ts b/src/core.ts\n+ok\n'
      },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const run = await service.startWorkflowRun({
      projectId: 'proj_1',
      sourceThreadId: chatThread.id,
      workflowMode: 'do',
      prompt: '优化核心服务'
    })
    await replyOnThread(harness, chatThread.id, BASE_PLAN)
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

    // Impl prompt contains [need_input] & [blocked] guidance
    expect(lastTurnOn(harness, implThreadId)?.text).toContain('[need_input]')
    expect(lastTurnOn(harness, implThreadId)?.text).toContain('@lead [blocked]')

    // Fail parallel test plan while impl is running
    const tpTurn = lastTurnOn(harness, testerThreadId)!
    harness.emitEvent({
      type: 'turn.failed',
      threadId: testerThreadId,
      turnId: tpTurn.turnId,
      message: '测试端故障',
      recoverable: false
    })
    await harness.flushEvents()
    await settle(10)

    // Impl emits [need_input] -> pauses, step_impl NOT completed
    await replyOnThread(harness, implThreadId, '[need_input] 请提供测试账号角色名')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.pauseReason).toBe('question')
    })
    cur = service.getTeamRun(run.id)!
    expect(cur.steps.find((s) => s.id === 'step_impl')?.status).toBe('pending')

    // User resumes -> impl finishes without checking off tasks in plan file -> pauses with test_plan_failed!
    await service.resolveTeamApproval({
      runId: cur.id,
      requestId: cur.pendingApproval!.requestId,
      optionId: 'wf_resume',
      note: '角色名为 admin'
    })
    await replyOnThread(harness, implThreadId, '已完成部分代码')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.pauseReason).toBe('test_plan_failed')
    })
    cur = service.getTeamRun(run.id)!
    expect(cur.steps.find((s) => s.id === 'step_impl')?.status).toBe('completed')
    // Unchecked tasks posted to board
    expect(cur.boardMessages.some((m) => m.content.includes('未勾选'))).toBe(true)

    // User accepts skipping tests -> enters wf_review, whose prompt lists the unchecked tasks
    await service.resolveTeamApproval({
      runId: cur.id,
      requestId: cur.pendingApproval!.requestId,
      optionId: 'wf_accept'
    })
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_review')
    })
    expect(lastTurnOn(harness, chatThread.id)?.text).toContain('尚未勾选完成')
    expect(lastTurnOn(harness, chatThread.id)?.text).toContain('T1')

    service.dispose()
  })

  it('handles tester pass with 失败项：无 + [done], missing conclusion retry->pause, and round_limit pause keeping temp files', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    await mkdir(join(repoDir, '.git', 'info'), { recursive: true })
    await writeFile(join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8')

    const store = new TeamCollabStore(dataDir)
    store.upsertProjectSettings({ projectId: 'proj_1', maxReviewRounds: 1 })
    const harness = createMockEngine(repoDir)
    const chatThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: '测试结论与轮次上限',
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
        getWorkingDiffPatch: async () => 'diff --git a/src/core.ts b/src/core.ts\n+ok\n'
      },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const run = await service.startWorkflowRun({
      projectId: 'proj_1',
      sourceThreadId: chatThread.id,
      workflowMode: 'do',
      prompt: '优化核心服务'
    })
    await replyOnThread(harness, chatThread.id, BASE_PLAN)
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

    await replyOnThread(harness, testerThreadId, '## 测试计划\n- TC1 核心验证')
    await replyOnThread(harness, implThreadId, '[done] 实施完成')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_test_verify')
    })

    // 1) Missing conclusion -> 1 formatRetry -> still missing -> pause missing_conclusion
    const testerTurnsBefore = harness.sentTurns.filter((t) => t.threadId === testerThreadId).length
    await replyOnThread(harness, testerThreadId, '我跑了一下测试，看着还行。')
    await vi.waitFor(() => {
      expect(harness.sentTurns.filter((t) => t.threadId === testerThreadId).length).toBe(
        testerTurnsBefore + 1
      )
    })
    await replyOnThread(harness, testerThreadId, '还是没写结论标签。')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.pauseReason).toBe('missing_conclusion')
    })
    cur = service.getTeamRun(run.id)!
    expect(cur.status).toBe('awaiting_approval')

    // Resume test verify -> 1st failure (round 1 <= max 1) -> loops to impl with full report
    await service.resolveTeamApproval({
      runId: cur.id,
      requestId: cur.pendingApproval!.requestId,
      optionId: 'wf_resume'
    })
    await replyOnThread(
      harness,
      testerThreadId,
      '详细堆栈：Error at core.ts:42\nFAIL: TC1 返回值错误\n@impl [reject] 修复 core.ts:42'
    )
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_impl')
    })
    expect(lastTurnOn(harness, implThreadId)?.text).toContain('完整报告：')
    expect(lastTurnOn(harness, implThreadId)?.text).toContain('Error at core.ts:42')

    // Impl fixes -> 2nd failure (round 2 > max 1) -> round_limit pause (does NOT enter review!)
    await replyOnThread(harness, implThreadId, '[done] 尝试修复')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_test_verify')
    })
    await replyOnThread(harness, testerThreadId, 'FAIL: TC1 仍失败\n@impl [reject] 仍未修复')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.pauseReason).toBe('round_limit')
    })
    cur = service.getTeamRun(run.id)!
    expect(cur.status).toBe('awaiting_approval')
    expect(cur.status).not.toBe('completed')
    expect(existsSync(join(repoDir, cur.tempPlanPaths!.implPath))).toBe(true)

    // User clicks wf_resume -> reviewRoundCount resets to 0 and returns to wf_impl (NOT direct retest!)
    await service.resolveTeamApproval({
      runId: cur.id,
      requestId: cur.pendingApproval!.requestId,
      optionId: 'wf_resume'
    })
    await vi.waitFor(() => {
      const next = service.getTeamRun(run.id)
      expect(next?.reviewRoundCount).toBe(0)
      expect(next?.wfCheckpoint?.phase).toBe('wf_impl')
    })

    // Impl fixes -> tester replies `失败项：无` + `[done]` -> passes to review!
    await replyOnThread(harness, implThreadId, '[done] 彻底修好')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_test_verify')
    })
    await replyOnThread(harness, testerThreadId, '## 验收结果\n失败项：无\n[done] 测试全部通过')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_review')
    })

    // 2) Review missing conclusion -> 1 formatRetry -> still missing -> pauses (NEVER completes!)
    const coordTurnsBefore = harness.sentTurns.filter((t) => t.threadId === chatThread.id).length
    await replyOnThread(harness, chatThread.id, '代码风格还可以。')
    await vi.waitFor(() => {
      expect(harness.sentTurns.filter((t) => t.threadId === chatThread.id).length).toBe(
        coordTurnsBefore + 1
      )
    })
    await replyOnThread(harness, chatThread.id, '没有其他意见。')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.pauseReason).toBe('missing_conclusion')
    })
    expect(service.getTeamRun(run.id)?.status).toBe('awaiting_approval')
    expect(existsSync(join(repoDir, cur.tempPlanPaths!.implPath))).toBe(true)

    // Resume review -> reject with full report -> exceeds maxReviewRounds (1) on 2nd reject -> pauses, temp files remain
    await service.resolveTeamApproval({
      runId: cur.id,
      requestId: service.getTeamRun(run.id)!.pendingApproval!.requestId,
      optionId: 'wf_resume'
    })
    await replyOnThread(
      harness,
      chatThread.id,
      '评审明细：\n1. src/core.ts 第 18 行漏掉空值检查\n\n@impl [reject] 补空值检查'
    )
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_impl')
    })
    // Full review details passed to implementer (P9 fixed!)
    expect(lastTurnOn(harness, implThreadId)?.text).toContain('第 18 行漏掉空值检查')

    await replyOnThread(harness, implThreadId, '[done] 已补')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_test_verify')
    })
    await replyOnThread(harness, testerThreadId, '[done] 通过')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_review')
    })
    await replyOnThread(harness, chatThread.id, '@impl [reject] 仍有边界问题')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.pauseReason).toBe('round_limit')
    })
    cur = service.getTeamRun(run.id)!
    expect(cur.status).toBe('awaiting_approval')
    expect(existsSync(join(repoDir, cur.tempPlanPaths!.implPath))).toBe(true)

    service.dispose()
  })

  it('handles cold-read negation, verdict missing_conclusion, invalid revision, verdict line stripping, and cold_read_exhausted after 2 revisions', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    await mkdir(join(repoDir, '.coding', 'plans'), { recursive: true })
    await writeFile(join(repoDir, '.coding', 'plans', 'cr.md'), BASE_PLAN, 'utf8')

    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    const chatThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: '冷读裁决测试',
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
      prompt: '按 .coding/plans/cr.md 执行'
    })
    const implThreadId = run.roleThreads!['implementer']!

    // 1) Cold-read says "不可直接实施" -> MUST go to coordinator verdict (not fast-path!)
    await replyOnThread(harness, implThreadId, '## 理解\n有疑问\n## 疑问与风险\n接口不明确\n## 结论\n不可直接实施')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_cold_read_verdict')
    })

    // 2) Coordinator verdict missing conclusion -> 1 retry -> valid revise #1 (strips `结论：修正计划`)
    await replyOnThread(harness, chatThread.id, '我再看看。')
    await vi.waitFor(() => {
      expect(harness.sentTurns.filter((t) => t.threadId === chatThread.id)).toHaveLength(2)
    })
    const rev1 = `${BASE_PLAN}\n\n## 补充说明\n- 修订版 1 明确接口返回值\n\n结论：修正计划`
    await replyOnThread(harness, chatThread.id, rev1)
    await vi.waitFor(() => {
      const r = service.getTeamRun(run.id)
      expect(r?.wfCheckpoint?.phase).toBe('wf_cold_read')
      expect(r?.wfCheckpoint?.retryCount).toBe(1)
    })
    const fileAfterRev1 = await readFile(join(repoDir, run.tempPlanPaths!.implPath), 'utf8')
    expect(fileAfterRev1).toContain('修订版 1 明确接口返回值')
    expect(fileAfterRev1).not.toContain('结论：修正计划')

    // 3) Cold-read #2 raises concern -> coordinator revises #2
    await replyOnThread(harness, implThreadId, '## 疑问与风险\n还有边界\n## 结论\n需修正计划')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_cold_read_verdict')
    })
    const rev2 = `${BASE_PLAN}\n\n## 补充说明\n- 修订版 2 明确超时重试\n\n结论：修正计划`
    await replyOnThread(harness, chatThread.id, rev2)
    await vi.waitFor(() => {
      const r = service.getTeamRun(run.id)
      expect(r?.wfCheckpoint?.phase).toBe('wf_cold_read')
      expect(r?.wfCheckpoint?.retryCount).toBe(2)
    })

    // 4) Cold-read #3 raises concern -> coordinator still says revise -> MUST pause cold_read_exhausted (NOT enter wf_impl!)
    await replyOnThread(harness, implThreadId, '## 疑问与风险\n仍有歧义\n## 结论\n需修正计划')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_cold_read_verdict')
    })
    await replyOnThread(harness, chatThread.id, `${BASE_PLAN}\n结论：修正计划`)
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.pauseReason).toBe('cold_read_exhausted')
    })
    const exhausted = service.getTeamRun(run.id)!
    expect(exhausted.status).toBe('awaiting_approval')
    expect(exhausted.pendingApproval?.kind).toBe('wf_pause')
    expect(exhausted.pendingApproval?.options.map((o) => o.id)).toEqual([
      'wf_resume',
      'wf_proceed',
      'wf_stop'
    ])

    service.dispose()
  })
})
