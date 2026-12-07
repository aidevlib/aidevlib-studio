import { describe, expect, it } from 'vitest'
import {
  createDeltaCoalescer,
  STREAMED_TEXT_TRUNCATION_MARKER
} from '../coalescer/delta-coalescer.js'

describe('DeltaCoalescer', () => {
  it('batches rapid deltas into a single scheduled snapshot and flushes immediately on barrier', () => {
    const emitted: Array<{ key: string; text: string }> = []
    let scheduledRun: (() => void) | null = null

    const coalescer = createDeltaCoalescer({
      windowMs: 60,
      schedule: (run) => {
        scheduledRun = run
        return () => {
          scheduledRun = null
        }
      },
      emit: (key, text) => {
        emitted.push({ key, text })
      }
    })

    coalescer.append('item-1', 'Hello')
    coalescer.append('item-1', ' ')
    coalescer.append('item-1', 'world')
    expect(emitted).toHaveLength(0)
    expect(scheduledRun).not.toBeNull()

    // Simulate 60ms window tick
    scheduledRun!()
    expect(emitted).toEqual([{ key: 'item-1', text: 'Hello world' }])

    // Append more then trigger lifecycle barrier flushAll() before next timer
    coalescer.append('item-1', '!')
    expect(emitted).toHaveLength(1)
    coalescer.flushAll()
    expect(emitted).toEqual([
      { key: 'item-1', text: 'Hello world' },
      { key: 'item-1', text: 'Hello world!' }
    ])
    expect(scheduledRun).toBeNull()
    coalescer.dispose()
  })

  it('truncates gracefully at maxRetainedBytes without splitting UTF-8 code points', () => {
    const emitted: string[] = []
    const coalescer = createDeltaCoalescer({
      maxRetainedBytes: 64,
      maxTotalRetainedBytes: 128,
      emit: (_k, text) => {
        emitted.push(text)
      }
    })

    coalescer.append('k', '中文测试字符串'.repeat(10))
    coalescer.flushAll()
    const snap = coalescer.snapshot('k')
    expect(snap?.truncated).toBe(true)
    expect(emitted[0]).toContain(STREAMED_TEXT_TRUNCATION_MARKER)
    coalescer.dispose()
  })
})
