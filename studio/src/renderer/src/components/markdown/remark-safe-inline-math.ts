import {
  isDollarAmount,
  rejectsSingleDollarClose,
  rejectsSingleDollarOpen
} from './markdown-math-rules'

interface MdastNode {
  type: string
  value?: string
  children?: MdastNode[]
  data?: Record<string, unknown>
}

const SKIP_CONTAINERS = new Set([
  'code',
  'inlineCode',
  'math',
  'inlineMath',
  'link',
  'linkReference',
  'definition',
  'html'
])

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i -= 1) {
    backslashes += 1
  }
  return backslashes % 2 === 1
}

function splitInlineMathText(value: string): MdastNode[] | null {
  if (!value.includes('$')) return null
  const nodes: MdastNode[] = []
  let cursor = 0
  let i = 0
  let changed = false

  while (i < value.length) {
    if (value[i] !== '$' || isEscaped(value, i)) {
      i += 1
      continue
    }
    // Skip `$$+` runs (already handled by remark-math)
    if (value[i + 1] === '$') {
      while (i < value.length && value[i] === '$') i += 1
      continue
    }
    const prev = i > 0 ? value[i - 1] : undefined
    const next = value[i + 1]
    if (rejectsSingleDollarOpen(prev, next)) {
      i += 1
      continue
    }

    let close = -1
    for (let j = i + 1; j < value.length; j += 1) {
      const ch = value[j]
      if (ch === '\n' || ch === '\r') {
        break
      }
      if (ch !== '$' || isEscaped(value, j)) continue
      if (value[j + 1] === '$') {
        while (j < value.length && value[j] === '$') j += 1
        j -= 1
        continue
      }
      const beforeClose = value[j - 1]
      const afterClose = value[j + 1]
      if (rejectsSingleDollarClose(beforeClose, afterClose)) {
        continue
      }
      close = j
      break
    }

    if (close === -1) {
      i += 1
      continue
    }

    const body = value.slice(i + 1, close)
    if (!body || isDollarAmount(body)) {
      i += 1
      continue
    }

    if (i > cursor) {
      nodes.push({ type: 'text', value: value.slice(cursor, i) })
    }
    nodes.push({
      type: 'inlineMath',
      value: body,
      data: {
        hName: 'code',
        hProperties: { className: ['language-math', 'math-inline'] },
        hChildren: [{ type: 'text', value: body }]
      }
    })
    changed = true
    i = close + 1
    cursor = i
  }

  if (!changed) return null
  if (cursor < value.length) {
    nodes.push({ type: 'text', value: value.slice(cursor) })
  }
  return nodes
}

function transformChildren(parent: MdastNode): void {
  if (!Array.isArray(parent.children) || SKIP_CONTAINERS.has(parent.type)) {
    return
  }
  let changed = false
  const nextChildren: MdastNode[] = []

  for (const child of parent.children) {
    if (child.type === 'text' && typeof child.value === 'string') {
      const split = splitInlineMathText(child.value)
      if (split) {
        nextChildren.push(...split)
        changed = true
        continue
      }
    } else {
      transformChildren(child)
    }
    nextChildren.push(child)
  }

  if (changed) {
    parent.children = nextChildren
  }
}

/**
 * Remark plugin for single-dollar inline math (`$...$`) that avoids swallowing
 * currency prices (`100$, ... 200$.`, `$5 and $10`) and route params (`users.$userId.tsx`).
 * Use alongside `[remarkMath, { singleDollarTextMath: false }]`.
 */
export function remarkSafeInlineMath() {
  return (tree: MdastNode): void => {
    transformChildren(tree)
  }
}
