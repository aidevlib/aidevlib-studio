import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentChatEngine } from '../../engine.js'
import type { AdapterRunTurnRequest, StructuredAgentAdapter } from '../adapter-contract.js'
import {
  ClaudeForkUnrecoverableError,
  ClaudeSdkAdapter
} from '../claude/claude-sdk-adapter.js'
import { ProviderRegistry } from '../provider-registry.js'

describe('Claude fork resume fallback (T12.5, AC-32)', () => {
  const tempDirs: string[] = []
  const makeDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'wb-claude-fork-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    vi.restoreAllMocks()
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('persists forkParentNativeSessionId and forkCheckpoint on native forkThread', async () => {
    const dir = makeDir()
    const dbPath = join(dir, 'fork-meta.db')
    const fakeAdapter: StructuredAgentAdapter = {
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
        req.callbacks.onSessionId?.('parent-sess-1')
        req.callbacks.onCheckpoint?.('ckpt-uuid-42')
        req.callbacks.onTextDelta('已完成分析')
        return { nativeSessionId: 'parent-sess-1', usage: null, stopped: false }
      },
      forkSession: async () => 'forked-sess-2',
      disposeAll: async () => {}
    }

    vi.spyOn(ProviderRegistry.prototype, 'get').mockReturnValue(fakeAdapter)
    const engine = new AgentChatEngine({ dbPath })
    const project = engine.addProject(dir, 'ForkDemo')
    const source = engine.createThread({ projectId: project.id, provider: 'claude' })

    await engine.sendTurn({ threadId: source.id, text: 'hello' })
    await new Promise((r) => setTimeout(r, 40))

    const child = await engine.forkThread(source.id)
    expect(child.nativeSessionId).toBe('forked-sess-2')
    expect(child.forkParentNativeSessionId).toBe('parent-sess-1')
    expect(child.forkCheckpoint).toBe('ckpt-uuid-42')
    await engine.dispose()

    // Reload from SQLite and verify fields survive restart
    const reloaded = new AgentChatEngine({ dbPath })
    const loadedChild = reloaded.getThread(child.id)!
    expect(loadedChild.forkParentNativeSessionId).toBe('parent-sess-1')
    expect(loadedChild.forkCheckpoint).toBe('ckpt-uuid-42')
    await reloaded.dispose()
  })

  it('retries ONCE from parent session with forkSession+resumeSessionAt on missing fork session, updating nativeSessionId', async () => {
    const recordedOptions: Array<Record<string, unknown>> = []
    let attempt = 0
    const recoveredSessionId = randomUUID()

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
        attempt += 1
        recordedOptions.push(args.options)
        const out = new PassThrough({ objectMode: true })
        const curAttempt = attempt
        void (async () => {
          for await (const _msg of args.prompt) {
            if (curAttempt === 1) {
              out.write({
                type: 'result',
                subtype: 'error_during_execution',
                is_error: true,
                errors: ['No conversation found with session ID: missing-fork-id']
              })
              out.end()
              return
            }
            out.write({
              session_id: recoveredSessionId,
              parent_tool_use_id: null,
              type: 'system',
              subtype: 'init',
              claude_code_version: '2.1.339'
            })
            out.write({
              session_id: recoveredSessionId,
              parent_tool_use_id: null,
              type: 'assistant',
              message: { content: [{ type: 'text', text: '恢复后冻结成功' }] }
            })
            out.write({
              session_id: recoveredSessionId,
              parent_tool_use_id: null,
              type: 'result',
              subtype: 'success',
              is_error: false
            })
          }
        })()
        return Object.assign(out, { close: () => out.end() })
      }
    })

    const observedSessionIds: string[] = []
    const controller = new AbortController()
    const request: AdapterRunTurnRequest = {
      threadId: 'thr_fork_recover',
      text: '请冻结计划',
      attachments: [],
      nativeSessionId: 'missing-fork-id',
      forkParentNativeSessionId: 'parent-sess-orig',
      forkCheckpoint: 'ckpt-99',
      cwd: '/project',
      effort: 'high',
      modelId: 'sonnet',
      signal: controller.signal,
      callbacks: {
        onTextDelta: () => {},
        onThinkingDelta: () => {},
        onToolCall: () => {},
        onApprovalRequest: (_, reply) => reply('deny'),
        onQuestionRequest: (_, reply) => reply(null),
        onSessionId: (sid) => observedSessionIds.push(sid)
      }
    }

    const res = await adapter.runTurn(request)
    expect(attempt).toBe(2)
    expect(recordedOptions[0]?.resume).toBe('missing-fork-id')
    expect(recordedOptions[0]?.forkSession).toBeUndefined()
    expect(recordedOptions[1]?.resume).toBe('parent-sess-orig')
    expect(recordedOptions[1]?.forkSession).toBe(true)
    expect(recordedOptions[1]?.resumeSessionAt).toBe('ckpt-99')
    expect(res.nativeSessionId).toBe(recoveredSessionId)
    expect(observedSessionIds).toContain(recoveredSessionId)

    await adapter.disposeAll()
  })

  it('throws ClaudeForkUnrecoverableError after retrying once if parent re-fork also fails', async () => {
    let attempt = 0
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
        attempt += 1
        const out = new PassThrough({ objectMode: true })
        void (async () => {
          for await (const _msg of args.prompt) {
            out.write({
              type: 'result',
              subtype: 'error_during_execution',
              is_error: true,
              errors: ['No conversation found with session ID']
            })
            out.end()
            return
          }
        })()
        return Object.assign(out, { close: () => out.end() })
      }
    })

    const controller = new AbortController()
    const request: AdapterRunTurnRequest = {
      threadId: 'thr_fork_unrecoverable',
      text: '请冻结计划',
      attachments: [],
      nativeSessionId: 'missing-fork-id',
      forkParentNativeSessionId: 'missing-parent-id',
      forkCheckpoint: 'ckpt-99',
      cwd: '/project',
      effort: 'high',
      modelId: 'sonnet',
      signal: controller.signal,
      callbacks: {
        onTextDelta: () => {},
        onThinkingDelta: () => {},
        onToolCall: () => {},
        onApprovalRequest: (_, reply) => reply('deny'),
        onQuestionRequest: (_, reply) => reply(null)
      }
    }

    await expect(adapter.runTurn(request)).rejects.toBeInstanceOf(ClaudeForkUnrecoverableError)
    expect(attempt).toBe(2)

    await adapter.disposeAll()
  })
})
