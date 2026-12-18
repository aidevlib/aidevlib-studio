import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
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
  EffortLevel,
  EngineStreamEvent,
  EntityLinkRecord,
  ModelOption,
  PermissionMode,
  PlanRecord,
  ProjectRecord,
  ProjectRoleRecord,
  ProviderId,
  ProviderProbeInfo,
  ResolveApprovalInput,
  ResolveQuestionInput,
  SendTurnInput,
  SpecPackageRecord,
  SpecPackageStage,
  ThreadKind,
  ThreadRecord,
  ThreadTranscript,
  TurnExecutionMode,
  TurnRecord,
  TurnUsage,
  UpdatePlanPatch,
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
import { buildSpawnEnv } from '@aidevlib/agent-chat-engine'
import type {
  CompleteTeamManualStepInput,
  GuidedPlannerRole,
  GuidedTestCasesState,
  HandbackTeamStepInput,
  TakeoverTeamStepInput,
  TeamQueuedBlocker,
  ParsedPlanDocument,
  PlanBlockerTier,
  PmSyncEvent,
  PostTeamBoardMessageInput,
  ProjectChangeLogRecord,
  RecordQuickDeliveryInput,
  RecordQuickDeliveryResult,
  ResolveTeamApprovalInput,
  ResolveTriadBlockerInput,
  RespondGuidedTestCasesInput,
  ReviseGuidedPlanInput,
  StartGuidedDevInput,
  StartGuidedPlanRunInput,
  StartTeamPlanningInput,
  StartTriadAutopilotInput,
  SwitchTeamStepModelInput,
  TeamBoardMessage,
  TeamCapabilityTag,
  TeamCostProfile,
  TeamExecutionMode,
  TeamGateCheckResult,
  TeamPendingApproval,
  TeamPlanStep,
  TeamPlanStorageMode,
  TeamProjectSettings,
  TeamRoleConfig,
  TeamRoleSlot,
  TeamRunRecord,
  TeamStreamEvent,
  TeamTaskComplexity,
  TeamThreadContextStat,
  TeamTokenUsage,
  TriadAcceptanceOutcome,
  TriadAutopilotPolicy,
  TriadBlockerEscalation,
  TriadContextReusePolicy,
  UpdateTeamProjectSettingsInput,
  UpdateTeamStepPatch,
  UpsertTeamRoleConfigInput,
  WorkSyncEvent
} from '../../shared/ipc-contract'
import { classifyBlockerTier, parsePlanBundle } from './plan-importer'
import {
  allocateGuidedPlanBundlePaths,
  buildGuidedCoordinatorTestCasesPrompt,
  buildGuidedDevPlanPrompt,
  buildGuidedImplMarkdown,
  buildGuidedPlanRevisionPrompt,
  buildGuidedSpecMarkdown,
  extractConversationRequirementsDigest,
  extractGuidedPlanMetadata,
  formatGuidedAcceptMarkdown,
  inferPriorityFromPrompt,
  inferWorkItemKindFromPrompt,
  writeGuidedPlanFile
} from './guided-plan-helper'
import { resolveEffectiveRolesForProject } from './role-selection-resolver'
import {
  TeamCollabStore,
  inferDefaultTeamRoleSlot,
  inferDefaultWriteScope
} from './team-collab-store'

export { inferPriorityFromPrompt, inferWorkItemKindFromPrompt }

export interface TeamOrchestratorEngine {
  onEvent(listener: (event: EngineStreamEvent) => void): () => void
  getProject(projectId: string): ProjectRecord | null
  getEffectiveProjectPreference(projectId: string | null): {
    provider: ProviderId
    modelId: string | null
    effort: EffortLevel | null
    permissionMode?: PermissionMode
  }
  getAppSettings(): AppSettings
  probeProviders?(forceRefresh?: boolean): Promise<ProviderProbeInfo[]>
  listProviderModels?(providerId: ProviderId, cwd?: string): Promise<ModelOption[]>
  listProjectRoles(projectId: string): ProjectRoleRecord[]
  ensureDefaultProjectRoles(projectId: string): ProjectRoleRecord[]
  upsertProjectRole(input: UpsertProjectRoleInput): ProjectRoleRecord
  deleteProjectRole(roleId: string): void
  createPlan(input: CreatePlanInput): PlanRecord
  getPlan?(planId: string): PlanRecord | null
  updatePlan?(planId: string, patch: UpdatePlanPatch): PlanRecord | null
  listSpecPackages?(projectId: string): SpecPackageRecord[]
  getSpecPackage?(specPackageId: string): SpecPackageRecord | null
  createSpecPackage?(input: CreateSpecPackageInput): SpecPackageRecord
  updateSpecPackage?(
    specPackageId: string,
    patch: UpdateSpecPackagePatch
  ): SpecPackageRecord | null
  createWorkItem(input: CreateWorkItemInput): WorkItemRecord
  getWorkItem(workItemId: string): WorkItemRecord | null
  listWorkItems?(projectId: string, filter?: WorkItemFilter): WorkItemRecord[]
  updateWorkItem(workItemId: string, patch: UpdateWorkItemPatch): WorkItemRecord | null
  createWorkItemStep(input: CreateWorkItemStepInput): WorkItemStepRecord
  updateWorkItemStep(
    stepId: string,
    patch: UpdateWorkItemStepPatch
  ): WorkItemStepRecord | null
  createEntityLink(input: CreateEntityLinkInput): EntityLinkRecord
  createThread(input?: {
    projectId?: string | null
    title?: string
    provider?: ProviderId
    modelId?: string | null
    effort?: EffortLevel | null
    permissionMode?: PermissionMode
    workItemId?: string | null
    threadKind?: ThreadKind
  }): ThreadRecord
  getThread(threadId: string): ThreadRecord | null
  getThreadTranscript(threadId: string): ThreadTranscript | null
  updateThreadSelection?(
    threadId: string,
    selection: { provider: ProviderId; modelId: string | null; effort: EffortLevel | null },
    options?: { persistPreference?: boolean }
  ): ThreadRecord | null | Promise<ThreadRecord | null>
  sendTurn(input: SendTurnInput): Promise<{ userTurnId: string; assistantTurnId: string }>
  stopTurn(threadId: string): Promise<void>
  resolveApproval(input: ResolveApprovalInput): boolean | Promise<boolean>
  resolveQuestion?(input: ResolveQuestionInput): boolean | Promise<boolean>
  clearThreadContext?(threadId: string): Promise<ClearThreadContextResult>
}

export interface TeamOrchestratorGitService {
  getHeadCommit(projectRoot: string): Promise<string | null>
  getWorkingDiffStats(projectRoot: string, baseCommit?: string | null): Promise<ChangedFileStat[]>
  getWorkingDiffPatch?(
    projectRoot: string,
    baseCommit: string | null,
    files: readonly string[],
    maxLines: number
  ): Promise<string>
}

export type TeamCommandRunner = (
  cwd: string,
  command: string,
  timeoutMs?: number
) => Promise<{ exitCode: number; output: string; durationMs: number }>

export interface TeamAttentionNotice {
  run: TeamRunRecord
  key: string
  title: string
  body: string
  stepId: string | null
}

export interface TeamOrchestratorPlanSyncService {
  syncPlanFromFile(projectId: string, planId: string): Promise<unknown>
  writeWorkItemStatusToFile(input: {
    projectId: string
    planId: string
    workItemId: string
    status: WorkItemStatus
  }): Promise<unknown>
  writeAcceptanceEvidenceToFile?(
    projectId: string,
    planId: string,
    outcomes: readonly TriadAcceptanceOutcome[]
  ): Promise<{ updatedCount: number; acceptPath: string | null }>
}

export interface TeamOrchestratorOptions {
  engine: TeamOrchestratorEngine
  store: TeamCollabStore
  gitService: TeamOrchestratorGitService
  planSyncService?: TeamOrchestratorPlanSyncService
  commandRunner?: TeamCommandRunner
  onTeamEvent: (event: TeamStreamEvent) => void
  onWorkEvent: (event: WorkSyncEvent) => void
  onPmEvent?: (event: PmSyncEvent) => void
  /** Called once per newly-appearing "needs human" item (approval, Tier C, manual, budget, run end). */
  onAttention?: (notice: TeamAttentionNotice) => void
  /** Injectable clock for deterministic tests. */
  now?: () => number
}

interface EffectiveTeamRole {
  roleKey: string
  name: string
  teamSlot: TeamRoleSlot
  provider: ProviderId
  modelId: string | null
  effort: EffortLevel | null
  writeScope: string
  approvalPolicy: TeamRoleConfig['approvalPolicy']
  responsibilitiesMd: string
  enabledForTeam: boolean
}

interface ParsedTeamPlanPayload {
  title: string
  summary: string
  kind: WorkItemKind
  priority: WorkItemPriority
  complexity?: TeamTaskComplexity
  sharedContextPack?: string
  steps: Array<{
    id?: string
    title: string
    description: string
    workerHandle?: string
    roleName?: string
    roleKey?: string
    capabilityTag?: TeamCapabilityTag
    teamSlot?: TeamRoleSlot
    dependsOn?: string[]
    targetFiles?: string[]
    interfaceContract?: string
    verifyCommands?: string[]
    acceptanceCriteria?: string
    manualAction?: boolean
    manualInstruction?: string
  }>
}

export interface ParsedBoardDirective {
  kind: 'ask' | 'handoff' | 'reject' | 'done' | 'blocked' | 'need_input'
  targetHandle: string | null
  message: string
  refs: number[]
  blockerTier?: PlanBlockerTier
}

export const DEFAULT_TRIAD_CONTEXT_REUSE: TriadContextReusePolicy = {
  cacheIdleTtlSec: 300,
  maxReuseContextTokens: 40_000,
  reworkDiffMaxLines: 200
}

export const DEFAULT_TRIAD_AUTOPILOT_POLICY: TriadAutopilotPolicy = {
  autoHealTierA: true,
  requireTierBApproval: true,
  runPreflight: false,
  maxAutoHealPerStep: 2,
  maxReviewRounds: 2,
  enforceFileScopeGuard: true,
  tokenBudgetSoftLimit: null,
  confirmBeforeVerify: true,
  strictDirectives: true,
  maxDirectiveNudges: 1,
  leadBriefTierC: true,
  verifyAccess: 'run_commands',
  singleImplementer: true,
  contextReuse: DEFAULT_TRIAD_CONTEXT_REUSE
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(min, Math.min(max, Math.round(value)))
}

export type TriadAutopilotPolicyInput = Partial<Omit<TriadAutopilotPolicy, 'contextReuse'>> & {
  contextReuse?: Partial<TriadContextReusePolicy>
}

export function normalizeTriadAutopilotPolicy(
  partial?: TriadAutopilotPolicyInput
): TriadAutopilotPolicy {
  const maxHeal =
    typeof partial?.maxAutoHealPerStep === 'number' && Number.isFinite(partial.maxAutoHealPerStep)
      ? Math.max(1, Math.min(5, Math.round(partial.maxAutoHealPerStep)))
      : DEFAULT_TRIAD_AUTOPILOT_POLICY.maxAutoHealPerStep
  const maxReview =
    typeof partial?.maxReviewRounds === 'number' && Number.isFinite(partial.maxReviewRounds)
      ? Math.max(1, Math.min(5, Math.round(partial.maxReviewRounds)))
      : DEFAULT_TRIAD_AUTOPILOT_POLICY.maxReviewRounds
  const budget =
    partial?.tokenBudgetSoftLimit !== undefined
      ? partial.tokenBudgetSoftLimit !== null && Number.isFinite(partial.tokenBudgetSoftLimit)
        ? Math.max(10_000, Math.round(partial.tokenBudgetSoftLimit))
        : null
      : DEFAULT_TRIAD_AUTOPILOT_POLICY.tokenBudgetSoftLimit

  return {
    autoHealTierA: partial?.autoHealTierA ?? DEFAULT_TRIAD_AUTOPILOT_POLICY.autoHealTierA,
    requireTierBApproval:
      partial?.requireTierBApproval ?? DEFAULT_TRIAD_AUTOPILOT_POLICY.requireTierBApproval,
    runPreflight: partial?.runPreflight ?? DEFAULT_TRIAD_AUTOPILOT_POLICY.runPreflight,
    maxAutoHealPerStep: maxHeal,
    maxReviewRounds: maxReview,
    enforceFileScopeGuard:
      partial?.enforceFileScopeGuard ?? DEFAULT_TRIAD_AUTOPILOT_POLICY.enforceFileScopeGuard,
    tokenBudgetSoftLimit: budget,
    confirmBeforeVerify:
      partial?.confirmBeforeVerify ?? DEFAULT_TRIAD_AUTOPILOT_POLICY.confirmBeforeVerify,
    strictDirectives: partial?.strictDirectives ?? DEFAULT_TRIAD_AUTOPILOT_POLICY.strictDirectives,
    maxDirectiveNudges: clampInt(
      partial?.maxDirectiveNudges,
      0,
      2,
      DEFAULT_TRIAD_AUTOPILOT_POLICY.maxDirectiveNudges
    ),
    leadBriefTierC: partial?.leadBriefTierC ?? DEFAULT_TRIAD_AUTOPILOT_POLICY.leadBriefTierC,
    verifyAccess:
      partial?.verifyAccess === 'run_commands' || partial?.verifyAccess === 'read_only'
        ? partial.verifyAccess
        : DEFAULT_TRIAD_AUTOPILOT_POLICY.verifyAccess,
    singleImplementer:
      partial?.singleImplementer ?? DEFAULT_TRIAD_AUTOPILOT_POLICY.singleImplementer,
    contextReuse: {
      cacheIdleTtlSec: clampInt(
        partial?.contextReuse?.cacheIdleTtlSec,
        30,
        3600,
        DEFAULT_TRIAD_CONTEXT_REUSE.cacheIdleTtlSec
      ),
      maxReuseContextTokens: clampInt(
        partial?.contextReuse?.maxReuseContextTokens,
        5_000,
        400_000,
        DEFAULT_TRIAD_CONTEXT_REUSE.maxReuseContextTokens
      ),
      reworkDiffMaxLines: clampInt(
        partial?.contextReuse?.reworkDiffMaxLines,
        0,
        1000,
        DEFAULT_TRIAD_CONTEXT_REUSE.reworkDiffMaxLines
      )
    }
  }
}

interface ActiveThreadTrack {
  runId: string
  phase:
    | 'planning'
    | 'step'
    | 'lead_tier_a_heal'
    | 'lead_tier_b_plan'
    | 'lead_tier_b_patch'
    | 'lead_tier_c_brief'
    | 'lead_tier_c_revise'
    | 'lead_verify_triage'
    | 'guided_planning'
    | 'guided_test_cases'
  stepId?: string
  /** lead_verify_triage: implementer step that will receive the fix. */
  targetStepId?: string
  unitKey?: string
  turnId?: string
  mode?: 'work' | 'peer_reply'
  replyToStepId?: string
  replyToSeq?: number
  blockerId?: string
  blockerSummary?: string
  blockerDetail?: string
  accumulatedText: string
}

const MAX_AGENTS_MD_CHARS = 2400
const DEFAULT_MAX_REVIEW_ROUNDS = 3
const MAX_PEER_ASK_ROUNDS = 6

const VALID_CAPABILITY_TAGS = new Set<TeamCapabilityTag>([
  'planning',
  'frontend',
  'backend',
  'fullstack',
  'testing',
  'review',
  'docs',
  'research'
])

export function extractInlineTeamFlags(prompt: string): {
  cleanedPrompt: string
  executionMode?: TeamExecutionMode
  costProfile?: TeamCostProfile
} {
  let working = prompt.replace(/^\/team\b\s*/i, '').trim()
  let executionMode: TeamExecutionMode | undefined
  let costProfile: TeamCostProfile | undefined

  while (true) {
    const modeMatch = /^--(auto|confirm)\b\s*/i.exec(working)
    if (modeMatch?.[1]) {
      executionMode = modeMatch[1].toLowerCase() as TeamExecutionMode
      working = working.slice(modeMatch[0].length).trim()
      continue
    }
    const profileMatch = /^--(eco|balanced|max)\b\s*/i.exec(working)
    if (profileMatch?.[1]) {
      costProfile = profileMatch[1].toLowerCase() as TeamCostProfile
      working = working.slice(profileMatch[0].length).trim()
      continue
    }
    break
  }

  return { cleanedPrompt: working, executionMode, costProfile }
}

export function extractInlineExecutionMode(prompt: string): {
  cleanedPrompt: string
  executionMode?: TeamExecutionMode
} {
  const { cleanedPrompt, executionMode } = extractInlineTeamFlags(prompt)
  return { cleanedPrompt, executionMode }
}

export function createEmptyTokenUsage(): TeamTokenUsage {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    totalTokens: 0,
    turns: 0
  }
}

export function mergeTokenUsage(
  base: TeamTokenUsage | undefined,
  incoming: TurnUsage | null | undefined
): TeamTokenUsage {
  const prev = base ?? createEmptyTokenUsage()
  if (!incoming) {
    return {
      ...prev,
      turns: prev.turns + 1
    }
  }
  const addIn = Math.max(0, Math.round(incoming.inputTokens ?? 0))
  const addOut = Math.max(0, Math.round(incoming.outputTokens ?? 0))
  const addCached = Math.max(0, Math.round(incoming.cachedInputTokens ?? 0))
  const inputTokens = prev.inputTokens + addIn
  const outputTokens = prev.outputTokens + addOut
  const nextContextTokens =
    incoming.contextTokens != null ? Math.max(0, Math.round(incoming.contextTokens)) : prev.latestContextTokens
  const nextContextWindow =
    incoming.contextWindow !== undefined ? incoming.contextWindow : prev.contextWindow
  return {
    inputTokens,
    outputTokens,
    cachedInputTokens: prev.cachedInputTokens + addCached,
    totalTokens: inputTokens + outputTokens,
    turns: prev.turns + 1,
    ...(nextContextTokens !== undefined ? { latestContextTokens: nextContextTokens } : {}),
    ...(nextContextWindow !== undefined ? { contextWindow: nextContextWindow } : {})
  }
}

function addTokenUsages(list: readonly (TeamTokenUsage | undefined)[]): TeamTokenUsage {
  const acc = createEmptyTokenUsage()
  for (const u of list) {
    if (!u) continue
    acc.inputTokens += u.inputTokens
    acc.outputTokens += u.outputTokens
    acc.cachedInputTokens += u.cachedInputTokens
    acc.totalTokens += u.totalTokens
    acc.turns += u.turns
  }
  return acc
}

const ALLOWED_JVM_GOALS = new Set([
  'clean',
  'compile',
  'test-compile',
  'verify',
  'test',
  'package',
  'spotless:check',
  'spotless:apply',
  'check',
  'classes',
  'testClasses'
])

const JVM_FLAGS_WITH_ARG = new Set([
  '-f',
  '--file',
  '-pl',
  '--projects',
  '-P',
  '--activate-profiles',
  '-T',
  '--threads',
  '-p',
  '--project-dir'
])

function isSafeMavenOrGradleSegment(seg: string): boolean {
  if (!/^(?:(?:\.\/)?mvnw?|(?:\.\/)?gradlew?)\s+/.test(seg)) return false
  const tokens = seg.trim().split(/\s+/).slice(1)
  const goals: string[] = []
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!
    if (JVM_FLAGS_WITH_ARG.has(tok)) {
      if (i + 1 >= tokens.length) return false
      i += 1
      continue
    }
    if (tok.startsWith('-')) {
      if (
        /^-(?:am|amd|q|B|o|N|e|X|U|C|c|ntp)$/.test(tok) ||
        /^--(?:no-daemon|offline|batch-mode|quiet|info|stacktrace|also-make|also-make-dependents)$/.test(tok) ||
        /^-[DP][A-Za-z0-9_.,=-]+$/.test(tok)
      ) {
        continue
      }
      return false
    }
    goals.push(tok)
  }
  return goals.length > 0 && goals.every((g) => ALLOWED_JVM_GOALS.has(g))
}

function isSafeVerifySegment(
  rawSegment: string,
  extraAllowPrefixes: readonly string[]
): boolean {
  const cmd = rawSegment.trim()
  if (!cmd || cmd.length > 220) return false
  if (
    /[;&|`$<>()]/.test(cmd) ||
    /\b(rm|mv|sudo|curl|wget|chmod|chown|git\s+push|git\s+reset)\b/i.test(cmd)
  ) {
    return false
  }
  if (extraAllowPrefixes.some((prefix) => prefix.trim().length >= 2 && cmd.startsWith(prefix))) {
    return true
  }
  if (isSafeMavenOrGradleSegment(cmd)) {
    return true
  }
  return /^(?:(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?(?:typecheck(?::\w+)?|lint|test(?::\w+)?|build|check|vitest|tsc|oxlint|eslint)|npx\s+(?:tsc|vitest|eslint|oxlint)|vitest\s+run|tsc\s+--noEmit|pytest|cargo\s+(?:check|test|clippy)|go\s+(?:test|vet))\b/i.test(
    cmd
  )
}

/**
 * Strictly allowlists safe, non-destructive local verification commands (including `&&` chains
 * of up to 3 individually-validated segments) for the 0-token deterministic gate.
 */
export function isSafeVerifyCommand(
  rawCommand: string,
  extraAllowPrefixes: readonly string[] = []
): boolean {
  const cmd = rawCommand.trim()
  if (!cmd || cmd.length > 360) return false
  const segments = cmd.split('&&')
  if (segments.length === 0 || segments.length > 3) return false
  return segments.every((seg) => isSafeVerifySegment(seg, extraAllowPrefixes))
}

/**
 * D15: extracts up to 3 safe verify commands from backtick-quoted snippets in a task's
 * 「完成标志 / 验收标准」 text. File names such as `module_deps.py` never pass the allowlist.
 */
export function extractVerifyCommandsFromAcceptance(
  text: string,
  extraAllowPrefixes: readonly string[] = []
): string[] {
  const result: string[] = []
  const re = /`([^`\n]{2,220})`/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const cmd = (m[1] ?? '').trim()
    if (!cmd || result.includes(cmd)) continue
    if (isSafeVerifyCommand(cmd, extraAllowPrefixes)) {
      result.push(cmd)
      if (result.length >= 3) break
    }
  }
  return result
}

function defaultRunLocalVerifyCommand(
  cwd: string,
  command: string,
  timeoutMs = 300_000
): Promise<{ exitCode: number; output: string; durationMs: number }> {
  const startedAt = Date.now()
  return new Promise((resolve) => {
    const shellBin = process.platform === 'win32' ? 'cmd.exe' : '/bin/zsh'
    const shellArgs = process.platform === 'win32' ? ['/c', command] : ['-lc', command]
    execFile(
      shellBin,
      shellArgs,
      { cwd, env: buildSpawnEnv(), timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const combined = [stdout, stderr].filter(Boolean).join('\n').trim()
        const exitCode =
          error && typeof (error as { code?: unknown }).code === 'number'
            ? ((error as { code: number }).code ?? 1)
            : error
              ? 1
              : 0
        resolve({
          exitCode,
          output: combined.slice(-1800),
          durationMs: Math.max(0, Date.now() - startedAt)
        })
      }
    )
  })
}

export function resolveEffortForCostProfile(
  costProfile: TeamCostProfile,
  configuredEffort: EffortLevel | null,
  teamSlot: TeamRoleSlot,
  complexity: TeamTaskComplexity
): EffortLevel {
  if (teamSlot === 'coordinator') return configuredEffort ?? 'high'
  if (costProfile === 'eco') {
    if (teamSlot === 'reviewer' || teamSlot === 'tester') return 'low'
    return complexity === 'L' ? 'medium' : 'low'
  }
  if (costProfile === 'balanced') return configuredEffort ?? 'medium'
  return configuredEffort ?? 'high'
}

function sliceAgentsGuideForStep(agentsGuide: string | null, step: TeamPlanStep): string | null {
  if (!agentsGuide) return null
  const isUiHeavy =
    step.capabilityTag === 'frontend' ||
    step.capabilityTag === 'fullstack' ||
    step.targetFiles.some((f) => /(?:renderer|apps\/web|components|ui\/|\.tsx|\.css)/i.test(f))
  if (isUiHeavy) return agentsGuide
  return agentsGuide.length <= 700 ? agentsGuide : `${agentsGuide.slice(0, 700).trimEnd()}\n...`
}

export function slugifyWorkerHandle(
  raw: string | undefined,
  fallbackIdx: number,
  usedHandles: Set<string>,
  capabilityTag?: TeamCapabilityTag,
  teamSlot?: TeamRoleSlot
): string {
  const input = (raw ?? '').trim().toLowerCase()
  let base = input
    .replace(/^@+/, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 20)

  if (!base || !/^[a-z0-9]/.test(base)) {
    if (capabilityTag === 'frontend' || /前端|界面|ui|样式/.test(raw ?? '')) base = 'frontend-ui'
    else if (capabilityTag === 'backend' || /后端|接口|服务|数据/.test(raw ?? '')) base = 'backend-api'
    else if (capabilityTag === 'testing' || teamSlot === 'tester' || /测试|验收|质检/.test(raw ?? ''))
      base = 'verifier'
    else if (capabilityTag === 'review' || teamSlot === 'reviewer' || /审查|评审/.test(raw ?? ''))
      base = 'reviewer'
    else if (capabilityTag === 'docs' || /文档/.test(raw ?? '')) base = 'docs-writer'
    else if (capabilityTag === 'research' || /调研|分析/.test(raw ?? '')) base = 'researcher'
    else if (capabilityTag === 'fullstack' || /全栈/.test(raw ?? '')) base = 'fullstack'
    else base = `worker-${fallbackIdx + 1}`
  }

  if (base === 'all' || base === 'coordinator' || base.startsWith('coordinator-')) {
    base = `worker-${fallbackIdx + 1}`
  }

  let candidate = base
  let suffix = 2
  while (usedHandles.has(candidate)) {
    const trimmed = base.slice(0, Math.max(1, 20 - String(suffix).length - 1))
    candidate = `${trimmed}-${suffix}`
    suffix += 1
  }
  usedHandles.add(candidate)
  return candidate
}

const IMPLEMENTER_CAPABILITY_TAGS: ReadonlySet<TeamCapabilityTag> = new Set([
  'frontend',
  'backend',
  'fullstack',
  'docs'
])

export function inferCapabilityTag(args: {
  rawTag?: string
  roleKey?: string
  roleName?: string
  teamSlot?: TeamRoleSlot
  targetFiles?: readonly string[]
}): TeamCapabilityTag {
  const normalized = (args.rawTag ?? '').trim().toLowerCase() as TeamCapabilityTag
  const isImplementer = args.teamSlot === 'implementer'
  if (
    VALID_CAPABILITY_TAGS.has(normalized) &&
    (!isImplementer || IMPLEMENTER_CAPABILITY_TAGS.has(normalized))
  ) {
    return normalized
  }

  if (args.teamSlot === 'tester') return 'testing'
  if (args.teamSlot === 'reviewer') return 'review'
  if (args.teamSlot === 'coordinator') return 'planning'

  const combined = `${args.roleKey ?? ''} ${args.roleName ?? ''}`.toLowerCase()
  if (!isImplementer) {
    if (/test|qa|verify|verifier|测试|验收|质检/.test(combined)) return 'testing'
    if (/review|audit|审查|评审/.test(combined)) return 'review'
    if (/doc|readme|spec|文档/.test(combined)) return 'docs'
    if (/research|investigat|explore|调研|分析/.test(combined)) return 'research'
  }
  if (/front|web|ui|renderer|css|react|vue|前端|界面|组件/.test(combined)) return 'frontend'
  if (/back|server|api|main|db|sql|store|ipc|后端|服务|接口|数据/.test(combined)) return 'backend'

  const paths = (args.targetFiles ?? []).join(' ').toLowerCase()
  if (paths) {
    const hasFe = /(?:renderer|apps\/web|components|styles|ui\/|\.tsx|\.css)/.test(paths)
    const hasBe = /(?:src\/main|apps\/server|api\/|services\/|ipc|store|db|prisma)/.test(paths)
    if (hasFe && !hasBe) return 'frontend'
    if (hasBe && !hasFe) return 'backend'
    if (!isImplementer) {
      if (/(?:__tests__|\.test\.|\.spec\.|e2e\/)/.test(paths)) return 'testing'
      if (/(?:docs\/|\.md$)/.test(paths)) return 'docs'
    }
  }
  return 'fullstack'
}

export function extractSeqRefs(text: string): number[] {
  const refs = new Set<number>()
  const regex = /#(\d{1,4})\b/g
  let m: RegExpExecArray | null
  while ((m = regex.exec(text)) !== null) {
    const num = Number(m[1])
    if (Number.isInteger(num) && num > 0) refs.add(num)
  }
  return Array.from(refs).sort((a, b) => a - b)
}

/**
 * Normalizes a single reply line before directive matching (S2 tolerance):
 * strips list markers and wrapping `**` / `__` / backticks, maps 【】 to [], and trims trailing 。.
 */
export function normalizeDirectiveLine(rawLine: string): string {
  let line = rawLine.trim()
  line = line.replace(/^[-*+]\s+/, '')
  for (let i = 0; i < 3; i++) {
    const before = line
    line = line.replace(/^(\*\*|__|`)+/, '').replace(/(\*\*|__|`)+$/, '').trim()
    if (line === before) break
  }
  line = line.replace(/【/g, '[').replace(/】/g, ']')
  line = line.replace(/[。．]+$/, '').trim()
  return line
}

function parseDirectiveLine(
  rawLine: string,
  normalizedValid: Map<string, string>
): ParsedBoardDirective | null {
  const trimmed = normalizeDirectiveLine(rawLine)
  if (!trimmed) return null
  const resolveTarget = (rawTarget: string): string | null =>
    rawTarget === 'all'
      ? 'all'
      : normalizedValid.size > 0
        ? (normalizedValid.get(rawTarget) ?? null)
        : rawTarget

  const needInputMatch =
    trimmed.match(/^(?:@(?:user|human|用户)\s*)?\[(?:need_input|input_required|wait_user)\]\s*[:：]?\s*(.+)$/i) ??
    trimmed.match(/^@(?:user|human|用户)\s*\[ask\]\s*[:：]?\s*(.+)$/i)
  if (needInputMatch?.[1]) {
    const message = needInputMatch[1].trim()
    return message
      ? { kind: 'need_input', targetHandle: null, message, refs: extractSeqRefs(message) }
      : null
  }

  const targetFirst = trimmed.match(
    /^@([a-z0-9][a-z0-9_-]{0,23})\s*\[(ask|handoff|reject)\]\s*[:：]?\s*(.+)$/i
  )
  if (targetFirst?.[1] && targetFirst[2] && targetFirst[3]) {
    const kind = targetFirst[2].toLowerCase() as 'ask' | 'handoff' | 'reject'
    const message = targetFirst[3].trim()
    const resolvedTarget = resolveTarget(targetFirst[1].toLowerCase())
    return resolvedTarget && message
      ? { kind, targetHandle: resolvedTarget, message, refs: extractSeqRefs(message) }
      : null
  }

  const tagFirst = trimmed.match(
    /^\[(ask|handoff|reject)\]\s*@([a-z0-9][a-z0-9_-]{0,23})\s*[:：]?\s*(.+)$/i
  )
  if (tagFirst?.[1] && tagFirst[2] && tagFirst[3]) {
    const kind = tagFirst[1].toLowerCase() as 'ask' | 'handoff' | 'reject'
    const message = tagFirst[3].trim()
    const resolvedTarget = resolveTarget(tagFirst[2].toLowerCase())
    return resolvedTarget && message
      ? { kind, targetHandle: resolvedTarget, message, refs: extractSeqRefs(message) }
      : null
  }

  const blockedMatch = trimmed.match(
    /^(?:@([a-z0-9][a-z0-9_-]{0,23})\s*)?\[blocked(?:\s*[:：]\s*(tier_[abc]))?\]\s*[:：]?\s*(.+)$/i
  )
  if (blockedMatch?.[3]) {
    const rawTier = blockedMatch[2]?.toLowerCase() as PlanBlockerTier | undefined
    const message = blockedMatch[3].trim()
    return message
      ? {
          kind: 'blocked',
          targetHandle: blockedMatch[1] ? blockedMatch[1].toLowerCase() : 'lead',
          message,
          refs: extractSeqRefs(message),
          blockerTier: rawTier ?? classifyBlockerTier(message, message, 'general')
        }
      : null
  }

  const doneMatch = trimmed.match(/^\[done\]\s*[:：]?\s*(.+)$/i)
  if (doneMatch?.[1]) {
    const message = doneMatch[1].trim()
    return message ? { kind: 'done', targetHandle: null, message, refs: extractSeqRefs(message) } : null
  }
  return null
}

const CONCLUSION_DIRECTIVE_KINDS = new Set<ParsedBoardDirective['kind']>([
  'done',
  'blocked',
  'reject',
  'need_input'
])

/** Returns the effective conclusion directive (the LAST done / blocked / reject), if any. */
export function pickConclusionDirective(
  directives: readonly ParsedBoardDirective[]
): ParsedBoardDirective | null {
  for (let i = directives.length - 1; i >= 0; i--) {
    const d = directives[i]!
    if (CONCLUSION_DIRECTIVE_KINDS.has(d.kind)) return d
  }
  return null
}

/**
 * Parses `/swarm`-inspired structured cross-CLI collaboration directives from a worker's reply:
 * - `@<handle> [ask] <question>`
 * - `@<handle> [handoff] <interface contract / update>`
 * - `@<handle> [reject] <defect / test failure details>`
 * - `@lead [blocked:tier_a|tier_b|tier_c] <detail>`
 * - `[done] <completion summary>`
 * Ignores lines inside fenced code blocks so sample snippets never trigger false wakeups. When no
 * conclusion directive is found outside fences, falls back to the LAST fenced block that ends within
 * the final 15 lines of the reply (models sometimes wrap the closing tag in ```).
 */
export function parseWorkerBoardDirectives(
  text: string,
  validHandles: readonly string[] = []
): ParsedBoardDirective[] {
  const directives: ParsedBoardDirective[] = []
  const normalizedValid = new Map(validHandles.map((h) => [h.toLowerCase(), h]))
  const lines = text.split(/\r?\n/)
  let inFence = false
  let lastFence: { start: number; end: number } | null = null
  let openFenceAt = -1

  lines.forEach((rawLine, idx) => {
    const trimmed = rawLine.trim()
    if (trimmed.startsWith('```')) {
      if (!inFence) {
        openFenceAt = idx
      } else {
        lastFence = { start: openFenceAt, end: idx }
      }
      inFence = !inFence
      return
    }
    if (inFence || !trimmed) return
    const directive = parseDirectiveLine(rawLine, normalizedValid)
    if (directive) directives.push(directive)
  })

  // Fallback: the reply ENDS with a fenced block (nothing but whitespace after it) within the last
  // 15 lines — treat conclusion lines inside that block as real. Mid-reply sample blocks never count.
  const fence = lastFence as { start: number; end: number } | null
  if (
    !pickConclusionDirective(directives) &&
    fence &&
    fence.end >= lines.length - 15 &&
    !lines.slice(fence.end + 1).some((l) => l.trim().length > 0)
  ) {
    for (let i = fence.start + 1; i < fence.end; i++) {
      const directive = parseDirectiveLine(lines[i] ?? '', normalizedValid)
      if (directive && CONCLUSION_DIRECTIVE_KINDS.has(directive.kind)) directives.push(directive)
    }
  }

  return directives
}

/**
 * Parses structured Verifier acceptance outcomes from Markdown/line responses outside fenced blocks.
 * Supports `[ac:AC-01:passed] <evidence>` or `[AC-01:failed] <reason>` formats.
 */
export function parseAcceptanceOutcomeDirectives(text: string): TriadAcceptanceOutcome[] {
  const outcomes = new Map<string, TriadAcceptanceOutcome>()
  const lines = text.split(/\r?\n/)
  let inFence = false

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (trimmed.startsWith('```')) {
      inFence = !inFence
      continue
    }
    if (inFence || !trimmed) continue

    const match = normalizeDirectiveLine(trimmed).match(
      /^\[(?:ac[:：])?(AC[-_]?\d+)\s*[:：]\s*(passed|failed|limited)\]\s*[:：-]?\s*(.*)$/i
    )
    if (!match?.[1] || !match[2]) continue
    const code = match[1].toUpperCase().replace('_', '-')
    const status = match[2].toLowerCase() as TriadAcceptanceOutcome['status']
    const evidence = (match[3] ?? '').trim() || status
    outcomes.set(code, { code, status, evidence })
  }

  return Array.from(outcomes.values())
}

/** Overlays newer AC outcomes onto earlier ones (by code), preserving first-seen order. */
export function mergeAcceptanceOutcomes(
  previous: readonly TriadAcceptanceOutcome[],
  next: readonly TriadAcceptanceOutcome[]
): TriadAcceptanceOutcome[] {
  const merged = new Map<string, TriadAcceptanceOutcome>()
  for (const o of previous) merged.set(o.code, o)
  for (const o of next) merged.set(o.code, o)
  return Array.from(merged.values())
}

const IMPLICIT_USER_INPUT_PATTERNS: readonly RegExp[] = [
  /(?:请|麻烦|需要(?:你|您)?)(?:先)?(?:提供|输入|告知|给出|补充|填写|回复|确认)[^\n]{0,100}(?:口令|密码|密钥|凭据|账号|验证码|token|cookie|api\s*key|登录|配置|环境变量|参数|后再继续|后我(?:将|会|再)|以便继续|才能继续|立即开始)/i,
  /(?:请|麻烦)(?:先)?(?:提供|输入|告知|给出|回复)[^\n]{2,120}(?:我将|我会|我再|即可|以便|再继续|才能继续|立即开始)/,
  /(?:等待|需要)(?:你|您)(?:提供|输入|回复|确认|授权|操作)[^\n]{0,100}/,
  /(?:please|could you|need you to)\s+(?:provide|enter|supply|share|give me|confirm)[^\n]{0,120}(?:password|passcode|credential|token|api\s*key|secret|login|account|otp|input|to continue|to proceed|so i can)/i,
  /waiting for (?:your|user) (?:input|reply|response|password|credentials|confirmation)/i
]

/**
 * Fallback detector when a worker asks the user for credentials, passwords, or external input
 * in plain prose without a `[need_input]` tag. Inspects the last 3 non-empty lines outside fences.
 */
export function detectImplicitUserInputRequest(text: string): string | null {
  const lines = text.split(/\r?\n/)
  const outsideLines: string[] = []
  let inFence = false

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (trimmed.startsWith('```')) {
      inFence = !inFence
      continue
    }
    if (inFence || !trimmed) continue
    outsideLines.push(trimmed)
  }

  const tail = outsideLines.slice(-3)
  for (let i = tail.length - 1; i >= 0; i--) {
    const cleaned = tail[i]!
      .replace(/^[-*+>\s]+/, '')
      .replace(/^\d+[.)]\s+/, '')
      .trim()
    if (!cleaned) continue
    if (IMPLICIT_USER_INPUT_PATTERNS.some((re) => re.test(cleaned))) {
      return cleaned.length > 260 ? `${cleaned.slice(0, 257).trimEnd()}…` : cleaned
    }
  }
  return null
}

export interface LeadDecision {
  rootCause: string
  needsHumanDecision: boolean
  options: Array<{
    id: string
    label: string
    summary: string
    affectedFiles: string[]
    risk?: 'low' | 'medium' | 'high'
    effort?: 'S' | 'M' | 'L'
  }>
  recommendedOptionId: string
  rationale: string
  /** verify triage only: ACs to re-run after the fix (failed + affected). */
  retestAcs?: string[]
}

/** Lead triage of tester failures (D-verify): same lead-decision block plus `retestAcs`. */
export const VERIFY_TRIAGE_DECISION_TEMPLATE = [
  '请在回复末尾输出且只输出一个 lead-decision 代码块（JSON，1–3 个修复方案，必须给出推荐）：',
  '```lead-decision',
  '{',
  '  "rootCause": "一句话根因",',
  '  "needsHumanDecision": false,',
  '  "options": [',
  '    { "id": "A", "label": "≤16 字方案名", "summary": "≤400 字：具体改哪些文件、怎么改、为什么", "affectedFiles": ["相对路径"], "risk": "low", "effort": "S" }',
  '  ],',
  '  "recommendedOptionId": "A",',
  '  "rationale": "≤80 字推荐理由",',
  '  "retestAcs": ["AC-01"]',
  '}',
  '```'
].join('\n')

export const LEAD_DECISION_TEMPLATE = [
  '请在回复末尾输出且只输出一个 lead-decision 代码块（JSON，1–3 个方案，必须给出推荐）：',
  '```lead-decision',
  '{',
  '  "rootCause": "一句话根因",',
  '  "needsHumanDecision": true,',
  '  "options": [',
  '    { "id": "A", "label": "≤16 字方案名", "summary": "≤120 字：改什么、为什么", "affectedFiles": ["相对路径"], "risk": "low", "effort": "S" }',
  '  ],',
  '  "recommendedOptionId": "A",',
  '  "rationale": "≤80 字推荐理由"',
  '}',
  '```'
].join('\n')

/**
 * D7: parses the LAST ```lead-decision fenced JSON block. Returns null when missing or invalid
 * (callers fall back to the legacy single-proposal flow). Never throws.
 */
export function parseLeadDecisionBlock(text: string): LeadDecision | null {
  const re = /```lead-decision[^\n]*\n([\s\S]*?)```/g
  let lastBody: string | null = null
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) lastBody = m[1] ?? null
  if (!lastBody) return null
  let raw: unknown
  try {
    raw = JSON.parse(lastBody.replace(/,\s*([}\]])/g, '$1'))
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  if (!Array.isArray(obj.options) || obj.options.length < 1 || obj.options.length > 3) return null
  const ids = new Set<string>()
  const options: LeadDecision['options'] = []
  for (const item of obj.options) {
    if (!item || typeof item !== 'object') return null
    const o = item as Record<string, unknown>
    const id = typeof o.id === 'string' ? o.id.trim() : ''
    const label = typeof o.label === 'string' ? o.label.trim() : ''
    if (!id || !label || ids.has(id)) return null
    ids.add(id)
    const files = Array.isArray(o.affectedFiles)
      ? Array.from(
          new Set(
            o.affectedFiles
              .filter((f): f is string => typeof f === 'string')
              .map((f) => f.trim().replace(/^\.\//, ''))
              .filter((f) => f.length > 0 && !f.startsWith('/'))
          )
        ).slice(0, 10)
      : []
    const risk = o.risk === 'low' || o.risk === 'medium' || o.risk === 'high' ? o.risk : undefined
    const effort = o.effort === 'S' || o.effort === 'M' || o.effort === 'L' ? o.effort : undefined
    options.push({
      id,
      label: label.slice(0, 32),
      summary: typeof o.summary === 'string' ? o.summary.trim().slice(0, 400) : '',
      affectedFiles: files,
      ...(risk ? { risk } : {}),
      ...(effort ? { effort } : {})
    })
  }
  const recommended = typeof obj.recommendedOptionId === 'string' ? obj.recommendedOptionId.trim() : ''
  if (!ids.has(recommended)) return null
  const retestAcs = Array.isArray(obj.retestAcs)
    ? Array.from(
        new Set(
          obj.retestAcs
            .filter((c): c is string => typeof c === 'string')
            .map((c) => c.trim().toUpperCase().replace('_', '-'))
            .filter((c) => /^AC-?\d+$/.test(c))
        )
      ).slice(0, 30)
    : []
  return {
    rootCause: typeof obj.rootCause === 'string' ? obj.rootCause.trim().slice(0, 300) : '',
    needsHumanDecision: obj.needsHumanDecision !== false,
    options,
    recommendedOptionId: recommended,
    rationale: typeof obj.rationale === 'string' ? obj.rationale.trim().slice(0, 300) : '',
    ...(retestAcs.length > 0 ? { retestAcs } : {})
  }
}

function toSuggestedOptions(decision: LeadDecision): NonNullable<TriadBlockerEscalation['suggestedOptions']> {
  return decision.options.map((o) => ({
    id: o.id,
    label: o.label,
    description: o.summary,
    affectedFiles: o.affectedFiles,
    ...(o.risk ? { risk: o.risk } : {}),
    ...(o.effort ? { effort: o.effort } : {})
  }))
}

export type ReuseDecision = 'reuse' | 'clear' | 'new_thread'

export const DEFAULT_CROSS_STEP_REUSE_MAX_TOKENS = 140_000

export function resolveRoleThreadKey(
  step: Pick<TeamPlanStep, 'roleKey' | 'teamSlot' | 'owner'>
): string {
  if (step.owner === 'lead' || step.teamSlot === 'coordinator') return 'lead'
  const rk = step.roleKey?.trim().toLowerCase()
  return rk || step.teamSlot
}

/**
 * Role-session handoff policy: reuse a role's primary thread across serial steps when idle
 * and within context budget, or clear it in-place when stale/heavy; create an overflow thread
 * only when the primary thread is busy (concurrent parallel steps) or uses a different provider.
 */
export function decideRoleThreadHandoff(args: {
  threadId: string | null
  isBusy: boolean
  sameProvider: boolean
  lastAssistantTurn: Pick<TurnRecord, 'usage' | 'createdAt' | 'completedAt'> | null
  maxContextTokens?: number
  cacheIdleTtlSec?: number
  now: number
}): ReuseDecision {
  if (!args.threadId || args.isBusy || !args.sameProvider) return 'new_thread'
  const last = args.lastAssistantTurn
  if (!last) return 'reuse'
  const idleMs = args.now - (last.completedAt ?? last.createdAt)
  const ttlSec = args.cacheIdleTtlSec ?? DEFAULT_TRIAD_CONTEXT_REUSE.cacheIdleTtlSec
  const maxTokens = args.maxContextTokens ?? DEFAULT_CROSS_STEP_REUSE_MAX_TOKENS
  const withinTtl = idleMs <= ttlSec * 1000
  const withinSize = estimateContextTokens(last.usage) <= maxTokens
  return withinTtl && withinSize ? 'reuse' : 'clear'
}

export function estimateContextTokens(usage: TurnUsage | null | undefined): number {
  if (!usage) return 0
  return (
    usage.contextTokens ??
    (usage.inputTokens ?? 0) + (usage.cachedInputTokens ?? 0) + (usage.cacheCreationInputTokens ?? 0)
  )
}

/**
 * D5: deterministic (0-token) decision whether a follow-up turn in the same work unit should reuse
 * the conversation (prompt cache still warm and context small) or clear it first.
 */
export function decideContextReuse(args: {
  relation: 'same_unit' | 'new_unit'
  threadId: string | null
  lastAssistantTurn: Pick<TurnRecord, 'usage' | 'createdAt' | 'completedAt'> | null
  policy: TriadContextReusePolicy
  now: number
}): ReuseDecision {
  if (!args.threadId || args.relation === 'new_unit') return 'new_thread'
  const last = args.lastAssistantTurn
  if (!last) return 'reuse'
  const idleMs = args.now - (last.completedAt ?? last.createdAt)
  const withinTtl = idleMs <= args.policy.cacheIdleTtlSec * 1000
  const small = estimateContextTokens(last.usage) <= args.policy.maxReuseContextTokens
  return withinTtl && small ? 'reuse' : 'clear'
}

export const TRIAD_PROMPT_DIVIDER = '--- 以下为本次任务 ---'

export const DIRECTIVE_NUDGE_PROMPT = [
  '[结论标签缺失 · 无需重复工作] 你上一轮回复末尾没有可识别的结论行。请只输出一行：',
  '- 已完成：[done] <一句话摘要>',
  '- 遇阻：@lead [blocked:tier_a|tier_b|tier_c] <详情>',
  '- 需要用户提供口令/凭据/外部信息：[need_input] <具体需要用户提供的信息>',
  '- （仅测试端）发现缺陷：@<作者handle> [reject] <详情>'
].join('\n')

function bumpDirectiveMissStats(
  stats: TeamRunRecord['directiveMissStats'],
  step: Pick<TeamPlanStep, 'provider' | 'modelId'>,
  field: 'misses' | 'recovered'
): NonNullable<TeamRunRecord['directiveMissStats']> {
  const list = [...(stats ?? [])]
  const idx = list.findIndex((e) => e.provider === step.provider && e.modelId === step.modelId)
  if (idx >= 0) {
    const entry = list[idx]!
    list[idx] = { ...entry, [field]: entry[field] + 1 }
  } else {
    list.push({
      provider: step.provider,
      modelId: step.modelId,
      misses: field === 'misses' ? 1 : 0,
      recovered: field === 'recovered' ? 1 : 0
    })
  }
  return list
}

function normalizeBlockerHash(text: string): string {
  return text
    .toLowerCase()
    .replace(/[`'".,:;!?()[\]{}<>\s]+/g, ' ')
    .trim()
    .slice(0, 140)
}

function computeRunStatusFromSteps(
  steps: readonly TeamPlanStep[],
  pendingApproval: TeamPendingApproval | null
): TeamRunRecord['status'] {
  if (steps.some((s) => s.enabled && (s.status === 'running' || s.status === 'queued'))) {
    return 'running'
  }
  if (pendingApproval) {
    return 'awaiting_approval'
  }
  if (steps.some((s) => s.enabled && s.status === 'awaiting_manual')) {
    return 'awaiting_manual'
  }
  return 'running'
}

function normalizePathPattern(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+$/, '')
    .toLowerCase()
}

export function doFileScopesOverlap(filesA: readonly string[], filesB: readonly string[]): boolean {
  if (filesA.length === 0 || filesB.length === 0) return false
  const normA = filesA.map(normalizePathPattern).filter(Boolean)
  const normB = filesB.map(normalizePathPattern).filter(Boolean)
  for (const a of normA) {
    const aBase = a.replace(/\/\*\*$/, '').replace(/\/\*$/, '')
    for (const b of normB) {
      const bBase = b.replace(/\/\*\*$/, '').replace(/\/\*$/, '')
      if (
        a === b ||
        aBase === bBase ||
        aBase.startsWith(`${bBase}/`) ||
        bBase.startsWith(`${aBase}/`)
      ) {
        return true
      }
    }
  }
  return false
}

function normalizeWorkItemPriority(
  raw: string,
  fallback: WorkItemPriority
): WorkItemPriority {
  const lower = raw.trim().toLowerCase()
  if (lower === 'p0' || lower === 'urgent' || lower === 'critical') return 'p0'
  if (lower === 'p1' || lower === 'high') return 'p1'
  if (lower === 'p2' || lower === 'medium') return 'p2'
  if (lower === 'p3' || lower === 'low') return 'p3'
  return fallback
}

function summarizePromptAsTitle(prompt: string): string {
  const cleaned = prompt
    .replace(/^\/team\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim()
  const firstClause = cleaned.split(/[。！？\n；;]/)[0]?.trim() || cleaned
  if (firstClause.length <= 36) return firstClause || '智能协同任务'
  return `${firstClause.slice(0, 35).trim()}…`
}

function tryParseJsonLoose(raw: string): unknown {
  const cleaned = raw.trim()
  try {
    return JSON.parse(cleaned)
  } catch {
    // Strip JS comments and trailing commas commonly emitted by LLMs
    const relaxed = cleaned
      .replace(/^\s*\/\/.*$/gm, '')
      .replace(/,\s*([}\]])/g, '$1')
    try {
      return JSON.parse(relaxed)
    } catch {
      return null
    }
  }
}

export function extractTeamPlanFromMarkdown(
  markdown: string,
  fallbackPrompt: string
): ParsedTeamPlanPayload {
  const fenceRegex = /```(?:workbench-team-plan|team-plan|json)[ \t]*[^\r\n]*\r?\n([\s\S]*?)```/gi
  let matchedPayload: Record<string, unknown> | null = null
  let match: RegExpExecArray | null
  while ((match = fenceRegex.exec(markdown)) !== null) {
    const parsed = tryParseJsonLoose(match[1] ?? '')
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      Array.isArray((parsed as Record<string, unknown>).steps)
    ) {
      matchedPayload = parsed as Record<string, unknown>
    }
  }

  const defaultKind = inferWorkItemKindFromPrompt(fallbackPrompt)
  const defaultPriority = inferPriorityFromPrompt(fallbackPrompt)

  if (matchedPayload) {
    const rawSteps = Array.isArray(matchedPayload.steps) ? matchedPayload.steps : []
    const steps: ParsedTeamPlanPayload['steps'] = []
    for (const raw of rawSteps) {
      if (!raw || typeof raw !== 'object') continue
      const obj = raw as Record<string, unknown>
      const title = typeof obj.title === 'string' ? obj.title.trim() : ''
      if (!title) continue
      const rawSlot = typeof obj.teamSlot === 'string' ? obj.teamSlot.trim() : ''
      const teamSlot: TeamRoleSlot | undefined =
        rawSlot === 'coordinator' ||
        rawSlot === 'implementer' ||
        rawSlot === 'reviewer' ||
        rawSlot === 'tester'
          ? rawSlot
          : undefined
      const rawCap = typeof obj.capabilityTag === 'string' ? obj.capabilityTag.trim().toLowerCase() : ''
      const capabilityTag = VALID_CAPABILITY_TAGS.has(rawCap as TeamCapabilityTag)
        ? (rawCap as TeamCapabilityTag)
        : undefined
      steps.push({
        id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : undefined,
        title,
        description:
          typeof obj.description === 'string' && obj.description.trim()
            ? obj.description.trim()
            : title,
        workerHandle:
          typeof obj.workerHandle === 'string' && obj.workerHandle.trim()
            ? obj.workerHandle.trim()
            : undefined,
        roleName:
          typeof obj.roleName === 'string' && obj.roleName.trim()
            ? obj.roleName.trim()
            : undefined,
        roleKey:
          typeof obj.roleKey === 'string' && obj.roleKey.trim() ? obj.roleKey.trim() : undefined,
        capabilityTag,
        teamSlot,
        dependsOn: Array.isArray(obj.dependsOn)
          ? obj.dependsOn.filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
          : [],
        targetFiles: Array.isArray(obj.targetFiles)
          ? obj.targetFiles.filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
          : [],
        interfaceContract:
          typeof obj.interfaceContract === 'string' && obj.interfaceContract.trim()
            ? obj.interfaceContract.trim()
            : undefined,
        verifyCommands: Array.isArray(obj.verifyCommands)
          ? obj.verifyCommands.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
          : [],
        acceptanceCriteria:
          typeof obj.acceptanceCriteria === 'string' ? obj.acceptanceCriteria.trim() : '',
        manualAction: obj.manualAction === true,
        manualInstruction:
          typeof obj.manualInstruction === 'string' ? obj.manualInstruction.trim() : undefined
      })
    }

    if (steps.length > 0) {
      const rawKind = typeof matchedPayload.kind === 'string' ? matchedPayload.kind.trim() : ''
      const kind: WorkItemKind =
        rawKind === 'bug' || rawKind === 'feature' || rawKind === 'task' ? rawKind : defaultKind
      const rawPri =
        typeof matchedPayload.priority === 'string' ? matchedPayload.priority.trim() : ''
      const priority: WorkItemPriority = normalizeWorkItemPriority(rawPri, defaultPriority)
      const rawComp =
        typeof matchedPayload.complexity === 'string'
          ? matchedPayload.complexity.trim().toUpperCase()
          : ''
      const complexity: TeamTaskComplexity | undefined =
        rawComp === 'S' || rawComp === 'M' || rawComp === 'L' ? rawComp : undefined
      const sharedContextPack =
        typeof matchedPayload.sharedContextPack === 'string' &&
        matchedPayload.sharedContextPack.trim()
          ? matchedPayload.sharedContextPack.trim().slice(0, 900)
          : undefined
      return {
        title:
          typeof matchedPayload.title === 'string' && matchedPayload.title.trim()
            ? matchedPayload.title.trim()
            : summarizePromptAsTitle(fallbackPrompt),
        summary:
          typeof matchedPayload.summary === 'string' && matchedPayload.summary.trim()
            ? matchedPayload.summary.trim()
            : summarizePromptAsTitle(fallbackPrompt),
        kind,
        priority,
        complexity,
        sharedContextPack,
        steps
      }
    }
  }

  // Resilient fallback: extract markdown checklist or numbered items if LLM didn't emit strict JSON
  const extractedBullets: string[] = []
  for (const line of markdown.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:[-*]\s*(?:\[[ xX]\]\s*)?|\d+[.)]\s+)(.{4,120})$/)
    if (m?.[1]) {
      const clean = m[1].replace(/\*\*/g, '').trim()
      if (clean) extractedBullets.push(clean)
    }
    if (extractedBullets.length >= 6) break
  }

  const fallbackSteps: ParsedTeamPlanPayload['steps'] =
    extractedBullets.length > 0
      ? extractedBullets.map((title, idx) => ({
          id: `step_${idx + 1}`,
          title,
          description: title,
          teamSlot: idx === extractedBullets.length - 1 && extractedBullets.length > 1 ? 'tester' : 'implementer',
          dependsOn: idx > 0 ? [`step_${idx}`] : [],
          targetFiles: []
        }))
      : [
          {
            id: 'step_1',
            title: summarizePromptAsTitle(fallbackPrompt),
            description: fallbackPrompt.trim(),
            teamSlot: 'implementer',
            dependsOn: [],
            targetFiles: []
          },
          {
            id: 'step_2',
            title: '代码审查与回归验证',
            description: '检查改动范围、执行类型检查与测试，验证需求/修复完全达成。',
            teamSlot: 'tester',
            dependsOn: ['step_1'],
            targetFiles: []
          }
        ]

  return {
    title: summarizePromptAsTitle(fallbackPrompt),
    summary: markdown.replace(/```[\s\S]*?```/g, '').trim().slice(0, 260) || summarizePromptAsTitle(fallbackPrompt),
    kind: defaultKind,
    priority: defaultPriority,
    steps: fallbackSteps
  }
}

export interface MergedStepGroupSummary {
  capabilityTag: string
  mergedStepId: string
  sourceOrders: number[]
  sourceTitles: string[]
}

export interface MergeStepsResult {
  steps: TeamPlanStep[]
  mergedGroups: MergedStepGroupSummary[]
}

function uniqueStringsInOrder(lists: readonly (readonly string[] | undefined)[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const list of lists) {
    if (!list) continue
    for (const item of list) {
      if (!item || seen.has(item)) continue
      seen.add(item)
      out.push(item)
    }
  }
  return out
}

function wouldMergeCreateCycle(steps: readonly TeamPlanStep[], groupIds: Set<string>): boolean {
  const byId = new Map(steps.map((s) => [s.id, s]))
  const children = new Map<string, string[]>()
  for (const s of steps) {
    for (const dep of s.dependsOn) {
      const arr = children.get(dep)
      if (arr) arr.push(s.id)
      else children.set(dep, [s.id])
    }
  }

  // BFS forward from groupIds along dependency edges (dep -> dependent)
  const forward = new Set<string>()
  const fq: string[] = [...groupIds]
  while (fq.length > 0) {
    const cur = fq.shift()!
    for (const nxt of children.get(cur) ?? []) {
      if (!forward.has(nxt)) {
        forward.add(nxt)
        fq.push(nxt)
      }
    }
  }

  // BFS backward from groupIds along reverse edges (step -> step.dependsOn)
  const backward = new Set<string>()
  const bq: string[] = [...groupIds]
  while (bq.length > 0) {
    const cur = bq.shift()!
    const node = byId.get(cur)
    if (!node) continue
    for (const dep of node.dependsOn) {
      if (!backward.has(dep)) {
        backward.add(dep)
        bq.push(dep)
      }
    }
  }

  // Any external node reachable both from the group and reaching back to the group induces a cycle
  for (const nodeId of forward) {
    if (!groupIds.has(nodeId) && backward.has(nodeId)) {
      return true
    }
  }
  return false
}

/**
 * Merges implementer steps sharing the same capabilityTag (when doing so does not introduce
 * a cycle through an external intermediate step) so Eco runs avoid redundant cold starts.
 */
export function mergeSameCapabilityImplementSteps(steps: readonly TeamPlanStep[]): MergeStepsResult {
  let working: TeamPlanStep[] = steps.map((s) => ({
    ...s,
    dependsOn: [...s.dependsOn],
    targetFiles: [...s.targetFiles],
    verifyCommands: s.verifyCommands ? [...s.verifyCommands] : undefined
  }))
  const mergedGroups: MergedStepGroupSummary[] = []

  const tags = uniqueStringsInOrder([
    working
      .filter(
        (s) =>
          s.enabled !== false &&
          s.teamSlot === 'implementer' &&
          !s.manualAction &&
          Boolean(s.capabilityTag?.trim())
      )
      .map((s) => s.capabilityTag!.trim())
  ])

  for (const tag of tags) {
    const group = working
      .filter(
        (s) =>
          s.enabled !== false &&
          s.teamSlot === 'implementer' &&
          !s.manualAction &&
          s.capabilityTag?.trim() === tag
      )
      .sort((a, b) => a.order - b.order)

    if (group.length < 2) continue
    const groupIds = new Set(group.map((s) => s.id))
    if (wouldMergeCreateCycle(working, groupIds)) continue

    const primary = group[0]!
    const mergedId = primary.id
    const mergedTitle =
      group.length === 2
        ? `${primary.title} & ${group[1]!.title}`
        : `${primary.title} 等 ${group.length} 项`
    const mergedDescription = group
      .map((s, i) => `### 子任务 ${i + 1}：${s.title}\n${s.description}`)
      .join('\n\n')
    const contractParts = group
      .filter((s) => s.interfaceContract?.trim())
      .map((s) => `[${s.title}]\n${s.interfaceContract!.trim()}`)
    const criteriaParts = group
      .filter((s) => s.acceptanceCriteria?.trim())
      .map((s) => `- ${s.title}：${s.acceptanceCriteria!.trim()}`)
    const mergedDependsOn = uniqueStringsInOrder(
      group.map((s) => s.dependsOn.filter((dep) => !groupIds.has(dep)))
    )

    const mergedStep: TeamPlanStep = {
      ...primary,
      title: mergedTitle,
      description: mergedDescription,
      dependsOn: mergedDependsOn,
      targetFiles: uniqueStringsInOrder(group.map((s) => s.targetFiles)),
      interfaceContract: contractParts.length > 0 ? contractParts.join('\n\n') : undefined,
      verifyCommands: uniqueStringsInOrder(group.map((s) => s.verifyCommands)),
      acceptanceCriteria: criteriaParts.join('\n')
    }

    working = working
      .filter((s) => s.id === mergedId || !groupIds.has(s.id))
      .map((s) => {
        if (s.id === mergedId) return mergedStep
        const rewrittenDeps = uniqueStringsInOrder([
          s.dependsOn.map((dep) => (groupIds.has(dep) ? mergedId : dep))
        ]).filter((dep) => dep !== s.id)
        return { ...s, dependsOn: rewrittenDeps }
      })

    mergedGroups.push({
      capabilityTag: tag,
      mergedStepId: mergedId,
      sourceOrders: group.map((s) => s.order),
      sourceTitles: group.map((s) => s.title)
    })
  }

  const reordered = working.map((s, idx) => ({ ...s, order: idx + 1 }))
  return { steps: reordered, mergedGroups }
}

/**
 * Ensures any two enabled steps with overlapping file scopes are serialized via a DAG edge
 * so parallel workers in the shared workspace never edit the same file concurrently.
 */
export function enforceDisjointParallelFileOwnership(steps: TeamPlanStep[]): TeamPlanStep[] {
  const cloned = steps.map((s) => ({ ...s, dependsOn: [...s.dependsOn] }))
  const byId = new Map(cloned.map((s) => [s.id, s]))

  const hasDependencyPath = (fromId: string, targetId: string, visited = new Set<string>()): boolean => {
    if (fromId === targetId) return true
    if (visited.has(fromId)) return false
    visited.add(fromId)
    const node = byId.get(fromId)
    if (!node) return false
    for (const dep of node.dependsOn) {
      if (hasDependencyPath(dep, targetId, visited)) return true
    }
    return false
  }

  for (let i = 0; i < cloned.length; i++) {
    const earlier = cloned[i]!
    if (earlier.teamSlot === 'reviewer' || earlier.teamSlot === 'tester') continue
    for (let j = i + 1; j < cloned.length; j++) {
      const later = cloned[j]!
      if (later.teamSlot === 'reviewer' || later.teamSlot === 'tester') continue
      if (hasDependencyPath(later.id, earlier.id) || hasDependencyPath(earlier.id, later.id)) {
        continue
      }
      const bothUnscoped = earlier.targetFiles.length === 0 || later.targetFiles.length === 0
      if (bothUnscoped || doFileScopesOverlap(earlier.targetFiles, later.targetFiles)) {
        later.dependsOn.push(earlier.id)
      }
    }
  }
  return cloned
}

function isCollapsibleImplementStep(s: TeamPlanStep): boolean {
  return (
    s.enabled !== false &&
    s.teamSlot === 'implementer' &&
    s.owner !== 'lead' &&
    !s.manualAction &&
    s.stepKind !== 'preflight' &&
    s.stepKind !== 'verify'
  )
}

/**
 * One full-stack implementer: collapses ALL implementer steps (regardless of capabilityTag) into a
 * single step so front-end and back-end are delivered by the same session without hand-offs.
 * Skips the merge when it would create a cycle through an external step (e.g. a lead-owned task
 * sandwiched between two implementer tasks).
 */
export function collapseImplementSteps(
  steps: readonly TeamPlanStep[],
  options: {
    title?: (group: TeamPlanStep[]) => string
    description?: (group: TeamPlanStep[]) => string
    overrides?: Partial<
      Pick<TeamPlanStep, 'roleKey' | 'roleName' | 'workerHandle' | 'provider' | 'modelId' | 'effort'>
    >
  } = {}
): MergeStepsResult {
  const working: TeamPlanStep[] = steps.map((s) => ({
    ...s,
    dependsOn: [...s.dependsOn],
    targetFiles: [...s.targetFiles],
    verifyCommands: s.verifyCommands ? [...s.verifyCommands] : undefined
  }))
  const group = working.filter(isCollapsibleImplementStep).sort((a, b) => a.order - b.order)
  if (group.length < 2) return { steps: working, mergedGroups: [] }
  const groupIds = new Set(group.map((s) => s.id))
  if (wouldMergeCreateCycle(working, groupIds)) return { steps: working, mergedGroups: [] }

  const primary = group[0]!
  const mergedId = primary.id
  const tags = uniqueStringsInOrder([group.map((s) => s.capabilityTag ?? '')]).filter(Boolean)
  const capabilityTag: TeamCapabilityTag | undefined =
    tags.length === 1 ? (tags[0] as TeamCapabilityTag) : 'fullstack'
  const contractParts = group
    .filter((s) => s.interfaceContract?.trim())
    .map((s) => `[${s.title}]\n${s.interfaceContract!.trim()}`)
  const criteriaParts = group
    .filter((s) => s.acceptanceCriteria?.trim())
    .map((s) => `- ${s.title}：${s.acceptanceCriteria.trim()}`)
  const smokeAcs = uniqueStringsInOrder(group.map((s) => s.smokeAcs ?? []))
  const outOfScope = uniqueStringsInOrder([group.map((s) => s.outOfScope ?? '')])
    .filter(Boolean)
    .join('；')

  const merged: TeamPlanStep = {
    ...primary,
    title:
      options.title?.(group) ??
      `一体实施：${group.map((s) => s.title).join('、').slice(0, 60)}${group.length > 1 ? `（共 ${group.length} 项）` : ''}`,
    description:
      options.description?.(group) ??
      group.map((s, i) => `### 子任务 ${i + 1}：${s.title}\n${s.description}`).join('\n\n'),
    capabilityTag,
    dependsOn: uniqueStringsInOrder(group.map((s) => s.dependsOn.filter((dep) => !groupIds.has(dep)))),
    targetFiles: uniqueStringsInOrder(group.map((s) => s.targetFiles)),
    interfaceContract: contractParts.length > 0 ? contractParts.join('\n\n') : undefined,
    verifyCommands: uniqueStringsInOrder(group.map((s) => s.verifyCommands ?? [])),
    acceptanceCriteria: criteriaParts.join('\n'),
    ...(smokeAcs.length > 0 ? { smokeAcs } : {}),
    ...(outOfScope ? { outOfScope } : {}),
    workItemId: null,
    ...options.overrides
  }

  const collapsed = working
    .filter((s) => s.id === mergedId || !groupIds.has(s.id))
    .map((s) => {
      if (s.id === mergedId) return merged
      const rewrittenDeps = uniqueStringsInOrder([
        s.dependsOn.map((dep) => (groupIds.has(dep) ? mergedId : dep))
      ]).filter((dep) => dep !== s.id)
      return { ...s, dependsOn: rewrittenDeps }
    })
    .map((s, idx) => ({ ...s, order: idx + 1 }))

  return {
    steps: collapsed,
    mergedGroups: [
      {
        capabilityTag: capabilityTag ?? 'fullstack',
        mergedStepId: mergedId,
        sourceOrders: group.map((s) => s.order),
        sourceTitles: group.map((s) => s.title)
      }
    ]
  }
}

/**
 * Effective team execution mode. An explicit choice (UI / `--auto` / `--confirm`) always wins;
 * otherwise any permission other than `read_only` means the user already authorised the work, so
 * the run auto-starts. Falls back to the project default when the permission is unknown.
 */
export function resolveTeamExecutionMode(args: {
  explicit?: TeamExecutionMode | null
  permissionMode?: PermissionMode | null
  projectDefault?: TeamExecutionMode | null
}): TeamExecutionMode {
  if (args.explicit) return args.explicit
  if (args.permissionMode) return args.permissionMode === 'read_only' ? 'confirm' : 'auto'
  return args.projectDefault ?? 'confirm'
}

function parseMetaStringArray(meta: Record<string, unknown>, key: string): string[] {
  const val = meta[key]
  if (!Array.isArray(val)) return []
  return val.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
}

function parseJsonObjectSafe(raw: string | null | undefined): Record<string, unknown> {
  if (!raw || !raw.trim()) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // ignore malformed json
  }
  return {}
}

function selectRoleFromEffectiveRoster(args: {
  roster: EffectiveTeamRole[]
  capabilityTag: TeamCapabilityTag
  roleKey?: string
  teamSlot?: TeamRoleSlot
  targetFiles?: readonly string[]
  fallbackDefault: {
    provider: ProviderId
    modelId: string | null
    effort: EffortLevel | null
  }
}): EffectiveTeamRole {
  const { roster, capabilityTag, roleKey, teamSlot, targetFiles = [], fallbackDefault } = args
  const activeRoster = roster.filter((r) => r.enabledForTeam)
  const pool = activeRoster.length > 0 ? activeRoster : roster

  // Hard constraint: when a step declares teamSlot, stay within that slot's pool whenever present
  let matchPool = pool
  if (teamSlot && pool.length > 0) {
    let slotPool = pool.filter((r) => r.teamSlot === teamSlot)
    if (slotPool.length === 0 && teamSlot === 'reviewer') {
      slotPool = pool.filter((r) => r.teamSlot === 'tester')
    } else if (slotPool.length === 0 && teamSlot === 'tester') {
      slotPool = pool.filter((r) => r.teamSlot === 'reviewer')
    }
    if (slotPool.length > 0) {
      matchPool = slotPool
    }
  }

  if (roleKey) {
    const exact = matchPool.find((r) => r.roleKey.toLowerCase() === roleKey.toLowerCase())
    if (exact) return exact
  }

  if (matchPool.length > 0) {
    if (capabilityTag === 'frontend') {
      const fe = matchPool.find((r) => /front|web|ui|renderer|前端|界面/i.test(`${r.roleKey} ${r.name}`))
      if (fe) return fe
    }
    if (capabilityTag === 'backend') {
      const be = matchPool.find((r) => /back|server|api|main|db|后端|服务/i.test(`${r.roleKey} ${r.name}`))
      if (be) return be
    }
    if (capabilityTag === 'testing') {
      const qa =
        matchPool.find((r) => r.teamSlot === 'tester') ??
        matchPool.find((r) => /test|qa|verify|测试|验收/i.test(`${r.roleKey} ${r.name}`)) ??
        matchPool.find((r) => r.teamSlot === 'reviewer')
      if (qa) return qa
    }
    if (capabilityTag === 'review') {
      const rev =
        matchPool.find((r) => r.teamSlot === 'reviewer') ??
        matchPool.find((r) => /review|audit|审查|评审/i.test(`${r.roleKey} ${r.name}`)) ??
        matchPool.find((r) => r.teamSlot === 'tester')
      if (rev) return rev
    }
    if (capabilityTag === 'docs') {
      const doc = matchPool.find((r) => /doc|write|spec|文档/i.test(`${r.roleKey} ${r.name}`))
      if (doc) return doc
    }
    if (capabilityTag === 'research' || capabilityTag === 'planning') {
      const coord = matchPool.find((r) => r.teamSlot === 'coordinator')
      if (coord) return coord
    }
  }

  if (teamSlot && matchPool.length > 0) {
    if (teamSlot === 'implementer' && targetFiles.length > 0) {
      const paths = targetFiles.join(' ').toLowerCase()
      if (/(?:renderer|web|components|ui|css|tsx)/.test(paths)) {
        const fe = matchPool.find(
          (r) => r.teamSlot === 'implementer' && /front|web|ui|前端/i.test(`${r.roleKey} ${r.name}`)
        )
        if (fe) return fe
      }
      if (/(?:main|server|api|ipc|service|db|store)/.test(paths)) {
        const be = matchPool.find(
          (r) => r.teamSlot === 'implementer' && /back|server|api|后端/i.test(`${r.roleKey} ${r.name}`)
        )
        if (be) return be
      }
    }
    const bySlot = matchPool.find((r) => r.teamSlot === teamSlot)
    if (bySlot) return bySlot
    if (teamSlot === 'reviewer') {
      const testerFallback = matchPool.find((r) => r.teamSlot === 'tester')
      if (testerFallback) return testerFallback
    }
    if (teamSlot === 'tester') {
      const reviewerFallback = matchPool.find((r) => r.teamSlot === 'reviewer')
      if (reviewerFallback) return reviewerFallback
    }
  }

  const fallbackNameMap: Record<TeamCapabilityTag, string> = {
    frontend: '前端界面研发',
    backend: '后端服务研发',
    testing: '独立测试验收',
    review: '代码架构审查',
    docs: '文档与规范编写',
    research: '技术调研分析',
    planning: '架构规划总控',
    fullstack: '全栈研发实施'
  }

  return (
    matchPool.find((r) => r.teamSlot === 'implementer') ??
    matchPool[0] ?? {
      roleKey: capabilityTag,
      name: fallbackNameMap[capabilityTag],
      teamSlot: teamSlot ?? 'implementer',
      provider: fallbackDefault.provider,
      modelId: fallbackDefault.modelId,
      effort: fallbackDefault.effort ?? 'high',
      writeScope: '当前工作区',
      approvalPolicy: 'gate_high_risk',
      responsibilitiesMd: '',
      enabledForTeam: true
    }
  )
}

function normalizeTaskCodeKey(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '')
}

export function compileTriadBundleToSteps(args: {
  parsed: ParsedPlanDocument
  existingWorkItems?: readonly WorkItemRecord[]
  roster: EffectiveTeamRole[]
  policy: TriadAutopilotPolicy
  fallbackDefault: {
    provider: ProviderId
    modelId: string | null
    effort: EffortLevel | null
  }
  /** D15: project-level extra allow prefixes for commands extracted from 「完成标志」. */
  verifyCommandAllowPrefixes?: readonly string[]
}): TeamPlanStep[] {
  const {
    parsed,
    existingWorkItems = [],
    roster,
    policy,
    fallbackDefault,
    verifyCommandAllowPrefixes = []
  } = args
  const steps: TeamPlanStep[] = []
  const preflightId = 'step-preflight'

  const leadRole = selectRoleFromEffectiveRoster({
    roster,
    capabilityTag: 'planning',
    teamSlot: 'coordinator',
    fallbackDefault
  })
  const verifierRole = selectRoleFromEffectiveRoster({
    roster,
    capabilityTag: 'testing',
    teamSlot: 'tester',
    fallbackDefault
  })

  if (policy.runPreflight) {
    const blockerList =
      parsed.blockers && parsed.blockers.length > 0
        ? `\n已解析开工核对项：\n${parsed.blockers.map((b) => `- [${b.tier}] ${b.title}`).join('\n')}`
        : ''
    steps.push({
      id: preflightId,
      order: 1,
      title: 'Step 0 · 全局只读预检（Plan 模式）',
      description: [
        '在正式写代码前执行只读前置检查（严禁修改任何文件）：',
        '1. 核对三件套各任务包的 modifyFiles / createFiles / refFiles 是否存在或路径一致；',
        '2. 核对依赖拓扑与工程规范；',
        '3. 若发现问题按 Tier A/B/C 输出 `@lead [blocked:tier_a|tier_b|tier_c] <详情>`，无阻断则输出 `[done] 预检通过`。',
        blockerList
      ]
        .filter(Boolean)
        .join('\n'),
      roleKey: leadRole.roleKey,
      roleName: leadRole.name || '主控规划',
      workerHandle: 'lead',
      capabilityTag: 'planning',
      teamSlot: 'coordinator',
      provider: leadRole.provider,
      modelId: leadRole.modelId,
      effort: leadRole.effort,
      dependsOn: [],
      targetFiles: [],
      stepKind: 'preflight',
      executionMode: 'plan',
      acceptanceCriteria: '全部路径与契约依赖已核对确认（只读）',
      enabled: true,
      status: 'pending',
      roundCount: 1,
      threadId: null,
      workItemId: null,
      workItemStepId: null,
      summary: '',
      error: null,
      startedAt: null,
      completedAt: null,
      durationMs: null,
      changedFiles: []
    })
  }

  const workItemByCode = new Map<string, WorkItemRecord>()
  const workItemByTitle = new Map<string, WorkItemRecord>()
  for (const wi of existingWorkItems) {
    if (wi.code) workItemByCode.set(normalizeTaskCodeKey(wi.code), wi)
    const wiMeta = parseJsonObjectSafe(wi.metaJson)
    if (typeof wiMeta.sourceCode === 'string' && wiMeta.sourceCode.trim()) {
      const sourceKey = normalizeTaskCodeKey(wiMeta.sourceCode)
      if (!workItemByCode.has(sourceKey)) {
        workItemByCode.set(sourceKey, wi)
      }
    }
    const wiTitleUpper = wi.title.trim().toUpperCase()
    workItemByTitle.set(wiTitleUpper, wi)
    const leadingMatch = wiTitleUpper.match(/^((?:T|WP|F|B|TASK)[-_]?\d+)\b/)
    if (leadingMatch?.[1]) {
      workItemByCode.set(normalizeTaskCodeKey(leadingMatch[1]), wi)
    }
  }

  const pendingTasks = parsed.tasks.filter((t) => t.status !== 'done')
  const codeToStepId = new Map<string, string>()
  const draftImplEntries: Array<{
    task: (typeof pendingTasks)[number]
    stepId: string
    dependsOnCodes: string[]
    modifyFiles: string[]
    createFiles: string[]
    outOfScope?: string
    smokeAcs: string[]
    matchedWorkItem: WorkItemRecord | null
    owner: 'lead' | 'implementer'
  }> = []

  pendingTasks.forEach((task, idx) => {
    const codeKey = task.code ? normalizeTaskCodeKey(task.code) : ''
    const matchedWorkItem =
      (codeKey ? workItemByCode.get(codeKey) : undefined) ??
      workItemByTitle.get(task.title.trim().toUpperCase()) ??
      null
    if (matchedWorkItem && matchedWorkItem.status === 'done') {
      return
    }
    const wiMeta = parseJsonObjectSafe(matchedWorkItem?.metaJson)
    const dependsOnCodes =
      task.dependsOn && task.dependsOn.length > 0
        ? task.dependsOn
        : parseMetaStringArray(wiMeta, 'dependsOn')
    const modifyFiles =
      task.modifyFiles && task.modifyFiles.length > 0
        ? task.modifyFiles
        : parseMetaStringArray(wiMeta, 'modifyFiles')
    const createFiles =
      task.createFiles && task.createFiles.length > 0
        ? task.createFiles
        : parseMetaStringArray(wiMeta, 'createFiles')
    const smokeAcs =
      task.smokeAcs && task.smokeAcs.length > 0
        ? task.smokeAcs
        : parseMetaStringArray(wiMeta, 'smokeAcs')
    const outOfScope =
      task.outOfScope ?? (typeof wiMeta.outOfScope === 'string' ? wiMeta.outOfScope : undefined)
    const owner: 'lead' | 'implementer' =
      task.owner === 'lead' || wiMeta.owner === 'lead' ? 'lead' : 'implementer'

    const rawStepId = codeKey
      ? `step-${codeKey.toLowerCase().replace(/[^a-z0-9_-]/g, '')}`
      : `step-impl-${idx + 1}`
    const stepId = steps.some((s) => s.id === rawStepId) ? `${rawStepId}-${idx + 1}` : rawStepId
    if (codeKey) {
      codeToStepId.set(codeKey, stepId)
    }
    draftImplEntries.push({
      task,
      stepId,
      dependsOnCodes,
      modifyFiles,
      createFiles,
      outOfScope,
      smokeAcs,
      matchedWorkItem,
      owner
    })
  })

  const usedHandles = new Set<string>(['lead', 'verifier'])
  const rawImplSteps: TeamPlanStep[] = draftImplEntries.map((entry, idx) => {
    const { task, stepId, dependsOnCodes, modifyFiles, createFiles, outOfScope, smokeAcs } = entry
    const isLeadTask = entry.owner === 'lead'
    const targetFiles = Array.from(new Set([...modifyFiles, ...createFiles]))
    const capabilityTag = isLeadTask
      ? 'planning'
      : inferCapabilityTag({
          roleName: `${task.moduleTag} ${task.title}`,
          teamSlot: 'implementer',
          targetFiles
        })
    const role = isLeadTask
      ? leadRole
      : selectRoleFromEffectiveRoster({
          roster,
          capabilityTag,
          teamSlot: 'implementer',
          targetFiles,
          fallbackDefault
        })
    const resolvedDeps: string[] = policy.runPreflight ? [preflightId] : []
    for (const depCode of dependsOnCodes) {
      const depStepId = codeToStepId.get(normalizeTaskCodeKey(depCode))
      if (depStepId && depStepId !== stepId && !resolvedDeps.includes(depStepId)) {
        resolvedDeps.push(depStepId)
      }
    }
    const handle = isLeadTask
      ? slugifyWorkerHandle(
          `lead-${(task.code || `task${idx + 1}`).toLowerCase()}`,
          idx,
          usedHandles,
          capabilityTag,
          'coordinator'
        )
      : slugifyWorkerHandle(task.code || role.roleKey, idx, usedHandles, capabilityTag, 'implementer')

    const verifyCommands = extractVerifyCommandsFromAcceptance(
      [task.acceptanceMd, entry.matchedWorkItem?.acceptanceMd ?? ''].join('\n'),
      verifyCommandAllowPrefixes
    )

    const descParts = [
      task.descriptionMd.trim() || task.title,
      task.steps.length > 0
        ? `子步骤：\n${task.steps.map((st) => `- [${st.isDone ? 'x' : ' '}] ${st.title}`).join('\n')}`
        : ''
    ].filter(Boolean)

    return {
      id: stepId,
      order: steps.length + idx + 1,
      title: task.code ? `${task.code} ${task.title}` : task.title,
      description: descParts.join('\n\n'),
      roleKey: role.roleKey,
      roleName: isLeadTask ? role.name || '主控规划' : role.name || '研发实施',
      workerHandle: handle,
      capabilityTag,
      teamSlot: isLeadTask ? 'coordinator' : 'implementer',
      owner: isLeadTask ? 'lead' : 'implementer',
      provider: role.provider,
      modelId: role.modelId,
      effort: role.effort,
      dependsOn: resolvedDeps,
      targetFiles,
      acceptanceCriteria:
        task.acceptanceMd.trim() ||
        (smokeAcs.length > 0 ? `通过关联冒烟 AC：${smokeAcs.join(', ')}` : '满足需求契约与本地检查'),
      enabled: true,
      status: 'pending',
      roundCount: 1,
      threadId: null,
      workItemId: entry.matchedWorkItem?.id ?? null,
      workItemStepId: null,
      stepKind: 'implement',
      executionMode: 'default',
      ...(verifyCommands.length > 0 ? { verifyCommands } : {}),
      ...(outOfScope ? { outOfScope } : {}),
      ...(smokeAcs.length > 0 ? { smokeAcs } : {}),
      autoHealCount: 0,
      lastBlockerHash: null,
      summary: '',
      error: null,
      startedAt: null,
      completedAt: null,
      durationMs: null,
      changedFiles: []
    }
  })

  // Apply disjoint file-ownership constraint ONLY among implement steps so parallel non-overlapping steps stay concurrent
  let guardedImplSteps = enforceDisjointParallelFileOwnership(rawImplSteps)

  // One full-stack implementer: the frozen -impl.md is handed over as-is, no per-capability split
  if (policy.singleImplementer) {
    const fullstackRole = selectRoleFromEffectiveRoster({
      roster,
      capabilityTag: 'fullstack',
      teamSlot: 'implementer',
      fallbackDefault
    })
    const implPath = parsed.bundle?.implPath ?? null
    const collapsedResult = collapseImplementSteps(guardedImplSteps, {
      title: (group) => `一体实施：${group.length} 个任务包（前后端一体）`,
      description: (group) =>
        [
          `按实施计划${implPath ? ` ${implPath}` : ''}一次性连续完成以下全部任务包（前后端一体，由你一人交付，无需等待其他实施端）：`,
          group
            .map((s) => `- ${s.title}${s.smokeAcs && s.smokeAcs.length > 0 ? `（冒烟 AC：${s.smokeAcs.join(', ')}）` : ''}`)
            .join('\n'),
          '按任务包依赖顺序实施；每完成一个任务包在 -impl.md 勾选对应项。各任务包的修改/新增文件、不做项与自查表以 -impl.md 为准，按需逐段阅读，不要全仓扫描。'
        ].join('\n\n'),
      overrides: {
        roleKey: fullstackRole.roleKey,
        roleName: fullstackRole.name || '一体实施',
        workerHandle: 'impl',
        provider: fullstackRole.provider,
        modelId: fullstackRole.modelId,
        effort: fullstackRole.effort
      }
    })
    const alignedSteps =
      collapsedResult.mergedGroups.length > 0
        ? collapsedResult.steps
        : collapsedResult.steps.map((s) =>
            isCollapsibleImplementStep(s)
              ? {
                  ...s,
                  roleKey: fullstackRole.roleKey,
                  provider: fullstackRole.provider,
                  modelId: fullstackRole.modelId,
                  effort: fullstackRole.effort
                }
              : s
          )
    guardedImplSteps = alignedSteps.map((s, idx) => ({ ...s, order: steps.length + idx + 1 }))
  }
  steps.push(...guardedImplSteps)

  const verifyDeps =
    guardedImplSteps.length > 0
      ? guardedImplSteps.map((s) => s.id)
      : policy.runPreflight
        ? [preflightId]
        : []

  const acSummary =
    parsed.acceptanceCases && parsed.acceptanceCases.length > 0
      ? parsed.acceptanceCases
          .map((ac) => `- ${ac.code} [${ac.priority.toUpperCase()}] ${ac.title}（预期：${ac.expectedMd || '见验收清单'}）`)
          .join('\n')
      : '对照三件套需求契约与实现改动执行只读核验'
  const selfCheckSummary =
    parsed.selfChecks && parsed.selfChecks.length > 0
      ? `\n自查门禁条目（${parsed.selfChecks.length} 项）：\n${parsed.selfChecks
          .slice(0, 12)
          .map((sc) => `- ${sc.code}: ${sc.requirement}`)
          .join('\n')}`
      : ''

  const acceptPath = parsed.bundle?.acceptPath ?? null
  const verifyRunsCommands = policy.verifyAccess === 'run_commands' && Boolean(acceptPath)
  steps.push({
    id: 'step-verify',
    order: steps.length + 1,
    title: verifyRunsCommands ? '独立验收执行与 AC 核验' : '独立只读验收与 AC 核验',
    description: [
      verifyRunsCommands
        ? `可启动服务、调接口、运行测试，逐条执行验收用例；严禁修改业务代码，唯一允许写入的文件是 ${acceptPath}。`
        : '严禁修改业务代码（Plan 只读模式），请逐条对照以下验收清单与实际 Diff 核验：',
      acSummary,
      selfCheckSummary
    ]
      .filter(Boolean)
      .join('\n'),
    roleKey: verifierRole.roleKey,
    roleName: verifierRole.name || '独立验收',
    workerHandle: 'verifier',
    capabilityTag: 'testing',
    teamSlot: 'tester',
    provider: verifierRole.provider,
    modelId: verifierRole.modelId,
    effort: verifierRole.effort,
    dependsOn: verifyDeps,
    targetFiles: verifyRunsCommands && acceptPath ? [acceptPath] : [],
    stepKind: 'verify',
    executionMode: verifyRunsCommands ? 'default' : 'plan',
    acceptanceCriteria:
      parsed.acceptanceCases && parsed.acceptanceCases.length > 0
        ? `输出每条 AC 结论：[ac:AC-xx:passed|failed|limited] <证据>`
        : '所有检查通过则输出 [done] 结论；发现缺陷输出 @<handle> [reject] <详情>',
    enabled: true,
    status: 'pending',
    roundCount: 1,
    threadId: null,
    workItemId: null,
    workItemStepId: null,
    summary: '',
    error: null,
    startedAt: null,
    completedAt: null,
    durationMs: null,
    changedFiles: []
  })

  return steps.map((s, idx) => ({ ...s, order: idx + 1 }))
}

function summarizeAssistantOutput(markdown: string): string {
  const withoutCode = markdown.replace(/```[\s\S]*?```/g, '').trim()
  const lines = withoutCode
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const preview = lines.slice(0, 4).join('\n')
  if (preview.length <= 360) return preview || '已完成步骤执行'
  return `${preview.slice(0, 357).trim()}…`
}

async function readProjectAgentsExcerpt(projectRoot: string): Promise<string | null> {
  try {
    const content = await readFile(join(projectRoot, 'AGENTS.md'), 'utf8')
    const trimmed = content.trim()
    if (!trimmed) return null
    return trimmed.length <= MAX_AGENTS_MD_CHARS
      ? trimmed
      : `${trimmed.slice(0, MAX_AGENTS_MD_CHARS).trimEnd()}\n...`
  } catch {
    return null
  }
}

/**
 * Workbench-native cross-CLI `/team` Multi-Agent Orchestrator.
 *
 * Inspired by `/swarm` (coordinator + shared board + disjoint file ownership + role workers),
 * while staying 100% controlled by Workbench so each role runs on its exact configured
 * Agent CLI (`claude`, `codex`, `antigravity`, `cursor`, `opencode`, `kimi`) & model,
 * requires explicit human `Run` approval after planning, surfaces runtime approvals & manual
 * steps cleanly, and automatically settles completed Bug/Feature deliveries into Project Management.
 */
export class TeamOrchestratorService {
  private readonly engine: TeamOrchestratorEngine
  private readonly store: TeamCollabStore
  private readonly gitService: TeamOrchestratorGitService
  private readonly planSyncService?: TeamOrchestratorPlanSyncService
  private readonly commandRunner: TeamCommandRunner
  private readonly onTeamEvent: (event: TeamStreamEvent) => void
  private readonly onWorkEvent: (event: WorkSyncEvent) => void
  private readonly onPmEvent?: (event: PmSyncEvent) => void
  private readonly onAttention?: (notice: TeamAttentionNotice) => void
  private readonly now: () => number

  private readonly activeThreads = new Map<string, ActiveThreadTrack>()
  private readonly notifiedAttentionKeys = new Map<string, Set<string>>()
  private readonly unsubscribeEngine: () => void

  constructor(options: TeamOrchestratorOptions) {
    this.engine = options.engine
    this.store = options.store
    this.gitService = options.gitService
    this.planSyncService = options.planSyncService
    this.commandRunner = options.commandRunner ?? defaultRunLocalVerifyCommand
    this.onTeamEvent = options.onTeamEvent
    this.onWorkEvent = options.onWorkEvent
    this.onPmEvent = options.onPmEvent
    this.onAttention = options.onAttention
    this.now = options.now ?? (() => Date.now())

    this.store.recoverStaleRuns()
    this.unsubscribeEngine = this.engine.onEvent((event) => {
      void this.handleEngineEvent(event)
    })
  }

  dispose(): void {
    this.unsubscribeEngine()
    this.activeThreads.clear()
  }

  /** Whether `threadId` is currently orchestrated by an active /team planning or step run. */
  isTrackedThread(threadId: string): boolean {
    return this.activeThreads.has(threadId)
  }

  getTeamProjectSettings(projectId: string): TeamProjectSettings {
    return this.store.getProjectSettings(projectId)
  }

  updateTeamProjectSettings(input: UpdateTeamProjectSettingsInput): TeamProjectSettings {
    const saved = this.store.upsertProjectSettings(input)
    this.onTeamEvent({
      type: 'team.project_settings_updated',
      settings: saved
    })
    return saved
  }

  listTeamRoleConfigs(projectId: string): TeamRoleConfig[] {
    const roles = this.engine.listProjectRoles(projectId)
    const saved = this.store.listRoleConfigs(projectId)
    const byKey = new Map(saved.map((c) => [c.roleKey, c]))

    return roles.map((role) => {
      const existing = byKey.get(role.roleKey)
      if (existing) return existing
      return {
        projectId,
        roleKey: role.roleKey,
        teamSlot: inferDefaultTeamRoleSlot(role.roleKey, role.name),
        effort: null,
        writeScope: inferDefaultWriteScope(role.roleKey, role.name),
        approvalPolicy: 'gate_high_risk',
        enabledForTeam: role.enabled,
        updatedAt: role.updatedAt
      }
    })
  }

  upsertTeamRoleConfig(input: UpsertTeamRoleConfigInput): TeamRoleConfig {
    const saved = this.store.upsertRoleConfig(input)
    this.onTeamEvent({
      type: 'team.roles_updated',
      projectId: input.projectId,
      configs: this.listTeamRoleConfigs(input.projectId)
    })
    return saved
  }

  async applyDefaultTeamPreset(projectId: string): Promise<{
    roles: ProjectRoleRecord[]
    configs: TeamRoleConfig[]
  }> {
    const defaultProvider = this.resolveProjectDefaultProvider(projectId)
    const installedProviders = await this.getInstalledProviders()
    const pickProvider = (preferred: ProviderId[]): ProviderId => {
      for (const p of preferred) {
        if (installedProviders.includes(p)) return p
      }
      return defaultProvider
    }

    const presetDefs: Array<{
      roleKey: string
      name: string
      teamSlot: TeamRoleSlot
      provider: ProviderId
      effort: EffortLevel
      writeScope: string
      responsibilitiesMd: string
      stageGatesJson: string
      sortOrder: number
    }> = [
      {
        roleKey: 'lead',
        name: '主控',
        teamSlot: 'coordinator',
        provider: pickProvider(['claude', 'antigravity', 'codex']),
        effort: 'high',
        writeScope: '只读调研代码并拆分任务（不直接改业务代码）',
        responsibilitiesMd:
          '负责接收需求或 Bug，阅读仓库架构与规范，拆解文件归属互斥的实施步骤、验收标准与人工确认点；处理阻断、裁决方案并把关最终放行，不直接修改业务代码。',
        stageGatesJson: JSON.stringify(['proposal', 'spec', 'plan']),
        sortOrder: 0
      },
      {
        roleKey: 'implementer',
        name: '实施',
        teamSlot: 'implementer',
        provider: pickProvider(['codex', 'claude', 'antigravity']),
        effort: 'high',
        writeScope: '计划步骤声明的目标文件（遵守文件边界守卫）',
        responsibilitiesMd:
          '负责按计划步骤完成代码改动（前端、后端与数据层均可），遵守项目规范与文件边界，完成后自检 typecheck / lint / test。',
        stageGatesJson: JSON.stringify(['implementing']),
        sortOrder: 1
      },
      {
        roleKey: 'tester',
        name: '测试',
        teamSlot: 'tester',
        provider: pickProvider(['claude', 'antigravity', 'codex']),
        effort: 'medium',
        writeScope: '测试目录与验证命令（运行 typecheck / lint / test 并审查 Diff）',
        responsibilitiesMd:
          '负责独立审查实施改动，补齐并运行自动化测试与验证命令，逐条核对验收标准，给出通过或阻断结论。',
        stageGatesJson: JSON.stringify(['testing']),
        sortOrder: 2
      }
    ]

    // The default team is exactly 主控 / 实施 / 测试: every other role is removed.
    const keepKeys = new Set(presetDefs.map((def) => def.roleKey))
    for (const role of this.engine.listProjectRoles(projectId)) {
      if (keepKeys.has(role.roleKey)) continue
      this.engine.deleteProjectRole(role.id)
      this.store.deleteRoleConfig(projectId, role.roleKey)
      this.onPmEvent?.({ type: 'role.deleted', projectId, roleId: role.id })
    }

    const defaultModelByProvider = new Map<ProviderId, string | null>()
    if (typeof this.engine.listProviderModels === 'function') {
      const projectRoot = this.engine.getProject(projectId)?.rootPath
      const uniqueProviders = Array.from(new Set(presetDefs.map((d) => d.provider)))
      await Promise.all(
        uniqueProviders.map(async (pid) => {
          try {
            const models = await this.engine.listProviderModels!(pid, projectRoot)
            const concrete = models.find((m) => m.id && m.id !== 'default') ?? models[0] ?? null
            defaultModelByProvider.set(pid, concrete?.id ?? null)
          } catch {
            defaultModelByProvider.set(pid, null)
          }
        })
      )
    }

    for (const def of presetDefs) {
      this.engine.upsertProjectRole({
        projectId,
        roleKey: def.roleKey,
        name: def.name,
        assigneeType: 'bot',
        assigneeName: def.name,
        provider: def.provider,
        modelId: defaultModelByProvider.get(def.provider) ?? null,
        responsibilitiesMd: def.responsibilitiesMd,
        stageGatesJson: def.stageGatesJson,
        enabled: true,
        sortOrder: def.sortOrder
      })
      this.store.upsertRoleConfig({
        projectId,
        roleKey: def.roleKey,
        teamSlot: def.teamSlot,
        effort: def.effort,
        writeScope: def.writeScope,
        approvalPolicy: 'gate_high_risk',
        enabledForTeam: true
      })
    }

    const roles = this.engine.listProjectRoles(projectId)
    const configs = this.listTeamRoleConfigs(projectId)
    for (const role of roles) {
      this.onPmEvent?.({ type: 'role.updated', projectId, role })
    }
    this.onTeamEvent({ type: 'team.roles_updated', projectId, configs })
    return { roles, configs }
  }

  /** Drop the /team config of a deleted project role so a later role reusing the key starts clean. */
  removeTeamRoleConfig(projectId: string, roleKey: string): void {
    if (!this.store.deleteRoleConfig(projectId, roleKey)) return
    this.onTeamEvent({
      type: 'team.roles_updated',
      projectId,
      configs: this.listTeamRoleConfigs(projectId)
    })
  }

  listTeamRuns(projectId?: string | null, sourceThreadId?: string | null): TeamRunRecord[] {
    return this.store.listRuns(projectId, sourceThreadId)
  }

  getTeamRun(runId: string): TeamRunRecord | null {
    return this.store.getRun(runId)
  }

  listProjectChangeLogs(projectId?: string | null): ProjectChangeLogRecord[] {
    return this.store.listChangeLogs(projectId)
  }

  recordExternalDeliveryChangeLog(input: {
    projectId: string
    workItemId?: string | null
    planId?: string | null
    sourceThreadId?: string | null
    kind: WorkItemKind
    title: string
    summary: string
    changedFiles: ChangedFileStat[]
    baseCommit?: string | null
    commitHash?: string | null
  }): ProjectChangeLogRecord {
    const projectPref = this.engine.getEffectiveProjectPreference(input.projectId)
    const entry: ProjectChangeLogRecord = {
      id: `chg_${randomUUID().slice(0, 10)}`,
      projectId: input.projectId,
      runId: null,
      workItemId: input.workItemId ?? null,
      planId: input.planId ?? null,
      sourceThreadId: input.sourceThreadId ?? null,
      kind: input.kind,
      title: input.title,
      summary: input.summary,
      rolesUsed: [
        {
          roleKey: 'implementer',
          roleName: '单 Agent 直做',
          provider: projectPref.provider,
          modelId: projectPref.modelId
        }
      ],
      changedFiles: input.changedFiles,
      baseCommit: input.baseCommit ?? null,
      commitHash: input.commitHash ?? null,
      durationMs: null,
      completedAt: Date.now()
    }
    this.store.addChangeLog(entry)
    this.onTeamEvent({ type: 'team.changelog_added', entry })
    return entry
  }

  async recordQuickDelivery(input: RecordQuickDeliveryInput): Promise<RecordQuickDeliveryResult> {
    const project = this.engine.getProject(input.projectId)
    if (!project) {
      throw new Error(`未找到目标工程（${input.projectId}）`)
    }
    const cleanTitle = input.title.trim()
    if (!cleanTitle) {
      throw new Error('请填写要记录的功能或改动说明')
    }
    const now = Date.now()
    const [changedFiles, headCommit] = await Promise.all([
      this.gitService.getWorkingDiffStats(project.rootPath, null).catch(() => []),
      this.gitService.getHeadCommit(project.rootPath).catch(() => null)
    ])
    const kind = input.kind ?? inferWorkItemKindFromPrompt(cleanTitle)
    const summary = input.summary?.trim() || cleanTitle

    const createdWorkItem = this.engine.createWorkItem({
      projectId: project.id,
      kind,
      title: cleanTitle.slice(0, 140),
      descriptionMd: summary,
      status: 'done',
      priority: kind === 'bug' ? 'p1' : 'p2',
      metaJson: JSON.stringify({
        source: 'quick_log',
        sourceThreadId: input.sourceThreadId ?? null
      })
    })
    const workItem =
      this.engine.updateWorkItem(createdWorkItem.id, {
        status: 'done',
        changedFilesJson: JSON.stringify(changedFiles),
        headCommit,
        completedAt: now
      }) ?? createdWorkItem
    this.onWorkEvent({
      type: 'workItem.updated',
      projectId: project.id,
      workItem
    })

    const changeLog = this.recordExternalDeliveryChangeLog({
      projectId: project.id,
      workItemId: workItem.id,
      sourceThreadId: input.sourceThreadId ?? null,
      kind,
      title: workItem.title,
      summary,
      changedFiles,
      commitHash: headCommit
    })
    return { workItem, changeLog }
  }

  async startTeamPlanning(input: StartTeamPlanningInput): Promise<TeamRunRecord> {
    const project = this.engine.getProject(input.projectId)
    if (!project) {
      throw new Error(`未找到目标工程（${input.projectId}）`)
    }
    const {
      cleanedPrompt: cleanPrompt,
      executionMode: inlineMode,
      costProfile: inlineProfile
    } = extractInlineTeamFlags(input.prompt)
    if (!cleanPrompt) {
      throw new Error('请输入要协同规划的需求或 Bug 描述')
    }

    const projectSettings = this.store.getProjectSettings(project.id)
    const executionMode = resolveTeamExecutionMode({
      explicit: input.executionMode ?? inlineMode,
      permissionMode: this.resolveLaunchPermission(project.id, input.sourceThreadId, input.permissionMode),
      projectDefault: projectSettings.defaultExecutionMode
    })
    const costProfile: TeamCostProfile =
      input.costProfile ?? inlineProfile ?? projectSettings.costProfile ?? 'balanced'
    const enableDeterministicGate = projectSettings.enableDeterministicGate ?? true
    const tokenBudgetSoftLimit = projectSettings.tokenBudgetSoftLimit ?? null
    const maxReviewRounds =
      typeof input.maxReviewRounds === 'number' && Number.isFinite(input.maxReviewRounds)
        ? Math.max(1, Math.min(6, Math.round(input.maxReviewRounds)))
        : projectSettings.maxReviewRounds

    const roster = this.resolveEffectiveTeamRoster(project.id)
    const projectPref = this.engine.getEffectiveProjectPreference(project.id)
    const coordinator = roster.find((r) => r.enabledForTeam && r.teamSlot === 'coordinator')
    const coordinatorProvider: ProviderId =
      coordinator?.provider ??
      input.preferredProvider ??
      projectPref.provider ??
      this.resolveProjectDefaultProvider(project.id)
    const coordinatorModelId =
      coordinator !== undefined
        ? coordinator.modelId
        : (input.preferredModelId ?? projectPref.modelId ?? null)
    const coordinatorEffort: EffortLevel =
      coordinator?.effort ?? input.preferredEffort ?? projectPref.effort ?? 'high'

    const now = Date.now()
    const runId = `team_${randomUUID().slice(0, 10)}`
    const initialTitle = summarizePromptAsTitle(cleanPrompt)
    const initialKind = inferWorkItemKindFromPrompt(cleanPrompt)
    const initialPriority = inferPriorityFromPrompt(cleanPrompt)

    // Immediately register/sync a Kanban card in `planning` lane so the board reflects live planning!
    let linkedWorkItemId = input.workItemId ?? null
    if (linkedWorkItemId) {
      const existingWi = this.engine.getWorkItem(linkedWorkItemId)
      if (existingWi) {
        const updatedWi = this.engine.updateWorkItem(linkedWorkItemId, {
          status: 'planning',
          metaJson: JSON.stringify({
            teamRunId: runId,
            source: 'team_command',
            costProfile,
            executionMode
          })
        })
        if (updatedWi) {
          this.onWorkEvent({
            type: 'workItem.updated',
            projectId: project.id,
            workItem: updatedWi
          })
        }
      } else {
        linkedWorkItemId = null
      }
    }
    if (!linkedWorkItemId) {
      const createdWi = this.engine.createWorkItem({
        projectId: project.id,
        kind: initialKind,
        title: initialTitle,
        descriptionMd: cleanPrompt,
        status: 'planning',
        priority: initialPriority,
        metaJson: JSON.stringify({
          teamRunId: runId,
          source: 'team_command',
          costProfile,
          executionMode
        })
      })
      linkedWorkItemId = createdWi.id
      this.onWorkEvent({
        type: 'workItem.updated',
        projectId: project.id,
        workItem: createdWi
      })
    }

    const coordThread = this.engine.createThread({
      projectId: project.id,
      title: `Team 规划 · ${initialTitle}`,
      provider: coordinatorProvider,
      modelId: coordinatorModelId,
      effort: coordinatorEffort,
      workItemId: linkedWorkItemId,
      threadKind: 'task_exec'
    })

    const modeBadge = executionMode === 'auto' ? '全自动 Auto' : '确认启动'
    const profileBadge =
      costProfile === 'eco' ? '省流 Eco' : costProfile === 'max' ? '顶配 Max' : '均衡 Balanced'
    const initialMessage: TeamBoardMessage = {
      id: `tmsg_${randomUUID().slice(0, 8)}`,
      runId,
      seq: 1,
      stepId: null,
      fromRole: '用户',
      toRole: coordinator?.name ?? '架构规划总控',
      provider: coordinatorProvider,
      modelId: coordinatorModelId,
      kind: 'plan',
      content: `[${modeBadge} · ${profileBadge}] ${cleanPrompt}`,
      artifactFiles: [],
      createdAt: now
    }

    let run: TeamRunRecord = {
      id: runId,
      projectId: project.id,
      sourceThreadId: input.sourceThreadId ?? null,
      coordinatorThreadId: coordThread.id,
      roleThreads: { lead: coordThread.id },
      roleThreadHistory: { lead: [coordThread.id] },
      coordinatorProvider,
      coordinatorModelId,
      coordinatorEffort,
      executionMode,
      costProfile,
      enableDeterministicGate,
      tokenBudgetSoftLimit,
      budgetPaused: false,
      coordinatorUsage: createEmptyTokenUsage(),
      totalUsage: createEmptyTokenUsage(),
      gateChecksSavedAiTurns: 0,
      maxReviewRounds,
      reviewRoundCount: 0,
      peerAskCount: 0,
      dynamicRoster: true,
      userPrompt: cleanPrompt,
      title: initialTitle,
      summary: '正在由强脑总控只读调研并压缩高密度施工蓝图（避免下游重复读库省 Token）…',
      kind: initialKind,
      priority: initialPriority,
      status: 'planning',
      steps: [],
      boardMessages: [initialMessage],
      pendingApproval: null,
      planId: null,
      workItemId: linkedWorkItemId,
      baseCommit: null,
      finalCommit: null,
      changedFiles: [],
      error: null,
      createdAt: now,
      startedAt: null,
      completedAt: null,
      updatedAt: now
    }

    run = this.store.saveRun(run)
    this.emitRun(run)

    const agentsGuide = await readProjectAgentsExcerpt(project.rootPath)
    const planningPrompt = this.buildCoordinatorPlanningPrompt({
      project,
      userPrompt: cleanPrompt,
      roster,
      agentsGuide,
      executionMode,
      costProfile,
      projectSettings
    })

    this.activeThreads.set(coordThread.id, {
      runId,
      phase: 'planning',
      accumulatedText: ''
    })

    try {
      const turn = await this.engine.sendTurn({
        threadId: coordThread.id,
        text: planningPrompt,
        provider: coordinatorProvider,
        modelId: coordinatorModelId,
        effort: coordinatorEffort,
        persistPreference: false
      })
      const track = this.activeThreads.get(coordThread.id)
      if (track) track.turnId = turn.assistantTurnId
    } catch (err) {
      this.activeThreads.delete(coordThread.id)
      const errMsg = err instanceof Error ? err.message : '启动规划总控失败'
      run = this.store.saveRun({
        ...run,
        status: 'failed',
        error: errMsg,
        boardMessages: [
          ...run.boardMessages,
          this.makeBoardMessage(run, {
            fromRole: coordinator?.name ?? '总控规划',
            toRole: '用户',
            provider: coordinatorProvider,
            modelId: coordinatorModelId,
            kind: 'error',
            content: `规划阶段启动失败：${errMsg}`
          })
        ]
      })
      this.emitRun(run)
    }

    return run
  }

  /**
   * Compiles a frozen `plan_format: 3` Triad Bundle (`spec` + `impl` + `accept`) into a
   * deterministic multi-role TeamRun DAG (Preflight Lead -> Disjoint Workers -> Read-Only Verifier)
   * without spending a planning LLM round.
   */
  async startTriadAutopilot(input: StartTriadAutopilotInput): Promise<TeamRunRecord> {
    const project = this.engine.getProject(input.projectId)
    if (!project) {
      throw new Error(`未找到目标工程（${input.projectId}）`)
    }
    const plan = this.engine.getPlan?.(input.planId) ?? null
    if (!plan) {
      throw new Error(`未找到目标计划（${input.planId}）`)
    }
    if (!plan.sourcePath) {
      throw new Error(`计划「${plan.title}」未绑定本地三件套 Markdown 文件`)
    }

    const parsed = await parsePlanBundle(project.rootPath, plan.sourcePath)
    const existingWorkItems =
      this.engine.listWorkItems?.(project.id, { planId: plan.id }) ?? []

    const projectSettings = this.store.getProjectSettings(project.id)
    const executionMode = resolveTeamExecutionMode({
      explicit: input.executionMode,
      permissionMode: this.resolveLaunchPermission(project.id, null, input.permissionMode),
      projectDefault: projectSettings.defaultExecutionMode
    })
    const policy = normalizeTriadAutopilotPolicy({
      ...input.policy,
      maxReviewRounds: input.policy?.maxReviewRounds ?? projectSettings.maxReviewRounds,
      tokenBudgetSoftLimit:
        input.policy?.tokenBudgetSoftLimit !== undefined
          ? input.policy.tokenBudgetSoftLimit
          : projectSettings.tokenBudgetSoftLimit,
      // Auto runs go straight from implementer smoke to tester verification (no extra click)
      confirmBeforeVerify:
        input.policy?.confirmBeforeVerify ?? (executionMode === 'auto' ? false : undefined)
    })

    const roster = this.resolveEffectiveTeamRoster(project.id)
    const projectPref = this.engine.getEffectiveProjectPreference(project.id)
    const fallbackDefault = {
      provider: input.preferredProvider ?? projectPref.provider ?? this.resolveProjectDefaultProvider(project.id),
      modelId: input.preferredModelId !== undefined ? input.preferredModelId : (projectPref.modelId ?? null),
      effort: (input.preferredEffort !== undefined ? input.preferredEffort : (projectPref.effort ?? 'high')) as EffortLevel | null
    }

    const coordinator = selectRoleFromEffectiveRoster({
      roster,
      capabilityTag: 'planning',
      teamSlot: 'coordinator',
      fallbackDefault
    })

    const steps = compileTriadBundleToSteps({
      parsed,
      existingWorkItems,
      roster,
      policy,
      fallbackDefault,
      verifyCommandAllowPrefixes: projectSettings.verifyCommandAllowPrefixes
    })

    const now = Date.now()
    const runId = `team_${randomUUID().slice(0, 10)}`
    const coordThread = this.engine.createThread({
      projectId: project.id,
      title: `三角色闭环 · ${plan.code} ${plan.title}`,
      provider: coordinator.provider,
      modelId: coordinator.modelId,
      effort: coordinator.effort,
      threadKind: 'task_exec'
    })

    const baseCommit = await this.gitService.getHeadCommit(project.rootPath).catch(() => null)
    const boardMessages: TeamBoardMessage[] = [
      {
        id: `tmsg_${randomUUID().slice(0, 8)}`,
        runId,
        seq: 1,
        stepId: null,
        fromRole: '用户',
        toRole: coordinator.name || '主控规划',
        provider: coordinator.provider,
        modelId: coordinator.modelId,
        kind: 'plan',
        content: `[三角色自动闭环 · ${plan.code}] 已确定性编译 ${steps.length} 个执行步骤（Tier A 自动自愈=${policy.autoHealTierA ? '开' : '关'}，Tier B 审批=${policy.requireTierBApproval ? '开' : '关'}）。`,
        artifactFiles: [plan.sourcePath],
        createdAt: now
      }
    ]

    if (policy.verifyAccess === 'run_commands' && !parsed.bundle?.acceptPath) {
      boardMessages.push({
        id: `tmsg_${randomUUID().slice(0, 8)}`,
        runId,
        seq: boardMessages.length + 1,
        stepId: 'step-verify',
        fromRole: '协同编排器',
        toRole: '用户',
        provider: null,
        modelId: null,
        kind: 'gate',
        content: '未找到 -accept.md 验收清单，测试端已回退为只读核验模式。',
        artifactFiles: [],
        createdAt: now
      })
    }

    if (parsed.blockers && parsed.blockers.length > 0) {
      boardMessages.push({
        id: `tmsg_${randomUUID().slice(0, 8)}`,
        runId,
        seq: boardMessages.length + 1,
        stepId: null,
        fromRole: '三件套解析器',
        toRole: coordinator.name || '主控规划',
        provider: null,
        modelId: null,
        kind: 'blocked',
        content: `开工前检测到 ${parsed.blockers.length} 项核对提示：\n${parsed.blockers.map((b) => `- [${b.tier}] ${b.title}`).join('\n')}`,
        artifactFiles: [],
        createdAt: now
      })
    }

    const sharedContextPack = [
      `三件套交付包：${plan.code} · ${parsed.title}`,
      parsed.bundle?.specPath ? `需求契约：${parsed.bundle.specPath}` : '',
      parsed.bundle?.implPath ? `实施计划：${parsed.bundle.implPath}` : `实施计划：${plan.sourcePath}`,
      parsed.bundle?.acceptPath ? `验收清单：${parsed.bundle.acceptPath}` : '',
      parsed.goal ? `目标：${parsed.goal}` : ''
    ]
      .filter(Boolean)
      .join('\n')

    let run: TeamRunRecord = {
      id: runId,
      projectId: project.id,
      sourceThreadId: null,
      coordinatorThreadId: coordThread.id,
      roleThreads: { lead: coordThread.id },
      roleThreadHistory: { lead: [coordThread.id] },
      coordinatorProvider: coordinator.provider,
      coordinatorModelId: coordinator.modelId,
      coordinatorEffort: coordinator.effort,
      executionMode,
      costProfile: projectSettings.costProfile ?? 'balanced',
      complexity: steps.length >= 5 ? 'L' : steps.length >= 3 ? 'M' : 'S',
      sharedContextPack,
      enableDeterministicGate: projectSettings.enableDeterministicGate ?? true,
      tokenBudgetSoftLimit: policy.tokenBudgetSoftLimit ?? null,
      budgetPaused: false,
      coordinatorUsage: createEmptyTokenUsage(),
      totalUsage: createEmptyTokenUsage(),
      gateChecksSavedAiTurns: 0,
      maxReviewRounds: policy.maxReviewRounds,
      reviewRoundCount: 0,
      peerAskCount: 0,
      dynamicRoster: true,
      triadBundle: parsed.bundle ?? null,
      autopilotPolicy: policy,
      activeBlocker: null,
      acceptanceOutcomes: [],
      userPrompt: `${plan.code} ${plan.title}`,
      title: `${plan.code} · ${parsed.title}`,
      summary: parsed.goal || `${plan.title} 三角色自动闭环`,
      kind: 'feature',
      priority: 'p1',
      status: 'awaiting_run',
      steps,
      boardMessages,
      pendingApproval: null,
      planId: plan.id,
      workItemId: null,
      baseCommit,
      finalCommit: null,
      changedFiles: [],
      error: null,
      createdAt: now,
      startedAt: null,
      completedAt: null,
      updatedAt: now
    }

    run = this.store.saveRun(run)
    this.emitRun(run)

    if (executionMode === 'auto') {
      const started = await this.approveAndRunTeamPlan(run.id)
      return started ?? run
    }

    return run
  }

  updateTeamPlanStep(
    runId: string,
    stepId: string,
    patch: UpdateTeamStepPatch
  ): TeamRunRecord | null {
    const run = this.store.getRun(runId)
    if (!run) return null
    const updatedSteps = run.steps.map((step) => {
      if (step.id !== stepId) return step
      const hasModelPatch =
        patch.provider !== undefined || patch.modelId !== undefined || patch.effort !== undefined
      return {
        ...step,
        ...(patch.title !== undefined ? { title: patch.title.trim() || step.title } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(patch.roleKey !== undefined ? { roleKey: patch.roleKey } : {}),
        ...(patch.roleName !== undefined ? { roleName: patch.roleName } : {}),
        ...(patch.workerHandle !== undefined ? { workerHandle: patch.workerHandle } : {}),
        ...(patch.capabilityTag !== undefined ? { capabilityTag: patch.capabilityTag } : {}),
        ...(patch.teamSlot !== undefined ? { teamSlot: patch.teamSlot } : {}),
        ...(patch.provider !== undefined ? { provider: patch.provider } : {}),
        ...(patch.modelId !== undefined ? { modelId: patch.modelId } : {}),
        ...(patch.effort !== undefined ? { effort: patch.effort } : {}),
        ...(hasModelPatch ? { modelManuallyOverridden: true } : {}),
        ...(patch.targetFiles !== undefined ? { targetFiles: patch.targetFiles } : {}),
        ...(patch.manualAction !== undefined ? { manualAction: patch.manualAction } : {}),
        ...(patch.manualInstruction !== undefined
          ? { manualInstruction: patch.manualInstruction }
          : {}),
        ...(patch.enabled !== undefined
          ? {
              enabled: patch.enabled,
              status: (patch.enabled
                ? step.status === 'skipped'
                  ? 'pending'
                  : step.status
                : 'skipped') as TeamPlanStep['status']
            }
          : {})
      }
    })
    const saved = this.store.saveRun({
      ...run,
      steps: enforceDisjointParallelFileOwnership(updatedSteps)
    })
    this.emitRun(saved)
    return saved
  }

  /**
   * Hot-switches a worker step's Agent CLI / Model / Effort while preserving its persistent
   * threadId & conversation transcript (just like `/swarm`'s `model` action).
   * When `resume` is true, immediately continues execution on the new CLI/model.
   */
  async switchTeamStepModel(input: SwitchTeamStepModelInput): Promise<TeamRunRecord | null> {
    const run = this.store.getRun(input.runId)
    if (!run) return null
    const step = run.steps.find((s) => s.id === input.stepId)
    if (!step) return null

    const nextEffort = input.effort !== undefined ? input.effort : step.effort
    const handleLabel = this.formatStepActor(step)

    if (step.threadId && this.activeThreads.has(step.threadId)) {
      this.activeThreads.delete(step.threadId)
      try {
        await this.engine.stopTurn(step.threadId)
      } catch {
        // Ignore if already idle
      }
    }

    if (step.threadId && typeof this.engine.updateThreadSelection === 'function') {
      await this.engine.updateThreadSelection(
        step.threadId,
        {
          provider: input.provider,
          modelId: input.modelId,
          effort: nextEffort
        },
        { persistPreference: false }
      )
    }

    const nextRound = input.resume ? (step.roundCount ?? 1) + 1 : (step.roundCount ?? 1)
    const modelLabel = `${input.provider}${input.modelId ? ` / ${input.modelId}` : ''}`
    const updatedRun = this.store.saveRun({
      ...run,
      status: input.resume ? 'running' : run.status,
      error: input.resume ? null : run.error,
      pendingApproval:
        run.pendingApproval?.stepId === step.id && input.resume ? null : run.pendingApproval,
      steps: run.steps.map((s) =>
        s.id === step.id
          ? {
              ...s,
              provider: input.provider,
              modelId: input.modelId,
              effort: nextEffort,
              modelManuallyOverridden: true,
              roundCount: nextRound,
              ...(input.resume ? { status: 'pending' as const, error: null } : {})
            }
          : s
      ),
      boardMessages: [
        ...run.boardMessages,
        this.makeBoardMessage(run, {
          stepId: step.id,
          fromRole: '用户',
          toRole: handleLabel,
          provider: input.provider,
          modelId: input.modelId,
          kind: 'update',
          content: step.threadId
            ? `热切换模型 → ${modelLabel}（保留原上下文线程，${input.resume ? '立即继续执行' : '等待下次唤醒'}）。`
            : `已将 ${handleLabel} 切换至 ${modelLabel}。`
        })
      ]
    })
    this.emitRun(updatedRun)

    if (input.resume) {
      const resumePrompt = step.threadId
        ? [
            `[模型已热切换至 ${modelLabel} — 原会话历史已保留]`,
            `你正在继续负责步骤 #${step.order}「${step.title}」（${handleLabel}）。`,
            step.error ? `上一轮中断原因：${step.error}` : '',
            this.buildBoardDigestSection(updatedRun),
            `请接着已有进展继续完成本步骤目标，并在完成后汇报 [done] 摘要。`
          ]
            .filter(Boolean)
            .join('\n\n')
        : undefined
      await this.launchWorkerStep(updatedRun.id, step.id, resumePrompt, { preserveContext: true })
    }

    return this.store.getRun(updatedRun.id)
  }

  /**
   * Lets the user post directly onto the live Shared Board (optionally @mentioning a worker handle)
   * to steer or wake a specific worker on its persistent thread mid-run or post-run.
   */
  async postTeamBoardMessage(input: PostTeamBoardMessageInput): Promise<TeamRunRecord | null> {
    const run = this.store.getRun(input.runId)
    if (!run) return null
    const content = input.content.trim()
    if (!content) {
      throw new Error('请输入要发送到协同板的指令内容')
    }

    const explicitHandle = input.targetHandle?.replace(/^@+/, '').trim().toLowerCase() || null
    const mentionMatch = content.match(/@([a-z0-9][a-z0-9_-]{0,23})/i)
    const targetCandidate = explicitHandle || mentionMatch?.[1]?.toLowerCase() || null
    const targetStep = targetCandidate ? this.findStepByHandle(run, targetCandidate) : null
    const refs = extractSeqRefs(content)

    const boardMsg = this.makeBoardMessage(run, {
      stepId: targetStep?.id ?? null,
      fromRole: '用户',
      toRole: targetStep ? this.formatStepActor(targetStep) : '全体协同角色',
      provider: targetStep?.provider ?? null,
      modelId: targetStep?.modelId ?? null,
      kind: 'brief',
      content,
      refs
    })

    const canWakeTarget =
      Boolean(targetStep) &&
      !targetStep!.manualAction &&
      run.status !== 'planning' &&
      run.status !== 'awaiting_run' &&
      !(targetStep!.threadId && this.activeThreads.has(targetStep!.threadId))

    const nextRun = this.store.saveRun({
      ...run,
      ...(canWakeTarget
        ? {
            status: 'running' as const,
            error: null,
            steps: run.steps.map((s) =>
              s.id === targetStep!.id
                ? {
                    ...s,
                    status: 'pending' as const,
                    error: null,
                    manualKind: undefined,
                    manualInstruction: undefined,
                    roundCount: (s.roundCount ?? 1) + 1
                  }
                : s
            )
          }
        : {}),
      boardMessages: [...run.boardMessages, boardMsg]
    })
    this.emitRun(nextRun)

    if (canWakeTarget && targetStep) {
      const steerPrompt = [
        `[用户实时协同板指令 #${boardMsg.seq}]`,
        `用户对 ${this.formatStepActor(targetStep)} 下发了新指令：`,
        content,
        this.buildBoardDigestSection(nextRun),
        `请结合已有上下文执行该补充指示；如有需要可用 @<handle> [ask] 或 @<handle> [handoff] 联动其他成员，完成后回复 [done] 摘要。`
      ].join('\n\n')
      await this.launchWorkerStep(nextRun.id, targetStep.id, steerPrompt, { preserveContext: true })
      return this.store.getRun(nextRun.id)
    }

    return nextRun
  }

  async approveAndRunTeamPlan(runId: string): Promise<TeamRunRecord | null> {
    const existing = this.store.getRun(runId)
    if (!existing) return null
    if (existing.status === 'running' || existing.status === 'planning') return existing

    const project = this.engine.getProject(existing.projectId)
    if (!project) return null

    const baseCommit =
      existing.baseCommit ?? (await this.gitService.getHeadCommit(project.rootPath))
    const now = Date.now()

    const roster = this.resolveEffectiveTeamRoster(existing.projectId)
    const activeRoster = roster.filter((r) => r.enabledForTeam)
    const rosterPool = activeRoster.length > 0 ? activeRoster : roster
    const projectPref = this.engine.getEffectiveProjectPreference(existing.projectId)
    const fallbackDefault = {
      provider: projectPref.provider ?? this.resolveProjectDefaultProvider(existing.projectId),
      modelId: projectPref.modelId ?? null,
      effort: projectPref.effort ?? ('high' as EffortLevel)
    }

    let nextCoordProvider = existing.coordinatorProvider
    let nextCoordModelId = existing.coordinatorModelId
    let nextCoordEffort = existing.coordinatorEffort
    let nextCoordThreadId = existing.coordinatorThreadId
    let nextRoleThreads = existing.roleThreads ? { ...existing.roleThreads } : undefined

    const hasCoordinatorRole = rosterPool.some((r) => r.teamSlot === 'coordinator')
    if (hasCoordinatorRole) {
      const latestCoordinator = selectRoleFromEffectiveRoster({
        roster,
        capabilityTag: 'planning',
        teamSlot: 'coordinator',
        fallbackDefault
      })
      nextCoordProvider = latestCoordinator.provider
      nextCoordModelId = latestCoordinator.modelId
      nextCoordEffort = latestCoordinator.effort
      if (nextCoordThreadId) {
        const coordThread = this.engine.getThread(nextCoordThreadId)
        if (coordThread && coordThread.provider !== nextCoordProvider) {
          nextCoordThreadId = null
          if (nextRoleThreads?.lead) {
            delete nextRoleThreads.lead
          }
        }
      }
    }

    const isTriadRun = Boolean(existing.triadBundle) || existing.flowKind === 'guided_plan'
    const costProfile: TeamCostProfile = existing.costProfile ?? 'balanced'
    const complexity: TeamTaskComplexity =
      existing.complexity ??
      (existing.steps.length <= 2 ? 'S' : existing.steps.length <= 3 ? 'M' : 'L')

    const resetSteps = existing.steps.map((s) => {
      if (!s.enabled) return { ...s, status: 'skipped' as const }
      const baseStep = s.status === 'failed' ? { ...s, status: 'pending' as const, error: null } : s
      if (
        rosterPool.length > 0 &&
        !baseStep.modelManuallyOverridden &&
        !baseStep.manualAction &&
        (baseStep.status === 'pending' || baseStep.status === 'failed')
      ) {
        const hasSlotRole =
          baseStep.owner === 'lead' || baseStep.teamSlot === 'coordinator'
            ? hasCoordinatorRole
            : rosterPool.some(
                (r) =>
                  r.teamSlot === baseStep.teamSlot ||
                  (baseStep.teamSlot === 'reviewer' && r.teamSlot === 'tester') ||
                  (baseStep.teamSlot === 'tester' && r.teamSlot === 'reviewer') ||
                  (baseStep.roleKey && r.roleKey.toLowerCase() === baseStep.roleKey.toLowerCase())
              )
        if (hasSlotRole) {
          const freshRole =
            baseStep.owner === 'lead' || baseStep.teamSlot === 'coordinator'
              ? selectRoleFromEffectiveRoster({
                  roster,
                  capabilityTag: 'planning',
                  teamSlot: 'coordinator',
                  fallbackDefault
                })
              : selectRoleFromEffectiveRoster({
                  roster,
                  capabilityTag: baseStep.capabilityTag ?? 'fullstack',
                  roleKey: baseStep.roleKey,
                  teamSlot: baseStep.teamSlot,
                  targetFiles: baseStep.targetFiles,
                  fallbackDefault
                })
          const nextEffort = isTriadRun
            ? freshRole.effort
            : resolveEffortForCostProfile(costProfile, freshRole.effort, baseStep.teamSlot, complexity)
          let nextThreadId = baseStep.threadId
          if (nextThreadId) {
            const stepThread = this.engine.getThread(nextThreadId)
            if (stepThread && stepThread.provider !== freshRole.provider) {
              nextThreadId = null
            }
          }
          return {
            ...baseStep,
            provider: freshRole.provider,
            modelId: freshRole.modelId,
            effort: nextEffort,
            threadId: nextThreadId
          }
        }
      }
      return baseStep
    })

    const bumpedBudget =
      existing.budgetPaused && existing.tokenBudgetSoftLimit
        ? Math.round(existing.tokenBudgetSoftLimit * 1.5)
        : existing.tokenBudgetSoftLimit

    const shouldAskGuidedCases =
      existing.flowKind === 'guided_plan' &&
      !existing.guidedTestCases &&
      !existing.budgetPaused

    const nextBoardMessages = [
      ...existing.boardMessages,
      this.makeBoardMessage(existing, {
        fromRole: '用户',
        toRole: '全体协同角色',
        kind: 'brief',
        content: existing.budgetPaused
          ? `已放行预算上限并继续执行（新软预算阈值：${bumpedBudget?.toLocaleString() ?? '不限'} tokens）。`
          : `已批准实施计划并启动执行（共 ${resetSteps.filter((s) => s.enabled).length} 个生效步骤）。`
      }),
      ...(shouldAskGuidedCases
        ? [
            this.makeBoardMessage(existing, {
              fromRole: '主控规划',
              toRole: '用户',
              provider: nextCoordProvider,
              modelId: nextCoordModelId,
              kind: 'ask' as const,
              content:
                '实施端已按计划开始编码与冒烟验证。是否需要根据本次需求/改动编写测试用例进行测试？选「否」则仅由实施端完成代码与冒烟测试。'
            })
          ]
        : [])
    ]

    const run = this.store.saveRun({
      ...existing,
      coordinatorProvider: nextCoordProvider,
      coordinatorModelId: nextCoordModelId,
      coordinatorEffort: nextCoordEffort,
      coordinatorThreadId: nextCoordThreadId,
      ...(nextRoleThreads ? { roleThreads: nextRoleThreads } : {}),
      ...(shouldAskGuidedCases
        ? {
            guidedTestCases: {
              status: 'pending' as const,
              threadId: null,
              acceptPath: null,
              testCasesMd: null,
              summary: '',
              error: null,
              decidedAt: null,
              completedAt: null
            }
          }
        : {}),
      status: 'running',
      baseCommit,
      budgetPaused: false,
      tokenBudgetSoftLimit: bumpedBudget,
      startedAt: existing.startedAt ?? now,
      error: null,
      pendingApproval: null,
      steps: resetSteps,
      boardMessages: nextBoardMessages
    })

    if (existing.flowKind === 'guided_plan') {
      await this.syncLinkedSpecPackageStage(run, 'implementing')
    }
    this.syncLinkedWorkItem(run, { baseCommit })

    this.emitRun(run)
    await this.scheduleReadySteps(run.id)
    return this.store.getRun(run.id)
  }

  async cancelTeamRun(runId: string): Promise<TeamRunRecord | null> {
    const run = this.store.getRun(runId)
    if (!run) return null

    const threadIdsToStop = new Set<string>()
    for (const [threadId, track] of this.activeThreads.entries()) {
      if (track.runId === run.id) threadIdsToStop.add(threadId)
    }
    for (const step of run.steps) {
      if (step.threadId && this.activeThreads.has(step.threadId)) {
        threadIdsToStop.add(step.threadId)
      }
    }

    for (const tid of threadIdsToStop) {
      this.activeThreads.delete(tid)
      try {
        await this.engine.stopTurn(tid)
      } catch {
        // Ignore stop error if already idle
      }
    }

    const updated = this.store.saveRun({
      ...run,
      status: 'cancelled',
      pendingApproval: null,
      approvalQueue: [],
      blockerQueue: [],
      ...(run.guidedTestCases?.status === 'writing'
        ? {
            guidedTestCases: {
              ...run.guidedTestCases,
              status: 'failed' as const,
              error: '协同任务已停止'
            }
          }
        : {}),
      steps: run.steps.map((s) =>
        s.status === 'running' ||
        s.status === 'queued' ||
        s.status === 'awaiting_approval' ||
        s.status === 'awaiting_manual'
          ? { ...s, status: 'pending' }
          : s
      ),
      boardMessages: [
        ...run.boardMessages,
        this.makeBoardMessage(run, {
          fromRole: '用户',
          toRole: '全体协同角色',
          kind: 'update',
          content: '已手动停止当前协同执行。'
        })
      ]
    })
    this.syncLinkedWorkItem(updated)
    this.emitRun(updated)
    return updated
  }

  async deleteTeamRun(runId: string): Promise<void> {
    const existing = this.store.getRun(runId)
    if (!existing) return
    await this.cancelTeamRun(runId)
    this.store.deleteRun(runId)
    this.notifiedAttentionKeys.delete(runId)
    this.onTeamEvent({
      type: 'team.run_deleted',
      projectId: existing.projectId,
      runId
    })
  }

  async resolveTeamApproval(input: ResolveTeamApprovalInput): Promise<boolean> {
    const run = this.store.getRun(input.runId)
    if (!run || !run.pendingApproval || run.pendingApproval.requestId !== input.requestId) {
      return false
    }

    const approval = run.pendingApproval
    if (approval.kind === 'test_cases_gate') {
      const decision =
        input.optionId === 'skip_test_cases' || input.optionId === 'skip' ? 'skip' : 'write'
      const updated = await this.respondGuidedTestCases({
        runId: run.id,
        decision,
        ...(input.note?.trim() ? { note: input.note.trim() } : {})
      })
      return Boolean(updated)
    }
    if (approval.kind === 'verify_gate') {
      return this.resolveVerifyGate(run, approval, input)
    }
    if (approval.kind === 'tier_b_patch' && approval.blockerId) {
      const action: ResolveTriadBlockerInput['action'] =
        input.optionId === 'skip_step'
          ? 'skip_step'
          : input.optionId === 'manual_takeover' || input.optionId === 'deny'
            ? 'manual_takeover'
            : 'approve_patch'
      const selectedOptionId = input.optionId.startsWith('approve_patch:')
        ? input.optionId.slice('approve_patch:'.length)
        : undefined
      const resolved = await this.resolveTriadBlocker({
        runId: input.runId,
        blockerId: approval.blockerId,
        action,
        ...(selectedOptionId ? { selectedOptionId } : {}),
        ...(input.note?.trim() ? { note: input.note.trim() } : {})
      })
      return Boolean(resolved)
    }

    const ok = await this.engine.resolveApproval({
      threadId: approval.threadId,
      requestId: approval.requestId,
      optionId: input.optionId
    })

    const chosenLabel =
      approval.options.find((o) => o.id === input.optionId)?.label ?? input.optionId
    const promoted = this.promoteNextApproval({
      ...run,
      pendingApproval: null,
      steps: run.steps.map((s) =>
        s.id === approval.stepId && s.status === 'awaiting_approval'
          ? { ...s, status: 'running' as const }
          : s
      )
    })
    const updated = this.store.saveRun({
      ...promoted,
      status: computeRunStatusFromSteps(promoted.steps, promoted.pendingApproval),
      steps: promoted.steps,
      boardMessages: [
        ...run.boardMessages,
        this.makeBoardMessage(run, {
          stepId: approval.stepId,
          fromRole: '用户',
          toRole: approval.roleName,
          provider: approval.provider,
          modelId: approval.modelId,
          kind: 'approval',
          content: `已处理授权请求「${approval.title}」→ ${chosenLabel}`
        })
      ]
    })
    this.syncLinkedWorkItem(updated)
    this.emitRun(updated)
    return ok
  }

  // ---------------------------------------------------------------------------
  // Approval queue (D12) & verify gate (D4)
  // ---------------------------------------------------------------------------

  /** Sets `approval` as the focus approval, or appends it to `approvalQueue` when one is pending. */
  private setOrQueueApproval(run: TeamRunRecord, approval: TeamPendingApproval): TeamRunRecord {
    if (!run.pendingApproval) {
      return { ...run, pendingApproval: approval }
    }
    if (run.pendingApproval.requestId === approval.requestId) {
      return { ...run, pendingApproval: approval }
    }
    const queue = (run.approvalQueue ?? []).filter((a) => a.requestId !== approval.requestId)
    return { ...run, approvalQueue: [...queue, approval] }
  }

  /** When no focus approval is set, promotes the next queued approval whose step still awaits it. */
  private promoteNextApproval(run: TeamRunRecord): TeamRunRecord {
    if (run.pendingApproval) return run
    const queue = [...(run.approvalQueue ?? [])]
    while (queue.length > 0) {
      const next = queue.shift()!
      const step = run.steps.find((s) => s.id === next.stepId)
      if (step && step.status === 'awaiting_approval') {
        return { ...run, pendingApproval: next, approvalQueue: queue }
      }
    }
    return { ...run, approvalQueue: [] }
  }

  private async raiseVerifyGate(run: TeamRunRecord, step: TeamPlanStep): Promise<TeamRunRecord> {
    const project = this.engine.getProject(run.projectId)
    const changedFiles =
      project && run.baseCommit !== undefined
        ? await this.gitService
            .getWorkingDiffStats(project.rootPath, run.baseCommit)
            .catch(() => run.changedFiles)
        : run.changedFiles
    const implSteps = run.steps.filter(
      (s) => s.enabled && s.stepKind === 'implement' && s.id !== step.id
    )
    const gateResults = implSteps
      .filter((s) => (s.gateResults?.length ?? 0) > 0)
      .map((s) => ({ stepId: s.id, stepTitle: s.title, results: s.gateResults ?? [] }))
    const scopeViolations = implSteps
      .filter((s) => (s.scopeViolationFiles?.length ?? 0) > 0)
      .map((s) => ({ stepId: s.id, stepTitle: s.title, files: s.scopeViolationFiles ?? [] }))
    const uncheckedTasks = implSteps
      .filter((s) => s.status !== 'completed')
      .map((s) => ({ stepId: s.id, title: s.title, status: s.status }))
    const ecoSkippable =
      run.flowKind !== 'guided_plan' &&
      run.costProfile === 'eco' &&
      run.enableDeterministicGate !== false &&
      implSteps.length > 0 &&
      implSteps.every(
        (s) =>
          s.status === 'completed' &&
          (s.gateResults?.length ?? 0) > 0 &&
          s.gateResults!.every((g) => g.passed)
      )
    const totalTokens = run.totalUsage?.totalTokens ?? 0
    const round = step.roundCount ?? 1

    const implSummaryLines = implSteps
      .filter((s) => s.summary?.trim())
      .map((s) => `实施汇报（${s.title}）：${s.summary.replace(/\s+/g, ' ').slice(0, 220)}`)

    const detailLines = [
      `本轮改动 ${changedFiles.length} 个文件：${changedFiles
        .slice(0, 12)
        .map((f) => `${f.path} (+${f.additions}/-${f.deletions})`)
        .join('，')}${changedFiles.length > 12 ? ` 等 +${changedFiles.length - 12}` : ''}`,
      ...(run.flowKind === 'guided_plan' ? implSummaryLines : []),
      ...(run.flowKind === 'guided_plan' && run.guidedTestCases?.summary
        ? [
            `测试用例：${run.guidedTestCases.summary}${run.guidedTestCases.acceptPath ? `（${run.guidedTestCases.acceptPath}）` : ''}`
          ]
        : []),
      gateResults.length > 0
        ? `本地门禁：${gateResults
            .map((g) => `${g.stepTitle} ${g.results.every((r) => r.passed) ? '通过' : '未通过'}`)
            .join('；')}`
        : '本地门禁：未配置',
      scopeViolations.length > 0
        ? `越界文件：${scopeViolations.map((v) => `${v.stepTitle} → ${v.files.join(', ')}`).join('；')}`
        : '',
      uncheckedTasks.length > 0
        ? `未完成的实施项：${uncheckedTasks.map((t) => t.title).join('，')}`
        : '',
      `累计 Token：${totalTokens.toLocaleString()}`
    ].filter(Boolean)

    const options: TeamPendingApproval['options'] = [
      { id: 'start_verify', label: '开始测试端验收', kind: 'allow_once', recommended: true },
      { id: 'manual_fix', label: '先补充修改', kind: 'manual' },
      { id: 'finish_unverified', label: '完结（未验收）', kind: 'deny' }
    ]
    if (ecoSkippable) {
      options.push({ id: 'skip_eco', label: '按省流规则跳过 AI 验收', kind: 'deny' })
    }

    const approval: TeamPendingApproval = {
      requestId: `req_verify_gate_${step.id}_${round}`,
      threadId: '',
      turnId: '',
      stepId: step.id,
      roleName: step.roleName,
      provider: step.provider,
      modelId: step.modelId,
      title: '实施已完成，确认后开始测试端验收',
      detail: detailLines.join('\n'),
      kind: 'verify_gate',
      options,
      verifyGate: {
        changedFiles,
        gateResults,
        scopeViolations,
        uncheckedTasks,
        totalTokens,
        ecoSkippable
      },
      createdAt: this.now()
    }

    const withSteps: TeamRunRecord = {
      ...run,
      steps: run.steps.map((s) =>
        s.id === step.id
          ? { ...s, status: 'awaiting_approval' as const, verifyGate: 'pending' as const }
          : s
      )
    }
    const queued = this.setOrQueueApproval(withSteps, approval)
    const saved = this.store.saveRun({
      ...queued,
      status: computeRunStatusFromSteps(queued.steps, queued.pendingApproval),
      boardMessages: [
        ...queued.boardMessages,
        this.makeBoardMessage(queued, {
          stepId: step.id,
          fromRole: '协同编排器',
          toRole: '用户',
          kind: 'approval',
          content: `[开测确认] 全部实施步骤已完成，等待你确认后唤醒测试端。\n${detailLines.join('\n')}`,
          artifactFiles: changedFiles.slice(0, 8).map((f) => f.path)
        })
      ]
    })
    this.syncLinkedWorkItem(saved)
    this.emitRun(saved)
    return saved
  }

  private async resolveVerifyGate(
    run: TeamRunRecord,
    approval: TeamPendingApproval,
    input: ResolveTeamApprovalInput
  ): Promise<boolean> {
    const step = run.steps.find((s) => s.id === approval.stepId)
    if (!step) return false
    const note = input.note?.trim()
    const chosenLabel = approval.options.find((o) => o.id === input.optionId)?.label ?? input.optionId
    const userMsg = this.makeBoardMessage(run, {
      stepId: step.id,
      fromRole: '用户',
      toRole: '协同编排器',
      kind: 'approval',
      content: `开测确认 → ${chosenLabel}${note ? `：${note}` : ''}`
    })

    let nextStep: TeamPlanStep
    let verifyOutcome: TeamRunRecord['verifyOutcome'] = run.verifyOutcome ?? null
    switch (input.optionId) {
      case 'start_verify':
        nextStep = { ...step, status: 'pending', verifyGate: 'approved', forceAiVerify: true }
        break
      case 'manual_fix':
        nextStep = {
          ...step,
          status: 'awaiting_manual',
          verifyGate: 'deferred',
          manualInstruction: '人工修改完成后点击「我已改完，继续」，系统会用最新改动重新生成开测确认卡片。'
        }
        break
      case 'finish_unverified':
      case 'skip_eco':
        nextStep = { ...step, status: 'skipped', verifyGate: null, completedAt: this.now() }
        verifyOutcome = input.optionId === 'skip_eco' ? 'skipped_eco' : 'unverified'
        break
      default:
        return false
    }

    const promoted = this.promoteNextApproval({
      ...run,
      pendingApproval: null,
      verifyOutcome,
      steps: run.steps.map((s) => (s.id === step.id ? nextStep : s))
    })
    const saved = this.store.saveRun({
      ...promoted,
      status: computeRunStatusFromSteps(promoted.steps, promoted.pendingApproval),
      boardMessages: [...promoted.boardMessages, userMsg]
    })
    this.syncLinkedWorkItem(saved)
    this.emitRun(saved)
    await this.scheduleReadySteps(saved.id)
    return true
  }

  /**
   * Runs up to 3 safe local verify commands for a step (0-token gate). Stops at the first failure.
   * Honors project-level allow prefixes and timeout (D15).
   */
  private async runStepVerifyCommands(
    run: TeamRunRecord,
    step: TeamPlanStep,
    projectRoot: string
  ): Promise<TeamGateCheckResult[]> {
    const settings = this.store.getProjectSettings(run.projectId)
    const safeCommands = (step.verifyCommands ?? [])
      .filter((c) => isSafeVerifyCommand(c, settings.verifyCommandAllowPrefixes))
      .slice(0, 3)
    const executed: TeamGateCheckResult[] = []
    for (const cmd of safeCommands) {
      const res = await this.commandRunner(projectRoot, cmd, settings.verifyCommandTimeoutSec * 1000)
      executed.push({
        command: cmd,
        passed: res.exitCode === 0,
        exitCode: res.exitCode,
        durationMs: res.durationMs,
        outputExcerpt: res.output.slice(-1200),
        ranAt: this.now()
      })
      if (res.exitCode !== 0) break
    }
    return executed
  }

  /**
   * D13: completion path for a step the human handled manually (「我已改完」 / handback mark_done).
   * Implement steps must pass the local gate and the scope guard bookkeeping before completing.
   */
  private async finalizeManualCompletion(
    run: TeamRunRecord,
    step: TeamPlanStep,
    note: string
  ): Promise<TeamRunRecord | null> {
    const project = this.engine.getProject(run.projectId)
    const now = this.now()
    let gateResults = step.gateResults ?? []
    const messages: TeamBoardMessage[] = []

    if (step.stepKind === 'implement' && project && run.enableDeterministicGate !== false) {
      const executed = await this.runStepVerifyCommands(run, step, project.rootPath)
      if (executed.length > 0) {
        gateResults = executed
        const failed = executed.find((g) => !g.passed)
        if (failed) {
          const failedRun = this.store.saveRun({
            ...run,
            steps: run.steps.map((s) => (s.id === step.id ? { ...s, gateResults } : s)),
            boardMessages: [
              ...run.boardMessages,
              this.makeBoardMessage(run, {
                stepId: step.id,
                fromRole: '零 Token 门禁',
                toRole: '用户',
                kind: 'gate',
                content: `[手动完成前本地校验未通过] \`${failed.command}\` 退出码 ${failed.exitCode}，步骤保持待人工处理：\n${failed.outputExcerpt.slice(-600)}`
              })
            ]
          })
          this.emitRun(failedRun)
          return failedRun
        }
        messages.push(
          this.makeBoardMessage(run, {
            stepId: step.id,
            fromRole: '零 Token 门禁',
            toRole: '用户',
            kind: 'gate',
            content: `[本地校验全部通过 · 0 Token] ${executed.map((g) => `\`${g.command}\``).join(' · ')}`
          })
        )
      }
    }

    const snapshotFiles =
      project && run.baseCommit
        ? await this.gitService.getWorkingDiffStats(project.rootPath, run.baseCommit).catch(() => [])
        : []
    const policy = normalizeTriadAutopilotPolicy(run.autopilotPolicy)
    const scopeViolationFiles =
      policy.enforceFileScopeGuard && step.stepKind === 'implement'
        ? this.computeStepScopeViolations(run, step, snapshotFiles)
        : []
    if (scopeViolationFiles.length > 0) {
      messages.push(
        this.makeBoardMessage(run, {
          stepId: step.id,
          fromRole: '文件边界守卫',
          toRole: '主控规划',
          kind: 'gate',
          content: `检测到步骤「${step.title}」改动了计划 targetFiles 以外的文件：${scopeViolationFiles.slice(0, 6).join(', ')}`,
          artifactFiles: scopeViolationFiles.slice(0, 6)
        })
      )
    }

    if (step.workItemStepId) {
      this.engine.updateWorkItemStep(step.workItemStepId, { isDone: true })
    }
    if (step.stepKind === 'implement' && step.workItemId) {
      const updatedChildWi = this.engine.updateWorkItem(step.workItemId, { status: 'in_review' })
      if (updatedChildWi) {
        this.onWorkEvent({ type: 'workItem.updated', projectId: run.projectId, workItem: updatedChildWi })
      }
      if (run.planId && this.planSyncService) {
        await this.planSyncService
          .writeWorkItemStatusToFile({
            projectId: run.projectId,
            planId: run.planId,
            workItemId: step.workItemId,
            status: 'in_review'
          })
          .catch(() => {})
      }
    }

    const updatedSteps = run.steps.map((s) =>
      s.id === step.id
        ? {
            ...s,
            status: 'completed' as const,
            summary: note,
            manualKind: undefined,
            manualInstruction: undefined,
            gateResults,
            ...(scopeViolationFiles.length > 0 ? { scopeViolationFiles } : {}),
            changedFiles: snapshotFiles.length > 0 ? snapshotFiles : s.changedFiles,
            takeover: s.takeover ? { ...s.takeover, active: false, endedAt: now } : null,
            completedAt: now,
            durationMs: s.startedAt ? Math.max(0, now - s.startedAt) : 0
          }
        : s
    )
    const nextRun = this.store.saveRun({
      ...run,
      status: computeRunStatusFromSteps(updatedSteps, run.pendingApproval),
      steps: updatedSteps,
      changedFiles: snapshotFiles.length > 0 ? snapshotFiles : run.changedFiles,
      boardMessages: [
        ...run.boardMessages,
        ...messages,
        this.makeBoardMessage(run, {
          stepId: step.id,
          fromRole: '用户',
          toRole: '全体协同角色',
          kind: 'manual',
          content: `[done] 人工处理完成「${step.title}」：${note}`
        })
      ]
    })
    this.syncLinkedWorkItem(nextRun)
    this.emitRun(nextRun)
    await this.scheduleReadySteps(nextRun.id)
    return this.store.getRun(nextRun.id)
  }

  async completeTeamManualStep(input: CompleteTeamManualStepInput): Promise<TeamRunRecord | null> {
    const run = this.store.getRun(input.runId)
    if (!run) return null
    const targetStep = run.steps.find((s) => s.id === input.stepId)
    if (!targetStep || targetStep.status !== 'awaiting_manual') return run

    if (targetStep.stepKind === 'verify' && targetStep.verifyGate === 'deferred') {
      // 「先补充修改」完成：重新生成开测闸门卡片（用最新 diff），而不是直接标记验收完成
      const reopened = this.store.saveRun({
        ...run,
        status: 'running',
        steps: run.steps.map((s) =>
          s.id === targetStep.id
            ? {
                ...s,
                status: 'pending' as const,
                verifyGate: null,
                manualKind: undefined,
                manualInstruction: undefined
              }
            : s
        ),
        boardMessages: [
          ...run.boardMessages,
          this.makeBoardMessage(run, {
            stepId: targetStep.id,
            fromRole: '用户',
            toRole: '协同编排器',
            kind: 'manual',
            content: `补充修改已完成，重新生成开测确认卡片。${input.note?.trim() ? `说明：${input.note.trim()}` : ''}`
          })
        ]
      })
      this.emitRun(reopened)
      await this.scheduleReadySteps(reopened.id)
      return this.store.getRun(reopened.id)
    }

    if (!targetStep.manualAction && targetStep.stepKind !== 'verify') {
      return this.finalizeManualCompletion(
        run,
        targetStep,
        input.note?.trim() || '人工处理完成'
      )
    }

    const now = Date.now()
    if (targetStep.workItemStepId) {
      this.engine.updateWorkItemStep(targetStep.workItemStepId, { isDone: true })
    }

    const noteText = input.note?.trim() || '人工手动步骤已完成确认'
    const updatedSteps = run.steps.map((s) =>
      s.id === input.stepId
        ? {
            ...s,
            status: 'completed' as const,
            summary: noteText,
            completedAt: now,
            durationMs: s.startedAt ? Math.max(0, now - s.startedAt) : 0
          }
        : s
    )

    const nextRun = this.store.saveRun({
      ...run,
      status: 'running',
      steps: updatedSteps,
      boardMessages: [
        ...run.boardMessages,
        this.makeBoardMessage(run, {
          stepId: targetStep.id,
          fromRole: '用户',
          toRole: '全体协同角色',
          kind: 'manual',
          content: `[done] 手动步骤「${targetStep.title}」已完成：${noteText}`
        })
      ]
    })
    this.syncLinkedWorkItem(nextRun)
    this.emitRun(nextRun)
    await this.scheduleReadySteps(nextRun.id)
    return this.store.getRun(nextRun.id)
  }

  /**
   * D9: in-app takeover. Stops the step's running turn and parks it for the human. While taken over,
   * the step thread is no longer tracked, so manual chatting in it never triggers orchestration.
   */
  async takeoverTeamStep(input: TakeoverTeamStepInput): Promise<TeamRunRecord | null> {
    const run = this.store.getRun(input.runId)
    if (!run) return null
    const step = run.steps.find((s) => s.id === input.stepId)
    if (!step || step.status === 'completed' || step.status === 'skipped' || step.status === 'pending') {
      return run
    }
    if (step.threadId && this.activeThreads.has(step.threadId)) {
      this.activeThreads.delete(step.threadId)
      await this.engine.stopTurn(step.threadId).catch(() => {})
    }
    const now = this.now()
    const ownsApproval = run.pendingApproval?.stepId === step.id
    const base: TeamRunRecord = {
      ...run,
      pendingApproval: ownsApproval ? null : run.pendingApproval,
      approvalQueue: (run.approvalQueue ?? []).filter((a) => a.stepId !== step.id),
      steps: run.steps.map((s) =>
        s.id === step.id
          ? {
              ...s,
              status: 'awaiting_manual' as const,
              takeover: { active: true, startedAt: now },
              manualInstruction:
                '你已接管该步骤：可在「打开会话」中直接与模型对话或手动修改，完成后选择「交回·标记完成」或「交回·AI 继续」。'
            }
          : s
      )
    }
    const promoted = this.promoteNextApproval(base)
    const saved = this.store.saveRun({
      ...promoted,
      status: computeRunStatusFromSteps(promoted.steps, promoted.pendingApproval),
      boardMessages: [
        ...promoted.boardMessages,
        this.makeBoardMessage(promoted, {
          stepId: step.id,
          fromRole: '用户',
          toRole: this.formatStepActor(step),
          kind: 'manual',
          content: `已接管步骤「${step.title}」，编排器暂停该步骤的自动流转。`
        })
      ]
    })
    this.syncLinkedWorkItem(saved)
    this.emitRun(saved)
    await this.scheduleReadySteps(saved.id)
    return this.store.getRun(saved.id)
  }

  async handbackTeamStep(input: HandbackTeamStepInput): Promise<TeamRunRecord | null> {
    const run = this.store.getRun(input.runId)
    if (!run) return null
    const step = run.steps.find((s) => s.id === input.stepId)
    if (!step || step.status !== 'awaiting_manual') return run
    const note = input.note?.trim() || ''

    if (input.mode === 'mark_done') {
      return this.finalizeManualCompletion(run, step, `人工接管完成${note ? `：${note}` : ''}`)
    }

    if (step.manualKind === 'user_input' && !step.takeover?.active) {
      const saved = this.store.saveRun({
        ...run,
        steps: run.steps.map((s) =>
          s.id === step.id
            ? {
                ...s,
                manualKind: undefined,
                manualInstruction: undefined
              }
            : s
        ),
        boardMessages: [
          ...run.boardMessages,
          this.makeBoardMessage(run, {
            stepId: step.id,
            fromRole: '用户',
            toRole: this.formatStepActor(step),
            kind: 'manual',
            content: `已向「${step.title}」提供回复并继续执行${note ? `：${note}` : ''}`
          })
        ]
      })
      this.emitRun(saved)
      const handbackPrompt = [
        '[用户已回复你请求的信息 · 请继续执行]',
        note ? `用户回复：\n${note}` : '用户已确认可以继续执行。',
        '请基于上述信息继续完成本步骤，完成后在末尾输出结论标签（[done] / @<作者handle> [reject] / @lead [blocked:tier_x] / [need_input]）。'
      ].join('\n\n')
      await this.launchWorkerStep(saved.id, step.id, handbackPrompt, { preserveContext: true })
      return this.store.getRun(saved.id)
    }

    const now = this.now()
    const saved = this.store.saveRun({
      ...run,
      steps: run.steps.map((s) =>
        s.id === step.id
          ? {
              ...s,
              takeover: s.takeover ? { ...s.takeover, active: false, endedAt: now } : null,
              manualKind: undefined,
              manualInstruction: undefined
            }
          : s
      ),
      boardMessages: [
        ...run.boardMessages,
        this.makeBoardMessage(run, {
          stepId: step.id,
          fromRole: '用户',
          toRole: this.formatStepActor(step),
          kind: 'manual',
          content: `人工接管结束，交回 AI 继续「${step.title}」${note ? `：${note}` : ''}`
        })
      ]
    })
    this.emitRun(saved)
    const handbackPrompt = [
      '[人工接管已结束 · 交回 AI 继续]',
      '人工接管已结束。先用 git diff 了解人工改动，再继续完成本步骤，末尾输出结论标签（[done] 或 @lead [blocked:tier_x]）。',
      note ? `用户说明：${note}` : ''
    ]
      .filter(Boolean)
      .join('\n\n')
    await this.launchWorkerStep(saved.id, step.id, handbackPrompt, { preserveContext: true })
    return this.store.getRun(saved.id)
  }

  async resolveTriadBlocker(input: ResolveTriadBlockerInput): Promise<TeamRunRecord | null> {
    const run = this.store.getRun(input.runId)
    if (!run) return null
    const blocker = run.activeBlocker
    if (!blocker || blocker.id !== input.blockerId) {
      return run
    }

    const now = this.now()
    const note = input.note?.trim() || ''
    // Only clear the focus approval when it belongs to THIS blocker (D12: never drop another approval)
    const clearOwnApproval = (r: TeamRunRecord): TeamRunRecord =>
      this.promoteNextApproval(
        r.pendingApproval?.blockerId === blocker.id
          ? { ...r, pendingApproval: null }
          : {
              ...r,
              approvalQueue: (r.approvalQueue ?? []).filter((a) => a.blockerId !== blocker.id)
            }
      )

    if (input.action === 'skip_step') {
      const cleared = clearOwnApproval({
        ...run,
        activeBlocker: null,
        steps: run.steps.map((s) =>
          s.id === blocker.stepId
            ? {
                ...s,
                status: 'skipped' as const,
                summary: '用户选择跳过该阻塞步骤',
                completedAt: now
              }
            : s
        )
      })
      const nextRun = this.store.saveRun({
        ...cleared,
        status: computeRunStatusFromSteps(cleared.steps, cleared.pendingApproval),
        boardMessages: [
          ...cleared.boardMessages,
          this.makeBoardMessage(cleared, {
            stepId: blocker.stepId,
            fromRole: '用户',
            toRole: '协同编排器',
            kind: 'manual',
            content: `已选择跳过阻塞步骤「${blocker.stepTitle}」。`
          })
        ]
      })
      this.syncLinkedWorkItem(nextRun)
      this.emitRun(nextRun)
      await this.scheduleReadySteps(nextRun.id)
      return this.store.getRun(nextRun.id)
    }

    if (input.action === 'manual_takeover') {
      // D13: hand the step to the human — do NOT complete it or unlock downstream yet
      const instruction = `请手动处理「${blocker.title}」，改完后点击「我已改完，继续」。`
      const cleared = clearOwnApproval({
        ...run,
        activeBlocker: null,
        steps: run.steps.map((s) =>
          s.id === blocker.stepId
            ? {
                ...s,
                status: 'awaiting_manual' as const,
                takeover: { active: true, startedAt: now },
                manualInstruction: instruction,
                summary: `等待你手动处理：${blocker.title.slice(0, 100)}`
              }
            : s
        )
      })
      const nextRun = this.store.saveRun({
        ...cleared,
        status: computeRunStatusFromSteps(cleared.steps, cleared.pendingApproval),
        boardMessages: [
          ...cleared.boardMessages,
          this.makeBoardMessage(cleared, {
            stepId: blocker.stepId,
            fromRole: '用户',
            toRole: '协同编排器',
            kind: 'manual',
            content: `改为我手动处理阻塞步骤「${blocker.stepTitle}」${input.decisionText?.trim() ? `：${input.decisionText.trim()}` : ''}。${instruction}`
          })
        ]
      })
      this.syncLinkedWorkItem(nextRun)
      this.emitRun(nextRun)
      await this.scheduleReadySteps(nextRun.id)
      return this.store.getRun(nextRun.id)
    }

    const selectedOption =
      input.selectedOptionId && blocker.suggestedOptions
        ? (blocker.suggestedOptions.find((o) => o.id === input.selectedOptionId) ?? null)
        : null

    // Verify triage sign-off: the user's choice goes straight to the implementer as the fix brief
    if (
      blocker.source === 'verify_triage' &&
      blocker.targetStepId &&
      (input.action === 'apply_decision' || input.action === 'approve_patch')
    ) {
      const decisionParts = [
        selectedOption
          ? `用户选定方案 ${selectedOption.id}「${selectedOption.label}」：${selectedOption.description ?? ''}${selectedOption.affectedFiles && selectedOption.affectedFiles.length > 0 ? `\n涉及文件：${selectedOption.affectedFiles.join(', ')}` : ''}`
          : '',
        input.decisionText?.trim() ? `用户结论：${input.decisionText.trim()}` : '',
        note ? `用户附言：${note}` : ''
      ].filter(Boolean)
      if (decisionParts.length === 0) {
        throw new Error('请选择一个修复方案或填写处理结论')
      }
      const cleared = clearOwnApproval({ ...run })
      const updated = this.store.saveRun({
        ...cleared,
        boardMessages: [
          ...cleared.boardMessages,
          this.makeBoardMessage(cleared, {
            stepId: blocker.stepId,
            fromRole: '用户',
            toRole: '主控规划',
            kind: 'manual',
            content: `已确认验收问题处理方案：${decisionParts.join('；').slice(0, 200)}`
          })
        ]
      })
      this.emitRun(updated)
      await this.dispatchVerifyFix(updated.id, {
        verifierStepId: blocker.stepId,
        targetStepId: blocker.targetStepId,
        summary: blocker.title.replace(/^验收问题待拍板：/, ''),
        leadAdvice: [blocker.rootCause ? `主控研判根因：${blocker.rootCause}` : '', ...decisionParts]
          .filter(Boolean)
          .join('\n'),
        testerFeedback: blocker.detail,
        retestAcs: blocker.retestAcs ?? [],
        clearBlockerId: blocker.id
      })
      return this.store.getRun(updated.id)
    }

    if (input.action === 'approve_patch') {
      const approvedFiles =
        selectedOption?.affectedFiles && selectedOption.affectedFiles.length > 0
          ? selectedOption.affectedFiles
          : (blocker.affectedFiles ?? [])
      const cleared = clearOwnApproval({
        ...run,
        activeBlocker: null,
        steps: run.steps.map((s) =>
          s.id === blocker.stepId
            ? {
                ...s,
                status: 'queued' as const,
                scopeAllowExtra: Array.from(new Set([...(s.scopeAllowExtra ?? []), ...approvedFiles]))
              }
            : s
        )
      })
      const updated = this.store.saveRun({
        ...cleared,
        status: computeRunStatusFromSteps(cleared.steps, cleared.pendingApproval),
        boardMessages: [
          ...cleared.boardMessages,
          this.makeBoardMessage(cleared, {
            stepId: blocker.stepId,
            fromRole: '用户',
            toRole: '主控规划',
            kind: 'approval',
            content: `已批准 Tier B 补丁方案${selectedOption ? `「${selectedOption.id} · ${selectedOption.label}」` : ''}${note ? `（附言：${note}）` : ''}，派发主控执行最小修改并恢复「${blocker.stepTitle}」。`
          })
        ]
      })
      this.emitRun(updated)

      const allowedFiles =
        selectedOption?.affectedFiles && selectedOption.affectedFiles.length > 0
          ? selectedOption.affectedFiles
          : (blocker.affectedFiles ?? [])
      const patchPrompt = [
        `[Tier B 补丁已获用户批准 · 执行最小落盘修改]`,
        `阻塞步骤：${blocker.stepTitle}`,
        `原阻断描述：${blocker.title}\n${blocker.detail}`,
        selectedOption
          ? `用户选定的方案 ${selectedOption.id}「${selectedOption.label}」：\n${selectedOption.description ?? ''}`
          : blocker.proposalMd
            ? `你此前给出的只读方案：\n${blocker.proposalMd}`
            : '',
        note ? `用户附言：${note}` : '',
        this.buildTriadPathsSection(updated),
        allowedFiles.length > 0
          ? `仅允许在以下批准范围内修改文件：${allowedFiles.join(', ')}（并按需同步更新三件套文档）。`
          : '请严格执行最小补丁修改，并按需同步更新三件套文档。',
        this.buildLeadPostEditSection(updated),
        `完成后请输出 \`[done] <补丁摘要>\`，系统将自动重新唤醒阻塞步骤。`
      ]
        .filter(Boolean)
        .join('\n\n')

      await this.dispatchLeadTurn(updated.id, 'lead_tier_b_patch', patchPrompt, {
        stepId: blocker.stepId,
        blockerId: blocker.id,
        blockerSummary: blocker.title,
        blockerDetail: blocker.detail,
        executionMode: 'default'
      })
      return this.store.getRun(updated.id)
    }

    if (blocker.leadBriefing) {
      throw new Error('主控正在整理推荐方案，请稍候再拍板')
    }

    const decisionParts = [
      selectedOption
        ? `选定方案 ${selectedOption.id}「${selectedOption.label}」：${selectedOption.description ?? ''}${selectedOption.affectedFiles && selectedOption.affectedFiles.length > 0 ? `\n影响文件：${selectedOption.affectedFiles.join(', ')}` : ''}`
        : '',
      input.decisionText?.trim() || (!selectedOption ? input.selectedOptionId?.trim() || '' : '')
    ].filter(Boolean)
    const decision = decisionParts.join('\n')
    if (!decision) {
      throw new Error('Tier C 决策需要填写明确拍板结论或选择决策选项')
    }

    const cleared = clearOwnApproval({
      ...run,
      activeBlocker: null,
      steps: run.steps.map((s) =>
        s.id === blocker.stepId ? { ...s, status: 'queued' as const } : s
      )
    })
    const updated = this.store.saveRun({
      ...cleared,
      status: computeRunStatusFromSteps(cleared.steps, cleared.pendingApproval),
      boardMessages: [
        ...cleared.boardMessages,
        this.makeBoardMessage(cleared, {
          stepId: blocker.stepId,
          fromRole: '用户',
          toRole: '主控规划',
          kind: 'manual',
          content: `用户已对 Tier C 阻断「${blocker.title}」拍板：${decision}`
        })
      ]
    })
    this.emitRun(updated)

    const revisePrompt = [
      `[Tier C 人工拍板 · 主控修订三件套与契约]`,
      `阻塞步骤：${blocker.stepTitle}`,
      `原矛盾/待决策项：${blocker.title}\n${blocker.detail}`,
      `用户拍板结论：\n${decision}`,
      this.buildTriadPathsSection(updated),
      `请按用户拍板结论更新对应三件套文档（契约与实施计划，严禁顺手大改无关业务代码）。`,
      this.buildLeadPostEditSection(updated),
      `完成后输出 \`[done] <修订摘要>\`，系统将恢复后续执行。`
    ]
      .filter(Boolean)
      .join('\n\n')

    await this.dispatchLeadTurn(updated.id, 'lead_tier_c_revise', revisePrompt, {
      stepId: blocker.stepId,
      blockerId: blocker.id,
      blockerSummary: blocker.title,
      blockerDetail: decision,
      executionMode: 'default'
    })
    return this.store.getRun(updated.id)
  }

  /** D14: the triad verify step runs with command execution (only writes -accept.md). */
  private verifierRunsCommands(run: TeamRunRecord, step: TeamPlanStep): boolean {
    return (
      (Boolean(run.triadBundle) || run.flowKind === 'guided_plan') &&
      step.stepKind === 'verify' &&
      step.executionMode !== 'plan' &&
      normalizeTriadAutopilotPolicy(run.autopilotPolicy).verifyAccess === 'run_commands'
    )
  }

  /** Self-contained pointer block to the triad bundle (keeps lead prompts valid after context clears). */
  private buildTriadPathsSection(run: TeamRunRecord): string {
    const b = run.triadBundle
    if (!b) return ''
    return `[三件套] spec=${b.specPath ?? '-'} | impl=${b.implPath ?? '-'} | accept=${b.acceptPath ?? '-'}`
  }

  /** D16: project-level instruction appended to lead prompts that may write files. */
  private buildLeadPostEditSection(run: TeamRunRecord): string {
    const raw = this.store.getProjectSettings(run.projectId).leadPostEditInstruction
    if (!raw) return ''
    const b = run.triadBundle
    const text = raw
      .replaceAll('{specPath}', b?.specPath ?? '')
      .replaceAll('{implPath}', b?.implPath ?? '')
      .replaceAll('{acceptPath}', b?.acceptPath ?? '')
    return `[项目附加要求] ${text}`
  }

  /** True when any lead phase turn for this run is in flight (D12: lead work is serialized). */
  private isLeadBusy(runId: string): boolean {
    for (const track of this.activeThreads.values()) {
      if (track.runId === runId && track.phase.startsWith('lead_')) return true
    }
    return false
  }

  /**
   * D12: when there is no focus blocker and the lead is idle, re-triages the oldest queued blocker.
   * Returns true when a queued blocker was dispatched.
   */
  private async drainBlockerQueue(runId: string): Promise<boolean> {
    let run = this.store.getRun(runId)
    if (!run || run.activeBlocker || this.isLeadBusy(runId)) return false
    const queue = [...(run.blockerQueue ?? [])]
    while (queue.length > 0) {
      const next = queue.shift()!
      const step = run.steps.find((s) => s.id === next.stepId)
      run = this.store.saveRun({ ...run, blockerQueue: queue })
      if (!step || step.status !== 'queued') continue
      const directive: ParsedBoardDirective = {
        kind: 'blocked',
        targetHandle: 'lead',
        message: next.message,
        refs: next.refs ?? [],
        ...(next.tier ? { blockerTier: next.tier } : {})
      }
      await this.handleBlockedDirective(run, step, directive, next.assistantText, { fromQueue: true })
      return true
    }
    return false
  }

  // ---------------------------------------------------------------------------
  // Internal Event Handling & Multi-CLI DAG Scheduler
  // ---------------------------------------------------------------------------

  private async handleEngineEvent(event: EngineStreamEvent): Promise<void> {
    if (!('threadId' in event)) return
    const track = this.activeThreads.get(event.threadId)
    if (!track) {
      if (event.type === 'turn.started') {
        const waitingRun = this.store.listRuns().find(
          (r) =>
            (r.status === 'awaiting_manual' || r.status === 'running') &&
            r.steps.some(
              (s) =>
                s.threadId === event.threadId &&
                s.status === 'awaiting_manual' &&
                !s.takeover?.active &&
                !s.manualAction
            )
        )
        const waitingStep = waitingRun?.steps.find(
          (s) =>
            s.threadId === event.threadId &&
            s.status === 'awaiting_manual' &&
            !s.takeover?.active &&
            !s.manualAction
        )
        if (waitingRun && waitingStep) {
          this.activeThreads.set(event.threadId, {
            runId: waitingRun.id,
            stepId: waitingStep.id,
            phase: 'step',
            mode: 'work',
            turnId: event.assistantTurn.id,
            accumulatedText: ''
          })
          const nextSteps = waitingRun.steps.map((s) =>
            s.id === waitingStep.id
              ? {
                  ...s,
                  status: 'running' as const,
                  manualKind: undefined,
                  manualInstruction: undefined,
                  roundCount: (s.roundCount ?? 1) + 1,
                  summary: '收到用户回复，继续执行中…'
                }
              : s
          )
          const updated = this.store.saveRun({
            ...waitingRun,
            status: 'running',
            steps: nextSteps,
            boardMessages: [
              ...waitingRun.boardMessages,
              this.makeBoardMessage(waitingRun, {
                stepId: waitingStep.id,
                fromRole: '用户',
                toRole: this.formatStepActor(waitingStep),
                kind: 'manual',
                content: `用户在角色会话中直接回复，已唤醒「${waitingStep.title}」继续执行。`
              })
            ]
          })
          this.syncLinkedWorkItem(updated)
          this.emitRun(updated)
        }
      }
      return
    }

    if (event.type === 'item.updated') {
      if (event.item.kind === 'text' && event.item.text) {
        track.accumulatedText = event.item.text
      }
      return
    }

    if (event.type === 'approval.requested') {
      if (track.phase !== 'step' || !track.stepId) return
      const run = this.store.getRun(track.runId)
      if (!run) return
      const step = run.steps.find((s) => s.id === track.stepId)
      if (!step) return

      const approval = event.approval
      const meta = (event.item.meta ?? {}) as Record<string, unknown>
      const requestId =
        approval?.requestId ||
        (typeof meta.requestId === 'string' && meta.requestId ? meta.requestId : event.item.id)
      const options =
        approval?.options && approval.options.length > 0
          ? approval.options.map((o) => ({
              id: o.id,
              label: o.label,
              kind: o.kind
            }))
          : [
              { id: 'allow', label: '批准执行', kind: 'allow_once' },
              { id: 'deny', label: '拒绝', kind: 'reject_once' }
            ]

      const commandText =
        approval?.command || (typeof meta.command === 'string' ? meta.command : undefined)
      const detailParts = [
        commandText ? `$ ${commandText}` : '',
        approval?.warning || '',
        event.item.text?.trim() || (typeof meta.detail === 'string' ? meta.detail : '')
      ].filter(Boolean)

      const pending: TeamPendingApproval = {
        requestId,
        threadId: event.threadId,
        turnId: event.turnId,
        stepId: step.id,
        roleName: step.roleName,
        provider: step.provider,
        modelId: step.modelId,
        title:
          approval?.title?.trim() ||
          (typeof meta.title === 'string' && meta.title.trim()
            ? meta.title.trim()
            : `「${step.roleName}」请求操作授权`),
        command: commandText,
        detail:
          detailParts.join('\n') || '该步骤触发了高风险工具调用，需要你确认后继续执行。',
        options,
        createdAt: Date.now()
      }

      const queuedRun = this.setOrQueueApproval(
        {
          ...run,
          steps: run.steps.map((s) =>
            s.id === step.id ? { ...s, status: 'awaiting_approval' as const } : s
          )
        },
        pending
      )
      const updated = this.store.saveRun({
        ...queuedRun,
        // Preserve legacy semantics: a pending tool approval surfaces the run as awaiting_approval
        status: 'awaiting_approval',
        boardMessages: [
          ...run.boardMessages,
          this.makeBoardMessage(run, {
            stepId: step.id,
            fromRole: step.roleName,
            toRole: '用户',
            provider: step.provider,
            modelId: step.modelId,
            kind: 'approval',
            content: `等待人工授权：${pending.title}${pending.command ? `\n命令：${pending.command}` : ''}`
          })
        ]
      })
      this.syncLinkedWorkItem(updated)
      this.emitRun(updated)
      return
    }

    if (event.type === 'question.requested') {
      if (track.phase === 'step' && track.stepId) {
        const run = this.store.getRun(track.runId)
        const step = run?.steps.find((s) => s.id === track.stepId)
        if (run && step) {
          const promptSummary =
            event.question.questions
              .map((q) => q.prompt.trim())
              .filter(Boolean)
              .join('；') ||
            event.question.title?.trim() ||
            event.item.text?.trim() ||
            '该角色发起了交互提问，请进入会话作答。'
          const nextSteps = run.steps.map((s) =>
            s.id === step.id
              ? {
                  ...s,
                  status: 'awaiting_manual' as const,
                  manualKind: 'question' as const,
                  manualInstruction: promptSummary,
                  summary: `等待你回答提问：${promptSummary.slice(0, 100)}`
                }
              : s
          )
          const updated = this.store.saveRun({
            ...run,
            status: computeRunStatusFromSteps(nextSteps, run.pendingApproval),
            steps: nextSteps,
            boardMessages: [
              ...run.boardMessages,
              this.makeBoardMessage(run, {
                stepId: step.id,
                fromRole: this.formatStepActor(step),
                toRole: '用户',
                provider: step.provider,
                modelId: step.modelId,
                kind: 'manual',
                content: `等待你回答提问：${promptSummary}`
              })
            ]
          })
          this.syncLinkedWorkItem(updated)
          this.emitRun(updated)
          return
        }
      }

      if (this.engine.resolveQuestion) {
        void Promise.resolve(
          this.engine.resolveQuestion({
            threadId: event.threadId,
            requestId: event.question.requestId,
            cancelled: true
          })
        )
      }
      const run = this.store.getRun(track.runId)
      if (run) {
        const step = track.stepId ? run.steps.find((s) => s.id === track.stepId) : undefined
        const updated = this.store.saveRun({
          ...run,
          boardMessages: [
            ...run.boardMessages,
            this.makeBoardMessage(run, {
              ...(step ? { stepId: step.id } : {}),
              fromRole: step?.roleName ?? '系统',
              toRole: '全体',
              kind: 'update',
              content: `后台协同步骤触发了交互提问，已自动跳过并提示模型按保守默认方案继续推进。`
            })
          ]
        })
        this.emitRun(updated)
      }
      return
    }

    if (event.type === 'question.resolved') {
      if (track.phase === 'step' && track.stepId) {
        const run = this.store.getRun(track.runId)
        const step = run?.steps.find((s) => s.id === track.stepId)
        if (run && step && step.status === 'awaiting_manual' && step.manualKind === 'question') {
          const nextSteps = run.steps.map((s) =>
            s.id === step.id
              ? {
                  ...s,
                  status: 'running' as const,
                  manualKind: undefined,
                  manualInstruction: undefined,
                  summary: '已收到提问作答，继续执行中…'
                }
              : s
          )
          const updated = this.store.saveRun({
            ...run,
            status: computeRunStatusFromSteps(nextSteps, run.pendingApproval),
            steps: nextSteps
          })
          this.syncLinkedWorkItem(updated)
          this.emitRun(updated)
        }
      }
      return
    }

    if (event.type === 'turn.completed') {
      this.activeThreads.delete(event.threadId)
      const fullText = this.readLatestAssistantText(event.threadId, event.turnId, track.accumulatedText)
      if (track.phase === 'planning') {
        await this.finalizePlanningTurn(track.runId, fullText, event.usage ?? null)
      } else if (track.phase === 'guided_planning') {
        await this.finalizeGuidedPlanningTurn(track.runId, fullText, event.usage ?? null)
      } else if (track.phase === 'guided_test_cases') {
        await this.finalizeGuidedTestCasesTurn(track.runId, fullText, event.usage ?? null)
      } else if (track.phase === 'lead_tier_a_heal' && track.stepId) {
        await this.finalizeLeadTierAHealTurn(track.runId, track.stepId, fullText, event.usage ?? null)
      } else if (track.phase === 'lead_tier_c_brief' && track.blockerId) {
        await this.finalizeLeadTierCBriefTurn(track.runId, track.blockerId, fullText, event.usage ?? null)
      } else if (
        track.phase === 'lead_verify_triage' &&
        track.stepId &&
        track.targetStepId &&
        track.blockerId
      ) {
        await this.finalizeLeadVerifyTriageTurn(track.runId, {
          verifierStepId: track.stepId,
          targetStepId: track.targetStepId,
          triageId: track.blockerId,
          summary: track.blockerSummary ?? '',
          detail: track.blockerDetail ?? '',
          fullText,
          usage: event.usage ?? null
        })
      } else if (track.phase === 'lead_tier_b_plan' && track.stepId) {
        await this.finalizeLeadTierBPlanTurn(
          track.runId,
          track.stepId,
          track.blockerId ?? `blk_${randomUUID().slice(0, 8)}`,
          track.blockerSummary ?? '需要受控修改共享模块',
          track.blockerDetail ?? '',
          fullText,
          event.usage ?? null
        )
      } else if (
        (track.phase === 'lead_tier_b_patch' || track.phase === 'lead_tier_c_revise') &&
        track.stepId
      ) {
        await this.finalizeLeadResolutionTurn(
          track.runId,
          track.stepId,
          track.phase,
          fullText,
          event.usage ?? null
        )
      } else if (track.mode === 'peer_reply' && track.stepId && track.replyToStepId) {
        await this.finalizePeerReplyTurn(
          track.runId,
          track.stepId,
          track.replyToStepId,
          track.replyToSeq ?? null,
          fullText,
          event.usage ?? null
        )
      } else if (track.stepId) {
        await this.finalizeStepTurn(
          track.runId,
          track.stepId,
          fullText,
          event.durationMs ?? null,
          event.usage ?? null
        )
      }
      return
    }

    if (event.type === 'turn.failed') {
      this.activeThreads.delete(event.threadId)
      const run = this.store.getRun(track.runId)
      if (!run) return

      if (track.mode === 'peer_reply' && track.stepId && track.replyToStepId) {
        await this.finalizePeerReplyTurn(
          track.runId,
          track.stepId,
          track.replyToStepId,
          track.replyToSeq ?? null,
          `[协作回复失败] ${event.message || '对方 CLI 暂未返回有效答复，请依据现有代码上下文独立判断。'}`
        )
        return
      }

      if (track.phase === 'lead_tier_c_brief' && track.blockerId) {
        await this.finalizeLeadTierCBriefTurn(
          track.runId,
          track.blockerId,
          '',
          null,
          event.message || '未知错误'
        )
        return
      }

      if (
        track.phase === 'lead_verify_triage' &&
        track.stepId &&
        track.targetStepId &&
        track.blockerId
      ) {
        await this.finalizeLeadVerifyTriageTurn(track.runId, {
          verifierStepId: track.stepId,
          targetStepId: track.targetStepId,
          triageId: track.blockerId,
          summary: track.blockerSummary ?? '',
          detail: track.blockerDetail ?? '',
          fullText: '',
          usage: null,
          failedMessage: event.message || '未知错误'
        })
        return
      }

      if (track.phase === 'guided_planning') {
        const failedMsg = event.message || '生成实施计划失败'
        const hasPriorPlan = Boolean(run.guidedPlanMarkdown?.trim())
        const saved = this.store.saveRun({
          ...run,
          status: hasPriorPlan ? 'awaiting_run' : 'failed',
          error: failedMsg,
          boardMessages: [
            ...run.boardMessages,
            this.makeBoardMessage(run, {
              fromRole: run.guidedPlannerRole === 'implementer' ? '研发实施' : '主控规划',
              toRole: '用户',
              kind: 'error',
              content: hasPriorPlan
                ? `修订计划失败（已保留上一版有效计划）：${failedMsg}`
                : `规划失败：${failedMsg}`
            })
          ]
        })
        this.syncLinkedWorkItem(saved)
        this.emitRun(saved)
        return
      }

      if (track.phase === 'guided_test_cases') {
        const failedMsg = event.message || '主控编写测试用例失败'
        const prevCases = run.guidedTestCases
        const nextCases: GuidedTestCasesState = {
          status: 'failed',
          threadId: prevCases?.threadId ?? event.threadId,
          acceptPath: prevCases?.acceptPath ?? null,
          testCasesMd: prevCases?.testCasesMd ?? null,
          summary: prevCases?.summary ?? '',
          error: failedMsg,
          decidedAt: prevCases?.decidedAt ?? Date.now(),
          completedAt: prevCases?.completedAt ?? null
        }
        const saved = this.store.saveRun({
          ...run,
          guidedTestCases: nextCases,
          boardMessages: [
            ...run.boardMessages,
            this.makeBoardMessage(run, {
              fromRole: '主控规划',
              toRole: '用户',
              provider: run.coordinatorProvider,
              modelId: run.coordinatorModelId,
              kind: 'error',
              content: `并行编写测试用例失败（可重试或跳过测试）：${failedMsg}`
            })
          ]
        })
        this.emitRun(saved)
        await this.scheduleReadySteps(saved.id)
        return
      }

      if (track.phase === 'planning') {
        const failed = this.store.saveRun({
          ...run,
          status: 'failed',
          error: event.message || '规划阶段执行失败',
          boardMessages: [
            ...run.boardMessages,
            this.makeBoardMessage(run, {
              fromRole: '规划总控',
              toRole: '用户',
              provider: run.coordinatorProvider,
              modelId: run.coordinatorModelId,
              kind: 'error',
              content: `规划失败：${event.message || '未知错误'}`
            })
          ]
        })
        this.syncLinkedWorkItem(failed)
        this.emitRun(failed)
      } else if (
        (track.phase === 'lead_tier_a_heal' ||
          track.phase === 'lead_tier_b_plan' ||
          track.phase === 'lead_tier_b_patch' ||
          track.phase === 'lead_tier_c_revise') &&
        track.stepId
      ) {
        const blockedStep = run.steps.find((s) => s.id === track.stepId)
        const escalation: TriadBlockerEscalation = {
          id: track.blockerId ?? `blk_${randomUUID().slice(0, 8)}`,
          stepId: track.stepId,
          stepTitle: blockedStep?.title ?? track.stepId,
          tier: 'tier_c',
          category: 'general',
          title: track.blockerSummary ?? `主控处理步骤「${blockedStep?.title ?? ''}」失败`,
          detail: `${track.blockerDetail ? `${track.blockerDetail}\n\n` : ''}主控 CLI 返回错误：${event.message || '未知错误'}`,
          createdAt: Date.now()
        }
        const nextSteps = run.steps.map((s) =>
          s.id === track.stepId ? { ...s, status: 'awaiting_manual' as const } : s
        )
        const escalatedRun = this.store.saveRun({
          ...run,
          status: computeRunStatusFromSteps(nextSteps, run.pendingApproval),
          activeBlocker: escalation,
          steps: nextSteps,
          boardMessages: [
            ...run.boardMessages,
            this.makeBoardMessage(run, {
              stepId: track.stepId,
              fromRole: '主控规划',
              toRole: '用户',
              provider: run.coordinatorProvider,
              modelId: run.coordinatorModelId,
              kind: 'blocked',
              content: `主控自动处理失败，已升格挂起「${blockedStep?.title ?? ''}」等待人工决策：${event.message || '未知错误'}`
            })
          ]
        })
        this.syncLinkedWorkItem(escalatedRun)
        this.emitRun(escalatedRun)
        await this.scheduleReadySteps(escalatedRun.id)
      } else if (track.stepId) {
        const failedStep = run.steps.find((s) => s.id === track.stepId)
        const updated = this.store.saveRun({
          ...run,
          status: 'failed',
          pendingApproval:
            run.pendingApproval?.stepId === track.stepId ? null : run.pendingApproval,
          error: `步骤「${failedStep?.title ?? track.stepId}」执行失败：${event.message || '未知错误'}`,
          steps: run.steps.map((s) =>
            s.id === track.stepId
              ? {
                  ...s,
                  status: 'failed',
                  error: event.message || '执行失败',
                  completedAt: Date.now()
                }
              : s
          ),
          boardMessages: [
            ...run.boardMessages,
            this.makeBoardMessage(run, {
              stepId: track.stepId,
              fromRole: failedStep?.roleName ?? '协同角色',
              toRole: '用户',
              provider: failedStep?.provider ?? null,
              modelId: failedStep?.modelId ?? null,
              kind: 'error',
              content: `步骤「${failedStep?.title ?? ''}」失败：${event.message || '未知错误'}`
            })
          ]
        })
        this.syncLinkedWorkItem(updated)
        this.emitRun(updated)
      }
    }
  }

  private readLatestAssistantText(
    threadId: string,
    turnId: string,
    fallbackText: string
  ): string {
    try {
      const transcript = this.engine.getThreadTranscript(threadId)
      const turn =
        transcript?.turns.find((t) => t.id === turnId) ??
        [...(transcript?.turns ?? [])].reverse().find((t) => t.role === 'assistant')
      if (turn) {
        const joined = turn.items
          .filter((item) => item.kind === 'text' && item.text)
          .map((item) => item.text)
          .join('\n')
          .trim()
        if (joined) return joined
      }
    } catch {
      // Fallback to streamed buffer
    }
    return fallbackText.trim()
  }

  private async finalizePlanningTurn(
    runId: string,
    markdown: string,
    usage: TurnUsage | null = null
  ): Promise<void> {
    const run = this.store.getRun(runId)
    if (!run || run.status !== 'planning') return

    const parsed = extractTeamPlanFromMarkdown(markdown, run.userPrompt)
    const roster = this.resolveEffectiveTeamRoster(run.projectId)
    const projectPref = this.engine.getEffectiveProjectPreference(run.projectId)
    const costProfile: TeamCostProfile = run.costProfile ?? 'balanced'
    const complexity: TeamTaskComplexity =
      parsed.complexity ??
      (parsed.steps.length <= 2 ? 'S' : parsed.steps.length <= 3 ? 'M' : 'L')
    const fallbackDefault = {
      provider: projectPref.provider ?? run.coordinatorProvider ?? this.resolveProjectDefaultProvider(run.projectId),
      modelId: projectPref.modelId ?? run.coordinatorModelId ?? null,
      effort: projectPref.effort ?? run.coordinatorEffort ?? ('high' as EffortLevel)
    }

    // Dynamically assign unique @handles and route each step via capabilityTag -> optional project role preferences
    const usedHandles = new Set<string>()
    const normalizedSteps: TeamPlanStep[] = parsed.steps.map((raw, idx) => {
      const stepId = raw.id || `step_${idx + 1}`
      const capabilityTag = inferCapabilityTag({
        rawTag: raw.capabilityTag,
        roleKey: raw.roleKey,
        roleName: raw.roleName,
        teamSlot: raw.teamSlot,
        targetFiles: raw.targetFiles
      })
      const inferredSlot: TeamRoleSlot =
        raw.teamSlot ??
        (capabilityTag === 'testing'
          ? 'tester'
          : capabilityTag === 'review'
            ? 'reviewer'
            : 'implementer')
      const matchedRole = this.matchRoleForStep(
        roster,
        capabilityTag,
        raw.roleKey,
        inferredSlot,
        raw.targetFiles,
        fallbackDefault
      )
      const workerHandle = slugifyWorkerHandle(
        raw.workerHandle ?? raw.roleKey ?? raw.roleName,
        idx,
        usedHandles,
        capabilityTag,
        inferredSlot
      )
      const resolvedRoleName =
        raw.roleName?.trim() ||
        (roster.length > 0 ? matchedRole.name : this.defaultRoleNameForCapability(capabilityTag))
      const calibratedEffort = resolveEffortForCostProfile(
        costProfile,
        matchedRole.effort,
        inferredSlot,
        complexity
      )

      return {
        id: stepId,
        order: idx + 1,
        title: raw.title,
        description: raw.description,
        roleKey: raw.roleKey ?? matchedRole.roleKey ?? workerHandle,
        roleName: resolvedRoleName,
        workerHandle,
        capabilityTag,
        teamSlot: inferredSlot,
        provider: matchedRole.provider,
        modelId: matchedRole.modelId,
        effort: calibratedEffort,
        dependsOn: raw.dependsOn ?? [],
        targetFiles: raw.targetFiles ?? [],
        interfaceContract: raw.interfaceContract,
        verifyCommands: raw.verifyCommands ?? [],
        acceptanceCriteria: raw.acceptanceCriteria ?? '',
        manualAction: Boolean(raw.manualAction),
        manualInstruction: raw.manualInstruction,
        enabled: true,
        status: 'pending',
        roundCount: 1,
        threadId: null,
        workItemStepId: null,
        summary: '',
        error: null,
        startedAt: null,
        completedAt: null,
        durationMs: null,
        changedFiles: []
      }
    })

    // Filter out invalid dependency references, merge same-capability Eco steps, & enforce disjoint file ownership
    const validIds = new Set(normalizedSteps.map((s) => s.id))
    for (const step of normalizedSteps) {
      step.dependsOn = step.dependsOn.filter((dep) => dep !== step.id && validIds.has(dep))
    }
    const projectSettings = this.store.getProjectSettings(run.projectId)
    const singleImplementer = projectSettings.singleImplementer !== false
    let mergedGroups: MergedStepGroupSummary[] = []
    let candidateSteps = normalizedSteps
    if (singleImplementer) {
      // One full-stack implementer: front-end and back-end are delivered by the same session
      const fullstackRole = roster.length > 0
        ? selectRoleFromEffectiveRoster({
            roster,
            capabilityTag: 'fullstack',
            teamSlot: 'implementer',
            fallbackDefault
          })
        : null
      const fullstackEffort = fullstackRole
        ? resolveEffortForCostProfile(costProfile, fullstackRole.effort, 'implementer', complexity)
        : undefined
      const overrides = {
        workerHandle: 'impl',
        roleName: '一体实施',
        ...(fullstackRole
          ? {
              roleKey: fullstackRole.roleKey,
              provider: fullstackRole.provider,
              modelId: fullstackRole.modelId,
              effort: fullstackEffort!
            }
          : {})
      }
      const merged = collapseImplementSteps(normalizedSteps, { overrides })
      if (merged.mergedGroups.length > 0) {
        candidateSteps = merged.steps
        mergedGroups = merged.mergedGroups
      } else if (fullstackRole) {
        candidateSteps = normalizedSteps.map((s) =>
          isCollapsibleImplementStep(s)
            ? {
                ...s,
                roleKey: fullstackRole.roleKey,
                provider: fullstackRole.provider,
                modelId: fullstackRole.modelId,
                effort: fullstackEffort!
              }
            : s
        )
      }
    } else if (costProfile === 'eco' && projectSettings.mergeSameCapabilityInEco !== false) {
      const merged = mergeSameCapabilityImplementSteps(normalizedSteps)
      candidateSteps = merged.steps
      mergedGroups = merged.mergedGroups
    }
    const safeSteps = enforceDisjointParallelFileOwnership(candidateSteps)

    // Sync planned work straight into Workbench Project Management & Kanban (Plan + WorkItem + Steps)
    const planRecord = this.engine.createPlan({
      projectId: run.projectId,
      title: parsed.title,
      goal: this.formatPlanMarkdown(parsed.title, parsed.summary, safeSteps),
      status: 'active'
    })
    this.onWorkEvent({
      type: 'plan.updated',
      projectId: run.projectId,
      plan: planRecord
    })

    let workItemId = run.workItemId
    if (workItemId) {
      const existingWi = this.engine.getWorkItem(workItemId)
      if (existingWi) {
        this.engine.updateWorkItem(workItemId, {
          planId: planRecord.id,
          title: parsed.title,
          kind: parsed.kind,
          priority: parsed.priority,
          descriptionMd: parsed.summary,
          status: 'todo'
        })
      } else {
        workItemId = null
      }
    }

    if (!workItemId) {
      const createdWi = this.engine.createWorkItem({
        projectId: run.projectId,
        planId: planRecord.id,
        kind: parsed.kind,
        title: parsed.title,
        descriptionMd: parsed.summary,
        status: 'todo',
        priority: parsed.priority,
        metaJson: JSON.stringify({
          teamRunId: run.id,
          source: 'team_command',
          costProfile,
          executionMode: run.executionMode ?? 'confirm'
        })
      })
      workItemId = createdWi.id
    }

    // Create WorkItemStep records mapped 1:1 to TeamPlanSteps
    for (const step of safeSteps) {
      const wiStep = this.engine.createWorkItemStep({
        workItemId,
        title: `[${this.formatStepActor(step)}] ${step.title}`,
        sortOrder: step.order
      })
      step.workItemStepId = wiStep.id
    }

    if (run.sourceThreadId) {
      this.engine.createEntityLink({
        projectId: run.projectId,
        srcType: 'thread',
        srcId: run.sourceThreadId,
        dstType: 'work_item',
        dstId: workItemId,
        relation: 'planned_by_team'
      })
    }

    const coordinatorUsage = mergeTokenUsage(run.coordinatorUsage, usage)
    const totalUsage = addTokenUsages([coordinatorUsage, ...safeSteps.map((s) => s.usage)])
    const isAuto = run.executionMode === 'auto'
    const rosterSummary = safeSteps
      .map((s) => `@${s.workerHandle ?? s.roleKey}(${s.provider})`)
      .join(' · ')
    const blueprintHint = parsed.sharedContextPack ? '（已附带压缩施工蓝图与接口契约）' : ''

    const mergeMessages: TeamBoardMessage[] =
      mergedGroups.length > 0
        ? [
            this.makeBoardMessage(run, {
              fromRole: '协同编排器',
              toRole: '用户',
              kind: 'brief',
              content: mergedGroups
                .map((g) =>
                  singleImplementer
                    ? `已将 ${g.sourceOrders.length} 个实施步（${g.sourceOrders.map((o) => `#${o}`).join('/')}）合并为 1 个一体实施端，前后端由同一会话连续交付。`
                    : `省流 Eco 已自动合并同能力实施步（${g.capabilityTag}）：原 ${g.sourceOrders.map((o) => `#${o}`).join('/')} 合并为 1 步（减少冷启动 ×${g.sourceOrders.length - 1}）。`
                )
                .join('\n')
            })
          ]
        : []

    const ecoEffortMessages: TeamBoardMessage[] = []
    if (costProfile === 'eco' && roster.length > 0) {
      const effortOrder: Record<EffortLevel, number> = { low: 0, medium: 1, high: 2, xhigh: 3 }
      const downgradedLabels: string[] = []
      for (const s of safeSteps) {
        if (!s.enabled || s.manualAction || s.teamSlot === 'coordinator' || !s.effort) continue
        const rolePref = selectRoleFromEffectiveRoster({
          roster,
          capabilityTag: s.capabilityTag ?? 'fullstack',
          roleKey: s.roleKey,
          teamSlot: s.teamSlot,
          targetFiles: s.targetFiles,
          fallbackDefault
        })
        if (rolePref.effort && effortOrder[s.effort] < effortOrder[rolePref.effort]) {
          downgradedLabels.push(`${this.formatStepActor(s)}（${rolePref.effort} → ${s.effort}）`)
        }
      }
      if (downgradedLabels.length > 0) {
        ecoEffortMessages.push(
          this.makeBoardMessage(run, {
            fromRole: '协同编排器',
            toRole: '用户',
            kind: 'gate',
            content: `省流模式 (Eco)：已按省流策略调整推理强度 → ${downgradedLabels.join('、')}。`
          })
        )
      }
    }

    const updated = this.store.saveRun({
      ...this.withThreadContextStat(run, run.coordinatorThreadId, usage),
      title: parsed.title,
      summary: parsed.summary,
      kind: parsed.kind,
      priority: parsed.priority,
      complexity,
      sharedContextPack: parsed.sharedContextPack,
      coordinatorUsage,
      totalUsage,
      status: 'awaiting_run',
      planId: planRecord.id,
      workItemId,
      steps: safeSteps,
      boardMessages: [
        ...run.boardMessages,
        ...mergeMessages,
        ...ecoEffortMessages,
        this.makeBoardMessage(run, {
          fromRole: roster.find((r) => r.teamSlot === 'coordinator')?.name ?? '架构规划总控',
          toRole: '用户',
          provider: run.coordinatorProvider,
          modelId: run.coordinatorModelId,
          kind: 'plan',
          content: isAuto
            ? `动态编队已生成（${complexity} 级 · ${safeSteps.length} 步：${rosterSummary}）${blueprintHint}，已同步至看板待实施。当前为「全自动模式 (Auto)」，即将自动启动执行。`
            : `动态编队已生成（${complexity} 级 · ${safeSteps.length} 步：${rosterSummary}）${blueprintHint}，已同步至看板待实施。审阅或微调任意工种 CLI/模型后，点击「批准并启动 (Run)」开始协同实施。`
        })
      ]
    })
    this.syncLinkedWorkItem(updated, { planId: planRecord.id })
    this.emitRun(updated)

    if (isAuto) {
      await this.approveAndRunTeamPlan(updated.id)
    }
  }

  private async scheduleReadySteps(runId: string): Promise<void> {
    const initial = this.store.getRun(runId)
    if (
      !initial ||
      initial.status === 'cancelled' ||
      initial.status === 'failed' ||
      initial.status === 'completed'
    ) {
      return
    }
    if ((initial.blockerQueue?.length ?? 0) > 0) {
      await this.drainBlockerQueue(runId)
    }
    const run = this.store.getRun(runId)
    if (!run || run.status === 'cancelled' || run.status === 'failed' || run.status === 'completed') {
      return
    }

    const enabledSteps = run.steps.filter((s) => s.enabled)
    const allFinished = enabledSteps.every((s) => s.status === 'completed' || s.status === 'skipped')
    if (allFinished) {
      if (run.flowKind === 'guided_plan') {
        const tcStatus = run.guidedTestCases?.status ?? 'pending'
        const hasVerifyStep = run.steps.some((s) => s.stepKind === 'verify')
        if (!hasVerifyStep) {
          if (tcStatus === 'writing') {
            const alreadyNoted = run.boardMessages.some(
              (m) => m.kind === 'gate' && m.content.includes('等待主控完成并行')
            )
            if (!alreadyNoted) {
              const noted = this.store.saveRun({
                ...run,
                boardMessages: [
                  ...run.boardMessages,
                  this.makeBoardMessage(run, {
                    fromRole: '协同编排器',
                    toRole: '用户',
                    kind: 'gate',
                    content: '实施与冒烟已完成，正在等待主控完成并行的测试用例编写后交测试端验收…'
                  })
                ]
              })
              this.emitRun(noted)
            }
            return
          }
          if (tcStatus === 'pending' || tcStatus === 'failed') {
            await this.raiseGuidedTestCasesGate(run, null)
            return
          }
          if (tcStatus === 'ready') {
            const withVerify = this.ensureGuidedVerifyStep(run)
            this.emitRun(withVerify)
            await this.scheduleReadySteps(withVerify.id)
            return
          }
          if (run.verifyOutcome !== 'unverified') {
            const marked = this.store.saveRun({ ...run, verifyOutcome: 'unverified' })
            this.emitRun(marked)
          }
        }
      }
      await this.completeTeamRun(run.id)
      return
    }

    // Soft Token Budget Guard: pause gracefully before launching new turns if budget reached
    const usedTokens = run.totalUsage?.totalTokens ?? 0
    if (run.tokenBudgetSoftLimit && !run.budgetPaused && usedTokens >= run.tokenBudgetSoftLimit) {
      const pausedRun = this.store.saveRun({
        ...run,
        status: 'awaiting_run',
        budgetPaused: true,
        error: `已达到单次 Token 软预算上限（${usedTokens.toLocaleString()} / ${run.tokenBudgetSoftLimit.toLocaleString()} tokens）。确认进展后可点击「重新启动」放行继续，或先切换省流模型。`,
        boardMessages: [
          ...run.boardMessages,
          this.makeBoardMessage(run, {
            fromRole: '省流预算守护',
            toRole: '用户',
            kind: 'gate',
            content: `已触发 Token 软预算上限（${usedTokens.toLocaleString()} / ${run.tokenBudgetSoftLimit.toLocaleString()}），已暂停派发后续步骤等待你确认。`
          })
        ]
      })
      this.syncLinkedWorkItem(pausedRun)
      this.emitRun(pausedRun)
      return
    }

    const stepById = new Map(run.steps.map((s) => [s.id, s]))
    const activeSteps = run.steps.filter(
      (s) =>
        s.status === 'running' ||
        s.status === 'queued' ||
        s.status === 'awaiting_approval' ||
        s.status === 'awaiting_manual'
    )

    const readySteps = enabledSteps.filter((step) => {
      if (step.status !== 'pending') return false
      return step.dependsOn.every((depId) => {
        const dep = stepById.get(depId)
        return !dep || dep.status === 'completed' || dep.status === 'skipped'
      })
    })

    if (readySteps.length === 0) return

    // Launch all ready non-colliding steps (disjoint file ownership allows safe parallelism!)
    const activeFiles: string[][] = activeSteps.map((s) => s.targetFiles)
    let latestRun = run

    for (const step of readySteps) {
      // Handle explicit human manual action step cleanly
      if (step.manualAction) {
        latestRun = this.store.saveRun({
          ...latestRun,
          status: 'awaiting_manual',
          steps: latestRun.steps.map((s) =>
            s.id === step.id
              ? { ...s, status: 'awaiting_manual', startedAt: s.startedAt ?? Date.now() }
              : s
          ),
          boardMessages: [
            ...latestRun.boardMessages,
            this.makeBoardMessage(latestRun, {
              stepId: step.id,
              fromRole: '协同编排器',
              toRole: '用户',
              kind: 'manual',
              content: `等待你完成手动操作「${step.title}」：${step.manualInstruction || step.description}`
            })
          ]
        })
        this.syncLinkedWorkItem(latestRun)
        this.emitRun(latestRun)
        continue
      }

      // Guided Plan Join Barrier: implement+smoke AND test cases (ready or skipped) must meet before verify runs
      if (step.stepKind === 'verify' && latestRun.flowKind === 'guided_plan') {
        const tcStatus = latestRun.guidedTestCases?.status ?? 'pending'
        if (tcStatus === 'writing') {
          const alreadyNoted = latestRun.boardMessages.some(
            (m) => m.stepId === step.id && m.kind === 'gate' && m.content.includes('等待主控完成并行')
          )
          if (!alreadyNoted) {
            latestRun = this.store.saveRun({
              ...latestRun,
              boardMessages: [
                ...latestRun.boardMessages,
                this.makeBoardMessage(latestRun, {
                  stepId: step.id,
                  fromRole: '协同编排器',
                  toRole: '用户',
                  kind: 'gate',
                  content: '实施与冒烟已完成，正在等待主控完成并行的测试用例编写后交测试端验收…'
                })
              ]
            })
            this.emitRun(latestRun)
          }
          continue
        }
        if (tcStatus === 'pending' || tcStatus === 'failed') {
          latestRun = await this.raiseGuidedTestCasesGate(latestRun, step)
          continue
        }
        if (tcStatus === 'skipped') {
          const now = this.now()
          if (step.workItemStepId) {
            this.engine.updateWorkItemStep(step.workItemStepId, { isDone: false })
          }
          latestRun = this.store.saveRun({
            ...latestRun,
            verifyOutcome: 'unverified',
            steps: latestRun.steps.map((s) =>
              s.id === step.id
                ? {
                    ...s,
                    status: 'skipped' as const,
                    summary: '已跳过独立测试用例，实施与冒烟完成后直接进入待验收。',
                    completedAt: now
                  }
                : s
            ),
            boardMessages: [
              ...latestRun.boardMessages,
              this.makeBoardMessage(latestRun, {
                stepId: step.id,
                fromRole: '协同编排器',
                toRole: '项目管理',
                kind: 'gate',
                content: '已跳过独立测试用例与测试端步骤，实施与冒烟结果直接进入看板「待验收」。'
              })
            ]
          })
          this.syncLinkedWorkItem(latestRun)
          this.emitRun(latestRun)
          await this.scheduleReadySteps(latestRun.id)
          return
        }
        // tcStatus === 'ready'
        await this.syncLinkedSpecPackageStage(latestRun, 'testing')
        if (
          normalizeTriadAutopilotPolicy(latestRun.autopilotPolicy).confirmBeforeVerify &&
          step.verifyGate !== 'approved'
        ) {
          latestRun = await this.raiseVerifyGate(latestRun, step)
          continue
        }
      } else if (
        step.stepKind === 'verify' &&
        latestRun.triadBundle &&
        normalizeTriadAutopilotPolicy(latestRun.autopilotPolicy).confirmBeforeVerify &&
        step.verifyGate !== 'approved'
      ) {
        // Triad verify gate (D4): pause BEFORE any Eco skip so the user confirms before testing starts
        latestRun = await this.raiseVerifyGate(latestRun, step)
        continue
      }

      // Eco Mode 0-Token Savings: if all upstream implementers already passed local deterministic gates,
      // skip launching an extra AI diff-review turn. Testers always run: acceptance against test cases
      // is a required stage of the flow, not a duplicate of the local gates.
      const isVerifierSlot = step.teamSlot === 'reviewer' || step.teamSlot === 'tester'
      const isReadOnlyStep =
        isVerifierSlot || step.executionMode === 'plan' || step.stepKind === 'preflight'
      if (
        (step.teamSlot === 'reviewer' || this.isLegacyMultiStepRun(latestRun)) &&
        !step.forceAiVerify &&
        latestRun.costProfile === 'eco' &&
        latestRun.enableDeterministicGate !== false
      ) {
        const upstreamImpls = latestRun.steps.filter(
          (s) =>
            s.enabled &&
            s.id !== step.id &&
            s.teamSlot !== 'reviewer' &&
            s.teamSlot !== 'tester' &&
            !s.manualAction
        )
        const allUpstreamGatePassed =
          upstreamImpls.length > 0 &&
          upstreamImpls.every(
            (u) =>
              u.status === 'completed' &&
              (u.gateResults?.length ?? 0) > 0 &&
              u.gateResults!.every((g) => g.passed)
          )
        if (allUpstreamGatePassed) {
          const now = Date.now()
          if (step.workItemStepId) {
            this.engine.updateWorkItemStep(step.workItemStepId, { isDone: true })
          }
          latestRun = this.store.saveRun({
            ...latestRun,
            ...(latestRun.triadBundle && step.stepKind === 'verify'
              ? { verifyOutcome: 'skipped_eco' as const }
              : {}),
            gateChecksSavedAiTurns: (latestRun.gateChecksSavedAiTurns ?? 0) + 1,
            steps: latestRun.steps.map((s) =>
              s.id === step.id
                ? {
                    ...s,
                    status: 'completed' as const,
                    summary: '省流模式：上游本地确定性校验门禁全部通过（0 Token），已自动跳过重复 AI 复核。',
                    startedAt: now,
                    completedAt: now,
                    durationMs: 0
                  }
                : s
            ),
            boardMessages: [
              ...latestRun.boardMessages,
              this.makeBoardMessage(latestRun, {
                stepId: step.id,
                fromRole: '零 Token 门禁',
                toRole: this.formatStepActor(step),
                kind: 'gate',
                content: `省流模式 (Eco)：所有上游本地门禁命令均已通过，自动跳过 ${this.formatStepActor(step)} 重复 AI 复核（节省 1 轮审查 Token）。`
              })
            ]
          })
          this.syncLinkedWorkItem(latestRun)
          this.emitRun(latestRun)
          await this.scheduleReadySteps(latestRun.id)
          return
        }
      }

      // Guard against concurrent write collisions in shared workspace
      if (!isReadOnlyStep) {
        const collidesWithActive = activeFiles.some(
          (fList) =>
            fList.length === 0 ||
            step.targetFiles.length === 0 ||
            doFileScopesOverlap(fList, step.targetFiles)
        )
        if (collidesWithActive && activeFiles.length > 0) {
          continue
        }
        activeFiles.push(step.targetFiles)
      }

      await this.launchWorkerStep(latestRun.id, step.id)
      latestRun = this.store.getRun(latestRun.id) ?? latestRun
    }
  }

  private async launchWorkerStep(
    runId: string,
    stepId: string,
    customFollowUpPrompt?: string,
    launchOptions: { preserveContext?: boolean } = {}
  ): Promise<void> {
    const run = this.store.getRun(runId)
    if (!run) return
    const project = this.engine.getProject(run.projectId)
    const step = run.steps.find((s) => s.id === stepId)
    if (!project || !step) return

    const reusingGuidedPlannerThread =
      run.flowKind === 'guided_plan' &&
      step.stepKind === 'implement' &&
      run.guidedPlannerRole === 'implementer' &&
      Boolean(step.threadId) &&
      step.threadId === run.guidedPlannerThreadId &&
      (step.roundCount ?? 1) === 1 &&
      !step.startedAt
    const isSameStepFollowUp = Boolean(step.threadId)
    const round0 = isSameStepFollowUp
      ? {
          ...(await this.prepareStepThreadForRound(
            run,
            step,
            launchOptions.preserveContext || reusingGuidedPlannerThread
          )),
          isOverflow: false
        }
      : await this.prepareRoleThreadForNewStep(run, step)
    const reusingThread = Boolean(round0.threadId) && !round0.cleared
    const contextCleared = round0.cleared
    const roleKey = resolveRoleThreadKey(step)
    const createdFreshThread = !round0.threadId
    const isReadOnlyNewStep = step.executionMode === 'plan' || step.stepKind === 'preflight'
    const workerThreadId =
      round0.threadId ??
      this.engine.createThread({
        projectId: project.id,
        title: round0.isOverflow
          ? `Team · ${this.formatStepActor(step)} · ${step.title}`
          : `Team · ${step.roleName || this.formatStepActor(step)} · ${run.title}`,
        provider: step.provider,
        modelId: step.modelId,
        effort: step.effort,
        ...(!isReadOnlyNewStep
          ? { permissionMode: this.resolveImplementPermissionMode(run.projectId, run.sourceThreadId) }
          : {}),
        workItemId: run.workItemId,
        threadKind: 'task_exec'
      }).id

    const now = Date.now()
    const round = step.roundCount ?? 1
    const actorLabel = this.formatStepActor(step)
    // T8.1: per-step diff baseline captured on first dispatch, so upstream changes are never charged here
    let diffBaseline = step.diffBaseline
    if (diffBaseline == null && (run.triadBundle || run.flowKind === 'guided_plan') && run.baseCommit) {
      const snapshot = await this.gitService
        .getWorkingDiffStats(project.rootPath, run.baseCommit)
        .catch(() => null)
      if (snapshot) {
        diffBaseline = Object.fromEntries(
          snapshot.map((f) => [f.path, { additions: f.additions, deletions: f.deletions }])
        )
      }
    }
    const baseBeforeLaunch = this.store.getRun(runId) ?? run
    const latestBeforeLaunch =
      createdFreshThread || !baseBeforeLaunch.roleThreads?.[roleKey]
        ? this.appendRoleThread(baseBeforeLaunch, roleKey, workerThreadId, round0.isOverflow)
        : baseBeforeLaunch
    const updatedRun = this.store.saveRun({
      ...latestBeforeLaunch,
      status: latestBeforeLaunch.pendingApproval ? 'awaiting_approval' : 'running',
      steps: latestBeforeLaunch.steps.map((s) =>
        s.id === step.id
          ? {
              ...s,
              status: 'running',
              threadId: workerThreadId,
              manualKind: undefined,
              manualInstruction: undefined,
              startedAt: s.startedAt ?? now,
              ...(diffBaseline != null ? { diffBaseline } : {}),
              error: null
            }
          : s
      ),
      boardMessages: customFollowUpPrompt
        ? latestBeforeLaunch.boardMessages
        : [
            ...latestBeforeLaunch.boardMessages,
            this.makeBoardMessage(latestBeforeLaunch, {
              stepId: step.id,
              fromRole: '协同编排器',
              toRole: actorLabel,
              provider: step.provider,
              modelId: step.modelId,
              kind: 'brief',
              content:
                isSameStepFollowUp && reusingThread
                  ? `唤醒 ${actorLabel}（第 ${round} 轮复核/续跑）执行步骤 #${step.order}「${step.title}」（${step.provider}${step.modelId ? ` / ${step.modelId}` : ''}）`
                  : `派发步骤 #${step.order}「${step.title}」给 ${actorLabel}（${step.provider}${step.modelId ? ` / ${step.modelId}` : ''}）`,
              artifactFiles: step.targetFiles
            })
          ]
    })
    this.syncLinkedWorkItem(updatedRun)
    this.emitRun(updatedRun)

    const agentsGuide = await readProjectAgentsExcerpt(project.rootPath)
    const updatedStep = updatedRun.steps.find((s) => s.id === step.id) ?? step
    const slicedAgentsGuide = sliceAgentsGuideForStep(agentsGuide, updatedStep)
    const verifierRunsCommands = this.verifierRunsCommands(updatedRun, updatedStep)
    const briefPrompt =
      reusingGuidedPlannerThread && reusingThread && !customFollowUpPrompt
        ? this.buildGuidedPlannerThreadReusePrompt(updatedRun, updatedStep, slicedAgentsGuide)
        : isSameStepFollowUp && contextCleared
        ? [
            this.buildWorkerStepPrompt(updatedRun, updatedStep, project.name, slicedAgentsGuide),
            `[本轮追加 · 第 ${round} 轮]`,
            customFollowUpPrompt ??
              (updatedStep.teamSlot === 'reviewer' || updatedStep.teamSlot === 'tester'
                ? '这是复验轮次：上一轮打回的问题已由实施端修复，请完整核验并按协议输出结论。'
                : '主控已处理上一轮的阻断或计划已更新，请按最新三件套完成本步骤。'),
            await this.buildReworkDiffSection(updatedRun, updatedStep, project.rootPath)
          ]
            .filter(Boolean)
            .join('\n\n')
        : customFollowUpPrompt ??
          (isSameStepFollowUp &&
          reusingThread &&
          (updatedStep.teamSlot === 'reviewer' || updatedStep.teamSlot === 'tester')
            ? [
                `[复核唤醒 · 第 ${round} 轮] 你（${actorLabel}）此前打回的问题已由实施端按主控研判修复完成。`,
                this.buildBoardDigestSection(updatedRun, updatedStep),
                updatedStep.retestAcs && updatedStep.retestAcs.length > 0
                  ? `本轮只复测以下用例（失败项 + 主控标记的受影响项），其余已通过用例无需重跑：${updatedStep.retestAcs.join(', ')}`
                  : '',
                verifierRunsCommands
                  ? `请按 accept 中失败或受限的用例重新执行并追加本轮记录（只允许写 ${updatedStep.targetFiles.join(', ')}）：若仍有缺陷，请输出 \`@<handle> [reject] <问题细节>\`；若验证全部通过，请输出 \`[done] <验证通过摘要>\`。`
                  : `请仅复查最新改动与门禁结果（避免重读无关文件）：若仍有缺陷，请输出 \`@<handle> [reject] <问题细节>\`；若验证全部通过，请输出 \`[done] <验证通过摘要>\`。`
              ]
                .filter(Boolean)
                .join('\n\n')
            : this.buildWorkerStepPrompt(updatedRun, updatedStep, project.name, slicedAgentsGuide))

    this.activeThreads.set(workerThreadId, {
      runId,
      phase: 'step',
      stepId: step.id,
      mode: 'work',
      accumulatedText: ''
    })

    try {
      const explicitWorkerPerm: PermissionMode | undefined = verifierRunsCommands
        ? 'auto'
        : updatedStep.executionMode !== 'plan' && updatedStep.stepKind !== 'preflight'
          ? this.resolveImplementPermissionMode(run.projectId, workerThreadId)
          : undefined
      const isSourceThreadReuse =
        reusingGuidedPlannerThread && reusingThread && workerThreadId === updatedRun.sourceThreadId
      const displayText = isSourceThreadReuse
        ? updatedRun.triadBundle?.implPath
          ? `按此计划启动实施（${updatedRun.triadBundle.implPath}）`
          : '按此计划启动实施'
        : undefined
      const turn = await this.engine.sendTurn({
        threadId: workerThreadId,
        text: briefPrompt,
        ...(displayText ? { displayText } : {}),
        provider: step.provider,
        modelId: step.modelId,
        effort: step.effort,
        persistPreference: false,
        ...(updatedStep.executionMode ? { executionMode: updatedStep.executionMode } : {}),
        ...(explicitWorkerPerm ? { permissionMode: explicitWorkerPerm } : {})
      })
      const track = this.activeThreads.get(workerThreadId)
      if (track) track.turnId = turn.assistantTurnId
    } catch (err) {
      this.activeThreads.delete(workerThreadId)
      const errMsg = err instanceof Error ? err.message : '启动角色 CLI 失败'
      const failedRun = this.store.saveRun({
        ...updatedRun,
        status: 'failed',
        error: `派发「${actorLabel}」失败：${errMsg}`,
        steps: updatedRun.steps.map((s) =>
          s.id === step.id ? { ...s, status: 'failed', error: errMsg, completedAt: Date.now() } : s
        ),
        boardMessages: [
          ...updatedRun.boardMessages,
          this.makeBoardMessage(updatedRun, {
            stepId: step.id,
            fromRole: actorLabel,
            toRole: '用户',
            provider: step.provider,
            modelId: step.modelId,
            kind: 'error',
            content: `启动失败：${errMsg}`
          })
        ]
      })
      this.emitRun(failedRun)
    }
  }

  private async dispatchPeerReplyTurn(
    runId: string,
    targetStepId: string,
    askerStepId: string,
    askSeq: number,
    questionText: string
  ): Promise<void> {
    const run = this.store.getRun(runId)
    if (!run) return
    const project = this.engine.getProject(run.projectId)
    const targetStep = run.steps.find((s) => s.id === targetStepId)
    const askerStep = run.steps.find((s) => s.id === askerStepId)
    if (!project || !targetStep || !askerStep) return

    const targetThreadId =
      targetStep.threadId ??
      this.engine.createThread({
        projectId: project.id,
        title: `Team · ${this.formatStepActor(targetStep)} · ${targetStep.title}`,
        provider: targetStep.provider,
        modelId: targetStep.modelId,
        effort: targetStep.effort,
        workItemId: run.workItemId,
        threadKind: 'task_exec'
      }).id

    if (!targetStep.threadId) {
      const withThread = this.store.saveRun({
        ...run,
        steps: run.steps.map((s) =>
          s.id === targetStep.id ? { ...s, threadId: targetThreadId } : s
        )
      })
      this.emitRun(withThread)
    }

    const peerPrompt = [
      `[跨 CLI 协作成员提问 #${askSeq}]`,
      `成员 ${this.formatStepActor(askerStep)} 向你（${this.formatStepActor(targetStep)}）发起了联调提问：`,
      questionText,
      targetStep.targetFiles.length > 0
        ? `你负责的模块范围：${targetStep.targetFiles.join(', ')}`
        : '',
      this.buildBoardDigestSection(run),
      `请针对该问题给出精准、简洁的接口契约或实现结论（此回合仅答复联调问题，不要修改无关文件），回复后系统将自动唤醒 ${this.formatStepActor(askerStep)} 继续实施。`
    ]
      .filter(Boolean)
      .join('\n\n')

    this.activeThreads.set(targetThreadId, {
      runId,
      phase: 'step',
      stepId: targetStep.id,
      mode: 'peer_reply',
      replyToStepId: askerStep.id,
      replyToSeq: askSeq,
      accumulatedText: ''
    })

    try {
      const turn = await this.engine.sendTurn({
        threadId: targetThreadId,
        text: peerPrompt,
        provider: targetStep.provider,
        modelId: targetStep.modelId,
        effort: targetStep.effort,
        persistPreference: false
      })
      const track = this.activeThreads.get(targetThreadId)
      if (track) track.turnId = turn.assistantTurnId
    } catch (err) {
      this.activeThreads.delete(targetThreadId)
      const errMsg = err instanceof Error ? err.message : '跨角色联调唤醒失败'
      await this.finalizePeerReplyTurn(
        runId,
        targetStep.id,
        askerStep.id,
        askSeq,
        `[联调答复不可用] ${errMsg}，请根据现有代码上下文独立推进。`
      )
    }
  }

  private async finalizePeerReplyTurn(
    runId: string,
    responderStepId: string,
    askerStepId: string,
    askSeq: number | null,
    answerText: string,
    usage: TurnUsage | null = null
  ): Promise<void> {
    const run = this.store.getRun(runId)
    if (!run || run.status === 'cancelled') return
    const responder = run.steps.find((s) => s.id === responderStepId)
    const asker = run.steps.find((s) => s.id === askerStepId)
    if (!responder || !asker) return

    const updatedStepsWithUsage = run.steps.map((s) =>
      s.id === responder.id ? { ...s, usage: mergeTokenUsage(s.usage, usage) } : s
    )
    const totalUsage = addTokenUsages([
      run.coordinatorUsage,
      ...updatedStepsWithUsage.map((s) => s.usage)
    ])

    const conciseAnswer = summarizeAssistantOutput(answerText)
    const replyMsg = this.makeBoardMessage(run, {
      stepId: responder.id,
      fromRole: this.formatStepActor(responder),
      toRole: this.formatStepActor(asker),
      provider: responder.provider,
      modelId: responder.modelId,
      kind: 'update',
      content: `${askSeq ? `回复 #${askSeq}：` : ''}${conciseAnswer}`,
      refs: askSeq ? [askSeq] : []
    })

    const nextRun = this.store.saveRun({
      ...this.withThreadContextStat(run, responder.threadId, usage),
      steps: updatedStepsWithUsage,
      totalUsage,
      boardMessages: [...run.boardMessages, replyMsg]
    })
    this.emitRun(nextRun)

    const resumeAskerPrompt = [
      `[跨 CLI 联调答复 #${replyMsg.seq}${askSeq ? `（回应你的 #${askSeq}）` : ''}]`,
      `${this.formatStepActor(responder)} 回复：`,
      answerText.trim() || conciseAnswer,
      `请基于上述联调结论继续完成你的步骤 #${asker.order}「${asker.title}」，完成后输出 \`[done] <改动摘要>\`。`
    ].join('\n\n')

    await this.launchWorkerStep(nextRun.id, asker.id, resumeAskerPrompt, { preserveContext: true })
  }

  private async finalizeStepTurn(
    runId: string,
    stepId: string,
    assistantText: string,
    durationMs: number | null,
    usage: TurnUsage | null = null
  ): Promise<void> {
    const baseRun = this.store.getRun(runId)
    if (!baseRun) return
    const baseStep = baseRun.steps.find((s) => s.id === stepId)
    if (!baseStep) return

    // Record real Token usage immediately before branching to reject/ask/gate/done
    const nextStepUsage = mergeTokenUsage(baseStep.usage, usage)
    const stepsWithUsage = baseRun.steps.map((s) =>
      s.id === stepId ? { ...s, usage: nextStepUsage } : s
    )
    const totalUsage = addTokenUsages([
      baseRun.coordinatorUsage,
      ...stepsWithUsage.map((s) => s.usage)
    ])
    const runWithContext = this.withThreadContextStat(baseRun, baseStep.threadId, usage)
    const run: TeamRunRecord = {
      ...runWithContext,
      steps: stepsWithUsage,
      totalUsage
    }
    const step = run.steps.find((s) => s.id === stepId)!

    const validHandles = run.steps
      .map((s) => s.workerHandle ?? s.roleKey)
      .filter((h): h is string => Boolean(h))
    const directives = parseWorkerBoardDirectives(assistantText, validHandles)
    const isVerifier = step.teamSlot === 'reviewer' || step.teamSlot === 'tester'
    const actorLabel = this.formatStepActor(step)
    // The LAST done / blocked / reject line is the effective conclusion (S2 tolerance rule 2)
    const conclusion = pickConclusionDirective(directives)

    // 0. Blocker Triage Router (@lead [blocked:tier_a|tier_b|tier_c] / [blocked]) with 5-layer guardrails
    const blockedDirective = conclusion?.kind === 'blocked' ? conclusion : undefined
    if (blockedDirective) {
      await this.handleBlockedDirective(
        this.recordDirectiveRecovery(run, step),
        step,
        blockedDirective,
        assistantText
      )
      return
    }

    // 0b. Explicit user-input request ([need_input] / @user [ask]) -> park ONLY this step for human reply
    const needInputDirective = conclusion?.kind === 'need_input' ? conclusion : undefined
    if (needInputDirective) {
      await this.pauseStepForUserInput(
        this.recordDirectiveRecovery(run, step),
        step,
        needInputDirective.message
      )
      return
    }

    // 1. Verifier / Reviewer [reject] -> lead triages root cause + fix advice first; the fix then goes to
    //    the implementer directly, or to the user first when the lead says a human decision is needed.
    const rejectDirective =
      isVerifier && conclusion?.kind === 'reject' ? conclusion : undefined
    if (rejectDirective) {
      const targetStep =
        (rejectDirective.targetHandle && rejectDirective.targetHandle !== 'all'
          ? this.findStepByHandle(run, rejectDirective.targetHandle)
          : null) ??
        [...run.steps]
          .reverse()
          .find(
            (s) =>
              s.enabled &&
              s.id !== step.id &&
              s.teamSlot !== 'reviewer' &&
              s.teamSlot !== 'tester' &&
              !s.manualAction
          ) ??
        null

      const currentReviewRounds = run.reviewRoundCount ?? 0
      const maxReviewRounds = run.maxReviewRounds ?? DEFAULT_MAX_REVIEW_ROUNDS

      if (targetStep && currentReviewRounds < maxReviewRounds) {
        if (this.isLegacyMultiStepRun(run)) {
          await this.bounceRejectDirectly(run, step, targetStep, rejectDirective, assistantText)
        } else {
          await this.startVerifyTriage(run, step, targetStep, rejectDirective, assistantText)
        }
        return
      }

      // Exceeded maxReviewRounds circuit breaker -> pause cleanly for human decision or hot model switch
      const rejectMsg = this.makeBoardMessage(run, {
        stepId: step.id,
        fromRole: actorLabel,
        toRole: '用户',
        provider: step.provider,
        modelId: step.modelId,
        kind: 'reject',
        content: `[已达打回上限 ${maxReviewRounds} 轮] ${rejectDirective.message}`,
        refs: rejectDirective.refs
      })
      const stoppedRun = this.store.saveRun({
        ...run,
        status: 'failed',
        error: `验收打回已达上限（${maxReviewRounds} 轮）：${rejectDirective.message}。可在详情中切换模型续跑或在协同板下发指示。`,
        steps: run.steps.map((s) =>
          s.id === step.id
            ? {
                ...s,
                status: 'failed' as const,
                error: rejectDirective.message,
                completedAt: Date.now()
              }
            : s
        ),
        boardMessages: [...run.boardMessages, rejectMsg]
      })
      this.syncLinkedWorkItem(stoppedRun)
      this.emitRun(stoppedRun)
      return
    }

    // 2. Peer-to-peer [ask] -> wake target peer on its persistent thread and return answer to asker!
    const doneDirective = conclusion?.kind === 'done' ? conclusion : undefined
    const askDirective = !doneDirective ? directives.find((d) => d.kind === 'ask') : undefined
    if (askDirective && askDirective.targetHandle && askDirective.targetHandle !== 'all') {
      const targetStep = this.findStepByHandle(run, askDirective.targetHandle)
      const currentAskCount = run.peerAskCount ?? 0
      const targetBusy = Boolean(targetStep?.threadId && this.activeThreads.has(targetStep.threadId))

      if (
        targetStep &&
        targetStep.id !== step.id &&
        !targetStep.manualAction &&
        !targetBusy &&
        currentAskCount < MAX_PEER_ASK_ROUNDS
      ) {
        const askMsg = this.makeBoardMessage(run, {
          stepId: step.id,
          fromRole: actorLabel,
          toRole: this.formatStepActor(targetStep),
          provider: step.provider,
          modelId: step.modelId,
          kind: 'ask',
          content: askDirective.message,
          refs: askDirective.refs
        })
        const waitingRun = this.store.saveRun({
          ...run,
          peerAskCount: currentAskCount + 1,
          steps: run.steps.map((s) =>
            s.id === step.id
              ? {
                  ...s,
                  status: 'running' as const,
                  summary: `等待 @${targetStep.workerHandle ?? targetStep.roleKey} 联调回复 (#${askMsg.seq})…`
                }
              : s
          ),
          boardMessages: [...run.boardMessages, askMsg]
        })
        this.emitRun(waitingRun)

        await this.dispatchPeerReplyTurn(
          waitingRun.id,
          targetStep.id,
          step.id,
          askMsg.seq,
          askDirective.message
        )
        return
      }
    }

    // 2a. Heuristic fallback: catch plain-text requests for passwords/credentials/user input
    if (!conclusion) {
      const implicitPrompt = detectImplicitUserInputRequest(assistantText)
      if (implicitPrompt) {
        await this.pauseStepForUserInput(run, step, implicitPrompt)
        return
      }
    }

    // 2b. Strict directive mode (triad runs only): never treat a tag-less reply as completion
    const strictOutcome = await this.applyStrictDirectiveMode(run, step, assistantText, conclusion)
    if (strictOutcome.handled) return
    await this.finalizeStepTurnAfterDirectives(
      strictOutcome.run,
      stepId,
      assistantText,
      durationMs,
      directives,
      doneDirective
    )
  }

  private async pauseStepForUserInput(
    run: TeamRunRecord,
    step: TeamPlanStep,
    promptText: string
  ): Promise<void> {
    const actorLabel = this.formatStepActor(step)
    const nextSteps = run.steps.map((s) =>
      s.id === step.id
        ? {
            ...s,
            status: 'awaiting_manual' as const,
            manualKind: 'user_input' as const,
            manualInstruction: promptText,
            summary: `等待你提供信息：${promptText.slice(0, 100)}`
          }
        : s
    )
    const saved = this.store.saveRun({
      ...run,
      status: computeRunStatusFromSteps(nextSteps, run.pendingApproval),
      steps: nextSteps,
      boardMessages: [
        ...run.boardMessages,
        this.makeBoardMessage(run, {
          stepId: step.id,
          fromRole: actorLabel,
          toRole: '用户',
          provider: step.provider,
          modelId: step.modelId,
          kind: 'manual',
          content: `需要你提供信息后继续（${step.title}）：${promptText}`
        })
      ]
    })
    this.syncLinkedWorkItem(saved)
    this.emitRun(saved)
    await this.scheduleReadySteps(saved.id)
  }

  /** Increments `recovered` when a step that was nudged finally produced a conclusion tag. */
  private recordDirectiveRecovery(run: TeamRunRecord, step: TeamPlanStep): TeamRunRecord {
    if (!step.directiveNudgeCount) return run
    return {
      ...run,
      directiveMissStats: bumpDirectiveMissStats(run.directiveMissStats, step, 'recovered'),
      steps: run.steps.map((s) => (s.id === step.id ? { ...s, directiveNudgeCount: 0 } : s))
    }
  }

  /**
   * D3 strict directive mode. Returns `{ handled: true }` when this turn was consumed (nudge sent or
   * step parked for manual decision); otherwise `{ handled: false, run }` to continue completion.
   */
  private async applyStrictDirectiveMode(
    run: TeamRunRecord,
    step: TeamPlanStep,
    assistantText: string,
    conclusion: ParsedBoardDirective | null
  ): Promise<{ handled: true } | { handled: false; run: TeamRunRecord }> {
    if (conclusion) return { handled: false, run: this.recordDirectiveRecovery(run, step) }
    const policy = normalizeTriadAutopilotPolicy(run.autopilotPolicy)
    if (!run.triadBundle || !policy.strictDirectives) {
      if (run.triadBundle || run.dynamicRoster) {
        // Non-strict: still record the miss for observability (D10)
        return {
          handled: false,
          run: { ...run, directiveMissStats: bumpDirectiveMissStats(run.directiveMissStats, step, 'misses') }
        }
      }
      return { handled: false, run }
    }

    const nudges = step.directiveNudgeCount ?? 0
    const canNudge = nudges < policy.maxDirectiveNudges
    const missRun: TeamRunRecord = {
      ...run,
      directiveMissStats: bumpDirectiveMissStats(run.directiveMissStats, step, 'misses')
    }

    // Verify step: AC lines without failures count as a pass; failures without [reject] get a targeted nudge
    if (step.stepKind === 'verify') {
      const outcomes = parseAcceptanceOutcomeDirectives(assistantText)
      if (outcomes.length > 0 && !outcomes.some((o) => o.status === 'failed')) {
        return { handled: false, run: missRun }
      }
      if (outcomes.some((o) => o.status === 'failed')) {
        const authors = missRun.steps
          .filter((s) => s.enabled && s.stepKind === 'implement' && s.workerHandle)
          .map((s) => `@${s.workerHandle}`)
        return this.nudgeOrPark(missRun, step, canNudge, [
          `[结论标签缺失 · 无需重复工作] 你的验收结论中有 failed 的 AC，但没有给出打回指令。`,
          `请只输出一行：@<作者handle> [reject] <缺陷详情>${authors.length > 0 ? `（可选：${authors.join(' ')}）` : ''}`,
          `若你认为用例或契约本身有误，请输出：@lead [blocked:tier_c] <详情>`
        ].join('\n'))
      }
    }

    // Preflight is read-only: nudge once, then pass with a warning
    if (step.stepKind === 'preflight' && !canNudge) {
      const warned: TeamRunRecord = {
        ...missRun,
        boardMessages: [
          ...missRun.boardMessages,
          this.makeBoardMessage(missRun, {
            stepId: step.id,
            fromRole: '协同编排器',
            toRole: '用户',
            kind: 'gate',
            content: `预检「${step.title}」补问后仍未给出结论标签，按只读预检通过处理（请留意预检输出）。`
          })
        ]
      }
      return { handled: false, run: warned }
    }

    return this.nudgeOrPark(missRun, step, canNudge, DIRECTIVE_NUDGE_PROMPT)
  }

  private async nudgeOrPark(
    run: TeamRunRecord,
    step: TeamPlanStep,
    canNudge: boolean,
    nudgePrompt: string
  ): Promise<{ handled: true }> {
    const actorLabel = this.formatStepActor(step)
    if (canNudge) {
      const nextCount = (step.directiveNudgeCount ?? 0) + 1
      const saved = this.store.saveRun({
        ...run,
        steps: run.steps.map((s) =>
          s.id === step.id ? { ...s, directiveNudgeCount: nextCount, status: 'running' as const } : s
        ),
        boardMessages: [
          ...run.boardMessages,
          this.makeBoardMessage(run, {
            stepId: step.id,
            fromRole: '协同编排器',
            toRole: actorLabel,
            provider: step.provider,
            modelId: step.modelId,
            kind: 'gate',
            content: `未识别到结论标签，已在同一会话补问（第 ${nextCount} 次，不重复执行任务）。`
          })
        ]
      })
      this.emitRun(saved)
      await this.launchWorkerStep(saved.id, step.id, nudgePrompt, { preserveContext: true })
      return { handled: true }
    }

    const nextSteps = run.steps.map((s) =>
      s.id === step.id
        ? {
            ...s,
            status: 'awaiting_manual' as const,
            manualInstruction: '模型未给出结论：请选择「我已改完，继续」、「再跑一轮」或「接管」。',
            summary: '模型补问后仍未给出结论标签，等待你决定'
          }
        : s
    )
    const saved = this.store.saveRun({
      ...run,
      status: computeRunStatusFromSteps(nextSteps, run.pendingApproval),
      steps: nextSteps,
      boardMessages: [
        ...run.boardMessages,
        this.makeBoardMessage(run, {
          stepId: step.id,
          fromRole: '协同编排器',
          toRole: '用户',
          kind: 'manual',
          content: `${actorLabel} 的步骤「${step.title}」模型未给出结论（已补问 ${step.directiveNudgeCount ?? 0} 次）：请选择标记完成 / 再跑一轮 / 接管。下游步骤暂不推进。`
        })
      ]
    })
    this.syncLinkedWorkItem(saved)
    this.emitRun(saved)
    await this.scheduleReadySteps(saved.id)
    return { handled: true }
  }

  /**
   * Gate → scope guard → completion tail of `finalizeStepTurn`, shared by strict-mode pass-through.
   */
  private async finalizeStepTurnAfterDirectives(
    run: TeamRunRecord,
    stepId: string,
    assistantText: string,
    durationMs: number | null,
    directives: readonly ParsedBoardDirective[],
    doneDirective: ParsedBoardDirective | undefined
  ): Promise<void> {
    const step = run.steps.find((s) => s.id === stepId)!
    const isVerifier = step.teamSlot === 'reviewer' || step.teamSlot === 'tester'
    const actorLabel = this.formatStepActor(step)

    // 3. Zero-Token Deterministic Gate for implementer steps (runs local checks FREE before AI verifier!)
    const project = this.engine.getProject(run.projectId)
    let gateResults: TeamGateCheckResult[] = step.gateResults ?? []
    const gateMessages: TeamBoardMessage[] = []
    let draftRun = run

    if (
      !isVerifier &&
      project &&
      run.enableDeterministicGate !== false &&
      (step.verifyCommands?.length ?? 0) > 0
    ) {
      const executed = await this.runStepVerifyCommands(run, step, project.rootPath)
      if (executed.length > 0) {
        gateResults = executed
        const failedGate = executed.find((g) => !g.passed)
        const gateMsg = this.makeBoardMessage(draftRun, {
          stepId: step.id,
          fromRole: '零 Token 门禁',
          toRole: actorLabel,
          kind: 'gate',
          content: failedGate
            ? `[本地校验未通过 · 0 Token] \`${failedGate.command}\` 退出码 ${failedGate.exitCode}（直接打回原作者原线程修复，未消耗审查 AI Token）：\n${failedGate.outputExcerpt.slice(-600)}`
            : `[本地校验全部通过 · 0 Token] ${executed.map((g) => `\`${g.command}\` (${Math.round(g.durationMs / 100) / 10}s)`).join(' · ')}`
        })
        gateMessages.push(gateMsg)
        draftRun = { ...draftRun, boardMessages: [...draftRun.boardMessages, gateMsg] }

        if (failedGate) {
          const currentReviewRounds = run.reviewRoundCount ?? 0
          const maxReviewRounds = run.maxReviewRounds ?? DEFAULT_MAX_REVIEW_ROUNDS
          if (currentReviewRounds < maxReviewRounds) {
            const nextRound = currentReviewRounds + 1
            const selfFixRun = this.store.saveRun({
              ...run,
              status: 'running',
              reviewRoundCount: nextRound,
              gateChecksSavedAiTurns: (run.gateChecksSavedAiTurns ?? 0) + 1,
              steps: run.steps.map((s) =>
                s.id === step.id
                  ? {
                      ...s,
                      status: 'pending' as const,
                      roundCount: (s.roundCount ?? 1) + 1,
                      gateResults,
                      summary: `本地门禁未通过（${failedGate.command}），正在原线程自修（第 ${nextRound}/${maxReviewRounds} 轮）…`
                    }
                  : s
              ),
              boardMessages: [...run.boardMessages, ...gateMessages]
            })
            this.syncLinkedWorkItem(selfFixRun)
            this.emitRun(selfFixRun)

            const gateFixPrompt = [
              `[零 Token 本地门禁未通过 #${gateMsg.seq} · 第 ${nextRound}/${maxReviewRounds} 轮自修]`,
              `你的步骤 #${step.order}「${step.title}」在本地确定性校验命令 \`${failedGate.command}\` 失败（退出码 ${failedGate.exitCode}）：`,
              '```',
              failedGate.outputExcerpt.slice(-1200) || '(无输出)',
              '```',
              step.targetFiles.length > 0
                ? `请在 ${step.targetFiles.join(', ')} 内修复上述报错，完成后输出 \`[done] <修复摘要>\`。`
                : `请修复上述报错，完成后输出 \`[done] <修复摘要>\`。`
            ].join('\n\n')

            await this.launchWorkerStep(selfFixRun.id, step.id, gateFixPrompt)
            return
          }
        }
      }
    }

    // 4. Collect any [handoff] contracts to record on Shared Board before closing this step
    const handoffMessages: TeamBoardMessage[] = []
    for (const dir of directives.filter((d) => d.kind === 'handoff')) {
      const targetStep =
        dir.targetHandle && dir.targetHandle !== 'all'
          ? this.findStepByHandle(draftRun, dir.targetHandle)
          : null
      const msg = this.makeBoardMessage(draftRun, {
        stepId: step.id,
        fromRole: actorLabel,
        toRole: targetStep ? this.formatStepActor(targetStep) : '全体协同角色',
        provider: step.provider,
        modelId: step.modelId,
        kind: 'brief',
        content: `[handoff] ${dir.message}`,
        refs: dir.refs
      })
      handoffMessages.push(msg)
      draftRun = { ...draftRun, boardMessages: [...draftRun.boardMessages, msg] }
    }

    const now = Date.now()
    const elapsed = durationMs ?? (step.startedAt ? Math.max(0, now - step.startedAt) : 0)
    const summary = doneDirective?.message || summarizeAssistantOutput(assistantText)

    if (step.workItemStepId) {
      this.engine.updateWorkItemStep(step.workItemStepId, { isDone: true })
    }

    const snapshotFiles =
      project && run.baseCommit
        ? await this.gitService.getWorkingDiffStats(project.rootPath, run.baseCommit).catch(() => [])
        : []

    const policy = normalizeTriadAutopilotPolicy(run.autopilotPolicy)
    const scopeViolationFiles =
      policy.enforceFileScopeGuard &&
      step.stepKind === 'implement' &&
      step.targetFiles.length > 0 &&
      snapshotFiles.length > 0
        ? this.computeStepScopeViolations(run, step, snapshotFiles)
        : []

    if (scopeViolationFiles.length > 0) {
      gateMessages.push(
        this.makeBoardMessage(draftRun, {
          stepId: step.id,
          fromRole: '文件边界守卫',
          toRole: '主控规划',
          kind: 'gate',
          content: `检测到步骤「${step.title}」改动了计划 targetFiles 以外的文件：${scopeViolationFiles.slice(0, 6).join(', ')}`,
          artifactFiles: scopeViolationFiles.slice(0, 6)
        })
      )
    }

    const verifierRunsCommands = this.verifierRunsCommands(run, step)
    if (verifierRunsCommands && snapshotFiles.length > 0) {
      const verifyViolations = this.computeStepScopeViolations(run, step, snapshotFiles)
      if (verifyViolations.length > 0) {
        const parkedSteps = run.steps.map((s) =>
          s.id === step.id
            ? {
                ...s,
                status: 'awaiting_manual' as const,
                scopeViolationFiles: verifyViolations,
                manualInstruction: `测试端改动了验收清单以外的文件：${verifyViolations.slice(0, 6).join(', ')}。请确认后点击「我已改完，继续」或打回。`
              }
            : s
        )
        const parked = this.store.saveRun({
          ...run,
          acceptanceOutcomes: parseAcceptanceOutcomeDirectives(assistantText),
          status: computeRunStatusFromSteps(parkedSteps, run.pendingApproval),
          steps: parkedSteps,
          boardMessages: [
            ...run.boardMessages,
            ...gateMessages,
            this.makeBoardMessage(run, {
              stepId: step.id,
              fromRole: '文件边界守卫',
              toRole: '用户',
              kind: 'gate',
              content: `测试端改动了验收清单以外的文件：${verifyViolations.slice(0, 6).join(', ')}（已暂停，等待你确认）`,
              artifactFiles: verifyViolations.slice(0, 6)
            })
          ]
        })
        this.syncLinkedWorkItem(parked)
        this.emitRun(parked)
        await this.scheduleReadySteps(parked.id)
        return
      }
    }

    let nextAcceptanceOutcomes = run.acceptanceOutcomes ?? []
    if (step.stepKind === 'verify') {
      const parsedOutcomes = parseAcceptanceOutcomeDirectives(assistantText)
      if (parsedOutcomes.length > 0) {
        // Partial re-verification rounds only report re-tested ACs: overlay onto earlier results
        nextAcceptanceOutcomes = mergeAcceptanceOutcomes(nextAcceptanceOutcomes, parsedOutcomes)
        // D14: in run_commands mode the tester maintains -accept.md itself — never double-write
        if (!verifierRunsCommands && run.planId && this.planSyncService?.writeAcceptanceEvidenceToFile) {
          await this.planSyncService
            .writeAcceptanceEvidenceToFile(run.projectId, run.planId, parsedOutcomes)
            .catch(() => {})
        }
      }
    }

    if (step.stepKind === 'implement' && step.workItemId) {
      const updatedChildWi = this.engine.updateWorkItem(step.workItemId, { status: 'in_review' })
      if (updatedChildWi) {
        this.onWorkEvent({
          type: 'workItem.updated',
          projectId: run.projectId,
          workItem: updatedChildWi
        })
      }
      if (run.planId && this.planSyncService) {
        await this.planSyncService
          .writeWorkItemStatusToFile({
            projectId: run.projectId,
            planId: run.planId,
            workItemId: step.workItemId,
            status: 'in_review'
          })
          .catch(() => {})
      }
    }

    const updatedSteps = run.steps.map((s) =>
      s.id === stepId
        ? {
            ...s,
            status: 'completed' as const,
            summary,
            gateResults,
            ...(scopeViolationFiles.length > 0 ? { scopeViolationFiles } : {}),
            completedAt: now,
            durationMs: elapsed,
            changedFiles: snapshotFiles
          }
        : s
    )

    const hasOtherApproval = run.pendingApproval && run.pendingApproval.stepId !== stepId
    const promotedRun = this.promoteNextApproval({
      ...run,
      steps: updatedSteps,
      pendingApproval: hasOtherApproval ? run.pendingApproval : null
    })
    const nextPending = promotedRun.pendingApproval

    const doneMsg = this.makeBoardMessage(draftRun, {
      stepId: step.id,
      fromRole: actorLabel,
      toRole: '协同编排器',
      provider: step.provider,
      modelId: step.modelId,
      kind: isVerifier ? 'review' : 'done',
      content: `[done] ${step.title}\n${summary}`,
      refs: doneDirective?.refs ?? extractSeqRefs(summary),
      artifactFiles: snapshotFiles.slice(0, 8).map((f) => f.path)
    })

    const updatedRun = this.store.saveRun({
      ...run,
      status: computeRunStatusFromSteps(updatedSteps, nextPending),
      pendingApproval: nextPending,
      approvalQueue: promotedRun.approvalQueue ?? [],
      ...(step.stepKind === 'verify' ? { acceptanceOutcomes: nextAcceptanceOutcomes } : {}),
      steps: updatedSteps,
      changedFiles: snapshotFiles.length > 0 ? snapshotFiles : run.changedFiles,
      boardMessages: [...run.boardMessages, ...gateMessages, ...handoffMessages, doneMsg]
    })
    // Push live step progress (1/4 -> 2/4) straight to Kanban board immediately!
    this.syncLinkedWorkItem(updatedRun)
    this.emitRun(updatedRun)

    await this.scheduleReadySteps(run.id)
  }

  /**
   * S4: files this step changed outside its targetFiles, measured against the step's own baseline
   * (falls back to the run-wide diff when no baseline was recorded).
   */
  private computeStepScopeViolations(
    run: TeamRunRecord,
    step: TeamPlanStep,
    snapshot: readonly ChangedFileStat[]
  ): string[] {
    if (step.targetFiles.length === 0 || snapshot.length === 0) return []
    const baseline = step.diffBaseline
    if (!baseline) {
      // Legacy runs without a per-step baseline: fall back to run-wide diff (T8.4)
      return this.computeScopeViolationFiles(snapshot, step.targetFiles)
    }
    const normalize = (p: string): string => p.trim().replace(/\\/g, '/').replace(/^\.\//, '')
    // T8.2: only files that appeared or changed since this step's baseline
    const delta = snapshot.filter((f) => {
      const before = baseline[f.path] ?? baseline[normalize(f.path)]
      return !before || before.additions !== f.additions || before.deletions !== f.deletions
    })
    // T8.3: exclude other active/completed steps' scopes (parallel work) and approved patch files
    const otherScopes = run.steps
      .filter(
        (s) =>
          s.id !== step.id &&
          s.enabled &&
          (s.status === 'running' ||
            s.status === 'completed' ||
            s.status === 'queued' ||
            s.status === 'awaiting_approval' ||
            s.status === 'awaiting_manual')
      )
      .flatMap((s) => s.targetFiles)
    const allowed = [...step.targetFiles, ...(step.scopeAllowExtra ?? [])]
    return this.computeScopeViolationFiles(delta, allowed).filter(
      (p) => otherScopes.length === 0 || !doFileScopesOverlap([normalize(p)], otherScopes)
    )
  }

  private computeScopeViolationFiles(
    changedFiles: readonly ChangedFileStat[],
    allowedTargetFiles: readonly string[]
  ): string[] {
    const violations: string[] = []
    for (const stat of changedFiles) {
      const normalized = stat.path.trim().replace(/\\/g, '/').replace(/^\.\//, '')
      if (!normalized || normalized.startsWith('.coding/plans/')) continue
      if (!doFileScopesOverlap([normalized], allowedTargetFiles)) {
        violations.push(stat.path)
      }
    }
    return violations
  }

  private appendRoleThread(
    run: TeamRunRecord,
    roleKey: string,
    threadId: string,
    isOverflow = false
  ): TeamRunRecord {
    const nextRoleThreads = { ...run.roleThreads }
    if (!nextRoleThreads[roleKey] || !isOverflow) {
      nextRoleThreads[roleKey] = threadId
    }
    const prevHistory = run.roleThreadHistory?.[roleKey] ?? []
    const nextHistory = prevHistory.includes(threadId) ? prevHistory : [...prevHistory, threadId]
    return {
      ...run,
      roleThreads: nextRoleThreads,
      roleThreadHistory: {
        ...run.roleThreadHistory,
        [roleKey]: nextHistory
      }
    }
  }

  private withThreadContextStat(
    run: TeamRunRecord,
    threadId: string | null | undefined,
    usage: TurnUsage | null | undefined
  ): TeamRunRecord {
    if (!threadId || !usage) return run
    const ctx =
      usage.contextTokens != null
        ? Math.max(0, Math.round(usage.contextTokens))
        : estimateContextTokens(usage)
    if (ctx <= 0 && usage.contextTokens == null) return run
    const prev = run.threadContextStats?.[threadId]
    const nextStat: TeamThreadContextStat = {
      contextTokens: ctx,
      contextWindow: usage.contextWindow !== undefined ? usage.contextWindow : (prev?.contextWindow ?? null),
      updatedAt: this.now()
    }
    return {
      ...run,
      threadContextStats: {
        ...run.threadContextStats,
        [threadId]: nextStat
      }
    }
  }

  private withClearedThreadContextStat(
    run: TeamRunRecord,
    threadId: string | null | undefined
  ): TeamRunRecord {
    if (!threadId) return run
    const prev = run.threadContextStats?.[threadId]
    return {
      ...run,
      threadContextStats: {
        ...run.threadContextStats,
        [threadId]: {
          contextTokens: 0,
          contextWindow: prev?.contextWindow ?? null,
          updatedAt: this.now()
        }
      }
    }
  }

  private async prepareRoleThreadForNewStep(
    run: TeamRunRecord,
    step: TeamPlanStep
  ): Promise<{ threadId: string | null; cleared: boolean; isOverflow: boolean }> {
    const roleKey = resolveRoleThreadKey(step)
    const candidateThreadId = run.roleThreads?.[roleKey] ?? null
    if (!candidateThreadId) {
      return { threadId: null, cleared: false, isOverflow: false }
    }
    const isBusy = this.activeThreads.has(candidateThreadId)
    const existingThread = this.engine.getThread(candidateThreadId)
    const priorStep = run.steps.find((s) => s.threadId === candidateThreadId)
    const candidateProvider =
      existingThread?.provider ??
      priorStep?.provider ??
      (roleKey === 'lead' ? run.coordinatorProvider : step.provider)
    const sameProvider = candidateProvider === step.provider

    const policy = normalizeTriadAutopilotPolicy(run.autopilotPolicy)
    const maxContextTokens = Math.max(
      DEFAULT_CROSS_STEP_REUSE_MAX_TOKENS,
      policy.contextReuse.maxReuseContextTokens
    )
    const transcriptLast = this.getLastAssistantTurnSinceClear(candidateThreadId)
    const trackedStat = run.threadContextStats?.[candidateThreadId]
    const last =
      transcriptLast?.usage != null
        ? transcriptLast
        : trackedStat && trackedStat.contextTokens > 0
          ? {
              createdAt: trackedStat.updatedAt,
              completedAt: trackedStat.updatedAt,
              usage: {
                contextTokens: trackedStat.contextTokens,
                ...(trackedStat.contextWindow != null
                  ? { contextWindow: trackedStat.contextWindow }
                  : {})
              }
            }
          : transcriptLast
    const decision = decideRoleThreadHandoff({
      threadId: candidateThreadId,
      isBusy,
      sameProvider,
      lastAssistantTurn: last,
      maxContextTokens,
      cacheIdleTtlSec: policy.contextReuse.cacheIdleTtlSec,
      now: this.now()
    })

    if (decision === 'new_thread') {
      return { threadId: null, cleared: false, isOverflow: isBusy }
    }

    const logRoleDecision = (content: string, clearedStat: boolean): void => {
      const base = this.store.getRun(run.id) ?? run
      const withStat = clearedStat ? this.withClearedThreadContextStat(base, candidateThreadId) : base
      const saved = this.store.saveRun({
        ...withStat,
        boardMessages: [
          ...withStat.boardMessages,
          this.makeBoardMessage(withStat, {
            stepId: step.id,
            fromRole: '协同编排器',
            toRole: this.formatStepActor(step),
            kind: 'gate',
            content
          })
        ]
      })
      this.emitRun(saved)
    }

    const syncModelIfNeeded = async (): Promise<void> => {
      if (
        typeof this.engine.updateThreadSelection === 'function' &&
        existingThread &&
        (existingThread.modelId !== step.modelId || existingThread.effort !== step.effort)
      ) {
        try {
          await this.engine.updateThreadSelection(
            candidateThreadId,
            {
              provider: step.provider,
              modelId: step.modelId,
              effort: step.effort
            },
            { persistPreference: false }
          )
        } catch {
          // Ignore thread selection sync errors
        }
      }
    }

    if (decision === 'reuse') {
      await syncModelIfNeeded()
      logRoleDecision(
        `角色会话（${roleKey}）：复用原对话承接下一步（${this.describeReuse('reuse', last)}）`,
        false
      )
      return { threadId: candidateThreadId, cleared: false, isOverflow: false }
    }

    if (!this.engine.clearThreadContext) {
      await syncModelIfNeeded()
      return { threadId: candidateThreadId, cleared: false, isOverflow: false }
    }
    let result = await this.engine.clearThreadContext(candidateThreadId).catch(() => null)
    if (result && !result.cleared && result.reason === 'running') {
      await this.engine.stopTurn(candidateThreadId).catch(() => {})
      result = await this.engine.clearThreadContext(candidateThreadId).catch(() => null)
    }
    if (result?.cleared || result?.reason === 'empty') {
      await syncModelIfNeeded()
      logRoleDecision(
        `角色会话（${roleKey}）：同对话已清空上下文后承接下一步（${this.describeReuse('clear', last)}）`,
        true
      )
      return { threadId: candidateThreadId, cleared: true, isOverflow: false }
    }
    logRoleDecision(`角色会话（${roleKey}）：原会话无法清空，改用新会话`, false)
    return { threadId: null, cleared: false, isOverflow: isBusy }
  }

  /**
   * D5/D6/T5.4: for follow-up rounds on an existing step thread, reuse or clear the context.
   * Returns the thread to use (null → create a new one) and whether the context was cleared.
   */
  private async prepareStepThreadForRound(
    run: TeamRunRecord,
    step: TeamPlanStep,
    preserveContext = false
  ): Promise<{ threadId: string | null; cleared: boolean }> {
    if (!step.threadId) return { threadId: null, cleared: false }
    const existingThread = this.engine.getThread(step.threadId)
    if (existingThread && existingThread.provider !== step.provider) {
      return { threadId: null, cleared: false }
    }
    if (preserveContext || !run.triadBundle) return { threadId: step.threadId, cleared: false }
    const policy = normalizeTriadAutopilotPolicy(run.autopilotPolicy)
    const last = this.getLastAssistantTurnSinceClear(step.threadId)
    const decision = decideContextReuse({
      relation: 'same_unit',
      threadId: step.threadId,
      lastAssistantTurn: last,
      policy: policy.contextReuse,
      now: this.now()
    })
    const logDecision = (content: string): void => {
      const latest = this.store.getRun(run.id) ?? run
      const saved = this.store.saveRun({
        ...latest,
        boardMessages: [
          ...latest.boardMessages,
          this.makeBoardMessage(latest, {
            stepId: step.id,
            fromRole: '协同编排器',
            toRole: this.formatStepActor(step),
            kind: 'gate',
            content
          })
        ]
      })
      this.emitRun(saved)
    }
    if (decision !== 'clear') {
      logDecision(`上下文：${this.describeReuse('reuse', last)}`)
      return { threadId: step.threadId, cleared: false }
    }
    if (!this.engine.clearThreadContext) {
      return { threadId: step.threadId, cleared: false }
    }
    let result = await this.engine.clearThreadContext(step.threadId).catch(() => null)
    if (result && !result.cleared && result.reason === 'running') {
      // T5.5: stop the stray turn once and retry, else fall back to a fresh thread
      await this.engine.stopTurn(step.threadId).catch(() => {})
      result = await this.engine.clearThreadContext(step.threadId).catch(() => null)
    }
    if (result?.cleared || result?.reason === 'empty') {
      const latest = this.store.getRun(run.id) ?? run
      const clearedRun = this.withClearedThreadContextStat(latest, step.threadId)
      this.store.saveRun(clearedRun)
      logDecision(`上下文：${this.describeReuse('clear', last)}`)
      return { threadId: step.threadId, cleared: true }
    }
    logDecision('上下文：原会话无法清空，已改用新会话')
    return { threadId: null, cleared: true }
  }

  /** Rework section appended after a context clear: diff stats + size-capped patch of targetFiles. */
  private async buildReworkDiffSection(
    run: TeamRunRecord,
    step: TeamPlanStep,
    projectRoot: string
  ): Promise<string> {
    if (step.targetFiles.length === 0) return ''
    const policy = normalizeTriadAutopilotPolicy(run.autopilotPolicy)
    const stats = await this.gitService
      .getWorkingDiffStats(projectRoot, run.baseCommit)
      .catch(() => [] as ChangedFileStat[])
    const inScope = stats.filter((f) => doFileScopesOverlap([f.path], step.targetFiles))
    const statLines =
      inScope.length > 0
        ? `本步骤文件当前改动：${inScope.map((f) => `${f.path} (+${f.additions}/-${f.deletions})`).join('，')}`
        : '本步骤文件当前无改动。'
    const patch =
      policy.contextReuse.reworkDiffMaxLines > 0 && this.gitService.getWorkingDiffPatch
        ? await this.gitService
            .getWorkingDiffPatch(
              projectRoot,
              run.baseCommit,
              step.targetFiles,
              policy.contextReuse.reworkDiffMaxLines
            )
            .catch(() => '')
        : ''
    return [statLines, patch ? `当前补丁片段：\n\`\`\`diff\n${patch}\n\`\`\`` : '']
      .filter(Boolean)
      .join('\n')
  }

  /** Last assistant turn after the most recent `context_cleared` divider of a thread. */
  private getLastAssistantTurnSinceClear(threadId: string): TurnRecord | null {
    const turns = this.engine.getThreadTranscript(threadId)?.turns ?? []
    let last: TurnRecord | null = null
    for (const turn of turns) {
      if (turn.role === 'system' && turn.userText === 'context_cleared') {
        last = null
        continue
      }
      if (turn.role === 'assistant') last = turn
    }
    return last
  }

  private describeReuse(
    decision: ReuseDecision,
    last: Pick<TurnRecord, 'usage' | 'createdAt' | 'completedAt'> | null
  ): string {
    if (!last) return decision === 'new_thread' ? '新会话' : '复用（无历史）'
    const idleSec = Math.max(0, Math.round((this.now() - (last.completedAt ?? last.createdAt)) / 1000))
    const ctx = estimateContextTokens(last.usage)
    const ctxLabel = `${Math.round(ctx / 1000)}k`
    return decision === 'reuse'
      ? `复用（空闲 ${idleSec}s / ${ctxLabel}）`
      : `已清空（空闲 ${idleSec}s / ${ctxLabel}）`
  }

  /**
   * D1/D5: lead blocker work runs in one thread per work unit (`blk:<blockerId>`). The first unit
   * adopts the run's coordinator thread; later units get fresh threads. Within a unit the context is
   * reused or cleared deterministically by idle time and size.
   */
  private async resolveLeadThreadForUnit(
    run: TeamRunRecord,
    unitKey: string | null,
    summary: string
  ): Promise<string> {
    const policy = normalizeTriadAutopilotPolicy(run.autopilotPolicy)
    const byUnit: Record<string, string> = { ...run.leadThreadByUnit }
    const createLeadThread = (): string =>
      this.engine.createThread({
        projectId: run.projectId,
        title: `主控处理 · ${summary.slice(0, 40)}`,
        provider: run.coordinatorProvider,
        modelId: run.coordinatorModelId,
        effort: run.coordinatorEffort,
        threadKind: 'task_exec'
      }).id

    let threadId: string | null = unitKey ? (byUnit[unitKey] ?? null) : null
    if (threadId) {
      const existingThread = this.engine.getThread(threadId)
      if (existingThread && existingThread.provider !== run.coordinatorProvider) {
        threadId = null
      }
    }
    let note: string | null = null

    let clearedLeadStat = false
    if (threadId && unitKey) {
      const last = this.getLastAssistantTurnSinceClear(threadId)
      const decision = decideContextReuse({
        relation: 'same_unit',
        threadId,
        lastAssistantTurn: last,
        policy: policy.contextReuse,
        now: this.now()
      })
      note = `主控上下文：${this.describeReuse(decision, last)}`
      if (decision === 'clear') {
        const result = this.engine.clearThreadContext
          ? await this.engine.clearThreadContext(threadId).catch(() => null)
          : null
        if (!result || (!result.cleared && result.reason === 'running')) {
          threadId = null
          note = '主控上下文：原会话仍在运行，改用新会话'
        } else if (result.cleared || result.reason === 'empty') {
          clearedLeadStat = true
        }
      }
    } else if (!threadId) {
      const usedThreads = new Set(Object.values(byUnit))
      const coordThread = run.coordinatorThreadId ? this.engine.getThread(run.coordinatorThreadId) : null
      const coordinatorIdle =
        run.coordinatorThreadId &&
        (!coordThread || coordThread.provider === run.coordinatorProvider) &&
        !usedThreads.has(run.coordinatorThreadId) &&
        !this.activeThreads.has(run.coordinatorThreadId)
      if (coordinatorIdle) threadId = run.coordinatorThreadId
    }

    if (!threadId || this.activeThreads.has(threadId)) {
      // Defensive: never clobber an in-flight lead turn's track (D12 should already prevent this)
      threadId = createLeadThread()
    }
    if (unitKey) byUnit[unitKey] = threadId

    const latestBase = this.store.getRun(run.id) ?? run
    const latestWithHistory = this.appendRoleThread(latestBase, 'lead', threadId, true)
    const latest = clearedLeadStat
      ? this.withClearedThreadContextStat(latestWithHistory, threadId)
      : latestWithHistory
    const saved = this.store.saveRun({
      ...latest,
      coordinatorThreadId: threadId,
      leadThreadByUnit: byUnit,
      boardMessages: note
        ? [
            ...latest.boardMessages,
            this.makeBoardMessage(latest, {
              fromRole: '协同编排器',
              toRole: '主控规划',
              kind: 'gate',
              content: note
            })
          ]
        : latest.boardMessages
    })
    if (note) this.emitRun(saved)
    return threadId
  }

  private async dispatchLeadTurn(
    runId: string,
    phase: Exclude<ActiveThreadTrack['phase'], 'planning' | 'step'>,
    prompt: string,
    options: {
      stepId: string
      executionMode?: TurnExecutionMode
      blockerId?: string
      blockerSummary?: string
      blockerDetail?: string
      targetStepId?: string
      /** Lead context unit; defaults to `blk:<blockerId>`. */
      unitKey?: string
    }
  ): Promise<void> {
    const run = this.store.getRun(runId)
    if (!run) return
    const unitKey = options.unitKey ?? (options.blockerId ? `blk:${options.blockerId}` : null)
    const coordThreadId = await this.resolveLeadThreadForUnit(
      run,
      unitKey,
      options.blockerSummary ?? run.title
    )

    this.activeThreads.set(coordThreadId, {
      runId,
      phase,
      unitKey: unitKey ?? undefined,
      stepId: options.stepId,
      targetStepId: options.targetStepId,
      blockerId: options.blockerId,
      blockerSummary: options.blockerSummary,
      blockerDetail: options.blockerDetail,
      accumulatedText: ''
    })

    try {
      const turn = await this.engine.sendTurn({
        threadId: coordThreadId,
        text: prompt,
        provider: run.coordinatorProvider,
        modelId: run.coordinatorModelId,
        effort: run.coordinatorEffort,
        persistPreference: false,
        ...(options.executionMode ? { executionMode: options.executionMode } : {})
      })
      const track = this.activeThreads.get(coordThreadId)
      if (track) track.turnId = turn.assistantTurnId
    } catch (err) {
      this.activeThreads.delete(coordThreadId)
      const errMsg = err instanceof Error ? err.message : '唤醒主控处理失败'
      const latest = this.store.getRun(runId)
      if (!latest) return
      const blockedStep = latest.steps.find((s) => s.id === options.stepId)
      const escalation: TriadBlockerEscalation = {
        id: options.blockerId ?? `blk_${randomUUID().slice(0, 8)}`,
        stepId: options.stepId,
        stepTitle: blockedStep?.title ?? options.stepId,
        tier: 'tier_c',
        category: 'general',
        title: options.blockerSummary ?? `主控处理步骤「${blockedStep?.title ?? ''}」失败`,
        detail: `${options.blockerDetail ? `${options.blockerDetail}\n\n` : ''}派发主控失败：${errMsg}`,
        createdAt: Date.now()
      }
      const nextSteps = latest.steps.map((s) =>
        s.id === options.stepId ? { ...s, status: 'awaiting_manual' as const } : s
      )
      const saved = this.store.saveRun({
        ...latest,
        status: computeRunStatusFromSteps(nextSteps, latest.pendingApproval),
        activeBlocker: escalation,
        steps: nextSteps,
        boardMessages: [
          ...latest.boardMessages,
          this.makeBoardMessage(latest, {
            stepId: options.stepId,
            fromRole: '协同编排器',
            toRole: '用户',
            kind: 'error',
            content: `主控调度失败，已挂起等待人工介入：${errMsg}`
          })
        ]
      })
      this.syncLinkedWorkItem(saved)
      this.emitRun(saved)
      await this.scheduleReadySteps(saved.id)
    }
  }

  // ---------------------------------------------------------------------------
  // Verify triage: tester [reject] -> lead root-cause + fix advice -> (user) -> implementer -> re-verify
  // ---------------------------------------------------------------------------

  /**
   * Legacy multi-step mode (per-capability implementers): opted out of the single full-stack
   * implementer via triad policy or project setting. Keeps the old direct reject bounce and Eco
   * tester skip.
   */
  private isLegacyMultiStepRun(run: TeamRunRecord): boolean {
    return run.triadBundle
      ? !normalizeTriadAutopilotPolicy(run.autopilotPolicy).singleImplementer
      : this.store.getProjectSettings(run.projectId).singleImplementer === false
  }

  /** Legacy: verifier [reject] bounces straight back to the author's thread + auto re-verify. */
  private async bounceRejectDirectly(
    run: TeamRunRecord,
    step: TeamPlanStep,
    targetStep: TeamPlanStep,
    rejectDirective: ParsedBoardDirective,
    assistantText: string
  ): Promise<void> {
    const actorLabel = this.formatStepActor(step)
    const maxReviewRounds = run.maxReviewRounds ?? DEFAULT_MAX_REVIEW_ROUNDS
    const nextReviewRound = (run.reviewRoundCount ?? 0) + 1
    const rejectMsg = this.makeBoardMessage(run, {
      stepId: step.id,
      fromRole: actorLabel,
      toRole: this.formatStepActor(targetStep),
      provider: step.provider,
      modelId: step.modelId,
      kind: 'reject',
      content: `[打回第 ${nextReviewRound}/${maxReviewRounds} 轮] ${rejectDirective.message}`,
      refs: rejectDirective.refs
    })

    if (targetStep.workItemStepId) {
      this.engine.updateWorkItemStep(targetStep.workItemStepId, { isDone: false })
    }

    const bouncedRun = this.store.saveRun({
      ...run,
      status: 'running',
      reviewRoundCount: nextReviewRound,
      steps: run.steps.map((s) => {
        if (s.id === step.id) {
          const nextDeps = s.dependsOn.includes(targetStep.id)
            ? s.dependsOn
            : [...s.dependsOn, targetStep.id]
          return {
            ...s,
            status: 'pending' as const,
            dependsOn: nextDeps,
            roundCount: (s.roundCount ?? 1) + 1,
            summary: `已打回 @${targetStep.workerHandle ?? targetStep.roleKey} 修复：${rejectDirective.message}`
          }
        }
        if (s.id === targetStep.id) {
          return {
            ...s,
            status: 'pending' as const,
            error: null,
            roundCount: (s.roundCount ?? 1) + 1
          }
        }
        return s
      }),
      boardMessages: [...run.boardMessages, rejectMsg]
    })
    this.syncLinkedWorkItem(bouncedRun)
    this.emitRun(bouncedRun)

    const fixPrompt = [
      `[验收打回 #${rejectMsg.seq} · 第 ${nextReviewRound}/${maxReviewRounds} 轮修复]`,
      `审查/验收成员 ${actorLabel} 打回了你的步骤 #${targetStep.order}「${targetStep.title}」：`,
      rejectDirective.message,
      assistantText.trim() !== rejectDirective.message
        ? `完整审查反馈：\n${summarizeAssistantOutput(assistantText)}`
        : '',
      targetStep.targetFiles.length > 0
        ? `请仍在你的文件边界内修复：${targetStep.targetFiles.join(', ')}`
        : '',
      `修复并自测通过后，请汇报 \`[done] <修复说明>\`，系统将自动唤醒 ${actorLabel} 进行复核。`
    ]
      .filter(Boolean)
      .join('\n\n')

    await this.launchWorkerStep(bouncedRun.id, targetStep.id, fixPrompt)
  }

  private async startVerifyTriage(
    run: TeamRunRecord,
    verifierStep: TeamPlanStep,
    targetStep: TeamPlanStep,
    directive: ParsedBoardDirective,
    assistantText: string
  ): Promise<void> {
    const actorLabel = this.formatStepActor(verifierStep)
    const maxReviewRounds = run.maxReviewRounds ?? DEFAULT_MAX_REVIEW_ROUNDS
    const nextRound = (run.reviewRoundCount ?? 0) + 1
    const roundOutcomes = parseAcceptanceOutcomeDirectives(assistantText)
    const acceptanceOutcomes = mergeAcceptanceOutcomes(run.acceptanceOutcomes ?? [], roundOutcomes)
    const failedAcs = roundOutcomes.filter((o) => o.status !== 'passed')
    const feedback = summarizeAssistantOutput(assistantText).slice(0, 4000)

    // Lead already busy (another lead phase in flight): don't stall, send the raw feedback straight on
    if (this.isLeadBusy(run.id)) {
      const saved = this.store.saveRun({ ...run, acceptanceOutcomes })
      await this.dispatchVerifyFix(saved.id, {
        verifierStepId: verifierStep.id,
        targetStepId: targetStep.id,
        summary: directive.message,
        leadAdvice: '（主控正忙，未经研判）请直接依据测试端反馈定位并修复。',
        testerFeedback: feedback,
        retestAcs: failedAcs.map((o) => o.code)
      })
      return
    }

    const triageId = `vtr_${randomUUID().slice(0, 8)}`
    const nextSteps = run.steps.map((s) =>
      s.id === verifierStep.id
        ? { ...s, status: 'queued' as const, summary: `主控研判验收问题中：${directive.message.slice(0, 80)}` }
        : s
    )
    const saved = this.store.saveRun({
      ...run,
      acceptanceOutcomes,
      status: computeRunStatusFromSteps(nextSteps, run.pendingApproval),
      steps: nextSteps,
      boardMessages: [
        ...run.boardMessages,
        this.makeBoardMessage(run, {
          stepId: verifierStep.id,
          fromRole: actorLabel,
          toRole: '主控规划',
          provider: verifierStep.provider,
          modelId: verifierStep.modelId,
          kind: 'reject',
          content: `[验收发现问题 · 第 ${nextRound}/${maxReviewRounds} 轮 → 主控研判] ${directive.message}`,
          refs: directive.refs
        })
      ]
    })
    this.syncLinkedWorkItem(saved)
    this.emitRun(saved)

    const triagePrompt = [
      `[验收问题研判 · PLAN MODE ONLY · 严禁修改任何文件]`,
      `测试端 ${actorLabel} 第 ${nextRound}/${maxReviewRounds} 轮验收发现问题，实施端为 @${targetStep.workerHandle ?? targetStep.roleKey}（${targetStep.title}）。`,
      `问题结论：${directive.message}`,
      failedAcs.length > 0
        ? `未通过用例：\n${failedAcs.map((o) => `- ${o.code} [${o.status}] ${o.evidence}`).join('\n')}`
        : '',
      `测试端反馈摘要：\n${feedback}`,
      this.buildTriadPathsSection(saved),
      [
        `请按以下顺序处理：`,
        `1. 只读核对相关代码、契约与用例，判断根因（区分：实现缺陷 / 用例或契约本身有误 / 环境问题）；`,
        `2. 给出可直接执行的修复方案（具体到改哪些文件、怎么改），实施端会按你推荐的方案修改；`,
        `3. 判断是否需要用户确认：仅当涉及需求或契约变更、超出原计划范围、验收用例本身有歧义或错误、或存在破坏性/不可逆操作时 needsHumanDecision=true；普通实现缺陷一律为 false，直接派给实施端；`,
        `4. 在 retestAcs 中列出修复后需要复测的用例（未通过的 + 可能受影响的）。`
      ].join('\n'),
      VERIFY_TRIAGE_DECISION_TEMPLATE
    ]
      .filter(Boolean)
      .join('\n\n')

    await this.dispatchLeadTurn(saved.id, 'lead_verify_triage', triagePrompt, {
      stepId: verifierStep.id,
      targetStepId: targetStep.id,
      blockerId: triageId,
      blockerSummary: directive.message.slice(0, 140),
      blockerDetail: feedback,
      unitKey: `verify:${verifierStep.id}`,
      executionMode: 'plan'
    })
  }

  private async finalizeLeadVerifyTriageTurn(
    runId: string,
    args: {
      verifierStepId: string
      targetStepId: string
      triageId: string
      summary: string
      detail: string
      fullText: string
      usage: TurnUsage | null
      failedMessage?: string
    }
  ): Promise<void> {
    const run = this.store.getRun(runId)
    if (!run || run.status === 'cancelled' || run.status === 'failed' || run.status === 'completed') return
    const coordinatorUsage = mergeTokenUsage(run.coordinatorUsage, args.usage)
    const totalUsage = addTokenUsages([coordinatorUsage, ...run.steps.map((s) => s.usage)])
    const base: TeamRunRecord = {
      ...this.withThreadContextStat(run, run.coordinatorThreadId, args.usage),
      coordinatorUsage,
      totalUsage
    }
    const verifierStep = base.steps.find((s) => s.id === args.verifierStepId)
    const targetStep = base.steps.find((s) => s.id === args.targetStepId)
    if (!verifierStep || !targetStep) {
      this.emitRun(this.store.saveRun(base))
      return
    }

    const decision = args.failedMessage ? null : parseLeadDecisionBlock(args.fullText)
    const failedAcs = (base.acceptanceOutcomes ?? [])
      .filter((o) => o.status !== 'passed')
      .map((o) => o.code)
    const retestAcs = uniqueStringsInOrder([failedAcs, decision?.retestAcs ?? []])
    const recommended = decision?.options.find((o) => o.id === decision.recommendedOptionId) ?? null
    const leadLabel = '主控规划'

    if (decision && decision.needsHumanDecision) {
      const blocker: TriadBlockerEscalation = {
        id: args.triageId,
        stepId: verifierStep.id,
        stepTitle: verifierStep.title,
        tier: 'tier_c',
        category: 'general',
        title: `验收问题待拍板：${args.summary}`.slice(0, 160),
        detail: args.detail,
        rootCause: decision.rootCause,
        recommendedOptionId: decision.recommendedOptionId,
        suggestedOptions: toSuggestedOptions(decision),
        affectedFiles: Array.from(new Set(decision.options.flatMap((o) => o.affectedFiles))).slice(0, 10),
        proposalMd: decision.rationale || summarizeAssistantOutput(args.fullText),
        source: 'verify_triage',
        targetStepId: targetStep.id,
        retestAcs,
        createdAt: this.now()
      }
      const nextSteps = base.steps.map((s) =>
        s.id === verifierStep.id
          ? { ...s, status: 'awaiting_manual' as const, summary: `验收问题待你拍板：${args.summary.slice(0, 80)}` }
          : s
      )
      const saved = this.store.saveRun({
        ...base,
        activeBlocker: blocker,
        status: computeRunStatusFromSteps(nextSteps, base.pendingApproval),
        steps: nextSteps,
        boardMessages: [
          ...base.boardMessages,
          this.makeBoardMessage(base, {
            stepId: verifierStep.id,
            fromRole: leadLabel,
            toRole: '用户',
            provider: base.coordinatorProvider,
            modelId: base.coordinatorModelId,
            kind: 'blocked',
            content: `[验收问题 · 需要你确认] 根因：${decision.rootCause || '见方案'}；推荐 ${decision.recommendedOptionId}：${recommended?.label ?? ''}（共 ${decision.options.length} 个方案）`
          })
        ]
      })
      this.syncLinkedWorkItem(saved)
      this.emitRun(saved)
      return
    }

    const leadAdvice = decision
      ? [
          decision.rootCause ? `根因：${decision.rootCause}` : '',
          recommended
            ? `推荐方案 ${recommended.id}「${recommended.label}」：${recommended.summary}${recommended.affectedFiles.length > 0 ? `\n涉及文件：${recommended.affectedFiles.join(', ')}` : ''}`
            : '',
          decision.rationale ? `理由：${decision.rationale}` : ''
        ]
          .filter(Boolean)
          .join('\n')
      : `主控研判未给出结构化方案${args.failedMessage ? `（${args.failedMessage}）` : ''}，请直接依据测试端反馈定位并修复。`

    const saved = this.store.saveRun({
      ...base,
      boardMessages: [
        ...base.boardMessages,
        this.makeBoardMessage(base, {
          stepId: verifierStep.id,
          fromRole: leadLabel,
          toRole: this.formatStepActor(targetStep),
          provider: base.coordinatorProvider,
          modelId: base.coordinatorModelId,
          kind: 'update',
          content: decision
            ? `[主控研判] 根因：${decision.rootCause || '见方案'}；按方案 ${decision.recommendedOptionId}「${recommended?.label ?? ''}」直接派给 @${targetStep.workerHandle ?? targetStep.roleKey} 修复。`
            : `[主控研判未出结构化方案] 已将测试端反馈直接派给 @${targetStep.workerHandle ?? targetStep.roleKey} 修复。`
        })
      ]
    })
    this.emitRun(saved)
    await this.dispatchVerifyFix(saved.id, {
      verifierStepId: verifierStep.id,
      targetStepId: targetStep.id,
      summary: args.summary,
      leadAdvice,
      testerFeedback: args.detail,
      retestAcs
    })
  }

  /** Sends the (lead-triaged) fix to the implementer and re-queues the verifier behind it. */
  private async dispatchVerifyFix(
    runId: string,
    args: {
      verifierStepId: string
      targetStepId: string
      summary: string
      leadAdvice: string
      testerFeedback?: string
      retestAcs: string[]
      clearBlockerId?: string
    }
  ): Promise<void> {
    const run = this.store.getRun(runId)
    if (!run) return
    const verifierStep = run.steps.find((s) => s.id === args.verifierStepId)
    const targetStep = run.steps.find((s) => s.id === args.targetStepId)
    if (!verifierStep || !targetStep) return
    const maxReviewRounds = run.maxReviewRounds ?? DEFAULT_MAX_REVIEW_ROUNDS
    const nextRound = (run.reviewRoundCount ?? 0) + 1
    const targetHandle = targetStep.workerHandle ?? targetStep.roleKey

    if (targetStep.workItemStepId) {
      this.engine.updateWorkItemStep(targetStep.workItemStepId, { isDone: false })
    }

    const bounced = this.store.saveRun({
      ...run,
      status: 'running',
      reviewRoundCount: nextRound,
      activeBlocker:
        args.clearBlockerId && run.activeBlocker?.id === args.clearBlockerId ? null : run.activeBlocker,
      steps: run.steps.map((s) => {
        if (s.id === verifierStep.id) {
          return {
            ...s,
            status: 'pending' as const,
            dependsOn: s.dependsOn.includes(targetStep.id) ? s.dependsOn : [...s.dependsOn, targetStep.id],
            roundCount: (s.roundCount ?? 1) + 1,
            retestAcs: args.retestAcs,
            summary: `已派 @${targetHandle} 按主控建议修复（第 ${nextRound}/${maxReviewRounds} 轮）：${args.summary.slice(0, 80)}`
          }
        }
        if (s.id === targetStep.id) {
          return { ...s, status: 'pending' as const, error: null, roundCount: (s.roundCount ?? 1) + 1 }
        }
        return s
      })
    })
    this.syncLinkedWorkItem(bounced)
    this.emitRun(bounced)

    const fixPrompt = [
      `[验收问题修复 · 第 ${nextRound}/${maxReviewRounds} 轮]`,
      `测试端 ${this.formatStepActor(verifierStep)} 验收发现问题：${args.summary}`,
      `主控研判与修复建议：\n${args.leadAdvice}`,
      args.testerFeedback ? `测试端反馈摘要：\n${args.testerFeedback}` : '',
      args.retestAcs.length > 0 ? `修复后测试端将复测：${args.retestAcs.join(', ')}` : '',
      `请按主控建议修复，完成后重新冒烟；冒烟通过后输出 \`[done] <修复说明与冒烟结果>\`，系统将自动交给测试端复测。`
    ]
      .filter(Boolean)
      .join('\n\n')

    await this.launchWorkerStep(bounced.id, targetStep.id, fixPrompt)
  }

  private async handleBlockedDirective(
    run: TeamRunRecord,
    step: TeamPlanStep,
    directive: ParsedBoardDirective,
    assistantText: string,
    options: { fromQueue?: boolean } = {}
  ): Promise<void> {
    // D12: one focus blocker at a time and lead work is serialized — queue everything else
    if (!options.fromQueue && (run.activeBlocker || this.isLeadBusy(run.id))) {
      const queueEntry: TeamQueuedBlocker = {
        stepId: step.id,
        message: directive.message,
        tier: directive.blockerTier ?? null,
        ...(directive.refs.length > 0 ? { refs: directive.refs } : {}),
        assistantText: assistantText.slice(0, 4000),
        enqueuedAt: this.now()
      }
      const queue = [...(run.blockerQueue ?? []).filter((q) => q.stepId !== step.id), queueEntry]
      const ahead = queue.length - 1 + (run.activeBlocker || this.isLeadBusy(run.id) ? 1 : 0)
      const nextSteps = run.steps.map((s) =>
        s.id === step.id
          ? {
              ...s,
              status: 'queued' as const,
              summary: `排队等待主控处理（前方 ${ahead} 个）：${directive.message.slice(0, 80)}`
            }
          : s
      )
      const saved = this.store.saveRun({
        ...run,
        blockerQueue: queue,
        status: computeRunStatusFromSteps(nextSteps, run.pendingApproval),
        steps: nextSteps,
        boardMessages: [
          ...run.boardMessages,
          this.makeBoardMessage(run, {
            stepId: step.id,
            fromRole: this.formatStepActor(step),
            toRole: '主控规划',
            provider: step.provider,
            modelId: step.modelId,
            kind: 'blocked',
            content: `[已排队 · 前方 ${ahead} 个] ${directive.message}`,
            refs: directive.refs
          })
        ]
      })
      this.syncLinkedWorkItem(saved)
      this.emitRun(saved)
      await this.scheduleReadySteps(saved.id)
      return
    }

    const policy = normalizeTriadAutopilotPolicy(run.autopilotPolicy)
    const blockerHash = normalizeBlockerHash(directive.message)
    const rawTier =
      directive.blockerTier ?? classifyBlockerTier(directive.message, assistantText, 'general')
    const healCount = step.autoHealCount ?? 0
    const isRepeat = Boolean(step.lastBlockerHash && step.lastBlockerHash === blockerHash)

    let effectiveTier: PlanBlockerTier = rawTier
    let escalationNote = ''
    if (effectiveTier === 'tier_a') {
      if (!policy.autoHealTierA) {
        effectiveTier = policy.requireTierBApproval ? 'tier_b' : 'tier_c'
        escalationNote = '已关闭 Tier A 自动自愈，升格待确认'
      } else if (healCount >= policy.maxAutoHealPerStep || isRepeat) {
        effectiveTier = isRepeat ? 'tier_c' : 'tier_b'
        escalationNote = isRepeat
          ? `检测到重复阻断（${blockerHash.slice(0, 40)}），触发循环熔断`
          : `单步自愈已达上限（${healCount}/${policy.maxAutoHealPerStep}），触发熔断`
      }
    }
    if (effectiveTier === 'tier_b' && !policy.requireTierBApproval && !isRepeat && healCount < policy.maxAutoHealPerStep) {
      effectiveTier = 'tier_a'
    }

    const blockerId = `blk_${randomUUID().slice(0, 8)}`
    const actorLabel = this.formatStepActor(step)
    const fullDetail =
      summarizeAssistantOutput(assistantText) !== directive.message
        ? `${directive.message}\n\n${summarizeAssistantOutput(assistantText)}`
        : directive.message

    if (effectiveTier === 'tier_a') {
      const nextHealCount = healCount + 1
      const blockerMsg = this.makeBoardMessage(run, {
        stepId: step.id,
        fromRole: actorLabel,
        toRole: '主控规划',
        provider: step.provider,
        modelId: step.modelId,
        kind: 'blocked',
        content: `[Tier A · 自动自愈第 ${nextHealCount}/${policy.maxAutoHealPerStep} 次] ${directive.message}`,
        refs: directive.refs
      })
      const healMsg = this.makeBoardMessage(run, {
        stepId: step.id,
        fromRole: '协同编排器',
        toRole: '主控规划',
        provider: run.coordinatorProvider,
        modelId: run.coordinatorModelId,
        kind: 'heal',
        content: `已派发主控执行 Tier A 机械性自愈（仅更新三件套清单/路径对齐），完成后自动重跑「${step.title}」。`
      })
      const activeBlocker: TriadBlockerEscalation = {
        id: blockerId,
        stepId: step.id,
        stepTitle: step.title,
        tier: 'tier_a',
        category: 'mismatch',
        title: directive.message.slice(0, 140),
        detail: fullDetail,
        createdAt: Date.now()
      }
      const nextSteps = run.steps.map((s) =>
        s.id === step.id
          ? {
              ...s,
              status: 'queued' as const,
              autoHealCount: nextHealCount,
              lastBlockerHash: blockerHash,
              summary: `Tier A 自愈中（第 ${nextHealCount}/${policy.maxAutoHealPerStep} 次）…`
            }
          : s
      )
      const saved = this.store.saveRun({
        ...run,
        status: computeRunStatusFromSteps(nextSteps, run.pendingApproval),
        activeBlocker,
        steps: nextSteps,
        boardMessages: [...run.boardMessages, blockerMsg, healMsg]
      })
      this.emitRun(saved)

      const healPrompt = [
        `[Tier A 自动自愈 · 机械性契约与清单对齐]`,
        `触发步骤：${step.title}`,
        `Worker 阻断汇报：${fullDetail}`,
        this.buildTriadPathsSection(run),
        `指令：请仅修改三件套计划文档中的遗漏文件路径、别名或命名字段以解除阻断（严禁大改业务代码）。`,
        this.buildLeadPostEditSection(run),
        `完成后输出 \`[done] <对齐摘要>\`。`
      ]
        .filter(Boolean)
        .join('\n\n')

      await this.dispatchLeadTurn(saved.id, 'lead_tier_a_heal', healPrompt, {
        stepId: step.id,
        blockerId,
        blockerSummary: directive.message.slice(0, 140),
        blockerDetail: fullDetail,
        executionMode: 'default'
      })
      return
    }

    if (effectiveTier === 'tier_b') {
      const blockerMsg = this.makeBoardMessage(run, {
        stepId: step.id,
        fromRole: actorLabel,
        toRole: '主控规划',
        provider: step.provider,
        modelId: step.modelId,
        kind: 'blocked',
        content: `[Tier B · 需受控审批${escalationNote ? `（${escalationNote}）` : ''}] ${directive.message}`,
        refs: directive.refs
      })
      const nextSteps = run.steps.map((s) =>
        s.id === step.id
          ? {
              ...s,
              status: 'queued' as const,
              lastBlockerHash: blockerHash,
              summary: '正在由主控生成只读 Tier B 修改方案…'
            }
          : s
      )
      const saved = this.store.saveRun({
        ...run,
        status: computeRunStatusFromSteps(nextSteps, run.pendingApproval),
        steps: nextSteps,
        boardMessages: [...run.boardMessages, blockerMsg]
      })
      this.emitRun(saved)

      const proposalPrompt = [
        `[Tier B 只读方案分析 · PLAN MODE ONLY]`,
        `严禁修改任何文件！请针对以下阻断制定最小改动补丁方案，列出：1) 根因说明；2) 需修改的精确相对文件路径清单；3) 修改风险评估。`,
        `触发步骤：${step.title}`,
        `阻断内容：${fullDetail}`,
        escalationNote ? `熔断升格原因：${escalationNote}` : '',
        this.buildTriadPathsSection(saved),
        LEAD_DECISION_TEMPLATE
      ]
        .filter(Boolean)
        .join('\n\n')

      await this.dispatchLeadTurn(saved.id, 'lead_tier_b_plan', proposalPrompt, {
        stepId: step.id,
        blockerId,
        blockerSummary: directive.message.slice(0, 140),
        blockerDetail: fullDetail,
        executionMode: 'plan'
      })
      return
    }

    // Tier C: Pause ONLY this branch (`awaiting_manual`), leave independent parallel branches running!
    const escalation: TriadBlockerEscalation = {
      id: blockerId,
      stepId: step.id,
      stepTitle: step.title,
      tier: 'tier_c',
      category: 'conflict',
      title: escalationNote ? `${directive.message.slice(0, 120)}（${escalationNote}）` : directive.message.slice(0, 140),
      detail: fullDetail,
      proposalMd: summarizeAssistantOutput(assistantText),
      createdAt: Date.now()
    }
    const blockerMsg = this.makeBoardMessage(run, {
      stepId: step.id,
      fromRole: actorLabel,
      toRole: '用户',
      provider: step.provider,
      modelId: step.modelId,
      kind: 'blocked',
      content: `[Tier C · 分支挂起待拍板${escalationNote ? `（${escalationNote}）` : ''}] ${directive.message}`,
      refs: directive.refs
    })
    const nextSteps = run.steps.map((s) =>
      s.id === step.id
        ? {
            ...s,
            status: 'awaiting_manual' as const,
            lastBlockerHash: blockerHash,
            summary: `Tier C 阻断挂起：${directive.message.slice(0, 100)}`
          }
        : s
    )
    const wantsLeadBrief = Boolean(run.triadBundle) && policy.leadBriefTierC
    const saved = this.store.saveRun({
      ...run,
      status: computeRunStatusFromSteps(nextSteps, run.pendingApproval),
      activeBlocker: wantsLeadBrief ? { ...escalation, leadBriefing: true } : escalation,
      steps: nextSteps,
      boardMessages: [...run.boardMessages, blockerMsg]
    })
    this.syncLinkedWorkItem(saved)
    this.emitRun(saved)

    if (wantsLeadBrief) {
      // D8: lead drafts structured options (read-only) before the human decides
      const briefPrompt = [
        `[Tier C 出方案 · PLAN MODE ONLY · 严禁修改任何文件]`,
        `触发步骤：${step.title}（${actorLabel}）`,
        `阻断内容：${fullDetail}`,
        escalationNote ? `熔断升格原因：${escalationNote}` : '',
        this.buildTriadPathsSection(saved),
        `请只读分析根因，给出 1–3 个可落地方案并推荐其一，供用户拍板。`,
        LEAD_DECISION_TEMPLATE
      ]
        .filter(Boolean)
        .join('\n\n')
      await this.dispatchLeadTurn(saved.id, 'lead_tier_c_brief', briefPrompt, {
        stepId: step.id,
        blockerId,
        blockerSummary: directive.message.slice(0, 140),
        blockerDetail: fullDetail,
        executionMode: 'plan'
      })
    }
    await this.scheduleReadySteps(saved.id)
  }

  private async finalizeLeadTierCBriefTurn(
    runId: string,
    blockerId: string,
    fullText: string,
    usage: TurnUsage | null,
    failedMessage?: string
  ): Promise<void> {
    const run = this.store.getRun(runId)
    if (!run || run.status === 'cancelled') return
    const nextCoordUsage = mergeTokenUsage(run.coordinatorUsage, usage)
    const totalUsage = addTokenUsages([nextCoordUsage, ...run.steps.map((s) => s.usage)])
    const blocker = run.activeBlocker
    if (!blocker || blocker.id !== blockerId) {
      const saved = this.store.saveRun({ ...run, coordinatorUsage: nextCoordUsage, totalUsage })
      this.emitRun(saved)
      await this.scheduleReadySteps(saved.id)
      return
    }
    const decision = failedMessage ? null : parseLeadDecisionBlock(fullText)
    const nextBlocker: TriadBlockerEscalation = decision
      ? {
          ...blocker,
          leadBriefing: false,
          rootCause: decision.rootCause,
          recommendedOptionId: decision.recommendedOptionId,
          suggestedOptions: toSuggestedOptions(decision),
          affectedFiles: Array.from(new Set(decision.options.flatMap((o) => o.affectedFiles))).slice(0, 10),
          proposalMd: decision.rationale || summarizeAssistantOutput(fullText)
        }
      : { ...blocker, leadBriefing: false }
    const content = decision
      ? `[Tier C 推荐方案已就绪] 根因：${decision.rootCause || '见方案'}；推荐 ${decision.recommendedOptionId}：${
          decision.options.find((o) => o.id === decision.recommendedOptionId)?.label ?? ''
        }（共 ${decision.options.length} 个方案）`
      : failedMessage
        ? `主控出方案失败（${failedMessage}），请直接根据阻断详情拍板。`
        : `主控未给出可解析的 lead-decision 方案，已保留实施端摘要，请直接拍板。`
    const saved = this.store.saveRun({
      ...this.withThreadContextStat(run, run.coordinatorThreadId, usage),
      coordinatorUsage: nextCoordUsage,
      totalUsage,
      activeBlocker: nextBlocker,
      boardMessages: [
        ...run.boardMessages,
        this.makeBoardMessage(run, {
          stepId: blocker.stepId,
          fromRole: '主控规划',
          toRole: '用户',
          provider: run.coordinatorProvider,
          modelId: run.coordinatorModelId,
          kind: decision ? 'approval' : 'gate',
          content,
          artifactFiles: nextBlocker.affectedFiles ?? []
        })
      ]
    })
    this.syncLinkedWorkItem(saved)
    this.emitRun(saved)
    await this.scheduleReadySteps(saved.id)
  }

  private async refreshStepAfterPlanSync(
    run: TeamRunRecord,
    stepId: string
  ): Promise<TeamPlanStep[]> {
    if (run.planId && this.planSyncService) {
      await this.planSyncService.syncPlanFromFile(run.projectId, run.planId).catch(() => {})
    }
    return run.steps.map((s) => {
      if (s.id !== stepId) return s
      const wi = s.workItemId ? this.engine.getWorkItem(s.workItemId) : null
      const meta = parseJsonObjectSafe(wi?.metaJson)
      const refreshedFiles = Array.from(
        new Set([...parseMetaStringArray(meta, 'modifyFiles'), ...parseMetaStringArray(meta, 'createFiles')])
      )
      const refreshedAcs = parseMetaStringArray(meta, 'smokeAcs')
      const refreshedOut =
        typeof meta.outOfScope === 'string' && meta.outOfScope.trim() ? meta.outOfScope.trim() : s.outOfScope
      return {
        ...s,
        status: 'pending' as const,
        roundCount: (s.roundCount ?? 1) + 1,
        ...(s.stepKind === 'verify' ? { verifyGate: null, forceAiVerify: false } : {}),
        ...(refreshedFiles.length > 0 && s.stepKind !== 'verify' ? { targetFiles: refreshedFiles } : {}),
        ...(refreshedAcs.length > 0 ? { smokeAcs: refreshedAcs } : {}),
        ...(refreshedOut ? { outOfScope: refreshedOut } : {}),
        error: null
      }
    })
  }

  private async finalizeLeadTierAHealTurn(
    runId: string,
    stepId: string,
    fullText: string,
    usage: TurnUsage | null
  ): Promise<void> {
    const run = this.store.getRun(runId)
    if (!run || run.status === 'cancelled') return
    const nextCoordUsage = mergeTokenUsage(run.coordinatorUsage, usage)
    const totalUsage = addTokenUsages([nextCoordUsage, ...run.steps.map((s) => s.usage)])
    const nextSteps = await this.refreshStepAfterPlanSync(run, stepId)
    const step = nextSteps.find((s) => s.id === stepId)

    const healDoneMsg = this.makeBoardMessage(run, {
      stepId,
      fromRole: '主控规划',
      toRole: step ? this.formatStepActor(step) : '协同成员',
      provider: run.coordinatorProvider,
      modelId: run.coordinatorModelId,
      kind: 'heal',
      content: `[Tier A 自愈完成] ${summarizeAssistantOutput(fullText)}`
    })

    const saved = this.store.saveRun({
      ...this.withThreadContextStat(run, run.coordinatorThreadId, usage),
      coordinatorUsage: nextCoordUsage,
      totalUsage,
      activeBlocker: run.activeBlocker?.stepId === stepId ? null : run.activeBlocker,
      status: computeRunStatusFromSteps(nextSteps, run.pendingApproval),
      steps: nextSteps,
      boardMessages: [...run.boardMessages, healDoneMsg]
    })
    this.emitRun(saved)
    await this.scheduleReadySteps(saved.id)
  }

  private async finalizeLeadTierBPlanTurn(
    runId: string,
    stepId: string,
    blockerId: string,
    blockerSummary: string,
    blockerDetail: string,
    fullText: string,
    usage: TurnUsage | null
  ): Promise<void> {
    const run = this.store.getRun(runId)
    if (!run || run.status === 'cancelled') return
    const step = run.steps.find((s) => s.id === stepId)
    const nextCoordUsage = mergeTokenUsage(run.coordinatorUsage, usage)
    const totalUsage = addTokenUsages([nextCoordUsage, ...run.steps.map((s) => s.usage)])

    const decision = parseLeadDecisionBlock(fullText)
    const pathMatches = fullText.match(/(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\.[a-z0-9]+/g) ?? []
    const affectedFiles = decision
      ? Array.from(new Set(decision.options.flatMap((o) => o.affectedFiles))).slice(0, 10)
      : Array.from(new Set(pathMatches)).slice(0, 10)
    const requestId = `req_${blockerId}`
    const escalation: TriadBlockerEscalation = {
      id: blockerId,
      stepId,
      stepTitle: step?.title ?? stepId,
      tier: 'tier_b',
      category: 'mismatch',
      title: blockerSummary,
      detail: blockerDetail,
      proposalMd: fullText.trim() || summarizeAssistantOutput(fullText),
      ...(affectedFiles.length > 0 ? { affectedFiles } : {}),
      ...(decision
        ? {
            rootCause: decision.rootCause,
            recommendedOptionId: decision.recommendedOptionId,
            suggestedOptions: toSuggestedOptions(decision)
          }
        : {}),
      createdAt: Date.now()
    }
    const orderedOptions = decision
      ? [
          ...decision.options.filter((o) => o.id === decision.recommendedOptionId),
          ...decision.options.filter((o) => o.id !== decision.recommendedOptionId)
        ]
      : []
    const approvalOptions: TeamPendingApproval['options'] = decision
      ? [
          ...orderedOptions.map((o) => ({
            id: `approve_patch:${o.id}`,
            label: `批准方案 ${o.id}：${o.label}`,
            kind: 'allow_once',
            description: [
              o.summary,
              o.affectedFiles.length > 0 ? `影响：${o.affectedFiles.join(', ')}` : '',
              o.risk ? `风险 ${o.risk}` : '',
              o.effort ? `工作量 ${o.effort}` : ''
            ]
              .filter(Boolean)
              .join(' · '),
            ...(o.id === decision.recommendedOptionId ? { recommended: true } : {})
          })),
          { id: 'manual_takeover', label: '改为我手动处理', kind: 'manual' },
          { id: 'skip_step', label: '跳过此步', kind: 'deny' }
        ]
      : [
          { id: 'approve_patch', label: '批准主控打补丁并继续', kind: 'allow_once' },
          { id: 'manual_takeover', label: '改为我手动处理', kind: 'manual' },
          { id: 'skip_step', label: '跳过此步', kind: 'deny' }
        ]
    const pendingApproval: TeamPendingApproval = {
      requestId,
      threadId: run.coordinatorThreadId ?? '',
      turnId: '',
      stepId,
      roleName: '主控规划 (Tier B 补丁)',
      provider: run.coordinatorProvider,
      modelId: run.coordinatorModelId,
      title: `Tier B 补丁审批：${blockerSummary}`,
      detail: summarizeAssistantOutput(fullText),
      kind: 'tier_b_patch',
      blockerId,
      affectedFiles,
      options: approvalOptions,
      createdAt: Date.now()
    }

    const nextSteps = run.steps.map((s) =>
      s.id === stepId
        ? {
            ...s,
            status: 'awaiting_approval' as const,
            summary: `Tier B 等待审批：${blockerSummary}`
          }
        : s
    )
    const queuedRun = this.setOrQueueApproval({ ...run, steps: nextSteps }, pendingApproval)
    const saved = this.store.saveRun({
      ...this.withThreadContextStat(queuedRun, queuedRun.coordinatorThreadId, usage),
      coordinatorUsage: nextCoordUsage,
      totalUsage,
      activeBlocker: escalation,
      status: computeRunStatusFromSteps(nextSteps, queuedRun.pendingApproval),
      steps: nextSteps,
      boardMessages: [
        ...run.boardMessages,
        this.makeBoardMessage(run, {
          stepId,
          fromRole: '主控规划',
          toRole: '用户',
          provider: run.coordinatorProvider,
          modelId: run.coordinatorModelId,
          kind: 'approval',
          content: decision
            ? `[Tier B 方案已生成，等待审批] 根因：${decision.rootCause || '见方案'}；推荐 ${decision.recommendedOptionId}（共 ${decision.options.length} 个方案）`
            : `[Tier B 只读方案已生成，等待审批]\n${summarizeAssistantOutput(fullText)}`,
          artifactFiles: affectedFiles
        }),
        ...(decision
          ? []
          : [
              this.makeBoardMessage(run, {
                stepId,
                fromRole: '协同编排器',
                toRole: '用户',
                kind: 'gate' as const,
                content: '主控方案未包含可解析的 lead-decision 代码块，已按单方案处理。'
              })
            ])
      ]
    })
    this.syncLinkedWorkItem(saved)
    this.emitRun(saved)
    await this.scheduleReadySteps(saved.id)
  }

  private async finalizeLeadResolutionTurn(
    runId: string,
    stepId: string,
    phase: 'lead_tier_b_patch' | 'lead_tier_c_revise',
    fullText: string,
    usage: TurnUsage | null
  ): Promise<void> {
    const run = this.store.getRun(runId)
    if (!run || run.status === 'cancelled') return
    const nextCoordUsage = mergeTokenUsage(run.coordinatorUsage, usage)
    const totalUsage = addTokenUsages([nextCoordUsage, ...run.steps.map((s) => s.usage)])
    const nextSteps = await this.refreshStepAfterPlanSync(run, stepId)
    const step = nextSteps.find((s) => s.id === stepId)

    const resolvedMsg = this.makeBoardMessage(run, {
      stepId,
      fromRole: '主控规划',
      toRole: step ? this.formatStepActor(step) : '协同成员',
      provider: run.coordinatorProvider,
      modelId: run.coordinatorModelId,
      kind: 'heal',
      content: `[${phase === 'lead_tier_b_patch' ? 'Tier B 补丁已落盘' : 'Tier C 契约已修订'}] ${summarizeAssistantOutput(fullText)}`
    })

    const saved = this.store.saveRun({
      ...this.withThreadContextStat(run, run.coordinatorThreadId, usage),
      coordinatorUsage: nextCoordUsage,
      totalUsage,
      status: computeRunStatusFromSteps(nextSteps, run.pendingApproval),
      steps: nextSteps,
      boardMessages: [...run.boardMessages, resolvedMsg]
    })
    this.emitRun(saved)
    await this.scheduleReadySteps(saved.id)
  }

  private async completeTeamRun(runId: string): Promise<void> {
    const run = this.store.getRun(runId)
    if (!run || run.status === 'completed') return

    const project = this.engine.getProject(run.projectId)
    const completedAt = Date.now()
    const totalDurationMs = run.startedAt ? Math.max(0, completedAt - run.startedAt) : null

    const finalCommit = project
      ? await this.gitService.getHeadCommit(project.rootPath).catch(() => null)
      : null
    const changedFiles = project
      ? await this.gitService
          .getWorkingDiffStats(project.rootPath, run.baseCommit)
          .catch(() => run.changedFiles)
      : run.changedFiles

    const rolesUsedMap = new Map<
      string,
      { roleKey: string; roleName: string; provider: ProviderId; modelId: string | null }
    >()
    for (const step of run.steps) {
      if (!step.enabled) continue
      const key = `${step.roleKey}:${step.provider}:${step.modelId ?? ''}`
      if (!rolesUsedMap.has(key)) {
        rolesUsedMap.set(key, {
          roleKey: step.roleKey,
          roleName: step.roleName,
          provider: step.provider,
          modelId: step.modelId
        })
      }
    }
    const rolesUsed = Array.from(rolesUsedMap.values())

    const totalAdds = changedFiles.reduce((acc, f) => acc + f.additions, 0)
    const totalDels = changedFiles.reduce((acc, f) => acc + f.deletions, 0)
    const kindLabel =
      run.kind === 'bug' ? 'Bug 修复' : run.kind === 'feature' ? '需求交付' : '任务优化'

    // Sync completed Triad child work items to 'done' in DB & -impl.md when full run finishes
    if (run.planId && run.steps.some((s) => s.workItemId)) {
      for (const s of run.steps) {
        if (s.stepKind === 'implement' && s.workItemId && s.status === 'completed') {
          const updatedChildWi = this.engine.updateWorkItem(s.workItemId, {
            status: 'done',
            completedAt
          })
          if (updatedChildWi) {
            this.onWorkEvent({
              type: 'workItem.updated',
              projectId: run.projectId,
              workItem: updatedChildWi
            })
          }
          if (this.planSyncService) {
            await this.planSyncService
              .writeWorkItemStatusToFile({
                projectId: run.projectId,
                planId: run.planId,
                workItemId: s.workItemId,
                status: 'done'
              })
              .catch(() => {})
          }
        }
      }
    }

    const isGuidedSkipped =
      run.flowKind === 'guided_plan' &&
      (run.guidedTestCases?.status === 'skipped' || run.verifyOutcome === 'unverified')

    // Per user decision: automatically mark linked WorkItem as 'done' with real Git stats & timestamps
    // (For guided_plan when user chose to skip independent testing, park in 'in_review' for manual sign-off)
    if (run.workItemId) {
      const updatedWi = this.engine.updateWorkItem(run.workItemId, {
        status: isGuidedSkipped ? 'in_review' : 'done',
        changedFilesJson: JSON.stringify(changedFiles),
        headCommit: finalCommit ?? run.baseCommit,
        ...(isGuidedSkipped ? {} : { completedAt }),
        metaJson: JSON.stringify({
          teamRunId: run.id,
          source: run.flowKind === 'guided_plan' ? 'guided_plan' : 'team_command',
          rolesUsed,
          durationMs: totalDurationMs,
          ...(run.flowKind === 'guided_plan' && run.planStorageMode
            ? { planStorageMode: run.planStorageMode }
            : {})
        })
      })
      if (updatedWi) {
        this.onWorkEvent({
          type: 'workItem.updated',
          projectId: run.projectId,
          workItem: updatedWi
        })
      }
    }

    if (run.flowKind === 'guided_plan') {
      await this.syncLinkedSpecPackageStage(run, isGuidedSkipped ? 'testing' : 'archived')
    }

    const changeLog: ProjectChangeLogRecord = {
      id: `chg_${randomUUID().slice(0, 10)}`,
      projectId: run.projectId,
      runId: run.id,
      workItemId: run.workItemId,
      planId: run.planId,
      sourceThreadId: run.sourceThreadId,
      kind: run.kind,
      title: run.title,
      summary: run.summary,
      rolesUsed,
      changedFiles,
      baseCommit: run.baseCommit,
      commitHash: finalCommit,
      durationMs: totalDurationMs,
      costProfile: run.costProfile,
      totalUsage: run.totalUsage,
      completedAt
    }
    this.store.addChangeLog(changeLog)
    this.onTeamEvent({ type: 'team.changelog_added', entry: changeLog })

    const verifyStep = run.steps.find((s) => s.stepKind === 'verify' && s.enabled)
    const verifyOutcome: TeamRunRecord['verifyOutcome'] =
      run.verifyOutcome ??
      (run.triadBundle && verifyStep ? (verifyStep.status === 'completed' ? 'verified' : 'unverified') : null)
    const verifyNote = isGuidedSkipped
      ? '（已跳过独立测试，已移交看板「待验收」）'
      : verifyOutcome === 'unverified'
        ? '（未经测试端验收）'
        : verifyOutcome === 'skipped_eco'
          ? '（按省流规则跳过 AI 验收）'
          : ''

    const completedRun = this.store.saveRun({
      ...run,
      status: 'completed',
      pendingApproval: null,
      approvalQueue: [],
      blockerQueue: [],
      verifyOutcome,
      finalCommit,
      changedFiles,
      completedAt,
      boardMessages: [
        ...run.boardMessages,
        this.makeBoardMessage(run, {
          fromRole: '协同编排器',
          toRole: '项目管理',
          kind: 'delivery',
          content: isGuidedSkipped
            ? `实施与冒烟已完成并同步项目管理${verifyNote}（${kindLabel} → 待验收）：改动 ${changedFiles.length} 个文件（+${totalAdds} / -${totalDels}）。`
            : `协同执行已完成并自动归档至项目管理${verifyNote}（${kindLabel} → 已完成）：改动 ${changedFiles.length} 个文件（+${totalAdds} / -${totalDels}）。`,
          artifactFiles: changedFiles.slice(0, 10).map((f) => f.path)
        })
      ]
    })
    this.emitRun(completedRun)
  }

  // ---------------------------------------------------------------------------
  // Prompt Compilers & Role Matching
  // ---------------------------------------------------------------------------

  private buildCoordinatorPlanningPrompt(args: {
    project: ProjectRecord
    userPrompt: string
    roster: EffectiveTeamRole[]
    agentsGuide: string | null
    executionMode: TeamExecutionMode
    costProfile: TeamCostProfile
    projectSettings?: TeamProjectSettings
  }): string {
    const enabledRoster = args.roster.filter((r) => r.enabledForTeam)
    const rosterSection =
      enabledRoster.length > 0
        ? [
            `当前项目已配置的能力路由偏好（系统会按 capabilityTag 自动匹配对应 CLI/模型；你仍可按任务自由命名动态工种 workerHandle 与 roleName）：`,
            enabledRoster
              .map(
                (r) =>
                  `- roleKey="${r.roleKey}" | 名称="${r.name}" | 槽位="${r.teamSlot}" | CLI="${r.provider}" | 模型="${r.modelId ?? '默认'}" | 职责范围="${r.writeScope}"`
              )
              .join('\n')
          ].join('\n')
        : `当前项目未预设固定角色（零预设动态编队模式）：请完全围绕本次需求动态设计最精简的短句柄工种（如 auth-api、login-ui、verifier），无需受限于固定岗位。`

    const profileDirective = `协同流程（固定）：一体实施端按你的施工 Brief 完成前后端全部改动并自行冒烟 → 测试端按验收标准验收 → 发现问题由你研判后派回实施端修复。你的任务只是把需求整理成一份可直接施工的 Brief，**不要拆分工种**。`

    const finalGateCommands = args.projectSettings?.finalGateCommands ?? []
    const gateTieringRule =
      finalGateCommands.length > 0
        ? `6. 门禁分层：实施步的 verifyCommands 只能是模块级、2 分钟内能跑完的局部检查；下列仓库级全量门禁只允许放在最后一个验收步（testing/review）中统一执行一次，严禁写入实施步的 verifyCommands：\n${finalGateCommands.map((c) => `   - \`${c}\``).join('\n')}`
        : `6. 门禁分层：实施步的 verifyCommands 只能是模块级、2 分钟内能跑完的局部检查；全仓级慢门禁（如全仓 lint/全量 build/全量测试）只允许放在最后一个验收步中执行一次。`

    const sections: string[] = [
      `[WORKBENCH /team COORDINATOR — READ-ONLY BLUEPRINT PLANNING MODE]`,
      `工程名称：${args.project.name}（${args.project.rootPath}）`,
      `执行模式：${args.executionMode === 'auto' ? '全自动模式 (Auto — 规划完成后将立即自动执行)' : '确认后启动模式 (Confirm — 规划完成后交由用户确认/调整 CLI 与模型再启动)'}`,
      profileDirective,
      `核心规则：`,
      `1. 你当前处于「只读规划阶段」，**严禁直接修改任何业务代码或执行写操作命令**。若需求已引用现成实施计划文件（如 \`.coding/plans/*-impl.md\`），直接在 description 中指向该计划即可，不要重复调研或改写计划内容。只做必要的少量只读定位，尽快给出 Brief。`,
      `2. **steps 固定为 2 个**：① 1 个一体实施步（workerHandle="impl"，teamSlot="implementer"，capabilityTag="fullstack"），前后端改动全部放在这一步；② 1 个测试验收步（workerHandle="tester"，teamSlot="tester"，capabilityTag="testing"，dependsOn=["step_1"]），在 acceptanceCriteria 中列出可逐条执行的验收用例（AC-01、AC-02…）。禁止再按前端/后端/模块拆分实施步。`,
      `3. sharedContextPack（≤ 1200 字）写清核心文件路径、关键函数/类型名与红线约束，让实施端无需重新调研；实施步写清 interfaceContract 与 1-2 条模块级 verifyCommands（由主进程 0 Token 先验）。`,
      `4. 实施步的 acceptanceCriteria 必须包含冒烟要求：涉及服务端时启动本地服务并验证关键接口（如 \`/v3/api-docs\` 或健康检查），涉及前端时至少完成类型检查/构建与主链路验证。`,
      `5. 若必须由人工在外部系统操作，可额外加一步 "manualAction": true 并写清 "manualInstruction"。`,
      gateTieringRule,
      rosterSection,
      args.agentsGuide ? `仓库规范摘要（AGENTS.md）：\n${args.agentsGuide}` : '',
      [
        `输出格式（严格遵守）：先用 2-3 句中文概述根因/方案思路，然后输出 ONE 个 \`\`\`workbench-team-plan JSON 代码块：`,
        '```workbench-team-plan',
        '{',
        '  "title": "简洁中文任务标题（12-24字）",',
        '  "summary": "2 句话概括本次改动目标、方案和影响范围",',
        '  "kind": "bug | feature | task",',
        '  "priority": "urgent | high | medium | low",',
        '  "complexity": "S | M | L",',
        '  "sharedContextPack": "≤1200字关键文件索引、核心类型签名与架构约束，供实施端与测试端直接复用",',
        '  "steps": [',
        '    {',
        '      "id": "step_1",',
        '      "workerHandle": "impl",',
        '      "roleName": "一体实施",',
        '      "capabilityTag": "fullstack",',
        '      "teamSlot": "implementer",',
        '      "title": "步骤简短标题",',
        '      "description": "自包含施工 Brief：按顺序改什么（前后端全部）、不碰什么",',
        '      "dependsOn": [],',
        '      "targetFiles": ["相对路径/文件或目录"],',
        '      "interfaceContract": "入参/出参/事件类型签名契约",',
        '      "verifyCommands": ["pnpm run typecheck"],',
        '      "acceptanceCriteria": "完成标准 + 冒烟要求",',
        '      "manualAction": false',
        '    },',
        '    {',
        '      "id": "step_2",',
        '      "workerHandle": "tester",',
        '      "roleName": "测试验收",',
        '      "capabilityTag": "testing",',
        '      "teamSlot": "tester",',
        '      "title": "按用例验收",',
        '      "description": "验收范围与环境说明",',
        '      "dependsOn": ["step_1"],',
        '      "targetFiles": [],',
        '      "acceptanceCriteria": "AC-01 ...；AC-02 ...",',
        '      "manualAction": false',
        '    }',
        '  ]',
        '}',
        '```'
      ].join('\n'),
      `用户需求 / Bug 描述：\n${args.userPrompt}`
    ].filter(Boolean)

    return sections.join('\n\n')
  }

  private buildWorkerStepPrompt(
    run: TeamRunRecord,
    step: TeamPlanStep,
    projectName: string,
    agentsGuide: string | null
  ): string {
    const actorLabel = this.formatStepActor(step)
    const peerRoster = run.steps
      .filter((s) => s.enabled && s.id !== step.id)
      .map(
        (s) =>
          `- @${s.workerHandle ?? s.roleKey}（${s.roleName} · ${s.status}）${s.targetFiles.length > 0 ? `[${s.targetFiles.join(', ')}]` : ''}`
      )

    const isVerifier = step.teamSlot === 'reviewer' || step.teamSlot === 'tester'
    const isReadOnlyPlanStep = step.executionMode === 'plan' || step.stepKind === 'preflight'
    const legacyMultiStep = this.isLegacyMultiStepRun(run)
    const implementerHandle = legacyMultiStep
      ? '<作者handle>'
      : (run.steps.find((s) => s.enabled && s.teamSlot === 'implementer' && !s.manualAction)
          ?.workerHandle ?? '<实施端handle>')
    const triageNote = legacyMultiStep ? '' : '（主控会先研判根因再派实施端修复）'
    const finalGateCommands = this.store.getProjectSettings(run.projectId).finalGateCommands
    const upstreamPassedGates = isVerifier
      ? run.steps
          .flatMap((s) => s.gateResults ?? [])
          .filter((g) => g.passed)
          .map((g) => `✓ ${g.command}`)
      : []

    const verifierFinalGateLines =
      finalGateCommands.length > 0
        ? [
            `- 本项目需在本验收步统一执行一次的仓库级全量门禁：\n${finalGateCommands.map((c) => `  - \`${c}\``).join('\n')}`
          ]
        : []

    const implementerGateLines = [
      ...(finalGateCommands.length > 0
        ? [
            `- 仓库级全量门禁（${finalGateCommands.join('；')}）统一由最终验收步执行一次；你在本实施步中**禁止运行**这些全量门禁（此协同规则优先于仓库 AGENTS.md 中的收尾门禁要求）。`
          ]
        : [
            `- 仓库级全量慢门禁统一留待最终验收步执行一次；本实施步聚焦当前模块局部编译与自测，避免重复运行全仓慢门禁。`
          ]),
      ...(run.enableDeterministicGate !== false && (step.verifyCommands?.length ?? 0) > 0
        ? [`- 你的局部 verifyCommands 将在输出 \`[done]\` 后由编排器自动执行，无需自己重复运行仓库级门禁。`]
        : [])
    ]

    const protocolLines =
      step.stepKind === 'preflight'
        ? [
            `跨 CLI 协同板联动协议（只读 Plan 预检）：`,
            `- 严禁修改任何业务代码或三件套文档；仅检查文件路径、别名、依赖与现有代码冲突。`,
            `- 若发现阻断请输出：\`@lead [blocked:tier_a|tier_b|tier_c] <阻断详情>\`（A=漏列路径/命名对齐，B=需改共享底座包，C=契约矛盾或架构决策）；`,
            `- 若无阻断请输出：\`[done] 预检通过摘要\`。`
          ]
        : isVerifier && this.verifierRunsCommands(run, step)
          ? [
              `[WORKBENCH TRIAD · 测试端协议 · 可执行]`,
              `- 你可以启动本地服务、调用接口、运行测试与检查脚本，按 accept=${run.triadBundle?.acceptPath ?? '-'} 逐条执行验收用例。`,
              ...verifierFinalGateLines,
              `- 严禁修改业务代码、契约与设计文档、冻结的用例期望；唯一允许写入的文件是 ${run.triadBundle?.acceptPath || step.targetFiles.join(', ') || '-accept.md'}（按项目约定追加轮次记录与缺陷）。`,
              `- 每条用例输出一行：\`[ac:AC-xx:passed|failed|limited] <证据>\`。`,
              `- 实现不符合用例：末尾单独一行 \`@${implementerHandle} [reject] <失败用例编号与缺陷证据>\`${triageNote}。`,
              `- 用例或契约本身疑似有误：末尾单独一行 \`@lead [blocked:tier_c] <详情>\`。`,
              `- 需要用户提供登录口令、测试凭据或外部环境才能继续：末尾单独一行 \`[need_input] <所需信息>\`。`,
              `- 全部通过：末尾单独一行 \`[done] <验收结论>\`。`
            ]
          : step.owner === 'lead'
          ? [
              `主控端协议（主控静态任务）：`,
              `- 你是主控端，允许修改共享层 / 契约层文件（以「文件边界」为准），改完必须同步更新三件套文档（契约、-impl.md 勾选）。`,
              `- 若遇到需要用户拍板的决策，请输出：\`@lead [blocked:tier_c] <待决策项>\`，不要自行猜测。`,
              `- 若需用户提供口令、凭据或外部信息才能继续，请输出：\`[need_input] <所需信息>\`。`,
              ...(this.buildLeadPostEditSection(run) ? [`- ${this.buildLeadPostEditSection(run)}`] : []),
              `- 完成后在末尾单独一行输出：\`[done] <改动摘要与自测结果>\`。`
            ]
          : isVerifier
          ? [
              `跨 CLI 协同板联动协议（只读验收 · 省 Token）：`,
              `- ${isReadOnlyPlanStep ? '当前为只读 Plan 模式，严禁修改任何业务代码；' : ''}上游本地门禁已通过的命令无需重复跑，请聚焦检查改动 Diff、边界逻辑与 AC 清单；引用上游请用 #序号。`,
              ...verifierFinalGateLines,
              `- 若某条 AC 有明确结论，请按行输出：\`[ac:AC-01:passed] <核验摘要>\`（状态支持 passed / failed / limited）；`,
              `- 若需要用户提供登录口令、测试账号、外部环境或人工输入才能继续，请在末尾单独一行输出：\`[need_input] <所需信息>\`；`,
              `- 若遇到契约矛盾或范围外阻断，请在末尾单独一行输出：\`@lead [blocked:tier_c] <详情>\`；`,
              `- 若发现实质缺陷，请在末尾单独一行输出：\`@${implementerHandle} [reject] <失败用例编号与缺陷细节>\`${triageNote}；`,
              `- 若全部验证通过，请在末尾单独一行输出：\`[done] <简洁中文验收结论>\`。`
            ]
          : legacyMultiStep
          ? [
              `跨 CLI 协同板联动协议（省 Token 原则）：`,
              `- 总控已完成只读调研并给出「共享蓝图」与「接口契约」，请直接打开 targetFiles 精准修改，禁止无意义的全仓扫描。`,
              ...implementerGateLines,
              `- 若遇到契约矛盾、路径缺失或需修改范围外共享文件而无法继续，请输出：\`@lead [blocked:tier_a|tier_b|tier_c] <阻断详情>\`（切勿自行猜测或越界强改）；`,
              `- 若需用户提供口令、凭据、外部配置或人工输入才能继续，请输出：\`[need_input] <所需信息>\`；`,
              `- 若确需向同组成员确认未定义契约，可在末尾单独一行输出：\`@<对方handle> [ask] <具体问题>\`；`,
              `- 如需同步契约变更，可输出：\`@<对方handle> [handoff] <关键契约>\`；`,
              `- 完成后在末尾单独一行输出：\`[done] <改动摘要与自测结果>\`。`,
              ...(run.triadBundle
                ? [
                    `- 需要停下等待主控时，最后一行必须是 \`@lead [blocked:tier_x] <原因>\`，不能只写回执后结束。`
                  ]
                : [])
            ]
          : [
              `跨 CLI 协同板联动协议：`,
              `- 你是一体实施端：前后端改动全部由你连续完成，无需等待其他实施端；按 Brief / 实施计划直接打开相关文件修改，避免无意义的全仓扫描。`,
              ...implementerGateLines,
              `- 全部实施完成后必须自行冒烟：按「冒烟 AC」/验收标准启动相关服务、调用关键接口或走通页面主链路；冒烟失败先自行修复，冒烟通过后再输出 \`[done]\`，并在摘要中写明冒烟命令与结果。冒烟通过后会自动交给测试端按用例验收。`,
              `- 若遇到契约矛盾、路径缺失或需修改范围外共享文件而无法继续，请输出：\`@lead [blocked:tier_a|tier_b|tier_c] <阻断详情>\`（切勿自行猜测或越界强改）；`,
              `- 若需用户提供口令、凭据、外部配置或人工输入才能继续，请输出：\`[need_input] <所需信息>\`；`,
              `- 完成后在末尾单独一行输出：\`[done] <改动摘要与冒烟结果>\`。`,
              ...(run.triadBundle
                ? [
                    `- 需要停下等待主控时，最后一行必须是 \`@lead [blocked:tier_x] <原因>\`，不能只写回执后结束。`
                  ]
                : [])
            ]

    if (run.flowKind === 'guided_plan') {
      return this.buildGuidedWorkerStepPrompt(run, step, projectName, agentsGuide, protocolLines)
    }

    if (run.triadBundle) {
      return this.buildTriadWorkerStepPrompt(run, step, projectName, agentsGuide, protocolLines, {
        actorLabel,
        upstreamPassedGates
      })
    }

    const lines = [
      `[WORKBENCH /team WORKER] 工程="${projectName}" | 你的身份=${actorLabel} (${step.teamSlot}${step.capabilityTag ? ` / ${step.capabilityTag}` : ''})`,
      `整体目标：${run.title} — ${run.summary}`,
      run.sharedContextPack ? `共享蓝图上下文（已由总控调研压缩，直接复用）：\n${run.sharedContextPack}` : '',
      `你当前负责的步骤 (#${step.order} · 第 ${step.roundCount ?? 1} 轮)：${step.title}`,
      `具体执行指令：\n${step.description}`,
      step.interfaceContract ? `接口契约（严格对齐）：\n${step.interfaceContract}` : '',
      step.targetFiles.length > 0
        ? `你的独占文件边界（严禁越界修改无关文件）：${step.targetFiles.join(', ')}`
        : '',
      step.outOfScope ? `明确边界 / 禁区（严禁触碰）：${step.outOfScope}` : '',
      step.smokeAcs && step.smokeAcs.length > 0
        ? `关联冒烟 AC：${step.smokeAcs.join(', ')}`
        : '',
      step.acceptanceCriteria ? `验收标准：${step.acceptanceCriteria}` : '',
      upstreamPassedGates.length > 0
        ? `本地 0-Token 门禁已通过（无需重复执行）：${upstreamPassedGates.join(' · ')}`
        : '',
      peerRoster.length > 0 ? `同组协作成员：\n${peerRoster.join('\n')}` : '',
      this.buildBoardDigestSection(run, step),
      agentsGuide ? `工程规范摘要：\n${agentsGuide}` : '',
      protocolLines.join('\n')
    ].filter(Boolean)

    return lines.join('\n\n')
  }

  /**
   * D11 / T7: cache-friendly triad layout. Everything before `--- 以下为本次任务 ---` is byte-identical
   * for the same run & role (no step order, round, peer status), so CLI prompt caches can hit.
   */
  private buildTriadWorkerStepPrompt(
    run: TeamRunRecord,
    step: TeamPlanStep,
    projectName: string,
    agentsGuide: string | null,
    protocolLines: string[],
    extras: { actorLabel: string; upstreamPassedGates: string[] }
  ): string {
    const roleHeader =
      step.stepKind === 'preflight'
        ? '[WORKBENCH TRIAD · 预检协议]'
        : step.teamSlot === 'tester' || step.teamSlot === 'reviewer'
          ? '[WORKBENCH TRIAD · 测试端协议]'
          : step.owner === 'lead'
            ? '[WORKBENCH TRIAD · 主控端协议]'
            : '[WORKBENCH TRIAD · 实施端协议]'
    const fixedProtocol = protocolLines[0]?.startsWith('[WORKBENCH TRIAD')
      ? protocolLines
      : [roleHeader, ...protocolLines]
    const fixed = [
      fixedProtocol.join('\n'),
      this.buildTriadPathsSection(run),
      run.sharedContextPack ? `[共享蓝图]\n${run.sharedContextPack}` : ''
    ].filter(Boolean)

    // T7.3: direct dependency summaries (≤5 lines)
    const stepById = new Map(run.steps.map((s) => [s.id, s]))
    const priorLines = step.dependsOn
      .map((id) => stepById.get(id))
      .filter((s): s is TeamPlanStep => Boolean(s && (s.status === 'completed' || s.status === 'skipped')))
      .map((s) => {
        const summary = (s.summary || '').replace(/\s+/g, ' ').slice(0, 100)
        const files = s.targetFiles.slice(0, 4).join(', ')
        return `- ${s.title}：${summary || s.status}${files ? `（文件：${files}）` : ''}`
      })
      .slice(0, 5)
    // T7.2: only peers related by dependency or adjacent file scopes
    const related = run.steps.filter(
      (s) =>
        s.enabled &&
        s.id !== step.id &&
        s.stepKind === 'implement' &&
        (s.dependsOn.includes(step.id) ||
          step.dependsOn.includes(s.id) ||
          (s.targetFiles.length > 0 &&
            step.targetFiles.length > 0 &&
            s.targetFiles.some((f) =>
              step.targetFiles.some((g) => f.split('/').slice(0, -1).join('/') === g.split('/').slice(0, -1).join('/'))
            )))
    )
    const taskCode = step.title.match(/^((?:T|WP|F|B|TASK)[-_]?\d+(?:\.\d+)?)\b/i)?.[1]

    const variable = [
      `[本次任务] 工程="${projectName}" | 你的身份=${extras.actorLabel}`,
      agentsGuide ? `[工程规范切片]\n${agentsGuide}` : '',
      `[任务] ${step.title}（第 ${step.roundCount ?? 1} 轮）${taskCode && run.triadBundle?.implPath ? ` —— 只读 ${run.triadBundle.implPath} 中 ${taskCode} 段，不要通读整份计划` : ''}`,
      `具体执行指令：\n${step.description}`,
      step.interfaceContract ? `接口契约（严格对齐）：\n${step.interfaceContract}` : '',
      step.targetFiles.length > 0 ? `[文件边界] ${step.targetFiles.join(', ')}` : '',
      step.outOfScope ? `[禁区] ${step.outOfScope}` : '',
      step.smokeAcs && step.smokeAcs.length > 0 ? `[冒烟 AC] ${step.smokeAcs.join(', ')}` : '',
      step.acceptanceCriteria ? `[验收标准] ${step.acceptanceCriteria}` : '',
      extras.upstreamPassedGates.length > 0
        ? `[已通过的本地门禁（无需重复执行）] ${extras.upstreamPassedGates.join(' · ')}`
        : '',
      priorLines.length > 0 ? `[前序摘要]\n${priorLines.join('\n')}` : '',
      related.length > 0
        ? `[相关同伴] ${related.map((s) => `@${s.workerHandle ?? s.roleKey}（${s.status}）`).join(' ')}`
        : '',
      this.buildBoardDigestSection(run, step)
    ].filter(Boolean)

    return [...fixed, TRIAD_PROMPT_DIVIDER, ...variable].join('\n\n')
  }

  private buildBoardDigestSection(run: TeamRunRecord, focusStep?: TeamPlanStep): string {
    const focusDeps = new Set(focusStep?.dependsOn ?? [])
    const focusHandle = (focusStep?.workerHandle ?? focusStep?.roleKey ?? '').toLowerCase()
    const filtered = run.boardMessages.filter((m) => {
      if (m.seq <= 1) return false
      // Orchestrator bookkeeping (context reuse / role-thread decisions) is noise for workers
      if (m.kind === 'gate' && /^(?:(?:主控)?上下文：|角色会话（)/.test(m.content)) return false
      if (!focusStep) return true
      if (m.stepId && (focusDeps.has(m.stepId) || m.stepId === focusStep.id)) return true
      if (focusHandle && m.toRole.toLowerCase().includes(focusHandle)) return true
      if (
        m.kind === 'reject' ||
        m.kind === 'gate' ||
        m.kind === 'done' ||
        m.kind === 'brief' ||
        m.kind === 'blocked' ||
        m.kind === 'heal'
      ) {
        return true
      }
      return false
    })
    const relevant = filtered.slice(-8).map((m) => {
      const refText = m.refs && m.refs.length > 0 ? ` [refs ${m.refs.map((r) => `#${r}`).join(',')}]` : ''
      const compact = m.content.replace(/\n+/g, ' ').slice(0, 200)
      return `- [#${m.seq} ${m.kind}] ${m.fromRole} → ${m.toRole}${refText}: ${compact}`
    })
    if (relevant.length === 0) return ''
    return `共享协同板相关记录（引用请用 #序号）：\n${relevant.join('\n')}`
  }

  /**
   * Keeps the linked Kanban WorkItem in real-time lockstep with TeamRun lifecycle:
   * - planning -> `planning` lane
   * - awaiting_run -> `todo` lane (or `blocked` if budgetPaused)
   * - running (implementer) / awaiting_approval / awaiting_manual -> `in_progress` lane
   * - running (only verifier/reviewer active) -> `in_review` lane
   * - failed -> `blocked`
   * - completed -> `done` lane
   * Always re-fetches full WorkItem (including live `steps[]`) and emits `workItem.updated`.
   */
  private syncLinkedWorkItem(
    run: TeamRunRecord,
    extraPatch?: Partial<UpdateWorkItemPatch>
  ): void {
    if (!run.workItemId) return
    const existing = this.engine.getWorkItem(run.workItemId)
    if (!existing) return

    let nextStatus: WorkItemStatus = existing.status
    let blockedReason: string | undefined

    if (run.status === 'planning') {
      nextStatus = 'planning'
    } else if (run.status === 'awaiting_run') {
      nextStatus = run.budgetPaused ? 'blocked' : 'todo'
      if (run.budgetPaused) {
        blockedReason = run.error ?? '已达 Token 软预算上限'
      }
    } else if (run.status === 'completed') {
      nextStatus = 'done'
    } else if (run.status === 'failed') {
      nextStatus = 'blocked'
      blockedReason = run.error ?? '协同步骤执行失败'
    } else if (run.status === 'cancelled') {
      nextStatus = 'todo'
    } else if (
      run.status === 'running' ||
      run.status === 'awaiting_approval' ||
      run.status === 'awaiting_manual'
    ) {
      const activeSteps = run.steps.filter(
        (s) =>
          s.status === 'running' ||
          s.status === 'awaiting_approval' ||
          s.status === 'awaiting_manual'
      )
      const hasActiveImpl = activeSteps.some(
        (s) => s.teamSlot !== 'reviewer' && s.teamSlot !== 'tester'
      )
      const hasActiveVerifier = activeSteps.some(
        (s) => s.teamSlot === 'reviewer' || s.teamSlot === 'tester'
      )
      nextStatus = hasActiveVerifier && !hasActiveImpl ? 'in_review' : 'in_progress'
    }

    let existingMeta: Record<string, unknown> = {}
    try {
      const parsed = JSON.parse(existing.metaJson || '{}')
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        existingMeta = parsed as Record<string, unknown>
      }
    } catch {
      existingMeta = {}
    }

    const nextMeta: Record<string, unknown> = {
      ...existingMeta,
      teamRunId: run.id,
      source: run.flowKind === 'guided_plan' ? 'guided_dev' : 'team_command',
      costProfile: run.costProfile ?? 'balanced',
      executionMode: run.executionMode ?? 'confirm',
      totalTokens: run.totalUsage?.totalTokens ?? 0
    }
    if (blockedReason) {
      nextMeta.blockedReason = blockedReason
    } else {
      delete nextMeta.blockedReason
    }

    this.engine.updateWorkItem(run.workItemId, {
      status: nextStatus,
      title: run.title || existing.title,
      descriptionMd: run.summary || existing.descriptionMd,
      changedFilesJson:
        run.changedFiles.length > 0 ? JSON.stringify(run.changedFiles) : existing.changedFilesJson,
      metaJson: JSON.stringify(nextMeta),
      ...extraPatch
    })

    const fresh = this.engine.getWorkItem(run.workItemId)
    if (fresh) {
      this.onWorkEvent({
        type: 'workItem.updated',
        projectId: run.projectId,
        workItem: fresh
      })
    }
  }

  private formatStepActor(step: Pick<TeamPlanStep, 'workerHandle' | 'roleKey' | 'roleName'>): string {
    const handle = step.workerHandle || step.roleKey
    return handle ? `@${handle} (${step.roleName})` : step.roleName
  }

  private findStepByHandle(run: TeamRunRecord, handleOrKey: string): TeamPlanStep | null {
    const normalized = handleOrKey.replace(/^@+/, '').trim().toLowerCase()
    if (!normalized) return null
    // `@lead` is reserved for blocker triage in triad runs; never route it to a concrete step.
    if (run.triadBundle && normalized === 'lead') return null
    return (
      run.steps.find(
        (s) =>
          (s.workerHandle && s.workerHandle.toLowerCase() === normalized) ||
          (s.owner !== 'lead' && s.roleKey.toLowerCase() === normalized)
      ) ?? null
    )
  }

  private defaultRoleNameForCapability(capabilityTag: TeamCapabilityTag): string {
    switch (capabilityTag) {
      case 'frontend':
        return '前端界面研发'
      case 'backend':
        return '后端服务研发'
      case 'testing':
        return '独立测试验收'
      case 'review':
        return '代码架构审查'
      case 'docs':
        return '文档与规范编写'
      case 'research':
        return '技术调研分析'
      case 'planning':
        return '架构规划总控'
      default:
        return '全栈研发实施'
    }
  }

  private resolveEffectiveTeamRoster(projectId: string): EffectiveTeamRole[] {
    // V2 Zero-Preset: do NOT force-seed default roles; optional project roles serve purely as capability->CLI/model preferences
    const roles = this.engine.listProjectRoles(projectId)
    if (roles.length === 0) return []
    const defaultProvider = this.resolveProjectDefaultProvider(projectId)
    const pref = this.engine.getEffectiveProjectPreference(projectId)
    return resolveEffectiveRolesForProject({
      roles,
      roleConfigs: this.store.listRoleConfigs(projectId),
      defaultProvider,
      projectPref: pref
    }).map((r) => ({
      roleKey: r.roleKey,
      name: r.name,
      teamSlot: r.teamSlot,
      provider: r.provider ?? defaultProvider,
      modelId: r.modelId,
      effort: r.effort,
      writeScope: r.writeScope,
      approvalPolicy: r.approvalPolicy,
      responsibilitiesMd: r.responsibilitiesMd,
      enabledForTeam: r.enabledForTeam
    }))
  }

  private matchRoleForStep(
    roster: EffectiveTeamRole[],
    capabilityTag: TeamCapabilityTag,
    roleKey?: string,
    teamSlot?: TeamRoleSlot,
    targetFiles: readonly string[] = [],
    fallbackDefault?: {
      provider: ProviderId
      modelId: string | null
      effort: EffortLevel | null
    }
  ): EffectiveTeamRole {
    return selectRoleFromEffectiveRoster({
      roster,
      capabilityTag,
      roleKey,
      teamSlot,
      targetFiles,
      fallbackDefault: fallbackDefault ?? {
        provider: this.engine.getAppSettings().defaultProvider,
        modelId: null,
        effort: 'high'
      }
    })
  }

  /** Effective permission of the launching context: explicit → source thread → project/app default. */
  private resolveLaunchPermission(
    projectId: string,
    sourceThreadId: string | null | undefined,
    explicit: PermissionMode | undefined
  ): PermissionMode | null {
    if (explicit) return explicit
    if (sourceThreadId) {
      const threadPerm = this.engine.getThread(sourceThreadId)?.permissionMode
      if (threadPerm) return threadPerm
    }
    return this.engine.getEffectiveProjectPreference(projectId).permissionMode ?? null
  }

  /** Never inherits `read_only` for write-capable implementation steps. */
  private resolveImplementPermissionMode(
    projectId: string,
    preferredThreadId?: string | null
  ): PermissionMode {
    const threadPerm = preferredThreadId
      ? this.engine.getThread(preferredThreadId)?.permissionMode
      : undefined
    const projectPerm = this.engine.getEffectiveProjectPreference(projectId).permissionMode
    const candidate = threadPerm ?? projectPerm
    return candidate === 'full_access' ? 'full_access' : 'auto'
  }

  private resolveProjectDefaultProvider(projectId: string): ProviderId {
    return (
      this.engine.getEffectiveProjectPreference(projectId).provider ??
      this.engine.getAppSettings().defaultProvider
    )
  }

  private async getInstalledProviders(): Promise<ProviderId[]> {
    if (typeof this.engine.probeProviders !== 'function') return []
    try {
      const list = await this.engine.probeProviders(false)
      return list.filter((p) => p.installed).map((p) => p.id)
    } catch {
      return []
    }
  }

  private formatPlanMarkdown(title: string, summary: string, steps: TeamPlanStep[]): string {
    const lines = [`# ${title}`, '', summary, '', '## 协同实施步骤', '']
    for (const step of steps) {
      const roleTag = `${this.formatStepActor(step)} (${step.provider}${step.modelId ? `/${step.modelId}` : ''})`
      lines.push(`- [ ] **${step.order}. ${step.title}** — \`${roleTag}\``)
      if (step.description && step.description !== step.title) {
        lines.push(`  - ${step.description}`)
      }
      if (step.targetFiles.length > 0) {
        lines.push(`  - 涉及文件：\`${step.targetFiles.join('`, `')}\``)
      }
    }
    return lines.join('\n')
  }

  private makeBoardMessage(
    run: TeamRunRecord,
    input: {
      stepId?: string | null
      fromRole: string
      toRole: string
      provider?: ProviderId | null
      modelId?: string | null
      kind: TeamBoardMessage['kind']
      content: string
      refs?: number[]
      artifactFiles?: string[]
    }
  ): TeamBoardMessage {
    const nextSeq =
      run.boardMessages.length > 0
        ? Math.max(...run.boardMessages.map((m) => m.seq)) + 1
        : 1
    return {
      id: `tmsg_${randomUUID().slice(0, 8)}`,
      runId: run.id,
      seq: nextSeq,
      stepId: input.stepId ?? null,
      fromRole: input.fromRole,
      toRole: input.toRole,
      provider: input.provider ?? null,
      modelId: input.modelId ?? null,
      kind: input.kind,
      content: input.content,
      ...(input.refs && input.refs.length > 0 ? { refs: input.refs } : {}),
      artifactFiles: input.artifactFiles ?? [],
      createdAt: Date.now()
    }
  }

  private emitRun(run: TeamRunRecord): void {
    this.onTeamEvent({ type: 'team.run_updated', run })
    this.notifyAttention(run)
  }

  /** D17: fire `onAttention` once per newly appearing "needs human" item. */
  private notifyAttention(run: TeamRunRecord): void {
    if (!this.onAttention) return
    const items = computeAttentionItems(run, (rid) => this.isLeadBusy(rid))
    if (items.length === 0) return
    let seen = this.notifiedAttentionKeys.get(run.id)
    if (!seen) {
      seen = new Set<string>()
      this.notifiedAttentionKeys.set(run.id, seen)
    }
      for (const item of items) {
      if (seen.has(item.key)) continue
      seen.add(item.key)
      try {
        this.onAttention({ run, ...item })
      } catch {
        // Notification failures must never break orchestration
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Guided Dev / Plan Flow (/dev -> Agent Plan -> Verify Plan & Revise -> Parallel Impl + Test Cases -> Join -> Verify)
  // ---------------------------------------------------------------------------

  /**
   * Starts a `/dev` guided development run from an existing discussion thread (or fresh supplement):
   * extracts verified conversation context, invokes the configured planner role (`coordinator` or
   * `implementer`) strictly in read-only Agent Plan mode (`executionMode: 'plan'`), syncs to PM, and
   * pauses in `awaiting_run` for user verification before implementation begins.
   */
  async startGuidedDev(input: StartGuidedDevInput): Promise<TeamRunRecord> {
    const project = this.engine.getProject(input.projectId)
    if (!project) {
      throw new Error(`未找到目标工程（${input.projectId}）`)
    }

    const transcript = input.sourceThreadId
      ? this.engine.getThreadTranscript(input.sourceThreadId)
      : null
    const conversationDigest = transcript
      ? extractConversationRequirementsDigest(transcript.turns)
      : ''
    const supplement = input.supplement?.trim() ?? ''
    if (!conversationDigest && !supplement) {
      throw new Error('当前对话尚无需求讨论内容；请先在对话中讨论核对需求，或使用 /dev <需求描述> 发起')
    }

    const projectSettings = this.store.getProjectSettings(project.id)
    const plannerRole: GuidedPlannerRole =
      input.plannerRole ?? projectSettings.guidedPlannerRole ?? 'implementer'
    const planStorageMode: TeamPlanStorageMode = projectSettings.planStorageMode ?? 'repo_and_db'
    const executionMode: TeamExecutionMode =
      input.executionMode ?? projectSettings.defaultExecutionMode ?? 'confirm'
    const costProfile: TeamCostProfile = input.costProfile ?? projectSettings.costProfile ?? 'balanced'

    const roster = this.resolveEffectiveTeamRoster(project.id)
    const projectPref = this.engine.getEffectiveProjectPreference(project.id)
    const fallbackDefault = {
      provider:
        input.preferredProvider ??
        projectPref.provider ??
        this.resolveProjectDefaultProvider(project.id),
      modelId:
        input.preferredModelId !== undefined
          ? input.preferredModelId
          : (projectPref.modelId ?? null),
      effort: (input.preferredEffort !== undefined
        ? input.preferredEffort
        : (projectPref.effort ?? 'high')) as EffortLevel | null
    }

    const coordinator = selectRoleFromEffectiveRoster({
      roster,
      capabilityTag: 'planning',
      teamSlot: 'coordinator',
      fallbackDefault
    })
    const implementer = selectRoleFromEffectiveRoster({
      roster,
      capabilityTag: 'fullstack',
      teamSlot: 'implementer',
      fallbackDefault
    })
    const planner = plannerRole === 'implementer' ? implementer : coordinator
    const coordEffort = resolveEffortForCostProfile(
      costProfile,
      coordinator.effort,
      'coordinator',
      'M'
    )
    const plannerEffort = resolveEffortForCostProfile(
      costProfile,
      planner.effort,
      plannerRole === 'implementer' ? 'implementer' : 'coordinator',
      'M'
    )

    const combinedRequirements =
      conversationDigest && supplement
        ? `${conversationDigest}\n\n### /dev 补充说明\n${supplement}`
        : conversationDigest || supplement

    const firstUserTurn = transcript?.turns
      .filter((t) => t.role === 'user' && t.userText?.trim() && !/^\/dev\b/i.test(t.userText.trim()))
      .slice(-1)[0]?.userText
    const titleSeed =
      supplement || firstUserTurn?.trim() || transcript?.thread.title || '需求规划与多角色交付'
    const initialTitle = summarizePromptAsTitle(titleSeed)
    const initialKind = inferWorkItemKindFromPrompt(`${titleSeed}\n${combinedRequirements.slice(0, 400)}`)
    const initialPriority = inferPriorityFromPrompt(`${titleSeed}\n${combinedRequirements.slice(0, 400)}`)

    const now = this.now()
    const runId = `team_${randomUUID().slice(0, 10)}`
    const createdWi = this.engine.createWorkItem({
      projectId: project.id,
      kind: initialKind,
      title: initialTitle,
      descriptionMd: combinedRequirements.slice(0, 1200),
      status: 'planning',
      priority: initialPriority,
      metaJson: JSON.stringify({
        teamRunId: runId,
        source: 'guided_dev',
        plannerRole,
        planStorageMode,
        costProfile,
        executionMode
      })
    })
    this.onWorkEvent({
      type: 'workItem.updated',
      projectId: project.id,
      workItem: createdWi
    })

    if (input.sourceThreadId) {
      this.engine.createEntityLink({
        projectId: project.id,
        srcType: 'thread',
        srcId: input.sourceThreadId,
        dstType: 'work_item',
        dstId: createdWi.id,
        relation: 'planned_by_guided_dev'
      })
    }

    const plannerLabel =
      plannerRole === 'implementer'
        ? implementer.name || '研发实施'
        : coordinator.name || '主控规划'
    const plannerThread = this.engine.createThread({
      projectId: project.id,
      title: `/dev Plan (${plannerLabel}) · ${initialTitle}`,
      provider: planner.provider,
      modelId: planner.modelId,
      effort: plannerEffort,
      workItemId: createdWi.id,
      threadKind: 'task_exec'
    })

    const storageHint =
      planStorageMode === 'repo_and_db' ? '落盘 .coding/plans/ + 数据库' : '仅存项目管理数据库'
    const initialRun = this.store.saveRun({
      id: runId,
      projectId: project.id,
      sourceThreadId: input.sourceThreadId ?? null,
      coordinatorThreadId: plannerRole === 'coordinator' ? plannerThread.id : null,
      coordinatorProvider: coordinator.provider,
      coordinatorModelId: coordinator.modelId,
      coordinatorEffort: coordEffort,
      executionMode,
      costProfile,
      flowKind: 'guided_plan',
      specPackageId: null,
      planStorageMode,
      guidedPlannerRole: plannerRole,
      guidedPlannerThreadId: plannerThread.id,
      guidedPlanMarkdown: null,
      guidedPlanRevisionCount: 0,
      guidedTestCases: null,
      complexity: 'M',
      enableDeterministicGate: projectSettings.enableDeterministicGate ?? true,
      tokenBudgetSoftLimit: projectSettings.tokenBudgetSoftLimit ?? null,
      maxReviewRounds: projectSettings.maxReviewRounds,
      triadBundle: null,
      autopilotPolicy: {
        ...DEFAULT_TRIAD_AUTOPILOT_POLICY,
        confirmBeforeVerify: executionMode !== 'auto',
        strictDirectives: false,
        enforceFileScopeGuard: false,
        singleImplementer: true,
        maxReviewRounds: projectSettings.maxReviewRounds,
        tokenBudgetSoftLimit: projectSettings.tokenBudgetSoftLimit ?? null
      },
      userPrompt: combinedRequirements,
      title: initialTitle,
      summary: supplement || '基于主对话已核对需求生成实施计划',
      kind: initialKind,
      priority: initialPriority,
      status: 'planning',
      steps: [],
      boardMessages: [
        {
          id: `tmsg_${randomUUID().slice(0, 8)}`,
          runId,
          seq: 1,
          stepId: null,
          fromRole: '用户',
          toRole: plannerLabel,
          provider: planner.provider,
          modelId: planner.modelId,
          kind: 'plan',
          content: `[/dev 移交规划] 已提取主对话需求并派给「${plannerLabel}」（${planner.provider}${planner.modelId ? ` / ${planner.modelId}` : ''}）在原生 Plan 模式下制定实施计划（${storageHint}）。`,
          artifactFiles: [],
          createdAt: now
        }
      ],
      pendingApproval: null,
      planId: null,
      workItemId: createdWi.id,
      baseCommit: null,
      finalCommit: null,
      changedFiles: [],
      error: null,
      createdAt: now,
      startedAt: null,
      completedAt: null,
      updatedAt: now
    })
    this.emitRun(initialRun)

    const planPrompt = buildGuidedDevPlanPrompt({
      conversationDigest,
      supplement,
      plannerRole
    })
    this.activeThreads.set(plannerThread.id, {
      runId: initialRun.id,
      phase: 'guided_planning',
      unitKey: 'guided_planning',
      accumulatedText: ''
    })

    try {
      const turn = await this.engine.sendTurn({
        threadId: plannerThread.id,
        text: planPrompt,
        displayText: supplement ? `/dev ${supplement}` : '/dev 依据主对话需求生成实施计划',
        provider: planner.provider,
        modelId: planner.modelId,
        effort: plannerEffort,
        executionMode: 'plan',
        permissionMode: 'read_only',
        persistPreference: false
      })
      const track = this.activeThreads.get(plannerThread.id)
      if (track) track.turnId = turn.assistantTurnId
    } catch (err) {
      this.activeThreads.delete(plannerThread.id)
      const errMsg = err instanceof Error ? err.message : '启动 Plan 规划失败'
      const failedRun = this.store.saveRun({
        ...initialRun,
        status: 'failed',
        error: errMsg,
        boardMessages: [
          ...initialRun.boardMessages,
          this.makeBoardMessage(initialRun, {
            fromRole: plannerLabel,
            toRole: '用户',
            provider: planner.provider,
            modelId: planner.modelId,
            kind: 'error',
            content: `启动 Plan 规划失败：${errMsg}`
          })
        ]
      })
      this.syncLinkedWorkItem(failedRun)
      this.emitRun(failedRun)
      return failedRun
    }

    return this.store.getRun(initialRun.id) ?? initialRun
  }

  /**
   * Requests an incremental revision to the generated implementation plan inside the planner's
   * read-only Plan thread, refreshing PM & `.coding/plans/` in place when finished.
   */
  async reviseGuidedPlan(input: ReviseGuidedPlanInput): Promise<TeamRunRecord | null> {
    const run = this.store.getRun(input.runId)
    if (!run || run.flowKind !== 'guided_plan') return null
    if (run.status !== 'awaiting_run' && run.status !== 'failed') {
      throw new Error('仅能在「待核实计划」状态下提出修订意见')
    }
    const feedback = input.feedback.trim()
    if (!feedback) {
      throw new Error('请输入要修改或补充的计划意见')
    }
    const project = this.engine.getProject(run.projectId)
    if (!project) return null

    const plannerRole: GuidedPlannerRole = run.guidedPlannerRole ?? 'implementer'
    const costProfile: TeamCostProfile = run.costProfile ?? 'balanced'
    const roster = this.resolveEffectiveTeamRoster(project.id)
    const projectPref = this.engine.getEffectiveProjectPreference(project.id)
    const fallbackDefault = {
      provider: projectPref.provider ?? this.resolveProjectDefaultProvider(project.id),
      modelId: projectPref.modelId ?? null,
      effort: (projectPref.effort ?? 'high') as EffortLevel | null
    }
    const planner = selectRoleFromEffectiveRoster({
      roster,
      capabilityTag: plannerRole === 'implementer' ? 'fullstack' : 'planning',
      teamSlot: plannerRole,
      fallbackDefault
    })
    const plannerEffort = resolveEffortForCostProfile(
      costProfile,
      planner.effort,
      plannerRole === 'implementer' ? 'implementer' : 'coordinator',
      run.complexity ?? 'M'
    )
    const plannerLabel =
      plannerRole === 'implementer' ? planner.name || '研发实施' : planner.name || '主控规划'

    let threadId = run.guidedPlannerThreadId ?? null
    let switchedThread = false
    if (threadId) {
      const existingThread = this.engine.getThread(threadId)
      if (existingThread && existingThread.provider !== planner.provider) {
        threadId = null
        switchedThread = true
      }
    } else {
      switchedThread = true
    }

    if (!threadId) {
      threadId = this.engine.createThread({
        projectId: project.id,
        title: `/dev 修订计划 (${plannerLabel}) · ${run.title}`,
        provider: planner.provider,
        modelId: planner.modelId,
        effort: plannerEffort,
        workItemId: run.workItemId,
        threadKind: 'task_exec'
      }).id
    }

    const saved = this.store.saveRun({
      ...run,
      status: 'planning',
      error: null,
      guidedPlannerThreadId: threadId,
      ...(plannerRole === 'coordinator' ? { coordinatorThreadId: threadId } : {}),
      boardMessages: [
        ...run.boardMessages,
        this.makeBoardMessage(run, {
          fromRole: '用户',
          toRole: plannerLabel,
          provider: planner.provider,
          modelId: planner.modelId,
          kind: 'brief',
          content: `[计划修订意见] ${feedback}`
        })
      ]
    })
    this.syncLinkedWorkItem(saved)
    this.emitRun(saved)

    const revisionPrompt = buildGuidedPlanRevisionPrompt({
      feedback,
      ...(switchedThread ? { previousPlanMarkdown: run.guidedPlanMarkdown } : {})
    })
    this.activeThreads.set(threadId, {
      runId: saved.id,
      phase: 'guided_planning',
      unitKey: 'guided_planning',
      accumulatedText: ''
    })

    try {
      const turn = await this.engine.sendTurn({
        threadId,
        text: revisionPrompt,
        displayText: `修订计划：${feedback}`,
        provider: planner.provider,
        modelId: planner.modelId,
        effort: plannerEffort,
        executionMode: 'plan',
        permissionMode: 'read_only',
        persistPreference: false
      })
      const track = this.activeThreads.get(threadId)
      if (track) track.turnId = turn.assistantTurnId
    } catch (err) {
      this.activeThreads.delete(threadId)
      const errMsg = err instanceof Error ? err.message : '发起计划修订失败'
      const restored = this.store.saveRun({
        ...saved,
        status: saved.guidedPlanMarkdown ? 'awaiting_run' : 'failed',
        error: errMsg,
        boardMessages: [
          ...saved.boardMessages,
          this.makeBoardMessage(saved, {
            fromRole: plannerLabel,
            toRole: '用户',
            provider: planner.provider,
            modelId: planner.modelId,
            kind: 'error',
            content: `发起计划修订失败：${errMsg}`
          })
        ]
      })
      this.syncLinkedWorkItem(restored)
      this.emitRun(restored)
      return restored
    }

    return this.store.getRun(saved.id) ?? saved
  }

  private async finalizeGuidedPlanningTurn(
    runId: string,
    fullText: string,
    usage: TurnUsage | null
  ): Promise<void> {
    const run = this.store.getRun(runId)
    if (!run || run.status !== 'planning') return
    const project = this.engine.getProject(run.projectId)
    if (!project) return

    const planMarkdown = fullText.trim()
    if (!planMarkdown) {
      const failed = this.store.saveRun({
        ...run,
        status: run.guidedPlanMarkdown ? 'awaiting_run' : 'failed',
        error: '规划角色未返回有效实施计划正文'
      })
      this.syncLinkedWorkItem(failed)
      this.emitRun(failed)
      return
    }

    const planStorageMode: TeamPlanStorageMode = run.planStorageMode ?? 'repo_and_db'
    const costProfile: TeamCostProfile = run.costProfile ?? 'balanced'
    const plannerRole: GuidedPlannerRole = run.guidedPlannerRole ?? 'implementer'
    const meta = extractGuidedPlanMetadata(planMarkdown, run.userPrompt)
    const complexity: TeamTaskComplexity =
      meta.checklistItems.length >= 6 ? 'L' : meta.checklistItems.length >= 3 ? 'M' : 'S'

    const roster = this.resolveEffectiveTeamRoster(project.id)
    const projectPref = this.engine.getEffectiveProjectPreference(project.id)
    const fallbackDefault = {
      provider: projectPref.provider ?? this.resolveProjectDefaultProvider(project.id),
      modelId: projectPref.modelId ?? null,
      effort: (projectPref.effort ?? 'high') as EffortLevel | null
    }
    const implementer = selectRoleFromEffectiveRoster({
      roster,
      capabilityTag: 'fullstack',
      teamSlot: 'implementer',
      targetFiles: meta.targetFiles,
      fallbackDefault
    })
    const implEffort = resolveEffortForCostProfile(
      costProfile,
      implementer.effort,
      'implementer',
      complexity
    )

    let activeSlug =
      run.triadBundle?.implPath
        ?.replace(/^\.coding\/plans\//, '')
        .replace(/-impl\.md$/i, '') || meta.slug
    let triadBundle: TeamRunRecord['triadBundle'] = run.triadBundle ?? null
    let planSourcePath: string | null = triadBundle?.implPath ?? null
    let specMd = buildGuidedSpecMarkdown({
      title: meta.title,
      summary: meta.summary,
      requirementsMd: run.userPrompt,
      slug: activeSlug
    })
    let implMd = buildGuidedImplMarkdown({
      title: meta.title,
      summary: meta.summary,
      planMarkdown,
      checklistItems: meta.checklistItems,
      smokeChecks: meta.smokeChecks,
      slug: activeSlug
    })

    if (planStorageMode === 'repo_and_db') {
      if (!triadBundle?.specPath || !triadBundle?.implPath) {
        const allocated = await allocateGuidedPlanBundlePaths(project.rootPath, meta.slug)
        activeSlug = allocated.slug
        triadBundle = { specPath: allocated.specPath, implPath: allocated.implPath }
      }
      specMd = buildGuidedSpecMarkdown({
        title: meta.title,
        summary: meta.summary,
        requirementsMd: run.userPrompt,
        slug: activeSlug
      })
      implMd = buildGuidedImplMarkdown({
        title: meta.title,
        summary: meta.summary,
        planMarkdown,
        checklistItems: meta.checklistItems,
        smokeChecks: meta.smokeChecks,
        slug: activeSlug
      })
      await writeGuidedPlanFile(project.rootPath, triadBundle.specPath!, specMd)
      await writeGuidedPlanFile(project.rootPath, triadBundle.implPath!, implMd)
      planSourcePath = triadBundle.implPath!
    } else {
      triadBundle = null
      planSourcePath = null
    }

    const planRecord =
      run.planId && this.engine.updatePlan
        ? (this.engine.updatePlan(run.planId, {
            title: meta.title,
            goal: meta.summary,
            status: 'active',
            ...(planSourcePath ? { sourcePath: planSourcePath } : {})
          }) ??
          this.engine.getPlan?.(run.planId) ??
          null)
        : this.engine.createPlan({
            projectId: project.id,
            title: meta.title,
            goal: meta.summary,
            status: 'active',
            ...(planSourcePath ? { sourcePath: planSourcePath } : {})
          })
    if (planRecord) {
      this.onWorkEvent({ type: 'plan.updated', projectId: project.id, plan: planRecord })
    }

    let specPackage: SpecPackageRecord | null = null
    const existingSpec = run.specPackageId
      ? (this.engine.getSpecPackage?.(run.specPackageId) ?? null)
      : null
    if (existingSpec) {
      specPackage =
        this.engine.updateSpecPackage?.(existingSpec.id, {
          planId: planRecord?.id ?? existingSpec.planId,
          title: meta.title,
          summary: meta.summary,
          stage: 'plan',
          specMd,
          planMd: implMd
        }) ?? existingSpec
    } else if (this.engine.createSpecPackage) {
      specPackage = this.engine.createSpecPackage({
        projectId: project.id,
        planId: planRecord?.id ?? null,
        code: planRecord?.code,
        title: meta.title,
        summary: meta.summary,
        stage: 'plan',
        specMd,
        planMd: implMd,
        testMd: '',
        activeThreadId: run.sourceThreadId ?? null
      })
    }
    if (specPackage) {
      this.onPmEvent?.({ type: 'spec.updated', projectId: project.id, specPackage })
    }

    const projectSettings = this.store.getProjectSettings(project.id)
    let workItemId = run.workItemId
    const existingWi = workItemId ? this.engine.getWorkItem(workItemId) : null
    const workItemCode = existingWi?.code ?? planRecord?.code ?? 'DEV'
    if (existingWi) {
      this.engine.updateWorkItem(existingWi.id, {
        planId: planRecord?.id ?? existingWi.planId,
        ...(specPackage ? { specPackageId: specPackage.id } : {}),
        title: meta.title,
        kind: meta.kind,
        priority: meta.priority,
        descriptionMd: meta.summary,
        acceptanceMd: meta.smokeChecks.join('\n'),
        status: 'todo'
      })
    } else {
      const created = this.engine.createWorkItem({
        projectId: project.id,
        planId: planRecord?.id ?? null,
        ...(specPackage ? { specPackageId: specPackage.id } : {}),
        kind: meta.kind,
        title: meta.title,
        descriptionMd: meta.summary,
        acceptanceMd: meta.smokeChecks.join('\n'),
        status: 'todo',
        priority: meta.priority,
        metaJson: JSON.stringify({
          teamRunId: run.id,
          source: 'guided_dev',
          plannerRole,
          planStorageMode
        })
      })
      workItemId = created.id
    }

    const prevImplStep = run.steps.find((s) => s.id === 'step_impl')
    const prevVerifyStep = run.steps.find((s) => s.id === 'step_verify')
    const implWiStepId =
      prevImplStep?.workItemStepId ??
      (workItemId
        ? this.engine.createWorkItemStep({
            workItemId,
            title: `[${implementer.name || '研发实施'}] 按实施计划开发并完成冒烟测试`,
            sortOrder: 1
          }).id
        : null)

    let inheritedImplThreadId: string | null = prevImplStep?.threadId ?? null
    if (!inheritedImplThreadId && plannerRole === 'implementer' && run.guidedPlannerThreadId) {
      const plannerThread = this.engine.getThread(run.guidedPlannerThreadId)
      if (!plannerThread || plannerThread.provider === implementer.provider) {
        inheritedImplThreadId = run.guidedPlannerThreadId
      }
    }

    const filteredVerifyCommands = meta.verifyCommands.filter((c) =>
      isSafeVerifyCommand(c, projectSettings.verifyCommandAllowPrefixes)
    )
    const implStep: TeamPlanStep = {
      id: 'step_impl',
      order: 1,
      title: `实施与冒烟：${meta.title}`,
      description: [
        triadBundle?.implPath
          ? `实施计划文件：\`${triadBundle.implPath}\`（优先按该文件推进，已同步看板 [${workItemCode}]）`
          : `已核实实施计划（已同步到看板 [${workItemCode}]）：`,
        planMarkdown,
        meta.smokeChecks.length > 0
          ? `冒烟验证清单：\n${meta.smokeChecks.map((c) => `- ${c}`).join('\n')}`
          : '请在完成代码开发后执行核心冒烟测试与本地检查，确保主流程可编译可运行。'
      ].join('\n\n'),
      roleKey: implementer.roleKey,
      roleName: implementer.name || '研发实施',
      workerHandle: 'impl',
      capabilityTag: 'fullstack',
      teamSlot: 'implementer',
      provider: implementer.provider,
      modelId: implementer.modelId,
      effort: implEffort,
      dependsOn: [],
      targetFiles: meta.targetFiles,
      verifyCommands: filteredVerifyCommands,
      acceptanceCriteria:
        meta.smokeChecks.length > 0
          ? meta.smokeChecks.join('；')
          : '完成实施计划步骤并自测冒烟通过',
      ...(meta.smokeAcs.length > 0 ? { smokeAcs: meta.smokeAcs } : {}),
      stepKind: 'implement',
      executionMode: 'default',
      enabled: true,
      status: 'pending',
      threadId: inheritedImplThreadId,
      workItemId: null,
      workItemStepId: implWiStepId,
      summary: '',
      error: null,
      startedAt: null,
      completedAt: null,
      durationMs: null,
      changedFiles: []
    }

    const sharedContextPack = [
      run.userPrompt?.trim() ? `[需求整理]\n${run.userPrompt.trim().slice(0, 2000)}` : '',
      meta.smokeChecks.length > 0
        ? `[冒烟测试清单]\n${meta.smokeChecks.map((c) => `- ${c}`).join('\n')}`
        : ''
    ]
      .filter(Boolean)
      .join('\n\n')

    const nextRevisionCount = (run.guidedPlanRevisionCount ?? 0) + 1
    const plannerUsage = mergeTokenUsage(run.coordinatorUsage, usage)
    const totalUsage = addTokenUsages([plannerUsage, ...run.steps.map((s) => s.usage)])
    const storageDesc =
      planStorageMode === 'repo_and_db' && triadBundle
        ? `已同步至 ${triadBundle.specPath}、${triadBundle.implPath} 与项目管理`
        : '已同步至项目管理数据库（按项目设置仅存数据库）'
    const reuseNote =
      plannerRole === 'implementer' && inheritedImplThreadId
        ? '；批准后将直接复用此实施会话接着编码'
        : ''

    const saved = this.store.saveRun({
      ...this.withThreadContextStat(run, run.guidedPlannerThreadId, usage),
      title: meta.title,
      summary: meta.summary,
      kind: meta.kind,
      priority: meta.priority,
      complexity,
      planId: planRecord?.id ?? run.planId,
      workItemId,
      specPackageId: specPackage?.id ?? run.specPackageId,
      triadBundle,
      sharedContextPack,
      guidedPlanMarkdown: planMarkdown,
      guidedPlanRevisionCount: nextRevisionCount,
      coordinatorUsage: plannerUsage,
      totalUsage,
      status: 'awaiting_run',
      error: null,
      steps: prevVerifyStep ? [implStep, prevVerifyStep] : [implStep],
      boardMessages: [
        ...run.boardMessages,
        this.makeBoardMessage(run, {
          fromRole: plannerRole === 'implementer' ? implementer.name || '研发实施' : '主控规划',
          toRole: '用户',
          kind: 'plan',
          content: `[实施计划${nextRevisionCount > 1 ? ` · 第 ${nextRevisionCount} 版` : '已就绪'}] ${meta.title}（${storageDesc}${reuseNote}）。请核实计划：可直接「核实通过 · 启动实施」，或在下方输入意见继续修订。`,
          artifactFiles: [triadBundle?.specPath, triadBundle?.implPath].filter((p): p is string =>
            Boolean(p)
          )
        })
      ]
    })

    this.syncLinkedWorkItem(saved, planRecord?.id ? { planId: planRecord.id } : undefined)
    this.emitRun(saved)
  }

  private buildGuidedPlannerThreadReusePrompt(
    run: TeamRunRecord,
    step: TeamPlanStep,
    agentsGuide: string | null
  ): string {
    const smokeHint = step.acceptanceCriteria ? `冒烟验证要求：${step.acceptanceCriteria}` : ''
    const fileHint =
      run.triadBundle?.implPath
        ? `计划文件已归档至 \`${run.triadBundle.implPath}\` 并同步看板；请严格按上方已确认的计划直接动手实施（无需重读无关文件）。`
        : '实施计划已同步项目管理看板；请严格按上方已确认的计划直接动手实施（无需重读无关文件）。'
    return [
      `[WORKBENCH /dev · 核实通过，立即开始实施]`,
      '用户已核实通过上方实施计划，现已解除只读限制，请直接在当前会话延续上下文开始改代码。',
      fileHint,
      smokeHint,
      `实施与冒烟规范：
- 改完代码后执行必要的本地编译/单测与针对性冒烟验证，确认可编译可运行（无需强行启动全套无关服务）。
- 完成后请在末尾单独一行输出：\`[done] <改动摘要、相对原计划的变更点与冒烟测试结果>\`。`,
      agentsGuide ? `工程规范摘要：\n${agentsGuide}` : ''
    ]
      .filter(Boolean)
      .join('\n\n')
  }

  /**
   * Commits a verified Plan-mode implementation plan to Project Management (`SpecPackage` + `PlanRecord`
   * + `WorkItem`, optionally writing `.coding/plans/{slug}.md` & `-impl.md` per project `planStorageMode`),
   * launches the implementer immediately, and exposes a non-blocking coordinator prompt asking whether
   * to author test cases in parallel.
   */
  async startGuidedPlanRun(input: StartGuidedPlanRunInput): Promise<TeamRunRecord> {
    const project = this.engine.getProject(input.projectId)
    if (!project) {
      throw new Error(`未找到目标工程（${input.projectId}）`)
    }
    const planMarkdown = input.planMarkdown.trim()
    if (!planMarkdown) {
      throw new Error('实施计划内容不能为空')
    }

    const projectSettings = this.store.getProjectSettings(project.id)
    const planStorageMode: TeamPlanStorageMode = projectSettings.planStorageMode ?? 'repo_and_db'
    const executionMode: TeamExecutionMode =
      input.executionMode ?? projectSettings.defaultExecutionMode ?? 'confirm'
    const costProfile: TeamCostProfile = input.costProfile ?? projectSettings.costProfile ?? 'balanced'
    const meta = extractGuidedPlanMetadata(planMarkdown, input.requirementsMd, input.title)
    const complexity: TeamTaskComplexity =
      meta.checklistItems.length >= 6 ? 'L' : meta.checklistItems.length >= 3 ? 'M' : 'S'

    const roster = this.resolveEffectiveTeamRoster(project.id)
    const projectPref = this.engine.getEffectiveProjectPreference(project.id)
    const fallbackDefault = {
      provider:
        input.preferredProvider ??
        projectPref.provider ??
        this.resolveProjectDefaultProvider(project.id),
      modelId:
        input.preferredModelId !== undefined
          ? input.preferredModelId
          : (projectPref.modelId ?? null),
      effort: (input.preferredEffort !== undefined
        ? input.preferredEffort
        : (projectPref.effort ?? 'high')) as EffortLevel | null
    }

    const coordinator = selectRoleFromEffectiveRoster({
      roster,
      capabilityTag: 'planning',
      teamSlot: 'coordinator',
      fallbackDefault
    })
    const implementer = selectRoleFromEffectiveRoster({
      roster,
      capabilityTag: 'fullstack',
      teamSlot: 'implementer',
      targetFiles: meta.targetFiles,
      fallbackDefault
    })

    const coordEffort = resolveEffortForCostProfile(
      costProfile,
      coordinator.effort,
      'coordinator',
      complexity
    )
    const implEffort = resolveEffortForCostProfile(
      costProfile,
      implementer.effort,
      'implementer',
      complexity
    )

    let activeSlug = meta.slug
    let triadBundle: TeamRunRecord['triadBundle'] = null
    let planSourcePath: string | null = null
    let specMd = buildGuidedSpecMarkdown({
      title: meta.title,
      summary: meta.summary,
      requirementsMd: input.requirementsMd,
      slug: activeSlug
    })
    let implMd = buildGuidedImplMarkdown({
      title: meta.title,
      summary: meta.summary,
      planMarkdown,
      checklistItems: meta.checklistItems,
      smokeChecks: meta.smokeChecks,
      slug: activeSlug
    })

    if (planStorageMode === 'repo_and_db') {
      const paths = await allocateGuidedPlanBundlePaths(project.rootPath, meta.slug)
      activeSlug = paths.slug
      specMd = buildGuidedSpecMarkdown({
        title: meta.title,
        summary: meta.summary,
        requirementsMd: input.requirementsMd,
        slug: activeSlug
      })
      implMd = buildGuidedImplMarkdown({
        title: meta.title,
        summary: meta.summary,
        planMarkdown,
        checklistItems: meta.checklistItems,
        smokeChecks: meta.smokeChecks,
        slug: activeSlug
      })
      await writeGuidedPlanFile(project.rootPath, paths.specPath, specMd)
      await writeGuidedPlanFile(project.rootPath, paths.implPath, implMd)
      triadBundle = {
        specPath: paths.specPath,
        implPath: paths.implPath
      }
      planSourcePath = paths.implPath
    }

    const runId = `team_${randomUUID().slice(0, 10)}`
    const now = Date.now()
    const baseCommit = await this.gitService.getHeadCommit(project.rootPath).catch(() => null)

    const planRecord = this.engine.createPlan({
      projectId: project.id,
      title: meta.title,
      goal: meta.summary,
      status: 'active',
      ...(planSourcePath ? { sourcePath: planSourcePath } : {})
    })
    this.onWorkEvent({
      type: 'plan.updated',
      projectId: project.id,
      plan: planRecord
    })

    let specPackage: SpecPackageRecord | null = null
    const existingSpec = input.specPackageId
      ? (this.engine.getSpecPackage?.(input.specPackageId) ?? null)
      : null
    if (existingSpec) {
      specPackage =
        this.engine.updateSpecPackage?.(existingSpec.id, {
          planId: planRecord.id,
          title: meta.title,
          summary: meta.summary,
          stage: 'implementing',
          specMd,
          planMd: implMd,
          ...(input.sourceThreadId ? { activeThreadId: input.sourceThreadId } : {})
        }) ?? existingSpec
    } else if (this.engine.createSpecPackage) {
      specPackage = this.engine.createSpecPackage({
        projectId: project.id,
        planId: planRecord.id,
        code: planRecord.code,
        title: meta.title,
        summary: meta.summary,
        stage: 'implementing',
        specMd,
        planMd: implMd,
        testMd: '',
        activeThreadId: input.sourceThreadId ?? null
      })
    }
    if (specPackage) {
      this.onPmEvent?.({ type: 'spec.updated', projectId: project.id, specPackage })
    }

    const workItem = this.engine.createWorkItem({
      projectId: project.id,
      planId: planRecord.id,
      ...(specPackage ? { specPackageId: specPackage.id } : {}),
      kind: meta.kind,
      title: meta.title,
      descriptionMd: meta.summary,
      acceptanceMd: meta.smokeChecks.join('\n'),
      status: 'in_progress',
      priority: meta.priority,
      metaJson: JSON.stringify({
        teamRunId: runId,
        source: 'guided_plan',
        planStorageMode,
        costProfile,
        executionMode,
        ...(meta.smokeAcs.length > 0 ? { smokeAcs: meta.smokeAcs } : {}),
        ...(specPackage ? { specPath: specPackage.id } : {})
      })
    })

    const implWiStep = this.engine.createWorkItemStep({
      workItemId: workItem.id,
      title: `[${implementer.name || '研发实施'}] 按实施计划开发并完成冒烟测试`,
      sortOrder: 1
    })

    if (input.sourceThreadId) {
      this.engine.createEntityLink({
        projectId: project.id,
        srcType: 'thread',
        srcId: input.sourceThreadId,
        dstType: 'work_item',
        dstId: workItem.id,
        relation: 'planned_by_guided_plan'
      })
    }

    const sourceThread = input.sourceThreadId ? this.engine.getThread(input.sourceThreadId) : null
    const sourceTranscript = sourceThread ? this.engine.getThreadTranscript(sourceThread.id) : null
    const isSourceThreadBusy =
      Boolean(sourceThread && this.activeThreads.has(sourceThread.id)) ||
      Boolean(sourceTranscript?.turns.some((t) => t.status === 'streaming'))
    const reuseSourceThread = Boolean(
      sourceThread && sourceThread.provider === implementer.provider && !isSourceThreadBusy
    )

    const filteredVerifyCommands = meta.verifyCommands.filter((c) =>
      isSafeVerifyCommand(c, projectSettings.verifyCommandAllowPrefixes)
    )
    const implStep: TeamPlanStep = {
      id: 'step_impl',
      order: 1,
      title: `实施与冒烟：${meta.title}`,
      description: [
        triadBundle?.implPath
          ? `实施计划文件：\`${triadBundle.implPath}\`（优先按该文件推进，已同步看板 [${workItem.code}]）`
          : `已确认实施计划（已同步到看板 [${workItem.code}]）：`,
        planMarkdown,
        meta.smokeChecks.length > 0
          ? `冒烟验证清单：\n${meta.smokeChecks.map((c) => `- ${c}`).join('\n')}`
          : '请在完成代码开发后执行核心冒烟测试与本地检查，确保主流程可编译可运行。'
      ].join('\n\n'),
      roleKey: implementer.roleKey,
      roleName: implementer.name || '研发实施',
      workerHandle: 'impl',
      capabilityTag: 'fullstack',
      teamSlot: 'implementer',
      provider: implementer.provider,
      modelId: implementer.modelId,
      effort: implEffort,
      dependsOn: [],
      targetFiles: meta.targetFiles,
      verifyCommands: filteredVerifyCommands,
      acceptanceCriteria:
        meta.smokeChecks.length > 0
          ? meta.smokeChecks.join('；')
          : '完成实施计划步骤并自测冒烟通过',
      ...(meta.smokeAcs.length > 0 ? { smokeAcs: meta.smokeAcs } : {}),
      stepKind: 'implement',
      executionMode: 'default',
      enabled: true,
      status: 'pending',
      threadId: reuseSourceThread ? sourceThread!.id : null,
      workItemId: null,
      workItemStepId: implWiStep.id,
      summary: '',
      error: null,
      startedAt: null,
      completedAt: null,
      durationMs: null,
      changedFiles: []
    }

    const sharedContextPack = [
      input.requirementsMd?.trim() ? `[需求整理]\n${input.requirementsMd.trim().slice(0, 2000)}` : '',
      meta.smokeChecks.length > 0
        ? `[冒烟测试清单]\n${meta.smokeChecks.map((c) => `- ${c}`).join('\n')}`
        : ''
    ]
      .filter(Boolean)
      .join('\n\n')

    const storageDesc =
      planStorageMode === 'repo_and_db' && triadBundle
        ? `已落盘至 ${triadBundle.specPath}、${triadBundle.implPath} 并同步项目管理数据库`
        : '已同步至项目管理数据库（按项目设置仅存数据库）'

    const saved = this.store.saveRun({
      id: runId,
      projectId: project.id,
      sourceThreadId: input.sourceThreadId ?? null,
      coordinatorThreadId: input.sourceThreadId ?? null,
      coordinatorProvider: coordinator.provider,
      coordinatorModelId: coordinator.modelId,
      coordinatorEffort: coordEffort,
      executionMode,
      costProfile,
      flowKind: 'guided_plan',
      specPackageId: specPackage?.id ?? null,
      planStorageMode,
      ...(reuseSourceThread
        ? {
            guidedPlannerRole: 'implementer' as const,
            guidedPlannerThreadId: sourceThread!.id
          }
        : {}),
      complexity,
      sharedContextPack,
      enableDeterministicGate: projectSettings.enableDeterministicGate ?? true,
      tokenBudgetSoftLimit: projectSettings.tokenBudgetSoftLimit ?? null,
      maxReviewRounds: projectSettings.maxReviewRounds,
      triadBundle,
      autopilotPolicy: {
        ...DEFAULT_TRIAD_AUTOPILOT_POLICY,
        confirmBeforeVerify: executionMode !== 'auto',
        strictDirectives: false,
        enforceFileScopeGuard: false,
        singleImplementer: true,
        maxReviewRounds: projectSettings.maxReviewRounds,
        tokenBudgetSoftLimit: projectSettings.tokenBudgetSoftLimit ?? null
      },
      guidedTestCases: {
        status: 'pending',
        threadId: null,
        acceptPath: null,
        testCasesMd: null,
        summary: '',
        error: null,
        decidedAt: null,
        completedAt: null
      },
      userPrompt: input.requirementsMd?.trim() || meta.title,
      title: meta.title,
      summary: meta.summary,
      kind: meta.kind,
      priority: meta.priority,
      status: 'running',
      steps: [implStep],
      boardMessages: [
        {
          id: `tmsg_${randomUUID().slice(0, 8)}`,
          runId,
          seq: 1,
          stepId: null,
          fromRole: '用户',
          toRole: '全体协同角色',
          provider: null,
          modelId: null,
          kind: 'brief',
          content: `已核实实施计划并启动执行（${storageDesc}；看板 [${workItem.code}]${reuseSourceThread ? '；已直连当前热会话上下文' : ''}）。`,
          artifactFiles: [triadBundle?.specPath, triadBundle?.implPath].filter((p): p is string =>
            Boolean(p)
          ),
          createdAt: now
        },
        {
          id: `tmsg_${randomUUID().slice(0, 8)}`,
          runId,
          seq: 2,
          stepId: null,
          fromRole: coordinator.name || '主控规划',
          toRole: '用户',
          provider: coordinator.provider,
          modelId: coordinator.modelId,
          kind: 'ask',
          content:
            '实施端已按计划开始编码与冒烟验证。是否需要根据本次需求/改动编写测试用例进行测试？选「否」则仅由实施端完成代码与冒烟测试。',
          artifactFiles: [],
          createdAt: now
        }
      ],
      pendingApproval: null,
      planId: planRecord.id,
      workItemId: workItem.id,
      baseCommit,
      finalCommit: null,
      changedFiles: [],
      error: null,
      createdAt: now,
      startedAt: now,
      completedAt: null,
      updatedAt: now
    })

    this.syncLinkedWorkItem(saved, { planId: planRecord.id })
    this.emitRun(saved)
    await this.scheduleReadySteps(saved.id)
    return this.store.getRun(saved.id) ?? saved
  }

  /**
   * Dynamically appends `#2 独立验收` (and its WorkItemStep) only when the user opts into test cases.
   */
  private ensureGuidedVerifyStep(run: TeamRunRecord): TeamRunRecord {
    if (run.steps.some((s) => s.stepKind === 'verify')) {
      return run
    }
    const project = this.engine.getProject(run.projectId)
    if (!project) return run
    const projectSettings = this.store.getProjectSettings(project.id)
    const costProfile: TeamCostProfile = run.costProfile ?? projectSettings.costProfile ?? 'balanced'
    const complexity: TeamTaskComplexity = run.complexity ?? 'M'
    const roster = this.resolveEffectiveTeamRoster(project.id)
    const projectPref = this.engine.getEffectiveProjectPreference(project.id)
    const fallbackDefault = {
      provider: projectPref.provider ?? this.resolveProjectDefaultProvider(project.id),
      modelId: projectPref.modelId ?? null,
      effort: (projectPref.effort ?? 'high') as EffortLevel | null
    }
    const tester = selectRoleFromEffectiveRoster({
      roster,
      capabilityTag: 'testing',
      teamSlot: 'tester',
      fallbackDefault
    })
    const testerEffort = resolveEffortForCostProfile(costProfile, tester.effort, 'tester', complexity)
    const implStep = run.steps.find((s) => s.stepKind === 'implement') ?? run.steps[0]
    const verifyWiStepId = run.workItemId
      ? this.engine.createWorkItemStep({
          workItemId: run.workItemId,
          title: `[${tester.name || '测试验收'}] 按主控测试用例独立验收`,
          sortOrder: run.steps.length + 1
        }).id
      : null
    const verifyRunsCommands = DEFAULT_TRIAD_AUTOPILOT_POLICY.verifyAccess === 'run_commands'
    const acceptPath = run.guidedTestCases?.acceptPath ?? run.triadBundle?.acceptPath ?? null
    const verifyStep: TeamPlanStep = {
      id: 'step_verify',
      order: run.steps.length + 1,
      title: `独立验收：${run.title}`,
      description:
        '等待实施端完成代码与冒烟测试，并等待主控编写的测试用例清单就绪后执行独立验收。',
      roleKey: tester.roleKey,
      roleName: tester.name || '测试验收',
      workerHandle: 'tester',
      capabilityTag: 'testing',
      teamSlot: 'tester',
      provider: tester.provider,
      modelId: tester.modelId,
      effort: testerEffort,
      dependsOn: implStep ? [implStep.id] : [],
      targetFiles: acceptPath ? [acceptPath] : [],
      verifyCommands: [],
      acceptanceCriteria: run.guidedTestCases?.summary
        ? `${run.guidedTestCases.summary}（同步自项目管理测试用例）`
        : '依据主控测试用例与实施端冒烟结果逐条验收',
      stepKind: 'verify',
      executionMode: verifyRunsCommands ? 'default' : 'plan',
      enabled: true,
      status: 'pending',
      threadId: null,
      workItemId: null,
      workItemStepId: verifyWiStepId,
      summary: '',
      error: null,
      startedAt: null,
      completedAt: null,
      durationMs: null,
      changedFiles: []
    }
    return this.store.saveRun({
      ...run,
      steps: [...run.steps, verifyStep]
    })
  }

  /**
   * Handles the user's decision on whether the coordinator should author acceptance test cases in parallel
   * (`'write'`) or skip independent testing (`'skip'`). Safe to call either while implementer is running
   * or from the Join Barrier gate after implementer finished.
   */
  async respondGuidedTestCases(input: RespondGuidedTestCasesInput): Promise<TeamRunRecord | null> {
    const run = this.store.getRun(input.runId)
    if (!run || run.flowKind !== 'guided_plan') return null
    if (run.status === 'cancelled' || run.status === 'completed') return run

    const now = this.now()
    const note = input.note?.trim()
    const verifyStep = run.steps.find((s) => s.stepKind === 'verify')
    const baseWithoutGate =
      run.pendingApproval?.kind === 'test_cases_gate'
        ? this.promoteNextApproval({
            ...run,
            pendingApproval: null,
            steps: run.steps.map((s) =>
              s.stepKind === 'verify' && s.status === 'awaiting_approval'
                ? { ...s, status: 'pending' as const }
                : s
            )
          })
        : run

    if (input.decision === 'skip') {
      const nextCases: GuidedTestCasesState = {
        status: 'skipped',
        threadId: baseWithoutGate.guidedTestCases?.threadId ?? null,
        acceptPath: null,
        testCasesMd: null,
        summary: '已跳过独立测试用例',
        error: null,
        decidedAt: now,
        completedAt: now
      }
      const nextSteps = baseWithoutGate.steps
        .filter((s) => !(s.stepKind === 'verify' && !s.startedAt && !s.threadId))
        .map((s) =>
          s.stepKind === 'verify'
            ? {
                ...s,
                status: 'skipped' as const,
                enabled: false,
                summary: '已跳过独立测试用例，仅由实施端完成代码与冒烟测试。',
                completedAt: now
              }
            : s
        )
      const nextStatus = computeRunStatusFromSteps(
        nextSteps,
        baseWithoutGate.pendingApproval
      )
      const saved = this.store.saveRun({
        ...baseWithoutGate,
        status: nextStatus,
        verifyOutcome: 'unverified',
        steps: nextSteps,
        guidedTestCases: nextCases,
        boardMessages: [
          ...baseWithoutGate.boardMessages,
          this.makeBoardMessage(baseWithoutGate, {
            stepId: verifyStep?.id ?? null,
            fromRole: '用户',
            toRole: '主控规划',
            kind: 'approval',
            content: `确认不编写独立测试用例${note ? `：${note}` : ''}（仅由实施端完成代码与冒烟测试后进入「待验收」）。`
          })
        ]
      })
      this.syncLinkedWorkItem(saved)
      this.emitRun(saved)
      await this.scheduleReadySteps(saved.id)
      return this.store.getRun(saved.id) ?? saved
    }

    if (baseWithoutGate.guidedTestCases?.status === 'writing') {
      return baseWithoutGate
    }

    const withVerify = this.ensureGuidedVerifyStep(baseWithoutGate)
    const storageMode = withVerify.planStorageMode ?? 'repo_and_db'
    const candidateAcceptPath =
      storageMode === 'repo_and_db'
        ? (withVerify.triadBundle?.acceptPath ??
          withVerify.triadBundle?.implPath?.replace(/-impl\.md$/i, '-accept.md') ??
          withVerify.triadBundle?.specPath?.replace(/\.md$/i, '-accept.md') ??
          null)
        : null

    const writingCases: GuidedTestCasesState = {
      status: 'writing',
      threadId: withVerify.guidedTestCases?.threadId ?? null,
      acceptPath: candidateAcceptPath,
      testCasesMd: withVerify.guidedTestCases?.testCasesMd ?? null,
      summary: '主控正在并行编写验收测试用例…',
      error: null,
      decidedAt: now,
      completedAt: null
    }
    const preparingRun = this.store.saveRun({
      ...withVerify,
      status: computeRunStatusFromSteps(withVerify.steps, withVerify.pendingApproval),
      guidedTestCases: writingCases,
      boardMessages: [
        ...withVerify.boardMessages,
        this.makeBoardMessage(withVerify, {
          fromRole: '用户',
          toRole: '主控规划',
          provider: withVerify.coordinatorProvider,
          modelId: withVerify.coordinatorModelId,
          kind: 'approval',
          content: `确认需要编写测试用例${note ? `（补充：${note}）` : ''} → 已追加「独立验收」步骤并由主控并行编写用例。`
        })
      ]
    })
    this.syncLinkedWorkItem(preparingRun)
    this.emitRun(preparingRun)

    const coordThreadId = await this.resolveLeadThreadForUnit(
      preparingRun,
      'guided_test_cases',
      `编写测试用例 · ${preparingRun.title}`
    )
    const latestAfterThread = this.store.getRun(preparingRun.id) ?? preparingRun
    const runWithThread = this.store.saveRun({
      ...latestAfterThread,
      guidedTestCases: {
        ...(latestAfterThread.guidedTestCases ?? writingCases),
        threadId: coordThreadId
      }
    })
    this.emitRun(runWithThread)

    const implStep = runWithThread.steps.find((s) => s.stepKind === 'implement')
    const specPkg =
      runWithThread.specPackageId && this.engine.getSpecPackage
        ? this.engine.getSpecPackage(runWithThread.specPackageId)
        : null
    const prompt = buildGuidedCoordinatorTestCasesPrompt({
      title: runWithThread.title,
      requirementsMd: specPkg?.specMd || runWithThread.userPrompt,
      planMarkdown: specPkg?.planMd || implStep?.description || runWithThread.sharedContextPack || '',
      userNote: note,
      acceptPath: candidateAcceptPath
    })

    this.activeThreads.set(coordThreadId, {
      runId: runWithThread.id,
      phase: 'guided_test_cases',
      unitKey: 'guided_test_cases',
      accumulatedText: ''
    })

    try {
      const turn = await this.engine.sendTurn({
        threadId: coordThreadId,
        text: prompt,
        provider: runWithThread.coordinatorProvider,
        modelId: runWithThread.coordinatorModelId,
        effort: runWithThread.coordinatorEffort,
        executionMode: 'plan',
        permissionMode: 'read_only',
        persistPreference: false
      })
      const track = this.activeThreads.get(coordThreadId)
      if (track) track.turnId = turn.assistantTurnId
    } catch (err) {
      this.activeThreads.delete(coordThreadId)
      const errMsg = err instanceof Error ? err.message : '启动主控编写测试用例失败'
      const failedRun = this.store.saveRun({
        ...runWithThread,
        guidedTestCases: {
          ...(runWithThread.guidedTestCases ?? writingCases),
          status: 'failed',
          error: errMsg
        },
        boardMessages: [
          ...runWithThread.boardMessages,
          this.makeBoardMessage(runWithThread, {
            fromRole: '主控规划',
            toRole: '用户',
            provider: runWithThread.coordinatorProvider,
            modelId: runWithThread.coordinatorModelId,
            kind: 'error',
            content: `启动测试用例编写失败：${errMsg}`
          })
        ]
      })
      this.emitRun(failedRun)
      await this.scheduleReadySteps(failedRun.id)
      return this.store.getRun(failedRun.id) ?? failedRun
    }

    return this.store.getRun(runWithThread.id) ?? runWithThread
  }

  private async finalizeGuidedTestCasesTurn(
    runId: string,
    fullText: string,
    usage: TurnUsage | null
  ): Promise<void> {
    const rawRun = this.store.getRun(runId)
    if (!rawRun || rawRun.status === 'cancelled' || rawRun.status === 'completed') return
    const run = this.ensureGuidedVerifyStep(rawRun)

    const slug =
      run.triadBundle?.implPath
        ?.replace(/^\.coding\/plans\//, '')
        .replace(/-impl\.md$/i, '') ||
      extractGuidedPlanMetadata(run.title).slug
    const formatted = formatGuidedAcceptMarkdown({
      title: run.title,
      slug,
      rawTestCasesMd: fullText
    })

    const project = this.engine.getProject(run.projectId)
    const storageMode = run.planStorageMode ?? 'repo_and_db'
    let acceptPath: string | null =
      storageMode === 'repo_and_db'
        ? (run.guidedTestCases?.acceptPath ??
          run.triadBundle?.implPath?.replace(/-impl\.md$/i, '-accept.md') ??
          run.triadBundle?.specPath?.replace(/\.md$/i, '-accept.md') ??
          `.coding/plans/${slug}-accept.md`)
        : null

    if (storageMode === 'repo_and_db' && project && acceptPath) {
      try {
        await writeGuidedPlanFile(project.rootPath, acceptPath, formatted.markdown)
      } catch {
        acceptPath = null
      }
    }

    if (run.specPackageId && this.engine.updateSpecPackage) {
      const updatedSpec = this.engine.updateSpecPackage(run.specPackageId, {
        testMd: formatted.markdown
      })
      if (updatedSpec) {
        this.onPmEvent?.({ type: 'spec.updated', projectId: run.projectId, specPackage: updatedSpec })
      }
    }

    const now = this.now()
    const nextCoordUsage = mergeTokenUsage(run.coordinatorUsage, usage)
    const totalUsage = addTokenUsages([nextCoordUsage, ...run.steps.map((s) => s.usage)])
    const nextTriadBundle =
      acceptPath && run.triadBundle ? { ...run.triadBundle, acceptPath } : run.triadBundle
    const nextSteps = run.steps.map((s) =>
      s.stepKind === 'verify'
        ? {
            ...s,
            targetFiles: acceptPath ? [acceptPath] : s.targetFiles,
            acceptanceCriteria: `${formatted.summary}（同步自项目管理测试用例）`
          }
        : s
    )
    const readyCases: GuidedTestCasesState = {
      status: 'ready',
      threadId: run.guidedTestCases?.threadId ?? null,
      acceptPath,
      testCasesMd: formatted.markdown,
      summary: formatted.summary,
      error: null,
      decidedAt: run.guidedTestCases?.decidedAt ?? now,
      completedAt: now
    }

    const saved = this.store.saveRun({
      ...this.withThreadContextStat(run, readyCases.threadId, usage),
      coordinatorUsage: nextCoordUsage,
      totalUsage,
      triadBundle: nextTriadBundle,
      guidedTestCases: readyCases,
      steps: nextSteps,
      status: computeRunStatusFromSteps(nextSteps, run.pendingApproval),
      boardMessages: [
        ...run.boardMessages,
        this.makeBoardMessage(run, {
          fromRole: '主控规划',
          toRole: '测试验收',
          provider: run.coordinatorProvider,
          modelId: run.coordinatorModelId,
          kind: 'done',
          content: `[测试用例就绪] ${formatted.summary}${acceptPath ? `，已落盘至 ${acceptPath}` : ''} 并同步到「项目管理 → 需求规范」。`,
          artifactFiles: acceptPath ? [acceptPath] : []
        })
      ]
    })

    this.syncLinkedWorkItem(saved)
    this.emitRun(saved)
    await this.scheduleReadySteps(saved.id)
  }

  private async raiseGuidedTestCasesGate(
    run: TeamRunRecord,
    verifyStep?: TeamPlanStep | null
  ): Promise<TeamRunRecord> {
    const project = this.engine.getProject(run.projectId)
    const changedFiles =
      project && run.baseCommit !== undefined
        ? await this.gitService
            .getWorkingDiffStats(project.rootPath, run.baseCommit)
            .catch(() => run.changedFiles)
        : run.changedFiles
    const implStep = run.steps.find((s) => s.stepKind === 'implement')
    const targetStepId = verifyStep?.id ?? implStep?.id ?? 'step_impl'
    const failedReason =
      run.guidedTestCases?.status === 'failed' && run.guidedTestCases.error
        ? `上次编写测试用例失败：${run.guidedTestCases.error}`
        : null

    const detailLines = [
      implStep?.summary?.trim()
        ? `实施与冒烟摘要：${implStep.summary.replace(/\s+/g, ' ').slice(0, 260)}`
        : '实施步骤已完成。',
      changedFiles.length > 0
        ? `本轮改动 ${changedFiles.length} 个文件：${changedFiles
            .slice(0, 8)
            .map((f) => f.path)
            .join('，')}${changedFiles.length > 8 ? ` 等 +${changedFiles.length - 8}` : ''}`
        : '',
      failedReason ?? '你在实施期间尚未确认是否需要测试用例；确认后可立即补写测试用例并开测，或跳过测试直接进入「待验收」。'
    ].filter(Boolean)

    const approval: TeamPendingApproval = {
      requestId: `req_guided_cases_${targetStepId}_${run.guidedTestCases?.status ?? 'pending'}`,
      threadId: '',
      turnId: '',
      stepId: targetStepId,
      roleName: '主控规划',
      provider: run.coordinatorProvider,
      modelId: run.coordinatorModelId,
      title: '实施与冒烟已完成，是否需要编写测试用例进行测试？',
      detail: detailLines.join('\n'),
      kind: 'test_cases_gate',
      options: [
        {
          id: 'write_test_cases',
          label: failedReason ? '重试编写测试用例' : '是，编写测试用例并验收',
          kind: 'allow_once',
          recommended: true
        },
        {
          id: 'skip_test_cases',
          label: '否，仅实施端冒烟（直接待验收）',
          kind: 'deny'
        }
      ],
      createdAt: this.now()
    }

    const nextSteps = verifyStep
      ? run.steps.map((s) =>
          s.id === verifyStep.id ? { ...s, status: 'awaiting_approval' as const } : s
        )
      : run.steps
    const queued = this.setOrQueueApproval({ ...run, steps: nextSteps }, approval)
    const saved = this.store.saveRun({
      ...queued,
      status: computeRunStatusFromSteps(queued.steps, queued.pendingApproval),
      boardMessages: [
        ...queued.boardMessages,
        this.makeBoardMessage(queued, {
          stepId: targetStepId,
          fromRole: '协同编排器',
          toRole: '用户',
          kind: 'approval',
          content: `[汇合确认] 实施与冒烟已完成，等待确认是否需要编写测试用例进行测试。`
        })
      ]
    })
    this.syncLinkedWorkItem(saved)
    this.emitRun(saved)
    return saved
  }

  private async syncLinkedSpecPackageStage(
    run: TeamRunRecord,
    stage: SpecPackageStage
  ): Promise<void> {
    if (!run.specPackageId || !this.engine.updateSpecPackage) return
    const existing = this.engine.getSpecPackage?.(run.specPackageId)
    if (existing && existing.stage === stage) return
    const updated = this.engine.updateSpecPackage(run.specPackageId, { stage })
    if (updated) {
      this.onPmEvent?.({ type: 'spec.updated', projectId: run.projectId, specPackage: updated })
    }
  }

  private buildGuidedWorkerStepPrompt(
    run: TeamRunRecord,
    step: TeamPlanStep,
    projectName: string,
    agentsGuide: string | null,
    protocolLines: string[]
  ): string {
    const actorLabel = this.formatStepActor(step)
    const isVerify = step.stepKind === 'verify'
    const implStep = run.steps.find((s) => s.stepKind === 'implement')
    const storageHint =
      run.planStorageMode === 'db_only'
        ? '计划与测试用例仅保存在工作台项目管理中，关键内容已直接附在下文（无需去 `.coding/plans/` 寻找文件）。'
        : run.triadBundle
          ? `[文件参考] spec=${run.triadBundle.specPath ?? '-'} | impl=${run.triadBundle.implPath ?? '-'} | accept=${run.guidedTestCases?.acceptPath ?? '-'}`
          : ''

    if (!isVerify) {
      return [
        `[WORKBENCH /dev 实施端] 工程="${projectName}" | 你的身份=${actorLabel}`,
        `整体目标：${run.title} — ${run.summary}`,
        storageHint,
        run.sharedContextPack ? `需求与冒烟上下文：\n${run.sharedContextPack}` : '',
        `具体实施指令：\n${step.description}`,
        step.targetFiles.length > 0 ? `参考涉及文件：${step.targetFiles.join(', ')}` : '',
        step.acceptanceCriteria ? `冒烟验证要求：${step.acceptanceCriteria}` : '',
        `实施与冒烟规范：
- 严格按实施计划（或上述计划文件）直接定位相关文件修改，避免无意义全仓扫描。
- 改完后执行本地针对性编译/单测与核心冒烟验证，确认可编译可运行（冒烟失败先自行修复；无需强行启动全套无关服务）。
- 若缺信息请末尾单独一行输出：\`[need_input] <所需信息>\`；若遇契约矛盾或范围外阻断请输出：\`@lead [blocked:tier_a|tier_b|tier_c] <阻断详情>\`。
- 完成后在末尾单独一行输出：\`[done] <改动摘要、计划偏差说明与冒烟测试结果>\`。`,
        agentsGuide ? `工程规范摘要：\n${agentsGuide}` : ''
      ]
        .filter(Boolean)
        .join('\n\n')
    }

    const testCasesBody = run.guidedTestCases?.testCasesMd?.trim()
    return [
      `[WORKBENCH /dev 测试验收端] 工程="${projectName}" | 你的身份=${actorLabel}`,
      `整体目标：${run.title} — ${run.summary}`,
      storageHint,
      implStep?.summary?.trim()
        ? `实施端交付与冒烟汇报：\n${implStep.summary.trim()}`
        : '',
      step.retestAcs && step.retestAcs.length > 0
        ? `本轮复测焦点用例：${step.retestAcs.join(', ')}`
        : '',
      testCasesBody
        ? `主控已编写好的验收测试用例清单（请逐条核验）：\n${testCasesBody.slice(0, 10000)}`
        : '请依据实施计划与改动 Diff 进行全面验收。',
      this.buildBoardDigestSection(run, step),
      agentsGuide ? `工程规范摘要：\n${agentsGuide}` : '',
      protocolLines.join('\n')
    ]
      .filter(Boolean)
      .join('\n\n')
  }
}

/**
 * D17: "needs human" items for a run, keyed so each distinct situation notifies once.
 * Exported for unit tests.
 */
export function computeAttentionItems(
  run: TeamRunRecord,
  isLeadBusy: (runId: string) => boolean = () => false
): Array<{ key: string; title: string; body: string; stepId: string | null }> {
  const title = `AiDevLib Studio · ${run.title}`
  const items: Array<{ key: string; title: string; body: string; stepId: string | null }> = []
  if (run.status === 'completed' || run.status === 'failed') {
    items.push({
      key: `end:${run.id}:${run.status}`,
      title,
      body:
        run.status === 'completed'
          ? `协同执行已完成${run.verifyOutcome === 'unverified' ? '（未经测试端验收）' : ''}`
          : `协同执行失败：${(run.error ?? '').slice(0, 80)}`,
      stepId: null
    })
    return items
  }
  if (run.status === 'cancelled') return items
  if (
    run.status === 'awaiting_run' &&
    run.executionMode !== 'auto' &&
    !run.budgetPaused &&
    !run.startedAt
  ) {
    items.push({
      key: `awaiting_run:${run.id}`,
      title,
      body: `计划已就绪（${run.steps.filter((s) => s.enabled).length} 步），等待你批准启动`,
      stepId: null
    })
  }
  const approval = run.pendingApproval
  if (approval) {
    items.push({
      key: `approval:${approval.requestId}`,
      title,
      body:
        approval.kind === 'test_cases_gate'
          ? '实施与冒烟已完成，待确认是否补写测试用例'
          : approval.kind === 'verify_gate'
            ? '实施已完成，等待确认开测'
            : approval.kind === 'tier_b_patch'
              ? `Tier B 方案待审批：${approval.title.replace(/^Tier B 补丁审批：/, '').slice(0, 60)}`
              : `等待授权：${approval.title.slice(0, 60)}`,
      stepId: approval.stepId
    })
  }
  const blocker = run.activeBlocker
  if (blocker && blocker.tier === 'tier_c' && !blocker.leadBriefing && !isLeadBusy(run.id)) {
    items.push({
      key: `blocker:${blocker.id}`,
      title,
      body: `Tier C 待拍板：${blocker.title.slice(0, 60)}`,
      stepId: blocker.stepId
    })
  }
  for (const step of run.steps) {
    if (!step.enabled || step.status !== 'awaiting_manual') continue
    if (blocker && blocker.stepId === step.id) continue
    const body =
      step.manualKind === 'user_input'
        ? `等待你提供信息：${(step.manualInstruction || step.title).slice(0, 60)}`
        : step.manualKind === 'question'
          ? `等待你回答提问：${(step.manualInstruction || step.title).slice(0, 60)}`
          : `等待你处理：${step.title.slice(0, 60)}`
    items.push({
      key: `manual:${step.id}:${step.roundCount ?? 1}`,
      title,
      body,
      stepId: step.id
    })
  }
  if (run.budgetPaused) {
    items.push({ key: `budget:${run.id}`, title, body: '已达到 Token 软预算上限，等待你确认', stepId: null })
  }
  return items
}
