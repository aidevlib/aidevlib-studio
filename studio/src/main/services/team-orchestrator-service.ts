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
  SendTurnInput,
  ThreadKind,
  ThreadRecord,
  ThreadTranscript,
  TurnUsage,
  UpdateWorkItemPatch,
  UpdateWorkItemStepPatch,
  UpsertProjectRoleInput,
  WorkItemKind,
  WorkItemPriority,
  WorkItemRecord,
  WorkItemStatus,
  WorkItemStepRecord
} from '@aidevlib/agent-chat-engine'
import type {
  CompleteTeamManualStepInput,
  PmSyncEvent,
  PostTeamBoardMessageInput,
  ProjectChangeLogRecord,
  ResolveTeamApprovalInput,
  StartTeamPlanningInput,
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
  UpdateTeamProjectSettingsInput,
  UpdateTeamStepPatch,
  UpsertTeamRoleConfigInput,
  WorkSyncEvent
} from '../../shared/ipc-contract'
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
  createWorkItem(input: CreateWorkItemInput): WorkItemRecord
  getWorkItem(workItemId: string): WorkItemRecord | null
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
}

export interface TeamOrchestratorGitService {
  getHeadCommit(projectRoot: string): Promise<string | null>
  getWorkingDiffStats(projectRoot: string, baseCommit?: string | null): Promise<ChangedFileStat[]>
}

export type TeamCommandRunner = (
  cwd: string,
  command: string
) => Promise<{ exitCode: number; output: string; durationMs: number }>

export interface TeamOrchestratorOptions {
  engine: TeamOrchestratorEngine
  store: TeamCollabStore
  gitService: TeamOrchestratorGitService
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
  kind: 'ask' | 'handoff' | 'reject' | 'done'
  targetHandle: string | null
  message: string
  refs: number[]
}

interface ActiveThreadTrack {
  runId: string
  phase: 'planning' | 'step'
  stepId?: string
  turnId?: string
  mode?: 'work' | 'peer_reply'
  replyToStepId?: string
  replyToSeq?: number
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

    if (event.type === 'turn.completed') {
      this.activeThreads.delete(event.threadId)
      const fullText = this.readLatestAssistantText(event.threadId, event.turnId, track.accumulatedText)
      if (track.phase === 'planning') {
        await this.finalizePlanningTurn(track.runId, fullText, event.usage ?? null)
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
      const isReadOnlySlot = step.teamSlot === 'reviewer' || step.teamSlot === 'tester'
      if (
        isReadOnlySlot &&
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
      if (!isReadOnlySlot) {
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
        effort: step.effort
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

    const updatedSteps = run.steps.map((s) =>
      s.id === stepId
        ? {
            ...s,
            status: 'completed' as const,
            summary,
            gateResults,
            completedAt: now,
            durationMs: elapsed,
            changedFiles: snapshotFiles
          }
        : s
    )

    const hasOtherApproval = run.pendingApproval && run.pendingApproval.stepId !== stepId
    const hasManualWait = updatedSteps.some((s) => s.status === 'awaiting_manual')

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
      status: hasOtherApproval ? 'awaiting_approval' : hasManualWait ? 'awaiting_manual' : 'running',
      pendingApproval: hasOtherApproval ? run.pendingApproval : null,
      steps: updatedSteps,
      changedFiles: snapshotFiles.length > 0 ? snapshotFiles : run.changedFiles,
      boardMessages: [...run.boardMessages, ...gateMessages, ...handoffMessages, doneMsg]
    })
    // Push live step progress (1/4 -> 2/4) straight to Kanban board immediately!
    this.syncLinkedWorkItem(updatedRun)
    this.emitRun(updatedRun)

    await this.scheduleReadySteps(runId)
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
    const upstreamPassedGates = isVerifier
      ? run.steps
          .flatMap((s) => s.gateResults ?? [])
          .filter((g) => g.passed)
          .map((g) => `✓ ${g.command}`)
      : []

    const protocolLines = isVerifier
      ? [
          `跨 CLI 协同板联动协议（省 Token 原则）：`,
          `- 上游本地门禁已通过的命令无需重复跑，请聚焦检查改动 Diff、边界逻辑与验收标准；引用上游请用 #序号。`,
          `- 若发现实质缺陷，请在末尾单独一行输出：\`@<作者handle> [reject] <缺陷细节>\`；`,
          `- 若验证通过，请在末尾单独一行输出：\`[done] <简洁中文验收结论>\`。`
        ]
      : [
          `跨 CLI 协同板联动协议（省 Token 原则）：`,
          `- 总控已完成只读调研并给出「共享蓝图」与「接口契约」，请直接打开 targetFiles 精准修改，禁止无意义的全仓扫描。`,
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
      if (m.kind === 'reject' || m.kind === 'gate' || m.kind === 'done' || m.kind === 'brief') {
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
    const activeRoster = roster.filter((r) => r.enabledForTeam)
    const pool = activeRoster.length > 0 ? activeRoster : roster

    if (roleKey) {
      const exact = pool.find((r) => r.roleKey.toLowerCase() === roleKey.toLowerCase())
      if (exact) return exact
    }

    // Capability-based automatic routing against optional project role cards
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

    return (
      pool.find((r) => r.teamSlot === 'implementer') ??
      pool[0] ?? {
        roleKey: capabilityTag,
        name: this.defaultRoleNameForCapability(capabilityTag),
        teamSlot: teamSlot ?? 'implementer',
        provider: fallbackDefault?.provider ?? this.engine.getAppSettings().defaultProvider,
        modelId: fallbackDefault?.modelId ?? null,
        effort: fallbackDefault?.effort ?? 'high',
        writeScope: '当前工作区',
        approvalPolicy: 'gate_high_risk',
        responsibilitiesMd: '',
        enabledForTeam: true
      }
    )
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
