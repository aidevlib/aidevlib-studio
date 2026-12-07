import { useCallback, useEffect, useRef, useState } from 'react'

const BOTTOM_THRESHOLD_PX = 36
const SHOW_JUMP_THRESHOLD_PX = 100

/**
 * Zero-jank follow-scroll hook modeled after Orca's programmaticScrollMarks.
 * - Tracks programmatic scrollTop assignments so onScroll never confuses them with user scrolls.
 * - Immediately releases auto-follow the moment the user scrolls upward (never fights scroll).
 * - Re-engages automatically when the user returns within 36px of bottom or clicks jump-to-bottom.
 */
export function useFollowScroll(scrollRef: React.RefObject<HTMLDivElement | null>) {
  const followingRef = useRef(true)
  const programmaticMarksRef = useRef<number[]>([])
  const [showJumpButton, setShowJumpButton] = useState(false)

  const markProgrammatic = useCallback((top: number) => {
    const marks = programmaticMarksRef.current
    marks.push(top)
    if (marks.length > 16) {
      marks.shift()
    }
  }, [])

  const consumeProgrammatic = useCallback((currentTop: number): boolean => {
    const marks = programmaticMarksRef.current
    const idx = marks.findIndex((m) => Math.abs(m - currentTop) <= 3)
    if (idx >= 0) {
      marks.splice(0, idx + 1)
      return true
    }
    return false
  }, [])

  const scrollToBottom = useCallback(
    (behavior: ScrollBehavior = 'auto') => {
      const el = scrollRef.current
      if (!el) return
      const target = Math.max(0, el.scrollHeight - el.clientHeight)
      followingRef.current = true
      setShowJumpButton(false)
      markProgrammatic(target)
      if (behavior === 'smooth') {
        el.scrollTo({ top: target, behavior: 'smooth' })
      } else {
        el.scrollTop = target
      }
    },
    [markProgrammatic, scrollRef]
  )

  const followIfPinned = useCallback(() => {
    if (!followingRef.current) return
    const el = scrollRef.current
    if (!el) return
    const target = Math.max(0, el.scrollHeight - el.clientHeight)
    if (Math.abs(el.scrollTop - target) > 1) {
      markProgrammatic(target)
      el.scrollTop = target
    }
  }, [markProgrammatic, scrollRef])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return

    const onScroll = (): void => {
      const distanceFromBottom = el.scrollHeight - el.clientHeight - el.scrollTop
      if (consumeProgrammatic(el.scrollTop)) {
        return
      }
      if (distanceFromBottom <= BOTTOM_THRESHOLD_PX) {
        followingRef.current = true
        setShowJumpButton(false)
      } else {
        followingRef.current = false
        setShowJumpButton(distanceFromBottom > SHOW_JUMP_THRESHOLD_PX)
      }
    }

    // Immediate user-intent release on upward wheel gesture
    const onWheel = (e: WheelEvent): void => {
      if (e.deltaY < 0) {
        followingRef.current = false
      }
    }

    el.addEventListener('scroll', onScroll, { passive: true })
    el.addEventListener('wheel', onWheel, { passive: true })
    return () => {
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('wheel', onWheel)
    }
  }, [consumeProgrammatic, scrollRef])

  return {
    showJumpButton,
    scrollToBottom,
    followIfPinned
  }
}
