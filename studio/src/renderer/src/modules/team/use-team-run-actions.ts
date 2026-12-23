import { useState } from 'react'
import type { TeamRunRecord } from '../../../../shared/ipc-contract'
import { useTeamStore } from '@/store/team-store'
import { useWorkbenchStore } from '@/store/workbench-store'
import { showToast } from '@/components/ui/toast'
import { formatIpcError } from '@/lib/ipc-error'

export interface TeamRunActionsState {
  busyAction: string | null
  manualReplyDraft: string
  setManualReplyDraft: (value: string) => void
  approvalNoteDraft: string
  setApprovalNoteDraft: (value: string) => void
  blockerDecisionDraft: string
  setBlockerDecisionDraft: (value: string) => void
  handleLaunch: () => Promise<void>
  handleCancel: () => Promise<void>
  handleResolveApproval: (optionId: string, requestIdOverride?: string) => Promise<void>
  handleResolveBlocker: (input: {
    blockerId: string
    action: 'approve_patch' | 'apply_decision' | 'skip_step' | 'manual_takeover'
    selectedOptionId?: string
    decisionText?: string
  }) => Promise<void>
  handleCompleteManual: (stepId: string) => Promise<void>
  handleReplyToManualStep: (stepId: string) => Promise<void>
  handleRequestAdvice: () => Promise<void>
  handleOpenStepThread: (threadId: string) => Promise<void>
  openRunDetail: (tab?: 'plan' | 'board' | 'delivery') => void
}

export function useTeamRunActions(run: TeamRunRecord): TeamRunActionsState {
  const approveAndRunTeamPlan = useTeamStore((s) => s.approveAndRunTeamPlan)
  const cancelTeamRun = useTeamStore((s) => s.cancelTeamRun)
  const resolveTeamApproval = useTeamStore((s) => s.resolveTeamApproval)
  const resolveTriadBlocker = useTeamStore((s) => s.resolveTriadBlocker)
  const completeTeamManualStep = useTeamStore((s) => s.completeTeamManualStep)
  const requestTeamRunAdvice = useTeamStore((s) => s.requestTeamRunAdvice)
  const openTeamRunDetail = useTeamStore((s) => s.openTeamRunDetail)

  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [manualReplyDraft, setManualReplyDraft] = useState('')
  const [approvalNoteDraft, setApprovalNoteDraft] = useState('')
  const [blockerDecisionDraft, setBlockerDecisionDraft] = useState('')

  const enabledStepsCount = run.steps.filter((s) => s.enabled).length

  const handleLaunch = async (): Promise<void> => {
    if (busyAction) return
    setBusyAction('run')
    try {
      await approveAndRunTeamPlan(run.id)
      showToast(
        run.budgetPaused
          ? '已放行预算上限，协同继续执行'
          : run.flowKind === 'guided_plan'
            ? '计划已核实通过，实施端已启动编码与冒烟验证'
            : `已启动 /team 协同执行（${enabledStepsCount} 个步骤）`,
        'success'
      )
    } catch (err) {
      showToast(formatIpcError(err, '启动失败'), 'error')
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

  const handleResolveApproval = async (
    optionId: string,
    requestIdOverride?: string
  ): Promise<void> => {
    const requestId = requestIdOverride ?? run.pendingApproval?.requestId
    if (!requestId || busyAction) return
    setBusyAction(`approval:${optionId}`)
    try {
      await resolveTeamApproval({
        runId: run.id,
        requestId,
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

  const handleResolveBlocker = async (input: {
    blockerId: string
    action: 'approve_patch' | 'apply_decision' | 'skip_step' | 'manual_takeover'
    selectedOptionId?: string
    decisionText?: string
  }): Promise<void> => {
    if (busyAction) return
    const key = `blocker:${input.selectedOptionId ?? input.action}`
    setBusyAction(key)
    try {
      const note = blockerDecisionDraft.trim()
      await resolveTriadBlocker({
        runId: run.id,
        blockerId: input.blockerId,
        action: input.action,
        ...(input.selectedOptionId ? { selectedOptionId: input.selectedOptionId } : {}),
        ...(input.decisionText !== undefined
          ? { decisionText: input.decisionText }
          : note && input.action === 'apply_decision'
            ? { decisionText: note }
            : {}),
        ...(note ? { note } : {})
      })
      setBlockerDecisionDraft('')
      showToast(
        input.action === 'skip_step'
          ? '已跳过阻塞步骤'
          : input.action === 'manual_takeover'
            ? '已切换为手动处理'
            : '已提交拍板结论，主控继续处理',
        'success'
      )
    } catch (err) {
      showToast(err instanceof Error ? err.message : '提交拍板失败', 'error')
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

  const handleRequestAdvice = async (): Promise<void> => {
    if (busyAction) return
    setBusyAction('advice')
    try {
      await requestTeamRunAdvice(run.id)
      showToast('已请求生成下一步建议', 'info')
    } catch (err) {
      showToast(err instanceof Error ? err.message : '请求建议失败', 'error')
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

  const openRunDetail = (tab: 'plan' | 'board' | 'delivery' = 'plan'): void => {
    openTeamRunDetail(run.id, tab)
  }

  return {
    busyAction,
    manualReplyDraft,
    setManualReplyDraft,
    approvalNoteDraft,
    setApprovalNoteDraft,
    blockerDecisionDraft,
    setBlockerDecisionDraft,
    handleLaunch,
    handleCancel,
    handleResolveApproval,
    handleResolveBlocker,
    handleCompleteManual,
    handleReplyToManualStep,
    handleRequestAdvice,
    handleOpenStepThread,
    openRunDetail
  }
}
