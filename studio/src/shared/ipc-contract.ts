import type {
  AppSettings,
  BotChannelType,
  BotEscalationFilter,
  BotEscalationRecord,
  BotFilter,
  BotMessageFilter,
  BotMessageRecord,
  BotRecord,
  BotStatus,
  ChangedFileStat,
  ChatAttachment,
  ClearThreadContextResult,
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
  EngineStreamEvent,
  EntityLinkFilter,
  EntityLinkRecord,
  ModelOption,
  PERMISSION_MODES,
  PermissionMode,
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
  ReorderWorkItemEntry,
  ResolveApprovalInput,
  StopBackgroundTaskInput,
  ResolveQuestionInput,
  SendTurnInput,
  SubmitMessageInput,
  ChangeQueuedMessageInput,
  QueuedMessage,
  SlashCommandItem,
  SpecPackageFilter,
  SpecPackageRecord,
  SpecPackageStage,
  SpecRoleSignoffStatus,
  ThreadKind,
  ThreadRecord,
  ThreadTranscript,
  TurnExecutionMode,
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
  WorkItemKind,
  WorkItemPriority,
  WorkItemRecord,
  WorkItemStatus,
  WorkItemStepRecord
} from '@aidevlib/agent-chat-engine'
import type {
  AppUpdatePreferencesPatch,
  AppUpdateProgress,
  AppUpdateState,
  AppUpdateStatus,
  ReleaseNoteEntry
} from './update-contract'

export type {
  AppUpdatePreferencesPatch,
  AppUpdateProgress,
  AppUpdateState,
  AppUpdateStatus,
  ClearThreadContextResult,
  PermissionMode,
  ReleaseNoteEntry
}
export { PERMISSION_MODES }

export const CORE_PROVIDER_IDS = [
  'antigravity',
  'claude',
  'codex',
  'cursor',
  'opencode',
  'kimi'
] as const

export type SubscriptionQuotaEligibility =
  | 'subscription'
  | 'api_key'
  | 'unauthenticated'
  | 'not_installed'
  | 'unsupported'

export interface SubscriptionQuotaWindow {
  id: string
  label: string
  usedPercent: number
  windowMinutes: number
  resetsAt: number | null
}

export interface ProviderSubscriptionQuota {
  providerId: ProviderId
  eligibility: SubscriptionQuotaEligibility
  status: 'idle' | 'loading' | 'ok' | 'error' | 'unavailable'
  planType: string | null
  windows: SubscriptionQuotaWindow[]
  updatedAt: number
  error: string | null
}

export interface SubscriptionQuotaSnapshot {
  providers: Record<ProviderId, ProviderSubscriptionQuota>
  fetchedAt: number
}

export interface GitFileChange {
  path: string
  status: 'M' | 'A' | 'D' | 'R' | 'U'
  staged: boolean
  additions: number
  deletions: number
}

export interface GitStatusSummary {
  isGitRepo: boolean
  branch: string | null
  ahead: number
  behind: number
  changes: GitFileChange[]
}

export interface GitBranchEntry {
  name: string
  current: boolean
  isRemote: boolean
}

export interface GitCommitEntry {
  hash: string
  shortHash: string
  subject: string
  author: string
  relativeTime: string
  dateIso: string
}

export interface GitCommitFileChange {
  path: string
  status: 'M' | 'A' | 'D' | 'R'
  additions: number
  deletions: number
}

export interface ProjectFileEntry {
  relativePath: string
  name: string
  directory: string
}

export interface DirectoryEntry {
  name: string
  relativePath: string
  kind: 'dir' | 'file'
  size: number
  mtimeMs: number
  ignored: boolean
}

export type FilePreviewKind =
  | 'code'
  | 'markdown'
  | 'html'
  | 'json'
  | 'csv'
  | 'image'
  | 'svg'
  | 'pdf'
  | 'audio'
  | 'video'
  | 'binary'
  | 'too-large'

export interface ResolvedChatPath {
  exists: boolean
  isDirectory: boolean
  absolutePath: string
  relativePath: string | null
  inProject: boolean
  startLine?: number
  endLine?: number
}

export interface FilePreviewData {
  kind: FilePreviewKind
  relativePath: string
  absolutePath: string
  name: string
  size: number
  mtimeMs: number
  mimeType: string
  language?: string
  lineCount?: number
  content?: string
  dataUrl?: string
  fileUrl?: string
  csvRows?: string[][]
  truncated?: boolean
}

export type TerminalStreamEvent =
  | { type: 'data'; sessionId: string; data: string }
  | { type: 'exit'; sessionId: string; exitCode: number | null }

// ---- Phase 2: Plans, Work Items, Sync & Execution ----

export type PlanImportFormat = 'triad' | 'antigravity' | 'claude' | 'checklist' | 'generic'
export type PlanTier = 'plan' | 'triad'
export type PlanBlockerTier = 'tier_a' | 'tier_b' | 'tier_c'

export interface PlanBundlePaths {
  specPath?: string
  implPath?: string
  acceptPath?: string
  freezePath?: string
  handoffStatus?: string
  implStatus?: string
  frozenAt?: string
}

export interface ParsedAcceptanceCase {
  code: string
  title: string
  category?: string
  priority: WorkItemPriority
  basis?: string
  precondition?: string
  stepsMd: string
  expectedMd: string
  evidenceMd?: string
  status: 'pending' | 'passed' | 'failed' | 'limited'
  sourceLine: number
}

export interface ParsedSelfCheckItem {
  code: string
  requirement: string
  evidence: string
  isDone: boolean
  sourceLine: number
}

export interface ParsedBlockerItem {
  category: 'guess' | 'conflict' | 'mismatch' | 'general'
  title: string
  detail: string
  tier: PlanBlockerTier
  sourceLine: number
}

export interface CandidatePlanFile {
  relPath: string
  title: string
  mtimeMs: number
  size: number
  tier?: PlanTier
  isArchived?: boolean
  bundle?: PlanBundlePaths
}

export interface ParsedPlanStep {
  code?: string
  title: string
  isDone: boolean
  isInProgress?: boolean
  hasCheckbox?: boolean
  sourceLine: number
}

export interface ParsedPlanTask {
  code?: string
  title: string
  descriptionMd: string
  acceptanceMd: string
  status: WorkItemStatus
  priority: WorkItemPriority
  moduleTag: string
  sourceLine: number
  steps: ParsedPlanStep[]
  dependsOn?: string[]
  modifyFiles?: string[]
  createFiles?: string[]
  refFiles?: string[]
  outOfScope?: string
  smokeAcs?: string[]
  basis?: string
  owner?: 'lead'
}

export interface ParsedPlanDocument {
  title: string
  goal: string
  frontmatter: Record<string, string>
  contentHash: string
  detectedFormat: PlanImportFormat
  suggestedCode: string
  sourcePath?: string
  tasks: ParsedPlanTask[]
  tier?: PlanTier
  bundle?: PlanBundlePaths
  dependencyOrder?: string[]
  selfChecks?: ParsedSelfCheckItem[]
  blockers?: ParsedBlockerItem[]
  acceptanceCases?: ParsedAcceptanceCase[]
  specMarkdown?: string
}

export interface PlanBundleInspection extends ParsedPlanDocument {
  planId: string
  canonicalSourcePath: string
}

export interface PlanSyncResult {
  plan: PlanRecord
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

export type WorkExecutionMode = 'implement' | 'fix_bug' | 'decompose_plan' | 'plan_preflight'

export interface LaunchWorkItemExecutionInput {
  workItemId: string
  mode?: WorkExecutionMode
  executionMode?: TurnExecutionMode
  provider?: ProviderId
  modelId?: string | null
  effort?: EffortLevel | null
  /** Fallback selection (e.g. active composer CLI/model) used only when no project role matches. */
  fallbackProvider?: ProviderId
  fallbackModelId?: string | null
  fallbackEffort?: EffortLevel | null
  extraInstruction?: string
  displayText?: string
  reuseExistingThread?: boolean
}

export interface LaunchWorkItemExecutionResult {
  workItem: WorkItemRecord
  thread: ThreadRecord
  turn: { userTurnId: string; assistantTurnId: string }
}

export interface AcceptWorkItemInput {
  workItemId: string
  commitChanges?: boolean
  commitMessage?: string
}

export interface AcceptWorkItemResult {
  workItem: WorkItemRecord
  commitHash?: string
  commitError?: string
}

export interface RejectWorkItemInput {
  workItemId: string
  feedback: string
  provider?: ProviderId
  modelId?: string | null
  effort?: EffortLevel | null
  /** Fallback selection used only when no project role matches. */
  fallbackProvider?: ProviderId
  fallbackModelId?: string | null
  fallbackEffort?: EffortLevel | null
}

export type WorkSyncEvent =
  | { type: 'plan.updated'; projectId: string; plan: PlanRecord }
  | { type: 'plan.deleted'; projectId: string; planId: string }
  | { type: 'workItem.updated'; projectId: string; workItem: WorkItemRecord }
  | { type: 'workItem.deleted'; projectId: string; workItemId: string }
  | {
      type: 'plan.synced'
      projectId: string
      planId: string
      direction: 'file_to_db' | 'db_to_file'
    }
  | {
      type: 'plan.auto_imported'
      projectId: string
      plan: PlanRecord
      addedTasks: number
      updatedTasks: number
      sourcePath: string
    }

// ---- Phase 3: Project Management (PM) & Multi-BOT Command Center ----

export interface PmGenerateSpecPackInput {
  specPackageId: string
  targets?: Array<'spec' | 'plan' | 'test'>
  extraInstruction?: string
  useAgent?: boolean
  provider?: ProviderId
  modelId?: string | null
  effort?: EffortLevel | null
}

export interface PmGenerateSpecPackResult {
  specPackage: SpecPackageRecord
  mode: 'template' | 'agent'
  threadId?: string | null
  summary: string
}

export interface PmDecomposeSpecPackInput {
  specPackageId: string
  replaceExisting?: boolean
}

export interface PmDecomposeSpecPackResult {
  specPackage: SpecPackageRecord
  createdWorkItems: WorkItemRecord[]
  skippedCount: number
}

export interface PmSignoffSpecPackInput {
  specPackageId: string
  roleId: string
  stage?: SpecPackageStage
  status: SpecRoleSignoffStatus
  reviewerName?: string
  comment?: string
}

export interface PmArchiveSpecPackInput {
  specPackageId: string
  archiveMd?: string
  writeToDisk?: boolean
}

export interface PmArchiveSpecPackResult {
  specPackage: SpecPackageRecord
  archivePath?: string | null
}

export type PmSyncEvent =
  | { type: 'milestone.updated'; projectId: string; milestone: ProjectMilestoneRecord }
  | { type: 'milestone.deleted'; projectId: string; milestoneId: string }
  | { type: 'role.updated'; projectId: string; role: ProjectRoleRecord }
  | { type: 'role.deleted'; projectId: string; roleId: string }
  | { type: 'spec.updated'; projectId: string; specPackage: SpecPackageRecord }
  | { type: 'spec.deleted'; projectId: string; specPackageId: string }

export interface BotChannelTestResult {
  ok: boolean
  channelType: BotChannelType
  latencyMs: number
  detail: string
}

export interface BotWebhookInfo {
  running: boolean
  port: number | null
  baseUrl: string | null
  botUrl: string | null
  secret: string | null
  sampleCurl: string | null
}

export interface SimulateBotInboundInput {
  botId: string
  content: string
  senderName?: string
  externalChatId?: string
  mode?: 'fast' | 'agent'
}

export interface SimulateBotInboundResult {
  inboundMessage: BotMessageRecord
  outboundMessage: BotMessageRecord | null
  escalation: BotEscalationRecord | null
  createdWorkItem: WorkItemRecord | null
  threadId?: string | null
}

export interface RunBotPatrolResult {
  bot: BotRecord
  message: BotMessageRecord
  createdEscalations: BotEscalationRecord[]
  summary: string
}

export interface ResolveBotEscalationInput {
  escalationId: string
  action: 'approved' | 'rejected' | 'replied' | 'taken_over' | 'dismissed'
  decision?: string
  note?: string
  appendToMemory?: boolean
}

export interface ResolveBotEscalationResult {
  escalation: BotEscalationRecord
  replyMessage: BotMessageRecord | null
  takeoverThread: ThreadRecord | null
}

export type BotStreamEvent =
  | { type: 'bot-updated'; bot: BotRecord }
  | { type: 'bot-deleted'; botId: string }
  | { type: 'message-added'; message: BotMessageRecord }
  | { type: 'escalation-updated'; escalation: BotEscalationRecord }
  | {
      type: 'patrol-finished'
      botId: string
      summary: string
      createdEscalationCount: number
    }

export interface WorkbenchBootstrapData {
  queuedMessages: QueuedMessage[]
  runningThreadIds: string[]
  projects: ProjectRecord[]
  preferences: ProjectPreference[]
  threads: ThreadRecord[]
  providers: ProviderProbeInfo[]
  settings: AppSettings
  dataDir: string
  platform: NodeJS.Platform
}

export interface PrototypeShareState {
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
}

export interface UpdatePrototypeShareInput {
  lanEnabled?: boolean
  passcodeEnabled?: boolean
  passcode?: string | null
  regenerateToken?: boolean
}

export interface ExportPrototypeHtmlInput {
  prototypeId: string
  title?: string
  specJson?: string
  initialScreenId?: string | null
  openAfterSave?: boolean
}

export interface ExportPrototypeHtmlResult {
  canceled: boolean
  filePath?: string
  byteLength?: number
}

// ---------------------------------------------------------------------------
// Cross-CLI /team Multi-Agent Collaboration & Project Delivery Changelog
// ---------------------------------------------------------------------------

export type TeamRoleSlot = 'coordinator' | 'implementer' | 'reviewer' | 'tester'
export type TeamApprovalPolicy = 'manual_start' | 'gate_high_risk' | 'auto'
export type TeamExecutionMode = 'confirm' | 'auto'
export type TeamCostProfile = 'eco' | 'balanced' | 'max'
export type TeamTaskComplexity = 'S' | 'M' | 'L'
export type TeamCapabilityTag =
  | 'planning'
  | 'frontend'
  | 'backend'
  | 'fullstack'
  | 'testing'
  | 'review'
  | 'docs'
  | 'research'

export interface TeamTokenUsage {
  inputTokens: number
  outputTokens: number
  cachedInputTokens: number
  totalTokens: number
  turns: number
  latestContextTokens?: number
  contextWindow?: number | null
}

export interface TeamThreadContextStat {
  contextTokens: number
  contextWindow: number | null
  updatedAt: number
}

export interface TeamGateCheckResult {
  command: string
  passed: boolean
  exitCode: number
  durationMs: number
  outputExcerpt: string
  ranAt: number
}

export type TeamPlanStorageMode = 'repo_and_db' | 'db_only'

export type GuidedPlannerRole = 'coordinator' | 'implementer'

export type GuidedDevFlow = 'from_plan' | 'from_req'

export type GuidedTestPolicy = 'tester' | 'smoke_only'

export type GuidedTestPolicyRequest = 'auto' | 'tester' | 'smoke_only'

export type GuidedPhase =
  | 'requirements'
  | 'planning'
  | 'cold_read'
  | 'freezing'
  | 'awaiting_decision'
  | 'implementing'
  | 'testing'

export interface GuidedBundlePaths {
  specPath: string | null
  nativePath: string | null
  implPath: string | null
  acceptPath: string | null
}

export interface GuidedColdReadQuestion {
  id: string
  text: string
  ref?: string
}

export interface GuidedColdReadSuggestion {
  id: string
  text: string
  ref?: string
}

export interface GuidedColdReadReport {
  understanding: string
  questions: GuidedColdReadQuestion[]
  risks: string[]
  suggestions: GuidedColdReadSuggestion[]
  readyAsIs: boolean
}

export interface GuidedLeadFreezeAnswer {
  id: string
  text: string
}

export interface GuidedLeadFreezeOption {
  id: string
  label: string
  description?: string
  recommended?: boolean
}

export interface GuidedLeadFreeze {
  verdict: 'freeze' | 'needs_user'
  summary: string
  answers: GuidedLeadFreezeAnswer[]
  changes: string[]
  testPolicy?: GuidedTestPolicy
  testPolicyReason?: string
  options?: GuidedLeadFreezeOption[]
  userChoice?: { optionId: string; label?: string; note?: string } | null
  autoNormalized?: boolean
  testPolicyVetoed?: boolean
  resolvedTestPolicyReason?: string
}

export interface TeamProjectSettings {
  projectId: string
  defaultExecutionMode: TeamExecutionMode
  costProfile: TeamCostProfile
  enableDeterministicGate: boolean
  tokenBudgetSoftLimit: number | null
  maxReviewRounds: number
  /** Extra command prefixes allowed for the 0-token local verify gate (e.g. `mvn `). Blocklist is never relaxed. */
  verifyCommandAllowPrefixes: string[]
  /** Timeout for each local verify command, in seconds (30–1800). */
  verifyCommandTimeoutSec: number
  /** Extra instruction appended to lead prompts that may write files. Supports {specPath} {implPath} {acceptPath}. */
  leadPostEditInstruction: string | null
  /** Repo-wide full gate commands (e.g. run-all.sh, mvn clean verify) run once in final verify step, forbidden in implement steps. */
  finalGateCommands: string[]
  /** In Eco cost profile, automatically merge consecutive/non-cyclic implement steps with the same capabilityTag. */
  mergeSameCapabilityInEco: boolean
  /** /team: collapse all implementer steps into ONE full-stack implementer (default true). */
  singleImplementer: boolean
  /** Where /dev & guided multi-role plans/test-cases are persisted: `.coding/plans/` + PM DB (default) or PM DB only. */
  planStorageMode: TeamPlanStorageMode
  /** Which role runs read-only Agent Plan mode for `/dev`: coordinator (default) or implementer (reuses thread on approval). */
  guidedPlannerRole: GuidedPlannerRole
  /** Default execution mode for `/dev` guided handoff runs (default `auto`). */
  guidedExecutionMode: TeamExecutionMode
  /** Whether lead freeze attempts to fork from the source conversation thread when eligible (default `true`). */
  guidedLeadForkSource: boolean
  /** Whether small changes may skip the dedicated tester role and settle via smoke + board acceptance (default `true`). */
  guidedSmallChangeSkipTester: boolean
  /** Idle timeout in seconds after `turn.replySettled` without a conclusion before calling `stopTurn` (default 600, 60–3600). */
  guidedSettledIdleTimeoutSec: number
  updatedAt: number
}

export interface UpdateTeamProjectSettingsInput {
  projectId: string
  defaultExecutionMode?: TeamExecutionMode
  costProfile?: TeamCostProfile
  enableDeterministicGate?: boolean
  tokenBudgetSoftLimit?: number | null
  maxReviewRounds?: number
  verifyCommandAllowPrefixes?: string[]
  verifyCommandTimeoutSec?: number
  leadPostEditInstruction?: string | null
  finalGateCommands?: string[]
  mergeSameCapabilityInEco?: boolean
  singleImplementer?: boolean
  planStorageMode?: TeamPlanStorageMode
  guidedPlannerRole?: GuidedPlannerRole
  guidedExecutionMode?: TeamExecutionMode
  guidedLeadForkSource?: boolean
  guidedSmallChangeSkipTester?: boolean
  guidedSettledIdleTimeoutSec?: number
}

export interface TeamRoleConfig {
  projectId: string
  roleKey: string
  teamSlot: TeamRoleSlot
  effort: EffortLevel | null
  writeScope: string
  approvalPolicy: TeamApprovalPolicy
  enabledForTeam: boolean
  updatedAt: number
}

export interface UpsertTeamRoleConfigInput {
  projectId: string
  roleKey: string
  teamSlot?: TeamRoleSlot
  effort?: EffortLevel | null
  writeScope?: string
  approvalPolicy?: TeamApprovalPolicy
  enabledForTeam?: boolean
}

export type TeamRunStatus =
  | 'planning'
  | 'awaiting_run'
  | 'running'
  | 'awaiting_approval'
  | 'awaiting_manual'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type TeamStepStatus =
  | 'pending'
  | 'queued'
  | 'running'
  | 'awaiting_approval'
  | 'awaiting_manual'
  | 'completed'
  | 'skipped'
  | 'failed'

export type TeamWfPhase =
  | 'wf_plan'
  | 'wf_gate'
  | 'wf_cold_read'
  | 'wf_cold_read_verdict'
  | 'wf_test_plan'
  | 'wf_impl'
  | 'wf_test_verify'
  | 'wf_review'

export type TeamWfPauseReason =
  | 'question'
  | 'blocked'
  | 'turn_failed'
  | 'turn_stopped'
  | 'missing_conclusion'
  | 'invalid_plan'
  | 'cold_read_exhausted'
  | 'round_limit'
  | 'test_plan_failed'
  | 'workspace_busy'

export interface TeamWfCheckpoint {
  phase: TeamWfPhase
  /** 计划修订或冷读的轮次，不是格式重试次数 */
  retryCount?: number
  fixFeedback?: string | null
  retestItems?: string[]
  /** 用户答复或修改意见；回合失败、停止或重启后重试时不能丢失 */
  note?: string | null
  /** 首次规划时用户输入的指令，规划重试时重新带上 */
  promptText?: string | null
  pauseReason?: TeamWfPauseReason | null
  planDigest?: string | null
  busyRunId?: string | null
}

export interface TeamPendingApproval {
  requestId: string
  threadId: string
  turnId: string
  stepId: string
  roleName: string
  provider: ProviderId
  modelId: string | null
  title: string
  command?: string
  detail: string
  kind?:
    | 'tool_approval'
    | 'tier_b_patch'
    | 'verify_gate'
    | 'test_cases_gate'
    | 'requirements_gate'
    | 'freeze_decision'
    | 'freeze_confirm'
    | 'do_plan_gate'
    | 'wf_pause'
  blockerId?: string
  affectedFiles?: string[]
  options: Array<{
    id: string
    label: string
    kind?: string
    description?: string
    recommended?: boolean
  }>
  verifyGate?: TeamVerifyGateSummary
  createdAt: number
}

export interface TeamVerifyGateSummary {
  changedFiles: ChangedFileStat[]
  gateResults: Array<{ stepId: string; stepTitle: string; results: TeamGateCheckResult[] }>
  scopeViolations: Array<{ stepId: string; stepTitle: string; files: string[] }>
  uncheckedTasks: Array<{ stepId: string; title: string; status: TeamStepStatus }>
  totalTokens: number
  ecoSkippable: boolean
}

export type TriadVerifyAccess = 'read_only' | 'run_commands'

export interface TriadContextReusePolicy {
  cacheIdleTtlSec: number
  maxReuseContextTokens: number
  reworkDiffMaxLines: number
}

export interface TriadAutopilotPolicy {
  autoHealTierA: boolean
  requireTierBApproval: boolean
  runPreflight: boolean
  maxAutoHealPerStep: number
  maxReviewRounds: number
  enforceFileScopeGuard: boolean
  tokenBudgetSoftLimit?: number | null
  confirmBeforeVerify: boolean
  strictDirectives: boolean
  maxDirectiveNudges: number
  leadBriefTierC: boolean
  verifyAccess: TriadVerifyAccess
  /** Collapse all implementer task packages into ONE full-stack implementer step (default true). */
  singleImplementer: boolean
  contextReuse: TriadContextReusePolicy
}

export interface StartTriadAutopilotInput {
  projectId: string
  planId: string
  executionMode?: TeamExecutionMode
  policy?: Partial<Omit<TriadAutopilotPolicy, 'contextReuse'>> & {
    contextReuse?: Partial<TriadContextReusePolicy>
  }
  preferredProvider?: ProviderId
  preferredModelId?: string | null
  preferredEffort?: EffortLevel | null
  /** Effective permission of the launching context; anything but `read_only` auto-approves the run. */
  permissionMode?: PermissionMode
}

export interface TriadBlockerEscalation {
  id: string
  stepId: string
  stepTitle: string
  tier: PlanBlockerTier
  category: ParsedBlockerItem['category']
  title: string
  detail: string
  proposalMd?: string
  affectedFiles?: string[]
  suggestedOptions?: Array<{
    id: string
    label: string
    description?: string
    affectedFiles?: string[]
    risk?: 'low' | 'medium' | 'high'
    effort?: 'S' | 'M' | 'L'
  }>
  rootCause?: string
  recommendedOptionId?: string
  /** True while the lead is drafting a read-only Tier C proposal. */
  leadBriefing?: boolean
  /** `verify_triage`: tester found defects, lead triaged them and the fix needs user sign-off. */
  source?: 'verify_triage'
  /** verify_triage: implementer step that will receive the fix. */
  targetStepId?: string
  /** verify_triage: ACs to re-verify after the fix. */
  retestAcs?: string[]
  createdAt: number
}

export interface ResolveTriadBlockerInput {
  runId: string
  blockerId: string
  action: 'approve_patch' | 'apply_decision' | 'skip_step' | 'manual_takeover'
  decisionText?: string
  selectedOptionId?: string
  note?: string
}

export interface TeamQueuedBlocker {
  stepId: string
  message: string
  tier: PlanBlockerTier | null
  refs?: number[]
  assistantText: string
  enqueuedAt: number
}

export interface TriadAcceptanceOutcome {
  code: string
  status: 'passed' | 'failed' | 'limited'
  evidence: string
}

export interface TeamPlanStep {
  id: string
  order: number
  title: string
  description: string
  roleKey: string
  roleName: string
  workerHandle?: string
  capabilityTag?: TeamCapabilityTag
  teamSlot: TeamRoleSlot
  provider: ProviderId
  modelId: string | null
  effort: EffortLevel | null
  /** True when the user manually changed this step's CLI/model/effort on the TeamRun plan/board. */
  modelManuallyOverridden?: boolean
  dependsOn: string[]
  targetFiles: string[]
  interfaceContract?: string
  verifyCommands?: string[]
  acceptanceCriteria: string
  manualAction?: boolean
  manualInstruction?: string
  manualKind?: 'action' | 'user_input' | 'question'
  enabled: boolean
  status: TeamStepStatus
  roundCount?: number
  threadId: string | null
  workItemId?: string | null
  workItemStepId: string | null
  stepKind?: 'preflight' | 'implement' | 'verify'
  executionMode?: TurnExecutionMode
  outOfScope?: string
  smokeAcs?: string[]
  autoHealCount?: number
  lastBlockerHash?: string | null
  scopeViolationFiles?: string[]
  owner?: 'lead' | 'implementer'
  diffBaseline?: Record<string, { additions: number; deletions: number }> | null
  directiveNudgeCount?: number
  verifyGate?: 'pending' | 'approved' | 'deferred' | null
  forceAiVerify?: boolean
  takeover?: { active: boolean; startedAt: number; endedAt?: number } | null
  /** Files approved for this step via a Tier B patch; excluded from its scope guard. */
  scopeAllowExtra?: string[]
  /** Verify step only: ACs to re-run on the next round (failed + lead-marked affected). */
  retestAcs?: string[]
  /** Verify step only: whether retest items came from test failures or coordinator review rejection. */
  retestSource?: 'test' | 'review'
  summary: string
  error: string | null
  startedAt: number | null
  completedAt: number | null
  durationMs: number | null
  changedFiles: ChangedFileStat[]
  usage?: TeamTokenUsage
  gateResults?: TeamGateCheckResult[]
}

export interface TeamBoardMessage {
  id: string
  runId: string
  seq: number
  stepId: string | null
  fromRole: string
  toRole: string
  provider: ProviderId | null
  modelId: string | null
  kind:
    | 'plan'
    | 'brief'
    | 'update'
    | 'done'
    | 'review'
    | 'ask'
    | 'reject'
    | 'gate'
    | 'approval'
    | 'manual'
    | 'blocked'
    | 'heal'
    | 'error'
    | 'delivery'
  content: string
  refs?: number[]
  artifactFiles: string[]
  createdAt: number
}

export type GuidedTestCasesStatus = 'pending' | 'writing' | 'ready' | 'skipped' | 'failed'

export interface GuidedTestCasesState {
  status: GuidedTestCasesStatus
  threadId: string | null
  acceptPath: string | null
  testCasesMd: string | null
  summary: string
  error: string | null
  decidedAt: number | null
  completedAt: number | null
}

export type TeamRunNoticeKind = 'blocking' | 'completion' | 'failure'
export type TeamRunNoticeStatus = 'open' | 'resolved' | 'dismissed' | 'final'

export type TeamRunNoticeAction =
  | { type: 'awaiting_run' }
  | { type: 'approval'; requestId: string }
  | { type: 'blocker'; blockerId: string }
  | { type: 'manual'; stepId: string; manualKind: 'user_input' | 'question' | 'action' }
  | { type: 'budget' }

export interface TeamRunNoticeAdvice {
  status: 'queued' | 'running' | 'done' | 'failed' | 'skipped'
  userTurnId?: string
  assistantTurnId?: string
  /** 'no_source' | 'not_chat_thread' | 'thread_missing' | error message */
  reason?: string
  updatedAt: number
}

export interface TeamRunNotice {
  id: string
  key: string
  kind: TeamRunNoticeKind
  status: TeamRunNoticeStatus
  title: string
  bodyMd: string
  stepId: string | null
  roleLabel: string | null
  action?: TeamRunNoticeAction
  resolution?: string | null
  advice?: TeamRunNoticeAdvice
  createdAt: number
  resolvedAt?: number | null
}

export interface TeamTempPlanPaths {
  slug: string
  implPath: string
  testPath?: string | null
  contextPath?: string | null
  diffPath?: string | null
}

/** 采用的三文件计划。Studio 只读取，不复制、不改写、不清理。 */
export interface TeamAdoptedPlan {
  designPath: string | null
  implPath: string
  acceptPath: string | null
  /** 计划公布后用户又讨论过：冷读即使没有疑问，也要交给主控核对一次 */
  needsLeadCheck?: boolean
}

export interface StartWorkflowRunInput {
  projectId: string
  sourceThreadId?: string | null
  sourceTurnId?: string | null
  workflowMode: 'do' | 'team'
  prompt?: string
  flow?: 'auto' | 'from_plan' | 'from_req'
  testPolicy?: GuidedTestPolicyRequest
  preferredProvider?: ProviderId
  preferredModelId?: string | null
  preferredEffort?: EffortLevel | null
  permissionMode?: PermissionMode
}

export interface TeamRunRecord {
  id: string
  projectId: string
  sourceThreadId: string | null
  coordinatorThreadId: string | null
  coordinatorProvider: ProviderId
  coordinatorModelId: string | null
  coordinatorEffort: EffortLevel | null
  executionMode?: TeamExecutionMode
  costProfile?: TeamCostProfile
  workflowMode?: 'do' | 'team'
  tempPlanPaths?: TeamTempPlanPaths | null
  adoptedPlan?: TeamAdoptedPlan | null
  wfCheckpoint?: TeamWfCheckpoint | null
  wfQuestion?: { threadId: string; requestId: string; prompt: string } | null
  /** 用户已选择跳过测试或接受测试现状，后续修复不再触发测试验收 */
  wfTestsWaived?: boolean
  flowKind?: 'standard' | 'triad' | 'guided_plan'
  specPackageId?: string | null
  planStorageMode?: TeamPlanStorageMode
  guidedPlannerRole?: GuidedPlannerRole
  guidedPlannerThreadId?: string | null
  guidedPlanMarkdown?: string | null
  guidedPlanRevisionCount?: number
  guidedTestCases?: GuidedTestCasesState | null
  guidedFlow?: GuidedDevFlow
  guidedTestPolicy?: GuidedTestPolicy | null
  guidedTestPolicyRequest?: GuidedTestPolicyRequest
  guidedPhase?: GuidedPhase
  coldReadReport?: GuidedColdReadReport | null
  leadFreeze?: GuidedLeadFreeze | null
  frozenAt?: number | null
  guidedBundle?: GuidedBundlePaths | null
  complexity?: TeamTaskComplexity
  sharedContextPack?: string
  enableDeterministicGate?: boolean
  tokenBudgetSoftLimit?: number | null
  budgetPaused?: boolean
  coordinatorUsage?: TeamTokenUsage
  totalUsage?: TeamTokenUsage
  gateChecksSavedAiTurns?: number
  maxReviewRounds?: number
  reviewRoundCount?: number
  peerAskCount?: number
  dynamicRoster?: boolean
  triadBundle?: PlanBundlePaths | null
  autopilotPolicy?: TriadAutopilotPolicy
  activeBlocker?: TriadBlockerEscalation | null
  acceptanceOutcomes?: TriadAcceptanceOutcome[]
  leadThreadByUnit?: Record<string, string>
  /** Primary persistent threadId per roleKey (e.g. lead / implementer / tester). */
  roleThreads?: Record<string, string>
  /** All threads used by each roleKey (primary first, plus any concurrent overflow threads). */
  roleThreadHistory?: Record<string, string[]>
  /** Latest observed context occupancy per threadId for live role watermarks. */
  threadContextStats?: Record<string, TeamThreadContextStat>
  verifyOutcome?: 'verified' | 'unverified' | 'skipped_eco' | null
  directiveMissStats?: Array<{
    provider: ProviderId
    modelId: string | null
    misses: number
    recovered: number
  }>
  blockerQueue?: TeamQueuedBlocker[]
  approvalQueue?: TeamPendingApproval[]
  notices?: TeamRunNotice[]
  userPrompt: string
  title: string
  summary: string
  kind: WorkItemKind
  priority: WorkItemPriority
  status: TeamRunStatus
  steps: TeamPlanStep[]
  boardMessages: TeamBoardMessage[]
  pendingApproval: TeamPendingApproval | null
  planId: string | null
  workItemId: string | null
  baseCommit: string | null
  finalCommit: string | null
  changedFiles: ChangedFileStat[]
  error: string | null
  createdAt: number
  startedAt: number | null
  completedAt: number | null
  updatedAt: number
}

export interface ProjectChangeLogRecord {
  id: string
  projectId: string
  runId: string | null
  workItemId: string | null
  planId: string | null
  sourceThreadId: string | null
  kind: WorkItemKind
  title: string
  summary: string
  rolesUsed: Array<{
    roleKey: string
    roleName: string
    provider: ProviderId
    modelId: string | null
  }>
  changedFiles: ChangedFileStat[]
  baseCommit: string | null
  commitHash: string | null
  durationMs: number | null
  costProfile?: TeamCostProfile
  totalUsage?: TeamTokenUsage
  completedAt: number
}

export interface RecordQuickDeliveryInput {
  projectId: string
  title: string
  summary?: string
  kind?: WorkItemKind
  sourceThreadId?: string | null
}

export interface RecordQuickDeliveryResult {
  workItem: WorkItemRecord
  changeLog: ProjectChangeLogRecord
}

export interface StartTeamPlanningInput {
  projectId: string
  sourceThreadId?: string | null
  prompt: string
  workItemId?: string | null
  preferredProvider?: ProviderId
  preferredModelId?: string | null
  preferredEffort?: EffortLevel | null
  executionMode?: TeamExecutionMode
  costProfile?: TeamCostProfile
  maxReviewRounds?: number
  /** Effective permission of the launching context; anything but `read_only` auto-approves the run. */
  permissionMode?: PermissionMode
}

export interface StartGuidedDevInput {
  projectId: string
  sourceThreadId?: string | null
  sourceTurnId?: string | null
  flow?: 'auto' | 'from_plan' | 'from_req'
  testPolicy?: GuidedTestPolicyRequest
  supplement?: string
  plannerRole?: GuidedPlannerRole
  executionMode?: TeamExecutionMode
  costProfile?: TeamCostProfile
  preferredProvider?: ProviderId
  preferredModelId?: string | null
  preferredEffort?: EffortLevel | null
}

export interface ReviseGuidedPlanInput {
  runId: string
  feedback: string
}

export interface StartGuidedPlanRunInput {
  projectId: string
  sourceThreadId?: string | null
  sourceTurnId?: string | null
  title?: string
  requirementsMd?: string
  planMarkdown: string
  specPackageId?: string | null
  executionMode?: TeamExecutionMode
  costProfile?: TeamCostProfile
  permissionMode?: PermissionMode
  preferredProvider?: ProviderId
  preferredModelId?: string | null
  preferredEffort?: EffortLevel | null
}

export interface RespondGuidedTestCasesInput {
  runId: string
  decision: 'write' | 'skip'
  note?: string
}

export interface UpdateTeamStepPatch {
  title?: string
  description?: string
  roleKey?: string
  roleName?: string
  workerHandle?: string
  capabilityTag?: TeamCapabilityTag
  teamSlot?: TeamRoleSlot
  provider?: ProviderId
  modelId?: string | null
  effort?: EffortLevel | null
  targetFiles?: string[]
  manualAction?: boolean
  manualInstruction?: string
  manualKind?: 'action' | 'user_input' | 'question'
  enabled?: boolean
}

export interface SwitchTeamStepModelInput {
  runId: string
  stepId: string
  provider: ProviderId
  modelId: string | null
  effort?: EffortLevel | null
  resume?: boolean
}

export interface PostTeamBoardMessageInput {
  runId: string
  content: string
  targetHandle?: string | null
}

export interface ResolveTeamApprovalInput {
  runId: string
  requestId: string
  optionId: string
  note?: string
}

export interface CompleteTeamManualStepInput {
  runId: string
  stepId: string
  note?: string
}

export interface TakeoverTeamStepInput {
  runId: string
  stepId: string
}

export interface HandbackTeamStepInput {
  runId: string
  stepId: string
  mode: 'mark_done' | 'resume'
  note?: string
}

export type TeamStreamEvent =
  | { type: 'team.run_updated'; run: TeamRunRecord }
  | { type: 'team.run_deleted'; projectId: string; runId: string }
  | { type: 'team.roles_updated'; projectId: string; configs: TeamRoleConfig[] }
  | { type: 'team.project_settings_updated'; settings: TeamProjectSettings }
  | {
      type: 'team.notice_posted'
      runId: string
      noticeId: string
      sourceThreadId: string | null
      kind: TeamRunNoticeKind
      title: string
      body: string
    }
  | {
      type: 'team.focus_run'
      runId: string
      stepId?: string | null
      threadId?: string | null
      noticeId?: string | null
    }
  | { type: 'team.changelog_added'; entry: ProjectChangeLogRecord }

export interface WorkbenchApi {
  bootstrap(): Promise<WorkbenchBootstrapData>

  // Projects
  pickProjectFolder(): Promise<ProjectRecord | null>
  addProject(rootPath: string, name?: string): Promise<ProjectRecord>
  removeProject(projectId: string): Promise<void>
  openInFinder(targetPath: string): Promise<void>
  setProjectPreference(input: {
    projectId: string
    provider: ProviderId
    modelId: string | null
    effort: EffortLevel | null
    permissionMode?: PermissionMode
  }): Promise<ProjectPreference>
  updateProjectSettings(projectId: string, settingsJson: string): Promise<ProjectRecord | null>

  // Threads
  listThreads(projectId?: string | null): Promise<ThreadRecord[]>
  createThread(input?: {
    projectId?: string | null
    title?: string
    provider?: ProviderId
    modelId?: string | null
    effort?: EffortLevel | null
    permissionMode?: PermissionMode
    workItemId?: string | null
    threadKind?: ThreadKind
  }): Promise<ThreadRecord>
  moveThreadToProject(threadId: string, projectId: string | null): Promise<ThreadRecord | null>
  updateThreadSelection(
    threadId: string,
    selection: {
      provider: ProviderId
      modelId: string | null
      effort: EffortLevel | null
      permissionMode?: PermissionMode
    }
  ): Promise<ThreadRecord | null>
  renameThread(threadId: string, title: string): Promise<ThreadRecord | null>
  pinThread(threadId: string, pinned: boolean): Promise<ThreadRecord | null>
  deleteThread(threadId: string): Promise<void>
  clearThreadContext(threadId: string): Promise<ClearThreadContextResult>
  getThreadTranscript(threadId: string): Promise<ThreadTranscript | null>

  // Chat streaming
  sendTurn(input: SendTurnInput): Promise<{ userTurnId: string; assistantTurnId: string }>
  submitMessage(input: SubmitMessageInput): Promise<void>
  warmupChat(provider: ProviderId, projectId: string | null): Promise<void>
  changeQueuedMessage(input: ChangeQueuedMessageInput): Promise<void>
  forkThread(threadId: string, assistantTurnId?: string): Promise<ThreadRecord>
  stopTurn(threadId: string): Promise<void>
  /** Stop one background task (e.g. a subagent) of the thread's running turn. */
  stopBackgroundTask(input: StopBackgroundTaskInput): Promise<boolean>
  resolveApproval(input: ResolveApprovalInput): Promise<boolean>
  resolveQuestion(input: ResolveQuestionInput): Promise<boolean>
  reportActiveThread(threadId: string | null): void
  onFocusThread(listener: (threadId: string) => void): () => void
  onEngineEvent(listener: (event: EngineStreamEvent) => void): () => void

  // Providers & models
  probeProviders(forceRefresh?: boolean): Promise<ProviderProbeInfo[]>
  listProviderModels(providerId: ProviderId, cwd?: string): Promise<ModelOption[]>
  listSlashCommands(providerId: ProviderId, cwd?: string): Promise<SlashCommandItem[]>
  getSubscriptionQuotas(options?: {
    forceRefresh?: boolean
    providerId?: ProviderId
  }): Promise<SubscriptionQuotaSnapshot>
  onQuotaUpdated(listener: (snapshot: SubscriptionQuotaSnapshot) => void): () => void

  // Lightweight Git (branches, status, diffs & commit history — zero worktrees)
  getGitStatus(projectPath: string): Promise<GitStatusSummary>
  listGitBranches(projectPath: string): Promise<GitBranchEntry[]>
  checkoutGitBranch(projectPath: string, branch: string): Promise<{ ok: boolean; error?: string }>
  getGitDiff(projectPath: string, filePath?: string): Promise<string>
  listGitCommits(projectPath: string, limit?: number): Promise<GitCommitEntry[]>
  getGitCommitFiles(projectPath: string, hash: string): Promise<GitCommitFileChange[]>
  getGitCommitDiff(projectPath: string, hash: string, filePath?: string): Promise<string>
  commitProjectChanges(
    projectPath: string,
    message: string
  ): Promise<{ ok: boolean; commitHash?: string; error?: string }>

  // Project files & multi-type viewer
  searchProjectFiles(projectPath: string, query: string): Promise<ProjectFileEntry[]>
  listDirectory(
    projectPath: string,
    relativeDir?: string,
    includeHidden?: boolean
  ): Promise<DirectoryEntry[]>
  readFilePreview(projectPath: string, relativePath: string): Promise<FilePreviewData>
  resolveChatFilePath(
    rawTarget: string,
    projectRoot?: string | null,
    hints?: import('./chat-path-resolution').ChatPathResolveHints | null
  ): Promise<ResolvedChatPath>
  readLocalFilePreview(
    absolutePath: string,
    projectRoot?: string | null
  ): Promise<FilePreviewData>
  getPathForFile(file: Blob): string
  readClipboardCopiedFiles(): Promise<string[]>
  readClipboardImage?(): Promise<ChatAttachment | null>
  resolveLocalFileAttachments(
    paths: string[],
    projectRoot?: string | null
  ): Promise<ChatAttachment[]>

  // Plans & Bidirectional Markdown Sync
  listPlans(projectId: string): Promise<PlanRecord[]>
  createPlan(input: CreatePlanInput): Promise<PlanRecord>
  updatePlan(planId: string, patch: UpdatePlanPatch): Promise<PlanRecord | null>
  deletePlan(planId: string): Promise<void>
  discoverPlanFiles(
    projectId: string,
    options?: { includeArchived?: boolean }
  ): Promise<CandidatePlanFile[]>
  previewPlanFile(projectId: string, relPath: string): Promise<ParsedPlanDocument>
  importPlanFile(
    projectId: string,
    relPath: string,
    options?: { title?: string; activate?: boolean; syncSpecPackage?: boolean }
  ): Promise<PlanSyncResult>
  syncPlanFile(projectId: string, planId: string): Promise<PlanSyncResult>
  inspectPlanBundle(projectId: string, planId: string): Promise<PlanBundleInspection | null>
  pickPlanMarkdownFile(projectId: string): Promise<string | null>

  // Work Items, Steps & Entity Links
  listWorkItems(projectId: string, filter?: WorkItemFilter): Promise<WorkItemRecord[]>
  getWorkItem(workItemId: string): Promise<WorkItemRecord | null>
  createWorkItem(input: CreateWorkItemInput): Promise<WorkItemRecord>
  updateWorkItem(workItemId: string, patch: UpdateWorkItemPatch): Promise<WorkItemRecord | null>
  deleteWorkItem(workItemId: string): Promise<void>
  reorderWorkItems(projectId: string, updates: ReorderWorkItemEntry[]): Promise<WorkItemRecord[]>
  createWorkItemStep(input: CreateWorkItemStepInput): Promise<WorkItemStepRecord>
  updateWorkItemStep(
    stepId: string,
    patch: UpdateWorkItemStepPatch
  ): Promise<WorkItemStepRecord | null>
  deleteWorkItemStep(stepId: string): Promise<void>
  listEntityLinks(projectId: string, filter?: EntityLinkFilter): Promise<EntityLinkRecord[]>
  createEntityLink(input: CreateEntityLinkInput): Promise<EntityLinkRecord>
  deleteEntityLink(id: string): Promise<void>

  // Prototypes & Revisions
  listPrototypes(projectId: string): Promise<PrototypeRecord[]>
  getPrototype(prototypeId: string): Promise<PrototypeRecord | null>
  createPrototype(input: CreatePrototypeInput): Promise<PrototypeRecord>
  updatePrototype(
    prototypeId: string,
    patch: UpdatePrototypePatch
  ): Promise<PrototypeRecord | null>
  deletePrototype(prototypeId: string): Promise<void>
  listPrototypeRevisions(prototypeId: string): Promise<PrototypeRevisionRecord[]>
  createPrototypeRevision(input: CreatePrototypeRevisionInput): Promise<PrototypeRevisionRecord>
  exportPrototypeHtml(input: ExportPrototypeHtmlInput): Promise<ExportPrototypeHtmlResult>
  getPrototypeShareState(prototypeId: string): Promise<PrototypeShareState>
  updatePrototypeShare(
    prototypeId: string,
    input: UpdatePrototypeShareInput
  ): Promise<PrototypeShareState>
  stopPrototypeShare(prototypeId: string): Promise<PrototypeShareState>
  openPrototypeLocalPreview(
    prototypeId: string,
    screenId?: string | null
  ): Promise<PrototypeShareState>

  // Task Execution Loop & Work Sync Push Events
  checkConcurrentWorkExecution(
    projectId: string,
    excludeWorkItemId?: string
  ): Promise<WorkItemRecord | null>
  launchWorkItemExecution(
    input: LaunchWorkItemExecutionInput
  ): Promise<LaunchWorkItemExecutionResult>
  acceptWorkItem(input: AcceptWorkItemInput): Promise<AcceptWorkItemResult>
  rejectWorkItem(input: RejectWorkItemInput): Promise<LaunchWorkItemExecutionResult>
  onWorkEvent(listener: (event: WorkSyncEvent) => void): () => void

  // Project Management (Milestones, Roles, Spec Packages & Portfolio)
  getPortfolioSummary(projectId?: string): Promise<ProjectPortfolioSummary>
  listMilestones(projectId: string): Promise<ProjectMilestoneRecord[]>
  getMilestone(milestoneId: string): Promise<ProjectMilestoneRecord | null>
  createMilestone(input: CreateMilestoneInput): Promise<ProjectMilestoneRecord>
  updateMilestone(
    milestoneId: string,
    patch: UpdateMilestonePatch
  ): Promise<ProjectMilestoneRecord | null>
  deleteMilestone(milestoneId: string): Promise<void>
  listProjectRoles(projectId: string): Promise<ProjectRoleRecord[]>
  ensureDefaultProjectRoles(projectId: string): Promise<ProjectRoleRecord[]>
  upsertProjectRole(input: UpsertProjectRoleInput): Promise<ProjectRoleRecord>
  updateProjectRole(
    roleId: string,
    patch: UpdateProjectRolePatch
  ): Promise<ProjectRoleRecord | null>
  deleteProjectRole(roleId: string): Promise<void>
  listSpecPackages(projectId: string, filter?: SpecPackageFilter): Promise<SpecPackageRecord[]>
  getSpecPackage(specPackageId: string): Promise<SpecPackageRecord | null>
  createSpecPackage(input: CreateSpecPackageInput): Promise<SpecPackageRecord>
  updateSpecPackage(
    specPackageId: string,
    patch: UpdateSpecPackagePatch
  ): Promise<SpecPackageRecord | null>
  deleteSpecPackage(specPackageId: string): Promise<void>
  generateSpecPackageDocs(input: PmGenerateSpecPackInput): Promise<PmGenerateSpecPackResult>
  decomposeSpecPackage(input: PmDecomposeSpecPackInput): Promise<PmDecomposeSpecPackResult>
  signoffSpecPackage(input: PmSignoffSpecPackInput): Promise<SpecPackageRecord | null>
  archiveSpecPackage(input: PmArchiveSpecPackInput): Promise<PmArchiveSpecPackResult>
  onPmEvent(listener: (event: PmSyncEvent) => void): () => void

  // Multi-BOT Command Center (Bots, Messages, Escalations, Simulator, Patrol & Channels)
  listBots(filter?: BotFilter): Promise<BotRecord[]>
  getBot(botId: string): Promise<BotRecord | null>
  createBot(input: CreateBotInput): Promise<BotRecord>
  updateBot(botId: string, patch: UpdateBotPatch): Promise<BotRecord | null>
  deleteBot(botId: string): Promise<void>
  setBotStatus(botId: string, status: BotStatus): Promise<BotRecord | null>
  testBotChannel(botId: string): Promise<BotChannelTestResult>
  getBotWebhookInfo(botId?: string): Promise<BotWebhookInfo>
  listBotMessages(filter?: BotMessageFilter): Promise<BotMessageRecord[]>
  simulateBotInbound(input: SimulateBotInboundInput): Promise<SimulateBotInboundResult>
  runBotPatrol(botId: string): Promise<RunBotPatrolResult>
  listBotEscalations(filter?: BotEscalationFilter): Promise<BotEscalationRecord[]>
  countPendingBotEscalations(projectId?: string | null): Promise<number>
  resolveBotEscalation(input: ResolveBotEscalationInput): Promise<ResolveBotEscalationResult>
  onBotEvent(listener: (event: BotStreamEvent) => void): () => void

  // Cross-CLI /team Multi-Agent Collaboration & Project Delivery Changelog
  getTeamProjectSettings(projectId: string): Promise<TeamProjectSettings>
  updateTeamProjectSettings(input: UpdateTeamProjectSettingsInput): Promise<TeamProjectSettings>
  listTeamRoleConfigs(projectId: string): Promise<TeamRoleConfig[]>
  upsertTeamRoleConfig(input: UpsertTeamRoleConfigInput): Promise<TeamRoleConfig>
  applyDefaultTeamPreset(projectId: string): Promise<{
    roles: ProjectRoleRecord[]
    configs: TeamRoleConfig[]
  }>
  listTeamRuns(projectId?: string | null, sourceThreadId?: string | null): Promise<TeamRunRecord[]>
  getTeamRun(runId: string): Promise<TeamRunRecord | null>
  startTeamPlanning(input: StartTeamPlanningInput): Promise<TeamRunRecord>
  startTriadAutopilot(input: StartTriadAutopilotInput): Promise<TeamRunRecord>
  startGuidedDev(input: StartGuidedDevInput): Promise<TeamRunRecord>
  startWorkflowRun(input: StartWorkflowRunInput): Promise<TeamRunRecord>
  reviseGuidedPlan(input: ReviseGuidedPlanInput): Promise<TeamRunRecord | null>
  startGuidedPlanRun(input: StartGuidedPlanRunInput): Promise<TeamRunRecord>
  respondGuidedTestCases(input: RespondGuidedTestCasesInput): Promise<TeamRunRecord | null>
  resolveTriadBlocker(input: ResolveTriadBlockerInput): Promise<TeamRunRecord | null>
  updateTeamPlanStep(
    runId: string,
    stepId: string,
    patch: UpdateTeamStepPatch
  ): Promise<TeamRunRecord | null>
  switchTeamStepModel(input: SwitchTeamStepModelInput): Promise<TeamRunRecord | null>
  postTeamBoardMessage(input: PostTeamBoardMessageInput): Promise<TeamRunRecord | null>
  approveAndRunTeamPlan(runId: string): Promise<TeamRunRecord | null>
  cancelTeamRun(runId: string): Promise<TeamRunRecord | null>
  deleteTeamRun(runId: string): Promise<void>
  resolveTeamApproval(input: ResolveTeamApprovalInput): Promise<boolean>
  completeTeamManualStep(input: CompleteTeamManualStepInput): Promise<TeamRunRecord | null>
  takeoverTeamStep(input: TakeoverTeamStepInput): Promise<TeamRunRecord | null>
  handbackTeamStep(input: HandbackTeamStepInput): Promise<TeamRunRecord | null>
  requestTeamRunAdvice(runId: string): Promise<TeamRunRecord | null>
  listProjectChangeLogs(projectId?: string | null): Promise<ProjectChangeLogRecord[]>
  recordQuickDelivery(input: RecordQuickDeliveryInput): Promise<RecordQuickDeliveryResult>
  onTeamEvent(listener: (event: TeamStreamEvent) => void): () => void

  // On-demand Rust PTY Terminal
  terminalCreate(input: {
    sessionId: string
    cwd: string
    cols: number
    rows: number
  }): Promise<{ ok: boolean; snapshotAnsi?: string; error?: string }>
  terminalWrite(sessionId: string, data: string): Promise<void>
  terminalResize(sessionId: string, cols: number, rows: number): Promise<void>
  terminalKill(sessionId: string): Promise<void>
  terminalClear(sessionId: string): Promise<void>
  onTerminalEvent(listener: (event: TerminalStreamEvent) => void): () => void

  // Settings & external links
  getAppSettings(): Promise<AppSettings>
  updateAppSettings(patch: Partial<AppSettings>): Promise<AppSettings>
  openExternal(url: string): Promise<void>
  openLocalPath(absolutePath: string): Promise<{ ok: boolean; error?: string }>
  saveMarkdown(title: string, content: string): Promise<{ canceled: boolean }>
  launchCliInstallInTerminal(providerId: ProviderId): Promise<{
    ok: boolean
    launched: boolean
    command: string | null
    error?: string
  }>

  // App Version Management, Auto-Update & Release Changelog
  getUpdateState(): Promise<AppUpdateState>
  checkForUpdates(): Promise<AppUpdateState>
  downloadUpdate(): Promise<AppUpdateState>
  quitAndInstallUpdate(): Promise<{ ok: boolean; error?: string }>
  listReleaseNotes(forceRefresh?: boolean): Promise<ReleaseNoteEntry[]>
  updateUpdaterPreferences(patch: AppUpdatePreferencesPatch): Promise<AppUpdateState>
  onUpdateState(listener: (state: AppUpdateState) => void): () => void
}
