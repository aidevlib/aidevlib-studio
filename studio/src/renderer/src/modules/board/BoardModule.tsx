import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Coins,
  FileDown,
  FileText,
  Kanban,
  Layers,
  List,
  Loader2,
  Maximize2,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
  Users,
  X
} from 'lucide-react'
import type {
  PlanRecord,
  WorkItemKind,
  WorkItemPriority,
  WorkItemRecord,
  WorkItemStatus
} from '@aidevlib/agent-chat-engine'
import type {
  PlanBundleInspection,
  ResolveTriadBlockerInput,
  TeamRunRecord
} from '@shared/ipc-contract'
import type { WorkbenchModuleProps } from '@/modules/module-registry'
import { useTeamStore, type TeamDetailTab } from '@/store/team-store'
import { useWorkStore } from '@/store/work-store'
import { useWorkbenchStore } from '@/store/workbench-store'
import { formatTokenCount, TEAM_RUN_STATUS_META } from '@/modules/team/team-constants'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/menu'
import { Tabs, TabsList, TabsTab } from '@/components/ui/tabs'
import { Tooltip } from '@/components/ui/tooltip'
import { PriorityGlyph, StatusGlyph } from '@/components/work/StatusGlyph'
import {
  WORK_ITEM_KINDS,
  WORK_ITEM_KIND_ORDER,
  WORK_ITEM_PRIORITIES,
  WORK_ITEM_PRIORITY_ORDER,
  parseWorkItemMeta,
  type BoardLaneStatus
} from '@/components/work/work-types'
import { cn } from '@/lib/cn'
import { BoardListView } from './BoardListView'
import { ImportPlanDialog } from './ImportPlanDialog'
import { KanbanBoardView } from './KanbanBoardView'
import { TriadAutopilotDialog } from './TriadAutopilotDialog'
import {
  TriadAcceptanceView,
  TriadBlockerBanner,
  TriadSelfCheckView,
  TriadSpecContractView
} from './TriadBundleViews'
import { getUnmetDependencies } from './board-utils'

type BoardViewMode = 'kanban' | 'list'
type TriadSubTab = 'board' | 'spec' | 'accept' | 'self_check'

export default function BoardModule({
  activeProject,
  host,
  fullScreen = false
}: WorkbenchModuleProps & { fullScreen?: boolean }): React.JSX.Element {
  const plans = useWorkStore((s) => s.plans)
  const workItems = useWorkStore((s) => s.workItems)
  const workStoreProjectId = useWorkStore((s) => s.projectId)
  const loading = useWorkStore((s) => s.loading)
  const selectedPlanId = useWorkStore((s) => s.selectedPlanId)
  const launchingWorkItemIds = useWorkStore((s) => s.launchingWorkItemIds)

  const loadProjectWork = useWorkStore((s) => s.loadProjectWork)

  const setSelectedPlanId = useWorkStore((s) => s.setSelectedPlanId)
  const openWorkItemDetail = useWorkStore((s) => s.openWorkItemDetail)
  const openCreateDialog = useWorkStore((s) => s.openCreateDialog)
  const updateWorkItem = useWorkStore((s) => s.updateWorkItem)
  const deleteWorkItem = useWorkStore((s) => s.deleteWorkItem)
  const syncPlanFile = useWorkStore((s) => s.syncPlanFile)
  const deletePlan = useWorkStore((s) => s.deletePlan)
  const requestLaunchExecution = useWorkStore((s) => s.requestLaunchExecution)

  const runsById = useTeamStore((s) => s.runsById)
  const runIdsByProject = useTeamStore((s) => s.runIdsByProject)
  const loadProjectTeamData = useTeamStore((s) => s.loadProjectTeamData)
  const openTeamRunDetail = useTeamStore((s) => s.openTeamRunDetail)
  const startTeamPlanning = useTeamStore((s) => s.startTeamPlanning)
  const resolveTriadBlocker = useTeamStore((s) => s.resolveTriadBlocker)

  const [autopilotDialogOpen, setAutopilotDialogOpen] = useState(false)

  const preferencesByProject = useWorkbenchStore((s) => s.preferencesByProject)
  const appSettings = useWorkbenchStore((s) => s.settings)
  const openCommandCenter = useWorkbenchStore((s) => s.openCommandCenter)
  const closeCommandCenter = useWorkbenchStore((s) => s.closeCommandCenter)

  const [viewMode, setViewMode] = useState<BoardViewMode>('kanban')
  const [triadSubTab, setTriadSubTab] = useState<TriadSubTab>('board')
  const [searchQuery, setSearchQuery] = useState('')
  const [kindFilter, setKindFilter] = useState<'all' | WorkItemKind>('all')
  const [priorityFilter, setPriorityFilter] = useState<'all' | WorkItemPriority>('all')
  const [moduleTagFilter, setModuleTagFilter] = useState<'all' | string>('all')
  const [onlyBlocked, setOnlyBlocked] = useState(false)
  const [importDialogOpen, setImportDialogOpen] = useState(false)
  const [bundleInspectionState, setBundleInspectionState] = useState<{
    planId: string
    key: string
    data: PlanBundleInspection
  } | null>(null)
  const [syncingPlan, setSyncingPlan] = useState(false)

  useEffect(() => {
    if (activeProject?.id) {
      void loadProjectTeamData(activeProject.id)
      if (fullScreen && workStoreProjectId !== activeProject.id) {
        void loadProjectWork(activeProject.id)
      }
    }
  }, [activeProject?.id, fullScreen, workStoreProjectId, loadProjectTeamData, loadProjectWork])

  const projectTeamRuns = useMemo<TeamRunRecord[]>(() => {
    if (!activeProject) return []
    const ids = runIdsByProject[activeProject.id] ?? []
    return ids
      .map((id) => runsById[id])
      .filter((r): r is TeamRunRecord => Boolean(r))
  }, [activeProject, runIdsByProject, runsById])

  const activeTeamRuns = useMemo<TeamRunRecord[]>(
    () =>
      projectTeamRuns.filter(
        (r) =>
          r.status === 'planning' ||
          r.status === 'awaiting_run' ||
          r.status === 'running' ||
          r.status === 'awaiting_approval' ||
          r.status === 'awaiting_manual' ||
          r.status === 'failed'
      ),
    [projectTeamRuns]
  )

  const teamRunsByWorkItemId = useMemo<Record<string, TeamRunRecord>>(() => {
    const map: Record<string, TeamRunRecord> = {}
    for (const run of projectTeamRuns) {
      if (run.workItemId && !map[run.workItemId]) {
        map[run.workItemId] = run
      }
      for (const step of run.steps) {
        if (step.workItemId && !map[step.workItemId]) {
          map[step.workItemId] = run
        }
      }
    }
    return map
  }, [projectTeamRuns])

  const selectedPlan = useMemo(
    () => (selectedPlanId ? (plans.find((p) => p.id === selectedPlanId) ?? null) : null),
    [plans, selectedPlanId]
  )

  const activeTriadRun = useMemo<TeamRunRecord | null>(() => {
    if (!selectedPlan) return null
    const matching = projectTeamRuns.filter((r) => r.planId === selectedPlan.id)
    if (matching.length === 0) return null
    return (
      matching.find(
        (r) =>
          r.status === 'running' ||
          r.status === 'planning' ||
          r.status === 'awaiting_run' ||
          r.status === 'awaiting_approval' ||
          r.status === 'awaiting_manual'
      ) ??
      matching[0] ??
      null
    )
  }, [projectTeamRuns, selectedPlan])

  const handleResolveTriadBlocker = useCallback(
    async (input: ResolveTriadBlockerInput): Promise<void> => {
      try {
        await resolveTriadBlocker(input)
        host.showToast('已处理阻断并更新协同状态', 'success')
      } catch (err) {
        host.showToast(err instanceof Error ? err.message : '处理阻断失败', 'error')
      }
    },
    [resolveTriadBlocker, host]
  )

  const bundleKey =
    activeProject?.id && selectedPlan?.sourcePath
      ? `${activeProject.id}:${selectedPlan.id}:${selectedPlan.contentHash ?? ''}`
      : null

  useEffect(() => {
    if (!bundleKey || !activeProject?.id || !selectedPlan?.id) return
    let cancelled = false
    void window.workbenchApi
      .inspectPlanBundle(activeProject.id, selectedPlan.id)
      .then((result) => {
        if (cancelled) return
        if (result) {
          setBundleInspectionState({
            planId: selectedPlan.id,
            key: bundleKey,
            data: result
          })
        } else {
          setBundleInspectionState((prev) => (prev?.planId === selectedPlan.id ? null : prev))
        }
      })
      .catch(() => {
        // Keep last valid inspection on transient error
      })
    return () => {
      cancelled = true
    }
  }, [bundleKey, activeProject?.id, selectedPlan?.id])

  const activeBundleInspection =
    selectedPlan && bundleInspectionState?.planId === selectedPlan.id
      ? bundleInspectionState.data
      : null
  const isBundleRefreshing =
    Boolean(bundleKey) &&
    activeBundleInspection !== null &&
    bundleInspectionState?.key !== bundleKey
  const isTriadBundle = Boolean(
    activeBundleInspection &&
      (activeBundleInspection.tier === 'triad' ||
        (activeBundleInspection.acceptanceCases?.length ?? 0) > 0 ||
        (activeBundleInspection.selfChecks?.length ?? 0) > 0)
  )
  const effectiveTriadSubTab: TriadSubTab = isTriadBundle ? triadSubTab : 'board'

  const taskCountByPlanId = useMemo(() => {
    const counts = new Map<string, number>()
    for (const item of workItems) {
      if (item.planId) {
        counts.set(item.planId, (counts.get(item.planId) ?? 0) + 1)
      }
    }
    return counts
  }, [workItems])

  const scopedItems = useMemo(() => {
    if (!selectedPlanId) return workItems
    return workItems.filter((item) => item.planId === selectedPlanId)
  }, [workItems, selectedPlanId])

  const blockedCount = useMemo(() => {
    let count = 0
    for (const item of scopedItems) {
      if (item.status === 'blocked') count += 1
    }
    return count
  }, [scopedItems])

  const availableModuleTags = useMemo(() => {
    const tags = new Set<string>()
    for (const item of scopedItems) {
      const trimmed = item.moduleTag.trim()
      if (trimmed) tags.add(trimmed)
    }
    return Array.from(tags).sort((a, b) => a.localeCompare(b))
  }, [scopedItems])

  const effectiveModuleTagFilter =
    moduleTagFilter !== 'all' && availableModuleTags.includes(moduleTagFilter)
      ? moduleTagFilter
      : 'all'

  const effectiveOnlyBlocked = onlyBlocked && blockedCount > 0

  const unmetDepsByItemId = useMemo<Record<string, string[]>>(() => {
    const map: Record<string, string[]> = {}
    for (const item of scopedItems) {
      const meta = parseWorkItemMeta(item.metaJson)
      if (meta.dependsOn && meta.dependsOn.length > 0) {
        const unmet = getUnmetDependencies(meta.dependsOn, scopedItems)
        if (unmet.length > 0) {
          map[item.id] = unmet
        }
      }
    }
    return map
  }, [scopedItems])

  const filteredItems = useMemo(() => {
    const normalizedQuery = searchQuery.trim().toLowerCase()
    return scopedItems.filter((item) => {
      if (effectiveOnlyBlocked && item.status !== 'blocked') return false
      if (kindFilter !== 'all' && item.kind !== kindFilter) return false
      if (priorityFilter !== 'all' && item.priority !== priorityFilter) return false
      if (effectiveModuleTagFilter !== 'all' && item.moduleTag.trim() !== effectiveModuleTagFilter)
        return false
      if (normalizedQuery) {
        const haystack =
          `${item.code} ${item.title} ${item.moduleTag} ${item.descriptionMd}`.toLowerCase()
        if (!haystack.includes(normalizedQuery)) return false
      }
      return true
    })
  }, [
    scopedItems,
    effectiveOnlyBlocked,
    kindFilter,
    priorityFilter,
    effectiveModuleTagFilter,
    searchQuery
  ])

  const hasActiveFilters =
    searchQuery.trim().length > 0 ||
    kindFilter !== 'all' ||
    priorityFilter !== 'all' ||
    effectiveModuleTagFilter !== 'all' ||
    effectiveOnlyBlocked

  const handleClearFilters = useCallback(() => {
    setSearchQuery('')
    setKindFilter('all')
    setPriorityFilter('all')
    setModuleTagFilter('all')
    setOnlyBlocked(false)
  }, [])

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Escape' && searchQuery) {
      e.preventDefault()
      setSearchQuery('')
    } else if (e.key === 'Enter') {
      e.preventDefault()
    }
  }

  const handleSyncActivePlan = useCallback(async () => {
    if (!activeProject || !selectedPlan || !selectedPlan.sourcePath || syncingPlan) return
    setSyncingPlan(true)
    try {
      const result = await syncPlanFile(activeProject.id, selectedPlan.id)
      if (result.skipped) {
        host.showToast(
          result.skipReason === 'missing_file'
            ? `未找到计划文件 ${selectedPlan.sourcePath}`
            : '计划文档已是最新，无需同步',
          result.skipReason === 'missing_file' ? 'error' : 'info'
        )
      } else {
        const parts: string[] = []
        if (result.addedTasks > 0) parts.push(`新增 ${result.addedTasks} 项`)
        if (result.updatedTasks > 0) parts.push(`更新 ${result.updatedTasks} 项`)
        if (result.addedSteps > 0 || result.updatedSteps > 0) {
          parts.push(`同步 ${result.addedSteps + result.updatedSteps} 个步骤`)
        }
        host.showToast(
          parts.length > 0 ? `已同步 .md 计划：${parts.join('，')}` : '已与 .md 计划完成同步',
          'success'
        )
      }
    } catch (err) {
      host.showToast(err instanceof Error ? err.message : '同步计划文件失败', 'error')
    } finally {
      setSyncingPlan(false)
    }
  }, [activeProject, selectedPlan, syncingPlan, syncPlanFile, host])

  const handleDeletePlan = useCallback(
    async (plan: PlanRecord) => {
      try {
        await deletePlan(plan.id)
        host.showToast(`已删除计划「${plan.title}」，工作项已保留在全部任务中`, 'info')
      } catch (err) {
        host.showToast(err instanceof Error ? err.message : '删除计划失败', 'error')
      }
    },
    [deletePlan, host]
  )

  const handleMoveStatus = useCallback(
    async (item: WorkItemRecord, nextStatus: WorkItemStatus): Promise<void> => {
      if (item.status === nextStatus) return
      try {
        await updateWorkItem(item.id, { status: nextStatus })
      } catch (err) {
        host.showToast(err instanceof Error ? err.message : '更新任务状态失败', 'error')
        throw err
      }
    },
    [updateWorkItem, host]
  )

  const handleDeleteWorkItem = useCallback(
    (item: WorkItemRecord) => {
      void deleteWorkItem(item.id)
        .then(() => {
          host.showToast(`已删除 ${item.code}`, 'info')
        })
        .catch((err: unknown) => {
          host.showToast(err instanceof Error ? err.message : '删除工作项失败', 'error')
        })
    },
    [deleteWorkItem, host]
  )

  const handleLaunchAgent = useCallback(
    (item: WorkItemRecord) => {
      void requestLaunchExecution(
        {
          workItemId: item.id,
          mode: item.kind === 'bug' ? 'fix_bug' : 'implement',
          reuseExistingThread: Boolean(item.activeThreadId)
        },
        { openIn: 'copilot' }
      )
        .then((result) => {
          if (result) {
            host.showToast(`已派发 ${item.code} 给 Agent 执行`, 'success')
          }
        })
        .catch((err: unknown) => {
          host.showToast(err instanceof Error ? err.message : '启动 Agent 执行失败', 'error')
        })
    },
    [requestLaunchExecution, host]
  )

  const handleLaunchPlanPreflight = useCallback(
    (item: WorkItemRecord) => {
      void requestLaunchExecution(
        {
          workItemId: item.id,
          mode: 'plan_preflight',
          executionMode: 'plan',
          reuseExistingThread: Boolean(item.activeThreadId)
        },
        { openIn: 'copilot' }
      )
        .then((result) => {
          if (result) {
            host.showToast(`已发起 ${item.code} 只读 Plan 预检`, 'success')
          }
        })
        .catch((err: unknown) => {
          host.showToast(err instanceof Error ? err.message : '启动 Plan 预检失败', 'error')
        })
    },
    [requestLaunchExecution, host]
  )

  const handleHandOffBlockersToLead = useCallback(() => {
    if (!selectedPlan || !activeBundleInspection) return
    const blockersText = (activeBundleInspection.blockers ?? [])
      .map(
        (b, idx) =>
          `${idx + 1}. [${b.tier}] ${b.title}${b.detail ? ` — ${b.detail}` : ''} (L${b.sourceLine})`
      )
      .join('\n')
    const prompt = [
      `请作为主控修订当前三件套计划中的开工核对阻断/待确认问题，并在核对代码后同步更新相关文档：`,
      `- 计划：${selectedPlan.code} · ${selectedPlan.title}`,
      activeBundleInspection.bundle?.specPath
        ? `- 需求契约：${activeBundleInspection.bundle.specPath}`
        : null,
      activeBundleInspection.bundle?.implPath
        ? `- 实施计划：${activeBundleInspection.bundle.implPath}`
        : activeBundleInspection.canonicalSourcePath
          ? `- 实施计划：${activeBundleInspection.canonicalSourcePath}`
          : null,
      blockersText ? `\n阻断清单：\n${blockersText}` : '\n当前实施计划状态为 blocked。',
      `\n请逐条确认决策、消除互相矛盾或需猜测的要求，并更新对应三件套文档。`
    ]
      .filter(Boolean)
      .join('\n')
    host.openAssistantWithPrompt(prompt)
    if (fullScreen) {
      closeCommandCenter()
    }
    host.showToast('已将阻断清单填入主控对话输入框', 'success')
  }, [selectedPlan, activeBundleInspection, host, fullScreen, closeCommandCenter])

  const handleLaunchTeam = useCallback(
    (item: WorkItemRecord) => {
      const pref = preferencesByProject[item.projectId]
      const promptBody = item.descriptionMd?.trim()
        ? `${item.title}\n\n${item.descriptionMd.trim()}`
        : item.title
      void startTeamPlanning({
        projectId: item.projectId,
        workItemId: item.id,
        prompt: promptBody,
        preferredProvider: pref?.provider ?? appSettings.defaultProvider,
        preferredModelId: pref?.modelId ?? appSettings.defaultModelId,
        preferredEffort: pref?.effort ?? appSettings.defaultEffort
      })
        .then((run) => {
          openTeamRunDetail(run.id, 'plan')
          host.showToast(`已派发 ${item.code} 给 /team 强脑规划`, 'success')
        })
        .catch((err: unknown) => {
          host.showToast(err instanceof Error ? err.message : '启动 /team 协同失败', 'error')
        })
    },
    [
      appSettings.defaultEffort,
      appSettings.defaultModelId,
      appSettings.defaultProvider,
      host,
      openTeamRunDetail,
      preferencesByProject,
      startTeamPlanning
    ]
  )

  const handleOpenTeamRun = useCallback(
    (runId: string, tab?: TeamDetailTab) => {
      openTeamRunDetail(runId, tab)
    },
    [openTeamRunDetail]
  )

  const handleCreateInLane = useCallback(
    (status: BoardLaneStatus) => {
      openCreateDialog({ kind: 'task', planId: selectedPlanId, status })
    },
    [openCreateDialog, selectedPlanId]
  )

  if (!activeProject) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center bg-[var(--surface-canvas)] px-6 text-sm text-[var(--text-secondary)]">
        请先在左侧选择一个本地工程
      </div>
    )
  }

  const isInitialLoading = loading && workItems.length === 0 && plans.length === 0
  const isRefreshing = loading && (workItems.length > 0 || plans.length > 0)
  const isEmptyProject = !isInitialLoading && workItems.length === 0

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--surface-canvas)]">
      {/* Two-row Right-Pane Responsive Toolbar (16px guideline, zero clipping at 640px-860px) */}
      <header className="shrink-0 border-b border-[var(--border-whisper)] bg-[var(--surface-canvas)]">
        {/* Row 1: Plan scope + View mode (left) & Primary CTAs (right) */}
        <div className="flex min-h-10 flex-wrap items-center justify-between gap-2 px-4 py-2">
          <div className="flex min-w-0 items-center gap-2">
            {/* Plan Selector (Base UI Menu) */}
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <button
                    type="button"
                    className="inline-flex h-8 max-w-[220px] shrink-0 cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--surface-pill)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition-[background-color,color] duration-140 hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] data-[popup-open]:bg-[var(--surface-active)]"
                  >
                    <Layers className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                    <span className="truncate">
                      {selectedPlan ? `${selectedPlan.code} ${selectedPlan.title}` : '全部活跃任务'}
                    </span>
                    <span className="shrink-0 tabular-nums text-[var(--text-tertiary)]">
                      {scopedItems.length}
                    </span>
                    <ChevronDown className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
                  </button>
                }
              />
              <DropdownMenuContent side="bottom" align="start" className="min-w-[260px] max-w-[340px]">
                <DropdownMenuItem onClick={() => setSelectedPlanId(null)}>
                  <Layers className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                  <span className="min-w-0 flex-1 truncate">全部活跃任务</span>
                  <span className="shrink-0 text-xs tabular-nums text-[var(--text-tertiary)]">
                    {workItems.length}
                  </span>
                  {selectedPlanId === null && (
                    <Check className="size-3.5 shrink-0 text-[var(--text-primary)]" />
                  )}
                </DropdownMenuItem>

                {plans.length > 0 && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuLabel>项目计划 ({plans.length})</DropdownMenuLabel>
                    {plans.map((plan) => {
                      const isSelected = selectedPlanId === plan.id
                      const count = taskCountByPlanId.get(plan.id) ?? 0
                      return (
                        <DropdownMenuItem
                          key={plan.id}
                          onClick={() => setSelectedPlanId(plan.id)}
                        >
                          <span className="shrink-0 font-mono text-[11px] text-[var(--text-tertiary)]">
                            {plan.code}
                          </span>
                          <span className="min-w-0 flex-1 truncate">{plan.title}</span>
                          {plan.sourcePath && (
                            <FileText
                              aria-hidden="true"
                              className="size-3 shrink-0 text-[var(--text-tertiary)]"
                            />
                          )}
                          <span className="shrink-0 text-xs tabular-nums text-[var(--text-tertiary)]">
                            {count}
                          </span>
                          {isSelected && (
                            <Check className="size-3.5 shrink-0 text-[var(--text-primary)]" />
                          )}
                        </DropdownMenuItem>
                      )
                    })}
                  </>
                )}

                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => setImportDialogOpen(true)}>
                  <FileDown className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                  <span>导入本地 .md 计划…</span>
                </DropdownMenuItem>

                {selectedPlan?.sourcePath && (
                  <DropdownMenuItem onClick={() => void handleSyncActivePlan()}>
                    <RefreshCw className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                    <span>同步 .md 文件</span>
                  </DropdownMenuItem>
                )}

                {selectedPlan ? (
                  <DropdownMenuItem destructive onClick={() => void handleDeletePlan(selectedPlan)}>
                    <Trash2 className="size-3.5 shrink-0" />
                    <span>删除计划「{selectedPlan.code}」</span>
                  </DropdownMenuItem>
                ) : plans.length > 0 ? (
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger>
                      <Trash2 className="size-3.5 shrink-0 text-red-500 dark:text-red-400" />
                      <span className="flex-1 truncate text-red-500 dark:text-red-400">删除计划</span>
                      <ChevronRight className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent>
                      {plans.map((plan) => (
                        <DropdownMenuItem
                          key={plan.id}
                          destructive
                          onClick={() => void handleDeletePlan(plan)}
                        >
                          <span className="shrink-0 font-mono text-[11px] opacity-75">
                            {plan.code}
                          </span>
                          <span className="min-w-0 flex-1 truncate">{plan.title}</span>
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>

            {/* Inline quick sync button when a file-bound plan is active */}
            {selectedPlan?.sourcePath && (
              <Tooltip content={`与 ${selectedPlan.sourcePath} 立即同步`} side="bottom">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={syncingPlan}
                  onClick={() => void handleSyncActivePlan()}
                  className="shrink-0 px-2"
                >
                  <RefreshCw className={cn('size-3.5', syncingPlan && 'animate-spin')} />
                  <span>同步</span>
                </Button>
              </Tooltip>
            )}

            {/* View Switcher (Base UI Tabs size="sm") */}
            <Tabs
              value={viewMode}
              onValueChange={(value) => {
                if (value === 'kanban' || value === 'list') {
                  setViewMode(value)
                }
              }}
            >
              <TabsList size="sm" variant="pill">
                <TabsTab value="kanban">
                  <Kanban className="size-3.5" />
                  <span>看板</span>
                </TabsTab>
                <TabsTab value="list">
                  <List className="size-3.5" />
                  <span>列表</span>
                </TabsTab>
              </TabsList>
            </Tabs>
          </div>

          {/* Right-aligned Primary Actions */}
          <div className="flex shrink-0 items-center gap-1.5">
            {!fullScreen && activeProject && (
              <Tooltip content="在项目管理中全屏展开看板" side="bottom">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="全屏展开看板"
                  onClick={() => openCommandCenter('board', activeProject.id)}
                >
                  <Maximize2 className="size-3.5" />
                </Button>
              </Tooltip>
            )}
            <Button variant="soft" size="sm" onClick={() => setImportDialogOpen(true)}>
              <FileDown className="size-3.5" />
              <span>导入 .md</span>
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => openCreateDialog({ kind: 'task', planId: selectedPlanId })}
            >
              <Plus className="size-3.5" />
              <span>新建任务</span>
            </Button>
          </div>
        </div>

        {/* Row 2: Search & Filter bar with p-1 -m-1 focus-ring clearance */}
        <div className="border-t border-[var(--border-whisper)] px-4 py-1.5">
          <div className="thin-scroll -m-1 flex items-center gap-1.5 overflow-x-auto p-1">
            {/* Search Input (CJK IME Enter guarded + clear button) */}
            <div className="relative flex min-w-[160px] max-w-[240px] flex-1 items-center">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-2.5 size-3.5 text-[var(--text-tertiary)]"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={handleSearchKeyDown}
                placeholder="搜索编号、标题…"
                aria-label="搜索任务"
                className="h-8 w-full rounded-lg bg-[var(--surface-pill)] pr-7 pl-8 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] transition-[background-color,box-shadow] duration-140 hover:bg-[var(--surface-hover)] focus-visible:bg-[var(--surface-canvas)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              />
              {searchQuery.length > 0 && (
                <button
                  type="button"
                  aria-label="清空搜索"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-1.5 inline-flex size-5 cursor-pointer items-center justify-center rounded-md text-[var(--text-tertiary)] transition-colors hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)]"
                >
                  <X className="size-3" />
                </button>
              )}
            </div>

            {/* Kind Filter Dropdown */}
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <button
                    type="button"
                    className={cn(
                      'inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs transition-[background-color,color] duration-140 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                      kindFilter !== 'all'
                        ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
                    )}
                  >
                    <SlidersHorizontal className="size-3.5 shrink-0" />
                    <span>{kindFilter === 'all' ? '类型' : WORK_ITEM_KINDS[kindFilter].label}</span>
                    <ChevronDown className="size-3 shrink-0 opacity-70" />
                  </button>
                }
              />
              <DropdownMenuContent side="bottom" align="start">
                <DropdownMenuLabel>工作项类型</DropdownMenuLabel>
                <DropdownMenuItem onClick={() => setKindFilter('all')}>
                  <span className="flex-1">全部</span>
                  {kindFilter === 'all' && (
                    <Check className="size-3.5 text-[var(--text-primary)]" />
                  )}
                </DropdownMenuItem>
                {WORK_ITEM_KIND_ORDER.map((kind) => (
                  <DropdownMenuItem key={kind} onClick={() => setKindFilter(kind)}>
                    <span className="flex-1">{WORK_ITEM_KINDS[kind].label}</span>
                    {kindFilter === kind && (
                      <Check className="size-3.5 text-[var(--text-primary)]" />
                    )}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>

            {/* Priority Filter Dropdown */}
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <button
                    type="button"
                    className={cn(
                      'inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs transition-[background-color,color] duration-140 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                      priorityFilter !== 'all'
                        ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
                    )}
                  >
                    {priorityFilter !== 'all' && <PriorityGlyph priority={priorityFilter} />}
                    <span>
                      {priorityFilter === 'all'
                        ? '优先级'
                        : WORK_ITEM_PRIORITIES[priorityFilter].code}
                    </span>
                    <ChevronDown className="size-3 shrink-0 opacity-70" />
                  </button>
                }
              />
              <DropdownMenuContent side="bottom" align="start">
                <DropdownMenuLabel>优先级</DropdownMenuLabel>
                <DropdownMenuItem onClick={() => setPriorityFilter('all')}>
                  <span className="flex-1">全部</span>
                  {priorityFilter === 'all' && (
                    <Check className="size-3.5 text-[var(--text-primary)]" />
                  )}
                </DropdownMenuItem>
                {WORK_ITEM_PRIORITY_ORDER.map((priority) => (
                  <DropdownMenuItem key={priority} onClick={() => setPriorityFilter(priority)}>
                    <PriorityGlyph priority={priority} />
                    <span className="flex-1">{WORK_ITEM_PRIORITIES[priority].label}</span>
                    {priorityFilter === priority && (
                      <Check className="size-3.5 text-[var(--text-primary)]" />
                    )}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>

            {/* Module Tag Filter */}
            {availableModuleTags.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <button
                      type="button"
                      className={cn(
                        'inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2.5 text-xs font-medium transition-colors duration-140 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                        effectiveModuleTagFilter !== 'all'
                          ? 'bg-[var(--surface-active)] text-[var(--text-primary)]'
                          : 'bg-[var(--surface-pill)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
                      )}
                    >
                      <span className="max-w-[110px] truncate">
                        {effectiveModuleTagFilter === 'all'
                          ? '模块'
                          : `#${effectiveModuleTagFilter}`}
                      </span>
                      <ChevronDown className="size-3 text-[var(--text-tertiary)]" />
                    </button>
                  }
                />
                <DropdownMenuContent side="bottom" align="start" className="max-h-60 overflow-y-auto">
                  <DropdownMenuItem onClick={() => setModuleTagFilter('all')}>
                    <span className="flex-1">全部模块</span>
                    {effectiveModuleTagFilter === 'all' && (
                      <Check className="size-3.5 text-[var(--text-primary)]" />
                    )}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  {availableModuleTags.map((tag) => (
                    <DropdownMenuItem key={tag} onClick={() => setModuleTagFilter(tag)}>
                      <span className="flex-1">#{tag}</span>
                      {effectiveModuleTagFilter === tag && (
                        <Check className="size-3.5 text-[var(--text-primary)]" />
                      )}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}

            {/* Subtle Blocked Toggle Pill whenever any item in current scope is blocked */}
            {blockedCount > 0 && (
              <button
                type="button"
                aria-pressed={effectiveOnlyBlocked}
                onClick={() => setOnlyBlocked((prev) => !prev)}
                className={cn(
                  'inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors duration-140 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                  effectiveOnlyBlocked
                    ? 'bg-rose-500/[0.15] text-rose-700 dark:bg-rose-500/[0.24] dark:text-rose-200'
                    : 'bg-rose-500/[0.07] text-rose-600 hover:bg-rose-500/[0.12] dark:bg-rose-500/[0.12] dark:text-rose-400 dark:hover:bg-rose-500/[0.18]'
                )}
              >
                <StatusGlyph status="blocked" />
                <span className="tabular-nums">已阻塞 ({blockedCount})</span>
              </button>
            )}

            {hasActiveFilters && (
              <div className="ml-auto flex shrink-0 items-center gap-1.5 pl-1">
                <span className="text-[11px] tabular-nums text-[var(--text-tertiary)] whitespace-nowrap">
                  {filteredItems.length} / {scopedItems.length}
                </span>
                <button
                  type="button"
                  onClick={handleClearFilters}
                  className="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-lg px-2 text-xs text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                >
                  重置
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Live /team Active Strip inside Kanban header (borderless, zero nested cards, -m-1 p-1 focus guard) */}
        {activeTeamRuns.length > 0 && (
          <div className="border-t border-[var(--border-whisper)] bg-violet-500/[0.04] px-4 py-1.5 dark:bg-violet-500/[0.08]">
            <div className="thin-scroll -m-1 flex items-center gap-2 overflow-x-auto p-1">
              <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] font-medium text-violet-700 dark:text-violet-300">
                <Users className="size-3" />
                <span>/team 实时 ({activeTeamRuns.length})</span>
              </span>
              {activeTeamRuns.slice(0, 6).map((run) => {
                const stMeta = TEAM_RUN_STATUS_META[run.status]
                const enabledSteps = run.steps.filter((s) => s.enabled)
                const doneSteps = enabledSteps.filter((s) => s.status === 'completed').length
                const needsAttention =
                  run.status === 'awaiting_approval' || run.status === 'awaiting_manual'
                const tokens = run.totalUsage?.totalTokens ?? 0
                return (
                  <button
                    key={run.id}
                    type="button"
                    data-board-team-pill={run.id}
                    onClick={() =>
                      handleOpenTeamRun(
                        run.id,
                        needsAttention || run.status === 'awaiting_run' || run.status === 'failed'
                          ? 'plan'
                          : 'board'
                      )
                    }
                    className={cn(
                      'inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                      needsAttention
                        ? 'bg-amber-500/15 font-medium text-amber-800 hover:bg-amber-500/22 dark:bg-amber-500/24 dark:text-amber-200'
                        : run.status === 'failed'
                          ? 'bg-rose-500/12 font-medium text-rose-700 hover:bg-rose-500/18 dark:bg-rose-500/20 dark:text-rose-300'
                          : 'bg-[var(--surface-elevated)] text-[var(--text-primary)] hover:bg-[var(--surface-active)]'
                    )}
                  >
                    {needsAttention ? (
                      <ShieldAlert className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                    ) : run.status === 'running' || run.status === 'planning' ? (
                      <Loader2 className="size-3 shrink-0 animate-spin text-violet-600 dark:text-violet-400" />
                    ) : (
                      <span className="size-1.5 shrink-0 rounded-full bg-violet-500" />
                    )}
                    <span className="max-w-[148px] truncate font-medium">{run.title}</span>
                    <span className="text-[11px] opacity-75">{stMeta.label}</span>
                    {enabledSteps.length > 0 && (
                      <span className="font-mono text-[10.5px] tabular-nums opacity-70">
                        {doneSteps}/{enabledSteps.length}
                      </span>
                    )}
                    {tokens > 0 && (
                      <span className="inline-flex items-center gap-0.5 font-mono text-[10.5px] opacity-70">
                        <Coins className="size-2.5" />
                        {formatTokenCount(tokens)}
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          </div>
        )}
      </header>

      {/* Main Content Body */}
      {isInitialLoading ? (
        <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-xs text-[var(--text-secondary)]">
          <Loader2 className="size-4 animate-spin" />
          <span>正在加载项目看板…</span>
        </div>
      ) : isEmptyProject ? (
        /* Sleek, airy, borderless empty canvas (NO box/card!) */
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center bg-[var(--surface-canvas)] px-6 py-12 text-center">
          <div className="mb-4 inline-flex size-12 items-center justify-center rounded-2xl bg-[var(--surface-pill)] text-[var(--text-secondary)]">
            <Kanban className="size-5" strokeWidth={1.7} />
          </div>
          <h1 className="text-base font-semibold tracking-tight text-[var(--text-primary)]">
            {activeProject.name} 尚无任务卡片
          </h1>
          <p className="mt-1.5 max-w-md text-[13px] leading-relaxed text-[var(--text-secondary)]">
            导入本地 Markdown 计划开启自动双向同步，或直接创建第一个任务并一键交给本机 Agent 流式实施与 Diff 验收。
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
            <Button variant="primary" size="md" onClick={() => setImportDialogOpen(true)}>
              <FileDown className="size-4" />
              <span>导入本地 .md 计划</span>
            </Button>
            <Button
              variant="soft"
              size="md"
              onClick={() => openCreateDialog({ kind: 'task', planId: selectedPlanId })}
            >
              <Plus className="size-4" />
              <span>创建第一个任务</span>
            </Button>
          </div>
        </div>
      ) : (
        <div
          className={cn(
            'flex min-h-0 flex-1 flex-col transition-opacity duration-150',
            isBundleRefreshing && 'opacity-70'
          )}
        >
          {activeBundleInspection && (
            <TriadBlockerBanner
              inspection={activeBundleInspection}
              activeTriadRun={activeTriadRun}
              onHandOffToLead={handleHandOffBlockersToLead}
              onResolveBlocker={handleResolveTriadBlocker}
              onOpenTeamRun={handleOpenTeamRun}
            />
          )}

          {isTriadBundle && activeBundleInspection && (
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-whisper)] px-4 py-1.5">
              <Tabs
                value={effectiveTriadSubTab}
                onValueChange={(value) => setTriadSubTab(value as TriadSubTab)}
              >
                <TabsList size="sm" variant="pill">
                  <TabsTab value="board">实施看板 ({scopedItems.length})</TabsTab>
                  <TabsTab value="spec">需求契约</TabsTab>
                  <TabsTab value="accept">
                    验收测试 ({activeBundleInspection.acceptanceCases?.length ?? 0})
                  </TabsTab>
                  <TabsTab value="self_check">
                    自查门禁 ({activeBundleInspection.selfChecks?.length ?? 0})
                  </TabsTab>
                </TabsList>
              </Tabs>
              <div className="flex items-center gap-2">
                {activeBundleInspection.bundle?.handoffStatus && (
                  <span className="text-[11px] text-[var(--text-tertiary)]">
                    交接：{activeBundleInspection.bundle.handoffStatus}
                  </span>
                )}
                {activeTriadRun &&
                (activeTriadRun.status === 'running' ||
                  activeTriadRun.status === 'planning' ||
                  activeTriadRun.status === 'awaiting_run' ||
                  activeTriadRun.status === 'awaiting_approval' ||
                  activeTriadRun.status === 'awaiting_manual') ? (
                  <Button
                    variant="soft"
                    size="sm"
                    className="h-7 gap-1 px-2.5 text-xs"
                    onClick={() =>
                      handleOpenTeamRun(
                        activeTriadRun.id,
                        activeTriadRun.pendingApproval || activeTriadRun.activeBlocker
                          ? 'plan'
                          : 'board'
                      )
                    }
                  >
                    <Users className="size-3.5" />
                    <span>查看闭环协同板</span>
                  </Button>
                ) : selectedPlan?.sourcePath ? (
                  <Button
                    variant="soft"
                    size="sm"
                    className="h-7 gap-1 px-2.5 text-xs"
                    onClick={() => setAutopilotDialogOpen(true)}
                  >
                    <Play className="size-3.5" />
                    <span>启动三角色闭环</span>
                  </Button>
                ) : null}
              </div>
            </div>
          )}

          {effectiveTriadSubTab === 'spec' && activeBundleInspection ? (
            <TriadSpecContractView inspection={activeBundleInspection} host={host} />
          ) : effectiveTriadSubTab === 'accept' && activeBundleInspection ? (
            <TriadAcceptanceView cases={activeBundleInspection.acceptanceCases ?? []} />
          ) : effectiveTriadSubTab === 'self_check' && activeBundleInspection ? (
            <TriadSelfCheckView checks={activeBundleInspection.selfChecks ?? []} />
          ) : (
            <>
              {/* Subtle non-intrusive filter-empty notice in Kanban mode */}
              {viewMode === 'kanban' &&
                !effectiveOnlyBlocked &&
                hasActiveFilters &&
                filteredItems.length === 0 && (
                  <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-whisper)] bg-[var(--surface-sidebar)]/65 px-4 py-2 text-xs text-[var(--text-secondary)]">
                    <div className="flex items-center gap-2">
                      <AlertCircle className="size-3.5 text-[var(--text-tertiary)]" />
                      <span>当前筛选条件下没有匹配的工作项</span>
                    </div>
                    <Button variant="ghost" size="sm" className="h-7 px-2" onClick={handleClearFilters}>
                      清除筛选
                    </Button>
                  </div>
                )}

              {viewMode === 'kanban' ? (
                <KanbanBoardView
                  items={filteredItems}
                  allWorkItems={workItems}
                  host={host}
                  launchingWorkItemIds={launchingWorkItemIds}
                  teamRunsByWorkItemId={teamRunsByWorkItemId}
                  unmetDepsByItemId={unmetDepsByItemId}
                  onlyBlocked={effectiveOnlyBlocked}
                  isRefreshing={isRefreshing}
                  onExitBlockedOnly={() => setOnlyBlocked(false)}
                  onCreateInLane={handleCreateInLane}
                  onOpenDetail={openWorkItemDetail}
                  onOpenTeamRun={handleOpenTeamRun}
                  onMoveStatus={(item, nextStatus) => {
                    void handleMoveStatus(item, nextStatus)
                  }}
                  onDelete={handleDeleteWorkItem}
                  onLaunchAgent={handleLaunchAgent}
                  onLaunchPlanPreflight={handleLaunchPlanPreflight}
                  onLaunchTeam={handleLaunchTeam}
                />
              ) : (
                <BoardListView
                  items={filteredItems}
                  host={host}
                  launchingWorkItemIds={launchingWorkItemIds}
                  teamRunsByWorkItemId={teamRunsByWorkItemId}
                  unmetDepsByItemId={unmetDepsByItemId}
                  isRefreshing={isRefreshing}
                  hasActiveFilters={hasActiveFilters}
                  onClearFilters={handleClearFilters}
                  onOpenDetail={openWorkItemDetail}
                  onOpenTeamRun={handleOpenTeamRun}
                  onMoveStatus={handleMoveStatus}
                  onDelete={handleDeleteWorkItem}
                  onLaunchAgent={handleLaunchAgent}
                  onLaunchPlanPreflight={handleLaunchPlanPreflight}
                  onLaunchTeam={handleLaunchTeam}
                />
              )}
            </>
          )}
        </div>
      )}

      <ImportPlanDialog
        open={importDialogOpen}
        onOpenChange={setImportDialogOpen}
        project={activeProject}
        plans={plans}
        host={host}
      />

      <TriadAutopilotDialog
        open={autopilotDialogOpen}
        onOpenChange={setAutopilotDialogOpen}
        project={activeProject}
        plan={selectedPlan}
        inspection={activeBundleInspection}
      />
    </div>
  )
}
