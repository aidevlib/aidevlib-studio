import {
  Node,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  mergeAttributes,
  type NodeViewProps
} from '@tiptap/react'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { ClipboardCheck, Command, Layers, Sparkles, Terminal, Users, Wrench, X, Zap } from 'lucide-react'
import { FileTypeIcon, FolderIcon } from '@/components/file-tree'
import { cn } from '@/lib/cn'

export type SlashCommandCategory = 'workbench' | 'skill' | 'agent'

export type ComposerInlineNode =
  | { type: 'text'; text: string }
  | {
      type: 'slashCommandChip'
      attrs: { name: string; category: SlashCommandCategory }
    }
  | {
      type: 'commandFlagChip'
      attrs: { flag: string; command?: string }
    }
  | {
      type: 'fileMentionChip'
      attrs: { path: string; name: string; isDirectory: boolean }
    }

export interface ComposerTokenDoc {
  type: 'doc'
  content: Array<{
    type: 'paragraph'
    content?: ComposerInlineNode[]
  }>
}

const KNOWN_FILE_EXTENSIONS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'json',
  'jsonc',
  'md',
  'mdx',
  'css',
  'scss',
  'less',
  'html',
  'htm',
  'xml',
  'svg',
  'yaml',
  'yml',
  'toml',
  'ini',
  'env',
  'sql',
  'py',
  'go',
  'rs',
  'java',
  'kt',
  'swift',
  'c',
  'cc',
  'cpp',
  'h',
  'hpp',
  'rb',
  'php',
  'sh',
  'zsh',
  'bash',
  'vue',
  'svelte',
  'astro',
  'prisma',
  'graphql',
  'gql',
  'txt',
  'csv',
  'lock',
  'conf',
  'cfg',
  'pdf',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp'
])

const KNOWN_ROOT_FILENAMES = new Set([
  'dockerfile',
  'makefile',
  '.gitignore',
  '.env',
  '.env.local',
  '.env.example',
  '.npmrc',
  '.prettierrc',
  '.eslintrc'
])

export const BUILTIN_SLASH_CHIP_CATEGORIES: Readonly<Record<string, SlashCommandCategory>> = {
  // Workbench commands
  do: 'workbench',
  fix: 'workbench',
  dev: 'workbench',
  team: 'workbench',
  spec: 'workbench',
  log: 'workbench',
  clear: 'workbench',
  fork: 'workbench',
  new: 'workbench',
  model: 'workbench',
  files: 'workbench',
  git: 'workbench',
  term: 'workbench',
  proto: 'workbench',
  // CLI built-in agent commands
  plan: 'agent',
  compact: 'agent',
  init: 'agent',
  cost: 'agent',
  memory: 'agent',
  // Built-in / common skills
  goal: 'skill',
  'grill-me': 'skill',
  boost: 'skill',
  learn: 'skill',
  schedule: 'skill',
  browser: 'skill',
  teamwork: 'skill',
  review: 'skill',
  commit: 'skill'
}

export const WORKFLOW_COMMAND_ALLOWED_FLAGS: Readonly<Record<string, ReadonlySet<string>>> = {
  do: new Set(['--plan']),
  fix: new Set(['--plan']),
  dev: new Set([
    '--from-plan',
    '--from-req',
    '--by=lead',
    '--by=impl',
    '--auto',
    '--confirm',
    '--test',
    '--no-test'
  ]),
  team: new Set(['--auto', '--confirm', '--eco', '--balanced', '--max']),
  spec: new Set(['run', '--auto', '--confirm'])
}

export function isAllowedCommandFlag(command: string, token: string): boolean {
  const allowed = WORKFLOW_COMMAND_ALLOWED_FLAGS[command.trim().toLowerCase()]
  if (!allowed) return false
  return allowed.has(token.trim().toLowerCase())
}

export type ParsedWorkbenchCommand =
  | { command: 'do' | 'fix'; preflight: boolean; prompt: string }
  | {
      command: 'dev'
      flow?: 'from_plan' | 'from_req'
      plannerRole?: 'coordinator' | 'implementer'
      executionMode?: 'auto' | 'confirm'
      testPolicy?: 'tester' | 'smoke_only'
      supplement: string
    }
  | {
      command: 'team'
      executionMode?: 'auto' | 'confirm'
      costProfile?: 'eco' | 'balanced' | 'max'
      prompt: string
    }
  | {
      command: 'spec'
      subcommand: 'run'
      planQuery: string
      executionMode?: 'auto' | 'confirm'
    }
  | {
      command: 'spec'
      subcommand: 'draft'
      prompt: string
    }
  | {
      command: 'log'
      summary: string
    }

export function parseWorkbenchCommandInput(rawText: string): ParsedWorkbenchCommand | null {
  const trimmed = rawText.trim()
  const match = /^\/([a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/.exec(trimmed)
  if (!match?.[1]) return null

  const cmd = match[1].toLowerCase()
  let remaining = (match[2] ?? '').trim()

  if (cmd === 'do' || cmd === 'fix') {
    let preflight = false
    while (true) {
      const flagMatch = /^(--plan)(?=\s|$)\s*/i.exec(remaining)
      if (!flagMatch?.[1]) break
      preflight = true
      remaining = remaining.slice(flagMatch[0].length).trim()
    }
    return { command: cmd, preflight, prompt: remaining }
  }

  if (cmd === 'team') {
    let executionMode: 'auto' | 'confirm' | undefined
    let costProfile: 'eco' | 'balanced' | 'max' | undefined
    while (true) {
      const flagMatch = /^(--(?:auto|confirm|eco|balanced|max))(?=\s|$)\s*/i.exec(remaining)
      if (!flagMatch?.[1]) break
      const flag = flagMatch[1].toLowerCase()
      if (flag === '--auto' || flag === '--confirm') {
        executionMode = flag === '--auto' ? 'auto' : 'confirm'
      } else {
        costProfile = flag.slice(2) as 'eco' | 'balanced' | 'max'
      }
      remaining = remaining.slice(flagMatch[0].length).trim()
    }
    return { command: 'team', executionMode, costProfile, prompt: remaining }
  }

  if (cmd === 'spec') {
    const rawBody = remaining
    let hasRun = false
    let executionMode: 'auto' | 'confirm' | undefined
    while (true) {
      const flagMatch = /^(run|--auto|--confirm)(?=\s|$)\s*/i.exec(remaining)
      if (!flagMatch?.[1]) break
      const tok = flagMatch[1].toLowerCase()
      if (tok === 'run') {
        hasRun = true
      } else {
        executionMode = tok === '--auto' ? 'auto' : 'confirm'
      }
      remaining = remaining.slice(flagMatch[0].length).trim()
    }
    if (hasRun) {
      return {
        command: 'spec',
        subcommand: 'run',
        planQuery: remaining,
        executionMode
      }
    }
    return {
      command: 'spec',
      subcommand: 'draft',
      prompt: rawBody
    }
  }

  if (cmd === 'dev') {
    let flow: 'from_plan' | 'from_req' | undefined
    let plannerRole: 'coordinator' | 'implementer' | undefined
    let executionMode: 'auto' | 'confirm' | undefined
    let testPolicy: 'tester' | 'smoke_only' | undefined
    while (true) {
      const flagMatch =
        /^(--from-plan|--from-req|--by=(?:lead|impl)|--(?:auto|confirm)|--test|--no-test)(?=\s|$)\s*/i.exec(
          remaining
        )
      if (!flagMatch?.[1]) break
      const flag = flagMatch[1].toLowerCase()
      if (flag === '--from-plan') {
        flow = 'from_plan'
      } else if (flag === '--from-req') {
        flow = 'from_req'
      } else if (flag === '--by=lead') {
        plannerRole = 'coordinator'
      } else if (flag === '--by=impl') {
        plannerRole = 'implementer'
      } else if (flag === '--test') {
        testPolicy = 'tester'
      } else if (flag === '--no-test') {
        testPolicy = 'smoke_only'
      } else {
        executionMode = flag === '--auto' ? 'auto' : 'confirm'
      }
      remaining = remaining.slice(flagMatch[0].length).trim()
    }
    return {
      command: 'dev',
      ...(flow ? { flow } : {}),
      ...(plannerRole ? { plannerRole } : {}),
      ...(executionMode ? { executionMode } : {}),
      ...(testPolicy ? { testPolicy } : {}),
      supplement: remaining
    }
  }

  if (cmd === 'log') {
    return { command: 'log', summary: remaining }
  }

  return null
}

export function basenameOfPath(rawPath: string): string {
  const trimmed = rawPath.replace(/\/+$/, '')
  const parts = trimmed.split('/')
  return parts[parts.length - 1] || trimmed || rawPath
}

export function isLikelyFileMentionPath(candidate: string): boolean {
  const cleaned = candidate.trim()
  if (!cleaned || cleaned.length > 260) return false
  if (/^https?:\/\//i.test(cleaned)) return false
  if (cleaned.includes('/')) {
    return /^[a-zA-Z0-9._~@+-][a-zA-Z0-9._~@/+-]*$/.test(cleaned)
  }
  const lower = cleaned.toLowerCase()
  if (KNOWN_ROOT_FILENAMES.has(lower)) return true
  const dotIdx = lower.lastIndexOf('.')
  if (dotIdx > 0 && dotIdx < lower.length - 1) {
    const ext = lower.slice(dotIdx + 1)
    return KNOWN_FILE_EXTENSIONS.has(ext)
  }
  return false
}

export function resolveSlashCommandCategory(
  name: string,
  knownCategories?: ReadonlyMap<string, SlashCommandCategory>
): SlashCommandCategory | null {
  const normalized = name.trim().toLowerCase()
  if (!normalized) return null
  const fromKnown = knownCategories?.get(normalized)
  if (fromKnown) return fromKnown
  return BUILTIN_SLASH_CHIP_CATEGORIES[normalized] ?? null
}

const INLINE_SLASH_PREV_BOUNDARY_RE = /[\s(（[【「『《"'`,，。；;：！!？?、]/
const INLINE_SLASH_NEXT_FORBIDDEN_RE = /[a-zA-Z0-9._:/\\-]/
const CHIP_TRAILING_NO_SPACE_RE = /^[\s,，。；：！？、.!?;:)\]}>）】》"'`\n]/

export function hasComposerTokens(doc: ComposerTokenDoc): boolean {
  return doc.content.some((para) =>
    (para.content ?? []).some((node) => node.type !== 'text')
  )
}

/**
 * Converts persisted/seeded plain text (e.g. `/team 修复 @src/App.tsx 白屏` or inline
 * `可以利用当前 /team 启动实施端`) into rich TipTap JSON with inline atomic
 * `slashCommandChip`, `commandFlagChip`, and `fileMentionChip` nodes.
 *
 * - Leading line-0 `/command`: recognizes known commands/skills, optional
 *   `fallbackUnknownSlashCategory`, and consecutive workflow `commandFlagChip`s.
 * - Inline `/command` or `/skill` anywhere in any line: ONLY promotes tokens
 *   that resolve in `knownCategories` or `BUILTIN_SLASH_CHIP_CATEGORIES` and
 *   have non-path boundaries, so paths/URLs like `aidevlib/bpmn-nova`,
 *   `/Users/demo/app.ts`, or `/api/v1` stay plain text.
 */
export function parsePlainTextToComposerContent(
  text: string,
  knownCategories?: ReadonlyMap<string, SlashCommandCategory>,
  options?: { fallbackUnknownSlashCategory?: SlashCommandCategory }
): ComposerTokenDoc {
  if (!text) {
    return { type: 'doc', content: [{ type: 'paragraph' }] }
  }

  const lines = text.split('\n')
  const paragraphs = lines.map((line, lineIdx) => {
    if (!line) {
      return { type: 'paragraph' as const }
    }

    const nodes: ComposerInlineNode[] = []
    let cursor = 0

    // Parse leading /command token and consecutive workflow flags on line 0
    if (lineIdx === 0) {
      const cmdMatch = /^\/([a-zA-Z0-9:_-]+)/.exec(line)
      if (cmdMatch?.[1]) {
        const afterChar = line[cmdMatch[0].length]
        const validBoundary =
          afterChar === undefined || !INLINE_SLASH_NEXT_FORBIDDEN_RE.test(afterChar)
        if (validBoundary) {
          const cmdName = cmdMatch[1]
          const resolved = resolveSlashCommandCategory(cmdName, knownCategories)
          const category =
            resolved ??
            (options?.fallbackUnknownSlashCategory &&
            /^[a-zA-Z][a-zA-Z0-9:_-]{0,39}$/.test(cmdName)
              ? options.fallbackUnknownSlashCategory
              : null)
          if (category) {
            nodes.push({
              type: 'slashCommandChip',
              attrs: { name: cmdName, category }
            })
            cursor = cmdMatch[0].length

            const spaceMatch = /^(\s+)/.exec(line.slice(cursor))
            if (spaceMatch?.[1]) {
              nodes.push({ type: 'text', text: spaceMatch[1] })
              cursor += spaceMatch[1].length

              const cmdLower = cmdName.toLowerCase()
              if (cmdLower in WORKFLOW_COMMAND_ALLOWED_FLAGS) {
                while (cursor < line.length) {
                  const flagMatch = /^([^\s]+)(\s*)/.exec(line.slice(cursor))
                  if (!flagMatch?.[1] || !isAllowedCommandFlag(cmdLower, flagMatch[1])) {
                    break
                  }
                  nodes.push({
                    type: 'commandFlagChip',
                    attrs: { flag: flagMatch[1].toLowerCase(), command: cmdLower }
                  })
                  if (flagMatch[2]) {
                    nodes.push({ type: 'text', text: flagMatch[2] })
                  }
                  cursor += flagMatch[0].length
                  if (!flagMatch[2]) break
                }
              }
            }
          }
        }
      }
    }

    // Jointly scan inline @file mentions and known /command or /skill tokens left-to-right
    // so paths inside `@dir/team.ts` are consumed atomically and never split by `/` matching.
    const rest = line.slice(cursor)
    const inlineTokenRegex =
      /@([^\s@,，。；：！？()（）[\]{}<>"'`]+)|\/([a-zA-Z0-9:_-]+)/g
    let lastIdx = 0
    let match: RegExpExecArray | null

    while ((match = inlineTokenRegex.exec(rest)) !== null) {
      const tokenStart = match.index
      const absStart = cursor + tokenStart

      if (match[1] !== undefined) {
        // @file mention branch
        const prevChar = absStart > 0 ? line[absStart - 1] : undefined
        if (prevChar !== undefined && !/\s/.test(prevChar)) {
          continue
        }
        const rawToken = match[1]
        const trimmedPath = rawToken.replace(/[.;:!?]+$/, '')
        const trailingPunct = rawToken.slice(trimmedPath.length)

        if (!isLikelyFileMentionPath(trimmedPath)) {
          continue
        }

        if (tokenStart > lastIdx) {
          nodes.push({ type: 'text', text: rest.slice(lastIdx, tokenStart) })
        }

        const isDirectory = trimmedPath.endsWith('/')
        nodes.push({
          type: 'fileMentionChip',
          attrs: {
            path: trimmedPath,
            name: basenameOfPath(trimmedPath),
            isDirectory
          }
        })

        if (trailingPunct) {
          nodes.push({ type: 'text', text: trailingPunct })
        }
        lastIdx = tokenStart + match[0].length
        continue
      }

      if (match[2] !== undefined) {
        // Inline /command or /skill branch (known commands/skills only)
        const prevChar = absStart > 0 ? line[absStart - 1] : undefined
        if (prevChar !== undefined && !INLINE_SLASH_PREV_BOUNDARY_RE.test(prevChar)) {
          continue
        }

        const afterPos = tokenStart + match[0].length
        const nextChar = line[cursor + afterPos]
        if (nextChar !== undefined && INLINE_SLASH_NEXT_FORBIDDEN_RE.test(nextChar)) {
          continue
        }

        const cmdName = match[2]
        const category = resolveSlashCommandCategory(cmdName, knownCategories)
        if (!category) {
          continue
        }

        if (tokenStart > lastIdx) {
          nodes.push({ type: 'text', text: rest.slice(lastIdx, tokenStart) })
        }

        nodes.push({
          type: 'slashCommandChip',
          attrs: { name: cmdName, category }
        })
        lastIdx = afterPos
      }
    }

    if (lastIdx < rest.length) {
      nodes.push({ type: 'text', text: rest.slice(lastIdx) })
    }

    // Merge consecutive text nodes cleanly
    const merged: ComposerInlineNode[] = []
    for (const node of nodes) {
      const prev = merged[merged.length - 1]
      if (node.type === 'text' && prev?.type === 'text') {
        prev.text += node.text
      } else {
        merged.push(node)
      }
    }

    return merged.length > 0
      ? { type: 'paragraph' as const, content: merged }
      : { type: 'paragraph' as const }
  })

  return { type: 'doc', content: paragraphs }
}

/**
 * Extracts all currently present inline `fileMentionChip` nodes from a ProseMirror document
 * so `handleSubmit` attaches exactly the active file references (zero stale orphans).
 */
export function extractFileMentionsFromDoc(
  doc: ProseMirrorNode
): Array<{ path: string; name: string }> {
  const seen = new Set<string>()
  const result: Array<{ path: string; name: string }> = []
  doc.descendants((node) => {
    if (node.type.name === 'fileMentionChip') {
      const path = String(node.attrs.path ?? '').trim()
      if (path && !seen.has(path)) {
        seen.add(path)
        result.push({
          path,
          name: String(node.attrs.name ?? '') || basenameOfPath(path)
        })
      }
    }
  })
  return result
}

/**
 * Serializes a ProseMirror composer document back to plain text, inserting a separating space
 * whenever an inline chip is directly adjacent to text or another chip without whitespace.
 */
export function serializeComposerDocToText(doc: ProseMirrorNode): string {
  const lines: string[] = []
  doc.forEach((block) => {
    let line = ''
    let prevKind: 'none' | 'text' | 'slash_or_flag' | 'file' = 'none'

    block.forEach((child) => {
      let token = ''
      let kind: 'text' | 'slash_or_flag' | 'file' = 'text'

      if (child.type.name === 'slashCommandChip') {
        token = `/${String(child.attrs.name ?? '')}`
        kind = 'slash_or_flag'
      } else if (child.type.name === 'commandFlagChip') {
        token = String(child.attrs.flag ?? '')
        kind = 'slash_or_flag'
      } else if (child.type.name === 'fileMentionChip') {
        token = `@${String(child.attrs.path ?? '')}`
        kind = 'file'
      } else if (child.type.name === 'hardBreak') {
        token = '\n'
        kind = 'text'
      } else if (child.isText) {
        token = child.text ?? ''
        kind = 'text'
      } else {
        token = child.textContent ?? ''
        kind = 'text'
      }

      if (!token) return

      if (prevKind === 'slash_or_flag') {
        if (kind !== 'text' || !CHIP_TRAILING_NO_SPACE_RE.test(token)) {
          line += ' '
        }
      } else if (prevKind === 'file') {
        if (kind !== 'text' || !CHIP_TRAILING_NO_SPACE_RE.test(token)) {
          line += ' '
        }
      }

      line += token
      prevKind = kind
    })

    lines.push(line)
  })
  return lines.join('\n')
}

export function getSlashCommandChipStyle(
  name: string,
  category: SlashCommandCategory,
  variant: 'composer' | 'bubble' = 'composer'
): string {
  const lowerName = name.toLowerCase()
  if (lowerName === 'do') {
    return variant === 'bubble'
      ? 'bg-emerald-500/15 text-emerald-700 dark:bg-emerald-500/22 dark:text-emerald-300'
      : 'bg-emerald-500/12 text-emerald-700 hover:bg-emerald-500/18 dark:bg-emerald-500/20 dark:text-emerald-300 dark:hover:bg-emerald-500/28'
  }
  if (lowerName === 'fix') {
    return variant === 'bubble'
      ? 'bg-rose-500/15 text-rose-700 dark:bg-rose-500/22 dark:text-rose-300'
      : 'bg-rose-500/12 text-rose-700 hover:bg-rose-500/18 dark:bg-rose-500/20 dark:text-rose-300 dark:hover:bg-rose-500/28'
  }
  if (lowerName === 'team') {
    return variant === 'bubble'
      ? 'bg-violet-500/15 text-violet-700 dark:bg-violet-500/22 dark:text-violet-300'
      : 'bg-violet-500/12 text-violet-700 hover:bg-violet-500/18 dark:bg-violet-500/20 dark:text-violet-300 dark:hover:bg-violet-500/28'
  }
  if (lowerName === 'spec') {
    return variant === 'bubble'
      ? 'bg-amber-500/15 text-amber-800 dark:bg-amber-500/22 dark:text-amber-300'
      : 'bg-amber-500/12 text-amber-800 hover:bg-amber-500/18 dark:bg-amber-500/20 dark:text-amber-300 dark:hover:bg-amber-500/28'
  }
  if (lowerName === 'dev' || category === 'skill') {
    return variant === 'bubble'
      ? 'bg-sky-500/15 text-sky-700 dark:bg-sky-500/22 dark:text-sky-300'
      : 'bg-sky-500/12 text-sky-700 hover:bg-sky-500/18 dark:bg-sky-500/20 dark:text-sky-300 dark:hover:bg-sky-500/28'
  }
  if (lowerName === 'log') {
    return variant === 'bubble'
      ? 'bg-teal-500/15 text-teal-700 dark:bg-teal-500/22 dark:text-teal-300'
      : 'bg-teal-500/12 text-teal-700 hover:bg-teal-500/18 dark:bg-teal-500/20 dark:text-teal-300 dark:hover:bg-teal-500/28'
  }
  return variant === 'bubble'
    ? 'bg-black/[0.07] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--border-whisper)] dark:bg-white/[0.12]'
    : 'bg-[var(--surface-pill)] text-[var(--text-primary)] hover:bg-[var(--surface-active)]'
}

export function getCommandFlagChipStyle(
  flag: string,
  variant: 'composer' | 'bubble' = 'composer'
): string {
  const lowerFlag = flag.toLowerCase()
  if (lowerFlag === '--plan') {
    return variant === 'bubble'
      ? 'bg-sky-500/15 text-sky-700 dark:bg-sky-500/22 dark:text-sky-300'
      : 'bg-sky-500/12 text-sky-700 hover:bg-sky-500/18 dark:bg-sky-500/20 dark:text-sky-300 dark:hover:bg-sky-500/28'
  }
  if (lowerFlag === '--auto') {
    return variant === 'bubble'
      ? 'bg-violet-500/15 text-violet-700 dark:bg-violet-500/22 dark:text-violet-300'
      : 'bg-violet-500/12 text-violet-700 hover:bg-violet-500/18 dark:bg-violet-500/20 dark:text-violet-300 dark:hover:bg-violet-500/28'
  }
  if (lowerFlag === '--eco') {
    return variant === 'bubble'
      ? 'bg-emerald-500/15 text-emerald-700 dark:bg-emerald-500/22 dark:text-emerald-300'
      : 'bg-emerald-500/12 text-emerald-700 hover:bg-emerald-500/18 dark:bg-emerald-500/20 dark:text-emerald-300 dark:hover:bg-emerald-500/28'
  }
  if (lowerFlag === 'run') {
    return variant === 'bubble'
      ? 'bg-amber-500/15 text-amber-800 dark:bg-amber-500/22 dark:text-amber-300'
      : 'bg-amber-500/12 text-amber-800 hover:bg-amber-500/18 dark:bg-amber-500/20 dark:text-amber-300 dark:hover:bg-amber-500/28'
  }
  return variant === 'bubble'
    ? 'bg-black/[0.07] text-[var(--text-secondary)] ring-1 ring-inset ring-[var(--border-whisper)] dark:bg-white/[0.12]'
    : 'bg-[var(--surface-pill)] text-[var(--text-secondary)] hover:bg-[var(--surface-active)]'
}

export function SlashCommandIcon({
  name,
  category,
  className = 'size-3.5'
}: {
  name: string
  category: SlashCommandCategory
  className?: string
}): React.JSX.Element {
  const lowerName = name.toLowerCase()
  if (lowerName === 'do') return <Zap className={className} strokeWidth={2.1} />
  if (lowerName === 'fix') return <Wrench className={className} strokeWidth={2} />
  if (lowerName === 'team') return <Users className={className} strokeWidth={2.1} />
  if (lowerName === 'spec') return <Layers className={className} strokeWidth={2} />
  if (lowerName === 'log') return <ClipboardCheck className={className} strokeWidth={2} />
  if (category === 'skill') return <Sparkles className={className} strokeWidth={2} />
  if (category === 'workbench') return <Command className={className} strokeWidth={2} />
  return <Terminal className={className} strokeWidth={2} />
}

// ---------------------------------------------------------------------------
// React NodeViews (Semantic Icon at rest -> Close X Icon on hover, zero width jump)
// ---------------------------------------------------------------------------

function SlashCommandChipView({
  node,
  getPos,
  deleteNode,
  editor,
  selected
}: NodeViewProps): React.JSX.Element {
  const name = String(node.attrs.name ?? '')
  const lowerName = name.toLowerCase()
  const category = (node.attrs.category as SlashCommandCategory | undefined) ?? 'agent'
  const isTeam = lowerName === 'team'

  const chipStyle = getSlashCommandChipStyle(name, category, 'composer')

  const tooltipTitle =
    lowerName === 'do'
      ? '/do 1 档轻量直做并同步看板（悬停点击 × 移除）'
      : lowerName === 'fix'
        ? '/fix 1 档缺陷快修并同步看板（悬停点击 × 移除）'
        : isTeam
          ? '/team 2 档跨 CLI 智能协同（悬停点击 × 移除）'
          : lowerName === 'spec'
            ? '/spec 3 档三件套规划与三角色闭环（悬停点击 × 移除）'
            : lowerName === 'dev'
              ? '/dev 承接主对话需求并触发角色原生 Plan 计划，核实后进入多角色实施与验收（悬停点击 × 移除）'
              : lowerName === 'log'
              ? '/log 补录当前改动至看板（悬停点击 × 移除）'
              : `/${name} 指令（悬停点击 × 移除）`

  const handleRemove = (e: React.MouseEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    const pos = typeof getPos === 'function' ? getPos() : undefined
    if (typeof pos === 'number') {
      const afterPos = pos + node.nodeSize
      const nextChar = editor.state.doc.textBetween(
        afterPos,
        Math.min(afterPos + 1, editor.state.doc.content.size)
      )
      const deleteTo = nextChar === ' ' ? afterPos + 1 : afterPos
      editor.chain().focus().deleteRange({ from: pos, to: deleteTo }).run()
      return
    }
    deleteNode()
    editor.commands.focus()
  }

  return (
    <NodeViewWrapper as="span" className="inline-flex align-baseline">
      <span
        contentEditable={false}
        data-composer-chip="slash"
        data-command={name}
        title={tooltipTitle}
        className={cn(
          'group/chip relative mx-[1px] inline-flex h-[22px] -translate-y-[0.5px] items-center gap-1 rounded-md px-1.5 align-middle font-mono text-[12.5px] font-medium leading-none select-none transition-colors duration-120',
          chipStyle,
          selected && 'ring-2 ring-[var(--focus-ring)]'
        )}
      >
        <span className="relative inline-flex size-3.5 shrink-0 items-center justify-center">
          <span className="inline-flex items-center justify-center transition-opacity duration-100 group-hover/chip:opacity-0">
            <SlashCommandIcon name={name} category={category} />
          </span>
          <button
            type="button"
            tabIndex={-1}
            aria-label={`移除 /${name}`}
            onMouseDown={(e) => {
              e.preventDefault()
              e.stopPropagation()
            }}
            onClick={handleRemove}
            className="absolute -inset-0.5 flex cursor-pointer items-center justify-center rounded-sm opacity-0 transition-opacity duration-100 group-hover/chip:opacity-100 hover:bg-black/10 dark:hover:bg-white/15"
          >
            <X className="size-3" strokeWidth={2.4} />
          </button>
        </span>
        <span>/{name}</span>
      </span>
    </NodeViewWrapper>
  )
}

function CommandFlagChipView({
  node,
  getPos,
  deleteNode,
  editor,
  selected
}: NodeViewProps): React.JSX.Element {
  const flag = String(node.attrs.flag ?? '')
  const flagStyle = getCommandFlagChipStyle(flag, 'composer')

  const handleRemove = (e: React.MouseEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    const pos = typeof getPos === 'function' ? getPos() : undefined
    if (typeof pos === 'number') {
      const afterPos = pos + node.nodeSize
      const nextChar = editor.state.doc.textBetween(
        afterPos,
        Math.min(afterPos + 1, editor.state.doc.content.size)
      )
      const deleteTo = nextChar === ' ' ? afterPos + 1 : afterPos
      editor.chain().focus().deleteRange({ from: pos, to: deleteTo }).run()
      return
    }
    deleteNode()
    editor.commands.focus()
  }

  return (
    <NodeViewWrapper as="span" className="inline-flex align-baseline">
      <span
        contentEditable={false}
        data-composer-chip="flag"
        data-flag={flag}
        title={`模式参数 ${flag}（悬停点击 × 移除）`}
        className={cn(
          'group/chip relative mx-[1px] inline-flex h-[20px] -translate-y-[0.5px] items-center gap-1 rounded-md px-1.5 align-middle font-mono text-[11.5px] font-medium leading-none select-none transition-colors duration-120',
          flagStyle,
          selected && 'ring-2 ring-[var(--focus-ring)]'
        )}
      >
        <span>{flag}</span>
        <button
          type="button"
          tabIndex={-1}
          aria-label={`移除参数 ${flag}`}
          onMouseDown={(e) => {
            e.preventDefault()
            e.stopPropagation()
          }}
          onClick={handleRemove}
          className="hidden size-3 cursor-pointer items-center justify-center rounded-sm group-hover/chip:inline-flex hover:bg-black/10 dark:hover:bg-white/15"
        >
          <X className="size-2.5" strokeWidth={2.4} />
        </button>
      </span>
    </NodeViewWrapper>
  )
}

function FileMentionChipView({
  node,
  getPos,
  deleteNode,
  editor,
  selected
}: NodeViewProps): React.JSX.Element {
  const path = String(node.attrs.path ?? '')
  const displayName = String(node.attrs.name ?? '') || basenameOfPath(path)
  const isDirectory = Boolean(node.attrs.isDirectory)

  const handleRemove = (e: React.MouseEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    const pos = typeof getPos === 'function' ? getPos() : undefined
    if (typeof pos === 'number') {
      const afterPos = pos + node.nodeSize
      const nextChar = editor.state.doc.textBetween(
        afterPos,
        Math.min(afterPos + 1, editor.state.doc.content.size)
      )
      const deleteTo = nextChar === ' ' ? afterPos + 1 : afterPos
      editor.chain().focus().deleteRange({ from: pos, to: deleteTo }).run()
      return
    }
    deleteNode()
    editor.commands.focus()
  }

  return (
    <NodeViewWrapper as="span" className="inline-flex align-baseline">
      <span
        contentEditable={false}
        data-composer-chip="file"
        data-file-path={path}
        title={`${path}（悬停点击 × 移除引用）`}
        className={cn(
          'group/chip relative mx-[1px] inline-flex h-[22px] max-w-[240px] -translate-y-[0.5px] items-center gap-1 rounded-md bg-[var(--surface-pill)] px-1.5 align-middle text-[12.5px] font-medium leading-none text-[var(--text-primary)] select-none transition-colors duration-120 hover:bg-[var(--surface-active)]',
          selected && 'ring-2 ring-[var(--focus-ring)]'
        )}
      >
        <span className="relative inline-flex size-3.5 shrink-0 items-center justify-center">
          <span className="inline-flex items-center justify-center transition-opacity duration-100 group-hover/chip:opacity-0">
            {isDirectory ? (
              <FolderIcon name={displayName} className="size-3.5" />
            ) : (
              <FileTypeIcon name={displayName} className="size-3.5" />
            )}
          </span>
          <button
            type="button"
            tabIndex={-1}
            aria-label={`移除文件引用 ${displayName}`}
            onMouseDown={(e) => {
              e.preventDefault()
              e.stopPropagation()
            }}
            onClick={handleRemove}
            className="absolute -inset-0.5 flex cursor-pointer items-center justify-center rounded-sm text-[var(--text-secondary)] opacity-0 transition-opacity duration-100 group-hover/chip:opacity-100 hover:bg-black/10 hover:text-[var(--text-primary)] dark:hover:bg-white/15"
          >
            <X className="size-3" strokeWidth={2.4} />
          </button>
        </span>
        <span className="truncate">{displayName}</span>
      </span>
    </NodeViewWrapper>
  )
}

// ---------------------------------------------------------------------------
// TipTap Atomic Inline Node Extensions
// ---------------------------------------------------------------------------

export const SlashCommandChip = Node.create({
  name: 'slashCommandChip',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      name: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-command') ?? '',
        renderHTML: (attrs) => ({ 'data-command': attrs.name })
      },
      category: {
        default: 'agent',
        parseHTML: (el) => el.getAttribute('data-category') ?? 'agent',
        renderHTML: (attrs) => ({ 'data-category': attrs.category })
      }
    }
  },

  parseHTML() {
    return [{ tag: 'span[data-composer-chip="slash"]' }]
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes({ 'data-composer-chip': 'slash' }, HTMLAttributes)]
  },

  renderText({ node }) {
    return `/${String(node.attrs.name ?? '')}`
  },

  addNodeView() {
    return ReactNodeViewRenderer(SlashCommandChipView)
  }
})

export const CommandFlagChip = Node.create({
  name: 'commandFlagChip',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      flag: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-flag') ?? '',
        renderHTML: (attrs) => ({ 'data-flag': attrs.flag })
      },
      command: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-command') ?? '',
        renderHTML: (attrs) => ({ 'data-command': attrs.command })
      }
    }
  },

  parseHTML() {
    return [{ tag: 'span[data-composer-chip="flag"]' }]
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes({ 'data-composer-chip': 'flag' }, HTMLAttributes)]
  },

  renderText({ node }) {
    return String(node.attrs.flag ?? '')
  },

  addNodeView() {
    return ReactNodeViewRenderer(CommandFlagChipView)
  }
})

export const FileMentionChip = Node.create({
  name: 'fileMentionChip',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      path: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-file-path') ?? '',
        renderHTML: (attrs) => ({ 'data-file-path': attrs.path })
      },
      name: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-file-name') ?? '',
        renderHTML: (attrs) => ({ 'data-file-name': attrs.name })
      },
      isDirectory: {
        default: false,
        parseHTML: (el) => el.getAttribute('data-is-dir') === 'true',
        renderHTML: (attrs) => ({ 'data-is-dir': attrs.isDirectory ? 'true' : 'false' })
      }
    }
  },

  parseHTML() {
    return [{ tag: 'span[data-composer-chip="file"]' }]
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes({ 'data-composer-chip': 'file' }, HTMLAttributes)]
  },

  renderText({ node }) {
    return `@${String(node.attrs.path ?? '')}`
  },

  addNodeView() {
    return ReactNodeViewRenderer(FileMentionChipView)
  }
})
