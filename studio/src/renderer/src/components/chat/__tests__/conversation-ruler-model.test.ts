import { describe, expect, it } from 'vitest'
import type { TurnItemRecord } from '@aidevlib/agent-chat-engine'
import type { TurnShell } from '@/store/workbench-store'
import {
  MAX_TICK_GAP_PX,
  MIN_TICK_GAP_PX,
  buildRulerMarks,
  computeRulerTickGap,
  deriveMarkTitle,
  markdownToPlainSummary,
  summarizeReply
} from '../conversation-ruler-model'

function turn(partial: Partial<TurnShell> & Pick<TurnShell, 'id' | 'role'>): TurnShell {
  return {
    threadId: 't1',
    seq: 0,
    provider: null,
    modelId: null,
    effort: null,
    status: 'completed',
    userText: null,
    attachments: [],
    durationMs: null,
    usage: null,
    createdAt: 0,
    completedAt: null,
    itemIds: [],
    ...partial
  }
}

describe('buildRulerMarks', () => {
  it('creates one mark per user turn paired with the following assistant turn', () => {
    const marks = buildRulerMarks([
      turn({ id: 'u1', role: 'user', userText: '第一个问题' }),
      turn({ id: 'a1', role: 'assistant' }),
      turn({ id: 's1', role: 'system' }),
      turn({ id: 'u2', role: 'user', userText: '第二个问题' }),
      turn({ id: 'a2', role: 'assistant', status: 'streaming' }),
      turn({ id: 'a2b', role: 'assistant' }),
      turn({ id: 'u3', role: 'user', userText: '第三个' })
    ])
    expect(marks).toEqual([
      { turnId: 'u1', index: 1, title: '第一个问题', replyTurnId: 'a1', replyStreaming: false },
      { turnId: 'u2', index: 2, title: '第二个问题', replyTurnId: 'a2', replyStreaming: true },
      { turnId: 'u3', index: 3, title: '第三个', replyTurnId: null, replyStreaming: false }
    ])
  })
})

describe('deriveMarkTitle', () => {
  it('uses the first non-empty line and truncates long text', () => {
    expect(deriveMarkTitle({ userText: '\n  标题行  \n正文', attachments: [] })).toBe('标题行')
    const long = '一'.repeat(40)
    expect(deriveMarkTitle({ userText: long, attachments: [] })).toBe(`${'一'.repeat(28)}…`)
  })

  it('falls back to attachment names', () => {
    const attachments = [
      { id: 'a', kind: 'image', name: 'shot.png' },
      { id: 'b', kind: 'file', name: 'x.ts' }
    ] as TurnShell['attachments']
    expect(deriveMarkTitle({ userText: '', attachments })).toBe('[图片] shot.png 等 2 个')
  })
})

describe('markdownToPlainSummary', () => {
  it('strips common markdown syntax and code blocks', () => {
    const md = '## 结论\n\n- 使用 **`no-scrollbar`** 类\n- 见 [文档](https://x.y)\n\n```ts\nconst a = 1\n```\n完成'
    expect(markdownToPlainSummary(md)).toBe('结论 使用 no-scrollbar 类 见 文档 完成')
  })
})

describe('summarizeReply', () => {
  it('joins only text items', () => {
    const items: Record<string, Partial<TurnItemRecord>> = {
      i1: { kind: 'thinking', text: '思考中' },
      i2: { kind: 'text', text: '这是回复' }
    }
    expect(summarizeReply(['i1', 'i2', 'missing'], (id) => items[id] as TurnItemRecord | undefined)).toBe('这是回复')
  })
})

describe('computeRulerTickGap', () => {
  it('returns an even integer clamped between MIN_TICK_GAP_PX and MAX_TICK_GAP_PX', () => {
    expect(computeRulerTickGap(0, 10)).toBe(MAX_TICK_GAP_PX)
    expect(computeRulerTickGap(600, 0)).toBe(MAX_TICK_GAP_PX)
    expect(computeRulerTickGap(800, 10)).toBe(MAX_TICK_GAP_PX)

    const mid = computeRulerTickGap(379, 45)
    expect(mid).toBe(8)
    expect(mid % 2).toBe(0)

    const dense = computeRulerTickGap(400, 100)
    expect(dense).toBe(MIN_TICK_GAP_PX)
    expect(dense % 2).toBe(0)
  })
})
