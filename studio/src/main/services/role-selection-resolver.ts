import type {
  EffortLevel,
  ProjectRoleAssigneeType,
  ProjectRoleRecord,
  ProviderId
} from '@aidevlib/agent-chat-engine'
import type {
  TeamApprovalPolicy,
  TeamRoleConfig,
  TeamRoleSlot,
  WorkExecutionMode
} from '../../shared/ipc-contract'
import { inferDefaultTeamRoleSlot, inferDefaultWriteScope } from './team-collab-store'

export interface EffectiveProjectRole {
  id: string
  roleKey: string
  name: string
  assigneeType: ProjectRoleAssigneeType
  enabled: boolean
  teamSlot: TeamRoleSlot
  provider: ProviderId | undefined
  modelId: string | null
  effort: EffortLevel | null
  writeScope: string
  approvalPolicy: TeamApprovalPolicy
  responsibilitiesMd: string
  enabledForTeam: boolean
}

export interface ProjectPreferenceSnapshot {
  provider?: ProviderId
  modelId?: string | null
  effort?: EffortLevel | null
}

/**
 * Resolves effective project roles by merging SQLite `project_roles` with
 * TeamCollabStore `roleConfigs` and project/app default fallbacks.
 * Roles with explicit `TeamRoleConfig` are ordered ahead of name-inferred roles.
 */
export function resolveEffectiveRolesForProject(args: {
  roles: readonly ProjectRoleRecord[]
  roleConfigs: readonly TeamRoleConfig[]
  defaultProvider?: ProviderId
  projectPref?: ProjectPreferenceSnapshot | null
}): EffectiveProjectRole[] {
  const { roles, roleConfigs, defaultProvider, projectPref } = args
  if (roles.length === 0) return []

  const configs = new Map(roleConfigs.map((c) => [c.roleKey, c]))
  const ordered = [...roles].sort(
    (a, b) => Number(!configs.has(a.roleKey)) - Number(!configs.has(b.roleKey))
  )

  return ordered.map((role) => {
    const cfg = configs.get(role.roleKey)
    const provider = role.provider ?? defaultProvider ?? projectPref?.provider
    const modelId = role.modelId ?? (role.provider ? null : (projectPref?.modelId ?? null))
    const effort: EffortLevel | null = cfg?.effort ?? projectPref?.effort ?? 'high'
    return {
      id: role.id,
      roleKey: role.roleKey,
      name: role.name,
      assigneeType: role.assigneeType,
      enabled: role.enabled,
      teamSlot: cfg?.teamSlot ?? inferDefaultTeamRoleSlot(role.roleKey, role.name),
      provider,
      modelId,
      effort,
      writeScope: cfg?.writeScope ?? inferDefaultWriteScope(role.roleKey, role.name),
      approvalPolicy: cfg?.approvalPolicy ?? 'gate_high_risk',
      responsibilitiesMd: role.responsibilitiesMd,
      enabledForTeam: cfg ? cfg.enabledForTeam : role.enabled
    }
  })
}

export interface ResolvedWorkItemRoleSelection {
  provider?: ProviderId
  modelId?: string | null
  effort?: EffortLevel | null
  matchedRole: EffectiveProjectRole | null
}

/**
 * Resolves the effective CLI / model / effort for single work-item execution
 * (`/spec`, `/do`, `/fix`, Kanban launch, reject rework, etc.):
 * 1. Explicit caller `provider` override
 * 2. Bound `assigneeRoleId` (enabled bot role)
 * 3. Mode-based project role slot (`coordinator` for spec/plan/preflight, `implementer` otherwise)
 * 4. Caller fallback (`fallbackProvider/ModelId/Effort`) -> `projectPref` / `defaultProvider`
 */
export function resolveWorkItemRoleSelection(args: {
  explicitProvider?: ProviderId
  explicitModelId?: string | null
  explicitEffort?: EffortLevel | null
  fallbackProvider?: ProviderId
  fallbackModelId?: string | null
  fallbackEffort?: EffortLevel | null
  assigneeRoleId?: string | null
  mode: WorkExecutionMode
  isSlashSpecDraft?: boolean
  roles: readonly ProjectRoleRecord[]
  roleConfigs: readonly TeamRoleConfig[]
  defaultProvider?: ProviderId
  projectPref?: ProjectPreferenceSnapshot | null
}): ResolvedWorkItemRoleSelection {
  const {
    explicitProvider,
    explicitModelId,
    explicitEffort,
    fallbackProvider,
    fallbackModelId,
    fallbackEffort,
    assigneeRoleId,
    mode,
    isSlashSpecDraft,
    roles,
    roleConfigs,
    defaultProvider,
    projectPref
  } = args

  if (explicitProvider !== undefined) {
    return {
      provider: explicitProvider,
      ...(explicitModelId !== undefined ? { modelId: explicitModelId } : {}),
      ...(explicitEffort !== undefined ? { effort: explicitEffort } : {}),
      matchedRole: null
    }
  }

  const effectiveRoles = resolveEffectiveRolesForProject({
    roles,
    roleConfigs,
    defaultProvider,
    projectPref
  })

  if (assigneeRoleId) {
    const bound = effectiveRoles.find(
      (r) => r.id === assigneeRoleId && r.enabled && r.assigneeType === 'bot'
    )
    if (bound) {
      return {
        provider: bound.provider,
        modelId: bound.modelId,
        effort: bound.effort,
        matchedRole: bound
      }
    }
  }

  const targetSlot: TeamRoleSlot =
    mode === 'decompose_plan' || mode === 'plan_preflight' || isSlashSpecDraft
      ? 'coordinator'
      : 'implementer'

  const slotMatched =
    effectiveRoles.find(
      (r) =>
        r.enabled &&
        r.enabledForTeam &&
        r.assigneeType === 'bot' &&
        r.teamSlot === targetSlot
    ) ??
    effectiveRoles.find(
      (r) => r.enabled && r.assigneeType === 'bot' && r.teamSlot === targetSlot
    )

  if (slotMatched) {
    return {
      provider: slotMatched.provider,
      modelId: slotMatched.modelId,
      effort: slotMatched.effort,
      matchedRole: slotMatched
    }
  }

  if (fallbackProvider !== undefined) {
    return {
      provider: fallbackProvider,
      modelId: fallbackModelId ?? null,
      effort: fallbackEffort ?? null,
      matchedRole: null
    }
  }

  const resolvedProvider = projectPref?.provider ?? defaultProvider
  if (resolvedProvider !== undefined) {
    return {
      provider: resolvedProvider,
      modelId:
        fallbackModelId !== undefined ? fallbackModelId : (projectPref?.modelId ?? null),
      effort:
        fallbackEffort !== undefined ? fallbackEffort : (projectPref?.effort ?? null),
      matchedRole: null
    }
  }

  return {
    ...(explicitModelId !== undefined
      ? { modelId: explicitModelId }
      : fallbackModelId !== undefined
        ? { modelId: fallbackModelId }
        : {}),
    ...(explicitEffort !== undefined
      ? { effort: explicitEffort }
      : fallbackEffort !== undefined
        ? { effort: fallbackEffort }
        : {}),
    matchedRole: null
  }
}
