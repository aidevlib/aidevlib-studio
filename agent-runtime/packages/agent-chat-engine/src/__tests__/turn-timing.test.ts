import { describe, expect, it } from 'vitest'
import { TurnTimingTracker } from '../turn-timing.js'

describe('TurnTimingTracker', () => {
  it('separates generationDurationMs, modelDurationMs, toolDurationMs, and multi-step TTFT accurately (13-step DeepSeek scenario)', () => {
    let clock = 10_000
    const tracker = new TurnTimingTracker({ startedAt: clock, now: () => clock })

    // Simulate 13 API steps: each step has 400ms prefill/TTFT, ~1600ms pure streaming, and 2623ms tool execution (~34.1s total tool time)
    const steps = 13
    const streamedCharsPerStep = 1800
    for (let i = 0; i < steps; i++) {
      tracker.onApiStepStart(clock)
      clock += 400
      tracker.onStreamDelta(600, { ttftMs: 400, at: clock })
      clock += 800
      tracker.onStreamDelta(600, { at: clock })
      clock += 800
      tracker.onStreamDelta(600, { at: clock })
      tracker.onApiStepEnd(clock)

      if (i < steps - 1) {
        const toolId = `tool-${i}`
        tracker.onToolStateChange(toolId, 'running', clock)
        clock += 2623
        tracker.onToolStateChange(toolId, 'completed', clock)
      }
    }
    // Last tool after step 13 finishes
    tracker.onToolStateChange('tool-12', 'running', clock)
    clock += 2624
    tracker.onToolStateChange('tool-12', 'completed', clock)

    // Total pure streaming = 13 * 1600ms = 20_800ms
    // Total provider API duration = 13 * 2000ms = 26_000ms (with ~100ms overhead = 26_100ms)
    // Total tool time = 12 * 2623 + 2624 = 34_100ms
    // Output tokens = 7030 -> 7030 / 20.8s = 338 tok/s
    const summary = tracker.finalize({
      endAt: clock,
      providerApiDurationMs: 26_100,
      providerApiSteps: 13,
      outputTokens: 7030
    })

    expect(summary.generationDurationMs).toBe(20_800)
    expect(summary.modelDurationMs).toBe(26_100)
    expect(summary.toolDurationMs).toBe(34_100)
    expect(summary.ttftSumMs).toBe(5_200)
    expect(summary.ttftCount).toBe(13)
    expect(summary.apiSteps).toBe(13)

    expect(streamedCharsPerStep * steps).toBeGreaterThan(7030 * 0.25)
    const speed = Math.round(7030 / ((summary.generationDurationMs ?? 1) / 1000))
    expect(speed).toBe(338)
  })

  it('excludes user approval/question wait pauses from both toolDurationMs and modelDurationMs', () => {
    let clock = 1_000
    const tracker = new TurnTimingTracker({ startedAt: clock, now: () => clock })

    tracker.onApiStepStart(clock)
    clock += 500
    tracker.onStreamDelta(200, { ttftMs: 500, at: clock })
    clock += 500
    tracker.onStreamDelta(200, { at: clock })
    tracker.onApiStepEnd(clock)

    // Tool starts and triggers a 60s user approval wait
    tracker.onToolStateChange('bash-1', 'running', clock)
    clock += 200
    tracker.onUserWaitStart('req-1', clock)
    clock += 60_000
    tracker.onUserWaitEnd('req-1', clock)
    clock += 800
    tracker.onToolStateChange('bash-1', 'completed', clock)

    const summary = tracker.finalize({
      endAt: clock,
      outputTokens: 120
    })

    expect(summary.generationDurationMs).toBe(500)
    expect(summary.modelDurationMs).toBe(1000)
    expect(summary.toolDurationMs).toBe(1000)
    expect(summary.ttftSumMs).toBe(500)
    expect(summary.ttftCount).toBe(1)
  })

  it('falls back to modelDurationMs minus TTFT when stream chunks are non-representative (e.g. hidden reasoning)', () => {
    let clock = 5_000
    const tracker = new TurnTimingTracker({ startedAt: clock, now: () => clock })

    tracker.onApiStepStart(clock)
    clock += 800
    tracker.onStreamDelta(20, { ttftMs: 800, at: clock })
    clock += 100
    tracker.onStreamDelta(20, { at: clock })
    tracker.onApiStepEnd(clock)

    const summary = tracker.finalize({
      endAt: clock + 200,
      providerApiDurationMs: 4_800,
      providerApiSteps: 1,
      outputTokens: 1_200 // streamedChars (40) < 1200 * 0.25 (300)
    })

    expect(summary.modelDurationMs).toBe(4_800)
    expect(summary.generationDurationMs).toBe(4_000)
    expect(summary.ttftSumMs).toBe(800)
    expect(summary.ttftCount).toBe(1)
  })
})
