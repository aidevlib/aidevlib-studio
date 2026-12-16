import type { TurnItemRecord, TurnRecord } from './types.js'

const DEFAULT_HANDOFF_MAX_CHARS = 12_000

export interface BuildCrossAgentHandoffPromptInput {
  priorTurns: ReadonlyArray<TurnRecord & { items: TurnItemRecord[] }>
  currentUserText: string
  maxChars?: number
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

function formatToolSummaryLine(item: TurnItemRecord): string {
  const meta = asRecord(item.meta)
  const title =
    (typeof meta?.title === 'string' && meta.title.trim()) ||
    (typeof meta?.toolName === 'string' && meta.toolName.trim()) ||
    item.text.trim() ||
    'Tool'
  return `- [Tool: ${title} (${item.status})]`
}

function formatTurnBlock(turn: TurnRecord & { items: TurnItemRecord[] }): string | null {
  if (turn.role === 'user') {
    const text = turn.userText?.trim()
    if (!text) return null
    return `User: ${text}`
  }

  const textParts: string[] = []
  const toolLines: string[] = []
  for (const item of turn.items) {
    if (item.kind === 'text') {
      const trimmed = item.text.trim()
      if (trimmed) textParts.push(trimmed)
    } else if (item.kind === 'tool_call') {
      toolLines.push(formatToolSummaryLine(item))
    }
  }

  const sections: string[] = []
  if (toolLines.length > 0) {
    sections.push(toolLines.join('\n'))
  }
  if (textParts.length > 0) {
    sections.push(textParts.join('\n'))
  }
  if (sections.length === 0) return null

  const speaker = turn.provider ? `Assistant (${turn.provider})` : 'Assistant'
  return `${speaker}:\n${sections.join('\n')}`
}

/**
 * Formats prior thread turns into a bounded `<conversation_handoff>` prompt prefix
 * so switching providers mid-thread preserves context without mutating stored user text.
 */
export function buildCrossAgentHandoffPrompt(input: BuildCrossAgentHandoffPromptInput): string {
  const maxChars = Math.max(256, input.maxChars ?? DEFAULT_HANDOFF_MAX_CHARS)
  const formattedBlocks = input.priorTurns
    .map(formatTurnBlock)
    .filter((block): block is string => block !== null)

  if (formattedBlocks.length === 0) {
    return input.currentUserText
  }

  const selected: string[] = []
  let totalChars = 0
  let omittedEarlier = false

  for (let i = formattedBlocks.length - 1; i >= 0; i--) {
    const block = formattedBlocks[i]!
    const sepLen = selected.length > 0 ? 2 : 0
    if (totalChars + sepLen + block.length <= maxChars) {
      selected.unshift(block)
      totalChars += sepLen + block.length
    } else {
      if (selected.length === 0) {
        const suffix = block.slice(-Math.max(120, maxChars - 32))
        selected.unshift(`[...earlier content omitted...]\n${suffix}`)
      }
      omittedEarlier = true
      break
    }
  }

  if (omittedEarlier && !selected[0]?.startsWith('[...earlier')) {
    selected.unshift('[...earlier turns omitted...]')
  }

  const historyBody = selected.join('\n\n')
  return [
    '<conversation_handoff>',
    'The user switched agents mid-conversation. Here is the prior conversation history for continuity (continue seamlessly without asking the user to repeat it):',
    '',
    historyBody,
    '</conversation_handoff>',
    '',
    input.currentUserText
  ].join('\n')
}
