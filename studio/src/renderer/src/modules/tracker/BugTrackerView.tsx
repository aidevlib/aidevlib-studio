import { useId, useMemo, useState } from 'react'
import {
  AlertCircle,
  Bug,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileDiff,
  GitCommitHorizontal,
  Loader2,
  Plus,
  RotateCcw,
  Terminal,
  Wrench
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/menu'
import { Tooltip } from '@/components/ui/tooltip'
import { PriorityGlyph } from '@/components/work/StatusGlyph'
import {
  WORK_ITEM_PRIORITIES,
  WORK_ITEM_PRIORITY_ORDER,
  WORK_ITEM_STATUSES,
  parseChangedFiles,
  parseWorkItemMeta,
  type BugSeverity
} from '@/components/work/work-types'
import {
  useKeyedZoneFeedback,
  useZoneFeedback,
  type KeyedZoneFeedbackEntry
} from '@/lib/useZoneFeedback'
import { cn } from '@/lib/cn'
import {
  BUG_SEVERITY_OPTIONS,
  extractBugExcerpt,
  formatShortCommit,
  getBugSeverityMeta
} from './tracker-utils'
import {
  ChangedFilesChip,
  InlineDeleteConfirmStrip,
  ModuleTagChip,
  QuickStatusMenu,
  RowInlineFeedback,
  RowOverflowMenu
} from './TrackerRowShared'

export interface BugTrackerViewProps {
  projectId: string
  bugs: readonly WorkItemRecord[]
  totalBugCount: number
  existingModules: readonly string[]
  loading: boolean
  host: WorkbenchModuleHostApi
  onClearFilters: () => void
  onFilterByModule: (moduleTag: string) => void
  onOpenCreateBug: () => void
}

interface BugRowProps {
  item: WorkItemRecord
  isLaunching: boolean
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
  onLaunchFixBug: () => void
  onRequestDelete: () => void
  onCancelDelete: () => void
  onConfirmDelete: () => void
}

function BugRow({
  item,
  isLaunching,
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
  onLaunchFixBug,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete
}: BugRowProps): React.JSX.Element {
  const parsedMeta = useMemo(() => parseWorkItemMeta(item.metaJson), [item.metaJson])
  const changedFiles = useMemo(
    () => parseChangedFiles(item.changedFilesJson),
    [item.changedFilesJson]
  )
  const excerpt = useMemo(() => extractBugExcerpt(item), [item])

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

  const priorityMeta = WORK_ITEM_PRIORITIES[item.priority]
  const severityMeta = getBugSeverityMeta(parsedMeta.severity)
  const shortCommit = formatShortCommit(item.headCommit)
  const canLaunchFix =
    item.status === 'planning' || item.status === 'todo' || item.status === 'blocked'

  return (
    <div
      className={cn(
        'group relative flex items-center gap-3 px-4 py-2.5 transition-colors duration-120 hover:bg-[var(--surface-hover)] has-[[data-popup-open]]:bg-[var(--surface-hover)]',
        rowFeedback.className
      )}
    >
      {/* Left aligned strictly on 16px guideline */}
      <QuickStatusMenu
        item={item}
        animated={isRunning || item.status === 'in_progress'}
        onSelectStatus={onStatusChange}
      />

      <span className="w-[52px] shrink-0 font-mono text-xs tabular-nums text-[var(--text-tertiary)] select-none">
        {item.code}
      </span>

      {/* Title + 1-line muted error/repro excerpt */}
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

        {(excerpt || (rowFeedback.tone !== 'idle' && rowFeedback.message)) && (
          <div className="mt-0.5 flex min-w-0 items-center gap-2">
            {excerpt && (
              <p
                className={cn(
                  'min-w-0 flex-1 truncate text-[11.5px] leading-4 text-[var(--text-tertiary)]',
                  excerpt.kind === 'error' && 'font-mono'
                )}
              >
                {excerpt.kind === 'error' ? `报错: ${excerpt.text}` : excerpt.text}
              </p>
            )}
            <RowInlineFeedback feedback={rowFeedback} />
          </div>
        )}
      </div>

      {/* Severity/Priority + Module + Diff + Agent Fix Action */}
      <div className="flex shrink-0 items-center gap-2">
        {severityMeta && (
          <Tooltip content={`严重级别：${severityMeta.label}`} side="top">
            <span
              className={cn(
                'inline-flex h-5 shrink-0 items-center rounded-md px-1.5 text-[11px] font-medium select-none',
                severityMeta.tintClass,
                severityMeta.textClass
              )}
            >
              {severityMeta.shortLabel}
            </span>
          </Tooltip>
        )}

        <Tooltip content={priorityMeta.label} side="top">
          <span
            className={cn(
              'inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium select-none',
              priorityMeta.textClass
            )}
          >
            <PriorityGlyph priority={item.priority} />
            <span>{priorityMeta.code}</span>
          </span>
        </Tooltip>

        <ModuleTagChip moduleTag={item.moduleTag} onClick={onFilterByModule} />

        <ChangedFilesChip files={changedFiles} onOpenDiff={(filePath) => onOpenDiff(filePath)} />

        {canLaunchFix && (
          <button
            type="button"
            disabled={isLaunching}
            onClick={(e) => {
              e.stopPropagation()
              onLaunchFixBug()
            }}
            className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md bg-[var(--surface-pill)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-45"
          >
            {isLaunching ? (
              <Loader2 className="size-3 shrink-0 animate-spin" />
            ) : (
              <Wrench className="size-3 shrink-0" />
            )}
            <span>Agent 定位修复</span>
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
            <span>排查中</span>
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
              <span>已修复</span>
            </span>
            {shortCommit && (
              <Tooltip content={`关联提交 ${item.headCommit}`} side="top">
                <span className="inline-flex h-6 items-center gap-1 rounded-md bg-[var(--surface-pill)] px-1.5 font-mono text-[11px] text-[var(--text-tertiary)] select-none">
                  <GitCommitHorizontal className="size-3 shrink-0" />
                  <span>{shortCommit}</span>
                </span>
              </Tooltip>
            )}
          </div>
        )}

        <RowOverflowMenu
          item={item}
          onViewDetail={onOpenDetail}
          onChangeStatus={onStatusChange}
          onChangePriority={onPriorityChange}
          onOpenThread={item.activeThreadId ? onOpenCopilotThread : undefined}
          onRequestDelete={onRequestDelete}
        />
      </div>
    </div>
  )
}

export function BugTrackerView({
  projectId,
  bugs,
  totalBugCount,
  existingModules,
  loading,
  host,
  onClearFilters,
  onFilterByModule,
  onOpenCreateBug
}: BugTrackerViewProps): React.JSX.Element {
  const createWorkItem = useWorkStore((s) => s.createWorkItem)
  const openWorkItemDetail = useWorkStore((s) => s.openWorkItemDetail)
  const updateWorkItem = useWorkStore((s) => s.updateWorkItem)
  const deleteWorkItem = useWorkStore((s) => s.deleteWorkItem)
  const requestLaunchExecution = useWorkStore((s) => s.requestLaunchExecution)
  const launchingWorkItemIds = useWorkStore((s) => s.launchingWorkItemIds)

  const runningThreads = useWorkbenchStore((s) => s.runningThreads)
  const selectThread = useWorkbenchStore((s) => s.selectThread)

  const captureFeedback = useZoneFeedback({ successDurationMs: 1500 })
  const rowFeedbacks = useKeyedZoneFeedback<string>()
  const moduleDatalistId = useId()

  // Inline Quick Bug Capture state (flat borderless strip, zero nested cards)
  const [quickTitle, setQuickTitle] = useState('')
  const [quickPriority, setQuickPriority] = useState<WorkItemPriority>('p1')
  const [quickSeverity, setQuickSeverity] = useState<BugSeverity>('major')
  const [quickModuleTag, setQuickModuleTag] = useState('')
  const [quickErrorLog, setQuickErrorLog] = useState('')
  const [quickReproSteps, setQuickReproSteps] = useState('')
  const [detailsExpanded, setDetailsExpanded] = useState(false)
  const [submittingMode, setSubmittingMode] = useState<'idle' | 'create' | 'create_and_fix'>('idle')

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)

  const isSubmitting = submittingMode !== 'idle'
  const hasDetailDraft =
    quickErrorLog.trim().length > 0 ||
    quickReproSteps.trim().length > 0 ||
    quickModuleTag.trim().length > 0

  const handleQuickCapture = async (launchAgentAfter: boolean): Promise<void> => {
    const trimmedTitle = quickTitle.trim()
    if (!trimmedTitle) {
      captureFeedback.triggerWarning('请先输入缺陷标题或粘贴报错摘要')
      return
    }
    if (isSubmitting) return

    setSubmittingMode(launchAgentAfter ? 'create_and_fix' : 'create')
    captureFeedback.clear()

    try {
      const meta: Record<string, string> = {
        severity: quickSeverity
      }
      if (quickErrorLog.trim()) {
        meta.errorLog = quickErrorLog.trim()
      }
      if (quickReproSteps.trim()) {
        meta.reproSteps = quickReproSteps.trim()
      }

      const created = await createWorkItem({
        projectId,
        kind: 'bug',
        title: trimmedTitle,
        status: 'todo',
        priority: quickPriority,
        moduleTag: quickModuleTag.trim(),
        metaJson: JSON.stringify(meta)
      })

      setQuickTitle('')
      setQuickErrorLog('')
      setQuickReproSteps('')
      setQuickModuleTag('')
      setDetailsExpanded(false)

      if (launchAgentAfter) {
        try {
          const launchResult = await requestLaunchExecution(
            { workItemId: created.id, mode: 'fix_bug' },
            { openIn: 'copilot' }
          )
          if (launchResult) {
            captureFeedback.triggerSuccess(`已记录 ${created.code}，已派发 Agent 排查`)
          } else {
            captureFeedback.triggerSuccess(`已记录 ${created.code}，请确认并行执行`)
          }
        } catch (launchErr) {
          const message = launchErr instanceof Error ? launchErr.message : '启动 Agent 排查失败'
          captureFeedback.triggerError(`已记录 ${created.code}，但${message}`)
          host.showToast(message, 'error')
        }
      } else {
        captureFeedback.triggerSuccess(`已记录 ${created.code}`)
      }
    } catch (err) {
      captureFeedback.triggerError(err instanceof Error ? err.message : '记录缺陷失败，请重试')
    } finally {
      setSubmittingMode('idle')
    }
  }

  const handleTitlePaste = (e: React.ClipboardEvent<HTMLInputElement>): void => {
    if (quickTitle.trim().length > 0) return
    const text = e.clipboardData.getData('text/plain')
    if (!text || !text.includes('\n')) return

    const nonEmptyLines = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
    if (nonEmptyLines.length < 2) return

    e.preventDefault()
    setQuickTitle(nonEmptyLines[0].slice(0, 140))
    setQuickErrorLog((prev) => (prev.trim() ? `${prev.trim()}\n${text.trim()}` : text.trim()))
    setDetailsExpanded(true)
  }

  const handleTitleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Enter') {
      e.preventDefault()
      void handleQuickCapture(e.metaKey || e.ctrlKey)
    }
  }

  const handleDetailTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      void handleQuickCapture(false)
    }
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

  const handleLaunchFixBug = async (item: WorkItemRecord): Promise<void> => {
    try {
      const result = await requestLaunchExecution(
        {
          workItemId: item.id,
          mode: 'fix_bug',
          reuseExistingThread: Boolean(item.activeThreadId)
        },
        { openIn: 'copilot' }
      )
      if (result) {
        rowFeedbacks.triggerSuccess(item.id, '已派发 Agent 定位修复')
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : '启动 Agent 定位修复失败'
      rowFeedbacks.triggerError(item.id, message)
      host.showToast(message, 'error')
    }
  }

  const handleConfirmDelete = async (item: WorkItemRecord): Promise<void> => {
    if (deletingId) return
    setDeletingId(item.id)
    try {
      await deleteWorkItem(item.id)
      setConfirmDeleteId(null)
      host.showToast(`已删除缺陷 ${item.code}`, 'info')
    } catch (err) {
      host.showToast(err instanceof Error ? err.message : '删除缺陷失败', 'error')
    } finally {
      setDeletingId(null)
    }
  }

  const selectedSeverityOption =
    BUG_SEVERITY_OPTIONS.find((opt) => opt.value === quickSeverity) ?? BUG_SEVERITY_OPTIONS[1]

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Inline Quick Bug Capture strip (borderless flat tinted bar, ZERO nested cards) */}
      <section
        aria-label="快速记录缺陷"
        className={cn(
          'shrink-0 border-b border-[var(--border-whisper)] bg-[var(--surface-sidebar)]/30 px-4 py-2.5',
          captureFeedback.className
        )}
      >
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex min-w-[240px] flex-1 items-center">
            <Bug
              aria-hidden="true"
              className="pointer-events-none absolute left-2.5 size-3.5 text-rose-500/80 dark:text-rose-400/80"
            />
            <input
              type="text"
              value={quickTitle}
              onChange={(e) => {
                setQuickTitle(e.target.value)
                if (captureFeedback.tone === 'warning' || captureFeedback.tone === 'error') {
                  captureFeedback.clear()
                }
              }}
              onPaste={handleTitlePaste}
              onKeyDown={handleTitleKeyDown}
              placeholder="快速记录缺陷或粘贴报错摘要，回车创建…"
              aria-label="快速记录缺陷标题"
              className="h-8 w-full rounded-lg bg-[var(--surface-canvas)]/90 pr-3 pl-8 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
            />
          </div>

          {/* Quick Priority selector */}
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <button
                  type="button"
                  aria-label="选择缺陷优先级"
                  className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--surface-pill)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition-[background-color] duration-120 hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                >
                  <PriorityGlyph priority={quickPriority} />
                  <span>{WORK_ITEM_PRIORITIES[quickPriority].code}</span>
                  <ChevronDown className="size-3 text-[var(--text-tertiary)]" />
                </button>
              }
            />
            <DropdownMenuContent side="bottom" align="end">
              {WORK_ITEM_PRIORITY_ORDER.map((prio) => (
                <DropdownMenuItem key={prio} onClick={() => setQuickPriority(prio)}>
                  <PriorityGlyph priority={prio} />
                  <span className="flex-1">{WORK_ITEM_PRIORITIES[prio].label}</span>
                  {quickPriority === prio && <Check className="size-3.5" />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Optional expandable error log / repro steps toggle */}
          <button
            type="button"
            aria-expanded={detailsExpanded}
            onClick={() => setDetailsExpanded((prev) => !prev)}
            className={cn(
              'inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs transition-[background-color,color] duration-120 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
              detailsExpanded || hasDetailDraft
                ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
            )}
          >
            <Terminal className="size-3.5 shrink-0" />
            <span>报错堆栈 / 复现步骤</span>
            {hasDetailDraft && !detailsExpanded && (
              <span aria-hidden="true" className="size-1.5 rounded-full bg-rose-500" />
            )}
            {detailsExpanded ? (
              <ChevronUp className="size-3 text-[var(--text-tertiary)]" />
            ) : (
              <ChevronDown className="size-3 text-[var(--text-tertiary)]" />
            )}
          </button>

          <Button
            variant="soft"
            size="sm"
            disabled={isSubmitting || !quickTitle.trim()}
            onClick={() => void handleQuickCapture(false)}
          >
            {submittingMode === 'create' && <Loader2 className="size-3.5 animate-spin" />}
            立即记录
          </Button>

          <Button
            variant="primary"
            size="sm"
            disabled={isSubmitting || !quickTitle.trim()}
            onClick={() => void handleQuickCapture(true)}
          >
            {submittingMode === 'create_and_fix' ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Wrench className="size-3.5" />
            )}
            记录并让 Agent 排查
          </Button>
        </div>

        {/* Expanded flat detail fields (NO nested card wrapper) */}
        {detailsExpanded && (
          <div className="mt-2.5 space-y-2.5 border-t border-[var(--border-whisper)] pt-2.5">
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              <div className="space-y-1">
                <label
                  htmlFor="quick-bug-error-log"
                  className="block text-[11px] font-medium text-[var(--text-secondary)]"
                >
                  报错堆栈 / 错误日志
                </label>
                <textarea
                  id="quick-bug-error-log"
                  rows={3}
                  value={quickErrorLog}
                  onChange={(e) => setQuickErrorLog(e.target.value)}
                  onKeyDown={handleDetailTextareaKeyDown}
                  placeholder="粘贴控制台堆栈、异常日志或失败测试输出…"
                  className="thin-scroll w-full resize-y rounded-lg bg-[var(--surface-canvas)]/90 px-2.5 py-2 font-mono text-[11.5px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="quick-bug-repro-steps"
                  className="block text-[11px] font-medium text-[var(--text-secondary)]"
                >
                  复现步骤
                </label>
                <textarea
                  id="quick-bug-repro-steps"
                  rows={3}
                  value={quickReproSteps}
                  onChange={(e) => setQuickReproSteps(e.target.value)}
                  onKeyDown={handleDetailTextareaKeyDown}
                  placeholder="1. 打开页面…&#10;2. 触发操作…&#10;3. 预期与实际表现…"
                  className="thin-scroll w-full resize-y rounded-lg bg-[var(--surface-canvas)]/90 px-2.5 py-2 text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <button
                      type="button"
                      className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--surface-pill)] px-2.5 text-xs text-[var(--text-primary)] transition-[background-color] duration-120 hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                    >
                      <span className="text-[var(--text-tertiary)]">严重级别:</span>
                      <span className={cn('font-medium', selectedSeverityOption.textClass)}>
                        {selectedSeverityOption.shortLabel}
                      </span>
                      <ChevronDown className="size-3 text-[var(--text-tertiary)]" />
                    </button>
                  }
                />
                <DropdownMenuContent side="bottom" align="start">
                  {BUG_SEVERITY_OPTIONS.map((opt) => (
                    <DropdownMenuItem key={opt.value} onClick={() => setQuickSeverity(opt.value)}>
                      <span className={cn('flex-1 font-medium', opt.textClass)}>{opt.label}</span>
                      {quickSeverity === opt.value && <Check className="size-3.5" />}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>

              <input
                type="text"
                list={moduleDatalistId}
                value={quickModuleTag}
                onChange={(e) => setQuickModuleTag(e.target.value)}
                onKeyDown={handleTitleKeyDown}
                placeholder="所属模块（可选，如 auth / sidebar）"
                aria-label="缺陷所属模块"
                className="h-7 w-56 rounded-lg bg-[var(--surface-canvas)]/90 px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
              />
              {existingModules.length > 0 && (
                <datalist id={moduleDatalistId}>
                  {existingModules.map((mod) => (
                    <option key={mod} value={mod} />
                  ))}
                </datalist>
              )}

              <span className="ml-auto text-[11px] text-[var(--text-tertiary)]">
                回车立即记录 · ⌘/Ctrl + 回车直接派发 Agent
              </span>
            </div>
          </div>
        )}

        {/* Inline zone feedback paired with icon (auto-fades on success after 1.5s) */}
        {captureFeedback.tone !== 'idle' && captureFeedback.message && (
          <div
            role="status"
            className={cn(
              'mt-2 flex items-center gap-1.5 text-xs font-medium',
              captureFeedback.textClassName
            )}
          >
            {captureFeedback.tone === 'success' ? (
              <CheckCircle2 className="size-3.5 shrink-0" />
            ) : (
              <AlertCircle className="size-3.5 shrink-0" />
            )}
            <span>{captureFeedback.message}</span>
          </div>
        )}
      </section>

      {/* Scrollable bug list or clean empty states */}
      <div className="thin-scroll flex min-h-0 flex-1 flex-col overflow-y-auto">
        {loading && totalBugCount === 0 ? (
          <div className="flex min-h-[240px] flex-1 items-center justify-center gap-2 px-4 text-xs text-[var(--text-tertiary)]">
            <Loader2 className="size-4 animate-spin" />
            <span>正在加载缺陷列表…</span>
          </div>
        ) : totalBugCount === 0 ? (
          <div className="flex min-h-[300px] flex-1 flex-col items-center justify-center px-6 py-12 text-center">
            <div className="mb-3 inline-flex size-10 items-center justify-center rounded-xl bg-[var(--surface-pill)] text-[var(--text-secondary)]">
              <Bug className="size-5" strokeWidth={1.6} />
            </div>
            <h3 className="text-sm font-medium text-[var(--text-primary)]">当前没有缺陷记录</h3>
            <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[var(--text-secondary)]">
              可在上方输入框直接粘贴报错摘要并回车建单，或点击「记录缺陷」补充完整复现步骤，随后一键交给 Agent 自动定位修复。
            </p>
            <div className="mt-5">
              <Button variant="primary" size="sm" onClick={onOpenCreateBug}>
                <Plus className="size-3.5" />
                记录缺陷
              </Button>
            </div>
          </div>
        ) : bugs.length === 0 ? (
          <div className="flex min-h-[240px] flex-1 flex-col items-center justify-center px-6 py-10 text-center">
            <p className="text-sm font-medium text-[var(--text-primary)]">
              没有匹配当前筛选条件的缺陷
            </p>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">
              调整搜索词或清除状态、优先级、模块过滤条件后重试。
            </p>
            <Button variant="soft" size="sm" className="mt-4" onClick={onClearFilters}>
              <RotateCcw className="size-3.5" />
              重置筛选
            </Button>
          </div>
        ) : (
          <div
            className={cn(
              'divide-y divide-[var(--border-whisper)] border-b border-[var(--border-whisper)] transition-opacity duration-150',
              loading && 'opacity-60'
            )}
          >
            {bugs.map((item) => {
              const isLaunching = Boolean(launchingWorkItemIds[item.id])
              const isRunning = Boolean(item.activeThreadId && runningThreads[item.activeThreadId])

              return (
                <BugRow
                  key={item.id}
                  item={item}
                  isLaunching={isLaunching}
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
                  onLaunchFixBug={() => void handleLaunchFixBug(item)}
                  onRequestDelete={() => setConfirmDeleteId(item.id)}
                  onCancelDelete={() => setConfirmDeleteId(null)}
                  onConfirmDelete={() => void handleConfirmDelete(item)}
                />
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
