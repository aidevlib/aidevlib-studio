import { useCallback, useEffect, useState, type CSSProperties, type RefObject } from 'react'
import { cn } from '@/lib/cn'

export interface ProgressiveBlurEdgesProps {
  scrollRef: RefObject<HTMLDivElement | null>
  /** Trigger re-measurement when timeline content or thread changes without a scroll event. */
  contentKey?: string | number
}

function buildEdgeFadeStyle(direction: 'to bottom' | 'to top'): CSSProperties {
  return {
    backgroundImage: `linear-gradient(${direction},
      var(--surface-canvas) 0%,
      color-mix(in srgb, var(--surface-canvas) 92%, transparent) 16%,
      color-mix(in srgb, var(--surface-canvas) 72%, transparent) 36%,
      color-mix(in srgb, var(--surface-canvas) 42%, transparent) 58%,
      color-mix(in srgb, var(--surface-canvas) 16%, transparent) 78%,
      color-mix(in srgb, var(--surface-canvas) 4%, transparent) 91%,
      transparent 100%
    )`
  }
}

const TOP_FADE_STYLE: CSSProperties = buildEdgeFadeStyle('to bottom')
const BOTTOM_FADE_STYLE: CSSProperties = buildEdgeFadeStyle('to top')

/**
 * Smooth eased alpha-scrim feathering on top and bottom scroll edges.
 * Automatically fades in only when content overflows each respective edge.
 */
export function ProgressiveBlurEdges({
  scrollRef,
  contentKey
}: ProgressiveBlurEdgesProps): React.JSX.Element {
  const [edges, setEdges] = useState<{ showTop: boolean; showBottom: boolean }>({
    showTop: false,
    showBottom: false
  })

  const measure = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const canScroll = el.scrollHeight - el.clientHeight > 4
    const showTop = canScroll && el.scrollTop > 4
    const showBottom = canScroll && el.scrollHeight - el.scrollTop - el.clientHeight > 4
    setEdges((prev) =>
      prev.showTop === showTop && prev.showBottom === showBottom ? prev : { showTop, showBottom }
    )
  }, [scrollRef])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return

    let rafId = 0
    const scheduleMeasure = (): void => {
      if (rafId !== 0) return
      rafId = requestAnimationFrame(() => {
        rafId = 0
        measure()
      })
    }

    measure()
    el.addEventListener('scroll', scheduleMeasure, { passive: true })

    const observer = new ResizeObserver(scheduleMeasure)
    observer.observe(el)
    if (el.firstElementChild) {
      observer.observe(el.firstElementChild)
    }

    return () => {
      el.removeEventListener('scroll', scheduleMeasure)
      observer.disconnect()
      if (rafId !== 0) cancelAnimationFrame(rafId)
    }
  }, [measure, scrollRef, contentKey])

  return (
    <>
      <div
        aria-hidden="true"
        data-progressive-edge="top"
        style={TOP_FADE_STYLE}
        className={cn(
          'pointer-events-none absolute top-0 right-[6px] left-0 z-10 h-[40px] transition-opacity duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
          edges.showTop ? 'opacity-100' : 'opacity-0'
        )}
      />

      <div
        aria-hidden="true"
        data-progressive-edge="bottom"
        style={BOTTOM_FADE_STYLE}
        className={cn(
          'pointer-events-none absolute right-[6px] bottom-0 left-0 z-10 h-[48px] transition-opacity duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
          edges.showBottom ? 'opacity-100' : 'opacity-0'
        )}
      />
    </>
  )
}
