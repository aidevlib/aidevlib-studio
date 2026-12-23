import { create } from 'zustand'
import { getPrototypeExtension } from '@/extensions/studio-extension-registry'
import { useAccountStore } from './account-store'
import { useTeamStore } from './team-store'
import { isHiddenInternalSidebarThread } from '@/components/sidebar/sidebar-utils'
import { isTeamInternalThreadRecord, isTeamRunInternalThread } from '@shared/team-thread-utils'
import { showToast } from '@/components/ui/toast'
import type {
  AppSettings,
  BackgroundTaskInfo,
  ChatAttachment,
  ChangeQueuedMessageInput,
  ChatDelivery,
  QueuedMessage,
  SendTurnInput,
  ClearThreadContextResult,
  EffortLevel,
  EngineStreamEvent,
  ModelOption,
  PermissionMode,
  ProjectPreference,
  ProjectRecord,
  PrototypeRecord,
  ProviderId,
  ProviderProbeInfo,
  ResolveQuestionInput,
  ThreadRecord,
  TurnItemRecord,
  TurnPhase,
  TurnRecord
} from '@aidevlib/agent-chat-engine'
import type {
  GitStatusSummary,
  ProviderSubscriptionQuota,
  SubscriptionQuotaSnapshot
} from '@shared/ipc-contract'
import {
  type CopilotContext,
  type ProjectPluginId,
  type RightDrawerTab as CoreRightDrawerTab
} from '@/modules/module-registry'
import { KeyedEntityStore } from './keyed-entity-store'
import { syncDocumentWindowChromeInsets } from '@/lib/window-chrome'
import {
  deriveActivityFromTurnItem,
  mergeThreadLiveActivity,
  settleThreadLiveActivity,
  type ThreadLiveActivity
} from '@/modules/team/role-activity'

/**
 * Temporary compatibility alias: includes `'copilot'` ONLY until `pane-redesign`
 * deletes the legacy copilot branch from `RightWorkspaceDrawer.tsx`.
 * Canonical `RightDrawerTab` lives in `@/modules/module-registry`, and runtime state
 * never stores `'copilot'`.
 */
export type RightDrawerTab = CoreRightDrawerTab | 'copilot'
export type CommandCenterTab = 'overview' | 'specs' | 'board' | 'tracker' | 'roles' | 'bots'
export type { CopilotContext, CoreRightDrawerTab, ProjectPluginId }

/** High-frequency streaming TurnItems live outside Zustand so only the active row re-renders. */
export const turnItemStore = new KeyedEntityStore<TurnItemRecord>()

export interface TurnShell extends TurnRecord {
  itemIds: string[]
}

export interface UnreadThreadBadge {
  kind: 'completed' | 'failed'
  at: number
}

export type PreviewTarget =
  | { kind: 'web'; url: string; title?: string; nonce: number }
  | {
      kind: 'file'
      absolutePath: string
      relativePath?: string | null
      startLine?: number
      endLine?: number
      nonce: number
    }
  | {
      kind: 'artifact'
      title: string
      language: 'markdown' | 'svg' | 'html' | 'mermaid' | 'code'
      content: string
      liveMarkdown?: { itemId: string; startOffset: number }
      sourceFilePath?: string
      nonce: number
    }

let previewNonceSeq = 0
function nextPreviewNonce(): number {
  previewNonceSeq = Math.max(Date.now(), previewNonceSeq + 1)
  return previewNonceSeq
}

let draftNonceSeq = 0
function nextDraftNonce(): number {
  draftNonceSeq = Math.max(Date.now(), draftNonceSeq + 1)
  return draftNonceSeq
}

type RightDrawerToolTab = Exclude<CoreRightDrawerTab, 'board' | 'tracker'>

function normalizeDrawerToolTab(tab: RightDrawerTab): RightDrawerToolTab {
  if (tab === 'copilot' || tab === 'board' || tab === 'tracker') {
    return 'files'
  }
  return tab
}

export type SettingsSection = 'appearance' | 'providers' | 'data' | 'about'

interface WorkbenchState {
  bootstrapped: boolean
  platform: NodeJS.Platform
  dataDir: string

  projects: ProjectRecord[]
  prototypesByProject: Record<string, PrototypeRecord[]>
  preferencesByProject: Record<string, ProjectPreference>
  threads: ThreadRecord[]
  providers: ProviderProbeInfo[]
  modelsByProvider: Partial<Record<ProviderId, ModelOption[]>>
  modelsFetchedAtByProvider: Partial<Record<ProviderId, number>>
  loadingModelsByProvider: Partial<Record<ProviderId, boolean>>
  subscriptionQuotas: Partial<Record<ProviderId, ProviderSubscriptionQuota>>
  quotasLoading: boolean
  quotasLoadingProviderId: ProviderId | null
  gitStatusByProject: Record<string, GitStatusSummary>
  settings: AppSettings

  activeProjectId: string | null
  activeThreadId: string | null
  activeTurns: TurnShell[]
  transcriptLoading: boolean
  turnCountByThread: Record<string, number>

  runningThreads: Record<string, boolean>
  queueByThread: Record<string, QueuedMessage[]>
  forkingThreads: Record<string, boolean>
  turnPhaseByThread: Record<string, TurnPhase>
  threadLiveActivity: Record<string, ThreadLiveActivity>
  pendingApprovalThreads: Record<string, number>
  pendingQuestionThreads: Record<string, number>
  unreadThreads: Record<string, UnreadThreadBadge>
  /** Live background tasks (e.g. subagents) of each thread's running turn; replaced on every update. */
  backgroundTasksByThread: Record<string, BackgroundTaskInfo[]>
  /** Transient predicted next-user prompt suggestions keyed by threadId (never persisted). */
  promptSuggestionByThread: Record<string, string>

  sidebarOpen: boolean
  projectsSectionOpen: boolean
  expandedProjects: Record<string, boolean>
  rightDrawerOpen: boolean
  rightDrawerTab: RightDrawerTab
  /** User's sticky preference ("常驻展示") when chat width >= threshold. */
  overviewPanelOpen: boolean
  /** Live flag updated by ResizeObserver when <main> chat area is wide enough to auto-show Overview. */
  overviewAutoEligible: boolean
  /** Manual floating peek toggle when <main> is narrower than the auto-show threshold. */
  overviewNarrowOpen: boolean
  settingsOpen: boolean
  settingsSection: SettingsSection
  settingsFocusProvider: ProviderId | null
  onboardingOpen: boolean
  searchDialogOpen: boolean
  prototypeStudioOpen: boolean
  activePrototypeIdForStudio: string | null
  createPrototypeDialogOpen: boolean
  createPrototypeTargetProjectId: string | null
  commandCenterOpen: boolean
  commandCenterTab: CommandCenterTab
  commandCenterProjectId: string | null
  pendingEscalationCount: number
  /** Always `'chat'`; kept temporarily for non-owned legacy callers until `pane-redesign` cleans them up. */
  activeModuleId: string
  copilotContext: CopilotContext | null
  gitFocusFile: string | null
  explorerFocusFile: string | null
  composerDraftsByKey: Record<string, ComposerDraftEntry>
  composerDraftSeed: { text: string; nonce: number } | null
  draftPermissionModeByScope: Record<string, PermissionMode>
  previewTarget: PreviewTarget | null
  roleReturnThreadId: string | null

  // Actions
  bootstrap: () => Promise<void>
  addProjectByDialog: (options?: { createThread?: boolean }) => Promise<ProjectRecord | null>
  removeProject: (projectId: string) => Promise<void>
  selectProject: (projectId: string) => Promise<void>
  setActiveProjectScope: (projectId: string | null) => void
  selectThread: (
    threadId: string,
    options?: { preserveRoleReturn?: boolean }
  ) => Promise<void>
  enterRoleThread: (threadId: string) => Promise<void>
  returnFromRoleThread: (fallbackThreadId?: string | null) => Promise<void>
  createThreadInProject: (
    projectId: string | null,
    options?: { permissionMode?: PermissionMode }
  ) => Promise<ThreadRecord>
  upsertThreadRecord: (thread: ThreadRecord) => void
  moveThreadToProject: (threadId: string, projectId: string | null) => Promise<ThreadRecord | null>
  updateActiveSelection: (selection: {
    provider: ProviderId
    modelId: string | null
    effort: EffortLevel | null
    permissionMode?: PermissionMode
  }) => Promise<void>
  updateActivePermissionMode: (permissionMode: PermissionMode) => Promise<void>
  renameThread: (threadId: string, title: string) => Promise<void>
  pinThread: (threadId: string, pinned: boolean) => Promise<void>
  deleteThread: (threadId: string) => Promise<void>
  markThreadRead: (threadId: string) => void
  markThreadUnread: (threadId: string, kind: 'completed' | 'failed') => void

  sendTurn: (
    text: string,
    attachments?: ChatAttachment[],
    displayText?: string,
    delivery?: ChatDelivery
  ) => Promise<void>
  changeQueuedMessage: (input: ChangeQueuedMessageInput) => Promise<void>
  forkThread: (threadId: string, assistantTurnId?: string) => Promise<void>
  stopActiveTurn: () => Promise<void>
  stopBackgroundTask: (threadId: string, taskId: string) => Promise<boolean>
  clearActiveThreadContext: () => Promise<ClearThreadContextResult>
  resolveApproval: (threadId: string, requestId: string, optionId: string) => Promise<void>
  resolveQuestion: (input: ResolveQuestionInput) => Promise<void>
  regenerateTurn: (assistantTurnId: string) => Promise<void>

  refreshProviders: () => Promise<void>
  applyQuotaSnapshot: (snapshot: SubscriptionQuotaSnapshot) => void
  refreshSubscriptionQuotas: (options?: {
    forceRefresh?: boolean
    providerId?: ProviderId
  }) => Promise<void>
  ensureProviderModels: (
    providerId: ProviderId,
    options?: { force?: boolean }
  ) => Promise<ModelOption[]>
  refreshGitStatus: (projectId: string) => Promise<void>
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>

  setSidebarOpen: (open: boolean) => void
  setProjectsSectionOpen: (open: boolean) => void
  toggleProjectExpanded: (projectId: string) => void
  setRightDrawerOpen: (open: boolean) => void
  setRightDrawerTab: (tab: RightDrawerTab) => void
  toggleRightDrawerTab: (tab: RightDrawerTab) => void
  openRightDrawerTab: (tab: RightDrawerTab, focusFile?: string) => void
  openProjectPlugin: (pluginId: ProjectPluginId, projectId?: string) => void
  openWebPreview: (url: string, title?: string) => void
  openFilePreview: (input: {
    absolutePath: string
    relativePath?: string | null
    startLine?: number
    endLine?: number
  }) => void
  openArtifactPreview: (input: {
    title: string
    language: 'markdown' | 'svg' | 'html' | 'mermaid' | 'code'
    content: string
    liveMarkdown?: { itemId: string; startOffset: number }
    sourceFilePath?: string
  }) => void
  closePreview: () => void
  clearGitFocusFile: () => void
  clearExplorerFocusFile: () => void
  setOverviewPanelOpen: (open: boolean) => void
  setOverviewAutoEligible: (eligible: boolean) => void
  dismissOverviewNarrowOverlay: () => void
  toggleOverviewPanel: () => void
  returnToOverview: () => void
  setGitDrawerOpen: (open: boolean) => void
  setSettingsOpen: (open: boolean) => void
  setSettingsSection: (section: SettingsSection) => void
  setSettingsFocusProvider: (provider: ProviderId | null) => void
  openSettings: (section?: SettingsSection, focusProvider?: ProviderId | null) => void
  completeOnboarding: () => void
  reopenOnboarding: () => void
  setSearchDialogOpen: (open: boolean) => void
  dismissCoveringOverlays: () => void
  openPrototypeStudio: (projectId?: string, prototypeId?: string) => void
  openCreatePrototypeDialog: (projectId?: string) => boolean
  closeCreatePrototypeDialog: () => void
  openPrototypeByThreadId: (projectId: string, threadId: string) => Promise<void>
  closePrototypeStudio: () => void
  syncProjectPrototypes: (projectId: string, prototypes: PrototypeRecord[]) => void
  refreshProjectPrototypes: (projectId: string) => Promise<void>
  renameProjectPrototype: (projectId: string, prototypeId: string, title: string) => Promise<void>
  deleteProjectPrototype: (projectId: string, prototypeId: string) => Promise<void>
  openCommandCenter: (tab?: CommandCenterTab, projectId?: string | null) => void
  closeCommandCenter: () => void
  setCommandCenterTab: (tab: CommandCenterTab) => void
  setCommandCenterProjectId: (projectId: string | null) => void
  refreshPendingEscalations: () => Promise<number>
  setActiveModule: (moduleId: string) => void
  setActiveModuleId: (moduleId: string) => void
  openProjectWorkspace: (projectId: string, pluginId?: string) => void
  openCopilot: (ctx?: CopilotContext | null) => void
  setCopilotContext: (ctx: CopilotContext | null) => void
  expandCopilotToMainChat: () => void
  setComposerDraftText: (draftKey: string, text: string) => void
  setComposerDraftAttachments: (draftKey: string, attachments: ChatAttachment[]) => void
  clearComposerDraft: (draftKey: string) => void
  seedComposerDraft: (text: string) => void
  appendComposerAnnotatedImage: (attachment: ChatAttachment | null, noteText?: string) => void
  clearPromptSuggestion: (threadId: string) => void
  handleEngineEvent: (event: EngineStreamEvent) => void
}

const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  defaultProvider: 'antigravity',
  defaultModelId: null,
  defaultEffort: 'high',
  defaultPermissionMode: 'auto',
  sendKey: 'enter',
  fontSize: 'default',
  chatWidth: 'wide',
  showContextUsage: true,
  showHiddenFiles: false,
  codeWordWrap: false
}

export function applyDocumentTheme(theme: AppSettings['theme']): void {
  if (typeof document === 'undefined') return
  const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true
  const isDark = theme === 'dark' || (theme === 'system' && prefersDark)
  document.documentElement.classList.toggle('dark', isDark)
}

export function applyDocumentFontSize(fontSize: AppSettings['fontSize']): void {
  if (typeof document === 'undefined') return
  document.documentElement.style.setProperty(
    '--wb-prose-size',
    fontSize === 'comfortable' ? '16px' : '15px'
  )
}

export function applyDocumentChatWidth(chatWidth: AppSettings['chatWidth']): void {
  if (typeof document === 'undefined') return
  const rootStyle = document.documentElement.style
  if (chatWidth === 'standard') {
    rootStyle.setProperty('--wb-chat-max-w', '48rem')
    rootStyle.setProperty('--wb-composer-max-w', '48rem')
  } else if (chatWidth === 'full') {
    rootStyle.setProperty('--wb-chat-max-w', 'min(92rem, 100%)')
    rootStyle.setProperty('--wb-composer-max-w', 'min(68rem, 100%)')
  } else {
    rootStyle.setProperty('--wb-chat-max-w', '64rem')
    rootStyle.setProperty('--wb-composer-max-w', '64rem')
  }
}

export function getOverviewAutoShowMinWidth(chatWidth: AppSettings['chatWidth']): number {
  if (chatWidth === 'standard') return 1040
  if (chatWidth === 'full') return 1180
  return 1120
}

const OVERVIEW_STICKY_OPEN_STORAGE_KEY = 'aidevlib:workbench:overview-sticky-open:v1'

function loadPersistedOverviewPanelOpen(): boolean {
  try {
    if (typeof localStorage === 'undefined') return true
    return localStorage.getItem(OVERVIEW_STICKY_OPEN_STORAGE_KEY) !== '0'
  } catch {
    return true
  }
}

function persistOverviewPanelOpen(open: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(OVERVIEW_STICKY_OPEN_STORAGE_KEY, open ? '1' : '0')
  } catch {
    // Ignore storage write errors
  }
}

const ONBOARDING_STORAGE_KEY = 'aidevlib:workbench:onboarding-completed:v1'

export function isOnboardingCompleted(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(ONBOARDING_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

export function markOnboardingCompleted(completed = true): void {
  try {
    if (typeof localStorage === 'undefined') return
    if (completed) {
      localStorage.setItem(ONBOARDING_STORAGE_KEY, '1')
    } else {
      localStorage.removeItem(ONBOARDING_STORAGE_KEY)
    }
  } catch {
    // Ignore storage errors
  }
}

function withExpandedProject(
  expandedProjects: Record<string, boolean>,
  projectId: string | null
): { expandedProjects: Record<string, boolean>; projectsSectionOpen?: boolean } {
  if (!projectId) return { expandedProjects }
  return {
    projectsSectionOpen: true,
    expandedProjects: expandedProjects[projectId]
      ? expandedProjects
      : { ...expandedProjects, [projectId]: true }
  }
}

function generalChatReset(s: {
  rightDrawerOpen: boolean
  rightDrawerTab: RightDrawerTab
  previewTarget: PreviewTarget | null
}): {
  activeModuleId: string
  rightDrawerOpen: boolean
  rightDrawerTab: CoreRightDrawerTab
  copilotContext: null
  gitFocusFile: null
  explorerFocusFile: null
} {
  const keepPreview = s.rightDrawerTab === 'preview' && s.previewTarget !== null
  return {
    activeModuleId: 'chat',
    rightDrawerOpen: keepPreview ? s.rightDrawerOpen : false,
    rightDrawerTab: keepPreview ? 'preview' : 'files',
    copilotContext: null,
    gitFocusFile: null,
    explorerFocusFile: null
  }
}

export interface ComposerDraftEntry {
  text: string
  attachments: ChatAttachment[]
}

// Reuse the receipt when the same unedited draft is retried after a lost IPC
// reply, including when the initial composer has already been remounted.
const draftMessageIds = new WeakMap<ComposerDraftEntry, string>()

function activeAssistantId(state: WorkbenchState, threadId: string): string | undefined {
  const last = state.activeTurns.at(-1)
  return last?.threadId === threadId && last.role === 'assistant' && last.status === 'streaming'
    ? last.id
    : undefined
}

function insertTurnItemId(ids: string[], item: TurnItemRecord): string[] {
  // Most items arrive in order. A steer can be confirmed after later output.
  const result = [...ids]
  let index = ids.length
  while (index > 0 && (turnItemStore.get(ids[index - 1]!)?.seq ?? 0) > item.seq) index--
  result.splice(index, 0, item.id)
  return result
}

export function getComposerDraftKey(threadId: string | null, projectId: string | null): string {
  if (threadId) return threadId
  return projectId ? `__new__:${projectId}` : '__new__:general'
}

const COMPOSER_DRAFTS_STORAGE_KEY = 'workbench:composer-drafts:v1'
const MAX_PERSISTED_DRAFTS = 100
let persistDraftsTimer: ReturnType<typeof setTimeout> | null = null

function loadPersistedComposerDrafts(): Record<string, ComposerDraftEntry> {
  if (typeof window === 'undefined') return {}
  try {
    const raw = window.localStorage.getItem(COMPOSER_DRAFTS_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const result: Record<string, ComposerDraftEntry> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string' && value.trim().length > 0) {
        result[key] = { text: value, attachments: [] }
      }
    }
    return result
  } catch {
    return {}
  }
}

function schedulePersistComposerDrafts(drafts: Record<string, ComposerDraftEntry>): void {
  if (typeof window === 'undefined') return
  if (persistDraftsTimer !== null) {
    clearTimeout(persistDraftsTimer)
  }
  persistDraftsTimer = setTimeout(() => {
    persistDraftsTimer = null
    try {
      const compact: Record<string, string> = {}
      let count = 0
      for (const [key, entry] of Object.entries(drafts)) {
        if (entry.text.trim().length > 0) {
          compact[key] = entry.text
          count += 1
          if (count >= MAX_PERSISTED_DRAFTS) break
        }
      }
      if (count === 0) {
        window.localStorage.removeItem(COMPOSER_DRAFTS_STORAGE_KEY)
      } else {
        window.localStorage.setItem(COMPOSER_DRAFTS_STORAGE_KEY, JSON.stringify(compact))
      }
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }, 220)
}

function normalizeDraftsMap(
  drafts: Record<string, ComposerDraftEntry>,
  draftKey: string,
  nextEntry: ComposerDraftEntry | null
): Record<string, ComposerDraftEntry> {
  const isEmpty =
    !nextEntry || (nextEntry.text.trim().length === 0 && nextEntry.attachments.length === 0)
  if (isEmpty) {
    if (!(draftKey in drafts)) return drafts
    const next = { ...drafts }
    delete next[draftKey]
    return next
  }
  return {
    ...drafts,
    [draftKey]: nextEntry
  }
}

function sortThreads(list: ThreadRecord[]): ThreadRecord[] {
  return [...list].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
}

const MAX_DEFAULT_TITLE_TRANSCRIPT_PROBES = 16
const MAX_NON_DEFAULT_TITLE_TRANSCRIPT_PROBES = 5
const inflightCreateThreadByScope = new Map<string, Promise<ThreadRecord>>()

function isDefaultOrEmptyThreadTitle(title: string): boolean {
  const trimmed = title.trim()
  return trimmed.length === 0 || trimmed === '新对话'
}

function isEligibleEmptyChatCandidate(
  thread: ThreadRecord,
  targetProjectId: string | null,
  state: Pick<
    WorkbenchState,
    | 'activeThreadId'
    | 'activeTurns'
    | 'runningThreads'
    | 'pendingApprovalThreads'
    | 'pendingQuestionThreads'
    | 'turnCountByThread'
  >
): boolean {
  if ((thread.threadKind ?? 'chat') !== 'chat') return false
  if (thread.archived) return false
  if (thread.workItemId != null) return false
  if ((thread.projectId ?? null) !== (targetProjectId ?? null)) return false
  if (state.runningThreads[thread.id]) return false
  if ((state.pendingApprovalThreads[thread.id] ?? 0) > 0) return false
  if ((state.pendingQuestionThreads[thread.id] ?? 0) > 0) return false
  if (state.activeThreadId === thread.id && state.activeTurns.length > 0) return false
  const knownCount = state.turnCountByThread[thread.id]
  if (knownCount !== undefined && knownCount > 0) return false
  if (thread.nativeSessionId) return false
  return true
}

function mergeKnownTurnCount(
  state: Pick<
    WorkbenchState,
    'runningThreads' | 'pendingApprovalThreads' | 'pendingQuestionThreads' | 'turnCountByThread'
  >,
  threadId: string,
  fetchedCount: number
): number {
  const existingKnown = state.turnCountByThread[threadId]
  const hasLiveTurn =
    Boolean(state.runningThreads[threadId]) ||
    (state.pendingApprovalThreads[threadId] ?? 0) > 0 ||
    (state.pendingQuestionThreads[threadId] ?? 0) > 0
  if (fetchedCount === 0 && (hasLiveTurn || (existingKnown !== undefined && existingKnown > 0))) {
    return Math.max(existingKnown ?? 0, 1)
  }
  return fetchedCount
}

async function findReusableEmptyChatThread(
  targetProjectId: string | null,
  get: () => WorkbenchState,
  set: (
    partial:
      | Partial<WorkbenchState>
      | ((state: WorkbenchState) => Partial<WorkbenchState>)
  ) => void
): Promise<ThreadRecord | null> {
  const initialState = get()
  const candidates = initialState.threads.filter((t) =>
    isEligibleEmptyChatCandidate(t, targetProjectId, initialState)
  )
  if (candidates.length === 0) return null

  // Fast path: check already-known empty threads (prefer currently active thread first)
  if (initialState.activeThreadId) {
    const activeKnownEmpty = candidates.find(
      (t) =>
        t.id === initialState.activeThreadId && initialState.turnCountByThread[t.id] === 0
    )
    if (activeKnownEmpty) return activeKnownEmpty
  }
  const anyKnownEmpty = candidates.find((t) => initialState.turnCountByThread[t.id] === 0)
  if (anyKnownEmpty) return anyKnownEmpty

  // Cold-cache path (e.g. persisted empty threads after app restart):
  // Probe unknown candidates via getThreadTranscript, prioritizing default/empty titles first.
  const unknownCandidates = candidates.filter(
    (t) => initialState.turnCountByThread[t.id] === undefined
  )
  if (unknownCandidates.length === 0) return null

  const defaultTitleCandidates = unknownCandidates
    .filter((t) => isDefaultOrEmptyThreadTitle(t.title))
    .sort(
      (a, b) =>
        Number(b.id === initialState.activeThreadId) -
          Number(a.id === initialState.activeThreadId) || b.updatedAt - a.updatedAt
    )
    .slice(0, MAX_DEFAULT_TITLE_TRANSCRIPT_PROBES)

  const otherCandidates = unknownCandidates
    .filter((t) => !isDefaultOrEmptyThreadTitle(t.title))
    .sort(
      (a, b) =>
        Number(b.titleSource === 'user') - Number(a.titleSource === 'user') ||
        Number(b.id === initialState.activeThreadId) -
          Number(a.id === initialState.activeThreadId) ||
        b.updatedAt - a.updatedAt
    )
    .slice(0, MAX_NON_DEFAULT_TITLE_TRANSCRIPT_PROBES)

  const probeQueue = [...defaultTitleCandidates, ...otherCandidates]

  for (const candidate of probeQueue) {
    const beforeProbe = get()
    const freshBefore = beforeProbe.threads.find((t) => t.id === candidate.id)
    if (!freshBefore || !isEligibleEmptyChatCandidate(freshBefore, targetProjectId, beforeProbe)) {
      continue
    }
    const alreadyKnown = beforeProbe.turnCountByThread[candidate.id]
    if (alreadyKnown === 0) {
      return freshBefore
    }
    if (alreadyKnown !== undefined && alreadyKnown > 0) {
      continue
    }

    let transcript: Awaited<ReturnType<typeof window.workbenchApi.getThreadTranscript>>
    try {
      transcript = await window.workbenchApi.getThreadTranscript(candidate.id)
    } catch {
      continue
    }
    if (!transcript) continue

    const fetchedCount = transcript.turns.length
    set((s) => {
      const resolvedCount = mergeKnownTurnCount(s, candidate.id, fetchedCount)
      if (s.turnCountByThread[candidate.id] === resolvedCount) return {}
      return {
        turnCountByThread: {
          ...s.turnCountByThread,
          [candidate.id]: resolvedCount
        }
      }
    })

    if (fetchedCount === 0) {
      const latest = get()
      const freshAfter = latest.threads.find((t) => t.id === candidate.id)
      if (
        freshAfter &&
        latest.turnCountByThread[candidate.id] === 0 &&
        isEligibleEmptyChatCandidate(freshAfter, targetProjectId, latest)
      ) {
        return freshAfter
      }
    }
  }

  return null
}

function isActiveTeamManagedThread(
  threadId: string,
  threads?: readonly ThreadRecord[]
): boolean {
  const runs = Object.values(useTeamStore.getState().runsById)
  const isInternalRunThread = runs.some((run) => {
    if (threadId === run.sourceThreadId) {
      // Source thread is only suppressed while a step is actively running directly on it
      return (
        (run.status === 'planning' ||
          run.status === 'running' ||
          run.status === 'awaiting_approval' ||
          run.status === 'awaiting_manual') &&
        run.steps.some((step) => step.threadId === threadId && step.status === 'running')
      )
    }
    return isTeamRunInternalThread(run, threadId)
  })
  if (isInternalRunThread) return true
  const thread = threads?.find((t) => t.id === threadId)
  return Boolean(
    thread && (isHiddenInternalSidebarThread(thread) || isTeamInternalThreadRecord(thread))
  )
}

function isWindowCurrentlyFocused(): boolean {
  return typeof document === 'undefined' ? true : document.hasFocus()
}

function isThreadVisibleInChat(
  state: Pick<WorkbenchState, 'activeThreadId' | 'commandCenterOpen' | 'prototypeStudioOpen'>,
  threadId: string
): boolean {
  return !state.commandCenterOpen && !state.prototypeStudioOpen && state.activeThreadId === threadId
}

export const useWorkbenchStore = create<WorkbenchState>((set, get) => ({
  bootstrapped: false,
  platform: 'darwin',
  dataDir: '',

  projects: [],
  prototypesByProject: {},
  preferencesByProject: {},
  threads: [],
  providers: [],
  modelsByProvider: {},
  modelsFetchedAtByProvider: {},
  loadingModelsByProvider: {},
  subscriptionQuotas: {},
  quotasLoading: false,
  quotasLoadingProviderId: null,
  gitStatusByProject: {},
  settings: DEFAULT_SETTINGS,

  activeProjectId: null,
  activeThreadId: null,
  activeTurns: [],
  transcriptLoading: false,
  turnCountByThread: {},

  runningThreads: {},
  queueByThread: {},
  forkingThreads: {},
  turnPhaseByThread: {},
  threadLiveActivity: {},
  pendingApprovalThreads: {},
  pendingQuestionThreads: {},
  unreadThreads: {},
  backgroundTasksByThread: {},
  promptSuggestionByThread: {},

  sidebarOpen: true,
  projectsSectionOpen: true,
  expandedProjects: {},
  rightDrawerOpen: false,
  rightDrawerTab: 'files',
  overviewPanelOpen: loadPersistedOverviewPanelOpen(),
  overviewAutoEligible: false,
  overviewNarrowOpen: false,
  settingsOpen: false,
  settingsSection: 'appearance',
  settingsFocusProvider: null,
  onboardingOpen: false,
  searchDialogOpen: false,
  prototypeStudioOpen: false,
  activePrototypeIdForStudio: null,
  createPrototypeDialogOpen: false,
  createPrototypeTargetProjectId: null,
  commandCenterOpen: false,
  commandCenterTab: 'overview',
  commandCenterProjectId: null,
  pendingEscalationCount: 0,
  activeModuleId: 'chat',
  copilotContext: null,
  gitFocusFile: null,
  explorerFocusFile: null,
  composerDraftsByKey: loadPersistedComposerDrafts(),
  composerDraftSeed: null,
  draftPermissionModeByScope: {},
  previewTarget: null,
  roleReturnThreadId: null,

  bootstrap: async () => {
    const data = await window.workbenchApi.bootstrap()
    const queueByThread: Record<string, QueuedMessage[]> = {}
    for (const message of data.queuedMessages ?? []) {
      ;(queueByThread[message.threadId] ??= []).push(message)
    }
    set({
      queueByThread,
      runningThreads: Object.fromEntries((data.runningThreadIds ?? []).map((id) => [id, true]))
    })
    applyDocumentTheme(data.settings.theme)
    applyDocumentFontSize(data.settings.fontSize)
    applyDocumentChatWidth(data.settings.chatWidth)
    syncDocumentWindowChromeInsets(data.platform)

    const prefMap: Record<string, ProjectPreference> = {}
    for (const pref of data.preferences) {
      prefMap[pref.projectId] = pref
    }

    // Load 1:1 Prototype records per project so sidebar shows 1 entry per prototype (never leaked sub-sessions)
    const prototypesByProject: Record<string, PrototypeRecord[]> = {}
    if (typeof window.workbenchApi.listPrototypes === 'function') {
      await Promise.all(
        data.projects.map(async (proj) => {
          try {
            const list = await window.workbenchApi.listPrototypes(proj.id)
            prototypesByProject[proj.id] = [...list].sort((a, b) => b.updatedAt - a.updatedAt)
          } catch {
            prototypesByProject[proj.id] = []
          }
        })
      )
    }

    // Always land on a clean New Chat home stage on app startup — never auto-open the first
    // conversation or hijack the screen into PrototypeStudio. Keep the first project ready
    // as the active workspace scope so the user can start chatting or pick any item freely.
    const initialProjectId = data.projects[0]?.id ?? null
    const initialExpandedProjectId = initialProjectId

    const validThreadIds = new Set(data.threads.map((t) => t.id))
    const currentDrafts = get().composerDraftsByKey
    const prunedDrafts: Record<string, ComposerDraftEntry> = {}
    let draftsPruned = false
    for (const [key, entry] of Object.entries(currentDrafts)) {
      if (key.startsWith('__new__:') || key.startsWith('__proto__:') || validThreadIds.has(key)) {
        prunedDrafts[key] = entry
      } else {
        draftsPruned = true
      }
    }
    if (draftsPruned) {
      schedulePersistComposerDrafts(prunedDrafts)
    }

    const shouldShowOnboarding =
      !isOnboardingCompleted() && data.projects.length === 0 && data.threads.length === 0

    set({
      bootstrapped: true,
      platform: data.platform,
      dataDir: data.dataDir,
      projects: data.projects,
      prototypesByProject,
      preferencesByProject: prefMap,
      threads: data.threads,
      providers: data.providers,
      settings: data.settings,
      activeProjectId: initialProjectId,
      activeThreadId: null,
      activeTurns: [],
      prototypeStudioOpen: false,
      activePrototypeIdForStudio: null,
      onboardingOpen: shouldShowOnboarding,
      turnCountByThread: {},
      composerDraftsByKey: prunedDrafts,
      expandedProjects: initialExpandedProjectId ? { [initialExpandedProjectId]: true } : {}
    })

    for (const proj of data.projects) {
      void get().refreshGitStatus(proj.id)
    }
    // Pre-fetch models for the active/default provider
    const initialProvider =
      (initialProjectId ? prefMap[initialProjectId]?.provider : undefined) ??
      data.providers.find((p) => p.installed)?.id ??
      data.settings.defaultProvider
    void get().ensureProviderModels(initialProvider)
    void get().refreshPendingEscalations()
  },

  addProjectByDialog: async (options) => {
    const createThread = options?.createThread ?? true
    const project = await window.workbenchApi.pickProjectFolder()
    if (!project) return null
    const existing = get().projects.some((p) => p.id === project.id)
    set((s) => ({
      projects: existing
        ? s.projects.map((p) => (p.id === project.id ? project : p))
        : [...s.projects, project],
      ...withExpandedProject(s.expandedProjects, project.id),
      ...(createThread ? { activeProjectId: project.id } : {})
    }))
    void get().refreshGitStatus(project.id)
    if (createThread) {
      const thread = await get().createThreadInProject(project.id)
      set({ activeThreadId: thread.id, activeTurns: [] })
    }
    return project
  },

  removeProject: async (projectId) => {
    await window.workbenchApi.removeProject(projectId)
    const state = get()
    const removedThreadIds = new Set(
      state.threads.filter((t) => t.projectId === projectId).map((t) => t.id)
    )
    const nextProjects = state.projects.filter((p) => p.id !== projectId)
    const nextThreads = state.threads.filter((t) => t.projectId !== projectId)
    const nextActiveProject =
      state.activeProjectId === projectId ? (nextProjects[0]?.id ?? null) : state.activeProjectId
    const nextActiveThread =
      state.activeProjectId === projectId
        ? (nextThreads.find((t) => t.projectId === nextActiveProject)?.id ?? null)
        : state.activeThreadId

    set((s) => {
      const nextTurnCountByThread = { ...s.turnCountByThread }
      for (const removedId of removedThreadIds) {
        delete nextTurnCountByThread[removedId]
      }
      return {
        projects: nextProjects,
        threads: nextThreads,
        turnCountByThread: nextTurnCountByThread,
        activeProjectId: nextActiveProject,
        activeThreadId: nextActiveThread,
        ...(s.commandCenterProjectId === projectId ? { commandCenterProjectId: null } : {}),
        ...(state.activeProjectId === projectId ? { activeTurns: [] } : {}),
        ...(nextActiveProject === null ? generalChatReset(s) : {})
      }
    })
    if (nextActiveThread && state.activeProjectId === projectId) {
      void get().selectThread(nextActiveThread)
    }
  },

  selectProject: async (projectId) => {
    const state = get()
    const existingThread = state.threads.find((t) => t.projectId === projectId)
    set((s) => ({
      activeProjectId: projectId,
      ...withExpandedProject(s.expandedProjects, projectId)
    }))
    void get().refreshGitStatus(projectId)
    if (existingThread) {
      await get().selectThread(existingThread.id)
    } else {
      const created = await get().createThreadInProject(projectId)
      set({ activeThreadId: created.id, activeTurns: [] })
    }
  },

  setActiveProjectScope: (projectId) => {
    set((s) => ({
      activeProjectId: projectId,
      ...withExpandedProject(s.expandedProjects, projectId),
      ...(projectId === null ? generalChatReset(s) : {})
    }))
    if (projectId) {
      void get().refreshGitStatus(projectId)
      const pref = get().preferencesByProject[projectId]
      if (pref?.provider) {
        void get().ensureProviderModels(pref.provider)
      }
    }
  },

  selectThread: async (threadId, options) => {
    const thread = get().threads.find((t) => t.id === threadId)
    if (!thread) return
    // Never render a prototype thread as raw TSX inside the plain chat view
    if (thread.threadKind === 'prototype' && thread.projectId) {
      await get().openPrototypeByThreadId(thread.projectId, thread.id)
      return
    }
    set((s) => {
      const nextUnread = s.unreadThreads[threadId]
        ? Object.fromEntries(Object.entries(s.unreadThreads).filter(([id]) => id !== threadId))
        : s.unreadThreads
      return {
        activeThreadId: threadId,
        activeProjectId: thread.projectId,
        ...withExpandedProject(s.expandedProjects, thread.projectId),
        ...(thread.projectId === null ? generalChatReset(s) : {}),
        ...(options?.preserveRoleReturn ? {} : { roleReturnThreadId: null }),
        prototypeStudioOpen: false,
        activePrototypeIdForStudio: null,
        commandCenterOpen: false,
        unreadThreads: nextUnread,
        transcriptLoading: true
      }
    })
    void get().ensureProviderModels(thread.provider)
    const transcript = await window.workbenchApi.getThreadTranscript(threadId)
    const fetchedTurnCount = transcript ? transcript.turns.length : 0

    let shells: TurnShell[] = []
    if (transcript && get().activeThreadId === threadId) {
      const entries: Array<[string, TurnItemRecord]> = []
      shells = transcript.turns.map((turn) => {
        const itemIds: string[] = []
        for (const item of turn.items) {
          itemIds.push(item.id)
          entries.push([item.id, item])
        }
        const { items: _items, ...rest } = turn
        return { ...rest, itemIds }
      })
      turnItemStore.setMany(entries)
    }

    set((s) => {
      const resolvedTurnCount = mergeKnownTurnCount(s, threadId, fetchedTurnCount)
      const nextTurnCountByThread =
        s.turnCountByThread[threadId] === resolvedTurnCount
          ? s.turnCountByThread
          : { ...s.turnCountByThread, [threadId]: resolvedTurnCount }

      if (s.activeThreadId !== threadId) {
        return { turnCountByThread: nextTurnCountByThread }
      }
      const hasLiveTurn =
        Boolean(s.runningThreads[threadId]) ||
        (s.pendingApprovalThreads[threadId] ?? 0) > 0 ||
        (s.pendingQuestionThreads[threadId] ?? 0) > 0
      return {
        turnCountByThread: nextTurnCountByThread,
        activeTurns: transcript
          ? shells.length === 0 && hasLiveTurn
            ? s.activeTurns
            : shells
          : [],
        transcriptLoading: false
      }
    })
  },

  enterRoleThread: async (threadId) => {
    const state = get()
    if (state.activeThreadId === threadId) return
    const nextReturnId =
      state.roleReturnThreadId ??
      (state.activeThreadId && state.activeThreadId !== threadId ? state.activeThreadId : null)
    set({ roleReturnThreadId: nextReturnId })
    await get().selectThread(threadId, { preserveRoleReturn: true })
  },

  returnFromRoleThread: async (fallbackThreadId = null) => {
    const state = get()
    const targetId =
      state.roleReturnThreadId ??
      (fallbackThreadId && fallbackThreadId !== state.activeThreadId ? fallbackThreadId : null)
    set({ roleReturnThreadId: null })
    if (targetId && targetId !== state.activeThreadId) {
      await get().selectThread(targetId)
    }
  },

  createThreadInProject: async (projectId, options) => {
    const normalizedProjectId = projectId ?? null
    const scopeKey = normalizedProjectId ?? '__general__'
    const inflight = inflightCreateThreadByScope.get(scopeKey)
    if (inflight) {
      return inflight
    }

    const task = (async (): Promise<ThreadRecord> => {
      const existingEmpty = await findReusableEmptyChatThread(normalizedProjectId, get, set)
      if (existingEmpty) {
        const current = get()
        const alreadyActiveAndLoadedEmpty =
          current.activeThreadId === existingEmpty.id &&
          !current.transcriptLoading &&
          current.activeTurns.length === 0 &&
          current.turnCountByThread[existingEmpty.id] === 0

        if (alreadyActiveAndLoadedEmpty) {
          set((s) => ({
            activeProjectId: existingEmpty.projectId,
            activeThreadId: existingEmpty.id,
            roleReturnThreadId: null,
            ...withExpandedProject(s.expandedProjects, existingEmpty.projectId),
            ...(existingEmpty.projectId === null ? generalChatReset(s) : {}),
            prototypeStudioOpen: false,
            activePrototypeIdForStudio: null,
            commandCenterOpen: false,
            activeTurns: [],
            transcriptLoading: false
          }))
          void get().ensureProviderModels(existingEmpty.provider)
        } else {
          if (current.prototypeStudioOpen) {
            get().closePrototypeStudio()
          }
          await get().selectThread(existingEmpty.id)
        }

        if (existingEmpty.projectId) {
          void get().refreshGitStatus(existingEmpty.projectId)
        }
        return get().threads.find((t) => t.id === existingEmpty.id) ?? existingEmpty
      }

      const thread = await window.workbenchApi.createThread({
        projectId: normalizedProjectId,
        ...(options?.permissionMode ? { permissionMode: options.permissionMode } : {})
      })
      set((s) => ({
        threads: sortThreads([thread, ...s.threads.filter((t) => t.id !== thread.id)]),
        turnCountByThread: { ...s.turnCountByThread, [thread.id]: 0 },
        activeProjectId: thread.projectId,
        activeThreadId: thread.id,
        roleReturnThreadId: null,
        ...withExpandedProject(s.expandedProjects, thread.projectId),
        ...(thread.projectId === null ? generalChatReset(s) : {}),
        prototypeStudioOpen: false,
        activePrototypeIdForStudio: null,
        commandCenterOpen: false,
        activeTurns: [],
        transcriptLoading: false
      }))
      void get().ensureProviderModels(thread.provider)
      if (thread.projectId) {
        void get().refreshGitStatus(thread.projectId)
      }
      return thread
    })()

    inflightCreateThreadByScope.set(scopeKey, task)
    try {
      return await task
    } finally {
      if (inflightCreateThreadByScope.get(scopeKey) === task) {
        inflightCreateThreadByScope.delete(scopeKey)
      }
    }
  },

  upsertThreadRecord: (thread) => {
    set((s) => {
      const exists = s.threads.some((t) => t.id === thread.id)
      const nextThreads = exists
        ? s.threads.map((t) => (t.id === thread.id ? thread : t))
        : [thread, ...s.threads]
      return { threads: sortThreads(nextThreads) }
    })
  },

  moveThreadToProject: async (threadId, projectId) => {
    const updated = await window.workbenchApi
      .moveThreadToProject(threadId, projectId)
      .catch((err) => {
        showToast(err instanceof Error ? err.message : '移动对话失败', 'error')
        return null
      })
    if (!updated) return null
    set((s) => {
      const nextThreads = sortThreads(s.threads.map((t) => (t.id === updated.id ? updated : t)))
      const isMovingActive = s.activeThreadId === updated.id
      return {
        threads: nextThreads,
        ...withExpandedProject(s.expandedProjects, updated.projectId),
        ...(isMovingActive
          ? {
              activeProjectId: updated.projectId,
              ...(updated.projectId === null ? generalChatReset(s) : {})
            }
          : {})
      }
    })
    void get().ensureProviderModels(updated.provider)
    if (updated.projectId) {
      void get().refreshGitStatus(updated.projectId)
    }
    return updated
  },

  updateActiveSelection: async (selection) => {
    const state = get()
    void get().ensureProviderModels(selection.provider)
    const persistPerm =
      selection.permissionMode !== undefined && selection.permissionMode !== 'full_access'
        ? selection.permissionMode
        : undefined
    if (state.activeThreadId) {
      const updated = await window.workbenchApi.updateThreadSelection(
        state.activeThreadId,
        selection
      )
      if (updated) {
        set((s) => ({
          threads: s.threads.map((t) => (t.id === updated.id ? updated : t))
        }))
      }
    } else if (state.activeProjectId) {
      if (selection.permissionMode) {
        const scopeKey = state.activeProjectId
        set((s) => ({
          draftPermissionModeByScope: {
            ...s.draftPermissionModeByScope,
            [scopeKey]: selection.permissionMode!
          }
        }))
      }
      const pref = await window.workbenchApi.setProjectPreference({
        projectId: state.activeProjectId,
        provider: selection.provider,
        modelId: selection.modelId,
        effort: selection.effort,
        ...(persistPerm !== undefined ? { permissionMode: persistPerm } : {})
      })
      set((s) => ({
        preferencesByProject: { ...s.preferencesByProject, [pref.projectId]: pref }
      }))
    } else {
      if (selection.permissionMode) {
        set((s) => ({
          draftPermissionModeByScope: {
            ...s.draftPermissionModeByScope,
            __general__: selection.permissionMode!
          }
        }))
      }
      await get().updateSettings({
        defaultProvider: selection.provider,
        defaultModelId: selection.modelId,
        defaultEffort: selection.effort ?? state.settings.defaultEffort,
        ...(persistPerm !== undefined ? { defaultPermissionMode: persistPerm } : {})
      })
    }
  },

  updateActivePermissionMode: async (permissionMode) => {
    const state = get()
    const activeThread = state.activeThreadId
      ? state.threads.find((t) => t.id === state.activeThreadId) ?? null
      : null
    const projectPref = state.activeProjectId
      ? state.preferencesByProject[state.activeProjectId]
      : undefined
    const provider: ProviderId =
      activeThread?.provider ?? projectPref?.provider ?? state.settings.defaultProvider
    const modelId: string | null =
      activeThread?.modelId ?? projectPref?.modelId ?? state.settings.defaultModelId
    const effort: EffortLevel | null =
      activeThread?.effort ?? projectPref?.effort ?? state.settings.defaultEffort

    await get().updateActiveSelection({
      provider,
      modelId,
      effort,
      permissionMode
    })
  },

  renameThread: async (threadId, title) => {
    const updated = await window.workbenchApi.renameThread(threadId, title)
    if (updated) {
      set((s) => ({
        threads: s.threads.map((t) => (t.id === updated.id ? updated : t))
      }))
    }
  },

  pinThread: async (threadId, pinned) => {
    const updated = await window.workbenchApi.pinThread(threadId, pinned)
    if (updated) {
      set((s) => ({
        threads: sortThreads(s.threads.map((t) => (t.id === updated.id ? updated : t)))
      }))
    }
  },

  deleteThread: async (threadId) => {
    await window.workbenchApi.deleteThread(threadId)
    const state = get()
    const nextThreads = state.threads.filter((t) => t.id !== threadId)
    const nextDrafts = normalizeDraftsMap(state.composerDraftsByKey, threadId, null)
    if (nextDrafts !== state.composerDraftsByKey) {
      schedulePersistComposerDrafts(nextDrafts)
    }
    if (state.activeThreadId !== threadId) {
      set((s) => {
        const nextTurnCountByThread = { ...s.turnCountByThread }
        delete nextTurnCountByThread[threadId]
        const nextUnread = { ...s.unreadThreads }
        delete nextUnread[threadId]
        const nextApprovals = { ...s.pendingApprovalThreads }
        delete nextApprovals[threadId]
        const nextQuestions = { ...s.pendingQuestionThreads }
        delete nextQuestions[threadId]
        const nextSuggestions = { ...s.promptSuggestionByThread }
        delete nextSuggestions[threadId]
        return {
          threads: nextThreads,
          turnCountByThread: nextTurnCountByThread,
          unreadThreads: nextUnread,
          pendingApprovalThreads: nextApprovals,
          pendingQuestionThreads: nextQuestions,
          promptSuggestionByThread: nextSuggestions,
          composerDraftsByKey: nextDrafts
        }
      })
      return
    }
    const sibling = nextThreads.find((t) => t.projectId === state.activeProjectId) ?? null
    set((s) => {
      const nextTurnCountByThread = { ...s.turnCountByThread }
      delete nextTurnCountByThread[threadId]
      const nextUnread = { ...s.unreadThreads }
      delete nextUnread[threadId]
      const nextApprovals = { ...s.pendingApprovalThreads }
      delete nextApprovals[threadId]
      const nextQuestions = { ...s.pendingQuestionThreads }
      delete nextQuestions[threadId]
      const nextSuggestions = { ...s.promptSuggestionByThread }
      delete nextSuggestions[threadId]
      return {
        threads: nextThreads,
        turnCountByThread: nextTurnCountByThread,
        unreadThreads: nextUnread,
        pendingApprovalThreads: nextApprovals,
        pendingQuestionThreads: nextQuestions,
        promptSuggestionByThread: nextSuggestions,
        composerDraftsByKey: nextDrafts,
        activeThreadId: sibling?.id ?? null,
        activeTurns: []
      }
    })
    if (sibling) {
      void get().selectThread(sibling.id)
    }
  },

  markThreadRead: (threadId) => {
    set((s) => {
      if (!s.unreadThreads[threadId]) return s
      const nextUnread = { ...s.unreadThreads }
      delete nextUnread[threadId]
      return { unreadThreads: nextUnread }
    })
  },

  markThreadUnread: (threadId, kind) => {
    set((s) => {
      if (s.activeThreadId === threadId) return s
      return {
        unreadThreads: {
          ...s.unreadThreads,
          [threadId]: { kind, at: Date.now() }
        }
      }
    })
  },

  changeQueuedMessage: (input) => window.workbenchApi.changeQueuedMessage({
    ...input,
    expectedTurnId: input.action === 'now' || input.action === 'interrupt'
      ? activeAssistantId(get(), input.threadId)
      : undefined
  }),

  forkThread: async (threadId, assistantTurnId) => {
    if (get().forkingThreads[threadId]) return
    set((s) => ({ forkingThreads: { ...s.forkingThreads, [threadId]: true } }))
    try {
      const child = await window.workbenchApi.forkThread(threadId, assistantTurnId)
      get().upsertThreadRecord(child)
      if (get().activeThreadId === threadId) {
        await get().selectThread(child.id)
      }
      showToast(
        child.forkedFrom?.mode === 'native' ? '已创建独立会话分支' : '已从本地历史创建分支',
        'success'
      )
    } finally {
      set((s) => ({ forkingThreads: { ...s.forkingThreads, [threadId]: false } }))
    }
  },

  sendTurn: async (text, attachments = [], displayText, delivery) => {
    const trimmed = text.trim()
    if (!trimmed && attachments.length === 0) return

    let { activeThreadId } = get()
    const { activeProjectId, draftPermissionModeByScope, preferencesByProject, settings } = get()
    const scopeKey = activeProjectId ?? '__general__'
    const draftPerm = draftPermissionModeByScope[scopeKey]
    let preSendDraftKey = getComposerDraftKey(activeThreadId, activeProjectId)
    const draftAtSubmit = get().composerDraftsByKey[preSendDraftKey]
    if (!activeThreadId) {
      const projectPref = activeProjectId ? preferencesByProject[activeProjectId] : undefined
      const initialPerm: PermissionMode =
        draftPerm ?? projectPref?.permissionMode ?? settings.defaultPermissionMode ?? 'auto'
      const created = await get().createThreadInProject(activeProjectId, {
        permissionMode: initialPerm
      })
      activeThreadId = created.id
      // The first submission binds a project draft to its new chat. Keep it
      // visible there on transport failure and preserve edits made during IPC.
      const drafts = get().composerDraftsByKey
      const current = drafts[preSendDraftKey]
      if (current && draftAtSubmit && !drafts[created.id]) {
        const next = { ...drafts, [created.id]: current }
        delete next[preSendDraftKey]
        preSendDraftKey = created.id
        set({ composerDraftsByKey: next })
        schedulePersistComposerDrafts(next)
      }
      if (draftPerm) {
        set((s) => {
          const next = { ...s.draftPermissionModeByScope }
          delete next[scopeKey]
          return { draftPermissionModeByScope: next }
        })
      }
    }

    const thread = get().threads.find((t) => t.id === activeThreadId)
    const projectPref = activeProjectId ? preferencesByProject[activeProjectId] : undefined
    const effectivePermissionMode: PermissionMode =
      thread?.permissionMode ??
      draftPerm ??
      projectPref?.permissionMode ??
      settings.defaultPermissionMode ??
      'auto'

    const trimmedDisplay = displayText?.trim()
    const isNativePlanTurn = /^\/plan(?:\s|$)/i.test(trimmed)
    const input: SendTurnInput = {
      threadId: activeThreadId,
      text: trimmed,
      ...(trimmedDisplay ? { displayText: trimmedDisplay } : {}),
      attachments,
      provider: thread?.provider,
      modelId: thread?.modelId,
      effort: thread?.effort,
      permissionMode: effectivePermissionMode,
      ...(isNativePlanTurn ? { executionMode: 'plan' as const } : {})
    }
    if (thread?.threadKind === 'chat') {
      const draft = draftAtSubmit?.text.trim() === trimmed ? draftAtSubmit : undefined
      const clientMessageId = (draft && draftMessageIds.get(draft)) ?? crypto.randomUUID()
      if (draft) draftMessageIds.set(draft, clientMessageId)
      await window.workbenchApi.submitMessage({
        ...input,
        clientMessageId,
        expectedTurnId: activeAssistantId(get(), activeThreadId),
        delivery: delivery ?? (settings.queueFollowUps === false ? 'now' : 'next')
      })
    } else {
      await window.workbenchApi.sendTurn(input)
    }
    const sentThreadId = activeThreadId
    set((s) => {
      const nextDrafts =
        draftAtSubmit?.text.trim() === trimmed &&
        s.composerDraftsByKey[preSendDraftKey] === draftAtSubmit
          ? normalizeDraftsMap(s.composerDraftsByKey, preSendDraftKey, null)
          : s.composerDraftsByKey
      if (nextDrafts !== s.composerDraftsByKey) {
        schedulePersistComposerDrafts(nextDrafts)
      }
      return {
        composerDraftsByKey: nextDrafts,
        turnCountByThread: {
          ...s.turnCountByThread,
          [sentThreadId]: Math.max(s.turnCountByThread[sentThreadId] ?? 0, 1)
        }
      }
    })
  },

  stopActiveTurn: async () => {
    const { activeThreadId } = get()
    if (!activeThreadId) return
    await window.workbenchApi.stopTurn(activeThreadId)
  },

  stopBackgroundTask: async (threadId, taskId) => {
    try {
      return await window.workbenchApi.stopBackgroundTask({ threadId, taskId })
    } catch {
      return false
    }
  },

  clearActiveThreadContext: async () => {
    const { activeThreadId } = get()
    if (!activeThreadId) {
      return { cleared: false, dividerTurn: null, reason: 'empty' }
    }
    return window.workbenchApi.clearThreadContext(activeThreadId)
  },

  resolveApproval: async (threadId, requestId, optionId) => {
    await window.workbenchApi.resolveApproval({ threadId, requestId, optionId })
  },

  resolveQuestion: async (input) => {
    await window.workbenchApi.resolveQuestion(input)
  },

  regenerateTurn: async (assistantTurnId) => {
    const { activeTurns } = get()
    const idx = activeTurns.findIndex((t) => t.id === assistantTurnId)
    if (idx <= 0) return
    const prevUserTurn = activeTurns[idx - 1]
    if (prevUserTurn?.role === 'user') {
      const resendText = prevUserTurn.promptText || prevUserTurn.userText
      if (resendText) {
        const displayText =
          prevUserTurn.promptText &&
          prevUserTurn.userText &&
          prevUserTurn.userText !== prevUserTurn.promptText
            ? prevUserTurn.userText
            : undefined
        const additions = activeTurns[idx]!.itemIds.map((id) => turnItemStore.get(id)).filter(
          (item): item is TurnItemRecord => item?.kind === 'steer'
        )
        const combined = [
          resendText,
          ...additions.map((item) => item.meta?.promptText ?? item.text)
        ].join('\n\n')
        const attachments = additions.flatMap((item) =>
          Array.isArray(item.meta?.attachments) ? (item.meta.attachments as ChatAttachment[]) : []
        )
        await get().sendTurn(
          combined,
          [...prevUserTurn.attachments, ...attachments],
          displayText && [displayText, ...additions.map((item) => item.text)].join('\n\n')
        )
      }
    }
  },

  refreshProviders: async () => {
    const providers = await window.workbenchApi.probeProviders(true)
    set({ providers, modelsFetchedAtByProvider: {} })
  },

  applyQuotaSnapshot: (snapshot) => {
    set({ subscriptionQuotas: snapshot.providers })
  },

  refreshSubscriptionQuotas: async (options) => {
    const fetcher = window.workbenchApi?.getSubscriptionQuotas
    if (!fetcher) return
    set({
      quotasLoading: true,
      quotasLoadingProviderId: options?.providerId ?? null
    })
    try {
      const snapshot = await fetcher(options)
      if (snapshot?.providers) {
        set({ subscriptionQuotas: snapshot.providers })
      }
    } catch {
      // Non-fatal: keep existing cached quota snapshot
    } finally {
      set({
        quotasLoading: false,
        quotasLoadingProviderId: null
      })
    }
  },

  ensureProviderModels: async (providerId, options) => {
    const MODEL_CATALOG_TTL_MS = 15 * 60 * 1000
    const state = get()
    const cached = state.modelsByProvider[providerId]
    const fetchedAt = state.modelsFetchedAtByProvider[providerId] ?? 0
    if (
      !options?.force &&
      cached &&
      cached.length > 0 &&
      Date.now() - fetchedAt < MODEL_CATALOG_TTL_MS
    ) {
      return cached
    }
    if (state.loadingModelsByProvider[providerId]) return cached ?? []

    set((s) => ({
      loadingModelsByProvider: { ...s.loadingModelsByProvider, [providerId]: true }
    }))
    try {
      const activeProject = state.projects.find((p) => p.id === state.activeProjectId)
      const models = await window.workbenchApi.listProviderModels(
        providerId,
        activeProject?.rootPath
      )
      set((s) => ({
        modelsByProvider: { ...s.modelsByProvider, [providerId]: models },
        modelsFetchedAtByProvider: { ...s.modelsFetchedAtByProvider, [providerId]: Date.now() },
        loadingModelsByProvider: { ...s.loadingModelsByProvider, [providerId]: false }
      }))
      return models
    } catch {
      set((s) => ({
        loadingModelsByProvider: { ...s.loadingModelsByProvider, [providerId]: false }
      }))
      return cached ?? []
    }
  },

  refreshGitStatus: async (projectId) => {
    const project = get().projects.find((p) => p.id === projectId)
    if (!project) return
    const status = await window.workbenchApi.getGitStatus(project.rootPath)
    set((s) => ({
      gitStatusByProject: { ...s.gitStatusByProject, [projectId]: status }
    }))
  },

  updateSettings: async (patch) => {
    const updated = await window.workbenchApi.updateAppSettings(patch)
    applyDocumentTheme(updated.theme)
    applyDocumentFontSize(updated.fontSize)
    applyDocumentChatWidth(updated.chatWidth)
    set({ settings: updated })
  },

  setSidebarOpen: (open) => set({ sidebarOpen: open }),
  setProjectsSectionOpen: (open) => set({ projectsSectionOpen: open }),
  toggleProjectExpanded: (projectId) =>
    set((s) => ({
      expandedProjects: {
        ...s.expandedProjects,
        [projectId]: !s.expandedProjects[projectId]
      }
    })),
  setRightDrawerOpen: (open) => {
    if (!open) {
      set({ rightDrawerOpen: false })
      return
    }
    const state = get()
    if (!state.activeProjectId) {
      if (!state.previewTarget) return
      set({
        rightDrawerOpen: true,
        rightDrawerTab: 'preview',
        overviewNarrowOpen: false
      })
      return
    }
    const current = normalizeDrawerToolTab(state.rightDrawerTab)
    const resolvedTab: RightDrawerToolTab =
      current === 'preview' && !state.previewTarget ? 'files' : current
    set({
      rightDrawerOpen: true,
      rightDrawerTab: resolvedTab,
      overviewNarrowOpen: false
    })
    if (resolvedTab === 'git') {
      void get().refreshGitStatus(state.activeProjectId)
    }
  },
  setRightDrawerTab: (tab) => {
    if (tab === 'board' || tab === 'tracker') {
      get().openProjectPlugin(tab)
      return
    }
    const state = get()
    const resolvedTab = normalizeDrawerToolTab(tab)
    if (resolvedTab === 'preview') {
      if (!state.previewTarget) return
      set({ rightDrawerTab: 'preview', rightDrawerOpen: true, overviewNarrowOpen: false })
      return
    }
    if (!state.activeProjectId) return
    set({ rightDrawerTab: resolvedTab, rightDrawerOpen: true, overviewNarrowOpen: false })
    if (resolvedTab === 'git') {
      void get().refreshGitStatus(state.activeProjectId)
    }
  },
  toggleRightDrawerTab: (tab) => {
    if (tab === 'copilot') return
    if (tab === 'board' || tab === 'tracker') {
      get().openProjectPlugin(tab)
      return
    }
    const state = get()
    if (tab === 'preview') {
      if (!state.previewTarget) return
      if (state.rightDrawerOpen && state.rightDrawerTab === 'preview') {
        set({ rightDrawerOpen: false })
        return
      }
      set({ rightDrawerOpen: true, rightDrawerTab: 'preview', overviewNarrowOpen: false })
      return
    }
    if (!state.activeProjectId) return
    if (state.rightDrawerOpen && state.rightDrawerTab === tab) {
      set({ rightDrawerOpen: false })
      return
    }
    set({ rightDrawerOpen: true, rightDrawerTab: tab, overviewNarrowOpen: false })
    if (tab === 'git') {
      void get().refreshGitStatus(state.activeProjectId)
    }
  },
  openRightDrawerTab: (tab, focusFile) => {
    if (tab === 'board' || tab === 'tracker') {
      get().openProjectPlugin(tab)
      return
    }
    const state = get()
    const resolvedTab = normalizeDrawerToolTab(tab)
    if (resolvedTab === 'preview') {
      if (!state.previewTarget) return
      set({ rightDrawerOpen: true, rightDrawerTab: 'preview', overviewNarrowOpen: false })
      return
    }
    if (!state.activeProjectId) return
    set({
      rightDrawerOpen: true,
      rightDrawerTab: resolvedTab,
      overviewNarrowOpen: false,
      ...(resolvedTab === 'git' ? { gitFocusFile: focusFile ?? null } : {}),
      ...(resolvedTab === 'files' ? { explorerFocusFile: focusFile ?? null } : {})
    })
    if (resolvedTab === 'git') {
      void get().refreshGitStatus(state.activeProjectId)
    }
  },
  openProjectPlugin: (pluginId, projectId) => {
    const state = get()
    const targetProjectId = projectId ?? state.activeProjectId ?? state.projects[0]?.id ?? null
    if (!targetProjectId) return
    const project = state.projects.find((p) => p.id === targetProjectId)
    if (!project) return

    const switchingProject = state.activeProjectId !== targetProjectId

    set((s) => ({
      activeProjectId: targetProjectId,
      ...withExpandedProject(s.expandedProjects, targetProjectId),
      commandCenterOpen: true,
      commandCenterTab: pluginId,
      commandCenterProjectId: targetProjectId,
      prototypeStudioOpen: false,
      activePrototypeIdForStudio: null,
      rightDrawerOpen: false,
      overviewNarrowOpen: false,
      ...(switchingProject
        ? { copilotContext: null, gitFocusFile: null, explorerFocusFile: null }
        : {})
    }))

    if (switchingProject) {
      void get().refreshGitStatus(targetProjectId)
      const pref = get().preferencesByProject[targetProjectId]
      if (pref?.provider) {
        void get().ensureProviderModels(pref.provider)
      }
    }
  },
  openWebPreview: (url, title) => {
    set({
      previewTarget: {
        kind: 'web',
        url,
        title,
        nonce: nextPreviewNonce()
      },
      rightDrawerOpen: true,
      rightDrawerTab: 'preview',
      overviewNarrowOpen: false
    })
  },
  openFilePreview: (input) => {
    set({
      previewTarget: {
        kind: 'file',
        absolutePath: input.absolutePath,
        relativePath: input.relativePath,
        startLine: input.startLine,
        endLine: input.endLine,
        nonce: nextPreviewNonce()
      },
      rightDrawerOpen: true,
      rightDrawerTab: 'preview',
      overviewNarrowOpen: false
    })
  },
  openArtifactPreview: (input) => {
    set({
      previewTarget: {
        kind: 'artifact',
        title: input.title,
        language: input.language,
        content: input.content,
        liveMarkdown: input.liveMarkdown,
        sourceFilePath: input.sourceFilePath,
        nonce: nextPreviewNonce()
      },
      rightDrawerOpen: true,
      rightDrawerTab: 'preview',
      overviewNarrowOpen: false
    })
  },
  closePreview: () => {
    set((s) => {
      if (s.rightDrawerTab !== 'preview') {
        return { previewTarget: null }
      }
      if (!s.activeProjectId) {
        return {
          previewTarget: null,
          rightDrawerOpen: false,
          rightDrawerTab: 'files'
        }
      }
      return {
        previewTarget: null,
        rightDrawerTab: 'files'
      }
    })
  },
  clearGitFocusFile: () => set({ gitFocusFile: null }),
  clearExplorerFocusFile: () => set({ explorerFocusFile: null }),
  setOverviewAutoEligible: (eligible) => {
    set((s) => {
      if (s.overviewAutoEligible === eligible) return s
      return {
        overviewAutoEligible: eligible,
        overviewNarrowOpen: false
      }
    })
  },
  dismissOverviewNarrowOverlay: () => {
    set({ overviewNarrowOpen: false })
  },
  setOverviewPanelOpen: (open) => {
    const state = get()
    if (open) {
      if (state.overviewAutoEligible) {
        persistOverviewPanelOpen(true)
        set({ overviewPanelOpen: true, overviewNarrowOpen: false })
      } else {
        set({ overviewNarrowOpen: true })
      }
      if (state.activeProjectId) {
        void get().refreshGitStatus(state.activeProjectId)
      }
      return
    }
    persistOverviewPanelOpen(false)
    set({ overviewPanelOpen: false, overviewNarrowOpen: false })
  },
  toggleOverviewPanel: () => {
    const state = get()
    if (state.overviewAutoEligible) {
      const next = !state.overviewPanelOpen
      persistOverviewPanelOpen(next)
      set({ overviewPanelOpen: next, overviewNarrowOpen: false })
      if (next && state.activeProjectId) {
        void get().refreshGitStatus(state.activeProjectId)
      }
      return
    }
    const next = !state.overviewNarrowOpen
    set({ overviewNarrowOpen: next })
    if (next && state.activeProjectId) {
      void get().refreshGitStatus(state.activeProjectId)
    }
  },
  returnToOverview: () => {
    const state = get()
    persistOverviewPanelOpen(true)
    set({
      rightDrawerOpen: false,
      overviewPanelOpen: true,
      overviewNarrowOpen: !state.overviewAutoEligible
    })
    if (state.activeProjectId) {
      void get().refreshGitStatus(state.activeProjectId)
    }
  },
  setGitDrawerOpen: (open) => {
    if (open) {
      get().setRightDrawerTab('git')
    } else {
      set({ rightDrawerOpen: false })
    }
  },
  setSettingsOpen: (open) =>
    set((state) => ({
      settingsOpen: open,
      settingsFocusProvider: open ? state.settingsFocusProvider : null
    })),
  setSettingsSection: (section) => set({ settingsSection: section }),
  setSettingsFocusProvider: (provider) => set({ settingsFocusProvider: provider }),
  openSettings: (section = 'appearance', focusProvider = null) =>
    set({
      settingsOpen: true,
      settingsSection: section,
      settingsFocusProvider: focusProvider
    }),
  completeOnboarding: () => {
    markOnboardingCompleted(true)
    set({ onboardingOpen: false })
  },
  reopenOnboarding: () => {
    set({ settingsOpen: false, onboardingOpen: true })
  },
  setSearchDialogOpen: (open) => set({ searchDialogOpen: open }),
  dismissCoveringOverlays: () =>
    set({
      settingsOpen: false,
      searchDialogOpen: false,
      createPrototypeDialogOpen: false,
      createPrototypeTargetProjectId: null,
      commandCenterOpen: false,
      prototypeStudioOpen: false,
      activePrototypeIdForStudio: null
    }),
  openPrototypeStudio: (projectId, prototypeId) => {
    if (!useAccountStore.getState().ensureFeatureAccess('prototype-agent')) return
    const state = get()
    const targetProjectId = projectId ?? state.activeProjectId ?? state.projects[0]?.id ?? null
    if (!targetProjectId) return
    const project = state.projects.find((p) => p.id === targetProjectId)
    if (!project) return
    const switchingProject = state.activeProjectId !== targetProjectId

    set((s) => ({
      activeProjectId: targetProjectId,
      ...withExpandedProject(s.expandedProjects, targetProjectId),
      rightDrawerOpen: false,
      overviewNarrowOpen: false,
      prototypeStudioOpen: true,
      activePrototypeIdForStudio: prototypeId ?? null,
      commandCenterOpen: false,
      createPrototypeDialogOpen: false,
      createPrototypeTargetProjectId: null,
      ...(switchingProject
        ? { copilotContext: null, gitFocusFile: null, explorerFocusFile: null }
        : {})
    }))

    if (switchingProject) {
      void get().refreshGitStatus(targetProjectId)
      const pref = get().preferencesByProject[targetProjectId]
      if (pref?.provider) {
        void get().ensureProviderModels(pref.provider)
      }
    }
  },
  openCreatePrototypeDialog: (projectId) => {
    if (!useAccountStore.getState().ensureFeatureAccess('prototype-agent')) return false
    const state = get()
    const targetProjectId = projectId ?? state.activeProjectId ?? state.projects[0]?.id ?? null
    if (!targetProjectId) return false
    set({
      createPrototypeDialogOpen: true,
      createPrototypeTargetProjectId: targetProjectId
    })
    return true
  },
  closeCreatePrototypeDialog: () =>
    set({
      createPrototypeDialogOpen: false,
      createPrototypeTargetProjectId: null
    }),
  openPrototypeByThreadId: async (projectId, threadId) => {
    const ext = getPrototypeExtension()
    if (!ext || !useAccountStore.getState().ensureFeatureAccess('prototype-agent')) return
    const state = get()
    const project = state.projects.find((p) => p.id === projectId)
    if (!project) {
      return
    }
    const matchedProtoId = await ext.openPrototypeByThreadId(projectId, threadId, project.name)
    if (!matchedProtoId) {
      const fallbackProto = (get().prototypesByProject[projectId] ?? [])[0]
      if (fallbackProto) {
        get().openPrototypeStudio(projectId, fallbackProto.id)
      }
      return
    }
    get().openPrototypeStudio(projectId, matchedProtoId)
  },
  closePrototypeStudio: () =>
    set({
      prototypeStudioOpen: false,
      activePrototypeIdForStudio: null
    }),

  syncProjectPrototypes: (projectId, prototypes) =>
    set((s) => ({
      prototypesByProject: {
        ...s.prototypesByProject,
        [projectId]: [...prototypes].sort((a, b) => b.updatedAt - a.updatedAt)
      }
    })),

  refreshProjectPrototypes: async (projectId) => {
    if (typeof window.workbenchApi.listPrototypes !== 'function') return
    try {
      const list = await window.workbenchApi.listPrototypes(projectId)
      get().syncProjectPrototypes(projectId, list)
    } catch {
      // Ignore transient refresh failures
    }
  },

  renameProjectPrototype: async (projectId, prototypeId, title) => {
    const trimmed = title.trim()
    if (!trimmed) return
    const updated = await window.workbenchApi.updatePrototype(prototypeId, { title: trimmed })
    if (!updated) return
    set((s) => {
      const current = s.prototypesByProject[projectId] ?? []
      return {
        prototypesByProject: {
          ...s.prototypesByProject,
          [projectId]: current
            .map((p) => (p.id === prototypeId ? updated : p))
            .sort((a, b) => b.updatedAt - a.updatedAt)
        }
      }
    })
    getPrototypeExtension()?.syncRenamedPrototype(projectId, updated)
  },

  deleteProjectPrototype: async (projectId, prototypeId) => {
    const ext = getPrototypeExtension()
    const handledByExt = ext ? await ext.deletePrototypeIfLoaded(projectId, prototypeId) : false
    if (!handledByExt) {
      await window.workbenchApi.deletePrototype(prototypeId)
    }
    set((s) => {
      const remaining = (s.prototypesByProject[projectId] ?? []).filter((p) => p.id !== prototypeId)
      const closedStudio = s.activePrototypeIdForStudio === prototypeId
      return {
        prototypesByProject: {
          ...s.prototypesByProject,
          [projectId]: remaining
        },
        ...(closedStudio ? { prototypeStudioOpen: false, activePrototypeIdForStudio: null } : {})
      }
    })
  },

  openCommandCenter: (tab, projectId) => {
    const state = get()
    const nextTab: CommandCenterTab = tab ?? state.commandCenterTab
    const hasProject = (id: string | null | undefined): id is string =>
      Boolean(id && state.projects.some((p) => p.id === id))

    let nextProjectId: string | null
    if (nextTab === 'bots') {
      if (projectId !== undefined) {
        nextProjectId = hasProject(projectId) ? projectId : null
      } else if (state.commandCenterOpen) {
        nextProjectId = hasProject(state.commandCenterProjectId)
          ? state.commandCenterProjectId
          : null
      } else {
        nextProjectId = null
      }
    } else {
      // Project Management (overview / specs / roles) MUST always operate on a specific project
      if (hasProject(projectId)) {
        nextProjectId = projectId
      } else if (hasProject(state.commandCenterProjectId)) {
        nextProjectId = state.commandCenterProjectId
      } else if (hasProject(state.activeProjectId)) {
        nextProjectId = state.activeProjectId
      } else {
        nextProjectId = state.projects[0]?.id ?? null
      }
    }

    set({
      commandCenterOpen: true,
      commandCenterTab: nextTab,
      commandCenterProjectId: nextProjectId,
      prototypeStudioOpen: false,
      activePrototypeIdForStudio: null,
      rightDrawerOpen: false,
      overviewNarrowOpen: false
    })
    void get().refreshPendingEscalations()
  },

  closeCommandCenter: () =>
    set({
      commandCenterOpen: false
    }),

  setCommandCenterTab: (tab) =>
    set((state) => {
      if (tab === 'bots') {
        return { commandCenterTab: tab }
      }
      const validCurrent =
        state.commandCenterProjectId &&
        state.projects.some((p) => p.id === state.commandCenterProjectId)
          ? state.commandCenterProjectId
          : null
      const validActive =
        state.activeProjectId && state.projects.some((p) => p.id === state.activeProjectId)
          ? state.activeProjectId
          : null
      return {
        commandCenterTab: tab,
        commandCenterProjectId: validCurrent ?? validActive ?? state.projects[0]?.id ?? null
      }
    }),

  setCommandCenterProjectId: (projectId) =>
    set({
      commandCenterProjectId: projectId
    }),

  refreshPendingEscalations: async () => {
    try {
      const count = await window.workbenchApi.countPendingBotEscalations()
      set({ pendingEscalationCount: count })
      return count
    } catch {
      return get().pendingEscalationCount
    }
  },

  setActiveModule: (moduleId) => {
    // Center stage is ALWAYS pure Main Chat; route legacy board/tracker calls to the Right Side Pane.
    if (moduleId === 'board' || moduleId === 'tracker') {
      get().openProjectPlugin(moduleId)
    }
  },
  setActiveModuleId: (moduleId) => {
    get().setActiveModule(moduleId)
  },

  openProjectWorkspace: (projectId, pluginId) => {
    get().openProjectPlugin(pluginId === 'tracker' ? 'tracker' : 'board', projectId)
  },

  openCopilot: (ctx) => {
    // Main Chat is always beside the Right Side Pane — bind context & seed Main Chat composer directly.
    if (ctx !== undefined) {
      set({ copilotContext: ctx })
    }
    if (ctx?.seedPrompt) {
      get().seedComposerDraft(ctx.seedPrompt)
    }
  },

  setCopilotContext: (ctx) => set({ copilotContext: ctx }),

  expandCopilotToMainChat: () => {
    set({ rightDrawerOpen: false })
  },

  setComposerDraftText: (draftKey, text) => {
    const state = get()
    if (
      text &&
      !state.composerDraftsByKey[draftKey]?.text &&
      draftKey === getComposerDraftKey(state.activeThreadId, state.activeProjectId)
    ) {
      const thread = state.threads.find((t) => t.id === state.activeThreadId)
      const pref = state.activeProjectId
        ? state.preferencesByProject[state.activeProjectId]
        : undefined
      const provider = thread?.provider ?? pref?.provider ?? state.settings.defaultProvider
      if (
        (!thread || (thread.threadKind === 'chat' && !state.runningThreads[thread.id])) &&
        (provider === 'antigravity' || provider === 'codex')
      ) {
        // Warm the local transport only. No draft text or attachment leaves the renderer.
        void window.workbenchApi.warmupChat?.(provider, state.activeProjectId).catch(() => {})
      }
    }
    set((s) => {
      const prev = s.composerDraftsByKey[draftKey]
      if ((prev?.text ?? '') === text) return s
      const nextDrafts = normalizeDraftsMap(s.composerDraftsByKey, draftKey, {
        text,
        attachments: prev?.attachments ?? []
      })
      schedulePersistComposerDrafts(nextDrafts)
      return { composerDraftsByKey: nextDrafts }
    })
  },

  setComposerDraftAttachments: (draftKey, attachments) => {
    set((s) => {
      const prev = s.composerDraftsByKey[draftKey]
      const nextDrafts = normalizeDraftsMap(s.composerDraftsByKey, draftKey, {
        text: prev?.text ?? '',
        attachments
      })
      schedulePersistComposerDrafts(nextDrafts)
      return { composerDraftsByKey: nextDrafts }
    })
  },

  clearComposerDraft: (draftKey) => {
    set((s) => {
      const nextDrafts = normalizeDraftsMap(s.composerDraftsByKey, draftKey, null)
      if (nextDrafts === s.composerDraftsByKey) return s
      schedulePersistComposerDrafts(nextDrafts)
      return { composerDraftsByKey: nextDrafts }
    })
  },

  seedComposerDraft: (text) => {
    const state = get()
    const draftKey = getComposerDraftKey(state.activeThreadId, state.activeProjectId)
    const prev = state.composerDraftsByKey[draftKey]
    const nextDrafts = normalizeDraftsMap(state.composerDraftsByKey, draftKey, {
      text,
      attachments: prev?.attachments ?? []
    })
    schedulePersistComposerDrafts(nextDrafts)
    set({
      composerDraftsByKey: nextDrafts,
      composerDraftSeed: { text, nonce: nextDraftNonce() }
    })
  },

  appendComposerAnnotatedImage: (attachment, noteText) => {
    const state = get()
    const draftKey = getComposerDraftKey(state.activeThreadId, state.activeProjectId)
    const prev = state.composerDraftsByKey[draftKey]
    const prevText = prev?.text ?? ''
    const trimmedNote = noteText?.trim() ?? ''
    const nextText = trimmedNote
      ? prevText.trim()
        ? `${prevText.trimEnd()}\n\n${trimmedNote}`
        : trimmedNote
      : prevText
    const nextAttachments = attachment
      ? [...(prev?.attachments ?? []), attachment]
      : (prev?.attachments ?? [])
    const nextDrafts = normalizeDraftsMap(state.composerDraftsByKey, draftKey, {
      text: nextText,
      attachments: nextAttachments
    })
    schedulePersistComposerDrafts(nextDrafts)
    set({
      composerDraftsByKey: nextDrafts,
      ...(trimmedNote
        ? { composerDraftSeed: { text: nextText, nonce: nextDraftNonce() } }
        : {})
    })
  },

  clearPromptSuggestion: (threadId) => {
    set((s) => {
      if (!(threadId in s.promptSuggestionByThread)) return s
      const next = { ...s.promptSuggestionByThread }
      delete next[threadId]
      return { promptSuggestionByThread: next }
    })
  },

  handleEngineEvent: (event) => {
    const state = get()

    switch (event.type) {
      case 'queue.updated': {
        set((s) => ({ queueByThread: { ...s.queueByThread, [event.threadId]: event.messages } }))
        return
      }
      case 'thread.updated': {
        set((s) => {
          const exists = s.threads.some((t) => t.id === event.thread.id)
          const updatedList = sortThreads(
            exists
              ? s.threads.map((t) => (t.id === event.thread.id ? event.thread : t))
              : [event.thread, ...s.threads]
          )
          return {
            threads: updatedList,
            ...(s.activeThreadId === event.thread.id
              ? {
                  activeProjectId: event.thread.projectId,
                  ...withExpandedProject(s.expandedProjects, event.thread.projectId),
                  ...(event.thread.projectId === null ? generalChatReset(s) : {})
                }
              : {})
          }
        })
        return
      }

      case 'preference.updated': {
        set((s) => ({
          preferencesByProject: {
            ...s.preferencesByProject,
            [event.preference.projectId]: event.preference
          }
        }))
        return
      }

      case 'turn.started': {
        set((s) => {
          const nextActiveTurns =
            s.activeThreadId === event.threadId
              ? [
                  ...s.activeTurns,
                  { ...event.userTurn, itemIds: [] },
                  { ...event.assistantTurn, itemIds: [] }
                ]
              : s.activeTurns
          const nextTurnCount =
            s.activeThreadId === event.threadId
              ? nextActiveTurns.length
              : Math.max((s.turnCountByThread[event.threadId] ?? 0) + 2, 2)
          const nextActivity = mergeThreadLiveActivity(s.threadLiveActivity[event.threadId], {
            pose: 'thinking'
          })
          const nextUnread = s.unreadThreads[event.threadId]
            ? Object.fromEntries(
                Object.entries(s.unreadThreads).filter(([id]) => id !== event.threadId)
              )
            : s.unreadThreads
          const nextSuggestions = s.promptSuggestionByThread[event.threadId]
            ? Object.fromEntries(
                Object.entries(s.promptSuggestionByThread).filter(([id]) => id !== event.threadId)
              )
            : s.promptSuggestionByThread
          return {
            runningThreads: { ...s.runningThreads, [event.threadId]: true },
            turnPhaseByThread: { ...s.turnPhaseByThread, [event.threadId]: 'connecting' },
            unreadThreads: nextUnread,
            promptSuggestionByThread: nextSuggestions,
            ...(nextActivity
              ? {
                  threadLiveActivity: {
                    ...s.threadLiveActivity,
                    [event.threadId]: nextActivity
                  }
                }
              : {}),
            turnCountByThread: {
              ...s.turnCountByThread,
              [event.threadId]: nextTurnCount
            },
            ...(s.activeThreadId === event.threadId ? { activeTurns: nextActiveTurns } : {})
          }
        })
        return
      }

      case 'turn.phase': {
        set((s) => ({
          turnPhaseByThread: {
            ...s.turnPhaseByThread,
            [event.threadId]: event.phase
          }
        }))
        return
      }

      case 'item.deleted': {
        turnItemStore.delete(event.itemId)
        if (state.activeThreadId === event.threadId) {
          set((s) => ({
            activeTurns: s.activeTurns.map((t) =>
              t.id === event.turnId
                ? { ...t, itemIds: t.itemIds.filter((id) => id !== event.itemId) }
                : t
            )
          }))
        }
        return
      }

      case 'item.updated': {
        // High-frequency path: write directly into KeyedEntityStore first
        turnItemStore.set(event.item.id, event.item)

        const derived = deriveActivityFromTurnItem(event.item)
        const mergedActivity = derived
          ? mergeThreadLiveActivity(state.threadLiveActivity[event.threadId], derived)
          : null

        const activeTurn =
          state.activeThreadId === event.threadId
            ? state.activeTurns.find((t) => t.id === event.turnId)
            : undefined
        const isNewActiveItem = Boolean(activeTurn && !activeTurn.itemIds.includes(event.item.id))

        if (isNewActiveItem || mergedActivity) {
          set((s) => {
            const latestMerged = derived
              ? mergeThreadLiveActivity(s.threadLiveActivity[event.threadId], derived)
              : null
            return {
              ...(isNewActiveItem
                ? {
                    activeTurns: s.activeTurns.map((t) =>
                      t.id === event.turnId && !t.itemIds.includes(event.item.id)
                        ? { ...t, itemIds: insertTurnItemId(t.itemIds, event.item) }
                        : t
                    )
                  }
                : {}),
              ...(latestMerged
                ? {
                    threadLiveActivity: {
                      ...s.threadLiveActivity,
                      [event.threadId]: latestMerged
                    }
                  }
                : {})
            }
          })
        }
        return
      }

      case 'approval.requested': {
        turnItemStore.set(event.item.id, event.item)
        set((s) => {
          const count = (s.pendingApprovalThreads[event.threadId] ?? 0) + 1
          const nextTurns =
            s.activeThreadId === event.threadId
              ? s.activeTurns.map((t) =>
                  t.id === event.turnId && !t.itemIds.includes(event.item.id)
                    ? { ...t, itemIds: [...t.itemIds, event.item.id] }
                    : t
                )
              : s.activeTurns
          const nextActivity = mergeThreadLiveActivity(s.threadLiveActivity[event.threadId], {
            pose: 'waiting',
            detail: '等待操作授权'
          })
          return {
            pendingApprovalThreads: { ...s.pendingApprovalThreads, [event.threadId]: count },
            ...(nextActivity
              ? {
                  threadLiveActivity: {
                    ...s.threadLiveActivity,
                    [event.threadId]: nextActivity
                  }
                }
              : {}),
            activeTurns: nextTurns
          }
        })
        if (
          isWindowCurrentlyFocused() &&
          !isThreadVisibleInChat(get(), event.threadId) &&
          !isActiveTeamManagedThread(event.threadId, get().threads)
        ) {
          const threadTitle =
            get().threads.find((t) => t.id === event.threadId)?.title?.trim() || '对话'
          showToast(`「${threadTitle}」需要你的审批`, 'warning', {
            durationMs: 5000,
            action: {
              label: '前往处理',
              onClick: () => void get().selectThread(event.threadId)
            }
          })
        }
        return
      }

      case 'approval.resolved': {
        turnItemStore.set(event.item.id, event.item)
        set((s) => {
          const nextCount = Math.max(0, (s.pendingApprovalThreads[event.threadId] ?? 1) - 1)
          const nextMap = { ...s.pendingApprovalThreads }
          if (nextCount === 0) {
            delete nextMap[event.threadId]
          } else {
            nextMap[event.threadId] = nextCount
          }
          return { pendingApprovalThreads: nextMap }
        })
        return
      }

      case 'question.requested': {
        turnItemStore.set(event.item.id, event.item)
        set((s) => {
          const count = (s.pendingQuestionThreads[event.threadId] ?? 0) + 1
          const nextTurns =
            s.activeThreadId === event.threadId
              ? s.activeTurns.map((t) =>
                  t.id === event.turnId && !t.itemIds.includes(event.item.id)
                    ? { ...t, itemIds: [...t.itemIds, event.item.id] }
                    : t
                )
              : s.activeTurns
          const nextActivity = mergeThreadLiveActivity(s.threadLiveActivity[event.threadId], {
            pose: 'waiting',
            detail: '等待补充信息'
          })
          return {
            pendingQuestionThreads: { ...s.pendingQuestionThreads, [event.threadId]: count },
            ...(nextActivity
              ? {
                  threadLiveActivity: {
                    ...s.threadLiveActivity,
                    [event.threadId]: nextActivity
                  }
                }
              : {}),
            activeTurns: nextTurns
          }
        })
        if (
          isWindowCurrentlyFocused() &&
          !isThreadVisibleInChat(get(), event.threadId) &&
          !isActiveTeamManagedThread(event.threadId, get().threads)
        ) {
          const threadTitle =
            get().threads.find((t) => t.id === event.threadId)?.title?.trim() || '对话'
          showToast(`「${threadTitle}」等待你的回答`, 'warning', {
            durationMs: 5000,
            action: {
              label: '前往回答',
              onClick: () => void get().selectThread(event.threadId)
            }
          })
        }
        return
      }

      case 'question.resolved': {
        turnItemStore.set(event.item.id, event.item)
        set((s) => {
          const nextCount = Math.max(0, (s.pendingQuestionThreads[event.threadId] ?? 1) - 1)
          const nextMap = { ...s.pendingQuestionThreads }
          if (nextCount === 0) {
            delete nextMap[event.threadId]
          } else {
            nextMap[event.threadId] = nextCount
          }
          return { pendingQuestionThreads: nextMap }
        })
        return
      }

      case 'turn.usage': {
        if (state.activeThreadId === event.threadId) {
          set((s) => ({
            activeTurns: s.activeTurns.map((t) =>
              t.id === event.turnId ? { ...t, usage: event.usage } : t
            )
          }))
        }
        return
      }

      case 'thread.background_tasks': {
        set((s) => {
          const next = { ...s.backgroundTasksByThread }
          if (event.tasks.length > 0) {
            next[event.threadId] = event.tasks
          } else {
            delete next[event.threadId]
          }
          return { backgroundTasksByThread: next }
        })
        return
      }

      case 'thread.prompt_suggestion': {
        const trimmed = event.suggestion?.trim() || null
        set((s) => {
          if (!trimmed) {
            if (!(event.threadId in s.promptSuggestionByThread)) return s
            const next = { ...s.promptSuggestionByThread }
            delete next[event.threadId]
            return { promptSuggestionByThread: next }
          }
          return {
            promptSuggestionByThread: {
              ...s.promptSuggestionByThread,
              [event.threadId]: trimmed
            }
          }
        })
        return
      }

      case 'thread.context_cleared': {
        set((s) => {
          const isCurrent = s.activeThreadId === event.threadId
          const alreadyPresent =
            isCurrent && s.activeTurns.some((t) => t.id === event.dividerTurn.id)
          const nextActiveTurns =
            isCurrent && !alreadyPresent
              ? [...s.activeTurns, { ...event.dividerTurn, itemIds: [] }]
              : s.activeTurns
          const nextCount = isCurrent
            ? nextActiveTurns.length
            : (s.turnCountByThread[event.threadId] ?? 0) + 1
          const nextSuggestions = s.promptSuggestionByThread[event.threadId]
            ? Object.fromEntries(
                Object.entries(s.promptSuggestionByThread).filter(([id]) => id !== event.threadId)
              )
            : s.promptSuggestionByThread
          return {
            promptSuggestionByThread: nextSuggestions,
            turnCountByThread: {
              ...s.turnCountByThread,
              [event.threadId]: nextCount
            },
            ...(isCurrent ? { activeTurns: nextActiveTurns } : {})
          }
        })
        return
      }

      case 'turn.completed': {
        const isTeamThread = isActiveTeamManagedThread(event.threadId, get().threads)
        const focused = isWindowCurrentlyFocused()
        const visibleNow = isThreadVisibleInChat(get(), event.threadId)
        const shouldMarkUnread =
          event.status === 'completed' && !isTeamThread && (!focused || !visibleNow)

        set((s) => {
          const nextRunning = { ...s.runningThreads }
          delete nextRunning[event.threadId]
          const nextPhases = { ...s.turnPhaseByThread }
          delete nextPhases[event.threadId]
          const settled = settleThreadLiveActivity(s.threadLiveActivity[event.threadId], 'resting')
          const nextPendingApprovals = { ...s.pendingApprovalThreads }
          delete nextPendingApprovals[event.threadId]
          const nextPendingQuestions = { ...s.pendingQuestionThreads }
          delete nextPendingQuestions[event.threadId]
          const nextUnread = shouldMarkUnread
            ? {
                ...s.unreadThreads,
                [event.threadId]: { kind: 'completed' as const, at: Date.now() }
              }
            : s.unreadThreads
          return {
            runningThreads: nextRunning,
            turnPhaseByThread: nextPhases,
            ...(settled
              ? {
                  threadLiveActivity: {
                    ...s.threadLiveActivity,
                    [event.threadId]: settled
                  }
                }
              : {}),
            pendingApprovalThreads: nextPendingApprovals,
            pendingQuestionThreads: nextPendingQuestions,
            unreadThreads: nextUnread,
            ...(s.activeThreadId === event.threadId
              ? {
                  activeTurns: s.activeTurns.map((t) =>
                    t.id === event.turnId
                      ? {
                          ...t,
                          status: event.status,
                          durationMs: event.durationMs,
                          usage: event.usage,
                          completedAt: Date.now()
                        }
                      : t
                  )
                }
              : {})
          }
        })
        if (shouldMarkUnread && focused) {
          const threadTitle =
            get().threads.find((t) => t.id === event.threadId)?.title?.trim() || '对话'
          showToast(`「${threadTitle}」已处理完成`, 'success', {
            durationMs: 3000,
            action: {
              label: '查看',
              onClick: () => void get().selectThread(event.threadId)
            }
          })
        }
        // Refresh git status softly after assistant completes a turn (in case files changed)
        const thread = get().threads.find((t) => t.id === event.threadId)
        if (thread?.projectId) {
          void get().refreshGitStatus(thread.projectId)
        }
        return
      }

      case 'turn.failed': {
        const isTeamThread = isActiveTeamManagedThread(event.threadId, get().threads)
        const focused = isWindowCurrentlyFocused()
        const visibleNow = isThreadVisibleInChat(get(), event.threadId)
        const shouldMarkUnread = !isTeamThread && (!focused || !visibleNow)

        set((s) => {
          const nextRunning = { ...s.runningThreads }
          delete nextRunning[event.threadId]
          const nextPhases = { ...s.turnPhaseByThread }
          delete nextPhases[event.threadId]
          const settled = settleThreadLiveActivity(s.threadLiveActivity[event.threadId], 'blocked')
          const nextPendingApprovals = { ...s.pendingApprovalThreads }
          delete nextPendingApprovals[event.threadId]
          const nextPendingQuestions = { ...s.pendingQuestionThreads }
          delete nextPendingQuestions[event.threadId]
          const nextUnread = shouldMarkUnread
            ? {
                ...s.unreadThreads,
                [event.threadId]: { kind: 'failed' as const, at: Date.now() }
              }
            : s.unreadThreads
          return {
            runningThreads: nextRunning,
            turnPhaseByThread: nextPhases,
            ...(settled
              ? {
                  threadLiveActivity: {
                    ...s.threadLiveActivity,
                    [event.threadId]: settled
                  }
                }
              : {}),
            pendingApprovalThreads: nextPendingApprovals,
            pendingQuestionThreads: nextPendingQuestions,
            unreadThreads: nextUnread,
            ...(s.activeThreadId === event.threadId
              ? {
                  activeTurns: s.activeTurns.map((t) =>
                    t.id === event.turnId ? { ...t, status: 'error' } : t
                  )
                }
              : {})
          }
        })
        if (shouldMarkUnread && focused) {
          const threadTitle =
            get().threads.find((t) => t.id === event.threadId)?.title?.trim() || '对话'
          showToast(`「${threadTitle}」执行失败`, 'error', {
            durationMs: 5000,
            action: {
              label: '查看',
              onClick: () => void get().selectThread(event.threadId)
            }
          })
        }
      }
    }
  }
}))
