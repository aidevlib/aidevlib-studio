import { describe, expect, it } from 'vitest'
import type { TurnItemRecord } from '@aidevlib/agent-chat-engine'
import { composeAssistantMarkdown } from '../NativePlanCard'

function makeItem(partial: Partial<TurnItemRecord> & { id: string; kind: TurnItemRecord['kind'] }): TurnItemRecord {
  return {
    turnId: 'turn_1',
    seq: 1,
    status: 'completed',
    text: '',
    meta: null,
    updatedAt: 1000,
    ...partial
  }
}

describe('composeAssistantMarkdown (AC-06)', () => {
  it('appends claude_exit_plan and codex_plan_item markdown without duplicating existing text', () => {
    const planMd = '# 完整实施计划\n\n- [ ] 修改 `src/a.ts`'
    const items: TurnItemRecord[] = [
      makeItem({ id: 'i1', kind: 'text', text: '我已整理好计划如下：' }),
      makeItem({
        id: 'i2',
        kind: 'plan',
        text: planMd,
        plan: { source: 'claude_exit_plan', markdown: planMd }
      }),
      makeItem({
        id: 'i3',
        kind: 'plan',
        text: planMd,
        plan: { source: 'codex_plan_item', markdown: planMd }
      })
    ]

    const result = composeAssistantMarkdown(items)
    expect(result).toContain('我已整理好计划如下：')
    expect(result.split('# 完整实施计划').length - 1).toBe(1)
  })

  it('does not append non-document todo/progress plan entries as markdown body', () => {
    const items: TurnItemRecord[] = [
      makeItem({ id: 'i1', kind: 'text', text: '正在执行中' }),
      makeItem({
        id: 'i2',
        kind: 'plan',
        text: '- [x] Step 1',
        plan: { source: 'acp_plan', entries: [{ text: 'Step 1', status: 'completed' }] }
      })
    ]
    expect(composeAssistantMarkdown(items)).toBe('正在执行中')
  })
})
