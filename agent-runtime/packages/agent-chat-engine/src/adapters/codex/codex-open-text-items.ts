/**
 * Tracks uncompleted live Codex text/plan/reasoning items within a turn so retry-abandoned
 * or superseded drafts are discarded only once the next attempt produces output.
 *
 * Ported from upstream orca:
 * - `src/main/codex/structured/journal/codex-open-text-items.ts` (`CodexOpenTextItems`)
 * - `src/main/codex/structured/journal/codex-provider-retry-row.ts` (`isCodexProviderRetryFrame`)
 */
export type CodexOpenTextItemType = 'agentMessage' | 'plan' | 'reasoning'

const OPEN_TEXT_TYPES: ReadonlySet<string> = new Set<CodexOpenTextItemType>([
  'agentMessage',
  'plan',
  'reasoning'
])

const SUPERSEDING_TEXT_TYPES: ReadonlySet<string> = new Set<CodexOpenTextItemType>([
  'agentMessage',
  'plan'
])

interface OpenCodexItem {
  itemId: string
  type: CodexOpenTextItemType
  abandoned: boolean
}

export class CodexOpenTextItems {
  private readonly open = new Map<string, OpenCodexItem>()

  static isTrackedType(type: string): type is CodexOpenTextItemType {
    return OPEN_TEXT_TYPES.has(type)
  }

  note(itemId: string, type: CodexOpenTextItemType): void {
    if (!itemId) return
    const existing = this.open.get(itemId)
    if (existing) {
      existing.type = type
      existing.abandoned = false
      return
    }
    this.open.set(itemId, { itemId, type, abandoned: false })
  }

  /** Completed items never participate in retry discard (Contract §12.3 rule 4). */
  complete(itemId: string): void {
    this.open.delete(itemId)
  }

  /** Marks all currently open items as abandoned on `error{willRetry:true}` (not discarded yet). */
  markAbandoned(): void {
    for (const entry of this.open.values()) {
      entry.abandoned = true
    }
  }

  /**
   * Called when new output arrives (delta or `item/started`).
   * Returns any abandoned open items (plus superseded same-type open drafts) to discard,
   * removing them from the open set.
   */
  consumeDiscardsForOutput(
    incomingItemId: string | null,
    incomingType?: string
  ): Array<{ itemId: string; type: CodexOpenTextItemType }> {
    const discards: Array<{ itemId: string; type: CodexOpenTextItemType }> = []
    const supersedes = Boolean(incomingType && SUPERSEDING_TEXT_TYPES.has(incomingType))
    for (const [id, entry] of this.open) {
      if (incomingItemId && id === incomingItemId) continue
      if (entry.abandoned || (supersedes && entry.type === incomingType)) {
        discards.push({ itemId: entry.itemId, type: entry.type })
      }
    }
    for (const item of discards) {
      this.open.delete(item.itemId)
    }
    return discards
  }

  hasOpen(itemId: string): boolean {
    return this.open.has(itemId)
  }

  clear(): void {
    this.open.clear()
  }
}
