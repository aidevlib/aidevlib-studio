import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync } from 'node:fs'
import { open, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { ChangedFileStat } from '@aidevlib/agent-chat-engine'
import type {
  GitBranchEntry,
  GitCommitEntry,
  GitCommitFileChange,
  GitFileChange,
  GitStatusSummary
} from '../../shared/ipc-contract'

const execFileAsync = promisify(execFile)

const MAX_DIFF_FILES = 500
const MAX_UNTRACKED_FILES = 200
const MAX_UNTRACKED_FILE_BYTES = 512 * 1024
const MAX_UNTRACKED_LINES = 10_000
const BINARY_PROBE_BYTES = 8 * 1024

async function runGit(cwd: string, args: string[], timeoutMs = 8000): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    maxBuffer: 8 * 1024 * 1024,
    timeout: timeoutMs
  })
  return stdout
}

async function isInsideGitRepo(projectRoot: string): Promise<boolean> {
  if (!projectRoot || !existsSync(projectRoot)) {
    return false
  }
  try {
    const out = await runGit(projectRoot, ['rev-parse', '--is-inside-work-tree'])
    return out.trim() === 'true'
  } catch {
    return false
  }
}

function unquoteGitPath(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\(["\\])/g, '$1')
  }
  return trimmed
}

function parseNumstatOutput(
  raw: string,
  target: Map<string, { additions: number; deletions: number }>
): void {
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    const [addStr, delStr, ...rest] = line.split('\t')
    const filePath = unquoteGitPath(rest.join('\t'))
    if (!filePath) continue
    const add = Number.parseInt(addStr ?? '0', 10)
    const del = Number.parseInt(delStr ?? '0', 10)
    const prev = target.get(filePath) ?? { additions: 0, deletions: 0 }
    target.set(filePath, {
      additions: prev.additions + (Number.isFinite(add) && add > 0 ? add : 0),
      deletions: prev.deletions + (Number.isFinite(del) && del > 0 ? del : 0)
    })
  }
}

async function countUntrackedFileLinesSafely(absPath: string): Promise<number> {
  try {
    const fileStat = await stat(absPath)
    if (!fileStat.isFile() || fileStat.size === 0) {
      return 0
    }
    if (fileStat.size > MAX_UNTRACKED_FILE_BYTES) {
      return 0
    }
    const handle = await open(absPath, 'r')
    try {
      const buffer = Buffer.allocUnsafe(fileStat.size)
      const { bytesRead } = await handle.read(buffer, 0, fileStat.size, 0)
      if (bytesRead === 0) {
        return 0
      }
      const probeLimit = Math.min(bytesRead, BINARY_PROBE_BYTES)
      for (let i = 0; i < probeLimit; i += 1) {
        if (buffer[i] === 0) {
          return 0
        }
      }
      let lines = 0
      for (let i = 0; i < bytesRead; i += 1) {
        if (buffer[i] === 0x0a) {
          lines += 1
          if (lines >= MAX_UNTRACKED_LINES) {
            return MAX_UNTRACKED_LINES
          }
        }
      }
      if (buffer[bytesRead - 1] !== 0x0a) {
        lines += 1
      }
      return Math.min(lines, MAX_UNTRACKED_LINES)
    } finally {
      await handle.close()
    }
  } catch {
    return 0
  }
}

function extractGitErrorMessage(err: unknown): string {
  if (err && typeof err === 'object') {
    const record = err as { stderr?: unknown; stdout?: unknown; message?: unknown }
    if (typeof record.stderr === 'string' && record.stderr.trim()) {
      return record.stderr.trim()
    }
    if (typeof record.stdout === 'string' && record.stdout.trim()) {
      return record.stdout.trim()
    }
    if (typeof record.message === 'string' && record.message.trim()) {
      return record.message.trim()
    }
  }
  return String(err)
}

export async function getGitStatus(projectPath: string): Promise<GitStatusSummary> {
  if (!existsSync(join(projectPath, '.git'))) {
    // Also check if projectPath is inside a parent git repository
    try {
      await runGit(projectPath, ['rev-parse', '--is-inside-work-tree'])
    } catch {
      return { isGitRepo: false, branch: null, ahead: 0, behind: 0, changes: [] }
    }
  }

  try {
    const [porcelain, numstatUnstaged, numstatStaged] = await Promise.all([
      runGit(projectPath, ['status', '--porcelain=v2', '--branch']),
      runGit(projectPath, ['diff', '--numstat']).catch(() => ''),
      runGit(projectPath, ['diff', '--cached', '--numstat']).catch(() => '')
    ])

    const statsMap = new Map<string, { additions: number; deletions: number }>()
    for (const raw of [numstatUnstaged, numstatStaged]) {
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue
        const [addStr, delStr, ...rest] = line.split('\t')
        const filePath = rest.join('\t').trim()
        if (!filePath) continue
        const add = Number.parseInt(addStr ?? '0', 10)
        const del = Number.parseInt(delStr ?? '0', 10)
        const prev = statsMap.get(filePath) ?? { additions: 0, deletions: 0 }
        statsMap.set(filePath, {
          additions: prev.additions + (Number.isFinite(add) ? add : 0),
          deletions: prev.deletions + (Number.isFinite(del) ? del : 0)
        })
      }
    }

    let branch: string | null = null
    let ahead = 0
    let behind = 0
    const changes: GitFileChange[] = []

    for (const line of porcelain.split('\n')) {
      if (line.startsWith('# branch.head ')) {
        const head = line.slice('# branch.head '.length).trim()
        branch = head === '(detached)' ? 'HEAD (detached)' : head
      } else if (line.startsWith('# branch.ab ')) {
        const match = /\+(\d+)\s+-(\d+)/.exec(line)
        if (match) {
          ahead = Number.parseInt(match[1] ?? '0', 10)
          behind = Number.parseInt(match[2] ?? '0', 10)
        }
      } else if (line.startsWith('1 ') || line.startsWith('2 ')) {
        const parts = line.split(' ')
        const xy = parts[1] ?? '..'
        const x = xy[0] ?? '.'
        const y = xy[1] ?? '.'
        const pathField = line.startsWith('2 ')
          ? (line.split('\t')[0]?.split(' ').slice(9).join(' ') ?? '')
          : parts.slice(8).join(' ')
        if (!pathField || pathField.startsWith('.coding/temp/')) continue
        const rawCode = y !== '.' ? y : x
        const status: GitFileChange['status'] =
          rawCode === 'A'
            ? 'A'
            : rawCode === 'D'
              ? 'D'
              : rawCode === 'R'
                ? 'R'
                : 'M'
        const stat = statsMap.get(pathField) ?? { additions: 0, deletions: 0 }
        changes.push({
          path: pathField,
          status,
          staged: x !== '.' && y === '.',
          additions: stat.additions,
          deletions: stat.deletions
        })
      } else if (line.startsWith('? ')) {
        const pathField = line.slice(2).trim()
        if (pathField && !pathField.startsWith('.coding/temp/')) {
          changes.push({
            path: pathField,
            status: 'U',
            staged: false,
            additions: 0,
            deletions: 0
          })
        }
      }
    }

    return { isGitRepo: true, branch, ahead, behind, changes }
  } catch {
    return { isGitRepo: false, branch: null, ahead: 0, behind: 0, changes: [] }
  }
}

export async function listGitBranches(projectPath: string): Promise<GitBranchEntry[]> {
  try {
    const output = await runGit(projectPath, [
      'branch',
      '--format=%(HEAD)\t%(refname:short)'
    ])
    const branches: GitBranchEntry[] = []
    for (const line of output.split('\n')) {
      if (!line.trim()) continue
      const [headMarker, name] = line.split('\t')
      if (!name?.trim()) continue
      branches.push({
        name: name.trim(),
        current: headMarker?.trim() === '*',
        isRemote: false
      })
    }
    return branches
  } catch {
    return []
  }
}

export async function checkoutGitBranch(
  projectPath: string,
  branch: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    await runGit(projectPath, ['checkout', branch])
    return { ok: true }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

export async function getGitDiff(projectPath: string, filePath?: string): Promise<string> {
  try {
    const args = filePath ? ['diff', 'HEAD', '--', filePath] : ['diff', 'HEAD']
    const diff = await runGit(projectPath, args).catch(async () => {
      // Initial repo without HEAD commit
      const fallbackArgs = filePath ? ['diff', '--', filePath] : ['diff']
      return runGit(projectPath, fallbackArgs)
    })
    if (diff.trim().length > 0) {
      return diff.slice(0, 120_000)
    }
    // Untracked file preview
    if (filePath) {
      const untracked = await runGit(projectPath, [
        'diff',
        '--no-index',
        '/dev/null',
        filePath
      ]).catch((err: { stdout?: string }) => err?.stdout ?? '')
      if (untracked.trim().length > 0) {
        return untracked.slice(0, 120_000)
      }
    }
    return ''
  } catch {
    return ''
  }
}

export async function listGitCommits(projectPath: string, limit = 40): Promise<GitCommitEntry[]> {
  try {
    const safeLimit = Math.min(100, Math.max(1, limit))
    const raw = await runGit(projectPath, [
      'log',
      `-n`,
      String(safeLimit),
      '--format=%H%x1f%h%x1f%s%x1f%an%x1f%ar%x1f%aI'
    ])
    const commits: GitCommitEntry[] = []
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue
      const [hash, shortHash, subject, author, relativeTime, dateIso] = line.split('\x1f')
      if (!hash || !shortHash) continue
      commits.push({
        hash,
        shortHash,
        subject: subject ?? '',
        author: author ?? '',
        relativeTime: relativeTime ?? '',
        dateIso: dateIso ?? ''
      })
    }
    return commits
  } catch {
    return []
  }
}

export async function getGitCommitFiles(
  projectPath: string,
  hash: string
): Promise<GitCommitFileChange[]> {
  try {
    const [statusRaw, numstatRaw] = await Promise.all([
      runGit(projectPath, ['show', '--name-status', '--format=', hash]),
      runGit(projectPath, ['show', '--numstat', '--format=', hash]).catch(() => '')
    ])
    const statsMap = new Map<string, { additions: number; deletions: number }>()
    for (const line of numstatRaw.split('\n')) {
      if (!line.trim()) continue
      const [addStr, delStr, ...rest] = line.split('\t')
      const pathField = rest.join('\t').trim()
      if (!pathField) continue
      const additions = Number.parseInt(addStr ?? '0', 10)
      const deletions = Number.parseInt(delStr ?? '0', 10)
      statsMap.set(pathField, {
        additions: Number.isFinite(additions) ? additions : 0,
        deletions: Number.isFinite(deletions) ? deletions : 0
      })
    }

    const files: GitCommitFileChange[] = []
    for (const line of statusRaw.split('\n')) {
      if (!line.trim()) continue
      const parts = line.split('\t')
      const code = (parts[0] ?? 'M')[0] ?? 'M'
      const filePath = (parts[parts.length - 1] ?? '').trim()
      if (!filePath) continue
      const status: GitCommitFileChange['status'] =
        code === 'A' ? 'A' : code === 'D' ? 'D' : code === 'R' ? 'R' : 'M'
      const stat = statsMap.get(filePath) ?? { additions: 0, deletions: 0 }
      files.push({
        path: filePath,
        status,
        additions: stat.additions,
        deletions: stat.deletions
      })
    }
    return files
  } catch {
    return []
  }
}

export async function getGitCommitDiff(
  projectPath: string,
  hash: string,
  filePath?: string
): Promise<string> {
  try {
    const args = filePath
      ? ['show', '--format=', hash, '--', filePath]
      : ['show', '--format=', hash]
    const diff = await runGit(projectPath, args)
    return diff.slice(0, 120_000)
  } catch {
    return ''
  }
}

/**
 * Returns the current HEAD commit hash, or `null` if the directory is not a Git repository
 * or has no commits yet. Never throws.
 */
export async function getHeadCommit(projectRoot: string): Promise<string | null> {
  if (!projectRoot || !existsSync(projectRoot)) {
    return null
  }
  try {
    const out = await runGit(projectRoot, ['rev-parse', 'HEAD'])
    const hash = out.trim()
    return hash.length > 0 ? hash : null
  } catch {
    return null
  }
}

/**
 * Collects working-tree diff stats against `baseCommit` (or `HEAD`), PLUS untracked files
 * via `git status --porcelain` with safely capped line counting. Never throws on non-git folders.
 */
export async function getWorkingDiffStats(
  projectRoot: string,
  baseCommit?: string | null
): Promise<ChangedFileStat[]> {
  if (!(await isInsideGitRepo(projectRoot))) {
    return []
  }

  try {
    const statsMap = new Map<string, { additions: number; deletions: number }>()
    const trimmedBase = baseCommit?.trim() || null
    let diffOutput: string | null = null

    if (trimmedBase) {
      diffOutput = await runGit(projectRoot, [
        '-c',
        'core.quotepath=false',
        'diff',
        '--numstat',
        '--no-renames',
        trimmedBase
      ]).catch(() => null)
    }

    if (diffOutput === null) {
      diffOutput = await runGit(projectRoot, [
        '-c',
        'core.quotepath=false',
        'diff',
        '--numstat',
        '--no-renames',
        'HEAD'
      ]).catch(() => null)
    }

    if (diffOutput !== null) {
      parseNumstatOutput(diffOutput, statsMap)
    } else {
      // Initial repository with unborn HEAD: merge unstaged + staged numstat
      const [unstaged, staged] = await Promise.all([
        runGit(projectRoot, [
          '-c',
          'core.quotepath=false',
          'diff',
          '--numstat',
          '--no-renames'
        ]).catch(() => ''),
        runGit(projectRoot, [
          '-c',
          'core.quotepath=false',
          'diff',
          '--cached',
          '--numstat',
          '--no-renames'
        ]).catch(() => '')
      ])
      parseNumstatOutput(unstaged, statsMap)
      parseNumstatOutput(staged, statsMap)
    }

    // Collect untracked files so newly created files appear in changedFilesJson
    const [porcelain, topLevelRaw] = await Promise.all([
      runGit(projectRoot, ['-c', 'core.quotepath=false', 'status', '--porcelain=v1', '-uall']).catch(
        () => ''
      ),
      runGit(projectRoot, ['rev-parse', '--show-toplevel']).catch(() => '')
    ])
    const repoTopLevel = topLevelRaw.trim() || projectRoot

    const untrackedPaths: string[] = []
    for (const line of porcelain.split('\n')) {
      if (!line.startsWith('?? ')) continue
      const relPath = unquoteGitPath(line.slice(3))
      if (!relPath || relPath.endsWith('/') || statsMap.has(relPath)) continue
      untrackedPaths.push(relPath)
      if (untrackedPaths.length >= MAX_UNTRACKED_FILES) break
    }

    const untrackedLineCounts = await Promise.all(
      untrackedPaths.map((relPath) => countUntrackedFileLinesSafely(join(repoTopLevel, relPath)))
    )

    for (let i = 0; i < untrackedPaths.length; i += 1) {
      const relPath = untrackedPaths[i]
      if (!relPath || statsMap.has(relPath)) continue
      statsMap.set(relPath, {
        additions: untrackedLineCounts[i] ?? 0,
        deletions: 0
      })
    }

    const results: ChangedFileStat[] = []
    for (const [path, stat] of statsMap.entries()) {
      results.push({
        path,
        additions: stat.additions,
        deletions: stat.deletions
      })
      if (results.length >= MAX_DIFF_FILES) break
    }

    results.sort((a, b) => a.path.localeCompare(b.path))
    return results
  } catch {
    return []
  }
}

/**
 * Truncates a multi-line patch to `maxLines`, appending a `…(truncated N lines)` marker.
 */
export function truncatePatchLines(patch: string, maxLines: number): string {
  if (maxLines <= 0) return ''
  const lines = patch.replace(/\s+$/, '').split('\n')
  if (lines.length <= maxLines) return lines.join('\n')
  const kept = lines.slice(0, maxLines)
  return `${kept.join('\n')}\n…(truncated ${lines.length - maxLines} lines)`
}

/**
 * Returns a size-capped unified diff for `files` against `baseCommit` (or HEAD). Untracked files
 * are rendered as `+++ new file` headers with their first lines. Returns '' outside git repos or
 * when `files` is empty. Never throws.
 */
export async function getWorkingDiffPatch(
  projectRoot: string,
  baseCommit: string | null,
  files: readonly string[],
  maxLines: number,
  options?: { fullUntracked?: boolean }
): Promise<string> {
  if (files.length === 0 || maxLines <= 0) return ''
  if (!(await isInsideGitRepo(projectRoot))) return ''
  try {
    const base = baseCommit?.trim() || 'HEAD'
    const tracked = await runGit(projectRoot, [
      '-c',
      'core.quotepath=false',
      'diff',
      '--no-renames',
      '--no-color',
      base,
      '--',
      ...files
    ]).catch(() => '')

    const porcelain = await runGit(projectRoot, [
      '-c',
      'core.quotepath=false',
      'status',
      '--porcelain=v1',
      '-uall',
      '--',
      ...files
    ]).catch(() => '')
    const topLevel =
      (await runGit(projectRoot, ['rev-parse', '--show-toplevel']).catch(() => '')).trim() ||
      projectRoot

    const untrackedSections: string[] = []
    for (const line of porcelain.split('\n')) {
      if (!line.startsWith('?? ')) continue
      const relPath = unquoteGitPath(line.slice(3))
      if (!relPath || relPath.endsWith('/')) continue
      try {
        const info = await stat(join(topLevel, relPath))
        if (!info.isFile()) continue
        if (info.size > MAX_UNTRACKED_FILE_BYTES) {
          if (options?.fullUntracked) {
            untrackedSections.push(`+++ new file: ${relPath}（文件过大，未包含内容）`)
          }
          continue
        }
        const handle = await open(join(topLevel, relPath), 'r')
        try {
          const readBytes = options?.fullUntracked ? info.size : Math.min(info.size, 16 * 1024)
          const buf = Buffer.alloc(readBytes)
          if (readBytes > 0) {
            await handle.read(buf, 0, buf.length, 0)
          }
          if (buf.includes(0)) continue
          const allLines = buf.toString('utf8').split('\n')
          const lines = options?.fullUntracked ? allLines : allLines.slice(0, 40)
          untrackedSections.push(
            [`+++ new file: ${relPath}`, ...lines.map((l) => `+${l}`)].join('\n')
          )
        } finally {
          await handle.close()
        }
      } catch {
        // Skip unreadable untracked files
      }
    }

    const combined = [tracked.trim(), ...untrackedSections].filter(Boolean).join('\n')
    return truncatePatchLines(combined, maxLines)
  } catch {
    return ''
  }
}

/**
 * Stages all project changes (`git add -A`), commits with the provided non-empty message,
 * and returns the resulting HEAD commit hash. Never throws.
 */
export async function commitProjectChanges(
  projectRoot: string,
  message: string
): Promise<{ ok: boolean; commitHash?: string; error?: string }> {
  const trimmedMessage = message.trim()
  if (!trimmedMessage) {
    return { ok: false, error: 'Commit message cannot be empty' }
  }

  if (!(await isInsideGitRepo(projectRoot))) {
    return { ok: false, error: 'Directory is not a Git repository' }
  }

  try {
    await runGit(projectRoot, ['add', '-A'], 15_000)

    const statusOut = await runGit(projectRoot, ['status', '--porcelain=v1'])
    if (!statusOut.trim()) {
      return { ok: false, error: 'No changes to commit' }
    }

    await runGit(projectRoot, ['commit', '-m', trimmedMessage], 30_000)
    const commitHash = await getHeadCommit(projectRoot)
    return {
      ok: true,
      ...(commitHash ? { commitHash } : {})
    }
  } catch (err) {
    return {
      ok: false,
      error: extractGitErrorMessage(err)
    }
  }
}
