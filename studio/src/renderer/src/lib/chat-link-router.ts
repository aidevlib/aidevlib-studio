import { turnItemStore, useWorkbenchStore } from '@/store/workbench-store'
import { showToast } from '@/components/ui/toast'
import {
  extractChatPathHints,
  mergeChatPathHints,
  type ChatPathResolveHints
} from '@shared/chat-path-resolution'

export type ChatLinkKind = 'web' | 'file' | 'mailto' | 'anchor' | 'unknown'

export interface OpenChatLinkOptions {
  openExternalDirectly?: boolean
  label?: string
  /** Full text of the message containing the link; directory/path mentions become resolution hints. */
  contextText?: string
}

const MAX_TOOL_PATH_HINTS = 200

/**
 * Collects file paths and cwds from the active thread's tool calls (Read/Write/Edit…),
 * newest first. Read lazily at click time so streaming renders pay nothing.
 */
export function collectActiveThreadToolPathHints(): ChatPathResolveHints {
  const { activeTurns } = useWorkbenchStore.getState()
  const knownPaths: string[] = []
  const directoryHints: string[] = []
  for (let t = activeTurns.length - 1; t >= 0; t -= 1) {
    const itemIds = activeTurns[t]?.itemIds ?? []
    for (let i = itemIds.length - 1; i >= 0; i -= 1) {
      if (knownPaths.length >= MAX_TOOL_PATH_HINTS) break
      const item = turnItemStore.get(itemIds[i]!)
      if (!item || item.kind !== 'tool_call' || !item.meta) continue
      const filePath = item.meta.filePath
      if (typeof filePath === 'string' && filePath.trim() && !knownPaths.includes(filePath.trim())) {
        knownPaths.push(filePath.trim())
      }
      const cwd = item.meta.cwd
      if (typeof cwd === 'string' && cwd.trim() && !directoryHints.includes(cwd.trim())) {
        directoryHints.push(cwd.trim())
      }
    }
  }
  return { knownPaths, directoryHints }
}

function resolveActiveRootPath(): string | null {
  const { activeProjectId, activeThreadId, threads, projects } = useWorkbenchStore.getState()
  const threadProjectId = activeThreadId
    ? (threads.find((t) => t.id === activeThreadId)?.projectId ?? null)
    : null
  const projectId = threadProjectId ?? activeProjectId
  if (!projectId) return null
  return projects.find((p) => p.id === projectId)?.rootPath ?? null
}

/**
 * Known doc / code / media / config extensions that are safe to identify
 * as file path candidates without colliding with common JS/TS member expressions
 * (e.g. `console.log`, `process.env`) or TLDs (e.g. `example.com`).
 */
const KNOWN_FILE_EXTENSIONS = new Set<string>([
  // Docs & text
  '.md',
  '.mdx',
  '.txt',
  '.rst',
  '.csv',
  '.tsv',
  '.pdf',
  // Web & markup
  '.html',
  '.htm',
  '.svg',
  '.xml',
  '.css',
  '.scss',
  '.sass',
  '.less',
  // JS / TS / frameworks
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.vue',
  '.svelte',
  // Data & config
  '.json',
  '.jsonc',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.graphql',
  '.gql',
  '.prisma',
  // Languages & scripts
  '.py',
  '.rs',
  '.go',
  '.java',
  '.kt',
  '.kts',
  '.swift',
  '.cpp',
  '.hpp',
  '.sql',
  '.sh',
  '.bash',
  '.zsh',
  '.rb',
  '.php',
  '.lua',
  '.dart',
  '.dockerfile',
  // Images & media
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.ico',
  '.bmp',
  '.avif',
  '.mp3',
  '.wav',
  '.ogg',
  '.mp4',
  '.webm',
  '.mov'
])

const KNOWN_DOTFILES = new Set<string>([
  '.gitignore',
  '.gitattributes',
  '.gitmodules',
  '.editorconfig',
  '.npmrc',
  '.nvmrc',
  '.prettierrc',
  '.prettierignore',
  '.eslintrc',
  '.eslintignore',
  '.stylelintrc',
  '.commitlintrc',
  '.env',
  '.dockerignore',
  '.browserslistrc',
  '.yarnrc',
  '.tool-versions',
  '.mise.toml'
])

const LINE_HASH_SUFFIX_RE = /#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?$/i
const COLON_LINE_SUFFIX_RE = /:\d+(?:-\d+)?(?::\d+(?:-\d+(?::\d+)?)?)?$/
const WINDOWS_DRIVE_RE = /^[A-Za-z]:[\\/]/
const EXPLICIT_PATH_PREFIX_RE = /^(?:\/(?!\/)|~[\\/]|(?:\.\.?[\\/])|[A-Za-z]:[\\/])/
const MULTI_CHAR_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]+:/
const DISALLOWED_INLINE_CHARS_RE = /[{};="'`<>|&*?!,\t\r\n]/

function hasBalancedParens(text: string): boolean {
  let depth = 0
  for (const ch of text) {
    if (ch === '(') {
      depth += 1
    } else if (ch === ')') {
      depth -= 1
      if (depth < 0) return false
    }
  }
  return depth === 0
}

function isKnownDotfilePath(filePath: string, hasLocationSuffix: boolean): boolean {
  const clean = filePath.replace(/[\\/]+$/, '')
  if (!clean) return false
  const lastSep = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'))
  const base = lastSep >= 0 ? clean.slice(lastSep + 1) : clean
  if (!base.startsWith('.') || base === '.' || base === '..') return false
  const lower = base.toLowerCase()
  if (KNOWN_DOTFILES.has(lower) || /^\.env\.[a-z0-9._-]+$/i.test(base)) {
    return true
  }
  return (
    hasLocationSuffix &&
    !KNOWN_FILE_EXTENSIONS.has(lower) &&
    /^\.[A-Za-z0-9][A-Za-z0-9._-]*$/.test(base)
  )
}

function stripAngleBrackets(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.startsWith('<') && trimmed.endsWith('>') && trimmed.length > 2) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

function stripLocationSuffix(
  target: string,
  allowHeadingHash: boolean
): string {
  let clean = target
  if (LINE_HASH_SUFFIX_RE.test(clean)) {
    clean = clean.replace(LINE_HASH_SUFFIX_RE, '')
  } else if (allowHeadingHash) {
    const headingMatch = /^(.+\.[A-Za-z0-9_-]+)#[^/\\#]+$/.exec(clean)
    if (headingMatch?.[1]) {
      clean = headingMatch[1]
    }
  }
  if (COLON_LINE_SUFFIX_RE.test(clean)) {
    const stripped = clean.replace(COLON_LINE_SUFFIX_RE, '')
    if (stripped.length > 0) {
      clean = stripped
    }
  }
  return clean
}

function extractKnownExtension(filePath: string): string | null {
  const clean = filePath.replace(/[\\/]+$/, '')
  if (!clean) return null
  const lastSep = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'))
  const base = lastSep >= 0 ? clean.slice(lastSep + 1) : clean
  if (!base || base === '.' || base === '..') return null

  const dotIdx = base.lastIndexOf('.')
  // Require a non-empty stem before `.ext` (reject bare `.ts`, `.md`, `foo..md`)
  if (dotIdx <= 0 || dotIdx === base.length - 1) return null
  if (base[dotIdx - 1] === '.') return null

  const ext = base.slice(dotIdx).toLowerCase()
  return KNOWN_FILE_EXTENSIONS.has(ext) ? ext : null
}

function hasValidPathSpaces(clean: string): boolean {
  if (!clean.includes(' ')) return true

  // Reject shell flags (` --flag`, ` -f`) or double spaces
  if (/\s-/.test(clean) || /\s{2,}/.test(clean)) return false

  // Must contain a path separator to distinguish real spaced paths (e.g.
  // `/Users/.../ CodeKanban/AGENTS.md` or `docs/My Report.pdf`) from shell
  // commands like `cat README.md` or `npm run`.
  const firstSep = clean.search(/[\\/]/)
  if (firstSep < 0) return false

  // For relative paths without explicit prefix, disallow spaces before the first separator
  // so commands like `git diff src/App.tsx` or `node ./index.js` are rejected.
  const firstSpace = clean.indexOf(' ')
  if (!EXPLICIT_PATH_PREFIX_RE.test(clean) && firstSpace < firstSep) {
    return false
  }

  // Reject multiple space-separated file paths like `src/a.ts src/b.ts`
  const tokens = clean.split(' ')
  for (let i = 0; i < tokens.length - 1; i += 1) {
    const tok = tokens[i]
    if (!tok) continue
    if (extractKnownExtension(tok) !== null) {
      return false
    }
  }

  return true
}

/**
 * Classifies a Markdown link `href` (or file reference) into a safe routing target.
 */
export function classifyChatHref(href: string): ChatLinkKind {
  const trimmed = stripAngleBrackets(href)
  if (!trimmed) return 'unknown'

  if (/^https?:\/\//i.test(trimmed)) return 'web'
  if (/^mailto:/i.test(trimmed)) return 'mailto'
  if (trimmed.startsWith('#')) return 'anchor'
  if (/^file:\/\//i.test(trimmed)) return 'file'
  if (trimmed.startsWith('//')) return 'unknown'

  // Reject any other explicit URI schemes (`javascript:`, `data:`, `tel:`, `ftp:`, etc.)
  // while keeping Windows drive letters (`C:\...`, `D:/...`) intact.
  if (!WINDOWS_DRIVE_RE.test(trimmed) && MULTI_CHAR_SCHEME_RE.test(trimmed)) {
    // Allow colon line suffixes like `README.md:42` or `src/App.tsx:10-20`
    const withoutLine = stripLocationSuffix(trimmed, true)
    if (MULTI_CHAR_SCHEME_RE.test(withoutLine)) {
      return 'unknown'
    }
  }

  if (EXPLICIT_PATH_PREFIX_RE.test(trimmed)) {
    return 'file'
  }

  const withoutLocation = stripLocationSuffix(trimmed, true)
  const hasLocationSuffix = withoutLocation !== trimmed
  if (
    extractKnownExtension(withoutLocation) !== null ||
    isKnownDotfilePath(withoutLocation, hasLocationSuffix)
  ) {
    // Disallow obvious whitespace-separated prose / commands in hrefs
    if (hasValidPathSpaces(withoutLocation)) {
      return 'file'
    }
  }

  return 'unknown'
}

/**
 * Returns `true` ONLY for high-confidence inline code file path candidates
 * (e.g. `pelicans-xiangqi.svg`, `README.md`, `src/App.tsx:42`, `/abs/path/a.md#L10-L20`),
 * and `false` for URLs, versions (`v1.2.3`), IP addresses (`127.0.0.1`),
 * method calls (`foo.bar()`), shell commands (`npm run`, `git diff src/App.tsx`), etc.
 */
export function isLikelyInlineFilePath(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 512) return false
  if (DISALLOWED_INLINE_CHARS_RE.test(trimmed)) return false

  // Reject flags, anchors, mentions, protocol-relative URLs, and URL schemes
  if (/^[-#@]/.test(trimmed)) return false
  if (trimmed.startsWith('//')) return false
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) return false
  if (/^(?:mailto|javascript|data|blob|vbscript|tel|about):/i.test(trimmed)) return false

  // Reject brackets unless inside a path with separator (e.g. `app/posts/[id]/page.tsx`)
  if (/[[\]]/.test(trimmed) && !/[\\/]/.test(trimmed)) return false

  // Reject extra colons outside Windows drive letter or trailing line:col suffix
  const clean = stripLocationSuffix(trimmed, false)
  const colonCheckTarget = WINDOWS_DRIVE_RE.test(clean) ? clean.slice(2) : clean
  if (colonCheckTarget.includes(':')) return false
  if (clean.includes('#')) return false

  if (!hasBalancedParens(clean)) return false
  if (!hasValidPathSpaces(clean)) return false

  return (
    extractKnownExtension(clean) !== null ||
    isKnownDotfilePath(clean, clean !== trimmed)
  )
}

/**
 * Routes a chat link click safely without ever navigating the Electron renderer away:
 * - `web`: opens right-side Built-In Browser (`openWebPreview`), or system browser on Cmd/Ctrl+Click.
 * - `mailto`: opens default mail client via `openExternal`.
 * - `anchor`: smoothly scrolls to matching in-page heading/id if present.
 * - `file`: resolves via `resolveChatFilePath`; opens folders in Finder, files in right-side Preview, or shows an info toast when missing.
 */
export async function openChatLink(
  rawHref: string,
  opts?: OpenChatLinkOptions
): Promise<void> {
  const trimmed = stripAngleBrackets(rawHref)
  if (!trimmed) return

  const kind = classifyChatHref(trimmed)

  if (kind === 'web') {
    if (opts?.openExternalDirectly) {
      void window.workbenchApi.openExternal(trimmed)
    } else {
      useWorkbenchStore.getState().openWebPreview(trimmed, opts?.label)
    }
    return
  }

  if (kind === 'mailto') {
    void window.workbenchApi.openExternal(trimmed)
    return
  }

  if (kind === 'anchor') {
    if (typeof document !== 'undefined') {
      const rawId = trimmed.slice(1)
      let decodedId = rawId
      try {
        decodedId = decodeURIComponent(rawId)
      } catch {
        decodedId = rawId
      }
      const targetEl = document.getElementById(decodedId) ?? document.getElementById(rawId)
      targetEl?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
    return
  }

  if (kind === 'file') {
    const { openFilePreview } = useWorkbenchStore.getState()
    let hints: ChatPathResolveHints | null = null
    try {
      hints = mergeChatPathHints(
        extractChatPathHints(opts?.contextText),
        collectActiveThreadToolPathHints()
      )
    } catch {
      hints = null
    }

    try {
      const resolved = await window.workbenchApi.resolveChatFilePath(
        trimmed,
        resolveActiveRootPath(),
        hints
      )
      if (resolved.exists && resolved.isDirectory) {
        void window.workbenchApi.openInFinder(resolved.absolutePath)
        return
      }
      if (resolved.exists) {
        openFilePreview({
          absolutePath: resolved.absolutePath,
          relativePath: resolved.relativePath,
          startLine: resolved.startLine,
          endLine: resolved.endLine
        })
        return
      }
      showToast(`未找到本地文件：${trimmed}`, 'info')
    } catch {
      showToast(`未找到本地文件：${trimmed}`, 'info')
    }
  }
}
