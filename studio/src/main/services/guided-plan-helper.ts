import { createHash } from 'node:crypto'
import { access, mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { ThreadTranscript, WorkItemKind, WorkItemPriority } from '@aidevlib/agent-chat-engine'
import type { GuidedPlannerRole } from '../../shared/ipc-contract'
import { resolveInRepo } from './plan-importer'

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
        !token.startsWith('.coding/plans/')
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
      if (pathToken && !pathToken.startsWith('.coding/plans/')) {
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
  return {
    title,
    summary,
    kind: inferWorkItemKindFromPrompt(combinedText),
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
}): string {
  const reqBody = args.requirementsMd?.trim() || args.summary
  return [
    '---',
    'plan_format: 3',
    'handoff_status: ready',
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
    `- 验收清单：\`${args.slug}-accept.md\`（实施期间按需由主控并行编写）`,
    ''
  ].join('\n')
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
    const implPath = `.coding/plans/${candidate}-impl.md`
    const acceptPath = `.coding/plans/${candidate}-accept.md`
    const [hasSpec, hasImpl, hasAccept] = await Promise.all([
      pathExists(resolveInRepo(projectRoot, specPath)),
      pathExists(resolveInRepo(projectRoot, implPath)),
      pathExists(resolveInRepo(projectRoot, acceptPath))
    ])
    if (!hasSpec && !hasImpl && !hasAccept) {
      return { slug: candidate, specPath, implPath, acceptPath }
    }
  }

  const fallbackSlug = `${baseSlug}-${Date.now().toString(36)}`
  return {
    slug: fallbackSlug,
    specPath: `.coding/plans/${fallbackSlug}.md`,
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
  maxChars = 8000
): string {
  if (turns.length === 0 || maxChars <= 0) return ''

  // Respect the most recent context-clear divider so stale pre-reset turns don't leak in
  let startIdx = 0
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i]?.role === 'system') {
      startIdx = i + 1
      break
    }
  }

  const chunks: string[] = []
  for (let i = startIdx; i < turns.length; i++) {
    const turn = turns[i]
    if (!turn) continue
    if (turn.role === 'user') {
      const text = (turn.userText ?? '').trim()
      if (!text || /^\/dev\b/i.test(text)) continue
      chunks.push(`### 用户\n${text}`)
    } else if (turn.role === 'assistant') {
      const assistantText = turn.items
        .filter((item) => item.kind === 'text' && item.text.trim().length > 0)
        .map((item) => item.text.trim())
        .join('\n\n')
        .trim()
      if (!assistantText) continue
      const compact =
        assistantText.length > 2400
          ? `${assistantText.slice(0, 2400).trimEnd()}\n…（已截断过长答复）`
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

export function buildGuidedDevPlanPrompt(args: {
  conversationDigest: string
  supplement?: string
  plannerRole: GuidedPlannerRole
}): string {
  const roleLabel = args.plannerRole === 'implementer' ? '研发实施' : '主控规划'
  const sections: string[] = [
    `[WORKBENCH /dev · 原生 Plan 实施规划]`,
    `你的身份：${roleLabel}。当前严格处于只读 Agent Plan 模式（严禁修改任何代码、测试或仓库文档，由工作台统一入库与落盘）。`,
    '',
    '任务要求：',
    '1. 仔细研读下方「主对话需求核对记录」与「补充约束」；若对话中存在多轮修改，请以**双方最后核对达成一致的结论**为准（不要纳入已被推翻的早期想法）。',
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
      '3. 提示：用户核实该计划通过后，将**直接在你当前会话中解除只读限制并由你动手编码实现**，因此请确保步骤与文件路径足够精准可直接落地。'
    )
  }

  if (args.conversationDigest.trim()) {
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

export function buildGuidedCoordinatorTestCasesPrompt(args: {
  title: string
  requirementsMd?: string
  planMarkdown: string
  userNote?: string
  acceptPath: string | null
}): string {
  const lines = [
    `[主控并行任务 · 编写验收测试用例]`,
    `当前任务：${args.title}`,
    '说明：实施端正在依据已确认的实施计划进行代码开发，请你与实施端并行完成「验收测试用例」设计。',
    '',
    '约束（非常重要）：',
    '- 你当前处于**只读计划模式**，严禁修改任何业务源代码、测试代码或配置文件（只生成测试用例文档内容，由工作台统一落盘并同步到项目管理，避免与实施端并发改文件冲突）。',
    args.acceptPath
      ? `- 你的输出将在完成后自动落盘到 \`${args.acceptPath}\` 并同步到「项目管理 → 需求规范」。`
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

  if (args.userNote?.trim()) {
    lines.push('', `用户补充重点：\n${args.userNote.trim()}`)
  }
  if (args.requirementsMd?.trim()) {
    lines.push('', `需求整理：\n${args.requirementsMd.trim().slice(0, 3000)}`)
  }
  lines.push('', `已确认实施计划：\n${args.planMarkdown.trim().slice(0, 6000)}`)

  return lines.join('\n')
}
