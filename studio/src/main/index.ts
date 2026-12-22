import { app, BrowserWindow, nativeImage, nativeTheme, Notification, shell } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { AgentChatEngine } from '@aidevlib/agent-chat-engine'
import type {
  AppUpdateState,
  BotStreamEvent,
  PmSyncEvent,
  SubscriptionQuotaSnapshot,
  TeamStreamEvent,
  WorkSyncEvent
} from '../shared/ipc-contract'
import type { PrototypeSharePort } from '../shared/studio-extension-contract'
import { createPrototypeShareExtension } from '@studio-prototype-main-extension'
import { registerWorkbenchIpc } from './ipc/register-ipc'
import { AppUpdateService } from './services/app-update-service'
import { BotManagerService } from './services/bot-manager-service'
import {
  commitProjectChanges,
  getHeadCommit,
  getWorkingDiffPatch,
  getWorkingDiffStats
} from './services/git-lite-service'
import { PlanFileSyncService, type PlanSyncRepository } from './services/plan-file-sync'
import { importPlanFileWithSync, importPlanMarkdownWithSync } from './services/plan-import-bridge'
import { PmWorkflowService } from './services/pm-workflow-service'
import { TaskExecutionService } from './services/task-execution-service'
import { TeamCollabStore } from './services/team-collab-store'
import { TeamOrchestratorService } from './services/team-orchestrator-service'
import {
  createThreadAttentionService,
  type ThreadAttentionService
} from './services/thread-attention-service'
import {
  createSubscriptionQuotaService,
  type SubscriptionQuotaService
} from './services/subscription-quota/subscription-quota-service'
import { WorkbenchTerminalService } from './services/terminal-service'

// Isolate user data cleanly from dev-app / orca (while honoring explicit --user-data-dir in tests)
const appDataName = 'aidevlib-studio'
app.setName('AiDevLib')
const explicitUserDataArg = process.argv.find((arg) => arg.startsWith('--user-data-dir='))
if (!explicitUserDataArg) {
  app.setPath('userData', join(app.getPath('appData'), appDataName))
}

let mainWindow: BrowserWindow | null = null
let engine: AgentChatEngine | null = null
let terminalService: WorkbenchTerminalService | null = null
let planSyncService: PlanFileSyncService | null = null
let taskExecutionService: TaskExecutionService | null = null
let pmWorkflowService: PmWorkflowService | null = null
let botManagerService: BotManagerService | null = null
let prototypeShareService: PrototypeSharePort | null = null
let teamOrchestratorService: TeamOrchestratorService | null = null
let threadAttentionService: ThreadAttentionService | null = null
let subscriptionQuotaService: SubscriptionQuotaService | null = null
let appUpdateService: AppUpdateService | null = null
let unregisterIpc: (() => void) | null = null
let nativeThemeListener: (() => void) | null = null

const TITLE_BAR_OVERLAY_HEIGHT = 42

function createEnginePlanSyncRepo(chatEngine: AgentChatEngine): PlanSyncRepository {
  return {
    getProject: (projectId) => chatEngine.getProject(projectId),
    listPlans: (projectId) => chatEngine.listPlans(projectId),
    getPlan: (planId) => chatEngine.getPlan(planId),
    getPlanBySourcePath: (projectId, sourcePath) =>
      chatEngine.getPlanBySourcePath(projectId, sourcePath),
    createPlan: (input) => chatEngine.createPlan(input),
    updatePlan: (planId, patch) => chatEngine.updatePlan(planId, patch),
    listWorkItemsByPlan: (projectId, planId) => chatEngine.listWorkItems(projectId, { planId }),
    listWorkItemsByProject: (projectId) => chatEngine.listWorkItems(projectId),
    createWorkItem: (input) => chatEngine.createWorkItem(input),
    updateWorkItem: (workItemId, patch) => chatEngine.updateWorkItem(workItemId, patch),
    createWorkItemStep: (input) => chatEngine.createWorkItemStep(input),
    updateWorkItemStep: (stepId, patch) => chatEngine.updateWorkItemStep(stepId, patch)
  }
}

function resolveWindowChromeColors(theme: 'system' | 'dark' | 'light'): {
  bg: string
  symbolColor: string
} {
  const isDark =
    theme === 'dark' || (theme === 'system' && nativeTheme.shouldUseDarkColors)
  return isDark
    ? { bg: '#212121', symbolColor: '#ececec' }
    : { bg: '#ffffff', symbolColor: '#0d0d0d' }
}

function applyWindowChromeTheme(
  win: BrowserWindow | null,
  theme: 'system' | 'dark' | 'light'
): void {
  if (!win || win.isDestroyed()) return
  const { bg, symbolColor } = resolveWindowChromeColors(theme)
  win.setBackgroundColor(bg)
  if (process.platform !== 'darwin') {
    try {
      win.setTitleBarOverlay({
        color: bg,
        symbolColor,
        height: TITLE_BAR_OVERLAY_HEIGHT
      })
    } catch {
      // Ignore platforms/windows without active titleBarOverlay support
    }
  }
}

function isAllowedWebviewUrl(url: string): boolean {
  const trimmed = url.trim()
  return trimmed.toLowerCase() === 'about:blank' || /^https?:\/\//i.test(trimmed)
}

function isAllowedMainWindowUrl(
  navigationUrl: string,
  devUrl: string | undefined,
  indexHtmlUrl: string
): boolean {
  try {
    const target = new URL(navigationUrl)
    if (devUrl) {
      return target.origin === new URL(devUrl).origin
    }
    const allowedFile = new URL(indexHtmlUrl)
    return target.protocol === 'file:' && target.pathname === allowedFile.pathname
  } catch {
    return false
  }
}

function resolveAppIconPath(): string | undefined {
  const iconFile = process.platform === 'win32' ? 'app-icon.ico' : 'app-icon.png'
  const candidates = [
    process.resourcesPath ? join(process.resourcesPath, 'brand', iconFile) : undefined,
    process.resourcesPath ? join(process.resourcesPath, 'brand', 'app-icon.png') : undefined,
    join(__dirname, '../../resources/brand', iconFile),
    join(__dirname, '../../resources/brand/app-icon.png'),
    join(app.getAppPath(), 'resources/brand', iconFile),
    join(app.getAppPath(), 'resources/brand/app-icon.png')
  ].filter((p): p is string => Boolean(p))
  return candidates.find((p) => existsSync(p))
}

function createMainWindow(theme: 'system' | 'dark' | 'light'): BrowserWindow {
  const isMac = process.platform === 'darwin'
  const { bg, symbolColor } = resolveWindowChromeColors(theme)
  const iconPath = resolveAppIconPath()

  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 620,
    show: false,
    backgroundColor: bg,
    ...(iconPath ? { icon: iconPath } : {}),
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    ...(isMac ? { trafficLightPosition: { x: 16, y: 15 } } : {}),
    ...(!isMac
      ? {
          titleBarOverlay: {
            color: bg,
            symbolColor,
            height: TITLE_BAR_OVERLAY_HEIGHT
          }
        }
      : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true
    }
  })

  win.once('ready-to-show', () => {
    win.show()
  })

  win.on('focus', () => {
    threadAttentionService?.onWindowFocused()
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  win.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    // Strip any preload and lock guest webviews into strict sandboxed isolation
    delete webPreferences.preload
    webPreferences.nodeIntegration = false
    webPreferences.contextIsolation = true
    webPreferences.sandbox = true
    webPreferences.webSecurity = true

    const src = typeof params.src === 'string' ? params.src.trim() : ''
    if (src.length > 0 && !isAllowedWebviewUrl(src)) {
      event.preventDefault()
    }
  })

  const devUrl = process.env.ELECTRON_RENDERER_URL
  const indexHtmlPath = join(__dirname, '../renderer/index.html')
  const indexHtmlUrl = pathToFileURL(indexHtmlPath).href

  win.webContents.on('will-navigate', (event, navigationUrl) => {
    if (!isAllowedMainWindowUrl(navigationUrl, devUrl, indexHtmlUrl)) {
      event.preventDefault()
    }
  })

  if (devUrl) {
    void win.loadURL(devUrl)
  } else {
    void win.loadFile(indexHtmlPath)
  }

  return win
}

void app.whenReady().then(() => {
  // Enforce strict protocol and popup security on every attached <webview>
  app.on('web-contents-created', (_event, contents) => {
    if (contents.getType() !== 'webview') return

    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) {
        void shell.openExternal(url)
      }
      return { action: 'deny' }
    })

    contents.on('will-navigate', (event, navigationUrl) => {
      if (!isAllowedWebviewUrl(navigationUrl)) {
        event.preventDefault()
      }
    })

    contents.on('will-redirect', (event, navigationUrl) => {
      if (!isAllowedWebviewUrl(navigationUrl)) {
        event.preventDefault()
      }
    })
  })

  const dataDir = app.getPath('userData')
  const dbPath = join(dataDir, 'workbench.db')
  engine = new AgentChatEngine({ dbPath })

  const emitWorkEvent = (event: WorkSyncEvent): void => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('workbench:work-event', event)
    }
  }

  const emitPmEvent = (event: PmSyncEvent): void => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('pm:event', event)
      }
    }
  }

  const emitBotEvent = (event: BotStreamEvent): void => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('bot:event', event)
      }
    }
  }

  const emitTeamEvent = (event: TeamStreamEvent): void => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('team:event', event)
      }
    }
  }

  const emitUpdateState = (state: AppUpdateState): void => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('updater:state', state)
      }
    }
  }

  const emitQuotaSnapshot = (snapshot: SubscriptionQuotaSnapshot): void => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('quotas:updated', snapshot)
      }
    }
  }

  appUpdateService = new AppUpdateService({
    dataDir,
    currentVersion: app.getVersion() || __AIDEVLIB_APP_VERSION__,
    isPackaged: app.isPackaged,
    platform: process.platform,
    arch: process.arch,
    execPath: process.execPath,
    quitApp: () => app.quit(),
    revealPath: (targetPath) => shell.showItemInFolder(targetPath),
    onStateChanged: emitUpdateState
  })

  terminalService = new WorkbenchTerminalService(dataDir, (event) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('terminal:event', event)
    }
  })

  planSyncService = new PlanFileSyncService({
    repo: createEnginePlanSyncRepo(engine),
    onSynced: (event) => {
      emitWorkEvent({
        type: 'plan.synced',
        projectId: event.projectId,
        planId: event.planId,
        direction: event.direction
      })
    }
  })

  const teamStore = new TeamCollabStore(dataDir)

  taskExecutionService = new TaskExecutionService({
    engine,
    gitService: {
      getHeadCommit,
      getWorkingDiffStats,
      commitProjectChanges
    },
    planSyncService,
    listTeamRoleConfigs: (projectId) => teamStore.listRoleConfigs(projectId),
    onWorkEvent: emitWorkEvent,
    importPlanFile: (projectId, relPath, options) => {
      if (!engine || !planSyncService) {
        return Promise.reject(new Error('Workbench services not initialized'))
      }
      return importPlanFileWithSync(
        {
          engine,
          planSyncService,
          emitWorkEvent,
          emitPmEvent
        },
        projectId,
        relPath,
        options
      )
    },
    onWorkItemAccepted: ({ workItem, commitHash, changedFiles }) => {
      teamOrchestratorService?.recordExternalDeliveryChangeLog({
        projectId: workItem.projectId,
        workItemId: workItem.id,
        planId: workItem.planId,
        sourceThreadId: workItem.activeThreadId,
        kind: workItem.kind,
        title: `${workItem.code} ${workItem.title}`,
        summary: workItem.descriptionMd.trim() || workItem.title,
        changedFiles,
        baseCommit: workItem.baseCommit,
        commitHash
      })
    }
  })

  pmWorkflowService = new PmWorkflowService({
    engine,
    listTeamRoleConfigs: (projectId) => teamStore.listRoleConfigs(projectId),
    onPmEvent: emitPmEvent,
    onWorkEvent: emitWorkEvent
  })

  botManagerService = new BotManagerService({
    engine,
    onBotEvent: emitBotEvent,
    onWorkEvent: emitWorkEvent
  })
  void botManagerService.start().catch(() => {})

  prototypeShareService = createPrototypeShareExtension({
    getPrototype: (prototypeId) => engine?.getPrototype(prototypeId) ?? null
  })

  teamOrchestratorService = new TeamOrchestratorService({
    engine,
    store: teamStore,
    gitService: {
      getHeadCommit,
      getWorkingDiffStats,
      getWorkingDiffPatch
    },
    planSyncService,
    importPlanFile: (projectId, relPath, options) => {
      if (!engine || !planSyncService) {
        return Promise.reject(new Error('Workbench services not initialized'))
      }
      return importPlanFileWithSync(
        {
          engine,
          planSyncService,
          emitWorkEvent,
          emitPmEvent
        },
        projectId,
        relPath,
        options
      )
    },
    importPlanMarkdown: (projectId, bundle, options) => {
      if (!engine || !planSyncService) {
        return Promise.reject(new Error('Workbench services not initialized'))
      }
      return importPlanMarkdownWithSync(
        {
          engine,
          planSyncService,
          emitWorkEvent,
          emitPmEvent
        },
        projectId,
        bundle,
        options
      )
    },
    writePlanStepState: (input) => {
      if (!planSyncService) {
        return Promise.reject(new Error('Workbench services not initialized'))
      }
      return planSyncService.writeStepStateToFile(input)
    },
    onTeamEvent: emitTeamEvent,
    onWorkEvent: emitWorkEvent,
    onPmEvent: emitPmEvent,
    onAttention: (notice) => {
      const sourceThreadId = notice.run.sourceThreadId
      const noticeKind = notice.notice?.kind ?? 'blocking'
      if (sourceThreadId) {
        threadAttentionService?.setExternalAttention(
          sourceThreadId,
          notice.key,
          noticeKind === 'blocking'
            ? 'blocking'
            : noticeKind === 'failure'
              ? 'failed'
              : 'done'
        )
      }

      const win = mainWindow
      if (!win || win.isDestroyed()) return
      if (win.isFocused()) {
        // Window is focused: show in-app toast when user is viewing a different thread (or no source thread)
        if (!sourceThreadId || threadAttentionService?.getActiveThreadId() !== sourceThreadId) {
          emitTeamEvent({
            type: 'team.notice_posted',
            runId: notice.run.id,
            noticeId: notice.notice?.id ?? notice.key,
            sourceThreadId,
            kind: noticeKind,
            title: notice.notice?.title ?? notice.title,
            body: notice.body
          })
        }
        return
      }
      if (!Notification.isSupported()) return
      const notification = new Notification({ title: notice.title, body: notice.body })
      notification.on('click', () => {
        const target = mainWindow
        if (!target || target.isDestroyed()) return
        if (target.isMinimized()) target.restore()
        target.show()
        target.focus()
        emitTeamEvent({
          type: 'team.focus_run',
          runId: notice.run.id,
          stepId: notice.stepId,
          threadId: sourceThreadId,
          noticeId: notice.notice?.id ?? null
        })
      })
      notification.show()
    },
    onAttentionResolved: ({ run, notice }) => {
      if (run.sourceThreadId) {
        threadAttentionService?.setExternalAttention(run.sourceThreadId, notice.key, null)
      }
    }
  })

  subscriptionQuotaService = createSubscriptionQuotaService({
    engine,
    onUpdate: emitQuotaSnapshot
  })

  threadAttentionService = createThreadAttentionService({
    engine,
    isWindowFocused: () => Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()),
    isTeamManagedThread: (threadId) =>
      Boolean(
        teamOrchestratorService?.isTrackedThread(threadId) ||
          teamOrchestratorService?.isTeamInternalThread(threadId)
      ),
    onBadgeChange: (count) => {
      try {
        if (process.platform === 'darwin') {
          app.dock?.setBadge(count > 0 ? String(count) : '')
        } else {
          app.setBadgeCount(count)
        }
      } catch {
        // Ignore platforms without badge support
      }
    },
    onUrgentAttention: () => {
      const win = mainWindow
      if (!win || win.isDestroyed() || win.isFocused()) return
      try {
        if (process.platform === 'darwin') {
          app.dock?.bounce('informational')
        } else {
          win.flashFrame(true)
        }
      } catch {
        // Ignore unsupported platform APIs
      }
    },
    onStopAttention: () => {
      const win = mainWindow
      if (!win || win.isDestroyed()) return
      if (process.platform !== 'darwin') {
        try {
          win.flashFrame(false)
        } catch {
          // Ignore
        }
      }
    },
    onNotify: (notice) => {
      const win = mainWindow
      if (!win || win.isDestroyed() || win.isFocused()) return
      if (!Notification.isSupported()) return
      const notification = new Notification({
        title: notice.title,
        body: notice.body
      })
      notification.on('click', () => {
        const target = mainWindow
        if (!target || target.isDestroyed()) return
        if (target.isMinimized()) target.restore()
        target.show()
        target.focus()
        target.webContents.send('workbench:focus-thread', notice.threadId)
      })
      notification.show()
    }
  })

  subscriptionQuotaService = createSubscriptionQuotaService({
    engine,
    onUpdate: emitQuotaSnapshot
  })

  // Watch all existing projects' bound Markdown plan files
  for (const project of engine.listProjects()) {
    void planSyncService.watchProjectPlans(project.id)
  }

  const settings = engine.getAppSettings()

  const dockIconPath = resolveAppIconPath()
  if (process.platform === 'darwin' && dockIconPath && app.dock) {
    const dockImg = nativeImage.createFromPath(dockIconPath)
    if (!dockImg.isEmpty()) {
      app.dock.setIcon(dockImg)
    }
  }

  unregisterIpc = registerWorkbenchIpc({
    engine,
    terminalService,
    planSyncService,
    taskExecutionService,
    pmWorkflowService,
    botManagerService,
    prototypeShareService,
    teamOrchestratorService,
    threadAttentionService,
    subscriptionQuotaService,
    appUpdateService,
    emitWorkEvent,
    emitPmEvent,
    dataDir,
    getWindow: () => mainWindow,
    onThemeChanged: (theme) => {
      for (const win of BrowserWindow.getAllWindows()) {
        applyWindowChromeTheme(win, theme)
      }
    }
  })

  const onNativeThemeUpdated = (): void => {
    if (engine?.getAppSettings().theme === 'system') {
      for (const win of BrowserWindow.getAllWindows()) {
        applyWindowChromeTheme(win, 'system')
      }
    }
  }
  nativeThemeListener = onNativeThemeUpdated
  nativeTheme.on('updated', onNativeThemeUpdated)

  mainWindow = createMainWindow(settings.theme)
  appUpdateService.startBackgroundCheck()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && engine) {
      mainWindow = createMainWindow(engine.getAppSettings().theme)
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('before-quit', () => {
  if (nativeThemeListener) {
    nativeTheme.off('updated', nativeThemeListener)
    nativeThemeListener = null
  }
  unregisterIpc?.()
  unregisterIpc = null
  if (appUpdateService) {
    appUpdateService.dispose()
    appUpdateService = null
  }
  if (prototypeShareService) {
    const activeShare = prototypeShareService
    prototypeShareService = null
    void activeShare.dispose()
  }
  if (subscriptionQuotaService) {
    subscriptionQuotaService.dispose()
    subscriptionQuotaService = null
  }
  if (threadAttentionService) {
    threadAttentionService.dispose()
    threadAttentionService = null
  }
  if (teamOrchestratorService) {
    teamOrchestratorService.dispose()
    teamOrchestratorService = null
  }
  if (botManagerService) {
    const activeBotManager = botManagerService
    botManagerService = null
    void activeBotManager.dispose()
  }
  pmWorkflowService = null
  if (taskExecutionService) {
    taskExecutionService.dispose()
    taskExecutionService = null
  }
  if (planSyncService) {
    planSyncService.dispose()
    planSyncService = null
  }
  if (terminalService) {
    const activeTerm = terminalService
    terminalService = null
    void activeTerm.disposeAll()
  }
  if (engine) {
    const activeEngine = engine
    engine = null
    void activeEngine.dispose()
  }
})
