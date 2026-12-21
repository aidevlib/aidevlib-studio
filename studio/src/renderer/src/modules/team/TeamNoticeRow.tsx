import { useState } from 'react'
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Hand,
  Loader2,
  Play,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Square,
  XCircle
} from 'lucide-react'
import type { TeamRunNotice, TeamRunRecord } from '../../../../shared/ipc-contract'
import { StreamingMarkdown } from '@/components/markdown/StreamingMarkdown'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/cn'
import { useTeamRunActions } from './use-team-run-actions'
import {
  deriveLiveNoticeControl,
  getAdviceSkipReasonLabel,
  isAdviceRetryable,
  shouldSubmitNoticeInput
} from './team-notice-logic'

interface TeamNoticeRowProps {
  run: TeamRunRecord
  notice: TeamRunNotice
}

export function TeamNoticeRow({ run, notice }: TeamNoticeRowProps): React.JSX.Element {
  const actions = useTeamRunActions(run)
  const [expanded, setExpanded] = useState(false)

  const liveControl = deriveLiveNoticeControl(run, notice)
  const isResolvedOrDismissed =
    notice.status === 'resolved' ||
    notice.status === 'dismissed' ||
    (notice.kind === 'blocking' && notice.status === 'open' && liveControl.kind === 'none')

  // Collapsed single-line view for resolved / dismissed blocking notices
  if (isResolvedOrDismissed) {
    const isDismissed = notice.status === 'dismissed'
    const resolutionText = notice.resolution?.trim() || (isDismissed ? '运行已停止' : '已处理')
    return (
      <div
        data-team-notice-id={notice.id}
        className="my-1.5 bg-[var(--surface-subtle)]/60 px-4 py-2 text-xs text-[var(--text-secondary)]"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {isDismissed ? (
              <XCircle className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
            ) : (
              <CheckCircle2 className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
            )}
            <span className="truncate font-medium text-[var(--text-primary)]">{notice.title}</span>
            <span className="truncate text-[var(--text-tertiary)]">
              {isDismissed ? '已取消' : '已处理'} · {resolutionText}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--text-tertiary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          >
            <ChevronDown
              className={cn('size-3 transition-transform duration-150', expanded && 'rotate-180')}
            />
            <span>{expanded ? '收起' : '原文'}</span>
          </button>
        </div>
        {expanded && (
          <div className="mt-2 border-t border-[var(--border-whisper)] pt-2 text-[var(--text-secondary)]">
            <StreamingMarkdown
              chatItemId={`notice:${notice.id}:body`}
              content={notice.bodyMd}
              streaming={false}
              className="text-xs leading-relaxed"
            />
          </div>
        )}
      </div>
    )
  }

  // Open blocking notice OR completion / failure final notice
  const isFailure = notice.kind === 'failure'
  const isBlocking = notice.kind === 'blocking'
  const tintClass = isFailure
    ? 'bg-rose-500/[0.06] dark:bg-rose-500/[0.11]'
    : isBlocking
      ? 'bg-amber-500/[0.06] dark:bg-amber-500/[0.11]'
      : 'bg-[var(--surface-subtle)]/70'

  const icon = isFailure ? (
    <XCircle className="mt-0.5 size-4 shrink-0 text-rose-600 dark:text-rose-400" />
  ) : isBlocking ? (
    liveControl.kind === 'manual' ? (
      <Hand className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
    ) : liveControl.kind === 'blocker' ? (
      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
    ) : (
      <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
    )
  ) : (
    <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
  )

  const badgeLabel = isFailure
    ? '运行失败'
    : isBlocking
      ? '需要处理'
      : '运行汇报'

  const badgeTextClass = isFailure
    ? 'text-rose-700 dark:text-rose-300'
    : isBlocking
      ? 'text-amber-800 dark:text-amber-200'
      : 'text-emerald-700 dark:text-emerald-300'

  return (
    <div data-team-notice-id={notice.id} className={cn('my-2 px-4 py-3 text-xs', tintClass)}>
      <div className="flex items-start gap-2.5">
        {icon}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className={cn('text-[11px] font-medium', badgeTextClass)}>{badgeLabel}</span>
            <span className="font-medium text-[var(--text-primary)]">{notice.title}</span>
            {notice.roleLabel && (
              <span className="text-[11px] text-[var(--text-tertiary)]">{notice.roleLabel}</span>
            )}
          </div>

          <div className="mt-1.5 text-[var(--text-secondary)]">
            <StreamingMarkdown
              chatItemId={`notice:${notice.id}:body`}
              content={notice.bodyMd}
              streaming={false}
              className="text-xs leading-relaxed"
            />
          </div>

          {/* Live inline controls for blocking notices */}
          {liveControl.kind === 'approval' && (
            <div className="mt-2.5 space-y-2">
              {liveControl.supportsNote && (
                <div className="-m-1 p-1">
                  <input
                    type="text"
                    value={actions.approvalNoteDraft}
                    onChange={(e) => actions.setApprovalNoteDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (
                        !shouldSubmitNoticeInput({
                          key: e.key,
                          isComposing: e.nativeEvent.isComposing,
                          keyCode: e.keyCode
                        })
                      ) {
                        return
                      }
                      e.preventDefault()
                      const rec =
                        liveControl.approval.options.find((o) => o.recommended) ??
                        liveControl.approval.options[0]
                      if (rec) {
                        void actions.handleResolveApproval(rec.id, liveControl.approval.requestId)
                      }
                    }}
                    placeholder="可选：补充意见（将随选择一并提交给主控）…"
                    className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                  />
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                {liveControl.approval.options.map((opt) => {
                  const isAllow = (opt.kind ?? '').startsWith('allow') || opt.recommended === true
                  return (
                    <Button
                      key={opt.id}
                      variant={isAllow ? 'primary' : 'ghost'}
                      size="sm"
                      disabled={actions.busyAction !== null}
                      onClick={() =>
                        void actions.handleResolveApproval(opt.id, liveControl.approval.requestId)
                      }
                    >
                      {actions.busyAction === `approval:${opt.id}` && (
                        <Loader2 className="size-3 animate-spin" />
                      )}
                      <span>{opt.label}</span>
                      {opt.recommended && (
                        <span className="rounded bg-white/20 px-1 py-0.5 text-[10px] font-medium">
                          推荐
                        </span>
                      )}
                    </Button>
                  )
                })}
                <Button variant="ghost" size="sm" onClick={() => actions.openRunDetail('plan')}>
                  查看详情
                </Button>
              </div>
            </div>
          )}

          {liveControl.kind === 'blocker' && (
            <div className="mt-2.5 space-y-2">
              <div className="-m-1 p-1">
                <input
                  type="text"
                  value={actions.blockerDecisionDraft}
                  onChange={(e) => actions.setBlockerDecisionDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (
                      !shouldSubmitNoticeInput({
                        key: e.key,
                        isComposing: e.nativeEvent.isComposing,
                        keyCode: e.keyCode
                      })
                    ) {
                      return
                    }
                    e.preventDefault()
                    const text = actions.blockerDecisionDraft.trim()
                    if (text) {
                      void actions.handleResolveBlocker({
                        blockerId: liveControl.blocker.id,
                        action: 'apply_decision',
                        decisionText: text
                      })
                    }
                  }}
                  placeholder="输入拍板结论或补充说明，按 Enter 直接提交给主控…"
                  className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {liveControl.blocker.suggestedOptions?.map((opt) => {
                  const isRec = liveControl.blocker.recommendedOptionId === opt.id
                  return (
                    <Button
                      key={opt.id}
                      variant={isRec ? 'primary' : 'ghost'}
                      size="sm"
                      disabled={actions.busyAction !== null}
                      onClick={() =>
                        void actions.handleResolveBlocker({
                          blockerId: liveControl.blocker.id,
                          action: 'apply_decision',
                          selectedOptionId: opt.id
                        })
                      }
                    >
                      {actions.busyAction === `blocker:${opt.id}` && (
                        <Loader2 className="size-3 animate-spin" />
                      )}
                      <span>
                        {opt.id} · {opt.label}
                      </span>
                      {isRec && (
                        <span className="rounded bg-white/20 px-1 py-0.5 text-[10px] font-medium">
                          推荐
                        </span>
                      )}
                    </Button>
                  )
                })}
                {actions.blockerDecisionDraft.trim() && (
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={actions.busyAction !== null}
                    onClick={() =>
                      void actions.handleResolveBlocker({
                        blockerId: liveControl.blocker.id,
                        action: 'apply_decision',
                        decisionText: actions.blockerDecisionDraft.trim()
                      })
                    }
                  >
                    提交拍板结论
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={actions.busyAction !== null}
                  onClick={() =>
                    void actions.handleResolveBlocker({
                      blockerId: liveControl.blocker.id,
                      action: 'manual_takeover'
                    })
                  }
                >
                  由我手动处理
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={actions.busyAction !== null}
                  onClick={() =>
                    void actions.handleResolveBlocker({
                      blockerId: liveControl.blocker.id,
                      action: 'skip_step'
                    })
                  }
                >
                  跳过此步
                </Button>
                <Button variant="ghost" size="sm" onClick={() => actions.openRunDetail('plan')}>
                  查看详情
                </Button>
              </div>
            </div>
          )}

          {liveControl.kind === 'manual' && (
            <div className="mt-2.5">
              {liveControl.manualKind === 'question' ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      if (liveControl.step.threadId) {
                        void actions.handleOpenStepThread(liveControl.step.threadId)
                      } else {
                        actions.openRunDetail('plan')
                      }
                    }}
                  >
                    进入角色对话作答
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => actions.openRunDetail('plan')}>
                    查看详情
                  </Button>
                </div>
              ) : liveControl.manualKind === 'user_input' ? (
                <div className="space-y-2">
                  <div className="-m-1 p-1">
                    <input
                      type="text"
                      value={actions.manualReplyDraft}
                      onChange={(e) => actions.setManualReplyDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (
                          !shouldSubmitNoticeInput({
                            key: e.key,
                            isComposing: e.nativeEvent.isComposing,
                            keyCode: e.keyCode
                          })
                        ) {
                          return
                        }
                        e.preventDefault()
                        void actions.handleReplyToManualStep(liveControl.step.id)
                      }}
                      placeholder="输入回复或口令，按 Enter 发送并继续…"
                      className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={!actions.manualReplyDraft.trim() || actions.busyAction !== null}
                      onClick={() => void actions.handleReplyToManualStep(liveControl.step.id)}
                    >
                      {actions.busyAction === `reply:${liveControl.step.id}` ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <Check className="size-3.5" />
                      )}
                      发送回复并继续
                    </Button>
                    {liveControl.step.threadId && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          void actions.handleOpenStepThread(liveControl.step.threadId!)
                        }
                      >
                        进入角色对话
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={actions.busyAction !== null}
                      onClick={() => void actions.handleCompleteManual(liveControl.step.id)}
                    >
                      标记已完成
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={actions.busyAction !== null}
                    onClick={() => void actions.handleCompleteManual(liveControl.step.id)}
                  >
                    {actions.busyAction === `manual:${liveControl.step.id}` ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <Check className="size-3.5" />
                    )}
                    我已完成，继续执行
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => actions.openRunDetail('plan')}>
                    查看详情
                  </Button>
                </div>
              )}
            </div>
          )}

          {(liveControl.kind === 'awaiting_run' || liveControl.kind === 'budget') && (
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <Button
                variant="primary"
                size="sm"
                disabled={actions.busyAction !== null}
                onClick={() => void actions.handleLaunch()}
              >
                {actions.busyAction === 'run' ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Play className="size-3.5" />
                )}
                {liveControl.kind === 'budget' ? '放行预算并继续' : '批准启动'}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={actions.busyAction !== null}
                onClick={() => void actions.handleCancel()}
              >
                <Square className="size-3" />
                停止
              </Button>
              <Button variant="ghost" size="sm" onClick={() => actions.openRunDetail('plan')}>
                查看详情
              </Button>
            </div>
          )}

          {/* Footer for completion / failure notices */}
          {(notice.kind === 'completion' || notice.kind === 'failure') && (
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-whisper)] pt-2">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-tertiary)]">
                {notice.advice?.status === 'queued' && (
                  <>
                    <Loader2 className="size-3 shrink-0 animate-spin" />
                    <span>等待当前对话空闲后生成下一步建议…</span>
                  </>
                )}
                {notice.advice?.status === 'running' && (
                  <>
                    <Sparkles className="size-3 shrink-0 text-[var(--text-secondary)]" />
                    <span>正在生成下一步建议…</span>
                  </>
                )}
                {notice.advice?.status === 'failed' && (
                  <>
                    <AlertTriangle className="size-3 shrink-0 text-rose-500" />
                    <span>建议生成失败：{notice.advice.reason || '未知错误'}</span>
                  </>
                )}
                {notice.advice?.status === 'skipped' && (
                  <span>已跳过建议：{getAdviceSkipReasonLabel(notice.advice.reason)}</span>
                )}
                {notice.advice?.status === 'done' && (
                  <>
                    <Sparkles className="size-3 shrink-0 text-[var(--text-tertiary)]" />
                    <span>已在下方生成下一步建议</span>
                  </>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {isAdviceRetryable(notice) && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={actions.busyAction !== null}
                    onClick={() => void actions.handleRequestAdvice()}
                  >
                    {actions.busyAction === 'advice' ? (
                      <Loader2 className="size-3 animate-spin" />
                    ) : (
                      <RotateCcw className="size-3" />
                    )}
                    重新生成建议
                  </Button>
                )}
                <Button variant="ghost" size="sm" onClick={() => actions.openRunDetail('plan')}>
                  查看详情
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
