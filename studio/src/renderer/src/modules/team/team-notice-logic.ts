import type {
  TeamPendingApproval,
  TeamPlanStep,
  TeamRunNotice,
  TeamRunRecord,
  TriadBlockerEscalation
} from '../../../../shared/ipc-contract'

export type LiveNoticeControl =
  | { kind: 'approval'; approval: TeamPendingApproval; supportsNote: boolean }
  | { kind: 'blocker'; blocker: TriadBlockerEscalation }
  | { kind: 'manual'; step: TeamPlanStep; manualKind: 'user_input' | 'question' | 'action' }
  | { kind: 'awaiting_run' }
  | { kind: 'budget' }
  | { kind: 'none' }

export function deriveLiveNoticeControl(
  run: TeamRunRecord,
  notice: TeamRunNotice
): LiveNoticeControl {
  if (notice.kind !== 'blocking' || notice.status !== 'open' || !notice.action) {
    return { kind: 'none' }
  }
  switch (notice.action.type) {
    case 'approval': {
      const approval = run.pendingApproval
      if (!approval || approval.requestId !== notice.action.requestId) {
        return { kind: 'none' }
      }
      const supportsNote =
        approval.kind === 'freeze_decision' ||
        approval.kind === 'requirements_gate' ||
        approval.kind === 'do_plan_gate' ||
        approval.kind === 'wf_pause' ||
        approval.kind === 'verify_gate' ||
        approval.kind === 'tier_b_patch'
      return { kind: 'approval', approval, supportsNote }
    }
    case 'blocker': {
      const blocker = run.activeBlocker
      if (!blocker || blocker.id !== notice.action.blockerId || blocker.leadBriefing) {
        return { kind: 'none' }
      }
      return { kind: 'blocker', blocker }
    }
    case 'manual': {
      const target = run.steps.find((s) => s.id === (notice.action as { stepId: string }).stepId)
      if (!target || target.status !== 'awaiting_manual') {
        return { kind: 'none' }
      }
      return {
        kind: 'manual',
        step: target,
        manualKind: notice.action.manualKind
      }
    }
    case 'awaiting_run': {
      if (run.status === 'awaiting_run' && !run.budgetPaused && !run.startedAt) {
        return { kind: 'awaiting_run' }
      }
      return { kind: 'none' }
    }
    case 'budget': {
      if (run.budgetPaused) {
        return { kind: 'budget' }
      }
      return { kind: 'none' }
    }
  }
}

export function shouldSubmitNoticeInput(event: {
  key: string
  isComposing?: boolean
  keyCode?: number
}): boolean {
  if (event.isComposing || event.keyCode === 229) return false
  return event.key === 'Enter'
}

export function collectAdviceUserTurnIds(runs: readonly TeamRunRecord[]): Set<string> {
  const ids = new Set<string>()
  for (const run of runs) {
    for (const notice of run.notices ?? []) {
      const uid = notice.advice?.userTurnId
      if (uid) ids.add(uid)
    }
  }
  return ids
}

export function getAdviceSkipReasonLabel(reason: string | undefined): string {
  switch (reason) {
    case 'no_source':
      return '无关联源对话'
    case 'thread_missing':
      return '源对话已删除'
    case 'not_chat_thread':
      return '源会话非普通对话'
    default:
      return reason?.trim() || '已跳过自动建议'
  }
}

export function isAdviceRetryable(notice: TeamRunNotice): boolean {
  const status = notice.advice?.status
  if (status === 'failed') return true
  if (status === 'skipped') {
    const r = notice.advice?.reason
    return r !== 'no_source' && r !== 'thread_missing' && r !== 'not_chat_thread'
  }
  return false
}

/** Returns the latest open blocking notice that currently owns live interactive controls. */
export function findOpenBlockingNotice(run: TeamRunRecord): TeamRunNotice | null {
  const notices = run.notices ?? []
  for (let i = notices.length - 1; i >= 0; i -= 1) {
    const notice = notices[i]
    if (!notice || notice.kind !== 'blocking' || notice.status !== 'open') continue
    if (deriveLiveNoticeControl(run, notice).kind !== 'none') {
      return notice
    }
  }
  return null
}

export function hasLiveBlockingNotice(run: TeamRunRecord): boolean {
  return findOpenBlockingNotice(run) !== null
}

export function hasTerminalNotice(run: TeamRunRecord): boolean {
  return (run.notices ?? []).some((n) => n.kind === 'completion' || n.kind === 'failure')
}

export function scrollToTeamNotice(noticeId: string): boolean {
  if (typeof document === 'undefined') return false
  const el = document.querySelector(`[data-team-notice-id="${noticeId}"]`)
  if (!el || typeof el.scrollIntoView !== 'function') return false
  el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  return true
}
