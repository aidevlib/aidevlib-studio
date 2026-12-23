import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative, sep } from 'node:path'
import type { ProviderId, SlashCommandItem, SlashCommandSource } from '../types.js'

const MAX_FRONTMATTER_BYTES = 16 * 1024

const CLAUDE_BUILTIN_COMMANDS: readonly SlashCommandItem[] = [
  { name: 'compact', description: '压缩当前对话上下文以释放窗口空间', category: 'agent', source: 'cli-builtin' },
  { name: 'clear', description: '清空当前终端会话上下文', category: 'agent', source: 'cli-builtin' },
  { name: 'plan', description: '先制定详细实施方案再动手改代码', category: 'agent', source: 'cli-builtin' },
  { name: 'review', description: '审查当前仓库或分支的代码改动', category: 'agent', source: 'cli-builtin' },
  { name: 'init', description: '分析仓库并初始化 CLAUDE.md / AGENTS.md 规范', category: 'agent', source: 'cli-builtin' },
  { name: 'cost', description: '查看当前会话的 Token 与费用统计', category: 'agent', source: 'cli-builtin' },
  { name: 'memory', description: '查看或编辑当前工程记忆文件', category: 'agent', source: 'cli-builtin' }
]

const ANTIGRAVITY_BUILTIN_COMMANDS: readonly SlashCommandItem[] = [
  { name: 'plan', description: '先深度分析并制定完整实施计划，确认后再执行', category: 'agent', source: 'cli-builtin' },
  { name: 'goal', description: '持续推进直到目标完全达成', category: 'skill', source: 'cli-builtin' },
  { name: 'grill-me', description: '通过连续追问打磨计划与设计决策', category: 'skill', source: 'cli-builtin' },
  { name: 'boost', description: '启用深度思考、多视角分析与严格验证模式', category: 'skill', source: 'cli-builtin' },
  { name: 'compact', description: '压缩当前对话历史以释放上下文窗口', category: 'agent', source: 'cli-builtin' },
  { name: 'teamwork', description: '启动多 Agent 协作完成大型任务', category: 'skill', source: 'cli-builtin' },
  { name: 'learn', description: '沉淀本次排查经验为可复用技能或规则', category: 'skill', source: 'cli-builtin' },
  { name: 'browser', description: '调用内置浏览器 Agent 操作网页应用', category: 'skill', source: 'cli-builtin' },
  { name: 'schedule', description: '创建定时或周期性自动任务', category: 'skill', source: 'cli-builtin' }
]

const BLOCK_SCALAR_HEADER = /^[|>](?:([1-9])[+-]?|[+-]([1-9])?)?(?:\s+#.*)?$/
const DOUBLE_QUOTED_SCALAR = /^"((?:[^"\\]|\\[\s\S])*)"(?:\s+#[\s\S]*)?$/
const SINGLE_QUOTED_SCALAR = /^'((?:[^']|'')*)'(?:\s+#[\s\S]*)?$/
const DOUBLE_QUOTE_CLOSE = /^(?:[^"\\]|\\[\s\S])*"/
const SINGLE_QUOTE_CLOSE = /^(?:[^']|'')*'(?!')/
const NESTED_MAPPING_KEY = /^[A-Za-z0-9_-]+:(?:\s|$)/

const foldYamlLines = (text: string): string =>
  text.replace(/\n(\n*)/g, (_, blankLines: string) => blankLines || ' ')

function decodeDoubleQuotedScalar(inner: string): string {
  const unfolded = inner.replace(/\\\n/g, '')
  return foldYamlLines(unfolded).replace(/\\(["\\nt/r]|x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4})/g, (m, esc: string) => {
    if (esc === 'n') return '\n'
    if (esc === 't') return '\t'
    if (esc === 'r') return '\r'
    if (esc === '"' || esc === '\\' || esc === '/') return esc
    if (esc.startsWith('x') || esc.startsWith('u')) {
      return String.fromCodePoint(Number.parseInt(esc.slice(1), 16))
    }
    return m
  })
}

function stripYamlScalarQuotes(value: string): string {
  const trimmed = value.trim()
  const dq = DOUBLE_QUOTED_SCALAR.exec(trimmed)
  if (dq?.[1] !== undefined) return decodeDoubleQuotedScalar(dq[1])
  const sq = SINGLE_QUOTED_SCALAR.exec(trimmed)
  if (sq?.[1] !== undefined) return foldYamlLines(sq[1]).replace(/''/g, "'")
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return foldYamlLines(trimmed.slice(1, -1)).replace(/\\(["\\])/g, '$1')
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return foldYamlLines(trimmed.slice(1, -1)).replace(/''/g, "'")
  }
  return foldYamlLines(trimmed)
}

export function parseFrontmatter(raw: string): { name?: string; description?: string } {
  const snippet = raw.replace(/^\uFEFF/, '').slice(0, MAX_FRONTMATTER_BYTES)
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---/.exec(snippet)
  if (!fmMatch || !fmMatch[1]) {
    const firstLine = snippet
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0 && !l.startsWith('#'))
    return firstLine ? { description: firstLine.slice(0, 140) } : {}
  }

  const lines = fmMatch[1].replace(/\r\n/g, '\n').replace(/\r$/, '').split('\n')
  const fields: Record<string, string> = {}
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ''
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line)
    if (!match?.[1]) {
      index += 1
      continue
    }
    const key = match[1]
    let value = (match[2] ?? '').trim()

    if (value === '' || value.startsWith('#')) {
      index += 1
      while (index < lines.length && /^\s*(?:#.*)?$/.test(lines[index] ?? '')) {
        index += 1
      }
      if (
        index >= lines.length ||
        !/^\s/.test(lines[index] ?? '') ||
        NESTED_MAPPING_KEY.test((lines[index] ?? '').trim()) ||
        /^\s*-(?:\s|$)/.test(lines[index] ?? '')
      ) {
        fields[key] = ''
        continue
      }
      value = (lines[index] ?? '').trim()
    }

    const blockHeader = BLOCK_SCALAR_HEADER.exec(value)
    if (blockHeader) {
      const block: string[] = []
      let bodyIndent = Number(blockHeader[1] ?? blockHeader[2] ?? 0)
      index += 1
      while (index < lines.length) {
        const nextLine = lines[index] ?? ''
        const indent = nextLine.search(/\S/)
        if (indent !== -1) {
          bodyIndent ||= indent
          if (indent === 0 || (indent < bodyIndent && nextLine[indent] === '#')) {
            break
          }
        }
        block.push(nextLine)
        index += 1
      }
      fields[key] = block.join(' ').replace(/\s+/g, ' ').trim()
      continue
    }

    const quote = value[0] === '"' || value[0] === "'" ? value[0] : null
    const quoteClose = quote === '"' ? DOUBLE_QUOTE_CLOSE : SINGLE_QUOTE_CLOSE
    let quoteOpen = quote !== null && !quoteClose.test(value.slice(1))
    const folded: string[] = []
    let segment: string | null = value
    while (segment !== null) {
      const commentStart = quote === null ? segment.search(/\s#/) : -1
      folded.push(commentStart === -1 ? segment : segment.slice(0, commentStart))
      const blankStart = index + 1
      index = blankStart
      while ((quote === null || quoteOpen) && index < lines.length && (lines[index] ?? '').trim() === '') {
        index += 1
      }
      const next = lines[index] ?? ''
      segment = null
      if (commentStart === -1 && (quoteOpen ? /^\s/ : /^\s+[^\s#]/).test(next)) {
        segment = '\n'.repeat(index - blankStart) + next.trim()
        quoteOpen &&= !quoteClose.test(next.trim())
      }
    }
    fields[key] = stripYamlScalarQuotes(folded.join('\n'))
  }

  return {
    ...(fields.name ? { name: fields.name } : {}),
    ...(fields.description ? { description: fields.description } : {})
  }
}

function scanSkillFolder(
  rootDir: string,
  source: SlashCommandSource,
  out: Map<string, SlashCommandItem>
): void {
  if (!existsSync(rootDir)) return
  let entries
  try {
    entries = readdirSync(rootDir, { withFileTypes: true })
  } catch {
    return
  }

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const skillDir = join(rootDir, entry.name)
    try {
      if (!statSync(skillDir).isDirectory()) continue
    } catch {
      continue
    }
    const skillMdPath = join(skillDir, 'SKILL.md')
    if (!existsSync(skillMdPath)) continue

    try {
      const raw = readFileSync(skillMdPath, 'utf8')
      const meta = parseFrontmatter(raw)
      const cmdName = (meta.name || entry.name).trim()
      if (!cmdName || out.has(cmdName)) continue
      out.set(cmdName, {
        name: cmdName,
        description: meta.description || `调用技能 ${cmdName}`,
        category: 'skill',
        source
      })
    } catch {
      // Skip unreadable skill file
    }
  }
}

function scanMarkdownCommandsFolder(
  rootDir: string,
  source: SlashCommandSource,
  out: Map<string, SlashCommandItem>,
  depth = 0,
  baseRoot = rootDir
): void {
  if (depth > 6 || !existsSync(rootDir)) return
  let entries
  try {
    entries = readdirSync(rootDir, { withFileTypes: true })
  } catch {
    return
  }

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const full = join(rootDir, entry.name)
    if (entry.isDirectory()) {
      scanMarkdownCommandsFolder(full, source, out, depth + 1, baseRoot)
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      const rel = relative(baseRoot, full).slice(0, -3)
      const cmdName = rel.split(sep).join(':')
      if (!cmdName || out.has(cmdName)) continue
      try {
        const meta = parseFrontmatter(readFileSync(full, 'utf8'))
        out.set(cmdName, {
          name: cmdName,
          description: meta.description || `自定义命令 /${cmdName}`,
          category: 'agent',
          source
        })
      } catch {
        // Skip unreadable markdown
      }
    }
  }
}

/**
 * Discovers all available local skills & custom CLI slash commands for a given provider + project cwd.
 * Merges live ACP commands (highest priority for CLI commands) with project & user skill directories.
 */
export function discoverLocalSlashCommands(
  providerId: ProviderId,
  cwd?: string,
  liveAcpCommands: readonly SlashCommandItem[] = []
): SlashCommandItem[] {
  const home = homedir()
  const out = new Map<string, SlashCommandItem>()

  // 1. Project-level skills & commands (highest priority — specific to active workspace)
  if (cwd) {
    scanSkillFolder(join(cwd, '.agents', 'skills'), 'project-skill', out)
    scanSkillFolder(join(cwd, '.claude', 'skills'), 'project-skill', out)
    scanMarkdownCommandsFolder(join(cwd, '.claude', 'commands'), 'claude-command', out)
    scanMarkdownCommandsFolder(join(cwd, '.cursor', 'commands'), 'claude-command', out)
  }

  // 2. Live ACP advertised commands (authoritative list from running CLI such as `agy acp`)
  for (const cmd of liveAcpCommands) {
    if (!cmd.name || out.has(cmd.name)) continue
    out.set(cmd.name, cmd)
  }

  // 3. User-level skills & custom commands
  scanSkillFolder(join(home, '.agents', 'skills'), 'user-skill', out)
  scanSkillFolder(join(home, '.claude', 'skills'), 'user-skill', out)
  scanMarkdownCommandsFolder(join(home, '.claude', 'commands'), 'claude-command', out)

  if (providerId === 'antigravity') {
    for (const builtin of ANTIGRAVITY_BUILTIN_COMMANDS) {
      if (!out.has(builtin.name)) out.set(builtin.name, builtin)
    }
    scanSkillFolder(join(home, '.gemini', 'config', 'skills'), 'user-skill', out)
    scanSkillFolder(join(home, '.gemini', 'antigravity-cli', 'skills'), 'user-skill', out)
    scanSkillFolder(join(home, '.gemini', 'antigravity', 'builtin', 'skills'), 'builtin-skill', out)
  } else if (providerId === 'claude') {
    for (const builtin of CLAUDE_BUILTIN_COMMANDS) {
      if (!out.has(builtin.name)) out.set(builtin.name, builtin)
    }
  }

  return [...out.values()]
}
