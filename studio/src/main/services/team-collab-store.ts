import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type {
  GuidedPlannerRole,
  ProjectChangeLogRecord,
  TeamExecutionMode,
  TeamPlanStorageMode,
  TeamProjectSettings,
  TeamRoleConfig,
  TeamRoleSlot,
  TeamRunRecord,
  UpdateTeamProjectSettingsInput,
  UpsertTeamRoleConfigInput
} from '../../shared/ipc-contract'

interface PersistedTeamCollabState {
  version: 1
  projectSettings: TeamProjectSettings[]
  roleConfigs: TeamRoleConfig[]
  runs: TeamRunRecord[]
  changeLogs: ProjectChangeLogRecord[]
}

const EMPTY_STATE: PersistedTeamCollabState = {
  version: 1,
  projectSettings: [],
  roleConfigs: [],
  runs: [],
  changeLogs: []
}

const DEFAULT_MAX_REVIEW_ROUNDS = 3

const DEFAULT_VERIFY_COMMAND_TIMEOUT_SEC = 300
const MAX_LEAD_POST_EDIT_INSTRUCTION_CHARS = 600

export function normalizeFinalGateCommands(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const cmd = item.replace(/[\r\n]/g, '').trim()
    if (!cmd || cmd.length > 240 || seen.has(cmd)) continue
    seen.add(cmd)
    result.push(cmd)
    if (result.length >= 10) break
  }
  return result
}

export function normalizeVerifyCommandAllowPrefixes(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    // Keep a trailing space (e.g. `mvn `) meaningful, but drop leading whitespace and newlines.
    const prefix = item.replace(/[\r\n]/g, '').replace(/^\s+/, '')
    if (prefix.trim().length < 2 || prefix.length > 60 || seen.has(prefix)) continue
    seen.add(prefix)
    result.push(prefix)
    if (result.length >= 10) break
  }
  return result
}

export function normalizeVerifyCommandTimeoutSec(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_VERIFY_COMMAND_TIMEOUT_SEC
  return Math.max(30, Math.min(1800, Math.round(raw)))
}

export function normalizeLeadPostEditInstruction(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  return trimmed.slice(0, MAX_LEAD_POST_EDIT_INSTRUCTION_CHARS)
}

export function normalizePlanStorageMode(raw: unknown): TeamPlanStorageMode {
  return raw === 'db_only' ? 'db_only' : 'repo_and_db'
}

export function normalizeGuidedPlannerRole(raw: unknown): GuidedPlannerRole {
  return raw === 'coordinator' ? 'coordinator' : 'implementer'
}

export function normalizeGuidedExecutionMode(raw: unknown): TeamExecutionMode {
  return raw === 'confirm' ? 'confirm' : 'auto'
}

export const DEFAULT_GUIDED_SETTLED_IDLE_TIMEOUT_SEC = 600

export function normalizeGuidedSettledIdleTimeoutSec(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_GUIDED_SETTLED_IDLE_TIMEOUT_SEC
  }
  return Math.max(60, Math.min(3600, Math.round(raw)))
}

const MAX_STORED_RUNS = 200
const MAX_STORED_CHANGELOGS = 400

export function inferDefaultTeamRoleSlot(roleKey: string, roleName?: string): TeamRoleSlot {
  const combined = `${roleKey} ${roleName ?? ''}`.toLowerCase()
  if (/coord|master|lead|arch|pm|product|主控|规划|架构|产品/.test(combined)) {
    return 'coordinator'
  }
  if (/review|audit|审查|评审|代码审/.test(combined)) {
    return 'reviewer'
  }
  if (/test|qa|verify|verifier|测试|验证|验收|质检/.test(combined)) {
    return 'tester'
  }
  return 'implementer'
}

export function inferDefaultWriteScope(roleKey: string, roleName?: string): string {
  const combined = `${roleKey} ${roleName ?? ''}`.toLowerCase()
  if (/front|web|ui|renderer|前端|界面/.test(combined)) {
    return '前端界面与样式目录（如 apps/web/**、src/renderer/**）'
  }
  if (/back|server|api|main|db|后端|服务/.test(combined)) {
    return '后端服务与数据层目录（如 apps/server/**、src/main/**）'
  }
  if (/review|audit|审查/.test(combined)) {
    return '只读代码审查（不直接修改业务代码，输出审查意见）'
  }
  if (/test|qa|verify|测试|验证/.test(combined)) {
    return '测试目录与验证命令（允许补充/运行测试并汇报结论）'
  }
  if (/coord|master|arch|pm|主控|规划|架构/.test(combined)) {
    return '只读调研与规划（不直接改业务代码）'
  }
  return '按实施计划分配的互斥文件范围'
}

/**
 * Atomic local JSON persistence store for Workbench's cross-CLI `/team` orchestration:
 * - Role-level team collaboration settings (slot, effort, writeScope, approvalPolicy)
 * - Structured TeamRun records (plans, step statuses, shared board messages, Git diff stats)
 * - Project Delivery / Change Log timeline entries
 */
export class TeamCollabStore {
  private readonly filePath: string
  private state: PersistedTeamCollabState

  constructor(dataDir: string) {
    this.filePath = join(dataDir, 'team-collab-state.json')
    this.state = this.loadFromDisk()
  }

  private loadFromDisk(): PersistedTeamCollabState {
    try {
      if (!existsSync(this.filePath)) {
        return { version: 1, projectSettings: [], roleConfigs: [], runs: [], changeLogs: [] }
      }
      const raw = readFileSync(this.filePath, 'utf8')
      const parsed = JSON.parse(raw) as Partial<PersistedTeamCollabState>
      return {
        version: 1,
        projectSettings: Array.isArray(parsed.projectSettings) ? parsed.projectSettings : [],
        roleConfigs: Array.isArray(parsed.roleConfigs) ? parsed.roleConfigs : [],
        runs: Array.isArray(parsed.runs) ? parsed.runs : [],
        changeLogs: Array.isArray(parsed.changeLogs) ? parsed.changeLogs : []
      }
    } catch {
      return { ...EMPTY_STATE, projectSettings: [], roleConfigs: [], runs: [], changeLogs: [] }
    }
  }

  private persist(): void {
    try {
      mkdirSync(dirname(this.filePath), { recursive: true })
      const tmpPath = `${this.filePath}.tmp.${process.pid}.${Date.now()}`
      writeFileSync(tmpPath, JSON.stringify(this.state, null, 2), 'utf8')
      renameSync(tmpPath, this.filePath)
    } catch {
      // Ignore transient disk write failures
    }
  }

  getProjectSettings(projectId: string): TeamProjectSettings {
    const existing = this.state.projectSettings.find((s) => s.projectId === projectId)
    if (existing) {
      return {
        projectId: existing.projectId,
        defaultExecutionMode: existing.defaultExecutionMode ?? 'confirm',
        costProfile: existing.costProfile === 'max' ? 'max' : 'balanced',
        enableDeterministicGate: existing.enableDeterministicGate ?? true,
        tokenBudgetSoftLimit: existing.tokenBudgetSoftLimit ?? null,
        maxReviewRounds: existing.maxReviewRounds ?? DEFAULT_MAX_REVIEW_ROUNDS,
        verifyCommandAllowPrefixes: normalizeVerifyCommandAllowPrefixes(
          existing.verifyCommandAllowPrefixes
        ),
        verifyCommandTimeoutSec: normalizeVerifyCommandTimeoutSec(existing.verifyCommandTimeoutSec),
        leadPostEditInstruction: normalizeLeadPostEditInstruction(existing.leadPostEditInstruction),
        finalGateCommands: normalizeFinalGateCommands(existing.finalGateCommands),
        mergeSameCapabilityInEco: existing.mergeSameCapabilityInEco ?? true,
        singleImplementer: existing.singleImplementer ?? true,
        planStorageMode: normalizePlanStorageMode(existing.planStorageMode),
        guidedPlannerRole: normalizeGuidedPlannerRole(existing.guidedPlannerRole),
        guidedExecutionMode: normalizeGuidedExecutionMode(existing.guidedExecutionMode),
        guidedLeadForkSource:
          typeof existing.guidedLeadForkSource === 'boolean' ? existing.guidedLeadForkSource : true,
        guidedSmallChangeSkipTester:
          typeof existing.guidedSmallChangeSkipTester === 'boolean'
            ? existing.guidedSmallChangeSkipTester
            : true,
        guidedSettledIdleTimeoutSec: normalizeGuidedSettledIdleTimeoutSec(
          existing.guidedSettledIdleTimeoutSec
        ),
        updatedAt: existing.updatedAt ?? 0
      }
    }
    return {
      projectId,
      defaultExecutionMode: 'confirm',
      costProfile: 'balanced',
      enableDeterministicGate: true,
      tokenBudgetSoftLimit: null,
      maxReviewRounds: DEFAULT_MAX_REVIEW_ROUNDS,
      verifyCommandAllowPrefixes: [],
      verifyCommandTimeoutSec: DEFAULT_VERIFY_COMMAND_TIMEOUT_SEC,
      leadPostEditInstruction: null,
      finalGateCommands: [],
      mergeSameCapabilityInEco: true,
      singleImplementer: true,
      planStorageMode: 'repo_and_db',
      guidedPlannerRole: 'implementer',
      guidedExecutionMode: 'auto',
      guidedLeadForkSource: true,
      guidedSmallChangeSkipTester: true,
      guidedSettledIdleTimeoutSec: DEFAULT_GUIDED_SETTLED_IDLE_TIMEOUT_SEC,
      updatedAt: 0
    }
  }

  upsertProjectSettings(input: UpdateTeamProjectSettingsInput): TeamProjectSettings {
    const existing = this.getProjectSettings(input.projectId)
    const nextMaxRounds =
      typeof input.maxReviewRounds === 'number' && Number.isFinite(input.maxReviewRounds)
        ? Math.max(1, Math.min(6, Math.round(input.maxReviewRounds)))
        : existing.maxReviewRounds
    const nextBudget =
      input.tokenBudgetSoftLimit !== undefined
        ? input.tokenBudgetSoftLimit !== null && Number.isFinite(input.tokenBudgetSoftLimit)
          ? Math.max(10_000, Math.round(input.tokenBudgetSoftLimit))
          : null
        : existing.tokenBudgetSoftLimit
    const next: TeamProjectSettings = {
      projectId: input.projectId,
      defaultExecutionMode: input.defaultExecutionMode ?? existing.defaultExecutionMode,
      costProfile: input.costProfile === 'max' ? 'max' : input.costProfile === 'eco' ? 'balanced' : (input.costProfile ?? existing.costProfile),
      enableDeterministicGate:
        input.enableDeterministicGate !== undefined
          ? input.enableDeterministicGate
          : existing.enableDeterministicGate,
      tokenBudgetSoftLimit: nextBudget,
      maxReviewRounds: nextMaxRounds,
      verifyCommandAllowPrefixes:
        input.verifyCommandAllowPrefixes !== undefined
          ? normalizeVerifyCommandAllowPrefixes(input.verifyCommandAllowPrefixes)
          : existing.verifyCommandAllowPrefixes,
      verifyCommandTimeoutSec:
        input.verifyCommandTimeoutSec !== undefined
          ? normalizeVerifyCommandTimeoutSec(input.verifyCommandTimeoutSec)
          : existing.verifyCommandTimeoutSec,
      leadPostEditInstruction:
        input.leadPostEditInstruction !== undefined
          ? normalizeLeadPostEditInstruction(input.leadPostEditInstruction)
          : existing.leadPostEditInstruction,
      finalGateCommands:
        input.finalGateCommands !== undefined
          ? normalizeFinalGateCommands(input.finalGateCommands)
          : existing.finalGateCommands,
      mergeSameCapabilityInEco:
        input.mergeSameCapabilityInEco !== undefined
          ? Boolean(input.mergeSameCapabilityInEco)
          : existing.mergeSameCapabilityInEco,
      singleImplementer:
        input.singleImplementer !== undefined
          ? Boolean(input.singleImplementer)
          : existing.singleImplementer,
      planStorageMode:
        input.planStorageMode !== undefined
          ? normalizePlanStorageMode(input.planStorageMode)
          : existing.planStorageMode,
      guidedPlannerRole:
        input.guidedPlannerRole !== undefined
          ? normalizeGuidedPlannerRole(input.guidedPlannerRole)
          : existing.guidedPlannerRole,
      guidedExecutionMode:
        input.guidedExecutionMode !== undefined
          ? normalizeGuidedExecutionMode(input.guidedExecutionMode)
          : existing.guidedExecutionMode,
      guidedLeadForkSource:
        input.guidedLeadForkSource !== undefined
          ? Boolean(input.guidedLeadForkSource)
          : existing.guidedLeadForkSource,
      guidedSmallChangeSkipTester:
        input.guidedSmallChangeSkipTester !== undefined
          ? Boolean(input.guidedSmallChangeSkipTester)
          : existing.guidedSmallChangeSkipTester,
      guidedSettledIdleTimeoutSec:
        input.guidedSettledIdleTimeoutSec !== undefined
          ? normalizeGuidedSettledIdleTimeoutSec(input.guidedSettledIdleTimeoutSec)
          : existing.guidedSettledIdleTimeoutSec,
      updatedAt: Date.now()
    }
    this.state.projectSettings = [
      ...this.state.projectSettings.filter((s) => s.projectId !== input.projectId),
      next
    ]
    this.persist()
    return next
  }

  listRoleConfigs(projectId: string): TeamRoleConfig[] {
    return this.state.roleConfigs.filter((c) => c.projectId === projectId)
  }

  getRoleConfig(projectId: string, roleKey: string): TeamRoleConfig | null {
    return (
      this.state.roleConfigs.find((c) => c.projectId === projectId && c.roleKey === roleKey) ??
      null
    )
  }

  upsertRoleConfig(input: UpsertTeamRoleConfigInput): TeamRoleConfig {
    const existing = this.getRoleConfig(input.projectId, input.roleKey)
    const next: TeamRoleConfig = {
      projectId: input.projectId,
      roleKey: input.roleKey,
      teamSlot: input.teamSlot ?? existing?.teamSlot ?? inferDefaultTeamRoleSlot(input.roleKey),
      effort: input.effort !== undefined ? input.effort : (existing?.effort ?? null),
      writeScope:
        input.writeScope !== undefined
          ? input.writeScope.trim()
          : (existing?.writeScope ?? inferDefaultWriteScope(input.roleKey)),
      approvalPolicy: input.approvalPolicy ?? existing?.approvalPolicy ?? 'gate_high_risk',
      enabledForTeam: input.enabledForTeam ?? existing?.enabledForTeam ?? true,
      updatedAt: Date.now()
    }
    this.state.roleConfigs = [
      ...this.state.roleConfigs.filter(
        (c) => !(c.projectId === input.projectId && c.roleKey === input.roleKey)
      ),
      next
    ]
    this.persist()
    return next
  }

  deleteRoleConfig(projectId: string, roleKey: string): boolean {
    const next = this.state.roleConfigs.filter(
      (c) => !(c.projectId === projectId && c.roleKey === roleKey)
    )
    if (next.length === this.state.roleConfigs.length) return false
    this.state.roleConfigs = next
    this.persist()
    return true
  }

  listRuns(projectId?: string | null, sourceThreadId?: string | null): TeamRunRecord[] {
    return this.state.runs
      .filter((r) => {
        if (projectId && r.projectId !== projectId) return false
        if (sourceThreadId && r.sourceThreadId !== sourceThreadId) return false
        return true
      })
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }

  getRun(runId: string): TeamRunRecord | null {
    return this.state.runs.find((r) => r.id === runId) ?? null
  }

  saveRun(run: TeamRunRecord): TeamRunRecord {
    const updated: TeamRunRecord = { ...run, updatedAt: Date.now() }
    const rest = this.state.runs.filter((r) => r.id !== run.id)
    this.state.runs = [updated, ...rest]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_STORED_RUNS)
    this.persist()
    return updated
  }

  deleteRun(runId: string): TeamRunRecord | null {
    const existing = this.getRun(runId)
    if (!existing) return null
    this.state.runs = this.state.runs.filter((r) => r.id !== runId)
    this.persist()
    return existing
  }

  listChangeLogs(projectId?: string | null): ProjectChangeLogRecord[] {
    return this.state.changeLogs
      .filter((entry) => (!projectId ? true : entry.projectId === projectId))
      .sort((a, b) => b.completedAt - a.completedAt)
  }

  addChangeLog(entry: ProjectChangeLogRecord): ProjectChangeLogRecord {
    const rest = this.state.changeLogs.filter((c) => c.id !== entry.id)
    this.state.changeLogs = [entry, ...rest]
      .sort((a, b) => b.completedAt - a.completedAt)
      .slice(0, MAX_STORED_CHANGELOGS)
    this.persist()
    return entry
  }

  /**
   * On app restart, gracefully mark any previously mid-flight runs as paused/failed
   * so the UI never gets stuck in an unrecoverable "running" spinner.
   */
  recoverStaleRuns(): void {
    let changed = false
    const now = Date.now()
    this.state.runs = this.state.runs.map((run) => {
      if (run.workflowMode && run.wfCheckpoint) {
        if (
          run.status === 'planning' ||
          run.status === 'running' ||
          run.status === 'awaiting_approval' ||
          run.status === 'awaiting_manual'
        ) {
          changed = true
          // These gates only wait for the user (no live CLI turn behind them), so they survive restarts
          const durableGate =
            [run.pendingApproval, ...(run.approvalQueue ?? [])].find(
              (a) => a?.kind === 'wf_pause' || a?.kind === 'do_plan_gate'
            ) ?? null
          return {
            ...run,
            status: durableGate ? 'awaiting_approval' : 'awaiting_run',
            pendingApproval: durableGate,
            approvalQueue: [],
            wfQuestion: null,
            ...(run.guidedTestCases?.status === 'writing'
              ? {
                  guidedTestCases: {
                    ...run.guidedTestCases,
                    status: 'failed' as const,
                    error: '应用重启导致测试计划编写中断'
                  }
                }
              : {}),
            error: durableGate ? run.error : '应用已重启，可点击「启动执行」从中断处继续',
            steps: run.steps.map((step) =>
              step.status !== 'completed' && step.status !== 'skipped'
                ? {
                    ...step,
                    status: 'pending' as const,
                    manualKind: undefined,
                    manualInstruction: undefined
                  }
                : step
            ),
            updatedAt: now
          }
        }
        return run
      }
      if (
        run.status === 'planning' ||
        run.status === 'running' ||
        run.status === 'awaiting_approval'
      ) {
        changed = true
        return {
          ...run,
          status: run.status === 'planning' ? 'failed' : 'awaiting_run',
          pendingApproval: null,
          ...(run.guidedTestCases?.status === 'writing'
            ? {
                guidedTestCases: {
                  ...run.guidedTestCases,
                  status: 'failed' as const,
                  error: '应用重启导致测试用例编写中断，可重试或跳过'
                }
              }
            : {}),
          error:
            run.status === 'planning'
              ? '应用重启导致规划中断，可重新发起 /team 规划'
              : '应用已重启，可重新点击「启动执行」继续未完成步骤',
          steps: run.steps.map((step) =>
            step.status === 'running' ||
            step.status === 'queued' ||
            step.status === 'awaiting_approval'
              ? { ...step, status: 'pending' }
              : step
          ),
          updatedAt: now
        }
      }
      return run
    })
    if (changed) {
      this.persist()
    }
  }
}
