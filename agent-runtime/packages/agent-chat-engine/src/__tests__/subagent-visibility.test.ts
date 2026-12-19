import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentChatEngine } from '../engine.js'
import type { AdapterRunTurnRequest, StructuredAgentAdapter } from '../adapters/adapter-contract.js'
import {
  ClaudeSdkAdapter,
  ClaudeTaskFrameTracker,
  stripClaudeSubagentHandBack
} from '../adapters/claude/claude-sdk-adapter.js'
import { isForeignCodexThreadNotification } from '../adapters/codex/codex-app-server-adapter.js'
import {
  mergeSubagentPatch,
  settleSubagentAtRunEnd,
  settleSubagentOnSpawnResult
} from '../subagent-state.js'
import type { EngineStreamEvent, ToolCallMeta, TurnItemRecord } from '../types.js'

const sdkMessages: { current: unknown[]; stopTask: ReturnType<typeof vi.fn> } = {
  current: [],
  stopTask: vi.fn(async () => {})
}

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: () => {
    const messages = sdkMessages.current
    return {
      stopTask: sdkMessages.stopTask,
      async *[Symbol.asyncIterator]() {
        for (const message of messages) yield message
      }
    }
  }
}))

const tempDirs: string[] = []

function makeTempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ace-subagent-test-'))
  tempDirs.push(dir)
  return join(dir, 'workbench.db')
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
  vi.restoreAllMocks()
  sdkMessages.current = []
  sdkMessages.stopTask.mockClear()
})

function task(subtype: string, fields: Record<string, unknown>): Record<string, unknown> {
  return { type: 'system', subtype, uuid: 'u', session_id: 's', ...fields }
}

describe('ClaudeTaskFrameTracker', () => {
  it('links task frames to the spawning tool call and remembers it for task_updated', () => {
    const tracker = new ClaudeTaskFrameTracker()
    expect(
      tracker.handle(
        task('task_started', {
          task_id: 't1',
          tool_use_id: 'tu1',
          description: 'Fix file links',
          subagent_type: 'general-purpose',
          agent_type: 'Explore',
          is_backgrounded: false
        })
      )
    ).toEqual([
      {
        kind: 'subagent',
        toolUseId: 'tu1',
        patch: {
          taskId: 't1',
          status: 'running',
          description: 'Fix file links',
          subagentType: 'Explore',
          isBackgrounded: false
        }
      }
    ])
    // task_updated carries no tool_use_id; it must resolve through the task id.
    expect(tracker.handle(task('task_updated', { task_id: 't1', patch: { status: 'failed', error: 'boom' } }))).toEqual([
      { kind: 'subagent', toolUseId: 'tu1', patch: { taskId: 't1', status: 'failed', endReason: 'boom' } }
    ])
  })

  it('reads tool_use_id from task_updated.patch when the start was missed', () => {
    const tracker = new ClaudeTaskFrameTracker()
    const frames = tracker.handle(
      task('task_updated', { task_id: 't9', patch: { tool_use_id: 'tu9', status: 'running' } })
    )
    expect(frames).toEqual([
      { kind: 'subagent', toolUseId: 'tu9', patch: { taskId: 't9', status: 'running' } }
    ])
  })

  it("withholds a backgrounded agent's terminal task_updated until task_notification", () => {
    const tracker = new ClaudeTaskFrameTracker()
    tracker.handle(task('task_started', { task_id: 't1', tool_use_id: 'tu1', is_backgrounded: true, description: 'd' }))
    const [updated] = tracker.handle(task('task_updated', { task_id: 't1', patch: { status: 'completed' } }))
    expect(updated).toEqual({ kind: 'subagent', toolUseId: 'tu1', patch: { taskId: 't1' } })
    const [notified] = tracker.handle(
      task('task_notification', {
        task_id: 't1',
        status: 'completed',
        summary: 'All links resolved',
        output_file: '/tmp/o',
        usage: { total_tokens: 1200, tool_uses: 7, duration_ms: 42_000 }
      })
    )
    expect(notified).toEqual({
      kind: 'subagent',
      toolUseId: 'tu1',
      patch: {
        taskId: 't1',
        status: 'completed',
        totalTokens: 1200,
        toolUses: 7,
        durationMs: 42_000,
        summary: 'All links resolved'
      }
    })
  })

  it('drops late starts after a terminal frame and treats an unreadable verdict as completed', () => {
    const tracker = new ClaudeTaskFrameTracker()
    const [notified] = tracker.handle(
      task('task_notification', { task_id: 't1', tool_use_id: 'tu1', status: 'weird', output_file: '', summary: '' })
    )
    expect(notified).toMatchObject({ patch: { status: 'completed' } })
    expect(tracker.handle(task('task_started', { task_id: 't1', tool_use_id: 'tu1', description: 'd' }))).toEqual([])
  })

  it('keeps task_progress.description as activity, never as a rename', () => {
    const tracker = new ClaudeTaskFrameTracker()
    tracker.handle(task('task_started', { task_id: 't1', tool_use_id: 'tu1', description: 'Audit' }))
    const [progress] = tracker.handle(
      task('task_progress', {
        task_id: 't1',
        description: 'Reading engine.ts',
        last_tool_name: 'Read',
        usage: { total_tokens: 10, tool_uses: 1, duration_ms: 5 }
      })
    )
    expect(progress).toEqual({
      kind: 'subagent',
      toolUseId: 'tu1',
      patch: {
        taskId: 't1',
        totalTokens: 10,
        toolUses: 1,
        durationMs: 5,
        lastToolName: 'Read',
        activity: 'Reading engine.ts'
      }
    })
  })

  it('ignores ambient tasks and filters them out of the roster', () => {
    const tracker = new ClaudeTaskFrameTracker()
    expect(tracker.handle(task('task_started', { task_id: 'w', tool_use_id: 'tw', ambient: true, description: 'watch' }))).toEqual([])
    expect(tracker.handle(task('task_progress', { task_id: 'w', description: 'x' }))).toEqual([])
    tracker.handle(task('task_started', { task_id: 't1', tool_use_id: 'tu1', description: 'Audit' }))
    expect(
      tracker.handle(
        task('background_tasks_changed', {
          tasks: [
            { task_id: 't1', task_type: 'local_agent', description: 'Audit', subagent_type: 'Explore' },
            { task_id: 'w', task_type: 'monitor', description: 'watch', ambient: true }
          ]
        })
      )
    ).toEqual([
      {
        kind: 'background_tasks',
        tasks: [
          { taskId: 't1', taskType: 'local_agent', description: 'Audit', subagentType: 'Explore', toolUseId: 'tu1' }
        ]
      }
    ])
  })
})

describe('subagent state', () => {
  it('strips the hand-back framing from a subagent report', () => {
    const output = 'noise\n[Subagent hand-back]\n  ## Result\n  - fixed links\n    nested'
    expect(stripClaudeSubagentHandBack(output)).toBe('## Result\n- fixed links\n  nested')
    expect(stripClaudeSubagentHandBack('  plain report  ')).toBe('plain report')
  })

  it('latches terminal states but lets a later verdict replace an earlier one', () => {
    const done = mergeSubagentPatch({ status: 'running', lastToolName: 'Read' }, { status: 'failed' })
    expect(done).toEqual({ status: 'failed', lastToolName: 'Read' })
    expect(mergeSubagentPatch(done, { status: 'running', totalTokens: 5 })).toEqual({
      status: 'failed',
      lastToolName: 'Read',
      totalTokens: 5
    })
    expect(mergeSubagentPatch(done, { status: 'completed' }).status).toBe('completed')
  })

  it('settles on the spawn result only without task frames, and never marks unknown runs completed', () => {
    expect(settleSubagentOnSpawnResult({ status: 'running' }, 'completed').status).toBe('completed')
    expect(settleSubagentOnSpawnResult({ status: 'running', taskId: 't' }, 'completed').status).toBe('running')
    expect(settleSubagentOnSpawnResult({ status: 'running', isBackgrounded: true }, 'completed').status).toBe('running')

    expect(settleSubagentAtRunEnd({ status: 'running', taskId: 't' }, { spawnStatus: 'completed', userStopped: false }).status).toBe('completed')
    const orphan = settleSubagentAtRunEnd(
      { status: 'running', isBackgrounded: true },
      { spawnStatus: 'completed', userStopped: false }
    )
    expect(orphan.status).toBe('interrupted')
    expect(orphan.endReason).toBeTruthy()
  })
})

describe('Codex child-thread guard', () => {
  it('only drops notifications that name another thread', () => {
    expect(isForeignCodexThreadNotification({ threadId: 'child', delta: 'x' }, 'main')).toBe(true)
    expect(isForeignCodexThreadNotification({ threadId: 'main', delta: 'x' }, 'main')).toBe(false)
    expect(isForeignCodexThreadNotification({ delta: 'x' }, 'main')).toBe(false)
    expect(isForeignCodexThreadNotification({ threadId: 'child' }, null)).toBe(false)
  })
})

function fakeAdapter(
  runTurn: StructuredAgentAdapter['runTurn'],
  extra: Partial<StructuredAgentAdapter> = {}
): StructuredAgentAdapter {
  return {
    providerId: 'claude',
    probe: async () => ({
      id: 'claude',
      name: 'Claude Code',
      command: 'claude',
      installed: true,
      executablePath: '/usr/bin/claude',
      version: '2.0.0',
      installHint: '',
      supportsImages: true,
      probedAt: Date.now()
    }),
    listModels: async () => [],
    disposeAll: async () => {},
    runTurn,
    ...extra
  }
}

async function runEngineTurn(
  adapter: StructuredAgentAdapter,
  afterStart?: (engine: AgentChatEngine, threadId: string) => Promise<void>
): Promise<{ events: EngineStreamEvent[]; items: Map<string, TurnItemRecord> }> {
  const engine = new AgentChatEngine({ dbPath: makeTempDb() })
  const events: EngineStreamEvent[] = []
  const items = new Map<string, TurnItemRecord>()
  engine.onEvent((e) => {
    events.push(e)
    if (e.type === 'item.updated') items.set(e.item.id, e.item)
  })
  vi.spyOn(
    (engine as unknown as { registry: { get: () => StructuredAgentAdapter } }).registry,
    'get'
  ).mockReturnValue(adapter)
  const thread = engine.createThread({ provider: 'claude' })
  const done = new Promise<void>((resolve) => {
    engine.onEvent((e) => {
      if (e.type === 'turn.completed' || e.type === 'turn.failed') resolve()
    })
  })
  await engine.sendTurn({ threadId: thread.id, text: 'go' })
  await afterStart?.(engine, thread.id)
  await done
  await engine.dispose()
  return { events, items }
}

function metaOf(item: TurnItemRecord | undefined): Partial<ToolCallMeta> {
  return (item?.meta ?? {}) as Partial<ToolCallMeta>
}

describe('AgentChatEngine subagent items', () => {
  it('keeps a background subagent running past its spawn result and settles it from its notification', async () => {
    const { events, items } = await runEngineTurn(
      fakeAdapter(async (req: AdapterRunTurnRequest) => {
        const cb = req.callbacks
        cb.onTextDelta('先派一个后台子代理，')
        cb.onToolCall({
          toolCallId: 'tu1',
          toolName: 'Agent',
          title: '子代理 · general-purpose：Fix links',
          kind: 'other',
          subagent: { status: 'running', isBackgrounded: true, description: 'Fix links' },
          status: 'running'
        })
        cb.onSubagentUpdate?.({ toolUseId: 'tu1', patch: { status: 'running', taskId: 't1' } })
        // Background spawns return immediately.
        cb.onToolCall({
          toolCallId: 'tu1',
          toolName: 'Agent',
          title: '子代理 · general-purpose：Fix links',
          kind: 'other',
          subagent: { status: 'running', isBackgrounded: true },
          output: 'Async agent launched',
          status: 'completed'
        })
        cb.onBackgroundTasks?.([{ taskId: 't1', taskType: 'local_agent', description: 'Fix links', toolUseId: 'tu1' }])
        cb.onTextDelta('我同时')
        // A child call lands while the main agent is mid-sentence.
        cb.onToolCall({
          toolCallId: 'child-1',
          toolName: 'Read',
          title: 'Read: a.ts',
          kind: 'read',
          parentToolUseId: 'tu1',
          status: 'running'
        })
        cb.onTextDelta('继续主任务。')
        cb.onSubagentUpdate?.({ toolUseId: 'tu1', patch: { lastToolName: 'Read', toolUses: 1 } })
        cb.onToolCall({
          toolCallId: 'child-1',
          toolName: 'Read',
          title: 'Read: a.ts',
          kind: 'read',
          parentToolUseId: 'tu1',
          status: 'completed'
        })
        cb.onSubagentUpdate?.({ toolUseId: 'tu1', patch: { status: 'completed', summary: 'Links fixed' } })
        cb.onBackgroundTasks?.([])
        return { nativeSessionId: 's', usage: null, stopped: false }
      })
    )

    const all = [...items.values()]
    const spawn = all.find((i) => metaOf(i).toolCallId === 'tu1')
    expect(spawn?.status).toBe('completed')
    expect(metaOf(spawn).subagent).toMatchObject({
      status: 'completed',
      taskId: 't1',
      isBackgrounded: true,
      description: 'Fix links',
      lastToolName: 'Read',
      toolUses: 1,
      summary: 'Links fixed'
    })
    // While the subagent ran, the spawn item stayed running even though its call had returned.
    const spawnUpdates = events.filter(
      (e): e is Extract<EngineStreamEvent, { type: 'item.updated' }> =>
        e.type === 'item.updated' && metaOf(e.item).toolCallId === 'tu1'
    )
    expect(spawnUpdates.some((e) => metaOf(e.item).output === 'Async agent launched' && e.item.status === 'running')).toBe(true)

    expect(metaOf(all.find((i) => metaOf(i).toolCallId === 'child-1')).parentToolUseId).toBe('tu1')
    // The main agent's own spawn call separates its text; the child call does not split it.
    const texts = all.filter((i) => i.kind === 'text').map((i) => i.text)
    expect(texts).toEqual(['先派一个后台子代理，', '我同时继续主任务。'])

    const rosters = events.filter((e) => e.type === 'thread.background_tasks')
    expect(rosters.at(-1)).toMatchObject({ tasks: [] })
  })

  it("starts the main agent's post-subagent reply as a new text block", async () => {
    const { items } = await runEngineTurn(
      fakeAdapter(async (req) => {
        const cb = req.callbacks
        cb.onToolCall({
          toolCallId: 'tu1',
          toolName: 'Agent',
          title: 'x',
          subagent: { status: 'running', isBackgrounded: true },
          status: 'running'
        })
        cb.onToolCall({
          toolCallId: 'tu1',
          toolName: 'Agent',
          title: 'x',
          subagent: { status: 'running', isBackgrounded: true },
          status: 'completed'
        })
        cb.onTextDelta('The subagent is still running.')
        cb.onSubagentUpdate?.({ toolUseId: 'tu1', patch: { status: 'completed' } })
        cb.onTextDelta('3')
        return { nativeSessionId: 's', usage: null, stopped: false }
      })
    )
    const texts = [...items.values()].filter((i) => i.kind === 'text').map((i) => i.text)
    expect(texts).toEqual(['The subagent is still running.', '3'])
  })

  it('applies task frames that arrive before the spawn call and drops frames for non-subagent tools', async () => {
    const { items } = await runEngineTurn(
      fakeAdapter(async (req) => {
        const cb = req.callbacks
        cb.onSubagentUpdate?.({ toolUseId: 'tu1', patch: { taskId: 't1', subagentType: 'Explore' } })
        cb.onToolCall({
          toolCallId: 'tu1',
          toolName: 'Agent',
          title: 'x',
          subagent: { status: 'running' },
          status: 'running'
        })
        cb.onToolCall({ toolCallId: 'bash-1', toolName: 'Bash', title: 'Bash: sleep', kind: 'execute', status: 'running' })
        cb.onSubagentUpdate?.({ toolUseId: 'bash-1', patch: { status: 'running', taskId: 'b1' } })
        cb.onSubagentUpdate?.({ toolUseId: 'tu1', patch: { status: 'completed' } })
        cb.onToolCall({ toolCallId: 'bash-1', toolName: 'Bash', title: 'Bash: sleep', kind: 'execute', status: 'completed' })
        return { nativeSessionId: 's', usage: null, stopped: false }
      })
    )
    const all = [...items.values()]
    expect(metaOf(all.find((i) => metaOf(i).toolCallId === 'tu1')).subagent).toMatchObject({
      status: 'completed',
      taskId: 't1',
      subagentType: 'Explore'
    })
    expect(metaOf(all.find((i) => metaOf(i).toolCallId === 'bash-1')).subagent).toBeUndefined()
  })

  it('marks a subagent still running at turn end as interrupted, never completed', async () => {
    const { items } = await runEngineTurn(
      fakeAdapter(async (req) => {
        req.callbacks.onToolCall({
          toolCallId: 'tu1',
          toolName: 'Agent',
          title: 'x',
          subagent: { status: 'running', isBackgrounded: true },
          status: 'running'
        })
        req.callbacks.onSubagentUpdate?.({ toolUseId: 'tu1', patch: { taskId: 't1' } })
        req.callbacks.onToolCall({
          toolCallId: 'tu1',
          toolName: 'Agent',
          title: 'x',
          subagent: { status: 'running', isBackgrounded: true },
          status: 'completed'
        })
        return { nativeSessionId: 's', usage: null, stopped: false }
      })
    )
    const spawn = [...items.values()].find((i) => metaOf(i).toolCallId === 'tu1')
    expect(spawn?.status).toBe('cancelled')
    expect(metaOf(spawn).subagent?.status).toBe('interrupted')
  })

  it('routes stopBackgroundTask to the running adapter and refuses when idle', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const stopTask = vi.fn(async () => true)
    let stopResult: boolean | undefined
    let engineRef: AgentChatEngine | undefined
    let threadRef = ''
    await runEngineTurn(
      fakeAdapter(
        async () => {
          await gate
          return { nativeSessionId: 's', usage: null, stopped: false }
        },
        { stopTask }
      ),
      async (engine, threadId) => {
        engineRef = engine
        threadRef = threadId
        stopResult = await engine.stopBackgroundTask({ threadId, taskId: 't1' })
        release()
      }
    )
    expect(stopResult).toBe(true)
    expect(stopTask).toHaveBeenCalledWith(threadRef, 't1')
    expect(engineRef).toBeDefined()
  })
})

describe('ClaudeSdkAdapter subagent stream handling', () => {
  function adapterWithProbe(): ClaudeSdkAdapter {
    const adapter = new ClaudeSdkAdapter()
    ;(adapter as unknown as { cachedProbe: unknown }).cachedProbe = {
      id: 'claude',
      name: 'Claude Code',
      command: 'claude',
      installed: true,
      executablePath: '/usr/bin/claude',
      version: '2.0.0',
      installHint: '',
      supportsImages: true,
      probedAt: 0
    }
    return adapter
  }

  it('keeps subagent text, usage, model and result out of the main turn and nests its tool calls', async () => {
    sdkMessages.current = [
      { type: 'system', subtype: 'init', model: 'claude-opus-5-5', session_id: 's' },
      {
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          model: 'claude-opus-5-5',
          usage: { input_tokens: 100, output_tokens: 10 },
          content: [
            {
              type: 'tool_use',
              id: 'tu1',
              name: 'Agent',
              input: { description: 'Fix links', subagent_type: 'Explore', prompt: 'Find link bugs', run_in_background: true }
            }
          ]
        }
      },
      task('task_started', { task_id: 't1', tool_use_id: 'tu1', description: 'Fix links', subagent_type: 'Explore', is_backgrounded: true }),
      {
        type: 'stream_event',
        parent_tool_use_id: 'tu1',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'SUBAGENT TEXT' } }
      },
      {
        type: 'assistant',
        parent_tool_use_id: 'tu1',
        message: {
          model: 'claude-haiku-4-5',
          usage: { input_tokens: 99_999, output_tokens: 1 },
          content: [
            { type: 'text', text: 'SUBAGENT TEXT' },
            { type: 'tool_use', id: 'c1', name: 'Grep', input: { pattern: 'href' } }
          ]
        }
      },
      {
        type: 'user',
        parent_tool_use_id: 'tu1',
        message: { content: [{ type: 'tool_result', tool_use_id: 'c1', content: '3 matches' }] }
      },
      {
        type: 'user',
        parent_tool_use_id: null,
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 'tu1', content: '[Subagent hand-back]\n  Fixed 3 links' }
          ]
        }
      },
      { type: 'result', parent_tool_use_id: 'tu1', is_error: true, result: 'child failure must not fail the turn' },
      task('task_notification', { task_id: 't1', status: 'completed', summary: 'done', output_file: '' }),
      {
        type: 'stream_event',
        parent_tool_use_id: null,
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Main reply' } }
      },
      { type: 'result', parent_tool_use_id: null, is_error: false, result: 'ok', usage: { input_tokens: 120, output_tokens: 20 } }
    ]

    const text: string[] = []
    const toolCalls: Array<ToolCallMeta & { status: string }> = []
    const subagentUpdates: Array<{ toolUseId: string; patch: Record<string, unknown> }> = []
    const usages: number[] = []
    const result = await adapterWithProbe().runTurn({
      threadId: 'th',
      cwd: tmpdir(),
      text: 'go',
      attachments: [],
      modelId: null,
      effort: null,
      nativeSessionId: null,
      signal: new AbortController().signal,
      callbacks: {
        onTextDelta: (d) => text.push(d),
        onThinkingDelta: () => {},
        onToolCall: (t) => toolCalls.push(t),
        onApprovalRequest: () => {},
        onQuestionRequest: () => {},
        onUsage: (u) => usages.push(u.contextTokens ?? 0),
        onSubagentUpdate: (u) => subagentUpdates.push(u as never)
      }
    })

    expect(result.stopped).toBe(false)
    expect(text.join('')).toBe('Main reply')
    expect(usages.every((n) => n < 1000)).toBe(true)

    const spawn = toolCalls.find((t) => t.toolCallId === 'tu1' && t.status === 'running')
    expect(spawn?.title).toBe('子代理 · Explore：Fix links')
    expect(spawn?.inputSummary).toBe('Find link bugs')
    expect(spawn?.subagent).toMatchObject({ status: 'running', isBackgrounded: true, subagentType: 'Explore' })
    expect(toolCalls.find((t) => t.toolCallId === 'tu1' && t.status === 'completed')?.output).toBe('Fixed 3 links')

    const child = toolCalls.filter((t) => t.toolCallId === 'c1')
    expect(child.map((t) => t.status)).toEqual(['running', 'completed'])
    expect(child.every((t) => t.parentToolUseId === 'tu1')).toBe(true)

    expect(subagentUpdates).toContainEqual({ toolUseId: 'tu1', patch: { model: 'claude-haiku-4-5' } })
    expect(subagentUpdates.at(-1)).toMatchObject({ toolUseId: 'tu1', patch: { status: 'completed', summary: 'done' } })
  })

  it('stops a single task through the live query', async () => {
    const adapter = adapterWithProbe()
    expect(await adapter.stopTask('th', 't1')).toBe(false)
    let stopped: boolean | undefined
    // Stopping a task leaves the parent query running until its own result.
    sdkMessages.current = [
      { type: 'system', subtype: 'init', session_id: 's' },
      { type: 'result', session_id: 's', parent_tool_use_id: null, is_error: false, result: 'ok' }
    ]
    // onSessionId fires while the query is live, so the stop goes through it.
    const run = adapter.runTurn({
      threadId: 'th',
      cwd: tmpdir(),
      text: 'go',
      attachments: [],
      modelId: null,
      effort: null,
      nativeSessionId: null,
      signal: new AbortController().signal,
      callbacks: {
        onTextDelta: () => {},
        onThinkingDelta: () => {},
        onToolCall: () => {},
        onApprovalRequest: () => {},
        onQuestionRequest: () => {},
        onSessionId: () => {
          void adapter.stopTask('th', 't1').then((ok) => {
            stopped = ok
          })
        }
      }
    })
    await run
    await vi.waitFor(() => expect(stopped).toBe(true))
    expect(sdkMessages.stopTask).toHaveBeenCalledWith('t1')
  })
})
