/**
 * Pure helpers for resolving file references clicked in the chat transcript.
 * Shared by the renderer (hint extraction) and the main process (candidate
 * generation & ranking); no Node / DOM APIs so it is unit-testable anywhere.
 */

/** Extra context that helps locate a chat file reference that is not root-relative. */
export interface ChatPathResolveHints {
  /** Directories mentioned near the reference (absolute or project-relative), e.g. `aidevlib-studio/.coding/plans/`. */
  directoryHints?: string[]
  /** Paths seen elsewhere in the thread (tool-call `filePath`s, absolute paths in the message). */
  knownPaths?: string[]
}

export interface ChatPathMatchCandidate {
  absolutePath: string
  isDirectory: boolean
  mtimeMs: number
}

const MAX_HINTS = 48
const MAX_HINT_CANDIDATES = 64

export function isAbsoluteLikeChatPath(target: string): boolean {
  return target.startsWith('/') || /^[A-Za-z]:[\\/]/.test(target)
}

export function splitPathSegments(target: string): string[] {
  return target.split(/[\\/]+/).filter((segment) => segment.length > 0 && segment !== '.')
}

/**
 * Normalized relative segments usable for a fallback search, or `null` when the
 * reference cannot be searched (empty, absolute, or containing `..`).
 */
export function toSearchableSegments(relativeTarget: string): string[] | null {
  if (!relativeTarget || isAbsoluteLikeChatPath(relativeTarget)) return null
  if (relativeTarget.startsWith('~')) return null
  const segments = splitPathSegments(relativeTarget)
  if (segments.length === 0 || segments.includes('..')) return null
  return segments
}

/** `true` when the trailing segments of `fullPath` equal `tailSegments`. */
export function pathEndsWithSegments(fullPath: string, tailSegments: readonly string[]): boolean {
  if (tailSegments.length === 0) return false
  const segments = splitPathSegments(fullPath)
  if (segments.length < tailSegments.length) return false
  const offset = segments.length - tailSegments.length
  return tailSegments.every((segment, index) => segments[offset + index] === segment)
}

function joinSegments(base: string, segments: readonly string[]): string {
  const trimmedBase = base.replace(/[\\/]+$/, '')
  if (!trimmedBase) return segments.join('/')
  return `${trimmedBase}/${segments.join('/')}`
}

/**
 * Ordered candidate paths derived from hints for a relative reference:
 * 1. known thread paths whose tail equals the reference (`.../plans/x.md` for `x.md`);
 * 2. each directory hint joined with the reference, merging overlapping segments
 *    (`a/plans/` + `plans/x.md` -> `a/plans/x.md`).
 * Relative results are meant to be resolved against the project root by the caller.
 */
export function buildHintCandidatePaths(
  referenceSegments: readonly string[],
  hints: ChatPathResolveHints | null | undefined
): string[] {
  if (referenceSegments.length === 0 || !hints) return []
  const out: string[] = []
  const seen = new Set<string>()
  const push = (candidate: string): void => {
    if (out.length >= MAX_HINT_CANDIDATES || seen.has(candidate)) return
    seen.add(candidate)
    out.push(candidate)
  }

  for (const known of (hints.knownPaths ?? []).slice(0, MAX_HINTS)) {
    if (known && pathEndsWithSegments(known, referenceSegments)) {
      push(known.replace(/[\\/]+$/, ''))
    }
  }

  for (const hint of (hints.directoryHints ?? []).slice(0, MAX_HINTS)) {
    if (!hint) continue
    const hintSegments = splitPathSegments(hint)
    if (hintSegments.includes('..')) continue
    const maxOverlap = Math.min(hintSegments.length, referenceSegments.length - 1)
    for (let overlap = maxOverlap; overlap >= 1; overlap -= 1) {
      const hintTail = hintSegments.slice(hintSegments.length - overlap)
      if (hintTail.every((segment, index) => referenceSegments[index] === segment)) {
        push(joinSegments(hint, referenceSegments.slice(overlap)))
      }
    }
    push(joinSegments(hint, referenceSegments))
  }

  return out
}

/**
 * Picks the best fallback-search match: files over directories, then paths that
 * contain the longest directory hint, then the most recently modified, then the
 * shortest path.
 */
export function pickBestChatPathMatch(
  candidates: readonly ChatPathMatchCandidate[],
  directoryHints: readonly string[] = []
): ChatPathMatchCandidate | null {
  if (candidates.length === 0) return null
  const hintSegmentsList = directoryHints
    .map((hint) => splitPathSegments(hint))
    .filter((segments) => segments.length > 0 && !segments.includes('..'))

  const hintScore = (candidate: ChatPathMatchCandidate): number => {
    const dirSegments = splitPathSegments(candidate.absolutePath).slice(0, -1)
    let best = 0
    for (const hint of hintSegmentsList) {
      if (hint.length <= best) continue
      for (let start = 0; start + hint.length <= dirSegments.length; start += 1) {
        if (hint.every((segment, index) => dirSegments[start + index] === segment)) {
          best = hint.length
          break
        }
      }
    }
    return best
  }

  const ranked = candidates.map((candidate) => ({ candidate, score: hintScore(candidate) }))
  ranked.sort((a, b) => {
    if (a.candidate.isDirectory !== b.candidate.isDirectory) {
      return a.candidate.isDirectory ? 1 : -1
    }
    if (a.score !== b.score) return b.score - a.score
    if (a.candidate.mtimeMs !== b.candidate.mtimeMs) return b.candidate.mtimeMs - a.candidate.mtimeMs
    return a.candidate.absolutePath.length - b.candidate.absolutePath.length
  })
  return ranked[0]?.candidate ?? null
}

const LOCATION_SUFFIX_RE = /(?:#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?|:\d+(?:-\d+)?(?::\d+(?:-\d+)?)?)$/i
const TOKEN_SPLIT_RE = /[\s`'"<>()[\]{}|，。；：、（）【】「」《》！？]+/
const TRAILING_PUNCT_RE = /[.,;:!?]+$/

function safeDecode(input: string): string {
  if (!/%[0-9A-Fa-f]{2}/.test(input)) return input
  try {
    return decodeURIComponent(input)
  } catch {
    return input
  }
}

function normalizeHintToken(raw: string): string | null {
  let token = raw.trim()
  if (!token) return null
  if (/^file:\/\//i.test(token)) {
    token = token.replace(/^file:\/\/(?:localhost)?/i, '').replace(/[?#].*$/, '')
    if (/^\/[A-Za-z]:[\\/]/.test(token)) token = token.slice(1)
  } else if (/^[a-zA-Z][a-zA-Z0-9+.-]+:/.test(token) && !/^[A-Za-z]:[\\/]/.test(token)) {
    return null // URLs and other schemes
  }
  if (token.startsWith('//') || /^[-@#$]/.test(token)) return null
  token = token.replace(TRAILING_PUNCT_RE, '').replace(LOCATION_SUFFIX_RE, '')
  token = safeDecode(token)
  if (!/[\\/]/.test(token)) return null
  if (token.length > 512) return null
  return token
}

function looksLikeFileSegment(segment: string): boolean {
  const dot = segment.lastIndexOf('.')
  return dot > 0 && dot < segment.length - 1
}

/**
 * Extracts directory hints and known paths from assistant message text. Inline
 * code spans and Markdown link targets are taken whole (so paths with spaces
 * survive), then the remaining prose is split on whitespace / punctuation.
 */
export function extractChatPathHints(text: string | null | undefined): ChatPathResolveHints {
  const directoryHints: string[] = []
  const knownPaths: string[] = []
  if (!text) return { directoryHints, knownPaths }

  const dirSeen = new Set<string>()
  const knownSeen = new Set<string>()
  const addDir = (dir: string): void => {
    const clean = dir.replace(/[\\/]+$/, '')
    if (!clean || clean === '.' || clean === '~' || dirSeen.has(clean)) return
    if (directoryHints.length >= MAX_HINTS) return
    dirSeen.add(clean)
    directoryHints.push(clean)
  }
  const addKnown = (path: string): void => {
    if (knownSeen.has(path) || knownPaths.length >= MAX_HINTS) return
    knownSeen.add(path)
    knownPaths.push(path)
  }

  const rawTokens: string[] = []
  for (const match of text.matchAll(/`([^`\n]+)`/g)) rawTokens.push(match[1]!)
  for (const match of text.matchAll(/\]\(<?([^)\n>]+)>?\)/g)) rawTokens.push(match[1]!)
  for (const piece of text.split(TOKEN_SPLIT_RE)) rawTokens.push(piece)

  for (const raw of rawTokens) {
    const token = normalizeHintToken(raw)
    if (!token) continue
    const endsWithSep = /[\\/]$/.test(token)
    const segments = splitPathSegments(token)
    if (segments.length === 0 || segments.includes('..')) continue
    const last = segments[segments.length - 1]!
    if (!endsWithSep && looksLikeFileSegment(last)) {
      if (isAbsoluteLikeChatPath(token) || token.startsWith('~')) addKnown(token)
      const dir = token.slice(0, Math.max(token.lastIndexOf('/'), token.lastIndexOf('\\')))
      if (dir) addDir(dir)
    } else {
      addDir(token)
    }
  }

  return { directoryHints, knownPaths }
}

/** Merges hint bags, keeping first-seen order and dropping duplicates. */
export function mergeChatPathHints(
  ...bags: Array<ChatPathResolveHints | null | undefined>
): ChatPathResolveHints {
  const directoryHints: string[] = []
  const knownPaths: string[] = []
  for (const bag of bags) {
    if (!bag) continue
    for (const dir of bag.directoryHints ?? []) {
      if (dir && !directoryHints.includes(dir) && directoryHints.length < MAX_HINTS) {
        directoryHints.push(dir)
      }
    }
    for (const path of bag.knownPaths ?? []) {
      if (path && !knownPaths.includes(path) && knownPaths.length < MAX_HINTS) {
        knownPaths.push(path)
      }
    }
  }
  return { directoryHints, knownPaths }
}
