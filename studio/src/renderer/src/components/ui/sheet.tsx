import type * as React from 'react'
import { useEffect, useRef, useState } from 'react'
import { Dialog as BaseDialog } from '@base-ui/react/dialog'
import { X } from 'lucide-react'
import { cn } from '@/lib/cn'

function mergeBaseClassName<State>(
  base: string,
  className?: string | ((state: State) => string | undefined)
): string | ((state: State) => string | undefined) {
  if (typeof className === 'function') {
    return (state: State) => cn(base, className(state))
  }
  return cn(base, className)
}

function mergeBaseStyle<State>(
  base: React.CSSProperties,
  style?: React.CSSProperties | ((state: State) => React.CSSProperties | undefined)
): React.CSSProperties | ((state: State) => React.CSSProperties | undefined) {
  if (typeof style === 'function') {
    return (state: State) => ({ ...base, ...style(state) })
  }
  return style ? { ...base, ...style } : base
}

export const Sheet = BaseDialog.Root
export const SheetTrigger = BaseDialog.Trigger
export const SheetPortal = BaseDialog.Portal

export type SheetBackdropProps = BaseDialog.Backdrop.Props

export function SheetBackdrop({ className, ...props }: SheetBackdropProps): React.JSX.Element {
  return (
    <BaseDialog.Backdrop
      className={mergeBaseClassName(
        'app-no-drag fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px] transition-opacity duration-200 motion-reduce:transition-none data-[starting-style]:opacity-0 data-[ending-style]:opacity-0',
        className
      )}
      {...props}
    />
  )
}

export type SheetSide = 'right' | 'left'

export interface SheetPopupProps extends BaseDialog.Popup.Props {
  /** Edge the drawer slides in from. Defaults to `'right'`. */
  side?: SheetSide
  /** Enable drag-to-resize on the inner edge of the drawer. */
  resizable?: boolean
  /** Default drawer width in px when `resizable` is enabled. */
  defaultWidth?: number
  /** Minimum drawer width in px when `resizable` is enabled. */
  minWidth?: number
  /** Maximum drawer width in px when `resizable` is enabled. */
  maxWidth?: number
  /** Optional `localStorage` key used to persist user-resized width. */
  storageKey?: string
}

function clampSheetWidth(
  desired: number,
  viewportWidth: number,
  minWidth: number,
  maxWidth: number
): number {
  const viewportCap = Math.max(320, viewportWidth - 16)
  return Math.min(viewportCap, Math.min(maxWidth, Math.max(minWidth, Math.round(desired))))
}

function readStoredSheetWidth(storageKey: string | undefined, fallback: number): number {
  if (!storageKey || typeof window === 'undefined') return fallback
  try {
    const raw = window.localStorage.getItem(storageKey)
    if (!raw) return fallback
    const parsed = Number(raw)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
  } catch {
    return fallback
  }
}

function writeStoredSheetWidth(storageKey: string | undefined, width: number): void {
  if (!storageKey || typeof window === 'undefined') return
  try {
    window.localStorage.setItem(storageKey, String(Math.round(width)))
  } catch {
    // Ignore storage write errors
  }
}

export function SheetPopup({
  side = 'right',
  resizable = false,
  defaultWidth = 760,
  minWidth = 480,
  maxWidth = 1280,
  storageKey,
  className,
  style,
  children,
  ...props
}: SheetPopupProps): React.JSX.Element {
  const [width, setWidth] = useState<number>(() => readStoredSheetWidth(storageKey, defaultWidth))
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1440
  )
  const [dragging, setDragging] = useState(false)
  const dragStartRef = useRef<{ x: number; w: number } | null>(null)
  const latestWidthRef = useRef(width)

  useEffect(() => {
    if (!resizable) return
    const onResize = (): void => setViewportWidth(window.innerWidth)
    onResize()
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [resizable])

  const effectiveWidth = resizable
    ? clampSheetWidth(width, viewportWidth, minWidth, maxWidth)
    : width

  useEffect(() => {
    latestWidthRef.current = effectiveWidth
  }, [effectiveWidth])

  useEffect(() => {
    if (!resizable || !dragging) return
    const prevCursor = document.body.style.cursor
    const prevUserSelect = document.body.style.userSelect
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'

    const onMove = (e: MouseEvent): void => {
      const start = dragStartRef.current
      if (!start) return
      const delta = side === 'right' ? start.x - e.clientX : e.clientX - start.x
      const next = clampSheetWidth(start.w + delta, window.innerWidth, minWidth, maxWidth)
      latestWidthRef.current = next
      setWidth(next)
    }

    const onUp = (): void => {
      setDragging(false)
      dragStartRef.current = null
      writeStoredSheetWidth(storageKey, latestWidthRef.current)
    }

    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      document.body.style.cursor = prevCursor
      document.body.style.userSelect = prevUserSelect
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [dragging, maxWidth, minWidth, resizable, side, storageKey])

  const edgeClass =
    side === 'right'
      ? 'right-2 data-[starting-style]:translate-x-[calc(100%+16px)] data-[ending-style]:translate-x-[calc(100%+16px)]'
      : 'left-2 data-[starting-style]:-translate-x-[calc(100%+16px)] data-[ending-style]:-translate-x-[calc(100%+16px)]'

  return (
    <BaseDialog.Popup
      className={mergeBaseClassName(
        cn(
          'app-no-drag fixed top-[calc(var(--wb-titlebar-overlay-height,0px)+8px)] bottom-2 z-50 flex w-[min(560px,92vw)] max-w-[calc(100vw-16px)] flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-main,var(--surface-canvas))] text-[var(--text-primary)] shadow-[var(--shadow-dialog)] outline-none',
          'transition-[transform,opacity] duration-220 ease-[var(--motion-ease)] motion-reduce:transition-none data-[starting-style]:opacity-0 data-[ending-style]:opacity-0',
          edgeClass
        ),
        className
      )}
      style={resizable ? mergeBaseStyle({ width: `${effectiveWidth}px` }, style) : style}
      {...props}
    >
      {resizable && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="拖拽调整抽屉宽度"
          title="拖拽调整宽度，双击恢复默认"
          onMouseDown={(e) => {
            e.preventDefault()
            dragStartRef.current = { x: e.clientX, w: effectiveWidth }
            setDragging(true)
          }}
          onDoubleClick={() => {
            setWidth(defaultWidth)
            writeStoredSheetWidth(storageKey, defaultWidth)
          }}
          className={cn(
            'group/sheet-resize absolute inset-y-0 z-30 flex w-2.5 cursor-col-resize items-center',
            side === 'right' ? 'left-0 justify-start pl-[2px]' : 'right-0 justify-end pr-[2px]'
          )}
        >
          <span
            className={cn(
              'w-[3px] rounded-full transition-all duration-150',
              dragging
                ? 'h-20 bg-[var(--text-tertiary)]/75'
                : 'h-12 bg-transparent group-hover/sheet-resize:bg-[var(--border-subtle)]'
            )}
          />
        </div>
      )}
      {children}
    </BaseDialog.Popup>
  )
}

export interface SheetHeaderProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Optionally render a built-in close icon button on the right side of the header. */
  showClose?: boolean
}

export function SheetHeader({
  showClose = false,
  className,
  children,
  ...props
}: SheetHeaderProps): React.JSX.Element {
  if (showClose) {
    return (
      <div
        className={cn(
          'flex min-h-12 shrink-0 items-start justify-between gap-3 border-b border-[var(--border-whisper)] px-4 pt-4 pb-3.5',
          className
        )}
        {...props}
      >
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">{children}</div>
        <SheetClose />
      </div>
    )
  }

  return (
    <div
      className={cn(
        'flex min-h-12 shrink-0 flex-col justify-center gap-0.5 border-b border-[var(--border-whisper)] px-4 pt-4 pb-3.5',
        className
      )}
      {...props}
    >
      {children}
    </div>
  )
}

export type SheetTitleProps = BaseDialog.Title.Props

export function SheetTitle({ className, ...props }: SheetTitleProps): React.JSX.Element {
  return (
    <BaseDialog.Title
      className={mergeBaseClassName(
        'text-sm font-semibold leading-snug text-[var(--text-primary)]',
        className
      )}
      {...props}
    />
  )
}

export type SheetDescriptionProps = BaseDialog.Description.Props

export function SheetDescription({
  className,
  ...props
}: SheetDescriptionProps): React.JSX.Element {
  return (
    <BaseDialog.Description
      className={mergeBaseClassName(
        'text-xs leading-relaxed text-[var(--text-secondary)]',
        className
      )}
      {...props}
    />
  )
}

export type SheetBodyProps = React.HTMLAttributes<HTMLDivElement>

/**
 * Scrollable interior of a Sheet. Includes 16px (`px-4 py-4`) padding aligned to the
 * global content reference line so focus rings on interior inputs are never clipped.
 */
export function SheetBody({ className, ...props }: SheetBodyProps): React.JSX.Element {
  return (
    <div
      className={cn('thin-scroll min-h-0 flex-1 overflow-y-auto px-4 py-4', className)}
      {...props}
    />
  )
}

export interface SheetSectionProps extends React.HTMLAttributes<HTMLElement> {
  /** Flat section heading rendered without card borders or nested containers. */
  heading?: React.ReactNode
  /** Optional right-aligned header action. */
  action?: React.ReactNode
}

/**
 * Anti-nesting interior divider section for SheetBody: separates groups using
 * typography, spacing, and 1px hairline dividers instead of nested cards.
 */
export function SheetSection({
  heading,
  action,
  className,
  children,
  ...props
}: SheetSectionProps): React.JSX.Element {
  return (
    <section
      className={cn(
        'space-y-2.5 border-b border-[var(--border-whisper)] py-4 first:pt-0 last:border-b-0 last:pb-0',
        className
      )}
      {...props}
    >
      {(heading !== undefined || action !== undefined) && (
        <div className="flex items-center justify-between gap-2">
          {heading !== undefined ? (
            <h3 className="text-xs font-medium text-[var(--text-secondary)]">{heading}</h3>
          ) : (
            <span />
          )}
          {action}
        </div>
      )}
      {children}
    </section>
  )
}

export type SheetFooterProps = React.HTMLAttributes<HTMLDivElement>

export function SheetFooter({ className, ...props }: SheetFooterProps): React.JSX.Element {
  return (
    <div
      className={cn(
        'flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-whisper)] px-4 py-3',
        className
      )}
      {...props}
    />
  )
}

export type SheetCloseProps = BaseDialog.Close.Props

export function SheetClose({
  className,
  children,
  'aria-label': ariaLabel,
  ...props
}: SheetCloseProps): React.JSX.Element {
  const isIconOnly = children === undefined && props.render === undefined
  const resolvedAriaLabel = ariaLabel ?? (isIconOnly ? '关闭' : undefined)

  return (
    <BaseDialog.Close
      aria-label={resolvedAriaLabel}
      className={mergeBaseClassName(
        isIconOnly
          ? 'inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition-[background-color,color] duration-140 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]'
          : 'cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
        className
      )}
      {...props}
    >
      {isIconOnly ? <X className="size-4" /> : children}
    </BaseDialog.Close>
  )
}
