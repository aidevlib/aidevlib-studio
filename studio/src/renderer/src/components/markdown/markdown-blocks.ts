import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'

export interface MarkdownTopBlock {
  key: string
  content: string
  startOffset: number
}

const blockParser = unified().use(remarkParse).use(remarkGfm)

/**
 * Splits streaming Markdown into top-level AST blocks so already-completed blocks
 * remain memoized while only the trailing block re-parses on each 60ms coalesced frame.
 */
export function splitTopLevelMarkdownBlocks(source: string): MarkdownTopBlock[] {
  if (!source) return []
  try {
    const tree = blockParser.parse(source)
    if (!tree.children || tree.children.length === 0) {
      return [{ key: '0', content: source, startOffset: 0 }]
    }
    const blocks: MarkdownTopBlock[] = []
    let cursor = 0
    for (let i = 0; i < tree.children.length; i++) {
      const node = tree.children[i]
      const start = node?.position?.start?.offset
      const end = node?.position?.end?.offset
      if (typeof start !== 'number' || typeof end !== 'number' || end <= cursor) {
        continue
      }
      const sliceStart = i === 0 ? 0 : cursor
      const sliceEnd = i === tree.children.length - 1 ? source.length : end
      const content = source.slice(sliceStart, sliceEnd).trim()
      if (content.length > 0) {
        blocks.push({
          key: `${sliceStart}`,
          content,
          startOffset: sliceStart
        })
      }
      cursor = end
    }
    return blocks.length > 0 ? blocks : [{ key: '0', content: source, startOffset: 0 }]
  } catch {
    return [{ key: '0', content: source, startOffset: 0 }]
  }
}
