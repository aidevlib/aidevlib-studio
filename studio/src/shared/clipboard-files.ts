import type { ChatAttachment } from '@aidevlib/agent-chat-engine'

const RASTER_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp'])

const MIME_TYPE_BY_EXTENSION: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.json': 'application/json',
  '.jsonc': 'application/json',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.mdx': 'text/markdown',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.cjs': 'text/javascript',
  '.ts': 'text/typescript',
  '.tsx': 'text/typescript',
  '.jsx': 'text/javascript',
  '.xml': 'application/xml',
  '.yaml': 'application/yaml',
  '.yml': 'application/yaml',
  '.zip': 'application/zip'
}

const SLASH_WORKBENCH_COMMAND_RE = /^\/(?:do|fix|team|spec|log|clear|proto)(?:\s|$)/i

/** Return the last path segment of a POSIX or Windows path. */
export function basenameOfPath(filePath: string): string {
  const trimmed = filePath.replace(/[\\/]+$/, '')
  if (!trimmed) return filePath
  const parts = trimmed.split(/[\\/]/)
  return parts[parts.length - 1] || trimmed
}

function extensionOfPath(filePath: string): string {
  const base = basenameOfPath(filePath)
  const dot = base.lastIndexOf('.')
  if (dot <= 0) return ''
  return base.slice(dot).toLowerCase()
}

/** True for raster image formats suitable for inline base64 preview/vision blocks (excludes .svg). */
export function isRasterImagePath(filePath: string): boolean {
  return RASTER_IMAGE_EXTENSIONS.has(extensionOfPath(filePath))
}

/** Guess a MIME type from a file path extension, defaulting to application/octet-stream. */
export function guessMimeTypeFromPath(filePath: string): string {
  const ext = extensionOfPath(filePath)
  return (ext && MIME_TYPE_BY_EXTENSION[ext]) || 'application/octet-stream'
}

function normalizePosixSlashes(p: string): string {
  return p.replace(/\\/g, '/')
}

/**
 * Format an absolute path relative to `projectRoot` (POSIX slashes) when inside the project;
 * otherwise return `absolutePath` unchanged.
 */
export function formatAttachmentPathForProject(
  absolutePath: string,
  projectRoot?: string | null
): string {
  if (!projectRoot) return absolutePath
  const normRoot = normalizePosixSlashes(projectRoot).replace(/\/+$/, '')
  if (!normRoot) return absolutePath
  const normAbs = normalizePosixSlashes(absolutePath)

  const bothWinDrive = /^[A-Za-z]:\//.test(normRoot) && /^[A-Za-z]:\//.test(normAbs)
  const cmpRoot = bothWinDrive ? normRoot.toLowerCase() : normRoot
  const cmpAbs = bothWinDrive ? normAbs.toLowerCase() : normAbs

  if (cmpAbs === cmpRoot) {
    return basenameOfPath(absolutePath)
  }
  if (cmpAbs.startsWith(`${cmpRoot}/`)) {
    return normAbs.slice(normRoot.length + 1)
  }
  return absolutePath
}

function labelledFileName(line: string): string {
  if (line.startsWith('file://')) {
    try {
      return basenameOfPath(decodeURIComponent(line.replace(/^file:\/\/[^/]*/, '')))
    } catch {
      return line
    }
  }
  return /^(?:\/|[A-Za-z]:[\\/])/.test(line) ? basenameOfPath(line) : line
}

const MAC_HIDDEN_EXT_IMAGE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.heic',
  '.heif',
  '.tiff',
  '.tif',
  '.bmp',
  '.avif'
])

function isMacHiddenExtImagePath(filePath: string): boolean {
  return MAC_HIDDEN_EXT_IMAGE_EXTENSIONS.has(extensionOfPath(filePath))
}

/**
 * True when clipboard plain text only lists the basenames, full paths, or file:// URLs
 * of the copied files (e.g., Finder / Explorer / Linux file managers).
 * On macOS, when `isMac` is true, also matches Finder display names with hidden image extensions.
 */
export function textOnlyLabelsCopiedFiles(
  text: string,
  files: readonly string[],
  options?: { isMac?: boolean }
): boolean {
  if (files.length === 0) return false
  const trimmed = text.trim()
  if (!trimmed) return false

  const rawLabels = trimmed
    .split(/\r\n|\r|\n/, files.length + 1)
    .map((line) => labelledFileName(line.trim()).normalize('NFC'))
  if (rawLabels.length !== files.length) return false

  const names = files.map((file) => basenameOfPath(file).normalize('NFC'))
  const sortedNames = [...names].sort()
  const sortedLabels = [...rawLabels].sort()
  if (sortedLabels.every((label, i) => label === sortedNames[i])) {
    return true
  }

  if (!options?.isMac) {
    return false
  }

  const remaining = new Map<string, number>()
  for (const label of rawLabels) {
    remaining.set(label, (remaining.get(label) ?? 0) + 1)
  }

  // Longest filenames first so a longer name can match its stem without stealing a shorter exact name.
  return [...names]
    .sort((a, b) => b.length - a.length)
    .every((name) => {
      const dot = name.lastIndexOf('.')
      const key =
        !remaining.get(name) && dot > 0 && isMacHiddenExtImagePath(name)
          ? name.slice(0, dot)
          : name
      const count = remaining.get(key)
      if (!count) {
        return false
      }
      remaining.set(key, count - 1)
      return true
    })
}

/** True when a paste event represents copied files rather than user-authored prompt text. */
export function shouldTreatPasteAsCopiedFiles(
  text: string,
  filePaths: readonly string[],
  options?: { isMac?: boolean }
): boolean {
  return (
    filePaths.length > 0 &&
    (text.trim() === '' || textOnlyLabelsCopiedFiles(text, filePaths, options))
  )
}

/**
 * Fast synchronous check for whether non-empty pasted plain text could just be file labels
 * from a file manager, avoiding unnecessary native clipboard IPC reads on ordinary text/code pastes.
 */
export function looksLikePossibleCopiedFileLabels(text: string): boolean {
  if (!text || text.length > 16_384) return false
  if (!text.trim()) return false
  const lines = text.replace(/(?:\r\n|\r|\n)+$/, '').split(/\r\n|\r|\n/)
  if (lines.length === 0 || lines.length > 100) return false
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) continue
    if (
      rawLine.length > 512 ||
      rawLine.includes('\t') ||
      /^\s/.test(rawLine) ||
      SLASH_WORKBENCH_COMMAND_RE.test(line)
    ) {
      return false
    }
  }
  return true
}

/** Merge incoming attachments into existing ones without duplicating identical file/image paths. */
export function mergeUniqueAttachments(
  existing: readonly ChatAttachment[],
  incoming: readonly ChatAttachment[]
): ChatAttachment[] {
  const result = [...existing]
  for (const item of incoming) {
    if (item.kind === 'file' && item.path) {
      if (result.some((prev) => prev.kind === 'file' && prev.path === item.path)) {
        continue
      }
    } else if (item.kind === 'image' && item.path) {
      if (result.some((prev) => prev.kind === 'image' && prev.path === item.path)) {
        continue
      }
    }
    result.push(item)
  }
  return result
}
