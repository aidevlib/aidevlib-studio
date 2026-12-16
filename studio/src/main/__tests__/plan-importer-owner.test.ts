import { describe, expect, it } from 'vitest'
import {
  extractLeadOwnerMarker,
  parsePlanMarkdown,
  parseTaskOwnerValue
} from '../services/plan-importer'

describe('plan-importer lead owner recognition (AC-01)', () => {
  it('strips title markers and records owner=lead', () => {
    expect(extractLeadOwnerMarker('契约层扩展（主控端）')).toEqual({ text: '契约层扩展', owner: 'lead' })
    expect(extractLeadOwnerMarker('[主控端] 共享包')).toEqual({ text: '共享包', owner: 'lead' })
    expect(extractLeadOwnerMarker('【主控】底座')).toEqual({ text: '底座', owner: 'lead' })
    expect(extractLeadOwnerMarker('Shared (lead)')).toEqual({ text: 'Shared', owner: 'lead' })
    expect(extractLeadOwnerMarker('普通任务（P1）')).toEqual({ text: '普通任务（P1）' })
  })

  it('parses owner field values', () => {
    expect(parseTaskOwnerValue('主控端')).toBe('lead')
    expect(parseTaskOwnerValue('`lead`')).toBe('lead')
    expect(parseTaskOwnerValue('coordinator')).toBe('lead')
    expect(parseTaskOwnerValue('实施端')).toBe('implementer')
    expect(parseTaskOwnerValue('someone')).toBeNull()
  })

  it('recognizes all four title markers and both owner sub-items in checklist plans', () => {
    const md = [
      '---',
      'plan_format: 3',
      '---',
      '# Demo',
      '',
      '## 1. 任务包',
      '- [ ] T0 契约层与测试底座（主控端）',
      '  - 修改：`packages/api/a.ts`',
      '- [ ] T1 [主控端] 共享组件',
      '  - 修改：`packages/ui/b.ts`',
      '- [ ] T2 【主控端】迁移脚本',
      '- [ ] T3 (主控端) 文档',
      '- [ ] T4 结构化字段负责',
      '  - 负责：主控端',
      '- [ ] T5 Owner field',
      '  - owner: lead',
      '- [ ] T6 [auth] 普通实施任务',
      '  - 依赖：T0',
      '- [ ] T7 标题标记但字段覆盖（主控端）',
      '  - 负责：实施端'
    ].join('\n')
    const parsed = parsePlanMarkdown(md, { sourcePath: '.coding/plans/demo-impl.md' })
    const byCode = new Map(parsed.tasks.map((t) => [t.code, t]))

    for (const code of ['T0', 'T1', 'T2', 'T3', 'T4', 'T5']) {
      const task = byCode.get(code)
      expect(task, code).toBeDefined()
      expect(task!.owner, code).toBe('lead')
      expect(task!.title, code).not.toMatch(/主控/)
      expect(task!.moduleTag, code).not.toBe('主控端')
    }
    expect(byCode.get('T1')!.title).toBe('共享组件')
    expect(byCode.get('T6')!.owner).toBeUndefined()
    expect(byCode.get('T6')!.moduleTag).toBe('auth')
    expect(byCode.get('T7')!.owner).toBeUndefined()
  })
})
