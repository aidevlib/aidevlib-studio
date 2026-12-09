import { useState } from 'react'
import { Eraser, Minimize2 } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip } from '@/components/ui/tooltip'
import { cn } from '@/lib/cn'
import { formatCompactTokens, type ContextUsageSummary } from './context-usage'

interface ContextUsageBadgeProps {
  summary: ContextUsageSummary
  compact?: boolean
  isRunning: boolean
  supportsCompact: boolean
  onClearContext: () => Promise<void>
  onCompactContext: () => Promise<void>
}

export function ContextUsageBadge({
  summary,
  compact = false,
  isRunning,
  supportsCompact,
  onClearContext,
  onCompactContext
}: ContextUsageBadgeProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [clearing, setClearing] = useState(false)

  const {
    usedTokens,
    windowTokens,
    percent,
    tier,
    hasActiveContext,
    inputTokens,
    cachedInputTokens,
    cumulativeOutputTokens
  } = summary

  const ringRadius = 5.5
  const ringCircumference = 2 * Math.PI * ringRadius
  const effectiveRatio = percent !== null ? Math.min(1, Math.max(0, percent / 100)) : 0
  const dashOffset = ringCircumference * (1 - effectiveRatio)

  const pillColorClass =
    tier === 'danger'
      ? 'bg-rose-500/[0.08] text-rose-700 hover:bg-rose-500/[0.14] dark:bg-rose-500/[0.14] dark:text-rose-300 dark:hover:bg-rose-500/[0.2]'
      : tier === 'warn'
        ? 'bg-amber-500/[0.08] text-amber-700 hover:bg-amber-500/[0.14] dark:bg-amber-500/[0.14] dark:text-amber-300 dark:hover:bg-amber-500/[0.2]'
        : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'

  const progressStrokeClass =
    tier === 'danger'
      ? 'stroke-rose-500 dark:stroke-rose-400'
      : tier === 'warn'
        ? 'stroke-amber-500 dark:stroke-amber-400'
        : usedTokens > 0
          ? 'stroke-[var(--text-primary)]'
          : 'stroke-[var(--text-tertiary)]'

  const progressBarClass =
    tier === 'danger'
      ? 'bg-rose-500'
      : tier === 'warn'
        ? 'bg-amber-500'
        : 'bg-[var(--text-primary)]'

  const labelText =
    percent !== null
      ? !compact && windowTokens && usedTokens > 0
        ? `${formatCompactTokens(usedTokens)}/${formatCompactTokens(windowTokens)} · ${percent}%`
        : `${percent}%`
      : formatCompactTokens(usedTokens)

  const handleClear = async (): Promise<void> => {
    if (clearing || isRunning || !hasActiveContext) return
    setClearing(true)
    try {
      await onClearContext()
      setOpen(false)
    } finally {
      setClearing(false)
    }
  }

  const handleCompact = async (): Promise<void> => {
    if (isRunning || !hasActiveContext || !supportsCompact) return
    setOpen(false)
    await onCompactContext()
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip
        content={
          windowTokens
            ? `上下文占用：${formatCompactTokens(usedTokens)} / ${formatCompactTokens(windowTokens)} (${percent ?? 0}%)`
            : `上下文占用：${formatCompactTokens(usedTokens)} tokens`
        }
      >
        <PopoverTrigger
          render={
            <button
              type="button"
              aria-label="查看或清除上下文占用"
              className={cn(
                'inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium tabular-nums transition-[background-color,color] duration-140 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] data-[popup-open]:bg-[var(--surface-active)]',
                pillColorClass,
                usedTokens === 0 && tier === 'normal' && 'text-[var(--text-tertiary)]'
              )}
            >
              <svg viewBox="0 0 16 16" className="size-3.5 shrink-0 -rotate-90" aria-hidden="true">
                <circle
                  cx="8"
                  cy="8"
                  r={ringRadius}
                  fill="none"
                  stroke="currentColor"
                  strokeOpacity="0.2"
                  strokeWidth="2"
                />
                {usedTokens > 0 && (
                  <circle
                    cx="8"
                    cy="8"
                    r={ringRadius}
                    fill="none"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeDasharray={ringCircumference}
                    strokeDashoffset={dashOffset}
                    className={progressStrokeClass}
                  />
                )}
              </svg>
              <span>{labelText}</span>
            </button>
          }
        />
      </Tooltip>

      <PopoverContent side="top" align="end" sideOffset={10} className="w-[264px] p-3">
        <div className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[var(--text-primary)]">当前上下文占用</span>
            <span className="font-mono text-xs font-medium tabular-nums text-[var(--text-primary)]">
              {percent !== null ? `${percent}%` : formatCompactTokens(usedTokens)}
            </span>
          </div>

          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-pill)]">
            <div
              className={cn('h-full rounded-full transition-[width] duration-200', progressBarClass)}
              style={{ width: `${percent ?? (usedTokens > 0 ? 15 : 0)}%` }}
            />
          </div>

          <div className="flex flex-col gap-1 text-[11.5px] text-[var(--text-secondary)] tabular-nums">
            <div className="flex items-center justify-between">
              <span>当前窗口</span>
              <span className="font-mono text-[var(--text-primary)]">
                {windowTokens
                  ? `${formatCompactTokens(usedTokens)} / ${formatCompactTokens(windowTokens)}`
                  : formatCompactTokens(usedTokens)}
              </span>
            </div>
            {(inputTokens > 0 || cachedInputTokens > 0 || cumulativeOutputTokens > 0) && (
              <>
                <div className="flex items-center justify-between">
                  <span>最新输入 / 缓存</span>
                  <span className="font-mono">
                    {formatCompactTokens(inputTokens)} / {formatCompactTokens(cachedInputTokens)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span>累计输出</span>
                  <span className="font-mono">{formatCompactTokens(cumulativeOutputTokens)}</span>
                </div>
              </>
            )}
          </div>

          <div className="flex flex-col gap-1 border-t border-[var(--border-whisper)] pt-2">
            <button
              type="button"
              disabled={clearing || isRunning || !hasActiveContext}
              onClick={() => void handleClear()}
              className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2 text-left text-xs font-medium text-[var(--text-primary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Eraser className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
              <span className="flex-1">清除上下文</span>
              <span className="font-mono text-[11px] text-[var(--text-tertiary)]">/clear</span>
            </button>

            {supportsCompact && (
              <button
                type="button"
                disabled={isRunning || !hasActiveContext}
                onClick={() => void handleCompact()}
                className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2 text-left text-xs font-medium text-[var(--text-primary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Minimize2 className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                <span className="flex-1">压缩上下文</span>
                <span className="font-mono text-[11px] text-[var(--text-tertiary)]">/compact</span>
              </button>
            )}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
