import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentChatEngine } from '../../engine.js'
import type { EngineStreamEvent } from '../../types.js'
import type { AdapterRunTurnRequest, StructuredAgentAdapter } from '../adapter-contract.js'
import {
  advancesPastRunningExecute,
  getAcpDialectTraits,
  isAntigravityTaskKillCall,
  isAntigravityTaskKillTermination
} from '../acp/acp-dialect-traits.js'
import {
  ACP_STEP_BOUNDARY_SETTLE_MS,
  AcpStepBoundaryTracker
} from '../acp/acp-step-boundary.js'
import { ProviderRegistry } from '../provider-registry.js'

describe('ACP dialect traits, background tasks, step boundary & reactive wakeups (T12.4, AC-30)', () => {
  const tempDirs: string[] = []
  const makeDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'wb-acp-boundary-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('enables all four dialect traits ONLY for antigravity and keeps other ACP CLIs untouched', () => {
    expect(getAcpDialectTraits('antigravity')).toEqual({
      usageEndsModelStep: true,
      inTurnBackgroundExecute: true,
      reactiveWakeups: true,
      structuredPlanTasks: true
    })
    for (const provider of ['cursor', 'kimi', 'opencode', 'claude', 'codex'] as const) {
      expect(getAcpDialectTraits(provider)).toEqual({
        usageEndsModelStep: false,
        inTurnBackgroundExecute: false,
        reactiveWakeups: false,
        structuredPlanTasks: false
      })
    }
  })

  it('advances step boundary state machine, cancels on tool_call within 150ms, and settles after 150ms + setImmediate', () => {
    vi.useFakeTimers()
    const tracker = new AcpStepBoundaryTracker(true)
    const onSettled = vi.fn()

    expect(tracker.phase).toBe('idle')
    tracker.advance({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '正在回复' } })
    expect(tracker.phase).toBe('replying')

    tracker.advance({ sessionUpdate: 'usage_update' })
    expect(tracker.phase).toBe('reply-ended')

    // Arm settle timer; then a tool_call arrives at 100ms -> cancels settle and returns to idle
    tracker.sync({ hasBackgroundWork: true, hasPendingSteer: false, onSettled })
    vi.advanceTimersByTime(100)
    expect(onSettled).not.toHaveBeenCalled()
    tracker.advance({ sessionUpdate: 'tool_call', toolCallId: 'tc_2' })
    expect(tracker.phase).toBe('idle')
    vi.advanceTimersByTime(200)
    vi.runAllTimers()
    expect(onSettled).not.toHaveBeenCalled()

    // Second reply finishes with usage_update -> 150ms + setImmediate -> fires onSettled once
    tracker.advance({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '[done] ok' } })
    tracker.advance({ sessionUpdate: 'usage_update' })
    expect(tracker.phase).toBe('reply-ended')
    tracker.sync({ hasBackgroundWork: true, hasPendingSteer: false, onSettled })

    vi.advanceTimersByTime(ACP_STEP_BOUNDARY_SETTLE_MS)
    // Confirming setImmediate runs after 150ms
    vi.runAllTimers()
    expect(onSettled).toHaveBeenCalledTimes(1)

    // user_message_chunk transitions to wakeup-after-reply
    tracker.advance({ sessionUpdate: 'user_message_chunk' })
    expect(tracker.phase).toBe('wakeup-after-reply')
    expect(tracker.advance({ sessionUpdate: 'tool_call' })).toBe(1)
    expect(tracker.phase).toBe('idle')

    // Disabled tracker (non-agy ACP) never advances or settles
    const disabled = new AcpStepBoundaryTracker(false)
    const disabledSettled = vi.fn()
    disabled.advance({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } })
    disabled.advance({ sessionUpdate: 'usage_update' })
    disabled.sync({ hasBackgroundWork: true, hasPendingSteer: false, onSettled: disabledSettled })
    vi.runAllTimers()
    expect(disabled.phase).toBe('idle')
    expect(disabledSettled).not.toHaveBeenCalled()
  })

  it('detects advancesPastRunningExecute and Antigravity manage_task kill terminations', () => {
    const agyTraits = getAcpDialectTraits('antigravity')
    expect(
      advancesPastRunningExecute(
        { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '服务已启动' } },
        agyTraits
      )
    ).toBe(true)
    expect(advancesPastRunningExecute({ sessionUpdate: 'plan_update' }, agyTraits)).toBe(true)
    expect(advancesPastRunningExecute({ sessionUpdate: 'plan_update' }, getAcpDialectTraits('cursor'))).toBe(false)
    expect(advancesPastRunningExecute({ sessionUpdate: 'usage_update' }, agyTraits)).toBe(false)

    expect(isAntigravityTaskKillCall('manage_task', { Action: 'kill' }, 'completed')).toBe(true)
    expect(isAntigravityTaskKillCall('manage_task', { Action: 'status' }, 'completed')).toBe(false)
    expect(
      isAntigravityTaskKillTermination('failed', -1, 'Command was terminated by signal or canceled.')
    ).toBe(true)
    expect(isAntigravityTaskKillTermination('failed', 1, 'Process exited with code 1')).toBe(false)
  })

  it('emits turn.replySettled, drains queued next-turn follow-up via steerTurn, and records reactive wakeups as background_report', async () => {
    const dir = makeDir()
    const dbPath = join(dir, 'settled.db')
    let finishTurn!: () => void
    let capturedCallbacks: AdapterRunTurnRequest['callbacks'] | null = null
    let reactiveHandler:
      | ((threadId: string, update: { text: string; title?: string; source?: string }) => void)
      | null = null
    const steerMock = vi.fn().mockResolvedValue('accepted' as const)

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
      steerTurn: steerMock,
      setReactiveUpdateHandler: (h) => {
        reactiveHandler = h
      },
      runTurn: async (req) => {
        capturedCallbacks = req.callbacks
        req.callbacks.onSteerReady?.()
        req.callbacks.onTextDelta('开发服务已在后台运行，回答完毕。')
        await new Promise<void>((resolve) => {
          finishTurn = resolve
          req.signal.addEventListener('abort', () => resolve(), { once: true })
        })
        return { nativeSessionId: null, usage: null, stopped: req.signal.aborted }
      },
      disposeAll: async () => {}
    }

    vi.spyOn(ProviderRegistry.prototype, 'get').mockReturnValue(mockAdapter)
    const engine = new AgentChatEngine({ dbPath })
    const settledEvents: Array<Extract<EngineStreamEvent, { type: 'turn.replySettled' }>> = []
    engine.onEvent((ev) => {
      if (ev.type === 'turn.replySettled') settledEvents.push(ev)
    })

    const thread = engine.createThread({ provider: 'antigravity' })
    engine.submitMessage({
      threadId: thread.id,
      text: '启动服务并回答问题',
      delivery: 'next',
      clientMessageId: 'msg_1'
    })
    await new Promise((r) => setTimeout(r, 20))

    // Queue a 'next' follow-up while the turn is still open due to background server
    engine.submitMessage({
      threadId: thread.id,
      text: '第二条排队追问',
      delivery: 'next',
      clientMessageId: 'msg_2'
    })
    expect(steerMock).not.toHaveBeenCalled()

    // Model step settles while background task is running -> emits turn.replySettled AND drains queued follow-up!
    capturedCallbacks!.onModelStepSettled?.({
      backgroundTasks: [{ taskId: 'bg_1', taskType: 'local_bash', description: 'pnpm dev' }]
    })
    await new Promise((r) => setTimeout(r, 20))

    expect(settledEvents).toHaveLength(1)
    expect(settledEvents[0]?.text).toContain('开发服务已在后台运行')
    expect(settledEvents[0]?.backgroundTasks).toHaveLength(1)
    expect(steerMock).toHaveBeenCalledTimes(1)
    expect(steerMock.mock.calls[0]?.[0]?.text).toBe('第二条排队追问')

    // End turn, then fire an out-of-turn reactive background report
    finishTurn()
    await new Promise((r) => setTimeout(r, 25))
    expect(reactiveHandler).toBeTruthy()
    reactiveHandler!(thread.id, { text: '后台服务日志：已退出', title: 'pnpm dev' })

    const transcript = engine.getThreadTranscript(thread.id)!
    const lastAssist = [...transcript.turns].reverse().find((t) => t.role === 'assistant')!
    expect(lastAssist.status).toBe('completed')
    const bgReports = lastAssist.items.filter((i) => i.kind === 'background_report')
    expect(bgReports).toHaveLength(1)
    expect(bgReports[0]?.text).toBe('后台服务日志：已退出')

    await engine.dispose()
  })
})
