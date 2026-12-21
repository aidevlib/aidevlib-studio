import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentChatEngine } from '../../engine.js'
import type { EngineStreamEvent, PlanItemPayload } from '../../types.js'
import type { AdapterRunTurnRequest, StructuredAgentAdapter } from '../adapter-contract.js'
import { ClaudeSdkAdapter } from '../claude/claude-sdk-adapter.js'
import { isForeignCodexThreadNotification } from '../codex/codex-app-server-adapter.js'
import {
  mapAcpSessionUpdateToPlan,
  mapClaudeToolUseToPlan,
  mapCodexNotificationToPlan
} from '../plan-capture.js'
import { ProviderRegistry } from '../provider-registry.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const fixturesDir = join(__dirname, 'fixtures', 'plan-events')

function loadFixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(fixturesDir, name), 'utf8')) as T
}

describe('native plan capture (T2)', () => {
  const tempDirs: string[] = []
  const makeDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'wb-plan-capture-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    vi.restoreAllMocks()
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('maps Claude ExitPlanMode and TodoWrite fixtures and ignores unknown tools (AC-03)', () => {
    const fixture = loadFixture<{
      exitPlanInline: { toolName: string; input: Record<string, unknown> }
      exitPlanFileOnly: { toolName: string; input: Record<string, unknown> }
      todoWrite: { toolName: string; input: Record<string, unknown> }
      unknownTool: { toolName: string; input: Record<string, unknown> }
    }>('claude.json')

    const inlinePlan = mapClaudeToolUseToPlan(
      fixture.exitPlanInline.toolName,
      fixture.exitPlanInline.input
    )
    expect(inlinePlan).toEqual({
      source: 'claude_exit_plan',
      markdown: fixture.exitPlanInline.input.plan,
      filePath: fixture.exitPlanInline.input.filePath
    })

    const fileOnlyPlan = mapClaudeToolUseToPlan(
      fixture.exitPlanFileOnly.toolName,
      fixture.exitPlanFileOnly.input
    )
    expect(fileOnlyPlan).toEqual({
      source: 'claude_exit_plan',
      filePath: '.coding/plans/claude-draft.md'
    })

    const todos = mapClaudeToolUseToPlan(fixture.todoWrite.toolName, fixture.todoWrite.input)
    expect(todos).toEqual({
      source: 'claude_todo',
      entries: [
        { text: '阅读现有适配器代码', status: 'completed' },
        { text: '实现原生计划捕获', status: 'in_progress' },
        { text: '补充单元测试', status: 'pending' }
      ]
    })

    expect(
      mapClaudeToolUseToPlan(fixture.unknownTool.toolName, fixture.unknownTool.input)
    ).toBeNull()
    expect(mapClaudeToolUseToPlan('ExitPlanMode', {})).toBeNull()
  })

  it('maps Codex plan notifications and plan items, normalizing status and ignoring foreign threads (AC-04)', () => {
    const fixture = loadFixture<{
      planUpdated: { method: string; params: Record<string, unknown> }
      planItemCompleted: { method: string; params: Record<string, unknown> }
      foreignThreadPlanUpdated: { method: string; params: Record<string, unknown> }
      malformed: { method: string; params: Record<string, unknown> }
    }>('codex.json')

    const updated = mapCodexNotificationToPlan(
      fixture.planUpdated.method,
      fixture.planUpdated.params
    )
    expect(updated).toEqual({
      source: 'codex_plan',
      explanation: '按模块拆分为三步实施',
      entries: [
        { text: '扩展 adapter-contract 类型', status: 'completed' },
        { text: '接入 plan-capture 映射', status: 'in_progress' },
        { text: '运行回归测试', status: 'pending' }
      ]
    })

    const itemPlan = mapCodexNotificationToPlan(
      fixture.planItemCompleted.method,
      fixture.planItemCompleted.params
    )
    expect(itemPlan).toEqual({
      source: 'codex_plan_item',
      planId: 'item-plan-1',
      markdown: '# Codex 实施计划\n\n- [ ] 修改 `src/a.ts`\n- [ ] 修改 `src/b.ts`'
    })

    expect(
      isForeignCodexThreadNotification(fixture.foreignThreadPlanUpdated.params, 'codex-thread-1')
    ).toBe(true)
    expect(isForeignCodexThreadNotification(fixture.planUpdated.params, 'codex-thread-1')).toBe(
      false
    )

    expect(mapCodexNotificationToPlan(fixture.malformed.method, fixture.malformed.params)).toBeNull()
    expect(mapCodexNotificationToPlan('item/completed', { item: { type: 'agentMessage' } })).toBeNull()
  })

  it('maps ACP plan sessionUpdate fixtures including Antigravity plan_update / plan_removed (AC-05, AC-28)', () => {
    const fixture = loadFixture<{
      planUpdate: Record<string, unknown>
      unknownUpdate: Record<string, unknown>
      emptyEntries: Record<string, unknown>
    }>('acp.json')

    expect(mapAcpSessionUpdateToPlan(fixture.planUpdate)).toEqual({
      source: 'acp_plan',
      planId: 'acp-plan-default',
      entries: [
        { text: '排查现有 ACP 事件分发', status: 'completed' },
        { text: '处理 sessionUpdate=plan', status: 'in_progress' },
        { text: '验证渲染卡片', status: 'pending' }
      ]
    })
    expect(mapAcpSessionUpdateToPlan(fixture.unknownUpdate)).toBeNull()
    // T12.1 (Contract §12.2 rule 1): empty standard `plan` clears `acp-plan-default`
    expect(mapAcpSessionUpdateToPlan(fixture.emptyEntries)).toEqual({
      source: 'acp_plan',
      planId: 'acp-plan-default',
      removed: true
    })
    expect(mapAcpSessionUpdateToPlan(null)).toBeNull()

    const agy = loadFixture<{
      markdownPlan: Record<string, unknown>
      filePlan: Record<string, unknown>
      nonFileSchemePlan: Record<string, unknown>
      itemsPlan: Record<string, unknown>
      planRemoved: Record<string, unknown>
      standardEmptyClear: Record<string, unknown>
    }>('acp-antigravity-plan-update.json')

    expect(mapAcpSessionUpdateToPlan(agy.markdownPlan)).toEqual({
      source: 'acp_plan',
      planId: 'acp-plan:impl-plan',
      markdown: '# Antigravity 实施计划\n\n- [ ] T1 调整适配器\n- [ ] T2 补充测试'
    })
    expect(mapAcpSessionUpdateToPlan(agy.filePlan)).toEqual({
      source: 'acp_plan',
      planId: 'acp-plan:file-plan',
      filePath: '/tmp/agy-plan.md'
    })
    expect(mapAcpSessionUpdateToPlan(agy.nonFileSchemePlan)).toBeNull()
    expect(mapAcpSessionUpdateToPlan(agy.itemsPlan)).toEqual({
      source: 'acp_plan',
      planId: 'acp-plan:checklist-1',
      entries: [
        { text: '步骤 1：核对协议', status: 'completed' },
        { text: '步骤 2：实现映射', status: 'in_progress' },
        { text: '步骤 3：跳过项', status: 'skipped' },
        { text: '步骤 4：失败项', status: 'failed' }
      ]
    })
    expect(mapAcpSessionUpdateToPlan(agy.planRemoved)).toEqual({
      source: 'acp_plan',
      planId: 'acp-plan:checklist-1',
      removed: true
    })
    expect(mapAcpSessionUpdateToPlan(agy.standardEmptyClear)).toEqual({
      source: 'acp_plan',
      planId: 'acp-plan-default',
      removed: true
    })
  })

  it('dedupes plans by source+planId and removes targeted plan on removed=true (T12.2, AC-28)', async () => {
    const dir = makeDir()
    const mockAdapter: StructuredAgentAdapter = {
      providerId: 'antigravity',
      probe: async () => ({
        id: 'antigravity',
        name: 'Antigravity',
        command: 'agy',
        installed: true,
        executablePath: '/mock',
        version: '2.0.0',
        installHint: '',
        supportsImages: true,
        probedAt: 0
      }),
      listModels: async () => [],
      runTurn: async (req) => {
        req.callbacks.onPlanUpdate?.({
          source: 'acp_plan',
          planId: 'acp-plan:first',
          markdown: '# 第一份计划'
        })
        req.callbacks.onPlanUpdate?.({
          source: 'acp_plan',
          planId: 'acp-plan:second',
          markdown: '# 第二份更长的完整实施计划\n- [ ] T1'
        })
        req.callbacks.onPlanUpdate?.({
          source: 'acp_plan',
          planId: 'acp-plan:temp',
          entries: [{ text: '临时项', status: 'pending' }]
        })
        req.callbacks.onPlanUpdate?.({
          source: 'acp_plan',
          planId: 'acp-plan:temp',
          removed: true
        })
        return { nativeSessionId: null, usage: null, stopped: false }
      },
      disposeAll: async () => {}
    }

    const dbPath = join(dir, 'multi-plan.db')
    vi.spyOn(ProviderRegistry.prototype, 'get').mockReturnValue(mockAdapter)
    const engine = new AgentChatEngine({ dbPath })
    const deletedEvents: EngineStreamEvent[] = []
    engine.onEvent((ev) => {
      if (ev.type === 'item.deleted') deletedEvents.push(ev)
    })

    const thread = engine.createThread({ provider: 'antigravity' })
    const { assistantTurnId } = await engine.sendTurn({ threadId: thread.id, text: '规划' })
    await new Promise((r) => setTimeout(r, 40))

    const turn = engine
      .getThreadTranscript(thread.id)!
      .turns.find((t) => t.id === assistantTurnId)!
    const plans = turn.items.filter((i) => i.kind === 'plan')
    expect(plans).toHaveLength(2)
    expect(plans.map((p) => p.plan?.planId).sort()).toEqual(['acp-plan:first', 'acp-plan:second'])
    expect(deletedEvents).toHaveLength(1)

    await engine.dispose()
  })

  it('captures Claude ExitPlanMode once and denies execution on every call in read-only mode (AC-03, D5)', async () => {
    const nativeSessionId = randomUUID()
    const options: Array<Record<string, unknown>> = []
    const out = new PassThrough({ objectMode: true })
    const emit = (frame: Record<string, unknown>): void => {
      out.write({ session_id: nativeSessionId, parent_tool_use_id: null, ...frame })
    }
    const adapter = new ClaudeSdkAdapter({
      probeFn: async () => ({
        id: 'claude',
        name: 'Claude',
        command: 'claude',
        installed: true,
        executablePath: '/mock',
        version: null,
        supportsImages: true,
        probedAt: 0,
        installHint: ''
      }),
      queryFn: (args) => {
        options.push(args.options)
        void (async () => {
          for await (const _msg of args.prompt) {
            emit({ type: 'system', subtype: 'init', claude_code_version: '2.1.339' })
          }
        })()
        return Object.assign(out, { close: () => out.end() })
      }
    })

    const capturedPlans: PlanItemPayload[] = []
    const controller = new AbortController()
    const ready = Promise.withResolvers<void>()
    const request: AdapterRunTurnRequest = {
      threadId: 'thr_claude_plan',
      text: '请出计划',
      attachments: [],
      nativeSessionId: null,
      cwd: '/project',
      effort: 'high',
      modelId: 'sonnet',
      executionMode: 'plan',
      permissionMode: 'read_only',
      signal: controller.signal,
      callbacks: {
        onTextDelta: () => {},
        onThinkingDelta: () => {},
        onToolCall: () => {},
        onApprovalRequest: (_, reply) => reply('deny'),
        onQuestionRequest: (_, reply) => reply(null),
        onSteerReady: () => ready.resolve(),
        onPlanUpdate: (update) => capturedPlans.push(update)
      }
    }

    const turnPromise = adapter.runTurn(request)
    await ready.promise
    await setImmediate()

    const canUseTool = options[0]?.canUseTool as (
      name: string,
      input: Record<string, unknown>
    ) => Promise<{ behavior: string; message?: string }>

    const first = await canUseTool('ExitPlanMode', { plan: '# 第一版计划\n- [ ] T1' })
    expect(first.behavior).toBe('deny')
    expect(capturedPlans).toHaveLength(1)
    expect(capturedPlans[0]).toEqual({
      source: 'claude_exit_plan',
      markdown: '# 第一版计划\n- [ ] T1'
    })

    // Second ExitPlanMode call in the same turn must also deny and NOT emit a duplicate plan update
    const second = await canUseTool('ExitPlanMode', { plan: '# 重复调用' })
    expect(second.behavior).toBe('deny')
    expect(capturedPlans).toHaveLength(1)

    emit({ type: 'result', subtype: 'success', is_error: false })
    await turnPromise
    await adapter.disposeAll()
  })

  it('upserts same-source plan items in place, reads <=200KB filePath on engine side, and persists across reload (AC-06)', async () => {
    const dir = makeDir()
    const planFile = join(dir, 'native-plan.md')
    writeFileSync(planFile, '# 来自文件的计划\n\n- [ ] 步骤一', 'utf8')

    const mockAdapter: StructuredAgentAdapter = {
      providerId: 'claude',
      probe: async () => ({
        id: 'claude',
        name: 'Claude',
        command: 'claude',
        installed: true,
        executablePath: '/mock',
        version: '1.0.0',
        installHint: '',
        supportsImages: true,
        probedAt: 0
      }),
      listModels: async () => [],
      runTurn: async (req) => {
        req.callbacks.onPlanUpdate?.({
          source: 'claude_todo',
          entries: [{ text: '步骤 1', status: 'pending' }]
        })
        req.callbacks.onPlanUpdate?.({
          source: 'claude_todo',
          entries: [{ text: '步骤 1', status: 'completed' }]
        })
        req.callbacks.onPlanUpdate?.({
          source: 'claude_exit_plan',
          filePath: planFile
        })
        req.callbacks.onTextDelta('已完成规划。')
        return { nativeSessionId: null, usage: null, stopped: false }
      },
      disposeAll: async () => {}
    }

    const dbPath = join(dir, 'workbench.db')
    vi.spyOn(ProviderRegistry.prototype, 'get').mockReturnValue(mockAdapter)
    const engine = new AgentChatEngine({ dbPath })
    const events: EngineStreamEvent[] = []
    engine.onEvent((ev) => events.push(ev))

    const project = engine.addProject(dir, 'Demo')
    const thread = engine.createThread({ projectId: project.id, provider: 'claude' })

    const { assistantTurnId } = await engine.sendTurn({
      threadId: thread.id,
      text: '出个计划'
    })

    // Wait for turn completion
    await new Promise((resolve) => setTimeout(resolve, 40))

    const transcript = engine.getThreadTranscript(thread.id)!
    const assistantTurn = transcript.turns.find((t) => t.id === assistantTurnId)!
    const planItems = assistantTurn.items.filter((i) => i.kind === 'plan')

    // Same source ('claude_todo') kept only 1 item (latest state); different source ('claude_exit_plan') is separate
    expect(planItems).toHaveLength(2)
    const todoItem = planItems.find((i) => i.plan?.source === 'claude_todo')!
    expect(todoItem.plan?.entries).toEqual([{ text: '步骤 1', status: 'completed' }])

    const exitPlanItem = planItems.find((i) => i.plan?.source === 'claude_exit_plan')!
    expect(exitPlanItem.plan?.markdown).toBe('# 来自文件的计划\n\n- [ ] 步骤一')

    // Emitted item.updated events carry the same id for repeated same-source updates
    const todoUpdateEvents = events.filter(
      (ev) => ev.type === 'item.updated' && ev.item.kind === 'plan' && ev.item.plan?.source === 'claude_todo'
    )
    expect(todoUpdateEvents).toHaveLength(2)
    expect((todoUpdateEvents[0] as Extract<EngineStreamEvent, { type: 'item.updated' }>).item.id).toBe(
      (todoUpdateEvents[1] as Extract<EngineStreamEvent, { type: 'item.updated' }>).item.id
    )

    await engine.dispose()

    // Reload from SQLite and verify plan items persisted cleanly
    const reloaded = new AgentChatEngine({ dbPath })
    const reloadedTurn = reloaded
      .getThreadTranscript(thread.id)!
      .turns.find((t) => t.id === assistantTurnId)!
    const reloadedPlans = reloadedTurn.items.filter((i) => i.kind === 'plan')
    expect(reloadedPlans).toHaveLength(2)
    expect(reloadedPlans.find((i) => i.plan?.source === 'claude_exit_plan')?.plan?.markdown).toBe(
      '# 来自文件的计划\n\n- [ ] 步骤一'
    )
    await reloaded.dispose()
  })
})
