import { splitTopLevelMarkdownBlocks, type MarkdownTopBlock } from './markdown-blocks'
import { extractMarkdownHeadings } from './markdown-toc'

export interface ChatMarkdownBlock extends MarkdownTopBlock {
  document?: boolean
  pending?: boolean
}

interface ChatDocument extends ChatMarkdownBlock {
  document: true
  endOffset: number
}

const documentLanguage = /^(?:markdown|md)(?:\s|$)/i
const fenceLine = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)(?:\r\n?|\n|$)/gm

function closes(marker: string, open: string): boolean {
  return marker[0] === open[0] && marker.length >= open.length
}

// A chat model can use the same delimiter for the requested Markdown source
// and its examples. Keep the original offsets, and never feed partial document
// contents to remend or the prose parser. Ordinary code blocks remain opaque.
export function chatDocuments(source: string, streaming = false): ChatDocument[] {
  if (!/^ {0,3}(?:`{3,}|~{3,})[ \t]*(?:markdown|md)(?:\s|$)/im.test(source)) {
    return []
  }
  const documents: ChatDocument[] = []
  let outer = ''
  let inner = ''
  let start = -1
  let bodyStart = 0

  const addDocument = (end: number, afterClose?: number) => {
    const body = source.slice(bodyStart, end)
    documents.push({
      key: 'document-' + start,
      startOffset: start,
      endOffset: afterClose ?? end,
      content: afterClose == null ? body : body.replace(/(?:\r\n?|\n)$/, ''),
      document: true,
      // A last line consisting of just the marker might still acquire a
      // language tag on the next delta. Keep a preview opened then subscribed.
      pending:
        streaming &&
        (afterClose == null || (afterClose === source.length && !/[\r\n]$/.test(source)))
    })
  }

  for (const match of source.matchAll(fenceLine)) {
    const marker = match[1]
    const info = match[2].trim()
    const afterLine = match.index + match[0].length
    if (!outer) {
      if (marker[0] === '`' && info.includes('`')) continue
      outer = marker
      if (documentLanguage.test(info)) {
        start = match.index
        bodyStart = afterLine
      }
      continue
    }
    if (inner) {
      if (!info && closes(marker, inner)) inner = ''
      continue
    }
    if (!closes(marker, outer)) continue
    if (info) {
      // A language tag before the apparent closing line disambiguates the
      // example. Never join a later independent fence after a real closing line.
      if (start >= 0 && /^[\w.+#-]+(?:\s|$)/.test(info)) inner = marker
      continue
    }
    if (start >= 0) {
      addDocument(match.index, afterLine)
      start = -1
    }
    outer = ''
  }
  if (start >= 0) addDocument(source.length)
  return documents
}

export function chatMarkdownBlocks(source: string, streaming = false): ChatMarkdownBlock[] {
  const documents = chatDocuments(source, streaming)
  if (!documents.length) return splitTopLevelMarkdownBlocks(source)
  const blocks: ChatMarkdownBlock[] = []
  let cursor = 0
  const prose = (end: number) => {
    if (cursor === end) return
    for (const block of splitTopLevelMarkdownBlocks(source.slice(cursor, end))) {
      if (!block.content.trim()) continue
      const startOffset = cursor + block.startOffset
      blocks.push({ ...block, key: String(startOffset), startOffset })
    }
  }
  for (const doc of documents) {
    prose(doc.startOffset)
    blocks.push(doc)
    cursor = doc.endOffset
  }
  prose(source.length)
  return blocks
}

// A single document following a one-paragraph introduction opens like its
// card. For mixed replies keep all surrounding prose and unwrap each document.
export function markdownForReading(source: string): { title?: string; content: string } {
  const docs = chatDocuments(source)
  if (!docs.length) return { content: source }
  const first = docs[0]
  if (docs.length === 1 && !source.slice(first.endOffset).trim()) {
    const intro = source
      .slice(0, first.startOffset)
      .trim()
      .replace(/(?:^|\n)---$/, '')
      .trim()
    if (!intro || (!intro.includes('\n') && !/^(?:#|>|~{3,}|`{3,})/.test(intro))) {
      return { title: documentInfo(first.content).title, content: first.content }
    }
  }
  let cursor = 0
  const parts: string[] = []
  for (const doc of docs) {
    parts.push(source.slice(cursor, doc.startOffset), doc.content, '\n\n')
    cursor = doc.endOffset
  }
  parts.push(source.slice(cursor))
  return { content: parts.join('') }
}

export function documentInfo(body: string) {
  const headings = extractMarkdownHeadings(body)
  let examples = 0
  let open = ''
  for (const match of body.matchAll(fenceLine)) {
    if (!open) {
      open = match[1]
      examples++
    } else if (!match[2].trim() && closes(match[1], open)) {
      open = ''
    }
  }
  return {
    title: headings.find((h) => h.level === 1)?.text || headings[0]?.text || 'Markdown 文档',
    lines: body ? body.split(/\r\n?|\n/).length : 0,
    headings: headings.length,
    examples
  }
}

export function wrapMarkdown(body: string): string {
  let length = 3
  for (const match of body.matchAll(/`{3,}/g)) length = Math.max(length, match[0].length + 1)
  const fence = '`'.repeat(length)
  return fence + 'markdown\n' + body + '\n' + fence
}
