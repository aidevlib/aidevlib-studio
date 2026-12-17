import { useState } from 'react'
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Circle,
  Coins,
  FolderKanban,
  Hand,
  Kanban,
  Leaf,
  Loader2,
  MessageSquareText,
  Play,
  ShieldAlert,
  SlidersHorizontal,
  Square,
  Users,
  XCircle,
  Zap
} from 'lucide-react'
import type { TeamPlanStep, TeamRunRecord } from '../../../../shared/ipc-contract'
import { useTeamStore } from '@/store/team-store'
import { useWorkbenchStore } from '@/store/workbench-store'
import { PROVIDER_DISPLAY_NAMES, ProviderIcon } from '@/components/icons/ProviderIcons'
import { Button } from '@/components/ui/button'
import { showToast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'
import {
  formatCacheHitRate,
  formatDurationShort,
  formatShortModel,
  formatTokenCount,
  TEAM_COST_PROFILE_META,
  TEAM_EXECUTION_MODE_META,
  TEAM_RUN_STATUS_META,
  WORK_ITEM_KIND_TEAM_META
} from './team-constants'

interface TeamPlanCardProps {
  run: TeamRunRecord
}

function StepStatusIcon({ status }: { status: TeamPlanStep['status'] }): React.JSX.Element {
  if (status === 'running') {
    return <Loader2 className="size-3.5 shrink-0 animate-spin text-blue-500" strokeWidth={2} />
  }
  if (status === 'completed') {
    return <CheckCircle2 className="size-3.5 shrink-0 text-emerald-500" strokeWidth={2} />
  }
  if (status === 'awaiting_approval') {
    return <ShieldAlert className="size-3.5 shrink-0 text-amber-500" strokeWidth={2} />
  }
  if (status === 'awaiting_manual') {
    return <Hand className="size-3.5 shrink-0 text-amber-500" strokeWidth={2} />
  }
  if (status === 'failed') {
    return <XCircle className="size-3.5 shrink-0 text-rose-500" strokeWidth={2} />
  }
  return <Circle className="size-3.5 shrink-0 text-[var(--text-tertiary)]" strokeWidth={1.75} />
}

export function TeamPlanCard({ run }: TeamPlanCardProps): React.JSX.Element {
  const approveAndRunTeamPlan = useTeamStore((s) => s.approveAndRunTeamPlan)
  const cancelTeamRun = useTeamStore((s) => s.cancelTeamRun)
  const resolveTeamApproval = useTeamStore((s) => s.resolveTeamApproval)
  const completeTeamManualStep = useTeamStore((s) => s.completeTeamManualStep)
  const openTeamRunDetail = useTeamStore((s) => s.openTeamRunDetail)
  const openCommandCenter = useWorkbenchStore((s) => s.openCommandCenter)
  const openProjectPlugin = useWorkbenchStore((s) => s.openProjectPlugin)

  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [manualReplyDraft, setManualReplyDraft] = useState('')

  const statusMeta = TEAM_RUN_STATUS_META[run.status]
  const kindMeta = WORK_ITEM_KIND_TEAM_META[run.kind]
  const enabledSteps = run.steps.filter((s) => s.enabled)
  const completedCount = enabledSteps.filter((s) => s.status === 'completed').length
  const manualWaitingStep = run.steps.find((s) => s.status === 'awaiting_manual') ?? null

  const totalAdditions = run.changedFiles.reduce((acc, f) => acc + f.additions, 0)
  const totalDeletions = run.changedFiles.reduce((acc, f) => acc + f.deletions, 0)

  const handleLaunch = async (): Promise<void> => {
    if (busyAction) return
    setBusyAction('run')
    try {
      await approveAndRunTeamPlan(run.id)
      showToast(`已启动 /team 协同执行（${enabledSteps.length} 个步骤）`, 'success')
    } catch (err) {
      showToast(err instanceof Error ? err.message : '启动失败', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleCancel = async (): Promise<void> => {
    if (busyAction) return
    setBusyAction('cancel')
    try {
      await cancelTeamRun(run.id)
      showToast('已停止当前 /team 协同任务', 'info')
    } catch (err) {
      showToast(err instanceof Error ? err.message : '停止失败', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleResolveApproval = async (optionId: string): Promise<void> => {
    if (!run.pendingApproval || busyAction) return
    setBusyAction(`approval:${optionId}`)
    try {
      await resolveTeamApproval({
        runId: run.id,
        requestId: run.pendingApproval.requestId,
        optionId
      })
      showToast('已提交授权决定，协同继续推进', 'success')
    } catch (err) {
      showToast(err instanceof Error ? err.message : '提交授权失败', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleCompleteManual = async (stepId: string): Promise<void> => {
    if (busyAction) return
    setBusyAction(`manual:${stepId}`)
    try {
      await completeTeamManualStep({ runId: run.id, stepId })
      showToast('已确认手动步骤完成，继续执行后续步骤', 'success')
    } catch (err) {
      showToast(err instanceof Error ? err.message : '确认失败', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleReplyToManualStep = async (stepId: string): Promise<void> => {
    const note = manualReplyDraft.trim()
    if (!note || busyAction) return
    setBusyAction(`reply:${stepId}`)
    try {
      await window.workbenchApi.handbackTeamStep({
        runId: run.id,
        stepId,
        mode: 'resume',
        note
      })
      setManualReplyDraft('')
      showToast('已发送回复，角色继续执行', 'success')
    } catch (err) {
      showToast(err instanceof Error ? err.message : '发送回复失败', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleOpenStepThread = async (threadId: string): Promise<void> => {
    try {
      const ws = useWorkbenchStore.getState()
      if (!ws.threads.some((t) => t.id === threadId)) {
        const list = await window.workbenchApi.listThreads(run.projectId)
        const found = list.find((t) => t.id === threadId)
        if (!found) {
          showToast('未找到该会话（可能已被删除）', 'error')
          return
        }
        ws.upsertThreadRecord(found)
      }
      await useWorkbenchStore.getState().enterRoleThread(threadId)
    } catch (err) {
      showToast(err instanceof Error ? err.message : '打开会话失败', 'error')
    }
  }

  return (
    <div
      data-team-run-card={run.id}
      className="my-2 overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] shadow-[var(--shadow-card)]"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-2 px-4 py-3.5">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 rounded-md bg-[var(--surface-pill)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--text-primary)]">
              <Users className="size-3 text-[var(--text-secondary)]" />
              /team
            </span>
            <span className={cn('rounded-md px-1.5 py-0.5 text-[11px] font-medium', kindMeta.pillClass)}>
              {kindMeta.label}
            </span>
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium',
                statusMeta.pillClass
              )}
            >
              {(run.status === 'planning' || run.status === 'running') && (
                <Loader2 className="size-3 animate-spin" />
              )}
              {statusMeta.label}
            </span>
            {run.executionMode === 'auto' && (
              <span
                className={cn(
                  'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium',
                  TEAM_EXECUTION_MODE_META.auto.pillClass
                )}
              >
                <Zap className="size-3" />
                {TEAM_EXECUTION_MODE_META.auto.shortLabel}
              </span>
            )}
            {run.costProfile && run.costProfile !== 'balanced' && (
              <span
                className={cn(
                  'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium',
                  TEAM_COST_PROFILE_META[run.costProfile].pillClass
                )}
              >
                {run.costProfile === 'eco' && <Leaf className="size-3" />}
                {TEAM_COST_PROFILE_META[run.costProfile].shortLabel}
              </span>
            )}
            {run.complexity && (
              <span className="rounded-md bg-[var(--surface-pill)] px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-[var(--text-secondary)]">
                {run.complexity}级
              </span>
            )}
            {(run.reviewRoundCount ?? 0) > 0 && (
              <span className="rounded-md bg-rose-500/10 px-1.5 py-0.5 text-[11px] font-medium text-rose-700 dark:bg-rose-500/18 dark:text-rose-300">
                打回修复 {run.reviewRoundCount} 轮
              </span>
            )}
            {enabledSteps.length > 0 && (
              <span className="text-[11px] tabular-nums text-[var(--text-tertiary)]">
                {completedCount}/{enabledSteps.length} 步骤
              </span>
            )}
          </div>

          <h3 className="mt-1.5 text-[14px] font-semibold leading-snug text-[var(--text-primary)]">
            {run.title}
          </h3>
          {run.summary && (
            <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-[var(--text-secondary)]">
              {run.summary}
            </p>
          )}
        </div>
      </div>

      {/* Inline Runtime CLI Approval Gate (borderless full-bleed semantic tint) */}
      {run.pendingApproval && (
        <div className="border-t border-[var(--border-whisper)] bg-amber-500/[0.08] px-4 py-3 dark:bg-amber-500/[0.14]">
          <div className="flex items-start gap-2.5">
            <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-amber-800 dark:text-amber-200">
                <span>需要授权：{run.pendingApproval.roleName}</span>
                <span className="font-mono text-[11px] opacity-80">
                  ({PROVIDER_DISPLAY_NAMES[run.pendingApproval.provider]})
                </span>
              </div>
              <p className="mt-0.5 text-xs font-medium text-[var(--text-primary)]">
                {run.pendingApproval.title}
              </p>
              {run.pendingApproval.detail && (
                <pre className="mt-1.5 max-h-28 overflow-auto rounded-lg bg-[var(--surface-canvas)]/80 px-2.5 py-1.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-[var(--text-secondary)]">
                  {run.pendingApproval.detail}
                </pre>
              )}
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                {run.pendingApproval.options.map((opt) => {
                  const isAllow = (opt.kind ?? '').startsWith('allow')
                  return (
                    <Button
                      key={opt.id}
                      variant={isAllow ? 'primary' : 'ghost'}
                      size="sm"
                      disabled={busyAction !== null}
                      onClick={() => void handleResolveApproval(opt.id)}
                    >
                      {busyAction === `approval:${opt.id}` && (
                        <Loader2 className="size-3 animate-spin" />
                      )}
                      {opt.label}
                    </Button>
                  )
                })}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => openTeamRunDetail(run.id, 'plan')}
                >
                  查看完整上下文
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Inline Explicit Manual Step Gate (borderless full-bleed semantic tint) */}
      {!run.pendingApproval && manualWaitingStep && (
        <div className="border-t border-[var(--border-whisper)] bg-amber-500/[0.08] px-4 py-3 dark:bg-amber-500/[0.14]">
          <div className="flex items-start gap-2.5">
            <Hand className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <div className="min-w-0 flex-1">
              <div className="text-xs font-medium text-amber-800 dark:text-amber-200">
                {manualWaitingStep.manualKind === 'question'
                  ? `步骤 #${manualWaitingStep.order} 正在等待你回答提问：${manualWaitingStep.title}`
                  : manualWaitingStep.manualKind === 'user_input'
                    ? `步骤 #${manualWaitingStep.order} 需要你回复信息后继续：${manualWaitingStep.title}`
                    : `步骤 #${manualWaitingStep.order} 需要你手动操作或确认：${manualWaitingStep.title}`}
              </div>
              <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                {manualWaitingStep.manualInstruction || manualWaitingStep.description}
              </p>
              {manualWaitingStep.manualKind === 'question' ? (
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      if (manualWaitingStep.threadId) {
                        void handleOpenStepThread(manualWaitingStep.threadId)
                      } else {
                        openTeamRunDetail(run.id, 'plan')
                      }
                    }}
                  >
                    进入对话作答
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => openTeamRunDetail(run.id, 'plan')}
                  >
                    查看操作详情
                  </Button>
                </div>
              ) : manualWaitingStep.manualKind === 'user_input' ? (
                <div className="mt-2.5 space-y-2">
                  <div className="-m-1 p-1">
                    <input
                      type="text"
                      value={manualReplyDraft}
                      onChange={(e) => setManualReplyDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.keyCode === 229) return
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          void handleReplyToManualStep(manualWaitingStep.id)
                        }
                      }}
                      placeholder="输入回复或口令，按 Enter 发送并继续…"
                      className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={!manualReplyDraft.trim() || busyAction !== null}
                      onClick={() => void handleReplyToManualStep(manualWaitingStep.id)}
                    >
                      {busyAction === `reply:${manualWaitingStep.id}` ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <Check className="size-3.5" />
                      )}
                      发送回复并继续
                    </Button>
                    {manualWaitingStep.threadId && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void handleOpenStepThread(manualWaitingStep.threadId!)}
                      >
                        进入对话
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busyAction !== null}
                      onClick={() => void handleCompleteManual(manualWaitingStep.id)}
                    >
                      标记已完成
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={busyAction !== null}
                    onClick={() => void handleCompleteManual(manualWaitingStep.id)}
                  >
                    {busyAction === `manual:${manualWaitingStep.id}` ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <Check className="size-3.5" />
                    )}
                    我已完成，继续执行
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => openTeamRunDetail(run.id, 'plan')}
                  >
                    查看操作详情
                  </Button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Planning Progress or Step List */}
      {run.status === 'planning' && run.steps.length === 0 ? (
        <div className="flex items-center gap-2.5 border-t border-[var(--border-whisper)] px-4 py-3.5 text-xs text-[var(--text-secondary)]">
          <Loader2 className="size-3.5 shrink-0 animate-spin text-blue-500" />
          <span>
            规划总控（{PROVIDER_DISPLAY_NAMES[run.coordinatorProvider]} ·{' '}
            {formatShortModel(run.coordinatorModelId)}）正在只读分析仓库并拆解跨 CLI 实施步骤…
          </span>
        </div>
      ) : run.steps.length > 0 ? (
        <div className="divide-y divide-[var(--border-whisper)] border-t border-[var(--border-whisper)]">
          {run.steps.map((step) => (
            <div
              key={step.id}
              className={cn(
                'flex items-center gap-2.5 px-4 py-2.5 text-xs transition-colors',
                !step.enabled && 'opacity-45'
              )}
            >
              <StepStatusIcon status={step.status} />
              <span className="w-5 shrink-0 font-mono text-[11px] text-[var(--text-tertiary)]">
                #{step.order}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate font-medium text-[var(--text-primary)]">
                    {step.title}
                  </span>
                  {(step.roundCount ?? 1) > 1 && (
                    <span className="shrink-0 rounded bg-amber-500/12 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:bg-amber-500/20 dark:text-amber-300">
                      第 {step.roundCount} 轮
                    </span>
                  )}
                  {step.manualAction && (
                    <span className="shrink-0 rounded bg-amber-500/12 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:bg-amber-500/20 dark:text-amber-300">
                      需手动确认
                    </span>
                  )}
                </div>
                {step.targetFiles.length > 0 && (
                  <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--text-tertiary)]">
                    {step.targetFiles.slice(0, 3).join(' · ')}
                    {step.targetFiles.length > 3 ? ` +${step.targetFiles.length - 3}` : ''}
                  </div>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {step.workerHandle && (
                  <span className="rounded-md bg-[var(--surface-pill)] px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-[var(--text-primary)]">
                    @{step.workerHandle}
                  </span>
                )}
                <span className="rounded-md bg-[var(--surface-pill)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
                  {step.roleName}
                </span>
                <span className="inline-flex items-center gap-1 rounded-md bg-[var(--surface-hover)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
                  <ProviderIcon provider={step.provider} className="size-3 shrink-0" />
                  <span className="max-w-[110px] truncate">{formatShortModel(step.modelId)}</span>
                </span>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {/* Error Banner */}
      {run.error && (
        <div className="flex items-start gap-2 border-t border-[var(--border-whisper)] bg-rose-500/[0.08] px-4 py-2.5 text-xs text-rose-700 dark:bg-rose-500/[0.14] dark:text-rose-300">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 flex-1">{run.error}</span>
        </div>
      )}

      {/* Footer Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-whisper)] px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[var(--text-tertiary)]">
          {run.status === 'completed' ? (
            <>
              <span className="text-emerald-600 dark:text-emerald-400">已同步到项目管理</span>
              {run.changedFiles.length > 0 && (
                <span className="font-mono">
                  {run.changedFiles.length} 文件 (+{totalAdditions}/-{totalDeletions})
                </span>
              )}
              {run.completedAt && run.startedAt && (
                <span>耗时 {formatDurationShort(run.completedAt - run.startedAt)}</span>
              )}
            </>
          ) : run.status === 'awaiting_run' ? (
            <span>已同步看板「待实施」，可先调整各工种 CLI/模型再点启动</span>
          ) : (
            <span>协同板记录 {run.boardMessages.length} 条</span>
          )}
          {(run.totalUsage?.totalTokens ?? 0) > 0 && (
            <span className="inline-flex items-center gap-1 font-mono text-[11px] text-[var(--text-secondary)]">
              <Coins className="size-3 text-[var(--text-tertiary)]" />
              <span>{formatTokenCount(run.totalUsage?.totalTokens)} tok</span>
              {formatCacheHitRate(run.totalUsage) && (
                <span className="text-emerald-600 dark:text-emerald-400">
                  · {formatCacheHitRate(run.totalUsage)}
                </span>
              )}
            </span>
          )}
          {(run.gateChecksSavedAiTurns ?? 0) > 0 && (
            <span className="rounded bg-teal-500/10 px-1.5 py-0.5 text-[10.5px] font-medium text-teal-700 dark:bg-teal-500/18 dark:text-teal-300">
              门禁省 {run.gateChecksSavedAiTurns} 轮 AI
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {run.workItemId && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => openProjectPlugin('board', run.projectId)}
            >
              <Kanban className="size-3.5" />
              看板
            </Button>
          )}
          {(run.status === 'awaiting_run' || run.status === 'failed' || run.status === 'cancelled') && (
            <>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => openTeamRunDetail(run.id, 'plan')}
              >
                <SlidersHorizontal className="size-3.5" />
                {run.status === 'failed' ? '换模型 / 查看详情' : '查看与调整'}
              </Button>
              <Button
                variant="primary"
                size="sm"
                disabled={busyAction !== null || enabledSteps.length === 0}
                onClick={() => void handleLaunch()}
              >
                {busyAction === 'run' ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Play className="size-3.5 fill-current" />
                )}
                {run.status === 'awaiting_run' ? '批准并启动 (Run)' : '重新启动'}
              </Button>
            </>
          )}

          {statusMeta.isActive && (
            <>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => openTeamRunDetail(run.id, 'board')}
              >
                <MessageSquareText className="size-3.5" />
                协同板 ({run.boardMessages.length})
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={busyAction !== null}
                onClick={() => void handleCancel()}
              >
                {busyAction === 'cancel' ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Square className="size-3" />
                )}
                停止
              </Button>
            </>
          )}

          {run.status === 'completed' && (
            <>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => openTeamRunDetail(run.id, 'delivery')}
              >
                改动与交付
              </Button>
              <Button
                variant="soft"
                size="sm"
                onClick={() => openCommandCenter('overview', run.projectId)}
              >
                <FolderKanban className="size-3.5" />
                查看项目管理
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
