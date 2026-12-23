import {
  findUnderspecifiedPlanTasks,
  hasExecutablePlanChecklist
} from './guided-plan-helper'

export interface WfConclusionInput {
  kind: string
  message: string
}

export type WfPlanInvalidReason = 'no_checklist' | 'partial' | 'underspecified'

export type WfPlanReplyClassification =
  | { kind: 'question'; message: string }
  | { kind: 'blocked'; message: string }
  | { kind: 'invalid'; why: WfPlanInvalidReason }
  | { kind: 'plan' }

function stripFrontmatter(md: string): string {
  return md
    .replace(/\r\n/g, '\n')
    .trim()
    .replace(/^---\n[\s\S]*?\n---(?:\n|$)/, '')
    .trim()
}

/**
 * Classifies a coordinator's plan reply in the `/do` & `/team` workflow pipeline.
 * Pass `conclusion` (from `pickConclusionDirective(parseWorkerBoardDirectives(text))`)
 * to avoid circular imports with `team-orchestrator-service.ts`.
 */
export function classifyWfPlanReply(
  markdown: string,
  options: {
    previousPlan?: string | null
    conclusion?: WfConclusionInput | null
  } = {}
): WfPlanReplyClassification {
  const conclusion = options.conclusion ?? null
  if (conclusion?.kind === 'need_input') {
    return { kind: 'question', message: conclusion.message }
  }
  if (conclusion?.kind === 'blocked') {
    return { kind: 'blocked', message: conclusion.message }
  }

  const body = stripFrontmatter(markdown)
  if (!hasExecutablePlanChecklist(body)) {
    return { kind: 'invalid', why: 'no_checklist' }
  }

  const prev = options.previousPlan ? stripFrontmatter(options.previousPlan) : ''
  if (prev.length > 0 && body.length < prev.length * 0.5) {
    return { kind: 'invalid', why: 'partial' }
  }

  const underspecified = findUnderspecifiedPlanTasks(body)
  if (underspecified.total > 0 && underspecified.titles.length > underspecified.total / 2) {
    return { kind: 'invalid', why: 'underspecified' }
  }

  return { kind: 'plan' }
}

const EMPTY_FAILED_ITEM_RE = /^(?:无|暂无|没有|none|n\/a|0(?:\s*项)?)[。.!！\s]*$/i

/**
 * Extracts explicit failed test items from a tester verification reply, ignoring empty/none placeholders.
 */
export function parseWfFailedTestItems(text: string): string[] {
  const failed: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const m =
      /^\s*(?:[-*]\s*)?(?:\[\s*fail(?:ed)?\s*\]|FAIL\b\s*[:：]?|❌|失败项?\s*[:：])\s*(.+)$/i.exec(
        line
      )
    const item = m?.[1]?.trim()
    if (!item || EMPTY_FAILED_ITEM_RE.test(item)) continue
    failed.push(item)
  }
  return failed.slice(0, 12)
}

/**
 * Builds actionable fix feedback combining key items with the full report (capped at 8,000 chars).
 */
export function buildWfFixFeedback(items: readonly string[], fullText: string): string {
  const bullets = items.map((item) => item.trim()).filter(Boolean)
  const parts: string[] = []
  if (bullets.length > 0) {
    parts.push(bullets.map((b) => `- ${b}`).join('\n'))
  }
  const report = fullText.trim().slice(0, 8000)
  if (report) {
    parts.push(`完整报告：\n${report}`)
  }
  return parts.join('\n\n')
}

/**
 * Returns true only when cold-read clearly states the plan is ready to implement as-is
 * and has no open questions/risks. Handles Chinese negation phrases properly.
 */
export function isWfColdReadCleanPass(text: string): boolean {
  if (/不[可能]直接实施/.test(text)) return false
  if (!/可直接实施/.test(text)) return false

  const withoutNegatedRevise = text.replace(/(?:无需|不需要|不用)修正计划/g, '')
  if (/需修正计划/.test(withoutNegatedRevise)) return false

  const sectionMatch = /##\s*疑问与风险\s*([\s\S]*?)(?=##|$)/.exec(text)
  if (sectionMatch?.[1]) {
    const body = sectionMatch[1].replace(/[-*\s]/g, '')
    if (body && !/^(?:无|暂无|没有|none|n\/a)[。.]*$/i.test(body)) {
      return false
    }
  }
  return true
}

const COLD_READ_VERDICT_LINE_RE =
  /^\s*(?:[-*]\s*)?(?:\*\*)?结论(?:\*\*)?\s*[:：]\s*(?:\*\*)?(批准实施|修正计划)(?:\*\*)?\s*[。.!！]*$/

/**
 * Parses the coordinator's cold-read verdict. Scans bottom-up for an explicit `结论：批准实施|修正计划`
 * line first; otherwise strips negated phrases and checks unambiguous keyword presence.
 */
export function parseWfColdReadVerdict(text: string): 'approve' | 'revise' | null {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const m = COLD_READ_VERDICT_LINE_RE.exec(lines[i]!.trim())
    if (m?.[1] === '批准实施') return 'approve'
    if (m?.[1] === '修正计划') return 'revise'
  }

  const sanitized = text.replace(/(?:无需|不需要|不用)修正计划/g, '')
  const hasApprove = /批准实施/.test(sanitized)
  const hasRevise = /修正计划/.test(sanitized)
  if (hasApprove && !hasRevise) return 'approve'
  if (hasRevise && !hasApprove) return 'revise'
  return null
}

/**
 * Strips the trailing `结论：修正计划` / `结论：批准实施` line before writing a revised plan file.
 */
export function stripWfColdReadVerdictLine(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  while (lines.length > 0 && !lines[lines.length - 1]!.trim()) {
    lines.pop()
  }
  if (lines.length > 0 && COLD_READ_VERDICT_LINE_RE.test(lines[lines.length - 1]!.trim())) {
    lines.pop()
  }
  return lines.join('\n').trim()
}

const COLD_READ_TRUNCATION_SUFFIX = '\n\n（报告过长，已截断）'

/**
 * Keeps the cold-read report within `max` chars for the coordinator prompt.
 * Returns as-is when within budget; otherwise drops `## 理解` first before truncating.
 */
export function trimWfColdReadReport(text: string, max = 20_000): string {
  if (text.length <= max) return text
  const withoutUnderstanding = text
    .replace(/(?:^|\n)##\s*理解[^\n]*\n[\s\S]*?(?=\n##\s|$)/, '\n')
    .replace(/^\n+/, '')
  if (withoutUnderstanding.length <= max) return withoutUnderstanding
  if (max <= COLD_READ_TRUNCATION_SUFFIX.length) {
    return withoutUnderstanding.slice(0, max)
  }
  const keep = max - COLD_READ_TRUNCATION_SUFFIX.length
  return `${withoutUnderstanding.slice(0, keep)}${COLD_READ_TRUNCATION_SUFFIX}`
}

const NON_TASK_SECTION_RE = /不做|风险|out of scope|non-goal|冒烟|smoke|验收|验证|verification/i
const TOP_LEVEL_UNCHECKED_RE = /^[-*+]\s+\[\s*\/?\s*\]\s+(.+)$/

/**
 * Lists top-level unchecked executable tasks outside fenced blocks and 验证/冒烟/风险 sections.
 */
export function listUncheckedPlanTasks(markdown: string, limit = 10): string[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const unchecked: string[] = []
  let inFence = false
  let excludedLevel = 0
  for (const line of lines) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const heading = /^(#{1,6})\s+(.+)$/.exec(line)
    if (heading?.[1] && heading[2]) {
      const level = heading[1].length
      if (excludedLevel > 0 && level > excludedLevel) continue
      excludedLevel = level > 1 && NON_TASK_SECTION_RE.test(heading[2]) ? level : 0
      continue
    }
    if (excludedLevel > 0) continue
    const m = TOP_LEVEL_UNCHECKED_RE.exec(line)
    if (m?.[1]?.trim()) {
      unchecked.push(m[1].trim())
      if (unchecked.length >= limit) break
    }
  }
  return unchecked
}

/**
 * Extracts review issue list items from a coordinator review rejection reply (max 12),
 * falling back to the conclusion directive message when no bullet/numbered list is present.
 */
export function extractWfReviewRejectItems(fullText: string, conclusionMessage: string): string[] {
  const items: string[] = []
  let inFence = false
  for (const rawLine of fullText.replace(/\r\n/g, '\n').split('\n')) {
    const trimmed = rawLine.trim()
    if (/^(?:```|~~~)/.test(trimmed)) {
      inFence = !inFence
      continue
    }
    if (inFence || !trimmed) continue
    if (/^(?:@[a-z0-9_-]+\s*)?\[(?:reject|done|need_input|blocked|context-note)/i.test(trimmed)) {
      continue
    }
    const listMatch = /^(?:[-*+]\s+|\d+[.)、]\s+)(.+)$/.exec(trimmed)
    const body = listMatch?.[1]?.trim()
    if (!body) continue
    if (/^(?:@[a-z0-9_-]+\s*)?\[(?:reject|done|need_input|blocked|context-note)/i.test(body)) {
      continue
    }
    items.push(body)
    if (items.length >= 12) break
  }
  if (items.length > 0) return items
  const fallback = conclusionMessage.trim()
  return fallback ? [fallback] : ['评审打回问题']
}
