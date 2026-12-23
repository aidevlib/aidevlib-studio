import { existsSync, mkdtempSync, readdirSync, readFileSync, unlinkSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ThreadTranscript } from '@aidevlib/agent-chat-engine'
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

type Turn = ThreadTranscript['turns'][number]

const tempDirs: string[] = []
afterEach(() => cleanupTempDirs(tempDirs))

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'wb-wf-adopted-'))
  tempDirs.push(dir)
  return dir
}

const DESIGN_MD = '# 套打规则（设计与契约，不入库）\n\n## 目标\n补齐条件判断与公式引擎。\n'
const IMPL_MD = [
  '# 套打规则：任务与回执',
  '',
  '## 任务清单',
  '- [ ] T1 渲染底座 `src/render.ts`',
  '  - 做法：拆分条件求值与模板替换',
  '- [ ] T2 校验接口 `src/validate.ts`',
  '  - 做法：补充参数边界检查'
].join('\n')
const ACCEPT_MD = [
  '# 套打规则：用例与验收',
  '',
  '### AC-01 条件渲染',
  '- 操作：传入满足条件的变量',
  '- 期望：输出对应文本'
].join('\n')

let turnSeq = 0
function makeTurn(role: 'user' | 'assistant', text: string): Turn {
  turnSeq += 1
  return {
    id: `turn_${turnSeq}`,
    role,
    status: 'completed',
    userText: role === 'user' ? text : undefined,
    items: role === 'assistant' ? [{ id: `item_${turnSeq}`, kind: 'text', status: 'completed', text }] : []
  } as unknown as Turn
}

async function writeFileRel(repoDir: string, relPath: string, content: string): Promise<void> {
  const full = join(repoDir, relPath)
  await mkdir(join(full, '..'), { recursive: true })
  await writeFile(full, content, 'utf8')
}

async function writeBundle(
  repoDir: string,
  stem = '.coding/plans/word-rules',
  opts: { design?: string | null; impl?: string; accept?: string | null } = {}
): Promise<void> {
  if (opts.design !== null) {
    await writeFileRel(repoDir, `${stem}.md`, opts.design ?? DESIGN_MD)
  }
  await writeFileRel(repoDir, `${stem}-impl.md`, opts.impl ?? IMPL_MD)
  if (opts.accept !== null) {
    await writeFileRel(repoDir, `${stem}-accept.md`, opts.accept ?? ACCEPT_MD)
  }
}

function announceLinks(repoDir: string, stem = '.coding/plans/word-rules'): string {
  return [
    '已完成三文件交接计划起草、校验并冻结：',
    `- **设计与契约**：[word-rules.md](file://${repoDir}/${stem}.md)`,
    `- **任务包与回执**：[word-rules-impl.md](file://${repoDir}/${stem}-impl.md)`,
    `- **用例与验收**：[word-rules-accept.md](file://${repoDir}/${stem}-accept.md)`
  ].join('\n')
}

async function createEnv() {
  const dataDir = makeTempDir()
  const repoDir = makeTempDir()
  await mkdir(join(repoDir, '.git', 'info'), { recursive: true })
  await writeFile(join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8')
  const harness = createMockEngine(repoDir)
  const chat = harness.engine.createThread({
    projectId: 'proj_1',
    title: '套打规则讨论',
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
    dataDir,
    repoDir,
    harness,
    chatId: chat.id,
    service: makeService(),
    turnsFor: (threadId: string) => harness.sentTurns.filter((t) => t.threadId === threadId),
    prompt: (threadId: string) => lastTurnOn(harness, threadId)!.text,
    reply: (threadId: string, text: string) => replyOnThread(harness, threadId, text),
    resolve: async (runId: string, optionId: string, note?: string) => {
      const run = ctx.service.getTeamRun(runId)!
      await ctx.service.resolveTeamApproval({
        runId,
        requestId: run.pendingApproval!.requestId,
        optionId,
        ...(note ? { note } : {})
      })
      await settle(10)
    },
    start: async (
      mode: 'do' | 'team',
      opts: { prompt?: string; testPolicy?: GuidedTestPolicyRequest; flow?: 'auto' | 'from_plan' | 'from_req' } = {}
    ) => {
      const run = await ctx.service.startWorkflowRun({
        projectId: 'proj_1',
        sourceThreadId: chat.id,
        workflowMode: mode,
        testPolicy: opts.testPolicy ?? 'smoke_only',
        ...(opts.prompt !== undefined ? { prompt: opts.prompt } : {}),
        ...(opts.flow ? { flow: opts.flow } : {})
      })
      await settle(10)
      return ctx.service.getTeamRun(run.id) ?? run
    },
    restart: () => {
      ctx.service.dispose()
      ctx.service = makeService()
    }
  }
  return ctx
}

describe('Adopted three-file plan in /do and /team', () => {
  it('adopts a file:// three-file bundle directly without replanning or copying', async () => {
    const ctx = await createEnv()
    await writeBundle(ctx.repoDir)
    ctx.harness.setThreadTurns(ctx.chatId, [
      makeTurn('user', '给套打加上条件规则'),
      makeTurn('assistant', announceLinks(ctx.repoDir))
    ])

    const run = await ctx.start('team')

    expect(run.adoptedPlan).toEqual({
      designPath: '.coding/plans/word-rules.md',
      implPath: '.coding/plans/word-rules-impl.md',
      acceptPath: '.coding/plans/word-rules-accept.md',
      needsLeadCheck: false
    })
    expect(run.guidedBundle).toBeNull()
    expect(run.triadBundle).toBeUndefined()
    expect(run.title).toBe('套打规则')
    expect(run.guidedPlanMarkdown).toBe(IMPL_MD)
    expect(run.summary).toContain('已采用现有计划 `.coding/plans/word-rules-impl.md`，不再重新生成')
    expect(run.tempPlanPaths?.implPath).toBe('.coding/plans/word-rules-impl.md')
    expect(run.tempPlanPaths?.testPath).toBe('.coding/plans/word-rules-accept.md')
    expect(run.boardMessages[0]?.content).toContain('实施计划：`.coding/plans/word-rules-impl.md`')

    // Coordinator thread received NO new planning turn
    expect(ctx.turnsFor(ctx.chatId)).toHaveLength(0)

    // First message sent to implementer is cold-read
    const implId = run.roleThreads!['implementer']!
    const implTurns = ctx.turnsFor(implId)
    expect(implTurns).toHaveLength(1)
    expect(implTurns[0]!.text).toContain('冷读校验')

    // No plan copy created under .coding/temp/impl-plan/ (only .context.md may exist)
    const tempDir = join(ctx.repoDir, '.coding/temp/impl-plan')
    const tempFiles = existsSync(tempDir) ? readdirSync(tempDir) : []
    expect(tempFiles.filter((f) => !f.endsWith('.context.md'))).toEqual([])
  })

  it('rejects missing, ambiguous and completed plan paths without creating runs, cards or temp files', async () => {
    const ctx = await createEnv()
    await writeBundle(ctx.repoDir, '.coding/plans/a')
    await writeBundle(ctx.repoDir, '.coding/plans/b')
    await writeBundle(ctx.repoDir, '.coding/plans/done', {
      impl: IMPL_MD.replaceAll('[ ]', '[x]')
    })

    await expect(ctx.start('team', { prompt: '.coding/plans/nope.md' })).rejects.toThrow(
      '找不到计划文件：.coding/plans/nope.md'
    )
    await expect(
      ctx.start('team', { prompt: '.coding/plans/a.md 和 .coding/plans/b.md' })
    ).rejects.toThrow('找到多份计划：')
    await expect(ctx.start('team', { prompt: '.coding/plans/done-impl.md' })).rejects.toThrow(
      '计划 .coding/plans/done-impl.md 的任务已全部完成，无需再次执行'
    )

    expect(ctx.service.listTeamRuns()).toHaveLength(0)
    expect(ctx.harness.workItems.size).toBe(0)
    expect(existsSync(join(ctx.repoDir, '.coding/temp'))).toBe(false)
  })

  it('persists adoptedPlan across TeamCollabStore reload and keeps all three files untouched on completion', async () => {
    const ctx = await createEnv()
    await writeBundle(ctx.repoDir)
    const originalDesignBytes = readFileSync(join(ctx.repoDir, '.coding/plans/word-rules.md'))
    ctx.harness.setThreadTurns(ctx.chatId, [
      makeTurn('user', '按三文件计划执行'),
      makeTurn('assistant', announceLinks(ctx.repoDir))
    ])

    const run = await ctx.start('team', { testPolicy: 'smoke_only' })
    const contextPath = run.tempPlanPaths!.contextPath!
    expect(existsSync(join(ctx.repoDir, contextPath))).toBe(true)

    // Reload store from the same dataDir
    const reloadedStore = new TeamCollabStore(ctx.dataDir)
    expect(reloadedStore.getRun(run.id)?.adoptedPlan).toEqual(run.adoptedPlan)

    // Complete cold-read -> impl -> review -> completeTeamRun
    const implId = run.roleThreads!['implementer']!
    await ctx.reply(implId, '## 理解\n清楚\n## 疑问与风险\n无\n## 结论\n可直接实施')
    await ctx.reply(implId, '已完成全部任务并自检通过。')
    await ctx.reply(ctx.chatId, '[done] 评审通过')

    const doneRun = ctx.service.getTeamRun(run.id)!
    expect(doneRun.status).toBe('completed')

    // Three plan files still exist and design file is byte-identical
    expect(existsSync(join(ctx.repoDir, '.coding/plans/word-rules.md'))).toBe(true)
    expect(existsSync(join(ctx.repoDir, '.coding/plans/word-rules-impl.md'))).toBe(true)
    expect(existsSync(join(ctx.repoDir, '.coding/plans/word-rules-accept.md'))).toBe(true)
    expect(readFileSync(join(ctx.repoDir, '.coding/plans/word-rules.md'))).toEqual(
      originalDesignBytes
    )

    // Temporary .context.md was cleaned up
    expect(existsSync(join(ctx.repoDir, contextPath))).toBe(false)
  })

  it('sends full 11k cold-read report to coordinator and adopts direct plan edits on approve', async () => {
    const ctx = await createEnv()
    await writeBundle(ctx.repoDir)
    ctx.harness.setThreadTurns(ctx.chatId, [
      makeTurn('user', '按三文件计划执行'),
      makeTurn('assistant', announceLinks(ctx.repoDir))
    ])

    const run = await ctx.start('team')
    const implId = run.roleThreads!['implementer']!
    const lastQuestion = '问题5：导出接口缺少超时参数，请补齐 timeoutMs。'
    const longReport = [
      '## 理解',
      '了解目标。',
      '## 疑问与风险',
      '1. 问题1：边界条件说明不足。',
      'x'.repeat(11_000),
      `5. ${lastQuestion}`,
      '## 结论',
      '需修正计划'
    ].join('\n')

    await ctx.reply(implId, longReport)

    const verdictTurn = ctx.turnsFor(ctx.chatId).at(-1)!
    expect(verdictTurn.text).toContain(lastQuestion)
    expect(verdictTurn.text).toContain('只可修改计划文件')
    expect(verdictTurn.text).not.toContain('临时实施计划')
    expect(verdictTurn.executionMode).toBe('default')

    const revisedImpl = `${IMPL_MD}\n- [ ] T3 补齐超时参数 \`src/timeout.ts\`\n  - 做法：透传 timeoutMs`
    await writeFileRel(ctx.repoDir, '.coding/plans/word-rules-impl.md', revisedImpl)
    await ctx.reply(ctx.chatId, '已直接补齐 T3。\n\n结论：批准实施')

    const after = ctx.service.getTeamRun(run.id)!
    expect(after.guidedPlanMarkdown).toBe(revisedImpl)
    expect(after.guidedPlanRevisionCount).toBe(1)
    expect(after.boardMessages.some((m) => m.content.includes('计划已修订第 1 版，直接更新了原文件'))).toBe(true)
    // Went straight to implementation (only 1 cold-read turn + 1 impl turn)
    const implTurns = ctx.turnsFor(implId)
    expect(implTurns).toHaveLength(2)
    expect(implTurns[1]!.text).toContain('实施启动词')
  })

  it('re-runs cold-read on revise with changed file and pauses as cold_read_exhausted after 2 rounds', async () => {
    const ctx = await createEnv()
    await writeBundle(ctx.repoDir)
    ctx.harness.setThreadTurns(ctx.chatId, [
      makeTurn('user', '按三文件计划执行'),
      makeTurn('assistant', announceLinks(ctx.repoDir))
    ])

    const run = await ctx.start('team')
    const implId = run.roleThreads!['implementer']!

    for (let round = 1; round <= 3; round += 1) {
      await ctx.reply(implId, '## 理解\n清楚\n## 疑问与风险\n有疑问\n## 结论\n需修正计划')
      await writeFileRel(ctx.repoDir, '.coding/plans/word-rules-impl.md', `${IMPL_MD}\n- [ ] R${round} 修订项 \`src/r${round}.ts\``)
      await ctx.reply(ctx.chatId, `第 ${round} 轮修订。\n\n结论：修正计划`)
    }

    const paused = ctx.service.getTeamRun(run.id)!
    expect(paused.status).toBe('awaiting_approval')
    expect(paused.wfCheckpoint?.pauseReason).toBe('cold_read_exhausted')
    expect(ctx.turnsFor(implId).filter((t) => t.text.includes('冷读校验'))).toHaveLength(3)
  })

  it('nudges once and pauses as invalid_plan when coordinator chooses revise without editing files', async () => {
    const ctx = await createEnv()
    await writeBundle(ctx.repoDir)
    ctx.harness.setThreadTurns(ctx.chatId, [
      makeTurn('user', '按三文件计划执行'),
      makeTurn('assistant', announceLinks(ctx.repoDir))
    ])

    const run = await ctx.start('team')
    const implId = run.roleThreads!['implementer']!
    await ctx.reply(implId, '## 理解\n清楚\n## 疑问与风险\n疑问\n## 结论\n需修正计划')
    await ctx.reply(ctx.chatId, '结论：修正计划')

    const nudgeTurn = ctx.turnsFor(ctx.chatId).at(-1)!
    expect(nudgeTurn.text).toContain('你选择了修正计划，但计划文件没有变化。请直接修改文件，或改为批准实施')

    await ctx.reply(ctx.chatId, '结论：修正计划')
    const paused = ctx.service.getTeamRun(run.id)!
    expect(paused.status).toBe('awaiting_approval')
    expect(paused.wfCheckpoint?.pauseReason).toBe('invalid_plan')
  })

  it('forces coordinator verdict even on clean cold-read when needsLeadCheck is true', async () => {
    const ctx = await createEnv()
    await writeBundle(ctx.repoDir)
    ctx.harness.setThreadTurns(ctx.chatId, [
      makeTurn('user', '按三文件计划执行'),
      makeTurn('assistant', announceLinks(ctx.repoDir)),
      makeTurn('user', '补充一点：超时默认 5 秒')
    ])

    const run = await ctx.start('team')
    expect(run.adoptedPlan?.needsLeadCheck).toBe(true)
    const implId = run.roleThreads!['implementer']!
    await ctx.reply(implId, '## 理解\n清楚\n## 疑问与风险\n无\n## 结论\n可直接实施')

    // Coordinator still gets a verdict turn despite clean cold-read
    const verdictTurns = ctx.turnsFor(ctx.chatId)
    expect(verdictTurns).toHaveLength(1)
    expect(verdictTurns[0]!.text).toContain('主控裁决实施端冷读回报')

    await ctx.reply(ctx.chatId, '已核对。\n\n结论：批准实施')
    expect(ctx.service.getTeamRun(run.id)?.adoptedPlan?.needsLeadCheck).toBe(false)
  })

  it('keeps non-adopted cold-read verdict in read-only plan mode', async () => {
    const ctx = await createEnv()
    ctx.harness.setThreadTurns(ctx.chatId, [
      makeTurn('user', '重构登录模块'),
      makeTurn('assistant', IMPL_MD)
    ])

    const run = await ctx.start('team')
    expect(run.adoptedPlan).toBeNull()
    const implId = run.roleThreads!['implementer']!
    await ctx.reply(implId, '## 理解\n清楚\n## 疑问与风险\n1. 有疑问\n## 结论\n需修正计划')

    const verdictTurn = ctx.turnsFor(ctx.chatId).at(-1)!
    expect(verdictTurn.executionMode).toBe('plan')
    expect(verdictTurn.text).toContain('[主控裁决实施端冷读回报 · 只读]')
  })

  it('uses bundled -accept.md directly in /team and /do without running launchWfTestPlan or overwriting it', async () => {
    for (const mode of ['team', 'do'] as const) {
      const ctx = await createEnv()
      await writeBundle(ctx.repoDir)
      const originalAccept = readFileSync(join(ctx.repoDir, '.coding/plans/word-rules-accept.md'))
      ctx.harness.setThreadTurns(ctx.chatId, [
        makeTurn('user', '按三文件计划执行'),
        makeTurn('assistant', announceLinks(ctx.repoDir))
      ])

      const started = await ctx.start(mode, { testPolicy: 'tester' })
      if (mode === 'do') {
        expect(started.pendingApproval?.title).toBe('确认实施计划')
        expect(started.pendingApproval?.options.map((o) => o.label)).toEqual([
          '确认计划，按已有用例测试',
          '确认计划，不安排独立测试',
          '按意见修改计划'
        ])
        await ctx.resolve(started.id, 'confirm_with_tests')
      }

      const run = ctx.service.getTeamRun(started.id)!
      expect(run.guidedTestCases?.status).toBe('ready')
      expect(run.guidedTestCases?.acceptPath).toBe('.coding/plans/word-rules-accept.md')
      expect(run.guidedTestCases?.summary).toBe('使用计划自带的验收用例')

      const implId = run.roleThreads!['implementer']!
      const testerId = run.roleThreads!['tester']!
      expect(ctx.turnsFor(testerId)).toHaveLength(0)

      if (mode === 'team') {
        await ctx.reply(implId, '## 理解\n清楚\n## 疑问与风险\n无\n## 结论\n可直接实施')
      }
      await ctx.reply(implId, '实施完成')

      const testerTurns = ctx.turnsFor(testerId)
      expect(testerTurns).toHaveLength(1)
      expect(testerTurns[0]!.text).toContain('测试启动词')
      expect(testerTurns[0]!.text).not.toContain('并行编写测试计划')
      expect(testerTurns[0]!.text).toContain('验收用例文件：`.coding/plans/word-rules-accept.md`')
      expect(readFileSync(join(ctx.repoDir, '.coding/plans/word-rules-accept.md'))).toEqual(
        originalAccept
      )
    }
  })

  it('revises adopted plan in-place on /do revise_plan and refreshes task count at gate', async () => {
    const ctx = await createEnv()
    await writeBundle(ctx.repoDir)
    ctx.harness.setThreadTurns(ctx.chatId, [
      makeTurn('user', '按三文件计划执行'),
      makeTurn('assistant', announceLinks(ctx.repoDir))
    ])

    const started = await ctx.start('do')
    expect(started.pendingApproval?.detail).toContain('共 2 项任务')

    await ctx.resolve(started.id, 'revise_plan', '补一个导出任务')
    const planTurn = ctx.turnsFor(ctx.chatId).at(-1)!
    expect(planTurn.executionMode).toBe('default')
    expect(planTurn.text).toContain('补一个导出任务')

    const updatedImpl = `${IMPL_MD}\n- [ ] T3 导出规则 \`src/export.ts\`\n  - 做法：导出 JSON`
    await writeFileRel(ctx.repoDir, '.coding/plans/word-rules-impl.md', updatedImpl)
    await ctx.reply(ctx.chatId, '[done] 已补齐 T3')

    const gated = ctx.service.getTeamRun(started.id)!
    expect(gated.status).toBe('awaiting_approval')
    expect(gated.pendingApproval?.kind).toBe('do_plan_gate')
    expect(gated.pendingApproval?.detail).toContain('共 3 项任务')
    expect(gated.guidedPlanMarkdown).toBe(updatedImpl)
  })

  it('instructs implementer to continue unchecked tasks when adopted plan has partial progress', async () => {
    const ctx = await createEnv()
    const partialImpl = IMPL_MD.replace('- [ ] T1', '- [x] T1')
    await writeBundle(ctx.repoDir, '.coding/plans/word-rules', { impl: partialImpl })
    ctx.harness.setThreadTurns(ctx.chatId, [
      makeTurn('user', '继续执行'),
      makeTurn('assistant', announceLinks(ctx.repoDir))
    ])

    const run = await ctx.start('team')
    const implId = run.roleThreads!['implementer']!
    await ctx.reply(implId, '## 理解\n清楚\n## 疑问与风险\n无\n## 结论\n可直接实施')

    const implPrompt = ctx.turnsFor(implId).at(-1)!.text
    expect(implPrompt).toContain('只继续未完成的部分')
    expect(implPrompt).toContain('把 "- [ ]" 改为 "- [x]"')
  })

  it('resumes adopted plan without rewriting it, and pauses with clear reason if -impl.md is deleted', async () => {
    const ctx = await createEnv()
    await writeBundle(ctx.repoDir)
    ctx.harness.setThreadTurns(ctx.chatId, [
      makeTurn('user', '按三文件计划执行'),
      makeTurn('assistant', announceLinks(ctx.repoDir))
    ])

    const run = await ctx.start('team')
    await ctx.service.cancelTeamRun(run.id)
    await settle(10)

    // Resume with file present -> continues without rewriting
    const resumed = await ctx.service.approveAndRunTeamPlan(run.id)
    await settle(10)
    expect(resumed?.status).toBe('running')
    expect(existsSync(join(ctx.repoDir, '.coding/plans/word-rules-impl.md'))).toBe(true)

    // Cancel, delete -impl.md, resume -> pauses with turn_failed & does NOT recreate file
    await ctx.service.cancelTeamRun(run.id)
    await settle(10)
    unlinkSync(join(ctx.repoDir, '.coding/plans/word-rules-impl.md'))

    await ctx.service.approveAndRunTeamPlan(run.id)
    await settle(10)
    const paused = ctx.service.getTeamRun(run.id)!
    expect(paused.status).toBe('awaiting_approval')
    expect(paused.wfCheckpoint?.pauseReason).toBe('turn_failed')
    expect(paused.pendingApproval?.title).toBe('计划文件不存在')
    expect(existsSync(join(ctx.repoDir, '.coding/plans/word-rules-impl.md'))).toBe(false)
  })
})
