// Ported from upstream orca `src/shared/text/prose-url-boundary.ts`.

// Escaped CJK sentence marks 、。，．！？：；｡､…‥— keep this module's chunk one-byte in V8.
const PROSE_URL_TERMINATOR_SOURCE = String.raw`(?![\0-\x7f])[\p{Ps}\p{Pe}\p{Pi}\p{Pf}\p{Z}\u3001\u3002\uFF0C\uFF0E\uFF01\uFF1F\uFF1A\uFF1B\uFF61\uFF64\u2026\u2025\u2014]`

const PROSE_URL_TERMINATOR = new RegExp(PROSE_URL_TERMINATOR_SOURCE, 'u')
const PROSE_URL_END = new RegExp(String.raw`\s|${PROSE_URL_TERMINATOR_SOURCE}`, 'u')
const PROSE_URL_TERMINATOR_RUN = new RegExp(`((?:${PROSE_URL_TERMINATOR_SOURCE})+)`, 'u')
const GLUED_CLOSER_SOURCE = String.raw`\)(?=(?![\0-\x7f])\p{L})`
const GLUED_CLOSER = new RegExp(GLUED_CLOSER_SOURCE, 'u')
const PAREN_OR_SCHEME = new RegExp(String.raw`(${GLUED_CLOSER_SOURCE})|[()]|:\/\/`, 'gu')

const CJK_LETTER_SOURCE = String.raw`[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]`
const CJK_LETTER = new RegExp(CJK_LETTER_SOURCE, 'u')
const CJK_BOUNDARY_OR_PAREN = new RegExp(`([A-Za-z0-9])(?=${CJK_LETTER_SOURCE})|[()]`, 'gu')
const CJK_URL_START = new RegExp(
  String.raw`${CJK_LETTER_SOURCE}(https?:\/\/|www\.(?=[\p{L}\p{N}-]+\.[\p{L}\p{N}]))`,
  'giu'
)

export function isProseUrlTerminator(char: string): boolean {
  return PROSE_URL_TERMINATOR.test(char)
}

function cjkProseCutIndex(text: string, hostStart: number): number {
  const body = text.slice(hostStart).split(/[?#]/, 1)[0] ?? ''
  if (/[^?#]/.test(text.slice(hostStart + body.length))) {
    return -1
  }
  let end = body.length
  while (end > 0 && '.,;:!?)'.includes(body[end - 1] ?? '')) {
    end -= 1
  }
  const slash = body.lastIndexOf('/')
  const lastDot = body.lastIndexOf('.', end - 1)
  const lastAt = body.lastIndexOf('@')
  let depth = 0
  for (const match of body.matchAll(CJK_BOUNDARY_OR_PAREN)) {
    if (match[0] === '(') {
      depth += 1
    } else if (match[0] === ')') {
      depth = Math.max(0, depth - 1)
    } else if (depth === 0 && match.index !== undefined && match[1]) {
      const boundary =
        slash === -1
          ? lastDot > lastAt && match.index > lastDot
          : match.index > Math.max(slash, lastDot) && /[A-Za-z]/.test(match[1])
      if (boundary) {
        return hostStart + match.index + 1
      }
    }
  }
  return -1
}

function cutBeforeCjkProse(text: string): string[] {
  if (!CJK_LETTER.test(text)) {
    return [text]
  }
  let start = 0
  const pieces: string[] = []
  const cutAt = (index: number): void => {
    pieces.push(text.slice(start, index), '')
    start = index
  }
  for (const match of text.matchAll(
    /(https?:\/\/|www\.)[^\s<>"'`?#]+(?:[?#]+(?:(?:'(?=https?:\/\/|www\.)|[^\s<>"'`?#])[^\s<>"`]*)?)?/gi
  )) {
    if (match.index === undefined || !match[1]) continue
    let offset = 0
    let hostStart = match[1].length
    for (const next of match[0].matchAll(CJK_URL_START)) {
      if (next.index === undefined || !next[1]) continue
      const nextStart = next.index + next[0].length - next[1].length
      const cut = cjkProseCutIndex(match[0].slice(offset, nextStart), hostStart)
      if (cut === -1) {
        break
      }
      cutAt(match.index + offset + cut)
      cutAt(match.index + nextStart)
      offset = nextStart
      hostStart = next[1].length
    }
    const cut = cjkProseCutIndex(match[0].slice(offset), hostStart)
    if (cut !== -1) {
      cutAt(match.index + offset + cut)
    }
  }
  return [...pieces, text.slice(start)]
}

function cutAfterUnbalancedClosers(text: string): string[] {
  if (!GLUED_CLOSER.test(text)) {
    return [text]
  }
  const pieces: string[] = []
  let start = 0
  let depth = 0
  let urlEnded = false
  for (const match of text.matchAll(PAREN_OR_SCHEME)) {
    if (match.index === undefined) continue
    if (match[0] === '(') {
      depth += 1
    } else if (match[0] === '://') {
      depth = 0
      urlEnded = false
    } else if (depth > 0) {
      depth -= 1
    } else if (match[1] && !urlEnded) {
      pieces.push(text.slice(start, match.index + 1), '')
      start = match.index + 1
      urlEnded = true
    }
  }
  pieces.push(text.slice(start))
  return pieces
}

/** Index of the first whitespace, terminator, unbalanced glued `)` or glued CJK prose, or -1. */
export function findProseUrlEnd(text: string): number {
  const end = text.search(PROSE_URL_END)
  const [url, cut] = splitAtProseUrlTerminators(end === -1 ? text : text.slice(0, end))
  return cut === undefined ? (end === -1 ? -1 : end) : (url?.length ?? end)
}

/** The text cut around each run of terminators and glued CJK prose; odd entries are the runs, empty after a cut. */
export function splitAtProseUrlTerminators(text: string): string[] {
  return text
    .split(PROSE_URL_TERMINATOR_RUN)
    .flatMap((piece, index) =>
      index % 2 === 1
        ? [piece]
        : cutAfterUnbalancedClosers(piece).flatMap((part, partIndex) =>
            partIndex % 2 === 1 ? [part] : cutBeforeCjkProse(part)
          )
    )
}
