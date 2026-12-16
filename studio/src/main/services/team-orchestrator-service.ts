import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  AppSettings,
  ChangedFileStat,
  CreateEntityLinkInput,
  CreatePlanInput,
  CreateWorkItemInput,
  CreateWorkItemStepInput,
  EffortLevel,
  EngineStreamEvent,
  EntityLinkRecord,
  PlanRecord,
  ProjectRecord,
  ProjectRoleRecord,
  ProviderId,
  ProviderProbeInfo,
  ResolveApprovalInput,
  ResolveQuestionInput,
  SendTurnInput,
  ThreadKind,
  ThreadRecord,
  ThreadTranscript,
  TurnExecutionMode,
  TurnUsage,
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
  CompleteTeamManualStepInput,
  ParsedPlanDocument,
  PlanBlockerTier,
  PmSyncEvent,
  PostTeamBoardMessageInput,
  ProjectChangeLogRecord,
  RecordQuickDeliveryInput,
  RecordQuickDeliveryResult,
  ResolveTeamApprovalInput,
  ResolveTriadBlockerInput,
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
  TeamProjectSettings,
  TeamRoleConfig,
  TeamRoleSlot,
  TeamRunRecord,
  TeamStreamEvent,
  TeamTaskComplexity,
  TeamTokenUsage,
  TriadAcceptanceOutcome,
  TriadAutopilotPolicy,
  TriadBlockerEscalation,
  UpdateTeamProjectSettingsInput,
  UpdateTeamStepPatch,
  UpsertTeamRoleConfigInput,
  WorkSyncEvent
} from '../../shared/ipc-contract'
import { classifyBlockerTier, parsePlanBundle } from './plan-importer'
import {
  TeamCollabStore,
  inferDefaultTeamRoleSlot,
  inferDefaultWriteScope
} from './team-collab-store'

export interface TeamOrchestratorEngine {
  onEvent(listener: (event: EngineStreamEvent) => void): () => void
  getProject(projectId: string): ProjectRecord | null
  getEffectiveProjectPreference(projectId: string | null): {
    provider: ProviderId
    modelId: string | null
    effort: EffortLevel | null
  }
  getAppSettings(): AppSettings
  probeProviders?(forceRefresh?: boolean): Promise<ProviderProbeInfo[]>
  listProjectRoles(projectId: string): ProjectRoleRecord[]
  ensureDefaultProjectRoles(projectId: string): ProjectRoleRecord[]
  upsertProjectRole(input: UpsertProjectRoleInput): ProjectRoleRecord
  createPlan(input: CreatePlanInput): PlanRecord
  getPlan?(planId: string): PlanRecord | null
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
    workItemId?: string | null
    threadKind?: ThreadKind
  }): ThreadRecord
  getThread(threadId: string): ThreadRecord | null
  getThreadTranscript(threadId: string): ThreadTranscript | null
  updateThreadSelection?(
    threadId: string,
    selection: { provider: ProviderId; modelId: string | null; effort: EffortLevel | null }
  ): ThreadRecord | null | Promise<ThreadRecord | null>
  sendTurn(input: SendTurnInput): Promise<{ userTurnId: string; assistantTurnId: string }>
  stopTurn(threadId: string): Promise<void>
  resolveApproval(input: ResolveApprovalInput): boolean | Promise<boolean>
  resolveQuestion?(input: ResolveQuestionInput): boolean | Promise<boolean>
}

export interface TeamOrchestratorGitService {
  getHeadCommit(projectRoot: string): Promise<string | null>
  getWorkingDiffStats(projectRoot: string, baseCommit?: string | null): Promise<ChangedFileStat[]>
}

export type TeamCommandRunner = (
  cwd: string,
  command: string
) => Promise<{ exitCode: number; output: string; durationMs: number }>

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
  kind: 'ask' | 'handoff' | 'reject' | 'done' | 'blocked'
  targetHandle: string | null
  message: string
  refs: number[]
  blockerTier?: PlanBlockerTier
}

export const DEFAULT_TRIAD_AUTOPILOT_POLICY: TriadAutopilotPolicy = {
  autoHealTierA: true,
  requireTierBApproval: true,
  runPreflight: true,
  maxAutoHealPerStep: 2,
  maxReviewRounds: 2,
  enforceFileScopeGuard: true,
  tokenBudgetSoftLimit: null
}

export function normalizeTriadAutopilotPolicy(
  partial?: Partial<TriadAutopilotPolicy>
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
    tokenBudgetSoftLimit: budget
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
    | 'lead_tier_c_revise'
  stepId?: string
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
    return { ...prev, turns: prev.turns + 1 }
  }
  const addIn = Math.max(0, Math.round(incoming.inputTokens ?? 0))
  const addOut = Math.max(0, Math.round(incoming.outputTokens ?? 0))
  const addCached = Math.max(0, Math.round(incoming.cachedInputTokens ?? 0))
  const inputTokens = prev.inputTokens + addIn
  const outputTokens = prev.outputTokens + addOut
  return {
    inputTokens,
    outputTokens,
    cachedInputTokens: prev.cachedInputTokens + addCached,
    totalTokens: inputTokens + outputTokens,
    turns: prev.turns + 1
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

/**
 * Strictly allowlists safe, non-destructive local verification commands for the 0-token
 * deterministic gate before waking any AI verifier.
 */
export function isSafeVerifyCommand(rawCommand: string): boolean {
  const cmd = rawCommand.trim()
  if (!cmd || cmd.length > 220) return false
  if (/[;&|`$<>]/.test(cmd) || /\b(rm|mv|sudo|curl|wget|chmod|chown|git\s+push|git\s+reset)\b/i.test(cmd)) {
    return false
  }
  return /^(?:(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?(?:typecheck(?::\w+)?|lint|test(?::\w+)?|build|check|vitest|tsc|oxlint|eslint)|npx\s+(?:tsc|vitest|eslint|oxlint)|vitest\s+run|tsc\s+--noEmit|pytest|cargo\s+(?:check|test|clippy)|go\s+(?:test|vet))\b/i.test(
    cmd
  )
}

function defaultRunLocalVerifyCommand(
  cwd: string,
  command: string
): Promise<{ exitCode: number; output: string; durationMs: number }> {
  const startedAt = Date.now()
  return new Promise((resolve) => {
    const shellBin = process.platform === 'win32' ? 'cmd.exe' : '/bin/zsh'
    const shellArgs =
      process.platform === 'win32'
        ? ['/c', command]
        : ['-lc', `export PATH="/opt/homebrew/opt/node@24/bin:$PATH"; ${command}`]
    execFile(
      shellBin,
      shellArgs,
      { cwd, timeout: 60_000, maxBuffer: 2 * 1024 * 1024 },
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
  if (teamSlot === 'coordinator') return 'high'
  if (costProfile === 'max') return configuredEffort ?? 'high'
  if (costProfile === 'eco') {
    if (teamSlot === 'reviewer' || teamSlot === 'tester') return 'low'
    return complexity === 'L' ? 'medium' : 'low'
  }
  // balanced (recommended default): strong brain planned cleanly, workers execute crisply at medium
  if (teamSlot === 'reviewer' || teamSlot === 'tester') return 'medium'
  if (configuredEffort === 'low') return 'low'
  return 'medium'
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

export function inferCapabilityTag(args: {
  rawTag?: string
  roleKey?: string
  roleName?: string
  teamSlot?: TeamRoleSlot
  targetFiles?: readonly string[]
}): TeamCapabilityTag {
  const normalized = (args.rawTag ?? '').trim().toLowerCase() as TeamCapabilityTag
  if (VALID_CAPABILITY_TAGS.has(normalized)) return normalized

  if (args.teamSlot === 'tester') return 'testing'
  if (args.teamSlot === 'reviewer') return 'review'
  if (args.teamSlot === 'coordinator') return 'planning'

  const combined = `${args.roleKey ?? ''} ${args.roleName ?? ''}`.toLowerCase()
  if (/test|qa|verify|verifier|测试|验收|质检/.test(combined)) return 'testing'
  if (/review|audit|审查|评审/.test(combined)) return 'review'
  if (/doc|readme|spec|文档/.test(combined)) return 'docs'
  if (/research|investigat|explore|调研|分析/.test(combined)) return 'research'
  if (/front|web|ui|renderer|css|react|vue|前端|界面|组件/.test(combined)) return 'frontend'
  if (/back|server|api|main|db|sql|store|ipc|后端|服务|接口|数据/.test(combined)) return 'backend'

  const paths = (args.targetFiles ?? []).join(' ').toLowerCase()
  if (paths) {
    const hasFe = /(?:renderer|apps\/web|components|styles|ui\/|\.tsx|\.css)/.test(paths)
    const hasBe = /(?:src\/main|apps\/server|api\/|services\/|ipc|store|db|prisma)/.test(paths)
    if (hasFe && !hasBe) return 'frontend'
    if (hasBe && !hasFe) return 'backend'
    if (/(?:__tests__|\.test\.|\.spec\.|e2e\/)/.test(paths)) return 'testing'
    if (/(?:docs\/|\.md$)/.test(paths)) return 'docs'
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
 * Parses `/swarm`-inspired structured cross-CLI collaboration directives from a worker's reply:
 * - `@<handle> [ask] <question>`
 * - `@<handle> [handoff] <interface contract / update>`
 * - `@<handle> [reject] <defect / test failure details>`
 * - `[done] <completion summary>`
 * Ignores lines inside fenced code blocks so sample snippets never trigger false wakeups.
 */
export function parseWorkerBoardDirectives(
  text: string,
  validHandles: readonly string[] = []
): ParsedBoardDirective[] {
  const directives: ParsedBoardDirective[] = []
  const normalizedValid = new Map(validHandles.map((h) => [h.toLowerCase(), h]))
  const lines = text.split(/\r?\n/)
  let inFence = false

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (trimmed.startsWith('```')) {
      inFence = !inFence
      continue
    }
    if (inFence || !trimmed) continue

    const targetFirst = trimmed.match(
      /^(?:[-*]\s+)?@([a-z0-9][a-z0-9_-]{0,23})\s+\[(ask|handoff|reject)\]\s*[:：]?\s*(.+)$/i
    )
    if (targetFirst?.[1] && targetFirst[2] && targetFirst[3]) {
      const rawTarget = targetFirst[1].toLowerCase()
      const kind = targetFirst[2].toLowerCase() as 'ask' | 'handoff' | 'reject'
      const message = targetFirst[3].trim()
      const resolvedTarget =
        rawTarget === 'all'
          ? 'all'
          : normalizedValid.size > 0
            ? (normalizedValid.get(rawTarget) ?? null)
            : rawTarget
      if (resolvedTarget && message) {
        directives.push({
          kind,
          targetHandle: resolvedTarget,
          message,
          refs: extractSeqRefs(message)
        })
      }
      continue
    }

    const tagFirst = trimmed.match(
      /^(?:[-*]\s+)?\[(ask|handoff|reject)\]\s+@([a-z0-9][a-z0-9_-]{0,23})\s*[:：]?\s*(.+)$/i
    )
    if (tagFirst?.[1] && tagFirst[2] && tagFirst[3]) {
      const kind = tagFirst[1].toLowerCase() as 'ask' | 'handoff' | 'reject'
      const rawTarget = tagFirst[2].toLowerCase()
      const message = tagFirst[3].trim()
      const resolvedTarget =
        rawTarget === 'all'
          ? 'all'
          : normalizedValid.size > 0
            ? (normalizedValid.get(rawTarget) ?? null)
            : rawTarget
      if (resolvedTarget && message) {
        directives.push({
          kind,
          targetHandle: resolvedTarget,
          message,
          refs: extractSeqRefs(message)
        })
      }
      continue
    }

    const blockedMatch = trimmed.match(
      /^(?:[-*]\s+)?(?:@([a-z0-9][a-z0-9_-]{0,23})\s+)?\[blocked(?::(tier_[abc]))?\]\s*[:：]?\s*(.+)$/i
    )
    if (blockedMatch?.[3]) {
      const targetHandle = blockedMatch[1] ? blockedMatch[1].toLowerCase() : 'lead'
      const rawTier = blockedMatch[2]?.toLowerCase() as PlanBlockerTier | undefined
      const message = blockedMatch[3].trim()
      if (message) {
        directives.push({
          kind: 'blocked',
          targetHandle,
          message,
          refs: extractSeqRefs(message),
          blockerTier: rawTier ?? classifyBlockerTier(message, message, 'general')
        })
      }
      continue
    }

    const doneMatch = trimmed.match(/^(?:[-*]\s+)?\[done\]\s*[:：]?\s*(.+)$/i)
    if (doneMatch?.[1]) {
      const message = doneMatch[1].trim()
      if (message) {
        directives.push({
          kind: 'done',
          targetHandle: null,
          message,
          refs: extractSeqRefs(message)
        })
      }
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

    const match = trimmed.match(
      /^(?:[-*+]\s+)?\[(?:ac[:：])?(AC[-_]?\d+)\s*[:：]\s*(passed|failed|limited)\]\s*[:：-]?\s*(.*)$/i
    )
    if (!match?.[1] || !match[2]) continue
    const code = match[1].toUpperCase().replace('_', '-')
    const status = match[2].toLowerCase() as TriadAcceptanceOutcome['status']
    const evidence = (match[3] ?? '').trim() || status
    outcomes.set(code, { code, status, evidence })
  }

  return Array.from(outcomes.values())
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

export function inferWorkItemKindFromPrompt(prompt: string): WorkItemKind {
  const lower = prompt.toLowerCase()
  if (
    /bug|缺陷|报错|崩溃|异常|白屏|修复|故障|问题|闪退|卡死|不生效|失败|fix\b|hotfix|crash|error/.test(
      lower
    )
  ) {
    return 'bug'
  }
  if (/优化|重构|清理|升级|迁移|性能|refactor|perf|chore|upgrade|migrate/.test(lower)) {
    return 'task'
  }
  return 'feature'
}

export function inferPriorityFromPrompt(prompt: string): WorkItemPriority {
  const lower = prompt.toLowerCase()
  if (/紧急|阻塞|严重|p0|crash|崩溃|白屏|线上故障|urgent|critical/.test(lower)) {
    return 'p0'
  }
  if (/重要|尽快|优先|p1|high/.test(lower)) {
    return 'p1'
  }
  return 'p2'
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

  if (roleKey) {
    const exact = pool.find((r) => r.roleKey.toLowerCase() === roleKey.toLowerCase())
    if (exact) return exact
  }

  if (pool.length > 0) {
    if (capabilityTag === 'frontend') {
      const fe = pool.find((r) => /front|web|ui|renderer|前端|界面/i.test(`${r.roleKey} ${r.name}`))
      if (fe) return fe
    }
    if (capabilityTag === 'backend') {
      const be = pool.find((r) => /back|server|api|main|db|后端|服务/i.test(`${r.roleKey} ${r.name}`))
      if (be) return be
    }
    if (capabilityTag === 'testing') {
      const qa =
        pool.find((r) => r.teamSlot === 'tester') ??
        pool.find((r) => /test|qa|verify|测试|验收/i.test(`${r.roleKey} ${r.name}`)) ??
        pool.find((r) => r.teamSlot === 'reviewer')
      if (qa) return qa
    }
    if (capabilityTag === 'review') {
      const rev =
        pool.find((r) => r.teamSlot === 'reviewer') ??
        pool.find((r) => /review|audit|审查|评审/i.test(`${r.roleKey} ${r.name}`)) ??
        pool.find((r) => r.teamSlot === 'tester')
      if (rev) return rev
    }
    if (capabilityTag === 'docs') {
      const doc = pool.find((r) => /doc|write|spec|文档/i.test(`${r.roleKey} ${r.name}`))
      if (doc) return doc
    }
    if (capabilityTag === 'research' || capabilityTag === 'planning') {
      const coord = pool.find((r) => r.teamSlot === 'coordinator')
      if (coord) return coord
    }
  }

  if (teamSlot && pool.length > 0) {
    if (teamSlot === 'implementer' && targetFiles.length > 0) {
      const paths = targetFiles.join(' ').toLowerCase()
      if (/(?:renderer|web|components|ui|css|tsx)/.test(paths)) {
        const fe = pool.find(
          (r) => r.teamSlot === 'implementer' && /front|web|ui|前端/i.test(`${r.roleKey} ${r.name}`)
        )
        if (fe) return fe
      }
      if (/(?:main|server|api|ipc|service|db|store)/.test(paths)) {
        const be = pool.find(
          (r) => r.teamSlot === 'implementer' && /back|server|api|后端/i.test(`${r.roleKey} ${r.name}`)
        )
        if (be) return be
      }
    }
    const bySlot = pool.find((r) => r.teamSlot === teamSlot)
    if (bySlot) return bySlot
    if (teamSlot === 'reviewer') {
      const testerFallback = pool.find((r) => r.teamSlot === 'tester')
      if (testerFallback) return testerFallback
    }
    if (teamSlot === 'tester') {
      const reviewerFallback = pool.find((r) => r.teamSlot === 'reviewer')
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
    pool.find((r) => r.teamSlot === 'implementer') ??
    pool[0] ?? {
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
}): TeamPlanStep[] {
  const { parsed, existingWorkItems = [], roster, policy, fallbackDefault } = args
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
      matchedWorkItem
    })
  })

  const usedHandles = new Set<string>(['lead', 'verifier'])
  const rawImplSteps: TeamPlanStep[] = draftImplEntries.map((entry, idx) => {
    const { task, stepId, dependsOnCodes, modifyFiles, createFiles, outOfScope, smokeAcs } = entry
    const targetFiles = Array.from(new Set([...modifyFiles, ...createFiles]))
    const capabilityTag = inferCapabilityTag({
      roleName: `${task.moduleTag} ${task.title}`,
      teamSlot: 'implementer',
      targetFiles
    })
    const role = selectRoleFromEffectiveRoster({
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
    const handle = slugifyWorkerHandle(
      task.code || role.roleKey,
      idx,
      usedHandles,
      capabilityTag,
      'implementer'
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
      roleName: role.name || '研发实施',
      workerHandle: handle,
      capabilityTag,
      teamSlot: 'implementer',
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
  const guardedImplSteps = enforceDisjointParallelFileOwnership(rawImplSteps)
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

  steps.push({
    id: 'step-verify',
    order: steps.length + 1,
    title: '独立只读验收与 AC 核验',
    description: [
      '严禁修改业务代码（Plan 只读模式），请逐条对照以下验收清单与实际 Diff 核验：',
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
    targetFiles: [],
    stepKind: 'verify',
    executionMode: 'plan',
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

  private readonly activeThreads = new Map<string, ActiveThreadTrack>()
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

    this.store.recoverStaleRuns()
    this.unsubscribeEngine = this.engine.onEvent((event) => {
      void this.handleEngineEvent(event)
    })
  }

  dispose(): void {
    this.unsubscribeEngine()
    this.activeThreads.clear()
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

    const coordinatorProvider = pickProvider(['claude', 'antigravity', 'codex'])
    const frontendProvider = pickProvider(['antigravity', 'claude', 'codex'])
    const backendProvider = pickProvider(['codex', 'claude', 'antigravity'])
    const verifierProvider = pickProvider(['claude', 'antigravity', 'codex'])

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
        roleKey: 'coordinator',
        name: '架构规划总控',
        teamSlot: 'coordinator',
        provider: coordinatorProvider,
        effort: 'high',
        writeScope: '只读调研代码并拆分互斥任务包（不直接改业务代码）',
        responsibilitiesMd:
          '负责接收 /team 需求或 Bug，阅读仓库架构与规范，拆解出文件归属互斥的实施步骤、验收标准与人工确认点。',
        stageGatesJson: JSON.stringify(['proposal', 'spec', 'plan']),
        sortOrder: 10
      },
      {
        roleKey: 'frontend',
        name: '前端研发',
        teamSlot: 'implementer',
        provider: frontendProvider,
        effort: 'high',
        writeScope: '前端 UI 与交互层（如 apps/web/**、src/renderer/**）',
        responsibilitiesMd:
          '负责前端界面组件、交互状态、样式令牌与视觉打磨，严格遵守项目 UI 规范与左对齐参考线。',
        stageGatesJson: JSON.stringify(['implementing']),
        sortOrder: 20
      },
      {
        roleKey: 'backend',
        name: '后端研发',
        teamSlot: 'implementer',
        provider: backendProvider,
        effort: 'high',
        writeScope: '服务端、主进程与数据层（如 apps/server/**、src/main/**、src/shared/**）',
        responsibilitiesMd:
          '负责服务逻辑、接口契约、持久化存储与核心算法实现，保证类型安全与边界容错。',
        stageGatesJson: JSON.stringify(['implementing']),
        sortOrder: 30
      },
      {
        roleKey: 'verifier',
        name: '代码审查与测试验收',
        teamSlot: 'tester',
        provider: verifierProvider,
        effort: 'medium',
        writeScope: '测试目录与验证命令（运行 typecheck / lint / test 并审查 Diff）',
        responsibilitiesMd:
          '负责独立审查实施角色的代码改动，补齐/运行自动化测试并验证目标功能或 Bug 修复彻底达成。',
        stageGatesJson: JSON.stringify(['testing']),
        sortOrder: 40
      }
    ]

    for (const def of presetDefs) {
      this.engine.upsertProjectRole({
        projectId,
        roleKey: def.roleKey,
        name: def.name,
        assigneeType: 'human',
        assigneeName: def.name,
        provider: def.provider,
        modelId: null,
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
    const executionMode: TeamExecutionMode =
      input.executionMode ?? inlineMode ?? projectSettings.defaultExecutionMode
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
      costProfile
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
        effort: coordinatorEffort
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
    const policy = normalizeTriadAutopilotPolicy({
      ...input.policy,
      maxReviewRounds: input.policy?.maxReviewRounds ?? projectSettings.maxReviewRounds,
      tokenBudgetSoftLimit:
        input.policy?.tokenBudgetSoftLimit !== undefined
          ? input.policy.tokenBudgetSoftLimit
          : projectSettings.tokenBudgetSoftLimit
    })
    const executionMode: TeamExecutionMode =
      input.executionMode ?? projectSettings.defaultExecutionMode ?? 'confirm'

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
      fallbackDefault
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

    if (parsed.blockers && parsed.blockers.length > 0) {
      boardMessages.push({
        id: `tmsg_${randomUUID().slice(0, 8)}`,
        runId,
        seq: 2,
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
      await this.engine.updateThreadSelection(step.threadId, {
        provider: input.provider,
        modelId: input.modelId,
        effort: nextEffort
      })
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
      await this.launchWorkerStep(updatedRun.id, step.id, resumePrompt)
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
      await this.launchWorkerStep(nextRun.id, targetStep.id, steerPrompt)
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

    const resetSteps = existing.steps.map((s) =>
      !s.enabled
        ? { ...s, status: 'skipped' as const }
        : s.status === 'failed'
          ? { ...s, status: 'pending' as const, error: null }
          : s
    )

    const bumpedBudget =
      existing.budgetPaused && existing.tokenBudgetSoftLimit
        ? Math.round(existing.tokenBudgetSoftLimit * 1.5)
        : existing.tokenBudgetSoftLimit

    const run = this.store.saveRun({
      ...existing,
      status: 'running',
      baseCommit,
      budgetPaused: false,
      tokenBudgetSoftLimit: bumpedBudget,
      startedAt: existing.startedAt ?? now,
      error: null,
      pendingApproval: null,
      steps: resetSteps,
      boardMessages: [
        ...existing.boardMessages,
        this.makeBoardMessage(existing, {
          fromRole: '用户',
          toRole: '全体协同角色',
          kind: 'brief',
          content: existing.budgetPaused
            ? `已放行预算上限并继续执行（新软预算阈值：${bumpedBudget?.toLocaleString() ?? '不限'} tokens）。`
            : `已批准实施计划并启动执行（共 ${resetSteps.filter((s) => s.enabled).length} 个生效步骤）。`
        })
      ]
    })

    this.syncLinkedWorkItem(run, { baseCommit })

    this.emitRun(run)
    await this.scheduleReadySteps(run.id)
    return this.store.getRun(run.id)
  }

  async cancelTeamRun(runId: string): Promise<TeamRunRecord | null> {
    const run = this.store.getRun(runId)
    if (!run) return null

    const threadIdsToStop: string[] = []
    if (run.coordinatorThreadId && this.activeThreads.has(run.coordinatorThreadId)) {
      threadIdsToStop.push(run.coordinatorThreadId)
    }
    for (const step of run.steps) {
      if (step.threadId && this.activeThreads.has(step.threadId)) {
        threadIdsToStop.push(step.threadId)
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
    if (approval.kind === 'tier_b_patch' && approval.blockerId) {
      const action: ResolveTriadBlockerInput['action'] =
        input.optionId === 'skip_step'
          ? 'skip_step'
          : input.optionId === 'manual_takeover' || input.optionId === 'deny'
            ? 'manual_takeover'
            : 'approve_patch'
      const resolved = await this.resolveTriadBlocker({
        runId: input.runId,
        blockerId: approval.blockerId,
        action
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
    const updated = this.store.saveRun({
      ...run,
      status: 'running',
      pendingApproval: null,
      steps: run.steps.map((s) =>
        s.id === approval.stepId && s.status === 'awaiting_approval'
          ? { ...s, status: 'running' }
          : s
      ),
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

  async completeTeamManualStep(input: CompleteTeamManualStepInput): Promise<TeamRunRecord | null> {
    const run = this.store.getRun(input.runId)
    if (!run) return null
    const targetStep = run.steps.find((s) => s.id === input.stepId)
    if (!targetStep || targetStep.status !== 'awaiting_manual') return run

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

  async resolveTriadBlocker(input: ResolveTriadBlockerInput): Promise<TeamRunRecord | null> {
    const run = this.store.getRun(input.runId)
    if (!run) return null
    const blocker = run.activeBlocker
    if (!blocker || blocker.id !== input.blockerId) {
      return run
    }

    const targetStep = run.steps.find((s) => s.id === blocker.stepId) ?? null
    const now = Date.now()

    if (input.action === 'skip_step') {
      const nextSteps = run.steps.map((s) =>
        s.id === blocker.stepId
          ? {
              ...s,
              status: 'skipped' as const,
              summary: '用户选择跳过该阻塞步骤',
              completedAt: now
            }
          : s
      )
      const nextPending =
        run.pendingApproval?.blockerId === blocker.id ? null : run.pendingApproval
      const nextRun = this.store.saveRun({
        ...run,
        activeBlocker: null,
        pendingApproval: nextPending,
        status: computeRunStatusFromSteps(nextSteps, nextPending),
        steps: nextSteps,
        boardMessages: [
          ...run.boardMessages,
          this.makeBoardMessage(run, {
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
      if (targetStep?.workItemId) {
        this.engine.updateWorkItem(targetStep.workItemId, { status: 'in_review' })
      }
      const nextSteps = run.steps.map((s) =>
        s.id === blocker.stepId
          ? {
              ...s,
              status: 'completed' as const,
              summary: input.decisionText?.trim() || '已转人工接管处理完成',
              completedAt: now,
              durationMs: s.startedAt ? Math.max(0, now - s.startedAt) : 0
            }
          : s
      )
      const nextPending =
        run.pendingApproval?.blockerId === blocker.id ? null : run.pendingApproval
      const nextRun = this.store.saveRun({
        ...run,
        activeBlocker: null,
        pendingApproval: nextPending,
        status: computeRunStatusFromSteps(nextSteps, nextPending),
        steps: nextSteps,
        boardMessages: [
          ...run.boardMessages,
          this.makeBoardMessage(run, {
            stepId: blocker.stepId,
            fromRole: '用户',
            toRole: '全体协同角色',
            kind: 'manual',
            content: `[done] 人工接管完成阻塞步骤「${blocker.stepTitle}」${input.decisionText ? `：${input.decisionText.trim()}` : ''}`
          })
        ]
      })
      this.syncLinkedWorkItem(nextRun)
      this.emitRun(nextRun)
      await this.scheduleReadySteps(nextRun.id)
      return this.store.getRun(nextRun.id)
    }

    if (input.action === 'approve_patch') {
      const nextSteps = run.steps.map((s) =>
        s.id === blocker.stepId ? { ...s, status: 'queued' as const } : s
      )
      const updated = this.store.saveRun({
        ...run,
        status: 'running',
        activeBlocker: null,
        pendingApproval: null,
        steps: nextSteps,
        boardMessages: [
          ...run.boardMessages,
          this.makeBoardMessage(run, {
            stepId: blocker.stepId,
            fromRole: '用户',
            toRole: '主控规划',
            kind: 'approval',
            content: `已批准 Tier B 补丁方案，派发主控执行最小修改并恢复「${blocker.stepTitle}」。`
          })
        ]
      })
      this.emitRun(updated)

      const patchPrompt = [
        `[Tier B 补丁已获用户批准 · 执行最小落盘修改]`,
        `阻塞步骤：${blocker.stepTitle}`,
        `原阻断描述：${blocker.title}\n${blocker.detail}`,
        blocker.proposalMd ? `你此前给出的只读方案：\n${blocker.proposalMd}` : '',
        blocker.affectedFiles && blocker.affectedFiles.length > 0
          ? `仅允许在以下批准范围内修改文件：${blocker.affectedFiles.join(', ')}（并按需同步更新三件套文档）。`
          : '请严格执行最小补丁修改，并按需同步更新三件套文档。',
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

    const decision = input.decisionText?.trim() || input.selectedOptionId?.trim()
    if (!decision) {
      throw new Error('Tier C 决策需要填写明确拍板结论或选择决策选项')
    }

    const nextSteps = run.steps.map((s) =>
      s.id === blocker.stepId ? { ...s, status: 'queued' as const } : s
    )
    const updated = this.store.saveRun({
      ...run,
      status: 'running',
      activeBlocker: null,
      pendingApproval: null,
      steps: nextSteps,
      boardMessages: [
        ...run.boardMessages,
        this.makeBoardMessage(run, {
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
      run.triadBundle?.specPath ? `需求契约路径：${run.triadBundle.specPath}` : '',
      run.triadBundle?.implPath ? `实施计划路径：${run.triadBundle.implPath}` : '',
      `请按用户拍板结论更新对应三件套文档（契约与实施计划，严禁顺手大改无关业务代码），完成后输出 \`[done] <修订摘要>\`，系统将恢复后续执行。`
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

  // ---------------------------------------------------------------------------
  // Internal Event Handling & Multi-CLI DAG Scheduler
  // ---------------------------------------------------------------------------

  private async handleEngineEvent(event: EngineStreamEvent): Promise<void> {
    if (!('threadId' in event)) return
    const track = this.activeThreads.get(event.threadId)
    if (!track) return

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

      const updated = this.store.saveRun({
        ...run,
        status: 'awaiting_approval',
        pendingApproval: pending,
        steps: run.steps.map((s) =>
          s.id === step.id ? { ...s, status: 'awaiting_approval' } : s
        ),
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

    if (event.type === 'turn.completed') {
      this.activeThreads.delete(event.threadId)
      const fullText = this.readLatestAssistantText(event.threadId, event.turnId, track.accumulatedText)
      if (track.phase === 'planning') {
        await this.finalizePlanningTurn(track.runId, fullText, event.usage ?? null)
      } else if (track.phase === 'lead_tier_a_heal' && track.stepId) {
        await this.finalizeLeadTierAHealTurn(track.runId, track.stepId, fullText, event.usage ?? null)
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

    // Filter out invalid dependency references & enforce disjoint file ownership for parallel runs
    const validIds = new Set(normalizedSteps.map((s) => s.id))
    for (const step of normalizedSteps) {
      step.dependsOn = step.dependsOn.filter((dep) => dep !== step.id && validIds.has(dep))
    }
    const safeSteps = enforceDisjointParallelFileOwnership(normalizedSteps)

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

    const updated = this.store.saveRun({
      ...run,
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
    const run = this.store.getRun(runId)
    if (!run || run.status === 'cancelled' || run.status === 'failed' || run.status === 'completed') {
      return
    }

    const enabledSteps = run.steps.filter((s) => s.enabled)
    const allFinished = enabledSteps.every((s) => s.status === 'completed' || s.status === 'skipped')
    if (allFinished) {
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

      // Eco Mode 0-Token Savings: if all upstream implementers already passed local deterministic gates,
      // skip launching an extra AI verifier turn to save tokens!
      const isVerifierSlot = step.teamSlot === 'reviewer' || step.teamSlot === 'tester'
      const isReadOnlyStep =
        isVerifierSlot || step.executionMode === 'plan' || step.stepKind === 'preflight'
      if (
        isVerifierSlot &&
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
    customFollowUpPrompt?: string
  ): Promise<void> {
    const run = this.store.getRun(runId)
    if (!run) return
    const project = this.engine.getProject(run.projectId)
    const step = run.steps.find((s) => s.id === stepId)
    if (!project || !step) return

    const reusingThread = Boolean(step.threadId)
    const workerThreadId =
      step.threadId ??
      this.engine.createThread({
        projectId: project.id,
        title: `Team · ${this.formatStepActor(step)} · ${step.title}`,
        provider: step.provider,
        modelId: step.modelId,
        effort: step.effort,
        workItemId: run.workItemId,
        threadKind: 'task_exec'
      }).id

    const now = Date.now()
    const round = step.roundCount ?? 1
    const actorLabel = this.formatStepActor(step)
    const updatedRun = this.store.saveRun({
      ...run,
      status: run.pendingApproval ? 'awaiting_approval' : 'running',
      steps: run.steps.map((s) =>
        s.id === step.id
          ? {
              ...s,
              status: 'running',
              threadId: workerThreadId,
              startedAt: s.startedAt ?? now,
              error: null
            }
          : s
      ),
      boardMessages: customFollowUpPrompt
        ? run.boardMessages
        : [
            ...run.boardMessages,
            this.makeBoardMessage(run, {
              stepId: step.id,
              fromRole: '协同编排器',
              toRole: actorLabel,
              provider: step.provider,
              modelId: step.modelId,
              kind: 'brief',
              content: reusingThread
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
    const briefPrompt =
      customFollowUpPrompt ??
      (reusingThread && (updatedStep.teamSlot === 'reviewer' || updatedStep.teamSlot === 'tester')
        ? [
            `[复核唤醒 · 第 ${round} 轮] 你（${actorLabel}）此前打回的问题已由上游修复完成。`,
            this.buildBoardDigestSection(updatedRun, updatedStep),
            `请仅复查最新改动与门禁结果（避免重读无关文件）：若仍有缺陷，请输出 \`@<handle> [reject] <问题细节>\`；若验证全部通过，请输出 \`[done] <验证通过摘要>\`。`
          ].join('\n\n')
        : this.buildWorkerStepPrompt(updatedRun, updatedStep, project.name, slicedAgentsGuide))

    this.activeThreads.set(workerThreadId, {
      runId,
      phase: 'step',
      stepId: step.id,
      mode: 'work',
      accumulatedText: ''
    })

    try {
      const turn = await this.engine.sendTurn({
        threadId: workerThreadId,
        text: briefPrompt,
        provider: step.provider,
        modelId: step.modelId,
        effort: step.effort,
        ...(updatedStep.executionMode ? { executionMode: updatedStep.executionMode } : {})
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
        effort: targetStep.effort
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
      ...run,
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

    await this.launchWorkerStep(nextRun.id, asker.id, resumeAskerPrompt)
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
    const run: TeamRunRecord = {
      ...baseRun,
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

    // 0. Blocker Triage Router (@lead [blocked:tier_a|tier_b|tier_c] / [blocked]) with 5-layer guardrails
    const blockedDirective = directives.find((d) => d.kind === 'blocked')
    if (blockedDirective) {
      await this.handleBlockedDirective(run, step, blockedDirective, assistantText)
      return
    }

    // 1. Verifier / Reviewer [reject] -> bounce back to author's persistent thread + auto re-verify!
    const rejectDirective = isVerifier ? directives.find((d) => d.kind === 'reject') : undefined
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
        const nextReviewRound = currentReviewRounds + 1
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
    const doneDirective = directives.find((d) => d.kind === 'done')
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
      const safeCommands = (step.verifyCommands ?? []).filter(isSafeVerifyCommand).slice(0, 3)
      if (safeCommands.length > 0) {
        const executed: TeamGateCheckResult[] = []
        for (const cmd of safeCommands) {
          const res = await this.commandRunner(project.rootPath, cmd)
          executed.push({
            command: cmd,
            passed: res.exitCode === 0,
            exitCode: res.exitCode,
            durationMs: res.durationMs,
            outputExcerpt: res.output.slice(-1200),
            ranAt: Date.now()
          })
          if (res.exitCode !== 0) break
        }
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
                ? `请直接在当前原线程（复用上下文）内于 ${step.targetFiles.join(', ')} 修复上述报错，完成后输出 \`[done] <修复摘要>\`。`
                : `请直接在当前原线程内修复上述报错，完成后输出 \`[done] <修复摘要>\`。`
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
        ? this.computeScopeViolationFiles(snapshotFiles, step.targetFiles)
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

    let nextAcceptanceOutcomes = run.acceptanceOutcomes ?? []
    if (step.stepKind === 'verify') {
      const parsedOutcomes = parseAcceptanceOutcomeDirectives(assistantText)
      if (parsedOutcomes.length > 0) {
        nextAcceptanceOutcomes = parsedOutcomes
        if (run.planId && this.planSyncService?.writeAcceptanceEvidenceToFile) {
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
    const nextPending = hasOtherApproval ? run.pendingApproval : null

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
      ...(step.stepKind === 'verify' ? { acceptanceOutcomes: nextAcceptanceOutcomes } : {}),
      steps: updatedSteps,
      changedFiles: snapshotFiles.length > 0 ? snapshotFiles : run.changedFiles,
      boardMessages: [...run.boardMessages, ...gateMessages, ...handoffMessages, doneMsg]
    })
    // Push live step progress (1/4 -> 2/4) straight to Kanban board immediately!
    this.syncLinkedWorkItem(updatedRun)
    this.emitRun(updatedRun)

    await this.scheduleReadySteps(runId)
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
    }
  ): Promise<void> {
    const run = this.store.getRun(runId)
    if (!run) return
    let coordThreadId = run.coordinatorThreadId
    if (!coordThreadId) {
      const thread = this.engine.createThread({
        projectId: run.projectId,
        title: `主控处理 · ${run.title}`,
        provider: run.coordinatorProvider,
        modelId: run.coordinatorModelId,
        effort: run.coordinatorEffort,
        threadKind: 'task_exec'
      })
      coordThreadId = thread.id
      this.store.saveRun({ ...run, coordinatorThreadId: coordThreadId })
    }

    this.activeThreads.set(coordThreadId, {
      runId,
      phase,
      stepId: options.stepId,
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

  private async handleBlockedDirective(
    run: TeamRunRecord,
    step: TeamPlanStep,
    directive: ParsedBoardDirective,
    assistantText: string
  ): Promise<void> {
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
        run.triadBundle?.implPath ? `实施计划文档：${run.triadBundle.implPath}` : '',
        run.triadBundle?.specPath ? `需求契约文档：${run.triadBundle.specPath}` : '',
        `指令：请仅修改三件套计划文档中的遗漏文件路径、别名或命名字段以解除阻断（严禁大改业务代码），完成后输出 \`[done] <对齐摘要>\`。`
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
        escalationNote ? `熔断升格原因：${escalationNote}` : ''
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
    const saved = this.store.saveRun({
      ...run,
      status: computeRunStatusFromSteps(nextSteps, run.pendingApproval),
      activeBlocker: escalation,
      steps: nextSteps,
      boardMessages: [...run.boardMessages, blockerMsg]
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
        ...(refreshedFiles.length > 0 ? { targetFiles: refreshedFiles } : {}),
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
      ...run,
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

    const pathMatches = fullText.match(/(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\.[a-z0-9]+/g) ?? []
    const affectedFiles = Array.from(new Set(pathMatches)).slice(0, 10)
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
      createdAt: Date.now()
    }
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
      options: [
        { id: 'approve_patch', label: '批准主控打补丁并继续', kind: 'allow_once' },
        { id: 'manual_takeover', label: '改为我手动处理', kind: 'manual' },
        { id: 'skip_step', label: '跳过此步', kind: 'deny' }
      ],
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
    const saved = this.store.saveRun({
      ...run,
      coordinatorUsage: nextCoordUsage,
      totalUsage,
      activeBlocker: escalation,
      pendingApproval,
      status: computeRunStatusFromSteps(nextSteps, pendingApproval),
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
          content: `[Tier B 只读方案已生成，等待审批]\n${summarizeAssistantOutput(fullText)}`,
          artifactFiles: affectedFiles
        })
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
      ...run,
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

    // Per user decision: automatically mark linked WorkItem as 'done' with real Git stats & timestamps
    if (run.workItemId) {
      const updatedWi = this.engine.updateWorkItem(run.workItemId, {
        status: 'done',
        changedFilesJson: JSON.stringify(changedFiles),
        headCommit: finalCommit ?? run.baseCommit,
        completedAt,
        metaJson: JSON.stringify({
          teamRunId: run.id,
          source: 'team_command',
          rolesUsed,
          durationMs: totalDurationMs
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

    const completedRun = this.store.saveRun({
      ...run,
      status: 'completed',
      pendingApproval: null,
      finalCommit,
      changedFiles,
      completedAt,
      boardMessages: [
        ...run.boardMessages,
        this.makeBoardMessage(run, {
          fromRole: '协同编排器',
          toRole: '项目管理',
          kind: 'delivery',
          content: `协同执行已完成并自动归档至项目管理（${kindLabel} → 已完成）：改动 ${changedFiles.length} 个文件（+${totalAdds} / -${totalDels}）。`,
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

    const profileDirective =
      args.costProfile === 'eco'
        ? `省流策略 (Eco)：**严格避免过度拆队**！S 级任务（1–2 文件）仅拆 1 个实施步 + verifyCommands；把接口签名与上下文浓缩进 sharedContextPack 和 interfaceContract，让下游轻量模型直接改代码，无需重复全仓搜索。`
        : args.costProfile === 'max'
          ? `顶配策略 (Max)：拆解清晰互斥并行步骤 + 完整独立只读审查/验收工种，并提供精确 sharedContextPack 与 verifyCommands。`
          : `均衡策略 (Balanced)：强脑一次调研、轻量执行。S 级小改收敛为 1 实施步；M/L 级拆 2–4 个互斥步骤 + 1 个轻量 Diff 审查步，并为每步提供精确 sharedContextPack、interfaceContract 与最小验证命令 verifyCommands（系统会先用 0 Token 本地门禁校验）。`

    const sections: string[] = [
      `[WORKBENCH /team COORDINATOR — READ-ONLY BLUEPRINT PLANNING MODE]`,
      `工程名称：${args.project.name}（${args.project.rootPath}）`,
      `执行模式：${args.executionMode === 'auto' ? '全自动模式 (Auto — 规划完成后将立即自动执行)' : '确认后启动模式 (Confirm — 规划完成后交由用户确认/调整 CLI 与模型再启动)'}`,
      profileDirective,
      `核心规则：`,
      `1. 你当前处于「只读规划阶段」，**严禁直接修改任何业务代码或执行写操作命令**。你可以只读检索关键文件来一次摸清架构，帮下游省掉重复搜仓 Token。`,
      `2. 评估复杂度 complexity（S=1-2文件小改，M=2-3模块联调，L=跨层大需求），动态拆解工种（workerHandle 为简短小写英文标识，如 auth-api、login-ui、verifier），确保并行实施步骤拥有互斥的 targetFiles。`,
      `3. 必须产出精简的 sharedContextPack（≤ 400 字：核心文件路径、关键函数/类型名与红线约束），并为每个实施步骤写清 interfaceContract（接口/类型签名）和 verifyCommands（1-2 条最小本地验证命令，如 pnpm run typecheck 或单测命令，由主进程 0 Token 免费先验）。`,
      `4. 为每个步骤标注 capabilityTag（frontend | backend | fullstack | testing | review | docs | research），系统将自动路由到项目偏好的 Agent CLI 与模型。`,
      `5. 若某步骤必须由人工在外部系统操作（如配密钥、登录第三方后台），请设置 "manualAction": true 并写清 "manualInstruction"。`,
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
        '  "sharedContextPack": "≤400字关键文件索引、核心类型签名与架构约束，供所有下游直接复用省 Token",',
        '  "steps": [',
        '    {',
        '      "id": "step_1",',
        '      "workerHandle": "auth-api",',
        '      "roleName": "认证接口实现",',
        '      "capabilityTag": "backend",',
        '      "teamSlot": "implementer",',
        '      "title": "步骤简短标题",',
        '      "description": "自包含可执行 Brief：精准改什么、不碰什么",',
        '      "dependsOn": [],',
        '      "targetFiles": ["相对路径/文件或目录"],',
        '      "interfaceContract": "入参/出参/事件类型签名契约",',
        '      "verifyCommands": ["pnpm run typecheck"],',
        '      "acceptanceCriteria": "该步骤完成的可验证标准",',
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
    const upstreamPassedGates = isVerifier
      ? run.steps
          .flatMap((s) => s.gateResults ?? [])
          .filter((g) => g.passed)
          .map((g) => `✓ ${g.command}`)
      : []

    const protocolLines =
      step.stepKind === 'preflight'
        ? [
            `跨 CLI 协同板联动协议（只读 Plan 预检）：`,
            `- 严禁修改任何业务代码或三件套文档；仅检查文件路径、别名、依赖与现有代码冲突。`,
            `- 若发现阻断请输出：\`@lead [blocked:tier_a|tier_b|tier_c] <阻断详情>\`（A=漏列路径/命名对齐，B=需改共享底座包，C=契约矛盾或架构决策）；`,
            `- 若无阻断请输出：\`[done] 预检通过摘要\`。`
          ]
        : isVerifier
          ? [
              `跨 CLI 协同板联动协议（只读验收 · 省 Token）：`,
              `- ${isReadOnlyPlanStep ? '当前为只读 Plan 模式，严禁修改任何业务代码；' : ''}上游本地门禁已通过的命令无需重复跑，请聚焦检查改动 Diff、边界逻辑与 AC 清单；引用上游请用 #序号。`,
              `- 若某条 AC 有明确结论，请按行输出：\`[ac:AC-01:passed] <核验摘要>\`（状态支持 passed / failed / limited）；`,
              `- 若发现实质缺陷，请在末尾单独一行输出：\`@<作者handle> [reject] <缺陷细节>\`；`,
              `- 若全部验证通过，请在末尾单独一行输出：\`[done] <简洁中文验收结论>\`。`
            ]
          : [
              `跨 CLI 协同板联动协议（省 Token 原则）：`,
              `- 总控已完成只读调研并给出「共享蓝图」与「接口契约」，请直接打开 targetFiles 精准修改，禁止无意义的全仓扫描。`,
              `- 若遇到契约矛盾、路径缺失或需修改范围外共享文件而无法继续，请输出：\`@lead [blocked:tier_a|tier_b|tier_c] <阻断详情>\`（切勿自行猜测或越界强改）；`,
              `- 若确需向同组成员确认未定义契约，可在末尾单独一行输出：\`@<对方handle> [ask] <具体问题>\`；`,
              `- 如需同步契约变更，可输出：\`@<对方handle> [handoff] <关键契约>\`；`,
              `- 完成后在末尾单独一行输出：\`[done] <改动摘要与自测结果>\`。`
            ]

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

  private buildBoardDigestSection(run: TeamRunRecord, focusStep?: TeamPlanStep): string {
    const focusDeps = new Set(focusStep?.dependsOn ?? [])
    const focusHandle = (focusStep?.workerHandle ?? focusStep?.roleKey ?? '').toLowerCase()
    const filtered = run.boardMessages.filter((m) => {
      if (m.seq <= 1) return false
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
      source: 'team_command',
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
    return (
      run.steps.find(
        (s) =>
          (s.workerHandle && s.workerHandle.toLowerCase() === normalized) ||
          s.roleKey.toLowerCase() === normalized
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
    const configs = new Map(this.store.listRoleConfigs(projectId).map((c) => [c.roleKey, c]))

    return roles.map((role) => {
      const cfg = configs.get(role.roleKey)
      return {
        roleKey: role.roleKey,
        name: role.name,
        teamSlot: cfg?.teamSlot ?? inferDefaultTeamRoleSlot(role.roleKey, role.name),
        provider: role.provider ?? defaultProvider,
        modelId: role.modelId ?? (role.provider ? null : (pref?.modelId ?? null)),
        effort: cfg?.effort ?? pref?.effort ?? 'high',
        writeScope: cfg?.writeScope ?? inferDefaultWriteScope(role.roleKey, role.name),
        approvalPolicy: cfg?.approvalPolicy ?? 'gate_high_risk',
        responsibilitiesMd: role.responsibilitiesMd,
        enabledForTeam: cfg ? cfg.enabledForTeam : role.enabled
      }
    })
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
  }
}
