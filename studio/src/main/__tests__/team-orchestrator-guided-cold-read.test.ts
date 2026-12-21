import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildGuidedColdReadPrompt,
  MAX_COLD_READ_EXCERPT_CHARS,
  parseColdReadBlock
} from '../services/guided-plan-helper'
import { TeamCollabStore } from '../services/team-collab-store'
import { TeamOrchestratorService } from '../services/team-orchestrator-service'
import { createMockEngine, replyOnThread } from './helpers/team-orchestrator-harness'

describe('Flow A implementer cold read (T5, AC-14)', () => {
  const tempDirs: string[] = []
  const makeDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'wb-guided-cold-read-'))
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
  }

  it('caps prompt excerpt to <=1500 chars and truncates >8 questions/suggestions in parseColdReadBlock', () => {
    const hugeExcerpt = 'X'.repeat(3000)
    const prompt = buildGuidedColdReadPrompt({
      specPath: '.coding/plans/demo.md',
      nativePath: '.coding/plans/demo-native.md',
      excerpt: hugeExcerpt
    })
    expect(prompt).toContain('.coding/plans/demo.md')
    expect(prompt).toContain('.coding/plans/demo-native.md')
    expect(prompt).not.toContain('X'.repeat(MAX_COLD_READ_EXCERPT_CHARS + 50))

    const payload = {
      understanding: '理解目标',
      questions: Array.from({ length: 12 }, (_, i) => ({
        id: `Q${i + 1}`,
        text: `问题 ${i + 1}`,
        ref: 'T1'
      })),
      risks: ['风险 1'],
      suggestions: Array.from({ length: 10 }, (_, i) => ({
        id: `S${i + 1}`,
        text: `建议 ${i + 1}`
      })),
      readyAsIs: false
    }
    const parsed = parseColdReadBlock(`分析完毕：\n\`\`\`cold-read\n${JSON.stringify(payload)}\n\`\`\``)
    expect(parsed).not.toBeNull()
    expect(parsed!.questions).toHaveLength(8)
    expect(parsed!.suggestions).toHaveLength(8)
    expect(parsed!.readyAsIs).toBe(false)
  })

  it('runs read-only cold read in a fresh thread (never reusing same-provider sourceThreadId), saves report, and only runs once (AC-14)', async () => {
    const dataDir = makeDir()
    const repoDir = makeDir()
    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    seedRoles(harness, store)

    // Source thread intentionally uses the SAME provider ('codex') as implementer to verify D7 never reuses it!
    const sourceChat = harness.engine.createThread({
      projectId: 'proj_1',
      title: '订单导出讨论',
      provider: 'codex',
      modelId: 'gpt-5-codex',
      effort: 'high'
    })
    const planMd = '# 订单导出计划\n\n## 实施步骤\n- [ ] 修改 `src/export.ts`\n- [ ] 修改 `src/ui.tsx`'
    harness.setThreadTurns(sourceChat.id, [
      {
        id: 'u1',
        threadId: sourceChat.id,
        seq: 1,
        role: 'user',
        status: 'completed',
        provider: 'codex',
        modelId: 'gpt-5-codex',
        effort: 'high',
        userText: '帮我加个导出计划',
        attachments: [],
        usage: null,
        createdAt: 100,
        completedAt: 100,
        durationMs: 0,
        items: []
      },
      {
        id: 'a1',
        threadId: sourceChat.id,
        seq: 2,
        role: 'assistant',
        status: 'completed',
        provider: 'codex',
        modelId: 'gpt-5-codex',
        effort: 'high',
        userText: '',
        attachments: [],
        usage: null,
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
            meta: { source: 'codex_plan_item', markdown: planMd },
            plan: { source: 'codex_plan_item', markdown: planMd },
            status: 'completed',
            updatedAt: 120
          }
        ]
      }
    ])

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: vi.fn().mockResolvedValue('base_cr'),
        getWorkingDiffStats: vi.fn().mockResolvedValue([])
      },
      importPlanFile: harness.importPlanFile,
      importPlanMarkdown: harness.importPlanMarkdown,
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const run = await service.startGuidedDev({
      projectId: 'proj_1',
      sourceThreadId: sourceChat.id
    })

    expect(run.guidedFlow).toBe('from_plan')
    expect(run.guidedPhase).toBe('cold_read')
    expect(harness.sentTurns).toHaveLength(1)

    const coldTurn = harness.sentTurns[0]!
    expect(coldTurn.threadId).not.toBe(sourceChat.id)
    expect(coldTurn.executionMode).toBe('plan')
    expect(coldTurn.permissionMode).toBe('read_only')
    expect(coldTurn.provider).toBe('codex')
    expect(coldTurn.text).toContain(run.guidedBundle!.specPath!)
    expect(coldTurn.text).toContain(run.guidedBundle!.nativePath!)

    // Complete cold read with valid cold-read JSON block
    await replyOnThread(
      harness,
      coldTurn.threadId,
      [
        '已完成冷读分析。',
        '```cold-read',
        JSON.stringify({
          understanding: '需要实现订单导出服务与按钮交互',
          questions: [{ id: 'Q1', text: '大文件是否需要流式分页？', ref: 'src/export.ts' }],
          risks: ['内存占用'],
          suggestions: [{ id: 'S1', text: '使用流式写入避免 OOM', ref: 'src/export.ts' }],
          readyAsIs: false
        }),
        '```'
      ].join('\n')
    )

    const afterColdRead = service.getTeamRun(run.id)!
    expect(afterColdRead.coldReadReport).toEqual({
      understanding: '需要实现订单导出服务与按钮交互',
      questions: [{ id: 'Q1', text: '大文件是否需要流式分页？', ref: 'src/export.ts' }],
      risks: ['内存占用'],
      suggestions: [{ id: 'S1', text: '使用流式写入避免 OOM', ref: 'src/export.ts' }],
      readyAsIs: false
    })
    expect(afterColdRead.boardMessages.some((m) => m.content.includes('[冷读报告]'))).toBe(true)

    // Calling startGuidedColdRead a second time must be a no-op (D15: only once)
    const turnsBeforeRepeat = harness.sentTurns.length
    await service.startGuidedColdRead(afterColdRead)
    expect(harness.sentTurns).toHaveLength(turnsBeforeRepeat)
    expect(harness.sentTurns.filter((t) => t.threadId === coldTurn.threadId)).toHaveLength(1)

    service.dispose()
  })

  it('clears an existing matching implementer role thread before cold read (D7)', async () => {
    const dataDir = makeDir()
    const repoDir = makeDir()
    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    seedRoles(harness, store)

    const existingImplThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: '旧实施线程',
      provider: 'codex',
      modelId: 'gpt-5-codex'
    })

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: vi.fn().mockResolvedValue('base_clear'),
        getWorkingDiffStats: vi.fn().mockResolvedValue([])
      },
      importPlanFile: harness.importPlanFile,
      importPlanMarkdown: harness.importPlanMarkdown,
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const now = Date.now()
    const seed = store.saveRun({
      id: 'run_clear_test',
      projectId: 'proj_1',
      sourceThreadId: 'thr_other_source',
      coordinatorThreadId: null,
      coordinatorProvider: 'claude',
      coordinatorModelId: 'opus',
      coordinatorEffort: 'high',
      executionMode: 'auto',
      costProfile: 'balanced',
      flowKind: 'guided_plan',
      guidedFlow: 'from_plan',
      guidedPhase: 'planning',
      roleThreads: { implementer: existingImplThread.id },
      guidedPlanMarkdown: '# 计划\n\n- [ ] 修改 `src/a.ts`',
      userPrompt: '需求',
      title: '测试清空线程',
      summary: '测试',
      kind: 'feature',
      priority: 'p1',
      status: 'planning',
      steps: [],
      boardMessages: [],
      pendingApproval: null,
      planId: null,
      workItemId: null,
      baseCommit: null,
      finalCommit: null,
      changedFiles: [],
      error: null,
      createdAt: now,
      startedAt: now,
      completedAt: null,
      updatedAt: now
    })

    await service.startGuidedColdRead(seed)
    expect(harness.clearedThreads).toContain(existingImplThread.id)
    expect(harness.sentTurns[0]?.threadId).toBe(existingImplThread.id)

    service.dispose()
  })

  it('retries once on unparseable cold-read output and falls back to full text as understanding on second failure', async () => {
    const dataDir = makeDir()
    const repoDir = makeDir()
    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    seedRoles(harness, store)

    const chat = harness.engine.createThread({
      projectId: 'proj_1',
      title: '冷读容错',
      provider: 'claude',
      modelId: 'opus'
    })
    harness.setThreadTurns(chat.id, [
      {
        id: 'a1',
        threadId: chat.id,
        seq: 1,
        role: 'assistant',
        status: 'completed',
        provider: 'claude',
        modelId: 'opus',
        effort: 'high',
        userText: '',
        attachments: [],
        usage: null,
        createdAt: 100,
        completedAt: 110,
        durationMs: 10,
        items: [
          {
            id: 'p1',
            turnId: 'a1',
            seq: 1,
            kind: 'plan',
            text: '# 计划\n- [ ] 步骤 1',
            meta: { source: 'claude_exit_plan', markdown: '# 计划\n- [ ] 步骤 1' },
            plan: { source: 'claude_exit_plan', markdown: '# 计划\n- [ ] 步骤 1' },
            status: 'completed',
            updatedAt: 110
          }
        ]
      }
    ])

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: vi.fn().mockResolvedValue('base_fallback'),
        getWorkingDiffStats: vi.fn().mockResolvedValue([])
      },
      importPlanFile: harness.importPlanFile,
      importPlanMarkdown: harness.importPlanMarkdown,
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const run = await service.startGuidedDev({
      projectId: 'proj_1',
      sourceThreadId: chat.id
    })

    const coldThreadId = harness.sentTurns[0]!.threadId

    // 1st reply: missing cold-read JSON -> triggers 1 repair turn
    await replyOnThread(harness, coldThreadId, '我看完了计划，感觉整体没啥问题。')
    expect(harness.sentTurns).toHaveLength(2)
    expect(harness.sentTurns[1]?.threadId).toBe(coldThreadId)
    expect(harness.sentTurns[1]?.permissionMode).toBe('read_only')

    // 2nd reply: still missing cold-read JSON -> fallback to full text as understanding (no 3rd cold-read turn)
    await replyOnThread(harness, coldThreadId, '这是第二次纯文本冷读理解总结。')
    expect(harness.sentTurns.filter((t) => t.threadId === coldThreadId)).toHaveLength(2)

    const finalRun = service.getTeamRun(run.id)!
    expect(finalRun.coldReadReport).toEqual({
      understanding: '这是第二次纯文本冷读理解总结。',
      questions: [],
      risks: [],
      suggestions: [],
      readyAsIs: true
    })

    service.dispose()
  })
})
