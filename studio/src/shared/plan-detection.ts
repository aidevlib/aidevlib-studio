/**
 * Shared implementation-plan detection helper used by both main-process `/dev` flow resolution
 * and renderer message turn action bars (Contract S10, D12, T10.1, AC-22).
 */

export interface PlanDetectionOptions {
  /** Native CLI `plan` item captured on the same turn always passes immediately. */
  hasNativePlan?: boolean
}

export interface PlanDetectionScore {
  isPlan: boolean
  score: number
  hasNativePlan: boolean
  reasons: string[]
}

const PLAN_HEADING_RE =
  /^#{1,4}\s+.*(?:实施计划|实施方案|实施步骤|修改计划|改造方案|技术方案|开发计划|任务清单|改动文件|目标与范围|冒烟测试|implementation\s+plan|execution\s+plan|action\s+plan|rollout\s+plan|migration\s+plan|proposed\s+plan|architecture\s+plan|refactoring\s+plan|work\s+plan|task\s+list|checklist|steps\s+to\s+implement)/im

const CHECKBOX_LINE_RE = /^\s*[-*+]\s+\[\s\]\s+\S+/gm
const NUMBERED_STEP_RE = /^\s*\d+[.)]\s+\S+/gm

const BACKTICK_PATH_RE =
  /`((?:\.\/)?(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\.[A-Za-z0-9]+|[A-Za-z][A-Za-z0-9_.-]*\.(?:ts|tsx|js|jsx|mjs|cjs|java|kt|py|go|rs|vue|svelte|css|scss|html|sql|xml|yaml|yml|toml|json|md|sh))`/g

const PLAIN_PATH_RE =
  /(?:^|[\s(（:：,])((?:src|apps|packages|lib|server|client|studio|agent-runtime|docs|tests?)\/[A-Za-z0-9_./-]+\.[A-Za-z0-9]+)(?=$|[\s)）:：,，。;；])/gm

const QUESTION_OR_ADVISORY_OPENING_RE =
  /^(?:你可以|建议你|你需要|可以考虑|不妨|请问|是否|要不要|怎么|如何|为什么|你想要|你想|您想|要不要我|需要我|you\s+can\b|i\s+suggest\b|i\s+recommend\b|would\s+you\b|should\s+(?:we|i)\b|do\s+you\s+want\b|how\s+about\b|what\s+if\b|can\s+you\b)/i

function stripFencedCodeBlocks(markdown: string): string {
  return markdown.replace(/```[\s\S]*?```/g, '').replace(/~~~[\s\S]*?~~~/g, '')
}

function countDistinctFilePaths(markdown: string): number {
  const paths = new Set<string>()
  for (const m of markdown.matchAll(BACKTICK_PATH_RE)) {
    const token = (m[1] ?? '').trim()
    if (token && !token.startsWith('http')) {
      paths.add(token.replace(/^\.\//, ''))
    }
  }
  for (const m of markdown.matchAll(PLAIN_PATH_RE)) {
    const token = (m[1] ?? '').trim()
    if (token) paths.add(token)
  }
  return paths.size
}

function startsWithQuestionOrAdvisory(markdown: string): boolean {
  const firstLine = markdown
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0)
  if (!firstLine) return false
  if (firstLine.startsWith('#')) return false
  const cleaned = firstLine.replace(/^[>*\-\s]+/, '').trim()
  if (!cleaned) return false
  if (QUESTION_OR_ADVISORY_OPENING_RE.test(cleaned)) return true
  if (/[？?]\s*$/.test(cleaned)) return true
  return false
}

export function scoreImplementationPlan(
  markdown: string,
  options: PlanDetectionOptions = {}
): PlanDetectionScore {
  if (options.hasNativePlan) {
    return {
      isPlan: true,
      score: 10,
      hasNativePlan: true,
      reasons: ['native_plan_item']
    }
  }

  const trimmed = (markdown ?? '').trim()
  if (!trimmed) {
    return { isPlan: false, score: 0, hasNativePlan: false, reasons: [] }
  }

  const prose = stripFencedCodeBlocks(trimmed)
  let score = 0
  const reasons: string[] = []

  if (PLAN_HEADING_RE.test(prose)) {
    score += 2
    reasons.push('plan_heading:+2')
  }

  const checkboxCount = (prose.match(CHECKBOX_LINE_RE) ?? []).length
  if (checkboxCount >= 2) {
    score += 2
    reasons.push('checkboxes>=2:+2')
  }

  const pathCount = countDistinctFilePaths(prose)
  if (pathCount >= 2) {
    score += 1
    reasons.push('file_paths>=2:+1')
  }

  const numberedCount = (prose.match(NUMBERED_STEP_RE) ?? []).length
  if (numberedCount >= 3) {
    score += 1
    reasons.push('numbered_steps>=3:+1')
  }

  if (startsWithQuestionOrAdvisory(prose)) {
    score -= 2
    reasons.push('question_or_advisory_opening:-2')
  }

  return {
    isPlan: score >= 3,
    score,
    hasNativePlan: false,
    reasons
  }
}

export function looksLikeImplementationPlan(
  markdown: string,
  options?: PlanDetectionOptions
): boolean {
  return scoreImplementationPlan(markdown, options).isPlan
}
