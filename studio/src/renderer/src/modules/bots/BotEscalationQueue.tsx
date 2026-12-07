import { useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowUpRight,
  BookmarkCheck,
  Check,
  CheckCircle2,
  Clock,
  Inbox,
  Loader2,
  MessageSquareShare,
  Sparkles,
  XCircle
} from 'lucide-react'
import type { BotEscalationRecord, BotRecord } from '@aidevlib/agent-chat-engine'
import {
  BOT_ESCALATION_SEVERITY_META,
  BOT_ESCALATION_STATUS_META,
  formatBotRelativeTime,
  parseEscalationOptions,
  useBotStore
} from '@/store/bot-store'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTab } from '@/components/ui/tabs'
import { showToast } from '@/components/ui/toast'
import { StreamingMarkdown } from '@/components/markdown/StreamingMarkdown'
import { useKeyedZoneFeedback } from '@/lib/useZoneFeedback'
import { cn } from '@/lib/cn'

export interface BotEscalationQueueProps {
  bot: BotRecord
  escalations: readonly BotEscalationRecord[]
  otherBotPendingHint?: { botId: string; botName: string; count: number } | null
  onJumpToBot?: (botId: string) => void
  onOpenChatThread: (threadId: string) => void
  onSwitchToSimulator?: () => void
}

type EscalationFilterTab = 'pending' | 'history'

interface EscalationDraft {
  selectedOption: string | null
  note: string
  appendToMemory: boolean
}

const DEFAULT_DRAFT: EscalationDraft = {
  selectedOption: null,
  note: '',
  appendToMemory: false
}

export function BotEscalationQueue({
  bot,
  escalations,
  otherBotPendingHint,
  onJumpToBot,
  onOpenChatThread,
  onSwitchToSimulator
}: BotEscalationQueueProps): React.JSX.Element {
  const resolveEscalation = useBotStore((s) => s.resolveEscalation)
  const resolvingEscalationIds = useBotStore((s) => s.resolvingEscalationIds)
  const feedback = useKeyedZoneFeedback<string>()

  const [filterTab, setFilterTab] = useState<EscalationFilterTab>('pending')
  const [draftsById, setDraftsById] = useState<Record<string, EscalationDraft>>({})

  const pendingItems = useMemo(
    () => escalations.filter((item) => item.status === 'pending'),
    [escalations]
  )
  const historyItems = useMemo(
    () => escalations.filter((item) => item.status !== 'pending'),
    [escalations]
  )

  const visibleItems = filterTab === 'pending' ? pendingItems : historyItems

  const getDraft = (item: BotEscalationRecord): EscalationDraft => {
    const existing = draftsById[item.id]
    if (existing) return existing
    const options = parseEscalationOptions(item.optionsJson)
    const recommended = options.find((opt) => opt.recommended)?.label ?? null
    return {
      ...DEFAULT_DRAFT,
      selectedOption: recommended
    }
  }

  const patchDraft = (item: BotEscalationRecord, patch: Partial<EscalationDraft>): void => {
    setDraftsById((prev) => {
      const base = prev[item.id] ?? getDraft(item)
      return {
        ...prev,
        [item.id]: { ...base, ...patch }
      }
    })
  }

  const handleResolve = async (
    item: BotEscalationRecord,
    action: 'approved' | 'rejected' | 'taken_over' | 'dismissed'
  ): Promise<void> => {
    if (resolvingEscalationIds[item.id]) return
    const draft = getDraft(item)
    const trimmedNote = draft.note.trim()

    let decisionText = draft.selectedOption ?? undefined
    if (action === 'approved' && !decisionText) {
      decisionText = trimmedNote ? '按说明批准执行' : '批准执行'
    } else if (action === 'rejected' && !decisionText) {
      decisionText = trimmedNote ? '按说明驳回' : '驳回该请求'
    } else if (action === 'taken_over') {
      decisionText = '转主对话由真人接管'
    } else if (action === 'dismissed') {
      decisionText = '暂不处理 / 忽略'
    }

    try {
      const result = await resolveEscalation({
        escalationId: item.id,
        action,
        decision: decisionText,
        note: trimmedNote || undefined,
        appendToMemory: draft.appendToMemory
      })

      setDraftsById((prev) => {
        const next = { ...prev }
        delete next[item.id]
        return next
      })

      if (action === 'taken_over') {
        if (result.takeoverThread?.id) {
          showToast(`已创建接管对话「${result.takeoverThread.title}」`, 'success')
          onOpenChatThread(result.takeoverThread.id)
        } else {
          showToast('已标记为真人接管处理', 'info')
        }
        return
      }

      if (action === 'approved') {
        showToast(
          draft.appendToMemory ? '已批准回复并写入 BOT 长期记忆' : '已批准并下发 BOT 回复',
          'success'
        )
      } else if (action === 'rejected') {
        showToast('已驳回并通知 BOT', 'info')
      } else {
        showToast('已忽略该拍板项', 'info')
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : '操作失败，请稍后重试'
      feedback.triggerError(item.id, message)
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Sub-header filter bar: flat hairline, ZERO nested cards */}
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-whisper)] px-5 py-2">
        <div className="-m-1 flex items-center gap-2 overflow-x-auto p-1">
          <Tabs
            value={filterTab}
            onValueChange={(value) => {
              if (value === 'pending' || value === 'history') {
                setFilterTab(value)
              }
            }}
          >
            <TabsList size="sm" variant="pill">
              <TabsTab value="pending">
                <span>待处理</span>
                <span
                  className={cn(
                    'rounded-full px-1.5 py-0.5 text-[10.5px] font-medium tabular-nums',
                    pendingItems.length > 0
                      ? 'bg-amber-500/15 text-amber-700 dark:text-amber-400'
                      : 'text-[var(--text-tertiary)]'
                  )}
                >
                  {pendingItems.length}
                </span>
              </TabsTab>
              <TabsTab value="history">
                <span>已处理历史</span>
                <span className="text-[11px] tabular-nums opacity-70">{historyItems.length}</span>
              </TabsTab>
            </TabsList>
          </Tabs>
        </div>

        <span className="shrink-0 text-[11.5px] text-[var(--text-tertiary)]">
          仅展示需真人决策的边界事项，日常查询由 {bot.name} 自动闭环
        </span>
      </div>

      {/* Scrollable Escalation List */}
      <div className="thin-scroll min-h-0 flex-1 overflow-y-auto">
        {visibleItems.length === 0 ? (
          <div className="flex h-full min-h-[260px] flex-col items-center justify-center gap-3 px-6 py-10 text-center">
            <div className="flex size-10 items-center justify-center rounded-xl bg-[var(--surface-pill)] text-[var(--text-secondary)]">
              {filterTab === 'pending' ? (
                <CheckCircle2 className="size-5 text-emerald-500" />
              ) : (
                <Inbox className="size-5" />
              )}
            </div>
            <div className="space-y-1">
              <p className="text-sm font-medium text-[var(--text-primary)]">
                {filterTab === 'pending' ? '当前没有待你拍板的事项' : '暂无已处理的拍板历史'}
              </p>
              <p className="max-w-[380px] text-xs leading-relaxed text-[var(--text-secondary)]">
                {filterTab === 'pending'
                  ? `当 ${bot.name} 遇到生产发布、阻塞风险或敏感操作审批时，会自动整理上下文与推荐选项在此等待你一键拍板。`
                  : '你在队列中批准、驳回或转主对话接管的决策记录会沉淀在这里，便于追溯。'}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              {filterTab === 'pending' && onSwitchToSimulator && (
                <Button variant="soft" size="sm" onClick={onSwitchToSimulator}>
                  前往本地仿真触发一次审批演练
                </Button>
              )}
              {filterTab === 'pending' && otherBotPendingHint && onJumpToBot && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => onJumpToBot(otherBotPendingHint.botId)}
                >
                  <AlertTriangle className="size-3.5 text-amber-500" />
                  <span>
                    {otherBotPendingHint.botName} 有 {otherBotPendingHint.count} 条待拍板
                  </span>
                </Button>
              )}
            </div>
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-whisper)]">
            {visibleItems.map((item) => {
              const options = parseEscalationOptions(item.optionsJson)
              const severityMeta = BOT_ESCALATION_SEVERITY_META[item.severity]
              const statusMeta = BOT_ESCALATION_STATUS_META[item.status]
              const draft = getDraft(item)
              const isPending = item.status === 'pending'
              const isResolving = Boolean(resolvingEscalationIds[item.id])
              const rowFeedback = feedback.get(item.id)

              return (
                <article
                  key={item.id}
                  className={cn(
                    'space-y-2.5 px-5 py-3 transition-colors',
                    rowFeedback.className
                  )}
                >
                  {/* Row 1: Severity / status + timestamp + title */}
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={cn(
                          'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium',
                          isPending ? severityMeta.className : statusMeta.className
                        )}
                      >
                        {item.severity === 'urgent' && isPending && (
                          <AlertTriangle className="size-3" />
                        )}
                        {isPending ? severityMeta.label : statusMeta.label}
                      </span>

                      <span className="inline-flex items-center gap-1 text-[11.5px] text-[var(--text-tertiary)]">
                        <Clock className="size-3" />
                        <span>
                          {isPending
                            ? formatBotRelativeTime(item.createdAt)
                            : `处理于 ${formatBotRelativeTime(item.resolvedAt ?? item.updatedAt)}`}
                        </span>
                      </span>

                      {item.workItemId && (
                        <span className="inline-flex items-center rounded-md bg-[var(--surface-pill)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
                          关联工单 #{item.workItemId.slice(0, 6)}
                        </span>
                      )}
                    </div>

                    <h4 className="text-[14px] font-semibold leading-snug text-[var(--text-primary)]">
                      {item.title}
                    </h4>
                  </div>

                  {/* Row 2: Markdown Context (flat borderless subtle tint, ZERO nested card) */}
                  {item.contextMd.trim() && (
                    <div className="bg-[var(--surface-sidebar)]/55 px-3 py-2 text-[12.5px] leading-snug text-[var(--text-secondary)] [&_.wb-prose]:text-[12.5px] [&_.wb-prose_li]:my-0.5 [&_.wb-prose_p]:my-1 [&_.wb-prose_ul]:my-1">
                      <StreamingMarkdown content={item.contextMd} className="text-[12.5px]" />
                    </div>
                  )}

                  {/* Row 3: Bold Decision Question */}
                  <div className="space-y-1.5">
                    <p className="text-[13px] font-medium leading-snug text-[var(--text-primary)]">
                      {item.question}
                    </p>

                    {/* 1-click Quick-Reply Option Pills */}
                    {isPending && options.length > 0 && (
                      <div className="space-y-1 pt-0.5">
                        <div className="text-[11px] font-medium text-[var(--text-tertiary)]">
                          快捷决策选项（点选后一键批准回复）
                        </div>
                        <div className="flex flex-col gap-1">
                          {options.map((opt) => {
                            const selected = draft.selectedOption === opt.label
                            return (
                              <button
                                key={opt.label}
                                type="button"
                                disabled={isResolving}
                                onClick={() =>
                                  patchDraft(item, {
                                    selectedOption: selected ? null : opt.label
                                  })
                                }
                                className={cn(
                                  'group flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left transition-[background-color,color] duration-140',
                                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                                  selected
                                    ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                                    : 'bg-[var(--surface-pill)]/75 text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
                                )}
                              >
                                <div className="min-w-0 flex-1 space-y-0.5">
                                  <div className="flex flex-wrap items-center gap-1.5 text-[12.5px]">
                                    <span>{opt.label}</span>
                                    {opt.recommended && (
                                      <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                                        <Sparkles className="size-2.5" />
                                        推荐
                                      </span>
                                    )}
                                  </div>
                                  {opt.detail && (
                                    <p className="text-[11px] font-normal leading-snug text-[var(--text-tertiary)]">
                                      {opt.detail}
                                    </p>
                                  )}
                                </div>
                                <span
                                  className={cn(
                                    'flex size-4 shrink-0 items-center justify-center rounded-full transition-opacity',
                                    selected
                                      ? 'bg-[var(--primary-bg)] text-[var(--primary-fg)] opacity-100'
                                      : 'bg-[var(--surface-hover)] text-transparent opacity-60 group-hover:opacity-100'
                                  )}
                                >
                                  <Check className="size-2.5" />
                                </span>
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Row 4: Pending Controls OR Resolved Decision Summary */}
                  {isPending ? (
                    <div className="space-y-2 pt-0.5">
                      {/* Optional human note input (with p-1 -m-1 clearance & CJK IME guard) */}
                      <div className="-m-1 p-1">
                        <input
                          type="text"
                          value={draft.note}
                          disabled={isResolving}
                          onChange={(e) => {
                            patchDraft(item, { note: e.target.value })
                            if (rowFeedback.tone === 'error') feedback.clear(item.id)
                          }}
                          onKeyDown={(e) => {
                            if (e.nativeEvent.isComposing || e.keyCode === 229) return
                            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                              e.preventDefault()
                              void handleResolve(item, 'approved')
                            }
                          }}
                          placeholder="补充给 BOT 的决策备注（可选，⌘/Ctrl + Enter 批准并回复）…"
                          className="h-8 w-full rounded-lg bg-[var(--surface-pill)] px-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)] disabled:opacity-50"
                        />
                      </div>

                      {/* Action Buttons Row */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Button
                            variant="primary"
                            size="sm"
                            disabled={isResolving}
                            onClick={() => void handleResolve(item, 'approved')}
                          >
                            {isResolving ? (
                              <Loader2 className="size-3.5 animate-spin" />
                            ) : (
                              <Check className="size-3.5" />
                            )}
                            <span>批准并回复</span>
                          </Button>

                          <Button
                            variant="destructive"
                            size="sm"
                            disabled={isResolving}
                            onClick={() => void handleResolve(item, 'rejected')}
                          >
                            <XCircle className="size-3.5" />
                            <span>驳回</span>
                          </Button>

                          <Button
                            variant="soft"
                            size="sm"
                            disabled={isResolving}
                            onClick={() => void handleResolve(item, 'taken_over')}
                          >
                            <MessageSquareShare className="size-3.5" />
                            <span>转主对话接管</span>
                            <ArrowUpRight className="size-3 opacity-70" />
                          </Button>

                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={isResolving}
                            onClick={() => void handleResolve(item, 'dismissed')}
                          >
                            忽略
                          </Button>
                        </div>

                        {/* Append to BOT memory toggle button (no native checkbox!) */}
                        <button
                          type="button"
                          disabled={isResolving}
                          onClick={() =>
                            patchDraft(item, { appendToMemory: !draft.appendToMemory })
                          }
                          className={cn(
                            'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2 text-[11.5px] transition-[background-color,color] duration-140 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                            draft.appendToMemory
                              ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                              : 'text-[var(--text-tertiary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-secondary)]'
                          )}
                        >
                          <BookmarkCheck
                            className={cn(
                              'size-3.5',
                              draft.appendToMemory ? 'text-emerald-500' : 'opacity-60'
                            )}
                          />
                          <span>沉淀为 BOT 记忆</span>
                        </button>
                      </div>

                      {rowFeedback.message && (
                        <p className={cn('text-xs', rowFeedback.textClassName)}>
                          {rowFeedback.message}
                        </p>
                      )}
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 bg-[var(--surface-sidebar)]/40 px-3 py-2 text-xs text-[var(--text-secondary)]">
                      {item.humanDecision && (
                        <span>
                          <strong className="font-medium text-[var(--text-primary)]">结论：</strong>
                          {item.humanDecision}
                        </span>
                      )}
                      {item.humanNote && (
                        <span>
                          <strong className="font-medium text-[var(--text-primary)]">备注：</strong>
                          {item.humanNote}
                        </span>
                      )}
                    </div>
                  )}
                </article>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
