interface MdastNode {
  type: string
  value?: string
  children?: MdastNode[]
}

const SKIP_CONTAINERS = new Set(['code', 'inlineCode', 'math', 'inlineMath'])
const EXACT_BR_RE = /^<br\s*\/?>$/i
const INLINE_BR_SPLIT_RE = /(<br\s*\/?>)/gi

function transformChildren(parent: MdastNode): void {
  if (!Array.isArray(parent.children) || SKIP_CONTAINERS.has(parent.type)) {
    return
  }

  const nextChildren: MdastNode[] = []
  let changed = false

  for (const child of parent.children) {
    if (child.type === 'html' && typeof child.value === 'string' && EXACT_BR_RE.test(child.value.trim())) {
      nextChildren.push({ type: 'break' })
      changed = true
      continue
    }

    if (
      child.type === 'text' &&
      typeof child.value === 'string' &&
      /<br\s*\/?>/i.test(child.value)
    ) {
      const parts = child.value.split(INLINE_BR_SPLIT_RE)
      for (const part of parts) {
        if (!part) continue
        if (EXACT_BR_RE.test(part)) {
          nextChildren.push({ type: 'break' })
        } else {
          nextChildren.push({ type: 'text', value: part })
        }
      }
      changed = true
      continue
    }

    transformChildren(child)
    nextChildren.push(child)
  }

  if (changed) {
    parent.children = nextChildren
  }
}

/**
 * Remark plugin that safely turns `<br>` / `<br/>` tags inside prose and GFM table cells
 * into MDAST `break` (`<br />`) nodes without enabling arbitrary raw HTML parsing.
 */
export function remarkSafeBr() {
  return (tree: MdastNode): void => {
    transformChildren(tree)
  }
}
