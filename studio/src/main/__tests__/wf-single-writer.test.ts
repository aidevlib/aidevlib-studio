import { mkdtempSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { TeamCollabStore } from '../services/team-collab-store'
import { TeamOrchestratorService } from '../services/team-orchestrator-service'
import {
  cleanupTempDirs,
  createMockEngine,
  replyOnThread,
  settle
} from './helpers/team-orchestrator-harness'

const tempDirs: string[] = []
afterEach(() => cleanupTempDirs(tempDirs))

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'wb-wf-writer-'))
  tempDirs.push(dir)
  return dir
}

const VALID_PLAN = [
  '# 并发写入保护测试',
  '',
  '## 任务清单',
  '- [ ] T1 修改模块 `src/mod.ts`',
  '  - 做法：更新实现'
].join('\n')

async function setupEnv() {
  const dataDir = makeTempDir()
  const repoA = makeTempDir()
  const repoB = makeTempDir()
  for (const r of [repoA, repoB]) {
    await mkdir(join(r, '.git', 'info'), { recursive: true })
    await writeFile(join(r, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8')
  }
  const harness = createMockEngine(repoA)
  const originalGetProject = harness.engine.getProject.bind(harness.engine)
  harness.engine.getProject = (projectId: string) => {
    if (projectId === 'proj_2') {
      const base = originalGetProject('proj_1')!
      return {
        ...base,
        id: 'proj_2',
        name: 'OtherApp',
        rootPath: repoB
      }
    }
    return originalGetProject(projectId)
  }

  const makeChat = (title: string, projectId = 'proj_1') =>
    harness.engine.createThread({
      projectId,
      title,
      provider: 'antigravity',
      modelId: 'gemini-helium',
      effort: 'high'
    })

  const makeService = () => {
    const store = new TeamCollabStore(dataDir)
    store.recoverStaleRuns()
    return new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: { getHeadCommit: async () => 'abc123', getWorkingDiffStats: async () => [] },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })
  }

  const ctx = {
    dataDir,
    repoA,
    repoB,
    harness,
    service: makeService(),
    makeChat,
    turnsFor: (threadId: string) => harness.sentTurns.filter((t) => t.threadId === threadId),
    reply: (threadId: string, text: string) => replyOnThread(harness, threadId, text),
    startTeam: async (chatId: string, title: string, projectId = 'proj_1') => {
      const run = await ctx.service.startWorkflowRun({
        projectId,
        sourceThreadId: chatId,
        workflowMode: 'team',
        testPolicy: 'smoke_only',
        prompt: `${title}\n\n${VALID_PLAN}`
      })
      await settle(10)
      return ctx.service.getTeamRun(run.id)!
    },
    advanceToImpl: async (runId: string) => {
      const run = ctx.service.getTeamRun(runId)!
      await ctx.reply(run.coordinatorThreadId!, VALID_PLAN)
      await settle(10)
      const afterPlan = ctx.service.getTeamRun(runId)!
      const implId = afterPlan.roleThreads!['implementer']!
      await ctx.reply(implId, '## 理解\n清楚\n## 疑问与风险\n无\n## 结论\n可直接实施')
      await settle(15)
      return ctx.service.getTeamRun(runId)!
    },
    restart: () => {
      ctx.service.dispose()
      ctx.service = makeService()
    }
  }
  return ctx
}

describe('One active run per thread & single workspace writer per project (T5)', () => {
  it('blocks duplicate runs in the same thread during /team cold-read without creating new runs', async () => {
    const ctx = await setupEnv()
    const chat = ctx.makeChat('主对话')
    const run = await ctx.startTeam(chat.id, '任务A')
    await ctx.reply(chat.id, VALID_PLAN)
    await settle(10)
    const coldReading = ctx.service.getTeamRun(run.id)!
    expect(coldReading.wfCheckpoint?.phase).toBe('wf_cold_read')

    await expect(
      ctx.service.startGuidedDev({
        projectId: 'proj_1',
        sourceThreadId: chat.id,
        supplement: '重复启动'
      })
    ).rejects.toThrow('当前对话已有任务')

    await expect(
      ctx.service.startGuidedPlanRun({
        projectId: 'proj_1',
        sourceThreadId: chat.id,
        planMarkdown: VALID_PLAN
      })
    ).rejects.toThrow('当前对话已有任务')

    await expect(
      ctx.service.startWorkflowRun({
        projectId: 'proj_1',
        sourceThreadId: chat.id,
        workflowMode: 'team',
        prompt: '再起一个'
      })
    ).rejects.toThrow('当前对话已有任务')

    expect(ctx.service.listTeamRuns()).toHaveLength(1)
    ctx.service.dispose()
  })

  it('lets a second run cold-read, pauses it as workspace_busy at impl, and auto-starts when the first completes', async () => {
    const ctx = await setupEnv()
    const chat1 = ctx.makeChat('对话1')
    const chat2 = ctx.makeChat('对话2')

    const run1 = await ctx.startTeam(chat1.id, '任务1')
    const run1Impl = await ctx.advanceToImpl(run1.id)
    expect(run1Impl.wfCheckpoint?.phase).toBe('wf_impl')

    const run2 = await ctx.startTeam(chat2.id, '任务2')
    const run2Waiting = await ctx.advanceToImpl(run2.id)
    expect(run2Waiting.status).toBe('awaiting_approval')
    expect(run2Waiting.wfCheckpoint?.pauseReason).toBe('workspace_busy')
    expect(run2Waiting.pendingApproval?.options.map((o) => o.id)).toEqual([
      'wf_resume',
      'wf_takeover',
      'wf_stop'
    ])
    const impl2Id = run2Waiting.roleThreads!['implementer']!
    expect(ctx.turnsFor(impl2Id).filter((t) => t.text.includes('实施启动词'))).toHaveLength(0)

    // Complete run1: impl -> review done
    await ctx.reply(run1Impl.roleThreads!['implementer']!, '已完成实施')
    await ctx.reply(chat1.id, '[done] 评审通过')
    await settle(30)

    expect(ctx.service.getTeamRun(run1.id)?.status).toBe('completed')
    const run2Started = ctx.service.getTeamRun(run2.id)!
    expect(run2Started.status).toBe('running')
    expect(run2Started.wfCheckpoint?.pauseReason).toBeNull()
    const impl2StartTurns = ctx.turnsFor(impl2Id).filter((t) => t.text.includes('实施启动词'))
    expect(impl2StartTurns).toHaveLength(1)
    expect(impl2StartTurns[0]!.text).toContain('改过本工程代码')
    ctx.service.dispose()
  })

  it('wakes only the earliest waiting run when three runs are queued', async () => {
    const ctx = await setupEnv()
    const [c1, c2, c3] = [ctx.makeChat('c1'), ctx.makeChat('c2'), ctx.makeChat('c3')]

    const r1 = await ctx.startTeam(c1.id, '任务1')
    const r1Impl = await ctx.advanceToImpl(r1.id)
    const r2 = await ctx.startTeam(c2.id, '任务2')
    await ctx.advanceToImpl(r2.id)
    await settle(5)
    const r3 = await ctx.startTeam(c3.id, '任务3')
    await ctx.advanceToImpl(r3.id)

    expect(ctx.service.getTeamRun(r2.id)?.wfCheckpoint?.pauseReason).toBe('workspace_busy')
    expect(ctx.service.getTeamRun(r3.id)?.wfCheckpoint?.pauseReason).toBe('workspace_busy')

    await ctx.service.cancelTeamRun(r1Impl.id)
    await settle(30)

    expect(ctx.service.getTeamRun(r2.id)?.status).toBe('running')
    expect(ctx.service.getTeamRun(r2.id)?.wfCheckpoint?.pauseReason).toBeNull()
    expect(ctx.service.getTeamRun(r3.id)?.status).toBe('awaiting_approval')
    expect(ctx.service.getTeamRun(r3.id)?.wfCheckpoint?.pauseReason).toBe('workspace_busy')
    ctx.service.dispose()
  })

  it('cancels the writer and starts only the takeover run on wf_takeover', async () => {
    const ctx = await setupEnv()
    const [c1, c2, c3] = [ctx.makeChat('c1'), ctx.makeChat('c2'), ctx.makeChat('c3')]

    const r1 = await ctx.startTeam(c1.id, '任务1')
    await ctx.advanceToImpl(r1.id)
    const r2 = await ctx.startTeam(c2.id, '任务2')
    await ctx.advanceToImpl(r2.id)
    await settle(5)
    const r3 = await ctx.startTeam(c3.id, '任务3')
    const r3Wait = await ctx.advanceToImpl(r3.id)

    await ctx.service.resolveTeamApproval({
      runId: r3Wait.id,
      requestId: r3Wait.pendingApproval!.requestId,
      optionId: 'wf_takeover'
    })
    await settle(30)

    expect(ctx.service.getTeamRun(r1.id)?.status).toBe('cancelled')
    expect(ctx.service.getTeamRun(r3.id)?.status).toBe('running')
    expect(ctx.service.getTeamRun(r3.id)?.wfCheckpoint?.phase).toBe('wf_impl')
    // r2 stays waiting (did not steal the lock)
    expect(ctx.service.getTeamRun(r2.id)?.status).toBe('awaiting_approval')
    expect(ctx.service.getTeamRun(r2.id)?.wfCheckpoint?.pauseReason).toBe('workspace_busy')
    const impl3Id = ctx.service.getTeamRun(r3.id)!.roleThreads!['implementer']!
    expect(ctx.turnsFor(impl3Id).at(-1)!.text).toContain('工作区里可能有它没做完的改动')
    ctx.service.dispose()
  })

  it('isolates different projects and ignores cancelled/completed/awaiting_run runs', async () => {
    const ctx = await setupEnv()
    const c1 = ctx.makeChat('p1-chat', 'proj_1')
    const c2 = ctx.makeChat('p2-chat', 'proj_2')

    const r1 = await ctx.startTeam(c1.id, '工程A任务')
    await ctx.advanceToImpl(r1.id)
    const r2 = await ctx.startTeam(c2.id, '工程B任务', 'proj_2')
    const r2Impl = await ctx.advanceToImpl(r2.id)
    expect(r2Impl.status).toBe('running')
    expect(r2Impl.wfCheckpoint?.phase).toBe('wf_impl')

    // Cancel r1 -> c1 can immediately start a new run
    await ctx.service.cancelTeamRun(r1.id)
    await settle(15)
    const r3 = await ctx.startTeam(c1.id, '工程A新任务')
    expect(r3.status).toBe('planning')
    ctx.service.dispose()
  })

  it('keeps workspace_busy card across restart and resumes on wf_resume', async () => {
    const ctx = await setupEnv()
    const c1 = ctx.makeChat('c1')
    const c2 = ctx.makeChat('c2')

    const r1 = await ctx.startTeam(c1.id, '任务1')
    await ctx.advanceToImpl(r1.id)
    const r2 = await ctx.startTeam(c2.id, '任务2')
    await ctx.advanceToImpl(r2.id)

    ctx.restart()
    const recovered = ctx.service.getTeamRun(r2.id)!
    expect(recovered.status).toBe('awaiting_approval')
    expect(recovered.pendingApproval?.kind).toBe('wf_pause')
    expect(recovered.wfCheckpoint?.pauseReason).toBe('workspace_busy')

    // After restart r1 is parked in awaiting_run, so wf_resume passes the check
    await ctx.service.resolveTeamApproval({
      runId: recovered.id,
      requestId: recovered.pendingApproval!.requestId,
      optionId: 'wf_resume'
    })
    await settle(20)

    const resumed = ctx.service.getTeamRun(r2.id)!
    expect(resumed.status).toBe('running')
    expect(resumed.wfCheckpoint?.phase).toBe('wf_impl')
    ctx.service.dispose()
  })
})
