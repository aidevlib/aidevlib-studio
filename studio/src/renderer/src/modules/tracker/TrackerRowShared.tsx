import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronRight,
  ExternalLink,
  FileDiff,
  GitFork,
  MessageSquare,
  MoreHorizontal,
  Trash2
} from 'lucide-react'
import type {
  WorkItemPriority,
  WorkItemRecord,
  WorkItemStatus
} from '@aidevlib/agent-chat-engine'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/menu'
import { Button } from '@/components/ui/button'
import { Tooltip } from '@/components/ui/tooltip'
import { PriorityGlyph, StatusGlyph } from '@/components/work/StatusGlyph'
import {
  WORK_ITEM_PRIORITIES,
  WORK_ITEM_PRIORITY_ORDER,
  WORK_ITEM_STATUSES,
  WORK_ITEM_STATUS_ORDER,
  type ChangedFileStat
} from '@/components/work/work-types'
import type { KeyedZoneFeedbackEntry } from '@/lib/useZoneFeedback'
import { cn } from '@/lib/cn'

interface QuickStatusMenuProps {
  item: WorkItemRecord
  animated?: boolean
  onSelectStatus: (status: WorkItemStatus) => void
}

export function QuickStatusMenu({
  item,
  animated = false,
  onSelectStatus
}: QuickStatusMenuProps): React.JSX.Element {
  const statusMeta = WORK_ITEM_STATUSES[item.status]

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            aria-label={`更改 ${item.code} 状态，当前为${statusMeta.label}`}
            title={`状态：${statusMeta.label}（点击切换）`}
            onClick={(e) => e.stopPropagation()}
            className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md transition-[background-color] duration-120 hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] data-[popup-open]:bg-[var(--surface-active)]"
          >
            <StatusGlyph status={item.status} animated={animated} />
          </button>
        }
      />
      <DropdownMenuContent side="bottom" align="start">
        {WORK_ITEM_STATUS_ORDER.map((status) => (
          <DropdownMenuItem
            key={status}
            onClick={() => {
              if (status !== item.status) {
                onSelectStatus(status)
              }
            }}
          >
            <StatusGlyph status={status} />
            <span className="flex-1">{WORK_ITEM_STATUSES[status].label}</span>
            {item.status === status && <Check className="size-3.5 text-[var(--text-primary)]" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

interface ChangedFilesChipProps {
  files: readonly ChangedFileStat[]
  onOpenDiff: (filePath: string) => void
}

export function ChangedFilesChip({
  files,
  onOpenDiff
}: ChangedFilesChipProps): React.JSX.Element | null {
  if (files.length === 0) return null

  const totalAdditions = files.reduce((sum, file) => sum + file.additions, 0)
  const totalDeletions = files.reduce((sum, file) => sum + file.deletions, 0)
  const firstFile = files[0].path

  return (
    <Tooltip
      content={`查看 ${files.length} 个改动文件的 Git Diff（+${totalAdditions} / -${totalDeletions}）`}
      side="top"
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          onOpenDiff(firstFile)
        }}
        className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md bg-[var(--surface-pill)] px-1.5 font-mono text-[11px] text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
      >
        <FileDiff className="size-3 shrink-0" />
        <span className="tabular-nums">{files.length}</span>
      </button>
    </Tooltip>
  )
}

interface ModuleTagChipProps {
  moduleTag: string
  onClick?: (moduleTag: string) => void
}

export function ModuleTagChip({
  moduleTag,
  onClick
}: ModuleTagChipProps): React.JSX.Element | null {
  const trimmed = moduleTag.trim()
  if (!trimmed) return null

  if (!onClick) {
    return (
      <span className="inline-flex h-6 max-w-[120px] shrink-0 items-center truncate rounded-md bg-[var(--surface-pill)] px-2 text-[11px] text-[var(--text-secondary)]">
        {trimmed}
      </span>
    )
  }

  return (
    <Tooltip content={`按模块「${trimmed}」筛选`} side="top">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          onClick(trimmed)
        }}
        className="inline-flex h-6 max-w-[120px] shrink-0 cursor-pointer items-center truncate rounded-md bg-[var(--surface-pill)] px-2 text-[11px] text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
      >
        <span className="truncate">{trimmed}</span>
      </button>
    </Tooltip>
  )
}

interface RowOverflowMenuProps {
  item: WorkItemRecord
  onViewDetail: () => void
  onChangeStatus: (status: WorkItemStatus) => void
  onChangePriority: (priority: WorkItemPriority) => void
  onOpenThread?: () => void
  onDecomposePlan?: () => void
  onRequestDelete: () => void
}

/**
 * Opacity-only row overflow menu: NEVER hidden via `display: none` so Base UI popup anchoring
 * stays intact on hover, focus, and while the popup is open.
 */
export function RowOverflowMenu({
  item,
  onViewDetail,
  onChangeStatus,
  onChangePriority,
  onOpenThread,
  onDecomposePlan,
  onRequestDelete
}: RowOverflowMenuProps): React.JSX.Element {
  return (
    <div className="pointer-events-none flex shrink-0 items-center opacity-0 transition-opacity duration-120 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 group-has-[[data-popup-open]]:pointer-events-auto group-has-[[data-popup-open]]:opacity-100">
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              aria-label={`更多操作 ${item.code}`}
              onClick={(e) => e.stopPropagation()}
              className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--text-tertiary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] data-[popup-open]:bg-[var(--surface-active)] data-[popup-open]:text-[var(--text-primary)]"
            >
              <MoreHorizontal className="size-4" strokeWidth={1.75} />
            </button>
          }
        />
        <DropdownMenuContent side="bottom" align="end">
          <DropdownMenuItem onClick={onViewDetail}>
            <ExternalLink className="size-3.5" />
            查看详情
          </DropdownMenuItem>

          {item.activeThreadId && onOpenThread && (
            <DropdownMenuItem onClick={onOpenThread}>
              <MessageSquare className="size-3.5" />
              打开关联对话
            </DropdownMenuItem>
          )}

          {onDecomposePlan && (
            <DropdownMenuItem onClick={onDecomposePlan}>
              <GitFork className="size-3.5" />
              拆解为计划
            </DropdownMenuItem>
          )}

          <DropdownMenuSeparator />

          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <StatusGlyph status={item.status} />
              <span className="flex-1">更改状态</span>
              <ChevronRight className="size-3.5 text-[var(--text-tertiary)]" />
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              {WORK_ITEM_STATUS_ORDER.map((status) => (
                <DropdownMenuItem
                  key={status}
                  onClick={() => {
                    if (status !== item.status) {
                      onChangeStatus(status)
                    }
                  }}
                >
                  <StatusGlyph status={status} />
                  <span className="flex-1">{WORK_ITEM_STATUSES[status].label}</span>
                  {item.status === status && <Check className="size-3.5" />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>

          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <PriorityGlyph priority={item.priority} />
              <span className="flex-1">更改优先级</span>
              <ChevronRight className="size-3.5 text-[var(--text-tertiary)]" />
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              {WORK_ITEM_PRIORITY_ORDER.map((priority) => (
                <DropdownMenuItem
                  key={priority}
                  onClick={() => {
                    if (priority !== item.priority) {
                      onChangePriority(priority)
                    }
                  }}
                >
                  <PriorityGlyph priority={priority} />
                  <span className="flex-1">{WORK_ITEM_PRIORITIES[priority].label}</span>
                  {item.priority === priority && <Check className="size-3.5" />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>

          <DropdownMenuSeparator />

          <DropdownMenuItem destructive onClick={onRequestDelete}>
            <Trash2 className="size-3.5" />
            删除
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

interface RowInlineFeedbackProps {
  feedback: KeyedZoneFeedbackEntry
}

export function RowInlineFeedback({
  feedback
}: RowInlineFeedbackProps): React.JSX.Element | null {
  if (feedback.tone === 'idle' || !feedback.message) return null
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 text-[11px] font-medium whitespace-nowrap',
        feedback.textClassName
      )}
    >
      {feedback.tone === 'success' ? (
        <CheckCircle2 className="size-3 shrink-0" />
      ) : (
        <AlertCircle className="size-3 shrink-0" />
      )}
      <span>{feedback.message}</span>
    </span>
  )
}

interface InlineDeleteConfirmStripProps {
  code: string
  title: string
  deleting: boolean
  onCancel: () => void
  onConfirm: () => void
}

/**
 * Borderless flat semantic rose-tinted confirmation strip replacing row actions —
 * zero nested cards, zero extra modals.
 */
export function InlineDeleteConfirmStrip({
  code,
  title,
  deleting,
  onCancel,
  onConfirm
}: InlineDeleteConfirmStripProps): React.JSX.Element {
  return (
    <div className="flex items-center justify-between gap-3 bg-rose-500/[0.06] px-4 py-2.5 dark:bg-rose-500/[0.12]">
      <div className="flex min-w-0 items-center gap-2 text-xs text-rose-700 dark:text-rose-300">
        <AlertCircle className="size-3.5 shrink-0" />
        <span className="truncate">
          确认删除 <span className="font-mono font-semibold">{code}</span>「{title}」？此操作不可撤销。
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={onCancel}>
          取消
        </Button>
        <Button
          variant="destructive"
          size="sm"
          className="h-7 px-2.5 text-xs"
          disabled={deleting}
          onClick={onConfirm}
        >
          确认删除
        </Button>
      </div>
    </div>
  )
}
