import type { ModelOption, PrototypeRecord, ThreadRecord } from '@aidevlib/agent-chat-engine'
import { isTeamInternalThreadRecord } from '@shared/team-thread-utils'

export type TimeBucketKey = 'today' | 'yesterday' | 'week' | 'older'

export interface ThreadTimeGroup {
  key: TimeBucketKey
  label: string
  threads: ThreadRecord[]
}

export interface PartitionedSidebarThreads {
  /** Project-bound threads (`projectId !== null`), grouped by projectId, sorted pinned-first then updatedAt DESC. */
  threadsByProject: Map<string, ThreadRecord[]>
  /** Pinned general threads (`projectId === null && pinned`), sorted updatedAt DESC. */
  pinnedGeneralThreads: ThreadRecord[]
  /** Unpinned general threads (`projectId === null && !pinned`), grouped by local time buckets (empty buckets omitted). */
  generalTimeGroups: ThreadTimeGroup[]
}

const MS_PER_DAY = 86_400_000

const BUCKET_META: ReadonlyArray<{ key: TimeBucketKey; label: string }> = [
  { key: 'today', label: '今天' },
  { key: 'yesterday', label: '昨天' },
  { key: 'week', label: '最近 7 天' },
  { key: 'older', label: '更早' }
]

function startOfLocalDay(timestamp: number): number {
  const date = new Date(timestamp)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

function localCalendarDayDiff(timestamp: number, now: number): number {
  const todayStart = startOfLocalDay(now)
  const targetStart = startOfLocalDay(timestamp)
  return Math.round((todayStart - targetStart) / MS_PER_DAY)
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

export function groupThreadsByTime(
  threads: readonly ThreadRecord[],
  now: number = Date.now()
): ThreadTimeGroup[] {
  const buckets: Record<TimeBucketKey, ThreadRecord[]> = {
    today: [],
    yesterday: [],
    week: [],
    older: []
  }

  for (const thread of threads) {
    const diffDays = localCalendarDayDiff(thread.updatedAt, now)
    if (diffDays <= 0) {
      buckets.today.push(thread)
    } else if (diffDays === 1) {
      buckets.yesterday.push(thread)
    } else if (diffDays < 7) {
      buckets.week.push(thread)
    } else {
      buckets.older.push(thread)
    }
  }

  const groups: ThreadTimeGroup[] = []
  for (const meta of BUCKET_META) {
    const list = buckets[meta.key]
    if (list.length === 0) continue
    list.sort((a, b) => b.updatedAt - a.updatedAt)
    groups.push({ key: meta.key, label: meta.label, threads: list })
  }

  return groups
}

export function formatRelativeThreadTime(timestamp: number, now: number = Date.now()): string {
  const diffDays = localCalendarDayDiff(timestamp, now)
  const targetDate = new Date(timestamp)

  if (diffDays <= 0) {
    return `${pad2(targetDate.getHours())}:${pad2(targetDate.getMinutes())}`
  }
  if (diffDays === 1) {
    return '昨天'
  }
  if (diffDays < 7) {
    return `${diffDays} 天前`
  }
  return `${pad2(targetDate.getMonth() + 1)}/${pad2(targetDate.getDate())}`
}

export type ProjectSidebarEntry =
  | { kind: 'prototype'; prototype: PrototypeRecord }
  | { kind: 'thread'; thread: ThreadRecord }

/**
 * Internal sub-threads spawned by Prototype Studio or /team / /dev multi-agent workers
 * should never clutter the outer sidebar or search lists — their live status rolls up into
 * the parent Prototype row or the parent chat thread row.
 */
export function isHiddenInternalSidebarThread(
  thread: ThreadRecord,
  teamInternalThreadIds?: ReadonlySet<string>
): boolean {
  if (thread.threadKind === 'prototype') return true
  return isTeamInternalThreadRecord(thread, teamInternalThreadIds)
}

/**
 * Merges a project's 1:1 Prototype records and non-internal chat threads into a clean
 * sidebar list (pinned chats first, then prototypes & chats sorted by updatedAt DESC).
 */
export function buildProjectSidebarEntries(
  prototypes: readonly PrototypeRecord[],
  projectThreads: readonly ThreadRecord[],
  teamInternalThreadIds?: ReadonlySet<string>
): ProjectSidebarEntry[] {
  const entries: ProjectSidebarEntry[] = [
    ...prototypes.map((prototype): ProjectSidebarEntry => ({ kind: 'prototype', prototype })),
    ...projectThreads
      .filter((thread) => !isHiddenInternalSidebarThread(thread, teamInternalThreadIds))
      .map((thread): ProjectSidebarEntry => ({ kind: 'thread', thread }))
  ]
  entries.sort((a, b) => {
    const aPinned = a.kind === 'thread' && a.thread.pinned ? 1 : 0
    const bPinned = b.kind === 'thread' && b.thread.pinned ? 1 : 0
    if (aPinned !== bPinned) return bPinned - aPinned
    const aTime = a.kind === 'prototype' ? a.prototype.updatedAt : a.thread.updatedAt
    const bTime = b.kind === 'prototype' ? b.prototype.updatedAt : b.thread.updatedAt
    return bTime - aTime
  })
  return entries
}

/**
 * Strictly partitions regular threads into mutually exclusive buckets so Project Chats
 * (`projectId !== null`) appear ONLY under their parent project and General Chats
 * (`projectId === null`) appear ONLY under Pinned / Today / Yesterday / Last 7 days / Older.
 *
 * Internal `threadKind === 'prototype'` and multi-role team sub-sessions are excluded here.
 */
export function partitionSidebarThreads(
  threads: readonly ThreadRecord[],
  now: number = Date.now(),
  teamInternalThreadIds?: ReadonlySet<string>
): PartitionedSidebarThreads {
  const threadsByProject = new Map<string, ThreadRecord[]>()
  const pinnedGeneralThreads: ThreadRecord[] = []
  const unpinnedGeneralThreads: ThreadRecord[] = []

  for (const thread of threads) {
    if (isHiddenInternalSidebarThread(thread, teamInternalThreadIds)) continue
    if (thread.projectId !== null) {
      const list = threadsByProject.get(thread.projectId) ?? []
      list.push(thread)
      threadsByProject.set(thread.projectId, list)
    } else if (thread.pinned) {
      pinnedGeneralThreads.push(thread)
    } else {
      unpinnedGeneralThreads.push(thread)
    }
  }

  for (const list of threadsByProject.values()) {
    list.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
  }
  pinnedGeneralThreads.sort((a, b) => b.updatedAt - a.updatedAt)

  return {
    threadsByProject,
    pinnedGeneralThreads,
    generalTimeGroups: groupThreadsByTime(unpinnedGeneralThreads, now)
  }
}

export function formatRememberedModelLabel(
  providerName: string,
  modelId: string | null | undefined,
  models?: readonly ModelOption[]
): string {
  if (!modelId) return providerName
  const matched = models?.find((m) => m.id === modelId)
  const displayModel = matched?.label?.trim() || modelId
  return `${providerName} · ${displayModel}`
}
