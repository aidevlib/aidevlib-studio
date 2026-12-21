import type { ThreadRecord } from '@aidevlib/agent-chat-engine'
import type { TeamRunRecord } from './ipc-contract'

/**
 * Title prefixes produced by legacy `/team`, `/dev`, triad, and lead-blocker
 * internal sub-threads before `threadKind: 'team_worker'` was introduced.
 */
export const LEGACY_TEAM_INTERNAL_TITLE_PREFIXES: readonly string[] = [
  'Team 规划 · ',
  'Team · ',
  '/dev ',
  '三角色闭环 · ',
  '主控处理 · '
]

export function isLegacyTeamInternalTitle(title: string): boolean {
  return LEGACY_TEAM_INTERNAL_TITLE_PREFIXES.some((prefix) => title.startsWith(prefix))
}

function addIfInternal(
  into: Set<string>,
  candidate: string | null | undefined,
  sourceThreadId: string | null
): void {
  if (!candidate || candidate === sourceThreadId) return
  into.add(candidate)
}

/**
 * Collects every internal role sub-thread ID owned by a `TeamRunRecord`,
 * strictly excluding `run.sourceThreadId`.
 */
export function collectRunInternalThreadIds(
  run: TeamRunRecord,
  into: Set<string> = new Set()
): Set<string> {
  const sourceId = run.sourceThreadId
  addIfInternal(into, run.coordinatorThreadId, sourceId)
  addIfInternal(into, run.guidedPlannerThreadId, sourceId)
  addIfInternal(into, run.guidedTestCases?.threadId, sourceId)
  for (const step of run.steps) {
    addIfInternal(into, step.threadId, sourceId)
  }
  if (run.roleThreads) {
    for (const tid of Object.values(run.roleThreads)) {
      addIfInternal(into, tid, sourceId)
    }
  }
  if (run.roleThreadHistory) {
    for (const list of Object.values(run.roleThreadHistory)) {
      for (const tid of list) {
        addIfInternal(into, tid, sourceId)
      }
    }
  }
  if (run.leadThreadByUnit) {
    for (const tid of Object.values(run.leadThreadByUnit)) {
      addIfInternal(into, tid, sourceId)
    }
  }
  return into
}

export function collectAllTeamInternalThreadIds(runs: Iterable<TeamRunRecord>): Set<string> {
  const ids = new Set<string>()
  for (const run of runs) {
    collectRunInternalThreadIds(run, ids)
  }
  return ids
}

/**
 * Fast allocation-free check whether `threadId` is an internal role sub-thread
 * belonging to `run` (never the outer `run.sourceThreadId`).
 */
export function isTeamRunInternalThread(run: TeamRunRecord, threadId: string): boolean {
  if (!threadId || threadId === run.sourceThreadId) return false
  if (
    run.coordinatorThreadId === threadId ||
    run.guidedPlannerThreadId === threadId ||
    run.guidedTestCases?.threadId === threadId ||
    run.steps.some((step) => step.threadId === threadId)
  ) {
    return true
  }
  if (run.roleThreads && Object.values(run.roleThreads).includes(threadId)) {
    return true
  }
  if (
    run.roleThreadHistory &&
    Object.values(run.roleThreadHistory).some((list) => list.includes(threadId))
  ) {
    return true
  }
  if (run.leadThreadByUnit && Object.values(run.leadThreadByUnit).includes(threadId)) {
    return true
  }
  return false
}

/**
 * Whether `threadId` is either the parent source conversation or any internal
 * role sub-thread associated with `run`.
 */
export function isThreadLinkedToTeamRun(run: TeamRunRecord, threadId: string): boolean {
  return Boolean(threadId) && (run.sourceThreadId === threadId || isTeamRunInternalThread(run, threadId))
}

/**
 * Resolves the most recently updated parent `sourceThreadId` that owns an
 * internal role sub-thread.
 */
export function findParentSourceThreadId(
  runs: Iterable<TeamRunRecord>,
  threadId: string
): string | null {
  if (!threadId) return null
  let bestSourceId: string | null = null
  let bestUpdatedAt = -Infinity
  for (const run of runs) {
    if (!run.sourceThreadId || run.sourceThreadId === threadId) continue
    if (!isTeamRunInternalThread(run, threadId)) continue
    if (run.updatedAt >= bestUpdatedAt) {
      bestUpdatedAt = run.updatedAt
      bestSourceId = run.sourceThreadId
    }
  }
  return bestSourceId
}

/**
 * Single source of truth for classifying a `ThreadRecord` as an internal
 * multi-role worker thread that must be hidden from top-level sidebar/search
 * lists and suppressed from outer unread/badge alerts.
 */
export function isTeamInternalThreadRecord(
  thread: Pick<ThreadRecord, 'id' | 'threadKind' | 'title'>,
  teamInternalThreadIds?: ReadonlySet<string>
): boolean {
  if (thread.threadKind === 'team_worker') return true
  if (teamInternalThreadIds?.has(thread.id)) return true
  if (thread.threadKind === 'task_exec' && isLegacyTeamInternalTitle(thread.title)) {
    return true
  }
  return false
}
