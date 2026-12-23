import { describe, expect, it } from 'vitest'
import { stripToolAnsiSequences } from '../ansi-strip'

describe('stripToolAnsiSequences', () => {
  it('strips CSI color codes and short escape sequences without touching plain text', () => {
    expect(stripToolAnsiSequences('plain output')).toBe('plain output')
    expect(stripToolAnsiSequences('\u001b[32mPASS\u001b[0m src/app.test.ts')).toBe('PASS src/app.test.ts')
    expect(stripToolAnsiSequences('\u001b[1;31mFAIL\u001b[0m\u001b(B done')).toBe('FAIL done')
  })

  it('strips only the 2-byte OSC introducer so truncated OSC output never swallows trailing text', () => {
    const truncatedOsc = 'before \u001b]8;;https://example.com'
    expect(stripToolAnsiSequences(truncatedOsc)).toBe('before 8;;https://example.com')
  })
})
