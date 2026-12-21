import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  computeBigramDice,
  detectFrozenPlanTampering,
  matchEntryToTopLevelTask
} from '../services/guided-plan-helper'
import { TeamCollabStore } from '../services/team-collab-store'
import { TeamOrchestratorService } from '../services/team-orchestrator-service'
import { createMockEngine } from './helpers/team-orchestrator-harness'

describe('T9 Native CLI progress write-back (S9, AC-21)', () => {
  const tempDirs: string[] = []
  const makeDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'wb-progress-sync-test-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    vi.useRealTimers()
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function seedProjectRoles(
    harness: ReturnType<typeof createMockEngine>,
    store: TeamCollabStore
  ): void {
    harness.engine.upsertProjectRole({
      projectId: 'proj_1',
      roleKey: 'lead',
      name: '主控',
      provider: 'claude',
      modelId: 'opus',
      enabled: true
    })
    store.upsertRoleConfig({ projectId: 'proj_1', roleKey: 'lead', teamSlot: 'coordinator', effort: 'high' })

    harness.engine.upsertProjectRole({
      projectId: 'proj_1',
      roleKey: 'implementer',
      name: '实施',
      provider: 'codex',
      modelId: 'gpt-5-codex',
      enabled: true
    })
    store.upsertRoleConfig({
      projectId: 'proj_1',
      roleKey: 'implementer',
      teamSlot: 'implementer',
      effort: 'high'
    })

    harness.engine.upsertProjectRole({
      projectId: 'proj_1',
      roleKey: 'tester',
      name: '测试',
      provider: 'antigravity',
      modelId: 'gemini-4-neon',
      enabled: true
    })
    store.upsertRoleConfig({ projectId: 'proj_1', roleKey: 'tester', teamSlot: 'tester', effort: 'medium' })
  }

  it('matchEntryToTopLevelTask handles Chinese/English mixed text, threshold 0.6 boundary, and ignores already-checked tasks', () => {
    const tasks = [
      { code: 'T1', title: '实现导出队列与 UTF-8 BOM 写入', checked: false },
      { code: 'T2', title: 'Add debounce hook for FilterBar', checked: false },
      { code: 'T3', title: '清理过期的登录缓存', checked: true }
    ]

    // Chinese + English mixed match
    const mixHit = matchEntryToTopLevelTask('实现导出队列并支持 UTF-8 BOM 写入', tasks)
    expect(mixHit).not.toBeNull()
    expect(mixHit!.task.code).toBe('T1')
    expect(mixHit!.score).toBeGreaterThanOrEqual(0.6)

    // English match
    const enHit = matchEntryToTopLevelTask('Add debounce hook to FilterBar', tasks)
    expect(enHit).not.toBeNull()
    expect(enHit!.task.code).toBe('T2')
    expect(enHit!.score).toBeGreaterThanOrEqual(0.6)

    // Checked task is skipped even on exact match
    expect(matchEntryToTopLevelTask('清理过期的登录缓存', tasks)).toBeNull()

    // Threshold boundary check: exact 0.6 passes, < 0.6 fails
    // "abcdef" -> 5 bigrams: ab, bc, cd, de, ef
    // "abcdxy" -> 5 bigrams: ab, bc, cd, dx, xy -> intersection 3 -> Dice = 6/10 = 0.6
    expect(computeBigramDice('abcdef', 'abcdxy')).toBeCloseTo(0.6, 5)
    expect(matchEntryToTopLevelTask('abcdxy', [{ code: 'T9', title: 'abcdef', checked: false }])).not.toBeNull()

    // "abcxyz" -> 5 bigrams: ab, bc, cx, xy, yz -> intersection 2 -> Dice = 4/10 = 0.4 < 0.6
    expect(computeBigramDice('abcdef', 'abcxyz')).toBeCloseTo(0.4, 5)
    expect(matchEntryToTopLevelTask('abcxyz', [{ code: 'T9', title: 'abcdef', checked: false }])).toBeNull()
  })

  it('detectFrozenPlanTampering ignores checkbox toggles and warns when top-level task title or code changes (R6)', () => {
    const frozen = [
      '# 导出功能 · 实施任务',
      '- [ ] T1 [P1] 实现导出队列与 BOM',
      '  - 修改：`src/export.ts`',
      '- [ ] T2 [P1] 增加日期过滤',
      '  - 修改：`src/filter.ts`'
    ].join('\n')

    const checkedOnly = frozen.replace('- [ ] T1', '- [x] T1')
    expect(detectFrozenPlanTampering(frozen, checkedOnly)).toEqual([])

    const tampered = [
      '# 导出功能 · 实施任务',
      '- [x] T1 [P1] 改写了任务一标题',
      '  - 修改：`src/export.ts`',
      '- [ ] T99 [P1] 增加日期过滤',
      '  - 修改：`src/filter.ts`'
    ].join('\n')
    const warnings = detectFrozenPlanTampering(frozen, tampered)
    expect(warnings.length).toBeGreaterThanOrEqual(2)
    expect(warnings.some((w) => w.includes('T1') && w.includes('标题被修改'))).toBe(true)
    expect(warnings.some((w) => w.includes('T2') && w.includes('被删除或改动'))).toBe(true)
  })

  it('throttles native plan updates by 2s, avoids duplicate writes, skips skipped/failed entries, and writes board message when unmatched', async () => {
    const realSetTimeout = globalThis.setTimeout.bind(globalThis)
    const waitRealMs = (ms = 20): Promise<void> => new Promise((r) => realSetTimeout(r, ms))
    const waitUntil = async (check: () => boolean, timeoutMs = 5000): Promise<void> => {
      const deadline = Date.now() + timeoutMs
      let loops = 0
      while (!check() && loops < 500) {
        if (Date.now() > deadline && loops > 5) break
        loops += 1
        await waitRealMs(10)
      }
      expect(check()).toBe(true)
    }
    const dataDir = makeDir()
    const repoDir = makeDir()
    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    seedProjectRoles(harness, store)

    const chat = harness.engine.createThread({
      projectId: 'proj_1',
      title: '计划讨论',
      provider: 'claude',
      modelId: 'opus',
      effort: 'high',
      threadKind: 'chat'
    })
    harness.setThreadTurns(chat.id, [
      {
        id: 't_u1',
        threadId: chat.id,
        seq: 1,
        role: 'user',
        status: 'completed',
        provider: 'claude',
        modelId: 'opus',
        effort: 'high',
        userText: '帮我加订单导出与筛选',
        attachments: [],
        usage: null,
        createdAt: 100,
        completedAt: 100,
        durationMs: 0,
        items: []
      },
      {
        id: 't_a1',
        threadId: chat.id,
        seq: 2,
        role: 'assistant',
        status: 'completed',
        provider: 'claude',
        modelId: 'opus',
        effort: 'high',
        userText: '',
        attachments: [],
        usage: null,
        createdAt: 110,
        completedAt: 120,
        durationMs: 10,
        items: [
          {
            id: 'i_plan',
            turnId: 't_a1',
            seq: 1,
            kind: 'plan',
            text: '',
            status: 'completed',
            meta: null,
            plan: {
              source: 'claude_exit_plan',
              markdown: '# 订单导出计划\n- [ ] 实现导出队列与 BOM\n- [ ] 增加日期范围筛选'
            },
            updatedAt: 120
          }
        ]
      }
    ])

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: vi.fn().mockResolvedValue('base_t9'),
        getWorkingDiffStats: vi.fn().mockResolvedValue([{ path: 'src/export.ts', additions: 20, deletions: 0 }])
      },
      importPlanFile: harness.importPlanFile,
      importPlanMarkdown: harness.importPlanMarkdown,
      writePlanStepState: harness.writePlanStepState,
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    // Start Flow A -> Cold Read -> Freeze (confirm mode so we also inspect verify_gate!)
    const run = await service.startGuidedDev({
      projectId: 'proj_1',
      sourceThreadId: chat.id,
      executionMode: 'confirm'
    })

    const coldReadTurn = harness.sentTurns[0]!
    harness.setTranscriptReply(
      coldReadTurn.threadId,
      '```cold-read\n{"understanding":"理解导出计划","questions":[],"risks":[],"suggestions":[],"readyAsIs":true}\n```'
    )
    harness.emitEvent({
      type: 'turn.completed',
      threadId: coldReadTurn.threadId,
      turnId: coldReadTurn.turnId,
      status: 'completed',
      durationMs: 10,
      usage: null
    })
    await waitUntil(() => harness.sentTurns.length >= 2)

    const freezeTurn = harness.sentTurns[1]!
    harness.setTranscriptReply(
      freezeTurn.threadId,
      [
        '```lead-freeze',
        JSON.stringify({
          verdict: 'freeze',
          summary: '冻结订单导出计划',
          answers: [],
          changes: [],
          testPolicy: 'tester',
          testPolicyReason: '多任务需测试角色验收'
        }),
        '```',
        '```frozen-impl',
        '# 订单导出 · 实施任务',
        '- [ ] T1 [P1] 实现导出队列与 BOM',
        '  - 修改：`src/export.ts`',
        '- [ ] T2 [P1] 增加日期范围筛选',
        '  - 修改：`src/filter.ts`',
        '- [ ] T3 [P1] 补充错误提示与边界保护',
        '  - 修改：`src/toast.ts`',
        '```'
      ].join('\n')
    )
    harness.emitEvent({
      type: 'turn.completed',
      threadId: freezeTurn.threadId,
      turnId: freezeTurn.turnId,
      status: 'completed',
      durationMs: 10,
      usage: null
    })
    await waitUntil(() => Boolean(service.getTeamRun(run.id)?.pendingApproval?.requestId))

    const atConfirm = service.getTeamRun(run.id)!
    await service.resolveTeamApproval({
      runId: run.id,
      requestId: atConfirm.pendingApproval!.requestId,
      optionId: 'confirm_start'
    })
    await waitUntil(() => harness.sentTurns.length >= 4)

    const implTurn = harness.sentTurns[2]!
    const tcTurn = harness.sentTurns[3]!

    // Enable fake timers for deterministic 2000ms throttle verification
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const waitForFakeIo = async (check: () => boolean): Promise<void> => {
      for (let i = 0; i < 300 && !check(); i += 1) {
        await waitRealMs(10)
      }
      expect(check()).toBe(true)
    }

    // 1. First native plan update: T1 completed, T2 skipped, unmatched entry completed -> leading edge flushes immediately!
    harness.emitEvent({
      type: 'item.updated',
      threadId: implTurn.threadId,
      turnId: implTurn.turnId,
      item: {
        id: 'plan_prog_1',
        turnId: implTurn.turnId,
        seq: 1,
        kind: 'plan',
        text: '',
        status: 'streaming',
        meta: null,
        plan: {
          source: 'acp_plan',
          planId: 'acp-plan-default',
          entries: [
            { text: '实现导出队列与 BOM', status: 'completed' },
            { text: '增加日期范围筛选', status: 'skipped' },
            { text: '检查本地缓存目录结构', status: 'completed' }
          ]
        },
        updatedAt: Date.now()
      }
    })
    await waitForFakeIo(
      () =>
        harness.writePlanStepStateCalls.length >= 1 &&
        Boolean(
          service
            .getTeamRun(run.id)
            ?.boardMessages.some(
              (m) => m.content.includes('检查本地缓存目录结构') && m.content.includes('未匹配')
            )
        )
    )

    expect(harness.writePlanStepStateCalls).toHaveLength(1)
    expect(harness.writePlanStepStateCalls[0]).toMatchObject({
      projectId: 'proj_1',
      planId: atConfirm.planId,
      isDone: true
    })
    expect(harness.writePlanStepStateCalls[0]!.stepTitle).toContain('实现导出队列与 BOM')
    // Board WorkItem for T1 updated to done; T2 (skipped) remains todo
    const planItems = harness.engine.listWorkItems!('proj_1', { planId: atConfirm.planId! }).filter(
      (wi) => wi.id !== atConfirm.workItemId
    )
    expect(planItems.find((w) => w.title.includes('实现导出队列'))?.status).toBe('done')
    expect(planItems.find((w) => w.title.includes('日期范围筛选'))?.status).not.toBe('done')
    // Unmatched completed entry recorded as board message only
    expect(
      service
        .getTeamRun(run.id)!
        .boardMessages.some((m) => m.content.includes('检查本地缓存目录结构') && m.content.includes('未匹配'))
    ).toBe(true)

    // 2. Within 2000ms window: emit two rapid updates (duplicate T1 + newly completed T2) -> throttled until 2000ms!
    vi.advanceTimersByTime(500)
    harness.emitEvent({
      type: 'item.updated',
      threadId: implTurn.threadId,
      turnId: implTurn.turnId,
      item: {
        id: 'plan_prog_1',
        turnId: implTurn.turnId,
        seq: 1,
        kind: 'plan',
        text: '',
        status: 'streaming',
        meta: null,
        plan: {
          source: 'acp_plan',
          planId: 'acp-plan-default',
          entries: [
            { text: '实现导出队列与 BOM', status: 'completed' },
            { text: '增加日期范围筛选', status: 'completed' },
            { text: '补充错误提示与边界保护', status: 'failed' }
          ]
        },
        updatedAt: Date.now()
      }
    })
    vi.advanceTimersByTime(200)
    await waitRealMs(30)
    // Still inside 2000ms throttle window -> NOT written yet!
    expect(harness.writePlanStepStateCalls).toHaveLength(1)

    // Advance past 2000ms -> trailing flush fires ONCE for T2 (and does NOT re-write T1, does NOT write failed T3)
    vi.advanceTimersByTime(1400)
    await waitForFakeIo(() => harness.writePlanStepStateCalls.length >= 2)
    await waitRealMs(20)
    expect(harness.writePlanStepStateCalls).toHaveLength(2)
    expect(harness.writePlanStepStateCalls[1]!.stepTitle).toContain('增加日期范围筛选')

    // Restore real timers for remaining async file/verify_gate steps
    vi.useRealTimers()

    // 3. Simulate implementer tampering with T1's title in `-impl.md` and leaving T3 unchecked
    const implPath = service.getTeamRun(run.id)!.guidedBundle!.implPath!
    const currentDisk = readFileSync(join(repoDir, implPath), 'utf8')
    const tamperedDisk = currentDisk
      .replace('- [ ] T1 [P1] 实现导出队列与 BOM', '- [x] T1 [P1] 偷偷改写标题')
      .replace('- [ ] T2 [P1] 增加日期范围筛选', '- [x] T2 [P1] 增加日期范围筛选')
    writeFileSync(join(repoDir, implPath), tamperedDisk, 'utf8')

    // Complete tester cases first so verify_gate opens immediately on implementer [done]
    harness.setTranscriptReply(tcTurn.threadId, '### AC-01 [导出][P0] 导出正常')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: tcTurn.threadId,
      turnId: tcTurn.turnId,
      status: 'completed',
      durationMs: 10,
      usage: null
    })
    await waitUntil(() => service.getTeamRun(run.id)?.guidedTestCases?.status === 'ready')

    harness.setTranscriptReply(implTurn.threadId, '[done] 已完成主要功能与冒烟验证')
    harness.emitEvent({
      type: 'turn.completed',
      threadId: implTurn.threadId,
      turnId: implTurn.turnId,
      status: 'completed',
      durationMs: 15,
      usage: null
    })
    await waitUntil(() => service.getTeamRun(run.id)?.pendingApproval?.kind === 'verify_gate')

    const afterDone = service.getTeamRun(run.id)!
    // R6 tampering warning written to board
    expect(
      afterDone.boardMessages.some((m) => m.content.includes('[计划正文变更警告]') && m.content.includes('T1'))
    ).toBe(true)
    // Unchecked T3 written to board message AND verifyGate.uncheckedTasks
    expect(
      afterDone.boardMessages.some((m) => m.content.includes('[未勾选任务提醒]') && m.content.includes('T3'))
    ).toBe(true)
    expect(afterDone.pendingApproval?.kind).toBe('verify_gate')
    expect(
      afterDone.pendingApproval?.verifyGate?.uncheckedTasks.some((t) => t.title.includes('T3'))
    ).toBe(true)
    // Contract §7.1: failed native entry listed in verify gate detail
    expect(afterDone.pendingApproval?.detail).toContain('补充错误提示与边界保护（failed）')

    service.dispose()
  })
})
