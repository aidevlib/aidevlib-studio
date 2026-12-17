import { describe, expect, it } from 'vitest'
import type { ToolCallMeta, TurnItemRecord, TurnItemStatus } from '@aidevlib/agent-chat-engine'
import { buildProcessGroupSummary, formatThinkingDuration } from '../process-group-summary'

function makeThinking(
  id: string,
  opts: { durationMs?: number; text?: string; status?: TurnItemStatus } = {}
): TurnItemRecord {
  return {
    id,
    turnId: 'turn-1',
    seq: 0,
    kind: 'thinking',
    status: opts.status ?? 'completed',
    text: opts.text ?? '思考内容',
    meta: opts.durationMs !== undefined ? { durationMs: opts.durationMs } : {},
    updatedAt: 0
  }
}

function makeTool(
  id: string,
  opts: {
    kind?: ToolCallMeta['kind']
    title?: string
    status?: TurnItemStatus
  } = {}
): TurnItemRecord {
  return {
    id,
    turnId: 'turn-1',
    seq: 0,
    kind: 'tool_call',
    status: opts.status ?? 'completed',
    text: opts.title ?? id,
    meta: {
      toolName: 'Tool',
      title: opts.title ?? id,
      kind: opts.kind ?? 'other'
    },
    updatedAt: 0
  }
}

describe('formatThinkingDuration', () => {
  it('formats sub-second, decimal seconds, integer seconds, and minutes', () => {
    expect(formatThinkingDuration(400)).toBe('1 秒')
    expect(formatThinkingDuration(5000)).toBe('5 秒')
    expect(formatThinkingDuration(12400)).toBe('12.4 秒')
    expect(formatThinkingDuration(60000)).toBe('1 分')
    expect(formatThinkingDuration(94300)).toBe('1 分 34 秒')
  })
})

describe('buildProcessGroupSummary', () => {
  it('degrades to thinking-only summary when there are no tool calls', () => {
    expect(buildProcessGroupSummary([makeThinking('t1', { durationMs: 5000 })])).toEqual({
      label: '已思考 5 秒',
      errorLabel: null,
      isLive: false,
      errorCount: 0,
      hasExpandableContent: true
    })

    expect(
      buildProcessGroupSummary([makeThinking('t2', { durationMs: 2000, text: '   ' })])
    ).toEqual({
      label: '已思考 2 秒',
      errorLabel: null,
      isLive: false,
      errorCount: 0,
      hasExpandableContent: false
    })
  })

  it('combines thinking duration with a single tool category', () => {
    const summary = buildProcessGroupSummary([
      makeThinking('t1', { durationMs: 12400 }),
      makeTool('r1', { kind: 'read' }),
      makeTool('r2', { kind: 'read' }),
      makeTool('r3', { kind: 'read' })
    ])
    expect(summary).toEqual({
      label: '已思考 12.4 秒 · 读取 3 个文件',
      errorLabel: null,
      isLive: false,
      errorCount: 0,
      hasExpandableContent: true
    })
  })

  it('sums multiple thinking segments and joins 2 tool categories in first-seen order', () => {
    const summary = buildProcessGroupSummary([
      makeThinking('t1', { durationMs: 1400 }),
      makeTool('r1', { kind: 'read' }),
      makeThinking('t2', { durationMs: 5500 }),
      makeTool('e1', { kind: 'execute' }),
      makeTool('r2', { kind: 'read' }),
      makeThinking('t3', { durationMs: 2500 }),
      makeTool('e2', { kind: 'execute' }),
      makeTool('e3', { kind: 'execute' })
    ])
    expect(summary).toEqual({
      label: '已思考 9.4 秒 · 读取 2 个文件、执行 3 条命令',
      errorLabel: null,
      isLive: false,
      errorCount: 0,
      hasExpandableContent: true
    })
  })

  it('converges 3 or more tool categories into total count with optional edit hint', () => {
    const withoutEdits = buildProcessGroupSummary([
      makeThinking('t1', { durationMs: 8000 }),
      makeTool('r1', { kind: 'read' }),
      makeTool('s1', { kind: 'search' }),
      makeTool('e1', { kind: 'execute' })
    ])
    expect(withoutEdits.label).toBe('已思考 8 秒 · 完成 3 项操作')

    const withEdits = buildProcessGroupSummary([
      makeThinking('t1', { durationMs: 8000 }),
      makeTool('r1', { kind: 'read' }),
      makeTool('s1', { kind: 'search' }),
      makeTool('w1', { kind: 'edit' }),
      makeTool('w2', { kind: 'edit' })
    ])
    expect(withEdits.label).toBe('已思考 8 秒 · 完成 4 项操作（含 2 处修改）')
  })

  it('surfaces error count when settled and handles tools-only groups', () => {
    const summary = buildProcessGroupSummary([
      makeTool('e1', { kind: 'execute' }),
      makeTool('e2', { kind: 'execute', status: 'error' })
    ])
    expect(summary).toEqual({
      label: '执行 2 条命令',
      errorLabel: '1 项异常',
      isLive: false,
      errorCount: 1,
      hasExpandableContent: true
    })
  })

  it('formats live streaming thinking and live running tool states', () => {
    expect(
      buildProcessGroupSummary([makeThinking('t1', { status: 'streaming' })])
    ).toEqual({
      label: '正在思考…',
      errorLabel: null,
      isLive: true,
      errorCount: 0,
      hasExpandableContent: true
    })

    expect(
      buildProcessGroupSummary([
        makeTool('r1', { kind: 'read' }),
        makeTool('r2', { kind: 'read' }),
        makeTool('r3', { kind: 'read' }),
        makeThinking('t2', { status: 'streaming' })
      ])
    ).toEqual({
      label: '正在思考… · 已完成 3 项',
      errorLabel: null,
      isLive: true,
      errorCount: 0,
      hasExpandableContent: true
    })

    expect(
      buildProcessGroupSummary([
        makeTool('r1', { kind: 'read' }),
        makeTool('s1', { kind: 'search' }),
        makeTool('e1', { kind: 'execute', title: 'grep foo', status: 'running' })
      ])
    ).toEqual({
      label: '正在执行: grep foo · 已完成 2 项',
      errorLabel: null,
      isLive: true,
      errorCount: 0,
      hasExpandableContent: true
    })
  })
})
