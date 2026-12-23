import type { SubagentMeta, SubagentRunStatus, TurnItemStatus } from './types.js'

const TERMINAL: ReadonlySet<SubagentRunStatus> = new Set([
  'completed',
  'failed',
  'stopped',
  'interrupted'
])

export function isSubagentSettled(status: SubagentRunStatus | undefined): boolean {
  return status !== undefined && TERMINAL.has(status)
}

/**
 * Merge a provider patch into a subagent's state. Fields a patch omits keep their value
 * (so the last tool / summary stay visible between frames), and a settled subagent never
 * goes back to running from a late frame. A later terminal verdict may still replace an
 * earlier one (e.g. task_notification after a provisional task_updated).
 */
export function mergeSubagentPatch(
  current: SubagentMeta,
  patch: Partial<SubagentMeta>
): SubagentMeta {
  const next: SubagentMeta = { ...current }
  for (const [key, value] of Object.entries(patch) as Array<[keyof SubagentMeta, unknown]>) {
    if (value === undefined) continue
    ;(next as unknown as Record<string, unknown>)[key] = value
  }
  const isResumed =
    patch.status === 'running' &&
    patch.resumedAt !== undefined &&
    patch.resumedAt !== current.resumedAt
  if (isSubagentSettled(current.status) && !isSubagentSettled(next.status)) {
    if (isResumed) {
      next.endReason = undefined
    } else {
      next.status = current.status
    }
  }
  return next
}

/** Turn-item status that mirrors the subagent (not its spawning tool call, which may return early). */
export function subagentItemStatus(subagent: SubagentMeta): TurnItemStatus {
  switch (subagent.status) {
    case 'running':
      return 'running'
    case 'completed':
      return 'completed'
    case 'failed':
      return 'error'
    case 'stopped':
    case 'interrupted':
      return 'cancelled'
  }
}

/**
 * The spawning tool call returned. Without provider task frames (older CLIs never send
 * `task_started`) that return is the only ending we will ever see for a foreground subagent,
 * so settle on it; otherwise the task frames own the verdict.
 */
export function settleSubagentOnSpawnResult(
  subagent: SubagentMeta,
  spawnStatus: 'completed' | 'error'
): SubagentMeta {
  if (isSubagentSettled(subagent.status) || subagent.taskId || subagent.isBackgrounded) {
    return subagent
  }
  return { ...subagent, status: spawnStatus === 'error' ? 'failed' : 'completed' }
}

/**
 * The provider session for this turn is gone. A subagent still running can no longer report
 * back: a foreground one whose spawn call returned is taken at its word, anything else is
 * marked interrupted (never "completed").
 */
export function settleSubagentAtRunEnd(
  subagent: SubagentMeta,
  context: { spawnStatus?: 'completed' | 'error'; userStopped: boolean }
): SubagentMeta {
  if (isSubagentSettled(subagent.status)) return subagent
  if (!subagent.isBackgrounded && context.spawnStatus) {
    return { ...subagent, status: context.spawnStatus === 'error' ? 'failed' : 'completed' }
  }
  return {
    ...subagent,
    status: 'interrupted',
    endReason: context.userStopped
      ? '本轮对话被停止，子代理随之结束'
      : '本轮对话结束时子代理仍在运行，未能拿到它的结果'
  }
}
