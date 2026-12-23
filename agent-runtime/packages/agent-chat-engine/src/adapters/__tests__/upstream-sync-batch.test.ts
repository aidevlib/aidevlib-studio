import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { AgentChatEngine } from '../../engine.js'
import { BACKGROUND_PROBE_NO_INSTALL_ENV, type AdapterRunTurnRequest } from '../adapter-contract.js'
import { isCodexUnauthorizedError, CodexAppServerAdapter } from '../codex/codex-app-server-adapter.js'
import { matchCursorReplyNotice } from '../acp/acp-dialect-traits.js'
import { AcpAgentAdapter } from '../acp/acp-adapter.js'
import { ClaudeTaskFrameTracker } from '../claude/claude-sdk-adapter.js'
import { mergeSubagentPatch } from '../../subagent-state.js'
import { parseFrontmatter } from '../../discovery/slash-command-scanner.js'

function makeFakeChild(options: { pid?: number; emitError?: Error } = {}): ChildProcessWithoutNullStreams {
  const child = new EventEmitter() as unknown as ChildProcessWithoutNullStreams
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  Object.assign(child, {
    pid: options.pid,
    stdin,
    stdout,
    stderr,
    kill: vi.fn(() => true)
  })
  if (options.emitError) {
    process.nextTick(() => {
      child.emit('error', options.emitError)
    })
  }
  return child
}

describe('upstream sync batch (agent-runtime)', () => {
  it('exports BACKGROUND_PROBE_NO_INSTALL_ENV stopping mise lazy shims and aqua auto-install', () => {
    expect(BACKGROUND_PROBE_NO_INSTALL_ENV).toEqual({
      MISE_OFFLINE: '1',
      MISE_AUTO_INSTALL: '0',
      MISE_EXEC_AUTO_INSTALL: '0',
      MISE_NOT_FOUND_AUTO_INSTALL: '0',
      AQUA_DISABLE_LAZY_INSTALL: 'true'
    })
  })

  it('detects Codex unauthorized / 401 auth failures across nested payload shapes', () => {
    expect(isCodexUnauthorizedError({ codexErrorInfo: 'unauthorized' })).toBe(true)
    expect(isCodexUnauthorizedError({ turn: { error: { httpStatusCode: 401 } } })).toBe(true)
    expect(isCodexUnauthorizedError(new Error('Request failed: notSignedIn'))).toBe(true)
    expect(isCodexUnauthorizedError('HTTP 401 invalid_api_key')).toBe(true)
    expect(isCodexUnauthorizedError(new Error('network timeout'))).toBe(false)
  })

  it('surfaces real Windows spawn error when Codex child.pid is undefined', async () => {
    const enoent = Object.assign(new Error('spawn codex ENOENT'), { code: 'ENOENT' })
    const adapter = new CodexAppServerAdapter({
      spawnFn: () => makeFakeChild({ pid: undefined, emitError: enoent }),
      idleTimeoutMs: 60_000
    })
    const ensure = (adapter as unknown as {
      ensureSharedServer: (exe: string, cwd: string) => Promise<unknown>
    }).ensureSharedServer.bind(adapter)

    await expect(ensure('/fake/codex.cmd', '/tmp')).rejects.toThrow(/ENOENT/)
  })

  it('recycles stale sharedServer after unauthorized error instead of reusing it', async () => {
    let spawnCount = 0
    const spawnFn = () => {
      spawnCount += 1
      const child = makeFakeChild({ pid: 1000 + spawnCount })
      child.stdin.on('data', (chunk) => {
        for (const line of String(chunk).split('\n').filter(Boolean)) {
          const msg = JSON.parse(line) as { id?: number; method?: string }
          if (msg.method === 'initialize' && msg.id !== undefined) {
            child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} })}\n`)
          } else if (msg.method === 'model/list' && msg.id !== undefined) {
            child.stdout.write(
              `${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                error: { code: -32001, message: 'HTTP 401 unauthorized' }
              })}\n`
            )
          }
        }
      })
      return child
    }

    const adapter = new CodexAppServerAdapter({ spawnFn, idleTimeoutMs: 60_000 })
    ;(adapter as unknown as { cachedProbe: unknown }).cachedProbe = {
      id: 'codex',
      name: 'Codex',
      command: 'codex',
      installed: true,
      executablePath: '/fake/codex',
      version: '1.0.0',
      installHint: ''
    }

    await adapter.listModels('/tmp')
    expect(spawnCount).toBe(1)
    expect((adapter as unknown as { sharedServer: unknown }).sharedServer).toBeNull()

    await adapter.listModels('/tmp')
    expect(spawnCount).toBe(2)
    await adapter.disposeAll()
  })

  it('classifies Cursor billing and provisional transport notices', () => {
    expect(matchCursorReplyNotice('\n\nUpgrade your plan to continue')).toEqual({
      detail: 'Upgrade your plan to continue',
      provisional: false
    })
    expect(
      matchCursorReplyNotice('\n\nError: RetriableError: [unavailable] upstream connect error')
    ).toEqual({
      detail: 'Error: RetriableError: [unavailable] upstream connect error',
      provisional: true
    })
    expect(matchCursorReplyNotice('Example: Error: RetriableError: quoted')).toBeNull()
  })

  it('fails Cursor turns ending on RetriableError notice and releases it if prose follows', async () => {
    const notice = '\n\nError: RetriableError: Connection stalled repeatedly'
    const runScenario = async (chunks: string[]) => {
      const child = makeFakeChild({ pid: 2001 })
      let sessionCounter = 0
      child.stdin.on('data', (raw) => {
        for (const line of String(raw).split('\n').filter(Boolean)) {
          const msg = JSON.parse(line) as { id?: number; method?: string; params?: { sessionId?: string } }
          if (msg.method === 'initialize' && msg.id !== undefined) {
            child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { agentCapabilities: {} } })}\n`)
          } else if (msg.method === 'session/new' && msg.id !== undefined) {
            sessionCounter += 1
            child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: `s-${sessionCounter}` } })}\n`)
          } else if (msg.method === 'session/prompt' && msg.id !== undefined) {
            for (const text of chunks) {
              child.stdout.write(
                `${JSON.stringify({
                  jsonrpc: '2.0',
                  method: 'session/update',
                  params: {
                    sessionId: msg.params?.sessionId,
                    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }
                  }
                })}\n`
              )
            }
            child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })}\n`)
          }
        }
      })
      const adapter = new AcpAgentAdapter('cursor', {
        spawnFn: () => child,
        idleTimeoutMs: 60_000
      })
      ;(adapter as unknown as { cachedProbe: unknown }).cachedProbe = {
        id: 'cursor',
        name: 'Cursor',
        command: 'cursor-agent',
        installed: true,
        executablePath: '/fake/cursor-agent',
        version: '1.0.0',
        installHint: ''
      }
      const deltas: string[] = []
      const ac = new AbortController()
      try {
        await adapter.runTurn({
          threadId: 't-cur',
          cwd: '/tmp',
          nativeSessionId: null,
          text: 'hi',
          attachments: [],
          modelId: null,
          effort: null,
          permissionMode: 'auto',
          executionMode: 'execute',
          signal: ac.signal,
          callbacks: {
            onTextDelta: (d) => deltas.push(d),
            onThinkingDelta: () => {},
            onToolCall: () => {},
            onApprovalRequest: () => {},
            onQuestionRequest: () => {}
          }
        })
        return { ok: true, deltas }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err), deltas }
      } finally {
        await adapter.disposeAll()
      }
    }

    const failed = await runScenario([notice])
    expect(failed.ok).toBe(false)
    expect(failed.error).toContain('RetriableError: Connection stalled repeatedly')
    expect(failed.deltas).toEqual([])

    const recovered = await runScenario([notice, 'Recovered.'])
    expect(recovered.ok).toBe(true)
    expect(recovered.deltas).toEqual([notice, 'Recovered.'])
  })

  it('keeps canonical Agent toolUseId and reopens settled Claude subagent on SendMessage resume', () => {
    const tracker = new ClaudeTaskFrameTracker()

    const start1 = tracker.handle({
      subtype: 'task_started',
      task_id: 'task_1',
      tool_use_id: 'tu_spawn',
      description: 'Investigate'
    })
    expect(start1).toEqual([
      { kind: 'subagent', toolUseId: 'tu_spawn', patch: { taskId: 'task_1', status: 'running', description: 'Investigate' } }
    ])

    let state = mergeSubagentPatch({ status: 'running' }, start1[0]!.kind === 'subagent' ? start1[0]!.patch : {})
    const done1 = tracker.handle({
      subtype: 'task_notification',
      uuid: 'n-1',
      task_id: 'task_1',
      tool_use_id: 'tu_spawn',
      status: 'completed',
      summary: 'First pass done'
    })
    expect(done1).toHaveLength(1)
    state = mergeSubagentPatch(state, done1[0]!.kind === 'subagent' ? done1[0]!.patch : {})
    expect(state.status).toBe('completed')

    // Duplicate UUID is ignored
    expect(
      tracker.handle({
        subtype: 'task_notification',
        uuid: 'n-1',
        task_id: 'task_1',
        tool_use_id: 'tu_spawn',
        status: 'failed'
      })
    ).toEqual([])

    // SendMessage resumes same task_id with rotated tool_use_id
    const start2 = tracker.handle({
      subtype: 'task_started',
      task_id: 'task_1',
      tool_use_id: 'tu_sendmsg_2',
      description: 'Follow up'
    })
    expect(start2).toHaveLength(1)
    expect(start2[0]!.kind).toBe('subagent')
    if (start2[0]!.kind === 'subagent') {
      expect(start2[0]!.toolUseId).toBe('tu_spawn')
      expect(start2[0]!.patch.status).toBe('running')
      expect(typeof start2[0]!.patch.resumedAt).toBe('number')
      state = mergeSubagentPatch(state, start2[0]!.patch)
      expect(state.status).toBe('running')
    }

    // Late notification from superseded alias is ignored
    expect(
      tracker.handle({
        subtype: 'task_notification',
        uuid: 'n-stale',
        task_id: 'task_1',
        tool_use_id: 'tu_spawn',
        status: 'failed'
      })
    ).toEqual([])

    // New run alias notification settles the reopened subagent under canonical toolUseId
    const done2 = tracker.handle({
      subtype: 'task_notification',
      uuid: 'n-2',
      task_id: 'task_1',
      tool_use_id: 'tu_sendmsg_2',
      status: 'completed',
      summary: 'Follow up done'
    })
    expect(done2[0]).toMatchObject({
      kind: 'subagent',
      toolUseId: 'tu_spawn',
      patch: { status: 'completed', summary: 'Follow up done' }
    })
  })

  it('parses SKILL.md YAML frontmatter with BOM, multiline scalars, blank lines, and # continuations', () => {
    const quoted = parseFrontmatter(`\uFEFF---
name: my-skill
description: "First line
  # kept inside quotes

  Second paragraph"
---
body`)
    expect(quoted).toEqual({
      name: 'my-skill',
      description: 'First line # kept inside quotes\nSecond paragraph'
    })

    const plain = parseFrontmatter(`---
name: plain-skill
description: Starts here
  continues here # inline comment stripped
---`)
    expect(plain).toEqual({
      name: 'plain-skill',
      description: 'Starts here continues here'
    })

    const block = parseFrontmatter(`---
name: block-skill
description: >
  Line one

  Line two
---`)
    expect(block).toEqual({
      name: 'block-skill',
      description: 'Line one Line two'
    })
  })

  it('does not persist whitespace-only text items emitted between tool calls', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'engine-blank-text-'))
    const engine = new AgentChatEngine({ dbPath: join(tmpDir, 'wb.sqlite') })
    try {
      const registry = (engine as unknown as {
        registry: { get: (id: string) => unknown }
      }).registry
      const realGet = registry.get.bind(registry)
      const stubAdapter = {
        id: 'claude' as const,
        probe: async () => ({
          id: 'claude' as const,
          name: 'Claude',
          command: 'claude',
          installed: true,
          executablePath: '/fake/claude',
          version: '1.0.0',
          installHint: ''
        }),
        listModels: async () => [],
        runTurn: async (req: AdapterRunTurnRequest) => {
          req.callbacks.onToolCall({ toolCallId: 'tc-1', toolName: 'Read', title: 'Read file', status: 'completed' })
          req.callbacks.onTextDelta('\n\n  ')
          req.callbacks.onToolCall({ toolCallId: 'tc-2', toolName: 'Edit', title: 'Edit file', status: 'completed' })
          req.callbacks.onTextDelta('Final answer')
          return { nativeSessionId: 's-1', usage: null, stopped: false }
        },
        disposeThread: async () => {},
        disposeAll: async () => {}
      }
      vi.spyOn(registry, 'get').mockImplementation((id: string) =>
        id === 'claude' ? stubAdapter : realGet(id)
      )

      const thread = engine.createThread({ title: 'Blank text test', provider: 'claude' })
      await engine.sendTurn({ threadId: thread.id, text: 'Run tools' })
      const transcript = engine.getThreadTranscript(thread.id)
      const assistantTurn = transcript?.turns.find((t) => t.role === 'assistant')
      expect(assistantTurn).toBeTruthy()
      const textItems = assistantTurn!.items.filter((i) => i.kind === 'text')
      expect(textItems).toHaveLength(1)
      expect(textItems[0]?.text).toBe('Final answer')
    } finally {
      await engine.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
