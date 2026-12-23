export const CORE_PROVIDER_IDS = [
  'antigravity',
  'claude',
  'codex',
  'cursor',
  'opencode',
  'kimi'
] as const

export type ProviderId = (typeof CORE_PROVIDER_IDS)[number]

export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh'

export const PERMISSION_MODES = ['read_only', 'auto', 'full_access'] as const
export type PermissionMode = (typeof PERMISSION_MODES)[number]

export interface EffortOption {
  value: EffortLevel
  label: string
}

export interface ModelOption {
  id: string
  label: string
  provider: ProviderId
  efforts: readonly EffortOption[]
  defaultEffort?: EffortLevel
  /** Optional raw wire model IDs keyed by effort level when provider encodes effort in modelId. */
  wireModelByEffort?: Readonly<Partial<Record<EffortLevel, string>>>
  contextWindow?: number
}

export interface ProviderProbeInfo {
  id: ProviderId
  name: string
  command: string
  installed: boolean
  executablePath: string | null
  version: string | null
  installHint: string
  supportsImages: boolean
  probedAt: number
}

export type ThreadKind =
  | 'chat'
  | 'task_exec'
  | 'bug_fix'
  | 'doc_assist'
  | 'prototype'
  | 'spec'
  | 'bot'
  | 'team_worker'

export type PlanStatus = 'draft' | 'active' | 'done' | 'archived'

export type WorkItemKind = 'task' | 'feature' | 'bug'

export type WorkItemStatus =
  | 'planning'
  | 'todo'
  | 'in_progress'
  | 'in_review'
  | 'done'
  | 'blocked'

export type WorkItemPriority = 'p0' | 'p1' | 'p2' | 'p3'

export type WorkItemStepSourceMarker = 'manual' | 'file_sync' | 'agent_mcp'

export interface ChangedFileStat {
  path: string
  additions: number
  deletions: number
}

export interface ProjectRecord {
  id: string
  name: string
  rootPath: string
  isGitRepo: boolean
  sortOrder: number
  createdAt: number
  lastOpenedAt: number
  settingsJson: string
}

export interface ProjectPreference {
  projectId: string
  provider: ProviderId
  modelId: string | null
  effort: EffortLevel | null
  permissionMode?: PermissionMode
  updatedAt: number
}

export interface ThreadRecord {
  forkedFrom?: { threadId: string; turnId: string; mode: 'native' | 'history' }
  /** Parent native session ID & checkpoint recorded on native fork for recovery fallback (Contract §12.5, D29). */
  forkParentNativeSessionId?: string | null
  forkCheckpoint?: string | null
  id: string
  projectId: string | null
  title: string
  titleSource: 'auto' | 'user'
  provider: ProviderId
  modelId: string | null
  effort: EffortLevel | null
  permissionMode?: PermissionMode
  nativeSessionId: string | null
  pinned: boolean
  archived: boolean
  workItemId: string | null
  threadKind: ThreadKind
  createdAt: number
  updatedAt: number
}

export interface PlanRecord {
  id: string
  projectId: string
  code: string
  title: string
  goal: string
  status: PlanStatus
  sourcePath: string | null
  contentHash: string
  lastSyncedAt: number | null
  sortOrder: number
  createdAt: number
  updatedAt: number
}

export interface WorkItemStepRecord {
  id: string
  workItemId: string
  title: string
  isDone: boolean
  sourceMarker: WorkItemStepSourceMarker
  sourceLine: number | null
  sortOrder: number
  updatedAt: number
}

export interface WorkItemRecord {
  id: string
  projectId: string
  planId: string | null
  parentId: string | null
  milestoneId?: string | null
  specPackageId?: string | null
  assigneeRoleId?: string | null
  code: string
  kind: WorkItemKind
  title: string
  descriptionMd: string
  acceptanceMd: string
  status: WorkItemStatus
  priority: WorkItemPriority
  moduleTag: string
  labelsJson: string
  metaJson: string
  activeThreadId: string | null
  baseCommit: string | null
  headCommit: string | null
  changedFilesJson: string
  sortOrder: number
  createdAt: number
  updatedAt: number
  completedAt: number | null
  steps?: WorkItemStepRecord[]
}

export interface EntityLinkRecord {
  id: string
  projectId: string
  /** Standard types: 'work_item' | 'plan' | 'doc' | 'thread' | 'prototype' */
  srcType: string
  srcId: string
  /** Standard types: 'work_item' | 'doc' | 'thread' | 'commit' | 'prototype' */
  dstType: string
  dstId: string
  /** Standard relations: 'implements' | 'fixes' | 'references' | 'spec_of' | 'generated_from' | 'caused_by' */
  relation: string
  createdAt: number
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

export type UpdatePlanPatch = Partial<{
  code: string
  title: string
  goal: string
  status: PlanStatus
  sourcePath: string | null
  contentHash: string
  lastSyncedAt: number | null
  sortOrder: number
}>

export interface WorkItemFilter {
  kind?: WorkItemKind
  planId?: string | null
  milestoneId?: string | null
  specPackageId?: string | null
  assigneeRoleId?: string | null
  status?: WorkItemStatus
  moduleTag?: string
}

export interface InitialWorkItemStepInput {
  id?: string
  title: string
  isDone?: boolean
  sourceMarker?: WorkItemStepSourceMarker
  sourceLine?: number | null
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

export type UpdateWorkItemStepPatch = Partial<{
  title: string
  isDone: boolean
  sourceMarker: WorkItemStepSourceMarker
  sourceLine: number | null
  sortOrder: number
}>

export interface CreateWorkItemInput {
  projectId: string
  planId?: string | null
  parentId?: string | null
  milestoneId?: string | null
  specPackageId?: string | null
  assigneeRoleId?: string | null
  code?: string
  kind: WorkItemKind
  title: string
  descriptionMd?: string
  acceptanceMd?: string
  status?: WorkItemStatus
  priority?: WorkItemPriority
  moduleTag?: string
  labelsJson?: string
  metaJson?: string
  activeThreadId?: string | null
  baseCommit?: string | null
  headCommit?: string | null
  changedFilesJson?: string
  sortOrder?: number
  completedAt?: number | null
  steps?: InitialWorkItemStepInput[]
}

export type UpdateWorkItemPatch = Partial<{
  planId: string | null
  parentId: string | null
  milestoneId: string | null
  specPackageId: string | null
  assigneeRoleId: string | null
  code: string
  kind: WorkItemKind
  title: string
  descriptionMd: string
  acceptanceMd: string
  status: WorkItemStatus
  priority: WorkItemPriority
  moduleTag: string
  labelsJson: string
  metaJson: string
  activeThreadId: string | null
  baseCommit: string | null
  headCommit: string | null
  changedFilesJson: string
  sortOrder: number
  completedAt: number | null
}>

export interface ReorderWorkItemEntry {
  id: string
  status: WorkItemStatus
  sortOrder: number
}

export interface EntityLinkFilter {
  srcType?: string
  srcId?: string
  dstType?: string
  dstId?: string
}

export interface CreateEntityLinkInput {
  projectId: string
  srcType: string
  srcId: string
  dstType: string
  dstId: string
  relation: string
}

export interface PrototypeRecord {
  id: string
  projectId: string
  workItemId: string | null
  threadId: string | null
  title: string
  specJson: string
  activeRevId: string | null
  convertedCommit: string | null
  linkedFilesJson: string
  createdAt: number
  updatedAt: number
}

export interface PrototypeRevisionRecord {
  id: string
  prototypeId: string
  revNo: number
  promptSummary: string
  specJson: string
  createdAt: number
}

export interface CreatePrototypeInput {
  projectId: string
  workItemId?: string | null
  threadId?: string | null
  title: string
  specJson?: string
  activeRevId?: string | null
  convertedCommit?: string | null
  linkedFilesJson?: string
}

export type UpdatePrototypePatch = Partial<{
  workItemId: string | null
  threadId: string | null
  title: string
  specJson: string
  activeRevId: string | null
  convertedCommit: string | null
  linkedFilesJson: string
}>

export interface CreatePrototypeRevisionInput {
  prototypeId: string
  promptSummary?: string
  specJson: string
}

// ---- Schema v4: Multi-BOT Command Center & Project Management ----

export type BotRoleTemplate =
  | 'pm_coordinator'
  | 'spec_architect'
  | 'dev_pusher'
  | 'qa_gatekeeper'
  | 'support_triage'
  | 'custom'

export type BotChannelType =
  | 'local_simulator'
  | 'feishu'
  | 'dingtalk'
  | 'wecom'
  | 'telegram'
  | 'slack'
  | 'discord'
  | 'webhook'

export type BotAutoReplyPolicy = 'auto' | 'confirm_sensitive' | 'manual_only'

export type BotStatus = 'active' | 'paused' | 'error'

export type BotMessageDirection = 'inbound' | 'outbound' | 'patrol' | 'system'

export type BotMessageIntent =
  | 'inquiry'
  | 'status_report'
  | 'task_request'
  | 'escalation'
  | 'patrol'
  | 'command'
  | 'reply'
  | 'other'

export type BotEscalationSeverity = 'info' | 'normal' | 'urgent'

export type BotEscalationStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'replied'
  | 'taken_over'
  | 'dismissed'

export interface BotEscalationOption {
  label: string
  detail?: string
  recommended?: boolean
}

export interface BotRecord {
  id: string
  projectId: string | null
  name: string
  roleTemplate: BotRoleTemplate
  avatarEmoji: string
  personaMd: string
  memoryMd: string
  channelType: BotChannelType
  channelConfigJson: string
  webhookSecret: string
  provider: ProviderId
  modelId: string | null
  effort: EffortLevel | null
  autoReplyPolicy: BotAutoReplyPolicy
  escalationRulesJson: string
  patrolIntervalMin: number
  lastPatrolAt: number | null
  homeThreadId: string | null
  status: BotStatus
  lastError: string | null
  handledCount: number
  createdAt: number
  updatedAt: number
}

export interface CreateBotInput {
  projectId?: string | null
  name: string
  roleTemplate?: BotRoleTemplate
  avatarEmoji?: string
  personaMd?: string
  memoryMd?: string
  channelType?: BotChannelType
  channelConfigJson?: string
  webhookSecret?: string
  provider?: ProviderId
  modelId?: string | null
  effort?: EffortLevel | null
  autoReplyPolicy?: BotAutoReplyPolicy
  escalationRulesJson?: string
  patrolIntervalMin?: number
  lastPatrolAt?: number | null
  homeThreadId?: string | null
  status?: BotStatus
  lastError?: string | null
}

export type UpdateBotPatch = Partial<{
  projectId: string | null
  name: string
  roleTemplate: BotRoleTemplate
  avatarEmoji: string
  personaMd: string
  memoryMd: string
  channelType: BotChannelType
  channelConfigJson: string
  webhookSecret: string
  provider: ProviderId
  modelId: string | null
  effort: EffortLevel | null
  autoReplyPolicy: BotAutoReplyPolicy
  escalationRulesJson: string
  patrolIntervalMin: number
  lastPatrolAt: number | null
  homeThreadId: string | null
  status: BotStatus
  lastError: string | null
  handledCount: number
}>

export interface BotFilter {
  projectId?: string | null
  status?: BotStatus
  channelType?: BotChannelType
}

export interface BotMessageRecord {
  id: string
  botId: string
  projectId: string | null
  direction: BotMessageDirection
  channelType: BotChannelType
  externalSender: string
  externalChatId: string
  content: string
  intent: BotMessageIntent
  linkedWorkItemId: string | null
  linkedEscalationId: string | null
  createdAt: number
}

export interface CreateBotMessageInput {
  botId: string
  projectId?: string | null
  direction: BotMessageDirection
  channelType?: BotChannelType
  externalSender?: string
  externalChatId?: string
  content: string
  intent?: BotMessageIntent
  linkedWorkItemId?: string | null
  linkedEscalationId?: string | null
}

export interface BotMessageFilter {
  botId?: string
  projectId?: string | null
  direction?: BotMessageDirection
  limit?: number
}

export interface BotEscalationRecord {
  id: string
  botId: string
  projectId: string | null
  messageId: string | null
  workItemId: string | null
  specPackageId: string | null
  title: string
  contextMd: string
  question: string
  optionsJson: string
  severity: BotEscalationSeverity
  status: BotEscalationStatus
  humanDecision: string | null
  humanNote: string | null
  resolvedAt: number | null
  createdAt: number
  updatedAt: number
}

export interface CreateBotEscalationInput {
  botId: string
  projectId?: string | null
  messageId?: string | null
  workItemId?: string | null
  specPackageId?: string | null
  title: string
  contextMd?: string
  question: string
  optionsJson?: string
  severity?: BotEscalationSeverity
  status?: BotEscalationStatus
}

export type UpdateBotEscalationPatch = Partial<{
  messageId: string | null
  workItemId: string | null
  specPackageId: string | null
  title: string
  contextMd: string
  question: string
  optionsJson: string
  severity: BotEscalationSeverity
  status: BotEscalationStatus
  humanDecision: string | null
  humanNote: string | null
  resolvedAt: number | null
}>

export interface BotEscalationFilter {
  botId?: string
  projectId?: string | null
  status?: BotEscalationStatus
  severity?: BotEscalationSeverity
  limit?: number
}

export type MilestoneStatus = 'planned' | 'active' | 'at_risk' | 'completed' | 'archived'

export type ProjectRoleAssigneeType = 'human' | 'bot'

export type SpecPackageStage =
  | 'proposal'
  | 'spec'
  | 'plan'
  | 'implementing'
  | 'testing'
  | 'archived'

export type SpecRoleSignoffStatus = 'pending' | 'approved' | 'changes_requested'

export interface SpecRoleSignoff {
  roleId: string
  roleKey: string
  roleName: string
  stage: SpecPackageStage
  status: SpecRoleSignoffStatus
  reviewerName: string
  reviewerType: ProjectRoleAssigneeType
  comment: string
  updatedAt: number
}

export interface ProjectMilestoneRecord {
  id: string
  projectId: string
  code: string
  title: string
  goal: string
  status: MilestoneStatus
  startDate: number | null
  targetDate: number | null
  completedAt: number | null
  ownerRoleId: string | null
  progressOverride: number | null
  sortOrder: number
  createdAt: number
  updatedAt: number
}

export interface CreateMilestoneInput {
  projectId: string
  code?: string
  title: string
  goal?: string
  status?: MilestoneStatus
  startDate?: number | null
  targetDate?: number | null
  completedAt?: number | null
  ownerRoleId?: string | null
  progressOverride?: number | null
  sortOrder?: number
}

export type UpdateMilestonePatch = Partial<{
  code: string
  title: string
  goal: string
  status: MilestoneStatus
  startDate: number | null
  targetDate: number | null
  completedAt: number | null
  ownerRoleId: string | null
  progressOverride: number | null
  sortOrder: number
}>

export interface ProjectRoleRecord {
  id: string
  projectId: string
  roleKey: string
  name: string
  assigneeType: ProjectRoleAssigneeType
  assigneeName: string
  botId: string | null
  provider: ProviderId | null
  modelId: string | null
  responsibilitiesMd: string
  stageGatesJson: string
  enabled: boolean
  sortOrder: number
  createdAt: number
  updatedAt: number
}

export interface UpsertProjectRoleInput {
  projectId: string
  roleKey: string
  name: string
  assigneeType?: ProjectRoleAssigneeType
  assigneeName?: string
  botId?: string | null
  provider?: ProviderId | null
  modelId?: string | null
  responsibilitiesMd?: string
  stageGatesJson?: string
  enabled?: boolean
  sortOrder?: number
}

export type UpdateProjectRolePatch = Partial<{
  roleKey: string
  name: string
  assigneeType: ProjectRoleAssigneeType
  assigneeName: string
  botId: string | null
  provider: ProviderId | null
  modelId: string | null
  responsibilitiesMd: string
  stageGatesJson: string
  enabled: boolean
  sortOrder: number
}>

export interface SpecPackageRecord {
  id: string
  projectId: string
  milestoneId: string | null
  planId: string | null
  prototypeId: string | null
  activeThreadId: string | null
  code: string
  title: string
  summary: string
  stage: SpecPackageStage
  specMd: string
  planMd: string
  testMd: string
  roleSignoffsJson: string
  archiveMd: string
  archivedAt: number | null
  createdAt: number
  updatedAt: number
}

export interface CreateSpecPackageInput {
  projectId: string
  milestoneId?: string | null
  planId?: string | null
  prototypeId?: string | null
  activeThreadId?: string | null
  code?: string
  title: string
  summary?: string
  stage?: SpecPackageStage
  specMd?: string
  planMd?: string
  testMd?: string
  roleSignoffsJson?: string
  archiveMd?: string
  archivedAt?: number | null
}

export type UpdateSpecPackagePatch = Partial<{
  milestoneId: string | null
  planId: string | null
  prototypeId: string | null
  activeThreadId: string | null
  code: string
  title: string
  summary: string
  stage: SpecPackageStage
  specMd: string
  planMd: string
  testMd: string
  roleSignoffsJson: string
  archiveMd: string
  archivedAt: number | null
}>

export interface SpecPackageFilter {
  milestoneId?: string | null
  stage?: SpecPackageStage
}

export interface ProjectPortfolioEntry {
  projectId: string
  projectName: string
  rootPath: string
  isGitRepo: boolean
  milestoneCount: number
  activeMilestoneCount: number
  atRiskMilestoneCount: number
  completedMilestoneCount: number
  specTotal: number
  specActive: number
  specArchived: number
  workItemTotal: number
  workItemTodo: number
  workItemInProgress: number
  workItemInReview: number
  workItemBlocked: number
  workItemDone: number
  progressPercent: number
  roleCount: number
  humanRoleCount: number
  botRoleCount: number
  activeBotCount: number
  pendingEscalationCount: number
  nextMilestone: {
    id: string
    code: string
    title: string
    status: MilestoneStatus
    targetDate: number | null
  } | null
}

export interface ProjectPortfolioSummary {
  projects: ProjectPortfolioEntry[]
  totals: {
    projectCount: number
    milestoneCount: number
    atRiskMilestoneCount: number
    specTotal: number
    specArchived: number
    workItemTotal: number
    workItemDone: number
    workItemBlocked: number
    progressPercent: number
    activeBotCount: number
    pendingEscalationCount: number
  }
}

export interface ChatAttachment {
  id: string
  kind: 'image' | 'file'
  name: string
  mimeType: string
  /** File path on disk (for file references or saved images). */
  path?: string
  /** Base64 data without data-url prefix (for inline pasted images). */
  base64?: string
  sizeBytes?: number
}

export type TurnRole = 'user' | 'assistant' | 'system'

export type ChatWidthPreset = 'standard' | 'wide' | 'full'

export type TurnStatus = 'streaming' | 'completed' | 'stopped' | 'error'

export interface TurnUsage {
  inputTokens?: number
  outputTokens?: number
  cachedInputTokens?: number
  cacheCreationInputTokens?: number
  contextTokens?: number
  contextWindow?: number
  generationDurationMs?: number
  modelDurationMs?: number
  toolDurationMs?: number
  ttftSumMs?: number
  ttftCount?: number
  apiSteps?: number
}

export interface TurnRecord {
  id: string
  threadId: string
  seq: number
  role: TurnRole
  provider: ProviderId | null
  modelId: string | null
  effort: EffortLevel | null
  status: TurnStatus
  userText: string | null
  promptText?: string | null
  attachments: ChatAttachment[]
  durationMs: number | null
  usage: TurnUsage | null
  createdAt: number
  completedAt: number | null
}

export type TurnItemKind =
  | 'text'
  | 'thinking'
  | 'tool_call'
  | 'approval'
  | 'question'
  | 'error'
  | 'steer'
  | 'plan'
  | 'background_report'

export type PlanUpdateSource =
  | 'claude_exit_plan'
  | 'claude_todo'
  | 'codex_plan'
  | 'codex_plan_item'
  | 'acp_plan'

export type PlanEntryStatus = 'pending' | 'in_progress' | 'completed' | 'skipped' | 'failed'

export interface PlanEntry {
  text: string
  status: PlanEntryStatus
}

export interface PlanItemPayload {
  source: PlanUpdateSource
  /** Identifies distinct named plans within a turn (`acp-plan-default`, `acp-plan:<id>`, or Codex item id). */
  planId?: string
  markdown?: string
  entries?: PlanEntry[]
  filePath?: string
  explanation?: string
  /** True when the provider explicitly cleared or removed this plan. */
  removed?: boolean
}

export type TurnItemStatus =
  | 'streaming'
  | 'running'
  | 'completed'
  | 'error'
  | 'waiting_approval'
  | 'waiting_question'
  | 'denied'
  | 'cancelled'

export interface ApprovalOption {
  id: string
  label: string
  kind: 'allow_once' | 'allow_always' | 'deny'
}

/**
 * Lifecycle of a subagent spawned by an Agent/Task tool call.
 * `interrupted` means the run ended (turn finished, user stopped, process exited)
 * without the provider ever reporting how the subagent itself ended.
 */
export type SubagentRunStatus = 'running' | 'completed' | 'failed' | 'stopped' | 'interrupted'

export interface SubagentMeta {
  status: SubagentRunStatus
  /** Provider task id (Claude `task_id`), needed to stop a single subagent. */
  taskId?: string
  subagentType?: string
  description?: string
  model?: string
  isBackgrounded?: boolean
  totalTokens?: number
  toolUses?: number
  durationMs?: number
  lastToolName?: string
  /** What the subagent is doing right now (Claude `task_progress.description`). */
  activity?: string
  /** Latest one-line progress summary while running; final summary once ended. */
  summary?: string
  /** Free-form reason shown when the subagent failed or was stopped. */
  endReason?: string
  /** Timestamp set when a settled subagent task is reopened via a new SendMessage run. */
  resumedAt?: number
}

export interface ToolCallMeta {
  toolCallId?: string
  toolName: string
  title: string
  kind?: 'read' | 'edit' | 'execute' | 'search' | 'other'
  command?: string
  cwd?: string
  filePath?: string
  inputSummary?: string
  output?: string
  exitCode?: number
  durationMs?: number
  /** Set when this call was made inside a subagent: the spawning Agent/Task tool call id. */
  parentToolUseId?: string
  /** Present on the Agent/Task tool call that spawned a subagent. */
  subagent?: SubagentMeta
}

/** One live background task of a running provider session (REPLACE semantics per update). */
export interface BackgroundTaskInfo {
  taskId: string
  taskType: string
  description: string
  subagentType?: string
  toolUseId?: string
}

export interface StopBackgroundTaskInput {
  threadId: string
  taskId: string
}

export interface ApprovalMeta {
  requestId: string
  toolName?: string
  title: string
  command?: string
  cwd?: string
  warning?: string
  options: ApprovalOption[]
  decision?: string
  decisionLabel?: string
}

export interface QuestionOption {
  id: string
  label: string
  description?: string
  recommended?: boolean
}

export interface QuestionField {
  id: string
  header?: string
  prompt: string
  multiSelect: boolean
  options: QuestionOption[]
  allowOther?: boolean
  required?: boolean
  placeholder?: string
  allowEmpty?: boolean
  defaultValue?: string
}

export interface QuestionAnswer {
  questionId: string
  optionIds: string[]
  otherText?: string
}

export interface QuestionAnswerSummaryEntry {
  prompt: string
  answerText: string
}

export interface QuestionRequestMeta {
  requestId: string
  title?: string
  questions: QuestionField[]
  answers?: QuestionAnswer[]
  cancelled?: boolean
  answerSummary?: QuestionAnswerSummaryEntry[]
}

export interface TurnItemRecord {
  id: string
  turnId: string
  seq: number
  kind: TurnItemKind
  status: TurnItemStatus
  text: string
  meta: Record<string, unknown> | null
  plan?: PlanItemPayload | null
  updatedAt: number
}

export interface ThreadTranscript {
  thread: ThreadRecord
  turns: Array<TurnRecord & { items: TurnItemRecord[] }>
}

export interface AppSettings {
  theme: 'system' | 'dark' | 'light'
  defaultProvider: ProviderId
  defaultModelId: string | null
  defaultEffort: EffortLevel | null
  defaultPermissionMode?: PermissionMode
  sendKey: 'enter' | 'mod-enter'
  queueFollowUps?: boolean
  fontSize: 'default' | 'comfortable'
  chatWidth: ChatWidthPreset
  showContextUsage: boolean
  showHiddenFiles: boolean
  codeWordWrap: boolean
}

export interface ClearThreadContextResult {
  cleared: boolean
  dividerTurn: TurnRecord | null
  reason?: 'empty' | 'running'
}

export type SlashCommandCategory = 'skill' | 'agent' | 'workbench'

export type SlashCommandSource =
  | 'acp'
  | 'project-skill'
  | 'user-skill'
  | 'builtin-skill'
  | 'claude-command'
  | 'cli-builtin'
  | 'workbench'

export interface SlashCommandItem {
  name: string
  description: string
  category: SlashCommandCategory
  source: SlashCommandSource
  inputHint?: string
}

export type TurnExecutionMode = 'default' | 'plan'

export type TurnPhase = 'connecting' | 'waiting_model'

export interface SendTurnInput {
  threadId: string
  text: string
  displayText?: string
  attachments?: ChatAttachment[]
  provider?: ProviderId
  modelId?: string | null
  effort?: EffortLevel | null
  permissionMode?: PermissionMode
  executionMode?: TurnExecutionMode
  /** When false, never overwrite project/global default preferences (background/role threads default false). */
  persistPreference?: boolean
}

export type ChatDelivery = 'now' | 'next' | 'interrupt'

export interface SubmitMessageInput extends SendTurnInput {
  clientMessageId: string
  expectedTurnId?: string
  delivery: ChatDelivery
}

export interface QueuedMessage extends SendTurnInput {
  targetTurnId?: string
  id: string
  delivery: ChatDelivery
  state: 'waiting' | 'sending' | 'paused' | 'unknown'
  createdAt: number
  reason?: string
}

export interface ChangeQueuedMessageInput {
  threadId: string
  id: string
  expectedTurnId?: string
  action: 'edit' | 'remove' | 'up' | 'down' | 'now' | 'interrupt' | 'pause' | 'resume' | 'resumeAll'
  text?: string
}

export interface ResolveApprovalInput {
  threadId: string
  requestId: string
  optionId: string
}

export interface ResolveQuestionInput {
  threadId: string
  requestId: string
  answers?: QuestionAnswer[]
  cancelled?: boolean
}

export type EngineStreamEvent =
  | { type: 'queue.updated'; threadId: string; messages: QueuedMessage[] }
  | {
      type: 'turn.started'
      threadId: string
      userTurn: TurnRecord
      assistantTurn: TurnRecord
    }
  | {
      type: 'turn.phase'
      threadId: string
      turnId: string
      phase: TurnPhase
    }
  | {
      type: 'item.updated'
      threadId: string
      turnId: string
      item: TurnItemRecord
    }
  | {
      type: 'item.deleted'
      threadId: string
      turnId: string
      itemId: string
    }
  | {
      type: 'turn.replySettled'
      threadId: string
      turnId: string
      text: string
      backgroundTasks: BackgroundTaskInfo[]
    }
  | {
      type: 'approval.requested'
      threadId: string
      turnId: string
      item: TurnItemRecord
      approval: ApprovalMeta
    }
  | {
      type: 'approval.resolved'
      threadId: string
      turnId: string
      requestId: string
      item: TurnItemRecord
    }
  | {
      type: 'question.requested'
      threadId: string
      turnId: string
      item: TurnItemRecord
      question: QuestionRequestMeta
    }
  | {
      type: 'question.resolved'
      threadId: string
      turnId: string
      requestId: string
      item: TurnItemRecord
    }
  | {
      type: 'turn.completed'
      threadId: string
      turnId: string
      status: 'completed' | 'stopped'
      durationMs: number
      usage: TurnUsage | null
    }
  | {
      type: 'turn.failed'
      threadId: string
      turnId: string
      message: string
      recoverable: boolean
    }
  | {
      type: 'turn.usage'
      threadId: string
      turnId: string
      usage: TurnUsage
    }
  | {
      /** Full set of live background tasks for the thread's running session (replace, don't merge). */
      type: 'thread.background_tasks'
      threadId: string
      tasks: BackgroundTaskInfo[]
    }
  | {
      type: 'thread.context_cleared'
      threadId: string
      dividerTurn: TurnRecord
    }
  | {
      type: 'thread.prompt_suggestion'
      threadId: string
      suggestion: string | null
    }
  | {
      type: 'thread.updated'
      thread: ThreadRecord
    }
  | {
      type: 'preference.updated'
      preference: ProjectPreference
    }
