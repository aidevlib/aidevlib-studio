import type {
  AgentChatEngine,
  EngineStreamEvent,
  ThreadRecord,
  ThreadTranscript
} from '@aidevlib/agent-chat-engine'

export interface ThreadAttentionNotification {
  threadId: string
  kind: 'approval' | 'question' | 'completed' | 'failed'
  title: string
  body: string
  urgent: boolean
}

export interface ThreadAttentionEnginePort {
  onEvent(listener: (event: EngineStreamEvent) => void): () => void
  getThread(threadId: string): ThreadRecord | null
  getThreadTranscript(threadId: string): ThreadTranscript | null
}

export interface ThreadAttentionServiceOptions {
  engine: ThreadAttentionEnginePort
  isWindowFocused: () => boolean
  isTeamManagedThread?: (threadId: string) => boolean
  onNotify: (notification: ThreadAttentionNotification) => void
  onBadgeChange?: (count: number) => void
  onUrgentAttention?: () => void
  onStopAttention?: () => void
}

function normalizeSnippet(raw: string, maxLen = 90): string {
  const collapsed = raw
    .replace(/```[\s\S]*?```/g, ' [代码] ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/(^|\s)[#>*~]+(?=\s|$)/g, '$1')
    .replace(/\*\*|__|~~/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!collapsed) return ''
  return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen - 1)}…` : collapsed
}

export function extractAssistantReplySnippet(
  transcript: ThreadTranscript | null,
  turnId: string
): string {
  if (!transcript) return ''
  const turn =
    transcript.turns.find((t) => t.id === turnId) ??
    [...transcript.turns].reverse().find((t) => t.role === 'assistant')
  if (!turn) return ''
  const joined = turn.items
    .filter((item) => item.kind === 'text' && item.text.trim().length > 0)
    .map((item) => item.text.trim())
    .join(' ')
  return normalizeSnippet(joined, 90)
}

export class ThreadAttentionService {
  private readonly engine: ThreadAttentionEnginePort
  private readonly isWindowFocused: () => boolean
  private readonly isTeamManagedThread: (threadId: string) => boolean
  private readonly onNotify: (notification: ThreadAttentionNotification) => void
  private readonly onBadgeChange?: (count: number) => void
  private readonly onUrgentAttention?: () => void
  private readonly onStopAttention?: () => void

  private readonly pendingApprovalsByThread = new Map<string, Set<string>>()
  private readonly pendingQuestionsByThread = new Map<string, Set<string>>()
  private readonly externalBlockingByThread = new Map<string, Set<string>>()
  private readonly unreadThreads = new Map<string, 'completed' | 'failed'>()
  private activeThreadId: string | null = null
  private lastBadgeCount = 0
  private unsubscribeEngine: (() => void) | null = null

  constructor(options: ThreadAttentionServiceOptions) {
    this.engine = options.engine
    this.isWindowFocused = options.isWindowFocused
    this.isTeamManagedThread = options.isTeamManagedThread ?? (() => false)
    this.onNotify = options.onNotify
    this.onBadgeChange = options.onBadgeChange
    this.onUrgentAttention = options.onUrgentAttention
    this.onStopAttention = options.onStopAttention

    this.unsubscribeEngine = this.engine.onEvent((event) => {
      this.handleEngineEvent(event)
    })
  }

  getActiveThreadId(): string | null {
    return this.activeThreadId
  }

  setExternalAttention(
    threadId: string,
    key: string,
    kind: 'blocking' | 'done' | 'failed' | null
  ): void {
    if (!threadId) return
    if (kind === 'blocking') {
      let set = this.externalBlockingByThread.get(threadId)
      if (!set) {
        set = new Set<string>()
        this.externalBlockingByThread.set(threadId, set)
      }
      set.add(key)
      this.syncBadge()
      return
    }
    if (kind === null) {
      const set = this.externalBlockingByThread.get(threadId)
      if (set && set.delete(key)) {
        if (set.size === 0) {
          this.externalBlockingByThread.delete(threadId)
        }
        this.syncBadge()
      }
      return
    }
    // done / failed: clear automatically once user views the thread while focused
    if (threadId !== this.activeThreadId || !this.isWindowFocused()) {
      this.unreadThreads.set(threadId, kind === 'failed' ? 'failed' : 'completed')
      this.syncBadge()
    }
  }

  setActiveThread(threadId: string | null): void {
    this.activeThreadId = threadId
    if (threadId && this.isWindowFocused()) {
      if (this.unreadThreads.delete(threadId)) {
        this.syncBadge()
      }
    }
  }

  onWindowFocused(): void {
    this.onStopAttention?.()
    if (this.activeThreadId && this.unreadThreads.delete(this.activeThreadId)) {
      this.syncBadge()
    }
  }

  clearThread(threadId: string): void {
    const changed =
      this.pendingApprovalsByThread.delete(threadId) ||
      this.pendingQuestionsByThread.delete(threadId) ||
      this.externalBlockingByThread.delete(threadId) ||
      this.unreadThreads.delete(threadId)
    if (this.activeThreadId === threadId) {
      this.activeThreadId = null
    }
    if (changed) {
      this.syncBadge()
    }
  }

  getBadgeCount(): number {
    const attentionThreads = new Set<string>()
    for (const [threadId, set] of this.pendingApprovalsByThread) {
      if (set.size > 0) attentionThreads.add(threadId)
    }
    for (const [threadId, set] of this.pendingQuestionsByThread) {
      if (set.size > 0) attentionThreads.add(threadId)
    }
    for (const [threadId, set] of this.externalBlockingByThread) {
      if (set.size > 0) attentionThreads.add(threadId)
    }
    for (const threadId of this.unreadThreads.keys()) {
      attentionThreads.add(threadId)
    }
    return attentionThreads.size
  }

  dispose(): void {
    this.unsubscribeEngine?.()
    this.unsubscribeEngine = null
    this.pendingApprovalsByThread.clear()
    this.pendingQuestionsByThread.clear()
    this.externalBlockingByThread.clear()
    this.unreadThreads.clear()
    if (this.lastBadgeCount !== 0) {
      this.lastBadgeCount = 0
      this.onBadgeChange?.(0)
    }
  }

  private resolveThreadTitle(threadId: string): string {
    const title = this.engine.getThread(threadId)?.title?.trim()
    return title && title.length > 0 ? title : '当前对话'
  }

  private syncBadge(): void {
    const nextCount = this.getBadgeCount()
    if (nextCount !== this.lastBadgeCount) {
      this.lastBadgeCount = nextCount
      this.onBadgeChange?.(nextCount)
    }
  }

  private handleEngineEvent(event: EngineStreamEvent): void {
    if (!('threadId' in event)) return
    const threadId = event.threadId

    switch (event.type) {
      case 'turn.started': {
        if (this.unreadThreads.delete(threadId)) {
          this.syncBadge()
        }
        return
      }

      case 'approval.requested': {
        if (this.isTeamManagedThread(threadId)) return
        let set = this.pendingApprovalsByThread.get(threadId)
        if (!set) {
          set = new Set<string>()
          this.pendingApprovalsByThread.set(threadId, set)
        }
        set.add(event.approval.requestId)
        this.syncBadge()

        if (!this.isWindowFocused()) {
          const title = this.resolveThreadTitle(threadId)
          const detail = normalizeSnippet(
            event.approval.command
              ? `${event.approval.title}：${event.approval.command}`
              : event.approval.title || 'Agent 请求执行需要授权的操作',
            100
          )
          this.onUrgentAttention?.()
          this.onNotify({
            threadId,
            kind: 'approval',
            title: `「${title}」需要你的审批`,
            body: detail || 'Agent 正在等待你的授权确认',
            urgent: true
          })
        }
        return
      }

      case 'approval.resolved': {
        const set = this.pendingApprovalsByThread.get(threadId)
        if (set) {
          set.delete(event.requestId)
          if (set.size === 0) {
            this.pendingApprovalsByThread.delete(threadId)
          }
          this.syncBadge()
        }
        return
      }

      case 'question.requested': {
        if (this.isTeamManagedThread(threadId)) return
        let set = this.pendingQuestionsByThread.get(threadId)
        if (!set) {
          set = new Set<string>()
          this.pendingQuestionsByThread.set(threadId, set)
        }
        set.add(event.question.requestId)
        this.syncBadge()

        if (!this.isWindowFocused()) {
          const title = this.resolveThreadTitle(threadId)
          const firstPrompt = event.question.questions[0]?.prompt || event.question.title || ''
          const detail = normalizeSnippet(firstPrompt, 100)
          this.onUrgentAttention?.()
          this.onNotify({
            threadId,
            kind: 'question',
            title: `「${title}」等待你的回答`,
            body: detail || 'Agent 需要你补充信息后才能继续',
            urgent: true
          })
        }
        return
      }

      case 'question.resolved': {
        const set = this.pendingQuestionsByThread.get(threadId)
        if (set) {
          set.delete(event.requestId)
          if (set.size === 0) {
            this.pendingQuestionsByThread.delete(threadId)
          }
          this.syncBadge()
        }
        return
      }

      case 'turn.completed': {
        this.pendingApprovalsByThread.delete(threadId)
        this.pendingQuestionsByThread.delete(threadId)

        if (event.status === 'stopped' || this.isTeamManagedThread(threadId)) {
          this.syncBadge()
          return
        }

        const focused = this.isWindowFocused()
        if (!focused) {
          this.unreadThreads.set(threadId, 'completed')
          this.syncBadge()
          const title = this.resolveThreadTitle(threadId)
          const snippet = extractAssistantReplySnippet(
            this.engine.getThreadTranscript(threadId),
            event.turnId
          )
          this.onNotify({
            threadId,
            kind: 'completed',
            title: `「${title}」已处理完成`,
            body: snippet || '回复已就绪，点击查看',
            urgent: false
          })
        } else if (this.activeThreadId !== threadId) {
          this.unreadThreads.set(threadId, 'completed')
          this.syncBadge()
        } else {
          this.syncBadge()
        }
        return
      }

      case 'turn.failed': {
        this.pendingApprovalsByThread.delete(threadId)
        this.pendingQuestionsByThread.delete(threadId)

        if (this.isTeamManagedThread(threadId)) {
          this.syncBadge()
          return
        }

        const focused = this.isWindowFocused()
        if (!focused) {
          this.unreadThreads.set(threadId, 'failed')
          this.syncBadge()
          const title = this.resolveThreadTitle(threadId)
          const detail = normalizeSnippet(event.message, 100)
          this.onNotify({
            threadId,
            kind: 'failed',
            title: `「${title}」执行失败`,
            body: detail || '发生错误，点击查看详情',
            urgent: false
          })
        } else if (this.activeThreadId !== threadId) {
          this.unreadThreads.set(threadId, 'failed')
          this.syncBadge()
        } else {
          this.syncBadge()
        }
      }
    }
  }
}

export function createThreadAttentionService(
  options: Omit<ThreadAttentionServiceOptions, 'engine'> & { engine: AgentChatEngine }
): ThreadAttentionService {
  return new ThreadAttentionService(options)
}
