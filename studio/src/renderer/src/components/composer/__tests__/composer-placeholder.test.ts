import { describe, expect, it } from 'vitest'
import {
  resolveComposerOverlayState,
  type ComposerOverlayInput
} from '../composer-placeholder'

function makeInput(overrides: Partial<ComposerOverlayInput> = {}): ComposerOverlayInput {
  return {
    activeThreadId: 'thread-1',
    isRunning: false,
    editorIsEmpty: true,
    hasText: false,
    isComposing: false,
    hasAttachments: false,
    promptSuggestion: null,
    placeholderText: '给 Claude 发消息',
    ...overrides
  }
}

describe('resolveComposerOverlayState', () => {
  it('renders provider placeholder when empty without suggestion and updates when provider changes', () => {
    expect(resolveComposerOverlayState(makeInput())).toEqual({
      kind: 'placeholder',
      text: '给 Claude 发消息'
    })
    expect(
      resolveComposerOverlayState(makeInput({ placeholderText: '给 Antigravity 发消息' }))
    ).toEqual({
      kind: 'placeholder',
      text: '给 Antigravity 发消息'
    })
  })

  it('renders only suggestion (mutually exclusive with placeholder) when empty and idle', () => {
    expect(
      resolveComposerOverlayState(
        makeInput({
          promptSuggestion: '  第一批实施完了，帮我评审一遍代码  ',
          placeholderText: '给 Claude 发消息'
        })
      )
    ).toEqual({
      kind: 'suggestion',
      text: '第一批实施完了，帮我评审一遍代码'
    })
  })

  it('hides overlay while typing, whitespace-only, or composing with CJK IME', () => {
    const suggestion = '第一批实施完了，帮我评审一遍代码'
    expect(
      resolveComposerOverlayState(
        makeInput({ promptSuggestion: suggestion, hasText: true, editorIsEmpty: false })
      )
    ).toEqual({ kind: 'none' })
    expect(
      resolveComposerOverlayState(
        makeInput({ promptSuggestion: suggestion, hasText: false, editorIsEmpty: false })
      )
    ).toEqual({ kind: 'none' })
    expect(
      resolveComposerOverlayState(
        makeInput({ promptSuggestion: suggestion, isComposing: true })
      )
    ).toEqual({ kind: 'none' })
  })

  it('restores preserved suggestion after clearing the input back to empty', () => {
    const suggestion = '第一批实施完了，帮我评审一遍代码'
    expect(
      resolveComposerOverlayState(
        makeInput({ promptSuggestion: suggestion, editorIsEmpty: false, hasText: true })
      )
    ).toEqual({ kind: 'none' })
    expect(
      resolveComposerOverlayState(
        makeInput({
          promptSuggestion: suggestion,
          editorIsEmpty: true,
          hasText: false,
          isComposing: false
        })
      )
    ).toEqual({ kind: 'suggestion', text: suggestion })
  })

  it('falls back to placeholder when running or attachments exist, and restores suggestion once cleared', () => {
    const suggestion = '第一批实施完了，帮我评审一遍代码'
    expect(
      resolveComposerOverlayState(makeInput({ promptSuggestion: suggestion, isRunning: true }))
    ).toEqual({ kind: 'placeholder', text: '给 Claude 发消息' })
    expect(
      resolveComposerOverlayState(
        makeInput({ promptSuggestion: suggestion, hasAttachments: true })
      )
    ).toEqual({ kind: 'placeholder', text: '给 Claude 发消息' })
    expect(
      resolveComposerOverlayState(
        makeInput({ promptSuggestion: suggestion, isRunning: false, hasAttachments: false })
      )
    ).toEqual({ kind: 'suggestion', text: suggestion })
  })
})
