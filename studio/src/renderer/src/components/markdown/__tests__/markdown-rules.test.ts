import { describe, expect, it } from 'vitest'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import { remarkAutolinkLiteralProseBoundary } from '../remark-autolink-literal-prose-boundary'
import { remarkSafeInlineMath } from '../remark-safe-inline-math'

interface SimpleNode {
  type: string
  url?: string
  value?: string
  tagName?: string
  properties?: Record<string, unknown>
  data?: {
    hName?: string
    hProperties?: { className?: string[] }
  }
  children?: SimpleNode[]
}

function collectNodes(
  node: SimpleNode,
  pred: (n: SimpleNode) => boolean,
  out: SimpleNode[] = []
): SimpleNode[] {
  if (pred(node)) out.push(node)
  for (const child of node.children ?? []) {
    collectNodes(child, pred, out)
  }
  return out
}

function runMarkdown(src: string): SimpleNode {
  const proc = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkAutolinkLiteralProseBoundary as never)
    .use(remarkMath, { singleDollarTextMath: false })
    .use(remarkSafeInlineMath as never)
  const mdast = proc.parse(src)
  return proc.runSync(mdast as never, src) as unknown as SimpleNode
}

describe('markdown math and URL boundary rules', () => {
  it('keeps route params and currency prices literal instead of turning them into inlineMath', () => {
    for (const text of [
      'Check users.$userId.tsx and routes/$slug.tsx for details.',
      'Route ($locale).$handle.tsx works cleanly.',
      'Pricing is 100$, then rises to 200$.',
      'Total between $5 and $10 per seat.'
    ]) {
      const tree = runMarkdown(text)
      const mathNodes = collectNodes(tree, (n) => n.type === 'inlineMath' || n.type === 'math')
      expect(mathNodes, text).toHaveLength(0)
    }
  })

  it('still emits inlineMath/math nodes that rehype-katex compiles into KaTeX HTML', () => {
    for (const text of [
      'Inline $x^2 + 1$ works.',
      'Coef 2$(x)$ works.',
      'Display:\n\n$$\na + b = c\n$$'
    ]) {
      const tree = runMarkdown(text)
      const mathNodes = collectNodes(tree, (n) => n.type === 'inlineMath' || n.type === 'math')
      expect(mathNodes.length, text).toBeGreaterThan(0)
    }

    const inlineTree = runMarkdown('Inline $x^2 + 1$ works.')
    const inlineMath = collectNodes(inlineTree, (n) => n.type === 'inlineMath')[0]!
    expect(inlineMath.value).toBe('x^2 + 1')
    expect(inlineMath.data?.hName).toBe('code')
    expect(inlineMath.data?.hProperties?.className).toEqual(['language-math', 'math-inline'])

    // Verify rehype-katex compiles the exact HAST structure emitted by remarkSafeInlineMath
    const hast = {
      type: 'root',
      children: [
        {
          type: 'element',
          tagName: 'p',
          properties: {},
          children: [
            {
              type: 'element',
              tagName: inlineMath.data?.hName ?? 'code',
              properties: inlineMath.data?.hProperties ?? {},
              children: [{ type: 'text', value: inlineMath.value ?? '' }]
            }
          ]
        }
      ]
    }
    const transformed = unified().use(rehypeKatex).runSync(hast as never) as unknown as SimpleNode
    const katexNodes = collectNodes(
      transformed,
      (n) =>
        n.tagName === 'span' &&
        Array.isArray(n.properties?.className) &&
        n.properties.className.includes('katex')
    )
    expect(katexNodes.length).toBeGreaterThan(0)
  })

  it('ends bare URLs before glued CJK prose while preserving CJK URL paths', () => {
    const glued = runMarkdown('请访问https://example.com中文说明继续')
    const gluedLinks = collectNodes(glued, (n) => n.type === 'link')
    expect(gluedLinks).toHaveLength(1)
    expect(gluedLinks[0]?.url).toBe('https://example.com')

    const cjkPath = runMarkdown('查看 https://zh.wikipedia.org/wiki/中文/页 完成')
    const cjkLinks = collectNodes(cjkPath, (n) => n.type === 'link')
    expect(cjkLinks).toHaveLength(1)
    expect(String(cjkLinks[0]?.url)).toContain('/wiki/')
  })
})
