import { describe, expect, it } from 'vitest'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import { remarkSafeBr } from '../remark-safe-br'

interface AstNode {
  type: string
  value?: string
  children?: AstNode[]
}

function collectTypes(node: AstNode, types: string[] = []): string[] {
  types.push(node.type)
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      collectTypes(child, types)
    }
  }
  return types
}

function runPipeline(md: string): AstNode {
  const processor = unified().use(remarkParse).use(remarkGfm).use(remarkSafeBr)
  const parsed = processor.parse(md)
  return processor.runSync(parsed) as AstNode
}

describe('remarkSafeBr', () => {
  it('converts <br> and <br/> inside GFM table cells into MDAST break nodes', () => {
    const md = [
      '| Agent | 方案 |',
      '| --- | --- |',
      '| Antigravity | 第一行<br>第二行<br/>第三行 |'
    ].join('\n')

    const tree = runPipeline(md)
    const types = collectTypes(tree)
    expect(types.filter((t) => t === 'break')).toHaveLength(2)
    expect(types).not.toContain('html')
  })

  it('converts <br> inside paragraphs while leaving code blocks and inline code untouched', () => {
    const md = [
      '段落第一行<br>段落第二行',
      '',
      '行内 `<br>` 不应转换',
      '',
      '```html',
      '<br>代码块内保留原文',
      '```'
    ].join('\n')

    const tree = runPipeline(md)
    const types = collectTypes(tree)
    expect(types.filter((t) => t === 'break')).toHaveLength(1)

    const codeNodes: string[] = []
    const walk = (n: AstNode): void => {
      if ((n.type === 'inlineCode' || n.type === 'code') && typeof n.value === 'string') {
        codeNodes.push(n.value)
      }
      n.children?.forEach(walk)
    }
    walk(tree)
    expect(codeNodes).toEqual(['<br>', '<br>代码块内保留原文'])
  })
})
