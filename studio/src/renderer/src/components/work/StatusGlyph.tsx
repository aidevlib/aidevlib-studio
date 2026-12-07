import type * as React from 'react'
import { Bug, Layers, ListTodo } from 'lucide-react'
import { cn } from '@/lib/cn'
import {
  getWorkItemKindMeta,
  getWorkItemPriorityMeta,
  normalizeWorkItemPriority,
  type WorkItemKind,
  type WorkItemPriority,
  type WorkItemStatus
} from './work-types'

export interface StatusGlyphProps {
  status: WorkItemStatus | (string & {})
  /** Adds subtle pulse motion for actively streaming Agent work items. */
  animated?: boolean
  className?: string
}

/**
 * Crisp 14px Linear-style vector status glyph for the 5+1 work item lifecycle.
 */
export function StatusGlyph({
  status,
  animated = false,
  className
}: StatusGlyphProps): React.JSX.Element {
  if (status === 'planning') {
    return (
      <svg
        viewBox="0 0 16 16"
        aria-hidden="true"
        className={cn('size-3.5 shrink-0 text-[var(--text-tertiary)]', className)}
        fill="none"
      >
        <circle
          cx="8"
          cy="8"
          r="5.75"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeDasharray="2.3 2.2"
          strokeLinecap="round"
        />
      </svg>
    )
  }

  if (status === 'todo') {
    return (
      <svg
        viewBox="0 0 16 16"
        aria-hidden="true"
        className={cn('size-3.5 shrink-0 text-[var(--text-secondary)]', className)}
        fill="none"
      >
        <circle cx="8" cy="8" r="5.75" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    )
  }

  if (status === 'in_progress') {
    return (
      <svg
        viewBox="0 0 16 16"
        aria-hidden="true"
        className={cn(
          'size-3.5 shrink-0 text-sky-500 dark:text-sky-400',
          animated && 'motion-safe:animate-pulse',
          className
        )}
        fill="none"
      >
        <circle cx="8" cy="8" r="5.75" stroke="currentColor" strokeWidth="1.5" />
        <path d="M8 4.1 A3.9 3.9 0 0 1 8 11.9 Z" fill="currentColor" />
      </svg>
    )
  }

  if (status === 'in_review') {
    return (
      <svg
        viewBox="0 0 16 16"
        aria-hidden="true"
        className={cn('size-3.5 shrink-0 text-violet-500 dark:text-violet-400', className)}
        fill="none"
      >
        <circle cx="8" cy="8" r="5.75" stroke="currentColor" strokeWidth="1.5" />
        <path
          d="M5.4 8.15 L7.15 9.9 L10.7 6.35"
          stroke="currentColor"
          strokeWidth="1.55"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    )
  }

  if (status === 'done') {
    return (
      <svg
        viewBox="0 0 16 16"
        aria-hidden="true"
        className={cn('size-3.5 shrink-0 text-emerald-500', className)}
        fill="none"
      >
        <circle cx="8" cy="8" r="6.25" fill="currentColor" />
        <path
          d="M5.25 8.2 L7.1 10.05 L10.95 6.1"
          stroke="white"
          strokeWidth="1.65"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    )
  }

  if (status === 'blocked') {
    return (
      <svg
        viewBox="0 0 16 16"
        aria-hidden="true"
        className={cn('size-3.5 shrink-0 text-rose-500 dark:text-rose-400', className)}
        fill="none"
      >
        <circle cx="8" cy="8" r="5.75" stroke="currentColor" strokeWidth="1.5" />
        <path d="M8 4.8 V8.55" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        <circle cx="8" cy="11.15" r="0.9" fill="currentColor" />
      </svg>
    )
  }

  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      className={cn('size-3.5 shrink-0 text-[var(--text-tertiary)]', className)}
      fill="none"
    >
      <circle cx="8" cy="8" r="5.75" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  )
}

export interface PriorityGlyphProps {
  priority: WorkItemPriority | (string & {})
  /** Render the priority label alongside the glyph. */
  showLabel?: boolean
  className?: string
}

/**
 * Compact 14px Linear-style priority signal glyph (`p0`..`p3`, case-insensitive).
 */
export function PriorityGlyph({
  priority,
  showLabel = false,
  className
}: PriorityGlyphProps): React.JSX.Element {
  const normalized = normalizeWorkItemPriority(priority)
  const meta = getWorkItemPriorityMeta(normalized)

  const svg =
    normalized === 'p0' ? (
      <svg
        viewBox="0 0 16 16"
        aria-hidden="true"
        className={cn(
          'size-3.5 shrink-0 text-rose-500',
          !showLabel && className
        )}
        fill="none"
      >
        <rect x="2" y="2" width="12" height="12" rx="3" fill="currentColor" />
        <path d="M8 5 V8.6" stroke="white" strokeWidth="1.6" strokeLinecap="round" />
        <circle cx="8" cy="11.05" r="0.85" fill="white" />
      </svg>
    ) : (
      (() => {
        const level = normalized === 'p1' ? 3 : normalized === 'p2' ? 2 : 1
        const activeBarClass =
          normalized === 'p1'
            ? 'fill-amber-500 dark:fill-amber-400'
            : normalized === 'p2'
              ? 'fill-[var(--text-secondary)]'
              : 'fill-[var(--text-tertiary)]'
        const dimBarClass = 'fill-[var(--border-subtle)]'

        return (
          <svg
            viewBox="0 0 16 16"
            aria-hidden="true"
            className={cn('size-3.5 shrink-0', !showLabel && className)}
            fill="none"
          >
            <rect
              x="2.5"
              y="9.5"
              width="2.5"
              height="4"
              rx="0.7"
              className={level >= 1 ? activeBarClass : dimBarClass}
            />
            <rect
              x="6.75"
              y="6.5"
              width="2.5"
              height="7"
              rx="0.7"
              className={level >= 2 ? activeBarClass : dimBarClass}
            />
            <rect
              x="11"
              y="3.5"
              width="2.5"
              height="10"
              rx="0.7"
              className={level >= 3 ? activeBarClass : dimBarClass}
            />
          </svg>
        )
      })()
    )

  if (!showLabel) {
    return svg
  }

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 whitespace-nowrap text-xs font-medium',
        meta.textClass,
        className
      )}
    >
      {svg}
      <span>{meta.label}</span>
    </span>
  )
}

export interface KindBadgeProps {
  kind: WorkItemKind | (string & {})
  /** Optional custom label (e.g. item code `T-012`); defaults to Chinese kind label. */
  label?: string
  /** Optionally prefix with a subtle 12px icon. */
  showIcon?: boolean
  className?: string
}

/**
 * Subtle, borderless compact micro-badge for `task`, `feature`, and `bug`.
 */
export function KindBadge({
  kind,
  label,
  showIcon = false,
  className
}: KindBadgeProps): React.JSX.Element {
  const meta = getWorkItemKindMeta(kind)
  const Icon = meta.value === 'bug' ? Bug : meta.value === 'feature' ? Layers : ListTodo

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium leading-4 whitespace-nowrap select-none',
        meta.tintClass,
        meta.textClass,
        className
      )}
    >
      {showIcon && <Icon aria-hidden="true" className="size-3 shrink-0" />}
      <span>{label ?? meta.label}</span>
    </span>
  )
}
