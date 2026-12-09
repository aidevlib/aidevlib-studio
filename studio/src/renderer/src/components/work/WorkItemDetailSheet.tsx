import { useMemo, useState } from 'react'
import { Checkbox as BaseCheckbox } from '@base-ui/react/checkbox'
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  FileDiff,
  FileText,
  GitCommitHorizontal,
  Loader2,
  MessageSquare,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Users,
  Wrench,
  X
} from 'lucide-react'
import type {
  PlanRecord,
  WorkItemPriority,
  WorkItemRecord,
  WorkItemStatus
} from '@aidevlib/agent-chat-engine'
import { useWorkStore } from '@/store/work-store'
import { useTeamStore } from '@/store/team-store'
import { useWorkbenchStore } from '@/store/workbench-store'
import { getUnmetDependencies } from '@/modules/board/board-utils'
import { TEAM_RUN_STATUS_META } from '@/modules/team/team-constants'
import {
  Sheet,
  SheetBackdrop,
  SheetBody,
  SheetClose,
  SheetFooter,
  SheetHeader,
  SheetPortal,
  SheetPopup,
  SheetSection,
  SheetTitle
} from '@/components/ui/sheet'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/menu'
import { Tooltip } from '@/components/ui/tooltip'
import { showToast } from '@/components/ui/toast'
import { FileTypeIcon } from '@/components/file-tree'
import { KindBadge, PriorityGlyph, StatusGlyph } from './StatusGlyph'
import {
  WORK_ITEM_PRIORITIES,
  WORK_ITEM_PRIORITY_ORDER,
  WORK_ITEM_STATUSES,
  WORK_ITEM_STATUS_ORDER,
  parseChangedFiles,
  parseWorkItemMeta,
  type BugSeverity
} from './work-types'
import { useZoneFeedback } from '@/lib/useZoneFeedback'
import { cn } from '@/lib/cn'

const BUG_SEVERITY_OPTIONS: ReadonlyArray<{ value: BugSeverity; label: string; textClass: string }> =
  [
    { value: 'critical', label: '严重 (Critical)', textClass: 'text-rose-600 dark:text-rose-400' },
    { value: 'major', label: '主要 (Major)', textClass: 'text-amber-600 dark:text-amber-400' },
    { value: 'minor', label: '次要 (Minor)', textClass: 'text-[var(--text-secondary)]' },
    { value: 'trivial', label: '轻微 (Trivial)', textClass: 'text-[var(--text-tertiary)]' }
  ]

function formatBugSeverityLabel(severity: string | undefined): string {
  const found = BUG_SEVERITY_OPTIONS.find((opt) => opt.value === severity)
  return found ? found.label : '未指定严重级别'
}

interface WorkItemDetailContentProps {
  item: WorkItemRecord
  plans: readonly PlanRecord[]
  isLaunching: boolean
  isThreadRunning: boolean
  onClose: () => void
}

function WorkItemDetailContent({
  item,
  plans,
  isLaunching,
  isThreadRunning,
  onClose
}: WorkItemDetailContentProps): React.JSX.Element {
  const updateWorkItem = useWorkStore((s) => s.updateWorkItem)
  const workItems = useWorkStore((s) => s.workItems)
  const deleteWorkItem = useWorkStore((s) => s.deleteWorkItem)
  const createStep = useWorkStore((s) => s.createStep)
  const toggleStep = useWorkStore((s) => s.toggleStep)
  const deleteStep = useWorkStore((s) => s.deleteStep)
  const requestLaunchExecution = useWorkStore((s) => s.requestLaunchExecution)
  const acceptWorkItem = useWorkStore((s) => s.acceptWorkItem)
  const rejectWorkItem = useWorkStore((s) => s.rejectWorkItem)

  const activeModuleId = useWorkbenchStore((s) => s.activeModuleId)
  const selectThread = useWorkbenchStore((s) => s.selectThread)
  const openCopilot = useWorkbenchStore((s) => s.openCopilot)
  const openRightDrawerTab = useWorkbenchStore((s) => s.openRightDrawerTab)
  const setActiveModule = useWorkbenchStore((s) => s.setActiveModule)
  const teamRunsById = useTeamStore((s) => s.runsById)
  const openTeamRunDetail = useTeamStore((s) => s.openTeamRunDetail)

  const feedback = useZoneFeedback()

  const linkedTeamRun = useMemo(() => {
    const matches = Object.values(teamRunsById).filter((r) => r.workItemId === item.id)
    if (matches.length === 0) return null
    matches.sort((a, b) => b.updatedAt - a.updatedAt)
    return matches[0] ?? null
  }, [item.id, teamRunsById])

  const parsedMeta = useMemo(() => parseWorkItemMeta(item.metaJson), [item.metaJson])
  const planScopedItems = useMemo(
    () => (item.planId ? workItems.filter((w) => w.planId === item.planId) : workItems),
    [workItems, item.planId]
  )
  const unmetDeps = useMemo(
    () => getUnmetDependencies(parsedMeta.dependsOn, planScopedItems),
    [parsedMeta.dependsOn, planScopedItems]
  )
  const hasTriadMeta =
    (parsedMeta.dependsOn?.length ?? 0) > 0 ||
    (parsedMeta.smokeAcs?.length ?? 0) > 0 ||
    (parsedMeta.modifyFiles?.length ?? 0) > 0 ||
    (parsedMeta.createFiles?.length ?? 0) > 0 ||
    (parsedMeta.refFiles?.length ?? 0) > 0 ||
    Boolean(parsedMeta.outOfScope) ||
    Boolean(parsedMeta.basis) ||
    Boolean(parsedMeta.planPreflightAt)
  const changedFiles = useMemo(
    () => parseChangedFiles(item.changedFilesJson),
    [item.changedFilesJson]
  )
  const linkedPlan = useMemo(
    () => (item.planId ? (plans.find((p) => p.id === item.planId) ?? null) : null),
    [item.planId, plans]
  )

  // Nullable local drafts: null means follow live item prop (zero sync effects, never clobbers edits)
  const [titleDraft, setTitleDraft] = useState<string | null>(null)
  const [moduleTagDraft, setModuleTagDraft] = useState<string | null>(null)
  const [descriptionDraft, setDescriptionDraft] = useState<string | null>(null)
  const [acceptanceDraft, setAcceptanceDraft] = useState<string | null>(null)
  const [reproDraft, setReproDraft] = useState<string | null>(null)
  const [errorLogDraft, setErrorLogDraft] = useState<string | null>(null)
  const [rootCauseDraft, setRootCauseDraft] = useState<string | null>(null)
  const [newStepTitle, setNewStepTitle] = useState('')
  const [addingStep, setAddingStep] = useState(false)

  // Inline review & destructive action panels (anti-nesting: flat borderless strips, no cards)
  const [reviewPanel, setReviewPanel] = useState<'none' | 'accept' | 'reject'>('none')
  const [commitChanges, setCommitChanges] = useState(false)
  const [commitMessage, setCommitMessage] = useState(
    `${item.kind === 'bug' ? 'fix' : 'feat'}(${item.code}): ${item.title}`
  )
  const [rejectFeedback, setRejectFeedback] = useState('')
  const [submittingReview, setSubmittingReview] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)

  const titleValue = titleDraft ?? item.title
  const moduleTagValue = moduleTagDraft ?? item.moduleTag
  const descriptionValue = descriptionDraft ?? item.descriptionMd
  const acceptanceValue = acceptanceDraft ?? item.acceptanceMd
  const reproValue = reproDraft ?? parsedMeta.reproSteps ?? ''
  const errorLogValue = errorLogDraft ?? parsedMeta.errorLog ?? ''
  const rootCauseValue = rootCauseDraft ?? parsedMeta.rootCause ?? ''

  const steps = item.steps ?? []
  const doneStepsCount = steps.filter((step) => step.isDone).length
  const statusMeta = WORK_ITEM_STATUSES[item.status]
  const priorityMeta = WORK_ITEM_PRIORITIES[item.priority]

  const persistPatch = async (
    patch: Parameters<typeof updateWorkItem>[1],
    successMsg = '已保存'
  ): Promise<void> => {
    try {
      await updateWorkItem(item.id, patch)
      feedback.triggerSuccess(successMsg)
    } catch (err) {
      feedback.triggerError(err instanceof Error ? err.message : '保存失败，请重试')
    }
  }

  const commitTitle = (): void => {
    const next = titleValue.trim()
    setTitleDraft(null)
    if (!next) return
    if (next !== item.title) {
      void persistPatch({ title: next })
    }
  }

  const commitModuleTag = (): void => {
    const next = moduleTagValue.trim()
    setModuleTagDraft(null)
    if (next !== item.moduleTag) {
      void persistPatch({ moduleTag: next })
    }
  }

  const commitDescription = (): void => {
    const next = descriptionValue
    setDescriptionDraft(null)
    if (next !== item.descriptionMd) {
      void persistPatch({ descriptionMd: next })
    }
  }

  const commitAcceptance = (): void => {
    const next = acceptanceValue
    setAcceptanceDraft(null)
    if (next !== item.acceptanceMd) {
      void persistPatch({ acceptanceMd: next })
    }
  }

  const commitBugMeta = (
    overrides?: Partial<{
      severity: BugSeverity
      reproSteps: string
      errorLog: string
      rootCause: string
    }>
  ): void => {
    const nextMeta = {
      ...parsedMeta,
      severity: overrides?.severity ?? parsedMeta.severity,
      reproSteps: overrides?.reproSteps ?? reproValue,
      errorLog: overrides?.errorLog ?? errorLogValue,
      rootCause: overrides?.rootCause ?? rootCauseValue
    }
    setReproDraft(null)
    setErrorLogDraft(null)
    setRootCauseDraft(null)
    const serialized = JSON.stringify(nextMeta)
    if (serialized !== item.metaJson) {
      void persistPatch({ metaJson: serialized })
    }
  }

  const handleStatusChange = (nextStatus: WorkItemStatus): void => {
    if (nextStatus === item.status) return
    void persistPatch({ status: nextStatus }, `状态已更新为「${WORK_ITEM_STATUSES[nextStatus].label}」`)
  }

  const handlePriorityChange = (nextPriority: WorkItemPriority): void => {
    if (nextPriority === item.priority) return
    void persistPatch({ priority: nextPriority }, `优先级已设为 ${WORK_ITEM_PRIORITIES[nextPriority].code}`)
  }

  const handlePlanChange = (nextPlanId: string | null): void => {
    if (nextPlanId === item.planId) return
    void persistPatch({ planId: nextPlanId }, nextPlanId ? '已关联计划' : '已取消关联计划')
  }

  const handleAddStep = async (): Promise<void> => {
    const trimmed = newStepTitle.trim()
    if (!trimmed || addingStep) return
    setAddingStep(true)
    try {
      await createStep({
        workItemId: item.id,
        title: trimmed,
        sortOrder: steps.length
      })
      setNewStepTitle('')
      feedback.triggerSuccess('已添加步骤')
    } catch (err) {
      feedback.triggerError(err instanceof Error ? err.message : '添加步骤失败')
    } finally {
      setAddingStep(false)
    }
  }

  const handleToggleStep = async (stepId: string, nextDone: boolean): Promise<void> => {
    try {
      await toggleStep(item.id, stepId, nextDone)
      feedback.triggerSuccess(item.planId ? '已更新步骤并同步至计划文档' : '已更新步骤')
    } catch (err) {
      feedback.triggerError(err instanceof Error ? err.message : '更新步骤失败')
    }
  }

  const handleDeleteStep = async (stepId: string): Promise<void> => {
    try {
      await deleteStep(item.id, stepId)
      feedback.triggerSuccess('已移除步骤')
    } catch (err) {
      feedback.triggerError(err instanceof Error ? err.message : '移除步骤失败')
    }
  }

  const handleOpenThread = (): void => {
    if (!item.activeThreadId) return
    const ctx = {
      entityType: 'work_item' as const,
      entityId: item.id,
      label: `${item.code} ${item.title}`
    }
    void selectThread(item.activeThreadId)
    if (activeModuleId === 'chat') {
      setActiveModule('chat')
    } else {
      openCopilot(ctx)
    }
    onClose()
  }

  const handleOpenGitDiff = (filePath?: string): void => {
    openRightDrawerTab('git', filePath ?? changedFiles[0]?.path)
    onClose()
  }

  const handleLaunchAgent = async (): Promise<void> => {
    try {
      const result = await requestLaunchExecution({
        workItemId: item.id,
        mode: item.kind === 'bug' ? 'fix_bug' : 'implement',
        reuseExistingThread: Boolean(item.activeThreadId)
      })
      if (result) {
        showToast(`已派发 ${item.code} 给 Agent 执行`, 'success')
        onClose()
      }
    } catch (err) {
      feedback.triggerError(err instanceof Error ? err.message : '启动 Agent 执行失败')
    }
  }

  const handleLaunchPlanPreflight = async (): Promise<void> => {
    try {
      const result = await requestLaunchExecution({
        workItemId: item.id,
        mode: 'plan_preflight',
        executionMode: 'plan',
        reuseExistingThread: Boolean(item.activeThreadId)
      })
      if (result) {
        showToast(`已发起 ${item.code} 只读 Plan 预检`, 'success')
        onClose()
      }
    } catch (err) {
      feedback.triggerError(err instanceof Error ? err.message : '启动 Plan 预检失败')
    }
  }

  const handleConfirmAccept = async (): Promise<void> => {
    if (submittingReview) return
    setSubmittingReview(true)
    try {
      const result = await acceptWorkItem({
        workItemId: item.id,
        commitChanges,
        commitMessage: commitChanges ? commitMessage.trim() : undefined
      })
      if (result.commitError) {
        feedback.triggerWarning(`提交未完成：${result.commitError}`)
        return
      }
      setReviewPanel('none')
      showToast(
        result.commitHash
          ? `${item.code} 已验收通过并提交 (${result.commitHash.slice(0, 7)})`
          : `${item.code} 已验收通过`,
        'success'
      )
      feedback.triggerSuccess('已验收通过')
    } catch (err) {
      feedback.triggerError(err instanceof Error ? err.message : '验收操作失败')
    } finally {
      setSubmittingReview(false)
    }
  }

  const handleConfirmReject = async (): Promise<void> => {
    const trimmed = rejectFeedback.trim()
    if (!trimmed) {
      feedback.triggerWarning('请先填写需要修改的审查反馈意见')
      return
    }
    if (submittingReview) return
    setSubmittingReview(true)
    try {
      await rejectWorkItem({
        workItemId: item.id,
        feedback: trimmed
      })
      setRejectFeedback('')
      setReviewPanel('none')
      showToast(`已将反馈发送至 ${item.code} 关联对话`, 'info')
      onClose()
    } catch (err) {
      feedback.triggerError(err instanceof Error ? err.message : '打回重做失败')
    } finally {
      setSubmittingReview(false)
    }
  }

  const handleConfirmDelete = async (): Promise<void> => {
    try {
      await deleteWorkItem(item.id)
      showToast(`已删除 ${item.code}`, 'info')
      onClose()
    } catch (err) {
      feedback.triggerError(err instanceof Error ? err.message : '删除工作项失败')
      setConfirmingDelete(false)
    }
  }

  const canLaunch =
    item.status === 'planning' || item.status === 'todo' || item.status === 'blocked'
  const isDescriptionDirty = descriptionDraft !== null && descriptionDraft !== item.descriptionMd
  const isAcceptanceDirty = acceptanceDraft !== null && acceptanceDraft !== item.acceptanceMd

  return (
    <>
      {/* Header: code badge, plan badge, editable title, close button */}
      <SheetHeader className="gap-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <KindBadge kind={item.kind} label={item.code} showIcon />
            {linkedPlan && (
              <span
                title={linkedPlan.sourcePath ?? linkedPlan.title}
                className="inline-flex max-w-[240px] items-center gap-1 truncate rounded-md bg-[var(--surface-pill)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]"
              >
                <FileText className="size-3 shrink-0 text-[var(--text-tertiary)]" />
                <span className="truncate">
                  {linkedPlan.code} · {linkedPlan.title}
                </span>
              </span>
            )}
            {parsedMeta.orphaned && (
              <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/[0.08] px-1.5 py-0.5 text-[11px] text-amber-600 dark:bg-amber-500/[0.12] dark:text-amber-400">
                文档已移除条目
              </span>
            )}
          </div>
          <SheetClose />
        </div>

        <SheetTitle className="sr-only">
          {item.code} {item.title}
        </SheetTitle>

        <div className="-m-1 p-1">
          <input
            type="text"
            value={titleValue}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === 'Enter') {
                e.preventDefault()
                e.currentTarget.blur()
              } else if (e.key === 'Escape') {
                setTitleDraft(null)
                e.currentTarget.blur()
              }
            }}
            aria-label="工作项标题"
            placeholder="输入标题…"
            className="w-full rounded-lg bg-transparent px-1.5 py-1 text-[15px] font-semibold leading-snug text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] focus:bg-[var(--surface-pill)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
          />
        </div>

        {/* Inline flat property row (status, priority, plan, module tag) */}
        <div className="-m-1 flex flex-wrap items-center gap-1.5 p-1">
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <button
                  type="button"
                  className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--surface-pill)] px-2 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                >
                  <StatusGlyph status={item.status} animated={isThreadRunning} />
                  <span>{statusMeta.label}</span>
                  <ChevronDown className="size-3 text-[var(--text-tertiary)]" />
                </button>
              }
            />
            <DropdownMenuContent side="bottom" align="start">
              {WORK_ITEM_STATUS_ORDER.map((st) => {
                const meta = WORK_ITEM_STATUSES[st]
                return (
                  <DropdownMenuItem key={st} onClick={() => handleStatusChange(st)}>
                    <StatusGlyph status={st} />
                    <span className="flex-1">{meta.label}</span>
                    {item.status === st && <Check className="size-3.5 text-[var(--text-secondary)]" />}
                  </DropdownMenuItem>
                )
              })}
            </DropdownMenuContent>
          </DropdownMenu>

          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <button
                  type="button"
                  className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--surface-pill)] px-2 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                >
                  <PriorityGlyph priority={item.priority} />
                  <span>{priorityMeta.label}</span>
                  <ChevronDown className="size-3 text-[var(--text-tertiary)]" />
                </button>
              }
            />
            <DropdownMenuContent side="bottom" align="start">
              {WORK_ITEM_PRIORITY_ORDER.map((prio) => {
                const meta = WORK_ITEM_PRIORITIES[prio]
                return (
                  <DropdownMenuItem key={prio} onClick={() => handlePriorityChange(prio)}>
                    <PriorityGlyph priority={prio} />
                    <span className="flex-1">{meta.label}</span>
                    {item.priority === prio && (
                      <Check className="size-3.5 text-[var(--text-secondary)]" />
                    )}
                  </DropdownMenuItem>
                )
              })}
            </DropdownMenuContent>
          </DropdownMenu>

          {plans.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <button
                    type="button"
                    className="inline-flex h-7 max-w-[160px] cursor-pointer items-center gap-1 rounded-lg bg-[var(--surface-pill)] px-2 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  >
                    <span className="truncate">{linkedPlan ? linkedPlan.code : '关联计划'}</span>
                    <ChevronDown className="size-3 shrink-0 text-[var(--text-tertiary)]" />
                  </button>
                }
              />
              <DropdownMenuContent side="bottom" align="start" className="max-w-[260px]">
                <DropdownMenuItem onClick={() => handlePlanChange(null)}>
                  <span className="flex-1 text-[var(--text-secondary)]">不关联计划</span>
                  {item.planId === null && <Check className="size-3.5" />}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {plans.map((plan) => (
                  <DropdownMenuItem key={plan.id} onClick={() => handlePlanChange(plan.id)}>
                    <span className="truncate flex-1">
                      {plan.code} · {plan.title}
                    </span>
                    {item.planId === plan.id && <Check className="size-3.5 shrink-0" />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          <input
            type="text"
            value={moduleTagValue}
            onChange={(e) => setModuleTagDraft(e.target.value)}
            onBlur={commitModuleTag}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === 'Enter') {
                e.preventDefault()
                e.currentTarget.blur()
              } else if (e.key === 'Escape') {
                setModuleTagDraft(null)
                e.currentTarget.blur()
              }
            }}
            aria-label="模块标签"
            placeholder="# 模块标签"
            className="h-7 w-28 rounded-lg bg-[var(--surface-pill)] px-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
          />
        </div>
      </SheetHeader>

      {/* Borderless semantic zone feedback bar (success fades in 1.5s, warning/error persists) */}
      {feedback.tone !== 'idle' && feedback.message && (
        <div
          role={feedback.tone === 'error' ? 'alert' : 'status'}
          className={cn(
            'flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-whisper)] px-4 py-2 text-xs',
            feedback.className,
            feedback.textClassName
          )}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            {feedback.tone === 'success' && <CheckCircle2 className="size-3.5 shrink-0" />}
            {feedback.tone === 'warning' && <AlertTriangle className="size-3.5 shrink-0" />}
            {feedback.tone === 'error' && <AlertCircle className="size-3.5 shrink-0" />}
            <span className="truncate">{feedback.message}</span>
          </div>
          {feedback.tone !== 'success' && (
            <button
              type="button"
              aria-label="关闭提示"
              onClick={feedback.clear}
              className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-[var(--surface-hover)]"
            >
              <X className="size-3" />
            </button>
          )}
        </div>
      )}

      {/* Linked /team multi-agent plan strip (borderless, zero nested card) */}
      {linkedTeamRun && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-whisper)] bg-blue-500/[0.05] px-4 py-2 text-xs dark:bg-blue-500/[0.10]">
          <div className="flex min-w-0 items-center gap-2">
            <Users className="size-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
            <span className="font-mono text-[11px] font-medium text-[var(--text-primary)]">
              /team
            </span>
            <span
              className={cn(
                'rounded px-1.5 py-0.5 text-[10.5px] font-medium',
                TEAM_RUN_STATUS_META[linkedTeamRun.status].pillClass
              )}
            >
              {TEAM_RUN_STATUS_META[linkedTeamRun.status].label}
            </span>
            <span className="truncate text-[var(--text-secondary)]">
              {linkedTeamRun.steps.filter((s) => s.enabled && s.status === 'completed').length}/
              {linkedTeamRun.steps.filter((s) => s.enabled).length} 步骤
            </span>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              onClose()
              openTeamRunDetail(linkedTeamRun.id, 'plan')
            }}
            className="h-6 shrink-0 px-2 text-[11.5px]"
          >
            查看协同计划 →
          </Button>
        </div>
      )}

      {/* Blocked reason notice (borderless semantic zone tint) */}
      {item.status === 'blocked' && parsedMeta.blockedReason && (
        <div className="flex shrink-0 items-start gap-2 border-b border-[var(--border-whisper)] bg-rose-500/[0.06] px-4 py-2.5 text-xs text-rose-600 dark:bg-rose-500/[0.12] dark:text-rose-400">
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
          <div className="min-w-0 flex-1 leading-relaxed">
            <span className="font-medium">阻塞原因：</span>
            <span>{parsedMeta.blockedReason}</span>
          </div>
        </div>
      )}

      {/* Scrollable interior body — strictly flat SheetSections, ZERO nested cards */}
      <SheetBody>
        {/* Section 1: Description Markdown */}
        <SheetSection
          heading="任务描述"
          action={
            isDescriptionDirty ? (
              <button
                type="button"
                onClick={commitDescription}
                className="cursor-pointer rounded-md bg-[var(--surface-pill)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-active)]"
              >
                保存
              </button>
            ) : undefined
          }
        >
          <textarea
            value={descriptionValue}
            onChange={(e) => setDescriptionDraft(e.target.value)}
            onBlur={commitDescription}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                commitDescription()
              }
            }}
            rows={4}
            placeholder="使用 Markdown 描述背景、目标与实现约束…"
            className="thin-scroll min-h-[88px] w-full resize-y rounded-lg bg-[var(--surface-pill)]/55 px-3 py-2 text-[13px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:bg-[var(--surface-pill)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
          />
        </SheetSection>

        {/* Section 2: Acceptance Criteria */}
        <SheetSection
          heading="验收标准"
          action={
            isAcceptanceDirty ? (
              <button
                type="button"
                onClick={commitAcceptance}
                className="cursor-pointer rounded-md bg-[var(--surface-pill)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-active)]"
              >
                保存
              </button>
            ) : undefined
          }
        >
          <textarea
            value={acceptanceValue}
            onChange={(e) => setAcceptanceDraft(e.target.value)}
            onBlur={commitAcceptance}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                commitAcceptance()
              }
            }}
            rows={3}
            placeholder="定义清晰的验证条件、边界行为或需通过的测试命令…"
            className="thin-scroll min-h-[72px] w-full resize-y rounded-lg bg-[var(--surface-pill)]/55 px-3 py-2 text-[13px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:bg-[var(--surface-pill)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
          />
        </SheetSection>

        {/* Section 2.5 (Triad / Structured Plan Meta): Dependencies, Target Files, OutOfScope, ACs */}
        {hasTriadMeta && (
          <SheetSection heading="结构化约束与范围">
            <div className="space-y-2.5 text-xs">
              {parsedMeta.planPreflightAt && (
                <div className="flex items-center gap-2 text-[11.5px] text-sky-700 dark:text-sky-300">
                  <ClipboardCheck className="size-3.5 shrink-0" />
                  <span>
                    已完成只读 Plan 预检（
                    {new Date(parsedMeta.planPreflightAt).toLocaleString('zh-CN', {
                      month: 'numeric',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit'
                    })}
                    ）
                  </span>
                </div>
              )}

              {(parsedMeta.dependsOn?.length ?? 0) > 0 && (
                <div className="space-y-1">
                  <div className="text-[11px] text-[var(--text-tertiary)]">前置依赖</div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {parsedMeta.dependsOn?.map((dep) => {
                      const isUnmet = unmetDeps.includes(dep)
                      return (
                        <span
                          key={dep}
                          className={cn(
                            'rounded-md px-1.5 py-0.5 font-mono text-[11px]',
                            isUnmet
                              ? 'bg-amber-500/[0.12] font-medium text-amber-700 dark:bg-amber-500/[0.2] dark:text-amber-300'
                              : 'bg-emerald-500/[0.1] text-emerald-700 dark:bg-emerald-500/[0.16] dark:text-emerald-300'
                          )}
                        >
                          {dep}
                          {isUnmet ? ' (未完成)' : ' ✓'}
                        </span>
                      )
                    })}
                  </div>
                </div>
              )}

              {(parsedMeta.smokeAcs?.length ?? 0) > 0 && (
                <div className="space-y-1">
                  <div className="text-[11px] text-[var(--text-tertiary)]">关联冒烟 AC</div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {parsedMeta.smokeAcs?.map((ac) => (
                      <span
                        key={ac}
                        className="rounded-md bg-[var(--surface-pill)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-primary)]"
                      >
                        {ac}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {(parsedMeta.modifyFiles?.length ?? 0) > 0 && (
                <div className="space-y-1">
                  <div className="text-[11px] text-[var(--text-tertiary)]">计划修改文件</div>
                  <div className="space-y-0.5 font-mono text-[11px] text-[var(--text-secondary)]">
                    {parsedMeta.modifyFiles?.map((f) => (
                      <div key={f} className="truncate">
                        {f}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {(parsedMeta.createFiles?.length ?? 0) > 0 && (
                <div className="space-y-1">
                  <div className="text-[11px] text-[var(--text-tertiary)]">计划新建文件</div>
                  <div className="space-y-0.5 font-mono text-[11px] text-[var(--text-secondary)]">
                    {parsedMeta.createFiles?.map((f) => (
                      <div key={f} className="truncate">
                        {f}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {(parsedMeta.refFiles?.length ?? 0) > 0 && (
                <div className="space-y-1">
                  <div className="text-[11px] text-[var(--text-tertiary)]">只读参考文件</div>
                  <div className="space-y-0.5 font-mono text-[11px] text-[var(--text-tertiary)]">
                    {parsedMeta.refFiles?.map((f) => (
                      <div key={f} className="truncate">
                        {f}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {parsedMeta.basis && (
                <div className="space-y-0.5">
                  <div className="text-[11px] text-[var(--text-tertiary)]">实现依据</div>
                  <div className="leading-relaxed text-[var(--text-secondary)]">
                    {parsedMeta.basis}
                  </div>
                </div>
              )}

              {parsedMeta.outOfScope && (
                <div className="space-y-0.5">
                  <div className="text-[11px] text-[var(--text-tertiary)]">边界 / 不修改</div>
                  <div className="leading-relaxed text-[var(--text-secondary)]">
                    {parsedMeta.outOfScope}
                  </div>
                </div>
              )}
            </div>
          </SheetSection>
        )}

        {/* Section 3 (Bug only): Severity, Repro Steps, Error Log, Root Cause */}
        {item.kind === 'bug' && (
          <SheetSection
            heading="缺陷诊断信息"
            action={
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <button
                      type="button"
                      className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md bg-[var(--surface-pill)] px-2 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                    >
                      <span>{formatBugSeverityLabel(parsedMeta.severity)}</span>
                      <ChevronDown className="size-3" />
                    </button>
                  }
                />
                <DropdownMenuContent side="bottom" align="end">
                  {BUG_SEVERITY_OPTIONS.map((opt) => (
                    <DropdownMenuItem
                      key={opt.value}
                      onClick={() => commitBugMeta({ severity: opt.value })}
                    >
                      <span className={cn('flex-1', opt.textClass)}>{opt.label}</span>
                      {parsedMeta.severity === opt.value && <Check className="size-3.5" />}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            }
          >
            <div className="space-y-3">
              <div className="space-y-1">
                <label
                  htmlFor="bug-repro-steps"
                  className="block text-[11.5px] text-[var(--text-tertiary)]"
                >
                  复现步骤
                </label>
                <textarea
                  id="bug-repro-steps"
                  value={reproValue}
                  onChange={(e) => setReproDraft(e.target.value)}
                  onBlur={() => commitBugMeta()}
                  rows={3}
                  placeholder="1. 打开页面…&#10;2. 点击…&#10;3. 观察到异常…"
                  className="thin-scroll w-full resize-y rounded-lg bg-[var(--surface-pill)]/55 px-3 py-2 text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:bg-[var(--surface-pill)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="bug-error-log"
                  className="block text-[11.5px] text-[var(--text-tertiary)]"
                >
                  报错日志 / 堆栈
                </label>
                <textarea
                  id="bug-error-log"
                  value={errorLogValue}
                  onChange={(e) => setErrorLogDraft(e.target.value)}
                  onBlur={() => commitBugMeta()}
                  rows={3}
                  placeholder="粘贴关键控制台错误或堆栈跟踪…"
                  className="thin-scroll w-full resize-y rounded-lg bg-[var(--surface-code)] px-3 py-2 font-mono text-[11.5px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="bug-root-cause"
                  className="block text-[11.5px] text-[var(--text-tertiary)]"
                >
                  根因分析备注
                </label>
                <textarea
                  id="bug-root-cause"
                  value={rootCauseValue}
                  onChange={(e) => setRootCauseDraft(e.target.value)}
                  onBlur={() => commitBugMeta()}
                  rows={2}
                  placeholder="定位到的根因与修复策略说明…"
                  className="thin-scroll w-full resize-y rounded-lg bg-[var(--surface-pill)]/55 px-3 py-2 text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:bg-[var(--surface-pill)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                />
              </div>
            </div>
          </SheetSection>
        )}

        {/* Section 4: Interactive Checklist Steps (syncs back to .md) */}
        <SheetSection
          heading={
            <span className="inline-flex items-center gap-1.5">
              <span>实施步骤</span>
              {steps.length > 0 && (
                <span className="font-mono text-[11px] text-[var(--text-tertiary)] tabular-nums">
                  {doneStepsCount}/{steps.length}
                </span>
              )}
            </span>
          }
          action={
            item.planId ? (
              <span className="text-[11px] text-[var(--text-tertiary)]">勾选同步写回计划文档</span>
            ) : undefined
          }
        >
          {steps.length > 0 && (
            <div className="flex flex-col gap-0.5">
              {steps.map((step) => (
                <div
                  key={step.id}
                  className="group flex items-start gap-2.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-[var(--surface-hover)]"
                >
                  <BaseCheckbox.Root
                    checked={step.isDone}
                    onCheckedChange={(checked) => void handleToggleStep(step.id, checked)}
                    aria-label={step.title}
                    className={cn(
                      'mt-0.5 inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-[5px] border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                      step.isDone
                        ? 'border-transparent bg-[var(--primary-bg)] text-[var(--primary-fg)]'
                        : 'border-[var(--border-subtle)] bg-transparent hover:border-[var(--text-secondary)]'
                    )}
                  >
                    <BaseCheckbox.Indicator className="flex items-center justify-center">
                      <Check className="size-3 stroke-[2.5]" />
                    </BaseCheckbox.Indicator>
                  </BaseCheckbox.Root>

                  <span
                    className={cn(
                      'min-w-0 flex-1 text-[13px] leading-snug',
                      step.isDone
                        ? 'text-[var(--text-tertiary)] line-through'
                        : 'text-[var(--text-primary)]'
                    )}
                  >
                    {step.title}
                  </span>

                  <button
                    type="button"
                    aria-label="删除步骤"
                    onClick={() => void handleDeleteStep(step.id)}
                    className="pointer-events-none inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--text-tertiary)] opacity-0 transition-opacity duration-120 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 hover:bg-[var(--surface-active)] hover:text-rose-500"
                  >
                    <Trash2 className="size-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Inline add step input (CJK IME guarded) */}
          <div className="flex items-center gap-1.5 pt-1">
            <input
              type="text"
              value={newStepTitle}
              onChange={(e) => setNewStepTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void handleAddStep()
                }
              }}
              placeholder="添加子步骤，按 Enter 确认…"
              className="h-8 min-w-0 flex-1 rounded-lg bg-[var(--surface-pill)]/65 px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:bg-[var(--surface-pill)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
            />
            <Button
              variant="soft"
              size="sm"
              disabled={!newStepTitle.trim() || addingStep}
              onClick={() => void handleAddStep()}
            >
              <Plus className="size-3.5" />
              添加
            </Button>
          </div>
        </SheetSection>

        {/* Section 5: Changed Files & Git Diff quick jump */}
        {changedFiles.length > 0 && (
          <SheetSection
            heading={
              <span className="inline-flex items-center gap-1.5">
                <span>关联改动文件</span>
                <span className="font-mono text-[11px] text-[var(--text-tertiary)] tabular-nums">
                  {changedFiles.length}
                </span>
              </span>
            }
            action={
              <button
                type="button"
                onClick={() => handleOpenGitDiff()}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              >
                <FileDiff className="size-3" />
                在右侧查看 Diff
              </button>
            }
          >
            <div className="flex flex-col gap-0.5">
              {changedFiles.map((file) => {
                const fileName = file.path.split('/').pop() ?? file.path
                return (
                  <button
                    key={file.path}
                    type="button"
                    onClick={() => handleOpenGitDiff(file.path)}
                    className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2 text-left text-xs text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  >
                    <FileTypeIcon name={fileName} className="size-3.5 shrink-0" />
                    <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]" title={file.path}>
                      {file.path}
                    </span>
                    <span className="shrink-0 font-mono text-[11px] tabular-nums">
                      {file.additions > 0 && (
                        <span className="text-emerald-600 dark:text-emerald-400">
                          +{file.additions}
                        </span>
                      )}
                      {file.additions > 0 && file.deletions > 0 && ' '}
                      {file.deletions > 0 && (
                        <span className="text-rose-600 dark:text-rose-400">-{file.deletions}</span>
                      )}
                    </span>
                  </button>
                )
              })}
            </div>

            {(item.baseCommit || item.headCommit) && (
              <div className="flex items-center gap-3 pt-1 font-mono text-[11px] text-[var(--text-tertiary)]">
                {item.baseCommit && (
                  <span className="inline-flex items-center gap-1">
                    <GitCommitHorizontal className="size-3" />
                    基线 {item.baseCommit.slice(0, 7)}
                  </span>
                )}
                {item.headCommit && (
                  <span className="inline-flex items-center gap-1">
                    <GitCommitHorizontal className="size-3" />
                    最新 {item.headCommit.slice(0, 7)}
                  </span>
                )}
              </div>
            )}
          </SheetSection>
        )}
      </SheetBody>

      {/* Inline Accept / Reject strip above footer (borderless zone tint, ZERO nested cards) */}
      {item.status === 'in_review' && reviewPanel === 'accept' && (
        <div className="shrink-0 space-y-2.5 border-t border-[var(--border-whisper)] bg-emerald-500/[0.06] px-4 py-3 dark:bg-emerald-500/[0.11]">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-emerald-700 dark:text-emerald-300">
              验收通过并标记为已完成
            </span>
            <button
              type="button"
              aria-label="收起验收确认"
              onClick={() => setReviewPanel('none')}
              className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="size-3.5" />
            </button>
          </div>

          <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text-primary)] select-none">
            <BaseCheckbox.Root
              checked={commitChanges}
              onCheckedChange={(checked) => setCommitChanges(checked)}
              className={cn(
                'inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-[5px] border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                commitChanges
                  ? 'border-transparent bg-[var(--primary-bg)] text-[var(--primary-fg)]'
                  : 'border-[var(--border-subtle)] bg-transparent'
              )}
            >
              <BaseCheckbox.Indicator className="flex items-center justify-center">
                <Check className="size-3 stroke-[2.5]" />
              </BaseCheckbox.Indicator>
            </BaseCheckbox.Root>
            <span>同时执行 Git Commit 提交当前改动</span>
          </label>

          {commitChanges && (
            <input
              type="text"
              value={commitMessage}
              onChange={(e) => setCommitMessage(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void handleConfirmAccept()
                }
              }}
              placeholder="输入提交信息…"
              className="h-8 w-full rounded-lg bg-[var(--surface-elevated)] px-2.5 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
            />
          )}

          <div className="flex items-center justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setReviewPanel('none')}>
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={submittingReview}
              onClick={() => void handleConfirmAccept()}
            >
              {submittingReview ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Check className="size-3.5" />
              )}
              {commitChanges ? '提交并标记完成' : '确认验收通过'}
            </Button>
          </div>
        </div>
      )}

      {item.status === 'in_review' && reviewPanel === 'reject' && (
        <div className="shrink-0 space-y-2.5 border-t border-[var(--border-whisper)] bg-amber-500/[0.06] px-4 py-3 dark:bg-amber-500/[0.11]">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-amber-700 dark:text-amber-300">
              打回重做（反馈将直接发送给关联 Agent 对话）
            </span>
            <button
              type="button"
              aria-label="收起打回表单"
              onClick={() => setReviewPanel('none')}
              className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="size-3.5" />
            </button>
          </div>

          <textarea
            value={rejectFeedback}
            onChange={(e) => setRejectFeedback(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                void handleConfirmReject()
              }
            }}
            rows={3}
            autoFocus
            placeholder="说明需要调整的代码细节、边界情况或未通过的测试（⌘Enter 发送）…"
            className="thin-scroll w-full resize-none rounded-lg bg-[var(--surface-elevated)] px-2.5 py-2 text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
          />

          <div className="flex items-center justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setReviewPanel('none')}>
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={!rejectFeedback.trim() || submittingReview}
              onClick={() => void handleConfirmReject()}
            >
              {submittingReview ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <RotateCcw className="size-3.5" />
              )}
              发送反馈并重做
            </Button>
          </div>
        </div>
      )}

      {/* Sticky Footer Action Bar */}
      <SheetFooter className="justify-between gap-2">
        <div className="flex items-center gap-1">
          {item.activeThreadId && (
            <Tooltip content="在对话中查看执行记录" side="top">
              <Button variant="ghost" size="sm" onClick={handleOpenThread}>
                <MessageSquare className="size-3.5" />
                关联对话
              </Button>
            </Tooltip>
          )}

          {confirmingDelete ? (
            <div className="flex items-center gap-1">
              <Button
                variant="destructive"
                size="sm"
                onClick={() => void handleConfirmDelete()}
              >
                确认删除
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setConfirmingDelete(false)}>
                取消
              </Button>
            </div>
          ) : (
            <Tooltip content="删除工作项" side="top">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="删除工作项"
                onClick={() => setConfirmingDelete(true)}
                className="text-[var(--text-tertiary)] hover:text-rose-500"
              >
                <Trash2 className="size-3.5" />
              </Button>
            </Tooltip>
          )}
        </div>

        <div className="flex items-center gap-2">
          {canLaunch && (
            <>
              <Button
                variant="soft"
                size="sm"
                disabled={isLaunching}
                onClick={() => void handleLaunchPlanPreflight()}
              >
                <ClipboardCheck className="size-3.5" />
                Plan 预检
              </Button>
              <Button
                variant="primary"
                size="sm"
                disabled={isLaunching}
                onClick={() => void handleLaunchAgent()}
              >
                {isLaunching ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : item.kind === 'bug' ? (
                  <Wrench className="size-3.5" />
                ) : (
                  <Sparkles className="size-3.5" />
                )}
                {item.kind === 'bug' ? 'Agent 定位修复' : '交给 Agent 实施'}
              </Button>
            </>
          )}

          {item.status === 'in_progress' && (
            <>
              <Button variant="soft" size="sm" onClick={() => handleOpenGitDiff()}>
                <FileDiff className="size-3.5" />
                查看改动
              </Button>
              {item.activeThreadId ? (
                <Button variant="primary" size="sm" onClick={handleOpenThread}>
                  <Play className="size-3.5" />
                  查看执行对话
                </Button>
              ) : (
                <Button
                  variant="primary"
                  size="sm"
                  disabled={isLaunching}
                  onClick={() => void handleLaunchAgent()}
                >
                  {isLaunching ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="size-3.5" />
                  )}
                  启动 Agent 执行
                </Button>
              )}
            </>
          )}

          {item.status === 'in_review' && (
            <>
              <Button variant="soft" size="sm" onClick={() => handleOpenGitDiff()}>
                <FileDiff className="size-3.5" />
                Diff 验收
              </Button>
              <Button
                variant="soft"
                size="sm"
                onClick={() => setReviewPanel((p) => (p === 'reject' ? 'none' : 'reject'))}
              >
                <RotateCcw className="size-3.5" />
                打回重做
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => setReviewPanel((p) => (p === 'accept' ? 'none' : 'accept'))}
              >
                <Check className="size-3.5" />
                验收通过
              </Button>
            </>
          )}

          {item.status === 'done' && (
            <>
              {changedFiles.length > 0 && (
                <Button variant="soft" size="sm" onClick={() => handleOpenGitDiff()}>
                  <FileDiff className="size-3.5" />
                  查看改动
                </Button>
              )}
              <Button
                variant="soft"
                size="sm"
                onClick={() => handleStatusChange('todo')}
              >
                <RotateCcw className="size-3.5" />
                重新打开
              </Button>
            </>
          )}
        </div>
      </SheetFooter>
    </>
  )
}

export function WorkItemDetailSheet(): React.JSX.Element {
  const detailWorkItemId = useWorkStore((s) => s.detailWorkItemId)
  const workItems = useWorkStore((s) => s.workItems)
  const plans = useWorkStore((s) => s.plans)
  const launchingWorkItemIds = useWorkStore((s) => s.launchingWorkItemIds)
  const openWorkItemDetail = useWorkStore((s) => s.openWorkItemDetail)
  const runningThreads = useWorkbenchStore((s) => s.runningThreads)

  const item = useMemo(
    () => (detailWorkItemId ? (workItems.find((w) => w.id === detailWorkItemId) ?? null) : null),
    [detailWorkItemId, workItems]
  )

  const open = item !== null

  return (
    <Sheet
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) openWorkItemDetail(null)
      }}
    >
      <SheetPortal>
        <SheetBackdrop />
        <SheetPopup side="right">
          {item && (
            <WorkItemDetailContent
              key={item.id}
              item={item}
              plans={plans}
              isLaunching={Boolean(launchingWorkItemIds[item.id])}
              isThreadRunning={
                item.activeThreadId ? Boolean(runningThreads[item.activeThreadId]) : false
              }
              onClose={() => openWorkItemDetail(null)}
            />
          )}
        </SheetPopup>
      </SheetPortal>
    </Sheet>
  )
}
