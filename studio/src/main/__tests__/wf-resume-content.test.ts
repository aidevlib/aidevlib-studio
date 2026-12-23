import { mkdtempSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EngineStreamEvent } from '@aidevlib/agent-chat-engine'
import { afterEach, describe, expect, it } from 'vitest'
import type { GuidedTestPolicyRequest } from '../../shared/ipc-contract'
import { TeamCollabStore } from '../services/team-collab-store'
import { TeamOrchestratorService } from '../services/team-orchestrator-service'
import {
  cleanupTempDirs,
  createMockEngine,
  lastTurnOn,
  replyOnThread,
  settle
} from './helpers/team-orchestrator-harness'

const tempDirs: string[] = []
afterEach(() => cleanupTempDirs(tempDirs))
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'wb-wf-content-'))
  tempDirs.push(dir)
  return dir
}

const PLAN = [
  '# 登录锁重构',
  '',
  '## 任务清单',
  '- [ ] T1 增加单飞锁 `src/login.ts`',
  '  - 做法：按 userId 共享 Promise',
  '- [ ] T2 补充并发单测 `src/login.test.ts`',
  '  - 做法：模拟 5 路并发刷新'
].join('\n')
const COLD_READ_DOUBT = '## 理解\n加锁\n## 疑问与风险\n- 超时未说明\n## 结论\n需修正计划'
const FULL_SCOPE = '请严格按临时实施计划实施'
const FIX_SCOPE = '请仅针对以下失败项/评审意见做精准修复并验证'

async function boot(mode: 'do' | 'team', testPolicy: GuidedTestPolicyRequest = 'smoke_only') {
  const dataDir = makeTempDir()
  const repoDir = makeTempDir()
  await mkdir(join(repoDir, '.git', 'info'), { recursive: true })
  await writeFile(join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8')
  const harness = createMockEngine(repoDir)
  const chat = harness.engine.createThread({
    projectId: 'proj_1',
    title: '登录优化',
    provider: 'antigravity',
    modelId: 'gemini-helium',
    effort: 'high'
  })
  const makeService = (): TeamOrchestratorService =>
    new TeamOrchestratorService({
      engine: harness.engine,
      store: new TeamCollabStore(dataDir),
      gitService: { getHeadCommit: async () => 'abc123', getWorkingDiffStats: async () => [] },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })
  const ctx = {
    harness,
    chatId: chat.id,
    service: makeService(),
    runId: '',
    run: () => ctx.service.getTeamRun(ctx.runId)!,
    impl: () => ctx.run().roleThreads!['implementer']!,
    tester: () => ctx.run().roleThreads!['tester']!,
    prompt: (threadId: string) => lastTurnOn(harness, threadId)!.text,
    reply: (threadId: string, text: string) => replyOnThread(harness, threadId, text),
    resolve: async (optionId: string, note?: string) => {
      await ctx.service.resolveTeamApproval({
        runId: ctx.runId,
        requestId: ctx.run().pendingApproval!.requestId,
        optionId,
        ...(note ? { note } : {})
      })
      await settle(10)
    },
    emit: async (event: Record<string, unknown>) => {
      harness.emitEvent(event as unknown as EngineStreamEvent)
      await harness.flushEvents()
      await settle(10)
    },
    stop: (threadId: string) =>
      ctx.emit({
        type: 'turn.completed',
        threadId,
        turnId: lastTurnOn(harness, threadId)!.turnId,
        status: 'stopped',
        durationMs: 1,
        usage: null
      }),
    restart: () => {
      ctx.service.dispose()
      ctx.service = makeService()
    }
  }
  const started = await ctx.service.startWorkflowRun({
    projectId: 'proj_1',
    sourceThreadId: chat.id,
    workflowMode: mode,
    testPolicy,
    prompt: '修复登录并发刷新问题'
  })
  ctx.runId = started.id
  return ctx
}

async function bootImplementing(option: 'confirm_no_tests' | 'confirm_with_tests' = 'confirm_no_tests') {
  const ctx = await boot('do')
  await ctx.reply(ctx.chatId, PLAN)
  await ctx.resolve(option)
  return ctx
}

describe('Workflow resume keeps the right content', () => {
  it('answers an implementer question without narrowing the task to that answer', async () => {
    const ctx = await bootImplementing()
    await ctx.reply(ctx.impl(), '[need_input] 锁超时用多少秒？')
    await ctx.resolve('wf_resume', '30 秒')
    expect(ctx.prompt(ctx.impl())).toContain(FULL_SCOPE)
    expect(ctx.prompt(ctx.impl())).not.toContain(FIX_SCOPE)
    expect(ctx.prompt(ctx.impl())).toContain('30 秒')

    await ctx.reply(ctx.impl(), '[need_input] 是否记录日志？')
    await ctx.resolve('wf_resume', '需要日志')
    expect(ctx.prompt(ctx.impl())).toContain(FULL_SCOPE)
    expect(ctx.prompt(ctx.impl())).toContain('需要日志')
    expect(ctx.prompt(ctx.impl())).not.toContain('30 秒')

    // Stopped before finishing: the undelivered answer is resent on retry
    await ctx.stop(ctx.impl())
    await ctx.resolve('wf_resume')
    expect(ctx.prompt(ctx.impl())).toContain('需要日志')
    ctx.service.dispose()
  })

  it('keeps the original fix feedback when a question is asked during a fix round', async () => {
    const ctx = await bootImplementing()
    await ctx.reply(ctx.impl(), '完成')
    await ctx.reply(ctx.chatId, '- src/login.ts 第 42 行锁未释放\n@impl [reject] 修复锁泄漏')
    await ctx.reply(ctx.impl(), '[need_input] 要兼容旧接口吗？')
    await ctx.resolve('wf_resume', '不用兼容')
    expect(ctx.prompt(ctx.impl())).toContain(FIX_SCOPE)
    expect(ctx.prompt(ctx.impl())).toContain('第 42 行')
    expect(ctx.prompt(ctx.impl())).toContain('不用兼容')
    ctx.service.dispose()
  })

  it('blocks the legacy test-case decision for /team runs waiting on cold-read', async () => {
    const ctx = await boot('team', 'tester')
    await ctx.reply(ctx.chatId, PLAN)
    expect(ctx.run().guidedTestCases?.status).toBe('pending')
    const turns = ctx.harness.sentTurns.length
    for (const decision of ['write', 'skip'] as const) {
      await expect(
        ctx.service.respondGuidedTestCases({ runId: ctx.runId, decision })
      ).rejects.toThrow('由流程自动安排')
    }
    expect(ctx.harness.sentTurns.length).toBe(turns)
    expect(ctx.run().guidedTestCases?.status).toBe('pending')
    ctx.service.dispose()
  })

  it('keeps the pause card and its question across an app restart', async () => {
    const ctx = await bootImplementing()
    const impl = ctx.impl()
    await ctx.reply(impl, '[need_input] 锁超时用多少秒？')
    ctx.restart()
    expect(ctx.run().status).toBe('awaiting_approval')
    expect(ctx.run().pendingApproval?.kind).toBe('wf_pause')
    expect(ctx.run().pendingApproval?.detail).toContain('锁超时用多少秒')
    await ctx.resolve('wf_resume', '30 秒')
    expect(ctx.prompt(impl)).toContain('30 秒')
    expect(ctx.run().status).toBe('running')
    ctx.service.dispose()
  })

  it('hands over the full review report when the conclusion line arrives in a follow-up reply', async () => {
    const ctx = await bootImplementing('confirm_with_tests')
    await ctx.reply(ctx.tester(), '- TC1 并发刷新')
    await ctx.reply(ctx.impl(), '完成')
    await ctx.reply(ctx.tester(), '[done] 测试全部通过')
    await ctx.reply(ctx.chatId, '发现问题：\n- src/login.ts 第 42 行锁未释放\n- 缺少超时处理')
    expect(ctx.prompt(ctx.chatId)).toContain('评审补充结论')
    await ctx.reply(ctx.chatId, '@impl [reject] 需要修复上述问题')
    expect(ctx.prompt(ctx.impl())).toContain('第 42 行')
    expect(ctx.prompt(ctx.impl())).toContain('缺少超时处理')
    await ctx.reply(ctx.impl(), '已修复')
    expect(ctx.prompt(ctx.tester())).toContain('第 42 行')
    ctx.service.dispose()
  })

  it('drops the dead tool approval or question when the turn is stopped', async () => {
    const withApproval = await bootImplementing()
    const base = (ctx: Awaited<ReturnType<typeof boot>>, kind: string) => ({
      threadId: ctx.impl(),
      turnId: lastTurnOn(ctx.harness, ctx.impl())!.turnId,
      item: { id: 'i1', turnId: 't', seq: 1, kind, text: '', status: 'pending', meta: null, updatedAt: 1 }
    })
    await withApproval.emit({
      type: 'approval.requested',
      ...base(withApproval, 'approval'),
      approval: {
        requestId: 'ap1',
        title: '执行命令',
        options: [{ id: 'allow', label: '批准', kind: 'allow_once' }]
      }
    })
    expect(withApproval.run().pendingApproval?.requestId).toBe('ap1')
    await withApproval.stop(withApproval.impl())

    const withQuestion = await bootImplementing()
    await withQuestion.emit({
      type: 'question.requested',
      ...base(withQuestion, 'question'),
      question: { requestId: 'q1', title: '选型', questions: [{ id: 'a', prompt: '用哪个库' }] }
    })
    expect(withQuestion.run().steps[0]?.status).toBe('awaiting_manual')
    await withQuestion.stop(withQuestion.impl())

    for (const ctx of [withApproval, withQuestion]) {
      const run = ctx.run()
      expect(run.pendingApproval?.kind).toBe('wf_pause')
      expect(run.approvalQueue ?? []).toEqual([])
      expect(run.steps[0]?.status).toBe('pending')
      const open = (run.notices ?? []).filter((n) => n.kind === 'blocking' && n.status === 'open')
      expect(open).toHaveLength(1)
      expect(open[0]?.title).toContain('任务已暂停')
      ctx.service.dispose()
    }
  })

  it('passes the user answer to both the implementer and the coordinator verdict', async () => {
    const ctx = await boot('team')
    await ctx.reply(ctx.chatId, PLAN)
    await ctx.reply(ctx.impl(), COLD_READ_DOUBT)
    await ctx.reply(ctx.chatId, '[need_input] 锁超时多少秒？')
    await ctx.resolve('wf_resume', '超时 37 秒')
    expect(ctx.prompt(ctx.impl())).toContain('超时 37 秒')
    await ctx.reply(ctx.impl(), COLD_READ_DOUBT)
    expect(ctx.prompt(ctx.chatId)).toContain('超时 37 秒')
    expect(ctx.prompt(ctx.chatId)).toContain('.context.md')
    ctx.service.dispose()
  })

  it('remembers skipped tests and restores repair rounds after a review rejection', async () => {
    const ctx = await bootImplementing('confirm_with_tests')
    await ctx.emit({
      type: 'turn.failed',
      threadId: ctx.tester(),
      turnId: lastTurnOn(ctx.harness, ctx.tester())!.turnId,
      message: '模型不可用',
      recoverable: false
    })
    await ctx.reply(ctx.impl(), '完成')
    expect(ctx.run().wfCheckpoint?.pauseReason).toBe('test_plan_failed')
    await ctx.resolve('wf_accept')
    await ctx.reply(ctx.chatId, '@impl [reject] 锁未释放')
    await ctx.reply(ctx.impl(), '已修复')
    expect(ctx.run().wfCheckpoint?.phase).toBe('wf_review')
    expect(ctx.run().status).toBe('running')
    expect(ctx.run().verifyOutcome).toBe('unverified')
    ctx.service.dispose()

    const limited = await bootImplementing('confirm_with_tests')
    await limited.reply(limited.tester(), '- TC1 并发刷新')
    await limited.reply(limited.impl(), '完成')
    for (let i = 0; i < 6 && limited.run().pendingApproval?.kind !== 'wf_pause'; i += 1) {
      await limited.reply(limited.tester(), 'FAIL: TC1 仍重发\n@impl [reject] 修复')
      if (limited.run().pendingApproval?.kind !== 'wf_pause') {
        await limited.reply(limited.impl(), '已修复')
      }
    }
    expect(limited.run().wfCheckpoint?.pauseReason).toBe('round_limit')
    await limited.resolve('wf_accept')
    await limited.reply(limited.chatId, '@impl [reject] 锁未释放')
    expect(limited.run().wfCheckpoint?.phase).toBe('wf_impl')
    expect(limited.run().status).toBe('running')
    await limited.reply(limited.impl(), '已修复')
    expect(limited.run().wfCheckpoint?.phase).toBe('wf_review')
    limited.service.dispose()
  })

  it('does not lose the revision note or first instruction when sending fails', async () => {
    const ctx = await boot('do')
    const originalSend = ctx.harness.engine.sendTurn
    const failNextSend = (): void => {
      ctx.harness.engine.sendTurn = async () => {
        ctx.harness.engine.sendTurn = originalSend
        throw new Error('当前对话正在生成中')
      }
    }
    // Initial planning: format retry and stop/resume still carry the instruction
    await ctx.stop(ctx.chatId)
    await ctx.resolve('wf_resume')
    expect(ctx.prompt(ctx.chatId)).toContain('修复登录并发刷新问题')

    await ctx.reply(ctx.chatId, PLAN)
    failNextSend()
    await ctx.resolve('revise_plan', '把锁改成 Redis')
    expect(ctx.run().wfCheckpoint?.pauseReason).toBe('turn_failed')
    await ctx.resolve('wf_resume', '并加上监控')
    expect(ctx.prompt(ctx.chatId)).toContain('把锁改成 Redis')
    expect(ctx.prompt(ctx.chatId)).toContain('并加上监控')
    ctx.service.dispose()
  })
})
