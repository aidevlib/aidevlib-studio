import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronRight,
  Circle,
  Coins,
  FolderKanban,
  Hand,
  Kanban,
  Leaf,
  Loader2,
  MessageSquareText,
  Play,
  Send,
  ShieldAlert,
  SlidersHorizontal,
  Square,
  Users,
  XCircle,
  Zap
} from 'lucide-react'
import type { TeamPlanStep, TeamRunRecord } from '../../../../shared/ipc-contract'
import { useTeamStore } from '@/store/team-store'
import { usePmStore } from '@/store/pm-store'
import { useWorkbenchStore } from '@/store/workbench-store'
import { PROVIDER_DISPLAY_NAMES, ProviderIcon } from '@/components/icons/ProviderIcons'
import { Button } from '@/components/ui/button'
import { Tooltip } from '@/components/ui/tooltip'
import { showToast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'
import {
  buildGuidedPhaseSteps,
  getGuidedPlanningPhaseLabel,
  getGuidedTestPolicyBadge
} from './guided-phase-stepper'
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
  const respondGuidedTestCases = useTeamStore((s) => s.respondGuidedTestCases)
  const reviseGuidedPlan = useTeamStore((s) => s.reviseGuidedPlan)
  const openTeamRunDetail = useTeamStore((s) => s.openTeamRunDetail)
  const openCommandCenter = useWorkbenchStore((s) => s.openCommandCenter)
  const openProjectPlugin = useWorkbenchStore((s) => s.openProjectPlugin)

  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [manualReplyDraft, setManualReplyDraft] = useState('')
  const [planRevisionDraft, setPlanRevisionDraft] = useState('')
  const [approvalNoteDraft, setApprovalNoteDraft] = useState('')

  const isLiveRunning = run.status === 'running' || run.status === 'planning'
  const [nowTick, setNowTick] = useState(() => Date.now())
  useEffect(() => {
    if (!isLiveRunning) return
    setNowTick(Date.now())
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [isLiveRunning])

  const statusMeta = TEAM_RUN_STATUS_META[run.status]
  const guidedPhaseSteps = run.flowKind === 'guided_plan' ? buildGuidedPhaseSteps(run) : []
  const guidedTestPolicyBadge = getGuidedTestPolicyBadge(run)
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
      showToast(
        run.flowKind === 'guided_plan'
          ? '计划已核实通过，实施端已启动编码与冒烟验证'
          : `已启动 /team 协同执行（${enabledSteps.length} 个步骤）`,
        'success'
      )
    } catch (err) {
      showToast(err instanceof Error ? err.message : '启动失败', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleReviseGuidedPlan = async (): Promise<void> => {
    const feedback = planRevisionDraft.trim()
    if (!feedback || busyAction) return
    setBusyAction('revise-plan')
    try {
      await reviseGuidedPlan({ runId: run.id, feedback })
      setPlanRevisionDraft('')
      showToast('已将修改意见发给规划角色，正在重新修订实施计划…', 'success')
    } catch (err) {
      showToast(err instanceof Error ? err.message : '提交修订意见失败', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleReadGuidedPlan = (): void => {
    if (!run.guidedPlanMarkdown) return
    useWorkbenchStore.getState().openArtifactPreview({
      title: `实施计划 · ${run.title}`,
      language: 'markdown',
      content: run.guidedPlanMarkdown
    })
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
        optionId,
        ...(approvalNoteDraft.trim() ? { note: approvalNoteDraft.trim() } : {})
      })
      setApprovalNoteDraft('')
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

  const handleRespondGuidedTestCases = async (decision: 'write' | 'skip'): Promise<void> => {
    if (busyAction) return
    setBusyAction(`guided-cases:${decision}`)
    try {
      await respondGuidedTestCases({ runId: run.id, decision })
      showToast(
        decision === 'write'
          ? '主控已开始并行编写测试用例，并已追加「独立验收」步骤'
          : '已确认跳过测试用例（仅由实施端完成代码与冒烟测试）',
        'success'
      )
    } catch (err) {
      showToast(err instanceof Error ? err.message : '操作失败', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleOpenSpecPackage = (): void => {
    if (run.specPackageId) {
      usePmStore.getState().setSelectedSpecId(run.specPackageId)
    }
    openCommandCenter('specs', run.projectId)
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
              {run.flowKind === 'guided_plan' ? '/dev' : '/team'}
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
            {guidedTestPolicyBadge && (
              <Tooltip content={guidedTestPolicyBadge.reason}>
                <span
                  className={cn(
                    'cursor-help rounded-md px-1.5 py-0.5 text-[11px] font-medium',
                    guidedTestPolicyBadge.tone === 'smoke_only'
                      ? 'bg-amber-500/10 text-amber-700 dark:bg-amber-500/18 dark:text-amber-300'
                      : 'bg-sky-500/10 text-sky-700 dark:bg-sky-500/18 dark:text-sky-300'
                  )}
                >
                  {guidedTestPolicyBadge.label}
                </span>
              </Tooltip>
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
          {guidedPhaseSteps.length > 0 && (
            <div
              aria-label="交接阶段进度"
              className="mt-2 flex flex-wrap items-center gap-1 text-[11px]"
            >
              {guidedPhaseSteps.map((phaseStep, idx) => (
                <div key={phaseStep.key} className="inline-flex items-center gap-1">
                  {idx > 0 && (
                    <ChevronRight className="size-3 shrink-0 text-[var(--text-tertiary)]/60" />
                  )}
                  <span
                    className={cn(
                      'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 transition-colors',
                      phaseStep.state === 'active'
                        ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                        : phaseStep.state === 'done'
                          ? 'text-[var(--text-secondary)]'
                          : 'text-[var(--text-tertiary)]'
                    )}
                  >
                    {phaseStep.state === 'done' && (
                      <Check className="size-3 shrink-0 text-emerald-500" strokeWidth={2.25} />
                    )}
                    {phaseStep.state === 'active' && isLiveRunning && (
                      <Loader2 className="size-2.5 shrink-0 animate-spin text-blue-500" />
                    )}
                    <span>{phaseStep.label}</span>
                  </span>
                </div>
              ))}
            </div>
          )}
          {run.triadBundle?.implPath && (
            <div className="mt-1 inline-flex max-w-full items-center rounded bg-[var(--surface-pill)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
              <span className="truncate">计划文件：{run.triadBundle.implPath}</span>
            </div>
          )}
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
                <span>
                  {run.pendingApproval.kind === 'requirements_gate'
                    ? '需求文件确认'
                    : run.pendingApproval.kind === 'freeze_decision'
                      ? '主控待拍板决策'
                      : run.pendingApproval.kind === 'freeze_confirm'
                        ? '冻结计划确认'
                        : run.pendingApproval.kind === 'test_cases_gate'
                          ? '测试用例确认'
                          : run.pendingApproval.kind === 'verify_gate'
                            ? '开测确认'
                            : `需要授权：${run.pendingApproval.roleName}`}
                </span>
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
              {(run.pendingApproval.kind === 'freeze_decision' ||
                run.pendingApproval.kind === 'requirements_gate') && (
                <div className="mt-2 -m-1 p-1">
                  <input
                    type="text"
                    value={approvalNoteDraft}
                    onChange={(e) => setApprovalNoteDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        const rec =
                          run.pendingApproval?.options.find((o) => o.recommended) ??
                          run.pendingApproval?.options[0]
                        if (rec) void handleResolveApproval(rec.id)
                      }
                    }}
                    placeholder="可选：补充意见（将随选择一并提交给主控）…"
                    className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                  />
                </div>
              )}
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                {run.pendingApproval.options.map((opt) => {
                  const isAllow = (opt.kind ?? '').startsWith('allow') || opt.recommended === true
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
                      <span>{opt.label}</span>
                      {opt.recommended && (
                        <span className="rounded bg-white/20 px-1 py-0.5 text-[10px] font-medium">
                          推荐
                        </span>
                      )}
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

      {/* Guided /dev Plan Verification & Inline Revision Band */}
      {run.flowKind === 'guided_plan' &&
        run.status === 'awaiting_run' &&
        run.guidedPlanMarkdown && (
          <div className="border-t border-[var(--border-whisper)] bg-sky-500/[0.06] px-4 py-3 dark:bg-sky-500/[0.11]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]">
                <span>
                  {run.guidedPlannerRole === 'implementer' ? '实施角色' : '主控角色'}已通过 Plan 模式生成实施计划
                </span>
                {(run.guidedPlanRevisionCount ?? 0) > 1 && (
                  <span className="rounded bg-[var(--surface-pill)] px-1.5 py-0.5 text-[10.5px] font-normal text-[var(--text-secondary)]">
                    第 {run.guidedPlanRevisionCount} 版
                  </span>
                )}
                {run.guidedPlannerRole === 'implementer' && (
                  <span className="rounded bg-emerald-500/12 px-1.5 py-0.5 text-[10.5px] font-normal text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
                    核实后将复用原会话开工
                  </span>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button variant="ghost" size="sm" onClick={handleReadGuidedPlan}>
                  <BookOpen className="size-3.5" />
                  阅读完整计划
                </Button>
                {run.specPackageId && (
                  <Button variant="ghost" size="sm" onClick={handleOpenSpecPackage}>
                    查看需求规范
                  </Button>
                )}
              </div>
            </div>
            <pre className="mt-2 max-h-32 overflow-y-auto rounded-lg bg-[var(--surface-canvas)]/75 px-2.5 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-[var(--text-secondary)]">
              {run.guidedPlanMarkdown.slice(0, 900)}
              {run.guidedPlanMarkdown.length > 900 ? '\n…（点击右上角「阅读完整计划」查看全文）' : ''}
            </pre>
            {!run.guidedFlow && !run.frozenAt && (
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <div className="-m-1 min-w-0 flex-1 p-1">
                  <input
                    type="text"
                    value={planRevisionDraft}
                    onChange={(e) => setPlanRevisionDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        void handleReviseGuidedPlan()
                      }
                    }}
                    placeholder="核实有误或需微调？输入修改意见，按 Enter 让规划角色原会话修订…"
                    className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                  />
                </div>
                <Button
                  variant="soft"
                  size="sm"
                  disabled={!planRevisionDraft.trim() || busyAction !== null}
                  onClick={() => void handleReviseGuidedPlan()}
                >
                  {busyAction === 'revise-plan' ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Send className="size-3.5" />
                  )}
                  按意见修订
                </Button>
              </div>
            )}
          </div>
        )}

      {/* Non-blocking Coordinator Test-Cases Parallel Prompt (/dev guided flow) */}
      {run.flowKind === 'guided_plan' &&
        run.guidedTestCases &&
        run.pendingApproval?.kind !== 'test_cases_gate' && (
          <div
            className={cn(
              'border-t border-[var(--border-whisper)] px-4 py-3',
              run.guidedTestCases.status === 'failed'
                ? 'bg-rose-500/[0.08] dark:bg-rose-500/[0.14]'
                : run.guidedTestCases.status === 'pending'
                  ? 'bg-sky-500/[0.07] dark:bg-sky-500/[0.12]'
                  : 'bg-[var(--surface-hover)]/60'
            )}
          >
            {run.guidedTestCases.status === 'pending' && statusMeta.isActive && (
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="min-w-0 flex-1 text-xs">
                  <div className="font-medium text-[var(--text-primary)]">
                    是否需要根据本次改动编写测试用例进行测试？
                  </div>
                  <p className="mt-0.5 text-[11.5px] text-[var(--text-secondary)]">
                    选「是」将同步编写测试用例并追加独立测试验收；选「否」则不写测试用例，仅由实施端完成代码与冒烟测试。
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={busyAction !== null}
                    onClick={() => void handleRespondGuidedTestCases('write')}
                  >
                    {busyAction === 'guided-cases:write' && (
                      <Loader2 className="size-3.5 animate-spin" />
                    )}
                    是，编写测试用例
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busyAction !== null}
                    onClick={() => void handleRespondGuidedTestCases('skip')}
                  >
                    {busyAction === 'guided-cases:skip' && (
                      <Loader2 className="size-3.5 animate-spin" />
                    )}
                    否，仅实施端冒烟
                  </Button>
                </div>
              </div>
            )}

            {run.guidedTestCases.status === 'writing' && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex min-w-0 items-center gap-2 text-[var(--text-primary)]">
                  <Loader2 className="size-3.5 shrink-0 animate-spin text-blue-500" />
                  <span>测试角色正在与实施端并行编写验收测试用例…</span>
                </div>
                {run.guidedTestCases.threadId && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      const tid = run.guidedTestCases?.threadId
                      if (tid) void handleOpenStepThread(tid)
                    }}
                  >
                    查看编写对话
                  </Button>
                )}
              </div>
            )}

            {run.guidedTestCases.status === 'ready' && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex min-w-0 items-center gap-2 text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="size-3.5 shrink-0" />
                  <span className="truncate">
                    {run.guidedTestCases.summary || '测试用例已就绪'}
                    {run.guidedTestCases.acceptPath ? ` · ${run.guidedTestCases.acceptPath}` : ' · 已同步到项目管理'}
                  </span>
                </div>
                {run.specPackageId && (
                  <Button variant="ghost" size="sm" onClick={handleOpenSpecPackage}>
                    查看用例
                  </Button>
                )}
              </div>
            )}

            {run.guidedTestCases.status === 'skipped' && (
              <div className="text-xs text-[var(--text-secondary)]">
                已跳过测试用例（仅由实施端完成代码与冒烟测试）
              </div>
            )}

            {run.guidedTestCases.status === 'failed' && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-rose-700 dark:text-rose-300">
                <span className="min-w-0 flex-1 truncate">
                  编写测试用例失败：{run.guidedTestCases.error || '未知错误'}
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={busyAction !== null}
                    onClick={() => void handleRespondGuidedTestCases('write')}
                  >
                    重试编写
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busyAction !== null}
                    onClick={() => void handleRespondGuidedTestCases('skip')}
                  >
                    跳过测试
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}

      {/* Planning Progress or Step List */}
      {run.status === 'planning' && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-whisper)] px-4 py-3.5 text-xs text-[var(--text-secondary)]">
          <div className="flex min-w-0 items-center gap-2.5">
            <Loader2 className="size-3.5 shrink-0 animate-spin text-blue-500" />
            <span>
              {run.flowKind === 'guided_plan'
                ? getGuidedPlanningPhaseLabel(run)
                : `规划总控（${PROVIDER_DISPLAY_NAMES[run.coordinatorProvider]} · ${formatShortModel(run.coordinatorModelId)}）正在只读分析仓库并拆解跨 CLI 实施步骤…`}
            </span>
            <span className="shrink-0 font-mono text-[11px] text-[var(--text-tertiary)] tabular-nums">
              已耗时 {formatDurationShort(Math.max(0, nowTick - run.createdAt))}
            </span>
          </div>
          {run.flowKind === 'guided_plan' && run.guidedPlannerThreadId && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                const tid = run.guidedPlannerThreadId
                if (tid) void handleOpenStepThread(tid)
              }}
            >
              查看 Plan 会话
            </Button>
          )}
        </div>
      )}
      {run.status !== 'planning' && run.steps.length > 0 ? (
        <div className="divide-y divide-[var(--border-whisper)] border-t border-[var(--border-whisper)]">
          {run.steps.map((step) => {
            const elapsedMs =
              step.status === 'running' && step.startedAt
                ? Math.max(0, nowTick - step.startedAt)
                : step.durationMs
            const isDirectChatReuse = Boolean(step.threadId && step.threadId === run.sourceThreadId)
            return (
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
                    {isDirectChatReuse && (
                      <span className="shrink-0 rounded bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
                        当前会话直连
                      </span>
                    )}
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
                  {step.status === 'completed' && step.summary.trim() ? (
                    <div className="mt-0.5 truncate text-[11px] text-[var(--text-secondary)]">
                      {step.summary.trim()}
                    </div>
                  ) : step.targetFiles.length > 0 ? (
                    <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--text-tertiary)]">
                      {step.targetFiles.slice(0, 3).join(' · ')}
                      {step.targetFiles.length > 3 ? ` +${step.targetFiles.length - 3}` : ''}
                    </div>
                  ) : null}
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {elapsedMs != null && (elapsedMs > 0 || step.status === 'running') && (
                    <span className="font-mono text-[11px] text-[var(--text-tertiary)] tabular-nums">
                      {formatDurationShort(elapsedMs)}
                    </span>
                  )}
                  {step.threadId && !isDirectChatReuse && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-[11px]"
                      onClick={() => void handleOpenStepThread(step.threadId!)}
                    >
                      {step.status === 'running' ? '查看实时输出' : '查看会话'}
                    </Button>
                  )}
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
            )
          })}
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
          {run.specPackageId && (
            <Button variant="ghost" size="sm" onClick={handleOpenSpecPackage}>
              <FolderKanban className="size-3.5" />
              需求规范
            </Button>
          )}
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
                {run.status === 'awaiting_run'
                  ? run.flowKind === 'guided_plan'
                    ? '核实通过 · 启动实施'
                    : '批准并启动 (Run)'
                  : '重新启动'}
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
