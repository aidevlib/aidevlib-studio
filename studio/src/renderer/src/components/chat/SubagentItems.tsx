import { memo, useState } from 'react'
import { AlertTriangle, Bot, Check, ChevronRight, Loader2, Square, X } from 'lucide-react'
import type { ToolCallMeta, TurnItemRecord } from '@aidevlib/agent-chat-engine'
import { turnItemStore, useWorkbenchStore } from '@/store/workbench-store'
import { useKeyedEntities, useKeyedEntity } from '@/store/keyed-entity-store'
import { StreamingMarkdown } from '@/components/markdown/StreamingMarkdown'
import { Tooltip } from '@/components/ui/tooltip'
import { showToast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'
import { stripToolAnsiSequences } from '@shared/ansi-strip'
import { ToolStepRow } from './ActivityItems'
import {
  backgroundTaskKindLabel,
  canStopSubagent,
  flattenSubagentSteps,
  prunePendingStops,
  subagentDetailLine,
  subagentFacts,
  subagentOf,
  subagentStatusLabel,
  type SubagentTone
} from './subagent-view-model'

const TONE_TEXT: Record<SubagentTone, string> = {
  running: 'text-amber-600 dark:text-amber-400',
  success: 'text-[var(--text-tertiary)]',
  danger: 'text-red-500 dark:text-red-400',
  muted: 'text-[var(--text-tertiary)]',
  warning: 'text-amber-600 dark:text-amber-400'
}

function SubagentStatusIcon({ tone }: { tone: SubagentTone }): React.JSX.Element {
  switch (tone) {
    case 'running':
      // A static dot, not a spinner: a subagent can run for minutes (orca #66663).
      return <span aria-hidden className="mx-[3px] size-2 shrink-0 rounded-full bg-amber-500" />
    case 'success':
      return <Check className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
    case 'danger':
      return <X className="size-3.5 shrink-0 text-red-500" />
    case 'muted':
      return <Square className="size-3 shrink-0 text-[var(--text-tertiary)]" />
    case 'warning':
      return <AlertTriangle className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
  }
}

function useStopTask(threadId: string, taskId: string | undefined, stillRunning: boolean): {
  pending: boolean
  stop: () => void
} {
  const stopBackgroundTask = useWorkbenchStore((s) => s.stopBackgroundTask)
  const [requested, setPending] = useState(false)
  // The ack is provisional; the button stays pending until the task itself reports an ending.
  const pending = requested && stillRunning
  const stop = (): void => {
    if (!taskId || pending) return
    setPending(true)
    void stopBackgroundTask(threadId, taskId).then((ok) => {
      if (!ok) {
        setPending(false)
        showToast('无法停止该子代理：本轮对话可能已经结束', 'info')
      }
    })
  }
  return { pending, stop }
}

const SubagentSteps = memo(function SubagentSteps({
  toolUseId,
  childrenByParent
}: {
  toolUseId: string
  childrenByParent: ReadonlyMap<string, readonly string[]>
}): React.JSX.Element | null {
  const steps = flattenSubagentSteps(toolUseId, childrenByParent, (id) => turnItemStore.get(id))
  const items = useKeyedEntities(
    turnItemStore,
    steps.map((s) => s.id)
  )
  if (items.length === 0) return null
  const depthById = new Map(steps.map((s) => [s.id, s.depth]))
  return (
    <div>
      {items.map((item: TurnItemRecord) => (
        <div key={item.id} style={{ paddingLeft: `${(depthById.get(item.id) ?? 0) * 16}px` }}>
          <ToolStepRow item={item} />
        </div>
      ))}
    </div>
  )
})

export const SubagentRunView = memo(function SubagentRunView({
  threadId,
  itemId,
  childrenByParent,
  isThreadRunning
}: {
  threadId: string
  itemId: string
  childrenByParent: ReadonlyMap<string, readonly string[]>
  isThreadRunning?: boolean
}): React.JSX.Element | null {
  const item = useKeyedEntity(turnItemStore, itemId)
  const [open, setOpen] = useState(false)
  const subagent = subagentOf(item)
  const isRunning = subagent?.status === 'running'
  const { pending, stop } = useStopTask(threadId, subagent?.taskId, isRunning)
  if (!item || !subagent) return null

  const meta = (item.meta ?? {}) as Partial<ToolCallMeta>
  const status = subagentStatusLabel(subagent)
  const detail = subagentDetailLine(subagent, meta.output)
  const facts = subagentFacts(subagent)
  const role = subagent.subagentType ?? 'general-purpose'
  const name = subagent.description ?? meta.title ?? '子代理'
  const toolUseId = meta.toolCallId ?? ''
  const stepCount = childrenByParent.get(toolUseId)?.length ?? 0
  const prompt = meta.inputSummary?.trim()
  const report =
    subagent.status === 'completed' && meta.output
      ? stripToolAnsiSequences(meta.output).trim() || undefined
      : undefined
  const stoppable = canStopSubagent(subagent, Boolean(isThreadRunning))

  return (
    <div className="my-1.5">
      <div className="group/sub flex items-start gap-1">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 rounded-lg px-2 py-1 text-left text-[13px] transition-colors duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
        >
          <span className="flex h-5 shrink-0 items-center">
            <SubagentStatusIcon tone={status.tone} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-1.5">
              <Bot className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
              <span className="shrink-0 rounded-md bg-[var(--surface-pill)] px-1.5 py-px text-[11px] font-medium text-[var(--text-secondary)]">
                {role}
              </span>
              <span
                className={cn(
                  'min-w-0 truncate font-medium text-[var(--text-primary)]',
                  isRunning && 'wb-thinking-shimmer'
                )}
              >
                {name}
              </span>
              <span className={cn('shrink-0 text-[12px]', TONE_TEXT[status.tone])}>
                · {status.label}
              </span>
              <ChevronRight
                className={cn(
                  'size-3.5 shrink-0 text-[var(--text-tertiary)] transition-transform duration-150',
                  open && 'rotate-90'
                )}
              />
            </span>
            <span
              className={cn(
                'mt-0.5 block truncate text-[12px]',
                subagent.status === 'failed' ? 'text-red-500 dark:text-red-400' : 'text-[var(--text-secondary)]'
              )}
            >
              {detail}
            </span>
            {facts.length > 0 && (
              <span className="mt-0.5 block truncate text-[11px] text-[var(--text-tertiary)]">
                {facts.join(' · ')}
              </span>
            )}
          </span>
        </button>

        {stoppable && (
          <Tooltip content="只停止这个后台子代理，主对话继续">
            <button
              type="button"
              disabled={pending}
              onClick={stop}
              className="mt-1 inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-[var(--text-tertiary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:cursor-default disabled:opacity-60"
            >
              {pending ? <Loader2 className="size-3 animate-spin" /> : <Square className="size-3" />}
              <span>{pending ? '正在停止' : '停止'}</span>
            </button>
          </Tooltip>
        )}
      </div>

      {open && (
        <div className="mt-1 flex flex-col gap-2 pl-7">
          {prompt && (
            <div>
              <div className="mb-0.5 text-[11px] font-medium text-[var(--text-tertiary)]">任务说明</div>
              <div className="thin-scroll max-h-32 overflow-y-auto text-[12px] leading-relaxed whitespace-pre-wrap text-[var(--text-secondary)]">
                {prompt}
              </div>
            </div>
          )}
          <div>
            <div className="mb-0.5 text-[11px] font-medium text-[var(--text-tertiary)]">
              执行过程{stepCount > 0 ? `（${stepCount}）` : ''}
            </div>
            {stepCount > 0 ? (
              <SubagentSteps toolUseId={toolUseId} childrenByParent={childrenByParent} />
            ) : (
              <div className="py-1 text-[12px] text-[var(--text-tertiary)]">
                {isRunning ? '还没有工具调用' : '没有记录到工具调用'}
              </div>
            )}
          </div>
          {report && (
            <div>
              <div className="mb-0.5 text-[11px] font-medium text-[var(--text-tertiary)]">结果</div>
              <StreamingMarkdown content={report} streaming={false} className="text-[13px]" />
            </div>
          )}
        </div>
      )}
    </div>
  )
})

/** Live background tasks of the active thread's running turn, with a per-task Stop. */
export function BackgroundTasksBar({ threadId }: { threadId: string | null }): React.JSX.Element | null {
  const tasks = useWorkbenchStore((s) => (threadId ? s.backgroundTasksByThread[threadId] : undefined))
  const stopBackgroundTask = useWorkbenchStore((s) => s.stopBackgroundTask)
  const [open, setOpen] = useState(false)
  const [requestedStops, setPendingStops] = useState<Set<string>>(() => new Set())
  // A stop stays pending only while its task is still in the live roster.
  const pendingStops = prunePendingStops(requestedStops, tasks ?? [])

  if (!threadId || !tasks || tasks.length === 0) return null

  const stop = (taskId: string): void => {
    setPendingStops((prev) => new Set(prev).add(taskId))
    void stopBackgroundTask(threadId, taskId).then((ok) => {
      if (!ok) {
        setPendingStops((prev) => {
          const next = new Set(prev)
          next.delete(taskId)
          return next
        })
        showToast('无法停止该任务：本轮对话可能已经结束', 'info')
      }
    })
  }

  return (
    <div className="mx-auto w-full max-w-[var(--wb-composer-max-w,64rem)] px-4 pb-1.5">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-[12px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
      >
        <span aria-hidden className="size-1.5 rounded-full bg-amber-500" />
        <span className="font-medium">{tasks.length} 个后台任务运行中</span>
        <ChevronRight
          className={cn('size-3.5 text-[var(--text-tertiary)] transition-transform duration-150', open && 'rotate-90')}
        />
      </button>
      {open && (
        <div className="thin-scroll mt-0.5 max-h-40 overflow-y-auto p-1 -m-1">
          {tasks.map((task) => {
            const isPending = pendingStops.has(task.taskId)
            return (
              <div key={task.taskId} className="flex items-center gap-2 rounded-lg px-2 py-1 text-[12px]">
                <span className="shrink-0 rounded-md bg-[var(--surface-pill)] px-1.5 py-px text-[11px] text-[var(--text-secondary)]">
                  {backgroundTaskKindLabel(task)}
                </span>
                <span className="min-w-0 flex-1 truncate text-[var(--text-primary)]">
                  {task.description || task.subagentType || task.taskId}
                </span>
                <button
                  type="button"
                  disabled={isPending}
                  onClick={() => stop(task.taskId)}
                  className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-[var(--text-tertiary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:cursor-default disabled:opacity-60"
                >
                  {isPending ? <Loader2 className="size-3 animate-spin" /> : <Square className="size-3" />}
                  <span>{isPending ? '正在停止' : '停止'}</span>
                </button>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
