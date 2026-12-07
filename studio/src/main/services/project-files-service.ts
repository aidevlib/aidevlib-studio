import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readdirSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import type { ProjectFileEntry } from '../../shared/ipc-contract'

const execFileAsync = promisify(execFile)

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'out',
  'build',
  '.next',
  '.turbo',
  'target',
  '__pycache__',
  '.venv'
])

const CACHE_TTL_MS = 15_000
const fileListCache = new Map<string, { files: ProjectFileEntry[]; fetchedAt: number }>()

function toEntry(relativePath: string): ProjectFileEntry {
  const normalized = relativePath.replace(/\\/g, '/')
  const dir = dirname(normalized)
  return {
    relativePath: normalized,
    name: basename(normalized),
    directory: dir === '.' ? '' : dir
  }
}

function walkDirectoryFallback(rootPath: string, maxFiles = 2000): ProjectFileEntry[] {
  const results: ProjectFileEntry[] = []
  const queue: Array<{ dir: string; depth: number }> = [{ dir: rootPath, depth: 0 }]

  while (queue.length > 0 && results.length < maxFiles) {
    const current = queue.shift()!
    if (current.depth > 6) continue
    let entries
    try {
      entries = readdirSync(current.dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (results.length >= maxFiles) break
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name) && !entry.name.startsWith('.')) {
          queue.push({ dir: join(current.dir, entry.name), depth: current.depth + 1 })
        }
      } else if (entry.isFile()) {
        results.push(toEntry(relative(rootPath, join(current.dir, entry.name))))
      }
    }
  }
  return results
}

async function listAllProjectFiles(projectPath: string): Promise<ProjectFileEntry[]> {
  const cached = fileListCache.get(projectPath)
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.files
  }

  let files: ProjectFileEntry[]
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['ls-files', '--cached', '--others', '--exclude-standard'],
      { cwd: projectPath, maxBuffer: 8 * 1024 * 1024, timeout: 4000 }
    )
    files = stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 5000)
      .map(toEntry)
  } catch {
    files = walkDirectoryFallback(projectPath)
  }

  fileListCache.set(projectPath, { files, fetchedAt: Date.now() })
  return files
}

export async function searchProjectFiles(
  projectPath: string,
  query: string
): Promise<ProjectFileEntry[]> {
  const all = await listAllProjectFiles(projectPath)
  const q = query.trim().toLowerCase()
  if (!q) {
    return all.slice(0, 30)
  }

  const scored: Array<{ entry: ProjectFileEntry; score: number }> = []
  for (const entry of all) {
    const lowerPath = entry.relativePath.toLowerCase()
    const lowerName = entry.name.toLowerCase()
    if (lowerName === q) {
      scored.push({ entry, score: 100 })
    } else if (lowerName.startsWith(q)) {
      scored.push({ entry, score: 80 })
    } else if (lowerName.includes(q)) {
      scored.push({ entry, score: 60 })
    } else if (lowerPath.includes(q)) {
      scored.push({ entry, score: 40 })
    }
  }

  scored.sort((a, b) => b.score - a.score || a.entry.relativePath.length - b.entry.relativePath.length)
  return scored.slice(0, 30).map((s) => s.entry)
}
