import { describe, expect, it } from 'vitest'
import {
  cleanHeadingInlineMarkdown,
  extractMarkdownHeadings,
  stripMarkdownFrontmatter
} from '../markdown-toc'

describe('stripMarkdownFrontmatter', () => {
  it('strips leading YAML frontmatter and preserves markdown body', () => {
    const md = [
      '---',
      'plan_format: 3',
      'handoff_status: contract_frozen',
      'spec:',
      '  - docs/规格/workflow/流程引擎与编排.md',
      '---',
      '',
      '# WF-PRO-2 自动审批',
      '',
      '## 1. 目标'
    ].join('\n')

    const res = stripMarkdownFrontmatter(md)
    expect(res.frontmatter).toContain('plan_format: 3')
    expect(res.frontmatter).toContain('handoff_status: contract_frozen')
    expect(res.body.trimStart().startsWith('# WF-PRO-2 自动审批')).toBe(true)
  })

  it('keeps non-frontmatter horizontal rules untouched', () => {
    const md = ['# 标题', '', '---', '', '## 第一节'].join('\n')
    const res = stripMarkdownFrontmatter(md)
    expect(res.frontmatter).toBeNull()
    expect(res.body).toBe(md)
  })
})

describe('extractMarkdownHeadings', () => {
  it('extracts H1-H4 headings, ignores H5+ and fenced code blocks, and cleans inline markdown', () => {
    const md = [
      '---',
      'title: Spec',
      '---',
      '# **WF-PRO-2** 自动审批 `SLA` 升级 #',
      '',
      '## 1. [目标](https://example.com)与范围',
      '',
      '```bash',
      '# 这是 bash 注释，不应进入目录',
      '## 也不是标题',
      '```',
      '',
      '### 1.1 *核心*能力',
      '#### 1.1.1 细节 ~~已废弃~~',
      '##### 1.1.1.1 五级标题忽略',
      '',
      '~~~ts',
      '# 另一个围栏注释',
      '~~~',
      '',
      '## 2. 验收标准'
    ].join('\n')

    expect(extractMarkdownHeadings(md)).toEqual([
      { index: 0, level: 1, text: 'WF-PRO-2 自动审批 SLA 升级' },
      { index: 1, level: 2, text: '1. 目标与范围' },
      { index: 2, level: 3, text: '1.1 核心能力' },
      { index: 3, level: 4, text: '1.1.1 细节 已废弃' },
      { index: 4, level: 2, text: '2. 验收标准' }
    ])
  })

  it('cleans inline formatting properly', () => {
    expect(cleanHeadingInlineMarkdown('**粗体** 与 `code` 及 [链接](foo) ###')).toBe(
      '粗体 与 code 及 链接'
    )
  })
})
