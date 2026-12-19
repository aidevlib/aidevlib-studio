import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { turnItemStore, type TurnShell } from '@/store/workbench-store'
import {
  buildRulerMarks,
  computeRulerTickGap,
  summarizeReply,
  type RulerMark
} from './conversation-ruler-model'

const ANCHOR_ATTR = 'data-turn-anchor'
/** Fraction of the viewport height used as the "reading line" for the active mark. */
const READING_LINE = 0.3
const RAIL_VERTICAL_INSET_PX = 56
const JUMP_OFFSET_PX = 16
const JUMP_LOCK_FALLBACK_MS = 900
const PREVIEW_DELAY_MS = 200

function anchorTop(container: HTMLElement, anchor: HTMLElement): number {
  return (
    anchor.getBoundingClientRect().top -
    container.getBoundingClientRect().top +
    container.scrollTop
  )
}

function findAnchor(container: HTMLElement, turnId: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[${ANCHOR_ATTR}="${CSS.escape(turnId)}"]`)
}

/** Tracks which user turn is currently being read and the space available for the rail. */
function useRulerViewport(
  scrollRef: React.RefObject<HTMLDivElement | null>,
  marks: readonly RulerMark[]
): {
  activeId: string | null
  railHeight: number
  jumpTo: (turnId: string) => void
} {
  const [activeId, setActiveId] = useState<string | null>(null)
  const [railHeight, setRailHeight] = useState(0)
  const lockedIdRef = useRef<string | null>(null)
  const lockTimerRef = useRef<number | null>(null)
  const marksRef = useRef(marks)

  const computeActive = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    if (lockedIdRef.current) {
      setActiveId(lockedIdRef.current)
      return
    }
    const list = marksRef.current
    if (list.length === 0) {
      setActiveId(null)
      return
    }
    const atBottom = el.scrollHeight - el.clientHeight - el.scrollTop <= 2
    if (atBottom) {
      setActiveId(list[list.length - 1].turnId)
      return
    }
    const line = el.scrollTop + el.clientHeight * READING_LINE
    let current = list[0].turnId
    for (const mark of list) {
      const anchor = findAnchor(el, mark.turnId)
      if (!anchor) continue
      if (anchorTop(el, anchor) <= line) current = mark.turnId
      else break
    }
    setActiveId(current)
  }, [scrollRef])

  const releaseLock = useCallback(() => {
    lockedIdRef.current = null
    if (lockTimerRef.current !== null) {
      window.clearTimeout(lockTimerRef.current)
      lockTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    let frame = 0
    const onScroll = (): void => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        computeActive()
      })
    }
    const onScrollEnd = (): void => {
      if (!lockedIdRef.current) return
      releaseLock()
      computeActive()
    }
    // Any direct user input cancels a pending jump lock immediately.
    const onUserInput = (): void => {
      if (lockedIdRef.current) releaseLock()
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    el.addEventListener('scrollend', onScrollEnd)
    el.addEventListener('wheel', onUserInput, { passive: true })
    el.addEventListener('pointerdown', onUserInput)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('scrollend', onScrollEnd)
      el.removeEventListener('wheel', onUserInput)
      el.removeEventListener('pointerdown', onUserInput)
    }
  }, [computeActive, releaseLock, scrollRef])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const measure = (): void => {
      setRailHeight(Math.max(0, el.clientHeight - RAIL_VERTICAL_INSET_PX * 2))
      computeActive()
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [computeActive, scrollRef])

  // Re-evaluate once the newly rendered turns are in the DOM.
  useLayoutEffect(() => {
    marksRef.current = marks
    computeActive()
  }, [marks, computeActive])

  useEffect(() => releaseLock, [releaseLock])

  const jumpTo = useCallback(
    (turnId: string) => {
      const el = scrollRef.current
      if (!el) return
      const anchor = findAnchor(el, turnId)
      if (!anchor) return
      releaseLock()
      lockedIdRef.current = turnId
      setActiveId(turnId)
      // Fallback for when the target is already in place and no scroll/scrollend fires.
      lockTimerRef.current = window.setTimeout(() => {
        releaseLock()
        computeActive()
      }, JUMP_LOCK_FALLBACK_MS)
      el.scrollTo({ top: Math.max(0, anchorTop(el, anchor) - JUMP_OFFSET_PX), behavior: 'smooth' })
    },
    [computeActive, releaseLock, scrollRef]
  )

  return { activeId, railHeight, jumpTo }
}

interface RulerPreview {
  turnId: string
  /** Tick center relative to the ruler wrapper. */
  y: number
}

export const ConversationRuler = memo(function ConversationRuler({
  turns,
  scrollRef
}: {
  turns: readonly TurnShell[]
  scrollRef: React.RefObject<HTMLDivElement | null>
}): React.JSX.Element | null {
  const marks = useMemo(() => buildRulerMarks(turns), [turns])
  const { activeId, railHeight, jumpTo } = useRulerViewport(scrollRef, marks)
  const [preview, setPreview] = useState<RulerPreview | null>(null)
  const previewId = useId()
  const previewTimer = useRef<number | null>(null)
  const wrapperRef = useRef<HTMLDivElement | null>(null)
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([])

  const turnsById = useMemo(() => new Map(turns.map((t) => [t.id, t])), [turns])

  const tickGap = useMemo(
    () => computeRulerTickGap(railHeight, marks.length),
    [marks.length, railHeight]
  )
  const navMaxHeight = railHeight > 0 ? railHeight - (railHeight % 2) : undefined

  const cancelPreviewTimer = useCallback(() => {
    if (previewTimer.current !== null) {
      window.clearTimeout(previewTimer.current)
      previewTimer.current = null
    }
  }, [])

  useEffect(() => cancelPreviewTimer, [cancelPreviewTimer])

  function showPreview(button: HTMLButtonElement, turnId: string): void {
    const wrapper = wrapperRef.current
    if (!wrapper || !wrapper.contains(button)) return
    const w = wrapper.getBoundingClientRect()
    const b = button.getBoundingClientRect()
    const rawY = b.top - w.top + b.height / 2
    const clampedY = Math.min(Math.max(44, rawY), Math.max(44, w.height - 44))
    setPreview({ turnId, y: clampedY })
  }

  function hidePreview(): void {
    cancelPreviewTimer()
    setPreview(null)
  }

  // CSS handles the sweep. Only measure a tick and read its reply after the pointer settles.
  function schedulePreview(button: HTMLButtonElement, turnId: string): void {
    hidePreview()
    previewTimer.current = window.setTimeout(() => {
      previewTimer.current = null
      if (button.matches(':hover')) showPreview(button, turnId)
    }, PREVIEW_DELAY_MS)
  }

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLElement>) => {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown' && e.key !== 'Home' && e.key !== 'End') return
      const current = buttonRefs.current.findIndex((b) => b === document.activeElement)
      if (current < 0) return
      e.preventDefault()
      const last = marks.length - 1
      const next =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? last
            : Math.min(last, Math.max(0, current + (e.key === 'ArrowDown' ? 1 : -1)))
      buttonRefs.current[next]?.focus()
    },
    [marks.length]
  )

  if (marks.length < 2) return null

  const hoveredMark = preview && marks.find((mark) => mark.turnId === preview.turnId)
  const replyTurn = hoveredMark?.replyTurnId ? turnsById.get(hoveredMark.replyTurnId) : undefined
  const summary = replyTurn
    ? summarizeReply(replyTurn.itemIds, (id) => turnItemStore.get(id))
    : ''
  const summaryText =
    summary || (hoveredMark?.replyStreaming ? '正在回复…' : hoveredMark?.replyTurnId ? '（无文本回复）' : '尚未回复')

  return (
    <div
      ref={wrapperRef}
      className="pointer-events-none absolute inset-y-0 left-2 z-10 flex items-center"
    >
      <nav
        aria-label="会话导航"
        onMouseLeave={hidePreview}
        onKeyDown={handleKeyDown}
        style={navMaxHeight !== undefined ? { maxHeight: navMaxHeight } : undefined}
        className="wb-conversation-ruler pointer-events-auto flex flex-col overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {marks.map((mark, i) => {
          const active = mark.turnId === activeId
          return (
            <button
              key={mark.turnId}
              ref={(node) => {
                buttonRefs.current[i] = node
              }}
              type="button"
              aria-label={`跳转到第 ${mark.index} 条：${mark.title}`}
              aria-current={active ? 'location' : undefined}
              aria-describedby={preview?.turnId === mark.turnId ? previewId : undefined}
              onMouseEnter={(e) => schedulePreview(e.currentTarget, mark.turnId)}
              onFocus={(e) => {
                // Clicks also focus buttons. Only keyboard focus bypasses the hover delay.
                if (!e.currentTarget.matches(':focus-visible')) return
                cancelPreviewTimer()
                showPreview(e.currentTarget, mark.turnId)
              }}
              onBlur={() => {
                if (preview?.turnId === mark.turnId) setPreview(null)
              }}
              onClick={() => jumpTo(mark.turnId)}
              style={{ height: tickGap }}
              className="flex w-8 shrink-0 cursor-pointer items-center rounded-sm border-0 bg-transparent p-0 pl-[2px] focus-visible:outline-none focus-visible:inset-ring-1 focus-visible:inset-ring-[var(--focus-ring)]"
            >
              <span aria-hidden="true" />
            </button>
          )
        })}
      </nav>

      {hoveredMark && preview && (
        <div
          id={previewId}
          role="tooltip"
          style={{ top: preview.y }}
          className="pointer-events-none absolute left-full ml-2 w-64 -translate-y-1/2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-3.5 py-2.5 shadow-[var(--shadow-popover)] transition-[top] duration-120 ease-[var(--motion-ease)]"
        >
          <div className="flex items-baseline justify-between gap-3">
            <span className="min-w-0 truncate text-[13px] font-semibold text-[var(--text-primary)]">
              {hoveredMark.title}
            </span>
            <span className="shrink-0 font-mono text-[11px] text-[var(--text-tertiary)] tabular-nums">
              {String(hoveredMark.index).padStart(2, '0')}
            </span>
          </div>
          <p className="mt-1 line-clamp-2 text-xs leading-[1.6] text-[var(--text-secondary)]">
            {summaryText}
          </p>
        </div>
      )}
    </div>
  )
})
