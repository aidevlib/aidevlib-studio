import { access } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  AppSettings,
  ChangedFileStat,
  CreateEntityLinkInput,
  EffortLevel,
  EngineStreamEvent,
  EntityLinkRecord,
  PermissionMode,
  PlanRecord,
  ProjectRecord,
  ProjectRoleRecord,
  ProviderId,
  SendTurnInput,
  ThreadKind,
  ThreadRecord,
  UpdateWorkItemPatch,
  WorkItemFilter,
  WorkItemRecord,
  WorkItemStatus
} from '@aidevlib/agent-chat-engine'
import type {
  AcceptWorkItemInput,
  AcceptWorkItemResult,
  CandidatePlanFile,
  LaunchWorkItemExecutionInput,
  LaunchWorkItemExecutionResult,
  PlanSyncResult,
  RejectWorkItemInput,
  TeamRoleConfig,
  WorkExecutionMode,
  WorkSyncEvent
} from '../../shared/ipc-contract'
import { discoverCandidatePlanFiles } from './plan-importer'
import { resolveWorkItemRoleSelection } from './role-selection-resolver'

const MAX_ERROR_LOG_CHARS = 3000
const MAX_TEXT_FIELD_CHARS = 4000
const MAX_SPEC_BASELINE_ENTRIES = 100

export interface TaskExecutionEngine {
  onEvent(listener: (event: EngineStreamEvent) => void): () => void
  getProject(projectId: string): ProjectRecord | null
  getPlan(planId: string): PlanRecord | null
  getWorkItem(workItemId: string): WorkItemRecord | null
  listWorkItems(projectId: string, filter?: WorkItemFilter): WorkItemRecord[]
  updateWorkItem(workItemId: string, patch: UpdateWorkItemPatch): WorkItemRecord | null
  getThread(threadId: string): ThreadRecord | null
  createThread(input?: {
    projectId?: string | null
    title?: string
    provider?: ProviderId
    modelId?: string | null
    effort?: EffortLevel | null
    workItemId?: string | null
    threadKind?: ThreadKind
  }): ThreadRecord
  linkThreadToWorkItem(
    threadId: string,
    workItemId: string | null,
    threadKind?: ThreadKind
  ): ThreadRecord | null
  isThreadRunning(threadId: string): boolean
  sendTurn(input: SendTurnInput): Promise<{ userTurnId: string; assistantTurnId: string }>
  createEntityLink(input: CreateEntityLinkInput): EntityLinkRecord
  listProjectRoles?(projectId: string): ProjectRoleRecord[]
  getProjectRole?(roleId: string): ProjectRoleRecord | null
  getEffectiveProjectPreference?(projectId: string | null): {
    provider: ProviderId
    modelId: string | null
    effort: EffortLevel | null
    permissionMode?: PermissionMode
  }
  getAppSettings?(): AppSettings
}

export interface TaskExecutionGitService {
  getHeadCommit(projectRoot: string): Promise<string | null>
  getWorkingDiffStats(projectRoot: string, baseCommit?: string | null): Promise<ChangedFileStat[]>
  commitProjectChanges(
    projectRoot: string,
    message: string
  ): Promise<{ ok: boolean; commitHash?: string; error?: string }>
}

export interface TaskExecutionPlanSyncService {
  writeWorkItemStatusToFile(input: {
    projectId: string
    planId: string
    workItemId: string
    status: WorkItemStatus
  }): Promise<unknown>
}

export interface TaskExecutionServiceOptions {
  engine: TaskExecutionEngine
  gitService: TaskExecutionGitService
  planSyncService: TaskExecutionPlanSyncService
  listTeamRoleConfigs?: (projectId: string) => TeamRoleConfig[]
  onWorkEvent: (event: WorkSyncEvent) => void
  onWorkItemAccepted?: (info: {
    workItem: WorkItemRecord
    commitHash?: string | null
    changedFiles: ChangedFileStat[]
  }) => void
  importPlanFile?: (
    projectId: string,
    relPath: string,
    options?: { activate?: boolean; autoImported?: boolean }
  ) => Promise<PlanSyncResult>
  discoverPlanFiles?: (projectRoot: string) => Promise<CandidatePlanFile[]>
}

export interface CompileContextPacketInput {
  projectRoot: string
  projectName?: string
  workItem: WorkItemRecord
  plan?: PlanRecord | null
  mode?: WorkExecutionMode
  extraInstruction?: string
}

function truncateText(text: string, maxChars: number): string {
  const trimmed = text.trim()
  if (trimmed.length <= maxChars) {
    return trimmed
  }
  return `${trimmed.slice(0, maxChars).trimEnd()}\n\n... [truncated to stay within context budget]`
}

function parseMetaObject(metaJson: string | null | undefined): Record<string, unknown> {
  if (!metaJson || !metaJson.trim()) {
    return {}
  }
  try {
    const parsed: unknown = JSON.parse(metaJson)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { ...(parsed as Record<string, unknown>) }
    }
  } catch {
    // Ignore malformed JSON gracefully
  }
  return {}
}

function parseChangedFilesSafe(changedFilesJson: string | null | undefined): ChangedFileStat[] {
  if (!changedFilesJson || !changedFilesJson.trim()) {
    return []
  }
  try {
    const parsed: unknown = JSON.parse(changedFilesJson)
    if (!Array.isArray(parsed)) return []
    const files: ChangedFileStat[] = []
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue
      const obj = entry as Record<string, unknown>
      if (typeof obj.path !== 'string' || !obj.path.trim()) continue
      files.push({
        path: obj.path.trim(),
        additions: typeof obj.additions === 'number' && Number.isFinite(obj.additions) ? obj.additions : 0,
        deletions: typeof obj.deletions === 'number' && Number.isFinite(obj.deletions) ? obj.deletions : 0
      })
    }
    return files
  } catch {
    return []
  }
}

function getStringField(meta: Record<string, unknown>, key: string): string | null {
  const val = meta[key]
  if (typeof val === 'string' && val.trim().length > 0) {
    return val.trim()
  }
  return null
}

function getStringArrayField(meta: Record<string, unknown>, key: string): string[] {
  const val = meta[key]
  if (!Array.isArray(val)) return []
  return val
    .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
    .map((entry) => entry.trim())
}

async function hasAgentsGuideFile(projectRoot: string): Promise<boolean> {
  try {
    await access(join(projectRoot, 'AGENTS.md'))
    return true
  } catch {
    return false
  }
}

function normalizeCandidatePath(relPath: string): string {
  return relPath.trim().replaceAll('\\', '/').replace(/^\.\//, '')
}

function parseBaselineMap(value: unknown): Record<string, number> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const out: Record<string, number> = {}
  for (const [rawKey, rawVal] of Object.entries(value as Record<string, unknown>)) {
    if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
      out[normalizeCandidatePath(rawKey)] = rawVal
    }
  }
  return out
}

export function selectNewlyGeneratedSpecPlan(
  candidates: readonly CandidatePlanFile[],
  context: {
    changedFiles?: readonly ChangedFileStat[]
    baseline?: Record<string, number> | null
    startedAt?: number | null
  }
): CandidatePlanFile | null {
  const active = candidates.filter((c) => !c.isArchived)
  if (active.length === 0) return null

  const changedSet = new Set(
    (context.changedFiles ?? []).map((f) => normalizeCandidatePath(f.path)).filter(Boolean)
  )
  const baseline = context.baseline ?? null
  const startedAt = typeof context.startedAt === 'number' && Number.isFinite(context.startedAt)
    ? context.startedAt
    : null

  const matches: CandidatePlanFile[] = []
  for (const candidate of active) {
    const rel = normalizeCandidatePath(candidate.relPath)
    const bundlePaths = [
      rel,
      candidate.bundle?.specPath ? normalizeCandidatePath(candidate.bundle.specPath) : '',
      candidate.bundle?.implPath ? normalizeCandidatePath(candidate.bundle.implPath) : '',
      candidate.bundle?.acceptPath ? normalizeCandidatePath(candidate.bundle.acceptPath) : ''
    ].filter(Boolean)

    const hitChanged = bundlePaths.some((p) => changedSet.has(p))
    const hitBaseline =
      baseline !== null
        ? !(rel in baseline) || Math.floor(candidate.mtimeMs) > baseline[rel]! + 10
        : startedAt !== null && candidate.mtimeMs >= startedAt - 2000

    if (hitChanged || hitBaseline) {
      matches.push(candidate)
    }
  }

  if (matches.length === 0) return null

  matches.sort((a, b) => {
    const aTriad = a.tier === 'triad' ? 0 : 1
    const bTriad = b.tier === 'triad' ? 0 : 1
    if (aTriad !== bTriad) return aTriad - bTriad

    const aCoding = normalizeCandidatePath(a.relPath).startsWith('.coding/plans/') ? 0 : 1
    const bCoding = normalizeCandidatePath(b.relPath).startsWith('.coding/plans/') ? 0 : 1
    if (aCoding !== bCoding) return aCoding - bCoding

    if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs
    return a.relPath.localeCompare(b.relPath)
  })

  return matches[0] ?? null
}

function buildDefaultExecutionDisplayText(
  workItem: WorkItemRecord,
  mode: WorkExecutionMode
): string {
  switch (mode) {
    case 'fix_bug':
      return `修复缺陷 [${workItem.code}] ${workItem.title}`
    case 'decompose_plan':
      return `拆解规划 [${workItem.code}] ${workItem.title}`
    case 'plan_preflight':
      return `只读预检 [${workItem.code}] ${workItem.title}`
    case 'implement':
    default:
      return `执行任务 [${workItem.code}] ${workItem.title}`
  }
}

function resolveExecutionMode(workItem: WorkItemRecord, mode?: WorkExecutionMode): WorkExecutionMode {
  if (mode) return mode
  return workItem.kind === 'bug' ? 'fix_bug' : 'implement'
}

function resolveThreadKind(workItem: WorkItemRecord, mode: WorkExecutionMode): ThreadKind {
  if (workItem.kind === 'bug' || mode === 'fix_bug') {
    return 'bug_fix'
  }
  return 'task_exec'
}

function modeObjectiveText(mode: WorkExecutionMode): string {
  switch (mode) {
    case 'fix_bug':
      return 'Diagnose the root cause of this bug, implement a clean fix without regressions, and verify that the reproduction case is resolved.'
    case 'decompose_plan':
      return 'Analyze this work item, inspect the codebase, and break it down into concrete actionable implementation tasks, steps, and verification criteria.'
    case 'plan_preflight':
      return 'STRICTLY READ-ONLY PLAN PREFLIGHT: Inspect the target files, dependencies, and project rules without modifying any file. Verify whether all prerequisites and file paths exist and check for conflicts. If blockers exist, output structured `[BLOCKED]` items classified as Tier A (manifest/naming/lint alignment), Tier B (shared-module patch), or Tier C (contract/product decision). Otherwise output a concise, concrete implementation plan.'
    case 'implement':
    default:
      return 'Implement this work item directly in the repository following project conventions, and verify the changes with relevant typechecks/tests.'
  }
}

/**
 * Compiles a focused, budget-conscious Context Packet prompt for Agent execution,
 * incorporating a lightweight `AGENTS.md` pointer, work item details, checklist steps,
 * bug/feature metadata, linked plan path, and any user-supplied extra instruction.
 */
export async function compileWorkItemContextPacket(
  input: CompileContextPacketInput
): Promise<string> {
  const { projectRoot, projectName, workItem, plan, extraInstruction } = input
  const mode = resolveExecutionMode(workItem, input.mode)
  const meta = parseMetaObject(workItem.metaJson)
  const hasAgents = await hasAgentsGuideFile(projectRoot)

  if (getStringField(meta, 'source') === 'slash_spec_draft') {
    const headerLines = [`# 三件套需求规划: [${workItem.code}] ${workItem.title}`]
    if (projectName?.trim()) {
      headerLines.push(`- 工程：${projectName.trim()}`)
    }
    if (hasAgents) {
      headerLines.push('- 仓库规范：如尚未加载，请遵循仓库根目录 `AGENTS.md`。')
    }
    const specSections: string[] = [headerLines.join('\n')]
    if (workItem.descriptionMd.trim()) {
      specSections.push(
        `## 需求描述\n${truncateText(workItem.descriptionMd, MAX_TEXT_FIELD_CHARS)}`
      )
    }
    if (extraInstruction?.trim()) {
      specSections.push(`## 输出要求\n${extraInstruction.trim()}`)
    }
    return specSections.join('\n\n')
  }

  const sections: string[] = []

  const headerLines = [
    `# Work Item Execution: [${workItem.code}] ${workItem.title}`,
    `- Mode: \`${mode}\``,
    `- Kind: \`${workItem.kind}\` | Priority: \`${workItem.priority.toUpperCase()}\` | Status: \`${workItem.status}\``
  ]
  if (projectName?.trim()) {
    headerLines.push(`- Project: ${projectName.trim()}`)
  }
  if (workItem.moduleTag.trim()) {
    headerLines.push(`- Module: \`${workItem.moduleTag.trim()}\``)
  }
  if (plan) {
    const planRef = plan.sourcePath ? ` (\`${plan.sourcePath}\`)` : ''
    headerLines.push(`- Linked Plan: [${plan.code}] ${plan.title}${planRef}`)
  }
  headerLines.push('', modeObjectiveText(mode))
  sections.push(headerLines.join('\n'))

  if (workItem.descriptionMd.trim()) {
    sections.push(`## Description\n${truncateText(workItem.descriptionMd, MAX_TEXT_FIELD_CHARS)}`)
  }

  if (workItem.acceptanceMd.trim()) {
    sections.push(
      `## Acceptance Criteria\n${truncateText(workItem.acceptanceMd, MAX_TEXT_FIELD_CHARS)}`
    )
  }

  const steps = workItem.steps ?? []
  if (steps.length > 0) {
    const stepLines = steps.map((step) => `- [${step.isDone ? 'x' : ' '}] ${step.title}`)
    sections.push(`## Checklist Steps\n${stepLines.join('\n')}`)
  }

  const metaBlocks: string[] = []
  const severity = getStringField(meta, 'severity')
  const reproSteps = getStringField(meta, 'reproSteps')
  const errorLog = getStringField(meta, 'errorLog')
  const rootCause = getStringField(meta, 'rootCause')
  const release = getStringField(meta, 'release')
  const specPath = getStringField(meta, 'specPath')
  const basis = getStringField(meta, 'basis')
  const outOfScope = getStringField(meta, 'outOfScope')
  const dependsOn = getStringArrayField(meta, 'dependsOn')
  const modifyFiles = getStringArrayField(meta, 'modifyFiles')
  const createFiles = getStringArrayField(meta, 'createFiles')
  const refFiles = getStringArrayField(meta, 'refFiles')
  const smokeAcs = getStringArrayField(meta, 'smokeAcs')

  if (severity) {
    metaBlocks.push(`- Severity: \`${severity}\``)
  }
  if (release) {
    metaBlocks.push(`- Target Release: \`${release}\``)
  }
  if (specPath) {
    metaBlocks.push(`- Spec Path: \`${specPath}\``)
  }
  if (basis) {
    metaBlocks.push(`- Basis: ${basis}`)
  }
  if (dependsOn.length > 0) {
    metaBlocks.push(`- Depends On: ${dependsOn.map((d) => `\`${d}\``).join(', ')}`)
  }
  if (smokeAcs.length > 0) {
    metaBlocks.push(`- Smoke Acceptance Cases: ${smokeAcs.map((ac) => `\`${ac}\``).join(', ')}`)
  }
  if (modifyFiles.length > 0) {
    metaBlocks.push(`### Files to Modify\n${modifyFiles.map((f) => `- \`${f}\``).join('\n')}`)
  }
  if (createFiles.length > 0) {
    metaBlocks.push(`### Files to Create\n${createFiles.map((f) => `- \`${f}\``).join('\n')}`)
  }
  if (refFiles.length > 0) {
    metaBlocks.push(`### Reference Examples\n${refFiles.map((f) => `- \`${f}\``).join('\n')}`)
  }
  if (outOfScope) {
    metaBlocks.push(`### Out of Scope\n${outOfScope}`)
  }
  if (reproSteps) {
    metaBlocks.push(`### Reproduction Steps\n${truncateText(reproSteps, MAX_TEXT_FIELD_CHARS)}`)
  }
  if (errorLog) {
    metaBlocks.push(`### Error Log / Stack Trace\n\`\`\`\n${truncateText(errorLog, MAX_ERROR_LOG_CHARS)}\n\`\`\``)
  }
  if (rootCause) {
    metaBlocks.push(`### Known Root Cause Notes\n${truncateText(rootCause, MAX_TEXT_FIELD_CHARS)}`)
  }
  if (metaBlocks.length > 0) {
    sections.push(`## Metadata\n${metaBlocks.join('\n\n')}`)
  }

  if (hasAgents) {
    sections.push(
      '## Project Guidelines\nFollow repository conventions in `AGENTS.md` (repository root) if not already loaded.'
    )
  }

  if (extraInstruction?.trim()) {
    sections.push(`## Additional Instructions\n${extraInstruction.trim()}`)
  }

  sections.push(
    '## Completion Report\nWhen finished, summarize the modified files, key changes made, and verification commands/results.'
  )

  return sections.join('\n\n')
}

function buildReviewRejectionPrompt(workItem: WorkItemRecord, feedback: string): string {
  const sections: string[] = [
    `# Review Feedback for [${workItem.code}] ${workItem.title}`,
    'The previous implementation was reviewed and sent back for revisions. Please address all feedback below in the current workspace and re-verify your changes.'
  ]

  const changedFiles = parseChangedFilesSafe(workItem.changedFilesJson)
  if (changedFiles.length > 0) {
    const fileList = changedFiles
      .slice(0, 25)
      .map((f) => `- \`${f.path}\` (+${f.additions} / -${f.deletions})`)
    sections.push(`## Current Changed Files\n${fileList.join('\n')}`)
  }

  sections.push(`## Reviewer Feedback\n${feedback}`)
  sections.push(
    'Please apply the requested fixes directly in the repository, run relevant checks/tests, and summarize what was updated.'
  )

  return sections.join('\n\n')
}

export class TaskExecutionService {
  private readonly engine: TaskExecutionEngine
  private readonly gitService: TaskExecutionGitService
  private readonly planSyncService: TaskExecutionPlanSyncService
  private readonly listTeamRoleConfigs?: (projectId: string) => TeamRoleConfig[]
  private readonly onWorkEvent: (event: WorkSyncEvent) => void
  private readonly onWorkItemAccepted?: TaskExecutionServiceOptions['onWorkItemAccepted']
  private readonly importPlanFile?: TaskExecutionServiceOptions['importPlanFile']
  private readonly discoverPlanFiles: (projectRoot: string) => Promise<CandidatePlanFile[]>
  private readonly offEngine: () => void
  private readonly threadQueues = new Map<string, Promise<void>>()
  private readonly pendingTasks = new Set<Promise<void>>()
  private disposed = false

  constructor(options: TaskExecutionServiceOptions) {
    this.engine = options.engine
    this.gitService = options.gitService
    this.planSyncService = options.planSyncService
    this.listTeamRoleConfigs = options.listTeamRoleConfigs
    this.onWorkEvent = options.onWorkEvent
    this.onWorkItemAccepted = options.onWorkItemAccepted
    this.importPlanFile = options.importPlanFile
    this.discoverPlanFiles = options.discoverPlanFiles ?? ((root) => discoverCandidatePlanFiles(root))

    this.offEngine = this.engine.onEvent((event) => {
      if (this.disposed) return
      if (event.type === 'turn.completed' || event.type === 'turn.failed') {
        this.enqueueThreadEvent(event.threadId, () => this.handleEngineTurnEnd(event))
      }
    })
  }

  private enqueueThreadEvent(threadId: string, task: () => Promise<void>): void {
    const prev = this.threadQueues.get(threadId) ?? Promise.resolve()
    const run = prev
      .catch(() => {})
      .then(async () => {
        if (this.disposed) return
        await task()
      })
      .catch(() => {
        // Never allow background completion handlers to reject unhandled
      })

    this.threadQueues.set(threadId, run)
    this.pendingTasks.add(run)
    void run.finally(() => {
      this.pendingTasks.delete(run)
      if (this.threadQueues.get(threadId) === run) {
        this.threadQueues.delete(threadId)
      }
    })
  }

  /** Waits for any in-flight engine event handlers (useful for clean shutdown & deterministic tests). */
  async flushPendingEvents(): Promise<void> {
    while (this.pendingTasks.size > 0) {
      await Promise.all(Array.from(this.pendingTasks))
    }
  }

  private async syncWorkItemStatusSafely(
    projectId: string,
    planId: string | null,
    workItemId: string,
    status: WorkItemStatus
  ): Promise<void> {
    if (!planId) return
    try {
      await this.planSyncService.writeWorkItemStatusToFile({
        projectId,
        planId,
        workItemId,
        status
      })
    } catch {
      // File sync failures should never block SQLite state transitions or event emission
    }
  }

  private async handleEngineTurnEnd(
    event: Extract<EngineStreamEvent, { type: 'turn.completed' | 'turn.failed' }>
  ): Promise<void> {
    const thread = this.engine.getThread(event.threadId)
    if (!thread?.workItemId) {
      return
    }

    const workItem = this.engine.getWorkItem(thread.workItemId)
    if (!workItem) {
      return
    }

    const project = this.engine.getProject(workItem.projectId)
    if (!project) {
      return
    }

    const [changedFiles, headCommit] = await Promise.all([
      this.gitService.getWorkingDiffStats(project.rootPath, workItem.baseCommit),
      this.gitService.getHeadCommit(project.rootPath)
    ])

    if (this.disposed) return

    const freshItem = this.engine.getWorkItem(workItem.id)
    if (!freshItem) {
      return
    }

    const patch: UpdateWorkItemPatch = {
      changedFilesJson: JSON.stringify(changedFiles),
      ...(headCommit !== null ? { headCommit } : {})
    }

    let statusToSync: WorkItemStatus | null = null

    if (event.type === 'turn.completed') {
      const meta = parseMetaObject(freshItem.metaJson)
      const wasPlanPreflight = meta.lastExecutionMode === 'plan_preflight'
      const isSlashSpecDraft = getStringField(meta, 'source') === 'slash_spec_draft'
      if (event.status === 'completed') {
        if ('blockedReason' in meta || 'lastError' in meta) {
          delete meta.blockedReason
          delete meta.lastError
          patch.metaJson = JSON.stringify(meta)
        }
        if (isSlashSpecDraft) {
          const candidates = await this.discoverPlanFiles(project.rootPath).catch(() => [])
          const baseline = parseBaselineMap(meta.specDraftBaseline)
          const startedAt =
            typeof meta.specDraftStartedAt === 'number' && Number.isFinite(meta.specDraftStartedAt)
              ? meta.specDraftStartedAt
              : null
          const candidate = selectNewlyGeneratedSpecPlan(candidates, {
            changedFiles,
            baseline,
            startedAt
          })

          if (candidate && this.importPlanFile) {
            const normalizedCandidateRel = normalizeCandidatePath(candidate.relPath)
            const prevImportedSource = getStringField(meta, 'autoImportedSourcePath')
            const isSameAlreadyImported = Boolean(
              getStringField(meta, 'autoImportedPlanId') &&
                prevImportedSource &&
                normalizeCandidatePath(prevImportedSource) === normalizedCandidateRel
            )
            try {
              const imported = await this.importPlanFile(project.id, candidate.relPath, {
                activate: true,
                autoImported: !isSameAlreadyImported
              })
              meta.autoImportedPlanId = imported.plan.id
              meta.autoImportedSourcePath = imported.plan.sourcePath ?? candidate.relPath
              const nextBaseline = baseline ?? {}
              nextBaseline[normalizedCandidateRel] = Math.floor(candidate.mtimeMs)
              meta.specDraftBaseline = nextBaseline
              patch.status = 'done'
              patch.completedAt = freshItem.completedAt ?? Date.now()
              patch.metaJson = JSON.stringify(meta)
            } catch (err) {
              meta.lastError =
                err instanceof Error ? err.message : '自动导入三件套计划失败，请稍后手动导入'
              patch.metaJson = JSON.stringify(meta)
              if (freshItem.status === 'in_progress') {
                patch.status = 'in_review'
              }
            }
          } else if (getStringField(meta, 'autoImportedPlanId')) {
            patch.status = 'done'
            patch.completedAt = freshItem.completedAt ?? Date.now()
          } else if (freshItem.status === 'in_progress') {
            patch.status = 'planning'
          }
        } else if (wasPlanPreflight) {
          meta.planPreflightAt = Date.now()
          delete meta.lastExecutionMode
          patch.metaJson = JSON.stringify(meta)
        } else if (freshItem.status === 'in_progress') {
          patch.status = 'in_review'
          statusToSync = 'in_review'
        }
      } else if (wasPlanPreflight) {
        delete meta.lastExecutionMode
        patch.metaJson = JSON.stringify(meta)
      }
      // For `status === 'stopped'` (user cancelled turn), preserve current status & partial diff stats.
    } else if (event.type === 'turn.failed') {
      const meta = parseMetaObject(freshItem.metaJson)
      const wasPlanPreflight = meta.lastExecutionMode === 'plan_preflight'
      if (wasPlanPreflight) {
        delete meta.lastExecutionMode
      }
      meta.lastError = event.message
      if (!wasPlanPreflight && freshItem.status === 'in_progress' && !event.recoverable) {
        patch.status = 'blocked'
        statusToSync = 'blocked'
        meta.blockedReason = event.message
      }
      patch.metaJson = JSON.stringify(meta)
    }

    const updated = this.engine.updateWorkItem(freshItem.id, patch)
    if (!updated) {
      return
    }

    if (statusToSync && updated.planId) {
      await this.syncWorkItemStatusSafely(
        updated.projectId,
        updated.planId,
        updated.id,
        statusToSync
      )
    }

    this.onWorkEvent({
      type: 'workItem.updated',
      projectId: updated.projectId,
      workItem: updated
    })
  }

  /**
   * Returns another `in_progress` work item in the same project whose `activeThreadId`
   * currently has an active streaming turn, enabling a gentle non-blocking concurrent-edit warning.
   */
  checkConcurrentExecution(projectId: string, excludeWorkItemId?: string): WorkItemRecord | null {
    const activeItems = this.engine.listWorkItems(projectId, { status: 'in_progress' })
    for (const item of activeItems) {
      if (excludeWorkItemId && item.id === excludeWorkItemId) {
        continue
      }
      if (item.activeThreadId && this.engine.isThreadRunning(item.activeThreadId)) {
        return item
      }
    }
    return null
  }

  private resolveExecutionSelection(args: {
    projectId: string
    workItem: WorkItemRecord
    mode: WorkExecutionMode
    isSlashSpecDraft?: boolean
    explicitProvider?: ProviderId
    explicitModelId?: string | null
    explicitEffort?: EffortLevel | null
    fallbackProvider?: ProviderId
    fallbackModelId?: string | null
    fallbackEffort?: EffortLevel | null
  }): { provider?: ProviderId; modelId?: string | null; effort?: EffortLevel | null } {
    const projectPref = this.engine.getEffectiveProjectPreference?.(args.projectId) ?? null
    const appSettings = this.engine.getAppSettings?.()
    const defaultProvider = projectPref?.provider ?? appSettings?.defaultProvider
    const roles = this.engine.listProjectRoles?.(args.projectId) ?? []
    const roleConfigs = this.listTeamRoleConfigs?.(args.projectId) ?? []

    const resolved = resolveWorkItemRoleSelection({
      explicitProvider: args.explicitProvider,
      explicitModelId: args.explicitModelId,
      explicitEffort: args.explicitEffort,
      fallbackProvider: args.fallbackProvider,
      fallbackModelId: args.fallbackModelId,
      fallbackEffort: args.fallbackEffort,
      assigneeRoleId: args.workItem.assigneeRoleId,
      mode: args.mode,
      isSlashSpecDraft: args.isSlashSpecDraft,
      roles,
      roleConfigs,
      defaultProvider,
      projectPref
    })
    return {
      ...(resolved.provider !== undefined ? { provider: resolved.provider } : {}),
      ...(resolved.modelId !== undefined ? { modelId: resolved.modelId } : {}),
      ...(resolved.effort !== undefined ? { effort: resolved.effort } : {})
    }
  }

  /**
   * Launches Agent execution for a work item: captures git baseline, compiles Context Packet,
   * creates or reuses a dedicated Thread, transitions status to `in_progress`, syncs `.md`,
   * emits `workItem.updated`, and starts a non-blocking streaming turn.
   */
  async launchWorkItemExecution(
    input: LaunchWorkItemExecutionInput
  ): Promise<LaunchWorkItemExecutionResult> {
    const workItem = this.engine.getWorkItem(input.workItemId)
    if (!workItem) {
      throw new Error(`Work item not found: ${input.workItemId}`)
    }

    const project = this.engine.getProject(workItem.projectId)
    if (!project) {
      throw new Error(`Project not found: ${workItem.projectId}`)
    }

    const plan = workItem.planId ? this.engine.getPlan(workItem.planId) : null
    const mode = resolveExecutionMode(workItem, input.mode)
    const threadKind = resolveThreadKind(workItem, mode)

    const meta = parseMetaObject(workItem.metaJson)
    const isSlashSpecDraft = getStringField(meta, 'source') === 'slash_spec_draft'
    const resolvedSelection = this.resolveExecutionSelection({
      projectId: project.id,
      workItem,
      mode,
      isSlashSpecDraft,
      explicitProvider: input.provider,
      explicitModelId: input.modelId,
      explicitEffort: input.effort,
      fallbackProvider: input.fallbackProvider,
      fallbackModelId: input.fallbackModelId,
      fallbackEffort: input.fallbackEffort
    })
    const [capturedBaseCommit, compiledPrompt, existingCandidates] = await Promise.all([
      workItem.baseCommit === null
        ? this.gitService.getHeadCommit(project.rootPath)
        : Promise.resolve(workItem.baseCommit),
      compileWorkItemContextPacket({
        projectRoot: project.rootPath,
        projectName: project.name,
        workItem,
        plan,
        mode,
        extraInstruction: input.extraInstruction
      }),
      isSlashSpecDraft && meta.specDraftBaseline === undefined
        ? this.discoverPlanFiles(project.rootPath).catch(() => [])
        : Promise.resolve<CandidatePlanFile[] | null>(null)
    ])

    let thread: ThreadRecord | null = null
    if (input.reuseExistingThread && workItem.activeThreadId) {
      const existingThread = this.engine.getThread(workItem.activeThreadId)
      if (existingThread && existingThread.projectId === project.id) {
        if (this.engine.isThreadRunning(existingThread.id)) {
          throw new Error('该工作项关联的对话正在执行中，请先等待完成或停止')
        }
        if (existingThread.workItemId !== workItem.id) {
          thread =
            this.engine.linkThreadToWorkItem(existingThread.id, workItem.id, threadKind) ??
            existingThread
        } else {
          thread = existingThread
        }
      }
    }

    if (!thread) {
      thread = this.engine.createThread({
        projectId: project.id,
        title: `[${workItem.code}] ${workItem.title}`,
        provider: resolvedSelection.provider,
        modelId: resolvedSelection.modelId,
        effort: resolvedSelection.effort,
        workItemId: workItem.id,
        threadKind
      })
    }

    const isPlanPreflight = mode === 'plan_preflight' || input.executionMode === 'plan'
    let metaChanged = false
    if (isSlashSpecDraft && existingCandidates !== null) {
      const baseline: Record<string, number> = {}
      for (const cand of existingCandidates.slice(0, MAX_SPEC_BASELINE_ENTRIES)) {
        baseline[normalizeCandidatePath(cand.relPath)] = Math.floor(cand.mtimeMs)
      }
      meta.specDraftBaseline = baseline
      meta.specDraftStartedAt = Date.now()
      metaChanged = true
    }
    if ('blockedReason' in meta) {
      delete meta.blockedReason
      metaChanged = true
    }
    if ('lastError' in meta) {
      delete meta.lastError
      metaChanged = true
    }
    if (isPlanPreflight) {
      meta.lastExecutionMode = 'plan_preflight'
      metaChanged = true
    } else if ('lastExecutionMode' in meta) {
      delete meta.lastExecutionMode
      metaChanged = true
    }

    const nextStatus: WorkItemStatus = isPlanPreflight ? workItem.status : 'in_progress'

    const patch: UpdateWorkItemPatch = {
      ...(isPlanPreflight ? {} : { status: 'in_progress' }),
      activeThreadId: thread.id,
      ...(workItem.baseCommit === null && capturedBaseCommit !== null
        ? { baseCommit: capturedBaseCommit }
        : {}),
      ...(metaChanged ? { metaJson: JSON.stringify(meta) } : {})
    }

    const updatedWorkItem = this.engine.updateWorkItem(workItem.id, patch) ?? workItem

    if (!isPlanPreflight) {
      await this.syncWorkItemStatusSafely(
        updatedWorkItem.projectId,
        updatedWorkItem.planId,
        updatedWorkItem.id,
        nextStatus
      )
    }

    this.onWorkEvent({
      type: 'workItem.updated',
      projectId: updatedWorkItem.projectId,
      workItem: updatedWorkItem
    })

    try {
      const displayText =
        input.displayText?.trim() || buildDefaultExecutionDisplayText(workItem, mode)
      const turn = await this.engine.sendTurn({
        threadId: thread.id,
        text: compiledPrompt,
        displayText,
        provider: resolvedSelection.provider,
        modelId: resolvedSelection.modelId,
        effort: resolvedSelection.effort,
        persistPreference: false,
        ...(isPlanPreflight ? { executionMode: 'plan' } : {})
      })

      return {
        workItem: updatedWorkItem,
        thread: this.engine.getThread(thread.id) ?? thread,
        turn
      }
    } catch (err) {
      const rollbackPatch: UpdateWorkItemPatch = isPlanPreflight ? {} : { status: workItem.status }
      if (isPlanPreflight) {
        const currentMeta = parseMetaObject(updatedWorkItem.metaJson)
        if ('lastExecutionMode' in currentMeta) {
          delete currentMeta.lastExecutionMode
          rollbackPatch.metaJson = JSON.stringify(currentMeta)
        }
      }
      const restored =
        Object.keys(rollbackPatch).length > 0
          ? this.engine.updateWorkItem(workItem.id, rollbackPatch)
          : null
      if (restored) {
        if (!isPlanPreflight) {
          await this.syncWorkItemStatusSafely(
            restored.projectId,
            restored.planId,
            restored.id,
            restored.status
          )
        }
        this.onWorkEvent({
          type: 'workItem.updated',
          projectId: restored.projectId,
          workItem: restored
        })
      }
      throw err
    }
  }

  /**
   * Accepts a reviewed work item: optionally commits working changes, records `headCommit`
   * and `entity_links` (`implements` or `fixes` -> `commit`), marks status `done`,
   * syncs `.md` checkboxes to `[x]`, and emits `workItem.updated`.
   */
  async acceptWorkItem(input: AcceptWorkItemInput): Promise<AcceptWorkItemResult> {
    const workItem = this.engine.getWorkItem(input.workItemId)
    if (!workItem) {
      throw new Error(`Work item not found: ${input.workItemId}`)
    }

    const project = this.engine.getProject(workItem.projectId)
    if (!project) {
      throw new Error(`Project not found: ${workItem.projectId}`)
    }

    let commitHash: string | undefined

    if (input.commitChanges) {
      const prefix = workItem.kind === 'bug' ? 'fix' : 'feat'
      const message =
        input.commitMessage?.trim() || `${prefix}(${workItem.code}): ${workItem.title}`
      const commitRes = await this.gitService.commitProjectChanges(project.rootPath, message)
      if (!commitRes.ok) {
        return {
          workItem,
          commitError: commitRes.error ?? 'Failed to commit project changes'
        }
      }
      commitHash = commitRes.commitHash
    }

    const effectiveHeadCommit =
      commitHash ?? (await this.gitService.getHeadCommit(project.rootPath)) ?? workItem.headCommit

    const commitToLink =
      commitHash ??
      (effectiveHeadCommit && effectiveHeadCommit !== workItem.baseCommit
        ? effectiveHeadCommit
        : null)

    if (commitToLink) {
      this.engine.createEntityLink({
        projectId: workItem.projectId,
        srcType: 'work_item',
        srcId: workItem.id,
        dstType: 'commit',
        dstId: commitToLink,
        relation: workItem.kind === 'bug' ? 'fixes' : 'implements'
      })
    }

    const meta = parseMetaObject(workItem.metaJson)
    let metaChanged = false
    if ('blockedReason' in meta) {
      delete meta.blockedReason
      metaChanged = true
    }
    if ('lastError' in meta) {
      delete meta.lastError
      metaChanged = true
    }

    const updatedWorkItem =
      this.engine.updateWorkItem(workItem.id, {
        status: 'done',
        completedAt: Date.now(),
        ...(effectiveHeadCommit ? { headCommit: effectiveHeadCommit } : {}),
        ...(metaChanged ? { metaJson: JSON.stringify(meta) } : {})
      }) ?? workItem

    await this.syncWorkItemStatusSafely(
      updatedWorkItem.projectId,
      updatedWorkItem.planId,
      updatedWorkItem.id,
      'done'
    )

    this.onWorkEvent({
      type: 'workItem.updated',
      projectId: updatedWorkItem.projectId,
      workItem: updatedWorkItem
    })

    if (this.onWorkItemAccepted) {
      let acceptedFiles: ChangedFileStat[] = []
      try {
        const parsed: unknown = JSON.parse(updatedWorkItem.changedFilesJson || '[]')
        if (Array.isArray(parsed)) {
          acceptedFiles = parsed as ChangedFileStat[]
        }
      } catch {
        acceptedFiles = []
      }
      if (acceptedFiles.length === 0) {
        acceptedFiles = await this.gitService
          .getWorkingDiffStats(project.rootPath, updatedWorkItem.baseCommit)
          .catch(() => [])
      }
      this.onWorkItemAccepted({
        workItem: updatedWorkItem,
        commitHash: commitToLink ?? effectiveHeadCommit ?? null,
        changedFiles: acceptedFiles
      })
    }

    return {
      workItem: updatedWorkItem,
      ...(commitHash ? { commitHash } : {})
    }
  }

  /**
   * Rejects a work item during review: moves `in_review -> in_progress`, syncs `.md` back to `[/]`,
   * reuses `activeThreadId` (or creates one if missing), and sends a structured feedback turn.
   */
  async rejectWorkItem(input: RejectWorkItemInput): Promise<LaunchWorkItemExecutionResult> {
    const feedback = input.feedback.trim()
    if (!feedback) {
      throw new Error('打回重做需要填写审查反馈意见')
    }

    const workItem = this.engine.getWorkItem(input.workItemId)
    if (!workItem) {
      throw new Error(`Work item not found: ${input.workItemId}`)
    }

    const project = this.engine.getProject(workItem.projectId)
    if (!project) {
      throw new Error(`Project not found: ${workItem.projectId}`)
    }

    const threadKind = workItem.kind === 'bug' ? 'bug_fix' : 'task_exec'
    const rejectMode = resolveExecutionMode(workItem)
    const resolvedSelection = this.resolveExecutionSelection({
      projectId: project.id,
      workItem,
      mode: rejectMode,
      explicitProvider: input.provider,
      explicitModelId: input.modelId,
      explicitEffort: input.effort,
      fallbackProvider: input.fallbackProvider,
      fallbackModelId: input.fallbackModelId,
      fallbackEffort: input.fallbackEffort
    })
    let thread: ThreadRecord | null = null

    if (workItem.activeThreadId) {
      const existing = this.engine.getThread(workItem.activeThreadId)
      if (existing && existing.projectId === project.id) {
        if (this.engine.isThreadRunning(existing.id)) {
          throw new Error('该工作项关联的对话正在执行中，请先等待完成或停止')
        }
        if (existing.workItemId !== workItem.id) {
          thread =
            this.engine.linkThreadToWorkItem(existing.id, workItem.id, threadKind) ?? existing
        } else {
          thread = existing
        }
      }
    }

    if (!thread) {
      thread = this.engine.createThread({
        projectId: project.id,
        title: `[${workItem.code}] ${workItem.title}`,
        provider: resolvedSelection.provider,
        modelId: resolvedSelection.modelId,
        effort: resolvedSelection.effort,
        workItemId: workItem.id,
        threadKind
      })
    }

    const baseCommit =
      workItem.baseCommit === null
        ? await this.gitService.getHeadCommit(project.rootPath)
        : workItem.baseCommit

    const updatedWorkItem =
      this.engine.updateWorkItem(workItem.id, {
        status: 'in_progress',
        activeThreadId: thread.id,
        ...(workItem.baseCommit === null && baseCommit !== null ? { baseCommit } : {})
      }) ?? workItem

    await this.syncWorkItemStatusSafely(
      updatedWorkItem.projectId,
      updatedWorkItem.planId,
      updatedWorkItem.id,
      'in_progress'
    )

    this.onWorkEvent({
      type: 'workItem.updated',
      projectId: updatedWorkItem.projectId,
      workItem: updatedWorkItem
    })

    const feedbackPrompt = buildReviewRejectionPrompt(updatedWorkItem, feedback)
    try {
      const turn = await this.engine.sendTurn({
        threadId: thread.id,
        text: feedbackPrompt,
        displayText: `审查打回 [${updatedWorkItem.code}]：${feedback}`,
        provider: resolvedSelection.provider,
        modelId: resolvedSelection.modelId,
        effort: resolvedSelection.effort,
        persistPreference: false
      })

      return {
        workItem: updatedWorkItem,
        thread: this.engine.getThread(thread.id) ?? thread,
        turn
      }
    } catch (err) {
      const restored = this.engine.updateWorkItem(workItem.id, { status: workItem.status })
      if (restored) {
        await this.syncWorkItemStatusSafely(
          restored.projectId,
          restored.planId,
          restored.id,
          restored.status
        )
        this.onWorkEvent({
          type: 'workItem.updated',
          projectId: restored.projectId,
          workItem: restored
        })
      }
      throw err
    }
  }

  /** Unsubscribes from engine events cleanly. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.offEngine()
  }
}
