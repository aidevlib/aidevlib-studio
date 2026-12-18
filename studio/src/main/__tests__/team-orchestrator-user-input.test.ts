import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  detectImplicitUserInputRequest,
  parseWorkerBoardDirectives,
  pickConclusionDirective
} from '../services/team-orchestrator-service'
import {
  cleanupTempDirs,
  createMockEngine,
  createTriadService,
  lastTurnOn,
  makeTriadRepoFixture,
  replyOnThread,
  settle,
  LEGACY_TRIAD_POLICY
} from './helpers/team-orchestrator-harness'

const conclusionOf = (text: string) => pickConclusionDirective(parseWorkerBoardDirectives(text))

describe('User input & credential request handling', () => {
  const tempDirs: string[] = []
  afterEach(() => cleanupTempDirs(tempDirs))

  it('parses [need_input], @user [need_input], and @user [ask] while ignoring mid-reply fences', () => {
    expect(conclusionOf('[need_input] 请提供 admin 账号登录口令')).toEqual({
      kind: 'need_input',
      targetHandle: null,
      message: '请提供 admin 账号登录口令',
      refs: []
    })

    expect(conclusionOf('@user [need_input] 请输入测试环境的 API Token')).toEqual({
      kind: 'need_input',
      targetHandle: null,
      message: '请输入测试环境的 API Token',
      refs: []
    })

    expect(conclusionOf('@user [ask] 请确认基线账号密码')).toEqual({
      kind: 'need_input',
      targetHandle: null,
      message: '请确认基线账号密码',
      refs: []
    })

    expect(
      conclusionOf('示例：\n```\n[need_input] sample\n```\n后续正文中并没有输出结论标签')
    ).toBeNull()
  })

  it('detects implicit credential/input requests without false positives on normal completions', () => {
    expect(
      detectImplicitUserInputRequest(
        [
          '已完成环境与前端门禁核验。',
          '请提供基线账号（admin、tenantAdminA、applicantA、approverA1、approverA2）的登录口令，我将立即开始执行 AC-01 ~ AC-12 的真机浏览器与接口验收。'
        ].join('\n\n')
      )
    ).toContain('请提供基线账号')

    expect(
      detectImplicitUserInputRequest(
        'Please provide the test account password to continue running the browser verification.'
      )
    ).toContain('Please provide the test account password')

    expect(detectImplicitUserInputRequest('已修复 Login.tsx 空状态渲染。')).toBeNull()
    expect(detectImplicitUserInputRequest('全部单测与回归检查通过。')).toBeNull()
    expect(detectImplicitUserInputRequest('我已经改好了 auth.ts，回执见 impl。')).toBeNull()
    expect(detectImplicitUserInputRequest('改好了')).toBeNull()
  })

  it('parks a verifier step with [need_input] at awaiting_manual and resumes on handback with user reply', async () => {
    const repo = makeTriadRepoFixture(tempDirs, {
      taskLines: ['- [ ] **T1** Auth API', '  - 修改：`apps/server/src/auth.ts`'],
      acceptLines: ['### AC-01 [API][P0] Login works', '- 期望：成功登录']
    })
    const harness = createMockEngine(repo.root)
    const fx = createTriadService(harness, repo)
    const run = await fx.service.startTriadAutopilot({
      projectId: 'proj_1',
      planId: fx.planId,
      executionMode: 'auto',
      policy: { ...LEGACY_TRIAD_POLICY, runPreflight: false, confirmBeforeVerify: false }
    })
    await settle()

    const t1Thread = fx.service.getTeamRun(run.id)!.steps.find((s) => s.id === 'step-t1')!.threadId!
    await replyOnThread(harness, t1Thread, '[done] impl ok')

    let live = fx.service.getTeamRun(run.id)!
    const verifyStep = live.steps.find((s) => s.stepKind === 'verify')!
    expect(verifyStep.status).toBe('running')
    expect(lastTurnOn(harness, verifyStep.threadId!)!.text).toContain('[need_input]')

    await replyOnThread(
      harness,
      verifyStep.threadId!,
      '环境已就绪。\n[need_input] 请提供基线账号（admin / applicantA）的登录口令'
    )

    live = fx.service.getTeamRun(run.id)!
    const waitingVerify = live.steps.find((s) => s.id === verifyStep.id)!
    expect(live.status).toBe('awaiting_manual')
    expect(waitingVerify.status).toBe('awaiting_manual')
    expect(waitingVerify.manualKind).toBe('user_input')
    expect(waitingVerify.manualInstruction).toContain('请提供基线账号')
    expect(fx.attention.some((n) => n.body.includes('等待你提供信息'))).toBe(true)

    await fx.service.handbackTeamStep({
      runId: run.id,
      stepId: verifyStep.id,
      mode: 'resume',
      note: 'admin / Pass1234!'
    })
    await settle()

    live = fx.service.getTeamRun(run.id)!
    expect(live.steps.find((s) => s.id === verifyStep.id)!.status).toBe('running')
    expect(lastTurnOn(harness, verifyStep.threadId!)!.text).toContain('admin / Pass1234!')

    await replyOnThread(harness, verifyStep.threadId!, '[ac:AC-01:passed] 登录验证通过\n[done] 全部通过')
    live = fx.service.getTeamRun(run.id)!
    expect(live.status).toBe('completed')
    expect(live.steps.find((s) => s.id === verifyStep.id)!.status).toBe('completed')
    fx.service.dispose()
  })

  it('catches implicit plain-text password requests on non-triad /team runs instead of marking completed', async () => {
    const repo = makeTriadRepoFixture(tempDirs, {
      taskLines: ['- [ ] **T1** Core', '  - 修改：`apps/server/src/core.ts`']
    })
    const harness = createMockEngine(repo.root)
    const fx = createTriadService(harness, repo)

    const initial = await fx.service.startTeamPlanning({
      projectId: 'proj_1',
      sourceThreadId: 'chat_main',
      prompt: '执行接口与真机验收'
    })
    const coordThread = initial.coordinatorThreadId!
    await replyOnThread(
      harness,
      coordThread,
      `\`\`\`workbench-team-plan
{
  "title": "接口与浏览器验收",
  "summary": "端到端验收",
  "kind": "feature",
  "priority": "p1",
  "steps": [
    {
      "id": "v1",
      "title": "真机浏览器与接口验收",
      "description": "执行 AC-01 ~ AC-12 验收",
      "roleKey": "tester",
      "teamSlot": "tester",
      "dependsOn": []
    }
  ]
}
\`\`\``
    )
    await fx.service.approveAndRunTeamPlan(initial.id)
    await settle()

    const v1Thread = fx.service.getTeamRun(initial.id)!.steps.find((s) => s.id === 'v1')!.threadId!
    await replyOnThread(
      harness,
      v1Thread,
      [
        '已完成环境与前端门禁核验。',
        '请提供基线账号（admin、tenantAdminA、applicantA、approverA1、approverA2）的登录口令，我将立即开始执行 AC-01 ~ AC-12 的真机浏览器与接口验收。'
      ].join('\n\n')
    )

    const paused = fx.service.getTeamRun(initial.id)!
    const v1 = paused.steps.find((s) => s.id === 'v1')!
    expect(paused.status).toBe('awaiting_manual')
    expect(v1.status).toBe('awaiting_manual')
    expect(v1.manualKind).toBe('user_input')
    expect(v1.manualInstruction).toContain('登录口令')
    fx.service.dispose()
  })

  it('re-attaches when user replies directly inside the waiting step thread (but never hijacks takeover)', async () => {
    const repo = makeTriadRepoFixture(tempDirs, {
      taskLines: ['- [ ] **T1** Core', '  - 修改：`apps/server/src/core.ts`']
    })
    const harness = createMockEngine(repo.root)
    const fx = createTriadService(harness, repo)
    const run = await fx.service.startTriadAutopilot({
      projectId: 'proj_1',
      planId: fx.planId,
      executionMode: 'auto',
      policy: { ...LEGACY_TRIAD_POLICY, runPreflight: false, confirmBeforeVerify: false }
    })
    await settle()

    const t1Thread = fx.service.getTeamRun(run.id)!.steps.find((s) => s.id === 'step-t1')!.threadId!
    await replyOnThread(harness, t1Thread, '[need_input] 请提供测试环境变量')
    expect(fx.service.getTeamRun(run.id)!.steps.find((s) => s.id === 'step-t1')!.status).toBe('awaiting_manual')

    // Simulate user sending a message directly in t1Thread in the UI
    const userTurn = await harness.engine.sendTurn({
      threadId: t1Thread,
      text: 'AUTH_SECRET=test-secret',
      provider: 'claude',
      modelId: 'claude-opus-4-6',
      effort: 'high'
    })
    const now = Date.now()
    harness.emitEvent({
      type: 'turn.started',
      threadId: t1Thread,
      userTurn: {
        id: userTurn.userTurnId,
        threadId: t1Thread,
        seq: 3,
        role: 'user',
        provider: 'claude',
        modelId: 'claude-opus-4-6',
        effort: 'high',
        status: 'completed',
        userText: 'AUTH_SECRET=test-secret',
        attachments: [],
        usage: null,
        createdAt: now,
        completedAt: now,
        durationMs: 0
      },
      assistantTurn: {
        id: userTurn.assistantTurnId,
        threadId: t1Thread,
        seq: 4,
        role: 'assistant',
        provider: 'claude',
        modelId: 'claude-opus-4-6',
        effort: 'high',
        status: 'streaming',
        userText: null,
        attachments: [],
        usage: null,
        createdAt: now,
        completedAt: null,
        durationMs: null
      }
    })
    await settle()

    let live = fx.service.getTeamRun(run.id)!
    expect(live.status).toBe('running')
    expect(live.steps.find((s) => s.id === 'step-t1')!.status).toBe('running')
    expect(live.steps.find((s) => s.id === 'step-t1')!.manualKind).toBeUndefined()

    harness.setTranscriptReply(t1Thread, '[done] 已收到环境变量并完成改动')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: t1Thread,
      turnId: userTurn.assistantTurnId,
      status: 'completed',
      durationMs: 15,
      usage: null
    })
    await settle()

    live = fx.service.getTeamRun(run.id)!
    expect(live.steps.find((s) => s.id === 'step-t1')!.status).toBe('completed')

    // Now verify that takeover steps are NOT hijacked by direct thread chatting
    const verify = live.steps.find((s) => s.stepKind === 'verify')!
    await fx.service.takeoverTeamStep({ runId: run.id, stepId: verify.id })
    const takeoverTurn = await harness.engine.sendTurn({
      threadId: verify.threadId!,
      text: 'manual chat during takeover',
      provider: 'claude',
      modelId: 'claude-opus-4-6',
      effort: 'high'
    })
    harness.emitEvent({
      type: 'turn.started',
      threadId: verify.threadId!,
      userTurn: {
        id: takeoverTurn.userTurnId,
        threadId: verify.threadId!,
        seq: 3,
        role: 'user',
        provider: 'claude',
        modelId: 'claude-opus-4-6',
        effort: 'high',
        status: 'completed',
        userText: 'manual chat during takeover',
        attachments: [],
        usage: null,
        createdAt: now,
        completedAt: now,
        durationMs: 0
      },
      assistantTurn: {
        id: takeoverTurn.assistantTurnId,
        threadId: verify.threadId!,
        seq: 4,
        role: 'assistant',
        provider: 'claude',
        modelId: 'claude-opus-4-6',
        effort: 'high',
        status: 'streaming',
        userText: null,
        attachments: [],
        usage: null,
        createdAt: now,
        completedAt: null,
        durationMs: null
      }
    })
    await settle()
    expect(fx.service.getTeamRun(run.id)!.steps.find((s) => s.id === verify.id)!.status).toBe('awaiting_manual')
    fx.service.dispose()
  })

  it('parks worker question.requested at awaiting_manual instead of auto-cancelling, and restores on question.resolved', async () => {
    const repo = makeTriadRepoFixture(tempDirs, {
      taskLines: ['- [ ] **T1** Core', '  - 修改：`apps/server/src/core.ts`']
    })
    const harness = createMockEngine(repo.root)
    const resolveQuestionSpy = vi.fn(() => true)
    harness.engine.resolveQuestion = resolveQuestionSpy
    const fx = createTriadService(harness, repo)

    const run = await fx.service.startTriadAutopilot({
      projectId: 'proj_1',
      planId: fx.planId,
      executionMode: 'auto',
      policy: { ...LEGACY_TRIAD_POLICY, runPreflight: false, confirmBeforeVerify: false }
    })
    await settle()

    const t1Thread = fx.service.getTeamRun(run.id)!.steps.find((s) => s.id === 'step-t1')!.threadId!
    const t1Turn = lastTurnOn(harness, t1Thread)!

    harness.emitEvent({
      type: 'question.requested',
      threadId: t1Thread,
      turnId: t1Turn.turnId,
      item: {
        id: 'item_q1',
        turnId: t1Turn.turnId,
        seq: 2,
        kind: 'question',
        status: 'running',
        text: '请提供登录口令',
        meta: null,
        updatedAt: Date.now()
      },
      question: {
        requestId: 'q_req_1',
        title: '需要测试账号口令',
        questions: [
          {
            id: 'pwd',
            prompt: '请输入 admin 登录口令',
            multiSelect: false,
            options: [{ id: 'custom', label: '输入口令' }],
            allowOther: true,
            required: true
          }
        ]
      }
    })
    await settle()

    expect(resolveQuestionSpy).not.toHaveBeenCalled()
    let live = fx.service.getTeamRun(run.id)!
    const waitingT1 = live.steps.find((s) => s.id === 'step-t1')!
    expect(live.status).toBe('awaiting_manual')
    expect(waitingT1.status).toBe('awaiting_manual')
    expect(waitingT1.manualKind).toBe('question')
    expect(waitingT1.manualInstruction).toContain('请输入 admin 登录口令')
    expect(fx.attention.some((n) => n.body.includes('等待你回答提问'))).toBe(true)

    harness.emitEvent({
      type: 'question.resolved',
      threadId: t1Thread,
      turnId: t1Turn.turnId,
      requestId: 'q_req_1',
      item: {
        id: 'item_q1',
        turnId: t1Turn.turnId,
        seq: 2,
        kind: 'question',
        status: 'completed',
        text: '已回答',
        meta: null,
        updatedAt: Date.now()
      }
    })
    await settle()

    live = fx.service.getTeamRun(run.id)!
    const resumedT1 = live.steps.find((s) => s.id === 'step-t1')!
    expect(live.status).toBe('running')
    expect(resumedT1.status).toBe('running')
    expect(resumedT1.manualKind).toBeUndefined()
    fx.service.dispose()
  })
})
