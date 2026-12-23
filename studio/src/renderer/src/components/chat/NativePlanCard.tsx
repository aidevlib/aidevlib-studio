import { memo, useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  FileText,
  ListChecks,
  Loader2,
  MinusCircle,
  XCircle
} from 'lucide-react'
import type { PlanItemPayload, PlanUpdateSource, TurnItemRecord } from '@aidevlib/agent-chat-engine'
import { StreamingMarkdown } from '@/components/markdown/StreamingMarkdown'
import { cn } from '@/lib/cn'

const SOURCE_LABELS: Record<PlanUpdateSource, string> = {
  claude_exit_plan: 'Claude Plan',
  claude_todo: 'Claude Todo',
  codex_plan: 'Codex 计划进度',
  codex_plan_item: 'Codex Plan',
  acp_plan: 'ACP 计划进度'
}

export function extractPlanPayload(item: TurnItemRecord | undefined): PlanItemPayload | null {
  if (!item || item.kind !== 'plan') return null
  if (item.plan && typeof item.plan.source === 'string') return item.plan
  const meta = item.meta
  if (meta && typeof meta.source === 'string') {
    return meta as unknown as PlanItemPayload
  }
  return null
}

/**
 * Composes the assistant turn's full markdown by joining `text` items and appending
 * `markdown` from native plan items (`claude_exit_plan` / `codex_plan_item`), avoiding duplicates.
 */
export function composeAssistantMarkdown(
  items: readonly (TurnItemRecord | undefined)[]
): string {
  const parts: string[] = []
  for (const item of items) {
    if (item?.kind === 'text' && item.text.trim().length > 0) {
      parts.push(item.text)
    }
  }
  let combined = parts.join('\n\n')
  const seenPlanBodies = new Set<string>()
  for (const item of items) {
    const payload = extractPlanPayload(item)
    if (!payload?.markdown) continue
    if (payload.source !== 'claude_exit_plan' && payload.source !== 'codex_plan_item') continue
    const planMd = payload.markdown.trim()
    if (!planMd || seenPlanBodies.has(planMd)) continue
    seenPlanBodies.add(planMd)
    if (combined.includes(planMd)) continue
    combined = combined ? `${combined}\n\n${planMd}` : planMd
  }
  return combined
}

export const NativePlanCard = memo(function NativePlanCard({
  item
}: {
  item: TurnItemRecord
}): React.JSX.Element | null {
  const payload = extractPlanPayload(item)
  const [expanded, setExpanded] = useState(true)

  if (!payload) return null

  const entries = payload.entries ?? []
  const completedCount = entries.filter((e) => e.status === 'completed').length
  const hasMarkdown = Boolean(payload.markdown?.trim())
  const label = SOURCE_LABELS[payload.source] ?? '原生计划'

  return (
    <div className="my-2 rounded-xl border border-[var(--border-whisper)] bg-[var(--surface-sidebar)] px-3.5 py-2.5 text-[13px]">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-lg px-1 py-0.5 text-left text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
        >
          {expanded ? (
            <ChevronDown className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
          ) : (
            <ChevronRight className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
          )}
          {hasMarkdown ? (
            <FileText className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
          ) : (
            <ListChecks className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
          )}
          <span className="truncate">{label}</span>
        </button>

        <div className="flex shrink-0 items-center gap-2 text-[11px] text-[var(--text-tertiary)]">
          {entries.length > 0 && (
            <span>
              {completedCount}/{entries.length}
            </span>
          )}
          {payload.filePath && (
            <span className="max-w-[180px] truncate font-mono" title={payload.filePath}>
              {payload.filePath}
            </span>
          )}
        </div>
      </div>

      {expanded && (
        <div className="mt-2 space-y-2 border-t border-[var(--border-whisper)] pt-2">
          {payload.explanation && (
            <p className="text-[12px] text-[var(--text-secondary)]">{payload.explanation}</p>
          )}

          {entries.length > 0 && (
            <ul className="space-y-1">
              {entries.map((entry, idx) => (
                <li key={`${idx}-${entry.text.slice(0, 24)}`} className="flex items-start gap-2">
                  <span className="mt-0.5 shrink-0">
                    {entry.status === 'completed' ? (
                      <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                    ) : entry.status === 'in_progress' ? (
                      <Loader2 className="size-3.5 animate-spin text-[var(--text-secondary)]" />
                    ) : entry.status === 'failed' ? (
                      <XCircle className="size-3.5 text-rose-500 dark:text-rose-400" />
                    ) : entry.status === 'skipped' ? (
                      <MinusCircle className="size-3.5 text-[var(--text-tertiary)]" />
                    ) : (
                      <Circle className="size-3 text-[var(--text-tertiary)]" />
                    )}
                  </span>
                  <span
                    className={cn(
                      'min-w-0 flex-1 text-[12.5px] leading-snug',
                      entry.status === 'completed' || entry.status === 'skipped'
                        ? 'text-[var(--text-tertiary)] line-through'
                        : entry.status === 'failed'
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-[var(--text-primary)]'
                    )}
                  >
                    {entry.text}
                  </span>
                </li>
              ))}
            </ul>
          )}

          {hasMarkdown && (
            <div className="prose-sm max-w-none text-[13px]">
              <StreamingMarkdown content={payload.markdown!} streaming={false} />
            </div>
          )}
        </div>
      )}
    </div>
  )
})
