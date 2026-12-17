import type { TurnItemRecord } from '@aidevlib/agent-chat-engine'
import type { TurnShell } from '@/store/workbench-store'

export interface RulerMark {
  /** User turn id — matches the `data-turn-anchor` attribute on the rendered row. */
  turnId: string
  /** 1-based position among user turns. */
  index: number
  title: string
  /** Id of the assistant turn answering this prompt, if any. */
  replyTurnId: string | null
  replyStreaming: boolean
}

const TITLE_MAX = 28
const SUMMARY_MAX = 90

function truncate(text: string, max: number): string {
  const chars = Array.from(text)
  return chars.length > max ? `${chars.slice(0, max).join('').trimEnd()}…` : text
}

export function deriveMarkTitle(turn: Pick<TurnShell, 'userText' | 'attachments'>): string {
  const firstLine = (turn.userText ?? '')
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0)
  if (firstLine) return truncate(firstLine, TITLE_MAX)
  const attachment = turn.attachments[0]
  if (attachment) {
    const label = attachment.kind === 'image' ? '[图片]' : '[文件]'
    const more = turn.attachments.length > 1 ? ` 等 ${turn.attachments.length} 个` : ''
    return truncate(`${label} ${attachment.name}${more}`, TITLE_MAX)
  }
  return '（空消息）'
}

/** One mark per user turn, each paired with the first assistant turn that follows it. */
export function buildRulerMarks(turns: readonly TurnShell[]): RulerMark[] {
  const marks: RulerMark[] = []
  let pending: RulerMark | null = null
  for (const turn of turns) {
    if (turn.role === 'user') {
      pending = {
        turnId: turn.id,
        index: marks.length + 1,
        title: deriveMarkTitle(turn),
        replyTurnId: null,
        replyStreaming: false
      }
      marks.push(pending)
    } else if (turn.role === 'assistant' && pending && pending.replyTurnId === null) {
      pending.replyTurnId = turn.id
      pending.replyStreaming = turn.status === 'streaming'
    }
  }
  return marks
}

/** Flatten markdown into a single plain-text line suitable for a preview card. */
export function markdownToPlainSummary(markdown: string, max = SUMMARY_MAX): string {
  const plain = markdown
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/(\*\*|__|\*|_|~~)(\S(?:.*?\S)?)\1/g, '$2')
    .replace(/^\s*([-*_]\s*){3,}$/gm, ' ')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return truncate(plain, max)
}

export const MAX_TICK_GAP_PX = 10
export const MIN_TICK_GAP_PX = 6

/**
 * Returns an even integer pixel height per tick so 2px bars always land on
 * exact CSS pixel boundaries (preventing subpixel thinning in fullscreen).
 */
export function computeRulerTickGap(railHeight: number, markCount: number): number {
  if (markCount <= 0 || railHeight <= 0) return MAX_TICK_GAP_PX
  const rawFit = Math.floor(railHeight / markCount)
  const evenFit = rawFit - (rawFit % 2)
  return Math.max(MIN_TICK_GAP_PX, Math.min(MAX_TICK_GAP_PX, evenFit))
}

export function summarizeReply(
  itemIds: readonly string[],
  getItem: (id: string) => TurnItemRecord | undefined
): string {
  const text = itemIds
    .map(getItem)
    .filter((item): item is TurnItemRecord => item?.kind === 'text' && item.text.length > 0)
    .map((item) => item.text)
    .join('\n\n')
  return markdownToPlainSummary(text)
}
