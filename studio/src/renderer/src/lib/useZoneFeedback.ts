import { useCallback, useEffect, useRef, useState } from 'react'

export type ZoneFeedbackTone = 'idle' | 'success' | 'warning' | 'error'

export interface ZoneFeedbackState {
  tone: ZoneFeedbackTone
  message: string | null
}

export interface UseZoneFeedbackOptions {
  /** Auto fade-out duration for `success` feedback in milliseconds. Defaults to `1500`. */
  successDurationMs?: number
}

export interface ZoneFeedbackHandle extends ZoneFeedbackState {
  /** Borderless, radius-free tinted zone class with smooth 500ms color fade. */
  className: string
  /** Paired semantic text color class for accompanying icon or status copy. */
  textClassName: string
  triggerSuccess: (msg?: string, durationMs?: number) => void
  triggerWarning: (msg?: string) => void
  triggerError: (msg?: string) => void
  clear: () => void
}

/**
 * Borderless, radius-free semantic zone tints per AGENTS.md:
 * light mode 5%-8% opacity, dark mode 10%-12% opacity.
 */
export const ZONE_FEEDBACK_TINT_CLASSES: Readonly<Record<ZoneFeedbackTone, string>> = {
  idle: '',
  success: 'bg-emerald-500/[0.07] dark:bg-emerald-500/[0.12]',
  warning: 'bg-amber-500/[0.07] dark:bg-amber-500/[0.12]',
  error: 'bg-rose-500/[0.06] dark:bg-rose-500/[0.12]'
} as const

export const ZONE_FEEDBACK_TEXT_CLASSES: Readonly<Record<ZoneFeedbackTone, string>> = {
  idle: 'text-[var(--text-secondary)]',
  success: 'text-emerald-600 dark:text-emerald-400',
  warning: 'text-amber-600 dark:text-amber-400',
  error: 'text-rose-600 dark:text-rose-400'
} as const

export function zoneFeedbackClass(tone: ZoneFeedbackTone = 'idle'): string {
  const tint = ZONE_FEEDBACK_TINT_CLASSES[tone]
  return tint ? `transition-colors duration-500 ${tint}` : 'transition-colors duration-500'
}

const DEFAULT_SUCCESS_DURATION_MS = 1500
const IDLE_STATE: ZoneFeedbackState = { tone: 'idle', message: null }

/**
 * Local borderless tinted-zone feedback state machine per AGENTS.md:
 * - `success`: transient soft green tint, smoothly fades back to `idle` after 1.5s
 * - `warning` / `error`: persistent soft amber/rose tint until `clear()` or overwritten
 */
export function useZoneFeedback(options?: UseZoneFeedbackOptions): ZoneFeedbackHandle {
  const defaultSuccessDurationMs = options?.successDurationMs ?? DEFAULT_SUCCESS_DURATION_MS
  const [state, setState] = useState<ZoneFeedbackState>(IDLE_STATE)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      globalThis.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  useEffect(() => clearTimer, [clearTimer])

  const clear = useCallback(() => {
    clearTimer()
    setState((prev) => (prev.tone === 'idle' && prev.message === null ? prev : IDLE_STATE))
  }, [clearTimer])

  const triggerSuccess = useCallback(
    (msg?: string, durationMs = defaultSuccessDurationMs) => {
      clearTimer()
      setState({ tone: 'success', message: msg ?? null })
      if (durationMs > 0) {
        timerRef.current = globalThis.setTimeout(() => {
          timerRef.current = null
          setState((prev) => (prev.tone === 'success' ? IDLE_STATE : prev))
        }, durationMs)
      }
    },
    [clearTimer, defaultSuccessDurationMs]
  )

  const triggerWarning = useCallback(
    (msg?: string) => {
      clearTimer()
      setState({ tone: 'warning', message: msg ?? null })
    },
    [clearTimer]
  )

  const triggerError = useCallback(
    (msg?: string) => {
      clearTimer()
      setState({ tone: 'error', message: msg ?? null })
    },
    [clearTimer]
  )

  return {
    tone: state.tone,
    message: state.message,
    className: zoneFeedbackClass(state.tone),
    textClassName: ZONE_FEEDBACK_TEXT_CLASSES[state.tone],
    triggerSuccess,
    triggerWarning,
    triggerError,
    clear
  }
}

export interface KeyedZoneFeedbackEntry extends ZoneFeedbackState {
  className: string
  textClassName: string
}

export interface KeyedZoneFeedbackHandle<K extends string = string> {
  get: (key: K) => KeyedZoneFeedbackEntry
  triggerSuccess: (key: K, msg?: string, durationMs?: number) => void
  triggerWarning: (key: K, msg?: string) => void
  triggerError: (key: K, msg?: string) => void
  clear: (key: K) => void
  clearAll: () => void
}

/**
 * Per-row / per-item keyed local tinted-zone feedback for tables, checklists, and Kanban cards.
 */
export function useKeyedZoneFeedback<K extends string = string>(
  options?: UseZoneFeedbackOptions
): KeyedZoneFeedbackHandle<K> {
  const defaultSuccessDurationMs = options?.successDurationMs ?? DEFAULT_SUCCESS_DURATION_MS
  const [entries, setEntries] = useState<Record<string, ZoneFeedbackState>>({})
  const timersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({})

  const clearTimer = useCallback((key: string) => {
    const timer = timersRef.current[key]
    if (timer !== undefined) {
      globalThis.clearTimeout(timer)
      delete timersRef.current[key]
    }
  }, [])

  useEffect(() => {
    return () => {
      for (const timer of Object.values(timersRef.current)) {
        globalThis.clearTimeout(timer)
      }
      timersRef.current = {}
    }
  }, [])

  const clear = useCallback(
    (key: K) => {
      clearTimer(key)
      setEntries((prev) => {
        if (!(key in prev)) return prev
        const next = { ...prev }
        delete next[key]
        return next
      })
    },
    [clearTimer]
  )

  const clearAll = useCallback(() => {
    for (const timer of Object.values(timersRef.current)) {
      globalThis.clearTimeout(timer)
    }
    timersRef.current = {}
    setEntries({})
  }, [])

  const triggerSuccess = useCallback(
    (key: K, msg?: string, durationMs = defaultSuccessDurationMs) => {
      clearTimer(key)
      setEntries((prev) => ({ ...prev, [key]: { tone: 'success', message: msg ?? null } }))
      if (durationMs > 0) {
        timersRef.current[key] = globalThis.setTimeout(() => {
          delete timersRef.current[key]
          setEntries((prev) => {
            if (prev[key]?.tone !== 'success') return prev
            const next = { ...prev }
            delete next[key]
            return next
          })
        }, durationMs)
      }
    },
    [clearTimer, defaultSuccessDurationMs]
  )

  const triggerWarning = useCallback(
    (key: K, msg?: string) => {
      clearTimer(key)
      setEntries((prev) => ({ ...prev, [key]: { tone: 'warning', message: msg ?? null } }))
    },
    [clearTimer]
  )

  const triggerError = useCallback(
    (key: K, msg?: string) => {
      clearTimer(key)
      setEntries((prev) => ({ ...prev, [key]: { tone: 'error', message: msg ?? null } }))
    },
    [clearTimer]
  )

  const get = useCallback(
    (key: K): KeyedZoneFeedbackEntry => {
      const entry = entries[key]
      const tone: ZoneFeedbackTone = entry?.tone ?? 'idle'
      return {
        tone,
        message: entry?.message ?? null,
        className: zoneFeedbackClass(tone),
        textClassName: ZONE_FEEDBACK_TEXT_CLASSES[tone]
      }
    },
    [entries]
  )

  return {
    get,
    triggerSuccess,
    triggerWarning,
    triggerError,
    clear,
    clearAll
  }
}
