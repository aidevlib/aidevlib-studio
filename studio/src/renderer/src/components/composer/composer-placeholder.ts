export type ComposerOverlayState =
  | { kind: 'none' }
  | { kind: 'suggestion'; text: string }
  | { kind: 'placeholder'; text: string }

export interface ComposerOverlayInput {
  activeThreadId: string | null
  isRunning: boolean
  editorIsEmpty: boolean
  hasText: boolean
  isComposing: boolean
  hasAttachments: boolean
  promptSuggestion: string | null
  placeholderText: string
}

export function resolveComposerOverlayState(input: ComposerOverlayInput): ComposerOverlayState {
  const visuallyEmpty = input.editorIsEmpty && !input.hasText && !input.isComposing
  if (!visuallyEmpty) {
    return { kind: 'none' }
  }
  const trimmedSuggestion = input.promptSuggestion?.trim() || ''
  if (
    input.activeThreadId &&
    !input.isRunning &&
    !input.hasAttachments &&
    trimmedSuggestion.length > 0
  ) {
    return { kind: 'suggestion', text: trimmedSuggestion }
  }
  return { kind: 'placeholder', text: input.placeholderText }
}
