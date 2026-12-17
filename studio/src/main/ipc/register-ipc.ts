import { execFile } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { CORE_PROVIDER_IDS } from '../../shared/ipc-contract'
import { getPlatformInstallCommand } from '../../shared/cli-install-catalog'
import type {
  AgentChatEngine,
  AppSettings,
  BotEscalationFilter,
  BotFilter,
  BotMessageFilter,
  BotStatus,
  CreateBotInput,
  CreateEntityLinkInput,
  CreateMilestoneInput,
  CreatePlanInput,
  CreatePrototypeInput,
  CreatePrototypeRevisionInput,
  CreateSpecPackageInput,
  CreateWorkItemInput,
  CreateWorkItemStepInput,
  EffortLevel,
  EntityLinkFilter,
  PermissionMode,
  PlanRecord,
  ProviderId,
  ReorderWorkItemEntry,
  ResolveApprovalInput,
  StopBackgroundTaskInput,
  ResolveQuestionInput,
  SendTurnInput,
  SpecPackageFilter,
  SpecPackageStage,
  ThreadKind,
  UpdateBotPatch,
  UpdateMilestonePatch,
  UpdatePlanPatch,
  UpdateProjectRolePatch,
  UpdatePrototypePatch,
  UpdateSpecPackagePatch,
  UpdateWorkItemPatch,
  UpdateWorkItemStepPatch,
  UpsertProjectRoleInput,
  WorkItemFilter,
  WorkItemStatus
} from '@aidevlib/agent-chat-engine'
import type {
  AcceptWorkItemInput,
  AppUpdatePreferencesPatch,
  CompleteTeamManualStepInput,
  HandbackTeamStepInput,
  TakeoverTeamStepInput,
  ExportPrototypeHtmlInput,
  LaunchWorkItemExecutionInput,
  PlanSyncResult,
  PmArchiveSpecPackInput,
  PmDecomposeSpecPackInput,
  PmGenerateSpecPackInput,
  PmSignoffSpecPackInput,
  PmSyncEvent,
  PostTeamBoardMessageInput,
  RecordQuickDeliveryInput,
  RejectWorkItemInput,
  ResolveBotEscalationInput,
  ResolveTeamApprovalInput,
  ResolveTriadBlockerInput,
  SimulateBotInboundInput,
  StartTeamPlanningInput,
  StartTriadAutopilotInput,
  SwitchTeamStepModelInput,
  UpdatePrototypeShareInput,
  UpdateTeamProjectSettingsInput,
  UpdateTeamStepPatch,
  UpsertTeamRoleConfigInput,
  WorkSyncEvent
} from '../../shared/ipc-contract'
import {
  checkoutGitBranch,
  commitProjectChanges,
  getGitCommitDiff,
  getGitCommitFiles,
  getGitDiff,
  getGitStatus,
  listGitBranches,
  listGitCommits
} from '../services/git-lite-service'
import {
  listDirectory,
  readFilePreview,
  readLocalFilePreview,
  resolveChatFilePath
} from '../services/file-browser-service'
import { searchProjectFiles } from '../services/project-files-service'
import {
  readClipboardCopiedFilePaths,
  resolveLocalFileAttachments
} from '../services/clipboard-files-service'
import {
  discoverCandidatePlanFiles,
  parsePlanBundle,
  resolveInRepo
} from '../services/plan-importer'
import type { PrototypeSharePort } from '../../shared/studio-extension-contract'
import type { AppUpdateService } from '../services/app-update-service'
import type { BotManagerService } from '../services/bot-manager-service'
import type { PlanFileSyncService } from '../services/plan-file-sync'
import type { PmWorkflowService } from '../services/pm-workflow-service'
import type { TaskExecutionService } from '../services/task-execution-service'
import type { TeamOrchestratorService } from '../services/team-orchestrator-service'
import type { WorkbenchTerminalService } from '../services/terminal-service'

export interface RegisterWorkbenchIpcOptions {
  engine: AgentChatEngine
  terminalService: WorkbenchTerminalService
  planSyncService: PlanFileSyncService
  taskExecutionService: TaskExecutionService
  pmWorkflowService: PmWorkflowService
  botManagerService: BotManagerService
  prototypeShareService: PrototypeSharePort | null
  teamOrchestratorService: TeamOrchestratorService
  appUpdateService: AppUpdateService
  emitWorkEvent: (event: WorkSyncEvent) => void
  emitPmEvent: (event: PmSyncEvent) => void
  dataDir: string
  getWindow: () => BrowserWindow | null
  onThemeChanged?: (theme: AppSettings['theme']) => void
}

function normalizeRelPath(relPath: string): string {
  return relPath.trim().replaceAll('\\', '/').replace(/^\.\//, '')
}

function sanitizePrototypeExportFileName(rawTitle: string): string {
  const withoutControl = Array.from(rawTitle.trim(), (ch) =>
    ch.charCodeAt(0) < 32 ? '-' : ch
  ).join('')
  const cleaned = withoutControl
    .replace(/[<>:"/\\|?*]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
  const base = cleaned || 'prototype'
  return base.toLowerCase().endsWith('.html') ? base : `${base}.html`
}

function createDisabledShareState(prototypeId: string): {
  prototypeId: string
  token: string
  running: boolean
  port: number | null
  localUrl: string | null
  lanEnabled: boolean
  lanUrls: string[]
  lanPrimaryUrl: string | null
  passcodeEnabled: boolean
  passcode: string | null
  connectedViewers: number
} {
  return {
    prototypeId,
    token: '',
    running: false,
    port: null,
    localUrl: null,
    lanEnabled: false,
    lanUrls: [],
    lanPrimaryUrl: null,
    passcodeEnabled: false,
    passcode: null,
    connectedViewers: 0
  }
}

function safeRealPath(targetPath: string): string {
  try {
    return realpathSync(targetPath)
  } catch {
    return resolve(targetPath)
  }
}

export function registerWorkbenchIpc(options: RegisterWorkbenchIpcOptions): () => void {
  const {
    engine,
    terminalService,
    planSyncService,
    taskExecutionService,
    pmWorkflowService,
    botManagerService,
    prototypeShareService,
    teamOrchestratorService,
    appUpdateService,
    emitWorkEvent,
    emitPmEvent,
    dataDir,
    getWindow,
    onThemeChanged
  } = options

  const offEngine = engine.onEvent((event) => {
    const win = getWindow()
    if (win && !win.isDestroyed()) {
      win.webContents.send('engine:event', event)
    }
  })

  ipcMain.handle('workbench:bootstrap', async () => {
    const [projects, preferences, threads, providers, settings] = await Promise.all([
      Promise.resolve(engine.listProjects()),
      Promise.resolve(engine.listProjectPreferences()),
      Promise.resolve(engine.listThreads()),
      engine.probeProviders(false),
      Promise.resolve(engine.getAppSettings())
    ])
    return {
      projects,
      preferences,
      threads,
      providers,
      settings,
      dataDir,
      platform: process.platform
    }
  })

  // Projects
  ipcMain.handle('projects:pickFolder', async () => {
    const win = getWindow()
    const dialogOptions: Electron.OpenDialogOptions = {
      title: '添加本地工程目录',
      properties: ['openDirectory', 'createDirectory']
    }
    const res = win
      ? await dialog.showOpenDialog(win, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions)
    if (res.canceled || res.filePaths.length === 0) {
      return null
    }
    const rootPath = res.filePaths[0]
    if (!rootPath) return null
    const project = engine.addProject(rootPath)
    void planSyncService.watchProjectPlans(project.id)
    return project
  })

  ipcMain.handle('projects:add', (_e, rootPath: string, name?: string) => {
    const project = engine.addProject(rootPath, name)
    void planSyncService.watchProjectPlans(project.id)
    return project
  })

  ipcMain.handle('projects:remove', async (_e, projectId: string) => {
    planSyncService.unwatchProject(projectId)
    await engine.removeProject(projectId)
  })

  ipcMain.handle('projects:openInFinder', async (_e, targetPath: string) => {
    await shell.openPath(targetPath)
  })

  ipcMain.handle(
    'projects:setPreference',
    (
      _e,
      input: {
        projectId: string
        provider: ProviderId
        modelId: string | null
        effort: EffortLevel | null
        permissionMode?: PermissionMode
      }
    ) => {
      return engine.setProjectPreference(input)
    }
  )

  ipcMain.handle('projects:updateSettings', (_e, projectId: string, settingsJson: string) => {
    return engine.updateProjectSettings(projectId, settingsJson)
  })

  // Threads
  ipcMain.handle('threads:list', (_e, projectId?: string | null) => engine.listThreads(projectId))
  ipcMain.handle(
    'threads:create',
    (
      _e,
      input?: {
        projectId?: string | null
        title?: string
        provider?: ProviderId
        modelId?: string | null
        effort?: EffortLevel | null
        permissionMode?: PermissionMode
        workItemId?: string | null
        threadKind?: ThreadKind
      }
    ) => engine.createThread(input)
  )
  ipcMain.handle(
    'threads:moveToProject',
    (_e, threadId: string, projectId: string | null) =>
      engine.moveThreadToProject(threadId, projectId)
  )
  ipcMain.handle(
    'threads:updateSelection',
    (
      _e,
      threadId: string,
      selection: {
        provider: ProviderId
        modelId: string | null
        effort: EffortLevel | null
        permissionMode?: PermissionMode
      }
    ) => engine.updateThreadSelection(threadId, selection)
  )
  ipcMain.handle('threads:rename', (_e, threadId: string, title: string) =>
    engine.renameThread(threadId, title)
  )
  ipcMain.handle('threads:pin', (_e, threadId: string, pinned: boolean) =>
    engine.pinThread(threadId, pinned)
  )
  ipcMain.handle('threads:delete', (_e, threadId: string) => engine.deleteThread(threadId))
  ipcMain.handle('threads:clearContext', (_e, threadId: string) =>
    engine.clearThreadContext(threadId)
  )
  ipcMain.handle('threads:getTranscript', (_e, threadId: string) =>
    engine.getThreadTranscript(threadId)
  )

  // Chat streaming
  ipcMain.handle('chat:sendTurn', (_e, input: SendTurnInput) => engine.sendTurn(input))
  ipcMain.handle('chat:stopTurn', (_e, threadId: string) => engine.stopTurn(threadId))
  ipcMain.handle('chat:stopBackgroundTask', (_e, input: StopBackgroundTaskInput) =>
    engine.stopBackgroundTask(input)
  )
  ipcMain.handle('chat:resolveApproval', (_e, input: ResolveApprovalInput) =>
    engine.resolveApproval(input)
  )
  ipcMain.handle('chat:resolveQuestion', (_e, input: ResolveQuestionInput) =>
    engine.resolveQuestion(input)
  )

  // Providers
  ipcMain.handle('providers:probe', (_e, forceRefresh?: boolean) =>
    engine.probeProviders(forceRefresh)
  )
  ipcMain.handle('providers:listModels', (_e, providerId: ProviderId, cwd?: string) =>
    engine.listProviderModels(providerId, cwd)
  )
  ipcMain.handle('commands:list', (_e, providerId: ProviderId, cwd?: string) =>
    engine.listSlashCommands(providerId, cwd)
  )

  // Lightweight Git
  ipcMain.handle('git:status', (_e, projectPath: string) => getGitStatus(projectPath))
  ipcMain.handle('git:branches', (_e, projectPath: string) => listGitBranches(projectPath))
  ipcMain.handle('git:checkout', (_e, projectPath: string, branch: string) =>
    checkoutGitBranch(projectPath, branch)
  )
  ipcMain.handle('git:diff', (_e, projectPath: string, filePath?: string) =>
    getGitDiff(projectPath, filePath)
  )
  ipcMain.handle('git:commits', (_e, projectPath: string, limit?: number) =>
    listGitCommits(projectPath, limit)
  )
  ipcMain.handle('git:commitFiles', (_e, projectPath: string, hash: string) =>
    getGitCommitFiles(projectPath, hash)
  )
  ipcMain.handle('git:commitDiff', (_e, projectPath: string, hash: string, filePath?: string) =>
    getGitCommitDiff(projectPath, hash, filePath)
  )
  ipcMain.handle('git:commit', (_e, projectPath: string, message: string) =>
    commitProjectChanges(projectPath, message)
  )

  // Project files & multi-type viewer
  ipcMain.handle('fs:searchFiles', (_e, projectPath: string, query: string) =>
    searchProjectFiles(projectPath, query)
  )
  ipcMain.handle(
    'fs:listDirectory',
    (_e, projectPath: string, relativeDir?: string, includeHidden?: boolean) =>
      listDirectory(projectPath, relativeDir, includeHidden)
  )
  ipcMain.handle('fs:readFilePreview', (_e, projectPath: string, relativePath: string) =>
    readFilePreview(projectPath, relativePath)
  )
  ipcMain.handle(
    'files:resolveChatPath',
    (
      _e,
      rawTarget: string,
      projectRoot?: string | null,
      hints?: import('../../shared/chat-path-resolution').ChatPathResolveHints | null
    ) => resolveChatFilePath(rawTarget, projectRoot, hints)
  )
  ipcMain.handle(
    'files:readLocalPreview',
    (_e, absolutePath: string, projectRoot?: string | null) =>
      readLocalFilePreview(absolutePath, projectRoot)
  )
  ipcMain.handle('clipboard:readCopiedFiles', () => readClipboardCopiedFilePaths())
  ipcMain.handle(
    'files:resolveLocalAttachments',
    (_e, paths: string[], projectRoot?: string | null) =>
      resolveLocalFileAttachments(paths, projectRoot)
  )

  // Plans & Bidirectional Markdown Sync
  ipcMain.handle('plans:list', (_e, projectId: string) => engine.listPlans(projectId))

  ipcMain.handle('plans:create', (_e, input: CreatePlanInput) => {
    const plan = engine.createPlan(input)
    if (plan.sourcePath) {
      void planSyncService.watchProjectPlans(plan.projectId)
    }
    emitWorkEvent({ type: 'plan.updated', projectId: plan.projectId, plan })
    return plan
  })

  ipcMain.handle('plans:update', (_e, planId: string, patch: UpdatePlanPatch) => {
    const before = engine.getPlan(planId)
    const plan = engine.updatePlan(planId, patch)
    if (!plan) return null
    if (patch.sourcePath !== undefined && patch.sourcePath !== before?.sourcePath) {
      void planSyncService.watchProjectPlans(plan.projectId)
    }
    emitWorkEvent({ type: 'plan.updated', projectId: plan.projectId, plan })
    return plan
  })

  ipcMain.handle('plans:delete', (_e, planId: string) => {
    const existing = engine.getPlan(planId)
    engine.deletePlan(planId)
    if (existing) {
      if (existing.sourcePath) {
        void planSyncService.watchProjectPlans(existing.projectId)
      }
      emitWorkEvent({ type: 'plan.deleted', projectId: existing.projectId, planId })
    }
  })

  ipcMain.handle(
    'plans:discoverFiles',
    async (_e, projectId: string, options?: { includeArchived?: boolean }) => {
      const project = engine.getProject(projectId)
      if (!project) {
        throw new Error(`Project not found: ${projectId}`)
      }
      return discoverCandidatePlanFiles(project.rootPath, options)
    }
  )

  ipcMain.handle('plans:previewFile', async (_e, projectId: string, relPath: string) => {
    const project = engine.getProject(projectId)
    if (!project) {
      throw new Error(`Project not found: ${projectId}`)
    }
    const normalizedRel = normalizeRelPath(relPath)
    resolveInRepo(project.rootPath, normalizedRel)
    return parsePlanBundle(project.rootPath, normalizedRel)
  })

  ipcMain.handle(
    'plans:importFile',
    async (
      _e,
      projectId: string,
      relPath: string,
      importOptions?: { title?: string; activate?: boolean; syncSpecPackage?: boolean }
    ): Promise<PlanSyncResult> => {
      const rawResult = await planSyncService.importPlanFromFile(
        projectId,
        relPath,
        importOptions?.title ? { title: importOptions.title } : {}
      )

      if (importOptions?.activate && rawResult.plan.status !== 'active') {
        engine.updatePlan(rawResult.plan.id, { status: 'active' })
      }

      const fullPlan: PlanRecord =
        engine.getPlan(rawResult.plan.id) ??
        ({
          ...rawResult.plan,
          sortOrder: rawResult.plan.sortOrder ?? 0,
          createdAt: rawResult.plan.createdAt ?? Date.now(),
          updatedAt: rawResult.plan.updatedAt ?? Date.now()
        } satisfies PlanRecord)

      // Link & sync Triad Bundle (spec + impl + accept) with SpecPackage automatically
      if (importOptions?.syncSpecPackage !== false && fullPlan.sourcePath) {
        const project = engine.getProject(projectId)
        if (project) {
          try {
            const bundleDoc = await parsePlanBundle(project.rootPath, fullPlan.sourcePath)
            if (bundleDoc.tier === 'triad' && bundleDoc.bundle) {
              const implRaw = bundleDoc.bundle.implPath
                ? await readFile(
                    resolveInRepo(project.rootPath, bundleDoc.bundle.implPath),
                    'utf8'
                  ).catch(() => '')
                : ''
              const acceptRaw = bundleDoc.bundle.acceptPath
                ? await readFile(
                    resolveInRepo(project.rootPath, bundleDoc.bundle.acceptPath),
                    'utf8'
                  ).catch(() => '')
                : ''
              const specMd = bundleDoc.specMarkdown ?? ''
              const stage: SpecPackageStage =
                bundleDoc.bundle.handoffStatus === 'done'
                  ? 'archived'
                  : bundleDoc.bundle.implStatus === 'returned' ||
                      bundleDoc.bundle.handoffStatus === 'accepting'
                    ? 'testing'
                    : bundleDoc.bundle.handoffStatus === 'drafting'
                      ? 'spec'
                      : 'implementing'

              const existingSpecs = engine.listSpecPackages(projectId)
              const matchedSpec = existingSpecs.find(
                (sp) => sp.planId === fullPlan.id || sp.code === fullPlan.code
              )
              const specPackage = matchedSpec
                ? engine.updateSpecPackage(matchedSpec.id, {
                    planId: fullPlan.id,
                    title: fullPlan.title,
                    summary: fullPlan.goal,
                    stage,
                    ...(specMd ? { specMd } : {}),
                    ...(implRaw ? { planMd: implRaw } : {}),
                    ...(acceptRaw ? { testMd: acceptRaw } : {})
                  })
                : engine.createSpecPackage({
                    projectId,
                    planId: fullPlan.id,
                    code: fullPlan.code,
                    title: fullPlan.title,
                    summary: fullPlan.goal,
                    stage,
                    specMd,
                    planMd: implRaw,
                    testMd: acceptRaw
                  })
              if (specPackage) {
                emitPmEvent({ type: 'spec.updated', projectId, specPackage })
              }
            }
          } catch {
            // SpecPackage sync is best-effort and must never fail plan import
          }
        }
      }

      await planSyncService.watchProjectPlans(projectId)
      emitWorkEvent({ type: 'plan.updated', projectId, plan: fullPlan })

      return {
        ...rawResult,
        plan: fullPlan
      }
    }
  )

  ipcMain.handle(
    'plans:inspectBundle',
    async (_e, projectId: string, planId: string) => {
      const project = engine.getProject(projectId)
      const plan = engine.getPlan(planId)
      if (!project || !plan || plan.projectId !== projectId || !plan.sourcePath) {
        return null
      }
      const canonicalSourcePath = normalizeRelPath(plan.sourcePath)
      const parsed = await parsePlanBundle(project.rootPath, canonicalSourcePath)
      return {
        ...parsed,
        planId: plan.id,
        canonicalSourcePath
      }
    }
  )

  ipcMain.handle(
    'plans:syncFile',
    async (_e, projectId: string, planId: string): Promise<PlanSyncResult> => {
      const rawResult = await planSyncService.syncPlanFromFile(projectId, planId, {
        force: true,
        ignoreSelfWriteCache: true
      })

      const fullPlan: PlanRecord =
        engine.getPlan(rawResult.plan.id) ??
        ({
          ...rawResult.plan,
          sortOrder: rawResult.plan.sortOrder ?? 0,
          createdAt: rawResult.plan.createdAt ?? Date.now(),
          updatedAt: rawResult.plan.updatedAt ?? Date.now()
        } satisfies PlanRecord)

      return {
        ...rawResult,
        plan: fullPlan
      }
    }
  )

  ipcMain.handle('plans:pickFile', async (_e, projectId: string): Promise<string | null> => {
    const project = engine.getProject(projectId)
    if (!project) {
      throw new Error(`Project not found: ${projectId}`)
    }
    const win = getWindow()
    const dialogOptions: Electron.OpenDialogOptions = {
      title: '选择本地 Markdown 计划文件',
      defaultPath: project.rootPath,
      properties: ['openFile'],
      filters: [{ name: 'Markdown Files', extensions: ['md', 'markdown'] }]
    }
    const res = win
      ? await dialog.showOpenDialog(win, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions)
    if (res.canceled || res.filePaths.length === 0) {
      return null
    }
    const selectedPath = res.filePaths[0]
    if (!selectedPath) {
      return null
    }

    const realRoot = safeRealPath(project.rootPath)
    const realSelected = safeRealPath(selectedPath)
    const rel = relative(realRoot, realSelected)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
      throw new Error('所选 Markdown 文件必须位于当前项目目录内')
    }

    const normalizedRel = normalizeRelPath(rel)
    // Re-validate through strict repo containment (guards symlinks & traversal)
    resolveInRepo(project.rootPath, normalizedRel)
    return normalizedRel
  })

  // Work Items, Steps & Entity Links
  ipcMain.handle('workItems:list', (_e, projectId: string, filter?: WorkItemFilter) =>
    engine.listWorkItems(projectId, filter)
  )

  ipcMain.handle('workItems:get', (_e, workItemId: string) => engine.getWorkItem(workItemId))

  ipcMain.handle('workItems:create', (_e, input: CreateWorkItemInput) => {
    const created = engine.createWorkItem(input)
    emitWorkEvent({ type: 'workItem.updated', projectId: created.projectId, workItem: created })
    return created
  })

  ipcMain.handle('workItems:update', async (_e, workItemId: string, patch: UpdateWorkItemPatch) => {
    const before = engine.getWorkItem(workItemId)
    const updated = engine.updateWorkItem(workItemId, patch)
    if (!updated) return null

    if (patch.status !== undefined && before && before.status !== updated.status && updated.planId) {
      await planSyncService
        .writeWorkItemStatusToFile({
          projectId: updated.projectId,
          planId: updated.planId,
          workItemId: updated.id,
          status: updated.status
        })
        .catch(() => {})
    }

    const refreshed = engine.getWorkItem(updated.id) ?? updated
    emitWorkEvent({ type: 'workItem.updated', projectId: refreshed.projectId, workItem: refreshed })
    return refreshed
  })

  ipcMain.handle('workItems:delete', (_e, workItemId: string) => {
    const existing = engine.getWorkItem(workItemId)
    engine.deleteWorkItem(workItemId)
    if (existing) {
      emitWorkEvent({
        type: 'workItem.deleted',
        projectId: existing.projectId,
        workItemId
      })
    }
  })

  ipcMain.handle(
    'workItems:reorder',
    async (_e, projectId: string, updates: ReorderWorkItemEntry[]) => {
      const prevStatusById = new Map<string, WorkItemStatus>()
      for (const entry of updates) {
        const existing = engine.getWorkItem(entry.id)
        if (existing && existing.projectId === projectId) {
          prevStatusById.set(entry.id, existing.status)
        }
      }

      const reordered = engine.reorderWorkItems(projectId, updates)

      for (const item of reordered) {
        if (item.planId && prevStatusById.get(item.id) !== item.status) {
          await planSyncService
            .writeWorkItemStatusToFile({
              projectId: item.projectId,
              planId: item.planId,
              workItemId: item.id,
              status: item.status
            })
            .catch(() => {})
        }
      }

      const refreshedList = reordered.map((item) => engine.getWorkItem(item.id) ?? item)
      for (const item of refreshedList) {
        emitWorkEvent({ type: 'workItem.updated', projectId: item.projectId, workItem: item })
      }
      return refreshedList
    }
  )

  ipcMain.handle('workItemSteps:create', (_e, input: CreateWorkItemStepInput) => {
    const step = engine.createWorkItemStep(input)
    const parent = engine.getWorkItem(step.workItemId)
    if (parent) {
      emitWorkEvent({ type: 'workItem.updated', projectId: parent.projectId, workItem: parent })
    }
    return step
  })

  ipcMain.handle(
    'workItemSteps:update',
    async (_e, stepId: string, patch: UpdateWorkItemStepPatch) => {
      const updated = engine.updateWorkItemStep(stepId, patch)
      if (!updated) return null

      const parent = engine.getWorkItem(updated.workItemId)
      if (parent) {
        if (patch.isDone !== undefined && parent.planId) {
          await planSyncService
            .writeStepStateToFile({
              projectId: parent.projectId,
              planId: parent.planId,
              workItemId: parent.id,
              stepId: updated.id,
              stepTitle: updated.title,
              sourceLine: updated.sourceLine,
              isDone: updated.isDone
            })
            .catch(() => {})
        }
        const refreshed = engine.getWorkItem(parent.id) ?? parent
        emitWorkEvent({
          type: 'workItem.updated',
          projectId: refreshed.projectId,
          workItem: refreshed
        })
        return refreshed.steps?.find((s) => s.id === updated.id) ?? updated
      }

      return updated
    }
  )

  ipcMain.handle('workItemSteps:delete', (_e, stepId: string) => {
    engine.deleteWorkItemStep(stepId)
  })

  ipcMain.handle('entityLinks:list', (_e, projectId: string, filter?: EntityLinkFilter) =>
    engine.listEntityLinks(projectId, filter)
  )

  ipcMain.handle('entityLinks:create', (_e, input: CreateEntityLinkInput) =>
    engine.createEntityLink(input)
  )

  ipcMain.handle('entityLinks:delete', (_e, id: string) => engine.deleteEntityLink(id))

  // Prototypes & Revisions
  ipcMain.handle('prototypes:list', (_e, projectId: string) => engine.listPrototypes(projectId))
  ipcMain.handle('prototypes:get', (_e, prototypeId: string) => engine.getPrototype(prototypeId))
  ipcMain.handle('prototypes:create', (_e, input: CreatePrototypeInput) =>
    engine.createPrototype(input)
  )
  ipcMain.handle('prototypes:update', (_e, prototypeId: string, patch: UpdatePrototypePatch) => {
    const updated = engine.updatePrototype(prototypeId, patch)
    if (updated) {
      prototypeShareService?.notifyPrototypeUpdated(prototypeId)
    }
    return updated
  })
  ipcMain.handle('prototypes:delete', (_e, prototypeId: string) => {
    engine.deletePrototype(prototypeId)
    prototypeShareService?.notifyPrototypeDeleted(prototypeId)
  })
  ipcMain.handle('prototypes:listRevisions', (_e, prototypeId: string) =>
    engine.listPrototypeRevisions(prototypeId)
  )
  ipcMain.handle('prototypes:createRevision', (_e, input: CreatePrototypeRevisionInput) => {
    const rev = engine.createPrototypeRevision(input)
    prototypeShareService?.notifyPrototypeUpdated(input.prototypeId)
    return rev
  })
  ipcMain.handle('prototypes:exportHtml', async (_e, input: ExportPrototypeHtmlInput) => {
    if (!prototypeShareService) {
      return { canceled: true }
    }
    const record = engine.getPrototype(input.prototypeId)
    const defaultName = sanitizePrototypeExportFileName(input.title ?? record?.title ?? 'prototype')
    const win = getWindow()
    const saveOpts = {
      title: '导出完整交互原型 HTML',
      defaultPath: defaultName,
      filters: [{ name: 'HTML 文件', extensions: ['html'] }]
    }
    const saveResult = win
      ? await dialog.showSaveDialog(win, saveOpts)
      : await dialog.showSaveDialog(saveOpts)
    if (saveResult.canceled || !saveResult.filePath) {
      return { canceled: true }
    }
    const exported = await prototypeShareService.exportHtmlToPath(input, saveResult.filePath)
    if (input.openAfterSave && exported.filePath) {
      await shell.openPath(exported.filePath)
    }
    return exported
  })
  ipcMain.handle('prototypes:getShareState', (_e, prototypeId: string) =>
    prototypeShareService
      ? prototypeShareService.getShareState(prototypeId)
      : createDisabledShareState(prototypeId)
  )
  ipcMain.handle(
    'prototypes:updateShare',
    (_e, prototypeId: string, input: UpdatePrototypeShareInput) =>
      prototypeShareService
        ? prototypeShareService.updateShareSettings(prototypeId, input)
        : createDisabledShareState(prototypeId)
  )
  ipcMain.handle('prototypes:stopShare', (_e, prototypeId: string) =>
    prototypeShareService
      ? prototypeShareService.stopShare(prototypeId)
      : createDisabledShareState(prototypeId)
  )
  ipcMain.handle(
    'prototypes:openLocalPreview',
    async (_e, prototypeId: string, screenId: string | null) => {
      if (!prototypeShareService) {
        return createDisabledShareState(prototypeId)
      }
      const state = await prototypeShareService.getShareState(prototypeId)
      if (state.localUrl) {
        const url = screenId
          ? `${state.localUrl}#/screen/${encodeURIComponent(screenId)}`
          : state.localUrl
        await shell.openExternal(url)
      }
      return state
    }
  )

  // Task Execution Loop
  ipcMain.handle(
    'workExecution:checkConcurrent',
    (_e, projectId: string, excludeWorkItemId?: string) =>
      taskExecutionService.checkConcurrentExecution(projectId, excludeWorkItemId)
  )

  ipcMain.handle('workExecution:launch', (_e, input: LaunchWorkItemExecutionInput) =>
    taskExecutionService.launchWorkItemExecution(input)
  )

  ipcMain.handle('workExecution:accept', (_e, input: AcceptWorkItemInput) =>
    taskExecutionService.acceptWorkItem(input)
  )

  ipcMain.handle('workExecution:reject', (_e, input: RejectWorkItemInput) =>
    taskExecutionService.rejectWorkItem(input)
  )

  // Project Management (Milestones, Roles, Spec Packages & Portfolio)
  ipcMain.handle('pm:getPortfolioSummary', (_e, projectId?: string) =>
    engine.getProjectPortfolioSummary(projectId)
  )

  ipcMain.handle('pm:listMilestones', (_e, projectId: string) => engine.listMilestones(projectId))
  ipcMain.handle('pm:getMilestone', (_e, milestoneId: string) => engine.getMilestone(milestoneId))
  ipcMain.handle('pm:createMilestone', (_e, input: CreateMilestoneInput) => {
    const milestone = engine.createMilestone(input)
    emitPmEvent({ type: 'milestone.updated', projectId: milestone.projectId, milestone })
    return milestone
  })
  ipcMain.handle('pm:updateMilestone', (_e, milestoneId: string, patch: UpdateMilestonePatch) => {
    const milestone = engine.updateMilestone(milestoneId, patch)
    if (milestone) {
      emitPmEvent({ type: 'milestone.updated', projectId: milestone.projectId, milestone })
    }
    return milestone
  })
  ipcMain.handle('pm:deleteMilestone', (_e, milestoneId: string) => {
    const existing = engine.getMilestone(milestoneId)
    engine.deleteMilestone(milestoneId)
    if (existing) {
      emitPmEvent({ type: 'milestone.deleted', projectId: existing.projectId, milestoneId })
    }
  })

  ipcMain.handle('pm:listRoles', (_e, projectId: string) => engine.listProjectRoles(projectId))
  ipcMain.handle('pm:ensureDefaultRoles', (_e, projectId: string) => {
    const beforeCount = engine.listProjectRoles(projectId).length
    const roles = engine.ensureDefaultProjectRoles(projectId)
    if (roles.length > beforeCount) {
      for (const role of roles) {
        emitPmEvent({ type: 'role.updated', projectId: role.projectId, role })
      }
    }
    return roles
  })
  ipcMain.handle('pm:upsertRole', (_e, input: UpsertProjectRoleInput) => {
    const role = engine.upsertProjectRole(input)
    emitPmEvent({ type: 'role.updated', projectId: role.projectId, role })
    return role
  })
  ipcMain.handle('pm:updateRole', (_e, roleId: string, patch: UpdateProjectRolePatch) => {
    const role = engine.updateProjectRole(roleId, patch)
    if (role) {
      emitPmEvent({ type: 'role.updated', projectId: role.projectId, role })
    }
    return role
  })
  ipcMain.handle('pm:deleteRole', (_e, roleId: string) => {
    const existing = engine.getProjectRole(roleId)
    engine.deleteProjectRole(roleId)
    if (existing) {
      teamOrchestratorService.removeTeamRoleConfig(existing.projectId, existing.roleKey)
      emitPmEvent({ type: 'role.deleted', projectId: existing.projectId, roleId })
    }
  })

  ipcMain.handle('pm:listSpecPackages', (_e, projectId: string, filter?: SpecPackageFilter) =>
    engine.listSpecPackages(projectId, filter)
  )
  ipcMain.handle('pm:getSpecPackage', (_e, specPackageId: string) =>
    engine.getSpecPackage(specPackageId)
  )
  ipcMain.handle('pm:createSpecPackage', (_e, input: CreateSpecPackageInput) => {
    const specPackage = engine.createSpecPackage(input)
    emitPmEvent({ type: 'spec.updated', projectId: specPackage.projectId, specPackage })
    return specPackage
  })
  ipcMain.handle(
    'pm:updateSpecPackage',
    (_e, specPackageId: string, patch: UpdateSpecPackagePatch) => {
      const specPackage = engine.updateSpecPackage(specPackageId, patch)
      if (specPackage) {
        emitPmEvent({ type: 'spec.updated', projectId: specPackage.projectId, specPackage })
      }
      return specPackage
    }
  )
  ipcMain.handle('pm:deleteSpecPackage', (_e, specPackageId: string) => {
    const existing = engine.getSpecPackage(specPackageId)
    engine.deleteSpecPackage(specPackageId)
    if (existing) {
      emitPmEvent({ type: 'spec.deleted', projectId: existing.projectId, specPackageId })
    }
  })
  ipcMain.handle('pm:generateSpecPackage', (_e, input: PmGenerateSpecPackInput) =>
    pmWorkflowService.generateSpecPackageDocs(input)
  )
  ipcMain.handle('pm:decomposeSpecPackage', (_e, input: PmDecomposeSpecPackInput) =>
    pmWorkflowService.decomposeSpecPackage(input)
  )
  ipcMain.handle('pm:signoffSpecPackage', (_e, input: PmSignoffSpecPackInput) =>
    pmWorkflowService.signoffSpecPackage(input)
  )
  ipcMain.handle('pm:archiveSpecPackage', (_e, input: PmArchiveSpecPackInput) =>
    pmWorkflowService.archiveSpecPackage(input)
  )

  // Multi-BOT Command Center
  ipcMain.handle('bot:list', (_e, filter?: BotFilter) => engine.listBots(filter))
  ipcMain.handle('bot:get', (_e, botId: string) => engine.getBot(botId))
  ipcMain.handle('bot:create', (_e, input: CreateBotInput) => botManagerService.createBot(input))
  ipcMain.handle('bot:update', (_e, botId: string, patch: UpdateBotPatch) =>
    botManagerService.updateBot(botId, patch)
  )
  ipcMain.handle('bot:delete', (_e, botId: string) => botManagerService.deleteBot(botId))
  ipcMain.handle('bot:setStatus', (_e, botId: string, status: BotStatus) =>
    botManagerService.setBotStatus(botId, status)
  )
  ipcMain.handle('bot:testChannel', (_e, botId: string) =>
    botManagerService.testBotChannel(botId)
  )
  ipcMain.handle('bot:getWebhookInfo', (_e, botId?: string) =>
    botManagerService.getBotWebhookInfo(botId)
  )
  ipcMain.handle('bot:listMessages', (_e, filter?: BotMessageFilter) =>
    engine.listBotMessages(filter)
  )
  ipcMain.handle('bot:simulateInbound', (_e, input: SimulateBotInboundInput) =>
    botManagerService.simulateBotInbound(input)
  )
  ipcMain.handle('bot:runPatrol', (_e, botId: string) => botManagerService.runBotPatrol(botId))
  ipcMain.handle('bot:listEscalations', (_e, filter?: BotEscalationFilter) =>
    engine.listBotEscalations(filter)
  )
  ipcMain.handle('bot:countPendingEscalations', (_e, projectId?: string | null) =>
    engine.countPendingEscalations(projectId)
  )
  ipcMain.handle('bot:resolveEscalation', (_e, input: ResolveBotEscalationInput) =>
    botManagerService.resolveBotEscalation(input)
  )

  // Cross-CLI /team Multi-Agent Collaboration & Project Delivery Changelog
  ipcMain.handle('team:getProjectSettings', (_e, projectId: string) =>
    teamOrchestratorService.getTeamProjectSettings(projectId)
  )
  ipcMain.handle('team:updateProjectSettings', (_e, input: UpdateTeamProjectSettingsInput) =>
    teamOrchestratorService.updateTeamProjectSettings(input)
  )
  ipcMain.handle('team:listRoleConfigs', (_e, projectId: string) =>
    teamOrchestratorService.listTeamRoleConfigs(projectId)
  )
  ipcMain.handle('team:upsertRoleConfig', (_e, input: UpsertTeamRoleConfigInput) =>
    teamOrchestratorService.upsertTeamRoleConfig(input)
  )
  ipcMain.handle('team:applyDefaultPreset', (_e, projectId: string) =>
    teamOrchestratorService.applyDefaultTeamPreset(projectId)
  )
  ipcMain.handle(
    'team:listRuns',
    (_e, projectId?: string | null, sourceThreadId?: string | null) =>
      teamOrchestratorService.listTeamRuns(projectId, sourceThreadId)
  )
  ipcMain.handle('team:getRun', (_e, runId: string) => teamOrchestratorService.getTeamRun(runId))
  ipcMain.handle('team:startPlanning', (_e, input: StartTeamPlanningInput) =>
    teamOrchestratorService.startTeamPlanning(input)
  )
  ipcMain.handle('team:startTriadAutopilot', (_e, input: StartTriadAutopilotInput) =>
    teamOrchestratorService.startTriadAutopilot(input)
  )
  ipcMain.handle('team:resolveTriadBlocker', (_e, input: ResolveTriadBlockerInput) =>
    teamOrchestratorService.resolveTriadBlocker(input)
  )
  ipcMain.handle(
    'team:updatePlanStep',
    (_e, runId: string, stepId: string, patch: UpdateTeamStepPatch) =>
      teamOrchestratorService.updateTeamPlanStep(runId, stepId, patch)
  )
  ipcMain.handle('team:switchStepModel', (_e, input: SwitchTeamStepModelInput) =>
    teamOrchestratorService.switchTeamStepModel(input)
  )
  ipcMain.handle('team:postBoardMessage', (_e, input: PostTeamBoardMessageInput) =>
    teamOrchestratorService.postTeamBoardMessage(input)
  )
  ipcMain.handle('team:approveAndRun', (_e, runId: string) =>
    teamOrchestratorService.approveAndRunTeamPlan(runId)
  )
  ipcMain.handle('team:cancelRun', (_e, runId: string) =>
    teamOrchestratorService.cancelTeamRun(runId)
  )
  ipcMain.handle('team:deleteRun', (_e, runId: string) =>
    teamOrchestratorService.deleteTeamRun(runId)
  )
  ipcMain.handle('team:resolveApproval', (_e, input: ResolveTeamApprovalInput) =>
    teamOrchestratorService.resolveTeamApproval(input)
  )
  ipcMain.handle('team:completeManualStep', (_e, input: CompleteTeamManualStepInput) =>
    teamOrchestratorService.completeTeamManualStep(input)
  )
  ipcMain.handle('team:takeoverStep', (_e, input: TakeoverTeamStepInput) =>
    teamOrchestratorService.takeoverTeamStep(input)
  )
  ipcMain.handle('team:handbackStep', (_e, input: HandbackTeamStepInput) =>
    teamOrchestratorService.handbackTeamStep(input)
  )
  ipcMain.handle('team:listChangeLogs', (_e, projectId?: string | null) =>
    teamOrchestratorService.listProjectChangeLogs(projectId)
  )
  ipcMain.handle('team:recordQuickDelivery', (_e, input: RecordQuickDeliveryInput) =>
    teamOrchestratorService.recordQuickDelivery(input)
  )

  // On-demand Rust PTY terminal
  ipcMain.handle(
    'terminal:create',
    (_e, input: { sessionId: string; cwd: string; cols: number; rows: number }) =>
      terminalService.createSession(input)
  )
  ipcMain.handle('terminal:write', (_e, sessionId: string, data: string) =>
    terminalService.write(sessionId, data)
  )
  ipcMain.handle('terminal:resize', (_e, sessionId: string, cols: number, rows: number) =>
    terminalService.resize(sessionId, cols, rows)
  )
  ipcMain.handle('terminal:kill', (_e, sessionId: string) => terminalService.kill(sessionId))
  ipcMain.handle('terminal:clear', (_e, sessionId: string) => terminalService.clear(sessionId))

  // Settings & external links
  ipcMain.handle('settings:get', () => engine.getAppSettings())
  ipcMain.handle('settings:update', (_e, patch: Partial<AppSettings>) => {
    const updated = engine.updateAppSettings(patch)
    if (patch.theme !== undefined) {
      onThemeChanged?.(updated.theme)
    }
    return updated
  })
  ipcMain.handle('shell:openExternal', async (_e, url: string) => {
    if (/^https?:\/\//i.test(url)) {
      await shell.openExternal(url)
    }
  })
  ipcMain.handle(
    'shell:openLocalPath',
    async (_e, absolutePath: string): Promise<{ ok: boolean; error?: string }> => {
      const target = typeof absolutePath === 'string' ? absolutePath.trim() : ''
      if (!target) {
        return { ok: false, error: '路径为空' }
      }
      try {
        await stat(target)
      } catch {
        return { ok: false, error: `路径不存在或无法访问: ${target}` }
      }
      try {
        const errorMessage = await shell.openPath(target)
        if (errorMessage) {
          return { ok: false, error: errorMessage }
        }
        return { ok: true }
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err)
        }
      }
    }
  )

  const execFileAsync = promisify(execFile)
  ipcMain.handle(
    'shell:launchCliInstallInTerminal',
    async (
      _e,
      providerId: ProviderId
    ): Promise<{ ok: boolean; launched: boolean; command: string | null; error?: string }> => {
      if (!CORE_PROVIDER_IDS.includes(providerId)) {
        return { ok: false, launched: false, command: null, error: '未知的 CLI 供应商' }
      }
      const command = getPlatformInstallCommand(providerId, process.platform)
      if (!command) {
        return {
          ok: false,
          launched: false,
          command: null,
          error: '该 CLI 需通过桌面客户端或官方安装指引完成配置'
        }
      }

      if (process.platform === 'darwin') {
        try {
          await execFileAsync('osascript', [
            '-e',
            'tell application "Terminal" to activate',
            '-e',
            `tell application "Terminal" to do script ${JSON.stringify(command)}`
          ])
          return { ok: true, launched: true, command }
        } catch (err) {
          return {
            ok: false,
            launched: false,
            command,
            error: err instanceof Error ? err.message : String(err)
          }
        }
      }

      if (process.platform === 'win32') {
        try {
          await execFileAsync('cmd.exe', ['/c', 'start', 'powershell', '-NoExit', '-Command', command])
          return { ok: true, launched: true, command }
        } catch (err) {
          return {
            ok: false,
            launched: false,
            command,
            error: err instanceof Error ? err.message : String(err)
          }
        }
      }

      return {
        ok: true,
        launched: false,
        command,
        error: '当前系统请复制安装命令并在终端中执行'
      }
    }
  )

  // App Version Management, Auto-Update & Release Changelog
  ipcMain.handle('updater:getState', () => appUpdateService.getState())
  ipcMain.handle('updater:check', () => appUpdateService.checkForUpdates({ silent: false }))
  ipcMain.handle('updater:download', () => appUpdateService.downloadUpdate())
  ipcMain.handle('updater:quitAndInstall', () => appUpdateService.quitAndInstall())
  ipcMain.handle('updater:listReleaseNotes', (_e, forceRefresh?: boolean) =>
    appUpdateService.listReleaseNotes({ forceRefresh: Boolean(forceRefresh) })
  )
  ipcMain.handle('updater:updatePrefs', (_e, patch: AppUpdatePreferencesPatch) =>
    appUpdateService.updatePreferences(patch)
  )

  return () => {
    offEngine()
  }
}
