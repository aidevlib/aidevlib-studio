import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentChatEngine } from '../engine.js'
import { AcpAgentAdapter } from '../adapters/acp/acp-adapter.js'
import { AcpJsonRpcPeer } from '../adapters/acp/acp-json-rpc-peer.js'
import type { AdapterRunTurnRequest, StructuredAgentAdapter } from '../adapters/adapter-contract.js'
import type { EngineStreamEvent, QuestionAnswer, QuestionRequestMeta } from '../types.js'

const tempDirs: string[] = []

function makeTempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ace-question-test-'))
  tempDirs.push(dir)
  return join(dir, 'workbench.db')
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
  vi.restoreAllMocks()
})

describe('AgentChatEngine question lifecycle & tool sealing', () => {
  it('persists waiting_question, resolves answers, and seals lingering running tool calls on completion', async () => {
    const dbPath = makeTempDb()
    const engine = new AgentChatEngine({ dbPath })
    const events: EngineStreamEvent[] = []
    engine.onEvent((e) => events.push(e))

    let capturedAnswers: QuestionAnswer[] | null | undefined

    const fakeAdapter: StructuredAgentAdapter = {
      providerId: 'antigravity',
      probe: async () => ({
        id: 'antigravity',
        name: 'Antigravity',
        command: 'agy',
        installed: true,
        executablePath: '/usr/bin/agy',
        version: '1.5.27',
        installHint: '',
        supportsImages: true,
        probedAt: Date.now()
      }),
      listModels: async () => [],
      disposeAll: async () => {},
      runTurn: async (req: AdapterRunTurnRequest) => {
        req.callbacks.onToolCall({
          toolCallId: 'tool-ask-1',
          toolName: 'ask_question',
          title: 'Run ask_question',
          kind: 'other',
          status: 'running'
        })

        const meta: QuestionRequestMeta = {
          requestId: 'q-req-1',
          questions: [
            {
              id: 'q1',
              header: '处理方式',
              prompt: '请选择处理方式',
              multiSelect: false,
              options: [
                { id: 'o1', label: '方案 A', recommended: true },
                { id: 'o2', label: '方案 B' }
              ],
              allowOther: true,
              required: true
            }
          ]
        }

        capturedAnswers = await new Promise<QuestionAnswer[] | null>((resolve) => {
          req.callbacks.onQuestionRequest(meta, resolve)
        })

        req.callbacks.onTextDelta('已按方案 A 继续。')
        return { nativeSessionId: 'sess-1', usage: null, stopped: false }
      }
    }

    vi.spyOn((engine as unknown as { registry: { get: () => StructuredAgentAdapter } }).registry, 'get').mockReturnValue(
      fakeAdapter
    )

    const thread = engine.createThread({ provider: 'antigravity' })
    const completion = new Promise<void>((resolve) => {
      const off = engine.onEvent((e) => {
        if (e.type === 'turn.completed') {
          off()
          resolve()
        }
      })
    })

    await engine.sendTurn({ threadId: thread.id, text: '开始任务' })

    // Wait for question.requested
    await vi.waitFor(() => {
      expect(events.some((e) => e.type === 'question.requested')).toBe(true)
    })

    const reqEvent = events.find((e) => e.type === 'question.requested')
    expect(reqEvent?.type).toBe('question.requested')
    expect(reqEvent && reqEvent.type === 'question.requested' ? reqEvent.item.status : null).toBe(
      'waiting_question'
    )

    const resolvedOk = engine.resolveQuestion({
      threadId: thread.id,
      requestId: 'q-req-1',
      answers: [{ questionId: 'q1', optionIds: ['o1'] }]
    })
    expect(resolvedOk).toBe(true)

    await completion
    expect(capturedAnswers).toEqual([{ questionId: 'q1', optionIds: ['o1'] }])

    const transcript = engine.getThreadTranscript(thread.id)
    const assistantTurn = transcript?.turns.find((t) => t.role === 'assistant')
    expect(assistantTurn).toBeDefined()

    const toolItem = assistantTurn!.items.find((i) => i.kind === 'tool_call')
    expect(toolItem?.status).toBe('completed')

    const questionItem = assistantTurn!.items.find((i) => i.kind === 'question')
    expect(questionItem?.status).toBe('completed')
    expect((questionItem?.meta as unknown as QuestionRequestMeta).answerSummary).toEqual([
      { prompt: '处理方式', answerText: '方案 A' }
    ])

    await engine.dispose()
  })

  it('cancels pending questions when stopTurn is invoked', async () => {
    const dbPath = makeTempDb()
    const engine = new AgentChatEngine({ dbPath })
    const events: EngineStreamEvent[] = []
    engine.onEvent((e) => events.push(e))

    let capturedAnswers: QuestionAnswer[] | null | undefined

    const fakeAdapter: StructuredAgentAdapter = {
      providerId: 'antigravity',
      probe: async () => ({
        id: 'antigravity',
        name: 'Antigravity',
        command: 'agy',
        installed: true,
        executablePath: '/usr/bin/agy',
        version: '1.5.27',
        installHint: '',
        supportsImages: true,
        probedAt: Date.now()
      }),
      listModels: async () => [],
      disposeAll: async () => {},
      runTurn: async (req: AdapterRunTurnRequest) => {
        capturedAnswers = await new Promise<QuestionAnswer[] | null>((resolve) => {
          req.callbacks.onQuestionRequest(
            {
              requestId: 'q-stop-1',
              questions: [
                {
                  id: 'q1',
                  prompt: '确认？',
                  multiSelect: false,
                  options: [{ id: 'o1', label: '是' }]
                }
              ]
            },
            resolve
          )
        })
        return { nativeSessionId: null, usage: null, stopped: true }
      }
    }

    vi.spyOn((engine as unknown as { registry: { get: () => StructuredAgentAdapter } }).registry, 'get').mockReturnValue(
      fakeAdapter
    )

    const thread = engine.createThread({ provider: 'antigravity' })
    const completion = new Promise<void>((resolve) => {
      const off = engine.onEvent((e) => {
        if (e.type === 'turn.completed') {
          off()
          resolve()
        }
      })
    })

    await engine.sendTurn({ threadId: thread.id, text: '测试停止' })
    await vi.waitFor(() => {
      expect(events.some((e) => e.type === 'question.requested')).toBe(true)
    })

    await engine.stopTurn(thread.id)
    await completion

    expect(capturedAnswers).toBeNull()
    const resolvedEvent = events.find((e) => e.type === 'question.resolved')
    expect(resolvedEvent?.type).toBe('question.resolved')
    if (resolvedEvent?.type === 'question.resolved') {
      expect(resolvedEvent.item.status).toBe('cancelled')
    }

    await engine.dispose()
  })
})

describe('Adapter question protocol routing', () => {
  it('routes ACP elicitation/create and Antigravity interaction_* fallback to onQuestionRequest', async () => {
    const agyAdapter = new AcpAgentAdapter('antigravity')
    const peer = new AcpJsonRpcPeer(new PassThrough(), new PassThrough())
    const asked: QuestionRequestMeta[] = []

    ;(agyAdapter as unknown as { sessions: Map<string, unknown> }).sessions.set('t1', {
      child: {} as never,
      peer,
      sessionId: 's1',
      cwd: '/tmp',
      hasModelConfigOption: false,
      hasThoughtLevelOption: false,
      activeUsage: null,
      lastAppliedModel: null,
      lastAppliedEffort: null,
      toolTitles: new Map(),
      activeTurnCallbacks: {
        onTextDelta: () => {},
        onThinkingDelta: () => {},
        onToolCall: () => {},
        onApprovalRequest: () => {
          throw new Error('should not route question to onApprovalRequest')
        },
        onQuestionRequest: (meta: QuestionRequestMeta, reply: (a: QuestionAnswer[] | null) => void) => {
          asked.push(meta)
          reply([{ questionId: meta.questions[0]!.id, optionIds: [meta.questions[0]!.options[0]!.id] }])
        }
      }
    })

    const formReply = await (
      agyAdapter as unknown as {
        handleIncomingRequest: (t: string, m: string, p: unknown) => Promise<unknown>
      }
    ).handleIncomingRequest('t1', 'elicitation/create', {
      mode: 'form',
      message: 'The agent has a question.',
      requestedSchema: {
        properties: {
          choice: {
            type: 'string',
            title: '选哪个？',
            oneOf: [{ const: 'a', title: '选项 A' }]
          }
        },
        required: ['choice']
      }
    })
    expect(formReply).toEqual({ action: 'accept', content: { choice: 'a' } })

    const interactionReply = await (
      agyAdapter as unknown as {
        handleIncomingRequest: (t: string, m: string, p: unknown) => Promise<unknown>
      }
    ).handleIncomingRequest('t1', 'session/request_permission', {
      toolCall: { toolCallId: 'interaction_123', title: 'Proceed?' },
      options: [
        { optionId: 'yes', name: 'Yes', kind: 'allow_once' },
        { optionId: 'no', name: 'No', kind: 'reject_once' }
      ]
    })
    expect(interactionReply).toEqual({ outcome: { outcome: 'selected', optionId: 'yes' } })
    expect(asked).toHaveLength(2)

    peer.close()
  })

  it('routes cursor/ask_question and __ask_question_skip__ fallback to onQuestionRequest', async () => {
    const cursorAdapter = new AcpAgentAdapter('cursor')
    const peer = new AcpJsonRpcPeer(new PassThrough(), new PassThrough())

    ;(cursorAdapter as unknown as { sessions: Map<string, unknown> }).sessions.set('t2', {
      child: {} as never,
      peer,
      sessionId: 's2',
      cwd: '/tmp',
      hasModelConfigOption: false,
      hasThoughtLevelOption: false,
      activeUsage: null,
      lastAppliedModel: null,
      lastAppliedEffort: null,
      toolTitles: new Map(),
      activeTurnCallbacks: {
        onTextDelta: () => {},
        onThinkingDelta: () => {},
        onToolCall: () => {},
        onApprovalRequest: () => {
          throw new Error('should not route cursor question to onApprovalRequest')
        },
        onQuestionRequest: (meta: QuestionRequestMeta, reply: (a: QuestionAnswer[] | null) => void) => {
          reply([{ questionId: meta.questions[0]!.id, optionIds: [meta.questions[0]!.options[0]!.id] }])
        }
      }
    })

    const cursorReply = await (
      cursorAdapter as unknown as {
        handleIncomingRequest: (t: string, m: string, p: unknown) => Promise<unknown>
      }
    ).handleIncomingRequest('t2', 'cursor/ask_question', {
      title: 'Clarify',
      questions: [
        {
          id: 'db',
          prompt: 'Which DB?',
          allowMultiple: false,
          options: [
            { id: 'sqlite', label: 'SQLite' },
            { id: 'pg', label: 'Postgres' }
          ]
        }
      ]
    })
    expect(cursorReply).toEqual({
      outcome: {
        outcome: 'answered',
        answers: [{ questionId: 'db', selectedOptionIds: ['sqlite'] }]
      }
    })

    const fallbackReply = await (
      cursorAdapter as unknown as {
        handleIncomingRequest: (t: string, m: string, p: unknown) => Promise<unknown>
      }
    ).handleIncomingRequest('t2', 'session/request_permission', {
      toolCall: {
        toolCallId: 'c1',
        title: 'Question group',
        content: [{ type: 'content', content: { type: 'text', text: 'Continue with Vitest?' } }]
      },
      options: [
        { optionId: 'opt_vitest', name: 'Vitest', kind: 'allow_once' },
        { optionId: '__ask_question_skip__', name: 'Skip', kind: 'allow_once' }
      ]
    })
    expect(fallbackReply).toEqual({ outcome: { outcome: 'selected', optionId: 'opt_vitest' } })

    peer.close()
  })
})
