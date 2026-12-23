import { mkdtempSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TeamCollabStore } from '../services/team-collab-store'
import {
  computeAttentionItems,
  TeamOrchestratorService,
  type TeamAttentionNotice
} from '../services/team-orchestrator-service'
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
  const dir = mkdtempSync(join(tmpdir(), 'wb-wf-t5-'))
  tempDirs.push(dir)
  return dir
}

const VALID_PLAN = [
  '# 交互与授权测试计划',
  '',
  '## 任务清单',
  '- [ ] T1 更新服务逻辑 `src/service.ts`',
  '  - 做法：补充校验并输出日志',
  '- [ ] T2 补充测试 `src/service.test.ts`'
].join('\n')

describe('Workflow question & tool approval handling (T5)', () => {
  it('keeps coordinator question active without cancelling, raises attention notice, and closes notice after question.resolved', async () => {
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
    const resolveQuestionSpy = vi.fn(() => true)
    harness.engine.resolveQuestion = resolveQuestionSpy
    const attention: TeamAttentionNotice[] = []

    const chatThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: '主控提问',
      provider: 'antigravity',
      modelId: 'gemini-helium',
      effort: 'high'
    })
    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: { getHeadCommit: async () => 'abc123', getWorkingDiffStats: async () => [] },
      onTeamEvent: () => {},
      onWorkEvent: () => {},
      onAttention: (n) => attention.push(n)
    })

    const run = await service.startWorkflowRun({
      projectId: 'proj_1',
      sourceThreadId: chatThread.id,
      workflowMode: 'team',
      prompt: '加导出能力'
    })
    const turn = lastTurnOn(harness, chatThread.id)!

    harness.emitEvent({
      type: 'question.requested',
      threadId: chatThread.id,
      turnId: turn.turnId,
      item: {
        id: 'q_item_1',
        turnId: turn.turnId,
        seq: 1,
        kind: 'question',
        text: '请问导出需要支持哪些格式？',
        status: 'streaming',
        meta: null,
        updatedAt: Date.now()
      },
      question: {
        requestId: 'q_req_coord_1',
        title: '格式确认',
        questions: [{ id: 'q1', prompt: '请问导出需要支持哪些格式？', options: [], multiSelect: false }]
      }
    })
    await harness.flushEvents()
    await settle(10)

    // MUST NOT auto-cancel coordinator question
    expect(resolveQuestionSpy).not.toHaveBeenCalled()

    const waiting = service.getTeamRun(run.id)!
    expect(waiting.wfQuestion).toEqual({
      threadId: chatThread.id,
      requestId: 'q_req_coord_1',
      prompt: '请问导出需要支持哪些格式？'
    })
    const items = computeAttentionItems(waiting)
    expect(items).toContainEqual(
      expect.objectContaining({
        key: 'wf_question:q_req_coord_1',
        body: '主控等待你回答提问：请问导出需要支持哪些格式？'
      })
    )
    expect(attention.some((a) => a.body.includes('主控等待你回答提问'))).toBe(true)
    expect(
      waiting.notices?.some((n) => n.key === 'wf_question:q_req_coord_1' && n.status === 'open')
    ).toBe(true)

    // User answers -> question.resolved clears wfQuestion and closes notice
    harness.emitEvent({
      type: 'question.resolved',
      threadId: chatThread.id,
      turnId: turn.turnId,
      requestId: 'q_req_coord_1',
      item: {
        id: 'q_item_1',
        turnId: turn.turnId,
        seq: 1,
        kind: 'question',
        text: '请问导出需要支持哪些格式？',
        status: 'completed',
        meta: null,
        updatedAt: Date.now()
      }
    })
    await harness.flushEvents()
    await settle(10)

    const resolved = service.getTeamRun(run.id)!
    expect(resolved.wfQuestion).toBeNull()
    expect(
      resolved.notices?.some((n) => n.key === 'wf_question:q_req_coord_1' && n.status === 'resolved')
    ).toBe(true)

    service.dispose()
  })

  it('auto-cancels questions in wf_cold_read & wf_test_plan and includes prompt instruction; handles step-bound question & tool approval in wf_impl', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    await mkdir(join(repoDir, '.coding', 'plans'), { recursive: true })
    await writeFile(join(repoDir, '.coding', 'plans', 'p.md'), VALID_PLAN, 'utf8')

    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    harness.engine.getEffectiveProjectPreference = () => ({
      provider: 'antigravity',
      modelId: 'gemini-helium',
      effort: 'high'
    })
    const resolveQuestionSpy = vi.fn(() => true)
    harness.engine.resolveQuestion = resolveQuestionSpy

    const chatThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: '实施端提问与授权',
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
      prompt: '按 .coding/plans/p.md 执行'
    })
    const implThreadId = run.roleThreads!['implementer']!
    const testerThreadId = run.roleThreads!['tester']!

    // Prompt for cold-read forbids interactive question tool
    expect(lastTurnOn(harness, implThreadId)?.text).toContain('不要使用交互提问工具，把疑问写在回复里')

    // Question during wf_cold_read IS auto-cancelled
    const coldReadTurn = lastTurnOn(harness, implThreadId)!
    harness.emitEvent({
      type: 'question.requested',
      threadId: implThreadId,
      turnId: coldReadTurn.turnId,
      item: {
        id: 'q_cr',
        turnId: coldReadTurn.turnId,
        seq: 1,
        kind: 'question',
        text: '冷读疑问',
        status: 'streaming',
        meta: null,
        updatedAt: Date.now()
      },
      question: {
        requestId: 'q_req_cr',
        questions: [{ id: 'q1', prompt: '冷读疑问', options: [], multiSelect: false }]
      }
    })
    await harness.flushEvents()
    expect(resolveQuestionSpy).toHaveBeenCalledWith({
      threadId: implThreadId,
      requestId: 'q_req_cr',
      cancelled: true
    })

    // Cold-read passes -> enters wf_impl and launches parallel wf_test_plan
    resolveQuestionSpy.mockClear()
    await replyOnThread(harness, implThreadId, '## 理解\n清晰\n## 疑问与风险\n无\n## 结论\n可直接实施')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_impl')
      expect(lastTurnOn(harness, testerThreadId)).toBeTruthy()
    })

    // Prompt for test-plan forbids interactive question tool
    expect(lastTurnOn(harness, testerThreadId)?.text).toContain('不要使用交互提问工具，把疑问写在回复里')

    // Question during wf_test_plan IS auto-cancelled
    resolveQuestionSpy.mockClear()
    const testPlanTurn = lastTurnOn(harness, testerThreadId)!
    harness.emitEvent({
      type: 'question.requested',
      threadId: testerThreadId,
      turnId: testPlanTurn.turnId,
      item: {
        id: 'q_tp',
        turnId: testPlanTurn.turnId,
        seq: 1,
        kind: 'question',
        text: '测试计划疑问',
        status: 'streaming',
        meta: null,
        updatedAt: Date.now()
      },
      question: {
        requestId: 'q_req_tp',
        questions: [{ id: 'q1', prompt: '测试计划疑问', options: [], multiSelect: false }]
      }
    })
    await harness.flushEvents()
    expect(resolveQuestionSpy).toHaveBeenCalledWith({
      threadId: testerThreadId,
      requestId: 'q_req_tp',
      cancelled: true
    })
    resolveQuestionSpy.mockClear()

    const implTurn = lastTurnOn(harness, implThreadId)!

    // Implementer asks a question -> step_impl becomes awaiting_manual, NOT auto-cancelled
    harness.emitEvent({
      type: 'question.requested',
      threadId: implThreadId,
      turnId: implTurn.turnId,
      item: {
        id: 'q_impl',
        turnId: implTurn.turnId,
        seq: 1,
        kind: 'question',
        text: '测试数据库地址是什么？',
        status: 'streaming',
        meta: null,
        updatedAt: Date.now()
      },
      question: {
        requestId: 'q_req_impl',
        questions: [{ id: 'q1', prompt: '测试数据库地址是什么？', options: [], multiSelect: false }]
      }
    })
    await harness.flushEvents()
    await settle(10)
    expect(resolveQuestionSpy).not.toHaveBeenCalled()
    expect(service.getTeamRun(run.id)?.steps.find((s) => s.id === 'step_impl')?.status).toBe(
      'awaiting_manual'
    )

    // Resolved -> step_impl back to running
    harness.emitEvent({
      type: 'question.resolved',
      threadId: implThreadId,
      turnId: implTurn.turnId,
      requestId: 'q_req_impl',
      item: {
        id: 'q_impl',
        turnId: implTurn.turnId,
        seq: 1,
        kind: 'question',
        text: '测试数据库地址是什么？',
        status: 'completed',
        meta: null,
        updatedAt: Date.now()
      }
    })
    await harness.flushEvents()
    await settle(10)
    expect(service.getTeamRun(run.id)?.steps.find((s) => s.id === 'step_impl')?.status).toBe(
      'running'
    )

    // Implementer requests tool approval -> appears in pendingApproval
    harness.emitEvent({
      type: 'approval.requested',
      threadId: implThreadId,
      turnId: implTurn.turnId,
      item: {
        id: 'appr_item_1',
        turnId: implTurn.turnId,
        seq: 2,
        kind: 'approval',
        text: '执行数据库迁移脚本',
        status: 'streaming',
        meta: null,
        updatedAt: Date.now()
      },
      approval: {
        requestId: 'appr_req_impl_1',
        title: '执行 shell 命令',
        command: 'pnpm db:migrate',
        options: [
          { id: 'allow', label: '允许', kind: 'allow_once' },
          { id: 'deny', label: '拒绝', kind: 'deny' }
        ]
      }
    })
    await harness.flushEvents()
    await settle(10)

    const awaitingApproval = service.getTeamRun(run.id)!
    expect(awaitingApproval.status).toBe('awaiting_approval')
    expect(awaitingApproval.pendingApproval?.requestId).toBe('appr_req_impl_1')
    expect(awaitingApproval.steps.find((s) => s.id === 'step_impl')?.status).toBe(
      'awaiting_approval'
    )

    // User approves -> engine.resolveApproval called and step resumes running
    const ok = await service.resolveTeamApproval({
      runId: run.id,
      requestId: 'appr_req_impl_1',
      optionId: 'allow'
    })
    expect(ok).toBe(true)
    expect(harness.resolvedApprovals).toContainEqual({
      threadId: implThreadId,
      requestId: 'appr_req_impl_1',
      optionId: 'allow'
    })
    const resumed = service.getTeamRun(run.id)!
    expect(resumed.pendingApproval).toBeNull()
    expect(resumed.status).toBe('running')
    expect(resumed.steps.find((s) => s.id === 'step_impl')?.status).toBe('running')

    service.dispose()
  })
})
