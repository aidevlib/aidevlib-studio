import { memo, useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  HelpCircle,
  MessageSquare,
  X
} from 'lucide-react'
import type {
  QuestionRequestMeta,
  ResolveQuestionInput,
  TurnItemRecord
} from '@aidevlib/agent-chat-engine'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/cn'
import {
  buildQuestionAnswers,
  canSubmitQuestionForm,
  createInitialQuestionDrafts,
  formatQuestionReceiptLines,
  isQuestionStepAnswered,
  parseOptionDisplay,
  type QuestionDraftStep
} from './question-card-logic'

export const QuestionInlineCard = memo(function QuestionInlineCard({
  threadId,
  item,
  isThreadRunning = true,
  onResolve
}: {
  threadId: string
  item: TurnItemRecord
  isThreadRunning?: boolean
  onResolve: (input: ResolveQuestionInput) => void
}): React.JSX.Element {
  const meta = (item.meta ?? {}) as Partial<QuestionRequestMeta>
  const questions = useMemo(
    () => (Array.isArray(meta.questions) ? meta.questions : []),
    [meta.questions]
  )

  const isWaiting = item.status === 'waiting_question'
  const isCancelled = item.status === 'cancelled' || meta.cancelled === true
  const isExpired = isWaiting && !isThreadRunning

  const [stepIndex, setStepIndex] = useState(0)
  const [drafts, setDrafts] = useState<QuestionDraftStep[]>(() =>
    createInitialQuestionDrafts(questions)
  )
  const [receiptOpen, setReceiptOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const autoAdvanceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (autoAdvanceTimerRef.current !== null) {
        clearTimeout(autoAdvanceTimerRef.current)
      }
    }
  }, [])

  const clearAutoAdvance = (): void => {
    if (autoAdvanceTimerRef.current !== null) {
      clearTimeout(autoAdvanceTimerRef.current)
      autoAdvanceTimerRef.current = null
    }
  }

  // Resolved or expired compact states
  if (!isWaiting || isExpired) {
    const receiptLines = formatQuestionReceiptLines(meta)
    const summaryInline = isExpired
      ? '会话已中断，该提问已失效'
      : isCancelled
        ? '已取消提问'
        : receiptLines.map((l) => l.answerText).filter(Boolean).join(' · ') || '已提交回答'

    return (
      <div className="my-1.5">
        <button
          type="button"
          onClick={() => receiptLines.length > 0 && !isExpired && setReceiptOpen((v) => !v)}
          className={cn(
            'inline-flex max-w-full items-center gap-1.5 rounded-lg py-1 pr-2 text-left text-[13px] text-[var(--text-secondary)] transition-colors duration-150',
            receiptLines.length > 0 && !isExpired
              ? 'cursor-pointer hover:text-[var(--text-primary)]'
              : 'cursor-default'
          )}
        >
          {isExpired || isCancelled ? (
            <X className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
          ) : (
            <Check className="size-3.5 shrink-0 text-emerald-500" />
          )}
          <span className="truncate">
            {meta.title || questions[0]?.header || item.text || 'AI 提问'} · {summaryInline}
          </span>
          {receiptLines.length > 0 && !isExpired && (
            <ChevronRight
              className={cn(
                'size-3.5 shrink-0 text-[var(--text-tertiary)] transition-transform duration-150',
                receiptOpen && 'rotate-90'
              )}
            />
          )}
        </button>

        {receiptOpen && receiptLines.length > 0 && (
          <div className="mt-1 flex flex-col gap-1 border-l border-[var(--border-whisper)] pl-3 text-xs text-[var(--text-secondary)]">
            {receiptLines.map((line, idx) => (
              <div key={`${idx}:${line.prompt}`} className="flex flex-wrap gap-1.5">
                <span className="text-[var(--text-tertiary)]">{line.prompt}:</span>
                <span className="font-medium text-[var(--text-primary)]">{line.answerText}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    )
  }

  const total = questions.length
  const safeIndex = total > 0 ? Math.min(stepIndex, total - 1) : 0
  const currentField = questions[safeIndex]
  const currentDraft = drafts[safeIndex] ?? { optionIds: [], otherText: '' }
  const canSubmit = canSubmitQuestionForm(questions, drafts)
  const isLastStep = safeIndex >= total - 1

  const handleToggleOption = (optionId: string): void => {
    if (!currentField || submitting) return
    clearAutoAdvance()
    setDrafts((prev) => {
      const next = [...prev]
      const cur = next[safeIndex] ?? { optionIds: [], otherText: '' }
      if (currentField.multiSelect) {
        const exists = cur.optionIds.includes(optionId)
        next[safeIndex] = {
          ...cur,
          optionIds: exists
            ? cur.optionIds.filter((id) => id !== optionId)
            : [...cur.optionIds, optionId]
        }
      } else {
        next[safeIndex] = {
          ...cur,
          optionIds: [optionId]
        }
      }
      return next
    })

    if (!currentField.multiSelect && safeIndex < total - 1) {
      autoAdvanceTimerRef.current = setTimeout(() => {
        autoAdvanceTimerRef.current = null
        setStepIndex((idx) => Math.min(total - 1, idx + 1))
      }, 160)
    }
  }

  const handleOtherChange = (value: string): void => {
    if (!currentField || submitting) return
    clearAutoAdvance()
    setDrafts((prev) => {
      const next = [...prev]
      const cur = next[safeIndex] ?? { optionIds: [], otherText: '' }
      next[safeIndex] = {
        optionIds:
          !currentField.multiSelect && value.trim().length > 0 ? [] : cur.optionIds,
        otherText: value
      }
      return next
    })
  }

  const handleSubmit = (): void => {
    if (!meta.requestId || !canSubmit || submitting) return
    clearAutoAdvance()
    setSubmitting(true)
    onResolve({
      threadId,
      requestId: meta.requestId,
      answers: buildQuestionAnswers(questions, drafts)
    })
  }

  const handleCancel = (): void => {
    if (!meta.requestId || submitting) return
    clearAutoAdvance()
    setSubmitting(true)
    onResolve({
      threadId,
      requestId: meta.requestId,
      cancelled: true
    })
  }

  const handleCardKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    const target = e.target as HTMLElement | null
    const isTyping =
      target?.tagName === 'INPUT' ||
      target?.tagName === 'TEXTAREA' ||
      target?.isContentEditable === true

    if (e.key === 'Escape') {
      e.preventDefault()
      handleCancel()
      return
    }

    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      if (canSubmit) {
        e.preventDefault()
        handleSubmit()
      }
      return
    }

    if (!isTyping && currentField && /^[1-9]$/.test(e.key)) {
      const optIdx = Number(e.key) - 1
      const opt = currentField.options[optIdx]
      if (opt) {
        e.preventDefault()
        handleToggleOption(opt.id)
      }
    }
  }

  if (!currentField) {
    return <></>
  }

  const showOtherInput =
    currentField.allowOther === true || currentField.options.length === 0
  const usingOtherInSingleSelect =
    !currentField.multiSelect &&
    currentDraft.optionIds.length === 0 &&
    currentDraft.otherText.trim().length > 0

  return (
    <div
      tabIndex={-1}
      onKeyDown={handleCardKeyDown}
      className="my-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-sidebar)] px-4 py-3.5 focus:outline-none"
    >
      {/* Header + Multi-step indicator */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <HelpCircle className="mt-0.5 size-4 shrink-0 text-[var(--text-secondary)]" />
          <div className="min-w-0 flex-1">
            {meta.title && total > 1 && (
              <div className="mb-1 text-xs font-medium text-[var(--text-tertiary)]">
                {meta.title}
              </div>
            )}
            <div className="text-sm font-medium leading-snug whitespace-pre-wrap text-[var(--text-primary)]">
              {currentField.prompt}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-[11.5px] text-[var(--text-tertiary)]">
              <span>{currentField.multiSelect ? '可多选' : '单选'}</span>
              {currentField.required === false && <span>· 可跳过</span>}
              {currentField.options.length > 0 && <span>· 按数字键 1–9 快选</span>}
            </div>
          </div>
        </div>

        {total > 1 && (
          <div className="flex shrink-0 items-center gap-1.5 text-xs text-[var(--text-secondary)] tabular-nums">
            <span>
              问题 {safeIndex + 1} / {total}
            </span>
          </div>
        )}
      </div>

      {/* Step pills for multi-question navigation */}
      {total > 1 && (
        <div className="-m-1 mt-2.5 flex flex-wrap items-center gap-1 p-1">
          {questions.map((q, idx) => {
            const answered = isQuestionStepAnswered(q, drafts[idx])
            const active = idx === safeIndex
            return (
              <button
                key={q.id}
                type="button"
                onClick={() => {
                  clearAutoAdvance()
                  setStepIndex(idx)
                }}
                className={cn(
                  'inline-flex h-6 max-w-[180px] cursor-pointer items-center gap-1 rounded-md px-2 text-[11.5px] transition-[background-color,color] duration-120 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                  active
                    ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
                )}
              >
                {answered && <Check className="size-3 shrink-0 text-emerald-500" />}
                <span className="truncate">{q.header || `问题 ${idx + 1}`}</span>
              </button>
            )
          })}
        </div>
      )}

      {/* Options list (borderless rounded fill on selection, zero nested cards) */}
      {currentField.options.length > 0 && (
        <div className="-m-1 mt-3 flex flex-col gap-1 p-1">
          {currentField.options.map((option, optIdx) => {
            const selected = currentDraft.optionIds.includes(option.id)
            const display = parseOptionDisplay(option)
            return (
              <button
                key={option.id}
                type="button"
                disabled={submitting}
                onClick={() => handleToggleOption(option.id)}
                className={cn(
                  'group flex w-full cursor-pointer items-start gap-2.5 rounded-lg px-3 py-2 text-left transition-[background-color,color] duration-120 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-50',
                  selected
                    ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                    : 'text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
                )}
              >
                <span
                  className={cn(
                    'mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-md text-[11px] font-medium tabular-nums transition-colors',
                    selected
                      ? 'bg-[var(--primary-bg)] text-[var(--primary-fg)]'
                      : 'bg-[var(--surface-pill)] text-[var(--text-tertiary)] group-hover:text-[var(--text-secondary)]'
                  )}
                >
                  {selected && currentField.multiSelect ? (
                    <Check className="size-3" />
                  ) : (
                    optIdx + 1
                  )}
                </span>

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13px] leading-snug">{display.label}</span>
                    {display.recommended && (
                      <span className="inline-flex items-center rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:bg-emerald-500/18 dark:text-emerald-300">
                        推荐
                      </span>
                    )}
                  </div>
                  {option.description && (
                    <div className="mt-0.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                      {option.description}
                    </div>
                  )}
                </div>
              </button>
            )
          })}
        </div>
      )}

      {/* Free-text / Other input */}
      {showOtherInput && (
        <div className="-m-1 mt-2.5 p-1">
          <div
            className={cn(
              'flex items-center gap-2 rounded-lg border px-3 py-1.5 transition-shadow focus-within:ring-2 focus-within:ring-[var(--focus-ring)]',
              usingOtherInSingleSelect
                ? 'border-[var(--border-subtle)] bg-[var(--surface-active)]'
                : 'border-[var(--border-whisper)] bg-[var(--surface-canvas)]'
            )}
          >
            <MessageSquare className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
            <input
              type="text"
              disabled={submitting}
              value={currentDraft.otherText}
              onChange={(e) => handleOtherChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  if (!isLastStep) {
                    clearAutoAdvance()
                    setStepIndex((idx) => Math.min(total - 1, idx + 1))
                  } else if (canSubmit) {
                    handleSubmit()
                  }
                }
              }}
              placeholder={
                currentField.placeholder ||
                (currentField.options.length > 0
                  ? '或者输入其他自定义说明…'
                  : '请输入你的回答…')
              }
              className="w-full min-w-0 border-0 bg-transparent text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
            />
          </div>
        </div>
      )}

      {/* Footer actions */}
      <div className="-m-1 mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-whisper)] p-1 pt-2.5">
        <div className="flex items-center gap-1.5">
          {total > 1 && (
            <>
              <Button
                size="sm"
                variant="ghost"
                disabled={safeIndex === 0 || submitting}
                onClick={() => {
                  clearAutoAdvance()
                  setStepIndex((idx) => Math.max(0, idx - 1))
                }}
              >
                <ChevronLeft className="size-3.5" />
                <span>上一题</span>
              </Button>
              {!isLastStep && (
                <Button
                  size="sm"
                  variant="soft"
                  disabled={submitting}
                  onClick={() => {
                    clearAutoAdvance()
                    setStepIndex((idx) => Math.min(total - 1, idx + 1))
                  }}
                >
                  <span>下一题</span>
                  <ChevronRight className="size-3.5" />
                </Button>
              )}
            </>
          )}
        </div>

        <div className="flex items-center gap-2">
          <Button size="sm" variant="ghost" disabled={submitting} onClick={handleCancel}>
            取消
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={!canSubmit || submitting}
            onClick={handleSubmit}
          >
            提交回答
          </Button>
        </div>
      </div>
    </div>
  )
})
