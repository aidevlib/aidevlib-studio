import { readFile } from 'node:fs/promises'
import type { ThreadTranscript } from '@aidevlib/agent-chat-engine'
import { looksLikeImplementationPlan } from '../../shared/plan-detection'
import {
  countPlanTaskProgress,
  hasExecutablePlanChecklist,
  isPipelinePromptText,
  isPureConfirmationReply,
  selectRawPlanMarkdownFromTurn
} from './guided-plan-helper'
import { resolveInRepo } from './plan-importer'

type Turn = ThreadTranscript['turns'][number]

/** A frozen plan bundle that stays the single source of truth: Studio never copies or rewrites it. */
export interface AdoptedPlanBundle {
  /** `.coding/plans/foo` for `.coding/plans/foo{,-impl,-accept}.md` */
  stem: string
  designPath: string | null
  implPath: string
  acceptPath: string | null
}

export type PlanLocateResult =
  /** Nothing usable was referenced. */
  | { kind: 'none' }
  /** The newest plan signal is a full plan written in the chat itself (`resolveGuidedFlow` handles it). */
  | { kind: 'inline' }
  /** The command named plan files, but none exists on disk. */
  | { kind: 'missing'; paths: string[] }
  /** Several different plans were named; never guess. */
  | { kind: 'ambiguous'; paths: string[] }
  /** The command named a plan whose tasks are all checked. */
  | { kind: 'completed'; path: string }
  | {
      kind: 'bundle'
      bundle: AdoptedPlanBundle
      implMarkdown: string
      title: string
      progress: { done: number; total: number }
      /** The user kept discussing after the plan was announced, so the lead must double-check it. */
      discussedAfter: boolean
    }
  | { kind: 'single'; path: string; content: string; discussedAfter: boolean }

const PLAN_DIR_RE = /(?:^|\/)(?:\.coding\/(?:plans|temp\/impl-plan)|docs\/plans|plans)\/[^/].*\.md$/i
const EXCLUDED_RE = /\.(?:context|test)\.md$|\/archive\/|-run\//i
const LINK_TARGET_RE = /\]\(\s*<?([^()\n]+?\.md(?:[#?][^()\n]*)?)>?\s*\)/gi
const BACKTICK_RE = /`([^`\n]+?\.md(?:[#?:][^`\n]*)?)`/gi
const BARE_PATH_RE = /[^\s`"'()[\]{}<>（）【】《》「」，。；：、！？|]+?\.md(?![A-Za-z0-9_-])/gi

/** Converts one token (relative, absolute, `file://`, `@mention`, Windows) to a repo-relative plan path. */
export function normalizePlanFileRef(token: string, projectRoot: string): string | null {
  let raw = token.trim().replace(/^@/, '')
  if (/^file:\/\//i.test(raw)) {
    raw = raw.replace(/^file:\/\/(?:localhost(?=\/))?/i, '')
    try {
      raw = decodeURIComponent(raw)
    } catch {
      return null
    }
    if (/^\/[A-Za-z]:/.test(raw)) raw = raw.slice(1)
  } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    return null
  }
  let path = raw.replace(/\\/g, '/').replace(/(\.md)[#?:].*$/i, '$1')

  const isDrive = /^[A-Za-z]:\//.test(path)
  if (path.startsWith('/') || isDrive) {
    const root = projectRoot.replace(/\\/g, '/').replace(/\/+$/, '')
    const inside = isDrive
      ? path.toLowerCase().startsWith(`${root.toLowerCase()}/`)
      : path.startsWith(`${root}/`)
    if (!inside) return null
    path = path.slice(root.length + 1)
  }
  path = path.replace(/^(?:\.\/)+/, '')
  if (path.split('/').includes('..')) return null
  if (!PLAN_DIR_RE.test(path) || EXCLUDED_RE.test(path)) return null
  return path
}

/** Plan files referenced in `text`, in reading order and without duplicates. */
export function extractPlanFileRefs(text: string, projectRoot: string): string[] {
  const hits: Array<{ index: number; path: string }> = []
  for (const re of [LINK_TARGET_RE, BACKTICK_RE, BARE_PATH_RE]) {
    for (const m of text.matchAll(re)) {
      const path = normalizePlanFileRef(m[1] ?? m[0], projectRoot)
      if (path) hits.push({ index: m.index ?? 0, path })
    }
  }
  hits.sort((a, b) => a.index - b.index)
  return [...new Set(hits.map((h) => h.path))]
}

export function planStemOf(path: string): string {
  return path.replace(/\.md$/i, '').replace(/-(?:impl|accept|native)$/i, '')
}

async function readPlan(projectRoot: string, relPath: string): Promise<string | null> {
  try {
    const content = await readFile(resolveInRepo(projectRoot, relPath), 'utf8')
    return content.trim().length > 20 ? content : null
  } catch {
    return null
  }
}

function firstHeading(markdown: string): string {
  return /^#\s+(.+)$/m.exec(markdown)?.[1]?.trim() ?? ''
}

function cleanBundleTitle(heading: string): string {
  return heading
    .replace(/[（(][^（）()]*[）)]\s*$/, '')
    .replace(/\s*[：:·-]\s*(?:任务与回执|实施任务|实施计划|设计与契约)\s*$/, '')
    .trim()
}

type LocatedFile = Extract<PlanLocateResult, { kind: 'bundle' | 'single' }>

async function loadStem(
  projectRoot: string,
  stem: string,
  refs: readonly string[]
): Promise<LocatedFile | null> {
  const implPath = `${stem}-impl.md`
  const implMarkdown = await readPlan(projectRoot, implPath)
  if (implMarkdown && hasExecutablePlanChecklist(implMarkdown)) {
    const design = await readPlan(projectRoot, `${stem}.md`)
    const accept = await readPlan(projectRoot, `${stem}-accept.md`)
    const title = cleanBundleTitle(firstHeading(design ?? '') || firstHeading(implMarkdown))
    return {
      kind: 'bundle',
      bundle: {
        stem,
        designPath: design ? `${stem}.md` : null,
        implPath,
        acceptPath: accept ? `${stem}-accept.md` : null
      },
      implMarkdown,
      title,
      progress: countPlanTaskProgress(implMarkdown),
      discussedAfter: false
    }
  }
  const singles = [`${stem}.md`, ...refs.filter((r) => !/-accept\.md$/i.test(r))]
  for (const path of new Set(singles)) {
    const content = await readPlan(projectRoot, path)
    if (content) return { kind: 'single', path, content, discussedAfter: false }
  }
  return null
}

async function loadRefs(
  projectRoot: string,
  refs: readonly string[]
): Promise<{ found: LocatedFile[] }> {
  const byStem = new Map<string, string[]>()
  for (const ref of refs) {
    const stem = planStemOf(ref)
    byStem.set(stem, [...(byStem.get(stem) ?? []), ref])
  }
  const found: LocatedFile[] = []
  for (const [stem, stemRefs] of byStem) {
    const located = await loadStem(projectRoot, stem, stemRefs)
    if (located) found.push(located)
  }
  return { found }
}

function isFinished(located: LocatedFile): boolean {
  const { done, total } =
    located.kind === 'bundle' ? located.progress : countPlanTaskProgress(located.content)
  return total > 0 && done === total
}

function pathOf(located: LocatedFile): string {
  return located.kind === 'bundle' ? located.bundle.implPath : located.path
}

/** Chat text only counts as a plan file reference when the file really is an executable plan. */
function isRealPlan(located: LocatedFile): boolean {
  return (
    located.kind === 'bundle' ||
    hasExecutablePlanChecklist(located.content) ||
    looksLikeImplementationPlan(located.content)
  )
}

function hasNativePlan(turn: Turn): boolean {
  return turn.items.some((item) => {
    if (item.kind !== 'plan') return false
    const payload = item.plan ?? (item.meta as typeof item.plan | null)
    return Boolean(payload && !payload.removed && payload.markdown?.trim())
  })
}

function hasOpenChecklist(markdown: string): boolean {
  const { done, total } = countPlanTaskProgress(markdown)
  return total > done
}

const MAX_SCANNED_TURNS = 12

/**
 * Finds the plan `/do` and `/team` should adopt. Order: files named in the command, then the
 * conversation from newest to oldest (stopping at the last context clear). The newest signal wins,
 * so an older plan file never overrides a newer plan written in the chat.
 */
export async function locateExistingPlan(args: {
  projectRoot: string
  turns: readonly Turn[]
  promptText: string
  /** Set when the user clicked an action under one specific reply. */
  sourceTurnId?: string | null
}): Promise<PlanLocateResult> {
  const { projectRoot, turns, promptText } = args

  const promptRefs = extractPlanFileRefs(promptText, projectRoot)
  if (promptRefs.length > 0) {
    const { found } = await loadRefs(projectRoot, promptRefs)
    if (found.length === 0) return { kind: 'missing', paths: promptRefs }
    if (found.length > 1) return { kind: 'ambiguous', paths: found.map(pathOf) }
    const only = found[0]!
    return isFinished(only) ? { kind: 'completed', path: pathOf(only) } : only
  }

  let start = 0
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    if (turns[i]?.role === 'system') {
      start = i + 1
      break
    }
  }
  const scoped = args.sourceTurnId
    ? turns.filter((t) => t.id === args.sourceTurnId)
    : turns.slice(start).slice(-MAX_SCANNED_TURNS)

  let discussedAfter = false
  for (let i = scoped.length - 1; i >= 0; i -= 1) {
    const turn = scoped[i]!
    if (turn.role === 'system') continue
    const isUser = turn.role === 'user'
    const text = isUser ? (turn.userText ?? '') : selectRawPlanMarkdownFromTurn(turn)
    if (isUser && isPipelinePromptText(text)) continue

    if (!isUser && (hasNativePlan(turn) || (hasOpenChecklist(text) && looksLikeImplementationPlan(text)))) {
      return { kind: 'inline' }
    }
    const refs = extractPlanFileRefs(text, projectRoot)
    if (refs.length > 0) {
      const { found } = await loadRefs(projectRoot, refs)
      const usable = found.filter((f) => isRealPlan(f) && !isFinished(f))
      if (usable.length > 1) return { kind: 'ambiguous', paths: usable.map(pathOf) }
      if (usable[0]) return { ...usable[0], discussedAfter }
    }
    if (!isUser && looksLikeImplementationPlan(text)) return { kind: 'inline' }
    if (isUser && text.trim() && !isPureConfirmationReply(text)) discussedAfter = true
  }
  return { kind: 'none' }
}
