import { create } from 'zustand'
import type { ProjectRoleRecord } from '@aidevlib/agent-chat-engine'
import { useWorkbenchStore } from './workbench-store'
import { useWorkStore } from './work-store'
import { showToast } from '@/components/ui/toast'
import type {
  CompleteTeamManualStepInput,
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
  StartWorkflowRunInput,
  SwitchTeamStepModelInput,
  TeamProjectSettings,
  TeamRoleConfig,
  TeamRunRecord,
  TeamStreamEvent,
  UpdateTeamProjectSettingsInput,
  UpdateTeamStepPatch,
  UpsertTeamRoleConfigInput
} from '../../../shared/ipc-contract'

export type TeamDetailTab = 'plan' | 'board' | 'delivery'

interface TeamState {
  projectSettingsByProject: Record<string, TeamProjectSettings>
  roleConfigsByProject: Record<string, TeamRoleConfig[]>
  runsById: Record<string, TeamRunRecord>
  runIdsByProject: Record<string, string[]>
  changeLogsByProject: Record<string, ProjectChangeLogRecord[]>
  allChangeLogs: ProjectChangeLogRecord[]
  activeDetailRunId: string | null
  activeDetailTab: TeamDetailTab
  pendingFocusNoticeId: string | null
  loadingByProject: Record<string, boolean>

  subscribeTeamEvents: () => () => void
  handleTeamEvent: (event: TeamStreamEvent) => void
  loadAllTeamRuns: () => Promise<void>
  loadProjectTeamData: (projectId: string | null) => Promise<void>
  updateTeamProjectSettings: (
    input: UpdateTeamProjectSettingsInput
  ) => Promise<TeamProjectSettings>
  upsertTeamRoleConfig: (input: UpsertTeamRoleConfigInput) => Promise<TeamRoleConfig>
  applyDefaultTeamPreset: (projectId: string) => Promise<{
    roles: ProjectRoleRecord[]
    configs: TeamRoleConfig[]
  }>
  startTeamPlanning: (input: StartTeamPlanningInput) => Promise<TeamRunRecord>
  startTriadAutopilot: (input: StartTriadAutopilotInput) => Promise<TeamRunRecord>
  startGuidedDev: (input: StartGuidedDevInput) => Promise<TeamRunRecord>
  startWorkflowRun: (input: StartWorkflowRunInput) => Promise<TeamRunRecord>
  reviseGuidedPlan: (input: ReviseGuidedPlanInput) => Promise<TeamRunRecord | null>
  startGuidedPlanRun: (input: StartGuidedPlanRunInput) => Promise<TeamRunRecord>
  respondGuidedTestCases: (input: RespondGuidedTestCasesInput) => Promise<TeamRunRecord | null>
  resolveTriadBlocker: (input: ResolveTriadBlockerInput) => Promise<TeamRunRecord | null>
  updateTeamPlanStep: (
    runId: string,
    stepId: string,
    patch: UpdateTeamStepPatch
  ) => Promise<TeamRunRecord | null>
  switchTeamStepModel: (input: SwitchTeamStepModelInput) => Promise<TeamRunRecord | null>
  postTeamBoardMessage: (input: PostTeamBoardMessageInput) => Promise<TeamRunRecord | null>
  approveAndRunTeamPlan: (runId: string) => Promise<TeamRunRecord | null>
  cancelTeamRun: (runId: string) => Promise<TeamRunRecord | null>
  deleteTeamRun: (runId: string) => Promise<void>
  resolveTeamApproval: (input: ResolveTeamApprovalInput) => Promise<boolean>
  completeTeamManualStep: (input: CompleteTeamManualStepInput) => Promise<TeamRunRecord | null>
  requestTeamRunAdvice: (runId: string) => Promise<TeamRunRecord | null>
  recordQuickDelivery: (input: RecordQuickDeliveryInput) => Promise<RecordQuickDeliveryResult>
  openTeamRunDetail: (runId: string, tab?: TeamDetailTab) => void
  setActiveDetailTab: (tab: TeamDetailTab) => void
  closeTeamRunDetail: () => void
  clearPendingFocusNotice: () => void
}

function mergeRunIntoState(
  state: Pick<TeamState, 'runsById' | 'runIdsByProject'>,
  run: TeamRunRecord
): Pick<TeamState, 'runsById' | 'runIdsByProject'> {
  const nextRunsById: Record<string, TeamRunRecord> = {
    ...state.runsById,
    [run.id]: run
  }
  const existingIds = state.runIdsByProject[run.projectId] ?? []
  const mergedIds = Array.from(new Set([run.id, ...existingIds])).sort((a, b) => {
    const ra = nextRunsById[a]
    const rb = nextRunsById[b]
    return (rb?.updatedAt ?? 0) - (ra?.updatedAt ?? 0)
  })
  return {
    runsById: nextRunsById,
    runIdsByProject: {
      ...state.runIdsByProject,
      [run.projectId]: mergedIds
    }
  }
}

function mergeChangeLogList(
  existing: readonly ProjectChangeLogRecord[],
  incoming: ProjectChangeLogRecord
): ProjectChangeLogRecord[] {
  const filtered = existing.filter((item) => item.id !== incoming.id)
  return [incoming, ...filtered].sort((a, b) => b.completedAt - a.completedAt)
}

export function isTeamRunActiveStatus(status: TeamRunRecord['status']): boolean {
  return (
    status === 'planning' ||
    status === 'running' ||
    status === 'awaiting_approval' ||
    status === 'awaiting_manual'
  )
}

export function isTeamRunAttentionStatus(status: TeamRunRecord['status']): boolean {
  return status === 'awaiting_approval' || status === 'awaiting_manual'
}

export const useTeamStore = create<TeamState>((set, get) => ({
  projectSettingsByProject: {},
  roleConfigsByProject: {},
  runsById: {},
  runIdsByProject: {},
  changeLogsByProject: {},
  allChangeLogs: [],
  activeDetailRunId: null,
  activeDetailTab: 'plan',
  pendingFocusNoticeId: null,
  loadingByProject: {},

  subscribeTeamEvents: () => {
    return window.workbenchApi.onTeamEvent((event) => {
      get().handleTeamEvent(event)
    })
  },

  handleTeamEvent: (event) => {
    if (event.type === 'team.focus_run') {
      const ws = useWorkbenchStore.getState()
      if (event.threadId) {
        ws.dismissCoveringOverlays()
        useWorkStore.getState().openWorkItemDetail(null)
        get().closeTeamRunDetail()
        set({ pendingFocusNoticeId: event.noticeId ?? null })
        void ws.selectThread(event.threadId)
        return
      }
      // Clicked a system notification for a run without source thread: clear covering dialogs then open run detail
      useWorkbenchStore.setState({
        settingsOpen: false,
        searchDialogOpen: false,
        createPrototypeDialogOpen: false,
        createPrototypeTargetProjectId: null
      })
      useWorkStore.getState().openWorkItemDetail(null)
      get().openTeamRunDetail(event.runId, 'plan')
      return
    }
    if (event.type === 'team.notice_posted') {
      const ws = useWorkbenchStore.getState()
      const viewingSource = Boolean(
        event.sourceThreadId && ws.activeThreadId === event.sourceThreadId
      )
      if (event.sourceThreadId && !viewingSource && event.kind !== 'blocking') {
        ws.markThreadUnread(
          event.sourceThreadId,
          event.kind === 'failure' ? 'failed' : 'completed'
        )
      }
      if (!viewingSource) {
        const toastKind =
          event.kind === 'blocking'
            ? 'warning'
            : event.kind === 'failure'
              ? 'error'
              : 'success'
        const durationMs = event.kind === 'completion' ? 5000 : 8000
        showToast(event.body ? `${event.title} · ${event.body}` : event.title, toastKind, {
          durationMs,
          action: {
            label: '查看',
            onClick: () => {
              const store = useWorkbenchStore.getState()
              if (event.sourceThreadId) {
                store.dismissCoveringOverlays()
                useWorkStore.getState().openWorkItemDetail(null)
                get().closeTeamRunDetail()
                set({ pendingFocusNoticeId: event.noticeId })
                void store.selectThread(event.sourceThreadId)
              } else {
                useWorkbenchStore.setState({
                  settingsOpen: false,
                  searchDialogOpen: false,
                  createPrototypeDialogOpen: false,
                  createPrototypeTargetProjectId: null
                })
                useWorkStore.getState().openWorkItemDetail(null)
                get().openTeamRunDetail(event.runId, 'plan')
              }
            }
          }
        })
      }
      return
    }
    if (event.type === 'team.run_updated') {
      set((state) => mergeRunIntoState(state, event.run))
      return
    }
    if (event.type === 'team.run_deleted') {
      set((state) => {
        const nextRunsById = { ...state.runsById }
        delete nextRunsById[event.runId]
        const prevIds = state.runIdsByProject[event.projectId] ?? []
        return {
          runsById: nextRunsById,
          runIdsByProject: {
            ...state.runIdsByProject,
            [event.projectId]: prevIds.filter((id) => id !== event.runId)
          },
          activeDetailRunId: state.activeDetailRunId === event.runId ? null : state.activeDetailRunId
        }
      })
      return
    }
    if (event.type === 'team.roles_updated') {
      set((state) => ({
        roleConfigsByProject: {
          ...state.roleConfigsByProject,
          [event.projectId]: event.configs
        }
      }))
      return
    }
    if (event.type === 'team.project_settings_updated') {
      set((state) => ({
        projectSettingsByProject: {
          ...state.projectSettingsByProject,
          [event.settings.projectId]: event.settings
        }
      }))
      return
    }
    if (event.type === 'team.changelog_added') {
      set((state) => {
        const pid = event.entry.projectId
        const projectLogs = state.changeLogsByProject[pid] ?? []
        return {
          changeLogsByProject: {
            ...state.changeLogsByProject,
            [pid]: mergeChangeLogList(projectLogs, event.entry)
          },
          allChangeLogs: mergeChangeLogList(state.allChangeLogs, event.entry)
        }
      })
    }
  },

  loadAllTeamRuns: async () => {
    const [runs, changeLogs] = await Promise.all([
      window.workbenchApi.listTeamRuns(),
      window.workbenchApi.listProjectChangeLogs()
    ])
    set((state) => {
      const nextRunsById = { ...state.runsById }
      const nextRunIdsByProject: Record<string, string[]> = {}
      for (const run of runs) {
        nextRunsById[run.id] = run
        const list = nextRunIdsByProject[run.projectId] ?? []
        list.push(run.id)
        nextRunIdsByProject[run.projectId] = list
      }
      for (const pid of Object.keys(nextRunIdsByProject)) {
        nextRunIdsByProject[pid]!.sort(
          (a, b) => (nextRunsById[b]?.updatedAt ?? 0) - (nextRunsById[a]?.updatedAt ?? 0)
        )
      }
      const nextLogsByProject: Record<string, ProjectChangeLogRecord[]> = {}
      for (const log of changeLogs) {
        const list = nextLogsByProject[log.projectId] ?? []
        list.push(log)
        nextLogsByProject[log.projectId] = list
      }
      return {
        runsById: nextRunsById,
        runIdsByProject: { ...state.runIdsByProject, ...nextRunIdsByProject },
        changeLogsByProject: { ...state.changeLogsByProject, ...nextLogsByProject },
        allChangeLogs: [...changeLogs].sort((a, b) => b.completedAt - a.completedAt)
      }
    })
  },

  loadProjectTeamData: async (projectId) => {
    if (!projectId) {
      const changeLogs = await window.workbenchApi.listProjectChangeLogs()
      set({ allChangeLogs: [...changeLogs].sort((a, b) => b.completedAt - a.completedAt) })
      return
    }
    set((state) => ({
      loadingByProject: { ...state.loadingByProject, [projectId]: true }
    }))
    try {
      const [settings, configs, runs, changeLogs] = await Promise.all([
        window.workbenchApi.getTeamProjectSettings(projectId),
        window.workbenchApi.listTeamRoleConfigs(projectId),
        window.workbenchApi.listTeamRuns(projectId),
        window.workbenchApi.listProjectChangeLogs(projectId)
      ])
      set((state) => {
        const nextRunsById = { ...state.runsById }
        for (const run of runs) {
          nextRunsById[run.id] = run
        }
        const sortedIds = runs
          .slice()
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .map((r) => r.id)
        return {
          projectSettingsByProject: {
            ...state.projectSettingsByProject,
            [projectId]: settings
          },
          roleConfigsByProject: {
            ...state.roleConfigsByProject,
            [projectId]: configs
          },
          runsById: nextRunsById,
          runIdsByProject: {
            ...state.runIdsByProject,
            [projectId]: sortedIds
          },
          changeLogsByProject: {
            ...state.changeLogsByProject,
            [projectId]: [...changeLogs].sort((a, b) => b.completedAt - a.completedAt)
          },
          loadingByProject: { ...state.loadingByProject, [projectId]: false }
        }
      })
    } catch {
      set((state) => ({
        loadingByProject: { ...state.loadingByProject, [projectId]: false }
      }))
    }
  },

  updateTeamProjectSettings: async (input) => {
    const saved = await window.workbenchApi.updateTeamProjectSettings(input)
    set((state) => ({
      projectSettingsByProject: {
        ...state.projectSettingsByProject,
        [saved.projectId]: saved
      }
    }))
    return saved
  },

  upsertTeamRoleConfig: async (input) => {
    const saved = await window.workbenchApi.upsertTeamRoleConfig(input)
    set((state) => {
      const current = state.roleConfigsByProject[input.projectId] ?? []
      const next = [...current.filter((c) => c.roleKey !== saved.roleKey), saved]
      return {
        roleConfigsByProject: {
          ...state.roleConfigsByProject,
          [input.projectId]: next
        }
      }
    })
    return saved
  },

  applyDefaultTeamPreset: async (projectId) => {
    const result = await window.workbenchApi.applyDefaultTeamPreset(projectId)
    set((state) => ({
      roleConfigsByProject: {
        ...state.roleConfigsByProject,
        [projectId]: result.configs
      }
    }))
    return result
  },

  startTeamPlanning: async (input) => {
    const run = await window.workbenchApi.startTeamPlanning(input)
    set((state) => mergeRunIntoState(state, run))
    return run
  },

  startTriadAutopilot: async (input) => {
    const run = await window.workbenchApi.startTriadAutopilot(input)
    set((state) => mergeRunIntoState(state, run))
    return run
  },

  startGuidedDev: async (input) => {
    const run = await window.workbenchApi.startGuidedDev(input)
    set((state) => mergeRunIntoState(state, run))
    return run
  },

  startWorkflowRun: async (input) => {
    const run = await window.workbenchApi.startWorkflowRun(input)
    set((state) => mergeRunIntoState(state, run))
    return run
  },

  reviseGuidedPlan: async (input) => {
    const updated = await window.workbenchApi.reviseGuidedPlan(input)
    if (updated) {
      set((state) => mergeRunIntoState(state, updated))
    }
    return updated
  },

  startGuidedPlanRun: async (input) => {
    const run = await window.workbenchApi.startGuidedPlanRun(input)
    set((state) => mergeRunIntoState(state, run))
    return run
  },

  respondGuidedTestCases: async (input) => {
    const updated = await window.workbenchApi.respondGuidedTestCases(input)
    if (updated) {
      set((state) => mergeRunIntoState(state, updated))
    }
    return updated
  },

  resolveTriadBlocker: async (input) => {
    const updated = await window.workbenchApi.resolveTriadBlocker(input)
    if (updated) {
      set((state) => mergeRunIntoState(state, updated))
    }
    return updated
  },

  updateTeamPlanStep: async (runId, stepId, patch) => {
    const updated = await window.workbenchApi.updateTeamPlanStep(runId, stepId, patch)
    if (updated) {
      set((state) => mergeRunIntoState(state, updated))
    }
    return updated
  },

  switchTeamStepModel: async (input) => {
    const updated = await window.workbenchApi.switchTeamStepModel(input)
    if (updated) {
      set((state) => mergeRunIntoState(state, updated))
    }
    return updated
  },

  postTeamBoardMessage: async (input) => {
    const updated = await window.workbenchApi.postTeamBoardMessage(input)
    if (updated) {
      set((state) => mergeRunIntoState(state, updated))
    }
    return updated
  },

  approveAndRunTeamPlan: async (runId) => {
    const updated = await window.workbenchApi.approveAndRunTeamPlan(runId)
    if (updated) {
      set((state) => mergeRunIntoState(state, updated))
    }
    return updated
  },

  cancelTeamRun: async (runId) => {
    const updated = await window.workbenchApi.cancelTeamRun(runId)
    if (updated) {
      set((state) => mergeRunIntoState(state, updated))
    }
    return updated
  },

  deleteTeamRun: async (runId) => {
    const existing = get().runsById[runId]
    await window.workbenchApi.deleteTeamRun(runId)
    if (existing) {
      get().handleTeamEvent({
        type: 'team.run_deleted',
        projectId: existing.projectId,
        runId
      })
    }
  },

  resolveTeamApproval: async (input) => {
    return window.workbenchApi.resolveTeamApproval(input)
  },

  completeTeamManualStep: async (input) => {
    const updated = await window.workbenchApi.completeTeamManualStep(input)
    if (updated) {
      set((state) => mergeRunIntoState(state, updated))
    }
    return updated
  },

  requestTeamRunAdvice: async (runId) => {
    const updated = await window.workbenchApi.requestTeamRunAdvice(runId)
    if (updated) {
      set((state) => mergeRunIntoState(state, updated))
    }
    return updated
  },

  recordQuickDelivery: async (input) => {
    const res = await window.workbenchApi.recordQuickDelivery(input)
    set((state) => {
      const existingProj = state.changeLogsByProject[input.projectId] ?? []
      return {
        changeLogsByProject: {
          ...state.changeLogsByProject,
          [input.projectId]: mergeChangeLogList(existingProj, res.changeLog)
        },
        allChangeLogs: mergeChangeLogList(state.allChangeLogs, res.changeLog)
      }
    })
    return res
  },

  openTeamRunDetail: (runId, tab) => {
    set((state) => ({
      activeDetailRunId: runId,
      activeDetailTab: tab ?? state.activeDetailTab
    }))
  },

  setActiveDetailTab: (tab) => {
    set({ activeDetailTab: tab })
  },

  closeTeamRunDetail: () => {
    set({ activeDetailRunId: null })
  },

  clearPendingFocusNotice: () => {
    set({ pendingFocusNoticeId: null })
  }
}))
