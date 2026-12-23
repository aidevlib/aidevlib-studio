import { createHash } from 'node:crypto'
import { access, mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { ThreadTranscript, WorkItemKind, WorkItemPriority } from '@aidevlib/agent-chat-engine'
import type {
  GuidedColdReadReport,
  GuidedDevFlow,
  GuidedLeadFreeze,
  GuidedLeadFreezeOption,
  GuidedPlannerRole,
  GuidedTestPolicy,
  GuidedTestPolicyRequest,
  TeamProjectSettings
} from '../../shared/ipc-contract'
import { looksLikeImplementationPlan } from '../../shared/plan-detection'
import { resolveInRepo, parsePlanMarkdown, type ParsedPlanTask } from './plan-importer'

export interface ExtractedGuidedPlanMetadata {
  title: string
  summary: string
  kind: WorkItemKind
  priority: WorkItemPriority
  slug: string
  checklistItems: string[]
  targetFiles: string[]
  smokeChecks: string[]
  verifyCommands: string[]
  smokeAcs: string[]
}

export interface GuidedPlanBundlePaths {
  slug: string
  specPath: string
  nativePath: string
  implPath: string
  acceptPath: string
}

export function inferWorkItemKindFromPrompt(prompt: string): WorkItemKind {
  const lower = prompt.toLowerCase()
  if (
    /bug|缺陷|报错|崩溃|异常|白屏|修复|故障|问题|闪退|卡死|不生效|失败|fix\b|hotfix|crash|error/.test(
      lower
    )
  ) {
    return 'bug'
  }
  if (/优化|重构|清理|升级|迁移|性能|refactor|perf|chore|upgrade|migrate/.test(lower)) {
    return 'task'
  }
  return 'feature'
}

export function inferPriorityFromPrompt(prompt: string): WorkItemPriority {
  const lower = prompt.toLowerCase()
  if (/紧急|阻塞|严重|p0|crash|崩溃|白屏|线上故障|urgent|critical/.test(lower)) {
    return 'p0'
  }
  if (/重要|尽快|优先|p1|high/.test(lower)) {
    return 'p1'
  }
  return 'p2'
}

const GENERIC_SECTION_HEADINGS = new Set([
  '目标',
  '目标与范围',
  '背景与目标',
  '实施步骤',
  '实施方案',
  '实现步骤',
  '修改计划',
  '改动文件与边界',
  '改动文件',
  '涉及文件',
  '冒烟测试清单',
  '冒烟测试',
  '自检清单',
  '验收标准',
  '风险与不做项',
  '风险与回滚',
  'plan',
  'implementation plan',
  'overview',
  'summary'
])

function stripMarkdownDecorators(line: string): string {
  return line
    .replace(/^#{1,6}\s+/, '')
    .replace(/^[-*+]\s+\[[ xX]\]\s+/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/^\d+[.)]\s+/, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .trim()
}

function buildSafePlanSlug(seedTitle: string): string {
  const asciiParts = seedTitle
    .toLowerCase()
    .replace(/['"`]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  const hash = createHash('sha1').update(seedTitle).digest('hex').slice(0, 6)
  if (asciiParts.length >= 4) {
    const trimmed = asciiParts.slice(0, 32).replace(/-+$/g, '')
    return `${trimmed}-${hash.slice(0, 4)}`
  }
  const now = new Date()
  const ymd = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(
    now.getDate()
  ).padStart(2, '0')}`
  return `plan-${ymd}-${hash}`
}

function splitNonFencedLines(markdown: string): Array<{ text: string; inFence: boolean }> {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const out: Array<{ text: string; inFence: boolean }> = []
  let inFence = false
  for (const raw of lines) {
    const trimmed = raw.trim()
    if (/^(`{3,}|~{3,})/.test(trimmed)) {
      inFence = !inFence
      out.push({ text: raw, inFence: true })
      continue
    }
    out.push({ text: raw, inFence })
  }
  return out
}

const SAFE_VERIFY_CMD_RE =
  /^(?:pnpm|npm|yarn|bun|npx|vitest|jest|pytest|uv run pytest|cargo test|cargo check|go test|mvn|gradle|\.\/gradlew|tsc)\b/i

export function extractGuidedPlanMetadata(
  planMarkdown: string,
  requirementsMd?: string,
  explicitTitle?: string
): ExtractedGuidedPlanMetadata {
  const normalizedPlan = planMarkdown.replace(/\r\n/g, '\n').trim()
  const lines = splitNonFencedLines(normalizedPlan)

  const firstNonGenericHeadingByLevel: { 1?: string; 2?: string; 3?: string } = {}
  if (!explicitTitle?.trim()) {
    for (const { text, inFence } of lines) {
      if (inFence) continue
      const heading = /^(#{1,3})\s+(.+)$/.exec(text.trim())
      if (!heading?.[1] || !heading?.[2]) continue
      const level = heading[1].length as 1 | 2 | 3
      if (firstNonGenericHeadingByLevel[level]) continue
      const candidate = stripMarkdownDecorators(heading[2])
      if (!candidate) continue
      if (
        GENERIC_SECTION_HEADINGS.has(candidate.toLowerCase()) ||
        GENERIC_SECTION_HEADINGS.has(candidate)
      ) {
        continue
      }
      firstNonGenericHeadingByLevel[level] = candidate
    }
  }

  let detectedTitle = explicitTitle?.trim() || ''
  if (!detectedTitle) {
    const h1 = firstNonGenericHeadingByLevel[1]
    const lowerHeading = firstNonGenericHeadingByLevel[2] ?? firstNonGenericHeadingByLevel[3]
    const firstReq = requirementsMd?.trim()
      ? requirementsMd
          .replace(/\r\n/g, '\n')
          .split('\n')
          .map((l) => stripMarkdownDecorators(l.trim()))
          .find((l) => l.length >= 4)
      : undefined
    const isSubLayerHeading = Boolean(
      lowerHeading &&
        /^(?:代码层|数据层|配置层|存量数据|前端层|后端层|步骤\s*\d+|阶段\s*\d+|[一二三四五1-5][、.．)）])/.test(
          lowerHeading
        )
    )
    if (h1) {
      detectedTitle = h1
    } else if (isSubLayerHeading && firstReq) {
      detectedTitle = firstReq
    } else {
      detectedTitle = lowerHeading ?? firstReq ?? ''
    }
  }
  if (!detectedTitle) {
    const firstLine = lines
      .filter((l) => !l.inFence)
      .map((l) => stripMarkdownDecorators(l.text.trim()))
      .find((l) => l.length >= 2 && !GENERIC_SECTION_HEADINGS.has(l))
    detectedTitle = firstLine ?? '多角色实施计划'
  }
  const title = detectedTitle.slice(0, 80).trim() || '多角色实施计划'

  // Extract prose summary
  const summaryParts: string[] = []
  let activeSection = ''
  let capturingSummary = false
  for (const { text, inFence } of lines) {
    if (inFence) continue
    const trimmed = text.trim()
    const heading = /^#{1,6}\s+(.+)$/.exec(trimmed)
    if (heading?.[1]) {
      activeSection = stripMarkdownDecorators(heading[1])
      capturingSummary = /目标|范围|概述|summary|overview/i.test(activeSection)
      continue
    }
    if (!trimmed) {
      if (summaryParts.length > 0 && capturingSummary) break
      continue
    }
    if (capturingSummary || (summaryParts.length === 0 && !/^[-*+\d]/.test(trimmed))) {
      summaryParts.push(stripMarkdownDecorators(trimmed))
      if (summaryParts.join(' ').length >= 240) break
    }
  }
  const summary =
    summaryParts.join(' ').slice(0, 280).trim() ||
    requirementsMd?.trim().replace(/\s+/g, ' ').slice(0, 280) ||
    title

  // Extract checklist items, smoke checks, target files, and verify commands
  const checklistItems: string[] = []
  const smokeChecks: string[] = []
  const targetFiles = new Set<string>()
  const verifyCommands = new Set<string>()
  const smokeAcs = new Set<string>()

  const seenChecklist = new Set<string>()
  const seenSmoke = new Set<string>()
  let currentHeading = ''

  for (const { text, inFence } of lines) {
    if (inFence) {
      const cmdLine = text.trim()
      if (SAFE_VERIFY_CMD_RE.test(cmdLine) && cmdLine.length <= 160) {
        verifyCommands.add(cmdLine)
      }
      continue
    }
    const trimmed = text.trim()
    const heading = /^#{1,6}\s+(.+)$/.exec(trimmed)
    if (heading?.[1]) {
      currentHeading = stripMarkdownDecorators(heading[1])
      continue
    }

    // Backticked file paths & commands
    const backtickMatches = trimmed.matchAll(/`([^`\n]+)`/g)
    for (const m of backtickMatches) {
      const token = (m[1] ?? '').trim()
      if (!token) continue
      if (
        SAFE_VERIFY_CMD_RE.test(token) &&
        token.length <= 160 &&
        !/[;&|><]/.test(token)
      ) {
        verifyCommands.add(token)
        continue
      }
      if (
        /^(?:\.\/)?(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\.[A-Za-z0-9]+$/.test(token) &&
        !token.startsWith('http') &&
        !token.startsWith('.coding/plans/') &&
        !token.startsWith('.coding/temp/')
      ) {
        targetFiles.add(token.replace(/^\.\//, ''))
      } else if (
        /^[A-Za-z][A-Za-z0-9_.-]*\.(?:ts|tsx|js|jsx|mjs|cjs|java|kt|py|go|rs|vue|svelte|css|scss|html|sql|xml|yaml|yml|toml|json|sh)$/.test(
          token
        )
      ) {
        targetFiles.add(token)
      }
    }

    // Plain file paths outside backticks
    const plainFileMatches = trimmed.matchAll(
      /(?:^|[\s(（:：,])((?:src|apps|packages|lib|server|client|studio|agent-runtime|docs|tests?)\/[A-Za-z0-9_./-]+\.[A-Za-z0-9]+)(?=$|[\s)）:：,，。;；])/g
    )
    for (const m of plainFileMatches) {
      const pathToken = (m[1] ?? '').trim()
      if (
        pathToken &&
        !pathToken.startsWith('.coding/plans/') &&
        !pathToken.startsWith('.coding/temp/')
      ) {
        targetFiles.add(pathToken)
      }
    }

    const checkboxMatch = /^[-*+]\s+\[[ xX]\]\s+(.+)$/.exec(trimmed)
    const bulletMatch = /^[-*+]\s+(.+)$/.exec(trimmed)
    const numberedMatch = /^\d+[.)]\s+(.+)$/.exec(trimmed)
    const rawItemText = checkboxMatch?.[1] ?? bulletMatch?.[1] ?? numberedMatch?.[1]
    if (!rawItemText) continue

    const cleanItem = stripMarkdownDecorators(rawItemText)
    if (!cleanItem || cleanItem.length < 2) continue

    const inSmokeSection = /冒烟|smoke|自检|自测|验收/i.test(currentHeading)
    const inImplSection =
      /步骤|实施|实现|改造|方案|任务|step|plan|implementation/i.test(currentHeading) ||
      Boolean(checkboxMatch) ||
      Boolean(numberedMatch)
    const inExcludedSection = /不做|风险|out of scope|non-goal/i.test(currentHeading)

    for (const acMatch of cleanItem.matchAll(/\b((?:AC|S)-\d{1,3})\b/gi)) {
      if (acMatch[1]) smokeAcs.add(acMatch[1].toUpperCase())
    }

    if (inSmokeSection) {
      if (!seenSmoke.has(cleanItem) && smokeChecks.length < 15) {
        seenSmoke.add(cleanItem)
        smokeChecks.push(cleanItem)
      }
    } else if (inImplSection && !inExcludedSection) {
      if (!seenChecklist.has(cleanItem) && checklistItems.length < 25) {
        seenChecklist.add(cleanItem)
        checklistItems.push(cleanItem)
      }
    }
  }

  const combinedText = `${title}\n${requirementsMd ?? ''}\n${summary}`
  // A long conversation nearly always contains words such as 问题 / 失败, so only the plan title and
  // the opening requirement decide the kind.
  const openingRequirement =
    (requirementsMd ?? '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0 && !l.startsWith('#')) ?? ''
  return {
    title,
    summary,
    kind: inferWorkItemKindFromPrompt(`${title}\n${openingRequirement.slice(0, 200)}`),
    priority: inferPriorityFromPrompt(combinedText),
    slug: buildSafePlanSlug(title),
    checklistItems,
    targetFiles: Array.from(targetFiles).slice(0, 30),
    smokeChecks,
    verifyCommands: Array.from(verifyCommands).slice(0, 6),
    smokeAcs: Array.from(smokeAcs).slice(0, 12)
  }
}

export function buildGuidedSpecMarkdown(args: {
  title: string
  summary: string
  requirementsMd?: string
  slug: string
  handoffStatus?: string
}): string {
  const reqBody = args.requirementsMd?.trim() || args.summary
  const handoffStatus = args.handoffStatus?.trim() || 'ready'
  return [
    '---',
    'plan_format: 3',
    `handoff_status: ${handoffStatus}`,
    'flow_kind: guided_plan',
    `slug: ${args.slug}`,
    '---',
    '',
    `# ${args.title}`,
    '',
    '## 目标与背景',
    args.summary,
    '',
    '## 需求整理',
    reqBody,
    '',
    '## 交付关联',
    `- 实施计划：\`${args.slug}-impl.md\``,
    `- 验收清单：\`${args.slug}-accept.md\`（由测试角色按策略编写）`,
    ''
  ].join('\n')
}

/**
 * Wraps Flow B lead-authored requirements Markdown (already structured with `# 标题` / `## 功能需求（R1..Rn）`)
 * with standard guided spec YAML frontmatter (`plan_format: 3`, `handoff_status`, `slug`).
 */
export function wrapGuidedRequirementsSpecMarkdown(args: {
  requirementsMd: string
  title: string
  slug: string
  handoffStatus?: string
}): string {
  const cleaned = args.requirementsMd
    .replace(/\r\n/g, '\n')
    .replace(/^```(?:markdown|md)?\s*\n?/i, '')
    .replace(/\n?```\s*$/i, '')
    .trim()
  const handoffStatus = args.handoffStatus?.trim() || 'drafting'
  if (/^---\n[\s\S]*?\n---(?:\n|$)/.test(cleaned)) {
    return setSpecHandoffStatus(cleaned, handoffStatus, null)
  }
  const hasH1 = /^#\s+.+/m.test(cleaned)
  const body = hasH1 ? cleaned : `# ${args.title}\n\n${cleaned}`
  return [
    '---',
    'plan_format: 3',
    `handoff_status: ${handoffStatus}`,
    'flow_kind: guided_plan',
    `slug: ${args.slug}`,
    '---',
    '',
    body,
    ''
  ].join('\n')
}

/**
 * Idempotently updates `handoff_status` (and optionally `impl_status`) in the YAML frontmatter
 * of a guided spec Markdown document without altering body content or unrelated header keys.
 */
export function setSpecHandoffStatus(
  specMd: string,
  handoffStatus: string,
  implStatus?: string | null
): string {
  const normalized = specMd.replace(/\r\n/g, '\n')
  const fmMatch = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized)

  if (!fmMatch) {
    const headerLines = ['---', 'plan_format: 3', `handoff_status: ${handoffStatus}`]
    if (typeof implStatus === 'string' && implStatus.trim()) {
      headerLines.push(`impl_status: ${implStatus.trim()}`)
    }
    headerLines.push('---', '')
    return `${headerLines.join('\n')}${normalized}`
  }

  const rawFrontmatter = fmMatch[1] ?? ''
  const rest = normalized.slice(fmMatch[0].length)
  const fmLines = rawFrontmatter.split('\n')

  let sawHandoff = false
  let sawImpl = false
  const nextLines: string[] = []

  for (const line of fmLines) {
    if (/^\s*handoff_status\s*:/i.test(line)) {
      if (!sawHandoff) {
        nextLines.push(`handoff_status: ${handoffStatus}`)
        sawHandoff = true
      }
      continue
    }
    if (/^\s*impl_status\s*:/i.test(line)) {
      if (implStatus === undefined) {
        nextLines.push(line)
        sawImpl = true
      } else if (typeof implStatus === 'string' && implStatus.trim()) {
        if (!sawImpl) {
          nextLines.push(`impl_status: ${implStatus.trim()}`)
          sawImpl = true
        }
      }
      // When implStatus === null, drop the impl_status line cleanly
      continue
    }
    nextLines.push(line)
  }

  if (!sawHandoff) {
    nextLines.push(`handoff_status: ${handoffStatus}`)
  }
  if (typeof implStatus === 'string' && implStatus.trim() && !sawImpl) {
    nextLines.push(`impl_status: ${implStatus.trim()}`)
  }

  return `---\n${nextLines.join('\n')}\n---\n${rest}`
}

const PLAN_PATH_TOKEN_RE = /^(?:\.\/)?(?:[\p{L}\p{N}_.@$()[\]-]+\/)+[\p{L}\p{N}_.@$()[\]-]+\.[A-Za-z0-9]+$/u
const PLAN_BARE_FILE_RE =
  /^[\p{L}_][\p{L}\p{N}_.-]*\.(?:ts|tsx|js|jsx|mjs|cjs|java|kt|py|go|rs|vue|svelte|css|scss|html|sql|xml|yaml|yml|toml|json|sh|md)$/u

function extractPathsFromText(text: string, options: { allowPlanDir?: boolean } = {}): string[] {
  const found = new Set<string>()
  const isExcluded = (token: string): boolean =>
    token.startsWith('http') ||
    token.startsWith('-') ||
    token.startsWith('.coding/temp/') ||
    (!options.allowPlanDir && token.startsWith('.coding/plans/'))
  for (const m of text.matchAll(/`([^`\n]+)`/g)) {
    const token = (m[1] ?? '').trim()
    if (!token || isExcluded(token)) continue
    if (PLAN_PATH_TOKEN_RE.test(token) || PLAN_BARE_FILE_RE.test(token)) {
      found.add(token.replace(/^\.\//, ''))
    }
  }
  for (const m of text.matchAll(
    /(?:^|[\s(（:：,])((?:src|apps|packages|lib|server|client|studio|agent-runtime|docs|tests?)\/[\p{L}\p{N}_./-]+\.[A-Za-z0-9]+)(?=$|[\s)）:：,，。;；])/gu
  )) {
    const token = (m[1] ?? '').trim()
    if (token && !isExcluded(token)) found.add(token)
  }
  return Array.from(found)
}

/** Drops bare file names (`a.ts`) already covered by a full path (`src/a.ts`) in the same list. */
function dropShadowedBareFiles(files: readonly string[]): string[] {
  return files.filter(
    (f) => f.includes('/') || !files.some((other) => other !== f && other.endsWith(`/${f}`))
  )
}

type PlanFileLabel = 'create' | 'modify' | 'other'

/** Reads a leading field label such as `**新增**：` / `修改：` / `关键约束：` from a sub-bullet. */
function readPlanFieldLabel(text: string): { label: PlanFileLabel; rest: string } | null {
  const m = /^(?:[-*+]\s+|\d+[.)]\s+)?(?:\*\*)?([\p{L}][\p{L}\p{N} _/-]{0,15}?)(?:\*\*)?\s*[:：](?:\*\*)?\s*(.*)$/u.exec(text)
  if (!m?.[1]) return null
  const name = m[1].trim()
  const label: PlanFileLabel = /^(?:新增|新建|创建|create|add|new)(?:文件)?$/i.test(name)
    ? 'create'
    : /^(?:修改|改动|删除|涉及文件|文件|modify|update|delete|files?)(?:文件)?$/i.test(name)
      ? 'modify'
      : 'other'
  return { label, rest: m[2] ?? '' }
}

/**
 * Deterministically normalizes arbitrary implementation plan Markdown into the standard
 * `/spec` `-impl.md` task format (`- [ ] T1 [P1] ...` with `修改：` and `- [ ] T1.1 ...` sub-steps),
 * guaranteeing `parsePlanMarkdown(result).tasks.length >= 1`.
 */
export function normalizePlanToStandardTasks(
  planMd: string,
  meta: { title: string; slug: string }
): string {
  const cleaned = planMd.replace(/\r\n/g, '\n').trim()
  const safeTitle = meta.title.trim() || '实施计划'
  const safeSlug = meta.slug.trim() || 'guided-plan'

  interface RawNormalizedTask {
    title: string
    priority?: string
    files: string[]
    createFiles?: string[]
    /** Files mentioned outside any 新增/修改 field; only used when the task has no file field. */
    looseFiles?: string[]
    substeps: string[]
  }

  const lines = cleaned.split('\n')
  const tasks: RawNormalizedTask[] = []

  // Pass 1: Extract top-level checkboxes (- [ ] / - [x]) with indented sub-items
  let inFence = false
  let currentHeading = ''
  let activeTask: RawNormalizedTask | null = null
  let activeLabel: { label: PlanFileLabel; indent: number } | null = null
  const taskLineIndexes = new Set(collectPlanTaskLines(lines).map((t) => t.index))
  for (const [lineIndex, rawLine] of lines.entries()) {
    if (/^\s*(?:```|~~~)/.test(rawLine)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const headingMatch = /^#{1,6}\s+(.+)$/.exec(rawLine.trim())
    if (headingMatch?.[1]) {
      currentHeading = stripMarkdownDecorators(headingMatch[1])
      activeTask = null
      continue
    }
    const inNonTaskSection = NON_TASK_SECTION_RE.test(currentHeading)
    if (inNonTaskSection) continue

    const topCheckbox = /^[-*+]\s+\[[ xX/]\]\s+(.+)$/.exec(rawLine)
    if (topCheckbox && !taskLineIndexes.has(lineIndex)) {
      // Checklist item nested under a 验证/冒烟/风险 section: not an implementation task
      activeTask = null
      continue
    }
    if (topCheckbox?.[1]) {
      const body = topCheckbox[1].trim()
      const prioMatch = /\[(P[0-3])\]/i.exec(body)
      // Strip paired `**` first, otherwise removing the code leaves a dangling `**` at the end
      const cleanedTitle = stripMarkdownDecorators(body)
        .replace(/^(?:T|WP)\d+(?:\s*[:：.、]\s*|\s+|$)/i, '')
        .replace(/\[P[0-3]\]/gi, '')
        .trim()
      if (cleanedTitle) {
        activeTask = {
          title: cleanedTitle,
          priority: prioMatch?.[1]?.toUpperCase(),
          files: [],
          createFiles: [],
          looseFiles: extractPathsFromText(body),
          substeps: []
        }
        activeLabel = null
        tasks.push(activeTask)
      }
      continue
    }

    if (activeTask && /^\s{2,}/.test(rawLine)) {
      const indented = rawLine.trim()
      const indent = rawLine.length - rawLine.trimStart().length
      if (activeLabel && indent <= activeLabel.indent) activeLabel = null
      const field: ReturnType<typeof readPlanFieldLabel> = activeLabel
        ? null
        : readPlanFieldLabel(indented)
      if (field) activeLabel = { label: field.label, indent }
      const label = activeLabel?.label ?? null
      if (label === 'create' || label === 'modify') {
        const bucket = label === 'create' ? (activeTask.createFiles ??= []) : activeTask.files
        // Under a file field only the text before `（说明…）` / `：说明` names the target file
        const source = field ? field.rest : indented
        const target = field ? source : source.split(/[（(：:]/, 1)[0]!
        for (const f of extractPathsFromText(target, { allowPlanDir: true })) {
          if (!bucket.includes(f)) bucket.push(f)
        }
      } else {
        const loose = (activeTask.looseFiles ??= [])
        for (const f of extractPathsFromText(indented)) {
          if (!loose.includes(f)) loose.push(f)
        }
      }
      const subCheckbox = /^[-*+]\s+\[[ xX/]\]\s+(.+)$/.exec(indented)
      if (subCheckbox?.[1]) {
        const subTitle = stripMarkdownDecorators(
          subCheckbox[1].replace(/^(?:\*\*)?(?:T|WP)\d+\.\d+(?:\*\*)?\s*/i, '').trim()
        )
        if (subTitle) activeTask.substeps.push(subTitle)
      }
    }
  }

  // Pass 2: If no checkboxes found, extract numbered steps or ## / ### sections
  if (tasks.length === 0) {
    inFence = false
    currentHeading = ''
    for (const rawLine of lines) {
      if (/^\s*(?:```|~~~)/.test(rawLine)) {
        inFence = !inFence
        continue
      }
      if (inFence) continue
      const trimmed = rawLine.trim()
      const headingMatch = /^#{1,6}\s+(.+)$/.exec(trimmed)
      if (headingMatch?.[1]) {
        currentHeading = stripMarkdownDecorators(headingMatch[1])
        continue
      }
      if (/不做|风险|out of scope|non-goal|冒烟|smoke|验收/i.test(currentHeading)) continue
      const numMatch = /^\d+[.)]\s+(.+)$/.exec(trimmed)
      if (numMatch?.[1]) {
        const cleanedTitle = stripMarkdownDecorators(numMatch[1])
        if (cleanedTitle) {
          tasks.push({
            title: cleanedTitle,
            files: extractPathsFromText(numMatch[1]),
            substeps: []
          })
        }
      }
    }
  }

  if (tasks.length === 0) {
    inFence = false
    let currentSection: RawNormalizedTask | null = null
    for (const rawLine of lines) {
      if (/^\s*(?:```|~~~)/.test(rawLine)) {
        inFence = !inFence
        continue
      }
      if (inFence) continue
      const trimmed = rawLine.trim()
      const h2Match = /^#{2,3}\s+(.+)$/.exec(trimmed)
      if (h2Match?.[1]) {
        const headingText = stripMarkdownDecorators(h2Match[1])
        if (
          headingText &&
          !GENERIC_SECTION_HEADINGS.has(headingText.toLowerCase()) &&
          !/背景|目标|风险|不做|冒烟|验收|总结|说明/i.test(headingText)
        ) {
          currentSection = { title: headingText, files: [], substeps: [] }
          tasks.push(currentSection)
        } else {
          currentSection = null
        }
        continue
      }
      if (currentSection && trimmed) {
        for (const f of extractPathsFromText(trimmed)) {
          if (!currentSection.files.includes(f)) currentSection.files.push(f)
        }
      }
    }
  }

  // Pass 3: Guaranteed fallback task
  if (tasks.length === 0) {
    const fallbackMeta = extractGuidedPlanMetadata(cleaned, safeTitle)
    tasks.push({
      title: `按计划完成「${safeTitle}」实施`,
      files: fallbackMeta.targetFiles,
      substeps: []
    })
  }

  const outLines: string[] = [
    '---',
    `title: ${safeTitle}`,
    `spec: ${safeSlug}.md`,
    `accept: ${safeSlug}-accept.md`,
    'impl_status: not_started',
    'revision: 1',
    '---',
    '',
    `# ${safeTitle} · 实施任务`,
    '',
    '## 任务清单',
    ''
  ]

  for (const task of tasks) {
    const hasFileField = task.files.length > 0 || (task.createFiles?.length ?? 0) > 0
    if (!hasFileField && task.looseFiles) task.files = task.looseFiles
    task.files = dropShadowedBareFiles(task.files)
  }

  tasks.forEach((task, idx) => {
    const code = `T${idx + 1}`
    const prio = task.priority ? `[${task.priority}] ` : '[P1] '
    outLines.push(`- [ ] ${code} ${prio}${task.title}`)
    if (task.createFiles && task.createFiles.length > 0) {
      outLines.push(`  - 新增：${task.createFiles.map((f) => `\`${f}\``).join(', ')}`)
    }
    if (task.files.length > 0) {
      outLines.push(`  - 修改：${task.files.map((f) => `\`${f}\``).join(', ')}`)
    }
    task.substeps.forEach((sub, sIdx) => {
      outLines.push(`  - [ ] ${code}.${sIdx + 1} ${sub}`)
    })
  })

  outLines.push('')
  const result = outLines.join('\n')

  // Defensive sanity guarantee
  const parsed = parsePlanMarkdown(result)
  if (parsed.tasks.length === 0) {
    return [
      '---',
      `title: ${safeTitle}`,
      `spec: ${safeSlug}.md`,
      `accept: ${safeSlug}-accept.md`,
      'impl_status: not_started',
      'revision: 1',
      '---',
      '',
      `# ${safeTitle} · 实施任务`,
      '',
      `- [ ] T1 [P1] ${safeTitle}`,
      ''
    ].join('\n')
  }
  return result
}

const NON_TASK_SECTION_RE = /不做|风险|out of scope|non-goal|冒烟|smoke|验收|验证|verification/i
const TOP_LEVEL_CHECKBOX_RE = /^([-*+]\s+\[[ xX/]\]\s+)(.+)$/

interface PlanTaskLine {
  index: number
  prefix: string
  body: string
  code: number | null
}

/** Collects top-level checkbox lines outside fences and outside 验证/冒烟/风险 sections. */
function collectPlanTaskLines(lines: readonly string[]): PlanTaskLine[] {
  const out: PlanTaskLine[] = []
  let inFence = false
  // Level of the 验证/冒烟/风险 heading we are inside; its sub-headings stay excluded
  let excludedLevel = 0
  lines.forEach((line, index) => {
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence
      return
    }
    if (inFence) return
    const heading = /^(#{1,6})\s+(.+)$/.exec(line)
    if (heading?.[1] && heading[2]) {
      const level = heading[1].length
      if (excludedLevel > 0 && level > excludedLevel) return
      excludedLevel = level > 1 && NON_TASK_SECTION_RE.test(heading[2]) ? level : 0
      return
    }
    if (excludedLevel > 0) return
    const m = TOP_LEVEL_CHECKBOX_RE.exec(line)
    if (!m?.[1] || !m[2]) return
    const code = /^(?:\*\*)?(?:T|WP)(\d+)\b/i.exec(m[2])
    out.push({ index, prefix: m[1], body: m[2], code: code?.[1] ? Number(code[1]) : null })
  })
  return out
}

/** True when the Markdown carries at least one executable top-level `- [ ]` task. */
export function hasExecutablePlanChecklist(markdown: string): boolean {
  return collectPlanTaskLines(markdown.replace(/\r\n/g, '\n').split('\n')).length > 0
}

/** Progress over executable tasks only (excludes sub-steps and 验证/冒烟 checklists). */
export function countPlanTaskProgress(markdown: string): { done: number; total: number } {
  const tasks = collectPlanTaskLines(markdown.replace(/\r\n/g, '\n').split('\n'))
  return { done: tasks.filter((t) => /\[[xX]\]/.test(t.prefix)).length, total: tasks.length }
}

/**
 * Builds the plan file handed to implementer/tester roles. The coordinator's Markdown is kept
 * verbatim: only YAML frontmatter, a missing H1, missing `Tn` codes and (when the plan has no
 * checklist at all) a derived `## 任务清单` are added. Never use `normalizePlanToStandardTasks`
 * output as the handoff file, because it drops constraints, decisions and verification steps.
 */
export function buildExecutablePlanDocument(
  planMd: string,
  meta: { fallbackTitle: string; slug: string; revision?: number }
): { markdown: string; title: string } {
  let body = planMd.replace(/\r\n/g, '\n').trim()
  const wrapped = /^```(?:markdown|md)[ \t]*\n([\s\S]*)\n```$/i.exec(body)
  if (wrapped?.[1]) body = wrapped[1].trim()
  body = body.replace(/^---\n[\s\S]*?\n---(?:\n|$)/, '').trim()

  const h1 = splitNonFencedLines(body).find((l) => !l.inFence && /^#\s+\S/.test(l.text))
  const title = (h1 ? stripMarkdownDecorators(h1.text) : meta.fallbackTitle).trim() || '实施计划'
  if (!h1) body = `# ${title}\n\n${body}`

  const lines = body.split('\n')
  const taskLines = collectPlanTaskLines(lines)
  let nextCode = taskLines.reduce((max, t) => Math.max(max, t.code ?? 0), 0) + 1
  for (const task of taskLines) {
    if (task.code !== null) continue
    lines[task.index] = `${task.prefix}T${nextCode} ${task.body}`
    nextCode += 1
  }
  body = lines.join('\n')

  if (taskLines.length === 0) {
    const derived = normalizePlanToStandardTasks(body, { title, slug: meta.slug })
    const checklist = derived.slice(derived.indexOf('- [ ] ')).trim()
    body = `${body}\n\n## 任务清单\n\n${checklist}`
  }

  const markdown = [
    '---',
    `title: ${JSON.stringify(title)}`,
    'kind: temp_impl_plan',
    `revision: ${meta.revision ?? 1}`,
    '---',
    '',
    body,
    ''
  ].join('\n')
  return { markdown, title }
}

/**
 * Lists executable tasks that carry neither a file path nor any indented detail line, so the gate
 * can warn before an implementer (who cannot see the conversation) receives the plan.
 */
export function findUnderspecifiedPlanTasks(markdown: string): { total: number; titles: string[] } {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const tasks = collectPlanTaskLines(lines)
  const titles: string[] = []
  for (const task of tasks) {
    if (extractPathsFromText(task.body, { allowPlanDir: true }).length > 0) continue
    let hasDetail = false
    for (let i = task.index + 1; i < lines.length; i += 1) {
      const line = lines[i]!
      if (!line.trim()) continue
      if (!/^\s{2,}\S/.test(line)) break
      hasDetail = true
      break
    }
    if (!hasDetail) titles.push(stripMarkdownDecorators(task.body))
  }
  return { total: tasks.length, titles }
}

/**
 * Extracts fenced code blocks for a given language tag, returning the last matching block body.
 * Contract §12.3 rule 5 (D26, T12.7): protocol parsers always take the last valid block.
 */
export function pickAllFencedBlocks(text: string, lang: string): string[] {
  if (!text || !text.trim()) return []
  const escaped = lang.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`\`\`\`${escaped}\\s*\\r?\\n([\\s\\S]*?)\`\`\``, 'gi')
  const blocks: string[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const body = (m[1] ?? '').trim()
    if (body) blocks.push(body)
  }
  return blocks
}

export function pickLastFencedBlock(text: string, lang: string): string | null {
  const blocks = pickAllFencedBlocks(text, lang)
  return blocks.length > 0 ? blocks[blocks.length - 1]! : null
}

/**
 * Selects the best raw plan Markdown from a completed assistant turn per Contract §7.3 (D4)
 * and §12.2 rule 5 (D25, T12.2):
 * 1. Among multiple native `plan` items, picks the longest non-empty `markdown`
 * 2. Assistant `text` body
 * 3. If body lacks checkboxes and non-removed native `plan` `entries` exist, merges all entries
 *    into `## 任务清单`.
 */
export function selectRawPlanMarkdownFromTurn(
  turn: ThreadTranscript['turns'][number] | null | undefined,
  fallbackText = ''
): string {
  if (!turn) return fallbackText.trim()

  let longestNativeMarkdown = ''
  const mergedEntries: Array<{ text: string; status: string }> = []
  const textParts: string[] = []

  for (const item of turn.items) {
    if (item.kind === 'plan') {
      const payload = item.plan ?? (item.meta as typeof item.plan | null)
      if (!payload || payload.removed) continue
      const md = payload.markdown?.trim() ?? ''
      if (md.length > longestNativeMarkdown.length) {
        longestNativeMarkdown = md
      }
      if (Array.isArray(payload.entries) && payload.entries.length > 0) {
        for (const e of payload.entries) {
          if (e?.text?.trim()) mergedEntries.push(e)
        }
      }
    } else if (item.kind === 'text' && item.text.trim()) {
      textParts.push(item.text.trim())
    }
  }

  let body = longestNativeMarkdown || textParts.join('\n\n').trim() || fallbackText.trim()
  const hasChecklist = /^[-*+]\s+\[[ xX/]\]\s+/m.test(body)
  if (!hasChecklist && mergedEntries.length > 0) {
    const checklist = mergedEntries
      .map((e) => `- [${e.status === 'completed' ? 'x' : ' '}] ${e.text.trim()}`)
      .join('\n')
    body = body ? `${body}\n\n## 任务清单\n${checklist}` : `## 任务清单\n${checklist}`
  }
  return body
}

export function buildGuidedImplMarkdown(args: {
  title: string
  summary: string
  planMarkdown: string
  checklistItems: readonly string[]
  smokeChecks: readonly string[]
  slug: string
}): string {
  const trimmedPlan = args.planMarkdown.replace(/\r\n/g, '\n').trim()
  const hasCheckboxes = /^[-*+]\s+\[[ xX]\]\s+/m.test(trimmedPlan)

  const lines: string[] = [
    `# 实施计划 · ${args.title}`,
    '',
    `> 关联需求契约：\`${args.slug}.md\``,
    '',
    trimmedPlan
  ]

  if (!hasCheckboxes && args.checklistItems.length > 0) {
    lines.push('', '## 实施任务清单（看板同步）')
    for (const item of args.checklistItems) {
      lines.push(`- [ ] ${item}`)
    }
  } else if (!hasCheckboxes) {
    lines.push('', '## 实施任务清单（看板同步）', `- [ ] 按上述实施计划完成「${args.title}」开发与冒烟测试`)
  }

  if (args.smokeChecks.length > 0 && !/冒烟|smoke/i.test(trimmedPlan)) {
    lines.push('', '## 冒烟测试清单')
    for (const check of args.smokeChecks) {
      lines.push(`- [ ] ${check}`)
    }
  }

  lines.push('')
  return lines.join('\n')
}

export function formatGuidedAcceptMarkdown(args: {
  title: string
  slug: string
  rawTestCasesMd: string
}): { markdown: string; caseCount: number; summary: string } {
  const cleaned = args.rawTestCasesMd
    .replace(/\r\n/g, '\n')
    .replace(/^```(?:markdown|md)?\s*\n?/i, '')
    .replace(/\n?```\s*$/i, '')
    .trim()

  const acHeaders = cleaned.match(/^#{2,4}\s+AC[-_]?\d+/gim) ?? []
  const bulletCases =
    acHeaders.length === 0
      ? (cleaned.match(/^(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+).+/gm) ?? [])
      : []
  const caseCount = acHeaders.length > 0 ? acHeaders.length : bulletCases.length
  const summary =
    caseCount > 0 ? `已生成 ${caseCount} 条测试用例` : '已生成验收测试用例文档'

  const header = [
    `# 验收测试用例清单 · ${args.title}`,
    '',
    `> 关联需求：\`${args.slug}.md\` · 关联实施计划：\`${args.slug}-impl.md\``,
    '',
    cleaned || '- [ ] 核对主流程功能与核心边界条件',
    ''
  ].join('\n')

  return { markdown: header, caseCount, summary }
}

async function pathExists(absPath: string): Promise<boolean> {
  try {
    await access(absPath)
    return true
  } catch {
    return false
  }
}

export async function allocateGuidedPlanBundlePaths(
  projectRoot: string,
  baseSlug: string
): Promise<GuidedPlanBundlePaths> {
  const dirAbs = resolveInRepo(projectRoot, '.coding/plans')
  await mkdir(dirAbs, { recursive: true })

  for (let i = 1; i <= 50; i++) {
    const candidate = i === 1 ? baseSlug : `${baseSlug}-${i}`
    const specPath = `.coding/plans/${candidate}.md`
    const nativePath = `.coding/plans/${candidate}-native.md`
    const implPath = `.coding/plans/${candidate}-impl.md`
    const acceptPath = `.coding/plans/${candidate}-accept.md`
    const [hasSpec, hasNative, hasImpl, hasAccept] = await Promise.all([
      pathExists(resolveInRepo(projectRoot, specPath)),
      pathExists(resolveInRepo(projectRoot, nativePath)),
      pathExists(resolveInRepo(projectRoot, implPath)),
      pathExists(resolveInRepo(projectRoot, acceptPath))
    ])
    if (!hasSpec && !hasNative && !hasImpl && !hasAccept) {
      return { slug: candidate, specPath, nativePath, implPath, acceptPath }
    }
  }

  const fallbackSlug = `${baseSlug}-${Date.now().toString(36)}`
  return {
    slug: fallbackSlug,
    specPath: `.coding/plans/${fallbackSlug}.md`,
    nativePath: `.coding/plans/${fallbackSlug}-native.md`,
    implPath: `.coding/plans/${fallbackSlug}-impl.md`,
    acceptPath: `.coding/plans/${fallbackSlug}-accept.md`
  }
}

export async function writeGuidedPlanFile(
  projectRoot: string,
  relPath: string,
  content: string
): Promise<string> {
  const absPath = resolveInRepo(projectRoot, relPath)
  await mkdir(dirname(absPath), { recursive: true })
  await writeFile(absPath, content, 'utf8')
  return absPath
}

export function extractConversationRequirementsDigest(
  turns: ThreadTranscript['turns'],
  maxCharsOrOptions: number | { maxChars?: number; untilTurnId?: string | null } = 20000,
  untilTurnIdArg?: string | null
): string {
  const maxChars =
    typeof maxCharsOrOptions === 'number'
      ? maxCharsOrOptions
      : (maxCharsOrOptions.maxChars ?? 20000)
  const untilTurnId =
    typeof maxCharsOrOptions === 'number'
      ? (untilTurnIdArg ?? null)
      : (maxCharsOrOptions.untilTurnId ?? null)

  if (turns.length === 0 || maxChars <= 0) return ''

  let effectiveTurns = turns
  if (untilTurnId) {
    const endIdx = turns.findIndex((t) => t.id === untilTurnId)
    if (endIdx >= 0) {
      effectiveTurns = turns.slice(0, endIdx + 1)
    }
  }

  // Respect the most recent context-clear divider so stale pre-reset turns don't leak in
  let startIdx = 0
  for (let i = effectiveTurns.length - 1; i >= 0; i--) {
    if (effectiveTurns[i]?.role === 'system') {
      startIdx = i + 1
      break
    }
  }

  const chunks: string[] = []
  for (let i = startIdx; i < effectiveTurns.length; i++) {
    const turn = effectiveTurns[i]
    if (!turn) continue
    if (turn.role === 'user') {
      const text = (turn.userText ?? '').trim()
      if (!text || /^\/dev\b/i.test(text) || isPipelinePromptText(text)) continue
      chunks.push(`### 用户\n${text}`)
    } else if (turn.role === 'assistant') {
      const assistantText = turn.items
        .filter((item) => item.kind === 'text' && item.text.trim().length > 0)
        .map((item) => item.text.trim())
        .join('\n\n')
        .trim()
      if (!assistantText) continue
      const compact =
        assistantText.length > 6000
          ? `${assistantText.slice(0, 6000).trimEnd()}\n…（已截断过长答复）`
          : assistantText
      chunks.push(`### 主对话答复\n${compact}`)
    }
  }

  if (chunks.length === 0) return ''

  // Keep the tail within maxChars so the most recent agreed decisions are always preserved
  const selected: string[] = []
  let used = 0
  for (let i = chunks.length - 1; i >= 0; i--) {
    const block = chunks[i]!
    const cost = block.length + (selected.length > 0 ? 2 : 0)
    if (selected.length > 0 && used + cost > maxChars) break
    if (selected.length === 0 && block.length > maxChars) {
      selected.unshift(block.slice(0, maxChars))
      break
    }
    selected.unshift(block)
    used += cost
  }
  return selected.join('\n\n')
}

export interface GuidedFlowResolution {
  flow: GuidedDevFlow
  planTurnId?: string
  reason: string
}

const PURE_CONFIRMATION_CLAUSE_RE =
  /^(?:好|好的|好呀|好吧|可以|可以的|行|行的|没问题|确认|同意|同意了|赞成|通过|开始|开始吧|开工|开工吧|实施吧|按这个做|按计划来|按计划实施|就这样|就这么做|就按这个|go|go ahead|ok|okay|yes|yep|lgtm|looks good|sounds good|proceed|start|ship it|approved?)[！!。.~～]*$/i

/**
 * Prompts Studio itself sends into the coordinator chat (`/do` & `/team` stages, advice requests).
 * They are never new user requirements, so they must not invalidate an existing plan.
 */
export function isPipelinePromptText(text: string): boolean {
  return /^\s*(?:\[(?:\/(?:do|team|dev)\b|主控|WORKBENCH\b)|Studio 请求下一步建议)/.test(text)
}

export function isPureConfirmationReply(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed || trimmed.length > 32) return false
  const clauses = trimmed
    .split(/[，,、；;]+/)
    .map((part) => part.trim())
    .filter(Boolean)
  if (clauses.length === 0 || clauses.length > 3) return false
  return clauses.every((clause) => PURE_CONFIRMATION_CLAUSE_RE.test(clause))
}

function hasNativePlanItem(turn: ThreadTranscript['turns'][number]): boolean {
  return turn.items.some((item) => {
    if (item.kind !== 'plan') return false
    const payload = item.plan ?? (item.meta as typeof item.plan | null)
    return Boolean(payload?.markdown?.trim() || (payload?.entries && payload.entries.length > 0))
  })
}

/**
 * Resolves whether `/dev` should run Flow A (`from_plan`) or Flow B (`from_req`)
 * per Contract §5.1 & D2.
 */
export function resolveGuidedFlow(
  turns: ThreadTranscript['turns'],
  options: { forced?: 'auto' | 'from_plan' | 'from_req'; sourceTurnId?: string | null } = {}
): GuidedFlowResolution {
  const forced = options.forced && options.forced !== 'auto' ? options.forced : undefined

  // Window after the most recent context-clear divider (role === 'system')
  let startIdx = 0
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i]?.role === 'system') {
      startIdx = i + 1
      break
    }
  }
  const effectiveTurns = turns.slice(startIdx)

  if (forced === 'from_req') {
    return {
      flow: 'from_req',
      reason: '用户参数指定 --from-req，按需求文件重新规划（流程 B）'
    }
  }

  const classifyPlanTurn = (
    idx: number
  ): { isPlan: boolean; signal: string } => {
    const turn = effectiveTurns[idx]
    if (!turn || turn.role !== 'assistant') return { isPlan: false, signal: '' }
    if (hasNativePlanItem(turn)) {
      return { isPlan: true, signal: '检测到原生 Plan 条目' }
    }
    const prev = idx > 0 ? effectiveTurns[idx - 1] : null
    if (prev?.role === 'user' && /^\/plan\b/i.test((prev.userText ?? '').trim())) {
      const body = selectRawPlanMarkdownFromTurn(turn)
      if (body.length > 0) {
        return { isPlan: true, signal: '检测到 /plan 回合回复' }
      }
    }
    const body = selectRawPlanMarkdownFromTurn(turn)
    if (looksLikeImplementationPlan(body)) {
      return { isPlan: true, signal: '识别到结构化实施计划' }
    }
    return { isPlan: false, signal: '' }
  }

  if (forced === 'from_plan') {
    if (options.sourceTurnId) {
      const explicit = turns.find((t) => t.id === options.sourceTurnId)
      if (explicit) {
        return {
          flow: 'from_plan',
          planTurnId: explicit.id,
          reason: '用户参数指定 --from-plan，采用指定定稿计划（流程 A）'
        }
      }
    }
    for (let i = effectiveTurns.length - 1; i >= 0; i--) {
      if (classifyPlanTurn(i).isPlan) {
        return {
          flow: 'from_plan',
          planTurnId: effectiveTurns[i]!.id,
          reason: '用户参数指定 --from-plan，采用对话中最新计划（流程 A）'
        }
      }
    }
    for (let i = effectiveTurns.length - 1; i >= 0; i--) {
      if (effectiveTurns[i]?.role === 'assistant') {
        return {
          flow: 'from_plan',
          planTurnId: effectiveTurns[i]!.id,
          reason: '用户参数指定 --from-plan，采用最近一条助手回复作为计划（流程 A）'
        }
      }
    }
    return {
      flow: 'from_plan',
      reason: '用户参数指定 --from-plan（流程 A）'
    }
  }

  // Auto detection: find latest plan candidate after last context clear
  let latestPlanIdx = -1
  let latestSignal = ''
  for (let i = effectiveTurns.length - 1; i >= 0; i--) {
    const check = classifyPlanTurn(i)
    if (check.isPlan) {
      latestPlanIdx = i
      latestSignal = check.signal
      break
    }
  }

  if (latestPlanIdx < 0) {
    return {
      flow: 'from_req',
      reason: '当前上下文（最近一次清空后）未检测到定稿计划，走需求整理与规划流程（流程 B）'
    }
  }

  // D2: check user messages after the plan turn; any non-confirmation invalidates the plan
  let sawConfirmation = false
  for (let i = latestPlanIdx + 1; i < effectiveTurns.length; i++) {
    const t = effectiveTurns[i]
    if (!t || t.role !== 'user') continue
    const text = (t.userText ?? '').trim()
    if (!text || /^\/dev\b/i.test(text) || isPipelinePromptText(text)) continue
    if (isPureConfirmationReply(text)) {
      sawConfirmation = true
      continue
    }
    return {
      flow: 'from_req',
      reason: '最近计划之后存在新的需求修改或追问，按最新讨论重新规划（流程 B）'
    }
  }

  return {
    flow: 'from_plan',
    planTurnId: effectiveTurns[latestPlanIdx]!.id,
    reason: sawConfirmation
      ? `${latestSignal}且后续仅有用户确认，直接进入冷读与冻结流程（流程 A）`
      : `${latestSignal}且之后无新需求改动，直接进入冷读与冻结流程（流程 A）`
  }
}

export function buildGuidedRequirementsPrompt(args: {
  digest?: string
  supplement?: string
}): string {
  const sections: string[] = [
    '[WORKBENCH /dev 流程 B · 主控只读整理需求文件]',
    '你的身份：主控架构师。当前严格处于**只读模式**（禁止直接修改任何代码或磁盘文件，整理结果将由工作台落盘为 `{slug}.md` 并同步至项目管理）。',
    '',
    '任务要求：',
    '1. 结合主对话需求讨论与补充说明，提炼一份清晰、无歧义的中文需求规格文档；若讨论中存在多轮修正，以双方最后核对一致的结论为准。',
    '2. 必须严格包含以下六个章节（不要省略标题，不要输出多余寒暄）：',
    '   - `# <简洁准确的需求标题>`',
    '   - `## 背景与目标`',
    '   - `## 功能需求（R1..Rn）`（逐条使用 `R1`、`R2`… 编号列出核心功能与验收要点）',
    '   - `## 非功能与约束`',
    '   - `## 不做`',
    '   - `## 待确认`（如无待确认项请明确写「无」）'
  ]

  if (args.digest?.trim()) {
    sections.push('', `## 主对话讨论记录\n${args.digest.trim()}`)
  }
  if (args.supplement?.trim()) {
    sections.push('', `## /dev 补充说明或约束\n${args.supplement.trim()}`)
  }

  return sections.join('\n')
}

export function buildGuidedDevPlanPrompt(args: {
  requirementsPath?: string | null
  requirementsMd?: string | null
  conversationDigest?: string
  supplement?: string
  plannerRole: GuidedPlannerRole
}): string {
  const roleLabel = args.plannerRole === 'implementer' ? '研发实施' : '主控规划'
  const hasFilePointer = Boolean(args.requirementsPath?.trim())
  const sections: string[] = [
    `[WORKBENCH /dev · 原生 Plan 实施规划]`,
    `你的身份：${roleLabel}。当前严格处于只读 Agent Plan 模式（严禁修改任何代码、测试或仓库文档，由工作台统一入库与落盘）。`,
    '',
    '任务要求：',
    hasFilePointer
      ? `1. 请先只读查阅需求文件 \`${args.requirementsPath!.trim()}\`，以其中的功能需求（R1..Rn）与约束为准制定实施方案。`
      : '1. 仔细研读下方需求内容与补充约束；若存在多轮修改，请以最终核对达成一致的结论为准。',
    '2. 只读检索相关代码与模块结构，梳理落地方案，输出一份清晰可执行的中文实施计划（无需自行写 `.md` 文件）：',
    '   - `# <简洁准确的计划标题>`',
    '   - `## 目标与范围`（核心目标与边界说明）',
    '   - `## 实施步骤`（按先后顺序拆出清晰可执行的清单，使用 `- [ ] ` 勾选格式）',
    '   - `## 改动文件与边界`（列出预计修改/新增的文件路径与明确不做项）',
    '   - `## 冒烟测试清单`（实施端改完后必须自测通过的冒烟验证项与命令）',
    '   - `## 风险与注意事项`'
  ]

  if (args.plannerRole === 'implementer') {
    sections.push(
      '3. 提示：主控优化并冻结计划后，将**直接在你当前会话中解除只读限制并由你动手编码实现**，因此请确保步骤与文件路径足够精准可直接落地。'
    )
  }

  if (hasFilePointer) {
    sections.push('', `## 需求文件指针（请只读查阅）\n- 需求文件：\`${args.requirementsPath!.trim()}\``)
  } else if (args.requirementsMd?.trim()) {
    sections.push('', `## 需求规格（仅存数据库模式）\n${args.requirementsMd.trim()}`)
  } else if (args.conversationDigest?.trim()) {
    sections.push('', `## 主对话需求核对记录\n${args.conversationDigest.trim()}`)
  }

  if (args.supplement?.trim()) {
    sections.push('', `## /dev 补充说明或约束\n${args.supplement.trim()}`)
  }

  return sections.join('\n')
}

export function buildGuidedPlanRevisionPrompt(args: {
  feedback: string
  previousPlanMarkdown?: string | null
}): string {
  const parts = [
    '[WORKBENCH /dev · 根据用户核实意见修订实施计划 · STRICTLY READ-ONLY]',
    '用户核实后提出如下修改意见（仍严格处于只读 Plan 模式，禁止修改代码或磁盘文件）：',
    args.feedback.trim(),
    '',
    '请结合原计划与上述修改意见，输出修订后的**完整实施计划 Markdown**（保留 `# 标题`、`## 目标与范围`、`## 实施步骤 (- [ ] )`、`## 改动文件与边界`、`## 冒烟测试清单`、`## 风险与注意事项` 结构）。'
  ]
  if (args.previousPlanMarkdown?.trim()) {
    parts.push('', `原实施计划参考：\n${args.previousPlanMarkdown.trim().slice(0, 6000)}`)
  }
  return parts.join('\n')
}

export const MAX_COLD_READ_EXCERPT_CHARS = 1500
const MAX_COLD_READ_QUESTIONS = 8
const MAX_COLD_READ_SUGGESTIONS = 8
const MAX_COLD_READ_RISKS = 8
const MAX_COLD_READ_UNDERSTANDING_CHARS = 300

export function buildGuidedColdReadPrompt(args: {
  specPath: string | null
  nativePath: string | null
  excerpt: string
}): string {
  const safeExcerpt = args.excerpt.trim().slice(0, MAX_COLD_READ_EXCERPT_CHARS)
  const pointers: string[] = []
  if (args.specPath) pointers.push(`- 需求摘要文件：\`${args.specPath}\``)
  if (args.nativePath) pointers.push(`- 原始计划文件：\`${args.nativePath}\``)

  const sections: string[] = [
    '[WORKBENCH /dev 流程 A · 实施端只读冷读]',
    '你的身份：研发实施。当前在全新干净的上下文中处于**严格只读 Plan 模式**（禁止修改任何文件或执行写操作命令）。',
    '',
    '任务要求：',
    '1. 冷读下方需求与原始计划文件，结合仓库实际代码核对可行性、遗漏边界、潜在风险与更优落地方案。',
    '2. 仅冷读一次，把你的理解与反馈整理交给主控统一优化并冻结（不要直接修改代码，也不要自行改写计划文件）。',
    '3. 回复末尾**必须输出且只输出一个** `cold-read` JSON 代码块（问题和建议可为空数组，但代码块不可省略）：',
    '```cold-read',
    '{',
    '  "understanding": "≤300 字：对目标与实施路径的理解",',
    '  "questions": [{ "id": "Q1", "text": "...", "ref": "计划条目或文件" }],',
    '  "risks": ["..."],',
    '  "suggestions": [{ "id": "S1", "text": "对计划的具体修改建议", "ref": "..." }],',
    '  "readyAsIs": true',
    '}',
    '```'
  ]

  if (pointers.length > 0) {
    sections.push('', '## 文件指针（请只读查阅）', ...pointers)
  }
  if (safeExcerpt) {
    sections.push('', '## 关键摘录（≤1500 字）', safeExcerpt)
  }

  return sections.join('\n')
}

function parseSingleColdReadJson(rawJson: string): GuidedColdReadReport | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const rec = parsed as Record<string, unknown>

  const understanding =
    typeof rec.understanding === 'string'
      ? rec.understanding.trim().slice(0, MAX_COLD_READ_UNDERSTANDING_CHARS)
      : ''

  const rawQuestions = Array.isArray(rec.questions) ? rec.questions : []
  const questions: GuidedColdReadReport['questions'] = []
  for (const item of rawQuestions) {
    if (questions.length >= MAX_COLD_READ_QUESTIONS) break
    if (!item || typeof item !== 'object') continue
    const q = item as Record<string, unknown>
    const qText = typeof q.text === 'string' ? q.text.trim() : ''
    if (!qText) continue
    const id =
      typeof q.id === 'string' && q.id.trim() ? q.id.trim() : `Q${questions.length + 1}`
    const ref = typeof q.ref === 'string' && q.ref.trim() ? q.ref.trim() : undefined
    questions.push({ id, text: qText, ...(ref ? { ref } : {}) })
  }

  const rawRisks = Array.isArray(rec.risks) ? rec.risks : []
  const risks: string[] = []
  for (const item of rawRisks) {
    if (risks.length >= MAX_COLD_READ_RISKS) break
    if (typeof item === 'string' && item.trim()) {
      risks.push(item.trim())
    }
  }

  const rawSuggestions = Array.isArray(rec.suggestions) ? rec.suggestions : []
  const suggestions: GuidedColdReadReport['suggestions'] = []
  for (const item of rawSuggestions) {
    if (suggestions.length >= MAX_COLD_READ_SUGGESTIONS) break
    if (!item || typeof item !== 'object') continue
    const s = item as Record<string, unknown>
    const sText = typeof s.text === 'string' ? s.text.trim() : ''
    if (!sText) continue
    const id =
      typeof s.id === 'string' && s.id.trim() ? s.id.trim() : `S${suggestions.length + 1}`
    const ref = typeof s.ref === 'string' && s.ref.trim() ? s.ref.trim() : undefined
    suggestions.push({ id, text: sText, ...(ref ? { ref } : {}) })
  }

  const readyAsIs =
    typeof rec.readyAsIs === 'boolean'
      ? rec.readyAsIs
      : questions.length === 0 && suggestions.length === 0

  if (
    !understanding &&
    questions.length === 0 &&
    risks.length === 0 &&
    suggestions.length === 0 &&
    typeof rec.readyAsIs !== 'boolean'
  ) {
    return null
  }

  return {
    understanding,
    questions,
    risks,
    suggestions,
    readyAsIs
  }
}

export function parseColdReadBlock(text: string): GuidedColdReadReport | null {
  const blocks = pickAllFencedBlocks(text, 'cold-read')
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const parsed = parseSingleColdReadJson(blocks[i]!)
    if (parsed) return parsed
  }
  return null
}

export const GUIDED_SMALL_CHANGE_LIMITS = {
  maxTopLevelTasks: 2,
  maxFiles: 5
} as const

export function buildGuidedLeadFreezePrompt(args: {
  flow: GuidedDevFlow
  specPath: string | null
  nativePath: string | null
  slug: string
  title: string
  coldReadReport?: GuidedColdReadReport | null
  testPolicyRequest?: GuidedTestPolicyRequest
  handoffContext?: string
  userDecision?: { optionId: string; label?: string; note?: string } | null
  forceFreeze?: boolean
}): string {
  const pointers: string[] = []
  if (args.specPath) pointers.push(`- 需求文件：\`${args.specPath}\``)
  if (args.nativePath) pointers.push(`- 原始计划文件：\`${args.nativePath}\``)

  const testPolicyLines: string[] = []
  if (args.testPolicyRequest === 'tester' || args.testPolicyRequest === 'smoke_only') {
    testPolicyLines.push(
      `- 测试策略已由用户参数显式指定（\`${args.testPolicyRequest}\`），无需自行判断小改动，\`testPolicy\` 填 \`"${args.testPolicyRequest}"\` 即可。`
    )
  } else {
    testPolicyLines.push(
      '- 请判断本次改动是否属于小改动并给出 `testPolicy`（`"tester"` 安排测试角色验收，或 `"smoke_only"` 小改动仅冒烟由用户看板验收）及 ≤100 字的 `testPolicyReason`。'
    )
  }

  const sections: string[] = [
    args.forceFreeze
      ? '[WORKBENCH /dev · 主控按用户拍板输出冻结版计划（仅允许 freeze）]'
      : `[WORKBENCH /dev ${args.flow === 'from_plan' ? '流程 A' : '流程 B'} · 主控只读优化并冻结计划]`,
    '你的身份：主控架构师。当前严格处于**只读模式**（禁止直接修改任何业务代码或磁盘文件，所有计划文件由工作台统一落盘并导入看板）。',
    '',
    '任务要求：',
    args.forceFreeze
      ? '1. 用户已对上一轮待拍板问题作出选择，请你严格按用户选择整合出最终冻结版实施计划。本轮**必须**输出 `"verdict": "freeze"` 以及 `frozen-impl` 代码块。'
      : '1. 结合需求、原始计划与实施端反馈，自行回答能决定的疑问、吸纳合理建议、规避风险，输出一次性的优化冻结版计划。',
    args.forceFreeze
      ? '2. 确保 `frozen-impl` 严格采用标准 `- [ ] T1 [P1] <任务标题>` 格式（含 `修改：` 与子步骤 `- [ ] T1.1 ...`），至少包含 1 个顶层任务。'
      : '2. **只有**遇到产品取舍或无法自行拍板的歧义时，才输出 `"verdict": "needs_user"` 并给出 1–3 个带唯一推荐项（`recommended: true`）的选项；其余情况一律直接 `"verdict": "freeze"`。',
    ...testPolicyLines,
    '',
    '输出格式（严格遵守）：',
    '```lead-freeze',
    '{',
    `  "verdict": ${args.forceFreeze ? '"freeze"' : '"freeze" | "needs_user"'},`,
    '  "summary": "≤200 字总结",',
    '  "answers": [{ "id": "Q1", "text": "..." }],',
    '  "changes": ["相对原始计划的修改点"],',
    '  "testPolicy": "tester" | "smoke_only",',
    '  "testPolicyReason": "≤100 字：为什么是 / 不是小改动",',
    '  "options": [{ "id": "A", "label": "...", "description": "...", "recommended": true }]',
    '}',
    '```',
    '',
    '当 `verdict === "freeze"` 时，紧接着输出标准任务格式的 `frozen-impl` 代码块：',
    '```frozen-impl',
    '---',
    `title: ${args.title}`,
    `spec: ${args.slug}.md`,
    `accept: ${args.slug}-accept.md`,
    'impl_status: not_started',
    'revision: 1',
    '---',
    `# ${args.title} · 实施任务`,
    '- [ ] T1 [P1] <任务标题>',
    '  - 修改：`path/a.ts`',
    '  - 完成标志：...',
    '  - [ ] T1.1 <子步骤>',
    '```'
  ]

  if (pointers.length > 0) {
    sections.push('', '## 文件指针', ...pointers)
  }
  if (args.handoffContext?.trim()) {
    sections.push('', '## 主对话交接摘录', args.handoffContext.trim().slice(0, 4000))
  }
  if (args.coldReadReport) {
    sections.push('', '## 实施端冷读报告（流程 A 反馈）', JSON.stringify(args.coldReadReport, null, 2))
  }
  if (args.userDecision) {
    const choiceDesc = [
      `选项 ID：${args.userDecision.optionId}`,
      args.userDecision.label ? `选项内容：${args.userDecision.label}` : '',
      args.userDecision.note ? `用户补充意见：${args.userDecision.note}` : ''
    ]
      .filter(Boolean)
      .join('\n')
    sections.push('', '## 用户拍板选择', choiceDesc)
  }

  return sections.join('\n')
}

export interface ParsedLeadFreezeOutput {
  freeze: GuidedLeadFreeze
  frozenImplMd: string | null
}

function parseSingleLeadFreezeJson(rawJson: string): GuidedLeadFreeze | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const rec = parsed as Record<string, unknown>

  const verdict = rec.verdict === 'freeze' || rec.verdict === 'needs_user' ? rec.verdict : null
  if (!verdict) return null

  const summary = typeof rec.summary === 'string' ? rec.summary.trim().slice(0, 200) : ''

  const answers: GuidedLeadFreeze['answers'] = []
  if (Array.isArray(rec.answers)) {
    for (const item of rec.answers) {
      if (!item || typeof item !== 'object') continue
      const a = item as Record<string, unknown>
      const aText = typeof a.text === 'string' ? a.text.trim() : ''
      if (!aText) continue
      const id = typeof a.id === 'string' && a.id.trim() ? a.id.trim() : `Q${answers.length + 1}`
      answers.push({ id, text: aText })
    }
  }

  const changes: string[] = []
  if (Array.isArray(rec.changes)) {
    for (const item of rec.changes) {
      if (typeof item === 'string' && item.trim()) {
        changes.push(item.trim())
      }
    }
  }

  const testPolicy: GuidedTestPolicy | undefined =
    rec.testPolicy === 'tester' || rec.testPolicy === 'smoke_only' ? rec.testPolicy : undefined
  const testPolicyReason =
    typeof rec.testPolicyReason === 'string' && rec.testPolicyReason.trim()
      ? rec.testPolicyReason.trim().slice(0, 100)
      : undefined

  let options: GuidedLeadFreezeOption[] | undefined
  if (verdict === 'needs_user') {
    const rawOptions = Array.isArray(rec.options) ? rec.options : []
    const parsedOptions: GuidedLeadFreezeOption[] = []
    for (const item of rawOptions) {
      if (parsedOptions.length >= 3) break
      if (!item || typeof item !== 'object') continue
      const opt = item as Record<string, unknown>
      const label = typeof opt.label === 'string' ? opt.label.trim() : ''
      if (!label) continue
      const id =
        typeof opt.id === 'string' && opt.id.trim()
          ? opt.id.trim()
          : String.fromCharCode(65 + parsedOptions.length)
      const description =
        typeof opt.description === 'string' && opt.description.trim()
          ? opt.description.trim()
          : undefined
      parsedOptions.push({
        id,
        label,
        ...(description ? { description } : {}),
        recommended: opt.recommended === true
      })
    }
    if (parsedOptions.length === 0) return null
    let seenRec = false
    for (const opt of parsedOptions) {
      if (opt.recommended) {
        if (!seenRec) {
          seenRec = true
        } else {
          opt.recommended = false
        }
      }
    }
    if (!seenRec) {
      parsedOptions[0]!.recommended = true
    }
    options = parsedOptions
  }

  return {
    verdict,
    summary,
    answers,
    changes,
    ...(testPolicy ? { testPolicy } : {}),
    ...(testPolicyReason ? { testPolicyReason } : {}),
    ...(options ? { options } : {})
  }
}

export function parseLeadFreezeOutput(text: string): ParsedLeadFreezeOutput | null {
  const freezeBlocks = pickAllFencedBlocks(text, 'lead-freeze')
  let freeze: GuidedLeadFreeze | null = null
  for (let i = freezeBlocks.length - 1; i >= 0; i -= 1) {
    freeze = parseSingleLeadFreezeJson(freezeBlocks[i]!)
    if (freeze) break
  }
  if (!freeze) return null

  const frozenImplMd = pickLastFencedBlock(text, 'frozen-impl')
  return { freeze, frozenImplMd }
}

export interface GuidedTestPolicyResolution {
  policy: GuidedTestPolicy
  reason: string
  vetoed?: boolean
}

/**
 * Resolves the final guided test policy at freeze time per Contract §6.5 & D23:
 * 1. Explicit user flag (`--test` / `--no-test`) always wins.
 * 2. Project setting `guidedSmallChangeSkipTester === false` forces `tester`.
 * 3. Lead suggestion `'smoke_only'` is accepted ONLY if ALL hard limits pass:
 *    - top-level tasks <= 2
 *    - unique files in modifyFiles/createFiles <= 5
 *    - no `[P0]` task
 *    - requirement WorkItem is not `kind === 'bug' && priority === 'p0'`
 * 4. Otherwise defaults to `tester`.
 */
export function resolveGuidedTestPolicy(args: {
  request?: GuidedTestPolicyRequest | null
  settings?: Pick<TeamProjectSettings, 'guidedSmallChangeSkipTester'> | null
  leadSuggestion?: GuidedTestPolicy | null
  leadReason?: string | null
  frozenTasks: readonly ParsedPlanTask[]
  workItem?: { kind?: string; priority?: string } | null
}): GuidedTestPolicyResolution {
  if (args.request === 'tester') {
    return { policy: 'tester', reason: '用户参数 --test 指定安排测试角色验收' }
  }
  if (args.request === 'smoke_only') {
    return { policy: 'smoke_only', reason: '用户参数 --no-test 指定小改动仅冒烟' }
  }

  if (args.settings?.guidedSmallChangeSkipTester === false) {
    return {
      policy: 'tester',
      reason: '项目设置已关闭小改动跳过测试角色，安排测试角色验收',
      ...(args.leadSuggestion === 'smoke_only' ? { vetoed: true } : {})
    }
  }

  if (args.leadSuggestion === 'smoke_only') {
    const vetoReasons: string[] = []
    if (args.frozenTasks.length > GUIDED_SMALL_CHANGE_LIMITS.maxTopLevelTasks) {
      vetoReasons.push(
        `顶层任务数 ${args.frozenTasks.length} > ${GUIDED_SMALL_CHANGE_LIMITS.maxTopLevelTasks}`
      )
    }

    const uniqueFiles = new Set<string>()
    let hasP0Task = false
    for (const task of args.frozenTasks) {
      if (task.priority === 'p0') hasP0Task = true
      for (const f of task.modifyFiles ?? []) {
        if (f.trim()) uniqueFiles.add(f.trim())
      }
      for (const f of task.createFiles ?? []) {
        if (f.trim()) uniqueFiles.add(f.trim())
      }
    }
    if (uniqueFiles.size > GUIDED_SMALL_CHANGE_LIMITS.maxFiles) {
      vetoReasons.push(`涉及文件数 ${uniqueFiles.size} > ${GUIDED_SMALL_CHANGE_LIMITS.maxFiles}`)
    }
    if (hasP0Task) {
      vetoReasons.push('包含 [P0] 任务')
    }
    if (args.workItem?.kind === 'bug' && args.workItem?.priority === 'p0') {
      vetoReasons.push('线上严重缺陷（bug + p0）一律安排测试')
    }

    if (vetoReasons.length > 0) {
      return {
        policy: 'tester',
        reason: `主控建议仅冒烟但被硬性门槛否决（${vetoReasons.join('；')}），安排测试角色验收`,
        vetoed: true
      }
    }

    return {
      policy: 'smoke_only',
      reason: args.leadReason?.trim() || '主控判定为小改动且符合硬性门槛，仅冒烟后由看板验收'
    }
  }

  return {
    policy: 'tester',
    reason: args.leadReason?.trim() || '默认安排测试角色独立验收'
  }
}

export const GUIDED_COMPILE_ONLY_PREFIXES = [
  'tsc',
  'npx tsc',
  'pnpm typecheck',
  'pnpm run typecheck',
  'pnpm build',
  'pnpm run build',
  'pnpm lint',
  'pnpm run lint',
  'npm run typecheck',
  'npm run build',
  'npm run lint',
  'yarn typecheck',
  'yarn build',
  'yarn lint',
  'bun run typecheck',
  'bun run build',
  'bun run lint',
  'cargo check',
  'cargo clippy',
  'cargo build',
  'go build',
  'go vet',
  'mvn compile',
  'mvn test-compile',
  'gradle compile',
  'gradle build -x test',
  './gradlew build -x test',
  'oxlint',
  'eslint'
] as const

function isCompileOnlySegment(segment: string): boolean {
  const normalized = segment.trim().toLowerCase().replace(/\s+/g, ' ')
  if (!normalized) return false
  // Strip optional `--dir <pkg>` or `--filter <pkg>` flags after pnpm/npm/yarn
  const stripped = normalized.replace(
    /^(pnpm|npm|yarn|bun)\s+(?:(?:--dir|-C|--filter)\s+\S+\s+)+/,
    '$1 '
  )
  return GUIDED_COMPILE_ONLY_PREFIXES.some((prefix) => {
    const p = prefix.toLowerCase()
    return stripped === p || stripped.startsWith(`${p} `) || stripped.startsWith(`${p}:`)
  })
}

export function isGuidedCompileOnlyCommand(rawCommand: string): boolean {
  const cmd = rawCommand.trim()
  if (!cmd) return false
  const segments = cmd
    .split('&&')
    .map((s) => s.trim())
    .filter(Boolean)
  return segments.length > 0 && segments.every((seg) => isCompileOnlySegment(seg))
}

/**
 * Splits safe verify commands for guided runs (Contract D18, F22, T7.2):
 * - `compileCommands`: only compile/typecheck/build/lint commands (for the local gate after implementer finishes)
 * - `testCommands`: test-runner commands handed to the tester role context
 */
export function splitGuidedVerifyCommands(
  commands: readonly string[],
  isSafeFn: (cmd: string) => boolean
): { compileCommands: string[]; testCommands: string[] } {
  const compileCommands: string[] = []
  const testCommands: string[] = []
  for (const raw of commands) {
    const cmd = raw.trim()
    if (!cmd || !isSafeFn(cmd)) continue
    if (isGuidedCompileOnlyCommand(cmd)) {
      if (!compileCommands.includes(cmd)) compileCommands.push(cmd)
    } else {
      if (!testCommands.includes(cmd)) testCommands.push(cmd)
    }
  }
  return { compileCommands, testCommands }
}

export function buildGuidedTesterCasesPrompt(args: {
  title: string
  specPath?: string | null
  implPath?: string | null
  requirementsMd?: string
  planMarkdown: string
  userNote?: string
  acceptPath: string | null
  testCommands?: readonly string[]
}): string {
  const pointers: string[] = []
  if (args.specPath) pointers.push(`- 需求文件：\`${args.specPath}\``)
  if (args.implPath) pointers.push(`- 冻结版实施计划：\`${args.implPath}\``)

  const lines = [
    `[测试角色并行任务 · 编写验收测试用例]`,
    `当前任务：${args.title}`,
    '说明：实施端正在依据已冻结的实施计划进行代码开发，请你作为独立测试角色与实施端并行完成「验收测试用例」设计。',
    '',
    '约束（非常重要）：',
    '- 你当前处于**只读计划模式**，严禁修改任何业务源代码、测试代码或配置文件（只输出测试用例 Markdown 正文，由工作台统一落盘并导入规范包测试页签，避免与实施端并发改文件冲突）。',
    args.acceptPath
      ? `- 你的输出将在完成后自动落盘到 \`${args.acceptPath}\` 并同步到「项目管理 → 需求规范」的测试页签。`
      : '- 你的输出将在完成后自动同步到「项目管理 → 需求规范」的测试用例页签。',
    '- 请使用结构化 Markdown 输出完整测试用例，每条用例按如下格式：',
    '  `### AC-01 [模块][P0] <测试场景标题>`',
    '  - 冒烟关联：<是/否>',
    '  - 前置条件：...',
    '  - 操作步骤：...',
    '  - 预期结果：...',
    '  - 验证方式：<自动化命令 / 接口断言 / 人工界面核验>',
    '- 覆盖主流程、关键边界条件、权限/异常分支与回归检查项。'
  ]

  if (pointers.length > 0) {
    lines.push('', '文件指针：', ...pointers)
  }
  if (args.testCommands && args.testCommands.length > 0) {
    lines.push(
      '',
      `参考测试命令（实施端不跑测试，验收阶段可由测试角色执行）：\n${args.testCommands.map((c) => `- \`${c}\``).join('\n')}`
    )
  }
  if (args.userNote?.trim()) {
    lines.push('', `用户补充重点：\n${args.userNote.trim()}`)
  }
  if (args.requirementsMd?.trim()) {
    lines.push('', `需求整理：\n${args.requirementsMd.trim().slice(0, 3000)}`)
  }
  lines.push('', `已冻结实施计划：\n${args.planMarkdown.trim().slice(0, 6000)}`)

  return lines.join('\n')
}

export const buildGuidedCoordinatorTestCasesPrompt = buildGuidedTesterCasesPrompt

export const NATIVE_PROGRESS_MATCH_THRESHOLD = 0.6

export interface MatchableTopLevelTask {
  code?: string | null
  title: string
  checked?: boolean
  workItemId?: string
  sourceLine?: number | null
}

export interface TopLevelTaskMatchResult<T extends MatchableTopLevelTask = MatchableTopLevelTask> {
  task: T
  score: number
}

function normalizeTextForDice(raw: string): string {
  const stripped = stripMarkdownDecorators(raw)
    .replace(/^(?:T|WP|F|B)[-_]?\d+(?:\.\d+)?(?:\s*[:：.\-–—]\s*|\s+)/i, '')
    .replace(/\[P[0-3]\]/gi, '')
    .trim()
  return stripped.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

/**
 * Computes character bigram Dice coefficient on normalized Unicode text (supports Chinese, English, and mixed strings).
 */
export function computeBigramDice(a: string, b: string): number {
  const na = normalizeTextForDice(a)
  const nb = normalizeTextForDice(b)
  if (!na || !nb) return 0
  if (na === nb) return 1
  if (na.length < 2 || nb.length < 2) return 0

  const counts = new Map<string, number>()
  const totalA = na.length - 1
  const totalB = nb.length - 1
  for (let i = 0; i < totalA; i += 1) {
    const bg = na.slice(i, i + 2)
    counts.set(bg, (counts.get(bg) ?? 0) + 1)
  }
  let intersection = 0
  for (let i = 0; i < totalB; i += 1) {
    const bg = nb.slice(i, i + 2)
    const remaining = counts.get(bg) ?? 0
    if (remaining > 0) {
      intersection += 1
      counts.set(bg, remaining - 1)
    }
  }
  return (2 * intersection) / (totalA + totalB)
}

/**
 * T9.1 (Contract §8.3, AC-21): Matches a completed native CLI plan entry against unchecked
 * top-level tasks using normalized bigram Dice similarity (threshold default 0.6).
 */
export function matchEntryToTopLevelTask<T extends MatchableTopLevelTask>(
  entryText: string,
  tasks: readonly T[],
  threshold = NATIVE_PROGRESS_MATCH_THRESHOLD
): TopLevelTaskMatchResult<T> | null {
  if (!entryText.trim() || tasks.length === 0) return null
  let best: TopLevelTaskMatchResult<T> | null = null
  for (const task of tasks) {
    if (task.checked === true) continue
    const score = computeBigramDice(entryText, task.title)
    if (score >= threshold && (!best || score > best.score)) {
      best = { task, score }
    }
  }
  return best
}

/**
 * T9.3 (Contract R6, AC-21): Compares top-level task codes & titles between the frozen baseline
 * plan Markdown and the current `-impl.md` content, returning human-readable warnings when
 * anything other than checkbox states changed.
 */
export function detectFrozenPlanTampering(
  frozenMd: string | null | undefined,
  currentMd: string | null | undefined
): string[] {
  if (!frozenMd?.trim() || !currentMd?.trim()) return []
  const baseline = parsePlanMarkdown(frozenMd).tasks
  const current = parsePlanMarkdown(currentMd).tasks
  if (baseline.length === 0) return []

  const warnings: string[] = []
  const cleanTitle = (t: string): string => stripMarkdownDecorators(t).replace(/\s+/g, ' ').trim()

  const currentByCode = new Map<string, ParsedPlanTask>()
  for (const t of current) {
    if (t.code?.trim()) {
      currentByCode.set(t.code.trim().toUpperCase(), t)
    }
  }

  for (let i = 0; i < baseline.length; i += 1) {
    const base = baseline[i]!
    const baseCode = base.code?.trim().toUpperCase() || null
    const baseTitle = cleanTitle(base.title)

    if (baseCode) {
      const matched = currentByCode.get(baseCode)
      if (!matched) {
        warnings.push(`顶层任务编码 ${baseCode}（「${baseTitle}」）被删除或改动`)
        continue
      }
      const curTitle = cleanTitle(matched.title)
      if (curTitle !== baseTitle) {
        warnings.push(`顶层任务 ${baseCode} 标题被修改（原「${baseTitle}」→ 现「${curTitle}」）`)
      }
    } else {
      const cur = current[i]
      if (!cur) {
        warnings.push(`顶层任务 #${i + 1}（「${baseTitle}」）被删除`)
        continue
      }
      const curTitle = cleanTitle(cur.title)
      if (curTitle !== baseTitle) {
        warnings.push(`顶层任务 #${i + 1} 标题被修改（原「${baseTitle}」→ 现「${curTitle}」）`)
      }
    }
  }

  if (current.length > baseline.length) {
    warnings.push(`顶层任务数量增加（冻结基线 ${baseline.length} 项 → 当前 ${current.length} 项）`)
  }

  return warnings
}
