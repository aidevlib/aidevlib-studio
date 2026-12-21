import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  AppSettings,
  ChangedFileStat,
  ClearThreadContextResult,
  CreateEntityLinkInput,
  CreatePlanInput,
  CreateSpecPackageInput,
  CreateWorkItemInput,
  CreateWorkItemStepInput,
  EngineStreamEvent,
  EntityLinkRecord,
  PlanRecord,
  ProjectRecord,
  ProjectRoleRecord,
  ProviderProbeInfo,
  ResolveApprovalInput,
  SendTurnInput,
  SpecPackageRecord,
  ThreadRecord,
  ThreadTranscript,
  TurnUsage,
  UpdatePlanPatch,
  UpdateSpecPackagePatch,
  UpdateWorkItemPatch,
  UpdateWorkItemStepPatch,
  UpsertProjectRoleInput,
  WorkItemRecord,
  WorkItemStepRecord
} from '@aidevlib/agent-chat-engine'
import type { PlanSyncResult } from '../../../shared/ipc-contract'
import type { WriteStepStateInput, WriteStepStateResult } from '../../services/plan-file-sync'
import { parsePlanMarkdown, type ParsedPlanTask } from '../../services/plan-importer'
import { TeamCollabStore } from '../../services/team-collab-store'
import {
  TeamOrchestratorService,
  type TeamAttentionNotice,
  type TeamOrchestratorEngine,
  type TeamOrchestratorOptions
} from '../../services/team-orchestrator-service'

export interface MockImportPlanFileCall {
  projectId: string
  relPath: string
  options?: Parameters<NonNullable<TeamOrchestratorOptions['importPlanFile']>>[2]
  tasks: ParsedPlanTask[]
}

export interface MockImportPlanMarkdownCall {
  projectId: string
  bundle: Parameters<NonNullable<TeamOrchestratorOptions['importPlanMarkdown']>>[1]
  options?: Parameters<NonNullable<TeamOrchestratorOptions['importPlanMarkdown']>>[2]
  tasks: ParsedPlanTask[]
}

export interface MockEngineHarness {
  engine: TeamOrchestratorEngine
  emitEvent: (event: EngineStreamEvent) => void
  flushEvents: () => Promise<void>
  sentTurns: Array<SendTurnInput & { turnId: string }>
  resolvedApprovals: ResolveApprovalInput[]
  plans: Map<string, PlanRecord>
  specPackages: Map<string, SpecPackageRecord>
  workItems: Map<string, WorkItemRecord>
  workItemSteps: Map<string, WorkItemStepRecord>
  entityLinks: EntityLinkRecord[]
  threads: Map<string, ThreadRecord>
  roles: Map<string, ProjectRoleRecord>
  setTranscriptReply: (threadId: string, text: string) => void
  setThreadTurns: (threadId: string, turns: ThreadTranscript['turns']) => void
  /** Sets usage / completion time reported for the last assistant turn of a thread. */
  setTranscriptTurnMeta: (
    threadId: string,
    meta: { usage?: TurnUsage | null; completedAt?: number }
  ) => void
  clearedThreads: string[]
  forkedThreads: Array<{ sourceThreadId: string; assistantTurnId?: string; threadId: string }>
  /** When set, clearThreadContext returns `reason:'running'` for these thread ids. */
  runningThreads: Set<string>
  stoppedThreads: string[]
  importPlanFileCalls: MockImportPlanFileCall[]
  importPlanMarkdownCalls: MockImportPlanMarkdownCall[]
  writePlanStepStateCalls: WriteStepStateInput[]
  importPlanFile: NonNullable<TeamOrchestratorOptions['importPlanFile']>
  importPlanMarkdown: NonNullable<TeamOrchestratorOptions['importPlanMarkdown']>
  writePlanStepState: NonNullable<TeamOrchestratorOptions['writePlanStepState']>
}

export function createMockEngine(projectRoot: string): MockEngineHarness {
  const listeners = new Set<(event: EngineStreamEvent) => void>()
  const pendingListenerTasks = new Set<Promise<unknown>>()
  const sentTurns: Array<SendTurnInput & { turnId: string }> = []
  const resolvedApprovals: ResolveApprovalInput[] = []
  const plans = new Map<string, PlanRecord>()
  const specPackages = new Map<string, SpecPackageRecord>()
  const workItems = new Map<string, WorkItemRecord>()
  const workItemSteps = new Map<string, WorkItemStepRecord>()
  const entityLinks: EntityLinkRecord[] = []
  const threads = new Map<string, ThreadRecord>()
  const roles = new Map<string, ProjectRoleRecord>()
  const transcriptTextByThread = new Map<string, string>()
  const transcriptTurnsByThread = new Map<string, ThreadTranscript['turns']>()
  const transcriptMetaByThread = new Map<string, { usage?: TurnUsage | null; completedAt?: number }>()
  const clearedThreads: string[] = []
  const forkedThreads: Array<{ sourceThreadId: string; assistantTurnId?: string; threadId: string }> =
    []
  const runningThreads = new Set<string>()
  const stoppedThreads: string[] = []
  const importPlanFileCalls: MockImportPlanFileCall[] = []
  const importPlanMarkdownCalls: MockImportPlanMarkdownCall[] = []
  const writePlanStepStateCalls: WriteStepStateInput[] = []
  let idSeq = 1
  const nextId = (prefix: string): string => `${prefix}_${idSeq++}`

  const project: ProjectRecord = {
    id: 'proj_1',
    name: 'DemoApp',
    rootPath: projectRoot,
    isGitRepo: true,
    sortOrder: 0,
    createdAt: 1000,
    lastOpenedAt: 1000,
    settingsJson: '{}'
  }

  const providers: ProviderProbeInfo[] = [
    {
      id: 'claude',
      name: 'Claude Code',
      command: 'claude',
      installed: true,
      executablePath: '/usr/local/bin/claude',
      version: '1.0.0',
      installHint: '',
      supportsImages: true,
      probedAt: 1000
    },
    {
      id: 'codex',
      name: 'Codex',
      command: 'codex',
      installed: true,
      executablePath: '/usr/local/bin/codex',
      version: '1.0.0',
      installHint: '',
      supportsImages: true,
      probedAt: 1000
    },
    {
      id: 'antigravity',
      name: 'Antigravity',
      command: 'agy',
      installed: true,
      executablePath: '/usr/local/bin/agy',
      version: '2.0.0',
      installHint: '',
      supportsImages: true,
      probedAt: 1000
    }
  ]

  const settings: AppSettings = {
    theme: 'light',
    sendKey: 'enter',
    defaultProvider: 'claude',
    defaultModelId: 'claude-opus-4-6',
    defaultEffort: 'high',
    fontSize: 'default',
    chatWidth: 'wide',
    showContextUsage: true,
    showHiddenFiles: false,
    codeWordWrap: true
  }

  const engine: TeamOrchestratorEngine = {
    onEvent: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getProject: (projectId) => (projectId === project.id ? project : null),
    getEffectiveProjectPreference: () => ({
      provider: 'claude',
      modelId: 'claude-opus-4-6',
      effort: 'high'
    }),
    getAppSettings: () => settings,
    probeProviders: async () => providers,
    listProjectRoles: (projectId) =>
      Array.from(roles.values()).filter((r) => r.projectId === projectId),
    ensureDefaultProjectRoles: (projectId) =>
      Array.from(roles.values()).filter((r) => r.projectId === projectId),
    upsertProjectRole: (input: UpsertProjectRoleInput) => {
      const existing = Array.from(roles.values()).find(
        (r) => r.projectId === input.projectId && r.roleKey === input.roleKey
      )
      const now = Date.now()
      const rec: ProjectRoleRecord = {
        id: existing?.id ?? nextId('role'),
        projectId: input.projectId,
        roleKey: input.roleKey,
        name: input.name,
        assigneeType: input.assigneeType ?? 'bot',
        assigneeName: input.assigneeName ?? input.name,
        botId: input.botId ?? null,
        provider: input.provider ?? null,
        modelId: input.modelId ?? null,
        responsibilitiesMd: input.responsibilitiesMd ?? '',
        stageGatesJson: input.stageGatesJson ?? '[]',
        enabled: input.enabled ?? true,
        sortOrder: input.sortOrder ?? roles.size,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now
      }
      roles.set(rec.id, rec)
      return rec
    },
    deleteProjectRole: (roleId: string) => {
      roles.delete(roleId)
    },
    createPlan: (input: CreatePlanInput) => {
      const now = Date.now()
      const plan: PlanRecord = {
        id: nextId('plan'),
        projectId: input.projectId,
        code: input.code ?? `PLAN-${plans.size + 1}`,
        title: input.title,
        goal: input.goal ?? '',
        status: input.status ?? 'active',
        sourcePath: input.sourcePath ?? null,
        contentHash: '',
        lastSyncedAt: null,
        sortOrder: plans.size,
        createdAt: now,
        updatedAt: now
      }
      plans.set(plan.id, plan)
      return plan
    },
    getPlan: (planId) => plans.get(planId) ?? null,
    updatePlan: (planId, patch: UpdatePlanPatch) => {
      const existing = plans.get(planId)
      if (!existing) return null
      const updated: PlanRecord = { ...existing, ...patch, updatedAt: Date.now() }
      plans.set(planId, updated)
      return updated
    },
    listSpecPackages: (projectId) =>
      Array.from(specPackages.values()).filter((sp) => sp.projectId === projectId),
    getSpecPackage: (specPackageId) => specPackages.get(specPackageId) ?? null,
    createSpecPackage: (input: CreateSpecPackageInput) => {
      const now = Date.now()
      const spec: SpecPackageRecord = {
        id: nextId('spec'),
        projectId: input.projectId,
        milestoneId: input.milestoneId ?? null,
        planId: input.planId ?? null,
        prototypeId: input.prototypeId ?? null,
        activeThreadId: input.activeThreadId ?? null,
        code: input.code ?? `SPEC-${specPackages.size + 1}`,
        title: input.title,
        summary: input.summary ?? '',
        stage: input.stage ?? 'spec',
        specMd: input.specMd ?? '',
        planMd: input.planMd ?? '',
        testMd: input.testMd ?? '',
        roleSignoffsJson: input.roleSignoffsJson ?? '[]',
        archiveMd: input.archiveMd ?? '',
        archivedAt: input.archivedAt ?? null,
        createdAt: now,
        updatedAt: now
      }
      specPackages.set(spec.id, spec)
      return spec
    },
    updateSpecPackage: (specPackageId, patch: UpdateSpecPackagePatch) => {
      const existing = specPackages.get(specPackageId)
      if (!existing) return null
      const updated: SpecPackageRecord = { ...existing, ...patch, updatedAt: Date.now() }
      specPackages.set(specPackageId, updated)
      return updated
    },
    listWorkItems: (projectId, filter) =>
      Array.from(workItems.values()).filter((wi) => {
        if (wi.projectId !== projectId) return false
        if (filter?.planId !== undefined && wi.planId !== filter.planId) return false
        return true
      }),
    createWorkItem: (input: CreateWorkItemInput) => {
      const now = Date.now()
      const wi: WorkItemRecord = {
        id: nextId('wi'),
        projectId: input.projectId,
        planId: input.planId ?? null,
        parentId: input.parentId ?? null,
        milestoneId: input.milestoneId ?? null,
        specPackageId: input.specPackageId ?? null,
        assigneeRoleId: input.assigneeRoleId ?? null,
        code: input.code ?? `BUG-${workItems.size + 1}`,
        kind: input.kind,
        title: input.title,
        descriptionMd: input.descriptionMd ?? '',
        acceptanceMd: input.acceptanceMd ?? '',
        status: input.status ?? 'todo',
        priority: input.priority ?? 'p2',
        moduleTag: input.moduleTag ?? '',
        labelsJson: input.labelsJson ?? '[]',
        metaJson: input.metaJson ?? '{}',
        activeThreadId: null,
        baseCommit: null,
        headCommit: null,
        changedFilesJson: '[]',
        sortOrder: workItems.size,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
        steps: []
      }
      workItems.set(wi.id, wi)
      return wi
    },
    getWorkItem: (workItemId) => {
      const wi = workItems.get(workItemId)
      if (!wi) return null
      const steps = Array.from(workItemSteps.values())
        .filter((s) => s.workItemId === workItemId)
        .sort((a, b) => a.sortOrder - b.sortOrder)
      return { ...wi, steps }
    },
    updateWorkItem: (workItemId, patch: UpdateWorkItemPatch) => {
      const existing = workItems.get(workItemId)
      if (!existing) return null
      const updated: WorkItemRecord = {
        ...existing,
        ...patch,
        updatedAt: Date.now()
      }
      workItems.set(workItemId, updated)
      return updated
    },
    createWorkItemStep: (input: CreateWorkItemStepInput) => {
      const now = Date.now()
      const step: WorkItemStepRecord = {
        id: nextId('wstep'),
        workItemId: input.workItemId,
        title: input.title,
        isDone: input.isDone ?? false,
        sourceMarker: input.sourceMarker ?? 'manual',
        sourceLine: input.sourceLine ?? null,
        sortOrder: input.sortOrder ?? 0,
        updatedAt: now
      }
      workItemSteps.set(step.id, step)
      return step
    },
    updateWorkItemStep: (stepId, patch: UpdateWorkItemStepPatch) => {
      const existing = workItemSteps.get(stepId)
      if (!existing) return null
      const updated: WorkItemStepRecord = { ...existing, ...patch, updatedAt: Date.now() }
      workItemSteps.set(stepId, updated)
      return updated
    },
    createEntityLink: (input: CreateEntityLinkInput) => {
      const link: EntityLinkRecord = {
        id: nextId('link'),
        ...input,
        createdAt: Date.now()
      }
      entityLinks.push(link)
      return link
    },
    createThread: (input) => {
      const now = Date.now()
      const thread: ThreadRecord = {
        id: nextId('thr'),
        projectId: input?.projectId ?? null,
        title: input?.title ?? '新对话',
        titleSource: 'user',
        provider: input?.provider ?? 'claude',
        modelId: input?.modelId ?? null,
        effort: input?.effort ?? 'high',
        nativeSessionId: null,
        pinned: false,
        archived: false,
        workItemId: input?.workItemId ?? null,
        threadKind: input?.threadKind ?? 'chat',
        createdAt: now,
        updatedAt: now
      }
      threads.set(thread.id, thread)
      return thread
    },
    getThread: (threadId) => threads.get(threadId) ?? null,
    updateThreadSelection: (threadId, selection) => {
      const existing = threads.get(threadId)
      if (!existing) return null
      const updated: ThreadRecord = {
        ...existing,
        provider: selection.provider,
        modelId: selection.modelId,
        effort: selection.effort,
        updatedAt: Date.now()
      }
      threads.set(threadId, updated)
      return updated
    },
    getThreadTranscript: (threadId): ThreadTranscript | null => {
      const thread = threads.get(threadId)
      if (!thread) return null
      const customTurns = transcriptTurnsByThread.get(threadId)
      if (customTurns) {
        return { thread, turns: customTurns }
      }
      const text = transcriptTextByThread.get(threadId) ?? ''
      const meta = transcriptMetaByThread.get(threadId)
      return {
        thread,
        turns: text
          ? [
              {
                id: 'turn_reply',
                threadId,
                seq: 1,
                role: 'assistant',
                status: 'completed',
                provider: thread.provider,
                modelId: thread.modelId,
                effort: thread.effort,
                userText: '',
                attachments: [],
                usage: meta?.usage ?? null,
                createdAt: meta?.completedAt ?? Date.now(),
                completedAt: meta?.completedAt ?? Date.now(),
                durationMs: 120,
                items: [
                  {
                    id: 'item_1',
                    turnId: 'turn_reply',
                    seq: 1,
                    kind: 'text',
                    text,
                    status: 'completed',
                    meta: null,
                    updatedAt: Date.now()
                  }
                ]
              }
            ]
          : []
      }
    },
    sendTurn: async (input) => {
      const turnId = nextId('turn')
      sentTurns.push({ ...input, turnId })
      return { userTurnId: nextId('uturn'), assistantTurnId: turnId }
    },
    stopTurn: async (threadId) => {
      stoppedThreads.push(threadId)
      runningThreads.delete(threadId)
    },
    clearThreadContext: async (threadId): Promise<ClearThreadContextResult> => {
      if (runningThreads.has(threadId)) {
        return { cleared: false, dividerTurn: null, reason: 'running' }
      }
      clearedThreads.push(threadId)
      transcriptMetaByThread.delete(threadId)
      return { cleared: true, dividerTurn: null }
    },
    forkThread: async (threadId, assistantTurnId, options): Promise<ThreadRecord> => {
      const source = threads.get(threadId)
      if (!source) {
        throw new Error(`Thread not found: ${threadId}`)
      }
      if (runningThreads.has(threadId)) {
        throw new Error(`Thread is running: ${threadId}`)
      }
      const now = Date.now()
      const child: ThreadRecord = {
        ...source,
        id: nextId('thr'),
        title: options?.title?.trim() || `${source.title} (fork)`,
        threadKind: options?.threadKind ?? 'chat',
        createdAt: now,
        updatedAt: now
      }
      threads.set(child.id, child)
      const sourceTurns = transcriptTurnsByThread.get(threadId)
      if (sourceTurns) {
        const idx = assistantTurnId
          ? sourceTurns.findIndex((t) => t.id === assistantTurnId)
          : sourceTurns.length - 1
        transcriptTurnsByThread.set(
          child.id,
          idx >= 0 ? sourceTurns.slice(0, idx + 1) : [...sourceTurns]
        )
      } else {
        const sourceText = transcriptTextByThread.get(threadId)
        if (sourceText !== undefined) {
          transcriptTextByThread.set(child.id, sourceText)
        }
      }
      forkedThreads.push({ sourceThreadId: threadId, assistantTurnId, threadId: child.id })
      return child
    },
    resolveApproval: (input) => {
      resolvedApprovals.push(input)
      return true
    }
  }

  const runMockImport = (
    projectId: string,
    markdown: string,
    sourcePath: string | null,
    options?: {
      title?: string
      activate?: boolean
      parentWorkItemId?: string | null
      planId?: string | null
    }
  ): { result: PlanSyncResult; tasks: ParsedPlanTask[] } => {
    const parsed = parsePlanMarkdown(markdown, {
      sourcePath: sourcePath ?? undefined
    })
    let plan =
      (options?.planId ? plans.get(options.planId) : undefined) ??
      (sourcePath
        ? Array.from(plans.values()).find(
            (p) => p.projectId === projectId && p.sourcePath === sourcePath
          )
        : undefined)
    if (!plan) {
      plan = engine.createPlan({
        projectId,
        title: options?.title ?? parsed.title,
        goal: parsed.goal,
        status: options?.activate ? 'active' : 'draft',
        sourcePath
      })
    } else {
      plan =
        engine.updatePlan?.(plan.id, {
          title: options?.title ?? parsed.title,
          goal: parsed.goal,
          status: options?.activate ? 'active' : plan.status,
          ...(sourcePath !== null ? { sourcePath } : {})
        }) ?? plan
    }

    let addedTasks = 0
    let updatedTasks = 0
    let addedSteps = 0
    const existingByPlan = Array.from(workItems.values()).filter((wi) => wi.planId === plan!.id)
    for (let i = 0; i < parsed.tasks.length; i++) {
      const task = parsed.tasks[i]
      const existing = existingByPlan.find(
        (wi) => (task.code && wi.code === task.code) || wi.title === task.title
      )
      if (existing) {
        engine.updateWorkItem(existing.id, {
          title: task.title,
          status: task.status,
          priority: task.priority
        })
        updatedTasks++
      } else {
        const meta: Record<string, unknown> = {}
        if (options?.parentWorkItemId) {
          meta.requirementWorkItemId = options.parentWorkItemId
        }
        const wi = engine.createWorkItem({
          projectId,
          planId: plan.id,
          parentId: options?.parentWorkItemId ?? null,
          code: task.code ?? undefined,
          kind: 'task',
          title: task.title,
          descriptionMd: task.descriptionMd,
          acceptanceMd: task.acceptanceMd,
          status: task.status,
          priority: task.priority,
          moduleTag: task.moduleTag,
          metaJson: JSON.stringify(meta),
          sortOrder: i
        })
        addedTasks++
        for (let s = 0; s < task.steps.length; s++) {
          const step = task.steps[s]
          engine.createWorkItemStep({
            workItemId: wi.id,
            title: step.title,
            isDone: step.isDone,
            sourceMarker: 'file_sync',
            sourceLine: step.sourceLine,
            sortOrder: s
          })
          addedSteps++
        }
      }
    }

    return {
      tasks: parsed.tasks,
      result: {
        plan,
        direction: 'file_to_db',
        skipped: false,
        contentHash: `mock-hash-${parsed.tasks.length}`,
        addedTasks,
        updatedTasks,
        addedSteps,
        updatedSteps: 0,
        orphanedTaskIds: []
      }
    }
  }

  const importPlanFile: NonNullable<TeamOrchestratorOptions['importPlanFile']> = async (
    projectId,
    relPath,
    options
  ) => {
    let content = ''
    try {
      content = readFileSync(join(projectRoot, relPath), 'utf8')
    } catch {
      content = ''
    }
    const { result, tasks } = runMockImport(projectId, content, relPath, options)
    importPlanFileCalls.push({ projectId, relPath, options, tasks })
    return result
  }

  const importPlanMarkdown: NonNullable<TeamOrchestratorOptions['importPlanMarkdown']> = async (
    projectId,
    bundle,
    options
  ) => {
    const { result, tasks } = runMockImport(projectId, bundle.implMd, null, {
      ...options,
      title: bundle.title
    })
    importPlanMarkdownCalls.push({ projectId, bundle, options, tasks })
    return result
  }

  const writePlanStepState: NonNullable<TeamOrchestratorOptions['writePlanStepState']> = async (
    input
  ): Promise<WriteStepStateResult> => {
    writePlanStepStateCalls.push(input)
    return {
      updated: true,
      matchedLine: input.sourceLine ?? 1,
      contentHash: 'mock-step-hash'
    }
  }

  return {
    engine,
    emitEvent: (event) => {
      for (const listener of listeners) {
        const result: unknown = listener(event)
        if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
          const tracked = Promise.resolve(result).finally(() => {
            pendingListenerTasks.delete(tracked)
          })
          pendingListenerTasks.add(tracked)
        }
      }
    },
    flushEvents: async () => {
      while (pendingListenerTasks.size > 0) {
        await Promise.allSettled(pendingListenerTasks)
      }
    },
    sentTurns,
    resolvedApprovals,
    plans,
    specPackages,
    workItems,
    workItemSteps,
    entityLinks,
    threads,
    roles,
    setTranscriptReply: (threadId, text) => {
      transcriptTurnsByThread.delete(threadId)
      transcriptTextByThread.set(threadId, text)
    },
    setThreadTurns: (threadId, nextTurns) => {
      transcriptTurnsByThread.set(threadId, nextTurns)
    },
    setTranscriptTurnMeta: (threadId, meta) => {
      transcriptMetaByThread.set(threadId, meta)
    },
    clearedThreads,
    forkedThreads,
    runningThreads,
    stoppedThreads,
    importPlanFileCalls,
    importPlanMarkdownCalls,
    writePlanStepStateCalls,
    importPlanFile,
    importPlanMarkdown,
    writePlanStepState
  }
}

// ---------------------------------------------------------------------------
// Triad fixtures & turn helpers shared by the triad autoloop test suites
// ---------------------------------------------------------------------------

export interface TriadRepoFixture {
  root: string
  specRelPath: string
  implRelPath: string
  acceptRelPath: string
}

export const DEFAULT_TRIAD_IMPL_TASK_LINES = [
  '- [ ] **T1** Core Auth',
  '  - 修改：`apps/server/src/auth.ts`',
  '  - 冒烟：AC-01',
  '- [ ] **T2** UI Settings',
  '  - 修改：`apps/web/src/settings.tsx`',
  '  - 冒烟：AC-02',
  '- [ ] **T3** Integration Route',
  '  - 依赖：T1',
  '  - 新增：`apps/server/src/routes.ts`'
]

export function makeTriadRepoFixture(
  tempDirs: string[],
  options: { taskLines?: string[]; acceptLines?: string[] } = {}
): TriadRepoFixture {
  const root = mkdtempSync(join(tmpdir(), 'wb-triad-loop-'))
  tempDirs.push(root)
  const plansDir = join(root, '.coding', 'plans')
  mkdirSync(plansDir, { recursive: true })
  const specRelPath = '.coding/plans/demo-triad.md'
  const implRelPath = '.coding/plans/demo-triad-impl.md'
  const acceptRelPath = '.coding/plans/demo-triad-accept.md'
  writeFileSync(
    join(root, specRelPath),
    ['---', 'plan_format: 3', 'handoff_status: ready', '---', '# Demo Triad', '', '## 目标', '三角色自动闭环测试'].join('\n'),
    'utf8'
  )
  writeFileSync(
    join(root, implRelPath),
    [
      '---',
      'status: active',
      'plan: .coding/plans/demo-triad.md',
      '---',
      '# Demo Impl',
      '',
      '## 1. 任务包',
      ...(options.taskLines ?? DEFAULT_TRIAD_IMPL_TASK_LINES)
    ].join('\n'),
    'utf8'
  )
  writeFileSync(
    join(root, acceptRelPath),
    (
      options.acceptLines ?? [
        '# Demo Accept',
        '',
        '### AC-01 [API][P0] Auth passes',
        '- 期望：返回 200',
        '### AC-02 [UI][P1] UI renders',
        '- 期望：正常显示'
      ]
    ).join('\n'),
    'utf8'
  )
  return { root, specRelPath, implRelPath, acceptRelPath }
}

export function cleanupTempDirs(tempDirs: string[]): void {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
}

export const settle = (ms = 30): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Returns the most recent turn sent to a thread. */
export function lastTurnOn(
  harness: MockEngineHarness,
  threadId: string
): (SendTurnInput & { turnId: string }) | undefined {
  return [...harness.sentTurns].reverse().find((t) => t.threadId === threadId)
}

/** Simulates the CLI finishing the latest turn on `threadId` with `text`. */
export async function replyOnThread(
  harness: MockEngineHarness,
  threadId: string,
  text: string,
  options: { usage?: TurnUsage | null; waitMs?: number } = {}
): Promise<void> {
  const turn = lastTurnOn(harness, threadId)
  if (!turn) throw new Error(`no turn sent to ${threadId}`)
  harness.setTranscriptReply(threadId, text)
  harness.emitEvent({
    type: 'turn.completed',
    threadId,
    turnId: turn.turnId,
    status: 'completed',
    durationMs: 10,
    usage: options.usage ?? null
  })
  await harness.flushEvents()
  await settle(options.waitMs ?? 10)
}

export interface TriadServiceFixture {
  service: TeamOrchestratorService
  store: TeamCollabStore
  planId: string
  acceptWrites: Array<{ planId: string; count: number }>
  syncCalls: string[]
  commandCalls: Array<{ command: string; timeoutMs?: number }>
  attention: TeamAttentionNotice[]
  /** Mutable diff snapshot returned by `getWorkingDiffStats`. */
  diff: { files: ChangedFileStat[] }
}

export function createTriadService(
  harness: MockEngineHarness,
  repo: TriadRepoFixture,
  options: {
    commandRunner?: (command: string) => { exitCode: number; output?: string }
    now?: () => number
    planCode?: string
  } = {}
): TriadServiceFixture {
  const store = new TeamCollabStore(repo.root)
  const plan = harness.engine.createPlan({
    projectId: 'proj_1',
    code: options.planCode ?? 'DEMO-1',
    title: 'Demo Triad',
    sourcePath: repo.implRelPath
  })
  const acceptWrites: Array<{ planId: string; count: number }> = []
  const syncCalls: string[] = []
  const commandCalls: Array<{ command: string; timeoutMs?: number }> = []
  const attention: TeamAttentionNotice[] = []
  const diff: { files: ChangedFileStat[] } = { files: [] }
  const service = new TeamOrchestratorService({
    engine: harness.engine,
    store,
    gitService: {
      getHeadCommit: async () => 'base-1',
      getWorkingDiffStats: async () => diff.files.map((f) => ({ ...f })),
      getWorkingDiffPatch: async (_root, _base, files, maxLines) =>
        files.length > 0 && maxLines > 0 ? `diff --git a/${files[0]} b/${files[0]}\n+patched` : ''
    },
    planSyncService: {
      syncPlanFromFile: async (_pid, planId) => {
        syncCalls.push(planId)
        return {}
      },
      writeWorkItemStatusToFile: async () => ({}),
      writeAcceptanceEvidenceToFile: async (_pid, planId, outcomes) => {
        acceptWrites.push({ planId, count: outcomes.length })
        return { updatedCount: outcomes.length, acceptPath: repo.acceptRelPath }
      }
    },
    importPlanFile: harness.importPlanFile,
    importPlanMarkdown: harness.importPlanMarkdown,
    writePlanStepState: harness.writePlanStepState,
    commandRunner: async (_cwd, command, timeoutMs) => {
      commandCalls.push({ command, timeoutMs })
      const res = options.commandRunner?.(command) ?? { exitCode: 0, output: 'ok' }
      return { exitCode: res.exitCode, output: res.output ?? '', durationMs: 5 }
    },
    onTeamEvent: () => {},
    onWorkEvent: () => {},
    onAttention: (notice) => attention.push(notice),
    ...(options.now ? { now: options.now } : {})
  })
  return { service, store, planId: plan.id, acceptWrites, syncCalls, commandCalls, attention, diff }
}

/**
 * Legacy multi-step triad configuration (per-task implementers, read-only tester, verify gate).
 * New defaults run ONE full-stack implementer + executable tester; suites covering the legacy
 * mechanics opt back in explicitly.
 */
export const LEGACY_TRIAD_POLICY = {
  singleImplementer: false,
  verifyAccess: 'read_only' as const,
  confirmBeforeVerify: true
}
