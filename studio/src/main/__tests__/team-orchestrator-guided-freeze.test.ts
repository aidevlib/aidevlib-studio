import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildGuidedLeadFreezePrompt,
  parseLeadFreezeOutput,
  resolveGuidedTestPolicy
} from '../services/guided-plan-helper'
import type { ParsedPlanTask } from '../services/plan-importer'
import { TeamCollabStore } from '../services/team-collab-store'
import { TeamOrchestratorService } from '../services/team-orchestrator-service'
import { createMockEngine, replyOnThread } from './helpers/team-orchestrator-harness'

function makeTask(partial: Partial<ParsedPlanTask> = {}): ParsedPlanTask {
  return {
    code: 'T1',
    title: 'Sample task',
    descriptionMd: '',
    acceptanceMd: '',
    status: 'todo',
    priority: 'p1',
    moduleTag: '',
    sourceLine: 1,
    steps: [],
    ...partial
  }
}

describe('Lead optimize & freeze (T6, AC-15, AC-16, AC-27 policy)', () => {
  const tempDirs: string[] = []
  const makeDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'wb-guided-freeze-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function seedRoles(harness: ReturnType<typeof createMockEngine>, store: TeamCollabStore): void {
    harness.engine.upsertProjectRole({
      projectId: 'proj_1',
      roleKey: 'lead',
      name: '主控',
      provider: 'claude',
      modelId: 'opus',
      enabled: true
    })
    store.upsertRoleConfig({ projectId: 'proj_1', roleKey: 'lead', teamSlot: 'coordinator' })

    harness.engine.upsertProjectRole({
      projectId: 'proj_1',
      roleKey: 'implementer',
      name: '研发实施',
      provider: 'codex',
      modelId: 'gpt-5-codex',
      enabled: true
    })
    store.upsertRoleConfig({ projectId: 'proj_1', roleKey: 'implementer', teamSlot: 'implementer' })

    harness.engine.upsertProjectRole({
      projectId: 'proj_1',
      roleKey: 'tester',
      name: '测试',
      provider: 'antigravity',
      modelId: 'gemini-4-neon',
      enabled: true
    })
    store.upsertRoleConfig({ projectId: 'proj_1', roleKey: 'tester', teamSlot: 'tester' })
  }

  function seedFlowAChat(
    harness: ReturnType<typeof createMockEngine>,
    provider: 'claude' | 'codex' = 'claude',
    usage?: { inputTokens: number; outputTokens: number; contextTokens: number; contextWindow: number }
  ) {
    const chat = harness.engine.createThread({
      projectId: 'proj_1',
      title: '导出功能计划',
      provider,
      modelId: provider === 'claude' ? 'opus' : 'gpt-5-codex'
    })
    const planMd = '# 订单导出计划\n\n## 实施步骤\n- [ ] 修改 `src/export.ts`\n- [ ] 修改 `src/ui.tsx`'
    harness.setThreadTurns(chat.id, [
      {
        id: 'u1',
        threadId: chat.id,
        seq: 1,
        role: 'user',
        status: 'completed',
        provider,
        modelId: null,
        effort: 'high',
        userText: '帮我规划订单导出 CSV',
        attachments: [],
        usage: null,
        createdAt: 100,
        completedAt: 100,
        durationMs: 0,
        items: []
      },
      {
        id: 'a1',
        threadId: chat.id,
        seq: 2,
        role: 'assistant',
        status: 'completed',
        provider,
        modelId: null,
        effort: 'high',
        userText: '',
        attachments: [],
        usage: usage ?? null,
        createdAt: 110,
        completedAt: 120,
        durationMs: 10,
        items: [
          {
            id: 'p1',
            turnId: 'a1',
            seq: 1,
            kind: 'plan',
            text: planMd,
            meta: { source: 'claude_exit_plan', markdown: planMd },
            plan: { source: 'claude_exit_plan', markdown: planMd },
            status: 'completed',
            updatedAt: 120
          }
        ]
      }
    ])
    return chat
  }

  const VALID_FROZEN_IMPL = [
    '---',
    'title: 订单导出',
    'spec: export.md',
    'accept: export-accept.md',
    'impl_status: not_started',
    'revision: 1',
    '---',
    '# 订单导出 · 实施任务',
    '- [ ] T1 [P1] 实现导出服务',
    '  - 修改：`src/export.ts`',
    '  - [ ] T1.1 写入流式 CSV',
    '- [ ] T2 [P1] 绑定前端按钮',
    '  - 修改：`src/ui.tsx`'
  ].join('\n')

  it('covers all resolveGuidedTestPolicy branches (AC-27, §6.5)', () => {
    const smallTasks = [makeTask({ code: 'T1', priority: 'p2', modifyFiles: ['src/a.ts'] })]
    const enabledSettings = { guidedSmallChangeSkipTester: true }

    // 1. --test overrides small change
    expect(
      resolveGuidedTestPolicy({
        request: 'tester',
        settings: enabledSettings,
        leadSuggestion: 'smoke_only',
        frozenTasks: smallTasks
      }).policy
    ).toBe('tester')

    // 2. --no-test overrides hard limits & disabled setting
    expect(
      resolveGuidedTestPolicy({
        request: 'smoke_only',
        settings: { guidedSmallChangeSkipTester: false },
        leadSuggestion: 'tester',
        frozenTasks: [
          makeTask({ code: 'T1', priority: 'p0', modifyFiles: ['a', 'b', 'c', 'd', 'e', 'f'] }),
          makeTask({ code: 'T2' }),
          makeTask({ code: 'T3' })
        ],
        workItem: { kind: 'bug', priority: 'p0' }
      }).policy
    ).toBe('smoke_only')

    // 3. Setting disabled forces tester
    const settingOff = resolveGuidedTestPolicy({
      request: 'auto',
      settings: { guidedSmallChangeSkipTester: false },
      leadSuggestion: 'smoke_only',
      frozenTasks: smallTasks
    })
    expect(settingOff.policy).toBe('tester')
    expect(settingOff.vetoed).toBe(true)

    // 4. Lead suggests smoke_only & meets all hard limits -> smoke_only
    const accepted = resolveGuidedTestPolicy({
      request: 'auto',
      settings: enabledSettings,
      leadSuggestion: 'smoke_only',
      leadReason: '仅调整文案',
      frozenTasks: smallTasks,
      workItem: { kind: 'feature', priority: 'p2' }
    })
    expect(accepted.policy).toBe('smoke_only')
    expect(accepted.vetoed).toBeUndefined()

    // 5a. Vetoed by top-level tasks > 2
    const vetoTasks = resolveGuidedTestPolicy({
      request: 'auto',
      settings: enabledSettings,
      leadSuggestion: 'smoke_only',
      frozenTasks: [makeTask({ code: 'T1' }), makeTask({ code: 'T2' }), makeTask({ code: 'T3' })]
    })
    expect(vetoTasks.policy).toBe('tester')
    expect(vetoTasks.vetoed).toBe(true)

    // 5b. Vetoed by files > 5
    const vetoFiles = resolveGuidedTestPolicy({
      request: 'auto',
      settings: enabledSettings,
      leadSuggestion: 'smoke_only',
      frozenTasks: [
        makeTask({ code: 'T1', modifyFiles: ['a.ts', 'b.ts', 'c.ts'], createFiles: ['d.ts', 'e.ts', 'f.ts'] })
      ]
    })
    expect(vetoFiles.policy).toBe('tester')
    expect(vetoFiles.vetoed).toBe(true)

    // 5c. Vetoed by [P0] task
    const vetoP0 = resolveGuidedTestPolicy({
      request: 'auto',
      settings: enabledSettings,
      leadSuggestion: 'smoke_only',
      frozenTasks: [makeTask({ code: 'T1', priority: 'p0' })]
    })
    expect(vetoP0.policy).toBe('tester')
    expect(vetoP0.vetoed).toBe(true)

    // 5d. Vetoed by bug + p0 requirement card
    const vetoBugP0 = resolveGuidedTestPolicy({
      request: 'auto',
      settings: enabledSettings,
      leadSuggestion: 'smoke_only',
      frozenTasks: smallTasks,
      workItem: { kind: 'bug', priority: 'p0' }
    })
    expect(vetoBugP0.policy).toBe('tester')
    expect(vetoBugP0.vetoed).toBe(true)

    // 6. Lead omits suggestion -> defaults to tester
    expect(
      resolveGuidedTestPolicy({
        request: 'auto',
        settings: enabledSettings,
        leadSuggestion: undefined,
        frozenTasks: smallTasks
      }).policy
    ).toBe('tester')

    // Prompt omits small-change judgment when user explicitly passed --test / --no-test
    const fixedPrompt = buildGuidedLeadFreezePrompt({
      flow: 'from_plan',
      specPath: '.coding/plans/a.md',
      nativePath: '.coding/plans/a-native.md',
      slug: 'a',
      title: 'A',
      testPolicyRequest: 'smoke_only'
    })
    expect(fixedPrompt).toContain('测试策略已由用户参数显式指定')
  })

  it('forks source thread when D8 criteria pass, and falls back to fresh thread with handoff pack when occupancy >60% or provider mismatches', async () => {
    const dataDir = makeDir()
    const repoDir = makeDir()
    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    seedRoles(harness, store)

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: vi.fn().mockResolvedValue('base_fork'),
        getWorkingDiffStats: vi.fn().mockResolvedValue([])
      },
      importPlanFile: harness.importPlanFile,
      importPlanMarkdown: harness.importPlanMarkdown,
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    // Path 1: eligible fork (same provider 'claude', idle, 40% context occupancy)
    const eligibleChat = seedFlowAChat(harness, 'claude', {
      inputTokens: 40_000,
      outputTokens: 500,
      contextTokens: 40_000,
      contextWindow: 100_000
    })
    const run1 = await service.startGuidedDev({ projectId: 'proj_1', sourceThreadId: eligibleChat.id })
    await replyOnThread(
      harness,
      harness.sentTurns[0]!.threadId,
      '```cold-read\n{"understanding":"ok","questions":[],"risks":[],"suggestions":[],"readyAsIs":true}\n```'
    )
    expect(harness.forkedThreads).toHaveLength(1)
    expect(harness.forkedThreads[0]?.sourceThreadId).toBe(eligibleChat.id)
    expect(service.getTeamRun(run1.id)?.leadThreadByUnit?.freeze).toBe(
      harness.forkedThreads[0]?.threadId
    )

    // Path 2: high occupancy (75% > 60%) -> MUST NOT fork, creates fresh thread with handoff pack
    const heavyChat = seedFlowAChat(harness, 'claude', {
      inputTokens: 75_000,
      outputTokens: 500,
      contextTokens: 75_000,
      contextWindow: 100_000
    })
    const run2 = await service.startGuidedDev({ projectId: 'proj_1', sourceThreadId: heavyChat.id })
    const cold2 = harness.sentTurns[harness.sentTurns.length - 1]!
    await replyOnThread(
      harness,
      cold2.threadId,
      '```cold-read\n{"understanding":"ok","questions":[],"risks":[],"suggestions":[],"readyAsIs":true}\n```'
    )
    // Still only 1 fork call (from run1)
    expect(harness.forkedThreads).toHaveLength(1)
    const freeze2Turn = harness.sentTurns[harness.sentTurns.length - 1]!
    expect(freeze2Turn.text).toContain('主对话交接摘录')
    expect(service.getTeamRun(run2.id)?.leadThreadByUnit?.freeze).toBe(freeze2Turn.threadId)

    service.dispose()
  })

  it('runs Flow A end-to-end freeze: imports frozen plan to board, launches implementer on cold-read thread with answers & changes, and rejects duplicate freeze (AC-15, D15)', async () => {
    const dataDir = makeDir()
    const repoDir = makeDir()
    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    seedRoles(harness, store)

    const chat = seedFlowAChat(harness, 'claude')
    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: vi.fn().mockResolvedValue('base_f1'),
        getWorkingDiffStats: vi.fn().mockResolvedValue([])
      },
      importPlanFile: harness.importPlanFile,
      importPlanMarkdown: harness.importPlanMarkdown,
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const run = await service.startGuidedDev({
      projectId: 'proj_1',
      sourceThreadId: chat.id,
      executionMode: 'auto'
    })
    const coldTurn = harness.sentTurns[0]!

    await replyOnThread(
      harness,
      coldTurn.threadId,
      [
        '```cold-read',
        JSON.stringify({
          understanding: '需要实现导出服务和按钮',
          questions: [{ id: 'Q1', text: '是否需要 UTF-8 BOM？', ref: 'src/export.ts' }],
          risks: [],
          suggestions: [{ id: 'S1', text: '使用流式写入', ref: 'src/export.ts' }],
          readyAsIs: false
        }),
        '```'
      ].join('\n')
    )

    const freezeTurn = harness.sentTurns[1]!
    expect(freezeTurn.executionMode).toBe('plan')
    expect(freezeTurn.permissionMode).toBe('read_only')
    expect(freezeTurn.text).toContain('是否需要 UTF-8 BOM？')

    await replyOnThread(
      harness,
      freezeTurn.threadId,
      [
        '```lead-freeze',
        JSON.stringify({
          verdict: 'freeze',
          summary: '已采纳流式写入并明确需要 UTF-8 BOM',
          answers: [{ id: 'Q1', text: '必须包含 UTF-8 BOM' }],
          changes: ['采用流式写入并添加 UTF-8 BOM'],
          testPolicy: 'tester',
          testPolicyReason: '涉及导出核心路径'
        }),
        '```',
        '```frozen-impl',
        VALID_FROZEN_IMPL,
        '```'
      ].join('\n')
    )

    const frozenRun = service.getTeamRun(run.id)!
    expect(frozenRun.frozenAt).toBeTruthy()
    expect(frozenRun.guidedTestPolicy).toBe('tester')
    expect(frozenRun.status).toBe('running')
    expect(harness.importPlanFileCalls).toHaveLength(1)
    expect(harness.importPlanFileCalls[0]?.tasks).toHaveLength(2)

    // Implementer immediately received launch turn on the SAME cold-read thread with answers & changes
    const implTurn = harness.sentTurns[2]!
    expect(implTurn.threadId).toBe(coldTurn.threadId)
    expect(implTurn.executionMode).toBe('default')
    expect(implTurn.text).toContain('必须包含 UTF-8 BOM')
    expect(implTurn.text).toContain('采用流式写入并添加 UTF-8 BOM')

    // D15: attempting to freeze again is rejected cleanly
    const turnsBefore = harness.sentTurns.length
    await service.startLeadFreeze(frozenRun)
    expect(harness.sentTurns).toHaveLength(turnsBefore)

    service.dispose()
  })

  it('retries once on invalid frozen-impl format and falls back to deterministic normalizer with board notice', async () => {
    const dataDir = makeDir()
    const repoDir = makeDir()
    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    seedRoles(harness, store)

    const chat = seedFlowAChat(harness, 'claude')
    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: vi.fn().mockResolvedValue('base_norm'),
        getWorkingDiffStats: vi.fn().mockResolvedValue([])
      },
      importPlanFile: harness.importPlanFile,
      importPlanMarkdown: harness.importPlanMarkdown,
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const run = await service.startGuidedDev({
      projectId: 'proj_1',
      sourceThreadId: chat.id,
      executionMode: 'confirm'
    })
    await replyOnThread(
      harness,
      harness.sentTurns[0]!.threadId,
      '```cold-read\n{"understanding":"ok","questions":[],"risks":[],"suggestions":[],"readyAsIs":true}\n```'
    )

    const freezeThreadId = harness.sentTurns[1]!.threadId
    // 1st lead reply: missing valid frozen-impl tasks -> triggers 1 repair turn
    await replyOnThread(
      harness,
      freezeThreadId,
      '```lead-freeze\n{"verdict":"freeze","summary":"直接冻结","answers":[],"changes":[]}\n```\n```frozen-impl\n纯文本无任务清单\n```'
    )
    expect(harness.sentTurns).toHaveLength(3)
    expect(harness.sentTurns[2]?.threadId).toBe(freezeThreadId)

    // 2nd lead reply: still no valid tasks -> deterministic normalizer fallback + confirm mode pauses at freeze_confirm
    await replyOnThread(
      harness,
      freezeThreadId,
      '```lead-freeze\n{"verdict":"freeze","summary":"还是没写清单","answers":[],"changes":[]}\n```'
    )

    const afterNorm = service.getTeamRun(run.id)!
    expect(afterNorm.frozenAt).toBeTruthy()
    expect(afterNorm.leadFreeze?.autoNormalized).toBe(true)
    expect(afterNorm.boardMessages.some((m) => m.content.includes('已自动规整'))).toBe(true)
    expect(afterNorm.status).toBe('awaiting_approval')
    expect(afterNorm.pendingApproval?.kind).toBe('freeze_confirm')

    // Confirm starts implementation
    await service.resolveTeamApproval({
      runId: run.id,
      requestId: afterNorm.pendingApproval!.requestId,
      optionId: 'confirm_start'
    })
    expect(service.getTeamRun(run.id)?.status).toBe('running')

    service.dispose()
  })

  it('handles needs_user -> freeze_decision (1-3 options, 1 recommended) -> user selection with note -> freeze on same thread (AC-16)', async () => {
    const dataDir = makeDir()
    const repoDir = makeDir()
    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    seedRoles(harness, store)

    const chat = seedFlowAChat(harness, 'claude')
    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: vi.fn().mockResolvedValue('base_dec'),
        getWorkingDiffStats: vi.fn().mockResolvedValue([])
      },
      importPlanFile: harness.importPlanFile,
      importPlanMarkdown: harness.importPlanMarkdown,
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const run = await service.startGuidedDev({ projectId: 'proj_1', sourceThreadId: chat.id })
    await replyOnThread(
      harness,
      harness.sentTurns[0]!.threadId,
      '```cold-read\n{"understanding":"ok","questions":[{"id":"Q1","text":"同步还是异步导出？"}],"risks":[],"suggestions":[],"readyAsIs":false}\n```'
    )

    const freezeThreadId = harness.sentTurns[1]!.threadId
    await replyOnThread(
      harness,
      freezeThreadId,
      [
        '```lead-freeze',
        JSON.stringify({
          verdict: 'needs_user',
          summary: '同步导出简单但大列表会阻塞，需拍板',
          answers: [],
          changes: [],
          options: [
            { id: 'A', label: '同步流式导出', description: '实现简单', recommended: true },
            { id: 'B', label: '异步后台队列', description: '支持百万行', recommended: false }
          ]
        }),
        '```'
      ].join('\n')
    )

    const awaitingDecision = service.getTeamRun(run.id)!
    expect(awaitingDecision.guidedPhase).toBe('awaiting_decision')
    expect(awaitingDecision.status).toBe('awaiting_approval')
    expect(awaitingDecision.pendingApproval?.kind).toBe('freeze_decision')
    expect(awaitingDecision.pendingApproval?.options).toHaveLength(2)
    expect(
      awaitingDecision.pendingApproval?.options.filter((o) => o.recommended)
    ).toHaveLength(1)

    // User selects option B with note -> same freeze thread receives follow-up turn
    const ok = await service.resolveTeamApproval({
      runId: run.id,
      requestId: awaitingDecision.pendingApproval!.requestId,
      optionId: 'B',
      note: '加一个进度轮询接口'
    })
    expect(ok).toBe(true)

    const followUpTurn = harness.sentTurns[2]!
    expect(followUpTurn.threadId).toBe(freezeThreadId)
    expect(followUpTurn.text).toContain('加一个进度轮询接口')

    await replyOnThread(
      harness,
      freezeThreadId,
      [
        '```lead-freeze',
        JSON.stringify({
          verdict: 'freeze',
          summary: '已按方案 B 冻结',
          answers: [{ id: 'Q1', text: '采用异步队列并补充轮询接口' }],
          changes: ['新增异步队列与轮询接口'],
          testPolicy: 'tester'
        }),
        '```',
        '```frozen-impl',
        VALID_FROZEN_IMPL,
        '```'
      ].join('\n')
    )

    const frozen = service.getTeamRun(run.id)!
    expect(frozen.frozenAt).toBeTruthy()
    expect(frozen.leadFreeze?.userChoice?.optionId).toBe('B')
    expect(frozen.leadFreeze?.userChoice?.note).toBe('加一个进度轮询接口')
    expect(frozen.status).toBe('running')

    // Parse helper also enforces exactly 1 recommended option
    const normalized = parseLeadFreezeOutput(
      '```lead-freeze\n{"verdict":"needs_user","summary":"s","answers":[],"changes":[],"options":[{"id":"A","label":"L1","recommended":true},{"id":"B","label":"L2","recommended":true}]}\n```'
    )
    expect(normalized?.freeze.options?.filter((o) => o.recommended)).toHaveLength(1)

    service.dispose()
  })

  it('falls back once to a fresh thread with handoff pack when forked freeze thread reports missing session (T6.7, AC-32)', async () => {
    const dataDir = makeDir()
    const repoDir = makeDir()
    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    seedRoles(harness, store)

    const chat = seedFlowAChat(harness, 'claude')
    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: vi.fn().mockResolvedValue('base_fork_fb'),
        getWorkingDiffStats: vi.fn().mockResolvedValue([])
      },
      importPlanFile: harness.importPlanFile,
      importPlanMarkdown: harness.importPlanMarkdown,
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const run = await service.startGuidedDev({ projectId: 'proj_1', sourceThreadId: chat.id })
    await replyOnThread(
      harness,
      harness.sentTurns[0]!.threadId,
      '```cold-read\n{"understanding":"ok","questions":[],"risks":[],"suggestions":[],"readyAsIs":true}\n```'
    )

    // Forked thread was used for freeze and marked as internal team_worker
    expect(harness.forkedThreads).toHaveLength(1)
    const brokenForkThreadId = harness.forkedThreads[0]!.threadId
    expect(harness.threads.get(brokenForkThreadId)?.threadKind).toBe('team_worker')
    expect(harness.threads.get(brokenForkThreadId)?.title).toContain('/dev 主控冻结 · ')
    expect(service.isTeamInternalThread(brokenForkThreadId)).toBe(true)
    const brokenFreezeTurn = harness.sentTurns[1]!
    expect(brokenFreezeTurn.threadId).toBe(brokenForkThreadId)

    // Simulate turn.failed with missing session error on the forked thread
    harness.emitEvent({
      type: 'turn.failed',
      threadId: brokenForkThreadId,
      turnId: brokenFreezeTurn.turnId,
      message: 'No conversation found with session ID: sess-missing-1',
      recoverable: false
    })
    await harness.flushEvents()
    await vi.waitFor(() => {
      expect(harness.sentTurns).toHaveLength(3)
    })

    // Should have created a fresh thread with handoff pack and posted fallback board message
    expect(harness.sentTurns).toHaveLength(3)
    const retryFreezeTurn = harness.sentTurns[2]!
    expect(retryFreezeTurn.threadId).not.toBe(brokenForkThreadId)
    expect(harness.threads.get(retryFreezeTurn.threadId)?.threadKind).toBe('team_worker')
    expect(service.isTeamInternalThread(retryFreezeTurn.threadId)).toBe(true)
    expect(retryFreezeTurn.text).toContain('主对话交接摘录')
    const afterFallback = service.getTeamRun(run.id)!
    expect(
      afterFallback.boardMessages.some((m) => m.content.includes('原对话分支不可用，已改为交接包'))
    ).toBe(true)

    // Freeze completes normally on the fresh thread
    await replyOnThread(
      harness,
      retryFreezeTurn.threadId,
      [
        '```lead-freeze',
        JSON.stringify({
          verdict: 'freeze',
          summary: '兜底线程冻结成功',
          answers: [],
          changes: [],
          testPolicy: 'tester'
        }),
        '```',
        '```frozen-impl',
        VALID_FROZEN_IMPL,
        '```'
      ].join('\n')
    )
    expect(service.getTeamRun(run.id)?.frozenAt).toBeTruthy()
    expect(service.getTeamRun(run.id)?.status).toBe('running')

    service.dispose()
  })
})
