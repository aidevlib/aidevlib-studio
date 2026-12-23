import { describe, expect, it } from 'vitest'
import type { ToolCallMeta, TurnItemRecord } from '@aidevlib/agent-chat-engine'
import {
  canStopSubagent,
  flattenSubagentSteps,
  layoutTurnItems,
  prunePendingStops,
  subagentDetailLine,
  subagentFacts,
  subagentStatusLabel
} from '../subagent-view-model'

function tool(id: string, meta: Partial<ToolCallMeta>): TurnItemRecord {
  return {
    id,
    turnId: 'turn',
    seq: 0,
    kind: 'tool_call',
    status: 'completed',
    text: meta.title ?? id,
    meta: { toolName: 'Tool', title: id, ...meta } as unknown as Record<string, unknown>,
    updatedAt: 0
  }
}

function text(id: string): TurnItemRecord {
  return { id, turnId: 'turn', seq: 0, kind: 'text', status: 'completed', text: id, meta: null, updatedAt: 0 }
}

function thinking(id: string): TurnItemRecord {
  return { id, turnId: 'turn', seq: 0, kind: 'thinking', status: 'completed', text: id, meta: { durationMs: 1200 }, updatedAt: 0 }
}

function singleItem(id: string, kind: 'approval' | 'question' | 'error'): TurnItemRecord {
  return { id, turnId: 'turn', seq: 0, kind, status: 'completed', text: id, meta: null, updatedAt: 0 }
}

describe('layoutTurnItems', () => {
  it('pulls subagent calls out of the main flow and never folds a spawn into a process group', () => {
    const items = new Map<string, TurnItemRecord>([
      ['t1', text('t1')],
      ['bash', tool('bash', { toolCallId: 'b' })],
      ['spawn', tool('spawn', { toolCallId: 'tu1', toolName: 'Agent', subagent: { status: 'running' } })],
      ['read', tool('read', { toolCallId: 'r' })],
      ['child1', tool('child1', { toolCallId: 'c1', parentToolUseId: 'tu1' })],
      ['grep', tool('grep', { toolCallId: 'g' })],
      ['child2', tool('child2', { toolCallId: 'c2', parentToolUseId: 'tu1' })]
    ])
    const layout = layoutTurnItems([...items.keys()], (id) => items.get(id))
    expect(layout.segments).toEqual([
      { type: 'single', id: 't1', kind: 'text' },
      { type: 'process_group', ids: ['bash'] },
      { type: 'subagent', id: 'spawn', toolUseId: 'tu1' },
      // The hidden child does not break up the main agent's consecutive calls.
      { type: 'process_group', ids: ['read', 'grep'] }
    ])
    expect(layout.childrenByParent.get('tu1')).toEqual(['child1', 'child2'])
  })

  it('merges alternating thinking and tool_call items into one process_group in arrival order', () => {
    const items = new Map<string, TurnItemRecord>([
      ['th1', thinking('th1')],
      ['bash', tool('bash', { toolCallId: 'b1' })],
      ['th2', thinking('th2')],
      ['read', tool('read', { toolCallId: 'r1' })],
      ['child', tool('child', { toolCallId: 'c1', parentToolUseId: 'tu_bg' })],
      ['th3', thinking('th3')],
      ['answer', text('answer')]
    ])
    const layout = layoutTurnItems([...items.keys()], (id) => items.get(id))
    expect(layout.segments).toEqual([
      { type: 'process_group', ids: ['th1', 'bash', 'th2', 'read', 'th3'] },
      { type: 'single', id: 'answer', kind: 'text' }
    ])
  })

  it('breaks process_group on text, approval, question, error, and subagent boundaries', () => {
    const items = new Map<string, TurnItemRecord>([
      ['th1', thinking('th1')],
      ['read', tool('read', { toolCallId: 'r1' })],
      ['q1', singleItem('q1', 'question')],
      ['th2', thinking('th2')],
      ['ap1', singleItem('ap1', 'approval')],
      ['edit', tool('edit', { toolCallId: 'e1' })],
      ['err1', singleItem('err1', 'error')],
      ['th3', thinking('th3')]
    ])
    const layout = layoutTurnItems([...items.keys()], (id) => items.get(id))
    expect(layout.segments).toEqual([
      { type: 'process_group', ids: ['th1', 'read'] },
      { type: 'single', id: 'q1', kind: 'question' },
      { type: 'process_group', ids: ['th2'] },
      { type: 'single', id: 'ap1', kind: 'approval' },
      { type: 'process_group', ids: ['edit'] },
      { type: 'single', id: 'err1', kind: 'error' },
      { type: 'process_group', ids: ['th3'] }
    ])
  })

  it('folds a standalone thinking item into its own process_group', () => {
    const items = new Map<string, TurnItemRecord>([
      ['th1', thinking('th1')],
      ['answer', text('answer')]
    ])
    const layout = layoutTurnItems([...items.keys()], (id) => items.get(id))
    expect(layout.segments).toEqual([
      { type: 'process_group', ids: ['th1'] },
      { type: 'single', id: 'answer', kind: 'text' }
    ])
  })

  it('nests a subagent spawned by a subagent one level deeper and survives cycles', () => {
    const items = new Map<string, TurnItemRecord>([
      ['inner', tool('inner', { toolCallId: 'tu2', parentToolUseId: 'tu1', subagent: { status: 'running' } })],
      ['innerStep', tool('innerStep', { toolCallId: 'x', parentToolUseId: 'tu2' })],
      ['outerStep', tool('outerStep', { toolCallId: 'y', parentToolUseId: 'tu1' })],
      ['loop', tool('loop', { toolCallId: 'tu1', parentToolUseId: 'tu2' })]
    ])
    const { childrenByParent } = layoutTurnItems([...items.keys()], (id) => items.get(id))
    const steps = flattenSubagentSteps('tu1', childrenByParent, (id) => items.get(id))
    expect(steps).toEqual([
      { id: 'inner', depth: 0 },
      { id: 'innerStep', depth: 1 },
      { id: 'loop', depth: 1 },
      { id: 'outerStep', depth: 0 }
    ])
  })
})

describe('subagent row text', () => {
  it('describes what a running subagent is doing, falling back gracefully', () => {
    expect(subagentDetailLine({ status: 'running' })).toBe('正在启动…')
    expect(subagentDetailLine({ status: 'running', lastToolName: 'Read' })).toBe('正在使用 Read')
    expect(subagentDetailLine({ status: 'running', lastToolName: 'Read', activity: 'Reading engine.ts' })).toBe(
      'Reading engine.ts'
    )
    expect(subagentStatusLabel({ status: 'running', isBackgrounded: true }).label).toBe('后台运行中')
  })

  it('says how a subagent ended', () => {
    expect(subagentDetailLine({ status: 'completed' }, '## Fixed\n- 3 links')).toBe('Fixed')
    expect(subagentDetailLine({ status: 'completed', summary: 'Links fixed' }, 'x')).toBe('Links fixed')
    expect(subagentDetailLine({ status: 'failed', endReason: 'boom' })).toBe('boom')
    expect(subagentDetailLine({ status: 'interrupted', endReason: '本轮对话被停止' })).toBe('本轮对话被停止')
    expect(subagentStatusLabel({ status: 'interrupted' })).toEqual({ label: '已中断', tone: 'warning' })
  })

  it('lists model, tool count, tokens and duration', () => {
    expect(
      subagentFacts({ status: 'completed', model: 'claude-haiku-4-5', toolUses: 7, totalTokens: 18_200, durationMs: 75_000 })
    ).toEqual(['claude-haiku-4-5', '7 次工具调用', expect.stringContaining('tokens'), '1 分 15 秒'])
  })
})

describe('stop affordances', () => {
  it('only offers Stop for a running background subagent with a task id while the turn runs', () => {
    const live = { status: 'running' as const, isBackgrounded: true, taskId: 't1' }
    expect(canStopSubagent(live, true)).toBe(true)
    expect(canStopSubagent(live, false)).toBe(false)
    expect(canStopSubagent({ ...live, isBackgrounded: false }, true)).toBe(false)
    expect(canStopSubagent({ ...live, taskId: undefined }, true)).toBe(false)
    expect(canStopSubagent({ ...live, status: 'completed' }, true)).toBe(false)
  })

  it('keeps a stop pending until that task leaves the roster', () => {
    const pending = new Set(['t1', 't2'])
    expect([...prunePendingStops(pending, [{ taskId: 't2', taskType: 'local_agent', description: '' }])]).toEqual(['t2'])
  })

  it('skips whitespace-only text items so consecutive tool calls stay in one process group and strips ANSI in subagent detail', () => {
    const items = new Map<string, { id: string; turnId: string; seq: number; kind: 'tool_call' | 'text'; status: 'completed'; text: string; meta: Record<string, unknown> | null; updatedAt: number }>([
      ['c1', { id: 'c1', turnId: 't1', seq: 1, kind: 'tool_call', status: 'completed', text: 'Read', meta: { toolCallId: 'tc1', toolName: 'Read', title: 'Read' }, updatedAt: 1 }],
      ['ws', { id: 'ws', turnId: 't1', seq: 2, kind: 'text', status: 'completed', text: '  \n\t\n', meta: null, updatedAt: 2 }],
      ['c2', { id: 'c2', turnId: 't1', seq: 3, kind: 'tool_call', status: 'completed', text: 'Edit', meta: { toolCallId: 'tc2', toolName: 'Edit', title: 'Edit' }, updatedAt: 3 }]
    ])
    const layout = layoutTurnItems(['c1', 'ws', 'c2'], (id) => items.get(id))
    expect(layout.segments).toEqual([{ type: 'process_group', ids: ['c1', 'c2'] }])

    expect(subagentDetailLine({ status: 'completed' }, '\u001b[32mPASS\u001b[0m all checks')).toBe('PASS all checks')
  })
})
