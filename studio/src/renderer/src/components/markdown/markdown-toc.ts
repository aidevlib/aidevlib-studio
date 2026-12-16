export interface MarkdownHeadingItem {
  index: number
  level: 1 | 2 | 3 | 4
  text: string
}

const FRONTMATTER_RE = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/
const FENCE_RE = /^[ \t]{0,3}(`{3,}|~{3,})/
const ATX_HEADING_RE = /^[ \t]{0,3}(#{1,4})[ \t]+(.+?)\s*$/

/**
 * Splits leading YAML frontmatter (`--- ... ---`) from Markdown body so
 * document metadata is not rendered as broken prose/list items.
 */
export function stripMarkdownFrontmatter(markdown: string): {
  frontmatter: string | null
  body: string
} {
  const match = FRONTMATTER_RE.exec(markdown)
  if (!match) {
    return { frontmatter: null, body: markdown }
  }
  const frontmatter = match[1].trim()
  const body = markdown.slice(match[0].length)
  return {
    frontmatter: frontmatter.length > 0 ? frontmatter : null,
    body
  }
}

/**
 * Strips inline Markdown syntax (links, code spans, emphasis, trailing hashes)
 * from a heading line for clean display in a Table of Contents.
 */
export function cleanHeadingInlineMarkdown(raw: string): string {
  return raw
    .replace(/\s+#+\s*$/, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Extracts ATX headings (`#` through `####`) from Markdown outside fenced code
 * blocks and leading YAML frontmatter.
 */
export function extractMarkdownHeadings(markdown: string): MarkdownHeadingItem[] {
  const { body } = stripMarkdownFrontmatter(markdown)
  const lines = body.split(/\r?\n/)
  const headings: MarkdownHeadingItem[] = []

  let activeFenceChar: '`' | '~' | null = null
  let activeFenceLen = 0

  for (const line of lines) {
    const fenceMatch = FENCE_RE.exec(line)
    if (fenceMatch) {
      const marker = fenceMatch[1]
      const char = marker[0] as '`' | '~'
      if (!activeFenceChar) {
        activeFenceChar = char
        activeFenceLen = marker.length
        continue
      }
      if (activeFenceChar === char && marker.length >= activeFenceLen && line.trim() === marker) {
        activeFenceChar = null
        activeFenceLen = 0
        continue
      }
    }

    if (activeFenceChar) {
      continue
    }

    const headingMatch = ATX_HEADING_RE.exec(line)
    if (!headingMatch) {
      continue
    }

    const level = headingMatch[1].length as 1 | 2 | 3 | 4
    const text = cleanHeadingInlineMarkdown(headingMatch[2])
    if (!text) {
      continue
    }

    headings.push({
      index: headings.length,
      level,
      text
    })
  }

  return headings
}
