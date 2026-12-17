import { useCallback, useEffect, useState, type CSSProperties, type RefObject } from 'react'
import { cn } from '@/lib/cn'

export interface ProgressiveBlurEdgesProps {
  scrollRef: RefObject<HTMLDivElement | null>
  /** Trigger re-measurement when timeline content or thread changes without a scroll event. */
  contentKey?: string | number
}

const TOP_LAYERS: readonly CSSProperties[] = [
  {
    backdropFilter: 'blur(1px)',
    WebkitBackdropFilter: 'blur(1px)',
    maskImage: 'linear-gradient(to bottom, #000 0%, #000 55%, transparent 100%)',
    WebkitMaskImage: 'linear-gradient(to bottom, #000 0%, #000 55%, transparent 100%)'
  },
  {
    backdropFilter: 'blur(3px)',
    WebkitBackdropFilter: 'blur(3px)',
    maskImage: 'linear-gradient(to bottom, #000 0%, #000 32%, transparent 72%)',
    WebkitMaskImage: 'linear-gradient(to bottom, #000 0%, #000 32%, transparent 72%)'
  },
  {
    backdropFilter: 'blur(6px)',
    WebkitBackdropFilter: 'blur(6px)',
    maskImage: 'linear-gradient(to bottom, #000 0%, transparent 45%)',
    WebkitMaskImage: 'linear-gradient(to bottom, #000 0%, transparent 45%)'
  }
]

const BOTTOM_LAYERS: readonly CSSProperties[] = [
  {
    backdropFilter: 'blur(1px)',
    WebkitBackdropFilter: 'blur(1px)',
    maskImage: 'linear-gradient(to top, #000 0%, #000 55%, transparent 100%)',
    WebkitMaskImage: 'linear-gradient(to top, #000 0%, #000 55%, transparent 100%)'
  },
  {
    backdropFilter: 'blur(3px)',
    WebkitBackdropFilter: 'blur(3px)',
    maskImage: 'linear-gradient(to top, #000 0%, #000 32%, transparent 72%)',
    WebkitMaskImage: 'linear-gradient(to top, #000 0%, #000 32%, transparent 72%)'
  },
  {
    backdropFilter: 'blur(6px)',
    WebkitBackdropFilter: 'blur(6px)',
    maskImage: 'linear-gradient(to top, #000 0%, transparent 45%)',
    WebkitMaskImage: 'linear-gradient(to top, #000 0%, transparent 45%)'
  }
]

/**
 * 3-layer progressive optical blur + linear mask feathering on top and bottom scroll edges.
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
        className={cn(
          'pointer-events-none absolute inset-x-0 top-0 z-10 h-9 transition-opacity duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
          edges.showTop ? 'opacity-100' : 'opacity-0'
        )}
      >
        {TOP_LAYERS.map((style, idx) => (
          <div key={idx} className="pointer-events-none absolute inset-0" style={style} />
        ))}
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[var(--surface-canvas)]/70 via-[var(--surface-canvas)]/22 to-transparent" />
      </div>

      <div
        aria-hidden="true"
        data-progressive-edge="bottom"
        className={cn(
          'pointer-events-none absolute inset-x-0 bottom-0 z-10 h-9 transition-opacity duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
          edges.showBottom ? 'opacity-100' : 'opacity-0'
        )}
      >
        {BOTTOM_LAYERS.map((style, idx) => (
          <div key={idx} className="pointer-events-none absolute inset-0" style={style} />
        ))}
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[var(--surface-canvas)]/75 via-[var(--surface-canvas)]/25 to-transparent" />
      </div>
    </>
  )
}
