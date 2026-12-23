import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { EngineStreamEvent } from '@aidevlib/agent-chat-engine'
import type {
  AppUpdateState,
  BotStreamEvent,
  PmSyncEvent,
  SubscriptionQuotaSnapshot,
  TeamStreamEvent,
  TerminalStreamEvent,
  WorkbenchApi,
  WorkSyncEvent
} from '../shared/ipc-contract'

const workbenchApi: WorkbenchApi = {
  bootstrap: () => ipcRenderer.invoke('workbench:bootstrap'),

  // Projects
  pickProjectFolder: () => ipcRenderer.invoke('projects:pickFolder'),
  addProject: (rootPath, name) => ipcRenderer.invoke('projects:add', rootPath, name),
  removeProject: (projectId) => ipcRenderer.invoke('projects:remove', projectId),
  openInFinder: (targetPath) => ipcRenderer.invoke('projects:openInFinder', targetPath),
  setProjectPreference: (input) => ipcRenderer.invoke('projects:setPreference', input),
  updateProjectSettings: (projectId, settingsJson) =>
    ipcRenderer.invoke('projects:updateSettings', projectId, settingsJson),

  // Threads
  listThreads: (projectId) => ipcRenderer.invoke('threads:list', projectId),
  createThread: (input) => ipcRenderer.invoke('threads:create', input),
  moveThreadToProject: (threadId, projectId) =>
    ipcRenderer.invoke('threads:moveToProject', threadId, projectId),
  updateThreadSelection: (threadId, selection) =>
    ipcRenderer.invoke('threads:updateSelection', threadId, selection),
  renameThread: (threadId, title) => ipcRenderer.invoke('threads:rename', threadId, title),
  pinThread: (threadId, pinned) => ipcRenderer.invoke('threads:pin', threadId, pinned),
  deleteThread: (threadId) => ipcRenderer.invoke('threads:delete', threadId),
  clearThreadContext: (threadId) => ipcRenderer.invoke('threads:clearContext', threadId),
  getThreadTranscript: (threadId) => ipcRenderer.invoke('threads:getTranscript', threadId),

  // Chat streaming
  sendTurn: (input) => ipcRenderer.invoke('chat:sendTurn', input),
  submitMessage: (input) => ipcRenderer.invoke('chat:submitMessage', input),
  warmupChat: (provider, projectId) => ipcRenderer.invoke('chat:warmup', provider, projectId),
  changeQueuedMessage: (input) => ipcRenderer.invoke('chat:changeQueuedMessage', input),
  forkThread: (threadId, assistantTurnId) => ipcRenderer.invoke('threads:fork', threadId, assistantTurnId),
  stopTurn: (threadId) => ipcRenderer.invoke('chat:stopTurn', threadId),
  stopBackgroundTask: (input) => ipcRenderer.invoke('chat:stopBackgroundTask', input),
  resolveApproval: (input) => ipcRenderer.invoke('chat:resolveApproval', input),
  resolveQuestion: (input) => ipcRenderer.invoke('chat:resolveQuestion', input),
  reportActiveThread: (threadId) => {
    ipcRenderer.send('workbench:activeThread', threadId)
  },
  onFocusThread: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, threadId: string): void => {
      listener(threadId)
    }
    ipcRenderer.on('workbench:focus-thread', wrapped)
    return () => {
      ipcRenderer.off('workbench:focus-thread', wrapped)
    }
  },
  onEngineEvent: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: EngineStreamEvent): void => {
      listener(payload)
    }
    ipcRenderer.on('engine:event', wrapped)
    return () => {
      ipcRenderer.off('engine:event', wrapped)
    }
  },

  // Providers & models
  probeProviders: (forceRefresh) => ipcRenderer.invoke('providers:probe', forceRefresh),
  listProviderModels: (providerId, cwd) =>
    ipcRenderer.invoke('providers:listModels', providerId, cwd),
  listSlashCommands: (providerId, cwd) =>
    ipcRenderer.invoke('commands:list', providerId, cwd),
  getSubscriptionQuotas: (options) => ipcRenderer.invoke('quotas:get', options),
  onQuotaUpdated: (listener) => {
    const wrapped = (
      _event: Electron.IpcRendererEvent,
      payload: SubscriptionQuotaSnapshot
    ): void => {
      listener(payload)
    }
    ipcRenderer.on('quotas:updated', wrapped)
    return () => {
      ipcRenderer.off('quotas:updated', wrapped)
    }
  },

  // Lightweight Git
  getGitStatus: (projectPath) => ipcRenderer.invoke('git:status', projectPath),
  listGitBranches: (projectPath) => ipcRenderer.invoke('git:branches', projectPath),
  checkoutGitBranch: (projectPath, branch) =>
    ipcRenderer.invoke('git:checkout', projectPath, branch),
  getGitDiff: (projectPath, filePath) => ipcRenderer.invoke('git:diff', projectPath, filePath),
  listGitCommits: (projectPath, limit) => ipcRenderer.invoke('git:commits', projectPath, limit),
  getGitCommitFiles: (projectPath, hash) => ipcRenderer.invoke('git:commitFiles', projectPath, hash),
  getGitCommitDiff: (projectPath, hash, filePath) =>
    ipcRenderer.invoke('git:commitDiff', projectPath, hash, filePath),
  commitProjectChanges: (projectPath, message) =>
    ipcRenderer.invoke('git:commit', projectPath, message),

  // Project files & multi-type viewer
  searchProjectFiles: (projectPath, query) =>
    ipcRenderer.invoke('fs:searchFiles', projectPath, query),
  listDirectory: (projectPath, relativeDir, includeHidden) =>
    ipcRenderer.invoke('fs:listDirectory', projectPath, relativeDir, includeHidden),
  readFilePreview: (projectPath, relativePath) =>
    ipcRenderer.invoke('fs:readFilePreview', projectPath, relativePath),
  resolveChatFilePath: (rawTarget, projectRoot, hints) =>
    ipcRenderer.invoke('files:resolveChatPath', rawTarget, projectRoot, hints),
  readLocalFilePreview: (absolutePath, projectRoot) =>
    ipcRenderer.invoke('files:readLocalPreview', absolutePath, projectRoot),
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file as File)
    } catch {
      return ''
    }
  },
  readClipboardCopiedFiles: () => ipcRenderer.invoke('clipboard:readCopiedFiles'),
  readClipboardImage: () => ipcRenderer.invoke('clipboard:readImage'),
  resolveLocalFileAttachments: (paths, projectRoot) =>
    ipcRenderer.invoke('files:resolveLocalAttachments', paths, projectRoot),

  // Plans & Bidirectional Markdown Sync
  listPlans: (projectId) => ipcRenderer.invoke('plans:list', projectId),
  createPlan: (input) => ipcRenderer.invoke('plans:create', input),
  updatePlan: (planId, patch) => ipcRenderer.invoke('plans:update', planId, patch),
  deletePlan: (planId) => ipcRenderer.invoke('plans:delete', planId),
  discoverPlanFiles: (projectId, options) =>
    ipcRenderer.invoke('plans:discoverFiles', projectId, options),
  previewPlanFile: (projectId, relPath) =>
    ipcRenderer.invoke('plans:previewFile', projectId, relPath),
  importPlanFile: (projectId, relPath, options) =>
    ipcRenderer.invoke('plans:importFile', projectId, relPath, options),
  syncPlanFile: (projectId, planId) => ipcRenderer.invoke('plans:syncFile', projectId, planId),
  inspectPlanBundle: (projectId, planId) =>
    ipcRenderer.invoke('plans:inspectBundle', projectId, planId),
  pickPlanMarkdownFile: (projectId) => ipcRenderer.invoke('plans:pickFile', projectId),

  // Work Items, Steps & Entity Links
  listWorkItems: (projectId, filter) => ipcRenderer.invoke('workItems:list', projectId, filter),
  getWorkItem: (workItemId) => ipcRenderer.invoke('workItems:get', workItemId),
  createWorkItem: (input) => ipcRenderer.invoke('workItems:create', input),
  updateWorkItem: (workItemId, patch) => ipcRenderer.invoke('workItems:update', workItemId, patch),
  deleteWorkItem: (workItemId) => ipcRenderer.invoke('workItems:delete', workItemId),
  reorderWorkItems: (projectId, updates) =>
    ipcRenderer.invoke('workItems:reorder', projectId, updates),
  createWorkItemStep: (input) => ipcRenderer.invoke('workItemSteps:create', input),
  updateWorkItemStep: (stepId, patch) => ipcRenderer.invoke('workItemSteps:update', stepId, patch),
  deleteWorkItemStep: (stepId) => ipcRenderer.invoke('workItemSteps:delete', stepId),
  listEntityLinks: (projectId, filter) => ipcRenderer.invoke('entityLinks:list', projectId, filter),
  createEntityLink: (input) => ipcRenderer.invoke('entityLinks:create', input),
  deleteEntityLink: (id) => ipcRenderer.invoke('entityLinks:delete', id),

  // Prototypes & Revisions
  listPrototypes: (projectId) => ipcRenderer.invoke('prototypes:list', projectId),
  getPrototype: (prototypeId) => ipcRenderer.invoke('prototypes:get', prototypeId),
  createPrototype: (input) => ipcRenderer.invoke('prototypes:create', input),
  updatePrototype: (prototypeId, patch) =>
    ipcRenderer.invoke('prototypes:update', prototypeId, patch),
  deletePrototype: (prototypeId) => ipcRenderer.invoke('prototypes:delete', prototypeId),
  listPrototypeRevisions: (prototypeId) =>
    ipcRenderer.invoke('prototypes:listRevisions', prototypeId),
  createPrototypeRevision: (input) => ipcRenderer.invoke('prototypes:createRevision', input),
  exportPrototypeHtml: (input) => ipcRenderer.invoke('prototypes:exportHtml', input),
  getPrototypeShareState: (prototypeId) => ipcRenderer.invoke('prototypes:getShareState', prototypeId),
  updatePrototypeShare: (prototypeId, input) =>
    ipcRenderer.invoke('prototypes:updateShare', prototypeId, input),
  stopPrototypeShare: (prototypeId) => ipcRenderer.invoke('prototypes:stopShare', prototypeId),
  openPrototypeLocalPreview: (prototypeId, screenId) =>
    ipcRenderer.invoke('prototypes:openLocalPreview', prototypeId, screenId ?? null),

  // Task Execution Loop & Work Sync Push Events
  checkConcurrentWorkExecution: (projectId, excludeWorkItemId) =>
    ipcRenderer.invoke('workExecution:checkConcurrent', projectId, excludeWorkItemId),
  launchWorkItemExecution: (input) => ipcRenderer.invoke('workExecution:launch', input),
  acceptWorkItem: (input) => ipcRenderer.invoke('workExecution:accept', input),
  rejectWorkItem: (input) => ipcRenderer.invoke('workExecution:reject', input),
  onWorkEvent: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: WorkSyncEvent): void => {
      listener(payload)
    }
    ipcRenderer.on('workbench:work-event', wrapped)
    return () => {
      ipcRenderer.off('workbench:work-event', wrapped)
    }
  },

  // Project Management (Milestones, Roles, Spec Packages & Portfolio)
  getPortfolioSummary: (projectId) => ipcRenderer.invoke('pm:getPortfolioSummary', projectId),
  listMilestones: (projectId) => ipcRenderer.invoke('pm:listMilestones', projectId),
  getMilestone: (milestoneId) => ipcRenderer.invoke('pm:getMilestone', milestoneId),
  createMilestone: (input) => ipcRenderer.invoke('pm:createMilestone', input),
  updateMilestone: (milestoneId, patch) =>
    ipcRenderer.invoke('pm:updateMilestone', milestoneId, patch),
  deleteMilestone: (milestoneId) => ipcRenderer.invoke('pm:deleteMilestone', milestoneId),
  listProjectRoles: (projectId) => ipcRenderer.invoke('pm:listRoles', projectId),
  ensureDefaultProjectRoles: (projectId) => ipcRenderer.invoke('pm:ensureDefaultRoles', projectId),
  upsertProjectRole: (input) => ipcRenderer.invoke('pm:upsertRole', input),
  updateProjectRole: (roleId, patch) => ipcRenderer.invoke('pm:updateRole', roleId, patch),
  deleteProjectRole: (roleId) => ipcRenderer.invoke('pm:deleteRole', roleId),
  listSpecPackages: (projectId, filter) =>
    ipcRenderer.invoke('pm:listSpecPackages', projectId, filter),
  getSpecPackage: (specPackageId) => ipcRenderer.invoke('pm:getSpecPackage', specPackageId),
  createSpecPackage: (input) => ipcRenderer.invoke('pm:createSpecPackage', input),
  updateSpecPackage: (specPackageId, patch) =>
    ipcRenderer.invoke('pm:updateSpecPackage', specPackageId, patch),
  deleteSpecPackage: (specPackageId) => ipcRenderer.invoke('pm:deleteSpecPackage', specPackageId),
  generateSpecPackageDocs: (input) => ipcRenderer.invoke('pm:generateSpecPackage', input),
  decomposeSpecPackage: (input) => ipcRenderer.invoke('pm:decomposeSpecPackage', input),
  signoffSpecPackage: (input) => ipcRenderer.invoke('pm:signoffSpecPackage', input),
  archiveSpecPackage: (input) => ipcRenderer.invoke('pm:archiveSpecPackage', input),
  onPmEvent: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: PmSyncEvent): void => {
      listener(payload)
    }
    ipcRenderer.on('pm:event', wrapped)
    return () => {
      ipcRenderer.off('pm:event', wrapped)
    }
  },

  // Multi-BOT Command Center (Bots, Messages, Escalations, Simulator, Patrol & Channels)
  listBots: (filter) => ipcRenderer.invoke('bot:list', filter),
  getBot: (botId) => ipcRenderer.invoke('bot:get', botId),
  createBot: (input) => ipcRenderer.invoke('bot:create', input),
  updateBot: (botId, patch) => ipcRenderer.invoke('bot:update', botId, patch),
  deleteBot: (botId) => ipcRenderer.invoke('bot:delete', botId),
  setBotStatus: (botId, status) => ipcRenderer.invoke('bot:setStatus', botId, status),
  testBotChannel: (botId) => ipcRenderer.invoke('bot:testChannel', botId),
  getBotWebhookInfo: (botId) => ipcRenderer.invoke('bot:getWebhookInfo', botId),
  listBotMessages: (filter) => ipcRenderer.invoke('bot:listMessages', filter),
  simulateBotInbound: (input) => ipcRenderer.invoke('bot:simulateInbound', input),
  runBotPatrol: (botId) => ipcRenderer.invoke('bot:runPatrol', botId),
  listBotEscalations: (filter) => ipcRenderer.invoke('bot:listEscalations', filter),
  countPendingBotEscalations: (projectId) =>
    ipcRenderer.invoke('bot:countPendingEscalations', projectId),
  resolveBotEscalation: (input) => ipcRenderer.invoke('bot:resolveEscalation', input),
  onBotEvent: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: BotStreamEvent): void => {
      listener(payload)
    }
    ipcRenderer.on('bot:event', wrapped)
    return () => {
      ipcRenderer.off('bot:event', wrapped)
    }
  },

  // Cross-CLI /team Multi-Agent Collaboration & Project Delivery Changelog
  getTeamProjectSettings: (projectId) => ipcRenderer.invoke('team:getProjectSettings', projectId),
  updateTeamProjectSettings: (input) => ipcRenderer.invoke('team:updateProjectSettings', input),
  listTeamRoleConfigs: (projectId) => ipcRenderer.invoke('team:listRoleConfigs', projectId),
  upsertTeamRoleConfig: (input) => ipcRenderer.invoke('team:upsertRoleConfig', input),
  applyDefaultTeamPreset: (projectId) => ipcRenderer.invoke('team:applyDefaultPreset', projectId),
  listTeamRuns: (projectId, sourceThreadId) =>
    ipcRenderer.invoke('team:listRuns', projectId, sourceThreadId),
  getTeamRun: (runId) => ipcRenderer.invoke('team:getRun', runId),
  startTeamPlanning: (input) => ipcRenderer.invoke('team:startPlanning', input),
  startTriadAutopilot: (input) => ipcRenderer.invoke('team:startTriadAutopilot', input),
  startGuidedDev: (input) => ipcRenderer.invoke('team:startGuidedDev', input),
  startWorkflowRun: (input) => ipcRenderer.invoke('team:startWorkflowRun', input),
  reviseGuidedPlan: (input) => ipcRenderer.invoke('team:reviseGuidedPlan', input),
  startGuidedPlanRun: (input) => ipcRenderer.invoke('team:startGuidedPlanRun', input),
  respondGuidedTestCases: (input) => ipcRenderer.invoke('team:respondGuidedTestCases', input),
  resolveTriadBlocker: (input) => ipcRenderer.invoke('team:resolveTriadBlocker', input),
  updateTeamPlanStep: (runId, stepId, patch) =>
    ipcRenderer.invoke('team:updatePlanStep', runId, stepId, patch),
  switchTeamStepModel: (input) => ipcRenderer.invoke('team:switchStepModel', input),
  postTeamBoardMessage: (input) => ipcRenderer.invoke('team:postBoardMessage', input),
  approveAndRunTeamPlan: (runId) => ipcRenderer.invoke('team:approveAndRun', runId),
  cancelTeamRun: (runId) => ipcRenderer.invoke('team:cancelRun', runId),
  deleteTeamRun: (runId) => ipcRenderer.invoke('team:deleteRun', runId),
  resolveTeamApproval: (input) => ipcRenderer.invoke('team:resolveApproval', input),
  completeTeamManualStep: (input) => ipcRenderer.invoke('team:completeManualStep', input),
  takeoverTeamStep: (input) => ipcRenderer.invoke('team:takeoverStep', input),
  handbackTeamStep: (input) => ipcRenderer.invoke('team:handbackStep', input),
  requestTeamRunAdvice: (runId) => ipcRenderer.invoke('team:requestAdvice', runId),
  listProjectChangeLogs: (projectId) => ipcRenderer.invoke('team:listChangeLogs', projectId),
  recordQuickDelivery: (input) => ipcRenderer.invoke('team:recordQuickDelivery', input),
  onTeamEvent: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: TeamStreamEvent): void => {
      listener(payload)
    }
    ipcRenderer.on('team:event', wrapped)
    return () => {
      ipcRenderer.off('team:event', wrapped)
    }
  },

  // On-demand Rust PTY Terminal
  terminalCreate: (input) => ipcRenderer.invoke('terminal:create', input),
  terminalWrite: (sessionId, data) => ipcRenderer.invoke('terminal:write', sessionId, data),
  terminalResize: (sessionId, cols, rows) =>
    ipcRenderer.invoke('terminal:resize', sessionId, cols, rows),
  terminalKill: (sessionId) => ipcRenderer.invoke('terminal:kill', sessionId),
  terminalClear: (sessionId) => ipcRenderer.invoke('terminal:clear', sessionId),
  onTerminalEvent: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: TerminalStreamEvent): void => {
      listener(payload)
    }
    ipcRenderer.on('terminal:event', wrapped)
    return () => {
      ipcRenderer.off('terminal:event', wrapped)
    }
  },

  // Settings & external links
  getAppSettings: () => ipcRenderer.invoke('settings:get'),
  updateAppSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  openLocalPath: (absolutePath) => ipcRenderer.invoke('shell:openLocalPath', absolutePath),
  saveMarkdown: (title, content) => ipcRenderer.invoke('chat:saveMarkdown', title, content),
  launchCliInstallInTerminal: (providerId) =>
    ipcRenderer.invoke('shell:launchCliInstallInTerminal', providerId),

  // App Version Management, Auto-Update & Release Changelog
  getUpdateState: () => ipcRenderer.invoke('updater:getState'),
  checkForUpdates: () => ipcRenderer.invoke('updater:check'),
  downloadUpdate: () => ipcRenderer.invoke('updater:download'),
  quitAndInstallUpdate: () => ipcRenderer.invoke('updater:quitAndInstall'),
  listReleaseNotes: (forceRefresh) =>
    ipcRenderer.invoke('updater:listReleaseNotes', Boolean(forceRefresh)),
  updateUpdaterPreferences: (patch) => ipcRenderer.invoke('updater:updatePrefs', patch),
  onUpdateState: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: AppUpdateState): void => {
      listener(payload)
    }
    ipcRenderer.on('updater:state', wrapped)
    return () => {
      ipcRenderer.off('updater:state', wrapped)
    }
  }
}

contextBridge.exposeInMainWorld('workbenchApi', workbenchApi)
