import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ThreadTranscript } from '@aidevlib/agent-chat-engine'
import { resolveGuidedFlow } from '../services/guided-plan-helper'
import { TeamCollabStore } from '../services/team-collab-store'
import { TeamOrchestratorService } from '../services/team-orchestrator-service'
import { createMockEngine } from './helpers/team-orchestrator-harness'

type Turn = ThreadTranscript['turns'][number]

function userTurn(id: string, seq: number, text: string): Turn {
  return {
    id,
    threadId: 'thr_1',
    seq,
    role: 'user',
    status: 'completed',
    provider: 'claude',
    modelId: 'opus',
    effort: 'high',
    userText: text,
    attachments: [],
    usage: null,
    createdAt: seq * 100,
    completedAt: seq * 100,
    durationMs: 0,
    items: []
  }
}

function assistantTurn(
  id: string,
  seq: number,
  text: string,
  planItem?: { source: 'claude_exit_plan' | 'codex_plan_item' | 'acp_plan'; markdown?: string }
): Turn {
  const items: Turn['items'] = []
  if (text) {
    items.push({
      id: `item_${id}_text`,
      turnId: id,
      seq: 1,
      kind: 'text',
      text,
      status: 'completed',
      meta: null,
      updatedAt: seq * 100 + 10
    })
  }
  if (planItem) {
    items.push({
      id: `item_${id}_plan`,
      turnId: id,
      seq: 2,
      kind: 'plan',
      text: planItem.markdown ?? '',
      meta: planItem as unknown as Record<string, unknown>,
      plan: planItem,
      status: 'completed',
      updatedAt: seq * 100 + 20
    })
  }
  return {
    id,
    threadId: 'thr_1',
    seq,
    role: 'assistant',
    status: 'completed',
    provider: 'claude',
    modelId: 'opus',
    effort: 'high',
    userText: '',
    attachments: [],
    usage: null,
    createdAt: seq * 100,
    completedAt: seq * 100 + 20,
    durationMs: 20,
    items
  }
}

function dividerTurn(id: string, seq: number): Turn {
  return {
    id,
    threadId: 'thr_1',
    seq,
    role: 'system',
    status: 'completed',
    provider: null,
    modelId: null,
    effort: null,
    userText: '',
    attachments: [],
    usage: null,
    createdAt: seq * 100,
    completedAt: seq * 100,
    durationMs: null,
    items: []
  }
}

const PLAN_MARKDOWN = [
  '# 订单导出实施计划',
  '',
  '## 实施步骤',
  '- [ ] 在 `src/main/export.ts` 新增流式导出',
  '- [ ] 在 `src/renderer/ExportBtn.tsx` 增加按钮'
].join('\n')

describe('resolveGuidedFlow & /dev unified entry (T4, AC-12, AC-13)', () => {
  const tempDirs: string[] = []
  const makeDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'wb-flow-resolver-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('case 1: latest assistant reply is a plan (native plan item or structured markdown) -> Flow A', () => {
    const nativeTurns = [
      userTurn('u1', 1, '请出计划'),
      assistantTurn('a1', 2, '我已整理好计划。', {
        source: 'claude_exit_plan',
        markdown: PLAN_MARKDOWN
      })
    ]
    const res1 = resolveGuidedFlow(nativeTurns)
    expect(res1.flow).toBe('from_plan')
    expect(res1.planTurnId).toBe('a1')

    const textPlanTurns = [userTurn('u1', 1, '请给个实施方案'), assistantTurn('a1', 2, PLAN_MARKDOWN)]
    const res2 = resolveGuidedFlow(textPlanTurns)
    expect(res2.flow).toBe('from_plan')
    expect(res2.planTurnId).toBe('a1')
  })

  it('case 2: plan followed only by short user confirmation -> Flow A', () => {
    const turns = [
      userTurn('u1', 1, '/plan 给订单页加导出功能'),
      assistantTurn('a1', 2, '1. 服务端导出\n2. 前端按钮'),
      userTurn('u2', 3, '好的，开始吧')
    ]
    const res = resolveGuidedFlow(turns)
    expect(res.flow).toBe('from_plan')
    expect(res.planTurnId).toBe('a1')
    expect(res.reason).toContain('确认')
  })

  it('case 3: plan followed by new requirement modification -> Flow B', () => {
    const turns = [
      userTurn('u1', 1, '给订单页加导出'),
      assistantTurn('a1', 2, PLAN_MARKDOWN),
      userTurn('u2', 3, '等等，还要支持异步队列和邮件通知')
    ]
    const res = resolveGuidedFlow(turns)
    expect(res.flow).toBe('from_req')
    expect(res.planTurnId).toBeUndefined()
  })

  it('case 4: no plan after latest context-clear divider -> Flow B', () => {
    const turns = [
      userTurn('u1', 1, '旧话题'),
      assistantTurn('a1', 2, PLAN_MARKDOWN),
      dividerTurn('sys1', 3),
      userTurn('u2', 4, '新需求：优化设置页加载速度'),
      assistantTurn('a2', 5, '明白了，可以做懒加载。')
    ]
    const res = resolveGuidedFlow(turns)
    expect(res.flow).toBe('from_req')
  })

  it('case 5: explicit --from-plan / --from-req forced flags always win', () => {
    const planTurns = [userTurn('u1', 1, '出计划'), assistantTurn('a1', 2, PLAN_MARKDOWN)]
    expect(resolveGuidedFlow(planTurns, { forced: 'from_req' }).flow).toBe('from_req')

    const reqTurns = [
      userTurn('u1', 1, '只聊了想法'),
      assistantTurn('a1', 2, '听起来不错。')
    ]
    const forcedA = resolveGuidedFlow(reqTurns, { forced: 'from_plan', sourceTurnId: 'a1' })
    expect(forcedA.flow).toBe('from_plan')
    expect(forcedA.planTurnId).toBe('a1')
  })

  it('startGuidedDev routes Flow A with native plan archived, default guidedExecutionMode=auto, testPolicyRequest saved, and reason in first board message (AC-13)', async () => {
    const dataDir = makeDir()
    const repoDir = makeDir()
    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)

    const chat = harness.engine.createThread({
      projectId: 'proj_1',
      title: '订单导出',
      provider: 'claude',
      modelId: 'opus'
    })
    harness.setThreadTurns(chat.id, [
      userTurn('u1', 1, '需要支持订单导出 CSV'),
      assistantTurn('a1', 2, '我已整理好计划：', {
        source: 'claude_exit_plan',
        markdown: PLAN_MARKDOWN
      }),
      userTurn('u2', 3, '可以')
    ])

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: vi.fn().mockResolvedValue('base_t4'),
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
      testPolicy: 'smoke_only'
    })

    expect(run.guidedFlow).toBe('from_plan')
    expect(run.executionMode).toBe('auto')
    expect(run.guidedTestPolicyRequest).toBe('smoke_only')
    expect(run.boardMessages[0]?.content).toContain('判断依据')
    expect(run.guidedBundle?.nativePath).toBeTruthy()
    expect(existsSync(join(repoDir, run.guidedBundle!.nativePath!))).toBe(true)
    expect(readFileSync(join(repoDir, run.guidedBundle!.nativePath!), 'utf8')).toContain(
      '订单导出实施计划'
    )
    // Pre-freeze: requirement card + draft plan + SpecPackage(plan), zero task cards
    expect(harness.workItems.size).toBe(1)
    expect(harness.specPackages.get(run.specPackageId!)?.stage).toBe('plan')

    service.dispose()
  })
})
