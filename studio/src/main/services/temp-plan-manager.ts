import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rmdir, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'

export const TEMP_ROOT_DIR = '.coding/temp'
export const TEMP_IMPL_PLAN_DIR = '.coding/temp/impl-plan'

export interface TempPlanPaths {
  slug: string
  implPath: string
  testPath: string
  contextPath: string
  diffPath?: string
}

function normalizeRel(relPath: string): string {
  return relPath.trim().replace(/\\/g, '/').replace(/^\.\//, '')
}

export function isTempPlanPath(relPath: string): boolean {
  const normalized = normalizeRel(relPath)
  return normalized === TEMP_ROOT_DIR || normalized.startsWith(`${TEMP_ROOT_DIR}/`)
}

function sanitizeSlug(raw: string): string {
  const ascii = raw
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return ascii || 'task-plan'
}

function resolveInsideTemp(projectRoot: string, relPath: string): string {
  const normalized = normalizeRel(relPath)
  if (!isTempPlanPath(normalized) || normalized.includes('..') || isAbsolute(normalized)) {
    throw new Error(`Refusing temp plan operation outside ${TEMP_ROOT_DIR}/: ${relPath}`)
  }
  const absRoot = resolve(projectRoot)
  const absTempRoot = resolve(absRoot, TEMP_ROOT_DIR)
  const target = resolve(absRoot, normalized)
  const relFromTemp = relative(absTempRoot, target)
  if (relFromTemp.startsWith('..') || isAbsolute(relFromTemp)) {
    throw new Error(`Refusing temp plan path traversal: ${relPath}`)
  }
  return target
}

async function resolveGitInfoExcludePath(projectRoot: string): Promise<string | null> {
  const dotGit = join(projectRoot, '.git')
  if (!existsSync(dotGit)) return null
  try {
    // Standard git directory
    const directInfo = join(dotGit, 'info', 'exclude')
    if (existsSync(join(dotGit, 'info')) || existsSync(join(dotGit, 'HEAD'))) {
      return directInfo
    }
    // Worktree / submodule `.git` file pointing to `gitdir: <path>`
    const pointer = await readFile(dotGit, 'utf8')
    const match = /^gitdir:\s*(.+)$/im.exec(pointer)
    if (!match?.[1]) return null
    const gitDir = resolve(projectRoot, match[1].trim())
    const commonDirFile = join(gitDir, 'commondir')
    const targetGitDir = existsSync(commonDirFile)
      ? resolve(gitDir, (await readFile(commonDirFile, 'utf8')).trim())
      : gitDir
    return join(targetGitDir, 'info', 'exclude')
  } catch {
    return null
  }
}

/**
 * Idempotently adds `.coding/temp/` to local `.git/info/exclude` without touching tracked `.gitignore`.
 */
export async function ensureTempDirGitExcluded(projectRoot: string): Promise<void> {
  const excludePath = await resolveGitInfoExcludePath(projectRoot)
  if (!excludePath) return
  try {
    await mkdir(dirname(excludePath), { recursive: true })
    const existing = existsSync(excludePath) ? await readFile(excludePath, 'utf8') : ''
    const hasEntry = existing
      .split(/\r?\n/)
      .some((line) => line.trim() === '.coding/temp/' || line.trim() === '.coding/temp')
    if (hasEntry) return
    const sep = existing.length === 0 || existing.endsWith('\n') ? '' : '\n'
    await writeFile(excludePath, `${existing}${sep}.coding/temp/\n`, 'utf8')
  } catch {
    // Non-fatal: git-lite-service and orchestrator diff filters also ignore `.coding/temp/`.
  }
}

export async function allocateTempPlanPaths(
  projectRoot: string,
  rawSlug: string
): Promise<TempPlanPaths> {
  const baseSlug = sanitizeSlug(rawSlug)
  const dirAbs = resolve(projectRoot, TEMP_IMPL_PLAN_DIR)
  await mkdir(dirAbs, { recursive: true })
  await ensureTempDirGitExcluded(projectRoot)

  for (let i = 1; i <= 50; i += 1) {
    const slug = i === 1 ? baseSlug : `${baseSlug}-${i}`
    const implAbs = join(dirAbs, `${slug}.md`)
    const testAbs = join(dirAbs, `${slug}.test.md`)
    const contextAbs = join(dirAbs, `${slug}.context.md`)
    const diffAbs = join(dirAbs, `${slug}.diff`)
    if (
      !existsSync(implAbs) &&
      !existsSync(testAbs) &&
      !existsSync(contextAbs) &&
      !existsSync(diffAbs)
    ) {
      return {
        slug,
        implPath: `${TEMP_IMPL_PLAN_DIR}/${slug}.md`,
        testPath: `${TEMP_IMPL_PLAN_DIR}/${slug}.test.md`,
        contextPath: `${TEMP_IMPL_PLAN_DIR}/${slug}.context.md`,
        diffPath: `${TEMP_IMPL_PLAN_DIR}/${slug}.diff`
      }
    }
  }

  const fallback = `${baseSlug}-${Date.now()}`
  return {
    slug: fallback,
    implPath: `${TEMP_IMPL_PLAN_DIR}/${fallback}.md`,
    testPath: `${TEMP_IMPL_PLAN_DIR}/${fallback}.test.md`,
    contextPath: `${TEMP_IMPL_PLAN_DIR}/${fallback}.context.md`,
    diffPath: `${TEMP_IMPL_PLAN_DIR}/${fallback}.diff`
  }
}

export async function writeTempPlanFile(
  projectRoot: string,
  relPath: string,
  content: string
): Promise<string> {
  const absPath = resolveInsideTemp(projectRoot, relPath)
  await mkdir(dirname(absPath), { recursive: true })
  await ensureTempDirGitExcluded(projectRoot)
  await writeFile(absPath, content, 'utf8')
  return absPath
}

async function removeDirIfEmpty(dirAbs: string): Promise<void> {
  try {
    const entries = await readdir(dirAbs)
    if (entries.length === 0) {
      await rmdir(dirAbs)
    }
  } catch {
    // Ignore missing or non-empty dirs
  }
}

export async function cleanupTempPlanFiles(
  projectRoot: string,
  paths: readonly (string | null | undefined)[]
): Promise<{ deleted: string[] }> {
  const deleted: string[] = []
  const seen = new Set<string>()
  for (const raw of paths) {
    if (!raw || !raw.trim()) continue
    const normalized = normalizeRel(raw)
    if (seen.has(normalized)) continue
    seen.add(normalized)
    if (!isTempPlanPath(normalized)) continue
    try {
      const absPath = resolveInsideTemp(projectRoot, normalized)
      if (!existsSync(absPath)) continue
      await unlink(absPath)
      deleted.push(normalized)
    } catch {
      // Skip invalid or already-removed paths safely
    }
  }

  if (deleted.length > 0) {
    await removeDirIfEmpty(resolve(projectRoot, TEMP_IMPL_PLAN_DIR))
    await removeDirIfEmpty(resolve(projectRoot, TEMP_ROOT_DIR))
  }

  return { deleted }
}

export function countPlanChecklistProgress(markdown: string): { done: number; total: number } {
  let done = 0
  let total = 0
  for (const line of markdown.split(/\r?\n/)) {
    const m = /^\s*[-*]\s+\[([ xX])\]\s+\S/.exec(line)
    if (!m?.[1]) continue
    total += 1
    if (m[1].toLowerCase() === 'x') done += 1
  }
  return { done, total }
}

export function buildPlanSummaryCardContent(args: {
  title: string
  implPath: string
  totalTasks: number
  doneTasks?: number
  summaryLines?: readonly string[]
  contextPath?: string | null
  testPath?: string | null
  prefixTag?: string
  planLabel?: string
}): string {
  const doneTasks = args.doneTasks ?? 0
  const planLabel = args.planLabel ?? '临时计划'
  const lines: string[] = [
    `${args.prefixTag ? `${args.prefixTag} ` : ''}**${args.title}**`,
    `${planLabel}：\`${args.implPath}\`（进度 ${doneTasks}/${args.totalTasks}）`
  ]
  if (args.contextPath) {
    lines.push(`任务上下文包：\`${args.contextPath}\``)
  }
  if (args.testPath) {
    lines.push(`测试计划：\`${args.testPath}\``)
  }
  const summary = (args.summaryLines ?? [])
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 4)
  if (summary.length > 0) {
    lines.push(...summary.map((s) => `- ${s.length > 140 ? `${s.slice(0, 139)}…` : s}`))
  }
  return lines.join('\n')
}
