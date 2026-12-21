import { createHash } from 'node:crypto'
import { lstatSync, readlinkSync, realpathSync } from 'node:fs'
import { readdir, readFile, stat as fsStat } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'

export type PlanTaskStatus = 'planning' | 'todo' | 'in_progress' | 'in_review' | 'done' | 'blocked'
export type PlanTaskPriority = 'p0' | 'p1' | 'p2' | 'p3'
export type PlanImportFormat = 'triad' | 'antigravity' | 'claude' | 'checklist' | 'generic'
export type PlanTier = 'plan' | 'triad'
export type PlanBlockerTier = 'tier_a' | 'tier_b' | 'tier_c'

export interface PlanBundlePaths {
  specPath?: string
  implPath?: string
  acceptPath?: string
  freezePath?: string
  handoffStatus?: string
  implStatus?: string
  frozenAt?: string
}

export interface ParsedAcceptanceCase {
  code: string
  title: string
  category?: string
  priority: PlanTaskPriority
  basis?: string
  precondition?: string
  stepsMd: string
  expectedMd: string
  evidenceMd?: string
  status: 'pending' | 'passed' | 'failed' | 'limited'
  sourceLine: number
}

export interface ParsedSelfCheckItem {
  code: string
  requirement: string
  evidence: string
  isDone: boolean
  sourceLine: number
}

export interface ParsedBlockerItem {
  category: 'guess' | 'conflict' | 'mismatch' | 'general'
  title: string
  detail: string
  tier: PlanBlockerTier
  sourceLine: number
}

export interface ParsedPlanStep {
  code?: string
  title: string
  isDone: boolean
  isInProgress?: boolean
  hasCheckbox?: boolean
  /** 1-based line number in the original full Markdown file (including frontmatter). */
  sourceLine: number
}

export interface ParsedPlanTask {
  code?: string
  title: string
  descriptionMd: string
  acceptanceMd: string
  status: PlanTaskStatus
  priority: PlanTaskPriority
  moduleTag: string
  /** 1-based line number in the original full Markdown file (including frontmatter). */
  sourceLine: number
  steps: ParsedPlanStep[]
  dependsOn?: string[]
  modifyFiles?: string[]
  createFiles?: string[]
  refFiles?: string[]
  outOfScope?: string
  smokeAcs?: string[]
  basis?: string
  /** `lead` when the task is owned by the coordinator (主控端). */
  owner?: 'lead'
}

export interface ParsedPlanDocument {
  title: string
  goal: string
  frontmatter: Record<string, string>
  /** Full 64-char SHA-256 hex digest of the raw Markdown content. */
  contentHash: string
  detectedFormat: PlanImportFormat
  suggestedCode: string
  sourcePath?: string
  tasks: ParsedPlanTask[]
  tier?: PlanTier
  bundle?: PlanBundlePaths
  dependencyOrder?: string[]
  selfChecks?: ParsedSelfCheckItem[]
  blockers?: ParsedBlockerItem[]
  acceptanceCases?: ParsedAcceptanceCase[]
  specMarkdown?: string
}

export interface MarkdownCheckboxItem {
  code?: string
  title: string
  normalizedTitle: string
  isDone: boolean
  isInProgress: boolean
  heading?: string
  /** 1-based line number in the original full Markdown file (including frontmatter). */
  sourceLine: number
}

export interface ParsePlanOptions {
  sourcePath?: string
  taskMarkdown?: string
}

export interface CandidatePlanFile {
  relPath: string
  title: string
  mtimeMs: number
  size: number
  tier?: PlanTier
  isArchived?: boolean
  bundle?: PlanBundlePaths
}

interface NumberedLine {
  text: string
  lineNumber: number
  inFence: boolean
}

interface Section {
  level: number
  heading: string
  rawHeading: string
  sourceLine: number
  lines: NumberedLine[]
  children: Section[]
}

const IGNORED_SCAN_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'out',
  'build',
  '.next',
  '.turbo',
  'target',
  '__pycache__',
  '.venv'
])

const CANDIDATE_PLAN_DIRS = ['docs/plans', '.coding/plans', 'plans'] as const
const MAX_CANDIDATE_FILE_BYTES = 2 * 1024 * 1024
const MAX_CANDIDATE_FILES = 200
const MAX_SCAN_DEPTH = 6

const NON_MODULE_BRACKET_TAGS = new Set([
  'p0',
  'p1',
  'p2',
  'p3',
  'new',
  'modify',
  'delete',
  'add',
  'update',
  'todo',
  'done',
  'wip',
  'blocked',
  'planning',
  'draft',
  'in_progress',
  'in-progress',
  'in_review',
  'in-review',
  'e2e',
  'unit'
])

/** Computes the full 64-character SHA-256 hex digest of UTF-8 content. */
export function computeContentHash(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

function isContainedInRoot(targetPath: string, rootPath: string): boolean {
  return targetPath === rootPath || targetPath.startsWith(`${rootPath}${sep}`)
}

function resolveNearestRealPath(targetPath: string): { realPath: string; remainder: string[] } | null {
  let current = targetPath
  const remainder: string[] = []

  while (true) {
    try {
      const real = realpathSync(current)
      return { realPath: real, remainder }
    } catch {
      const parent = dirname(current)
      if (parent === current) {
        return null
      }
      remainder.unshift(basename(current))
      current = parent
    }
  }
}

/**
 * Resolves a repository-relative path and enforces strict path containment inside `projectRoot`,
 * rejecting `..` traversal, absolute paths, null bytes, and symlink escapes.
 */
export function resolveInRepo(
  projectRoot: string,
  relPath: string,
  options?: { allowRoot?: boolean }
): string {
  if (!projectRoot || !projectRoot.trim()) {
    throw new Error('Project root path is required')
  }
  if (!relPath || !relPath.trim()) {
    throw new Error('Relative path is required')
  }
  if (relPath.includes('\0')) {
    throw new Error('Path contains invalid null byte')
  }

  const trimmedRel = relPath.trim()
  if (
    isAbsolute(trimmedRel) ||
    trimmedRel.startsWith('/') ||
    trimmedRel.startsWith('\\') ||
    /^[A-Za-z]:[\\/]/.test(trimmedRel)
  ) {
    throw new Error(`Path must be relative to project root: ${relPath}`)
  }

  const rootAbs = resolve(projectRoot)
  const targetAbs = resolve(rootAbs, trimmedRel)

  if (!isContainedInRoot(targetAbs, rootAbs)) {
    throw new Error(`Path escapes project root: ${relPath}`)
  }
  if (!options?.allowRoot && targetAbs === rootAbs) {
    throw new Error(`Path must point to a file inside project root: ${relPath}`)
  }

  let realRoot = rootAbs
  try {
    realRoot = realpathSync(rootAbs)
  } catch {
    // If projectRoot does not exist yet on disk, lexical check above still applies.
  }

  // Check if the exact target exists (including dangling symlinks).
  let targetLstat: ReturnType<typeof lstatSync> | null = null
  try {
    targetLstat = lstatSync(targetAbs)
  } catch {
    targetLstat = null
  }

  if (targetLstat) {
    try {
      const realTarget = realpathSync(targetAbs)
      if (!isContainedInRoot(realTarget, realRoot)) {
        throw new Error(`Symlink escapes project root: ${relPath}`)
      }
      if (!options?.allowRoot && realTarget === realRoot) {
        throw new Error(`Path must point to a file inside project root: ${relPath}`)
      }
    } catch (err) {
      if (targetLstat.isSymbolicLink()) {
        // Dangling symlink: resolve its link target and verify containment as well.
        try {
          const linkTarget = readlinkSync(targetAbs)
          const resolvedLink = resolve(dirname(targetAbs), linkTarget)
          const nearest = resolveNearestRealPath(resolvedLink)
          const effectiveLink = nearest
            ? join(nearest.realPath, ...nearest.remainder)
            : resolvedLink
          if (!isContainedInRoot(effectiveLink, realRoot)) {
            throw new Error(`Symlink escapes project root: ${relPath}`)
          }
        } catch (innerErr) {
          if (innerErr instanceof Error && innerErr.message.includes('escapes project root')) {
            throw innerErr
          }
          throw new Error(`Unresolvable symlink inside project root: ${relPath}`)
        }
      } else {
        throw err
      }
    }
  } else {
    // File does not exist yet: verify every existing ancestor stays inside realRoot.
    const nearest = resolveNearestRealPath(targetAbs)
    if (nearest) {
      const effectiveTarget = join(nearest.realPath, ...nearest.remainder)
      if (!isContainedInRoot(effectiveTarget, realRoot)) {
        throw new Error(`Path traverses symlink outside project root: ${relPath}`)
      }
    }
  }

  return targetAbs
}

/**
 * Computes a boolean mask of the same length as `lines` where `true` means the line
 * is a fence delimiter or lies inside a fenced code block (``` or ~~~).
 */
export function computeFencedLineMask(lines: readonly string[]): boolean[] {
  const mask = Array.from<boolean>({ length: lines.length }).fill(false)
  let activeFence: { char: '`' | '~'; length: number } | null = null

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    if (!activeFence) {
      const openMatch = line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/)
      if (openMatch) {
        const marker = openMatch[1]
        const fenceChar = marker[0] as '`' | '~'
        const info = openMatch[2] ?? ''
        // CommonMark: backtick fence info strings cannot contain backticks.
        if (fenceChar === '~' || !info.includes('`')) {
          activeFence = { char: fenceChar, length: marker.length }
          mask[i] = true
          continue
        }
      }
      mask[i] = false
    } else {
      mask[i] = true
      const closeMatch = line.match(/^\s{0,3}(`{3,}|~{3,})\s*$/)
      if (
        closeMatch &&
        closeMatch[1][0] === activeFence.char &&
        closeMatch[1].length >= activeFence.length
      ) {
        activeFence = null
      }
    }
  }

  return mask
}

/**
 * Parses leading YAML frontmatter (`--- ... ---`) and returns the parsed key/value map,
 * remaining body text, and the 1-based line number where `body` starts in the original file.
 */
export function parseMarkdownFrontmatter(raw: string): {
  frontmatter: Record<string, string>
  body: string
  bodyStartLine: number
} {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if (!match) {
    const emptyMatch = raw.match(/^---\r?\n---(?:\r?\n|$)/)
    if (!emptyMatch) {
      return { frontmatter: {}, body: raw, bodyStartLine: 1 }
    }
    const consumed = emptyMatch[0]
    const consumedLines = consumed.endsWith('\n')
      ? consumed.split(/\r?\n/).length - 1
      : consumed.split(/\r?\n/).length
    return {
      frontmatter: {},
      body: raw.slice(consumed.length),
      bodyStartLine: consumedLines + 1
    }
  }

  const frontmatter: Record<string, string> = {}
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^\s*([A-Za-z0-9_-]+)\s*:\s*(.+?)\s*$/)
    if (kv) {
      const key = kv[1].toLowerCase()
      const value = kv[2].trim().replace(/^["']|["']$/g, '')
      frontmatter[key] = value
    }
  }

  const consumed = match[0]
  const consumedLines = consumed.endsWith('\n')
    ? consumed.split(/\r?\n/).length - 1
    : consumed.split(/\r?\n/).length

  return {
    frontmatter,
    body: raw.slice(consumed.length),
    bodyStartLine: consumedLines + 1
  }
}

function cleanInlineMd(text: string): string {
  return text
    .replaceAll(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replaceAll(/`([^`]+)`/g, '$1')
    .replaceAll(/\*\*([^*]+)\*\*/g, '$1')
    .replaceAll(/__([^_]+)__/g, '$1')
    .replaceAll(/\*([^*]+)\*/g, '$1')
    .replaceAll(/~~([^~]+)~~/g, '$1')
    .replaceAll(/^[-*+]\s+/g, '')
    .replaceAll(/\s+/g, ' ')
    .trim()
}

/** Normalizes a task or step title for resilient matching between `.md` files and SQLite rows. */
export function normalizeTitleForMatch(text: string): string {
  return cleanInlineMd(text)
    .toLowerCase()
    .replaceAll(/[\s`'"“”‘’()（）[\]【】<>《》,，.。:：;；!！?？\-–—_/\\|+]+/g, '')
    .trim()
}

/** Suggests a short uppercase plan code from a plan title (e.g., `P2`, `O3`, or `P-01`). */
export function suggestPlanCode(title: string): string {
  const trimmed = title.trim()
  const leading = trimmed.match(
    /^(?:[【[]\s*)?([A-Za-z]\d+[A-Za-z]?(?:\.\d+)?|[A-Za-z]{1,4}-\d+[A-Za-z]?(?:\.\d+)?)(?:\s*[】\]])?(?=\s|$|[:：—\-·._(（]|[\u4e00-\u9fa5])/
  )
  if (leading) {
    return leading[1].toUpperCase()
  }
  const inline = trimmed.match(/\b(P\d+(?:\.\d+)?|M\d+|V\d+(?:\.\d+)?|S\d+)\b/i)
  if (inline) {
    return inline[1].toUpperCase()
  }
  return 'P-001'
}

/**
 * Extracts all Markdown checkbox lines (`- [ ]`, `- [/]`, `- [x]`, `* [x]`, `+ [ ]`)
 * outside fenced code blocks, preserving exact 1-based line numbers in the original file.
 */
export function extractMarkdownCheckboxes(markdown: string): MarkdownCheckboxItem[] {
  const { body, bodyStartLine } = parseMarkdownFrontmatter(markdown || '')
  const rawLines = body.split(/\r?\n/)
  const fenceMask = computeFencedLineMask(rawLines)
  const items: MarkdownCheckboxItem[] = []
  let currentHeading: string | undefined

  for (let i = 0; i < rawLines.length; i++) {
    if (fenceMask[i]) continue
    const raw = rawLines[i] ?? ''

    const headingMatch = raw.match(/^#{1,6}\s+(.+?)\s*#*\s*$/)
    if (headingMatch) {
      currentHeading = cleanInlineMd(headingMatch[1])
      continue
    }

    const cb = raw.match(/^\s*[-*+]\s+\[([ xX/])\]\s+(.+)$/)
    if (!cb) continue

    const flag = cb[1]
    const isDone = flag.toLowerCase() === 'x'
    const isInProgress = flag === '/'
    const cleaned = cleanInlineMd(cb[2])
    const codeMatch = cleaned.match(
      /^((?:T|WP|F|B)[-_]?\d+(?:\.\d+)?|[A-Za-z]\d+(?:\.\d+)?)(?:\s*[:：.\-–—]\s*|\s+|(?=[（(【[]))(.+)$/i
    )
    const title = (codeMatch ? codeMatch[2] : cleaned).trim().slice(0, 200)
    items.push({
      code: codeMatch ? codeMatch[1].toUpperCase() : undefined,
      title,
      normalizedTitle: normalizeTitleForMatch(title),
      isDone,
      isInProgress,
      heading: currentHeading,
      sourceLine: bodyStartLine + i
    })
  }

  return items
}

function parseHeadingTree(
  body: string,
  bodyStartLine: number
): { h1?: string; h1Line?: number; preamble: NumberedLine[]; sections: Section[] } {
  const rawLines = body.split(/\r?\n/)
  const fenceMask = computeFencedLineMask(rawLines)

  let h1: string | undefined
  let h1Line: number | undefined
  const preamble: NumberedLine[] = []
  const topSections: Section[] = []
  const stack: Section[] = []

  for (let i = 0; i < rawLines.length; i++) {
    const text = rawLines[i] ?? ''
    const lineNumber = bodyStartLine + i
    const inFence = Boolean(fenceMask[i])

    const headingMatch = !inFence ? text.match(/^(#{1,4})\s+(.+?)\s*#*\s*$/) : null
    if (headingMatch) {
      const level = headingMatch[1].length
      const rawHeading = headingMatch[2].trim()
      const heading = cleanInlineMd(rawHeading)
      if (level === 1 && !h1) {
        h1 = heading
        h1Line = lineNumber
        continue
      }
      const section: Section = {
        level,
        heading,
        rawHeading,
        sourceLine: lineNumber,
        lines: [],
        children: []
      }
      while (stack.length > 0 && stack[stack.length - 1]!.level >= level) {
        stack.pop()
      }
      if (stack.length === 0) {
        topSections.push(section)
      } else {
        stack[stack.length - 1]!.children.push(section)
      }
      stack.push(section)
      continue
    }

    const numbered: NumberedLine = { text, lineNumber, inFence }
    if (stack.length === 0) {
      preamble.push(numbered)
    } else {
      stack[stack.length - 1]!.lines.push(numbered)
    }
  }

  return { h1, h1Line, preamble, sections: topSections }
}

function summarizeLines(lines: readonly NumberedLine[], maxLen = 500): string {
  const kept: string[] = []
  let totalLen = 0

  for (const item of lines) {
    if (item.inFence) continue
    const trimmed = item.text.trim()
    if (!trimmed || /^---+$/.test(trimmed)) continue
    if (/^>\s*\[!/.test(trimmed)) continue
    if (/^\s*[-*+]\s+\[[ xX/]\]\s+/.test(trimmed)) continue
    const cleaned = cleanInlineMd(trimmed.replace(/^>\s*/, ''))
    if (!cleaned) continue
    kept.push(cleaned)
    totalLen += cleaned.length + 1
    if (totalLen >= maxLen) break
  }

  const joined = kept.join('\n').trim()
  return joined.length > maxLen ? `${joined.slice(0, maxLen - 1)}…` : joined
}

function stripLeadingIndex(heading: string): string {
  const stripped = heading
    .replace(/^(?:phase|step|stage|part|阶段|步骤|模块|任务)\s*[A-Za-z0-9.-]+\s*[:：.\-–—]\s*/i, '')
    .replace(/^\d+(?:\.\d+)?\s*[.)、:：\-–—]\s*/, '')
    .trim()
  return stripped || heading
}

function isGoalHeading(heading: string): boolean {
  return /^(goal|goal description|overview|summary|background|objective|目标|背景|概述|背景与目标|需求背景)/i.test(
    heading
  )
}

function isDecisionHeading(heading: string): boolean {
  return /^(user review required|open questions|decisions|design decisions|待拍板|待确认|设计决策|决策|需要确认)/i.test(
    heading
  )
}

function isVerificationHeading(heading: string): boolean {
  return /^(verification|verification plan|testing|test plan|acceptance|acceptance criteria|validation|验收|验收标准|验证|测试|静态质量检查|浏览器验收)/i.test(
    heading
  )
}

function isIgnoreHeading(heading: string): boolean {
  return /^(non-goals|out of scope|references|appendix|非目标|范围外|风险|已知限制|阻塞项|进度记录|progress)/i.test(
    heading
  )
}

function isChangesContainerHeading(heading: string): boolean {
  if (/(总览|概览|索引|目录|overview|summary|index)/i.test(heading)) return false
  return /^(proposed changes|implementation plan|implementation|plan|tasks|steps|work packages|changes|改动方案|实施计划|实施方案|任务包|任务包明细|任务包清单|任务|任务拆解|实施步骤)/i.test(
    heading
  )
}

function parsePriorityToken(text: string): PlanTaskPriority | undefined {
  const lower = text.toLowerCase()
  const explicit = lower.match(/(?:^|[\s[(（【,:：])(p[0-3])(?:$|[\s\])）】,:：])/)
  if (explicit) {
    return explicit[1] as PlanTaskPriority
  }
  if (/(?:^|\s)(?:critical|urgent|紧急)(?:$|\s)/i.test(text)) return 'p0'
  if (/(?:^|\s)(?:high|高优先级)(?:$|\s)/i.test(text)) return 'p1'
  if (/(?:^|\s)(?:low|低优先级)(?:$|\s)/i.test(text)) return 'p3'
  return undefined
}

function parseStatusToken(text: string): PlanTaskStatus | undefined {
  const lower = text.toLowerCase()
  if (/\bblocked\b|\[blocked\]|已阻塞/.test(lower)) return 'blocked'
  if (/\bin[_ -]?review\b|\[in[_ -]?review\]|待验收/.test(lower)) return 'in_review'
  if (/\bplanning\b|\bdraft\b|\[planning\]|待规划/.test(lower)) return 'planning'
  if (/\bin[_ -]?progress\b|\bwip\b|\[in[_ -]?progress\]|进行中|执行中/.test(lower)) {
    return 'in_progress'
  }
  if (/\bdone\b|\bcompleted\b|\[done\]|已完成|✅/.test(lower)) return 'done'
  if (/\btodo\b|\[todo\]|待实施/.test(lower)) return 'todo'
  return undefined
}

interface ParsedHeaderMeta {
  code?: string
  title: string
  priority?: PlanTaskPriority
  moduleTag?: string
  explicitStatus?: PlanTaskStatus
  owner?: 'lead'
}

const LEAD_OWNER_TOKEN_RE = /^(?:主控端|主控|lead|coordinator)$/i
const LEAD_OWNER_MARKER_RE = /[[【（(]\s*(主控端|主控|lead|coordinator)\s*[\]】）)]/gi

/**
 * Strips coordinator ownership markers such as `（主控端）`, `[主控端]`, `【lead】` from a task title.
 * Exported for unit tests.
 */
export function extractLeadOwnerMarker(text: string): { text: string; owner?: 'lead' } {
  let found = false
  const stripped = text.replace(LEAD_OWNER_MARKER_RE, () => {
    found = true
    return ' '
  })
  return found ? { text: stripped.replaceAll(/\s+/g, ' ').trim(), owner: 'lead' } : { text }
}

/** Parses a `负责：主控端` / `owner: lead` sub-item value. */
export function parseTaskOwnerValue(raw: string): 'lead' | 'implementer' | null {
  const value = cleanInlineMd(raw).trim()
  if (!value) return null
  if (LEAD_OWNER_TOKEN_RE.test(value)) return 'lead'
  if (/^(?:实施端|实施|implementer|worker|全栈)$/i.test(value)) return 'implementer'
  return null
}

function parseTaskHeader(rawHeading: string): ParsedHeaderMeta {
  let working = cleanInlineMd(rawHeading)
  let code: string | undefined
  let priority: PlanTaskPriority | undefined
  let moduleTag: string | undefined
  let explicitStatus: PlanTaskStatus | undefined
  let owner: 'lead' | undefined

  // 0. Coordinator ownership markers must be stripped before bracket tags (else `[主控端]` becomes moduleTag)
  const leadMarker = extractLeadOwnerMarker(working)
  if (leadMarker.owner) {
    owner = leadMarker.owner
    working = leadMarker.text
  }

  // 1. Extract leading explicit task code: T-01, T01, WP-02, F-01, B-01, TASK-1
  const codeMatch = working.match(
    /^(?:[【[]\s*)?((?:T|WP|F|B|TASK)[-_]?\d+(?:\.\d+)?)(?:\s*[】\]])?(?:\s*[:：.\-–—]\s*|\s+|(?=[（(【[]))(.*)$/i
  )
  if (codeMatch) {
    code = codeMatch[1].toUpperCase()
    working = (codeMatch[2] ?? '').trim()
  } else {
    working = stripLeadingIndex(working)
  }

  // 2. Extract leading/inline bracket tags like [P0], [auth], [done]
  const tagRe = /\[([^\]]+)\]/g
  let tagMatch: RegExpExecArray | null
  const tagsToStrip: string[] = []
  while ((tagMatch = tagRe.exec(working)) !== null) {
    const inner = tagMatch[1].trim()
    const lower = inner.toLowerCase()
    if (/^p[0-3]$/.test(lower)) {
      priority = lower as PlanTaskPriority
      tagsToStrip.push(tagMatch[0])
    } else if (parseStatusToken(`[${inner}]`)) {
      explicitStatus = parseStatusToken(`[${inner}]`)
      tagsToStrip.push(tagMatch[0])
    } else if (!NON_MODULE_BRACKET_TAGS.has(lower) && inner.length <= 32 && !moduleTag) {
      moduleTag = inner
      tagsToStrip.push(tagMatch[0])
    }
  }

  for (const tag of tagsToStrip) {
    working = working.replace(tag, ' ')
  }

  // 3. Check trailing parenthetical priority/status like (P1) or (done) / (已完成)
  const parenRe = /[（(]([^)）]{1,24})[)）]\s*$/
  const parenMatch = working.match(parenRe)
  if (parenMatch) {
    const inner = parenMatch[1].trim()
    const p = parsePriorityToken(inner)
    const s = parseStatusToken(inner)
    if (p && !priority) {
      priority = p
      working = working.slice(0, parenMatch.index).trim()
    } else if (s && !explicitStatus) {
      explicitStatus = s
      working = working.slice(0, parenMatch.index).trim()
    }
  }

  // Check trailing emoji/status markers
  if (!explicitStatus) {
    if (working.includes('✅')) {
      explicitStatus = 'done'
      working = working.replaceAll('✅', ' ')
    }
  }

  const finalTitle = working.replaceAll(/\s+/g, ' ').trim() || cleanInlineMd(rawHeading)
  return { code, title: finalTitle, priority, moduleTag, explicitStatus, ...(owner ? { owner } : {}) }
}

function inferTaskStatus(
  steps: readonly ParsedPlanStep[],
  explicitStatus?: PlanTaskStatus,
  taskCheckboxFlag?: ' ' | '/' | 'x' | 'X'
): PlanTaskStatus {
  if (explicitStatus === 'blocked' || explicitStatus === 'in_review' || explicitStatus === 'planning') {
    return explicitStatus
  }

  const checkboxSteps = steps.filter((s) => s.hasCheckbox)
  if (checkboxSteps.length > 0) {
    const doneCount = checkboxSteps.filter((s) => s.isDone).length
    const hasInProgress = checkboxSteps.some((s) => s.isInProgress)
    if (doneCount === checkboxSteps.length) return 'done'
    if (doneCount > 0 || hasInProgress) return 'in_progress'
    return explicitStatus ?? 'todo'
  }

  if (taskCheckboxFlag) {
    if (taskCheckboxFlag.toLowerCase() === 'x') return 'done'
    if (taskCheckboxFlag === '/') return 'in_progress'
    return explicitStatus ?? 'todo'
  }

  return explicitStatus ?? 'todo'
}

interface ExtractedBodyDetails {
  checkboxSteps: ParsedPlanStep[]
  fallbackSteps: ParsedPlanStep[]
  descriptionLines: string[]
  acceptanceLines: string[]
  priority?: PlanTaskPriority
  moduleTag?: string
  explicitStatus?: PlanTaskStatus
}

function extractBodyDetails(lines: readonly NumberedLine[], hintTarget?: string): ExtractedBodyDetails {
  const checkboxSteps: ParsedPlanStep[] = []
  const fallbackSteps: ParsedPlanStep[] = []
  const descriptionLines: string[] = []
  const acceptanceLines: string[] = []
  let priority: PlanTaskPriority | undefined
  let moduleTag: string | undefined
  let explicitStatus: PlanTaskStatus | undefined
  let inAcceptanceBlock = false

  for (const item of lines) {
    if (item.inFence) {
      descriptionLines.push(item.text)
      continue
    }

    const raw = item.text
    const trimmed = raw.trim()

    if (!trimmed) {
      inAcceptanceBlock = false
      if (descriptionLines.length > 0) {
        descriptionLines.push('')
      }
      continue
    }

    // Check explicit inline acceptance header like "**Acceptance:**" or "验收标准："
    const accHeader = trimmed.match(
      /^(?:\*\*)?(?:acceptance(?:\s+criteria)?|验收标准|验收|完成标志)(?:\*\*)?\s*[:：]\s*(.*)$/i
    )
    if (accHeader) {
      inAcceptanceBlock = true
      const inlineText = accHeader[1]?.trim()
      if (inlineText) {
        acceptanceLines.push(inlineText)
      }
      continue
    }

    // Check inline metadata bullets / lines (Priority / Module / Status)
    const metaKv = trimmed.match(
      /^(?:[-*+]\s+)?(?:\*\*)?(priority|优先级|module|module_tag|模块|status|状态)(?:\*\*)?\s*[:：]\s*(.+)$/i
    )
    if (metaKv) {
      const key = metaKv[1].toLowerCase()
      const val = cleanInlineMd(metaKv[2])
      if (key === 'priority' || key === '优先级') {
        priority = parsePriorityToken(val) ?? priority
      } else if (key === 'module' || key === 'module_tag' || key === '模块') {
        if (val) moduleTag = val.slice(0, 48)
      } else if (key === 'status' || key === '状态') {
        explicitStatus = parseStatusToken(val) ?? explicitStatus
      }
      continue
    }

    // Explicit checkbox step
    const cb = raw.match(/^\s*[-*+]\s+\[([ xX/])\]\s+(.+)$/)
    if (cb) {
      const flag = cb[1]
      const cleaned = cleanInlineMd(cb[2])
      const codeMatch = cleaned.match(
        /^((?:T|WP|F|B)[-_]?\d+(?:\.\d+)?|[A-Za-z]\d+(?:\.\d+)?)(?:\s*[:：.\-–—]\s*|\s+|(?=[（(【[]))(.+)$/i
      )
      const stepTitle = (codeMatch ? codeMatch[2] : cleaned).trim().slice(0, 200)
      checkboxSteps.push({
        code: codeMatch ? codeMatch[1].toUpperCase() : undefined,
        title: stepTitle,
        isDone: flag.toLowerCase() === 'x',
        ...(flag === '/' ? { isInProgress: true } : {}),
        hasCheckbox: true,
        sourceLine: item.lineNumber
      })
      continue
    }

    if (inAcceptanceBlock) {
      acceptanceLines.push(trimmed)
      continue
    }

    // Inline acceptance bullet like "- 验收：..."
    const inlineAccBullet = trimmed.match(/^[-*+]\s+(?:验收标准|验收|完成标志|acceptance)\s*[:：]\s*(.+)$/i)
    if (inlineAccBullet) {
      acceptanceLines.push(inlineAccBullet[1].trim())
      continue
    }

    // Fallback numbered or top-level bullet step
    const numMatch = raw.match(/^\s{0,2}\d+[.)]\s+(.+)$/)
    if (numMatch) {
      const text = cleanInlineMd(numMatch[1])
      if (text.length >= 2) {
        const title = hintTarget && !text.includes(hintTarget) ? `${hintTarget}: ${text}` : text
        fallbackSteps.push({
          title: title.slice(0, 200),
          isDone: false,
          hasCheckbox: false,
          sourceLine: item.lineNumber
        })
      }
      continue
    }

    const bulletMatch = raw.match(/^[-*+]\s+(.+)$/)
    if (bulletMatch) {
      const text = cleanInlineMd(bulletMatch[1])
      if (text.length >= 2) {
        const title = hintTarget && !text.includes(hintTarget) ? `${hintTarget}: ${text}` : text
        fallbackSteps.push({
          title: title.slice(0, 200),
          isDone: false,
          hasCheckbox: false,
          sourceLine: item.lineNumber
        })
      }
      continue
    }

    descriptionLines.push(raw)
  }

  return {
    checkboxSteps,
    fallbackSteps,
    descriptionLines,
    acceptanceLines,
    priority,
    moduleTag,
    explicitStatus
  }
}

function normalizeMarkdownBlock(lines: readonly string[], maxLen = 2000): string {
  const joined = lines.join('\n').replaceAll(/\n{3,}/g, '\n\n').trim()
  return joined.length > maxLen ? `${joined.slice(0, maxLen - 1)}…` : joined
}

function extractPathAliases(body: string): Map<string, string> {
  const aliases = new Map<string, string>()
  const lines = body.split(/\r?\n/)
  const fenceMask = computeFencedLineMask(lines)
  for (let i = 0; i < lines.length; i++) {
    if (fenceMask[i]) continue
    const line = (lines[i] ?? '').replace(/^>\s*/, '').trim()
    const m = line.match(/^[-*+]\s+`(\$[A-Za-z0-9_]+)`\s*=\s*`([^`]+)`/)
    if (m?.[1] && m[2]) {
      aliases.set(m[1], m[2].replace(/\/+$/, ''))
    }
  }
  return aliases
}

function expandAliasPath(rawPath: string, aliases?: ReadonlyMap<string, string>): string {
  let resolved = rawPath.trim()
  if (aliases && aliases.size > 0 && resolved.startsWith('$')) {
    const slashIdx = resolved.indexOf('/')
    const aliasKey = slashIdx >= 0 ? resolved.slice(0, slashIdx) : resolved
    const replacement = aliases.get(aliasKey)
    if (replacement) {
      resolved = slashIdx >= 0 ? `${replacement}${resolved.slice(slashIdx)}` : replacement
    }
  }
  return resolved
}

function extractFilePathsFromLine(
  text: string,
  aliases?: ReadonlyMap<string, string>
): string[] {
  const paths: string[] = []
  const seen = new Set<string>()
  const codeSpanRe = /`([^`]+)`/g
  let m: RegExpExecArray | null
  while ((m = codeSpanRe.exec(text)) !== null) {
    const raw = m[1].trim()
    if (!raw) continue
    if (
      raw.startsWith('$') ||
      raw.includes('/') ||
      /\.(?:java|ts|tsx|js|jsx|mjs|cjs|sql|py|xml|json|yml|yaml|md|css|html)$/i.test(raw)
    ) {
      const expanded = expandAliasPath(raw, aliases)
      if (!seen.has(expanded)) {
        seen.add(expanded)
        paths.push(expanded)
      }
    }
  }
  return paths
}

function extractTaskDependencies(raw: string, ownCode?: string): string[] {
  const trimmed = cleanInlineMd(raw)
  if (!trimmed || /^(?:无|none|n\/a|-)$/i.test(trimmed)) return []
  const deps: string[] = []
  const seen = new Set<string>()
  const ownUpper = ownCode?.toUpperCase()
  const re = /\b((?:T|WP|TASK)[-_]?\d+)\b/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(trimmed)) !== null) {
    const code = m[1].toUpperCase()
    if (code === ownUpper || seen.has(code)) continue
    seen.add(code)
    deps.push(code)
  }
  return deps
}

function extractAcceptanceRefs(text: string): string[] {
  const refs: string[] = []
  const seen = new Set<string>()
  const re = /\b(AC[-_]\d+)\b/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const code = m[1].toUpperCase().replace('_', '-')
    if (!seen.has(code)) {
      seen.add(code)
      refs.push(code)
    }
  }
  return refs
}

function inferInlineModuleTag(title: string): string {
  const m = title.match(/^([a-z][a-z0-9_-]{1,24})(?:\s*[-/]\s*[a-z][a-z0-9_-]{1,24})?\s*[:：]/i)
  return m?.[1] ? m[1].toLowerCase() : ''
}

/**
 * Extracts nested task checkboxes such as:
 * - [ ] T-01 Backend setup
 *   - [x] Create schema
 *   - [ ] Add tests
 * or top-level checkboxes that contain indented sub-checkboxes.
 */
function extractNestedCheckboxTasks(
  lines: readonly NumberedLine[],
  defaultModuleTag: string,
  pathAliases?: ReadonlyMap<string, string>
): ParsedPlanTask[] {
  let hasExplicitTaskCodes = false
  let hasIndentedSubCheckboxes = false

  for (const item of lines) {
    if (item.inFence) continue
    if (/^[-*+]\s+\[[ xX/]\]\s+(?:[*`_【[\s]*)?(?:T|WP|F|B|TASK)[-_]?\d+/i.test(item.text)) {
      hasExplicitTaskCodes = true
    }
    if (/^\s{2,}[-*+]\s+\[[ xX/]\]\s+/.test(item.text)) {
      hasIndentedSubCheckboxes = true
    }
  }

  if (!hasExplicitTaskCodes && !hasIndentedSubCheckboxes) {
    return []
  }

  const tasks: ParsedPlanTask[] = []
  interface PendingTask {
    code?: string
    title: string
    flag: ' ' | '/' | 'x' | 'X'
    priority: PlanTaskPriority
    moduleTag: string
    explicitStatus?: PlanTaskStatus
    sourceLine: number
    metaLines: string[]
    acceptanceLines: string[]
    steps: ParsedPlanStep[]
    dependsOn: string[]
    modifyFiles: string[]
    createFiles: string[]
    refFiles: string[]
    outOfScope?: string
    smokeAcs: string[]
    basis?: string
    owner?: 'lead'
    ownerFromField?: boolean
  }

  let current: PendingTask | null = null

  const flush = () => {
    if (!current) return
    const steps: ParsedPlanStep[] =
      current.steps.length > 0
        ? current.steps
        : [
            {
              ...(current.code ? { code: current.code } : {}),
              title: current.title,
              isDone: current.flag.toLowerCase() === 'x',
              ...(current.flag === '/' ? { isInProgress: true } : {}),
              hasCheckbox: true,
              sourceLine: current.sourceLine
            }
          ]

    tasks.push({
      ...(current.code ? { code: current.code } : {}),
      title: current.title.slice(0, 160),
      descriptionMd: normalizeMarkdownBlock(current.metaLines, 4000),
      acceptanceMd: normalizeMarkdownBlock(current.acceptanceLines, 1500),
      status: inferTaskStatus(steps, current.explicitStatus, current.flag),
      priority: current.priority,
      moduleTag: current.moduleTag || inferInlineModuleTag(current.title) || defaultModuleTag,
      sourceLine: current.sourceLine,
      steps,
      ...(current.dependsOn.length > 0 ? { dependsOn: current.dependsOn } : {}),
      ...(current.modifyFiles.length > 0 ? { modifyFiles: current.modifyFiles } : {}),
      ...(current.createFiles.length > 0 ? { createFiles: current.createFiles } : {}),
      ...(current.refFiles.length > 0 ? { refFiles: current.refFiles } : {}),
      ...(current.outOfScope ? { outOfScope: current.outOfScope } : {}),
      ...(current.smokeAcs.length > 0 ? { smokeAcs: current.smokeAcs } : {}),
      ...(current.basis ? { basis: current.basis } : {}),
      ...(current.owner ? { owner: current.owner } : {})
    })
    current = null
  }

  for (const item of lines) {
    if (item.inFence) continue

    const topCb = item.text.match(/^[-*+]\s+\[([ xX/])\]\s+(.+)$/)
    if (topCb) {
      flush()
      const flag = topCb[1] as ' ' | '/' | 'x' | 'X'
      const header = parseTaskHeader(topCb[2])
      current = {
        code: header.code,
        title: header.title,
        flag,
        priority: header.priority ?? 'p2',
        moduleTag: header.moduleTag ?? '',
        explicitStatus: header.explicitStatus,
        sourceLine: item.lineNumber,
        metaLines: [],
        acceptanceLines: [],
        steps: [],
        dependsOn: [],
        modifyFiles: [],
        createFiles: [],
        refFiles: [],
        smokeAcs: [],
        ...(header.owner ? { owner: header.owner } : {})
      }
      continue
    }

    if (!current) continue

    const subCb = item.text.match(/^\s{2,}[-*+]\s+\[([ xX/])\]\s+(.+)$/)
    if (subCb) {
      const flag = subCb[1]
      const cleaned = cleanInlineMd(subCb[2])
      const codeMatch = cleaned.match(
        /^((?:T|WP|F|B)[-_]?\d+(?:\.\d+)?|[A-Za-z]\d+(?:\.\d+)?)(?:\s*[:：.\-–—]\s*|\s+|(?=[（(【[]))(.+)$/i
      )
      current.steps.push({
        code: codeMatch ? codeMatch[1].toUpperCase() : undefined,
        title: (codeMatch ? codeMatch[2] : cleaned).trim().slice(0, 200),
        isDone: flag.toLowerCase() === 'x',
        ...(flag === '/' ? { isInProgress: true } : {}),
        hasCheckbox: true,
        sourceLine: item.lineNumber
      })
      continue
    }

    const subBullet = item.text.match(/^\s{2,}[-*+]\s+(.+)$/)
    if (subBullet) {
      const content = subBullet[1].trim()
      const acc = content.match(/^(?:完成标志|验收标准|验收|acceptance)\s*[:：]\s*(.+)$/i)
      if (acc) {
        const accBody = acc[1].trim()
        current.acceptanceLines.push(accBody)
        for (const ac of extractAcceptanceRefs(accBody)) {
          if (!current.smokeAcs.includes(ac)) current.smokeAcs.push(ac)
        }
        continue
      }

      const smoke = content.match(/^(?:冒烟|smoke)\s*[:：]\s*(.+)$/i)
      if (smoke) {
        for (const ac of extractAcceptanceRefs(smoke[1])) {
          if (!current.smokeAcs.includes(ac)) current.smokeAcs.push(ac)
        }
        current.metaLines.push(content)
        continue
      }

      const depMatch = content.match(/^(?:依赖|depends_on|dependencies)\s*[:：]\s*(.+)$/i)
      if (depMatch) {
        for (const dep of extractTaskDependencies(depMatch[1], current.code)) {
          if (!current.dependsOn.includes(dep)) current.dependsOn.push(dep)
        }
        current.metaLines.push(content)
        continue
      }

      const ownerMatch = content.match(/^(?:负责|owner)\s*[:：]\s*(.+)$/i)
      if (ownerMatch) {
        // Structured owner field wins over title markers
        const parsedOwner = parseTaskOwnerValue(ownerMatch[1])
        if (parsedOwner) {
          current.owner = parsedOwner === 'lead' ? 'lead' : undefined
          current.ownerFromField = true
        }
        current.metaLines.push(content)
        continue
      }

      const basisMatch = content.match(/^(?:依据|basis)\s*[:：]\s*(.+)$/i)
      if (basisMatch) {
        current.basis = cleanInlineMd(basisMatch[1])
        current.metaLines.push(content)
        continue
      }

      const modifyMatch = content.match(/^(?:修改|modify)\s*[:：]\s*(.+)$/i)
      if (modifyMatch) {
        for (const fp of extractFilePathsFromLine(modifyMatch[1], pathAliases)) {
          if (!current.modifyFiles.includes(fp)) current.modifyFiles.push(fp)
        }
        current.metaLines.push(content)
        continue
      }

      const createMatch = content.match(/^(?:新增|create|add)\s*[:：]\s*(.+)$/i)
      if (createMatch) {
        for (const fp of extractFilePathsFromLine(createMatch[1], pathAliases)) {
          if (!current.createFiles.includes(fp)) current.createFiles.push(fp)
        }
        current.metaLines.push(content)
        continue
      }

      const refMatch = content.match(/^(?:参考样例|参考|reference)\s*[:：]\s*(.+)$/i)
      if (refMatch) {
        for (const fp of extractFilePathsFromLine(refMatch[1], pathAliases)) {
          if (!current.refFiles.includes(fp)) current.refFiles.push(fp)
        }
        current.metaLines.push(content)
        continue
      }

      const outMatch = content.match(/^(?:不做|out_of_scope|non-goals)\s*[:：]\s*(.+)$/i)
      if (outMatch) {
        current.outOfScope = cleanInlineMd(outMatch[1])
        current.metaLines.push(content)
        continue
      }

      current.metaLines.push(content)
    }
  }

  flush()
  return tasks
}

function buildTaskFromSection(
  section: Section,
  defaultModuleTag: string,
  options?: { treatAsVerification?: boolean }
): ParsedPlanTask {
  const header = parseTaskHeader(section.rawHeading)
  const ownDetails = extractBodyDetails(section.lines)

  const allCheckboxSteps: ParsedPlanStep[] = [...ownDetails.checkboxSteps]
  const allFallbackSteps: ParsedPlanStep[] = [...ownDetails.fallbackSteps]
  const descriptionLines: string[] = [...ownDetails.descriptionLines]
  const acceptanceLines: string[] = [...ownDetails.acceptanceLines]
  let priority = header.priority ?? ownDetails.priority ?? 'p2'
  let moduleTag = header.moduleTag ?? ownDetails.moduleTag ?? defaultModuleTag
  const explicitStatus = header.explicitStatus ?? ownDetails.explicitStatus

  for (const child of section.children) {
    const cleanChildH = stripLeadingIndex(child.heading)

    // Acceptance / Verification subsection inside a task goes to acceptanceMd
    if (isVerificationHeading(cleanChildH) && !options?.treatAsVerification) {
      const childDetails = extractBodyDetails(child.lines)
      for (const l of child.lines) {
        if (l.text.trim()) {
          acceptanceLines.push(l.text)
        }
      }
      if (childDetails.checkboxSteps.length > 0) {
        allCheckboxSteps.push(...childDetails.checkboxSteps)
      }
      continue
    }

    // Antigravity file target subsection: #### [NEW] [file.ts](file:///...)
    const fileActionMatch = child.rawHeading.match(/^\[?(MODIFY|NEW|DELETE|ADD|UPDATE)\]?\s+(.+)$/i)
    if (fileActionMatch) {
      const actionLabel = fileActionMatch[1].toUpperCase()
      const targetName = cleanInlineMd(fileActionMatch[2])
      const childDetails = extractBodyDetails(child.lines, targetName)
      if (childDetails.checkboxSteps.length > 0) {
        allCheckboxSteps.push(...childDetails.checkboxSteps)
      } else if (childDetails.fallbackSteps.length > 0) {
        allFallbackSteps.push(...childDetails.fallbackSteps)
      } else {
        allFallbackSteps.push({
          title: `[${actionLabel}] ${targetName}`.slice(0, 200),
          isDone: false,
          hasCheckbox: false,
          sourceLine: child.sourceLine
        })
      }
      if (childDetails.descriptionLines.length > 0) {
        descriptionLines.push(`#### ${child.rawHeading}`, ...childDetails.descriptionLines)
      }
      if (childDetails.acceptanceLines.length > 0) {
        acceptanceLines.push(...childDetails.acceptanceLines)
      }
      continue
    }

    const childDetails = extractBodyDetails(child.lines)
    if (childDetails.priority && priority === 'p2') priority = childDetails.priority
    if (childDetails.moduleTag && !moduleTag) moduleTag = childDetails.moduleTag
    if (childDetails.checkboxSteps.length > 0) {
      allCheckboxSteps.push(...childDetails.checkboxSteps)
    } else if (childDetails.fallbackSteps.length > 0) {
      allFallbackSteps.push(...childDetails.fallbackSteps)
    } else {
      allFallbackSteps.push({
        title: stripLeadingIndex(child.heading).slice(0, 200),
        isDone: false,
        hasCheckbox: false,
        sourceLine: child.sourceLine
      })
    }
    if (childDetails.descriptionLines.length > 0) {
      descriptionLines.push(...childDetails.descriptionLines)
    }
    if (childDetails.acceptanceLines.length > 0) {
      acceptanceLines.push(...childDetails.acceptanceLines)
    }
  }

  const steps = allCheckboxSteps.length > 0 ? allCheckboxSteps : allFallbackSteps
  const status = inferTaskStatus(steps, explicitStatus)
  const acceptanceMd = options?.treatAsVerification
    ? normalizeMarkdownBlock(
        [
          ...acceptanceLines,
          ...steps.map((s) => `- ${s.title}`)
        ],
        1500
      )
    : normalizeMarkdownBlock(acceptanceLines, 1500)

  return {
    ...(header.code ? { code: header.code } : {}),
    title: header.title.slice(0, 160),
    descriptionMd: normalizeMarkdownBlock(descriptionLines, 2000),
    acceptanceMd,
    status,
    priority,
    moduleTag,
    sourceLine: section.sourceLine,
    steps,
    ...(header.owner ? { owner: header.owner } : {})
  }
}

function isFileActionSubheading(section: Section): boolean {
  return /^\[?(MODIFY|NEW|DELETE|ADD|UPDATE)\]?\s+/i.test(section.rawHeading)
}

function sectionChildrenAreTasks(section: Section): boolean {
  if (section.children.length === 0) return false
  const nonMetaChildren = section.children.filter(
    (c) => !isVerificationHeading(stripLeadingIndex(c.heading)) && !isFileActionSubheading(c)
  )
  return nonMetaChildren.length > 0
}

function extractTasksFromContainer(
  container: Section,
  defaultModuleTag: string,
  pathAliases?: ReadonlyMap<string, string>
): ParsedPlanTask[] {
  const tasks: ParsedPlanTask[] = []

  // Capture any nested checkbox tasks directly under the container heading before children
  if (container.lines.length > 0) {
    const nested = extractNestedCheckboxTasks(container.lines, defaultModuleTag, pathAliases)
    if (nested.length > 0) {
      tasks.push(...nested)
    }
  }

  if (sectionChildrenAreTasks(container)) {
    const parentHeader = parseTaskHeader(container.rawHeading)
    const inheritedModule = parentHeader.moduleTag ?? defaultModuleTag
    for (const child of container.children) {
      const cleanChild = stripLeadingIndex(child.heading)
      if (isIgnoreHeading(cleanChild) || isDecisionHeading(cleanChild)) continue
      tasks.push(buildTaskFromSection(child, inheritedModule))
    }
    return tasks
  }

  if (tasks.length > 0) {
    return tasks
  }

  const task = buildTaskFromSection(container, defaultModuleTag)
  if (task.steps.length > 0 || task.descriptionMd.length > 0) {
    tasks.push(task)
  }
  return tasks
}

function parseTaskCompanionMarkdown(taskMarkdown: string, defaultModuleTag: string): ParsedPlanTask[] {
  const { body, bodyStartLine } = parseMarkdownFrontmatter(taskMarkdown)
  const tree = parseHeadingTree(body, bodyStartLine)
  const tasks: ParsedPlanTask[] = []

  for (const sec of tree.sections) {
    tasks.push(...extractTasksFromContainer(sec, defaultModuleTag))
  }

  if (tasks.length === 0) {
    const nested = extractNestedCheckboxTasks(tree.preamble, defaultModuleTag)
    if (nested.length > 0) {
      return nested
    }
    const details = extractBodyDetails(tree.preamble)
    const steps = details.checkboxSteps.length > 0 ? details.checkboxSteps : details.fallbackSteps
    if (steps.length > 0) {
      tasks.push({
        title: tree.h1 ?? 'Tasks',
        descriptionMd: normalizeMarkdownBlock(details.descriptionLines, 1500),
        acceptanceMd: normalizeMarkdownBlock(details.acceptanceLines, 1500),
        status: inferTaskStatus(steps),
        priority: 'p2',
        moduleTag: defaultModuleTag,
        sourceLine: tree.h1Line ?? steps[0]?.sourceLine ?? 1,
        steps
      })
    }
  }

  return tasks
}

function extractDependencyOrder(body: string): string[] {
  const lines = body.split(/\r?\n/)
  const fenceMask = computeFencedLineMask(lines)
  for (let i = 0; i < lines.length; i++) {
    if (fenceMask[i]) continue
    const clean = (lines[i] ?? '').replace(/^>\s*/, '').trim()
    if (!/(?:依赖图|实施顺序|dependency\s*order)/i.test(clean)) continue
    const matches = clean.match(/\b(?:T|WP|TASK)[-_]?\d+\b/gi)
    if (matches && matches.length >= 2) {
      const seen = new Set<string>()
      const ordered: string[] = []
      for (const m of matches) {
        const upper = m.toUpperCase()
        if (!seen.has(upper)) {
          seen.add(upper)
          ordered.push(upper)
        }
      }
      return ordered
    }
  }
  return []
}

function extractSelfChecks(tree: { sections: Section[] }): ParsedSelfCheckItem[] {
  const sec = tree.sections.find((s) => /自查要点|self[- ]?check/i.test(s.heading))
  if (!sec) return []
  const items: ParsedSelfCheckItem[] = []
  for (const line of sec.lines) {
    if (line.inFence) continue
    const trimmed = line.text.trim()
    if (!trimmed.startsWith('|')) continue
    const cells = trimmed
      .slice(1, trimmed.endsWith('|') ? -1 : undefined)
      .split('|')
      .map((c) => c.trim())
    if (cells.length < 2) continue
    const code = cells[0] ?? ''
    if (!/^[A-Za-z]+\d+$/.test(code)) continue
    const requirement = cleanInlineMd(cells[1] ?? '')
    const evidence = cleanInlineMd(cells[2] ?? '')
    if (!requirement) continue
    items.push({
      code: code.toUpperCase(),
      requirement,
      evidence,
      isDone: evidence.length > 0 && !/^(?:-|—|待填|none)$/i.test(evidence),
      sourceLine: line.lineNumber
    })
  }
  return items
}

export function classifyBlockerTier(
  title: string,
  detail: string,
  category: ParsedBlockerItem['category']
): PlanBlockerTier {
  const haystack = `${title} ${detail}`
  // Tier C: requires product/contract decision or destructive/architecture choice
  if (
    /契约|业务语义|多种方案|删减|破坏性|拍板|设计取舍|缺少后端读\/写|未定义|主体类型确认/.test(
      haystack
    ) ||
    (category === 'guess' && !/重名|同名|命名|别名|路径|包路径|门禁|列名/.test(haystack))
  ) {
    return 'tier_c'
  }
  // Tier B: small controlled patch in owner-only shared packages / starter libs / gate allowlist
  if (
    /packages\/api|packages\/ui|transport\.ts|starter-|底座|工具方法|只读|门禁\s*16|quality:allow|循环依赖/.test(
      haystack
    )
  ) {
    return 'tier_b'
  }
  // Tier A: missing file list, naming collision, package suffix, migration columns, aliases, i18n, pagination
  return 'tier_a'
}

function extractBlockers(tree: { sections: Section[] }): ParsedBlockerItem[] {
  const sec = tree.sections.find((s) => /开工核对|阻塞|blocker/i.test(s.heading))
  if (!sec) return []

  const items: ParsedBlockerItem[] = []
  let currentCategory: ParsedBlockerItem['category'] = 'general'
  let currentItem: {
    category: ParsedBlockerItem['category']
    title: string
    detailLines: string[]
    sourceLine: number
  } | null = null

  const flush = (): void => {
    if (!currentItem) return
    const detail = currentItem.detailLines.join('\n').trim()
    const cleanTitle = cleanInlineMd(currentItem.title)
    if (cleanTitle && !/^(?:无|无[。.]?|none|n\/a)$/i.test(cleanTitle)) {
      items.push({
        category: currentItem.category,
        title: cleanTitle.slice(0, 180),
        detail,
        tier: classifyBlockerTier(cleanTitle, detail, currentItem.category),
        sourceLine: currentItem.sourceLine
      })
    }
    currentItem = null
  }

  for (const line of sec.lines) {
    if (line.inFence) continue
    const raw = line.text
    const trimmed = raw.trim()
    if (!trimmed) continue

    const catMatch = trimmed.match(
      /^[-*+]\s+(需要猜的地方|互相矛盾的要求|与现有代码对不上)\s*[:：]\s*(.*)$/
    )
    if (catMatch) {
      flush()
      const label = catMatch[1]
      currentCategory =
        label === '需要猜的地方'
          ? 'guess'
          : label === '互相矛盾的要求'
            ? 'conflict'
            : 'mismatch'
      const inlineRest = catMatch[2]?.trim()
      if (inlineRest && !/^(?:无|无[。.]?|none|n\/a)$/i.test(inlineRest)) {
        currentItem = {
          category: currentCategory,
          title: inlineRest,
          detailLines: [],
          sourceLine: line.lineNumber
        }
      }
      continue
    }

    const numberedOrBullet = raw.match(/^\s{2,}(?:\d+[.)]|[-*+])\s+(.+)$/)
    if (numberedOrBullet) {
      const content = numberedOrBullet[1].trim()
      // Deeply indented sub-bullet (4+ spaces) belongs to current blocker item's detail
      if (/^\s{4,}/.test(raw) && currentItem) {
        currentItem.detailLines.push(cleanInlineMd(content))
        continue
      }
      flush()
      const splitIdx = content.indexOf('：')
      const colonIdx = splitIdx >= 0 ? splitIdx : content.indexOf(':')
      const titlePart = colonIdx > 0 && colonIdx < 120 ? content.slice(0, colonIdx) : content
      const restPart = colonIdx > 0 && colonIdx < 120 ? content.slice(colonIdx + 1).trim() : ''
      currentItem = {
        category: currentCategory,
        title: titlePart,
        detailLines: restPart ? [cleanInlineMd(restPart)] : [],
        sourceLine: line.lineNumber
      }
    }
  }
  flush()
  return items
}

export function parseAcceptanceMarkdown(markdown: string): ParsedAcceptanceCase[] {
  const { body, bodyStartLine } = parseMarkdownFrontmatter(markdown || '')
  const tree = parseHeadingTree(body, bodyStartLine)
  const cases: ParsedAcceptanceCase[] = []

  const visitSections = (sections: readonly Section[]): void => {
    for (const sec of sections) {
      const acMatch = sec.rawHeading.match(
        /^(AC[-_]\d+)\s*(?:\[([^\]]+)\])?\s*(?:\[(P[0-3])\])?\s*(.+)$/i
      )
      if (acMatch) {
        const code = acMatch[1].toUpperCase().replace('_', '-')
        const category = acMatch[2]?.trim()
        const priority = (acMatch[3]?.toLowerCase() as PlanTaskPriority | undefined) ?? 'p1'
        const title = cleanInlineMd(acMatch[4] ?? '')

        let basis: string | undefined
        let precondition: string | undefined
        const stepsLines: string[] = []
        const expectedLines: string[] = []
        const evidenceLines: string[] = []
        let activeKey: 'steps' | 'expected' | 'evidence' | null = null
        let detectedStatus: ParsedAcceptanceCase['status'] = 'pending'

        for (const line of sec.lines) {
          if (line.inFence) continue
          const raw = line.text
          const trimmed = raw.trim()
          if (!trimmed) continue

          const topField = trimmed.match(
            /^[-*+]\s+(依据|前置|操作|期望|证据|第\s*\d+\s*轮|结果|结论)\s*(?:（[^）]*）)?\s*[:：]\s*(.*)$/
          )
          if (topField) {
            const key = topField[1]
            const val = topField[2]?.trim() ?? ''
            if (key === '依据') {
              basis = cleanInlineMd(val)
              activeKey = null
            } else if (key === '前置') {
              precondition = cleanInlineMd(val)
              activeKey = null
            } else if (key === '操作') {
              activeKey = 'steps'
              if (val) stepsLines.push(val)
            } else if (key === '期望') {
              activeKey = 'expected'
              if (val) expectedLines.push(val)
            } else if (key === '证据') {
              activeKey = 'evidence'
              if (val) evidenceLines.push(val)
            } else {
              activeKey = 'evidence'
              if (val) evidenceLines.push(`${key}：${val}`)
              if (/\bFAIL\b|失败|不通过|缺陷/i.test(val)) {
                detectedStatus = 'failed'
              } else if (/\bPASS\b|全部通过|通过/i.test(val) && detectedStatus !== 'failed') {
                detectedStatus = 'passed'
              } else if (/受限|未验证|\bSKIP\b/i.test(val) && detectedStatus === 'pending') {
                detectedStatus = 'limited'
              }
            }
            continue
          }

          if (activeKey === 'steps') {
            stepsLines.push(trimmed)
          } else if (activeKey === 'expected') {
            expectedLines.push(trimmed)
          } else if (activeKey === 'evidence') {
            evidenceLines.push(trimmed)
            if (/\bFAIL\b|失败|不通过/i.test(trimmed)) {
              detectedStatus = 'failed'
            } else if (/\bPASS\b|通过/i.test(trimmed) && detectedStatus !== 'failed') {
              detectedStatus = 'passed'
            } else if (/受限|未验证/i.test(trimmed) && detectedStatus === 'pending') {
              detectedStatus = 'limited'
            }
          }
        }

        cases.push({
          code,
          title,
          ...(category ? { category } : {}),
          priority,
          ...(basis ? { basis } : {}),
          ...(precondition ? { precondition } : {}),
          stepsMd: stepsLines.join('\n'),
          expectedMd: expectedLines.join('\n'),
          ...(evidenceLines.length > 0 ? { evidenceMd: evidenceLines.join('\n') } : {}),
          status: detectedStatus,
          sourceLine: sec.sourceLine
        })
      }
      if (sec.children.length > 0) {
        visitSections(sec.children)
      }
    }
  }

  visitSections(tree.sections)
  return cases
}

/**
 * Pure parser for Antigravity, Claude Code, checklist, and generic Markdown plan files.
 * Preserves exact 1-based `sourceLine` numbers (accounting for YAML frontmatter) and ignores
 * headings/checklists inside fenced code blocks (``` and ~~~).
 */
export function parsePlanMarkdown(
  markdown: string,
  options: ParsePlanOptions = {}
): ParsedPlanDocument {
  const raw = markdown ?? ''
  const contentHash = computeContentHash(raw)
  const { frontmatter, body, bodyStartLine } = parseMarkdownFrontmatter(raw)
  const tree = parseHeadingTree(body, bodyStartLine)
  const pathAliases = extractPathAliases(body)

  const bodyLines = body.split(/\r?\n/)
  const fenceMask = computeFencedLineMask(bodyLines)
  const nonFenceBody = bodyLines.filter((_, idx) => !fenceMask[idx]).join('\n')

  const isTriadDoc =
    frontmatter.plan_format === '3' ||
    Boolean(frontmatter.plan) ||
    Boolean(frontmatter.handoff_status)
  const hasAntigravitySignals =
    /^##\s+Proposed Changes\b/im.test(nonFenceBody) ||
    /^####\s+\[(?:MODIFY|NEW|DELETE)\]/im.test(nonFenceBody) ||
    /^##\s+User Review Required\b/im.test(nonFenceBody)
  const hasClaudeSignals =
    Boolean(frontmatter.claude_plan || frontmatter.plan_id || /^#\s+Plan:/im.test(nonFenceBody)) ||
    /^###\s+(?:T|WP)[-_]?\d+/im.test(nonFenceBody)
  const hasChecklistSignals = /^\s*[-*+]\s+\[[ xX/]\]\s+/m.test(nonFenceBody)

  const detectedFormat: PlanImportFormat = isTriadDoc
    ? 'triad'
    : hasAntigravitySignals
      ? 'antigravity'
      : hasClaudeSignals
        ? 'claude'
        : hasChecklistSignals
          ? 'checklist'
          : 'generic'

  const fallbackTitle = options.sourcePath
    ? basename(options.sourcePath, extname(options.sourcePath))
    : 'Untitled Plan'
  const title = (tree.h1 || frontmatter.title || frontmatter.name || fallbackTitle)
    .trim()
    .slice(0, 140)
  const defaultModuleTag = frontmatter.module ?? frontmatter.module_tag ?? ''

  let goal = (frontmatter.goal || frontmatter.overview || '').trim()
  const explicitTasks: ParsedPlanTask[] = []
  const fallbackSectionTasks: ParsedPlanTask[] = []
  const verificationSections: Section[] = []
  let hasExplicitTaskContainer = false

  for (const sec of tree.sections) {
    const cleanH = stripLeadingIndex(sec.heading)
    if (isGoalHeading(cleanH)) {
      if (!goal) {
        goal =
          summarizeLines(sec.lines, 500) ||
          summarizeLines(
            sec.children.find((c) => isGoalHeading(stripLeadingIndex(c.heading)))?.lines ?? [],
            500
          )
      }
      continue
    }
    if (isDecisionHeading(cleanH) || isIgnoreHeading(cleanH)) {
      continue
    }
    if (isVerificationHeading(cleanH)) {
      verificationSections.push(sec)
      continue
    }
    if (isChangesContainerHeading(cleanH)) {
      const extracted = extractTasksFromContainer(sec, defaultModuleTag, pathAliases)
      if (extracted.length > 0) {
        explicitTasks.push(...extracted)
        hasExplicitTaskContainer = true
      }
      continue
    }

    const extracted = extractTasksFromContainer(sec, defaultModuleTag, pathAliases)
    if (extracted.length > 0) {
      fallbackSectionTasks.push(...extracted)
    }
  }

  let tasks: ParsedPlanTask[] = hasExplicitTaskContainer
    ? [...explicitTasks]
    : [...fallbackSectionTasks]

  // Append verification sections when they carry checkboxes or when no wrap-up task exists yet
  for (const verSec of verificationSections) {
    const verTask = buildTaskFromSection(verSec, defaultModuleTag, { treatAsVerification: true })
    const hasCheckboxes = verTask.steps.some((s) => s.hasCheckbox)
    if (hasCheckboxes || (!hasExplicitTaskContainer && verTask.steps.length > 0)) {
      tasks.push(verTask)
    }
  }

  // Optional companion Antigravity task.md override when richer
  if (options.taskMarkdown?.trim()) {
    const companionTasks = parseTaskCompanionMarkdown(options.taskMarkdown, defaultModuleTag)
    const companionStepCount = companionTasks.reduce((sum, t) => sum + t.steps.length, 0)
    const currentStepCount = tasks.reduce((sum, t) => sum + t.steps.length, 0)
    if (companionTasks.length > 0 && (tasks.length === 0 || companionStepCount > currentStepCount)) {
      tasks = companionTasks
    }
  }

  // Fallback for flat checklists / preamble-only plans (no H2/H3 task sections)
  if (tasks.length === 0) {
    const nestedPreamble = extractNestedCheckboxTasks(tree.preamble, defaultModuleTag, pathAliases)
    if (nestedPreamble.length > 0) {
      tasks = nestedPreamble
    } else {
      const preambleDetails = extractBodyDetails(tree.preamble)
      const steps =
        preambleDetails.checkboxSteps.length > 0
          ? preambleDetails.checkboxSteps
          : preambleDetails.fallbackSteps
      if (steps.length > 0) {
        tasks = [
          {
            title,
            descriptionMd: normalizeMarkdownBlock(preambleDetails.descriptionLines, 1500),
            acceptanceMd: normalizeMarkdownBlock(preambleDetails.acceptanceLines, 1500),
            status: inferTaskStatus(steps, preambleDetails.explicitStatus),
            priority: preambleDetails.priority ?? 'p2',
            moduleTag: preambleDetails.moduleTag ?? defaultModuleTag,
            sourceLine: tree.h1Line ?? steps[0]?.sourceLine ?? 1,
            steps
          }
        ]
      }
    }
  }

  if (!goal) {
    goal = summarizeLines(tree.preamble, 400)
  }

  const dependencyOrder = extractDependencyOrder(body)
  const selfChecks = extractSelfChecks(tree)
  const blockers = extractBlockers(tree)

  return {
    title,
    goal,
    frontmatter,
    contentHash,
    detectedFormat,
    suggestedCode: suggestPlanCode(title),
    ...(options.sourcePath ? { sourcePath: options.sourcePath } : {}),
    tasks,
    tier: isTriadDoc ? 'triad' : 'plan',
    ...(dependencyOrder.length > 0 ? { dependencyOrder } : {}),
    ...(selfChecks.length > 0 ? { selfChecks } : {}),
    ...(blockers.length > 0 ? { blockers } : {})
  }
}

function extractTitleFromMarkdown(content: string, fallbackName: string): string {
  const { frontmatter, body } = parseMarkdownFrontmatter(content)
  const lines = body.split(/\r?\n/)
  const fenceMask = computeFencedLineMask(lines)
  for (let i = 0; i < lines.length; i++) {
    if (fenceMask[i]) continue
    const h1 = lines[i]?.match(/^#\s+(.+?)\s*#*\s*$/)
    if (h1) {
      return cleanInlineMd(h1[1]).slice(0, 140)
    }
  }
  if (frontmatter.title) return frontmatter.title.slice(0, 140)
  if (frontmatter.name) return frontmatter.name.slice(0, 140)
  return fallbackName
}

function isMarkdownFile(fileName: string): boolean {
  const ext = extname(fileName).toLowerCase()
  return ext === '.md' || ext === '.markdown'
}

function isTopLevelPlanFileName(fileName: string): boolean {
  if (!isMarkdownFile(fileName)) return false
  const lower = fileName.toLowerCase()
  return lower.includes('plan') || lower === 'todo.md' || lower === 'todo.markdown'
}

async function collectMarkdownFilesInDir(
  projectRoot: string,
  relDir: string,
  found: Set<string>,
  options?: { includeArchived?: boolean }
): Promise<void> {
  let startAbs: string
  try {
    startAbs = resolveInRepo(projectRoot, relDir, { allowRoot: true })
  } catch {
    return
  }

  const rootAbs = resolve(projectRoot)
  const queue: Array<{ absDir: string; depth: number }> = [{ absDir: startAbs, depth: 0 }]

  while (queue.length > 0 && found.size < MAX_CANDIDATE_FILES) {
    const current = queue.shift()!
    if (current.depth > MAX_SCAN_DEPTH) continue

    let entries
    try {
      entries = await readdir(current.absDir, { withFileTypes: true })
    } catch {
      continue
    }

    for (const entry of entries) {
      if (found.size >= MAX_CANDIDATE_FILES) break
      if (IGNORED_SCAN_DIRS.has(entry.name)) continue
      if (entry.isDirectory()) {
        const lowerDir = entry.name.toLowerCase()
        if (/-run$/i.test(entry.name)) continue
        if (!options?.includeArchived && lowerDir === 'archive') continue
      }

      const entryAbs = join(current.absDir, entry.name)
      const relPath = relative(rootAbs, entryAbs).replaceAll('\\', '/')

      // Enforce containment (also blocks symlinks escaping projectRoot)
      try {
        resolveInRepo(projectRoot, relPath)
      } catch {
        continue
      }

      if (entry.isSymbolicLink()) {
        // Avoid symlink directory cycles; allow contained symlink files only
        try {
          const targetStat = await fsStat(entryAbs)
          if (targetStat.isFile() && isMarkdownFile(entry.name)) {
            found.add(relPath)
          }
        } catch {
          // Ignore dangling or unreadable symlinks
        }
        continue
      }

      if (entry.isDirectory()) {
        queue.push({ absDir: entryAbs, depth: current.depth + 1 })
      } else if (entry.isFile() && isMarkdownFile(entry.name)) {
        found.add(relPath)
      }
    }
  }
}

function cleanTriadDisplayTitle(rawTitle: string): string {
  return rawTitle
    .replace(/[（(]设计与契约[^)）]*[)）]\s*$/u, '')
    .replace(/[:：]\s*(?:任务与回执|用例与验收)\s*$/u, '')
    .trim()
}

function splitTriadRole(relPath: string): {
  dir: string
  slug: string
  role: 'spec' | 'impl' | 'accept'
} {
  const normalized = relPath.replaceAll('\\', '/')
  const lastSlash = normalized.lastIndexOf('/')
  const dir = lastSlash >= 0 ? normalized.slice(0, lastSlash) : ''
  const fileName = lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized
  const ext = extname(fileName)
  const stem = ext ? fileName.slice(0, -ext.length) : fileName

  if (/-impl$/i.test(stem)) {
    return { dir, slug: stem.slice(0, -5), role: 'impl' }
  }
  if (/-accept$/i.test(stem)) {
    return { dir, slug: stem.slice(0, -7), role: 'accept' }
  }
  return { dir, slug: stem, role: 'spec' }
}

async function readFreezeTimestamp(
  projectRoot: string,
  dir: string,
  slug: string
): Promise<{ freezePath?: string; frozenAt?: string }> {
  const candidateRel = dir ? `${dir}/${slug}-run/freeze.json` : `${slug}-run/freeze.json`
  try {
    const abs = resolveInRepo(projectRoot, candidateRel)
    const raw = await readFile(abs, 'utf8')
    const parsed = JSON.parse(raw) as { frozen_at?: unknown }
    return {
      freezePath: candidateRel,
      ...(typeof parsed.frozen_at === 'string' ? { frozenAt: parsed.frozen_at } : {})
    }
  } catch {
    return {}
  }
}

/**
 * Detects whether a given repo-relative Markdown file belongs to a `plan_format: 3`
 * Triad Bundle (`{slug}.md` + `{slug}-impl.md` + `{slug}-accept.md` + `{slug}-run/freeze.json`).
 */
export async function detectPlanBundleForFile(
  projectRoot: string,
  relPath: string
): Promise<PlanBundlePaths | null> {
  const normalized = relPath.trim().replaceAll('\\', '/').replace(/^\.\//, '')
  if (!normalized) return null

  const { dir, slug, role } = splitTriadRole(normalized)
  const makeRel = (suffix: string): string => (dir ? `${dir}/${slug}${suffix}` : `${slug}${suffix}`)

  const candidates = {
    spec: makeRel('.md'),
    impl: makeRel('-impl.md'),
    accept: makeRel('-accept.md')
  }

  const readIfExists = async (
    candidateRel: string
  ): Promise<{ exists: boolean; frontmatter: Record<string, string> }> => {
    try {
      const abs = resolveInRepo(projectRoot, candidateRel)
      const stat = await fsStat(abs)
      if (!stat.isFile()) return { exists: false, frontmatter: {} }
      const raw = await readFile(abs, 'utf8')
      return { exists: true, frontmatter: parseMarkdownFrontmatter(raw).frontmatter }
    } catch {
      return { exists: false, frontmatter: {} }
    }
  }

  const [specInfo, implInfo, acceptInfo, freezeInfo] = await Promise.all([
    readIfExists(candidates.spec),
    readIfExists(candidates.impl),
    readIfExists(candidates.accept),
    readFreezeTimestamp(projectRoot, dir, slug)
  ])

  const fileCount =
    (specInfo.exists ? 1 : 0) + (implInfo.exists ? 1 : 0) + (acceptInfo.exists ? 1 : 0)
  const hasTriadMarkers =
    specInfo.frontmatter.plan_format === '3' ||
    Boolean(specInfo.frontmatter.handoff_status) ||
    Boolean(implInfo.frontmatter.plan) ||
    role === 'impl' ||
    role === 'accept'

  if (fileCount < 2 && !hasTriadMarkers) {
    return null
  }

  return {
    ...(specInfo.exists ? { specPath: candidates.spec } : {}),
    ...(implInfo.exists ? { implPath: candidates.impl } : {}),
    ...(acceptInfo.exists ? { acceptPath: candidates.accept } : {}),
    ...(freezeInfo.freezePath ? { freezePath: freezeInfo.freezePath } : {}),
    ...(specInfo.frontmatter.handoff_status
      ? { handoffStatus: specInfo.frontmatter.handoff_status }
      : {}),
    ...(implInfo.frontmatter.status ||
    implInfo.frontmatter.impl_status ||
    specInfo.frontmatter.impl_status
      ? {
          implStatus:
            implInfo.frontmatter.status ||
            implInfo.frontmatter.impl_status ||
            specInfo.frontmatter.impl_status
        }
      : {}),
    ...(freezeInfo.frozenAt ? { frozenAt: freezeInfo.frozenAt } : {})
  }
}

/**
 * Parses either a standalone Markdown plan file or a full `plan_format: 3` Triad Bundle
 * (`spec` + `impl` + `accept` + `freeze.json`), returning unified tasks, dependencies,
 * self-checks, blockers, and acceptance cases.
 */
export async function parsePlanBundle(
  projectRoot: string,
  relPath: string
): Promise<ParsedPlanDocument> {
  const normalized = relPath.trim().replaceAll('\\', '/').replace(/^\.\//, '')
  const bundle = await detectPlanBundleForFile(projectRoot, normalized)

  if (!bundle) {
    const abs = resolveInRepo(projectRoot, normalized)
    const raw = await readFile(abs, 'utf8')
    return parsePlanMarkdown(raw, { sourcePath: normalized })
  }

  const primaryRel = bundle.implPath ?? bundle.specPath ?? normalized
  const primaryAbs = resolveInRepo(projectRoot, primaryRel)
  const primaryRaw = await readFile(primaryAbs, 'utf8')
  const parsed = parsePlanMarkdown(primaryRaw, { sourcePath: primaryRel })

  let title = parsed.title
  let goal = parsed.goal
  let specMarkdown: string | undefined
  if (bundle.specPath) {
    try {
      const specAbs = resolveInRepo(projectRoot, bundle.specPath)
      const specRaw = await readFile(specAbs, 'utf8')
      specMarkdown = specRaw
      const specParsed = parsePlanMarkdown(specRaw, { sourcePath: bundle.specPath })
      if (specParsed.title && (!bundle.implPath || specParsed.title.length >= title.length)) {
        title = cleanTriadDisplayTitle(specParsed.title)
      }
      if (specParsed.goal) {
        goal = specParsed.goal
      }
    } catch {
      // Ignore unreadable spec companion gracefully
    }
  } else {
    title = cleanTriadDisplayTitle(title)
  }

  let acceptanceCases: ParsedAcceptanceCase[] = []
  if (bundle.acceptPath) {
    try {
      const acceptAbs = resolveInRepo(projectRoot, bundle.acceptPath)
      const acceptRaw = await readFile(acceptAbs, 'utf8')
      acceptanceCases = parseAcceptanceMarkdown(acceptRaw)
    } catch {
      // Ignore unreadable acceptance companion gracefully
    }
  }

  return {
    ...parsed,
    title,
    goal,
    detectedFormat: 'triad',
    suggestedCode: suggestPlanCode(title),
    tier: 'triad',
    bundle,
    ...(acceptanceCases.length > 0 ? { acceptanceCases } : {}),
    ...(specMarkdown !== undefined ? { specMarkdown } : {})
  }
}

/**
 * Discovers candidate Markdown plan files in a project repository:
 * scans `docs/plans`, `.coding/plans`, `plans`, plus top-level `*plan*.md` and `TODO.md`,
 * skipping `node_modules`/`.git`/`dist`/`out`/`*-run` (and `archive/` unless `includeArchived`),
 * aggregating `plan_format: 3` Triad Bundles into a single entry.
 */
export async function discoverCandidatePlanFiles(
  projectRoot: string,
  options?: { includeArchived?: boolean }
): Promise<CandidatePlanFile[]> {
  if (!projectRoot || !projectRoot.trim()) {
    return []
  }

  const rootAbs = resolve(projectRoot)
  const relPaths = new Set<string>()

  // 1. Scan common plan directories
  for (const dir of CANDIDATE_PLAN_DIRS) {
    await collectMarkdownFilesInDir(rootAbs, dir, relPaths, options)
  }

  // 2. Scan top-level *plan*.md and TODO.md
  try {
    const rootEntries = await readdir(rootAbs, { withFileTypes: true })
    for (const entry of rootEntries) {
      if (relPaths.size >= MAX_CANDIDATE_FILES) break
      if (IGNORED_SCAN_DIRS.has(entry.name)) continue
      if (!entry.isFile() && !entry.isSymbolicLink()) continue
      if (!isTopLevelPlanFileName(entry.name)) continue

      try {
        resolveInRepo(rootAbs, entry.name)
        relPaths.add(entry.name)
      } catch {
        // Skip symlinks escaping repo root
      }
    }
  } catch {
    return []
  }

  interface ScannedEntry {
    relPath: string
    title: string
    mtimeMs: number
    size: number
    frontmatter: Record<string, string>
    dir: string
    slug: string
    role: 'spec' | 'impl' | 'accept'
  }

  const scanned: ScannedEntry[] = []
  for (const relPath of relPaths) {
    let absPath: string
    try {
      absPath = resolveInRepo(rootAbs, relPath)
    } catch {
      continue
    }

    try {
      const targetStat = await fsStat(absPath)
      if (!targetStat.isFile()) continue
      if (targetStat.size > MAX_CANDIDATE_FILE_BYTES) continue
      const content = await readFile(absPath, 'utf8')
      const fallbackName = basename(relPath, extname(relPath))
      const { frontmatter } = parseMarkdownFrontmatter(content)
      const roleInfo = splitTriadRole(relPath)
      scanned.push({
        relPath,
        title: extractTitleFromMarkdown(content, fallbackName),
        mtimeMs: targetStat.mtimeMs,
        size: targetStat.size,
        frontmatter,
        ...roleInfo
      })
    } catch {
      // Skip unreadable or vanished files gracefully
    }
  }

  // Group potential triad bundles by (dir + slug)
  const groups = new Map<string, ScannedEntry[]>()
  for (const item of scanned) {
    const key = `${item.dir}\0${item.slug}`
    const list = groups.get(key)
    if (list) {
      list.push(item)
    } else {
      groups.set(key, [item])
    }
  }

  const results: CandidatePlanFile[] = []
  for (const group of groups.values()) {
    const specEntry = group.find((e) => e.role === 'spec')
    const implEntry = group.find((e) => e.role === 'impl')
    const acceptEntry = group.find((e) => e.role === 'accept')

    const isTriadGroup =
      group.length >= 2 ||
      specEntry?.frontmatter.plan_format === '3' ||
      Boolean(implEntry?.frontmatter.plan) ||
      Boolean(implEntry && acceptEntry)

    if (isTriadGroup && (implEntry || specEntry)) {
      const primary = implEntry ?? specEntry!
      const freezeInfo = await readFreezeTimestamp(rootAbs, primary.dir, primary.slug)
      const totalSize = group.reduce((sum, e) => sum + e.size, 0)
      const latestMtime = Math.max(...group.map((e) => e.mtimeMs))
      const displayTitle = cleanTriadDisplayTitle(
        (specEntry?.title || primary.title).trim()
      )
      results.push({
        relPath: primary.relPath,
        title: displayTitle,
        mtimeMs: latestMtime,
        size: totalSize,
        tier: 'triad',
        isArchived: /(?:^|\/)archive\//i.test(primary.relPath),
        bundle: {
          ...(specEntry ? { specPath: specEntry.relPath } : {}),
          ...(implEntry ? { implPath: implEntry.relPath } : {}),
          ...(acceptEntry ? { acceptPath: acceptEntry.relPath } : {}),
          ...(freezeInfo.freezePath ? { freezePath: freezeInfo.freezePath } : {}),
          ...(specEntry?.frontmatter.handoff_status
            ? { handoffStatus: specEntry.frontmatter.handoff_status }
            : {}),
          ...(implEntry?.frontmatter.status ? { implStatus: implEntry.frontmatter.status } : {}),
          ...(freezeInfo.frozenAt ? { frozenAt: freezeInfo.frozenAt } : {})
        }
      })
      continue
    }

    for (const entry of group) {
      results.push({
        relPath: entry.relPath,
        title: entry.title,
        mtimeMs: entry.mtimeMs,
        size: entry.size,
        tier: 'plan',
        isArchived: /(?:^|\/)archive\//i.test(entry.relPath)
      })
    }
  }

  results.sort((a, b) => b.mtimeMs - a.mtimeMs || a.relPath.localeCompare(b.relPath))
  return results
}
