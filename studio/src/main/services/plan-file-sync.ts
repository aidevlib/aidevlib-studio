import { randomUUID } from 'node:crypto'
import { watch, type FSWatcher } from 'node:fs'
import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  computeContentHash,
  computeFencedLineMask,
  detectPlanBundleForFile,
  normalizeTitleForMatch,
  parsePlanBundle,
  parsePlanMarkdown,
  resolveInRepo,
  type ParsedPlanDocument,
  type ParsedPlanTask,
  type PlanTaskPriority,
  type PlanTaskStatus
} from './plan-importer'

export type PlanStatus = 'draft' | 'active' | 'done' | 'archived'
export type WorkItemKind = 'task' | 'feature' | 'bug'
export type WorkItemStepSourceMarker = 'manual' | 'file_sync' | 'agent_mcp'
export type CheckboxState = 'todo' | 'in_progress' | 'done'
export type MaybePromise<T> = T | Promise<T>

export interface PlanSyncProject {
  id: string
  rootPath: string
}

export interface PlanSyncPlanRecord {
  id: string
  projectId: string
  code: string
  title: string
  goal: string
  status: PlanStatus
  sourcePath: string | null
  contentHash: string
  lastSyncedAt: number | null
  sortOrder?: number
  createdAt?: number
  updatedAt?: number
}

export interface PlanSyncWorkItemStepRecord {
  id: string
  workItemId: string
  title: string
  isDone: boolean
  sourceMarker: WorkItemStepSourceMarker
  sourceLine: number | null
  sortOrder: number
  updatedAt?: number
}

export interface PlanSyncWorkItemRecord {
  id: string
  projectId: string
  planId: string | null
  parentId?: string | null
  code: string
  kind: WorkItemKind
  title: string
  descriptionMd: string
  acceptanceMd: string
  status: PlanTaskStatus
  priority: PlanTaskPriority
  moduleTag: string
  metaJson: string
  sortOrder: number
  steps?: PlanSyncWorkItemStepRecord[]
}

export interface CreatePlanInput {
  projectId: string
  code?: string
  title: string
  goal?: string
  status?: PlanStatus
  sourcePath?: string | null
  contentHash?: string
  lastSyncedAt?: number | null
  sortOrder?: number
}

export interface UpdatePlanPatch {
  title?: string
  goal?: string
  status?: PlanStatus
  sourcePath?: string | null
  contentHash?: string
  lastSyncedAt?: number | null
  sortOrder?: number
}

export interface CreateWorkItemInput {
  projectId: string
  planId?: string | null
  parentId?: string | null
  code?: string
  kind: WorkItemKind
  title: string
  descriptionMd?: string
  acceptanceMd?: string
  status?: PlanTaskStatus
  priority?: PlanTaskPriority
  moduleTag?: string
  metaJson?: string
  sortOrder?: number
}

export interface UpdateWorkItemPatch {
  title?: string
  descriptionMd?: string
  acceptanceMd?: string
  status?: PlanTaskStatus
  priority?: PlanTaskPriority
  moduleTag?: string
  metaJson?: string
  sortOrder?: number
}

export interface CreateWorkItemStepInput {
  workItemId: string
  title: string
  isDone?: boolean
  sourceMarker?: WorkItemStepSourceMarker
  sourceLine?: number | null
  sortOrder?: number
}

export interface UpdateWorkItemStepPatch {
  title?: string
  isDone?: boolean
  sourceMarker?: WorkItemStepSourceMarker
  sourceLine?: number | null
  sortOrder?: number
}

export interface PlanSyncRepository {
  getProject(projectId: string): MaybePromise<PlanSyncProject | null>
  listPlans(projectId: string): MaybePromise<PlanSyncPlanRecord[]>
  getPlan(planId: string): MaybePromise<PlanSyncPlanRecord | null>
  getPlanBySourcePath(projectId: string, sourcePath: string): MaybePromise<PlanSyncPlanRecord | null>
  createPlan(input: CreatePlanInput): MaybePromise<PlanSyncPlanRecord>
  updatePlan(planId: string, patch: UpdatePlanPatch): MaybePromise<PlanSyncPlanRecord | null>
  listWorkItemsByPlan(projectId: string, planId: string): MaybePromise<PlanSyncWorkItemRecord[]>
  listWorkItemsByProject?(projectId: string): MaybePromise<PlanSyncWorkItemRecord[]>
  createWorkItem(input: CreateWorkItemInput): MaybePromise<PlanSyncWorkItemRecord>
  updateWorkItem(workItemId: string, patch: UpdateWorkItemPatch): MaybePromise<PlanSyncWorkItemRecord | null>
  createWorkItemStep(input: CreateWorkItemStepInput): MaybePromise<PlanSyncWorkItemStepRecord>
  updateWorkItemStep(
    stepId: string,
    patch: UpdateWorkItemStepPatch
  ): MaybePromise<PlanSyncWorkItemStepRecord | null>
}

export interface PlanSyncedEvent {
  projectId: string
  planId: string
  direction: 'file_to_db' | 'db_to_file'
}

export interface PlanFileSyncServiceOptions {
  repo: PlanSyncRepository
  onSynced?: (event: PlanSyncedEvent) => void
  /** Anti-loop TTL in milliseconds for self-written content hashes (default: 3000ms). */
  selfWriteTtlMs?: number
  /** Per-file debounce window in milliseconds for `fs.watch` (default: 400ms). */
  watchDebounceMs?: number
}

export interface ImportPlanOptions {
  code?: string
  title?: string
  parentWorkItemId?: string | null
  planId?: string | null
}

export interface SyncPlanFromFileOptions {
  force?: boolean
  ignoreSelfWriteCache?: boolean
  parentWorkItemId?: string | null
}

export interface PlanSyncResult {
  plan: PlanSyncPlanRecord
  direction: 'file_to_db'
  skipped: boolean
  skipReason?: 'self_write' | 'unchanged' | 'missing_file' | 'no_source_path'
  contentHash: string
  addedTasks: number
  updatedTasks: number
  addedSteps: number
  updatedSteps: number
  orphanedTaskIds: string[]
}

export interface WriteStepStateInput {
  projectId: string
  planId: string
  workItemId?: string
  stepId?: string
  stepTitle?: string
  sourceLine?: number | null
  isDone?: boolean
  state?: CheckboxState
}

export interface WriteStepStateResult {
  updated: boolean
  reason?: 'no_source_path' | 'missing_file' | 'step_not_found' | 'unchanged'
  matchedLine: number | null
  contentHash: string
}

export interface WriteWorkItemStatusInput {
  projectId: string
  planId: string
  workItemId: string
  status: PlanTaskStatus
}

export interface WriteWorkItemStatusResult {
  updated: boolean
  reason?: 'no_source_path' | 'missing_file' | 'work_item_not_found' | 'unchanged'
  updatedLines: number[]
  contentHash: string
}

const DEFAULT_SELF_WRITE_TTL_MS = 3000
const DEFAULT_WATCH_DEBOUNCE_MS = 400
const CHECKBOX_LINE_RE = /^(\s*[-*+]\s+\[)([ xX/])(\]\s+)(.*)$/
const LEADING_STEP_CODE_RE =
  /^((?:T|WP|F|B)[-_]?\d+(?:\.\d+)?|[A-Za-z]\d+(?:\.\d+)?)(?:\s*[:：.\-–—]\s*|\s+|(?=[（(【[]))(.+)$/i

interface WatchedPlanTarget {
  projectId: string
  planId: string
  absPath: string
  fileNameNfc: string
}

interface ProjectWatchState {
  watchers: FSWatcher[]
  timers: Map<string, ReturnType<typeof setTimeout>>
}

function normalizeRelPath(relPath: string): string {
  return relPath.trim().replaceAll('\\', '/').replace(/^\.\//, '')
}

function buildTaskMetaJson(
  parsedTask: ParsedPlanTask,
  existingMeta?: Record<string, unknown>,
  parentWorkItemId?: string | null
): { metaJson: string; changed: boolean } {
  const base: Record<string, unknown> = existingMeta ? { ...existingMeta } : {}
  const prevSerialized = existingMeta ? JSON.stringify(existingMeta) : ''

  base.sourceLine = parsedTask.sourceLine
  if (parentWorkItemId && !base.requirementWorkItemId) {
    base.requirementWorkItemId = parentWorkItemId
  }
  const trimmedCode = parsedTask.code?.trim()
  if (trimmedCode) {
    base.sourceCode = trimmedCode
  } else if ('sourceCode' in base) {
    delete base.sourceCode
  }
  if (base.orphaned === true) {
    delete base.orphaned
  }

  const optionalArrayFields = [
    ['dependsOn', parsedTask.dependsOn],
    ['smokeAcs', parsedTask.smokeAcs],
    ['modifyFiles', parsedTask.modifyFiles],
    ['createFiles', parsedTask.createFiles],
    ['refFiles', parsedTask.refFiles]
  ] as const

  for (const [key, val] of optionalArrayFields) {
    if (val && val.length > 0) {
      base[key] = val
    } else if (key in base) {
      delete base[key]
    }
  }

  if (parsedTask.outOfScope) {
    base.outOfScope = parsedTask.outOfScope
  } else if ('outOfScope' in base) {
    delete base.outOfScope
  }

  if (parsedTask.basis) {
    base.basis = parsedTask.basis
  } else if ('basis' in base) {
    delete base.basis
  }

  if (parsedTask.owner) {
    base.owner = parsedTask.owner
  } else if ('owner' in base) {
    delete base.owner
  }

  const nextSerialized = JSON.stringify(base)
  return {
    metaJson: nextSerialized,
    changed: nextSerialized !== prevSerialized
  }
}

function parseMetaJson(metaJson: string | undefined): Record<string, unknown> {
  if (!metaJson) return {}
  try {
    const parsed: unknown = JSON.parse(metaJson)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { ...(parsed as Record<string, unknown>) }
    }
  } catch {
    // Ignore malformed metadata JSON
  }
  return {}
}

function getSourceLineFromMeta(metaJson: string | undefined): number | null {
  const meta = parseMetaJson(metaJson)
  const raw = meta.sourceLine
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 ? raw : null
}

function getSourceCodeFromMeta(metaJson: string | undefined): string | null {
  const meta = parseMetaJson(metaJson)
  const raw = meta.sourceCode
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null
}

function dedupeCode(base: string, existingCodes: Iterable<string>): string {
  const clean = base.trim()
  if (!clean) return clean
  const used = new Set<string>()
  for (const item of existingCodes) {
    const k = item.trim().toUpperCase()
    if (k) used.add(k)
  }
  if (!used.has(clean.toUpperCase())) return clean
  let suffix = 2
  while (used.has(`${clean}-${suffix}`.toUpperCase())) {
    suffix += 1
  }
  return `${clean}-${suffix}`
}

function inferInitialPlanStatus(
  frontmatterStatus: string | undefined,
  tasks: readonly ParsedPlanTask[]
): PlanStatus {
  const fm = frontmatterStatus?.trim().toLowerCase()
  if (fm === 'draft' || fm === 'active' || fm === 'done' || fm === 'archived') {
    return fm
  }
  if (tasks.length > 0 && tasks.every((t) => t.status === 'done')) {
    return 'done'
  }
  return 'active'
}

function checkboxMarkerForState(state: CheckboxState): ' ' | '/' | 'x' {
  if (state === 'done') return 'x'
  if (state === 'in_progress') return '/'
  return ' '
}

function extractCheckboxLineNorms(line: string): { fullNorm: string; strippedNorm: string } | null {
  const match = line.match(CHECKBOX_LINE_RE)
  if (!match) return null
  const rawBody = match[4] ?? ''
  const fullNorm = normalizeTitleForMatch(rawBody)
  const codeMatch = rawBody.trim().match(LEADING_STEP_CODE_RE)
  const strippedNorm = codeMatch ? normalizeTitleForMatch(codeMatch[2]) : fullNorm
  return { fullNorm, strippedNorm }
}

function lineMatchesNormalizedTitle(line: string, targetNorm: string): boolean {
  if (!targetNorm) return false
  const norms = extractCheckboxLineNorms(line)
  if (!norms) return false
  return norms.strippedNorm === targetNorm || norms.fullNorm === targetNorm
}

/**
 * Splits text into `[line0, sep0, line1, sep1, ...]` so individual lines can be
 * replaced surgically while preserving exact CRLF/LF endings and every untouched byte.
 */
function splitPreservingEol(content: string): { parts: string[]; lines: string[] } {
  const parts = content.split(/(\r?\n)/)
  const lines: string[] = []
  for (let i = 0; i < parts.length; i += 2) {
    lines.push(parts[i] ?? '')
  }
  return { parts, lines }
}

function replaceCheckboxMarkerOnLine(line: string, nextMarker: ' ' | '/' | 'x'): string | null {
  const match = line.match(CHECKBOX_LINE_RE)
  if (!match) return null
  const currentMarker = match[2] === 'X' ? 'x' : match[2]
  if (currentMarker === nextMarker) {
    return null
  }
  return `${match[1]}${nextMarker}${match[3]}${match[4]}`
}

function locateCheckboxLineIndex(
  lines: readonly string[],
  fenceMask: readonly boolean[],
  target: {
    title: string
    code?: string
    sourceLine?: number | null
    preferredRange?: { startIdx: number; endIdx: number }
  }
): number | null {
  const targetNorm = normalizeTitleForMatch(target.title)
  const codeWithTitleNorm = target.code
    ? normalizeTitleForMatch(`${target.code} ${target.title}`)
    : ''

  const matchesExact = (idx: number): boolean => {
    if (idx < 0 || idx >= lines.length || fenceMask[idx]) return false
    const line = lines[idx] ?? ''
    if (lineMatchesNormalizedTitle(line, targetNorm)) return true
    if (codeWithTitleNorm && lineMatchesNormalizedTitle(line, codeWithTitleNorm)) return true
    return false
  }

  // 1. Direct sourceLine verification
  if (target.sourceLine != null && target.sourceLine >= 1) {
    const idx = target.sourceLine - 1
    if (matchesExact(idx)) {
      return idx
    }
  }

  // 2. Fallback: exact normalized checkbox match outside fenced code blocks
  const exactHits: number[] = []
  for (let i = 0; i < lines.length; i++) {
    if (matchesExact(i)) {
      exactHits.push(i)
    }
  }

  if (exactHits.length === 1) {
    return exactHits[0]!
  }

  if (exactHits.length > 1) {
    // Prefer a match inside the parent work item's line range when available
    if (target.preferredRange) {
      const { startIdx, endIdx } = target.preferredRange
      const inRange = exactHits.filter((idx) => idx >= startIdx && idx < endIdx)
      if (inRange.length === 1) {
        return inRange[0]!
      }
      if (inRange.length > 1 && target.sourceLine != null) {
        const hintIdx = target.sourceLine - 1
        inRange.sort((a, b) => Math.abs(a - hintIdx) - Math.abs(b - hintIdx))
        return inRange[0]!
      }
      if (inRange.length > 0) {
        return inRange[0]!
      }
    }

    if (target.sourceLine != null) {
      const hintIdx = target.sourceLine - 1
      exactHits.sort((a, b) => Math.abs(a - hintIdx) - Math.abs(b - hintIdx))
      return exactHits[0]!
    }
    return exactHits[0]!
  }

  // 3. Secondary fallback: unique normalized containment match (length >= 6) outside code blocks
  if (targetNorm.length >= 6) {
    const fuzzyHits: number[] = []
    for (let i = 0; i < lines.length; i++) {
      if (fenceMask[i]) continue
      const norms = extractCheckboxLineNorms(lines[i] ?? '')
      if (!norms) continue
      const candidate = norms.strippedNorm
      if (
        candidate.length >= 6 &&
        (candidate.includes(targetNorm) || targetNorm.includes(candidate))
      ) {
        fuzzyHits.push(i)
      }
    }
    if (fuzzyHits.length === 1) {
      return fuzzyHits[0]!
    }
  }

  return null
}

function updateFrontmatterStatusLine(lines: readonly string[], nextStatus: PlanStatus): {
  lineIdx: number
  nextLine: string
} | null {
  if (lines[0]?.trim() !== '---') return null
  for (let i = 1; i < lines.length; i++) {
    const raw = lines[i] ?? ''
    if (raw.trim() === '---') break
    const kv = raw.match(/^(\s*status\s*:\s*)(["']?)([A-Za-z0-9_-]+)(["']?)(\s*(?:#.*)?)$/)
    if (!kv) continue
    const current = kv[3].toLowerCase()
    if (current === nextStatus) return null
    return {
      lineIdx: i,
      nextLine: `${kv[1]}${kv[2]}${nextStatus}${kv[4]}${kv[5]}`
    }
  }
  return null
}

function isEnoent(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === 'object' &&
      'code' in err &&
      (err as { code?: unknown }).code === 'ENOENT'
  )
}

export class PlanFileSyncService {
  private readonly repo: PlanSyncRepository
  private readonly onSynced?: (event: PlanSyncedEvent) => void
  private readonly selfWriteTtlMs: number
  private readonly watchDebounceMs: number
  private readonly selfWriteHashes = new Map<string, number>()
  private readonly projectWatches = new Map<string, ProjectWatchState>()
  private readonly fileWriteQueues = new Map<string, Promise<void>>()
  private disposed = false

  constructor(options: PlanFileSyncServiceOptions) {
    this.repo = options.repo
    this.onSynced = options.onSynced
    this.selfWriteTtlMs = options.selfWriteTtlMs ?? DEFAULT_SELF_WRITE_TTL_MS
    this.watchDebounceMs = options.watchDebounceMs ?? DEFAULT_WATCH_DEBOUNCE_MS
  }

  private selfWriteKey(absPath: string, contentHash: string): string {
    return `${absPath}\0${contentHash}`
  }

  private pruneExpiredSelfWrites(now = Date.now()): void {
    for (const [key, expiresAt] of this.selfWriteHashes) {
      if (expiresAt < now) {
        this.selfWriteHashes.delete(key)
      }
    }
  }

  private recordSelfWrite(absPath: string, contentHash: string): void {
    const now = Date.now()
    this.pruneExpiredSelfWrites(now)
    this.selfWriteHashes.set(this.selfWriteKey(absPath, contentHash), now + this.selfWriteTtlMs)
  }

  private clearSelfWrite(absPath: string, contentHash: string): void {
    this.selfWriteHashes.delete(this.selfWriteKey(absPath, contentHash))
  }

  private isSelfWrite(absPath: string, contentHash: string): boolean {
    const now = Date.now()
    this.pruneExpiredSelfWrites(now)
    const expiresAt = this.selfWriteHashes.get(this.selfWriteKey(absPath, contentHash))
    return expiresAt !== undefined && expiresAt >= now
  }

  /** Serializes file writes per absolute path so rapid concurrent updates never clobber each other. */
  private async withFileLock<T>(absPath: string, task: () => Promise<T>): Promise<T> {
    const previous = this.fileWriteQueues.get(absPath) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolveLock) => {
      release = resolveLock
    })
    const tail = previous.then(() => current)
    this.fileWriteQueues.set(absPath, tail)

    await previous
    try {
      return await task()
    } finally {
      release()
      if (this.fileWriteQueues.get(absPath) === tail) {
        this.fileWriteQueues.delete(absPath)
      }
    }
  }

  /**
   * Records target SHA-256 into `selfWriteHashes` BEFORE performing an atomic
   * same-directory temp-file + `rename` write to prevent `fs.watch` feedback loops.
   */
  private async atomicWriteWithAntiLoop(absPath: string, content: string): Promise<string> {
    const nextHash = computeContentHash(content)
    this.recordSelfWrite(absPath, nextHash)

    const tmpPath = join(
      dirname(absPath),
      `.${basename(absPath)}.tmp-${process.pid}-${randomUUID()}`
    )
    try {
      await writeFile(tmpPath, content, 'utf8')
      await rename(tmpPath, absPath)
      return nextHash
    } catch (err) {
      this.clearSelfWrite(absPath, nextHash)
      await unlink(tmpPath).catch(() => {})
      throw err
    }
  }

  /**
   * Shared core importer for both file-backed (`importPlanFromFile`) and in-memory (`importPlanFromMarkdown`,
   * `db_only` mode) plans: handles code deduplication, task/step creation, `parentWorkItemId` linkage,
   * and incremental sync when an existing plan is already present.
   */
  async importParsedPlan(
    projectId: string,
    parsed: ParsedPlanDocument,
    options: {
      sourcePath: string | null
      code?: string
      title?: string
      parentWorkItemId?: string | null
      planId?: string | null
    }
  ): Promise<PlanSyncResult> {
    const existingPlan =
      (options.planId ? await this.repo.getPlan(options.planId) : null) ??
      (options.sourcePath
        ? await this.repo.getPlanBySourcePath(projectId, options.sourcePath)
        : null)

    if (existingPlan) {
      return this.syncParsedPlanIntoExisting(projectId, existingPlan, parsed, parsed.contentHash, {
        parentWorkItemId: options.parentWorkItemId,
        sourcePath: options.sourcePath,
        title: options.title
      })
    }

    const now = Date.now()
    const existingPlans = await this.repo.listPlans(projectId)
    const desiredCode = options.code?.trim() || parsed.suggestedCode
    const uniqueCode = dedupeCode(
      desiredCode,
      existingPlans.map((p) => p.code)
    )

    const plan = await this.repo.createPlan({
      projectId,
      code: uniqueCode,
      title: options.title?.trim() || parsed.title,
      goal: parsed.goal,
      status: inferInitialPlanStatus(parsed.frontmatter.status, parsed.tasks),
      sourcePath: options.sourcePath,
      contentHash: parsed.contentHash,
      lastSyncedAt: now,
      sortOrder: existingPlans.length
    })

    const projectItems = (await this.repo.listWorkItemsByProject?.(projectId)) ?? []
    const usedTaskCodes = new Set<string>()
    for (const item of projectItems) {
      const codeKey = item.code.trim().toUpperCase()
      if (codeKey) usedTaskCodes.add(codeKey)
    }
    let addedTasks = 0
    let addedSteps = 0

    for (let ti = 0; ti < parsed.tasks.length; ti++) {
      const task = parsed.tasks[ti]!
      let taskCode: string | undefined
      if (task.code) {
        taskCode = dedupeCode(task.code, usedTaskCodes)
        usedTaskCodes.add(taskCode.toUpperCase())
      }

      const { metaJson } = buildTaskMetaJson(task, undefined, options.parentWorkItemId)
      const createdItem = await this.repo.createWorkItem({
        projectId,
        planId: plan.id,
        ...(options.parentWorkItemId ? { parentId: options.parentWorkItemId } : {}),
        ...(taskCode ? { code: taskCode } : {}),
        kind: 'task',
        title: task.title,
        descriptionMd: task.descriptionMd,
        acceptanceMd: task.acceptanceMd,
        status: task.status,
        priority: task.priority,
        moduleTag: task.moduleTag,
        metaJson,
        sortOrder: ti
      })
      usedTaskCodes.add(createdItem.code.toUpperCase())
      addedTasks += 1

      for (let si = 0; si < task.steps.length; si++) {
        const step = task.steps[si]!
        await this.repo.createWorkItemStep({
          workItemId: createdItem.id,
          title: step.title,
          isDone: step.isDone,
          sourceMarker: 'file_sync',
          sourceLine: step.sourceLine,
          sortOrder: si
        })
        addedSteps += 1
      }
    }

    this.onSynced?.({ projectId, planId: plan.id, direction: 'file_to_db' })

    return {
      plan,
      direction: 'file_to_db',
      skipped: false,
      contentHash: parsed.contentHash,
      addedTasks,
      updatedTasks: 0,
      addedSteps,
      updatedSteps: 0,
      orphanedTaskIds: []
    }
  }

  /**
   * Imports a repository-relative Markdown plan file into SQLite.
   * If a plan is already bound to `relPath`, delegates to incremental sync
   * so re-imports never duplicate or delete existing tasks.
   */
  async importPlanFromFile(
    projectId: string,
    relPath: string,
    options: ImportPlanOptions = {}
  ): Promise<PlanSyncResult> {
    const project = await this.repo.getProject(projectId)
    if (!project) {
      throw new Error(`Project not found: ${projectId}`)
    }

    const requestedRel = normalizeRelPath(relPath)
    resolveInRepo(project.rootPath, requestedRel)

    const parsed = await parsePlanBundle(project.rootPath, requestedRel)
    const canonicalRel = normalizeRelPath(parsed.sourcePath ?? requestedRel)
    resolveInRepo(project.rootPath, canonicalRel)

    const existingPlan =
      (options.planId ? await this.repo.getPlan(options.planId) : null) ??
      (await this.repo.getPlanBySourcePath(projectId, canonicalRel)) ??
      (canonicalRel !== requestedRel
        ? await this.repo.getPlanBySourcePath(projectId, requestedRel)
        : null)
    if (existingPlan) {
      return this.syncParsedPlanIntoExisting(projectId, existingPlan, parsed, parsed.contentHash, {
        parentWorkItemId: options.parentWorkItemId,
        sourcePath: canonicalRel,
        title: options.title
      })
    }

    return this.importParsedPlan(projectId, parsed, {
      sourcePath: canonicalRel,
      code: options.code,
      title: options.title,
      parentWorkItemId: options.parentWorkItemId,
      planId: options.planId
    })
  }

  /**
   * Imports an in-memory Markdown plan (used by `db_only` storage mode without writing files).
   * Uses the exact same task/step parsing, deduplication, and incremental sync rules as file mode.
   */
  async importPlanFromMarkdown(
    projectId: string,
    bundle: { specMd?: string; implMd: string; acceptMd?: string | null; title?: string },
    options: ImportPlanOptions = {}
  ): Promise<PlanSyncResult> {
    const project = await this.repo.getProject(projectId)
    if (!project) {
      throw new Error(`Project not found: ${projectId}`)
    }
    const parsed = parsePlanMarkdown(bundle.implMd)
    return this.importParsedPlan(projectId, parsed, {
      sourcePath: null,
      code: options.code,
      title: options.title ?? bundle.title,
      parentWorkItemId: options.parentWorkItemId,
      planId: options.planId
    })
  }

  private async syncParsedPlanIntoExisting(
    projectId: string,
    plan: PlanSyncPlanRecord,
    parsed: ParsedPlanDocument,
    contentHash: string,
    options: { parentWorkItemId?: string | null; sourcePath?: string | null; title?: string } = {}
  ): Promise<PlanSyncResult> {
    const planId = plan.id
    const allPlanItems = await this.repo.listWorkItemsByPlan(projectId, planId)
    const existingItems = allPlanItems.filter((item) => {
      if (options.parentWorkItemId && item.id === options.parentWorkItemId) return false
      const meta = parseMetaJson(item.metaJson)
      if (meta.isRequirementCard === true) return false
      return true
    })
    const projectItems = (await this.repo.listWorkItemsByProject?.(projectId)) ?? allPlanItems

    const existingByCode = new Map<string, PlanSyncWorkItemRecord>()
    const existingByTitle = new Map<string, PlanSyncWorkItemRecord[]>()
    const usedCodes = new Set<string>()

    for (const item of projectItems) {
      const codeKey = item.code.trim().toUpperCase()
      if (codeKey) {
        usedCodes.add(codeKey)
      }
    }

    for (const item of existingItems) {
      const codeKey = item.code.trim().toUpperCase()
      if (codeKey) {
        existingByCode.set(codeKey, item)
        usedCodes.add(codeKey)
      }
      const sourceCodeKey = getSourceCodeFromMeta(item.metaJson)?.toUpperCase()
      if (sourceCodeKey && !existingByCode.has(sourceCodeKey)) {
        existingByCode.set(sourceCodeKey, item)
      }
      const titleKey = normalizeTitleForMatch(item.title)
      if (titleKey) {
        const list = existingByTitle.get(titleKey) ?? []
        list.push(item)
        existingByTitle.set(titleKey, list)
      }
    }

    const matchedExistingIds = new Set<string>()
    let addedTasks = 0
    let updatedTasks = 0
    let addedSteps = 0
    let updatedSteps = 0
    let nextTaskSortOrder = existingItems.reduce(
      (max, item) => Math.max(max, item.sortOrder + 1),
      existingItems.length
    )

    for (const parsedTask of parsed.tasks) {
      let existingMatch: PlanSyncWorkItemRecord | undefined

      if (parsedTask.code) {
        const byCode = existingByCode.get(parsedTask.code.trim().toUpperCase())
        if (byCode && !matchedExistingIds.has(byCode.id)) {
          existingMatch = byCode
        }
      }

      if (!existingMatch) {
        const titleKey = normalizeTitleForMatch(parsedTask.title)
        const candidates = titleKey ? existingByTitle.get(titleKey) : undefined
        if (candidates) {
          existingMatch = candidates.find((c) => !matchedExistingIds.has(c.id))
        }
      }

      if (existingMatch) {
        matchedExistingIds.add(existingMatch.id)
        const existingSteps = existingMatch.steps ?? []
        const matchedStepIds = new Set<string>()
        const stepStatesAfterSync = new Map<string, boolean>(
          existingSteps.map((s) => [s.id, s.isDone])
        )

        let itemStepDoneChanged = false
        let itemAddedSteps = 0
        let itemHasInProgressStep = false
        let nextStepSortOrder = existingSteps.reduce(
          (max, step) => Math.max(max, step.sortOrder + 1),
          existingSteps.length
        )

        for (const parsedStep of parsedTask.steps) {
          if (parsedStep.isInProgress) {
            itemHasInProgressStep = true
          }

          const parsedStepNorm = normalizeTitleForMatch(parsedStep.title)

          let matchedStep = existingSteps.find(
            (s) =>
              !matchedStepIds.has(s.id) &&
              s.sourceLine === parsedStep.sourceLine &&
              normalizeTitleForMatch(s.title) === parsedStepNorm
          )

          if (!matchedStep && parsedStepNorm) {
            matchedStep = existingSteps.find(
              (s) => !matchedStepIds.has(s.id) && normalizeTitleForMatch(s.title) === parsedStepNorm
            )
          }

          if (!matchedStep && parsedStepNorm.length >= 6) {
            const fuzzyCandidates = existingSteps.filter((s) => {
              if (matchedStepIds.has(s.id)) return false
              const existingNorm = normalizeTitleForMatch(s.title)
              return (
                existingNorm.length >= 6 &&
                (existingNorm.includes(parsedStepNorm) || parsedStepNorm.includes(existingNorm))
              )
            })
            if (fuzzyCandidates.length === 1) {
              matchedStep = fuzzyCandidates[0]
            }
          }

          if (matchedStep) {
            matchedStepIds.add(matchedStep.id)
            const patch: UpdateWorkItemStepPatch = {}
            if (parsedStep.hasCheckbox && matchedStep.isDone !== parsedStep.isDone) {
              patch.isDone = parsedStep.isDone
              patch.sourceMarker = 'file_sync'
              stepStatesAfterSync.set(matchedStep.id, parsedStep.isDone)
              itemStepDoneChanged = true
            }
            if (matchedStep.sourceLine !== parsedStep.sourceLine) {
              patch.sourceLine = parsedStep.sourceLine
            }
            if (Object.keys(patch).length > 0) {
              await this.repo.updateWorkItemStep(matchedStep.id, patch)
              updatedSteps += 1
            }
          } else {
            const createdStep = await this.repo.createWorkItemStep({
              workItemId: existingMatch.id,
              title: parsedStep.title,
              isDone: parsedStep.isDone,
              sourceMarker: 'file_sync',
              sourceLine: parsedStep.sourceLine,
              sortOrder: nextStepSortOrder++
            })
            matchedStepIds.add(createdStep.id)
            stepStatesAfterSync.set(createdStep.id, parsedStep.isDone)
            addedSteps += 1
            itemAddedSteps += 1
          }
        }

        // Prepare incremental work item update (never overwrites existing parentId)
        const itemPatch: UpdateWorkItemPatch = {}
        const existingMeta = parseMetaJson(existingMatch.metaJson)
        const { metaJson, changed: metaChanged } = buildTaskMetaJson(parsedTask, existingMeta)
        if (metaChanged) {
          itemPatch.metaJson = metaJson
        }

        if (parsedTask.title && existingMatch.title !== parsedTask.title) {
          itemPatch.title = parsedTask.title
        }
        if (parsedTask.descriptionMd && existingMatch.descriptionMd !== parsedTask.descriptionMd) {
          itemPatch.descriptionMd = parsedTask.descriptionMd
        }
        if (parsedTask.acceptanceMd && existingMatch.acceptanceMd !== parsedTask.acceptanceMd) {
          itemPatch.acceptanceMd = parsedTask.acceptanceMd
        }

        const totalSteps = stepStatesAfterSync.size
        let doneSteps = 0
        for (const done of stepStatesAfterSync.values()) {
          if (done) doneSteps += 1
        }

        let inferredStatus: PlanTaskStatus
        if (totalSteps > 0) {
          if (doneSteps === totalSteps) {
            inferredStatus = 'done'
          } else if (doneSteps > 0 || itemHasInProgressStep) {
            inferredStatus = 'in_progress'
          } else {
            inferredStatus = 'todo'
          }
        } else {
          inferredStatus = parsedTask.status
        }

        const shouldUpdateStatus =
          inferredStatus !== existingMatch.status &&
          (itemStepDoneChanged ||
            itemAddedSteps > 0 ||
            itemHasInProgressStep ||
            existingMatch.status === 'todo' ||
            existingMatch.status === 'planning' ||
            (existingMatch.status === 'in_progress' && inferredStatus === 'done') ||
            (existingMatch.status === 'done' && inferredStatus !== 'done'))

        if (shouldUpdateStatus) {
          itemPatch.status = inferredStatus
        }

        if (Object.keys(itemPatch).length > 0) {
          await this.repo.updateWorkItem(existingMatch.id, itemPatch)
          updatedTasks += 1
        }
      } else {
        // New task added in Markdown -> append without touching existing tasks
        let taskCode: string | undefined
        if (parsedTask.code) {
          taskCode = dedupeCode(parsedTask.code, usedCodes)
          usedCodes.add(taskCode.toUpperCase())
        }

        const { metaJson: newMetaJson } = buildTaskMetaJson(
          parsedTask,
          undefined,
          options.parentWorkItemId
        )
        const createdItem = await this.repo.createWorkItem({
          projectId,
          planId,
          ...(options.parentWorkItemId ? { parentId: options.parentWorkItemId } : {}),
          ...(taskCode ? { code: taskCode } : {}),
          kind: 'task',
          title: parsedTask.title,
          descriptionMd: parsedTask.descriptionMd,
          acceptanceMd: parsedTask.acceptanceMd,
          status: parsedTask.status,
          priority: parsedTask.priority,
          moduleTag: parsedTask.moduleTag,
          metaJson: newMetaJson,
          sortOrder: nextTaskSortOrder++
        })
        usedCodes.add(createdItem.code.toUpperCase())
        addedTasks += 1

        for (let si = 0; si < parsedTask.steps.length; si++) {
          const step = parsedTask.steps[si]!
          await this.repo.createWorkItemStep({
            workItemId: createdItem.id,
            title: step.title,
            isDone: step.isDone,
            sourceMarker: 'file_sync',
            sourceLine: step.sourceLine,
            sortOrder: si
          })
          addedSteps += 1
        }
      }
    }

    // NEVER silently delete tasks missing from Markdown; mark orphaned hint in metaJson only
    const orphanedTaskIds: string[] = []
    for (const existing of existingItems) {
      if (matchedExistingIds.has(existing.id)) continue
      orphanedTaskIds.push(existing.id)
      const meta = parseMetaJson(existing.metaJson)
      if (meta.orphaned !== true) {
        meta.orphaned = true
        await this.repo.updateWorkItem(existing.id, { metaJson: JSON.stringify(meta) })
      }
    }

    const now = Date.now()
    const planPatch: UpdatePlanPatch = {
      contentHash,
      lastSyncedAt: now
    }
    if (options.sourcePath && !plan.sourcePath) {
      planPatch.sourcePath = options.sourcePath
    }
    if (options.title?.trim() && plan.title !== options.title.trim()) {
      planPatch.title = options.title.trim()
    } else if (!plan.title.trim() && parsed.title.trim()) {
      planPatch.title = parsed.title.trim()
    }
    if (!plan.goal.trim() && parsed.goal.trim()) {
      planPatch.goal = parsed.goal.trim()
    }

    const updatedPlan = (await this.repo.updatePlan(planId, planPatch)) ?? {
      ...plan,
      ...planPatch
    }

    this.onSynced?.({ projectId, planId, direction: 'file_to_db' })

    return {
      plan: updatedPlan,
      direction: 'file_to_db',
      skipped: false,
      contentHash,
      addedTasks,
      updatedTasks,
      addedSteps,
      updatedSteps,
      orphanedTaskIds
    }
  }

  /**
   * Incrementally synchronizes an existing bound Markdown plan file into SQLite:
   * - Validates path containment (rejecting `..` and symlink escapes);
   * - Skips self-written hashes (3s TTL) and unchanged hashes;
   * - Matches existing tasks by `code` or normalized title, updates checkbox states & `sourceLine`;
   * - Appends newly added tasks and steps;
   * - NEVER deletes existing tasks (removed items are flagged `orphaned: true` in `metaJson`).
   */
  async syncPlanFromFile(
    projectId: string,
    planId: string,
    options: SyncPlanFromFileOptions = {}
  ): Promise<PlanSyncResult> {
    const project = await this.repo.getProject(projectId)
    if (!project) {
      throw new Error(`Project not found: ${projectId}`)
    }

    const plan = await this.repo.getPlan(planId)
    if (!plan || plan.projectId !== projectId) {
      throw new Error(`Plan not found: ${planId}`)
    }

    if (!plan.sourcePath?.trim()) {
      return {
        plan,
        direction: 'file_to_db',
        skipped: true,
        skipReason: 'no_source_path',
        contentHash: plan.contentHash,
        addedTasks: 0,
        updatedTasks: 0,
        addedSteps: 0,
        updatedSteps: 0,
        orphanedTaskIds: []
      }
    }

    const normalizedRel = normalizeRelPath(plan.sourcePath)
    const absPath = resolveInRepo(project.rootPath, normalizedRel)

    let markdown: string
    try {
      markdown = await readFile(absPath, 'utf8')
    } catch (err) {
      if (isEnoent(err)) {
        return {
          plan,
          direction: 'file_to_db',
          skipped: true,
          skipReason: 'missing_file',
          contentHash: plan.contentHash,
          addedTasks: 0,
          updatedTasks: 0,
          addedSteps: 0,
          updatedSteps: 0,
          orphanedTaskIds: []
        }
      }
      throw err
    }

    const contentHash = computeContentHash(markdown)

    if (!options.ignoreSelfWriteCache && this.isSelfWrite(absPath, contentHash)) {
      return {
        plan,
        direction: 'file_to_db',
        skipped: true,
        skipReason: 'self_write',
        contentHash,
        addedTasks: 0,
        updatedTasks: 0,
        addedSteps: 0,
        updatedSteps: 0,
        orphanedTaskIds: []
      }
    }

    if (!options.force && plan.contentHash && plan.contentHash === contentHash) {
      return {
        plan,
        direction: 'file_to_db',
        skipped: true,
        skipReason: 'unchanged',
        contentHash,
        addedTasks: 0,
        updatedTasks: 0,
        addedSteps: 0,
        updatedSteps: 0,
        orphanedTaskIds: []
      }
    }

    const parsed = parsePlanMarkdown(markdown, { sourcePath: normalizedRel })
    return this.syncParsedPlanIntoExisting(projectId, plan, parsed, contentHash, {
      parentWorkItemId: options.parentWorkItemId
    })
  }

  /**
   * Surgically updates a single step's checkbox marker (`[ ]` / `[/]` / `[x]`) in the bound
   * Markdown file without touching unrelated prose, comments, line endings, or fenced code blocks.
   */
  async writeStepStateToFile(input: WriteStepStateInput): Promise<WriteStepStateResult> {
    const project = await this.repo.getProject(input.projectId)
    if (!project) {
      throw new Error(`Project not found: ${input.projectId}`)
    }

    const plan = await this.repo.getPlan(input.planId)
    if (!plan || plan.projectId !== input.projectId) {
      throw new Error(`Plan not found: ${input.planId}`)
    }

    if (!plan.sourcePath?.trim()) {
      return {
        updated: false,
        reason: 'no_source_path',
        matchedLine: null,
        contentHash: plan.contentHash
      }
    }

    const absPath = resolveInRepo(project.rootPath, normalizeRelPath(plan.sourcePath))

    return this.withFileLock(absPath, async () => {
      let originalContent: string
      try {
        originalContent = await readFile(absPath, 'utf8')
      } catch (err) {
        if (isEnoent(err)) {
          return {
            updated: false,
            reason: 'missing_file',
            matchedLine: null,
            contentHash: plan.contentHash
          }
        }
        throw err
      }

      const items = await this.repo.listWorkItemsByPlan(input.projectId, input.planId)
      let dbStep: PlanSyncWorkItemStepRecord | undefined
      let parentItem: PlanSyncWorkItemRecord | undefined

      if (input.stepId) {
        for (const item of items) {
          const hit = (item.steps ?? []).find((s) => s.id === input.stepId)
          if (hit) {
            dbStep = hit
            parentItem = item
            break
          }
        }
      } else if (input.workItemId) {
        parentItem = items.find((i) => i.id === input.workItemId)
      }

      const stepTitle = input.stepTitle ?? dbStep?.title
      const sourceLine = input.sourceLine !== undefined ? input.sourceLine : (dbStep?.sourceLine ?? null)

      if (!stepTitle) {
        return {
          updated: false,
          reason: 'step_not_found',
          matchedLine: null,
          contentHash: computeContentHash(originalContent)
        }
      }

      const targetState: CheckboxState =
        input.state ?? (input.isDone ?? dbStep?.isDone ? 'done' : 'todo')
      const nextMarker = checkboxMarkerForState(targetState)

      const { parts, lines } = splitPreservingEol(originalContent)
      const fenceMask = computeFencedLineMask(lines)
      const preferredRange = this.computeWorkItemLineRange(lines, fenceMask, items, parentItem)

      const matchedIdx = locateCheckboxLineIndex(lines, fenceMask, {
        title: stepTitle,
        sourceLine,
        preferredRange
      })

      if (matchedIdx === null) {
        return {
          updated: false,
          reason: 'step_not_found',
          matchedLine: null,
          contentHash: computeContentHash(originalContent)
        }
      }

      const matchedLineNumber = matchedIdx + 1
      const replacedLine = replaceCheckboxMarkerOnLine(lines[matchedIdx] ?? '', nextMarker)

      if (dbStep && dbStep.sourceLine !== matchedLineNumber) {
        await this.repo.updateWorkItemStep(dbStep.id, { sourceLine: matchedLineNumber })
      }

      if (replacedLine === null) {
        return {
          updated: false,
          reason: 'unchanged',
          matchedLine: matchedLineNumber,
          contentHash: computeContentHash(originalContent)
        }
      }

      parts[matchedIdx * 2] = replacedLine
      const nextContent = parts.join('')
      const nextHash = await this.atomicWriteWithAntiLoop(absPath, nextContent)

      await this.repo.updatePlan(input.planId, {
        contentHash: nextHash,
        lastSyncedAt: Date.now()
      })

      this.onSynced?.({
        projectId: input.projectId,
        planId: input.planId,
        direction: 'db_to_file'
      })

      return {
        updated: true,
        matchedLine: matchedLineNumber,
        contentHash: nextHash
      }
    })
  }

  /**
   * Surgically reflects a work item's status transition (`todo` / `in_progress` / `done` / etc.)
   * onto its checkbox lines (and optional existing YAML frontmatter `status:` line) in the bound
   * Markdown file, preserving all unrelated prose, formatting, and fenced code blocks.
   */
  async writeWorkItemStatusToFile(
    input: WriteWorkItemStatusInput
  ): Promise<WriteWorkItemStatusResult> {
    const project = await this.repo.getProject(input.projectId)
    if (!project) {
      throw new Error(`Project not found: ${input.projectId}`)
    }

    const plan = await this.repo.getPlan(input.planId)
    if (!plan || plan.projectId !== input.projectId) {
      throw new Error(`Plan not found: ${input.planId}`)
    }

    if (!plan.sourcePath?.trim()) {
      return {
        updated: false,
        reason: 'no_source_path',
        updatedLines: [],
        contentHash: plan.contentHash
      }
    }

    const absPath = resolveInRepo(project.rootPath, normalizeRelPath(plan.sourcePath))

    return this.withFileLock(absPath, async () => {
      let originalContent: string
      try {
        originalContent = await readFile(absPath, 'utf8')
      } catch (err) {
        if (isEnoent(err)) {
          return {
            updated: false,
            reason: 'missing_file',
            updatedLines: [],
            contentHash: plan.contentHash
          }
        }
        throw err
      }

      const items = await this.repo.listWorkItemsByPlan(input.projectId, input.planId)
      const workItem = items.find((i) => i.id === input.workItemId)
      if (!workItem) {
        return {
          updated: false,
          reason: 'work_item_not_found',
          updatedLines: [],
          contentHash: computeContentHash(originalContent)
        }
      }

      const { parts, lines } = splitPreservingEol(originalContent)
      const fenceMask = computeFencedLineMask(lines)
      const updatedLines: number[] = []
      const updatedStepSourceLines: Array<{ stepId: string; sourceLine: number }> = []

      const applyLineMarker = (lineIdx: number, marker: ' ' | '/' | 'x'): boolean => {
        const currentLine = parts[lineIdx * 2] ?? ''
        const replaced = replaceCheckboxMarkerOnLine(currentLine, marker)
        if (replaced === null) return false
        parts[lineIdx * 2] = replaced
        lines[lineIdx] = replaced
        updatedLines.push(lineIdx + 1)
        return true
      }

      const preferredRange = this.computeWorkItemLineRange(lines, fenceMask, items, workItem)
      const itemSourceLine = getSourceLineFromMeta(workItem.metaJson)
      const isHeadingTask =
        preferredRange !== undefined &&
        !fenceMask[preferredRange.startIdx] &&
        /^#{1,6}\s+/.test(lines[preferredRange.startIdx] ?? '')

      // Check if the work item itself lives on a checkbox line (e.g. `- [ ] T-01 ...`),
      // verifying normalized title/code match so a shifted heading never collides with another step!
      let taskLineIdx: number | null = null
      if (!isHeadingTask) {
        const locatedTask = locateCheckboxLineIndex(lines, fenceMask, {
          title: workItem.title,
          code: getSourceCodeFromMeta(workItem.metaJson) ?? workItem.code,
          sourceLine: itemSourceLine
        })
        if (
          locatedTask !== null &&
          !(workItem.steps ?? []).some(
            (s) =>
              s.sourceLine === locatedTask + 1 &&
              normalizeTitleForMatch(s.title) !== normalizeTitleForMatch(workItem.title)
          )
        ) {
          taskLineIdx = locatedTask
        }
      }

      const steps = workItem.steps ?? []
      const stepLineHits: Array<{ step: PlanSyncWorkItemStepRecord; lineIdx: number }> = []
      for (const step of steps) {
        const idx = locateCheckboxLineIndex(lines, fenceMask, {
          title: step.title,
          sourceLine: step.sourceLine,
          preferredRange
        })
        if (idx !== null) {
          stepLineHits.push({ step, lineIdx: idx })
          if (step.sourceLine !== idx + 1) {
            updatedStepSourceLines.push({ stepId: step.id, sourceLine: idx + 1 })
          }
        }
      }

      if (input.status === 'done') {
        if (taskLineIdx !== null) {
          applyLineMarker(taskLineIdx, 'x')
        }
        for (const { lineIdx } of stepLineHits) {
          applyLineMarker(lineIdx, 'x')
        }
      } else if (input.status === 'todo' || input.status === 'planning') {
        if (taskLineIdx !== null) {
          applyLineMarker(taskLineIdx, ' ')
        }
        for (const { lineIdx } of stepLineHits) {
          applyLineMarker(lineIdx, ' ')
        }
      } else if (input.status === 'in_progress') {
        if (taskLineIdx !== null) {
          applyLineMarker(taskLineIdx, '/')
        }
        // If no step is already checked or in progress, mark the first step as `[/]`
        const hasAnyProgress = stepLineHits.some(({ lineIdx }) => {
          const match = (lines[lineIdx] ?? '').match(CHECKBOX_LINE_RE)
          const marker = match?.[2]?.toLowerCase()
          return marker === 'x' || marker === '/'
        })
        if (!hasAnyProgress && stepLineHits.length > 0) {
          applyLineMarker(stepLineHits[0]!.lineIdx, '/')
        }
      } else if (input.status === 'in_review') {
        if (taskLineIdx !== null) {
          const match = (lines[taskLineIdx] ?? '').match(CHECKBOX_LINE_RE)
          if (match?.[2] === ' ') {
            applyLineMarker(taskLineIdx, '/')
          }
        }
      }

      // Optional surgical YAML frontmatter `status:` update when frontmatter already defines it
      const allItemsDone =
        items.length > 0 &&
        items.every((item) => (item.id === workItem.id ? input.status === 'done' : item.status === 'done'))
      const desiredFrontmatterStatus: PlanStatus | null = allItemsDone
        ? 'done'
        : input.status === 'in_progress' || input.status === 'in_review'
          ? 'active'
          : null

      if (desiredFrontmatterStatus) {
        const fmUpdate = updateFrontmatterStatusLine(lines, desiredFrontmatterStatus)
        if (fmUpdate) {
          parts[fmUpdate.lineIdx * 2] = fmUpdate.nextLine
          lines[fmUpdate.lineIdx] = fmUpdate.nextLine
          updatedLines.push(fmUpdate.lineIdx + 1)
        }
      }

      for (const fix of updatedStepSourceLines) {
        await this.repo.updateWorkItemStep(fix.stepId, { sourceLine: fix.sourceLine })
      }

      if (updatedLines.length === 0) {
        return {
          updated: false,
          reason: 'unchanged',
          updatedLines: [],
          contentHash: computeContentHash(originalContent)
        }
      }

      const nextContent = parts.join('')
      const nextHash = await this.atomicWriteWithAntiLoop(absPath, nextContent)

      await this.repo.updatePlan(input.planId, {
        contentHash: nextHash,
        lastSyncedAt: Date.now()
      })

      this.onSynced?.({
        projectId: input.projectId,
        planId: input.planId,
        direction: 'db_to_file'
      })

      return {
        updated: true,
        updatedLines: Array.from(new Set(updatedLines)).sort((a, b) => a - b),
        contentHash: nextHash
      }
    })
  }

  private computeWorkItemLineRange(
    lines: readonly string[],
    fenceMask: readonly boolean[],
    items: readonly PlanSyncWorkItemRecord[],
    targetItem: PlanSyncWorkItemRecord | undefined
  ): { startIdx: number; endIdx: number } | undefined {
    if (!targetItem) return undefined
    const totalLines = lines.length
    const targetCodeUpper = (getSourceCodeFromMeta(targetItem.metaJson) ?? targetItem.code)
      .trim()
      .toUpperCase()
    const targetTitleNorm = normalizeTitleForMatch(targetItem.title)
    const hintLine = getSourceLineFromMeta(targetItem.metaJson)

    const headingMatchesItem = (rawHeading: string): boolean => {
      const cleaned = rawHeading.trim()
      if (targetCodeUpper) {
        const codeMatch = cleaned.match(
          /^(?:[【[]\s*)?((?:T|WP|F|B|TASK)[-_]?\d+(?:\.\d+)?)(?:\s*[】\]])?(?=\s|$|[:：.\-–—（(【[])/i
        )
        if (codeMatch && codeMatch[1].toUpperCase() === targetCodeUpper) {
          return true
        }
      }
      if (!targetTitleNorm) return false
      const norm = normalizeTitleForMatch(cleaned)
      return norm === targetTitleNorm || (targetTitleNorm.length >= 4 && norm.endsWith(targetTitleNorm))
    }

    // 1. Locate actual current heading line (shift-proof)
    let matchedHeadingIdx: number | null = null
    let matchedHeadingLevel = 0
    if (hintLine != null && hintLine >= 1 && hintLine <= totalLines && !fenceMask[hintLine - 1]) {
      const hm = (lines[hintLine - 1] ?? '').match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
      if (hm && headingMatchesItem(hm[2])) {
        matchedHeadingIdx = hintLine - 1
        matchedHeadingLevel = hm[1].length
      }
    }

    if (matchedHeadingIdx === null) {
      const candidates: Array<{ idx: number; level: number }> = []
      for (let i = 0; i < totalLines; i++) {
        if (fenceMask[i]) continue
        const hm = (lines[i] ?? '').match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
        if (hm && headingMatchesItem(hm[2])) {
          candidates.push({ idx: i, level: hm[1].length })
        }
      }
      if (candidates.length === 1) {
        matchedHeadingIdx = candidates[0]!.idx
        matchedHeadingLevel = candidates[0]!.level
      } else if (candidates.length > 1) {
        if (hintLine != null) {
          const hintIdx = hintLine - 1
          candidates.sort((a, b) => Math.abs(a.idx - hintIdx) - Math.abs(b.idx - hintIdx))
        }
        matchedHeadingIdx = candidates[0]!.idx
        matchedHeadingLevel = candidates[0]!.level
      }
    }

    if (matchedHeadingIdx !== null) {
      let endIdx = totalLines
      for (let i = matchedHeadingIdx + 1; i < totalLines; i++) {
        if (fenceMask[i]) continue
        const hm = (lines[i] ?? '').match(/^(#{1,6})\s+/)
        if (hm && hm[1].length <= matchedHeadingLevel) {
          endIdx = i
          break
        }
      }
      return { startIdx: matchedHeadingIdx, endIdx }
    }

    // 2. Fallback to stored meta.sourceLine range
    if (hintLine === null) return undefined
    let nextStartLine = totalLines + 1
    for (const item of items) {
      if (item.id === targetItem.id) continue
      const line = getSourceLineFromMeta(item.metaJson)
      if (line !== null && line > hintLine && line < nextStartLine) {
        nextStartLine = line
      }
    }

    return {
      startIdx: Math.max(0, hintLine - 1),
      endIdx: Math.min(totalLines, nextStartLine - 1)
    }
  }

  /**
   * Surgically writes structured Verifier acceptance outcomes (`AC-xx`) into the sibling
   * `{slug}-accept.md` file without rewriting prose, other AC blocks, or triggering watch loops.
   */
  async writeAcceptanceEvidenceToFile(
    projectId: string,
    planId: string,
    outcomes: ReadonlyArray<{
      code: string
      status: 'passed' | 'failed' | 'limited'
      evidence: string
    }>
  ): Promise<{ updatedCount: number; acceptPath: string | null }> {
    if (outcomes.length === 0) {
      return { updatedCount: 0, acceptPath: null }
    }
    const project = await this.repo.getProject(projectId)
    const plan = await this.repo.getPlan(planId)
    if (!project || !plan || !plan.sourcePath) {
      return { updatedCount: 0, acceptPath: null }
    }

    const bundle = await detectPlanBundleForFile(project.rootPath, plan.sourcePath)
    if (!bundle?.acceptPath) {
      return { updatedCount: 0, acceptPath: null }
    }

    const absAccept = resolveInRepo(project.rootPath, bundle.acceptPath)
    const acceptPath = bundle.acceptPath

    return this.withFileLock(absAccept, async () => {
      let raw: string
      try {
        raw = await readFile(absAccept, 'utf8')
      } catch {
        return { updatedCount: 0, acceptPath }
      }

      const eol = raw.includes('\r\n') ? '\r\n' : '\n'
      const lines = raw.split(/\r?\n/)
      let updatedCount = 0

      const statusLabelMap: Record<'passed' | 'failed' | 'limited', string> = {
        passed: '通过',
        failed: '失败',
        limited: '受限'
      }

      for (const outcome of outcomes) {
        const targetCode = outcome.code.trim().toUpperCase().replace('_', '-')
        if (!/^AC-\d+$/i.test(targetCode)) continue

        const fenceMask = computeFencedLineMask(lines)
        let startIdx = -1
        let headingLevel = 3
        for (let i = 0; i < lines.length; i++) {
          if (fenceMask[i]) continue
          const hm = (lines[i] ?? '').match(/^(#{2,6})\s+(AC[-_]?\d+)\b/i)
          if (hm && hm[2].toUpperCase().replace('_', '-') === targetCode) {
            startIdx = i
            headingLevel = hm[1].length
            break
          }
        }
        if (startIdx < 0) continue

        let endIdx = lines.length
        for (let i = startIdx + 1; i < lines.length; i++) {
          if (fenceMask[i]) continue
          const hm = (lines[i] ?? '').match(/^(#{1,6})\s+/)
          if (hm && hm[1].length <= headingLevel) {
            endIdx = i
            break
          }
        }

        const statusLabel = statusLabelMap[outcome.status]
        const cleanEvidence = outcome.evidence.replace(/\r?\n+/g, ' ').trim() || statusLabel

        let conclusionIdx = -1
        let evidenceIdx = -1
        for (let i = startIdx + 1; i < endIdx; i++) {
          if (fenceMask[i]) continue
          const trimmed = (lines[i] ?? '').trim()
          if (conclusionIdx < 0 && /^[-*+]\s+(?:结论|结果)\s*[:：]/.test(trimmed)) {
            conclusionIdx = i
          } else if (evidenceIdx < 0 && /^[-*+]\s+证据\s*[:：]/.test(trimmed)) {
            evidenceIdx = i
          }
        }

        const nextConclusionLine = `- 结论：${statusLabel}`
        const nextEvidenceLine = `- 证据：${cleanEvidence}`

        let insertAnchor = endIdx
        while (insertAnchor > startIdx + 1 && (lines[insertAnchor - 1] ?? '').trim() === '') {
          insertAnchor -= 1
        }

        if (conclusionIdx >= 0) {
          lines[conclusionIdx] = nextConclusionLine
        } else {
          lines.splice(insertAnchor, 0, nextConclusionLine)
          if (evidenceIdx >= insertAnchor) evidenceIdx += 1
          insertAnchor += 1
        }

        if (evidenceIdx >= 0) {
          lines[evidenceIdx] = nextEvidenceLine
        } else {
          lines.splice(insertAnchor, 0, nextEvidenceLine)
        }

        updatedCount += 1
      }

      if (updatedCount === 0) {
        return { updatedCount: 0, acceptPath }
      }

      const nextRaw = lines.join(eol)
      if (nextRaw !== raw) {
        await this.atomicWriteWithAntiLoop(absAccept, nextRaw)
        this.onSynced?.({
          projectId,
          planId,
          direction: 'db_to_file'
        })
      }

      return { updatedCount, acceptPath }
    })
  }

  /**
   * Starts debounced `fs.watch` watchers (400ms per file) on the parent directories of all
   * bound plan files for `projectId`, surviving atomic renames and missing files gracefully.
   */
  async watchProjectPlans(projectId: string): Promise<void> {
    if (this.disposed) return

    this.unwatchProject(projectId)

    const project = await this.repo.getProject(projectId)
    if (!project) return

    const plans = await this.repo.listPlans(projectId)
    const targetsByDir = new Map<string, WatchedPlanTarget[]>()

    for (const plan of plans) {
      if (!plan.sourcePath?.trim()) continue
      let absPath: string
      try {
        absPath = resolveInRepo(project.rootPath, normalizeRelPath(plan.sourcePath))
      } catch {
        // Ignore invalid/escaping paths safely
        continue
      }

      const dir = dirname(absPath)
      const list = targetsByDir.get(dir) ?? []
      list.push({
        projectId,
        planId: plan.id,
        absPath,
        fileNameNfc: basename(absPath).normalize('NFC')
      })
      targetsByDir.set(dir, list)
    }

    if (targetsByDir.size === 0 || this.disposed) return

    const state: ProjectWatchState = {
      watchers: [],
      timers: new Map()
    }

    const scheduleSync = (target: WatchedPlanTarget) => {
      if (this.disposed) return
      const existingTimer = state.timers.get(target.planId)
      if (existingTimer) {
        clearTimeout(existingTimer)
      }
      const timer = setTimeout(() => {
        state.timers.delete(target.planId)
        if (this.disposed || this.projectWatches.get(projectId) !== state) return
        void this.syncPlanFromFile(target.projectId, target.planId).catch(() => {
          // Gracefully swallow transient read/missing/rename errors during background watching
        })
      }, this.watchDebounceMs)
      state.timers.set(target.planId, timer)
    }

    for (const [dir, targets] of targetsByDir) {
      try {
        const watcher = watch(dir, (_eventType, filename) => {
          if (this.disposed) return
          if (!filename) {
            for (const target of targets) {
              scheduleSync(target)
            }
            return
          }
          const changedName = String(filename).normalize('NFC')
          for (const target of targets) {
            if (target.fileNameNfc === changedName) {
              scheduleSync(target)
            }
          }
        })

        watcher.on('error', () => {
          // Prevent unhandled EventEmitter errors if directory disappears or permissions change
          try {
            watcher.close()
          } catch {
            // Ignore close errors
          }
        })

        state.watchers.push(watcher)
      } catch {
        // Directory missing or not watchable yet -> skip gracefully without crashing
      }
    }

    if (state.watchers.length > 0) {
      this.projectWatches.set(projectId, state)
    }
  }

  /** Stops all active file watchers and pending debounce timers for `projectId`. */
  unwatchProject(projectId: string): void {
    const state = this.projectWatches.get(projectId)
    if (!state) return
    this.projectWatches.delete(projectId)

    for (const timer of state.timers.values()) {
      clearTimeout(timer)
    }
    state.timers.clear()

    for (const watcher of state.watchers) {
      try {
        watcher.close()
      } catch {
        // Ignore close errors
      }
    }
    state.watchers.length = 0
  }

  /** Disposes all project watchers, timers, and anti-loop caches. */
  dispose(): void {
    this.disposed = true
    for (const projectId of Array.from(this.projectWatches.keys())) {
      this.unwatchProject(projectId)
    }
    this.selfWriteHashes.clear()
  }
}
