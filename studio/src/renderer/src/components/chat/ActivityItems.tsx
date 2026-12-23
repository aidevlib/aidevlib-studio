import { memo, useState } from 'react'
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileCode2,
  Loader2,
  Search,
  ShieldAlert,
  Terminal,
  Wrench,
  X
} from 'lucide-react'
import type { ApprovalMeta, ToolCallMeta, TurnItemRecord } from '@aidevlib/agent-chat-engine'
import { Button } from '@/components/ui/button'
import { Tooltip } from '@/components/ui/tooltip'
import { openChatLink } from '@/lib/chat-link-router'
import { cn } from '@/lib/cn'
import { stripToolAnsiSequences } from '@shared/ansi-strip'
import { buildProcessGroupSummary, type ProcessGroupSummary } from './process-group-summary'

function formatDuration(ms?: number): string {
  if (!ms || ms < 1000) return '1 秒'
  const seconds = ms / 1000
  return seconds >= 10 ? `${Math.round(seconds)} 秒` : `${seconds.toFixed(1)} 秒`
}

export const ThinkingItemView = memo(function ThinkingItemView({
  item
}: {
  item: TurnItemRecord
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const isStreaming = item.status === 'streaming'
  const durationMs =
    typeof item.meta?.durationMs === 'number' ? item.meta.durationMs : undefined

  return (
    <div className="my-1.5">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="group inline-flex cursor-pointer items-center gap-1.5 rounded-lg py-1 pr-2 text-[13px] text-[var(--text-secondary)] transition-colors duration-150 hover:text-[var(--text-primary)]"
      >
        <span className={cn('font-medium', isStreaming && 'wb-thinking-shimmer')}>
          {isStreaming ? '正在思考…' : `已思考 ${formatDuration(durationMs)}`}
        </span>
        <ChevronRight
          className={cn(
            'size-3.5 text-[var(--text-tertiary)] transition-transform duration-180 ease-[var(--motion-ease)]',
            open && 'rotate-90'
          )}
        />
      </button>

      {open && item.text.trim().length > 0 && (
        <div className="thin-scroll mt-1 max-h-72 overflow-y-auto pl-3.5 text-[13px] leading-[1.65] whitespace-pre-wrap text-[var(--text-secondary)]">
          {item.text}
        </div>
      )}
    </div>
  )
})

function toolKindIcon(kind?: ToolCallMeta['kind']): React.JSX.Element {
  switch (kind) {
    case 'read':
    case 'edit':
      return <FileCode2 className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
    case 'search':
      return <Search className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
    case 'execute':
      return <Terminal className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
    default:
      return <Wrench className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
  }
}

export function ToolStepRow({ item }: { item: TurnItemRecord }): React.JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const meta = (item.meta ?? {}) as Partial<ToolCallMeta>
  const isRunning = item.status === 'running' || item.status === 'streaming'
  const isError = item.status === 'error'
  const hasDetail = Boolean(meta.command || meta.output || meta.inputSummary)
  const filePath = typeof meta.filePath === 'string' && meta.filePath.trim() ? meta.filePath.trim() : null

  return (
    <div className="py-1">
      <div
        className={cn(
          'group/step flex w-full items-center gap-1 rounded-lg px-2 py-1 text-[13px] transition-colors duration-120',
          (hasDetail || filePath) && 'hover:bg-[var(--surface-hover)]'
        )}
      >
        <button
          type="button"
          disabled={!hasDetail}
          onClick={() => hasDetail && setExpanded((v) => !v)}
          className={cn(
            'flex min-w-0 flex-1 items-center gap-2 text-left',
            hasDetail ? 'cursor-pointer' : 'cursor-default'
          )}
        >
          {isRunning ? (
            <Loader2 className="size-3.5 shrink-0 animate-spin text-[var(--text-secondary)]" />
          ) : isError ? (
            <X className="size-3.5 shrink-0 text-red-500" />
          ) : (
            toolKindIcon(meta.kind)
          )}
          <span
            className={cn(
              'min-w-0 flex-1 truncate',
              isError ? 'text-red-500 dark:text-red-400' : 'text-[var(--text-secondary)]'
            )}
          >
            {meta.title || item.text || '执行工具'}
          </span>
          {hasDetail && (
            <ChevronRight
              className={cn(
                'size-3.5 shrink-0 text-[var(--text-tertiary)] transition-transform duration-150',
                expanded && 'rotate-90'
              )}
            />
          )}
        </button>

        {filePath && (
          <Tooltip content="在右侧查看文件">
            <button
              type="button"
              aria-label={`查看文件 ${filePath}`}
              onClick={(e) => {
                e.stopPropagation()
                void openChatLink(filePath)
              }}
              className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-[var(--text-tertiary)] opacity-75 transition-[opacity,background-color,color] duration-120 group-focus-within/step:opacity-100 group-hover/step:opacity-100 hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              <ExternalLink className="size-3" />
              <span>查看文件</span>
            </button>
          </Tooltip>
        )}
      </div>

      {expanded && hasDetail && (
        <div className="mt-1 ml-6 overflow-hidden rounded-xl bg-[var(--surface-code)]">
          {meta.command && (
            <div className="border-b border-[var(--border-whisper)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]">
              <span className="mr-1.5 text-[var(--text-tertiary)]">$</span>
              {meta.command}
            </div>
          )}
          {meta.output && (
            <pre className="thin-scroll m-0 max-h-56 overflow-auto px-3 py-2 font-mono text-xs leading-relaxed whitespace-pre-wrap text-[var(--text-secondary)]">
              {stripToolAnsiSequences(meta.output)}
            </pre>
          )}
          {!meta.command && !meta.output && meta.inputSummary && (
            <pre className="thin-scroll m-0 max-h-40 overflow-auto px-3 py-2 font-mono text-xs whitespace-pre-wrap text-[var(--text-secondary)]">
              {meta.inputSummary}
            </pre>
          )}
        </div>
      )}
    </div>
  )
}

export const ToolClusterView = memo(function ToolClusterView({
  items
}: {
  items: TurnItemRecord[]
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const runningItem = items.find((i) => i.status === 'running' || i.status === 'streaming')
  const errorCount = items.filter((i) => i.status === 'error').length

  if (items.length === 1 && items[0]) {
    return (
      <div className="my-1.5">
        <ToolStepRow item={items[0]} />
      </div>
    )
  }

  const summaryLabel = runningItem
    ? `正在执行: ${(runningItem.meta as Partial<ToolCallMeta> | null)?.title || runningItem.text}`
    : errorCount > 0
      ? `已完成 ${items.length} 项操作（${errorCount} 项异常）`
      : `已完成 ${items.length} 项操作`

  return (
    <div className="my-1.5">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg py-1 pr-2 text-[13px] text-[var(--text-secondary)] transition-colors duration-150 hover:text-[var(--text-primary)]"
      >
        {runningItem ? (
          <Loader2 className="size-3.5 animate-spin text-[var(--text-secondary)]" />
        ) : (
          <Check className="size-3.5 text-[var(--text-tertiary)]" />
        )}
        <span className={cn('font-medium', runningItem && 'wb-thinking-shimmer')}>
          {summaryLabel}
        </span>
        <ChevronRight
          className={cn(
            'size-3.5 text-[var(--text-tertiary)] transition-transform duration-180 ease-[var(--motion-ease)]',
            open && 'rotate-90'
          )}
        />
      </button>

      {open && (
        <div className="mt-1 pl-3">
          {items.map((item) => (
            <ToolStepRow key={item.id} item={item} />
          ))}
        </div>
      )}
    </div>
  )
})

export const PROCESS_TIMELINE_CLASS =
  'thin-scroll mt-1.5 ml-1.5 flex max-h-[420px] flex-col gap-2 overflow-y-auto border-l border-[var(--border-subtle)] pl-3.5'

export const ProcessGroupTrigger = memo(function ProcessGroupTrigger({
  summary,
  open,
  onToggle
}: {
  summary: ProcessGroupSummary
  open: boolean
  onToggle: () => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      disabled={!summary.hasExpandableContent}
      aria-expanded={summary.hasExpandableContent ? open : undefined}
      onClick={() => summary.hasExpandableContent && onToggle()}
      className={cn(
        'group inline-flex max-w-full items-center gap-1.5 rounded-lg py-1 pr-2 text-[13px] text-[var(--text-secondary)] transition-colors duration-150',
        summary.hasExpandableContent
          ? 'cursor-pointer hover:text-[var(--text-primary)]'
          : 'cursor-default'
      )}
    >
      <span className={cn('min-w-0 truncate font-medium', summary.isLive && 'wb-thinking-shimmer')}>
        {summary.label}
      </span>
      {summary.errorLabel && (
        <span className="shrink-0 font-medium text-amber-600 dark:text-amber-400">
          · {summary.errorLabel}
        </span>
      )}
      {summary.hasExpandableContent && (
        <ChevronDown
          className={cn(
            'size-3.5 shrink-0 text-[var(--text-tertiary)] transition-transform duration-180 ease-[var(--motion-ease)]',
            !open && '-rotate-90'
          )}
        />
      )}
    </button>
  )
})

export const ProcessStepContent = memo(function ProcessStepContent({
  item
}: {
  item: TurnItemRecord
}): React.JSX.Element | null {
  if (item.kind === 'thinking') {
    if (item.text.trim().length === 0) return null
    return (
      <div className="text-[13px] leading-[1.65] whitespace-pre-wrap text-[var(--text-secondary)]">
        {item.text}
      </div>
    )
  }
  if (item.kind === 'tool_call') {
    return <ToolStepRow item={item} />
  }
  return null
})

export const ProcessClusterView = memo(function ProcessClusterView({
  items
}: {
  items: TurnItemRecord[]
}): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  if (items.length === 0) return null
  const summary = buildProcessGroupSummary(items)

  return (
    <div className="my-1.5">
      <ProcessGroupTrigger
        summary={summary}
        open={open}
        onToggle={() => setOpen((v) => !v)}
      />
      {open && summary.hasExpandableContent && (
        <div className={PROCESS_TIMELINE_CLASS}>
          {items.map((item) => (
            <ProcessStepContent key={item.id} item={item} />
          ))}
        </div>
      )}
    </div>
  )
})

export const ApprovalInlineCard = memo(function ApprovalInlineCard({
  threadId,
  item,
  onResolve
}: {
  threadId: string
  item: TurnItemRecord
  onResolve: (threadId: string, requestId: string, optionId: string) => void
}): React.JSX.Element {
  const meta = (item.meta ?? {}) as Partial<ApprovalMeta>
  const isWaiting = item.status === 'waiting_approval'

  if (!isWaiting) {
    const denied = item.status === 'denied'
    return (
      <div className="my-1.5 inline-flex items-center gap-1.5 py-1 text-[13px] text-[var(--text-secondary)]">
        {denied ? (
          <X className="size-3.5 text-red-500" />
        ) : (
          <Check className="size-3.5 text-emerald-500" />
        )}
        <span>
          {meta.title || item.text} · {meta.decisionLabel || (denied ? '已拒绝' : '已允许')}
        </span>
      </div>
    )
  }

  const options = meta.options ?? []

  return (
    <div className="my-3 rounded-2xl bg-amber-500/[0.07] px-4 py-3.5 dark:bg-amber-500/[0.12]">
      <div className="flex items-start gap-2.5">
        <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-[var(--text-primary)]">
            {meta.title || item.text || 'Agent 请求执行操作'}
          </div>
          {meta.command && (
            <pre className="thin-scroll mt-2 overflow-x-auto rounded-xl bg-[var(--surface-code)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]">
              <code>$ {meta.command}</code>
            </pre>
          )}
          {meta.warning && (
            <div className="mt-2 flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-300">
              <AlertTriangle className="size-3.5 shrink-0" />
              <span>{meta.warning}</span>
            </div>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {options.map((opt) => (
              <Button
                key={opt.id}
                size="sm"
                variant={
                  opt.kind === 'allow_once'
                    ? 'primary'
                    : opt.kind === 'deny'
                      ? 'ghost'
                      : 'soft'
                }
                onClick={() => meta.requestId && onResolve(threadId, meta.requestId, opt.id)}
              >
                {opt.label}
              </Button>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
})
