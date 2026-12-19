import { describe, expect, it } from 'vitest'
import { composerEnterAction, followUpKeys, followUpOptions, isCommandDraft } from '../follow-up'

describe('composer follow-ups', () => {
  it('supports an explicit alternate action without interrupting by default', () => {
    for (const provider of ['codex', 'claude', 'antigravity'] as const) {
      expect(followUpOptions(provider)).toEqual({ primary: 'next', alternate: 'now' })
      expect(followUpOptions(provider, false)).toEqual({ primary: 'now', alternate: 'next' })
    }
    for (const provider of ['opencode', 'cursor', 'kimi'] as const) {
      expect(followUpOptions(provider, false)).toEqual({ primary: 'next', alternate: 'interrupt' })
    }
  })

  it('keeps newlines and respects an existing modified send shortcut', () => {
    const enter = { shiftKey: false, ctrlKey: false, metaKey: false }
    const mac = { ...enter, metaKey: true }
    const pc = { ...enter, ctrlKey: true }
    expect(composerEnterAction(enter, 'enter', true)).toBe('primary')
    expect(composerEnterAction({ ...enter, shiftKey: true }, 'enter', true)).toBeNull()
    expect(composerEnterAction(enter, 'mod-enter', true)).toBeNull()
    for (const chord of [mac, pc]) {
      expect(composerEnterAction(chord, 'enter', false)).toBe('primary')
      expect(composerEnterAction(chord, 'enter', true)).toBe('alternate')
      expect(composerEnterAction(chord, 'mod-enter', true)).toBe('primary')
      expect(composerEnterAction({ ...chord, shiftKey: true }, 'mod-enter', true)).toBe('alternate')
    }
    expect(followUpKeys('mod-enter', 'win32').alternate).toBe('Ctrl+Shift+Enter')
    expect(followUpKeys('enter', 'darwin').alternate).toBe('⌘Enter')
  })

  it('separates slash commands from follow-up text and absolute paths', () => {
    expect(isCommandDraft(' /team --auto 修复')).toBe(true)
    expect(isCommandDraft('/compact')).toBe(true)
    expect(isCommandDraft('/skill:review')).toBe(true)
    expect(isCommandDraft('/Users/me/repo')).toBe(false)
    expect(isCommandDraft('接下来 /team')).toBe(false)
  })
})
