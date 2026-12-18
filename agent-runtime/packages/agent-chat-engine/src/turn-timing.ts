import type { TurnUsage } from './types.js'

export interface TurnTimingTrackerOptions {
  startedAt: number
  now?: () => number
}

export interface TurnTimingFinalizeOptions {
  endAt?: number
  providerApiDurationMs?: number
  providerTtftMs?: number
  providerApiSteps?: number
  outputTokens?: number
}

/**
 * Tracks precise per-turn timing segments for speed and latency telemetry:
 * - `generationDurationMs`: pure intra-step streaming span (first delta -> last delta)
 * - `modelDurationMs`: pure model API latency (preferring provider `duration_api_ms`, or step / non-tool wall fallback)
 * - `toolDurationMs`: active local tool execution span (excluding user approval/question wait pauses)
 * - `ttftSumMs` / `ttftCount`: per-step TTFT accumulator for accurate average TTFT
 */
export class TurnTimingTracker {
  private readonly startedAt: number
  private readonly now: () => number

  private apiSteps = 0
  private currentStepStartAt: number | null = null
  private observedStepModelMs = 0

  private burstStartAt: number | null = null
  private burstLastAt: number | null = null
  private burstDeltaCount = 0
  private generationMs = 0
  private totalStreamDeltas = 0
  private streamedChars = 0

  private firstTokenAt: number | null = null
  private explicitTtftSumMs = 0
  private explicitTtftCount = 0
  private stepTtftRecorded = false

  private readonly runningTools = new Set<string>()
  private activeToolWindowStart: number | null = null
  private toolDurationMs = 0

  private readonly pendingUserWaits = new Set<string>()
  private userWaitWindowStart: number | null = null
  private userWaitDurationMs = 0

  constructor(options: TurnTimingTrackerOptions) {
    this.startedAt = options.startedAt
    this.now = options.now ?? (() => Date.now())
  }

  private recordStepTtft(ttftMs: number): void {
    if (ttftMs > 0 && Number.isFinite(ttftMs) && !this.stepTtftRecorded) {
      this.explicitTtftSumMs += ttftMs
      this.explicitTtftCount += 1
      this.stepTtftRecorded = true
    }
  }

  private sealBurst(): void {
    if (
      this.burstStartAt !== null &&
      this.burstLastAt !== null &&
      this.burstDeltaCount >= 2 &&
      this.burstLastAt > this.burstStartAt
    ) {
      this.generationMs += this.burstLastAt - this.burstStartAt
    }
    this.burstStartAt = null
    this.burstLastAt = null
    this.burstDeltaCount = 0
  }

  onApiStepStart(at?: number, ttftMs?: number): void {
    const t = at ?? this.now()
    if (this.currentStepStartAt !== null) {
      this.onApiStepEnd(t)
    } else {
      this.sealBurst()
    }
    this.currentStepStartAt = t
    this.apiSteps += 1
    this.stepTtftRecorded = false
    if (ttftMs !== undefined) {
      this.recordStepTtft(ttftMs)
    }
  }

  onStreamDelta(chars: number, options?: { ttftMs?: number; at?: number }): void {
    const t = options?.at ?? this.now()
    if (options?.ttftMs !== undefined) {
      this.recordStepTtft(options.ttftMs)
    }
    if (chars > 0 || options?.ttftMs === undefined) {
      if (this.firstTokenAt === null) {
        this.firstTokenAt = t
      }
      if (this.currentStepStartAt !== null && !this.stepTtftRecorded && t > this.currentStepStartAt) {
        this.recordStepTtft(t - this.currentStepStartAt)
      }
      this.streamedChars += Math.max(0, chars)
      this.totalStreamDeltas += 1
      if (this.burstStartAt === null) {
        this.burstStartAt = t
        this.burstDeltaCount = 1
      } else {
        this.burstDeltaCount += 1
      }
      this.burstLastAt = t
    }
  }

  onApiStepEnd(at?: number): void {
    const t = at ?? this.now()
    this.sealBurst()
    if (this.currentStepStartAt !== null) {
      this.observedStepModelMs += Math.max(0, t - this.currentStepStartAt)
      this.currentStepStartAt = null
    }
    this.stepTtftRecorded = false
  }

  onToolStateChange(
    toolCallId: string,
    status: 'running' | 'completed' | 'error',
    at?: number
  ): void {
    const t = at ?? this.now()
    if (status === 'running') {
      this.sealBurst()
      if (!this.runningTools.has(toolCallId)) {
        if (this.runningTools.size === 0 && this.pendingUserWaits.size === 0) {
          this.activeToolWindowStart = t
        }
        this.runningTools.add(toolCallId)
      }
      return
    }
    if (this.runningTools.delete(toolCallId) && this.runningTools.size === 0) {
      if (this.activeToolWindowStart !== null) {
        this.toolDurationMs += Math.max(0, t - this.activeToolWindowStart)
        this.activeToolWindowStart = null
      }
    }
  }

  onUserWaitStart(requestId: string, at?: number): void {
    const t = at ?? this.now()
    this.sealBurst()
    if (!this.pendingUserWaits.has(requestId)) {
      if (this.pendingUserWaits.size === 0) {
        if (this.activeToolWindowStart !== null) {
          this.toolDurationMs += Math.max(0, t - this.activeToolWindowStart)
          this.activeToolWindowStart = null
        }
        this.userWaitWindowStart = t
      }
      this.pendingUserWaits.add(requestId)
    }
  }

  onUserWaitEnd(requestId: string, at?: number): void {
    const t = at ?? this.now()
    if (this.pendingUserWaits.delete(requestId) && this.pendingUserWaits.size === 0) {
      if (this.userWaitWindowStart !== null) {
        this.userWaitDurationMs += Math.max(0, t - this.userWaitWindowStart)
        this.userWaitWindowStart = null
      }
      if (this.runningTools.size > 0 && this.activeToolWindowStart === null) {
        this.activeToolWindowStart = t
      }
    }
  }

  finalize(options?: TurnTimingFinalizeOptions): Partial<TurnUsage> {
    const endAt = options?.endAt ?? this.now()
    this.onApiStepEnd(endAt)

    if (this.userWaitWindowStart !== null) {
      this.userWaitDurationMs += Math.max(0, endAt - this.userWaitWindowStart)
      this.userWaitWindowStart = null
      this.pendingUserWaits.clear()
    }
    if (this.activeToolWindowStart !== null) {
      this.toolDurationMs += Math.max(0, endAt - this.activeToolWindowStart)
      this.activeToolWindowStart = null
      this.runningTools.clear()
    }

    const wallDurationMs = Math.max(0, endAt - this.startedAt)
    const roundedToolDurationMs = Math.round(this.toolDurationMs)

    let modelDurationMs: number
    if (
      typeof options?.providerApiDurationMs === 'number' &&
      Number.isFinite(options.providerApiDurationMs) &&
      options.providerApiDurationMs > 0
    ) {
      modelDurationMs = Math.round(options.providerApiDurationMs)
    } else if (this.observedStepModelMs > 0) {
      modelDurationMs = Math.round(this.observedStepModelMs)
    } else {
      modelDurationMs = Math.max(
        0,
        Math.round(wallDurationMs - this.toolDurationMs - this.userWaitDurationMs)
      )
    }

    const effectiveApiSteps =
      typeof options?.providerApiSteps === 'number' &&
      Number.isFinite(options.providerApiSteps) &&
      options.providerApiSteps > 0
        ? Math.round(options.providerApiSteps)
        : this.apiSteps > 0
          ? this.apiSteps
          : undefined

    const outputTokens = Math.max(0, options?.outputTokens ?? 0)
    const hasRepresentativeStream =
      this.totalStreamDeltas >= 2 &&
      this.generationMs >= 80 &&
      (outputTokens <= 0 || this.streamedChars >= outputTokens * 0.25)

    let generationDurationMs: number
    if (hasRepresentativeStream) {
      generationDurationMs =
        modelDurationMs > 0
          ? Math.min(modelDurationMs, Math.round(this.generationMs))
          : Math.round(this.generationMs)
    } else if (modelDurationMs > 0) {
      if (this.explicitTtftSumMs > 0 && modelDurationMs - this.explicitTtftSumMs >= 100) {
        generationDurationMs = Math.round(modelDurationMs - this.explicitTtftSumMs)
      } else {
        generationDurationMs = modelDurationMs
      }
    } else {
      generationDurationMs = Math.max(
        0,
        Math.round(wallDurationMs - this.toolDurationMs - this.userWaitDurationMs)
      )
    }

    let ttftSumMs: number | undefined
    let ttftCount: number | undefined
    if (this.explicitTtftCount > 0 && this.explicitTtftSumMs > 0) {
      ttftSumMs = Math.round(this.explicitTtftSumMs)
      ttftCount = this.explicitTtftCount
    } else if (
      typeof options?.providerTtftMs === 'number' &&
      Number.isFinite(options.providerTtftMs) &&
      options.providerTtftMs > 0
    ) {
      ttftSumMs = Math.round(options.providerTtftMs)
      ttftCount = 1
    } else if (
      typeof options?.providerApiDurationMs === 'number' &&
      Number.isFinite(options.providerApiDurationMs) &&
      options.providerApiDurationMs > 0 &&
      hasRepresentativeStream &&
      effectiveApiSteps &&
      effectiveApiSteps > 0 &&
      options.providerApiDurationMs > this.generationMs + 50
    ) {
      ttftSumMs = Math.round(options.providerApiDurationMs - this.generationMs)
      ttftCount = effectiveApiSteps
    } else if (this.firstTokenAt !== null && this.firstTokenAt > this.startedAt) {
      ttftSumMs = Math.round(this.firstTokenAt - this.startedAt)
      ttftCount = 1
    }

    return {
      ...(generationDurationMs > 0 ? { generationDurationMs } : {}),
      ...(modelDurationMs > 0 ? { modelDurationMs } : {}),
      ...(roundedToolDurationMs > 0 ? { toolDurationMs: roundedToolDurationMs } : {}),
      ...(ttftSumMs !== undefined && ttftSumMs > 0 && ttftCount !== undefined && ttftCount > 0
        ? { ttftSumMs, ttftCount }
        : {}),
      ...(effectiveApiSteps !== undefined ? { apiSteps: effectiveApiSteps } : {})
    }
  }
}
