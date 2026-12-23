import { existsSync, mkdtempSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TeamCollabStore } from '../services/team-collab-store'
import {
  parseWorkerBoardDirectives,
  pickConclusionDirective,
  TeamOrchestratorService
} from '../services/team-orchestrator-service'
import { classifyWfPlanReply, trimWfColdReadReport } from '../services/wf-reply-parsers'
import {
  cleanupTempDirs,
  createMockEngine,
  replyOnThread
} from './helpers/team-orchestrator-harness'

const tempDirs: string[] = []
afterEach(() => {
  cleanupTempDirs(tempDirs)
})
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'wb-wf-t3-'))
  tempDirs.push(dir)
  return dir
}

describe('classifyWfPlanReply (T3.5)', () => {
  it('classifies need_input / blocked directives first even if text has checkboxes', () => {
    const text = '# 计划\n- [ ] T1 待定 `src/a.ts`\n[need_input] 请确认使用 Redis 还是内存缓存？'
    const conclusion = pickConclusionDirective(parseWorkerBoardDirectives(text))
    expect(classifyWfPlanReply(text, { conclusion })).toEqual({
      kind: 'question',
      message: '请确认使用 Redis 还是内存缓存？'
    })

    const blockedText = '@lead [blocked] 缺少数据库 schema'
    const blockedConclusion = pickConclusionDirective(parseWorkerBoardDirectives(blockedText))
    expect(classifyWfPlanReply(blockedText, { conclusion: blockedConclusion })).toEqual({
      kind: 'blocked',
      message: '缺少数据库 schema'
    })
  })

  it('detects no_checklist, partial revision, underspecified tasks, and valid plan', () => {
    expect(classifyWfPlanReply('我打算先改登录再补测试，你觉得如何？')).toEqual({
      kind: 'invalid',
      why: 'no_checklist'
    })

    const fullPrev = [
      '# 完整计划',
      '## 目标与改动范围',
      '详细描述目标与边界、约束条件、回滚策略与接口签名，确保实施端完全清楚上下游依赖与边界条件。',
      '## 任务清单',
      '- [ ] T1 修改认证逻辑 `src/auth.ts`',
      '  - 做法：增加单飞锁并处理并发失败回滚与重试逻辑',
      '- [ ] T2 补充并发单元测试 `src/auth.test.ts`',
      '  - 做法：模拟 5 路并发刷新并验证只触发 1 次上游请求'
    ].join('\n')
    const partialReply = '# 计划\n- [ ] T1 改一下 `src/auth.ts`'
    expect(classifyWfPlanReply(partialReply, { previousPlan: fullPrev })).toEqual({
      kind: 'invalid',
      why: 'partial'
    })

    const underspecifiedPlan = [
      '# 计划',
      '- [ ] T1 修改登录',
      '- [ ] T2 优化体验',
      '- [ ] T3 补测试 `src/a.test.ts`'
    ].join('\n')
    expect(classifyWfPlanReply(underspecifiedPlan)).toEqual({
      kind: 'invalid',
      why: 'underspecified'
    })

    expect(classifyWfPlanReply(fullPrev)).toEqual({ kind: 'plan' })
  })
})

describe('trimWfColdReadReport (T3.1)', () => {
  it('keeps reports within budget unchanged and drops ## 理解 before truncating oversized reports', () => {
    const short = '## 理解\n内容\n## 疑问与风险\n1. 问题A\n## 结论\n需修正计划'
    expect(trimWfColdReadReport(short, 20_000)).toBe(short)

    const longUnderstanding = '理解'.repeat(6000)
    const report = `## 理解\n${longUnderstanding}\n## 疑问与风险\n${'疑问'.repeat(200)}最后一个关键问题\n## 结论\n需修正计划`
    const trimmed = trimWfColdReadReport(report, 1000)
    expect(trimmed).not.toContain('## 理解')
    expect(trimmed).toContain('最后一个关键问题')
    expect(trimmed.length).toBeLessThanOrEqual(1000)

    const huge = `## 理解\n简短\n## 疑问与风险\n${'X'.repeat(25_000)}`
    const hardTruncated = trimWfColdReadReport(huge, 20_000)
    expect(hardTruncated.length).toBeLessThanOrEqual(20_000)
    expect(hardTruncated.endsWith('（报告过长，已截断）')).toBe(true)
  })
})

describe('Workflow sendWfTurn, checkpoint, and plan validation (T3)', () => {
  it('pauses on [need_input] in /team without writing plan file or creating implementer thread', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    await mkdir(join(repoDir, '.git', 'info'), { recursive: true })
    await writeFile(join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8')

    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    const chatThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: '需求讨论',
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
      prompt: '加一个导出功能'
    })
    expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_plan')

    await replyOnThread(
      harness,
      chatThread.id,
      '在制定计划前需要确认：\n1. 导出格式需要 CSV 还是 Excel？\n\n[need_input] 请确认导出格式（CSV 或 Excel）'
    )
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.status).toBe('awaiting_approval')
    })

    const paused = service.getTeamRun(run.id)!
    expect(paused.pendingApproval?.kind).toBe('wf_pause')
    expect(paused.wfCheckpoint?.pauseReason).toBe('question')
    expect(paused.guidedPlanMarkdown).toBeNull()
    expect(existsSync(join(repoDir, paused.tempPlanPaths!.implPath))).toBe(false)
    // No implementer or tester threads were created
    expect(harness.threads.size).toBe(1)

    service.dispose()
  })

  it('retries once on missing checklist and pauses with invalid_plan on second failure', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    await mkdir(join(repoDir, '.git', 'info'), { recursive: true })
    await writeFile(join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8')

    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    const chatThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: '缺清单测试',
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
      prompt: '整理日志模块'
    })

    // First invalid reply -> triggers 1 format retry
    await replyOnThread(harness, chatThread.id, '这里只是一段思路摘要，没有任何清单项。')
    await vi.waitFor(() => {
      expect(harness.sentTurns).toHaveLength(2)
    })
    expect(harness.sentTurns[1]?.text).toContain('如果上一版本来就是完整版，请原样完整输出')
    expect(existsSync(join(repoDir, run.tempPlanPaths!.implPath))).toBe(false)

    // Second invalid reply -> pauses with invalid_plan (does NOT retry again)
    await replyOnThread(harness, chatThread.id, '依然没有清单项。')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.status).toBe('awaiting_approval')
    })
    const paused = service.getTeamRun(run.id)!
    expect(paused.pendingApproval?.kind).toBe('wf_pause')
    expect(paused.wfCheckpoint?.pauseReason).toBe('invalid_plan')
    expect(harness.sentTurns).toHaveLength(2)
    expect(existsSync(join(repoDir, run.tempPlanPaths!.implPath))).toBe(false)

    service.dispose()
  })

  it('preserves old plan file when a revision reply is only a partial fragment', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    await mkdir(join(repoDir, '.git', 'info'), { recursive: true })
    await writeFile(join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8')

    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    const chatThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: '修订防截断',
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
      prompt: '重构权限校验'
    })

    const fullPlan = [
      '# 权限校验重构',
      '',
      '## 目标与改动范围',
      '- 统一路由级与接口级权限拦截逻辑，禁止在业务控制器内散落角色判断。',
      '- 保留旧接口响应码 403 结构，不破坏前端拦截器。',
      '',
      '## 任务清单',
      '- [ ] T1 抽离统一权限中间件 `src/auth/guard.ts`',
      '  - 做法：支持路由白名单和细粒度权限位检查',
      '- [ ] T2 迁移订单与用户路由 `src/routes/order.ts`',
      '  - 做法：替换为统一中间件并移除重复鉴权代码'
    ].join('\n')

    await replyOnThread(harness, chatThread.id, fullPlan)
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.pendingApproval?.kind).toBe('do_plan_gate')
    })
    const gated = service.getTeamRun(run.id)!
    const oldFileContent = await readFile(join(repoDir, gated.tempPlanPaths!.implPath), 'utf8')

    // User asks to revise
    await service.resolveTeamApproval({
      runId: gated.id,
      requestId: gated.pendingApproval!.requestId,
      optionId: 'revise_plan',
      note: '再加一条审计日志要求'
    })
    expect(harness.sentTurns).toHaveLength(2)
    expect(harness.sentTurns[1]?.text).toContain('完整')

    // Coordinator replies with only a tiny partial fragment
    await replyOnThread(harness, chatThread.id, '- [ ] T3 补审计日志 `src/audit.ts`')
    await vi.waitFor(() => {
      expect(harness.sentTurns).toHaveLength(3)
    })

    // Old plan file is untouched while formatRetry is in flight
    const fileAfterPartial = await readFile(join(repoDir, gated.tempPlanPaths!.implPath), 'utf8')
    expect(fileAfterPartial).toBe(oldFileContent)

    service.dispose()
  })

  it('pauses gracefully instead of throwing when sendTurn throws, and rejects missing sourceThreadId before creating run/workItem', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    await mkdir(join(repoDir, '.git', 'info'), { recursive: true })
    await writeFile(join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8')

    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: { getHeadCommit: async () => 'abc123', getWorkingDiffStats: async () => [] },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    // Missing sourceThreadId -> throws BEFORE creating workItem or saving run
    await expect(
      service.startWorkflowRun({
        projectId: 'proj_1',
        sourceThreadId: null,
        workflowMode: 'do',
        prompt: '做点什么'
      })
    ).rejects.toThrow('需要在当前对话中运行')
    expect(store.listRuns('proj_1')).toHaveLength(0)
    expect(harness.workItems.size).toBe(0)

    // sendTurn throws -> pauses run instead of throwing
    const chatThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: '发送失败测试',
      provider: 'claude',
      modelId: 'claude-sonnet-4-6',
      effort: 'high'
    })
    harness.engine.sendTurn = async () => {
      throw new Error('模拟 CLI 进程启动失败')
    }

    const run = await service.startWorkflowRun({
      projectId: 'proj_1',
      sourceThreadId: chatThread.id,
      workflowMode: 'do',
      prompt: '修复某问题'
    })
    expect(run.status).toBe('awaiting_approval')
    expect(run.pendingApproval?.kind).toBe('wf_pause')
    expect(run.wfCheckpoint?.pauseReason).toBe('turn_failed')
    expect(run.pendingApproval?.detail).toContain('模拟 CLI 进程启动失败')

    service.dispose()
  })
})
