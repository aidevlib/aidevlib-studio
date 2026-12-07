import {
  closeSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync
} from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, extname, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import type {
  DirectoryEntry,
  FilePreviewData,
  ResolvedChatPath
} from '../../shared/ipc-contract'

const DEFAULT_HIDDEN_NAMES = new Set([
  '.git',
  'node_modules',
  '.DS_Store',
  'Thumbs.db',
  '.next',
  '.turbo',
  '__pycache__'
])

const BFS_SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'out',
  '.next',
  '.turbo',
  '__pycache__'
])

const MAX_BFS_DEPTH = 4
const MAX_BFS_ENTRIES = 600

const IMAGE_MIME: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif'
}

const AUDIO_MIME: Readonly<Record<string, string>> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac'
}

const VIDEO_MIME: Readonly<Record<string, string>> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.m4v': 'video/mp4'
}

const EXT_TO_LANG: Readonly<Record<string, string>> = {
  '.ts': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.tsx': 'tsx',
  '.js': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.jsx': 'jsx',
  '.json': 'json',
  '.jsonc': 'jsonc',
  '.md': 'markdown',
  '.mdx': 'mdx',
  '.css': 'css',
  '.scss': 'scss',
  '.less': 'less',
  '.html': 'html',
  '.htm': 'html',
  '.xml': 'xml',
  '.svg': 'xml',
  '.py': 'python',
  '.rs': 'rust',
  '.go': 'go',
  '.java': 'java',
  '.kt': 'kotlin',
  '.swift': 'swift',
  '.c': 'c',
  '.h': 'c',
  '.cpp': 'cpp',
  '.cc': 'cpp',
  '.hpp': 'cpp',
  '.cs': 'csharp',
  '.php': 'php',
  '.rb': 'ruby',
  '.sql': 'sql',
  '.sh': 'bash',
  '.bash': 'bash',
  '.zsh': 'bash',
  '.ps1': 'powershell',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.toml': 'toml',
  '.ini': 'ini',
  '.env': 'dotenv',
  '.vue': 'vue',
  '.svelte': 'svelte',
  '.graphql': 'graphql',
  '.gql': 'graphql',
  '.prisma': 'prisma',
  '.dockerfile': 'dockerfile',
  '.lua': 'lua',
  '.dart': 'dart'
}

const MAX_TEXT_BYTES = 2 * 1024 * 1024
const MAX_IMAGE_BYTES = 15 * 1024 * 1024
const MAX_PDF_BYTES = 25 * 1024 * 1024

function assertInsideProject(projectPath: string, relativePath: string): string {
  const root = resolve(projectPath)
  const target = resolve(root, relativePath || '.')
  if (target !== root && !target.startsWith(`${root}${sep}`)) {
    throw new Error('拒绝访问工程目录之外的路径')
  }
  return target
}

function resolveSafePath(projectPath: string, relativePath: string): string | null {
  const root = resolve(projectPath)
  const target = resolve(root, relativePath || '.')
  if (target !== root && !target.startsWith(`${root}${sep}`)) {
    return null
  }
  return target
}

function isAbsoluteLikePath(target: string): boolean {
  return target.startsWith('/') || /^[A-Za-z]:[\\/]/.test(target)
}

function safeRealPath(targetPath: string): string {
  try {
    return realpathSync(targetPath)
  } catch {
    return resolve(targetPath)
  }
}

function safeDecodePath(input: string): string {
  try {
    return decodeURIComponent(input)
  } catch {
    return input.replace(/(?:%[0-9A-Fa-f]{2})+/g, (seq) => {
      try {
        return decodeURIComponent(seq)
      } catch {
        return seq
      }
    })
  }
}

function computeProjectRelative(
  absolutePath: string,
  projectRoot?: string | null
): { inProject: boolean; relativePath: string | null } {
  if (!projectRoot || !projectRoot.trim()) {
    return { inProject: false, relativePath: null }
  }
  const normRoot = resolve(projectRoot)
  const normTarget = resolve(absolutePath)
  if (normTarget === normRoot) {
    return { inProject: true, relativePath: '' }
  }
  if (normTarget.startsWith(`${normRoot}${sep}`)) {
    return {
      inProject: true,
      relativePath: relative(normRoot, normTarget).replace(/\\/g, '/')
    }
  }

  // Fallback for symlinked roots (e.g. macOS /var -> /private/var)
  const realRoot = safeRealPath(projectRoot)
  const realTarget = safeRealPath(absolutePath)
  if (realTarget === realRoot) {
    return { inProject: true, relativePath: '' }
  }
  if (realTarget.startsWith(`${realRoot}${sep}`)) {
    return {
      inProject: true,
      relativePath: relative(realRoot, realTarget).replace(/\\/g, '/')
    }
  }
  return { inProject: false, relativePath: null }
}

function parseLineHash(hash: string): { startLine?: number; endLine?: number } {
  const match = /^#L(\d+)(?:C\d+)?(?:-L?(\d+)(?:C\d+)?)?$/i.exec(hash)
  if (!match) return {}
  const start = Number.parseInt(match[1]!, 10)
  const end = match[2] ? Number.parseInt(match[2], 10) : undefined
  if (!Number.isFinite(start) || start <= 0) return {}
  if (end !== undefined && Number.isFinite(end) && end > 0) {
    return { startLine: start, endLine: end }
  }
  return { startLine: start }
}

export interface ParsedChatFileReference {
  cleanPath: string
  startLine?: number
  endLine?: number
}

export function parseChatFileReference(rawTarget: string): ParsedChatFileReference {
  let target = rawTarget.trim()
  if (target.startsWith('<') && target.endsWith('>') && target.length > 2) {
    target = target.slice(1, -1).trim()
  }
  if (!target) {
    return { cleanPath: '' }
  }

  let startLine: number | undefined
  let endLine: number | undefined

  if (/^file:\/\//i.test(target)) {
    try {
      const parsedUrl = new URL(target)
      if (parsedUrl.hash) {
        const lineInfo = parseLineHash(parsedUrl.hash)
        startLine = lineInfo.startLine
        endLine = lineInfo.endLine
      }
      const decodedPath = safeDecodePath(parsedUrl.pathname)
      if (parsedUrl.hostname && parsedUrl.hostname.toLowerCase() !== 'localhost') {
        target = `//${parsedUrl.hostname}${decodedPath}`
      } else if (/^\/[A-Za-z]:[\\/]/.test(decodedPath)) {
        target = decodedPath.slice(1)
      } else {
        target = decodedPath
      }
    } catch {
      const hashIdx = target.indexOf('#')
      if (hashIdx >= 0) {
        const lineInfo = parseLineHash(target.slice(hashIdx))
        startLine = lineInfo.startLine
        endLine = lineInfo.endLine
        target = target.slice(0, hashIdx)
      }
      const queryIdx = target.indexOf('?')
      if (queryIdx >= 0) {
        target = target.slice(0, queryIdx)
      }
      const stripped = target.replace(/^file:\/\/(?:localhost)?/i, '')
      const decoded = safeDecodePath(stripped)
      target = /^\/[A-Za-z]:[\\/]/.test(decoded) ? decoded.slice(1) : decoded
    }
  } else {
    const hashLineMatch = /(#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?)$/i.exec(target)
    if (hashLineMatch) {
      const lineInfo = parseLineHash(hashLineMatch[1]!)
      startLine = lineInfo.startLine
      endLine = lineInfo.endLine
      target = target.slice(0, hashLineMatch.index)
    } else {
      const headingHashMatch = /^(.+\.[A-Za-z0-9_-]+)#[^/\\#]+$/.exec(target)
      if (headingHashMatch) {
        target = headingHashMatch[1]!
      }
    }
  }

  if (startLine === undefined) {
    const colonRangeWithCols = /:(\d+):(\d+)-(\d+)(?::(\d+))?$/.exec(target)
    const colonRange = !colonRangeWithCols ? /:(\d+)-(\d+)$/.exec(target) : null
    const colonLineCol = !colonRangeWithCols && !colonRange ? /:(\d+):(\d+)$/.exec(target) : null
    const colonLine =
      !colonRangeWithCols && !colonRange && !colonLineCol ? /:(\d+)$/.exec(target) : null

    if (colonRangeWithCols && colonRangeWithCols.index > 0) {
      const start = Number.parseInt(colonRangeWithCols[1]!, 10)
      const end = Number.parseInt(colonRangeWithCols[3]!, 10)
      if (start > 0) {
        startLine = start
        if (end > 0) endLine = end
        target = target.slice(0, colonRangeWithCols.index)
      }
    } else if (colonRange && colonRange.index > 0) {
      const start = Number.parseInt(colonRange[1]!, 10)
      const end = Number.parseInt(colonRange[2]!, 10)
      if (start > 0) {
        startLine = start
        if (end > 0) endLine = end
        target = target.slice(0, colonRange.index)
      }
    } else if (colonLineCol && colonLineCol.index > 0) {
      const start = Number.parseInt(colonLineCol[1]!, 10)
      if (start > 0) {
        startLine = start
        target = target.slice(0, colonLineCol.index)
      }
    } else if (colonLine && colonLine.index > 0) {
      const start = Number.parseInt(colonLine[1]!, 10)
      if (start > 0) {
        startLine = start
        target = target.slice(0, colonLine.index)
      }
    }
  }

  if (!isAbsoluteLikePath(target)) {
    target = target.replace(/^(?:\.[/\\])+/, '')
  }

  const result: ParsedChatFileReference = { cleanPath: target }
  if (startLine !== undefined) result.startLine = startLine
  if (endLine !== undefined) result.endLine = endLine
  return result
}

async function statIfExists(targetPath: string): Promise<{ isDirectory: boolean } | null> {
  try {
    const info = await stat(targetPath)
    return { isDirectory: info.isDirectory() }
  } catch {
    return null
  }
}

async function findBareFilenameInProject(
  projectRoot: string,
  targetName: string
): Promise<{ absolutePath: string; isDirectory: boolean } | null> {
  const root = resolve(projectRoot)
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }]
  let head = 0
  let visited = 0
  let dirMatch: string | null = null

  while (head < queue.length && visited < MAX_BFS_ENTRIES) {
    const current = queue[head++]!
    let dirents
    try {
      dirents = await readdir(current.dir, { withFileTypes: true })
    } catch {
      continue
    }

    for (const dirent of dirents) {
      if (visited >= MAX_BFS_ENTRIES) break
      const name = dirent.name
      if (BFS_SKIP_DIRS.has(name)) continue
      visited += 1

      const fullPath = join(current.dir, name)
      if (name === targetName) {
        const info = await statIfExists(fullPath)
        if (info) {
          if (!info.isDirectory) {
            return { absolutePath: fullPath, isDirectory: false }
          }
          if (dirMatch === null) {
            dirMatch = fullPath
          }
        }
      }

      if (current.depth < MAX_BFS_DEPTH && dirent.isDirectory() && !dirent.isSymbolicLink()) {
        queue.push({ dir: fullPath, depth: current.depth + 1 })
      }
    }
  }

  if (dirMatch) {
    return { absolutePath: dirMatch, isDirectory: true }
  }
  return null
}

function buildMissingResolvedPath(
  absolutePath: string,
  startLine?: number,
  endLine?: number
): ResolvedChatPath {
  const result: ResolvedChatPath = {
    exists: false,
    isDirectory: false,
    absolutePath,
    relativePath: null,
    inProject: false
  }
  if (startLine !== undefined) result.startLine = startLine
  if (endLine !== undefined) result.endLine = endLine
  return result
}

function buildFoundResolvedPath(
  absolutePath: string,
  isDirectory: boolean,
  projectRoot: string | null | undefined,
  startLine?: number,
  endLine?: number
): ResolvedChatPath {
  const { inProject, relativePath } = computeProjectRelative(absolutePath, projectRoot)
  const result: ResolvedChatPath = {
    exists: true,
    isDirectory,
    absolutePath,
    relativePath,
    inProject
  }
  if (startLine !== undefined) result.startLine = startLine
  if (endLine !== undefined) result.endLine = endLine
  return result
}

export async function resolveChatFilePath(
  rawTarget: string,
  projectRoot?: string | null
): Promise<ResolvedChatPath> {
  try {
    const { cleanPath, startLine, endLine } = parseChatFileReference(rawTarget)
    if (!cleanPath) {
      return buildMissingResolvedPath('', startLine, endLine)
    }

    const expandedPath =
      cleanPath === '~'
        ? homedir()
        : cleanPath.startsWith('~/') || cleanPath.startsWith('~\\')
          ? join(homedir(), cleanPath.slice(2))
          : cleanPath

    if (isAbsoluteLikePath(expandedPath)) {
      const directPath = resolve(expandedPath)
      const directStat = await statIfExists(directPath)
      if (directStat) {
        return buildFoundResolvedPath(
          directPath,
          directStat.isDirectory,
          projectRoot,
          startLine,
          endLine
        )
      }
      if (/%[0-9A-Fa-f]{2}/.test(expandedPath)) {
        const decodedPath = resolve(safeDecodePath(expandedPath))
        if (decodedPath !== directPath) {
          const decodedStat = await statIfExists(decodedPath)
          if (decodedStat) {
            return buildFoundResolvedPath(
              decodedPath,
              decodedStat.isDirectory,
              projectRoot,
              startLine,
              endLine
            )
          }
        }
      }
      return buildMissingResolvedPath(directPath, startLine, endLine)
    }

    if (!projectRoot || !projectRoot.trim()) {
      return buildMissingResolvedPath('', startLine, endLine)
    }

    const safeCandidate = resolveSafePath(projectRoot, expandedPath)
    if (safeCandidate) {
      const candidateStat = await statIfExists(safeCandidate)
      if (candidateStat) {
        return buildFoundResolvedPath(
          safeCandidate,
          candidateStat.isDirectory,
          projectRoot,
          startLine,
          endLine
        )
      }
    }

    if (/%[0-9A-Fa-f]{2}/.test(expandedPath)) {
      const decodedRel = safeDecodePath(expandedPath)
      const decodedCandidate = resolveSafePath(projectRoot, decodedRel)
      if (decodedCandidate && decodedCandidate !== safeCandidate) {
        const decodedStat = await statIfExists(decodedCandidate)
        if (decodedStat) {
          return buildFoundResolvedPath(
            decodedCandidate,
            decodedStat.isDirectory,
            projectRoot,
            startLine,
            endLine
          )
        }
      }
    }

    // Fast bounded BFS fallback for bare filenames (e.g. pelicans-xiangqi.svg)
    if (
      !expandedPath.includes('/') &&
      !expandedPath.includes('\\') &&
      expandedPath !== '.' &&
      expandedPath !== '..'
    ) {
      const bfsMatch = await findBareFilenameInProject(projectRoot, expandedPath)
      if (bfsMatch) {
        return buildFoundResolvedPath(
          bfsMatch.absolutePath,
          bfsMatch.isDirectory,
          projectRoot,
          startLine,
          endLine
        )
      }
      if (/%[0-9A-Fa-f]{2}/.test(expandedPath)) {
        const decodedName = safeDecodePath(expandedPath)
        if (decodedName !== expandedPath) {
          const decodedMatch = await findBareFilenameInProject(projectRoot, decodedName)
          if (decodedMatch) {
            return buildFoundResolvedPath(
              decodedMatch.absolutePath,
              decodedMatch.isDirectory,
              projectRoot,
              startLine,
              endLine
            )
          }
        }
      }
    }

    return buildMissingResolvedPath('', startLine, endLine)
  } catch {
    return buildMissingResolvedPath('')
  }
}

function detectLanguage(fileName: string): string {
  const lower = fileName.toLowerCase()
  if (lower === 'dockerfile' || lower.startsWith('dockerfile.')) return 'dockerfile'
  if (lower === 'makefile') return 'makefile'
  if (lower.startsWith('.env')) return 'dotenv'
  const ext = extname(lower)
  return EXT_TO_LANG[ext] ?? 'text'
}

function looksBinary(filePath: string, size: number): boolean {
  const sampleLen = Math.min(size, 8192)
  if (sampleLen === 0) return false
  const buf = Buffer.allocUnsafe(sampleLen)
  const fd = openSync(filePath, 'r')
  try {
    readSync(fd, buf, 0, sampleLen, 0)
  } finally {
    closeSync(fd)
  }
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) return true
  }
  return false
}

function parseDelimitedRows(text: string, delimiter: ',' | '\t', maxRows = 200): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let inQuotes = false

  for (let i = 0; i < text.length && rows.length < maxRows; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        cell += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === delimiter) {
      row.push(cell)
      cell = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1
      row.push(cell)
      if (row.some((c) => c.length > 0)) {
        rows.push(row)
      }
      row = []
      cell = ''
    } else {
      cell += ch
    }
  }
  if ((cell.length > 0 || row.length > 0) && rows.length < maxRows) {
    row.push(cell)
    rows.push(row)
  }
  return rows
}

export function listDirectory(
  projectPath: string,
  relativeDir = '',
  includeHidden = false
): DirectoryEntry[] {
  const targetDir = assertInsideProject(projectPath, relativeDir)
  const root = resolve(projectPath)
  let dirents
  try {
    dirents = readdirSync(targetDir, { withFileTypes: true })
  } catch {
    return []
  }

  const entries: DirectoryEntry[] = []
  for (const dirent of dirents) {
    const name = dirent.name
    const ignored = DEFAULT_HIDDEN_NAMES.has(name)
    if (!includeHidden && ignored) continue

    const fullPath = join(targetDir, name)
    let size = 0
    let mtimeMs = 0
    let isDir = dirent.isDirectory()
    try {
      const stat = lstatSync(fullPath)
      size = stat.size
      mtimeMs = stat.mtimeMs
      if (dirent.isSymbolicLink()) {
        // Keep symlinks safe as non-recursive files unless explicitly resolved
        isDir = false
      }
    } catch {
      continue
    }

    entries.push({
      name,
      relativePath: relative(root, fullPath).replace(/\\/g, '/'),
      kind: isDir ? 'dir' : 'file',
      size,
      mtimeMs,
      ignored
    })
  }

  entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
  })

  return entries
}

function buildFilePreviewData(
  absolutePath: string,
  relativePath: string,
  size: number,
  mtimeMs: number
): FilePreviewData {
  const name = basename(absolutePath)
  const ext = extname(name).toLowerCase()
  const base = {
    relativePath: relativePath.replace(/\\/g, '/'),
    absolutePath,
    name,
    size,
    mtimeMs
  }

  // SVG: both visual preview + source text
  if (ext === '.svg') {
    if (size > MAX_TEXT_BYTES) {
      return { ...base, kind: 'too-large', mimeType: 'image/svg+xml' }
    }
    const content = readFileSync(absolutePath, 'utf8')
    const dataUrl = `data:image/svg+xml;base64,${Buffer.from(content, 'utf8').toString('base64')}`
    return {
      ...base,
      kind: 'svg',
      mimeType: 'image/svg+xml',
      language: 'xml',
      lineCount: content.split('\n').length,
      content,
      dataUrl
    }
  }

  // Raster images
  if (IMAGE_MIME[ext]) {
    if (size > MAX_IMAGE_BYTES) {
      return { ...base, kind: 'too-large', mimeType: IMAGE_MIME[ext]! }
    }
    const dataUrl = `data:${IMAGE_MIME[ext]};base64,${readFileSync(absolutePath).toString('base64')}`
    return {
      ...base,
      kind: 'image',
      mimeType: IMAGE_MIME[ext]!,
      dataUrl
    }
  }

  // PDF
  if (ext === '.pdf') {
    if (size > MAX_PDF_BYTES) {
      return { ...base, kind: 'too-large', mimeType: 'application/pdf' }
    }
    const dataUrl = `data:application/pdf;base64,${readFileSync(absolutePath).toString('base64')}`
    return {
      ...base,
      kind: 'pdf',
      mimeType: 'application/pdf',
      dataUrl
    }
  }

  // Audio
  if (AUDIO_MIME[ext]) {
    return {
      ...base,
      kind: 'audio',
      mimeType: AUDIO_MIME[ext]!,
      fileUrl: pathToFileURL(absolutePath).toString()
    }
  }

  // Video
  if (VIDEO_MIME[ext]) {
    return {
      ...base,
      kind: 'video',
      mimeType: VIDEO_MIME[ext]!,
      fileUrl: pathToFileURL(absolutePath).toString()
    }
  }

  // Binary sniffing before attempting UTF-8 read
  if (looksBinary(absolutePath, size)) {
    return {
      ...base,
      kind: 'binary',
      mimeType: 'application/octet-stream'
    }
  }

  // Oversized text guard
  if (size > MAX_TEXT_BYTES) {
    return {
      ...base,
      kind: 'too-large',
      mimeType: ext === '.html' || ext === '.htm' ? 'text/html' : 'text/plain',
      language: detectLanguage(name)
    }
  }

  const content = readFileSync(absolutePath, 'utf8')
  const lineCount = content.split('\n').length

  if (ext === '.md' || ext === '.mdx') {
    return {
      ...base,
      kind: 'markdown',
      mimeType: 'text/markdown',
      language: 'markdown',
      lineCount,
      content
    }
  }

  if (ext === '.html' || ext === '.htm') {
    return {
      ...base,
      kind: 'html',
      mimeType: 'text/html',
      language: 'html',
      lineCount,
      content
    }
  }

  if (ext === '.json' || ext === '.jsonc') {
    return {
      ...base,
      kind: 'json',
      mimeType: 'application/json',
      language: ext === '.jsonc' ? 'jsonc' : 'json',
      lineCount,
      content
    }
  }

  if (ext === '.csv' || ext === '.tsv') {
    const csvRows = parseDelimitedRows(content, ext === '.tsv' ? '\t' : ',')
    return {
      ...base,
      kind: 'csv',
      mimeType: ext === '.tsv' ? 'text/tab-separated-values' : 'text/csv',
      language: 'text',
      lineCount,
      content,
      csvRows,
      truncated: lineCount > 200
    }
  }

  return {
    ...base,
    kind: 'code',
    mimeType: 'text/plain',
    language: detectLanguage(name),
    lineCount,
    content
  }
}

export function readFilePreview(projectPath: string, relativePath: string): FilePreviewData {
  const absolutePath = assertInsideProject(projectPath, relativePath)
  const fileStat = lstatSync(absolutePath)
  return buildFilePreviewData(
    absolutePath,
    relativePath.replace(/\\/g, '/'),
    fileStat.size,
    fileStat.mtimeMs
  )
}

export async function readLocalFilePreview(
  absolutePath: string,
  projectRoot?: string | null
): Promise<FilePreviewData> {
  const raw = absolutePath.trim()
  if (!raw || !isAbsoluteLikePath(raw)) {
    throw new Error('需要提供有效的本地绝对路径')
  }
  const resolvedPath = resolve(raw)
  let fileStat
  try {
    fileStat = await stat(resolvedPath)
  } catch {
    throw new Error(`无法读取本地文件: ${resolvedPath}`)
  }
  if (!fileStat.isFile()) {
    throw new Error(`目标路径不是普通文件: ${resolvedPath}`)
  }

  const { inProject, relativePath } = computeProjectRelative(resolvedPath, projectRoot)
  const displayRelativePath =
    inProject && relativePath ? relativePath : resolvedPath.replace(/\\/g, '/')

  return buildFilePreviewData(resolvedPath, displayRelativePath, fileStat.size, fileStat.mtimeMs)
}
