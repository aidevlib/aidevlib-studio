import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { writeTempPlanFile } from './temp-plan-manager'

const REDACTED_MARKER = '[REDACTED — 请改用环境变量/配置路径引用]'

/**
 * Redacts obvious literal secrets while keeping environment variable names & config file references intact.
 */
export function redactPotentialSecrets(text: string): string {
  return text
    .replace(/\b(sk-[a-zA-Z0-9_-]{16,})\b/g, REDACTED_MARKER)
    .replace(/\b(gh[pousr]_[a-zA-Z0-9]{20,})\b/g, REDACTED_MARKER)
    .replace(/\b(xox[baprs]-[a-zA-Z0-9-]{16,})\b/g, REDACTED_MARKER)
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]{20,}=*/gi, `$1${REDACTED_MARKER}`)
    .replace(
      /\b([A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|TOKEN|API_KEY|ACCESS_KEY))\s*[:=]\s*(?!\$|process\.env|REDACTED|\[REDACTED)([^\s"'`,;]{6,})/gi,
      (_full, key: string) => `${key}=${REDACTED_MARKER}`
    )
    .replace(
      /(口令|密码)\s*[:：]\s*(?!env|\$|~|\.|REDACTED|\[REDACTED)([^\s，。；、,;\n]{4,})/gi,
      (_full, label: string) => `${label}：${REDACTED_MARKER}`
    )
}

function uniqueLines(lines: readonly string[], limit = 12): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of lines) {
    const cleaned = raw.replace(/^[-*]\s*/, '').replace(/\s+/g, ' ').trim()
    if (!cleaned || seen.has(cleaned)) continue
    seen.add(cleaned)
    out.push(cleaned)
    if (out.length >= limit) break
  }
  return out
}

function classifyLines(source: string): {
  envLines: string[]
  secretRefs: string[]
  decisions: string[]
  constraints: string[]
} {
  const envLines: string[] = []
  const secretRefs: string[] = []
  const decisions: string[] = []
  const constraints: string[] = []

  const envRe =
    /(?:端口|port|localhost|127\.0\.0\.1|https?:\/\/|node\s*\d+|pnpm|npm|docker|staging|prod|测试环境|开发环境|数据库|sqlite|postgres|redis|\.env)/i
  const secretRe =
    /(?:口令|密码|密钥|凭证|token|api[_ -]?key|secret|password|bearer|ssh|证书|keychain|sk-|ghp_|xoxb-)/i
  const decisionRe =
    /(?:已拍板|确认|决定|采用|统一|默认|改为|改为使用|就按|按方案|选用|保留|取消)/i
  const constraintRe =
    /(?:不要|严禁|禁止|不能|必须|不得|仅限|约束|红线|兼容|不留别名|不修改|不删)/i

  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line.startsWith('```')) continue
    const redacted = redactPotentialSecrets(line)
    if (secretRe.test(line)) {
      secretRefs.push(redacted)
      continue
    }
    if (constraintRe.test(line)) {
      constraints.push(redacted)
    }
    if (decisionRe.test(line)) {
      decisions.push(redacted)
    }
    if (envRe.test(line)) {
      envLines.push(redacted)
    }
  }

  return {
    envLines: uniqueLines(envLines),
    secretRefs: uniqueLines(secretRefs),
    decisions: uniqueLines(decisions),
    constraints: uniqueLines(constraints)
  }
}

const EMPTY_HANDOFF_ITEM_RE = /^(?:无|暂无|没有|none|n\/a)[。.!！\s]*$/i

export interface ExtractedHandoffContext {
  envLines: string[]
  secretRefs: string[]
  decisions: string[]
  constraints: string[]
}

/**
 * Extracts structured handoff context items from the `## 交接上下文` section of a plan Markdown.
 * Reads list items under the 4 standard H3 subsections, ignores `无`, and redacts secrets.
 */
export function extractHandoffContext(planMd: string): ExtractedHandoffContext {
  const result: ExtractedHandoffContext = {
    envLines: [],
    secretRefs: [],
    decisions: [],
    constraints: []
  }
  if (!planMd || !planMd.trim()) return result

  const lines = planMd.replace(/\r\n/g, '\n').split('\n')
  let inFence = false
  let inHandoffSection = false
  let activeBucket: keyof ExtractedHandoffContext | null = null

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (/^(?:```|~~~)/.test(trimmed)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue

    const h2 = /^#{1,2}\s+(.+)$/.exec(trimmed)
    if (h2?.[1]) {
      const heading = h2[1].trim()
      if (/^交接上下文(?:\s|$|[（(：:])/.test(heading)) {
        inHandoffSection = true
        activeBucket = null
      } else if (inHandoffSection) {
        break
      }
      continue
    }

    if (!inHandoffSection) continue

    const h3 = /^###\s+(.+)$/.exec(trimmed)
    if (h3?.[1]) {
      const sub = h3[1].trim()
      if (/环境与配置|环境|配置/.test(sub)) {
        activeBucket = 'envLines'
      } else if (/凭证引用|口令|凭证/.test(sub)) {
        activeBucket = 'secretRefs'
      } else if (/已拍板决策|决策/.test(sub)) {
        activeBucket = 'decisions'
      } else if (/硬性约束|约束|边界/.test(sub)) {
        activeBucket = 'constraints'
      } else {
        activeBucket = null
      }
      continue
    }

    if (!activeBucket || !trimmed) continue
    const listMatch = /^(?:[-*+]\s+|\d+[.)]\s+)(.+)$/.exec(trimmed)
    const rawItem = listMatch?.[1]?.trim()
    if (!rawItem || EMPTY_HANDOFF_ITEM_RE.test(rawItem)) continue
    result[activeBucket].push(redactPotentialSecrets(rawItem))
  }

  return {
    envLines: uniqueLines(result.envLines, 20),
    secretRefs: uniqueLines(result.secretRefs, 20),
    decisions: uniqueLines(result.decisions, 20),
    constraints: uniqueLines(result.constraints, 20)
  }
}

export function buildInitialTaskContextPack(args: {
  title: string
  conversationDigest: string
  supplement?: string
  existingPlanPath?: string | null
  extraDecisions?: readonly string[]
  planMarkdown?: string | null
}): string {
  const combined = [args.conversationDigest, args.supplement ?? ''].filter(Boolean).join('\n')
  const classified = classifyLines(combined)
  const handoff = args.planMarkdown ? extractHandoffContext(args.planMarkdown) : null

  const envLines = uniqueLines([...(handoff?.envLines ?? []), ...classified.envLines], 20)
  const secretRefs = uniqueLines([...(handoff?.secretRefs ?? []), ...classified.secretRefs], 20)
  const allDecisions = uniqueLines(
    [
      ...(handoff?.decisions ?? []),
      ...classified.decisions,
      ...(args.extraDecisions ?? []).map((d) => redactPotentialSecrets(d))
    ],
    20
  )
  const constraints = uniqueLines([...(handoff?.constraints ?? []), ...classified.constraints], 20)

  const formatSection = (items: readonly string[], emptyHint: string): string =>
    items.length > 0 ? items.map((item) => `- ${item}`).join('\n') : `- ${emptyHint}`

  return [
    `# 任务上下文包：${args.title}`,
    '',
    args.existingPlanPath ? `> 关联实施计划：\`${args.existingPlanPath}\`` : '> 关联实施计划：待写入临时计划文件',
    '> 所有角色启动前必读本文件；如发现新环境信息或关键约束，请在回复末尾单独一行输出 `[context-note] <信息>`，编排器将自动追加至末尾。',
    '',
    '## 环境与配置',
    formatSection(envLines, '暂未检测到显式环境/端口说明（按仓库默认规范执行）'),
    '',
    '## 口令与凭证引用（仅引用，禁明文）',
    formatSection(secretRefs, '无额外凭证引用（如涉及密钥，仅记录环境变量名或配置文件路径）'),
    '',
    '## 已拍板决策',
    formatSection(allDecisions, '以当前实施计划为准'),
    '',
    '## 硬性约束与边界',
    formatSection(constraints, '遵循仓库 AGENTS.md 与实施计划范围'),
    '',
    '## 运行中追加记录',
    '- （初始化完成，后续新增决策/环境事实/用户答复将持续追加在此）',
    ''
  ].join('\n')
}

export async function appendContextPackEntry(
  projectRoot: string,
  contextPath: string,
  entry: {
    source: string
    bullets: readonly string[]
    timestamp?: number
  }
): Promise<boolean> {
  const cleaned = uniqueLines(
    entry.bullets.map((b) => redactPotentialSecrets(b)),
    20
  )
  if (cleaned.length === 0) return false
  try {
    const absPath = resolve(projectRoot, contextPath)
    const current = await readFile(absPath, 'utf8')
    const ts = new Date(entry.timestamp ?? Date.now()).toISOString().slice(11, 19)
    const addition = cleaned.map((b) => `- [${ts} · ${entry.source}] ${b}`).join('\n')
    const marker = '## 运行中追加记录'
    const nextContent = current.includes(marker)
      ? `${current.trimEnd()}\n${addition}\n`
      : `${current.trimEnd()}\n\n${marker}\n${addition}\n`
    await writeTempPlanFile(projectRoot, contextPath, nextContent)
    return true
  } catch {
    return false
  }
}

export function extractRuntimeContextNotes(text: string): string[] {
  const notes: string[] = []
  for (const rawLine of text.split(/\r?\n/)) {
    const match = /^\s*(?:[-*]\s*)?\[context-note\]\s*[:：]?\s*(.+)$/i.exec(rawLine)
    if (match?.[1]?.trim()) {
      notes.push(redactPotentialSecrets(match[1].trim()))
    }
  }
  return uniqueLines(notes, 10)
}

export function buildContextPackHandoffInstruction(contextPath: string): string {
  return [
    `**必读任务上下文包**：\`${contextPath}\``,
    '1. 开始工作前必须先读取该上下文包（含环境配置、凭证引用、已拍板决策、约束与运行中追加记录）。',
    '2. 严禁把明文密钥写入文件或回复；如发现新的关键环境信息、配置或约束，请在回复末尾另起一行输出 `[context-note] <简短说明>`。'
  ].join('\n')
}
