import { createHash } from 'node:crypto'
import { lstatSync, readlinkSync, realpathSync } from 'node:fs'
import { readdir, readFile, stat as fsStat } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'

export type PlanTaskStatus = 'planning' | 'todo' | 'in_progress' | 'in_review' | 'done' | 'blocked'
export type PlanTaskPriority = 'p0' | 'p1' | 'p2' | 'p3'
export type PlanImportFormat = 'antigravity' | 'claude' | 'checklist' | 'generic'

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
    /^(?:[【[]\s*)?([A-Za-z]\d+(?:\.\d+)?|[A-Za-z]{1,4}-\d+(?:\.\d+)?)(?:\s*[】\]])?(?=\s|$|[:：—\-·._(（]|[\u4e00-\u9fa5])/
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
}

function parseTaskHeader(rawHeading: string): ParsedHeaderMeta {
  let working = cleanInlineMd(rawHeading)
  let code: string | undefined
  let priority: PlanTaskPriority | undefined
  let moduleTag: string | undefined
  let explicitStatus: PlanTaskStatus | undefined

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
  return { code, title: finalTitle, priority, moduleTag, explicitStatus }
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

/**
 * Extracts nested task checkboxes such as:
 * - [ ] T-01 Backend setup
 *   - [x] Create schema
 *   - [ ] Add tests
 * or top-level checkboxes that contain indented sub-checkboxes.
 */
function extractNestedCheckboxTasks(
  lines: readonly NumberedLine[],
  defaultModuleTag: string
): ParsedPlanTask[] {
  let hasExplicitTaskCodes = false
  let hasIndentedSubCheckboxes = false

  for (const item of lines) {
    if (item.inFence) continue
    if (/^[-*+]\s+\[[ xX/]\]\s+(?:[【[]\s*)?(?:T|WP|F|B|TASK)[-_]?\d+/i.test(item.text)) {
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
      descriptionMd: normalizeMarkdownBlock(current.metaLines, 1000),
      acceptanceMd: normalizeMarkdownBlock(current.acceptanceLines, 1000),
      status: inferTaskStatus(steps, current.explicitStatus, current.flag),
      priority: current.priority,
      moduleTag: current.moduleTag || defaultModuleTag,
      sourceLine: current.sourceLine,
      steps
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
        steps: []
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
        current.acceptanceLines.push(acc[1].trim())
      } else {
        current.metaLines.push(content)
      }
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
    steps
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

function extractTasksFromContainer(container: Section, defaultModuleTag: string): ParsedPlanTask[] {
  const tasks: ParsedPlanTask[] = []

  // Capture any nested checkbox tasks directly under the container heading before children
  if (container.lines.length > 0) {
    const nested = extractNestedCheckboxTasks(container.lines, defaultModuleTag)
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

  const bodyLines = body.split(/\r?\n/)
  const fenceMask = computeFencedLineMask(bodyLines)
  const nonFenceBody = bodyLines.filter((_, idx) => !fenceMask[idx]).join('\n')

  const hasAntigravitySignals =
    /^##\s+Proposed Changes\b/im.test(nonFenceBody) ||
    /^####\s+\[(?:MODIFY|NEW|DELETE)\]/im.test(nonFenceBody) ||
    /^##\s+User Review Required\b/im.test(nonFenceBody)
  const hasClaudeSignals =
    Boolean(frontmatter.claude_plan || frontmatter.plan_id || /^#\s+Plan:/im.test(nonFenceBody)) ||
    /^###\s+(?:T|WP)[-_]?\d+/im.test(nonFenceBody)
  const hasChecklistSignals = /^\s*[-*+]\s+\[[ xX/]\]\s+/m.test(nonFenceBody)

  const detectedFormat: PlanImportFormat = hasAntigravitySignals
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
      const extracted = extractTasksFromContainer(sec, defaultModuleTag)
      if (extracted.length > 0) {
        explicitTasks.push(...extracted)
        hasExplicitTaskContainer = true
      }
      continue
    }

    const extracted = extractTasksFromContainer(sec, defaultModuleTag)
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
    const nestedPreamble = extractNestedCheckboxTasks(tree.preamble, defaultModuleTag)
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

  return {
    title,
    goal,
    frontmatter,
    contentHash,
    detectedFormat,
    suggestedCode: suggestPlanCode(title),
    ...(options.sourcePath ? { sourcePath: options.sourcePath } : {}),
    tasks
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
  found: Set<string>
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

/**
 * Discovers candidate Markdown plan files in a project repository:
 * scans `docs/plans`, `.coding/plans`, `plans`, plus top-level `*plan*.md` and `TODO.md`,
 * skipping `node_modules`/`.git`/`dist`/`out` and enforcing `resolveInRepo` containment.
 */
export async function discoverCandidatePlanFiles(
  projectRoot: string
): Promise<CandidatePlanFile[]> {
  if (!projectRoot || !projectRoot.trim()) {
    return []
  }

  const rootAbs = resolve(projectRoot)
  const relPaths = new Set<string>()

  // 1. Scan common plan directories
  for (const dir of CANDIDATE_PLAN_DIRS) {
    await collectMarkdownFilesInDir(rootAbs, dir, relPaths)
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

  const results: CandidatePlanFile[] = []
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
      results.push({
        relPath,
        title: extractTitleFromMarkdown(content, fallbackName),
        mtimeMs: targetStat.mtimeMs,
        size: targetStat.size
      })
    } catch {
      // Skip unreadable or vanished files gracefully
    }
  }

  results.sort((a, b) => b.mtimeMs - a.mtimeMs || a.relPath.localeCompare(b.relPath))
  return results
}
