import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  CORE_PROVIDER_IDS,
  type AppSettings,
  ApprovalMeta,
  BotEscalationFilter,
  BotEscalationRecord,
  BotFilter,
  BotMessageFilter,
  BotMessageRecord,
  BotRecord,
  ClearThreadContextResult,
  ChangeQueuedMessageInput,
  QueuedMessage,
  SubmitMessageInput,
  CreateBotEscalationInput,
  CreateBotInput,
  CreateBotMessageInput,
  CreateEntityLinkInput,
  CreateMilestoneInput,
  CreatePlanInput,
  CreatePrototypeInput,
  CreatePrototypeRevisionInput,
  CreateSpecPackageInput,
  CreateWorkItemInput,
  CreateWorkItemStepInput,
  EffortLevel,
  EngineStreamEvent,
  EntityLinkFilter,
  EntityLinkRecord,
  InitialWorkItemStepInput,
  ModelOption,
  PermissionMode,
  PlanItemPayload,
  PlanRecord,
  ProjectMilestoneRecord,
  ProjectPortfolioSummary,
  ProjectPreference,
  ProjectRecord,
  ProjectRoleRecord,
  PrototypeRecord,
  PrototypeRevisionRecord,
  ProviderId,
  ProviderProbeInfo,
  QuestionAnswer,
  QuestionRequestMeta,
  ReorderWorkItemEntry,
  ResolveApprovalInput,
  ResolveQuestionInput,
  SendTurnInput,
  SlashCommandItem,
  SpecPackageFilter,
  SpecPackageRecord,
  StopBackgroundTaskInput,
  SubagentMeta,
  ThreadKind,
  ThreadRecord,
  ThreadTranscript,
  ToolCallMeta,
  TurnExecutionMode,
  TurnItemRecord,
  TurnItemStatus,
  TurnUsage,
  UpdateBotEscalationPatch,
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
  WorkItemRecord,
  WorkItemStepRecord
} from './types.js'
import { WorkbenchDb } from './storage/workbench-db.js'
import { ProviderRegistry } from './adapters/provider-registry.js'
import { ChatDeliveryQueue, type ChatRun } from './chat-delivery.js'
import { summarizeQuestionAnswers } from './adapters/acp/acp-form-elicitation.js'
import { createDeltaCoalescer } from './coalescer/delta-coalescer.js'
import { buildCrossAgentHandoffPrompt, sliceActiveContextTurns } from './handoff.js'
import { TurnTimingTracker } from './turn-timing.js'
import {
  isSubagentSettled,
  mergeSubagentPatch,
  settleSubagentAtRunEnd,
  settleSubagentOnSpawnResult,
  subagentItemStatus
} from './subagent-state.js'

export interface AgentChatEngineOptions {
  dbPath: string
}

interface PendingApprovalEntry {
  threadId: string
  turnId: string
  itemId: string
  approval: ApprovalMeta
  reply: (optionId: string) => void
}

interface PendingQuestionEntry {
  threadId: string
  turnId: string
  itemId: string
  question: QuestionRequestMeta
  reply: (answers: QuestionAnswer[] | null) => void
}

interface ActiveRunState extends ChatRun {
  done?: Promise<void>
  liveItem?: TurnItemRecord
  threadId: string
  startedAt: number
}

function deriveInitialThreadTitle(text: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim()
  if (cleaned.length === 0) return '新对话'
  return cleaned.length > 36 ? `${cleaned.slice(0, 36)}…` : cleaned
}

export class AgentChatEngine {
  private readonly queue: ChatDeliveryQueue
  private readonly db: WorkbenchDb
  private readonly registry: ProviderRegistry
  private readonly listeners = new Set<(event: EngineStreamEvent) => void>()
  private readonly activeRuns = new Map<string, ActiveRunState>()
  private readonly pendingApprovals = new Map<string, PendingApprovalEntry>()
  private readonly pendingQuestions = new Map<string, PendingQuestionEntry>()

  constructor(options: AgentChatEngineOptions) {
    this.db = new WorkbenchDb(options.dbPath)
    this.registry = new ProviderRegistry()
    for (const providerId of CORE_PROVIDER_IDS) {
      this.registry.get(providerId).setReactiveUpdateHandler?.((threadId, update) => {
        this.recordReactiveBackgroundReport(threadId, update)
      })
      this.registry.get(providerId).setPromptSuggestionHandler?.((threadId, suggestion) => {
        if (!this.activeRuns.has(threadId)) {
          this.emit({ type: 'thread.prompt_suggestion', threadId, suggestion })
        }
      })
    }
    this.queue = new ChatDeliveryQueue(this.db, {
      emit: (event) => this.emit(event),
      running: (id) => this.activeRuns.get(id),
      blocked: (id) =>
        [...this.pendingQuestions.values(), ...this.pendingApprovals.values()].some(
          (p) => p.threadId === id
        ),
      interrupt: (id) => this.cancelRun(id),
      start: (message) => this.startTurn(message, message.id),
      steer: async (message, run) => {
        const adapter = this.registry.get(run.provider)
        if (!adapter.steerTurn) return 'unavailable'
        return adapter.steerTurn({
          threadId: message.threadId,
          text: message.text,
          attachments: message.attachments ?? [],
          clientMessageId: message.id
        })
      }
    })
  }

  onEvent(listener: (event: EngineStreamEvent) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getDb(): WorkbenchDb {
    return this.db
  }

  private emit(event: EngineStreamEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {
        // Never allow one subscriber error to break streaming
      }
    }
  }

  // ---- Projects & Preferences ----

  listProjects(): ProjectRecord[] {
    return this.db.listProjects()
  }

  getProject(projectId: string): ProjectRecord | null {
    return this.db.getProject(projectId)
  }

  updateProjectSettings(projectId: string, settingsJson: string): ProjectRecord | null {
    return this.db.updateProjectSettings(projectId, settingsJson)
  }

  addProject(rootPath: string, customName?: string): ProjectRecord {
    const trimmed = rootPath.trim()
    const isGitRepo = existsSync(join(trimmed, '.git'))
    const name = customName?.trim() || basename(trimmed) || trimmed
    return this.db.upsertProject({ name, rootPath: trimmed, isGitRepo })
  }

  async removeProject(projectId: string): Promise<void> {
    const threads = this.db.listThreads(projectId)
    for (const thread of threads) {
      await this.stopTurn(thread.id)
      await this.registry.disposeThread(thread.id)
      await this.activeRuns.get(thread.id)?.done
    }
    this.db.removeProject(projectId)
  }

  listProjectPreferences(): ProjectPreference[] {
    return this.db.listProjectPreferences()
  }

  getEffectiveProjectPreference(projectId: string | null): {
    provider: ProviderId
    modelId: string | null
    effort: EffortLevel | null
    permissionMode: PermissionMode
  } {
    const settings = this.db.getAppSettings()
    const fallbackPerm: PermissionMode = settings.defaultPermissionMode ?? 'auto'
    if (projectId !== null) {
      const saved = this.db.getProjectPreference(projectId)
      if (saved) {
        return {
          provider: saved.provider,
          modelId: saved.modelId,
          effort: saved.effort,
          permissionMode: saved.permissionMode ?? fallbackPerm
        }
      }
    }
    return {
      provider: settings.defaultProvider,
      modelId: settings.defaultModelId,
      effort: settings.defaultEffort,
      permissionMode: fallbackPerm
    }
  }

  setProjectPreference(input: {
    projectId: string
    provider: ProviderId
    modelId: string | null
    effort: EffortLevel | null
    permissionMode?: PermissionMode
  }): ProjectPreference {
    const saved = this.db.setProjectPreference(input)
    this.emit({ type: 'preference.updated', preference: saved })
    return saved
  }

  // ---- Threads ----

  listThreads(projectId?: string | null): ThreadRecord[] {
    return this.db.listThreads(projectId)
  }

  getThread(threadId: string): ThreadRecord | null {
    return this.db.getThread(threadId)
  }

  listThreadsByWorkItem(workItemId: string): ThreadRecord[] {
    return this.db.listThreadsByWorkItem(workItemId)
  }

  createThread(
    input: {
      projectId?: string | null
      title?: string
      provider?: ProviderId
      modelId?: string | null
      effort?: EffortLevel | null
      permissionMode?: PermissionMode
      workItemId?: string | null
      threadKind?: ThreadKind
    } = {}
  ): ThreadRecord {
    const projectId = input.projectId ?? null
    if (projectId !== null && !this.db.getProject(projectId)) {
      throw new Error(`Project not found: ${projectId}`)
    }
    const workItemId = input.workItemId ?? null
    if (workItemId !== null && !this.db.getWorkItem(workItemId)) {
      throw new Error(`WorkItem not found: ${workItemId}`)
    }
    const pref = this.getEffectiveProjectPreference(projectId)
    const provider = input.provider ?? pref.provider
    const modelId = input.modelId !== undefined ? input.modelId : pref.modelId
    const effort = input.effort !== undefined ? input.effort : pref.effort
    const permissionMode = input.permissionMode ?? pref.permissionMode

    const thread = this.db.createThread({
      projectId,
      title: input.title,
      provider,
      modelId,
      effort,
      permissionMode,
      workItemId,
      threadKind: input.threadKind ?? 'chat'
    })
    this.emit({ type: 'thread.updated', thread })
    return thread
  }

  linkThreadToWorkItem(
    threadId: string,
    workItemId: string | null,
    threadKind?: ThreadKind
  ): ThreadRecord | null {
    if (workItemId !== null && !this.db.getWorkItem(workItemId)) {
      throw new Error(`WorkItem not found: ${workItemId}`)
    }
    const updated = this.db.updateThread(threadId, {
      workItemId,
      ...(threadKind !== undefined ? { threadKind } : {})
    })
    if (updated) {
      this.emit({ type: 'thread.updated', thread: updated })
    }
    return updated
  }

  moveThreadToProject(threadId: string, projectId: string | null): ThreadRecord | null {
    const existing = this.db.getThread(threadId)
    if (!existing) return null

    if (projectId !== null && !this.db.getProject(projectId)) {
      throw new Error(`Project not found: ${projectId}`)
    }

    if (existing.projectId === projectId) {
      return existing
    }
    if (this.activeRuns.has(threadId)) throw new Error('请先停止生成再移动对话')
    this.queue.pause(threadId, '工作目录已变更，请确认后继续')

    const hasTurns = this.db.countThreadTurns(threadId) > 0
    const adoptedPref =
      !hasTurns && projectId !== null ? this.getEffectiveProjectPreference(projectId) : null

    // Moving a thread changes its effective cwd, so clear nativeSessionId safely.
    void this.registry.disposeThread(threadId)
    const updated = this.db.updateThread(threadId, {
      projectId,
      nativeSessionId: null,
      ...(adoptedPref
        ? {
            provider: adoptedPref.provider,
            modelId: adoptedPref.modelId,
            effort: adoptedPref.effort,
            permissionMode: adoptedPref.permissionMode
          }
        : {})
    })

    if (updated) {
      this.emit({ type: 'thread.updated', thread: updated })
    }
    return updated
  }

  updateThreadSelection(
    threadId: string,
    selection: {
      provider: ProviderId
      modelId: string | null
      effort: EffortLevel | null
      permissionMode?: PermissionMode
    },
    options?: { persistPreference?: boolean }
  ): ThreadRecord | null {
    const existing = this.db.getThread(threadId)
    if (!existing) return null

    // Changing provider resets nativeSessionId because sessions are provider-scoped
    const providerChanged = existing.provider !== selection.provider
    if (providerChanged && this.activeRuns.has(threadId))
      throw new Error('请先停止生成再切换 Agent')
    if (providerChanged) {
      void this.registry.disposeThread(threadId)
    }
    const updated = this.db.updateThread(threadId, {
      provider: selection.provider,
      modelId: selection.modelId,
      effort: selection.effort,
      ...(selection.permissionMode !== undefined ? { permissionMode: selection.permissionMode } : {}),
      ...(providerChanged ? { nativeSessionId: null } : {})
    })

    if (updated) {
      const shouldPersist = options?.persistPreference ?? updated.threadKind === 'chat'
      if (shouldPersist) {
        // Never promote full_access to project/global default when switching in a thread
        const persistPerm =
          selection.permissionMode !== undefined && selection.permissionMode !== 'full_access'
            ? selection.permissionMode
            : undefined
        if (updated.projectId !== null) {
          this.setProjectPreference({
            projectId: updated.projectId,
            provider: selection.provider,
            modelId: selection.modelId,
            effort: selection.effort,
            ...(persistPerm !== undefined ? { permissionMode: persistPerm } : {})
          })
        } else {
          this.db.updateAppSettings({
            defaultProvider: selection.provider,
            defaultModelId: selection.modelId,
            defaultEffort: selection.effort,
            ...(persistPerm !== undefined ? { defaultPermissionMode: persistPerm } : {})
          })
        }
      }
      this.emit({ type: 'thread.updated', thread: updated })
    }
    return updated
  }

  renameThread(threadId: string, title: string): ThreadRecord | null {
    const trimmed = title.trim()
    if (!trimmed) return null
    const updated = this.db.updateThread(threadId, {
      title: trimmed,
      titleSource: 'user'
    })
    if (updated) {
      this.emit({ type: 'thread.updated', thread: updated })
    }
    return updated
  }

  pinThread(threadId: string, pinned: boolean): ThreadRecord | null {
    const updated = this.db.updateThread(threadId, { pinned })
    if (updated) {
      this.emit({ type: 'thread.updated', thread: updated })
    }
    return updated
  }

  async deleteThread(threadId: string): Promise<void> {
    await this.stopTurn(threadId)
    await this.registry.disposeThread(threadId)
    await this.activeRuns.get(threadId)?.done
    this.db.deleteThread(threadId)
    this.emit({ type: 'queue.updated', threadId, messages: [] })
  }

  async clearThreadContext(threadId: string): Promise<ClearThreadContextResult> {
    const thread = this.db.getThread(threadId)
    if (!thread) {
      throw new Error(`Thread not found: ${threadId}`)
    }
    if (this.activeRuns.has(threadId)) {
      return { cleared: false, dividerTurn: null, reason: 'running' }
    }

    const transcript = this.db.getThreadTranscript(threadId)
    const turns = transcript?.turns ?? []
    const activeSlice = sliceActiveContextTurns(turns)
    const hasConversationTurns = activeSlice.some(
      (t) => t.role === 'user' || t.role === 'assistant'
    )
    if (!hasConversationTurns && thread.nativeSessionId === null) {
      return { cleared: false, dividerTurn: null, reason: 'empty' }
    }

    let previousUsage: TurnUsage | null = null
    for (let i = activeSlice.length - 1; i >= 0; i--) {
      const turn = activeSlice[i]!
      if (turn.role === 'assistant' && turn.usage) {
        previousUsage = turn.usage
        break
      }
    }

    await this.registry.disposeThread(threadId)
    this.queue.pause(threadId, '上下文已清空，请确认后继续')
    const updatedThread = this.db.updateThread(threadId, { nativeSessionId: null }) ?? thread
    const dividerTurn = this.db.createTurn({
      threadId,
      role: 'system',
      provider: updatedThread.provider,
      modelId: updatedThread.modelId,
      effort: updatedThread.effort,
      status: 'completed',
      userText: 'context_cleared',
      usage: previousUsage
    })

    this.emit({ type: 'thread.updated', thread: updatedThread })
    this.emit({ type: 'thread.prompt_suggestion', threadId, suggestion: null })
    this.emit({ type: 'thread.context_cleared', threadId, dividerTurn })
    return { cleared: true, dividerTurn }
  }

  getThreadTranscript(threadId: string): ThreadTranscript | null {
    const transcript = this.db.getThreadTranscript(threadId)
    // Only the open text/thinking block lives outside SQLite. Switching back to
    // a streaming conversation must show it even if the next token takes minutes.
    const item = this.activeRuns.get(threadId)?.liveItem
    if (transcript && item) {
      const turn = transcript.turns.findLast((turn) => turn.id === item.turnId)
      if (turn) {
        turn.items.push(item)
        // Background tool calls can be persisted while the text block is open.
        if ((turn.items.at(-2)?.seq ?? 0) > item.seq) turn.items.sort((a, b) => a.seq - b.seq)
      }
    }
    return transcript
  }

  // ---- Plans ----

  listPlans(projectId: string): PlanRecord[] {
    return this.db.listPlans(projectId)
  }

  getPlan(planId: string): PlanRecord | null {
    return this.db.getPlan(planId)
  }

  getPlanBySourcePath(projectId: string, sourcePath: string): PlanRecord | null {
    return this.db.getPlanBySourcePath(projectId, sourcePath)
  }

  createPlan(input: CreatePlanInput): PlanRecord {
    return this.db.createPlan(input)
  }

  updatePlan(planId: string, patch: UpdatePlanPatch): PlanRecord | null {
    return this.db.updatePlan(planId, patch)
  }

  deletePlan(planId: string): void {
    this.db.deletePlan(planId)
  }

  // ---- Work Items ----

  listWorkItems(projectId: string, filter?: WorkItemFilter): WorkItemRecord[] {
    return this.db.listWorkItems(projectId, filter)
  }

  getWorkItem(workItemId: string): WorkItemRecord | null {
    return this.db.getWorkItem(workItemId)
  }

  getWorkItemByCode(projectId: string, code: string): WorkItemRecord | null {
    return this.db.getWorkItemByCode(projectId, code)
  }

  createWorkItem(input: CreateWorkItemInput): WorkItemRecord {
    return this.db.createWorkItem(input)
  }

  updateWorkItem(workItemId: string, patch: UpdateWorkItemPatch): WorkItemRecord | null {
    return this.db.updateWorkItem(workItemId, patch)
  }

  deleteWorkItem(workItemId: string): void {
    this.db.deleteWorkItem(workItemId)
  }

  reorderWorkItems(projectId: string, updates: ReorderWorkItemEntry[]): WorkItemRecord[] {
    return this.db.reorderWorkItems(projectId, updates)
  }

  // ---- Work Item Steps ----

  listWorkItemSteps(workItemId: string): WorkItemStepRecord[] {
    return this.db.listWorkItemSteps(workItemId)
  }

  createWorkItemStep(input: CreateWorkItemStepInput): WorkItemStepRecord {
    return this.db.createWorkItemStep(input)
  }

  updateWorkItemStep(stepId: string, patch: UpdateWorkItemStepPatch): WorkItemStepRecord | null {
    return this.db.updateWorkItemStep(stepId, patch)
  }

  deleteWorkItemStep(stepId: string): void {
    this.db.deleteWorkItemStep(stepId)
  }

  replaceWorkItemSteps(
    workItemId: string,
    steps: InitialWorkItemStepInput[]
  ): WorkItemStepRecord[] {
    return this.db.replaceWorkItemSteps(workItemId, steps)
  }

  // ---- Entity Links ----

  listEntityLinks(projectId: string, filter?: EntityLinkFilter): EntityLinkRecord[] {
    return this.db.listEntityLinks(projectId, filter)
  }

  createEntityLink(input: CreateEntityLinkInput): EntityLinkRecord {
    return this.db.createEntityLink(input)
  }

  deleteEntityLink(id: string): void {
    this.db.deleteEntityLink(id)
  }

  // ---- Prototypes & Revisions ----

  listPrototypes(projectId: string): PrototypeRecord[] {
    return this.db.listPrototypes(projectId)
  }

  getPrototype(prototypeId: string): PrototypeRecord | null {
    return this.db.getPrototype(prototypeId)
  }

  createPrototype(input: CreatePrototypeInput): PrototypeRecord {
    return this.db.createPrototype(input)
  }

  updatePrototype(prototypeId: string, patch: UpdatePrototypePatch): PrototypeRecord | null {
    return this.db.updatePrototype(prototypeId, patch)
  }

  deletePrototype(prototypeId: string): void {
    this.db.deletePrototype(prototypeId)
  }

  listPrototypeRevisions(prototypeId: string): PrototypeRevisionRecord[] {
    return this.db.listPrototypeRevisions(prototypeId)
  }

  createPrototypeRevision(input: CreatePrototypeRevisionInput): PrototypeRevisionRecord {
    return this.db.createPrototypeRevision(input)
  }

  // ---- Bots, Messages & Escalations (Schema v4) ----

  listBots(filter?: BotFilter): BotRecord[] {
    return this.db.listBots(filter)
  }

  getBot(botId: string): BotRecord | null {
    return this.db.getBot(botId)
  }

  createBot(input: CreateBotInput): BotRecord {
    return this.db.createBot(input)
  }

  updateBot(botId: string, patch: UpdateBotPatch): BotRecord | null {
    return this.db.updateBot(botId, patch)
  }

  deleteBot(botId: string): void {
    this.db.deleteBot(botId)
  }

  incrementBotHandledCount(botId: string, delta?: number): BotRecord | null {
    return this.db.incrementBotHandledCount(botId, delta)
  }

  listBotMessages(filter?: BotMessageFilter): BotMessageRecord[] {
    return this.db.listBotMessages(filter)
  }

  createBotMessage(input: CreateBotMessageInput): BotMessageRecord {
    return this.db.createBotMessage(input)
  }

  listBotEscalations(filter?: BotEscalationFilter): BotEscalationRecord[] {
    return this.db.listBotEscalations(filter)
  }

  getBotEscalation(escalationId: string): BotEscalationRecord | null {
    return this.db.getBotEscalation(escalationId)
  }

  createBotEscalation(input: CreateBotEscalationInput): BotEscalationRecord {
    return this.db.createBotEscalation(input)
  }

  updateBotEscalation(
    escalationId: string,
    patch: UpdateBotEscalationPatch
  ): BotEscalationRecord | null {
    return this.db.updateBotEscalation(escalationId, patch)
  }

  countPendingEscalations(projectId?: string | null): number {
    return this.db.countPendingEscalations(projectId)
  }

  // ---- Milestones, Project Roles, Spec Packages & Portfolio (Schema v4) ----

  listMilestones(projectId: string): ProjectMilestoneRecord[] {
    return this.db.listMilestones(projectId)
  }

  getMilestone(milestoneId: string): ProjectMilestoneRecord | null {
    return this.db.getMilestone(milestoneId)
  }

  createMilestone(input: CreateMilestoneInput): ProjectMilestoneRecord {
    return this.db.createMilestone(input)
  }

  updateMilestone(
    milestoneId: string,
    patch: UpdateMilestonePatch
  ): ProjectMilestoneRecord | null {
    return this.db.updateMilestone(milestoneId, patch)
  }

  deleteMilestone(milestoneId: string): void {
    this.db.deleteMilestone(milestoneId)
  }

  listProjectRoles(projectId: string): ProjectRoleRecord[] {
    return this.db.listProjectRoles(projectId)
  }

  getProjectRole(roleId: string): ProjectRoleRecord | null {
    return this.db.getProjectRole(roleId)
  }

  ensureDefaultProjectRoles(projectId: string): ProjectRoleRecord[] {
    return this.db.ensureDefaultProjectRoles(projectId)
  }

  upsertProjectRole(input: UpsertProjectRoleInput): ProjectRoleRecord {
    return this.db.upsertProjectRole(input)
  }

  updateProjectRole(roleId: string, patch: UpdateProjectRolePatch): ProjectRoleRecord | null {
    return this.db.updateProjectRole(roleId, patch)
  }

  deleteProjectRole(roleId: string): void {
    this.db.deleteProjectRole(roleId)
  }

  listSpecPackages(projectId: string, filter?: SpecPackageFilter): SpecPackageRecord[] {
    return this.db.listSpecPackages(projectId, filter)
  }

  getSpecPackage(specPackageId: string): SpecPackageRecord | null {
    return this.db.getSpecPackage(specPackageId)
  }

  createSpecPackage(input: CreateSpecPackageInput): SpecPackageRecord {
    return this.db.createSpecPackage(input)
  }

  updateSpecPackage(
    specPackageId: string,
    patch: UpdateSpecPackagePatch
  ): SpecPackageRecord | null {
    return this.db.updateSpecPackage(specPackageId, patch)
  }

  deleteSpecPackage(specPackageId: string): void {
    this.db.deleteSpecPackage(specPackageId)
  }

  getProjectPortfolioSummary(projectId?: string): ProjectPortfolioSummary {
    return this.db.getProjectPortfolioSummary(projectId)
  }

  // ---- Providers & Settings ----

  probeProviders(forceRefresh = false): Promise<ProviderProbeInfo[]> {
    return this.registry.probeAll(forceRefresh)
  }

  listProviderModels(providerId: ProviderId, cwd?: string): Promise<ModelOption[]> {
    return this.registry.listModels(providerId, cwd)
  }

  async warmupChat(provider: ProviderId, projectId: string | null): Promise<void> {
    const cwd = projectId ? this.db.getProject(projectId)?.rootPath : homedir()
    if (cwd) await this.registry.get(provider).warmup?.(cwd)
  }

  listSlashCommands(providerId: ProviderId, cwd?: string): Promise<SlashCommandItem[]> {
    return this.registry.listCommands(providerId, cwd)
  }

  getAppSettings(): AppSettings {
    return this.db.getAppSettings()
  }

  updateAppSettings(patch: Partial<AppSettings>): AppSettings {
    return this.db.updateAppSettings(patch)
  }

  isThreadRunning(threadId: string): boolean {
    return this.activeRuns.has(threadId)
  }

  submitMessage(input: SubmitMessageInput): void {
    this.queue.submit(input)
  }

  listQueuedMessages(threadId?: string): QueuedMessage[] {
    return this.db.listQueuedMessages(threadId)
  }

  changeQueuedMessage(input: ChangeQueuedMessageInput): void {
    this.queue.change(input)
  }

  async forkThread(
    threadId: string,
    assistantTurnId?: string,
    options?: { threadKind?: ThreadKind; title?: string }
  ): Promise<ThreadRecord> {
    const source = this.db.getThread(threadId)
    if (source?.threadKind !== 'chat') throw new Error('只能从普通聊天创建对话分支')
    const target = this.db.findForkTarget(threadId, assistantTurnId)
    if (!target) throw new Error('当前上下文中没有可分支的已完成回复')
    const saved = this.db.getCheckpoint(target.id)
    const adapter = this.registry.get(source.provider)
    let nativeId: string | null = null
    if (
      saved &&
      saved.nativeSessionId === source.nativeSessionId &&
      target.provider === source.provider &&
      adapter.forkSession &&
      !this.activeRuns.has(threadId)
    ) {
      const cwd = source.projectId ? this.db.getProject(source.projectId)?.rootPath : homedir()
      if (cwd) {
        try {
          const copied = await adapter.forkSession({ cwd, ...saved })
          if (copied?.trim() && copied !== source.nativeSessionId) nativeId = copied
        } catch {
          // Old CLI versions and expired provider transcripts can still use local history.
        }
      }
    }
    const child = this.db.forkThread(
      source,
      target.id,
      nativeId,
      nativeId && saved
        ? { parentNativeSessionId: saved.nativeSessionId, checkpoint: saved.checkpoint }
        : null,
      options
    )
    this.emit({ type: 'thread.updated', thread: child })
    return child
  }

  private recordReactiveBackgroundReport(
    threadId: string,
    update: { text: string; title?: string; source?: string }
  ): void {
    if (this.activeRuns.has(threadId)) return
    const body = update.text.trim()
    if (!body) return
    const transcript = this.db.getThreadTranscript(threadId)
    if (!transcript) return
    const lastAssistantTurn = [...transcript.turns]
      .reverse()
      .find((t) => t.role === 'assistant')
    if (!lastAssistantTurn) return

    // Contract §12.4 rule 7 (D28): record out-of-turn reactive report as a system/background_report
    // item under the most recent assistant turn without altering turn status or advancing workflow.
    const persisted = this.db.upsertTurnItem({
      turnId: lastAssistantTurn.id,
      kind: 'background_report',
      status: 'completed',
      text: body,
      meta: {
        ...(update.title ? { title: update.title } : {}),
        ...(update.source ? { source: update.source } : {}),
        reactive: true
      }
    })
    this.emit({
      type: 'item.updated',
      threadId,
      turnId: lastAssistantTurn.id,
      item: persisted
    })
  }

  // ---- Turn Execution with 60ms Delta Coalescer & Lifecycle Barriers ----

  async sendTurn(input: SendTurnInput): Promise<{ userTurnId: string; assistantTurnId: string }> {
    return this.startTurn(input)
  }

  private startTurn(
    input: SendTurnInput,
    messageId?: string
  ): { userTurnId: string; assistantTurnId: string } {
    const thread = this.db.getThread(input.threadId)
    if (!thread) {
      throw new Error(`Thread not found: ${input.threadId}`)
    }
    const project = thread.projectId !== null ? this.db.getProject(thread.projectId) : null
    if (thread.projectId !== null && !project) {
      throw new Error(`Project not found: ${thread.projectId}`)
    }
    if (this.activeRuns.has(thread.id)) {
      throw new Error('当前对话正在生成中，请先等待完成或点击停止')
    }

    const provider = input.provider ?? thread.provider
    const modelId = input.modelId !== undefined ? input.modelId : thread.modelId
    const effort = input.effort !== undefined ? input.effort : thread.effort
    const threadPermissionMode: PermissionMode =
      input.permissionMode ?? thread.permissionMode ?? 'auto'
    const effectivePermissionMode: PermissionMode =
      input.executionMode === 'plan' ? 'read_only' : threadPermissionMode
    const providerChanged = provider !== thread.provider

    const trimmedDisplay = input.displayText?.trim()
    const resolvedDisplayText = trimmedDisplay ? trimmedDisplay : input.text
    const storedPromptText = resolvedDisplayText !== input.text ? input.text : null

    // Auto-title on first user message & persist preference immediately
    const shouldAutoTitle = thread.titleSource === 'auto' && thread.title === '新对话'
    const updatedThread =
      this.db.updateThread(thread.id, {
        provider,
        modelId,
        effort,
        ...(input.executionMode !== 'plan' ? { permissionMode: threadPermissionMode } : {}),
        ...(providerChanged ? { nativeSessionId: null } : {}),
        ...(shouldAutoTitle ? { title: deriveInitialThreadTitle(resolvedDisplayText) } : {})
      }) ?? thread

    const shouldPersist = input.persistPreference ?? updatedThread.threadKind === 'chat'
    if (shouldPersist) {
      const persistPerm =
        input.executionMode !== 'plan' && threadPermissionMode !== 'full_access'
          ? threadPermissionMode
          : undefined
      if (project) {
        this.setProjectPreference({
          projectId: project.id,
          provider,
          modelId,
          effort,
          ...(persistPerm !== undefined ? { permissionMode: persistPerm } : {})
        })
      } else {
        this.db.updateAppSettings({
          defaultProvider: provider,
          defaultModelId: modelId,
          defaultEffort: effort,
          ...(persistPerm !== undefined ? { defaultPermissionMode: persistPerm } : {})
        })
      }
    }
    this.emit({ type: 'thread.updated', thread: updatedThread })

    const attachments = input.attachments ?? []
    const createPair = () => {
      const userTurn = this.db.createTurn({
        threadId: thread.id,
        role: 'user',
        provider: null,
        modelId: null,
        effort: null,
        status: 'completed',
        userText: resolvedDisplayText,
        promptText: storedPromptText,
        attachments
      })

      const assistantTurn = this.db.createTurn({
        threadId: thread.id,
        role: 'assistant',
        provider,
        modelId,
        effort,
        status: 'streaming'
      })
      return { userTurn, assistantTurn }
    }
    const { userTurn, assistantTurn } = messageId
      ? this.db.consumeMessage(thread.id, messageId, createPair)
      : createPair()

    const abortController = new AbortController()
    const startedAt = Date.now()
    const active: ActiveRunState = {
      threadId: thread.id,
      turnId: assistantTurn.id,
      provider,
      abortController,
      startedAt,
      modelId,
      effort,
      permissionMode: threadPermissionMode,
      executionMode: input.executionMode ?? 'default'
    }
    this.activeRuns.set(thread.id, active)

    this.emit({ type: 'thread.prompt_suggestion', threadId: thread.id, suggestion: null })
    this.emit({
      type: 'turn.started',
      threadId: thread.id,
      userTurn,
      assistantTurn
    })

    const cwd = project ? project.rootPath : homedir()

    // Launch background turn execution so IPC caller gets immediate IDs
    active.done = this.executeAssistantTurn({
      thread: updatedThread,
      cwd,
      assistantTurnId: assistantTurn.id,
      text: input.text,
      userTurnSeq: userTurn.seq,
      attachments,
      provider,
      modelId,
      effort,
      permissionMode: effectivePermissionMode,
      executionMode: input.executionMode ?? 'default',
      abortController,
      startedAt
    })

    return { userTurnId: userTurn.id, assistantTurnId: assistantTurn.id }
  }

  async stopTurn(threadId: string): Promise<void> {
    this.queue.pause(threadId, '已停止生成')
    this.cancelRun(threadId)
  }

  private cancelRun(threadId: string): void {
    const active = this.activeRuns.get(threadId)
    if (!active) return
    active.closing = true
    // Cancel any pending approvals belonging to this thread
    for (const [reqId, pending] of this.pendingApprovals) {
      if (pending.threadId === threadId) {
        this.pendingApprovals.delete(reqId)
        pending.reply('__cancelled__')
      }
    }
    // Cancel any pending questions belonging to this thread
    for (const [reqId, pending] of [...this.pendingQuestions]) {
      if (pending.threadId === threadId) {
        this.resolveQuestion({ threadId, requestId: reqId, cancelled: true })
      }
    }
    active.abortController.abort()
  }

  /**
   * Ask the provider to stop one background task (e.g. a subagent) of the thread's running turn.
   * `true` only means the request was delivered: the CLI acknowledges unknown task ids too, so
   * the task's own ending (task_notification / roster update) remains the source of truth.
   */
  async stopBackgroundTask(input: StopBackgroundTaskInput): Promise<boolean> {
    const active = this.activeRuns.get(input.threadId)
    if (!active) return false
    const adapter = this.registry.get(active.provider)
    if (!adapter.stopTask) return false
    return adapter.stopTask(input.threadId, input.taskId)
  }

  resolveQuestion(input: ResolveQuestionInput): boolean {
    const pending = this.pendingQuestions.get(input.requestId)
    if (!pending || pending.threadId !== input.threadId) {
      return false
    }
    this.pendingQuestions.delete(input.requestId)

    const cancelled = input.cancelled === true || !input.answers || input.answers.length === 0
    const answerSummary = cancelled
      ? undefined
      : summarizeQuestionAnswers(pending.question.questions, input.answers!)
    const updatedMeta: QuestionRequestMeta = {
      ...pending.question,
      cancelled,
      ...(cancelled ? {} : { answers: input.answers, answerSummary })
    }
    const title =
      pending.question.title?.trim() || pending.question.questions[0]?.prompt || 'Agent 提问'

    const updatedItem = this.db.upsertTurnItem({
      id: pending.itemId,
      turnId: pending.turnId,
      kind: 'question',
      status: cancelled ? 'cancelled' : 'completed',
      text: title,
      meta: updatedMeta as unknown as Record<string, unknown>
    })

    this.emit({
      type: 'question.resolved',
      threadId: pending.threadId,
      turnId: pending.turnId,
      requestId: input.requestId,
      item: updatedItem
    })

    pending.reply(cancelled ? null : input.answers!)
    this.queue.pump(input.threadId)
    return true
  }

  resolveApproval(input: ResolveApprovalInput): boolean {
    const pending = this.pendingApprovals.get(input.requestId)
    if (!pending || pending.threadId !== input.threadId) {
      return false
    }
    this.pendingApprovals.delete(input.requestId)

    const chosenOption = pending.approval.options.find((o) => o.id === input.optionId)
    const denied = chosenOption?.kind === 'deny' || input.optionId === '__cancelled__'
    const updatedMeta: ApprovalMeta = {
      ...pending.approval,
      decision: input.optionId,
      decisionLabel: chosenOption?.label ?? (denied ? '已拒绝' : '已允许')
    }

    const updatedItem = this.db.upsertTurnItem({
      id: pending.itemId,
      turnId: pending.turnId,
      kind: 'approval',
      status: denied ? 'denied' : 'completed',
      text: pending.approval.title,
      meta: updatedMeta as unknown as Record<string, unknown>
    })

    this.emit({
      type: 'approval.resolved',
      threadId: pending.threadId,
      turnId: pending.turnId,
      requestId: input.requestId,
      item: updatedItem
    })

    pending.reply(input.optionId)
    this.queue.pump(input.threadId)
    return true
  }

  async dispose(): Promise<void> {
    this.queue.dispose()
    for (const threadId of [...this.activeRuns.keys()]) {
      await this.stopTurn(threadId)
    }
    await this.registry.disposeAll()
    await Promise.all([...this.activeRuns.values()].map((run) => run.done))
    this.db.close()
  }

  private async executeAssistantTurn(args: {
    thread: ThreadRecord
    cwd: string
    assistantTurnId: string
    text: string
    userTurnSeq: number
    attachments: SendTurnInput['attachments']
    provider: ProviderId
    modelId: string | null
    effort: EffortLevel | null
    permissionMode: PermissionMode
    executionMode: TurnExecutionMode
    abortController: AbortController
    startedAt: number
  }): Promise<void> {
    const {
      thread,
      cwd,
      assistantTurnId,
      provider,
      modelId,
      effort,
      permissionMode,
      executionMode,
      abortController,
      startedAt
    } = args

    let nextItemSeq = 1
    const active = this.activeRuns.get(thread.id)!
    let checkpoint: string | undefined
    let sessionId = thread.nativeSessionId
    let firstDelta = true
    let activeTextItemId: string | null = null
    let pendingWhitespaceText = ''
    let activeThinkingItemId: string | null = null
    let thinkingStartedAt: number | null = null
    const toolItemIds = new Map<string, string>()
    const textItemIdsByStreamId = new Map<string, string>()
    const planItemIdsByKey = new Map<string, string>()
    const activeToolStates = new Map<
      string,
      { itemId: string; seq: number; meta: ToolCallMeta; status: 'running' | 'completed' | 'error' }
    >()
    const liveItemMeta = new Map<
      string,
      { kind: TurnItemRecord['kind']; seq: number; meta: Record<string, unknown> | null }
    >()
    let finalUsage: TurnUsage | null = null
    const timing = new TurnTimingTracker({ startedAt })
    // Subagent state per spawning tool call id. The spawning call may return long before the
    // subagent ends (background agents), so the item status follows this state, not the call.
    const subagentStates = new Map<
      string,
      { state: SubagentMeta; spawnStatus?: 'completed' | 'error' }
    >()
    // Task frames can arrive before the spawning tool call is seen; hold them until it is.
    const pendingSubagentPatches = new Map<string, Array<Partial<SubagentMeta>>>()
    let reportedBackgroundTasks = false

    const writeToolItem = (itemId: string): void => {
      const entry = activeToolStates.get(itemId)
      if (!entry) return
      const toolUseId = entry.meta.toolCallId
      const subagent = toolUseId ? subagentStates.get(toolUseId) : undefined
      const meta: ToolCallMeta = subagent ? { ...entry.meta, subagent: subagent.state } : entry.meta
      const status: TurnItemStatus = subagent ? subagentItemStatus(subagent.state) : entry.status
      const persisted = this.db.upsertTurnItem({
        id: itemId,
        turnId: assistantTurnId,
        seq: entry.seq,
        kind: 'tool_call',
        status,
        text: meta.title,
        meta: meta as unknown as Record<string, unknown>
      })
      this.emit({
        type: 'item.updated',
        threadId: thread.id,
        turnId: assistantTurnId,
        item: persisted
      })
    }

    const sealRunningSubagents = (userStopped: boolean): void => {
      for (const [toolUseId, entry] of subagentStates) {
        if (isSubagentSettled(entry.state.status)) continue
        entry.state = settleSubagentAtRunEnd(entry.state, {
          spawnStatus: entry.spawnStatus,
          userStopped
        })
        const itemId = toolItemIds.get(toolUseId)
        if (itemId) writeToolItem(itemId)
      }
    }

    const coalescer = createDeltaCoalescer({
      emit: (itemId, text) => {
        const info = liveItemMeta.get(itemId)
        if (!info) return
        const now = Date.now()
        const meta =
          info.kind === 'thinking' && thinkingStartedAt
            ? { ...(info.meta ?? {}), durationMs: now - thinkingStartedAt }
            : info.meta
        const item: TurnItemRecord = {
          id: itemId,
          turnId: assistantTurnId,
          seq: info.seq,
          kind: info.kind,
          status: 'streaming',
          text,
          meta,
          updatedAt: now
        }
        active.liveItem = item
        this.emit({
          type: 'item.updated',
          threadId: thread.id,
          turnId: assistantTurnId,
          item
        })
      }
    })

    const sealActiveStreamingItems = (kindFilter?: 'text' | 'thinking'): void => {
      coalescer.flushAll()
      const candidates: Array<{ id: string; kind: 'text' | 'thinking' }> = []
      if ((!kindFilter || kindFilter === 'thinking') && activeThinkingItemId) {
        candidates.push({ id: activeThinkingItemId, kind: 'thinking' })
        activeThinkingItemId = null
      }
      if ((!kindFilter || kindFilter === 'text') && activeTextItemId) {
        candidates.push({ id: activeTextItemId, kind: 'text' })
        activeTextItemId = null
      }
      if (!kindFilter || kindFilter === 'text') {
        pendingWhitespaceText = ''
      }

      for (const candidate of candidates) {
        const info = liveItemMeta.get(candidate.id)
        const text = coalescer.snapshot(candidate.id)?.text ?? ''
        if (candidate.kind === 'text' && !/\S/.test(text)) {
          coalescer.forget(candidate.id)
          liveItemMeta.delete(candidate.id)
          if (active.liveItem?.id === candidate.id) {
            active.liveItem = undefined
          }
          continue
        }
        const meta =
          candidate.kind === 'thinking' && thinkingStartedAt
            ? { ...(info?.meta ?? {}), durationMs: Date.now() - thinkingStartedAt }
            : info?.meta ?? null
        if (candidate.kind === 'thinking') {
          thinkingStartedAt = null
        }
        const persisted = this.db.upsertTurnItem({
          id: candidate.id,
          turnId: assistantTurnId,
          seq: info?.seq,
          kind: candidate.kind,
          status: 'completed',
          text,
          meta
        })
        coalescer.forget(candidate.id)
        liveItemMeta.delete(candidate.id)
        active.liveItem = undefined
        this.emit({
          type: 'item.updated',
          threadId: thread.id,
          turnId: assistantTurnId,
          item: persisted
        })
      }
    }

    active.reserveSteer = () => {
      sealActiveStreamingItems()
      const seq = nextItemSeq++
      return (message) => {
        const item = this.db.consumeMessage(thread.id, message.id, () =>
          this.db.upsertTurnItem({
            turnId: assistantTurnId,
            seq,
            kind: 'steer',
            status: 'completed',
            text: message.displayText ?? message.text,
            meta: { attachments: message.attachments ?? [], promptText: message.text }
          })
        )
        this.emit({ type: 'item.updated', threadId: thread.id, turnId: assistantTurnId, item })
      }
    }

    const appendDelta = (id: string, delta: string) => {
      coalescer.append(id, delta)
      if (firstDelta && delta) {
        firstDelta = false
        coalescer.flush(id)
      }
    }

    const sealRunningToolCalls = (finalStatus: 'completed' | 'error'): void => {
      for (const entry of activeToolStates.values()) {
        if (entry.status !== 'running') continue
        // Subagent items are settled by sealRunningSubagents with their own verdict.
        if (entry.meta.toolCallId && subagentStates.has(entry.meta.toolCallId)) continue
        entry.status = finalStatus
        const persisted = this.db.upsertTurnItem({
          id: entry.itemId,
          turnId: assistantTurnId,
          seq: entry.seq,
          kind: 'tool_call',
          status: finalStatus,
          text: entry.meta.title,
          meta: entry.meta as unknown as Record<string, unknown>
        })
        this.emit({
          type: 'item.updated',
          threadId: thread.id,
          turnId: assistantTurnId,
          item: persisted
        })
      }
    }

    try {
      const adapter = this.registry.get(provider)
      const getHandoffText = () => {
        if (args.userTurnSeq <= 1) return args.text
        const turns = this.db.getThreadTranscript(thread.id)?.turns ?? []
        return buildCrossAgentHandoffPrompt({
          priorTurns: turns.filter((turn) => turn.seq < args.userTurnSeq),
          fork: Boolean(thread.forkedFrom),
          currentUserText: args.text
        })
      }
      const result = await adapter.runTurn({
        threadId: thread.id,
        cwd,
        text: thread.nativeSessionId ? args.text : getHandoffText(),
        getHandoffText,
        attachments: args.attachments ?? [],
        modelId,
        effort,
        permissionMode,
        executionMode,
        nativeSessionId: thread.nativeSessionId,
        forkParentNativeSessionId: thread.forkParentNativeSessionId ?? null,
        forkCheckpoint: thread.forkCheckpoint ?? null,
        signal: abortController.signal,
        callbacks: {
          onSteerReady: () => {
            active.steerReady = true
            queueMicrotask(() => this.queue.pump(thread.id))
          },
          onCheckpoint: (id) => {
            checkpoint = id
          },
          onSessionId: (nativeSessionId) => {
            if (nativeSessionId && nativeSessionId !== sessionId) {
              sessionId = nativeSessionId
              this.db.updateThread(thread.id, { nativeSessionId })
            }
          },
          onPhaseChange: (phase) => {
            this.emit({
              type: 'turn.phase',
              threadId: thread.id,
              turnId: assistantTurnId,
              phase
            })
          },
          onThinkingDelta: (delta) => {
            timing.onStreamDelta(delta.length)
            if (!activeThinkingItemId) {
              // Seal active text block if model switches back to thinking
              if (activeTextItemId) {
                sealActiveStreamingItems('text')
              }
              activeThinkingItemId = randomUUID()
              thinkingStartedAt = Date.now()
              liveItemMeta.set(activeThinkingItemId, {
                kind: 'thinking',
                seq: nextItemSeq++,
                meta: {}
              })
            }
            appendDelta(activeThinkingItemId, delta)
          },
          onTextDelta: (delta, meta) => {
            active.replySettled = false
            timing.onStreamDelta(delta.length)
            if (activeThinkingItemId) {
              sealActiveStreamingItems('thinking')
            }
            if (!activeTextItemId && !/\S/.test(delta)) {
              pendingWhitespaceText += delta
              return
            }
            const nextDelta =
              !activeTextItemId && pendingWhitespaceText ? pendingWhitespaceText + delta : delta
            if (!activeTextItemId) {
              pendingWhitespaceText = ''
            }
            const streamId = meta?.streamId?.trim() || null
            if (streamId) {
              const existingId = textItemIdsByStreamId.get(streamId)
              if (existingId) {
                if (activeTextItemId && activeTextItemId !== existingId) {
                  sealActiveStreamingItems('text')
                }
                activeTextItemId = existingId
              } else {
                if (activeTextItemId) {
                  sealActiveStreamingItems('text')
                }
                const newId = randomUUID()
                textItemIdsByStreamId.set(streamId, newId)
                activeTextItemId = newId
                liveItemMeta.set(newId, {
                  kind: 'text',
                  seq: nextItemSeq++,
                  meta: { streamId }
                })
              }
            } else if (!activeTextItemId) {
              activeTextItemId = randomUUID()
              liveItemMeta.set(activeTextItemId, {
                kind: 'text',
                seq: nextItemSeq++,
                meta: null
              })
            }
            appendDelta(activeTextItemId, nextDelta)
          },
          onDiscardText: (streamIds) => {
            // Contract §12.3 (D26): drop retried/superseded open draft items from coalescer, DB, and renderer store
            for (const streamId of streamIds) {
              const textItemId = textItemIdsByStreamId.get(streamId)
              if (textItemId) {
                coalescer.forget(textItemId)
                liveItemMeta.delete(textItemId)
                textItemIdsByStreamId.delete(streamId)
                if (activeTextItemId === textItemId) {
                  activeTextItemId = null
                }
                if (active.liveItem?.id === textItemId) {
                  active.liveItem = undefined
                }
                this.db.deleteTurnItem(textItemId)
                this.emit({
                  type: 'item.deleted',
                  threadId: thread.id,
                  turnId: assistantTurnId,
                  itemId: textItemId
                })
              }
              const planKey = `codex_plan_item::${streamId}`
              const planItemId = planItemIdsByKey.get(planKey)
              if (planItemId) {
                planItemIdsByKey.delete(planKey)
                liveItemMeta.delete(planItemId)
                this.db.deleteTurnItem(planItemId)
                this.emit({
                  type: 'item.deleted',
                  threadId: thread.id,
                  turnId: assistantTurnId,
                  itemId: planItemId
                })
              }
            }
          },
          onStreamActivity: (chars, meta) => {
            timing.onStreamDelta(chars, meta)
          },
          onApiStepEvent: (ev) => {
            if (ev.phase === 'start') {
              timing.onApiStepStart(undefined, ev.ttftMs)
            } else {
              timing.onApiStepEnd()
            }
          },
          onToolCall: (toolCall) => {
            // Lifecycle barrier: flush preceding thinking/text before showing tool activity.
            // A subagent's own calls render inside its row, so they must not split the main
            // agent's text, which may still be streaming while a background subagent works.
            if (!toolCall.parentToolUseId) {
              sealActiveStreamingItems()
            }
            const key = toolCall.toolCallId || `${toolCall.toolName}-${nextItemSeq}`
            if (!toolCall.parentToolUseId) {
              timing.onToolStateChange(key, toolCall.status)
            }
            let itemId = toolItemIds.get(key)
            let seq: number
            if (!itemId) {
              itemId = randomUUID()
              toolItemIds.set(key, itemId)
              seq = nextItemSeq++
              liveItemMeta.set(itemId, { kind: 'tool_call', seq, meta: null })
            } else {
              seq = liveItemMeta.get(itemId)?.seq ?? nextItemSeq++
            }
            const { status: toolStatus, ...toolMeta } = toolCall
            const toolUseId = toolCall.toolCallId
            if (toolUseId && toolCall.subagent) {
              let entry = subagentStates.get(toolUseId)
              if (!entry) {
                // The adapter's spawn snapshot seeds the state once; task frames own it after.
                let state = toolCall.subagent
                for (const patch of pendingSubagentPatches.get(toolUseId) ?? []) {
                  state = mergeSubagentPatch(state, patch)
                }
                pendingSubagentPatches.delete(toolUseId)
                entry = { state }
                subagentStates.set(toolUseId, entry)
              }
              if (toolStatus !== 'running') {
                entry.spawnStatus = toolStatus
                entry.state = settleSubagentOnSpawnResult(entry.state, toolStatus)
              }
            }
            activeToolStates.set(itemId, {
              itemId,
              seq,
              meta: toolMeta,
              status: toolStatus
            })
            writeToolItem(itemId)
          },
          onSubagentUpdate: ({ toolUseId, patch }) => {
            const entry = subagentStates.get(toolUseId)
            if (!entry) {
              // Only spawning Agent/Task calls become subagents; frames for other tool calls
              // (e.g. background shell commands) are dropped here.
              if (toolItemIds.has(toolUseId)) return
              const queued = pendingSubagentPatches.get(toolUseId) ?? []
              queued.push(patch)
              pendingSubagentPatches.set(toolUseId, queued)
              return
            }
            const wasSettled = isSubagentSettled(entry.state.status)
            entry.state = mergeSubagentPatch(entry.state, patch)
            if (!wasSettled && isSubagentSettled(entry.state.status)) {
              // The main agent wakes on the subagent's result; start its follow-up as a new
              // paragraph instead of gluing it onto the text written before the wake-up.
              sealActiveStreamingItems()
            }
            const itemId = toolItemIds.get(toolUseId)
            if (itemId) writeToolItem(itemId)
          },
          onBackgroundTasks: (tasks) => {
            reportedBackgroundTasks = true
            this.emit({ type: 'thread.background_tasks', threadId: thread.id, tasks })
          },
          onPlanUpdate: (update) => {
            const payload: PlanItemPayload = { ...update }
            const planKey = `${payload.source}::${payload.planId ?? ''}`

            if (payload.removed) {
              const existingId = planItemIdsByKey.get(planKey)
              if (existingId) {
                planItemIdsByKey.delete(planKey)
                liveItemMeta.delete(existingId)
                this.db.deleteTurnItem(existingId)
                this.emit({
                  type: 'item.deleted',
                  threadId: thread.id,
                  turnId: assistantTurnId,
                  itemId: existingId
                })
              }
              return
            }

            if (!payload.markdown && payload.filePath) {
              const MAX_PLAN_FILE_BYTES = 200 * 1024
              try {
                const candidatePath = isAbsolute(payload.filePath)
                  ? payload.filePath
                  : resolve(cwd, payload.filePath)
                const st = statSync(candidatePath)
                if (st.isFile() && st.size > 0 && st.size <= MAX_PLAN_FILE_BYTES) {
                  const content = readFileSync(candidatePath, 'utf8').trim()
                  if (content) {
                    payload.markdown = content
                  }
                }
              } catch {
                // Ignore unreadable plan file paths gracefully
              }
            }
            let itemId = planItemIdsByKey.get(planKey)
            let seq: number
            if (!itemId) {
              itemId = randomUUID()
              planItemIdsByKey.set(planKey, itemId)
              seq = nextItemSeq++
              liveItemMeta.set(itemId, { kind: 'plan', seq, meta: null })
            } else {
              seq = liveItemMeta.get(itemId)?.seq ?? nextItemSeq++
            }
            const summaryText =
              payload.markdown ??
              payload.explanation ??
              (payload.entries
                ? payload.entries
                    .map((entry) => {
                      const mark =
                        entry.status === 'completed'
                          ? 'x'
                          : entry.status === 'in_progress'
                            ? '/'
                            : ' '
                      return `- [${mark}] ${entry.text}`
                    })
                    .join('\n')
                : '')
            const persisted = this.db.upsertTurnItem({
              id: itemId,
              turnId: assistantTurnId,
              seq,
              kind: 'plan',
              status: 'completed',
              text: summaryText,
              plan: payload
            })
            this.emit({
              type: 'item.updated',
              threadId: thread.id,
              turnId: assistantTurnId,
              item: persisted
            })
          },
          onModelStepSettled: ({ backgroundTasks }) => {
            // Contract §12.4 (D27): seal visible text, emit turn.replySettled, and drain queued follow-ups
            sealActiveStreamingItems('text')
            const transcript = this.db.getThreadTranscript(thread.id)
            const currentTurn = transcript?.turns.find((t) => t.id === assistantTurnId)
            const settledText = (currentTurn?.items ?? [])
              .filter((item) => item.kind === 'text' && item.text.length > 0)
              .map((item) => item.text)
              .join('\n\n')
              .trim()
            active.replySettled = true
            this.emit({
              type: 'turn.replySettled',
              threadId: thread.id,
              turnId: assistantTurnId,
              text: settledText,
              backgroundTasks
            })
            queueMicrotask(() => this.queue.pump(thread.id))
          },
          onReactiveUpdate: (update) => {
            this.recordReactiveBackgroundReport(thread.id, update)
          },
          onQuestionRequest: (question, reply) => {
            sealActiveStreamingItems()
            timing.onUserWaitStart(question.requestId)
            const wrappedReply = (answers: QuestionAnswer[] | null): void => {
              timing.onUserWaitEnd(question.requestId)
              reply(answers)
            }
            const itemId = randomUUID()
            const seq = nextItemSeq++
            const title = question.title?.trim() || question.questions[0]?.prompt || 'Agent 提问'
            const persisted = this.db.upsertTurnItem({
              id: itemId,
              turnId: assistantTurnId,
              seq,
              kind: 'question',
              status: 'waiting_question',
              text: title,
              meta: question as unknown as Record<string, unknown>
            })
            this.pendingQuestions.set(question.requestId, {
              threadId: thread.id,
              turnId: assistantTurnId,
              itemId,
              question,
              reply: wrappedReply
            })
            this.emit({
              type: 'question.requested',
              threadId: thread.id,
              turnId: assistantTurnId,
              item: persisted,
              question
            })
          },
          onApprovalRequest: (approval, reply) => {
            // Lifecycle barrier: flush all preceding text before approval card appears
            sealActiveStreamingItems()
            timing.onUserWaitStart(approval.requestId)
            const wrappedReply = (optionId: string): void => {
              timing.onUserWaitEnd(approval.requestId)
              reply(optionId)
            }
            const itemId = randomUUID()
            const seq = nextItemSeq++
            const persisted = this.db.upsertTurnItem({
              id: itemId,
              turnId: assistantTurnId,
              seq,
              kind: 'approval',
              status: 'waiting_approval',
              text: approval.title,
              meta: approval as unknown as Record<string, unknown>
            })
            this.pendingApprovals.set(approval.requestId, {
              threadId: thread.id,
              turnId: assistantTurnId,
              itemId,
              approval,
              reply: wrappedReply
            })
            this.emit({
              type: 'approval.requested',
              threadId: thread.id,
              turnId: assistantTurnId,
              item: persisted,
              approval
            })
          },
          onUsage: (usage) => {
            finalUsage = { ...(finalUsage ?? {}), ...usage }
            this.emit({
              type: 'turn.usage',
              threadId: thread.id,
              turnId: assistantTurnId,
              usage: finalUsage
            })
          }
        }
      })

      active.closing = true
      if (active.steering) await active.steering
      const checkpointSession = result.nativeSessionId ?? sessionId
      if (checkpoint && checkpointSession && !result.stopped) {
        this.db.saveCheckpoint(assistantTurnId, checkpointSession, checkpoint)
      }
      sealActiveStreamingItems()
      sealRunningToolCalls(result.stopped ? 'error' : 'completed')
      sealRunningSubagents(result.stopped)
      const endAt = Date.now()
      const durationMs = endAt - startedAt
      const status = result.stopped ? 'stopped' : 'completed'
      const baseUsage = result.usage ?? finalUsage
      const timingSummary = timing.finalize({
        endAt,
        providerApiDurationMs: baseUsage?.modelDurationMs,
        providerTtftMs: baseUsage?.ttftSumMs,
        providerApiSteps: baseUsage?.apiSteps,
        outputTokens: baseUsage?.outputTokens
      })
      const usage: TurnUsage | null =
        baseUsage || Object.keys(timingSummary).length > 0
          ? { ...(baseUsage ?? {}), ...timingSummary }
          : null

      if (result.nativeSessionId) {
        this.db.updateThread(thread.id, { nativeSessionId: result.nativeSessionId })
      }
      this.db.completeTurn(assistantTurnId, { status, durationMs, usage })

      this.emit({
        type: 'turn.completed',
        threadId: thread.id,
        turnId: assistantTurnId,
        status,
        durationMs,
        usage
      })
    } catch (error) {
      active.closing = true
      if (active.steering) await active.steering
      this.queue.pause(thread.id, '上一轮失败，请确认后继续')
      sealActiveStreamingItems()
      sealRunningToolCalls('error')
      sealRunningSubagents(abortController.signal.aborted)
      const message = error instanceof Error ? error.message : String(error)
      const endAt = Date.now()
      const durationMs = endAt - startedAt
      const catchUsageSnapshot = finalUsage as TurnUsage | null
      const errorTiming = timing.finalize({
        endAt,
        providerApiDurationMs: catchUsageSnapshot?.modelDurationMs,
        providerTtftMs: catchUsageSnapshot?.ttftSumMs,
        providerApiSteps: catchUsageSnapshot?.apiSteps,
        outputTokens: catchUsageSnapshot?.outputTokens
      })
      const errorUsage: TurnUsage | null =
        catchUsageSnapshot || Object.keys(errorTiming).length > 0
          ? { ...(catchUsageSnapshot ?? {}), ...errorTiming }
          : null

      const errorItem = this.db.upsertTurnItem({
        turnId: assistantTurnId,
        seq: nextItemSeq++,
        kind: 'error',
        status: 'error',
        text: message,
        meta: null
      })
      this.emit({
        type: 'item.updated',
        threadId: thread.id,
        turnId: assistantTurnId,
        item: errorItem
      })

      this.db.completeTurn(assistantTurnId, { status: 'error', durationMs, usage: errorUsage })
      this.emit({
        type: 'turn.failed',
        threadId: thread.id,
        turnId: assistantTurnId,
        message,
        recoverable: true
      })
    } finally {
      for (const [reqId, pending] of [...this.pendingQuestions]) {
        if (pending.turnId === assistantTurnId) {
          this.resolveQuestion({ threadId: thread.id, requestId: reqId, cancelled: true })
        }
      }
      coalescer.dispose()
      if (reportedBackgroundTasks) {
        // The turn's provider process is gone, and its background tasks with it.
        this.emit({ type: 'thread.background_tasks', threadId: thread.id, tasks: [] })
      }
      if (this.activeRuns.get(thread.id)?.turnId === assistantTurnId) {
        this.activeRuns.delete(thread.id)
        this.queue.pump(thread.id)
      }
    }
  }
}
