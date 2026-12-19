import { describe, expect, it } from 'vitest'
import {
  chatMarkdownBlocks,
  documentInfo,
  markdownForReading,
  wrapMarkdown
} from '../chat-markdown'

const tick = '```'
const sample = [
  '# 需求文档',
  '',
  '1. 接口',
  '   ```ts',
  '   interface Detail {}',
  '   ```',
  '',
  '## 验收',
  '```ts',
  'const x = 1',
  '```',
  '',
  '**回归兼容**'
].join('\n')

function docs(source: string, streaming = false) {
  return chatMarkdownBlocks(source, streaming).filter((block) => block.document)
}

describe('Markdown documents in chat', () => {
  it('recovers all 268 lines when the first example ends on line 111 of the reply', () => {
    const lines = Array.from({ length: 268 }, (_, i) => '说明 ' + (i + 1))
    lines[0] = '# 接口需求'
    for (const [start, end] of [
      [98, 106],
      [129, 186],
      [190, 210],
      [214, 233]
    ]) {
      const indent = start === 98 ? '   ' : ''
      lines[start - 1] = indent + '```ts'
      lines[end - 1] = indent + tick
    }
    lines[267] = '验收完毕'
    const raw = ['引导', '', '---', '', '```markdown', ...lines, tick].join('\n')
    const [doc] = docs(raw)
    expect(doc.content).toBe(lines.join('\n'))
    expect(markdownForReading(raw)).toEqual({ title: '接口需求', content: doc.content })
    expect(documentInfo(doc.content)).toMatchObject({ lines: 268, examples: 4 })
    expect(chatMarkdownBlocks(raw).at(-1)).toEqual(doc)
    const partial = raw.split('\n').slice(0, 111).join('\n')
    expect(docs(partial, true)[0]).toMatchObject({ pending: true, key: doc.key })
    expect(docs(partial.slice(0, partial.indexOf('```ts') + 3), true)[0]?.pending).toBe(true)
  })

  it('keeps nested examples in the same document with surrounding prose outside', () => {
    const reply = ['引导', '```markdown', sample, tick, '结语'].join('\n')
    const blocks = chatMarkdownBlocks(reply)
    expect(blocks.map((b) => b.content)).toEqual(['引导', sample, '结语'])
    expect(blocks[1]?.document).toBe(true)
    expect(markdownForReading(reply).content).toEqual('引导\n' + sample + '\n\n结语')
    expect(documentInfo(sample)).toMatchObject({ title: '需求文档', headings: 2, examples: 2 })
    expect(reply.slice(blocks[1]!.startOffset)).toMatch(/^```markdown/)
  })

  it('keeps the same card for every split of the inner fences and the closing marker', () => {
    const start = '开头\n```md\n'
    const reply = start + sample + '\n' + tick
    const key = docs(start, true)[0]!.key
    for (let offset = start.length; offset <= reply.length; offset++) {
      const blocks = chatMarkdownBlocks(reply.slice(0, offset), true)
      expect(blocks).toHaveLength(2)
      expect(blocks[1]).toMatchObject({ key, document: true })
    }
    expect(docs(reply, true)[0]?.content).toBe(sample)
    expect(docs(reply)[0]?.content).toBe(sample)
    expect(docs(start + sample)[0]?.content).toBe(sample)
  })

  it.each(['````markdown', '~~~MD', '~~~ markdown', '``` MD'])(
    'supports %s and preserves whitespace',
    (open) => {
      const body = '\r\n' + sample.replaceAll('\n', '\r\n') + '  \r\n'
      const close = open.match(/^[`~]+/)![0]
      expect(docs([open, body, close].join('\r\n'))[0]?.content).toBe(body)
    }
  )

  it('keeps adjacent documents, code samples and deliberately quoted Markdown separate', () => {
    const input = ['```md', '# A', tick, '```ts', '1', tick, '~~~markdown', '# B', '~~~'].join('\n')
    expect(docs(input).map((b) => b.content)).toEqual(['# A', '# B'])
    expect(docs(['````text', '```md', '# Demo', tick, '````'].join('\n'))).toEqual([])
    expect(docs('> ```markdown\n> quote\n> ```')).toEqual([])
    expect(docs('```mdx\nx\n```')).toEqual([])
    expect(docs('```markdown\n# A\n```\n\n```\nordinary\n```')).toHaveLength(1)
  })

  it('wraps a document with a fence longer than all internal backtick runs', () => {
    const body = '````ts\n1\n````'
    expect(wrapMarkdown(body)).toEqual('`````markdown\n' + body + '\n`````')
    expect(docs(wrapMarkdown(body))[0]?.content).toBe(body)
  })
})
