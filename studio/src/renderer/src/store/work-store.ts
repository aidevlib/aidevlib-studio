import { create } from 'zustand'
import type {
  CreateWorkItemInput,
  CreateWorkItemStepInput,
  PlanRecord,
  ReorderWorkItemEntry,
  UpdateWorkItemPatch,
  UpdateWorkItemStepPatch,
  WorkItemKind,
  WorkItemRecord,
  WorkItemStatus,
  WorkItemStepRecord
} from '@aidevlib/agent-chat-engine'
import type {
  AcceptWorkItemInput,
  AcceptWorkItemResult,
  LaunchWorkItemExecutionInput,
  LaunchWorkItemExecutionResult,
  PlanSyncResult,
  RejectWorkItemInput,
  WorkSyncEvent
} from '@shared/ipc-contract'
import { useWorkbenchStore } from './workbench-store'
import { showToast } from '@/components/ui/toast'

export interface CreateWorkItemDialogState {
  open: boolean
  defaultKind: WorkItemKind
  defaultPlanId?: string | null
  defaultStatus?: WorkItemStatus
}

export interface ConcurrentWorkConflict {
  pendingInput: LaunchWorkItemExecutionInput
  runningItem: WorkItemRecord
  pendingOpenIn?: 'copilot' | 'main_chat'
}

export interface WorkStoreState {
  projectId: string | null
  plans: PlanRecord[]
  workItems: WorkItemRecord[]
  loading: boolean
  selectedPlanId: string | null
  detailWorkItemId: string | null
  createDialogState: CreateWorkItemDialogState
  concurrentConflict: ConcurrentWorkConflict | null
  launchingWorkItemIds: Record<string, boolean>

  // Lifecycle & subscriptions
  loadProjectWork: (projectId: string | null) => Promise<void>
  subscribeWorkEvents: () => () => void

  // View selection & shared overlays
  setSelectedPlanId: (planId: string | null) => void
  openWorkItemDetail: (id: string | null) => void
  openCreateDialog: (opts?: {
    kind?: WorkItemKind
    planId?: string | null
    status?: WorkItemStatus
  }) => void
  closeCreateDialog: () => void

  // CRUD actions
  createWorkItem: (input: CreateWorkItemInput) => Promise<WorkItemRecord>
  updateWorkItem: (
    workItemId: string,
    patch: UpdateWorkItemPatch
  ) => Promise<WorkItemRecord | null>
  deleteWorkItem: (workItemId: string) => Promise<void>
  reorderWorkItems: (updates: ReorderWorkItemEntry[]) => Promise<WorkItemRecord[]>
  createStep: (input: CreateWorkItemStepInput) => Promise<WorkItemStepRecord>
  toggleStep: (
    workItemId: string,
    stepId: string,
    isDone?: boolean
  ) => Promise<WorkItemStepRecord | null>
  updateStep: (
    workItemId: string,
    stepId: string,
    patch: UpdateWorkItemStepPatch
  ) => Promise<WorkItemStepRecord | null>
  deleteStep: (workItemId: string, stepId: string) => Promise<void>
  importPlanFile: (
    projectId: string,
    relPath: string,
    options?: { title?: string; activate?: boolean }
  ) => Promise<PlanSyncResult>
  syncPlanFile: (projectId: string, planId: string) => Promise<PlanSyncResult>
  deletePlan: (planId: string) => Promise<void>

  // Execution Loop actions
  requestLaunchExecution: (
    input: LaunchWorkItemExecutionInput,
    opts?: { openIn?: 'copilot' | 'main_chat'; force?: boolean }
  ) => Promise<LaunchWorkItemExecutionResult | null>
  confirmConcurrentLaunch: () => Promise<LaunchWorkItemExecutionResult | null>
  dismissConcurrentConflict: () => void
  acceptWorkItem: (input: AcceptWorkItemInput) => Promise<AcceptWorkItemResult>
  rejectWorkItem: (input: RejectWorkItemInput) => Promise<LaunchWorkItemExecutionResult>
}

let latestLoadToken = 0

function sortPlans(plans: readonly PlanRecord[]): PlanRecord[] {
  return [...plans].sort((a, b) => a.sortOrder - b.sortOrder || b.updatedAt - a.updatedAt)
}

function sortWorkItems(items: readonly WorkItemRecord[]): WorkItemRecord[] {
  return [...items].sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt)
}

function upsertPlan(plans: readonly PlanRecord[], plan: PlanRecord): PlanRecord[] {
  const exists = plans.some((p) => p.id === plan.id)
  const next = exists ? plans.map((p) => (p.id === plan.id ? plan : p)) : [...plans, plan]
  return sortPlans(next)
}

function upsertWorkItem(items: readonly WorkItemRecord[], item: WorkItemRecord): WorkItemRecord[] {
  const existing = items.find((w) => w.id === item.id)
  const merged: WorkItemRecord =
    item.steps === undefined && existing?.steps !== undefined
      ? { ...item, steps: existing.steps }
      : item
  const next = existing
    ? items.map((w) => (w.id === merged.id ? merged : w))
    : [...items, merged]
  return sortWorkItems(next)
}

const DEFAULT_CREATE_DIALOG_STATE: CreateWorkItemDialogState = {
  open: false,
  defaultKind: 'task',
  defaultPlanId: null,
  defaultStatus: 'todo'
}

export const useWorkStore = create<WorkStoreState>((set, get) => ({
  projectId: null,
  plans: [],
  workItems: [],
  loading: false,
  selectedPlanId: null,
  detailWorkItemId: null,
  createDialogState: DEFAULT_CREATE_DIALOG_STATE,
  concurrentConflict: null,
  launchingWorkItemIds: {},

  loadProjectWork: async (projectId) => {
    const token = ++latestLoadToken

    if (!projectId) {
      set({
        projectId: null,
        plans: [],
        workItems: [],
        loading: false,
        selectedPlanId: null,
        detailWorkItemId: null,
        concurrentConflict: null,
        launchingWorkItemIds: {}
      })
      return
    }

    const sameProject = get().projectId === projectId
    if (sameProject) {
      // Preserve existing data softly while refreshing (anti-jitter)
      set({ loading: true })
    } else {
      set({
        projectId,
        plans: [],
        workItems: [],
        loading: true,
        selectedPlanId: null,
        detailWorkItemId: null,
        concurrentConflict: null,
        launchingWorkItemIds: {}
      })
    }

    try {
      const [plans, workItems] = await Promise.all([
        window.workbenchApi.listPlans(projectId),
        window.workbenchApi.listWorkItems(projectId)
      ])
      if (token !== latestLoadToken) return

      set((s) => {
        const sortedPlans = sortPlans(plans)
        const sortedItems = sortWorkItems(workItems)
        const selectedStillExists =
          s.selectedPlanId !== null && sortedPlans.some((p) => p.id === s.selectedPlanId)
        const detailStillExists =
          s.detailWorkItemId !== null && sortedItems.some((w) => w.id === s.detailWorkItemId)
        return {
          projectId,
          plans: sortedPlans,
          workItems: sortedItems,
          loading: false,
          selectedPlanId: selectedStillExists ? s.selectedPlanId : null,
          detailWorkItemId: detailStillExists ? s.detailWorkItemId : null
        }
      })
    } catch {
      if (token === latestLoadToken) {
        set({ loading: false })
      }
    }
  },

  subscribeWorkEvents: () => {
    return window.workbenchApi.onWorkEvent((event: WorkSyncEvent) => {
      const currentProjectId = get().projectId
      if (!currentProjectId || event.projectId !== currentProjectId) return

      switch (event.type) {
        case 'plan.updated': {
          set((s) => ({ plans: upsertPlan(s.plans, event.plan) }))
          return
        }
        case 'plan.deleted': {
          set((s) => ({
            plans: s.plans.filter((p) => p.id !== event.planId),
            selectedPlanId: s.selectedPlanId === event.planId ? null : s.selectedPlanId,
            workItems: s.workItems.map((w) =>
              w.planId === event.planId ? { ...w, planId: null } : w
            )
          }))
          return
        }
        case 'workItem.updated': {
          set((s) => ({ workItems: upsertWorkItem(s.workItems, event.workItem) }))
          return
        }
        case 'workItem.deleted': {
          set((s) => ({
            workItems: s.workItems.filter((w) => w.id !== event.workItemId),
            detailWorkItemId: s.detailWorkItemId === event.workItemId ? null : s.detailWorkItemId
          }))
          return
        }
        case 'plan.synced': {
          void get().loadProjectWork(event.projectId)
          return
        }
        case 'plan.auto_imported': {
          set((s) => ({
            plans: upsertPlan(s.plans, event.plan),
            selectedPlanId: event.plan.id
          }))
          void get().loadProjectWork(event.projectId)
          const taskSummary =
            event.addedTasks > 0 ? `（${event.addedTasks} 项任务）` : ''
          showToast(
            `已自动导入三件套计划「${event.plan.code} · ${event.plan.title}」${taskSummary}`,
            'success',
            {
              durationMs: 6000,
              action: {
                label: '填入 /spec run',
                onClick: () =>
                  useWorkbenchStore
                    .getState()
                    .seedComposerDraft(`/spec run ${event.plan.code} `)
              }
            }
          )
        }
      }
    })
  },

  setSelectedPlanId: (planId) => set({ selectedPlanId: planId }),

  openWorkItemDetail: (id) => set({ detailWorkItemId: id }),

  openCreateDialog: (opts) =>
    set((s) => ({
      createDialogState: {
        open: true,
        defaultKind: opts?.kind ?? 'task',
        defaultPlanId: opts?.planId !== undefined ? opts.planId : s.selectedPlanId,
        defaultStatus: opts?.status ?? 'todo'
      }
    })),

  closeCreateDialog: () =>
    set((s) => ({
      createDialogState: { ...s.createDialogState, open: false }
    })),

  createWorkItem: async (input) => {
    const created = await window.workbenchApi.createWorkItem(input)
    if (get().projectId === created.projectId) {
      set((s) => ({ workItems: upsertWorkItem(s.workItems, created) }))
    }
    return created
  },

  updateWorkItem: async (workItemId, patch) => {
    const prevItems = get().workItems
    set((s) => ({
      workItems: s.workItems.map((w) =>
        w.id === workItemId ? { ...w, ...patch, updatedAt: Date.now() } : w
      )
    }))
    try {
      const updated = await window.workbenchApi.updateWorkItem(workItemId, patch)
      if (updated && get().projectId === updated.projectId) {
        set((s) => ({ workItems: upsertWorkItem(s.workItems, updated) }))
      }
      return updated
    } catch (err) {
      set({ workItems: prevItems })
      throw err
    }
  },

  deleteWorkItem: async (workItemId) => {
    const prevItems = get().workItems
    const prevDetailId = get().detailWorkItemId
    set((s) => ({
      workItems: s.workItems.filter((w) => w.id !== workItemId),
      detailWorkItemId: s.detailWorkItemId === workItemId ? null : s.detailWorkItemId
    }))
    try {
      await window.workbenchApi.deleteWorkItem(workItemId)
    } catch (err) {
      set({ workItems: prevItems, detailWorkItemId: prevDetailId })
      throw err
    }
  },

  reorderWorkItems: async (updates) => {
    const projectId = get().projectId
    if (!projectId || updates.length === 0) return []

    const prevItems = get().workItems
    const updateMap = new Map(updates.map((entry) => [entry.id, entry]))

    // Optimistic reorder so drag-and-drop transitions without snap-back flicker
    set((s) => ({
      workItems: sortWorkItems(
        s.workItems.map((item) => {
          const next = updateMap.get(item.id)
          if (!next) return item
          return {
            ...item,
            status: next.status,
            sortOrder: next.sortOrder,
            updatedAt: Date.now()
          }
        })
      )
    }))

    try {
      const persisted = await window.workbenchApi.reorderWorkItems(projectId, updates)
      if (get().projectId === projectId) {
        set((s) => {
          let nextItems = s.workItems
          for (const item of persisted) {
            nextItems = upsertWorkItem(nextItems, item)
          }
          return { workItems: nextItems }
        })
      }
      return persisted
    } catch (err) {
      set({ workItems: prevItems })
      throw err
    }
  },

  createStep: async (input) => {
    const created = await window.workbenchApi.createWorkItemStep(input)
    set((s) => ({
      workItems: s.workItems.map((item) => {
        if (item.id !== input.workItemId) return item
        const currentSteps = item.steps ?? []
        if (currentSteps.some((step) => step.id === created.id)) return item
        return {
          ...item,
          steps: [...currentSteps, created].sort((a, b) => a.sortOrder - b.sortOrder)
        }
      })
    }))
    return created
  },

  toggleStep: async (workItemId, stepId, isDone) => {
    const prevItems = get().workItems
    const parent = prevItems.find((item) => item.id === workItemId)
    const targetStep = parent?.steps?.find((step) => step.id === stepId)
    const nextDone = isDone !== undefined ? isDone : !(targetStep?.isDone ?? false)

    set((s) => ({
      workItems: s.workItems.map((item) => {
        if (item.id !== workItemId) return item
        return {
          ...item,
          steps: (item.steps ?? []).map((step) =>
            step.id === stepId ? { ...step, isDone: nextDone, updatedAt: Date.now() } : step
          )
        }
      })
    }))

    try {
      const updated = await window.workbenchApi.updateWorkItemStep(stepId, { isDone: nextDone })
      if (updated) {
        set((s) => ({
          workItems: s.workItems.map((item) => {
            if (item.id !== workItemId) return item
            return {
              ...item,
              steps: (item.steps ?? []).map((step) => (step.id === stepId ? updated : step))
            }
          })
        }))
      }
      return updated
    } catch (err) {
      set({ workItems: prevItems })
      throw err
    }
  },

  updateStep: async (workItemId, stepId, patch) => {
    const prevItems = get().workItems
    set((s) => ({
      workItems: s.workItems.map((item) => {
        if (item.id !== workItemId) return item
        return {
          ...item,
          steps: (item.steps ?? []).map((step) =>
            step.id === stepId ? { ...step, ...patch, updatedAt: Date.now() } : step
          )
        }
      })
    }))

    try {
      const updated = await window.workbenchApi.updateWorkItemStep(stepId, patch)
      if (updated) {
        set((s) => ({
          workItems: s.workItems.map((item) => {
            if (item.id !== workItemId) return item
            return {
              ...item,
              steps: (item.steps ?? []).map((step) => (step.id === stepId ? updated : step))
            }
          })
        }))
      }
      return updated
    } catch (err) {
      set({ workItems: prevItems })
      throw err
    }
  },

  deleteStep: async (workItemId, stepId) => {
    const prevItems = get().workItems
    set((s) => ({
      workItems: s.workItems.map((item) => {
        if (item.id !== workItemId) return item
        return {
          ...item,
          steps: (item.steps ?? []).filter((step) => step.id !== stepId)
        }
      })
    }))

    try {
      await window.workbenchApi.deleteWorkItemStep(stepId)
    } catch (err) {
      set({ workItems: prevItems })
      throw err
    }
  },

  importPlanFile: async (projectId, relPath, options) => {
    const result = await window.workbenchApi.importPlanFile(projectId, relPath, options)
    if (get().projectId === projectId) {
      await get().loadProjectWork(projectId)
      if (options?.activate) {
        set({ selectedPlanId: result.plan.id })
      }
    }
    return result
  },

  syncPlanFile: async (projectId, planId) => {
    const result = await window.workbenchApi.syncPlanFile(projectId, planId)
    if (get().projectId === projectId) {
      await get().loadProjectWork(projectId)
    }
    return result
  },

  deletePlan: async (planId) => {
    const prevPlans = get().plans
    const prevSelected = get().selectedPlanId
    set((s) => ({
      plans: s.plans.filter((p) => p.id !== planId),
      selectedPlanId: s.selectedPlanId === planId ? null : s.selectedPlanId,
      workItems: s.workItems.map((w) => (w.planId === planId ? { ...w, planId: null } : w))
    }))
    try {
      await window.workbenchApi.deletePlan(planId)
    } catch (err) {
      set({ plans: prevPlans, selectedPlanId: prevSelected })
      throw err
    }
  },

  requestLaunchExecution: async (input, opts) => {
    const state = get()
    const item = state.workItems.find((w) => w.id === input.workItemId)
    const projectId = item?.projectId ?? state.projectId

    if (!opts?.force && projectId) {
      const runningItem = await window.workbenchApi.checkConcurrentWorkExecution(
        projectId,
        input.workItemId
      )
      if (runningItem) {
        set({
          concurrentConflict: {
            pendingInput: input,
            runningItem,
            pendingOpenIn: 'main_chat'
          }
        })
        return null
      }
    }

    set((s) => ({
      launchingWorkItemIds: { ...s.launchingWorkItemIds, [input.workItemId]: true }
    }))

    try {
      const result = await window.workbenchApi.launchWorkItemExecution(input)
      if (get().projectId === result.workItem.projectId) {
        set((s) => ({ workItems: upsertWorkItem(s.workItems, result.workItem) }))
      }

      // Always focus the task's dedicated thread in Main Chat while keeping any Right-Pane plugin open beside it.
      const wbNow = useWorkbenchStore.getState()
      wbNow.upsertThreadRecord(result.thread)
      void wbNow.selectThread(result.thread.id)
      wbNow.setCopilotContext({
        entityType: 'work_item',
        entityId: result.workItem.id,
        label: `${result.workItem.code} ${result.workItem.title}`
      })

      return result
    } finally {
      set((s) => {
        const nextLaunching = { ...s.launchingWorkItemIds }
        delete nextLaunching[input.workItemId]
        return { launchingWorkItemIds: nextLaunching }
      })
    }
  },

  confirmConcurrentLaunch: async () => {
    const conflict = get().concurrentConflict
    if (!conflict) return null
    set({ concurrentConflict: null })
    return get().requestLaunchExecution(conflict.pendingInput, {
      openIn: conflict.pendingOpenIn,
      force: true
    })
  },

  dismissConcurrentConflict: () => set({ concurrentConflict: null }),

  acceptWorkItem: async (input) => {
    const result = await window.workbenchApi.acceptWorkItem(input)
    if (get().projectId === result.workItem.projectId) {
      set((s) => ({ workItems: upsertWorkItem(s.workItems, result.workItem) }))
    }
    void useWorkbenchStore.getState().refreshGitStatus(result.workItem.projectId)
    return result
  },

  rejectWorkItem: async (input) => {
    const result = await window.workbenchApi.rejectWorkItem(input)
    if (get().projectId === result.workItem.projectId) {
      set((s) => ({ workItems: upsertWorkItem(s.workItems, result.workItem) }))
    }

    // Stream follow-up fixes directly in Main Chat while keeping the Right Side Pane visible.
    const wb = useWorkbenchStore.getState()
    wb.upsertThreadRecord(result.thread)
    void wb.selectThread(result.thread.id)
    wb.setCopilotContext({
      entityType: 'work_item',
      entityId: result.workItem.id,
      label: `${result.workItem.code} ${result.workItem.title}`
    })

    return result
  }
}))
