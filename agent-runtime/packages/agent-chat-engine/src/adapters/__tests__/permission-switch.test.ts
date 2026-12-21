import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import type { AdapterRunTurnRequest } from '../adapter-contract.js'
import { AcpAgentAdapter } from '../acp/acp-adapter.js'
import { ClaudeSdkAdapter } from '../claude/claude-sdk-adapter.js'
import {
  buildCodexTurnStartParams,
  resolveCodexPermissionConfig
} from '../codex/codex-app-server-adapter.js'

function makeClaudeRequest(
  threadId: string,
  nativeSessionId: string | null,
  executionMode: 'plan' | 'default',
  permissionMode: 'read_only' | 'auto'
): AdapterRunTurnRequest {
  const controller = new AbortController()
  return {
    threadId,
    text: executionMode === 'plan' ? '只读冷读' : '开始实施',
    attachments: [],
    nativeSessionId,
    cwd: '/project',
    effort: 'high',
    modelId: 'sonnet',
    executionMode,
    permissionMode,
    signal: controller.signal,
    callbacks: {
      onTextDelta: () => {},
      onThinkingDelta: () => {},
      onToolCall: () => {},
      onApprovalRequest: (_, reply) => reply('deny'),
      onQuestionRequest: (_, reply) => reply(null)
    }
  }
}

describe('Same-thread permission switch verification (T12.6, D30, AC-33)', () => {
  it('Claude: reuses session when setPermissionMode confirms target mode, rebuilds on mismatch or error', async () => {
    const runScenario = async (
      setModeBehavior: 'confirm' | 'mismatch' | 'throw'
    ): Promise<number> => {
      const nativeSessionId = randomUUID()
      let queryCount = 0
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
          queryCount += 1
          const out = new PassThrough({ objectMode: true })
          void (async () => {
            for await (const _msg of args.prompt) {
              out.write({
                session_id: nativeSessionId,
                parent_tool_use_id: null,
                type: 'system',
                subtype: 'init',
                claude_code_version: '2.1.339'
              })
              out.write({
                session_id: nativeSessionId,
                parent_tool_use_id: null,
                type: 'result',
                subtype: 'success',
                is_error: false
              })
            }
          })()
          return Object.assign(out, {
            close: () => out.end(),
            setPermissionMode: async (mode: string) => {
              if (setModeBehavior === 'throw') throw new Error('setPermissionMode unsupported')
              if (setModeBehavior === 'mismatch') return { mode: 'plan' }
              return { mode }
            }
          })
        }
      })

      // Turn 1: plan (read_only)
      const r1 = await adapter.runTurn(makeClaudeRequest('thr_perm', null, 'plan', 'read_only'))
      // Turn 2: switch to default (auto -> acceptEdits) on same thread
      await adapter.runTurn(
        makeClaudeRequest('thr_perm', r1.nativeSessionId, 'default', 'auto')
      )
      await adapter.disposeAll()
      return queryCount
    }

    expect(await runScenario('confirm')).toBe(1)
    expect(await runScenario('mismatch')).toBe(2)
    expect(await runScenario('throw')).toBe(2)
  })

  it('Codex: passes per-turn sandbox and approvalPolicy when switching from read-only plan to writable implement', () => {
    const readOnlyCfg = resolveCodexPermissionConfig({
      executionMode: 'plan',
      permissionMode: 'read_only'
    })
    expect(readOnlyCfg).toEqual({
      effectiveMode: 'read_only',
      sandbox: 'read-only',
      approvalPolicy: 'on-request'
    })

    const writableCfg = resolveCodexPermissionConfig({
      executionMode: 'default',
      permissionMode: 'auto'
    })
    expect(writableCfg).toEqual({
      effectiveMode: 'auto',
      sandbox: 'workspace-write',
      approvalPolicy: 'never'
    })

    const planTurnParams = buildCodexTurnStartParams({
      threadId: 'codex-thr-1',
      text: '出计划',
      attachments: [],
      modelId: 'gpt-5-codex',
      effort: 'high',
      executionMode: 'plan',
      permissionMode: 'read_only'
    })
    const implTurnParams = buildCodexTurnStartParams({
      threadId: 'codex-thr-1',
      text: '开始实施',
      attachments: [],
      modelId: 'gpt-5-codex',
      effort: 'high',
      executionMode: 'default',
      permissionMode: 'auto'
    })

    expect(planTurnParams.sandbox).toBe('read-only')
    expect(planTurnParams.approvalPolicy).toBe('on-request')
    expect(implTurnParams.sandbox).toBe('workspace-write')
    expect(implTurnParams.approvalPolicy).toBe('never')
  })

  it('ACP: switches session mode from plan back to default via session/set_config_option', async () => {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const child = Object.assign(new EventEmitter(), {
      stdin,
      stdout,
      stderr,
      pid: 99999,
      killed: false,
      kill: vi.fn(() => true)
    }) as unknown as ChildProcessWithoutNullStreams

    const seenConfigCalls: Array<Record<string, unknown>> = []
    let buf = ''
    stdin.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8')
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.trim()) continue
        const msg = JSON.parse(line) as { id?: number; method?: string; params?: Record<string, unknown> }
        if (msg.method === 'initialize') {
          stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n')
        } else if (msg.method === 'session/new') {
          stdout.write(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                sessionId: 'acp-sess-1',
                configOptions: [
                  {
                    id: 'mode',
                    category: 'mode',
                    options: [
                      { value: 'plan', name: 'Plan' },
                      { value: 'default', name: 'Default' }
                    ]
                  }
                ]
              }
            }) + '\n'
          )
        } else if (msg.method === 'session/set_config_option') {
          seenConfigCalls.push(msg.params ?? {})
          stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\n')
        } else if (msg.method === 'session/prompt') {
          stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n')
        } else if (msg.id != null) {
          stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\n')
        }
      }
    })

    const adapter = new AcpAgentAdapter('antigravity', {
      spawnFn: (() => child) as unknown as typeof import('node:child_process').spawn,
      probeFn: async () => ({
        id: 'antigravity',
        name: 'Antigravity',
        command: 'agy',
        installed: true,
        executablePath: '/mock/agy',
        version: '2.0.0',
        installHint: '',
        supportsImages: true,
        probedAt: 0
      })
    })

    const r1 = await adapter.runTurn(makeClaudeRequest('thr_acp_perm', null, 'plan', 'read_only'))
    await adapter.runTurn(
      makeClaudeRequest('thr_acp_perm', r1.nativeSessionId, 'default', 'auto')
    )

    const modeValues = seenConfigCalls
      .filter((c) => c.configId === 'mode')
      .map((c) => c.value)
    expect(modeValues).toEqual(['plan', 'default'])

    await adapter.disposeAll()
  })
})
