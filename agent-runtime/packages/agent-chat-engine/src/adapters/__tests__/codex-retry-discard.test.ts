import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentChatEngine } from '../../engine.js'
import type { EngineStreamEvent } from '../../types.js'
import type { StructuredAgentAdapter } from '../adapter-contract.js'
import { CodexOpenTextItems } from '../codex/codex-open-text-items.js'
import { ProviderRegistry } from '../provider-registry.js'

describe('Codex retry draft discard (T12.3, AC-29)', () => {
  const tempDirs: string[] = []
  const makeDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'wb-codex-retry-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    vi.restoreAllMocks()
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('tracks open items, preserves completed items, and only discards abandoned drafts when next attempt outputs', () => {
    const tracker = new CodexOpenTextItems()

    // Completed item must NOT be discarded by later retry
    tracker.note('msg_done', 'agentMessage')
    tracker.complete('msg_done')

    // Open draft + open plan item abandoned on willRetry
    tracker.note('msg_draft_1', 'agentMessage')
    tracker.note('plan_draft_1', 'plan')
    tracker.markAbandoned()

    // No output yet -> nothing consumed
    expect(tracker.hasOpen('msg_draft_1')).toBe(true)
    expect(tracker.hasOpen('plan_draft_1')).toBe(true)

    // Next attempt outputs msg_draft_2 -> both abandoned items are discarded; completed item untouched
    const discards = tracker.consumeDiscardsForOutput('msg_draft_2', 'agentMessage')
    expect(discards.map((d) => d.itemId).sort()).toEqual(['msg_draft_1', 'plan_draft_1'])
    expect(tracker.hasOpen('msg_draft_1')).toBe(false)
    expect(tracker.hasOpen('plan_draft_1')).toBe(false)
  })

  it('removes retried draft text and plan items from engine DB and emits item.deleted (AC-29)', async () => {
    const dir = makeDir()
    const mockAdapter: StructuredAgentAdapter = {
      providerId: 'codex',
      probe: async () => ({
        id: 'codex',
        name: 'Codex',
        command: 'codex',
        installed: true,
        executablePath: '/mock',
        version: '1.0.0',
        installHint: '',
        supportsImages: true,
        probedAt: 0
      }),
      listModels: async () => [],
      runTurn: async (req) => {
        // Attempt 1 partial text & plan draft
        req.callbacks.onTextDelta('半截重试前草稿', { streamId: 'item_1' })
        req.callbacks.onPlanUpdate?.({
          source: 'codex_plan_item',
          planId: 'plan_1',
          markdown: '# 半截计划'
        })
        // Retry succeeds with new output -> discard old streamIds
        req.callbacks.onDiscardText?.(['item_1', 'plan_1'])
        req.callbacks.onTextDelta('最终完整回复', { streamId: 'item_2' })
        req.callbacks.onPlanUpdate?.({
          source: 'codex_plan_item',
          planId: 'plan_2',
          markdown: '# 完整计划\n- [ ] T1'
        })
        return { nativeSessionId: null, usage: null, stopped: false }
      },
      disposeAll: async () => {}
    }

    const dbPath = join(dir, 'retry.db')
    vi.spyOn(ProviderRegistry.prototype, 'get').mockReturnValue(mockAdapter)
    const engine = new AgentChatEngine({ dbPath })
    const deleted: string[] = []
    engine.onEvent((ev: EngineStreamEvent) => {
      if (ev.type === 'item.deleted') deleted.push(ev.itemId)
    })

    const thread = engine.createThread({ provider: 'codex' })
    const { assistantTurnId } = await engine.sendTurn({ threadId: thread.id, text: '测试重试' })
    await new Promise((r) => setTimeout(r, 40))

    const turn = engine
      .getThreadTranscript(thread.id)!
      .turns.find((t) => t.id === assistantTurnId)!
    const texts = turn.items.filter((i) => i.kind === 'text').map((i) => i.text)
    const plans = turn.items.filter((i) => i.kind === 'plan').map((i) => i.plan?.markdown)

    expect(texts).toEqual(['最终完整回复'])
    expect(plans).toEqual(['# 完整计划\n- [ ] T1'])
    expect(deleted.length).toBe(2)

    await engine.dispose()
  })

  it('does NOT discard draft when willRetry occurs without any subsequent output', async () => {
    const dir = makeDir()
    const mockAdapter: StructuredAgentAdapter = {
      providerId: 'codex',
      probe: async () => ({
        id: 'codex',
        name: 'Codex',
        command: 'codex',
        installed: true,
        executablePath: '/mock',
        version: '1.0.0',
        installHint: '',
        supportsImages: true,
        probedAt: 0
      }),
      listModels: async () => [],
      runTurn: async (req) => {
        req.callbacks.onTextDelta('仅此一段输出', { streamId: 'item_only' })
        // willRetry occurred, but no new attempt output ever arrived -> onDiscardText is never called
        return { nativeSessionId: null, usage: null, stopped: false }
      },
      disposeAll: async () => {}
    }

    const dbPath = join(dir, 'retry-no-output.db')
    vi.spyOn(ProviderRegistry.prototype, 'get').mockReturnValue(mockAdapter)
    const engine = new AgentChatEngine({ dbPath })
    const thread = engine.createThread({ provider: 'codex' })
    const { assistantTurnId } = await engine.sendTurn({ threadId: thread.id, text: '无后续输出' })
    await new Promise((r) => setTimeout(r, 40))

    const turn = engine
      .getThreadTranscript(thread.id)!
      .turns.find((t) => t.id === assistantTurnId)!
    expect(turn.items.filter((i) => i.kind === 'text').map((i) => i.text)).toEqual(['仅此一段输出'])

    await engine.dispose()
  })
})
