import { useEffect, useMemo, useState } from 'react'
import { Checkbox as BaseCheckbox } from '@base-ui/react/checkbox'
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  ExternalLink,
  MessageSquare,
  Coins,
  FileDiff,
  FileText,
  FolderKanban,
  GitCommitHorizontal,
  Hand,
  Kanban,
  Loader2,
  MessageSquareText,
  Play,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Square,
  Trash2,
  Users,
  XCircle,
  Zap
} from 'lucide-react'
import type { EffortLevel, ProjectRoleRecord, ProviderId } from '@aidevlib/agent-chat-engine'
import type { TeamPlanStep, TeamRunRecord } from '../../../../shared/ipc-contract'
import { useTeamStore, type TeamDetailTab } from '@/store/team-store'
import { usePmStore } from '@/store/pm-store'
import { useWorkbenchStore } from '@/store/workbench-store'
import { useWorkStore } from '@/store/work-store'
import { PROVIDER_DISPLAY_NAMES, ProviderIcon } from '@/components/icons/ProviderIcons'
import { ModelPickerPopover } from '@/components/composer/ModelPickerPopover'
import { FileTypeIcon } from '@/components/file-tree'
import {
  Sheet,
  SheetBackdrop,
  SheetBody,
  SheetClose,
  SheetFooter,
  SheetHeader,
  SheetPopup,
  SheetPortal,
  SheetSection,
  SheetTitle
} from '@/components/ui/sheet'
import { Tabs, TabsList, TabsPanel, TabsTab } from '@/components/ui/tabs'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger
} from '@/components/ui/menu'
import { Button } from '@/components/ui/button'
import { Tooltip } from '@/components/ui/tooltip'
import { showToast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'
import { buildGuidedPhaseSteps, getGuidedTestPolicyBadge } from './guided-phase-stepper'
import {
  BOARD_MESSAGE_KIND_LABELS,
  buildRoleSessionSummaries,
  formatCacheHitRate,
  formatDurationShort,
  formatShortDateTime,
  formatShortModel,
  formatTokenCount,
  TEAM_CAPABILITY_LABELS,
  TEAM_EXECUTION_MODE_META,
  TEAM_RUN_STATUS_META,
  TEAM_STEP_STATUS_META,
  WORK_ITEM_KIND_TEAM_META
} from './team-constants'
import { findOpenBlockingNotice, scrollToTeamNotice } from './team-notice-logic'

function StepGlyph({ status }: { status: TeamPlanStep['status'] }): React.JSX.Element {
  if (status === 'running') {
    return <Loader2 className="size-4 shrink-0 animate-spin text-blue-500" strokeWidth={2} />
  }
  if (status === 'completed') {
    return <CheckCircle2 className="size-4 shrink-0 text-emerald-500" strokeWidth={2} />
  }
  if (status === 'awaiting_approval') {
    return <ShieldAlert className="size-4 shrink-0 text-amber-500" strokeWidth={2} />
  }
  if (status === 'awaiting_manual') {
    return <Hand className="size-4 shrink-0 text-amber-500" strokeWidth={2} />
  }
  if (status === 'failed') {
    return <XCircle className="size-4 shrink-0 text-rose-500" strokeWidth={2} />
  }
  return <Circle className="size-4 shrink-0 text-[var(--text-tertiary)]" strokeWidth={1.75} />
}

interface TeamRunDetailContentProps {
  run: TeamRunRecord
  activeTab: TeamDetailTab
  onTabChange: (tab: TeamDetailTab) => void
  onClose: () => void
}

function TeamRunDetailContent({
  run,
  activeTab,
  onTabChange,
  onClose
}: TeamRunDetailContentProps): React.JSX.Element {
  const ensureProviderModels = useWorkbenchStore((s) => s.ensureProviderModels)
  const preferencesByProject = useWorkbenchStore((s) => s.preferencesByProject)
  const settings = useWorkbenchStore((s) => s.settings)
  const openCommandCenter = useWorkbenchStore((s) => s.openCommandCenter)
  const openProjectPlugin = useWorkbenchStore((s) => s.openProjectPlugin)
  const openRightDrawerTab = useWorkbenchStore((s) => s.openRightDrawerTab)

  const openWorkItemDetail = useWorkStore((s) => s.openWorkItemDetail)
  const workItems = useWorkStore((s) => s.workItems)

  const roleConfigsByProject = useTeamStore((s) => s.roleConfigsByProject)
  const loadProjectTeamData = useTeamStore((s) => s.loadProjectTeamData)
  const updateTeamPlanStep = useTeamStore((s) => s.updateTeamPlanStep)
  const switchTeamStepModel = useTeamStore((s) => s.switchTeamStepModel)
  const postTeamBoardMessage = useTeamStore((s) => s.postTeamBoardMessage)
  const approveAndRunTeamPlan = useTeamStore((s) => s.approveAndRunTeamPlan)
  const cancelTeamRun = useTeamStore((s) => s.cancelTeamRun)
  const deleteTeamRun = useTeamStore((s) => s.deleteTeamRun)
  const closeTeamRunDetail = useTeamStore((s) => s.closeTeamRunDetail)
  const resolveTeamApproval = useTeamStore((s) => s.resolveTeamApproval)
  const completeTeamManualStep = useTeamStore((s) => s.completeTeamManualStep)
  const resolveTriadBlocker = useTeamStore((s) => s.resolveTriadBlocker)
  const respondGuidedTestCases = useTeamStore((s) => s.respondGuidedTestCases)
  const reviseGuidedPlan = useTeamStore((s) => s.reviseGuidedPlan)

  const [projectRoles, setProjectRoles] = useState<ProjectRoleRecord[]>([])
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [manualNoteDraft, setManualNoteDraft] = useState('')
  const [blockerDecisionDraft, setBlockerDecisionDraft] = useState('')
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({})
  const [boardDraft, setBoardDraft] = useState('')
  const [boardTargetHandle, setBoardTargetHandle] = useState<string | null>(null)
  const [planRevisionDraft, setPlanRevisionDraft] = useState('')
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({})
  // Selections are keyed by the request / blocker they belong to, so they reset without effects
  const [approvalNoteState, setApprovalNoteState] = useState<{ key: string | null; value: string }>({
    key: null,
    value: ''
  })
  const [approvalOptionState, setApprovalOptionState] = useState<{ key: string | null; value: string | null }>({
    key: null,
    value: null
  })
  const [blockerOptionState, setBlockerOptionState] = useState<{ key: string | null; value: string | null }>({
    key: null,
    value: null
  })

  const toggleStepExpanded = (stepId: string): void => {
    setExpandedSteps((prev) => ({ ...prev, [stepId]: !prev[stepId] }))
  }

  useEffect(() => {
    let cancelled = false
    void loadProjectTeamData(run.projectId)
    void window.workbenchApi
      .listProjectRoles(run.projectId)
      .then((roles) => {
        if (!cancelled) setProjectRoles(roles)
      })
      .catch(() => {
        if (!cancelled) setProjectRoles([])
      })
    return () => {
      cancelled = true
    }
  }, [run.projectId, loadProjectTeamData])

  const projectPref = preferencesByProject[run.projectId]
  const roleConfigByKey = useMemo(() => {
    const configs = roleConfigsByProject[run.projectId] ?? []
    return new Map(configs.map((c) => [c.roleKey, c]))
  }, [roleConfigsByProject, run.projectId])

  // Preload models for any providers referenced in steps so model pickers are instant
  useEffect(() => {
    const providerSet = new Set<ProviderId>([run.coordinatorProvider])
    for (const step of run.steps) {
      providerSet.add(step.provider)
    }
    for (const p of providerSet) {
      void ensureProviderModels(p)
    }
  }, [run.coordinatorProvider, run.steps, ensureProviderModels])

  const statusMeta = TEAM_RUN_STATUS_META[run.status]
  const kindMeta = WORK_ITEM_KIND_TEAM_META[run.kind]
  const enabledSteps = run.steps.filter((s) => s.enabled)
  const completedCount = enabledSteps.filter((s) => s.status === 'completed').length
  const manualWaitingStep = run.steps.find((s) => s.status === 'awaiting_manual') ?? null
  const linkedWorkItem = useMemo(
    () => (run.workItemId ? (workItems.find((w) => w.id === run.workItemId) ?? null) : null),
    [run.workItemId, workItems]
  )

  const totalAdditions = run.changedFiles.reduce((acc, f) => acc + f.additions, 0)
  const totalDeletions = run.changedFiles.reduce((acc, f) => acc + f.deletions, 0)
  const uniqueRoles = useMemo(
    () => Array.from(new Set(enabledSteps.map((s) => s.roleName))),
    [enabledSteps]
  )
  const durationMs =
    run.completedAt && run.startedAt
      ? run.completedAt - run.startedAt
      : run.startedAt
        ? Math.max(0, run.updatedAt - run.startedAt)
        : null

  const canEditPlan =
    run.status === 'awaiting_run' || run.status === 'failed' || run.status === 'cancelled'

  // T10.5: role swimlanes for triad runs (display only, D1)
  const stepGroups = useMemo((): Array<{ key: string; label: string | null; steps: TeamPlanStep[] }> => {
    if (!run.triadBundle) return [{ key: 'all', label: null, steps: run.steps }]
    const lead = run.steps.filter((s) => s.teamSlot === 'coordinator')
    const tester = run.steps.filter((s) => s.teamSlot === 'tester' || s.teamSlot === 'reviewer')
    const impl = run.steps.filter((s) => !lead.includes(s) && !tester.includes(s))
    return [
      { key: 'lead', label: '主控', steps: lead },
      { key: 'impl', label: '实施', steps: impl },
      { key: 'tester', label: '测试', steps: tester }
    ].filter((g) => g.steps.length > 0)
  }, [run.triadBundle, run.steps])

  const queuedCount = (run.blockerQueue?.length ?? 0) + (run.approvalQueue?.length ?? 0)
  const openBlockingNotice = findOpenBlockingNotice(run)
  const delegateApprovalToNotice = Boolean(openBlockingNotice && run.sourceThreadId)
  const roleSessions = useMemo(() => buildRoleSessionSummaries(run), [run])
  const leadThreadIds = useMemo(
    () =>
      Array.from(
        new Set(
          [run.coordinatorThreadId, ...Object.values(run.leadThreadByUnit ?? {})].filter(
            (id): id is string => Boolean(id)
          )
        )
      ),
    [run.coordinatorThreadId, run.leadThreadByUnit]
  )

  const guidedPhaseSteps = useMemo(
    () => (run.flowKind === 'guided_plan' ? buildGuidedPhaseSteps(run) : []),
    [run]
  )
  const guidedTestPolicyBadge = useMemo(() => getGuidedTestPolicyBadge(run), [run])
  const guidedPlanTaskProgress = useMemo(() => {
    if (run.flowKind !== 'guided_plan' || !run.planId) return null
    const tasks = workItems.filter((w) => w.planId === run.planId && w.id !== run.workItemId)
    if (tasks.length === 0) return null
    const done = tasks.filter((w) => w.status === 'done').length
    return { done, total: tasks.length }
  }, [run.flowKind, run.planId, run.workItemId, workItems])

  // Structured approval options (Tier B lead-decision or freeze_decision) default to the recommended one
  const approvalHasStructuredOptions = Boolean(
    run.pendingApproval?.options.some((o) => o.id.startsWith('approve_patch:')) ||
      (run.pendingApproval?.kind === 'freeze_decision' && run.pendingApproval.options.length > 0)
  )
  const pendingRequestId = run.pendingApproval?.requestId ?? null
  const approvalNoteDraft = approvalNoteState.key === pendingRequestId ? approvalNoteState.value : ''
  const setApprovalNoteDraft = (value: string): void =>
    setApprovalNoteState({ key: pendingRequestId, value })
  const selectedApprovalOption =
    approvalOptionState.key === pendingRequestId
      ? approvalOptionState.value
      : (run.pendingApproval?.options.find((o) => o.recommended)?.id ?? null)
  const setSelectedApprovalOption = (value: string | null): void =>
    setApprovalOptionState({ key: pendingRequestId, value })
  const activeBlockerId = run.activeBlocker?.id ?? null
  const selectedBlockerOption =
    blockerOptionState.key === activeBlockerId
      ? blockerOptionState.value
      : (run.activeBlocker?.recommendedOptionId ?? null)
  const setSelectedBlockerOption = (value: string | null): void =>
    setBlockerOptionState({ key: activeBlockerId, value })

  const handleOpenThread = async (threadId: string): Promise<void> => {
    try {
      const ws = useWorkbenchStore.getState()
      if (!ws.threads.some((t) => t.id === threadId)) {
        const list = await window.workbenchApi.listThreads(run.projectId)
        const found = list.find((t) => t.id === threadId)
        if (!found) {
          showToast('未找到该会话（可能已被删除）', 'error')
          return
        }
        ws.upsertThreadRecord(found)
      }
      onClose()
      await useWorkbenchStore.getState().enterRoleThread(threadId)
    } catch (err) {
      showToast(err instanceof Error ? err.message : '打开会话失败', 'error')
    }
  }

  const handleTakeover = async (stepId: string): Promise<void> => {
    if (busyAction) return
    setBusyAction(`takeover:${stepId}`)
    try {
      await window.workbenchApi.takeoverTeamStep({ runId: run.id, stepId })
      showToast('已接管该步骤，编排器暂停其自动流转', 'success')
    } catch (err) {
      showToast(err instanceof Error ? err.message : '接管失败', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleHandback = async (stepId: string, mode: 'mark_done' | 'resume'): Promise<void> => {
    if (busyAction) return
    setBusyAction(`handback:${mode}:${stepId}`)
    try {
      await window.workbenchApi.handbackTeamStep({
        runId: run.id,
        stepId,
        mode,
        note: manualNoteDraft.trim() || undefined
      })
      setManualNoteDraft('')
      showToast(mode === 'mark_done' ? '已交回并标记完成' : '已交回 AI 继续执行', 'success')
    } catch (err) {
      showToast(err instanceof Error ? err.message : '交回失败', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleStepPatch = async (
    stepId: string,
    patch: Parameters<typeof updateTeamPlanStep>[2]
  ): Promise<void> => {
    try {
      await updateTeamPlanStep(run.id, stepId, patch)
    } catch (err) {
      showToast(err instanceof Error ? err.message : '更新步骤配置失败', 'error')
    }
  }

  const handleHotSwitchStepModel = async (
    step: TeamPlanStep,
    next: { provider: ProviderId; modelId: string | null; effort: TeamPlanStep['effort'] },
    resume: boolean
  ): Promise<void> => {
    if (busyAction) return
    setBusyAction(`switch:${step.id}`)
    try {
      await switchTeamStepModel({
        runId: run.id,
        stepId: step.id,
        provider: next.provider,
        modelId: next.modelId,
        effort: next.effort,
        resume
      })
      showToast(
        resume
          ? `已切换 @${step.workerHandle ?? step.roleKey} 至 ${PROVIDER_DISPLAY_NAMES[next.provider]} 并保留上下文续跑`
          : `已切换 @${step.workerHandle ?? step.roleKey} 模型配置`,
        'success'
      )
    } catch (err) {
      showToast(err instanceof Error ? err.message : '切换模型失败', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handlePostBoardMessage = async (): Promise<void> => {
    const content = boardDraft.trim()
    if (!content || busyAction) return
    setBusyAction('post-board')
    try {
      const payload =
        boardTargetHandle && !content.includes(`@${boardTargetHandle}`)
          ? `@${boardTargetHandle} ${content}`
          : content
      await postTeamBoardMessage({
        runId: run.id,
        content: payload,
        targetHandle: boardTargetHandle
      })
      setBoardDraft('')
      showToast(
        boardTargetHandle ? `已向 @${boardTargetHandle} 发送实时协同指令` : '已发送至协同板',
        'success'
      )
    } catch (err) {
      showToast(err instanceof Error ? err.message : '发送协同指令失败', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleLaunch = async (): Promise<void> => {
    if (busyAction) return
    setBusyAction('run')
    try {
      await approveAndRunTeamPlan(run.id)
      showToast(`已启动 /team 协同执行（${enabledSteps.length} 个步骤）`, 'success')
    } catch (err) {
      showToast(err instanceof Error ? err.message : '启动执行失败', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleCancel = async (): Promise<void> => {
    if (busyAction) return
    setBusyAction('cancel')
    try {
      await cancelTeamRun(run.id)
      showToast('已停止当前协同任务', 'info')
    } catch (err) {
      showToast(err instanceof Error ? err.message : '停止失败', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleDelete = async (): Promise<void> => {
    if (busyAction) return
    setBusyAction('delete')
    try {
      await deleteTeamRun(run.id)
      showToast('已删除该 /team 协同记录', 'info')
      onClose()
    } catch (err) {
      showToast(err instanceof Error ? err.message : '删除失败', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleRespondGuidedTestCases = async (decision: 'write' | 'skip'): Promise<void> => {
    if (busyAction) return
    setBusyAction(`guided-cases:${decision}`)
    try {
      await respondGuidedTestCases({ runId: run.id, decision })
      showToast(
        decision === 'write'
          ? '主控已开始并行编写测试用例，并已追加「独立验收」步骤'
          : '已跳过测试用例（仅由实施端完成代码与冒烟测试）',
        'success'
      )
    } catch (err) {
      showToast(err instanceof Error ? err.message : '操作失败', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleReviseGuidedPlan = async (): Promise<void> => {
    const feedback = planRevisionDraft.trim()
    if (!feedback || busyAction) return
    setBusyAction('revise-plan')
    try {
      await reviseGuidedPlan({ runId: run.id, feedback })
      setPlanRevisionDraft('')
      showToast('已提交修改意见，正在修订实施计划…', 'success')
    } catch (err) {
      showToast(err instanceof Error ? err.message : '修订计划失败', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleResolveApproval = async (optionId: string): Promise<void> => {
    if (!run.pendingApproval || busyAction) return
    setBusyAction(`approval:${optionId}`)
    try {
      await resolveTeamApproval({
        runId: run.id,
        requestId: run.pendingApproval.requestId,
        optionId,
        ...(approvalNoteDraft.trim() ? { note: approvalNoteDraft.trim() } : {})
      })
      showToast('已提交授权决定', 'success')
    } catch (err) {
      showToast(err instanceof Error ? err.message : '授权失败', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleCompleteManual = async (stepId: string): Promise<void> => {
    if (busyAction) return
    setBusyAction(`manual:${stepId}`)
    try {
      await completeTeamManualStep({
        runId: run.id,
        stepId,
        note: manualNoteDraft.trim() || undefined
      })
      setManualNoteDraft('')
      showToast('已确认手动步骤完成，继续执行后续步骤', 'success')
    } catch (err) {
      showToast(err instanceof Error ? err.message : '确认失败', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleResolveTierCBlocker = async (
    action: 'apply_decision' | 'skip_step' | 'manual_takeover'
  ): Promise<void> => {
    if (!run.activeBlocker || busyAction) return
    const hasOptions = (run.activeBlocker.suggestedOptions?.length ?? 0) > 0
    if (
      action === 'apply_decision' &&
      !blockerDecisionDraft.trim() &&
      !(hasOptions && selectedBlockerOption)
    ) {
      return
    }
    setBusyAction(`blocker:${action}`)
    try {
      await resolveTriadBlocker({
        runId: run.id,
        blockerId: run.activeBlocker.id,
        action,
        ...(action === 'apply_decision'
          ? {
              ...(blockerDecisionDraft.trim() ? { decisionText: blockerDecisionDraft.trim() } : {}),
              ...(hasOptions && selectedBlockerOption ? { selectedOptionId: selectedBlockerOption } : {})
            }
          : {})
      })
      setBlockerDecisionDraft('')
      showToast(
        action === 'apply_decision'
          ? '已提交拍板结论，主控正在修订文档并恢复下游'
          : action === 'manual_takeover'
            ? '已转为你手动处理，完成后点击「我已改完，继续」'
            : '已跳过该阻塞步骤',
        'success'
      )
    } catch (err) {
      showToast(err instanceof Error ? err.message : '提交决策失败', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const renderStep = (step: TeamPlanStep): React.JSX.Element => {
                    const stepEditable =
                      (canEditPlan && step.status !== 'completed') || step.status === 'pending'
                    const canHotSwitchModel =
                      step.status !== 'completed' && step.status !== 'skipped'
                    const stepStatusMeta = TEAM_STEP_STATUS_META[step.status]
                    const hasDetailBody = Boolean(step.description || step.acceptanceCriteria)
                    const isDetailOpen =
                      Boolean(expandedSteps[step.id]) ||
                      Boolean(step.error) ||
                      step.status === 'awaiting_manual'
                    return (
                      <div
                        key={step.id}
                        className={cn(
                          'py-3 first:pt-0 last:pb-0',
                          !step.enabled && 'opacity-50'
                        )}
                      >
                        <div className="flex items-start gap-2.5">
                          {stepEditable ? (
                            <BaseCheckbox.Root
                              checked={step.enabled}
                              onCheckedChange={(checked) => {
                                void handleStepPatch(step.id, { enabled: Boolean(checked) })
                              }}
                              aria-label={`启用步骤 ${step.title}`}
                              className="mt-0.5 inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded border border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-white transition-colors data-[checked]:border-[var(--primary-bg)] data-[checked]:bg-[var(--primary-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                            >
                              <BaseCheckbox.Indicator>
                                <Check className="size-3" strokeWidth={2.5} />
                              </BaseCheckbox.Indicator>
                            </BaseCheckbox.Root>
                          ) : (
                            <div className="mt-0.5">
                              <StepGlyph status={step.status} />
                            </div>
                          )}

                          <div className="min-w-0 flex-1 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  if (hasDetailBody) toggleStepExpanded(step.id)
                                }}
                                className={cn(
                                  'flex min-w-0 items-center gap-1.5 text-left',
                                  hasDetailBody && 'cursor-pointer hover:opacity-85'
                                )}
                              >
                                <span className="font-mono text-[11px] text-[var(--text-tertiary)]">
                                  #{step.order}
                                </span>
                                {step.workerHandle && (
                                  <span className="rounded bg-[var(--surface-pill)] px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-[var(--text-primary)]">
                                    @{step.workerHandle}
                                  </span>
                                )}
                                <span className="text-[13px] font-medium text-[var(--text-primary)]">
                                  {step.title}
                                </span>
                                {(step.roundCount ?? 1) > 1 && (
                                  <span className="rounded bg-amber-500/12 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:bg-amber-500/20 dark:text-amber-300">
                                    第 {step.roundCount} 轮
                                  </span>
                                )}
                                {hasDetailBody &&
                                  (isDetailOpen ? (
                                    <ChevronDown className="size-3 shrink-0 text-[var(--text-tertiary)]" />
                                  ) : (
                                    <ChevronRight className="size-3 shrink-0 text-[var(--text-tertiary)]" />
                                  ))}
                              </button>
                              <div className="flex items-center gap-1.5">
                                {(step.usage?.totalTokens ?? 0) > 0 && (
                                  <span className="font-mono text-[10.5px] text-[var(--text-tertiary)]">
                                    {formatTokenCount(step.usage?.totalTokens)} tok
                                  </span>
                                )}
                                {step.durationMs !== null && (
                                  <span className="font-mono text-[11px] text-[var(--text-tertiary)]">
                                    {formatDurationShort(step.durationMs)}
                                  </span>
                                )}
                                <span className={cn('text-[11px] font-medium', stepStatusMeta.textClass)}>
                                  {step.takeover?.active ? '已接管' : stepStatusMeta.label}
                                </span>
                                {step.status === 'running' && !step.takeover?.active && (
                                  <button
                                    type="button"
                                    disabled={busyAction !== null}
                                    onClick={() => void handleTakeover(step.id)}
                                    className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-50"
                                  >
                                    <Hand className="size-3" />
                                    接管
                                  </button>
                                )}
                                {step.threadId && (
                                  <button
                                    type="button"
                                    title="打开该步骤的完整会话"
                                    onClick={() => void handleOpenThread(step.threadId!)}
                                    className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                                  >
                                    <ExternalLink className="size-3" />
                                    打开会话
                                  </button>
                                )}
                              </div>
                            </div>

                            {isDetailOpen && step.description && (
                              <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                                {step.description}
                              </p>
                            )}

                            {/* Per-step Role / CLI / Model / Effort / Manual pickers */}
                            <div className="flex flex-wrap items-center gap-1.5">
                              {/* Role Picker */}
                              {stepEditable && projectRoles.length > 0 ? (
                                <DropdownMenu>
                                  <DropdownMenuTrigger
                                    render={
                                      <button
                                        type="button"
                                        className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md bg-[var(--surface-pill)] px-2 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                                      >
                                        <span>{step.roleName}</span>
                                        <ChevronDown className="size-3 text-[var(--text-tertiary)]" />
                                      </button>
                                    }
                                  />
                                  <DropdownMenuContent side="bottom" align="start">
                                    <DropdownMenuLabel>按项目偏好切换角色</DropdownMenuLabel>
                                    {projectRoles.map((role) => {
                                      const cfg = roleConfigByKey.get(role.roleKey)
                                      const nextProvider: ProviderId =
                                        role.provider ?? projectPref?.provider ?? settings.defaultProvider
                                      const nextModelId: string | null =
                                        role.provider !== null
                                          ? role.modelId
                                          : (projectPref?.modelId ?? settings.defaultModelId)
                                      const nextEffort: EffortLevel =
                                        cfg?.effort ?? projectPref?.effort ?? 'high'
                                      return (
                                        <DropdownMenuItem
                                          key={role.id}
                                          onClick={() => {
                                            void handleStepPatch(step.id, {
                                              roleKey: role.roleKey,
                                              roleName: role.name,
                                              provider: nextProvider,
                                              modelId: nextModelId,
                                              effort: nextEffort
                                            })
                                          }}
                                        >
                                          <span className="flex-1 truncate">{role.name}</span>
                                          <span className="text-[11px] text-[var(--text-tertiary)]">
                                            {PROVIDER_DISPLAY_NAMES[nextProvider]}
                                            {nextModelId ? ` · ${formatShortModel(nextModelId)}` : ''}
                                          </span>
                                        </DropdownMenuItem>
                                      )
                                    })}
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              ) : (
                                <span className="inline-flex h-6 items-center gap-1 rounded-md bg-[var(--surface-pill)] px-2 text-[11px] font-medium text-[var(--text-secondary)]">
                                  <span>{step.roleName}</span>
                                  {step.capabilityTag && (
                                    <span className="text-[10px] text-[var(--text-tertiary)]">
                                      · {TEAM_CAPABILITY_LABELS[step.capabilityTag]}
                                    </span>
                                  )}
                                </span>
                              )}

                              {/* Chat-identical Agent CLI + Model + Effort Picker (supports hot switching!) */}
                              {canHotSwitchModel ? (
                                <ModelPickerPopover
                                  provider={step.provider}
                                  modelId={step.modelId}
                                  effort={step.effort}
                                  side="bottom"
                                  align="start"
                                  triggerVariant="compact"
                                  showEffortBadge
                                  onChange={(next) => {
                                    if (step.threadId || step.status === 'failed' || run.status === 'running') {
                                      void handleHotSwitchStepModel(
                                        step,
                                        next,
                                        step.status === 'failed'
                                      )
                                    } else {
                                      void handleStepPatch(step.id, {
                                        provider: next.provider,
                                        modelId: next.modelId,
                                        effort: next.effort
                                      })
                                    }
                                  }}
                                />
                              ) : (
                                <span className="inline-flex h-6 items-center gap-1 rounded-md bg-[var(--surface-hover)] px-2 text-[11px] text-[var(--text-secondary)]">
                                  <ProviderIcon provider={step.provider} className="size-3 shrink-0" />
                                  <span>
                                    {PROVIDER_DISPLAY_NAMES[step.provider]} ·{' '}
                                    {formatShortModel(step.modelId)}
                                  </span>
                                </span>
                              )}

                              {/* Manual Gate Toggle */}
                              {stepEditable ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleStepPatch(step.id, {
                                      manualAction: !step.manualAction
                                    })
                                  }
                                  className={cn(
                                    'inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                                    step.manualAction
                                      ? 'bg-amber-500/14 text-amber-700 dark:bg-amber-500/22 dark:text-amber-300'
                                      : 'bg-[var(--surface-hover)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'
                                  )}
                                >
                                  <Hand className="size-3" />
                                  {step.manualAction ? '需手动确认' : '自动执行'}
                                </button>
                              ) : step.manualAction ? (
                                <span className="inline-flex h-6 items-center gap-1 rounded-md bg-amber-500/14 px-2 text-[11px] font-medium text-amber-700 dark:bg-amber-500/22 dark:text-amber-300">
                                  <Hand className="size-3" />
                                  手动确认步骤
                                </span>
                              ) : null}
                            </div>

                            {/* Target Files & Dependencies */}
                            {(step.targetFiles.length > 0 || step.dependsOn.length > 0) && (
                              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-tertiary)]">
                                {step.dependsOn.length > 0 && (
                                  <span className="rounded bg-[var(--surface-pill)] px-1.5 py-0.5">
                                    依赖：{step.dependsOn.join(', ')}
                                  </span>
                                )}
                                {step.targetFiles.map((filePath) => (
                                  <span
                                    key={filePath}
                                    className="inline-flex items-center gap-1 rounded bg-[var(--surface-hover)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]"
                                  >
                                    <FileTypeIcon
                                      name={filePath.split('/').pop() || filePath}
                                      className="size-3 shrink-0"
                                    />
                                    <span>{filePath}</span>
                                  </span>
                                ))}
                              </div>
                            )}

                            {step.gateResults && step.gateResults.length > 0 && (
                              <div className="flex flex-wrap items-center gap-1.5">
                                {step.gateResults.map((gate, gIdx) => (
                                  <span
                                    key={`${gate.command}-${gIdx}`}
                                    className={cn(
                                      'inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10.5px]',
                                      gate.passed
                                        ? 'bg-teal-500/12 text-teal-700 dark:bg-teal-500/20 dark:text-teal-300'
                                        : 'bg-rose-500/12 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
                                    )}
                                  >
                                    <ShieldCheck className="size-3 shrink-0" />
                                    <span>
                                      {gate.passed ? '通过' : `失败(${gate.exitCode})`} · {gate.command}
                                    </span>
                                  </span>
                                ))}
                              </div>
                            )}

                            {isDetailOpen && step.interfaceContract && (
                              <div className="text-[11px] text-[var(--text-secondary)]">
                                接口契约：<span className="font-mono">{step.interfaceContract}</span>
                              </div>
                            )}
                            {isDetailOpen && step.verifyCommands && step.verifyCommands.length > 0 && (
                              <div className="text-[11px] text-[var(--text-tertiary)]">
                                本地校验门禁：
                                <span className="font-mono">{step.verifyCommands.join(' · ')}</span>
                              </div>
                            )}
                            {isDetailOpen && step.acceptanceCriteria && (
                              <div className="text-[11px] text-[var(--text-tertiary)]">
                                验收标准：{step.acceptanceCriteria}
                              </div>
                            )}

                            {/* Step Summary or Error */}
                            {step.summary && (
                              <div className="rounded-lg bg-emerald-500/[0.06] px-2.5 py-2 text-xs leading-relaxed text-[var(--text-secondary)] dark:bg-emerald-500/[0.11]">
                                {step.summary}
                              </div>
                            )}
                            {step.error && (
                              <div className="flex flex-wrap items-start justify-between gap-2 rounded-lg bg-rose-500/[0.08] px-2.5 py-2 text-xs text-rose-700 dark:bg-rose-500/[0.14] dark:text-rose-300">
                                <div className="flex min-w-0 flex-1 items-start gap-1.5">
                                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                                  <span>{step.error}</span>
                                </div>
                                <Button
                                  variant="soft"
                                  size="sm"
                                  disabled={busyAction !== null}
                                  onClick={() =>
                                    void handleHotSwitchStepModel(
                                      step,
                                      {
                                        provider: step.provider,
                                        modelId: step.modelId,
                                        effort: step.effort
                                      },
                                      true
                                    )
                                  }
                                >
                                  {busyAction === `switch:${step.id}` ? (
                                    <Loader2 className="size-3 animate-spin" />
                                  ) : (
                                    <RefreshCw className="size-3" />
                                  )}
                                  保留上下文续跑
                                </Button>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
    )
  }

  return (
    <>
      <SheetHeader className="gap-2">
        <div className="flex items-start justify-between gap-3">
          <SheetTitle className="min-w-0 flex-1 pt-0.5 text-[15px] leading-snug">{run.title}</SheetTitle>
          <SheetClose />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-md bg-[var(--surface-pill)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--text-primary)]">
            <Users className="size-3 text-[var(--text-secondary)]" />
            {run.workflowMode === 'do' ||
            (run.flowKind === 'guided_plan' && run.executionMode === 'confirm')
              ? '/do'
              : '/team'}
          </span>
          <span className={cn('rounded-md px-1.5 py-0.5 text-[11px] font-medium', kindMeta.pillClass)}>
            {kindMeta.label}
          </span>
          <span
            className={cn(
              'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium',
              statusMeta.pillClass
            )}
          >
            {(run.status === 'planning' || run.status === 'running') && (
              <Loader2 className="size-3 animate-spin" />
            )}
            {statusMeta.label}
          </span>
          <span
            className={cn(
              'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium',
              TEAM_EXECUTION_MODE_META[run.executionMode ?? 'confirm'].pillClass
            )}
          >
            {run.executionMode === 'auto' && <Zap className="size-3" />}
            {TEAM_EXECUTION_MODE_META[run.executionMode ?? 'confirm'].shortLabel}
          </span>
          {(run.totalUsage?.totalTokens ?? 0) > 0 && (
            <span className="inline-flex items-center gap-1 rounded-md bg-[var(--surface-pill)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
              <Coins className="size-3 text-[var(--text-tertiary)]" />
              <span>{formatTokenCount(run.totalUsage?.totalTokens)} tok</span>
              {formatCacheHitRate(run.totalUsage) && (
                <span className="text-emerald-600 dark:text-emerald-400">
                  · {formatCacheHitRate(run.totalUsage)}
                </span>
              )}
            </span>
          )}
          {(run.gateChecksSavedAiTurns ?? 0) > 0 && (
            <span className="inline-flex items-center gap-1 rounded-md bg-teal-500/12 px-1.5 py-0.5 text-[10.5px] font-medium text-teal-700 dark:bg-teal-500/20 dark:text-teal-300">
              <ShieldCheck className="size-3" />
              0-Token 门禁省 {run.gateChecksSavedAiTurns} 轮 AI
            </span>
          )}
          {(run.reviewRoundCount ?? 0) > 0 && (
            <span className="rounded-md bg-rose-500/10 px-1.5 py-0.5 text-[11px] font-medium text-rose-700 dark:bg-rose-500/18 dark:text-rose-300">
              打回修复 {run.reviewRoundCount}/{run.maxReviewRounds ?? 3} 轮
            </span>
          )}
          {run.verifyOutcome && (
            <span
              className={cn(
                'rounded-md px-1.5 py-0.5 text-[11px] font-medium',
                run.verifyOutcome === 'verified'
                  ? 'bg-teal-500/12 text-teal-700 dark:bg-teal-500/20 dark:text-teal-300'
                  : 'bg-rose-500/10 text-rose-700 dark:bg-rose-500/18 dark:text-rose-300'
              )}
            >
              {run.verifyOutcome === 'verified' ? '已验收' : '未验收'}
            </span>
          )}
          {leadThreadIds.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <button
                    type="button"
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-[var(--surface-pill)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  >
                    <MessageSquare className="size-3" />
                    主控会话{leadThreadIds.length > 1 ? ` ${leadThreadIds.length}` : ''}
                    <ChevronDown className="size-3 opacity-70" />
                  </button>
                }
              />
              <DropdownMenuContent side="bottom" align="start">
                <DropdownMenuLabel>打开主控会话</DropdownMenuLabel>
                {leadThreadIds.map((threadId, idx) => {
                  const unit = Object.entries(run.leadThreadByUnit ?? {}).find(([, tid]) => tid === threadId)?.[0]
                  return (
                    <DropdownMenuItem key={threadId} onClick={() => void handleOpenThread(threadId)}>
                      <span className="flex-1 truncate">
                        {threadId === run.coordinatorThreadId && idx === 0 ? '主控（最近）' : `主控会话 ${idx + 1}`}
                      </span>
                      {unit && (
                        <span className="font-mono text-[10.5px] text-[var(--text-tertiary)]">{unit}</span>
                      )}
                    </DropdownMenuItem>
                  )
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <span className="text-[11px] text-[var(--text-tertiary)]">
            创建于 {formatShortDateTime(run.createdAt)}
          </span>
        </div>
      </SheetHeader>

      {roleSessions.length > 0 && (
        <div
          className={cn(
            'grid shrink-0 grid-cols-1 gap-2 border-b border-[var(--border-whisper)] bg-[var(--surface-subtle)]/50 px-4 py-2.5',
            roleSessions.length <= 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2 lg:grid-cols-3'
          )}
        >
          {roleSessions.map((role) => {
            const cacheLabel = formatCacheHitRate(role.usage)
            const ctxLabel =
              role.latestContextTokens === null
                ? null
                : role.latestContextTokens === 0
                  ? '上下文已清空'
                  : role.contextWindow
                    ? `上下文 ${formatTokenCount(role.latestContextTokens)}/${formatTokenCount(role.contextWindow)}`
                    : `上下文 ${formatTokenCount(role.latestContextTokens)}`
            const stepProgressLabel =
              role.totalStepCount > 0
                ? `${role.completedStepCount}/${role.totalStepCount} 步`
                : '规划/协同'
            const dotClass =
              role.status === 'running'
                ? 'bg-blue-500 animate-pulse'
                : role.status === 'completed'
                  ? 'bg-emerald-500'
                  : role.status === 'failed'
                    ? 'bg-rose-500'
                    : 'bg-[var(--text-tertiary)]/50'

            return (
              <div
                key={role.roleKey}
                className="flex flex-col justify-between gap-1 rounded-lg border border-[var(--border-whisper)] bg-[var(--surface-base)] px-2.5 py-1.5"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className={cn('size-1.5 shrink-0 rounded-full', dotClass)} />
                    <span className="truncate text-xs font-medium text-[var(--text-primary)]">
                      {role.roleName}
                    </span>
                    <span className="shrink-0 font-mono text-[10.5px] text-[var(--text-tertiary)]">
                      {stepProgressLabel}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {role.primaryThreadId && (
                      <button
                        type="button"
                        onClick={() => void handleOpenThread(role.primaryThreadId!)}
                        className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                        title={`打开${role.roleName}主对话`}
                      >
                        <MessageSquare className="size-3" />
                        <span>对话</span>
                      </button>
                    )}
                    {role.extraThreadIds.length > 0 && (
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          render={
                            <button
                              type="button"
                              className="cursor-pointer rounded bg-[var(--surface-pill)] px-1 py-0.5 font-mono text-[10px] text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                              title="查看该角色历史/并发子对话"
                            >
                              +{role.extraThreadIds.length}
                            </button>
                          }
                        />
                        <DropdownMenuContent side="bottom" align="end">
                          <DropdownMenuLabel>{role.roleName} 历史/并发对话</DropdownMenuLabel>
                          {role.extraThreadIds.map((tid, idx) => (
                            <DropdownMenuItem key={tid} onClick={() => void handleOpenThread(tid)}>
                              <span className="truncate">子对话 #{idx + 1}</span>
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10.5px] text-[var(--text-tertiary)]">
                  <span className="truncate font-mono">
                    {role.usage.totalTokens > 0
                      ? `${formatTokenCount(role.usage.totalTokens)} tok${cacheLabel ? ` · ${cacheLabel}` : ''}`
                      : formatShortModel(role.modelId)}
                  </span>
                  {ctxLabel && (
                    <span className="shrink-0 font-mono text-[var(--text-secondary)]">
                      {ctxLabel}
                    </span>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}

      <Tabs
        value={activeTab}
        onValueChange={(val) => onTabChange(val as TeamDetailTab)}
        className="flex min-h-0 flex-1 flex-col"
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-whisper)] px-4 py-2">
          <TabsList size="sm" variant="pill">
            <TabsTab value="plan">
              实施计划 ({completedCount}/{enabledSteps.length})
            </TabsTab>
            <TabsTab value="board">
              协同板 ({run.boardMessages.length})
            </TabsTab>
            <TabsTab value="delivery">
              改动与交付 ({run.changedFiles.length})
            </TabsTab>
          </TabsList>
        </div>

        {/* Tab 1: Plan & Per-Step Role/CLI/Model Controls */}
        <TabsPanel value="plan" className="min-h-0 flex-1 overflow-hidden">
          <SheetBody className="h-full space-y-0">
            {/* Deduped read-only banner when TeamNoticeRow in source thread owns the live action */}
            {delegateApprovalToNotice && openBlockingNotice && (
              <div className="-mx-4 -mt-4 mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-whisper)] bg-amber-500/[0.08] px-4 py-3 text-xs dark:bg-amber-500/[0.14]">
                <div className="flex min-w-0 flex-1 items-center gap-2 text-amber-800 dark:text-amber-200">
                  <ShieldAlert className="size-4 shrink-0" />
                  <span className="truncate font-medium">待确认：{openBlockingNotice.title}</span>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    closeTeamRunDetail()
                    requestAnimationFrame(() => scrollToTeamNotice(openBlockingNotice.id))
                  }}
                >
                  返回对话时间线处理
                </Button>
              </div>
            )}

            {/* Active Runtime CLI Approval Gate (fallback ONLY when no live TeamNoticeRow exists) */}
            {!delegateApprovalToNotice && run.pendingApproval && (
              <div className="-mx-4 -mt-4 mb-4 border-b border-[var(--border-whisper)] bg-amber-500/[0.08] px-4 py-3.5 dark:bg-amber-500/[0.14]">
                <div className="flex items-start gap-2.5">
                  <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-amber-800 dark:text-amber-200">
                      <span>
                        {run.pendingApproval.kind === 'wf_pause'
                          ? run.wfCheckpoint?.pauseReason === 'workspace_busy'
                            ? '等待其他任务'
                            : '任务已暂停'
                          : run.pendingApproval.kind === 'do_plan_gate'
                            ? '确认计划与测试'
                            : run.pendingApproval.kind === 'requirements_gate'
                              ? '需求文件确认'
                              : run.pendingApproval.kind === 'freeze_decision'
                                ? '主控待拍板决策'
                                : run.pendingApproval.kind === 'freeze_confirm'
                                  ? '冻结计划确认'
                                  : run.pendingApproval.kind === 'test_cases_gate'
                                    ? '测试用例确认'
                                    : run.pendingApproval.kind === 'verify_gate'
                                      ? '开测确认'
                                      : run.pendingApproval.kind === 'tier_b_patch'
                                        ? 'Tier B 方案审批'
                                        : '待授权操作'}{' '}
                        · {run.pendingApproval.roleName}（
                        {PROVIDER_DISPLAY_NAMES[run.pendingApproval.provider]}）
                      </span>
                      {queuedCount > 0 && (
                        <span className="rounded bg-amber-500/14 px-1.5 py-0.5 text-[10.5px] font-medium">
                          另有 {queuedCount} 项排队
                        </span>
                      )}
                    </div>
                    <p className="text-xs font-medium text-[var(--text-primary)]">
                      {run.pendingApproval.title}
                    </p>

                    {run.pendingApproval.kind === 'verify_gate' && run.pendingApproval.verifyGate ? (
                      <div className="space-y-1.5 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                        <div>
                          <span className="font-medium text-[var(--text-primary)]">
                            变更文件 {run.pendingApproval.verifyGate.changedFiles.length} 个：
                          </span>
                          <span className="font-mono">
                            {run.pendingApproval.verifyGate.changedFiles
                              .slice(0, 12)
                              .map((f) => `${f.path} (+${f.additions}/-${f.deletions})`)
                              .join('，')}
                            {run.pendingApproval.verifyGate.changedFiles.length > 12
                              ? ` +${run.pendingApproval.verifyGate.changedFiles.length - 12}`
                              : ''}
                          </span>
                        </div>
                        <div>
                          <span className="font-medium text-[var(--text-primary)]">本地门禁：</span>
                          {run.pendingApproval.verifyGate.gateResults.length === 0
                            ? '未配置'
                            : run.pendingApproval.verifyGate.gateResults
                                .map(
                                  (g) =>
                                    `${g.stepTitle} ${g.results.every((r) => r.passed) ? '通过' : '未通过'}`
                                )
                                .join('；')}
                        </div>
                        {run.pendingApproval.verifyGate.scopeViolations.length > 0 && (
                          <div className="text-rose-700 dark:text-rose-300">
                            <span className="font-medium">越界文件：</span>
                            {run.pendingApproval.verifyGate.scopeViolations
                              .map((v) => `${v.stepTitle} → ${v.files.join(', ')}`)
                              .join('；')}
                          </div>
                        )}
                        {run.pendingApproval.verifyGate.uncheckedTasks.length > 0 && (
                          <div>
                            <span className="font-medium text-[var(--text-primary)]">未完成实施项：</span>
                            {run.pendingApproval.verifyGate.uncheckedTasks.map((t) => t.title).join('，')}
                          </div>
                        )}
                        <div>
                          <span className="font-medium text-[var(--text-primary)]">累计 Token：</span>
                          {formatTokenCount(run.pendingApproval.verifyGate.totalTokens)}
                        </div>
                      </div>
                    ) : (
                      run.pendingApproval.detail && (
                        <pre className="max-h-40 overflow-auto rounded-lg bg-[var(--surface-canvas)]/85 px-2.5 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-[var(--text-secondary)]">
                          {run.pendingApproval.detail}
                        </pre>
                      )
                    )}

                    {approvalHasStructuredOptions && (
                      <div className="divide-y divide-[var(--border-whisper)]">
                        {run.pendingApproval.options
                          .filter((o) =>
                            run.pendingApproval?.kind === 'freeze_decision'
                              ? true
                              : o.id.startsWith('approve_patch:')
                          )
                          .map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => setSelectedApprovalOption(opt.id)}
                              className={cn(
                                'flex w-full cursor-pointer flex-col items-start gap-0.5 rounded-lg px-2 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                                selectedApprovalOption === opt.id
                                  ? 'bg-[var(--surface-active)]'
                                  : 'hover:bg-[var(--surface-hover)]'
                              )}
                            >
                              <span className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]">
                                {selectedApprovalOption === opt.id ? (
                                  <CheckCircle2 className="size-3.5 shrink-0" />
                                ) : (
                                  <Circle className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
                                )}
                                {opt.label}
                                {opt.recommended && (
                                  <span className="rounded bg-teal-500/12 px-1.5 py-0.5 text-[10px] font-medium text-teal-700 dark:bg-teal-500/20 dark:text-teal-300">
                                    推荐
                                  </span>
                                )}
                              </span>
                              {opt.description && (
                                <span className="pl-5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                                  {opt.description}
                                </span>
                              )}
                            </button>
                          ))}
                      </div>
                    )}

                    {(approvalHasStructuredOptions ||
                      run.pendingApproval.kind === 'verify_gate' ||
                      run.pendingApproval.kind === 'requirements_gate' ||
                      run.pendingApproval.kind === 'do_plan_gate' ||
                      run.pendingApproval.kind === 'wf_pause') && (
                      <div className="-m-1 p-1">
                        <input
                          type="text"
                          value={approvalNoteDraft}
                          onChange={(e) => setApprovalNoteDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.nativeEvent.isComposing || e.keyCode === 229) return
                            if (e.key === 'Enter' && selectedApprovalOption) {
                              e.preventDefault()
                              void handleResolveApproval(selectedApprovalOption)
                            }
                          }}
                          placeholder="可选：补充意见（会一并交给主控 / 记录到协同板）…"
                          className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                        />
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      {approvalHasStructuredOptions && (
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={busyAction !== null || !selectedApprovalOption}
                          onClick={() =>
                            selectedApprovalOption && void handleResolveApproval(selectedApprovalOption)
                          }
                        >
                          {busyAction === `approval:${selectedApprovalOption}` ? (
                            <Loader2 className="size-3.5 animate-spin" />
                          ) : (
                            <Check className="size-3.5" />
                          )}
                          {run.pendingApproval.kind === 'freeze_decision'
                            ? '提交选择并输出冻结版'
                            : '批准所选方案并打补丁'}
                        </Button>
                      )}
                      {run.pendingApproval.options
                        .filter(
                          (o) =>
                            !(
                              approvalHasStructuredOptions &&
                              (run.pendingApproval?.kind === 'freeze_decision' ||
                                o.id.startsWith('approve_patch:'))
                            )
                        )
                        .map((opt) => (
                          <Button
                            key={opt.id}
                            variant={
                              !approvalHasStructuredOptions &&
                              ((opt.kind ?? '').startsWith('allow') || opt.recommended)
                                ? 'primary'
                                : 'ghost'
                            }
                            size="sm"
                            disabled={busyAction !== null}
                            onClick={() => void handleResolveApproval(opt.id)}
                          >
                            {opt.label}
                          </Button>
                        ))}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Guided /dev Plan Review & Inline Revision Band */}
            {run.flowKind === 'guided_plan' &&
              run.status === 'awaiting_run' &&
              run.guidedPlanMarkdown && (
                <div className="-mx-4 -mt-4 mb-4 border-b border-[var(--border-whisper)] bg-sky-500/[0.06] px-4 py-3 dark:bg-sky-500/[0.11]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]">
                      <span>
                        实施计划待核实（由
                        {run.guidedPlannerRole === 'implementer' ? '实施角色' : '主控角色'}生成）
                      </span>
                      {(run.guidedPlanRevisionCount ?? 0) > 1 && (
                        <span className="rounded bg-[var(--surface-pill)] px-1.5 py-0.5 text-[10.5px] font-normal text-[var(--text-secondary)]">
                          第 {run.guidedPlanRevisionCount} 版
                        </span>
                      )}
                    </div>
                    {run.specPackageId && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          if (run.specPackageId) {
                            usePmStore.getState().setSelectedSpecId(run.specPackageId)
                          }
                          openCommandCenter('specs', run.projectId)
                          onClose()
                        }}
                      >
                        查看需求规范
                      </Button>
                    )}
                  </div>
                  <pre className="mt-2 max-h-48 overflow-y-auto rounded-lg bg-[var(--surface-canvas)]/80 px-2.5 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-[var(--text-secondary)]">
                    {run.guidedPlanMarkdown}
                  </pre>
                  {!run.guidedFlow && !run.frozenAt && (
                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                      <div className="-m-1 min-w-0 flex-1 p-1">
                        <input
                          type="text"
                          value={planRevisionDraft}
                          onChange={(e) => setPlanRevisionDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.nativeEvent.isComposing || e.keyCode === 229) return
                            if (e.key === 'Enter') {
                              e.preventDefault()
                              void handleReviseGuidedPlan()
                            }
                          }}
                          placeholder="输入需要调整或补充的计划意见，按 Enter 交规划角色原会话修订…"
                          className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                        />
                      </div>
                      <Button
                        variant="soft"
                        size="sm"
                        disabled={!planRevisionDraft.trim() || busyAction !== null}
                        onClick={() => void handleReviseGuidedPlan()}
                      >
                        {busyAction === 'revise-plan' ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <Send className="size-3.5" />
                        )}
                        按意见修订
                      </Button>
                    </div>
                  )}
                </div>
              )}

            {/* T11 (AC-23): Flat, single-layer Guided Handoff Progress, Cold-Read Report & Freeze Record */}
            {run.flowKind === 'guided_plan' &&
              (guidedPhaseSteps.length > 0 ||
                guidedPlanTaskProgress ||
                run.guidedBundle ||
                run.adoptedPlan ||
                run.coldReadReport ||
                run.leadFreeze) && (
                <div className="mb-4 divide-y divide-[var(--border-whisper)] border-b border-[var(--border-whisper)] pb-3">
                  {/* Phase stepper + test policy + plan progress x/y */}
                  <div className="space-y-2.5 py-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1 text-[11.5px]">
                        {guidedPhaseSteps.map((phaseStep, idx) => (
                          <div key={phaseStep.key} className="inline-flex items-center gap-1">
                            {idx > 0 && (
                              <ChevronRight className="size-3 shrink-0 text-[var(--text-tertiary)]/60" />
                            )}
                            <span
                              className={cn(
                                'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5',
                                phaseStep.state === 'active'
                                  ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                                  : phaseStep.state === 'done'
                                    ? 'text-[var(--text-secondary)]'
                                    : 'text-[var(--text-tertiary)]'
                              )}
                            >
                              {phaseStep.state === 'done' && (
                                <Check className="size-3 shrink-0 text-emerald-500" strokeWidth={2.25} />
                              )}
                              <span>{phaseStep.label}</span>
                            </span>
                          </div>
                        ))}
                      </div>
                      {guidedTestPolicyBadge && (
                        <Tooltip content={guidedTestPolicyBadge.reason}>
                          <span
                            className={cn(
                              'cursor-help rounded-md px-2 py-0.5 text-[11px] font-medium',
                              guidedTestPolicyBadge.tone === 'smoke_only'
                                ? 'bg-amber-500/10 text-amber-700 dark:bg-amber-500/18 dark:text-amber-300'
                                : 'bg-sky-500/10 text-sky-700 dark:bg-sky-500/18 dark:text-sky-300'
                            )}
                          >
                            {guidedTestPolicyBadge.label}
                          </span>
                        </Tooltip>
                      )}
                    </div>

                    {guidedPlanTaskProgress && (
                      <div className="flex items-center gap-3 text-xs">
                        <span className="shrink-0 font-medium text-[var(--text-secondary)] tabular-nums">
                          计划进度 {guidedPlanTaskProgress.done}/{guidedPlanTaskProgress.total}
                        </span>
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--surface-pill)]">
                          <div
                            className="h-full rounded-full bg-emerald-500 transition-[width] duration-200"
                            style={{
                              width: `${Math.round(
                                (guidedPlanTaskProgress.done / guidedPlanTaskProgress.total) * 100
                              )}%`
                            }}
                          />
                        </div>
                      </div>
                    )}

                    {(run.guidedBundle &&
                      (run.guidedBundle.specPath ||
                        run.guidedBundle.nativePath ||
                        run.guidedBundle.implPath ||
                        run.guidedBundle.acceptPath)) && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {(
                            [
                              ['需求文档', run.guidedBundle.specPath],
                              ['原始计划', run.guidedBundle.nativePath],
                              ['冻结计划', run.guidedBundle.implPath],
                              ['验收用例', run.guidedBundle.acceptPath]
                            ] as Array<[string, string | null]>
                          )
                            .filter((entry): entry is [string, string] => Boolean(entry[1]))
                            .map(([label, relPath]) => (
                              <button
                                key={relPath}
                                type="button"
                                onClick={() => {
                                  openRightDrawerTab('files', relPath)
                                  onClose()
                                }}
                                title={relPath}
                                className="inline-flex h-7 max-w-[240px] cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--surface-pill)] px-2 text-[11.5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                              >
                                <FileText className="size-3 shrink-0" />
                                <span className="shrink-0 font-medium">{label}</span>
                                <span className="truncate font-mono text-[10.5px] opacity-75">
                                  {relPath.split('/').pop()}
                                </span>
                              </button>
                            ))}
                        </div>
                      )}

                    {!run.guidedBundle && run.adoptedPlan && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(
                          [
                            ['设计与契约', run.adoptedPlan.designPath],
                            ['任务包', run.adoptedPlan.implPath],
                            ['验收用例', run.adoptedPlan.acceptPath]
                          ] as Array<[string, string | null]>
                        )
                          .filter((entry): entry is [string, string] => Boolean(entry[1]))
                          .map(([label, relPath]) => (
                            <button
                              key={relPath}
                              type="button"
                              onClick={() => {
                                openRightDrawerTab('files', relPath)
                                onClose()
                              }}
                              title={relPath}
                              className="inline-flex h-7 max-w-[240px] cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--surface-pill)] px-2 text-[11.5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                            >
                              <FileText className="size-3 shrink-0" />
                              <span className="shrink-0 font-medium">{label}</span>
                              <span className="truncate font-mono text-[10.5px] opacity-75">
                                {relPath.split('/').pop()}
                              </span>
                            </button>
                          ))}
                      </div>
                    )}
                  </div>

                  {/* Cold-Read Report (Flow A) */}
                  {run.coldReadReport && (
                    <div className="space-y-2 py-3 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-[var(--text-primary)]">冷读报告</span>
                        <span
                          className={cn(
                            'rounded-md px-1.5 py-0.5 text-[10.5px] font-medium',
                            run.coldReadReport.readyAsIs
                              ? 'bg-emerald-500/10 text-emerald-700 dark:bg-emerald-500/18 dark:text-emerald-300'
                              : 'bg-amber-500/10 text-amber-700 dark:bg-amber-500/18 dark:text-amber-300'
                          )}
                        >
                          {run.coldReadReport.readyAsIs ? '可直接开工' : '需主控优化答复'}
                        </span>
                      </div>
                      {run.coldReadReport.understanding && (
                        <p className="leading-relaxed text-[var(--text-secondary)]">
                          {run.coldReadReport.understanding}
                        </p>
                      )}
                      {run.coldReadReport.questions.length > 0 && (
                        <div className="space-y-1">
                          <div className="text-[11px] font-medium text-[var(--text-tertiary)]">
                            疑问（{run.coldReadReport.questions.length}）
                          </div>
                          <ul className="space-y-1 text-[11.5px] text-[var(--text-secondary)]">
                            {run.coldReadReport.questions.map((q) => (
                              <li key={q.id} className="leading-relaxed">
                                <span className="font-mono font-medium text-[var(--text-primary)]">
                                  {q.id}
                                </span>
                                ：{q.text}
                                {q.ref && (
                                  <span className="ml-1.5 font-mono text-[10.5px] text-[var(--text-tertiary)]">
                                    ({q.ref})
                                  </span>
                                )}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {run.coldReadReport.risks.length > 0 && (
                        <div className="space-y-1">
                          <div className="text-[11px] font-medium text-[var(--text-tertiary)]">
                            风险（{run.coldReadReport.risks.length}）
                          </div>
                          <ul className="list-disc space-y-0.5 pl-4 text-[11.5px] text-[var(--text-secondary)]">
                            {run.coldReadReport.risks.map((risk, idx) => (
                              <li key={idx}>{risk}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {run.coldReadReport.suggestions.length > 0 && (
                        <div className="space-y-1">
                          <div className="text-[11px] font-medium text-[var(--text-tertiary)]">
                            修改建议（{run.coldReadReport.suggestions.length}）
                          </div>
                          <ul className="space-y-1 text-[11.5px] text-[var(--text-secondary)]">
                            {run.coldReadReport.suggestions.map((s) => (
                              <li key={s.id} className="leading-relaxed">
                                <span className="font-mono font-medium text-[var(--text-primary)]">
                                  {s.id}
                                </span>
                                ：{s.text}
                                {s.ref && (
                                  <span className="ml-1.5 font-mono text-[10.5px] text-[var(--text-tertiary)]">
                                    ({s.ref})
                                  </span>
                                )}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Lead Freeze Record */}
                  {run.leadFreeze && (
                    <div className="space-y-2 py-3 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-[var(--text-primary)]">冻结记录</span>
                        {run.leadFreeze.autoNormalized && (
                          <span className="rounded-md bg-amber-500/10 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-700 dark:bg-amber-500/18 dark:text-amber-300">
                            已自动规整
                          </span>
                        )}
                        {run.leadFreeze.testPolicyVetoed && (
                          <span className="rounded-md bg-sky-500/10 px-1.5 py-0.5 text-[10.5px] font-medium text-sky-700 dark:bg-sky-500/18 dark:text-sky-300">
                            小改动门槛否决
                          </span>
                        )}
                      </div>
                      {run.leadFreeze.summary && (
                        <p className="leading-relaxed text-[var(--text-secondary)]">
                          {run.leadFreeze.summary}
                        </p>
                      )}
                      {run.leadFreeze.userChoice && (
                        <div className="bg-sky-500/[0.06] px-2.5 py-2 text-[11.5px] text-[var(--text-secondary)] dark:bg-sky-500/[0.11]">
                          <span className="font-medium text-[var(--text-primary)]">用户选择：</span>
                          <span>{run.leadFreeze.userChoice.label || run.leadFreeze.userChoice.optionId}</span>
                          {run.leadFreeze.userChoice.note && (
                            <span className="ml-1.5 text-[var(--text-tertiary)]">
                              （补充：{run.leadFreeze.userChoice.note}）
                            </span>
                          )}
                        </div>
                      )}
                      {run.leadFreeze.answers.length > 0 && (
                        <div className="space-y-1">
                          <div className="text-[11px] font-medium text-[var(--text-tertiary)]">
                            主控答复（{run.leadFreeze.answers.length}）
                          </div>
                          <ul className="space-y-1 text-[11.5px] text-[var(--text-secondary)]">
                            {run.leadFreeze.answers.map((a) => (
                              <li key={a.id} className="leading-relaxed">
                                <span className="font-mono font-medium text-[var(--text-primary)]">
                                  {a.id}
                                </span>
                                ：{a.text}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {run.leadFreeze.changes.length > 0 && (
                        <div className="space-y-1">
                          <div className="text-[11px] font-medium text-[var(--text-tertiary)]">
                            相对原始计划修改点（{run.leadFreeze.changes.length}）
                          </div>
                          <ul className="list-disc space-y-0.5 pl-4 text-[11.5px] text-[var(--text-secondary)]">
                            {run.leadFreeze.changes.map((ch, idx) => (
                              <li key={idx}>{ch}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

            {/* Non-blocking Guided Plan Coordinator Test Cases Banner */}
            {run.flowKind === 'guided_plan' &&
              run.guidedTestCases &&
              !(run.workflowMode && run.guidedTestCases.status === 'pending') &&
              run.pendingApproval?.kind !== 'test_cases_gate' && (
                <div
                  className={cn(
                    '-mx-4 -mt-4 mb-4 border-b border-[var(--border-whisper)] px-4 py-3',
                    run.guidedTestCases.status === 'failed'
                      ? 'bg-rose-500/[0.08] dark:bg-rose-500/[0.14]'
                      : run.guidedTestCases.status === 'pending'
                        ? 'bg-sky-500/[0.07] dark:bg-sky-500/[0.12]'
                        : 'bg-[var(--surface-hover)]/60'
                  )}
                >
                  {run.guidedTestCases.status === 'pending' && statusMeta.isActive && (
                    <div className="flex flex-wrap items-center justify-between gap-2.5">
                      <div className="min-w-0 flex-1 text-xs">
                        <div className="font-medium text-[var(--text-primary)]">
                          是否需要根据本次改动编写测试用例进行测试？
                        </div>
                        <p className="mt-0.5 text-[11.5px] text-[var(--text-secondary)]">
                          选「是」将同步编写测试用例并追加独立测试验收；选「否」则不写测试用例，仅由实施端完成代码与冒烟测试。
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={busyAction !== null}
                          onClick={() => void handleRespondGuidedTestCases('write')}
                        >
                          是，编写测试用例
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={busyAction !== null}
                          onClick={() => void handleRespondGuidedTestCases('skip')}
                        >
                          否，仅实施端冒烟
                        </Button>
                      </div>
                    </div>
                  )}
                  {run.guidedTestCases.status === 'writing' && (
                    <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-primary)]">
                      <span className="inline-flex items-center gap-2">
                        <Loader2 className="size-3.5 animate-spin text-blue-500" />
                        测试角色正在并行编写验收测试用例…
                      </span>
                      {run.guidedTestCases.threadId && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            const tid = run.guidedTestCases?.threadId
                            if (tid) void handleOpenThread(tid)
                          }}
                        >
                          查看对话
                        </Button>
                      )}
                    </div>
                  )}
                  {run.guidedTestCases.status === 'ready' && (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300">
                        <CheckCircle2 className="size-3.5" />
                        {run.guidedTestCases.summary || '测试用例已就绪'}
                        {run.guidedTestCases.acceptPath
                          ? `（${run.guidedTestCases.acceptPath}）`
                          : '（已同步项目管理）'}
                      </span>
                      {run.specPackageId && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            if (run.specPackageId) {
                              usePmStore.getState().setSelectedSpecId(run.specPackageId)
                            }
                            openCommandCenter('specs', run.projectId)
                            onClose()
                          }}
                        >
                          查看需求规范
                        </Button>
                      )}
                    </div>
                  )}
                  {run.guidedTestCases.status === 'skipped' && (
                    <div className="text-xs text-[var(--text-secondary)]">
                      已跳过测试用例（仅由实施端完成代码与冒烟测试）
                    </div>
                  )}
                  {run.guidedTestCases.status === 'failed' && (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-rose-700 dark:text-rose-300">
                      <span>编写测试用例失败：{run.guidedTestCases.error || '未知错误'}</span>
                      {!run.workflowMode && (
                        <div className="flex items-center gap-2">
                          <Button
                            variant="primary"
                            size="sm"
                            disabled={busyAction !== null}
                            onClick={() => void handleRespondGuidedTestCases('write')}
                          >
                            重试编写
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={busyAction !== null}
                            onClick={() => void handleRespondGuidedTestCases('skip')}
                          >
                            跳过测试
                          </Button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

            {/* Active Tier C Triad Blocker Decision Gate */}
            {!run.pendingApproval && run.activeBlocker && run.activeBlocker.tier === 'tier_c' && (
              <div className="-mx-4 -mt-4 mb-4 border-b border-[var(--border-whisper)] bg-amber-500/[0.08] px-4 py-3.5 dark:bg-amber-500/[0.14]">
                <div className="flex items-start gap-2.5">
                  <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-amber-800 dark:text-amber-200">
                      <span>Tier C 阻断待拍板 · {run.activeBlocker.stepTitle}</span>
                      {queuedCount > 0 && (
                        <span className="rounded bg-amber-500/14 px-1.5 py-0.5 text-[10.5px] font-medium">
                          另有 {queuedCount} 项排队
                        </span>
                      )}
                    </div>
                    <p className="text-xs font-medium text-[var(--text-primary)]">
                      {run.activeBlocker.title}
                    </p>
                    {run.activeBlocker.rootCause && (
                      <p className="text-xs text-[var(--text-secondary)]">
                        <span className="font-medium text-[var(--text-primary)]">根因：</span>
                        {run.activeBlocker.rootCause}
                      </p>
                    )}
                    {run.activeBlocker.detail && !run.activeBlocker.suggestedOptions?.length && (
                      <p className="max-h-32 overflow-auto whitespace-pre-wrap text-xs leading-relaxed text-[var(--text-secondary)]">
                        {run.activeBlocker.detail}
                      </p>
                    )}

                    {run.activeBlocker.leadBriefing ? (
                      <div className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                        <Loader2 className="size-3.5 animate-spin" />
                        <span>主控正在整理推荐方案…</span>
                        {leadThreadIds[0] && (
                          <button
                            type="button"
                            onClick={() => void handleOpenThread(run.coordinatorThreadId ?? leadThreadIds[0]!)}
                            className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                          >
                            <ExternalLink className="size-3" />
                            查看主控会话
                          </button>
                        )}
                      </div>
                    ) : (
                      run.activeBlocker.suggestedOptions &&
                      run.activeBlocker.suggestedOptions.length > 0 && (
                        <div className="divide-y divide-[var(--border-whisper)]">
                          {run.activeBlocker.suggestedOptions.map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => setSelectedBlockerOption(opt.id)}
                              className={cn(
                                'flex w-full cursor-pointer flex-col items-start gap-0.5 rounded-lg px-2 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                                selectedBlockerOption === opt.id
                                  ? 'bg-[var(--surface-active)]'
                                  : 'hover:bg-[var(--surface-hover)]'
                              )}
                            >
                              <span className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]">
                                {selectedBlockerOption === opt.id ? (
                                  <CheckCircle2 className="size-3.5 shrink-0" />
                                ) : (
                                  <Circle className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
                                )}
                                方案 {opt.id}：{opt.label}
                                {run.activeBlocker?.recommendedOptionId === opt.id && (
                                  <span className="rounded bg-teal-500/12 px-1.5 py-0.5 text-[10px] font-medium text-teal-700 dark:bg-teal-500/20 dark:text-teal-300">
                                    推荐
                                  </span>
                                )}
                                {opt.risk && (
                                  <span className="text-[10.5px] font-normal text-[var(--text-tertiary)]">
                                    风险 {opt.risk}
                                  </span>
                                )}
                              </span>
                              {opt.description && (
                                <span className="pl-5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                                  {opt.description}
                                </span>
                              )}
                              {opt.affectedFiles && opt.affectedFiles.length > 0 && (
                                <span className="pl-5 font-mono text-[10.5px] text-[var(--text-tertiary)]">
                                  {opt.affectedFiles.join(', ')}
                                </span>
                              )}
                            </button>
                          ))}
                        </div>
                      )
                    )}

                    <div className="-m-1 p-1">
                      <input
                        type="text"
                        value={blockerDecisionDraft}
                        disabled={Boolean(run.activeBlocker.leadBriefing)}
                        onChange={(e) => setBlockerDecisionDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing || e.keyCode === 229) return
                          if (e.key === 'Enter' && (blockerDecisionDraft.trim() || selectedBlockerOption)) {
                            e.preventDefault()
                            void handleResolveTierCBlocker('apply_decision')
                          }
                        }}
                        placeholder={
                          run.activeBlocker.suggestedOptions?.length
                            ? '可选：补充说明（与所选方案一起交给主控修订三件套）…'
                            : '输入你的拍板决定，主控将按此更新三件套契约与实施计划…'
                        }
                        className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)] disabled:opacity-60"
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={
                          Boolean(run.activeBlocker.leadBriefing) ||
                          busyAction !== null ||
                          !(
                            blockerDecisionDraft.trim() ||
                            (run.activeBlocker.suggestedOptions?.length && selectedBlockerOption)
                          )
                        }
                        onClick={() => void handleResolveTierCBlocker('apply_decision')}
                      >
                        {busyAction === 'blocker:apply_decision' ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <Check className="size-3.5" />
                        )}
                        确认拍板并修订
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busyAction !== null}
                        onClick={() => void handleResolveTierCBlocker('manual_takeover')}
                      >
                        改为我手动处理
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busyAction !== null}
                        onClick={() => void handleResolveTierCBlocker('skip_step')}
                      >
                        跳过此步
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Active Manual Action Gate (manual steps, takeover, missing-tag decisions) */}
            {!run.pendingApproval &&
              manualWaitingStep &&
              (!run.activeBlocker || run.activeBlocker.stepId !== manualWaitingStep.id) && (
              <div className="-mx-4 -mt-4 mb-4 border-b border-[var(--border-whisper)] bg-amber-500/[0.08] px-4 py-3.5 dark:bg-amber-500/[0.14]">
                <div className="flex items-start gap-2.5">
                  <Hand className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="text-xs font-semibold text-amber-800 dark:text-amber-200">
                      {manualWaitingStep.manualKind === 'question'
                        ? '等待回答提问'
                        : manualWaitingStep.manualKind === 'user_input'
                          ? '等待回复'
                          : manualWaitingStep.takeover?.active
                            ? '已接管'
                            : '待手动确认'}{' '}
                      · 步骤 #{manualWaitingStep.order}：{manualWaitingStep.title}
                    </div>
                    <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                      {manualWaitingStep.manualInstruction || manualWaitingStep.description}
                    </p>
                    {manualWaitingStep.manualKind === 'question' ? (
                      <div className="flex flex-wrap items-center gap-2">
                        {manualWaitingStep.threadId && (
                          <Button
                            variant="primary"
                            size="sm"
                            onClick={() => void handleOpenThread(manualWaitingStep.threadId!)}
                          >
                            <ExternalLink className="size-3.5" />
                            进入对话作答
                          </Button>
                        )}
                      </div>
                    ) : manualWaitingStep.manualKind === 'user_input' ? (
                      <>
                        <div className="-m-1 p-1">
                          <input
                            type="text"
                            value={manualNoteDraft}
                            onChange={(e) => setManualNoteDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.nativeEvent.isComposing || e.keyCode === 229) return
                              if (e.key === 'Enter') {
                                e.preventDefault()
                                if (manualNoteDraft.trim()) {
                                  void handleHandback(manualWaitingStep.id, 'resume')
                                }
                              }
                            }}
                            placeholder="输入要回复给该角色的信息或口令，按 Enter 发送…"
                            className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                          />
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            variant="primary"
                            size="sm"
                            disabled={!manualNoteDraft.trim() || busyAction !== null}
                            onClick={() => void handleHandback(manualWaitingStep.id, 'resume')}
                          >
                            {busyAction === `handback:resume:${manualWaitingStep.id}` ? (
                              <Loader2 className="size-3.5 animate-spin" />
                            ) : (
                              <Check className="size-3.5" />
                            )}
                            发送回复并继续
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={busyAction !== null}
                            onClick={() => void handleCompleteManual(manualWaitingStep.id)}
                          >
                            标记已完成
                          </Button>
                          {manualWaitingStep.threadId && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => void handleOpenThread(manualWaitingStep.threadId!)}
                            >
                              <ExternalLink className="size-3.5" />
                              打开会话
                            </Button>
                          )}
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="-m-1 p-1">
                          <input
                            type="text"
                            value={manualNoteDraft}
                            onChange={(e) => setManualNoteDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.nativeEvent.isComposing || e.keyCode === 229) return
                              if (e.key === 'Enter') {
                                e.preventDefault()
                                void handleCompleteManual(manualWaitingStep.id)
                              }
                            }}
                            placeholder="可选：填写手动操作备注或回执信息…"
                            className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                          />
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            variant="primary"
                            size="sm"
                            disabled={busyAction !== null}
                            onClick={() =>
                              void (manualWaitingStep.takeover?.active
                                ? handleHandback(manualWaitingStep.id, 'mark_done')
                                : handleCompleteManual(manualWaitingStep.id))
                            }
                          >
                            {busyAction === `manual:${manualWaitingStep.id}` ||
                            busyAction === `handback:mark_done:${manualWaitingStep.id}` ? (
                              <Loader2 className="size-3.5 animate-spin" />
                            ) : (
                              <Check className="size-3.5" />
                            )}
                            {manualWaitingStep.takeover?.active ? '交回·标记完成' : '我已改完，继续'}
                          </Button>
                          {!manualWaitingStep.manualAction && manualWaitingStep.threadId && (
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={busyAction !== null}
                              onClick={() => void handleHandback(manualWaitingStep.id, 'resume')}
                            >
                              <RefreshCw className="size-3.5" />
                              {manualWaitingStep.takeover?.active ? '交回·AI 继续' : '让 AI 再跑一轮'}
                            </Button>
                          )}
                          {manualWaitingStep.threadId && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => void handleOpenThread(manualWaitingStep.threadId!)}
                            >
                              <ExternalLink className="size-3.5" />
                              打开会话
                            </Button>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Prompt & Overview */}
            <SheetSection heading="原始需求与协同策略">
              <p className="text-xs leading-relaxed text-[var(--text-primary)]">{run.userPrompt}</p>
              {run.summary && (
                <p className="text-xs leading-relaxed text-[var(--text-secondary)]">{run.summary}</p>
              )}
              {run.sharedContextPack && (
                <div className="rounded-lg bg-sky-500/[0.06] px-2.5 py-2 text-[11.5px] leading-relaxed text-[var(--text-secondary)] dark:bg-sky-500/[0.11]">
                  <div className="mb-0.5 font-medium text-sky-700 dark:text-sky-300">
                    强脑共享蓝图上下文（下游直接复用，省重复搜仓 Token）
                  </div>
                  <div className="whitespace-pre-wrap">{run.sharedContextPack}</div>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px] text-[var(--text-tertiary)]">
                <span>
                  规划总控：{PROVIDER_DISPLAY_NAMES[run.coordinatorProvider]} ·{' '}
                  {formatShortModel(run.coordinatorModelId)}
                </span>
                {run.complexity && <span>复杂度：{run.complexity} 级</span>}
                <span>
                  {run.enableDeterministicGate !== false
                    ? '0-Token 本地门禁已启用'
                    : '本地门禁已关闭'}
                </span>
              </div>
            </SheetSection>

            {/* Step List */}
            <SheetSection
              heading={`实施步骤 (${enabledSteps.length} 项生效)`}
              action={
                canEditPlan ? (
                  <span className="text-[11px] text-[var(--text-tertiary)]">
                    启动前可逐项改配角色、Agent CLI 与模型
                  </span>
                ) : undefined
              }
            >
              {run.steps.length === 0 ? (
                <div className="flex items-center gap-2 py-4 text-xs text-[var(--text-tertiary)]">
                  {run.status === 'planning' ? (
                    <>
                      <Loader2 className="size-3.5 animate-spin text-blue-500" />
                      <span>规划总控正在分析代码仓库并生成实施步骤…</span>
                    </>
                  ) : (
                    <span>暂无实施步骤</span>
                  )}
                </div>
              ) : (
                <div className="space-y-4">
                  {stepGroups.map((group) => {
                    const collapsed = Boolean(collapsedGroups[group.key])
                    return (
                      <div key={group.key}>
                        {group.label && (
                          <button
                            type="button"
                            onClick={() =>
                              setCollapsedGroups((prev) => ({ ...prev, [group.key]: !prev[group.key] }))
                            }
                            className="mb-1.5 flex w-full cursor-pointer items-center gap-1.5 rounded-md py-1 text-left text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                          >
                            {collapsed ? (
                              <ChevronRight className="size-3" />
                            ) : (
                              <ChevronDown className="size-3" />
                            )}
                            <span>{group.label}</span>
                            <span className="tabular-nums text-[var(--text-tertiary)]">
                              {group.steps.filter((st) => st.status === 'completed').length}/{group.steps.length}
                            </span>
                          </button>
                        )}
                        {!collapsed && (
                          <div className="divide-y divide-[var(--border-whisper)]">
                            {group.steps.map((step) => renderStep(step))}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </SheetSection>
          </SheetBody>
        </TabsPanel>

        {/* Tab 2: Shared Team Board (Swarm-inspired #seq message log + live @handle steering) */}
        <TabsPanel value="board" className="min-h-0 flex-1 overflow-hidden">
          <div className="flex h-full flex-col">
            <SheetBody className="min-h-0 flex-1">
            {run.boardMessages.length === 0 ? (
              <div className="flex h-48 flex-col items-center justify-center gap-2 text-xs text-[var(--text-tertiary)]">
                <MessageSquareText className="size-5 opacity-60" />
                <span>协同板尚无协作消息</span>
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-whisper)]">
                {run.boardMessages.map((msg) => {
                  const badge = BOARD_MESSAGE_KIND_LABELS[msg.kind]
                  return (
                    <div key={msg.id} className="space-y-1.5 py-3 first:pt-0 last:pb-0">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                          <span className="font-mono text-[11px] text-[var(--text-tertiary)]">
                            #{msg.seq}
                          </span>
                          <span className={cn('rounded px-1.5 py-0.5 text-[10.5px] font-medium', badge.pillClass)}>
                            {badge.label}
                          </span>
                          <span className="font-medium text-[var(--text-primary)]">
                            {msg.fromRole}
                          </span>
                          {msg.toRole && (
                            <>
                              <ArrowRight className="size-3 text-[var(--text-tertiary)]" />
                              <span className="text-[var(--text-secondary)]">{msg.toRole}</span>
                            </>
                          )}
                          {msg.provider && (
                            <span className="inline-flex items-center gap-1 rounded bg-[var(--surface-pill)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-tertiary)]">
                              <ProviderIcon provider={msg.provider} className="size-2.5" />
                              <span>{formatShortModel(msg.modelId)}</span>
                            </span>
                          )}
                          {msg.refs && msg.refs.length > 0 && (
                            <span className="rounded bg-[var(--surface-hover)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-tertiary)]">
                              引用 {msg.refs.map((r) => `#${r}`).join(' ')}
                            </span>
                          )}
                        </div>
                        <span className="font-mono text-[11px] text-[var(--text-tertiary)]">
                          {formatShortDateTime(msg.createdAt)}
                        </span>
                      </div>

                      <p className="text-xs leading-relaxed whitespace-pre-wrap text-[var(--text-secondary)]">
                        {msg.content}
                      </p>

                      {msg.artifactFiles.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          {msg.artifactFiles.map((filePath) => (
                            <span
                              key={filePath}
                              className="inline-flex items-center gap-1 rounded bg-[var(--surface-hover)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]"
                            >
                              <FileTypeIcon
                                name={filePath.split('/').pop() || filePath}
                                className="size-3 shrink-0"
                              />
                              {filePath}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </SheetBody>

          {/* Interactive Live Steering Bar (direct @handle wakeup without nested cards) */}
          <div className="shrink-0 space-y-2 border-t border-[var(--border-whisper)] px-4 py-3">
            {run.steps.length > 0 && (
              <div className="-m-1 flex flex-wrap items-center gap-1 p-1">
                <span className="mr-0.5 text-[11px] text-[var(--text-tertiary)]">定向唤醒：</span>
                <button
                  type="button"
                  onClick={() => setBoardTargetHandle(null)}
                  className={cn(
                    'cursor-pointer rounded-md px-2 py-0.5 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                    boardTargetHandle === null
                      ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]'
                  )}
                >
                  全体广播
                </button>
                {run.steps
                  .filter((s) => s.enabled && !s.manualAction)
                  .map((step) => {
                    const handle = step.workerHandle ?? step.roleKey
                    const selected = boardTargetHandle === handle
                    return (
                      <button
                        key={step.id}
                        type="button"
                        onClick={() => setBoardTargetHandle(selected ? null : handle)}
                        className={cn(
                          'cursor-pointer rounded-md px-2 py-0.5 font-mono text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                          selected
                            ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]'
                        )}
                      >
                        @{handle}
                      </button>
                    )
                  })}
              </div>
            )}
            <div className="-m-1 flex items-center gap-2 p-1">
              <input
                type="text"
                value={boardDraft}
                onChange={(e) => setBoardDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    void handlePostBoardMessage()
                  }
                }}
                placeholder={
                  boardTargetHandle
                    ? `给 @${boardTargetHandle} 下发实时指令并立即唤醒其线程…`
                    : '在协同板发布实时指令，输入 @handle 可唤醒指定成员…'
                }
                className="h-8 min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
              />
              <Button
                variant="primary"
                size="sm"
                disabled={!boardDraft.trim() || busyAction !== null}
                onClick={() => void handlePostBoardMessage()}
              >
                {busyAction === 'post-board' ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Send className="size-3.5" />
                )}
                发送
              </Button>
            </div>
          </div>
          </div>
        </TabsPanel>

        {/* Tab 3: Real Git Diff & Project Management Delivery Sync */}
        <TabsPanel value="delivery" className="min-h-0 flex-1 overflow-hidden">
          <SheetBody className="h-full space-y-0">
            {/* Single-row KPI strip with vertical hairline dividers (anti-nesting) */}
            <SheetSection heading="交付汇总">
              <div className="grid grid-cols-4 divide-x divide-[var(--border-whisper)] py-1">
                <div className="pr-3">
                  <div className="text-[11px] text-[var(--text-tertiary)]">参与角色</div>
                  <div className="mt-0.5 text-sm font-semibold tabular-nums text-[var(--text-primary)]">
                    {uniqueRoles.length}
                  </div>
                </div>
                <div className="px-3">
                  <div className="text-[11px] text-[var(--text-tertiary)]">改动文件</div>
                  <div className="mt-0.5 text-sm font-semibold tabular-nums text-[var(--text-primary)]">
                    {run.changedFiles.length}
                  </div>
                </div>
                <div className="px-3">
                  <div className="text-[11px] text-[var(--text-tertiary)]">代码变更</div>
                  <div className="mt-0.5 font-mono text-xs font-semibold tabular-nums">
                    <span className="text-emerald-600 dark:text-emerald-400">+{totalAdditions}</span>
                    <span className="mx-1 text-[var(--text-tertiary)]">/</span>
                    <span className="text-rose-600 dark:text-rose-400">-{totalDeletions}</span>
                  </div>
                </div>
                <div className="pl-3">
                  <div className="text-[11px] text-[var(--text-tertiary)]">执行耗时</div>
                  <div className="mt-0.5 text-sm font-semibold tabular-nums text-[var(--text-primary)]">
                    {formatDurationShort(durationMs)}
                  </div>
                </div>
              </div>

              {(run.baseCommit || run.finalCommit) && (
                <div className="flex flex-wrap items-center gap-2 pt-2 text-xs text-[var(--text-secondary)]">
                  <GitCommitHorizontal className="size-3.5 text-[var(--text-tertiary)]" />
                  <span className="font-mono text-[11px]">
                    {run.baseCommit ? run.baseCommit.slice(0, 8) : 'HEAD'}
                  </span>
                  {run.finalCommit && run.finalCommit !== run.baseCommit && (
                    <>
                      <ArrowRight className="size-3 text-[var(--text-tertiary)]" />
                      <span className="font-mono text-[11px] font-medium text-[var(--text-primary)]">
                        {run.finalCommit.slice(0, 8)}
                      </span>
                    </>
                  )}
                </div>
              )}
            </SheetSection>

            {/* Linked Project Management Records */}
            <SheetSection heading="项目管理同步状态">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="space-y-0.5">
                  <div className="font-medium text-[var(--text-primary)]">
                    {linkedWorkItem
                      ? `[${linkedWorkItem.code}] ${linkedWorkItem.title}`
                      : run.workItemId
                        ? `已关联工作项（${run.workItemId}）`
                        : '规划完成后自动登记工作项与实施计划'}
                  </div>
                  <div className="text-[11.5px] text-[var(--text-tertiary)]">
                    {run.status === 'completed'
                      ? '工作项已自动流转为「已完成」，并归档至项目研发变更时间轴'
                      : '协同验收通过后将自动更新工作项为「已完成」并沉淀变更记录'}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  {run.workItemId && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        onClose()
                        openProjectPlugin('board', run.projectId)
                      }}
                    >
                      <Kanban className="size-3.5" />
                      打开看板
                    </Button>
                  )}
                  {run.workItemId && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        onClose()
                        openWorkItemDetail(run.workItemId)
                      }}
                    >
                      查看工作项
                    </Button>
                  )}
                  <Button
                    variant="soft"
                    size="sm"
                    onClick={() => {
                      onClose()
                      openCommandCenter('overview', run.projectId)
                    }}
                  >
                    <FolderKanban className="size-3.5" />
                    项目管理总览
                  </Button>
                </div>
              </div>
            </SheetSection>

            {/* Real Changed Files */}
            <SheetSection
              heading={`工作区实际改动文件 (${run.changedFiles.length})`}
              action={
                run.changedFiles.length > 0 ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      onClose()
                      openRightDrawerTab('git')
                    }}
                  >
                    <FileDiff className="size-3.5" />
                    打开 Git Diff
                  </Button>
                ) : undefined
              }
            >
              {run.changedFiles.length === 0 ? (
                <p className="text-xs text-[var(--text-tertiary)]">
                  {run.status === 'completed'
                    ? '本次协同未产生额外 Git 工作区文件差异。'
                    : '执行并验收完成后将自动采集真实 Git 文件改动明细。'}
                </p>
              ) : (
                <div className="divide-y divide-[var(--border-whisper)]">
                  {run.changedFiles.map((file) => (
                    <button
                      key={file.path}
                      type="button"
                      onClick={() => {
                        onClose()
                        openRightDrawerTab('git', file.path)
                      }}
                      className="flex w-full cursor-pointer items-center justify-between gap-2 py-2 text-left text-xs transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                    >
                      <span className="flex min-w-0 items-center gap-2 font-mono text-[11.5px] text-[var(--text-primary)]">
                        <FileTypeIcon
                          name={file.path.split('/').pop() || file.path}
                          className="size-3.5 shrink-0"
                        />
                        <span className="truncate">{file.path}</span>
                      </span>
                      <span className="shrink-0 font-mono text-[11px] tabular-nums">
                        <span className="text-emerald-600 dark:text-emerald-400">
                          +{file.additions}
                        </span>{' '}
                        <span className="text-rose-600 dark:text-rose-400">-{file.deletions}</span>
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </SheetSection>
          </SheetBody>
        </TabsPanel>
      </Tabs>

      <SheetFooter className="justify-between">
        <Button
          variant="ghost"
          size="sm"
          disabled={busyAction !== null || statusMeta.isActive}
          onClick={() => void handleDelete()}
          className="text-rose-600 hover:bg-rose-500/10 hover:text-rose-600 dark:text-rose-400"
        >
          <Trash2 className="size-3.5" />
          删除记录
        </Button>

        <div className="flex items-center gap-2">
          {statusMeta.isActive && (
            <Button
              variant="ghost"
              size="sm"
              disabled={busyAction !== null}
              onClick={() => void handleCancel()}
            >
              {busyAction === 'cancel' ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Square className="size-3" />
              )}
              停止协同
            </Button>
          )}
          {canEditPlan && (
            <Button
              variant="primary"
              size="sm"
              disabled={busyAction !== null || enabledSteps.length === 0}
              onClick={() => void handleLaunch()}
            >
              {busyAction === 'run' ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Play className="size-3.5 fill-current" />
              )}
              {run.status === 'awaiting_run'
                ? run.flowKind === 'guided_plan'
                  ? '核实通过 · 启动实施'
                  : '批准并启动 (Run)'
                : '重新启动'}
            </Button>
          )}
          <SheetClose render={<Button variant="soft" size="sm">关闭</Button>} />
        </div>
      </SheetFooter>
    </>
  )
}

export function TeamRunDetailSheet(): React.JSX.Element {
  const activeDetailRunId = useTeamStore((s) => s.activeDetailRunId)
  const activeDetailTab = useTeamStore((s) => s.activeDetailTab)
  const runsById = useTeamStore((s) => s.runsById)
  const setActiveDetailTab = useTeamStore((s) => s.setActiveDetailTab)
  const closeTeamRunDetail = useTeamStore((s) => s.closeTeamRunDetail)

  const run = activeDetailRunId ? (runsById[activeDetailRunId] ?? null) : null

  return (
    <Sheet
      open={run !== null}
      onOpenChange={(open) => {
        if (!open) closeTeamRunDetail()
      }}
    >
      <SheetPortal>
        <SheetBackdrop />
        <SheetPopup
          side="right"
          resizable
          defaultWidth={920}
          minWidth={580}
          maxWidth={1280}
          storageKey="aidevlib:team-detail-sheet-width"
        >
          {run && (
            <TeamRunDetailContent
              run={run}
              activeTab={activeDetailTab}
              onTabChange={setActiveDetailTab}
              onClose={closeTeamRunDetail}
            />
          )}
        </SheetPopup>
      </SheetPortal>
    </Sheet>
  )
}
