import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ClaudeForkUnrecoverableError, type ThreadTranscript } from '@aidevlib/agent-chat-engine'
import {
  parseColdReadBlock,
  parseLeadFreezeOutput,
  pickLastFencedBlock,
  selectRawPlanMarkdownFromTurn
} from '../services/guided-plan-helper'
import { TeamCollabStore } from '../services/team-collab-store'
import { TeamOrchestratorService } from '../services/team-orchestrator-service'
import { createMockEngine } from './helpers/team-orchestrator-harness'

describe('Orchestrator replySettled, last-block parsing, multi-plan selection & timeout clamp (T12.7, AC-28..AC-32)', () => {
  const tempDirs: string[] = []
  const makeDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'wb-reply-settled-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    vi.useRealTimers()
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
      provider: 'antigravity',
      modelId: 'gemini-4-neon',
      enabled: true
    })
    store.upsertRoleConfig({ projectId: 'proj_1', roleKey: 'implementer', teamSlot: 'implementer' })
  }

  it('clamps guidedSettledIdleTimeoutSec to [60, 3600] with default 600', () => {
    const store = new TeamCollabStore(makeDir())
    expect(store.getProjectSettings('proj_1').guidedSettledIdleTimeoutSec).toBe(600)
    expect(
      store.upsertProjectSettings({ projectId: 'proj_1', guidedSettledIdleTimeoutSec: 10 })
        .guidedSettledIdleTimeoutSec
    ).toBe(60)
    expect(
      store.upsertProjectSettings({ projectId: 'proj_1', guidedSettledIdleTimeoutSec: 99999 })
        .guidedSettledIdleTimeoutSec
    ).toBe(3600)
    expect(
      store.upsertProjectSettings({ projectId: 'proj_1', guidedSettledIdleTimeoutSec: 180 })
        .guidedSettledIdleTimeoutSec
    ).toBe(180)
  })

  it('always takes the last valid fenced block (pickLastFencedBlock / cold-read / lead-freeze) and selects longest markdown or merged entries across multiple plans', () => {
    const twoFreezeBlocks = [
      '第一次草稿：',
      '```lead-freeze',
      '{"verdict":"freeze","summary":"旧草稿","answers":[],"changes":[]}',
      '```',
      '重试后的最终输出：',
      '```lead-freeze',
      '{"verdict":"freeze","summary":"最终结论","answers":[{"id":"Q1","text":"A1"}],"changes":["C1"]}',
      '```',
      '```frozen-impl',
      '- [ ] T1 [P1] 最终任务',
      '```'
    ].join('\n')

    expect(pickLastFencedBlock(twoFreezeBlocks, 'lead-freeze')).toContain('最终结论')
    const parsedFreeze = parseLeadFreezeOutput(twoFreezeBlocks)
    expect(parsedFreeze?.freeze.summary).toBe('最终结论')
    expect(parsedFreeze?.frozenImplMd).toContain('最终任务')

    const twoColdRead = [
      '```cold-read\n{"understanding":"旧理解","questions":[],"risks":[],"suggestions":[],"readyAsIs":true}\n```',
      '```cold-read\n{"understanding":"新理解","questions":[],"risks":[],"suggestions":[],"readyAsIs":false}\n```'
    ].join('\n')
    expect(parseColdReadBlock(twoColdRead)?.understanding).toBe('新理解')

    // Multi-plan turn: picks longest markdown; when only entries exist, merges all non-removed plans
    const multiMdTurn: ThreadTranscript['turns'][number] = {
      id: 't1',
      threadId: 'thr_1',
      seq: 1,
      role: 'assistant',
      status: 'completed',
      provider: 'antigravity',
      modelId: null,
      effort: null,
      userText: '',
      attachments: [],
      usage: null,
      createdAt: 100,
      completedAt: 110,
      durationMs: 10,
      items: [
        {
          id: 'p1',
          turnId: 't1',
          seq: 1,
          kind: 'plan',
          text: '# 短计划',
          meta: null,
          plan: { source: 'acp_plan', planId: 'acp-plan:a', markdown: '# 短计划' },
          status: 'completed',
          updatedAt: 105
        },
        {
          id: 'p2',
          turnId: 't1',
          seq: 2,
          kind: 'plan',
          text: '# 详细长计划\n- [ ] T1\n- [ ] T2',
          meta: null,
          plan: {
            source: 'acp_plan',
            planId: 'acp-plan:b',
            markdown: '# 详细长计划\n- [ ] T1\n- [ ] T2'
          },
          status: 'completed',
          updatedAt: 106
        }
      ]
    }
    expect(selectRawPlanMarkdownFromTurn(multiMdTurn)).toBe('# 详细长计划\n- [ ] T1\n- [ ] T2')

    const mergedEntriesTurn: ThreadTranscript['turns'][number] = {
      ...multiMdTurn,
      items: [
        {
          id: 'e1',
          turnId: 't1',
          seq: 1,
          kind: 'plan',
          text: '',
          meta: null,
          plan: {
            source: 'acp_plan',
            planId: 'acp-plan:a',
            entries: [{ text: '步骤 A', status: 'completed' }]
          },
          status: 'completed',
          updatedAt: 105
        },
        {
          id: 'e2',
          turnId: 't1',
          seq: 2,
          kind: 'plan',
          text: '',
          meta: null,
          plan: {
            source: 'acp_plan',
            planId: 'acp-plan:b',
            entries: [{ text: '步骤 B', status: 'pending' }]
          },
          status: 'completed',
          updatedAt: 106
        },
        {
          id: 'e3',
          turnId: 't1',
          seq: 3,
          kind: 'plan',
          text: '',
          meta: null,
          plan: {
            source: 'acp_plan',
            planId: 'acp-plan:removed',
            entries: [{ text: '已删除步骤', status: 'pending' }],
            removed: true
          },
          status: 'completed',
          updatedAt: 107
        }
      ]
    }
    const mergedMd = selectRawPlanMarkdownFromTurn(mergedEntriesTurn)
    expect(mergedMd).toContain('- [x] 步骤 A')
    expect(mergedMd).toContain('- [ ] 步骤 B')
    expect(mergedMd).not.toContain('已删除步骤')
  })

  it('completes tracked turn on turn.replySettled with conclusion, calls stopTurn, deduplicates later turn.completed, and ignores unmanaged threads (AC-31)', async () => {
    const dataDir = makeDir()
    const repoDir = makeDir()
    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    seedRoles(harness, store)

    const chat = harness.engine.createThread({
      projectId: 'proj_1',
      title: '主对话',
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
            text: '# 计划\n- [ ] 修改 `src/a.ts`',
            meta: null,
            plan: { source: 'claude_exit_plan', markdown: '# 计划\n- [ ] 修改 `src/a.ts`' },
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
        getHeadCommit: vi.fn().mockResolvedValue('base_rs'),
        getWorkingDiffStats: vi.fn().mockResolvedValue([])
      },
      importPlanFile: harness.importPlanFile,
      importPlanMarkdown: harness.importPlanMarkdown,
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    // Unmanaged main-chat thread emits turn.replySettled -> NEVER auto-stopped
    harness.emitEvent({
      type: 'turn.replySettled',
      threadId: chat.id,
      turnId: 'unmanaged_turn',
      text: '[done] main chat',
      backgroundTasks: [{ taskId: 'bg', taskType: 'local_bash', description: 'pnpm dev' }]
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(harness.stoppedThreads).not.toContain(chat.id)

    // Tracked Flow A cold-read thread emits turn.replySettled WITH valid cold-read block -> completes + stopTurn
    const run = await service.startGuidedDev({ projectId: 'proj_1', sourceThreadId: chat.id })
    const coldTurn = harness.sentTurns[0]!
    const coldReportText =
      '```cold-read\n{"understanding":"已读完计划","questions":[],"risks":[],"suggestions":[],"readyAsIs":true}\n```'
    harness.setTranscriptReply(coldTurn.threadId, coldReportText)
    harness.emitEvent({
      type: 'turn.replySettled',
      threadId: coldTurn.threadId,
      turnId: coldTurn.turnId,
      text: coldReportText,
      backgroundTasks: [{ taskId: 'bg_1', taskType: 'local_bash', description: 'dev server' }]
    })
    await new Promise((r) => setTimeout(r, 40))

    expect(harness.stoppedThreads).toContain(coldTurn.threadId)
    expect(service.getTeamRun(run.id)?.coldReadReport?.understanding).toBe('已读完计划')
    const turnsAfterSettled = harness.sentTurns.length
    expect(turnsAfterSettled).toBe(2) // cold-read + lead_freeze

    // Later turn.completed for the SAME turnId is a complete no-op (idempotent)
    harness.emitEvent({
      type: 'turn.completed',
      threadId: coldTurn.threadId,
      turnId: coldTurn.turnId,
      status: 'completed',
      durationMs: 100,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 30))
    expect(harness.sentTurns).toHaveLength(turnsAfterSettled)

    service.dispose()
  })

  it('waits when turn.replySettled lacks conclusion, ignores reactive background_report, and stops + re-prompts after guidedSettledIdleTimeoutSec', async () => {
    vi.useFakeTimers()
    const dataDir = makeDir()
    const repoDir = makeDir()
    const store = new TeamCollabStore(dataDir)
    store.upsertProjectSettings({ projectId: 'proj_1', guidedSettledIdleTimeoutSec: 60 })
    const harness = createMockEngine(repoDir)
    seedRoles(harness, store)

    const chat = harness.engine.createThread({
      projectId: 'proj_1',
      title: '超时测试',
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
            text: '# 计划\n- [ ] T1',
            meta: null,
            plan: { source: 'claude_exit_plan', markdown: '# 计划\n- [ ] T1' },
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
        getHeadCommit: vi.fn().mockResolvedValue('base_to'),
        getWorkingDiffStats: vi.fn().mockResolvedValue([])
      },
      importPlanFile: harness.importPlanFile,
      importPlanMarkdown: harness.importPlanMarkdown,
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    await service.startGuidedDev({ projectId: 'proj_1', sourceThreadId: chat.id })
    const coldTurn = harness.sentTurns[0]!
    harness.setTranscriptReply(coldTurn.threadId, '服务已经启动，正在排查日志…')

    // Settled WITHOUT cold-read block -> should wait, NOT stop immediately
    harness.emitEvent({
      type: 'turn.replySettled',
      threadId: coldTurn.threadId,
      turnId: coldTurn.turnId,
      text: '服务已经启动，正在排查日志…',
      backgroundTasks: [{ taskId: 'bg_1', taskType: 'local_bash', description: 'pnpm dev' }]
    })
    expect(harness.stoppedThreads).not.toContain(coldTurn.threadId)

    // Reactive background_report must NOT cancel the idle timer or advance workflow
    harness.emitEvent({
      type: 'item.updated',
      threadId: coldTurn.threadId,
      turnId: coldTurn.turnId,
      item: {
        id: 'bg_rep_1',
        turnId: coldTurn.turnId,
        seq: 99,
        kind: 'background_report',
        status: 'completed',
        text: '后台日志心跳',
        meta: { reactive: true },
        updatedAt: Date.now()
      }
    })

    // Advance past guidedSettledIdleTimeoutSec (60s) -> stopTurn + repair follow-up turn
    await vi.advanceTimersByTimeAsync(60_500)
    expect(harness.stoppedThreads).toContain(coldTurn.threadId)
    expect(harness.sentTurns).toHaveLength(2)
    expect(harness.sentTurns[1]?.threadId).toBe(coldTurn.threadId)
    expect(harness.sentTurns[1]?.text).toContain('cold-read')

    service.dispose()
  })

  it('handles ClaudeForkUnrecoverableError thrown directly by sendTurn via T6.7 fallback (AC-32)', async () => {
    const dataDir = makeDir()
    const repoDir = makeDir()
    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    seedRoles(harness, store)

    const chat = harness.engine.createThread({
      projectId: 'proj_1',
      title: 'Fork 错误类型兜底',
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
            text: '# 计划\n- [ ] T1',
            meta: null,
            plan: { source: 'claude_exit_plan', markdown: '# 计划\n- [ ] T1' },
            status: 'completed',
            updatedAt: 110
          }
        ]
      }
    ])

    const origSendTurn = harness.engine.sendTurn
    let threwOnce = false
    harness.engine.sendTurn = async (input) => {
      if (!threwOnce && harness.forkedThreads.some((f) => f.threadId === input.threadId)) {
        threwOnce = true
        throw new ClaudeForkUnrecoverableError('fork dead')
      }
      return origSendTurn(input)
    }

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: vi.fn().mockResolvedValue('base_err'),
        getWorkingDiffStats: vi.fn().mockResolvedValue([])
      },
      importPlanFile: harness.importPlanFile,
      importPlanMarkdown: harness.importPlanMarkdown,
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const run = await service.startGuidedDev({ projectId: 'proj_1', sourceThreadId: chat.id })
    const coldTurn = harness.sentTurns[0]!
    harness.setTranscriptReply(
      coldTurn.threadId,
      '```cold-read\n{"understanding":"ok","questions":[],"risks":[],"suggestions":[],"readyAsIs":true}\n```'
    )
    harness.emitEvent({
      type: 'turn.completed',
      threadId: coldTurn.threadId,
      turnId: coldTurn.turnId,
      status: 'completed',
      durationMs: 10,
      usage: null
    })
    await new Promise((r) => setTimeout(r, 40))

    expect(threwOnce).toBe(true)
    expect(harness.sentTurns).toHaveLength(2)
    expect(harness.sentTurns[1]?.threadId).not.toBe(harness.forkedThreads[0]?.threadId)
    expect(
      service
        .getTeamRun(run.id)
        ?.boardMessages.some((m) => m.content.includes('原对话分支不可用，已改为交接包'))
    ).toBe(true)

    service.dispose()
  })
})
