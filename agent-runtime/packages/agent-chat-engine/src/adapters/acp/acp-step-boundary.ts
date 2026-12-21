/**
 * ACP model step boundary state machine & 150ms + setImmediate settle detector.
 *
 * Ported from upstream orca:
 * - `src/main/acp/timeline/acp-turn-step-boundaries.ts` (`AcpTurnStepBoundaries.advance`)
 * - `src/main/acp/turns/acp-queue-boundary.ts` (`AcpQueueBoundary`, `ACP_QUEUE_BOUNDARY_SETTLE_MS = 150`)
 */
export const ACP_STEP_BOUNDARY_SETTLE_MS = 150

export type AcpStepPhase = 'idle' | 'replying' | 'reply-ended' | 'wakeup-after-reply'

export interface AcpStepBoundarySyncContext {
  hasBackgroundWork: boolean
  hasPendingSteer: boolean
  onSettled: () => void
}

export class AcpStepBoundaryTracker {
  private _phase: AcpStepPhase = 'idle'
  private _boundaries = 0
  private _settled = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private immediate: ReturnType<typeof setImmediate> | null = null

  constructor(private readonly enabled: boolean) {}

  get phase(): AcpStepPhase {
    return this._phase
  }

  get boundaries(): number {
    return this._boundaries
  }

  get settled(): boolean {
    return this._settled
  }

  /**
   * Advances the step phase per upstream `AcpTurnStepBoundaries.advance`.
   * Returns the 1-based boundary ordinal when a new model step begins after a completed visible reply,
   * or `null` otherwise.
   */
  advance(update: Record<string, unknown>): number | null {
    if (!this.enabled) return null
    const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : ''
    const ended = this._phase === 'reply-ended' || this._phase === 'wakeup-after-reply'

    if (kind === 'user_message_chunk') {
      if (this._phase === 'replying' || this._phase === 'reply-ended') {
        this._phase = 'wakeup-after-reply'
      }
      return null
    }

    if (kind === 'tool_call') {
      // Any tool call cancels a pending settle timer immediately (pre-tool narration belongs to same step).
      this.clearTimers()
      if (this._phase === 'wakeup-after-reply') {
        return this.openNewStep('idle')
      }
      this._phase = 'idle'
      return null
    }

    if (kind === 'usage_update') {
      if (this._phase === 'replying') {
        this._phase = 'reply-ended'
        return null
      }
      return ended ? this.openNewStep('idle') : null
    }

    if (kind === 'agent_thought_chunk') {
      return ended ? this.openNewStep('idle') : null
    }

    if (kind !== 'agent_message_chunk') {
      return null
    }
    const content =
      update.content && typeof update.content === 'object' && !Array.isArray(update.content)
        ? (update.content as Record<string, unknown>)
        : null
    if (content?.type !== 'text' || typeof content.text !== 'string') {
      return null
    }
    const hasText = content.text.trim().length > 0
    if (hasText) {
      // New visible prose cancels any pending settle confirmation.
      this.clearTimers()
    }
    if (ended) {
      return this.openNewStep(hasText ? 'replying' : 'idle')
    }
    if (hasText) {
      this._phase = 'replying'
    }
    return null
  }

  /**
   * Evaluates whether the model step is settled while background work holds the turn open.
   * Arms a 150ms timer followed by a `setImmediate` double-check (Contract §12.4 rule 4).
   */
  sync(ctx: AcpStepBoundarySyncContext): void {
    if (!this.enabled) return
    const isCandidate = (): boolean =>
      this._phase === 'reply-ended' && ctx.hasBackgroundWork && !ctx.hasPendingSteer

    if (!isCandidate()) {
      this.clearTimers()
      return
    }
    if (this._settled || this.timer !== null || this.immediate !== null) {
      return
    }
    this.timer = setTimeout(() => {
      this.timer = null
      if (!isCandidate()) return
      // Second confirmation after I/O poll phase so an already-buffered tool_call cancels first.
      this.immediate = setImmediate(() => {
        this.immediate = null
        if (!isCandidate()) return
        this._settled = true
        ctx.onSettled()
      })
      this.immediate.unref?.()
    }, ACP_STEP_BOUNDARY_SETTLE_MS)
    this.timer.unref?.()
  }

  clearTimers(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (this.immediate !== null) {
      clearImmediate(this.immediate)
      this.immediate = null
    }
    this._settled = false
  }

  reset(): void {
    this.clearTimers()
    this._phase = 'idle'
    this._boundaries = 0
  }

  private openNewStep(nextPhase: AcpStepPhase): number {
    this.clearTimers()
    this._boundaries += 1
    this._phase = nextPhase
    return this._boundaries
  }
}
