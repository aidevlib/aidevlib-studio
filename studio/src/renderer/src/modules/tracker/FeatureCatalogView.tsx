import { useMemo, useState } from 'react'
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileDiff,
  GitCommitHorizontal,
  GitFork,
  Layers,
  ListChecks,
  Loader2,
  Play,
  Plus,
  RotateCcw,
  Sparkles
} from 'lucide-react'
import type {
  WorkItemPriority,
  WorkItemRecord,
  WorkItemStatus
} from '@aidevlib/agent-chat-engine'
import type { WorkbenchModuleHostApi } from '@/modules/module-registry'
import { useWorkStore } from '@/store/work-store'
import { useWorkbenchStore } from '@/store/workbench-store'
import { Button } from '@/components/ui/button'
import { Tooltip } from '@/components/ui/tooltip'
import { PriorityGlyph } from '@/components/work/StatusGlyph'
import {
  WORK_ITEM_PRIORITIES,
  WORK_ITEM_STATUSES,
  parseChangedFiles,
  parseWorkItemMeta
} from '@/components/work/work-types'
import { useKeyedZoneFeedback, type KeyedZoneFeedbackEntry } from '@/lib/useZoneFeedback'
import { cn } from '@/lib/cn'
import { formatShortCommit, groupFeaturesByModule } from './tracker-utils'
import {
  ChangedFilesChip,
  InlineDeleteConfirmStrip,
  ModuleTagChip,
  QuickStatusMenu,
  RowInlineFeedback,
  RowOverflowMenu
} from './TrackerRowShared'

export interface FeatureCatalogViewProps {
  features: readonly WorkItemRecord[]
  totalFeatureCount: number
  groupedByModule: boolean
  loading: boolean
  host: WorkbenchModuleHostApi
  onClearFilters: () => void
  onFilterByModule: (moduleTag: string) => void
  onOpenCreateFeature: () => void
  onOpenAssistantBreakdown: () => void
}

interface FeatureRowProps {
  item: WorkItemRecord
  showModuleTag: boolean
  isLaunching: boolean
  launchingAction: 'decompose' | 'implement' | null
  isRunning: boolean
  isConfirmingDelete: boolean
  isDeleting: boolean
  rowFeedback: KeyedZoneFeedbackEntry
  onOpenDetail: () => void
  onStatusChange: (status: WorkItemStatus) => void
  onPriorityChange: (priority: WorkItemPriority) => void
  onFilterByModule: (moduleTag: string) => void
  onOpenDiff: (filePath?: string) => void
  onOpenCopilotThread: () => void
  onDecomposePlan: () => void
  onLaunchAgent: () => void
  onRequestDelete: () => void
  onCancelDelete: () => void
  onConfirmDelete: () => void
}

function FeatureRow({
  item,
  showModuleTag,
  isLaunching,
  launchingAction,
  isRunning,
  isConfirmingDelete,
  isDeleting,
  rowFeedback,
  onOpenDetail,
  onStatusChange,
  onPriorityChange,
  onFilterByModule,
  onOpenDiff,
  onOpenCopilotThread,
  onDecomposePlan,
  onLaunchAgent,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete
}: FeatureRowProps): React.JSX.Element {
  const parsedMeta = useMemo(() => parseWorkItemMeta(item.metaJson), [item.metaJson])
  const changedFiles = useMemo(
    () => parseChangedFiles(item.changedFilesJson),
    [item.changedFilesJson]
  )

  if (isConfirmingDelete) {
    return (
      <InlineDeleteConfirmStrip
        code={item.code}
        title={item.title}
        deleting={isDeleting}
        onCancel={onCancelDelete}
        onConfirm={onConfirmDelete}
      />
    )
  }

  const steps = item.steps ?? []
  const doneSteps = steps.filter((step) => step.isDone).length
  const priorityMeta = WORK_ITEM_PRIORITIES[item.priority]
  const shortCommit = formatShortCommit(item.headCommit)
  const canLaunch =
    item.status === 'planning' || item.status === 'todo' || item.status === 'blocked'
  const showInlineDecompose = canLaunch
  const hasSubtitle = Boolean(
    parsedMeta.release || parsedMeta.specPath || (rowFeedback.tone !== 'idle' && rowFeedback.message)
  )

  return (
    <div
      className={cn(
        'group relative flex items-center gap-3 px-4 py-2.5 transition-colors duration-120 hover:bg-[var(--surface-hover)] has-[[data-popup-open]]:bg-[var(--surface-hover)]',
        rowFeedback.className
      )}
    >
      {/* Left aligned strictly on 16px guideline: quick status + code */}
      <QuickStatusMenu
        item={item}
        animated={isRunning || item.status === 'in_progress'}
        onSelectStatus={onStatusChange}
      />

      <span className="w-[52px] shrink-0 font-mono text-xs tabular-nums text-[var(--text-tertiary)] select-none">
        {item.code}
      </span>

      {/* Title + optional subtle spec/release/feedback metadata */}
      <div className="min-w-0 flex-1">
        <button
          type="button"
          onClick={onOpenDetail}
          className="block max-w-full cursor-pointer rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
        >
          <span
            className={cn(
              'line-clamp-2 text-[13.5px] leading-5 font-medium',
              item.status === 'done'
                ? 'text-[var(--text-secondary)]'
                : 'text-[var(--text-primary)]'
            )}
          >
            {item.title}
          </span>
        </button>

        {hasSubtitle && (
          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-tertiary)]">
            {parsedMeta.release && (
              <span className="truncate font-mono">{parsedMeta.release}</span>
            )}
            {parsedMeta.specPath && (
              <span className="max-w-[260px] truncate font-mono">{parsedMeta.specPath}</span>
            )}
            <RowInlineFeedback feedback={rowFeedback} />
          </div>
        )}
      </div>

      {/* Compact metadata indicators + inline Agent actions */}
      <div className="flex shrink-0 items-center gap-2">
        <Tooltip content={priorityMeta.label} side="top">
          <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md">
            <PriorityGlyph priority={item.priority} />
          </span>
        </Tooltip>

        {showModuleTag && (
          <ModuleTagChip moduleTag={item.moduleTag} onClick={onFilterByModule} />
        )}

        {steps.length > 0 && (
          <Tooltip content={`子步骤：已完成 ${doneSteps} / ${steps.length}`} side="top">
            <span
              className={cn(
                'inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] tabular-nums select-none',
                doneSteps === steps.length
                  ? 'bg-emerald-500/[0.07] text-emerald-600 dark:bg-emerald-500/[0.12] dark:text-emerald-400'
                  : 'bg-[var(--surface-pill)] text-[var(--text-secondary)]'
              )}
            >
              <ListChecks className="size-3 shrink-0" />
              <span>
                {doneSteps}/{steps.length}
              </span>
            </span>
          </Tooltip>
        )}

        <ChangedFilesChip files={changedFiles} onOpenDiff={(filePath) => onOpenDiff(filePath)} />

        {showInlineDecompose && (
          <Tooltip content="在右侧 AI 助手中将该功能规格拆解为可执行计划与子任务" side="top">
            <button
              type="button"
              disabled={isLaunching}
              onClick={(e) => {
                e.stopPropagation()
                onDecomposePlan()
              }}
              className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 text-xs text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-45"
            >
              {isLaunching && launchingAction === 'decompose' ? (
                <Loader2 className="size-3 shrink-0 animate-spin" />
              ) : (
                <GitFork className="size-3 shrink-0" />
              )}
              <span>拆解为计划</span>
            </button>
          </Tooltip>
        )}

        {canLaunch && (
          <button
            type="button"
            disabled={isLaunching}
            onClick={(e) => {
              e.stopPropagation()
              onLaunchAgent()
            }}
            className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md bg-[var(--surface-pill)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-45"
          >
            {isLaunching && launchingAction === 'implement' ? (
              <Loader2 className="size-3 shrink-0 animate-spin" />
            ) : (
              <Play className="size-3 shrink-0" />
            )}
            <span>交给 Agent</span>
          </button>
        )}

        {item.status === 'in_progress' && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onOpenCopilotThread()
            }}
            className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md bg-sky-500/[0.08] px-2.5 text-xs font-medium text-sky-600 transition-[background-color] duration-120 hover:bg-sky-500/[0.15] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] dark:bg-sky-500/[0.14] dark:text-sky-400 dark:hover:bg-sky-500/[0.22]"
          >
            <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-sky-500" />
            <span>执行中</span>
          </button>
        )}

        {item.status === 'in_review' && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onOpenDiff(changedFiles[0]?.path)
            }}
            className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md bg-violet-500/[0.08] px-2.5 text-xs font-medium text-violet-600 transition-[background-color] duration-120 hover:bg-violet-500/[0.15] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] dark:bg-violet-500/[0.14] dark:text-violet-400 dark:hover:bg-violet-500/[0.22]"
          >
            <FileDiff className="size-3 shrink-0" />
            <span>Diff 验收</span>
          </button>
        )}

        {item.status === 'done' && (
          <div className="flex shrink-0 items-center gap-1.5">
            <span className="inline-flex h-6 items-center gap-1 rounded-md bg-emerald-500/[0.07] px-2 text-[11px] font-medium text-emerald-600 select-none dark:bg-emerald-500/[0.12] dark:text-emerald-400">
              <CheckCircle2 className="size-3 shrink-0" />
              <span>已完成</span>
            </span>
            {shortCommit && (
              <span className="inline-flex h-6 items-center gap-1 rounded-md bg-[var(--surface-pill)] px-1.5 font-mono text-[11px] text-[var(--text-tertiary)] select-none">
                <GitCommitHorizontal className="size-3 shrink-0" />
                <span>{shortCommit}</span>
              </span>
            )}
          </div>
        )}

        <RowOverflowMenu
          item={item}
          onViewDetail={onOpenDetail}
          onChangeStatus={onStatusChange}
          onChangePriority={onPriorityChange}
          onOpenThread={item.activeThreadId ? onOpenCopilotThread : undefined}
          onDecomposePlan={onDecomposePlan}
          onRequestDelete={onRequestDelete}
        />
      </div>
    </div>
  )
}

export function FeatureCatalogView({
  features,
  totalFeatureCount,
  groupedByModule,
  loading,
  host,
  onClearFilters,
  onFilterByModule,
  onOpenCreateFeature,
  onOpenAssistantBreakdown
}: FeatureCatalogViewProps): React.JSX.Element {
  const openWorkItemDetail = useWorkStore((s) => s.openWorkItemDetail)
  const updateWorkItem = useWorkStore((s) => s.updateWorkItem)
  const deleteWorkItem = useWorkStore((s) => s.deleteWorkItem)
  const requestLaunchExecution = useWorkStore((s) => s.requestLaunchExecution)
  const launchingWorkItemIds = useWorkStore((s) => s.launchingWorkItemIds)

  const runningThreads = useWorkbenchStore((s) => s.runningThreads)
  const selectThread = useWorkbenchStore((s) => s.selectThread)

  const rowFeedbacks = useKeyedZoneFeedback<string>()
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({})
  const [launchingModeById, setLaunchingModeById] = useState<
    Record<string, 'decompose' | 'implement'>
  >({})
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)

  const moduleGroups = useMemo(
    () => (groupedByModule ? groupFeaturesByModule(features) : []),
    [features, groupedByModule]
  )

  const toggleGroup = (key: string): void => {
    setCollapsedGroups((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  const handleStatusChange = async (
    item: WorkItemRecord,
    nextStatus: WorkItemStatus
  ): Promise<void> => {
    try {
      await updateWorkItem(item.id, { status: nextStatus })
      rowFeedbacks.triggerSuccess(item.id, `已设为${WORK_ITEM_STATUSES[nextStatus].label}`)
    } catch (err) {
      rowFeedbacks.triggerError(
        item.id,
        err instanceof Error ? err.message : '状态更新失败'
      )
    }
  }

  const handlePriorityChange = async (
    item: WorkItemRecord,
    nextPriority: WorkItemPriority
  ): Promise<void> => {
    try {
      await updateWorkItem(item.id, { priority: nextPriority })
      rowFeedbacks.triggerSuccess(item.id, `优先级已设为 ${WORK_ITEM_PRIORITIES[nextPriority].code}`)
    } catch (err) {
      rowFeedbacks.triggerError(
        item.id,
        err instanceof Error ? err.message : '优先级更新失败'
      )
    }
  }

  const handleOpenCopilotThread = (item: WorkItemRecord): void => {
    if (item.activeThreadId) {
      void selectThread(item.activeThreadId)
    }
    host.openCopilot({
      entityType: 'work_item',
      entityId: item.id,
      label: `${item.code} ${item.title}`
    })
  }

  const handleDecomposePlan = async (item: WorkItemRecord): Promise<void> => {
    setLaunchingModeById((prev) => ({ ...prev, [item.id]: 'decompose' }))
    try {
      const result = await requestLaunchExecution(
        { workItemId: item.id, mode: 'decompose_plan' },
        { openIn: 'copilot' }
      )
      if (result) {
        rowFeedbacks.triggerSuccess(item.id, '已启动计划拆解')
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : '启动计划拆解失败'
      rowFeedbacks.triggerError(item.id, message)
      host.showToast(message, 'error')
    } finally {
      setLaunchingModeById((prev) => {
        if (!(item.id in prev)) return prev
        const next = { ...prev }
        delete next[item.id]
        return next
      })
    }
  }

  const handleLaunchImplement = async (item: WorkItemRecord): Promise<void> => {
    setLaunchingModeById((prev) => ({ ...prev, [item.id]: 'implement' }))
    try {
      const result = await requestLaunchExecution(
        {
          workItemId: item.id,
          mode: 'implement',
          reuseExistingThread: Boolean(item.activeThreadId)
        },
        { openIn: 'copilot' }
      )
      if (result) {
        rowFeedbacks.triggerSuccess(item.id, '已派发给 Agent 执行')
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : '启动 Agent 失败'
      rowFeedbacks.triggerError(item.id, message)
      host.showToast(message, 'error')
    } finally {
      setLaunchingModeById((prev) => {
        if (!(item.id in prev)) return prev
        const next = { ...prev }
        delete next[item.id]
        return next
      })
    }
  }

  const handleConfirmDelete = async (item: WorkItemRecord): Promise<void> => {
    if (deletingId) return
    setDeletingId(item.id)
    try {
      await deleteWorkItem(item.id)
      setConfirmDeleteId(null)
      host.showToast(`已删除功能 ${item.code}`, 'info')
    } catch (err) {
      host.showToast(err instanceof Error ? err.message : '删除功能失败', 'error')
    } finally {
      setDeletingId(null)
    }
  }

  const renderFeatureRow = (item: WorkItemRecord, showModuleTag: boolean): React.JSX.Element => {
    const isLaunching = Boolean(launchingWorkItemIds[item.id])
    const isRunning = Boolean(item.activeThreadId && runningThreads[item.activeThreadId])

    return (
      <FeatureRow
        key={item.id}
        item={item}
        showModuleTag={showModuleTag}
        isLaunching={isLaunching}
        launchingAction={launchingModeById[item.id] ?? null}
        isRunning={isRunning}
        isConfirmingDelete={confirmDeleteId === item.id}
        isDeleting={deletingId === item.id}
        rowFeedback={rowFeedbacks.get(item.id)}
        onOpenDetail={() => openWorkItemDetail(item.id)}
        onStatusChange={(status) => void handleStatusChange(item, status)}
        onPriorityChange={(priority) => void handlePriorityChange(item, priority)}
        onFilterByModule={onFilterByModule}
        onOpenDiff={(filePath) => host.openRightDrawer('git', filePath)}
        onOpenCopilotThread={() => handleOpenCopilotThread(item)}
        onDecomposePlan={() => void handleDecomposePlan(item)}
        onLaunchAgent={() => void handleLaunchImplement(item)}
        onRequestDelete={() => setConfirmDeleteId(item.id)}
        onCancelDelete={() => setConfirmDeleteId(null)}
        onConfirmDelete={() => void handleConfirmDelete(item)}
      />
    )
  }

  if (loading && totalFeatureCount === 0) {
    return (
      <div className="flex min-h-[260px] flex-1 items-center justify-center gap-2 px-4 text-xs text-[var(--text-tertiary)]">
        <Loader2 className="size-4 animate-spin" />
        <span>正在加载功能目录…</span>
      </div>
    )
  }

  if (totalFeatureCount === 0) {
    return (
      <div className="flex min-h-[320px] flex-1 flex-col items-center justify-center px-6 py-12 text-center">
        <div className="mb-3 inline-flex size-10 items-center justify-center rounded-xl bg-[var(--surface-pill)] text-[var(--text-secondary)]">
          <Layers className="size-5" strokeWidth={1.6} />
        </div>
        <h3 className="text-sm font-medium text-[var(--text-primary)]">还没有功能目录项</h3>
        <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[var(--text-secondary)]">
          用功能目录按模块梳理项目核心能力与交付进度，并可一键交给 Agent 将规格拆解为可执行计划与任务步骤。
        </p>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
          <Button variant="primary" size="sm" onClick={onOpenCreateFeature}>
            <Plus className="size-3.5" />
            新建功能
          </Button>
          <Button variant="soft" size="sm" onClick={onOpenAssistantBreakdown}>
            <Sparkles className="size-3.5" />
            用 AI 梳理规格并拆解
          </Button>
        </div>
      </div>
    )
  }

  if (features.length === 0) {
    return (
      <div className="flex min-h-[260px] flex-1 flex-col items-center justify-center px-6 py-10 text-center">
        <p className="text-sm font-medium text-[var(--text-primary)]">没有匹配当前筛选条件的功能</p>
        <p className="mt-1 text-xs text-[var(--text-secondary)]">
          调整搜索词或清除状态、优先级、模块过滤条件后重试。
        </p>
        <Button variant="soft" size="sm" className="mt-4" onClick={onClearFilters}>
          <RotateCcw className="size-3.5" />
          重置筛选
        </Button>
      </div>
    )
  }

  return (
    <div className={cn('transition-opacity duration-150', loading && 'opacity-60')}>
      {groupedByModule ? (
        <div>
          {moduleGroups.map((group) => {
            const isCollapsed = Boolean(collapsedGroups[group.key])
            return (
              <section key={group.key} aria-label={`模块 ${group.label}`}>
                <button
                  type="button"
                  aria-expanded={!isCollapsed}
                  onClick={() => toggleGroup(group.key)}
                  className="flex w-full cursor-pointer items-center justify-between gap-3 border-b border-[var(--border-whisper)] bg-[var(--surface-sidebar)]/60 px-4 py-1.5 text-left text-xs font-medium text-[var(--text-secondary)] transition-colors duration-120 hover:bg-[var(--surface-sidebar)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus-ring)]"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    {isCollapsed ? (
                      <ChevronRight className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
                    ) : (
                      <ChevronDown className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
                    )}
                    <span
                      className={cn(
                        'truncate',
                        group.isUngrouped
                          ? 'text-[var(--text-tertiary)]'
                          : 'text-[var(--text-primary)]'
                      )}
                    >
                      {group.label}
                    </span>
                  </span>

                  <span className="flex shrink-0 items-center gap-2.5">
                    <span className="text-[11px] font-normal tabular-nums text-[var(--text-tertiary)]">
                      {group.doneCount}/{group.totalCount} 已完成
                    </span>
                    <span
                      aria-hidden="true"
                      className="h-[3px] w-20 overflow-hidden rounded-full bg-[var(--surface-active)]"
                    >
                      <span
                        className="block h-full rounded-full bg-emerald-500/80 transition-[width] duration-300"
                        style={{ width: `${group.completionPct}%` }}
                      />
                    </span>
                  </span>
                </button>

                {!isCollapsed && (
                  <div className="divide-y divide-[var(--border-whisper)] border-b border-[var(--border-whisper)]">
                    {group.items.map((item) => renderFeatureRow(item, false))}
                  </div>
                )}
              </section>
            )
          })}
        </div>
      ) : (
        <div className="divide-y divide-[var(--border-whisper)] border-b border-[var(--border-whisper)]">
          {features.map((item) => renderFeatureRow(item, true))}
        </div>
      )}
    </div>
  )
}
