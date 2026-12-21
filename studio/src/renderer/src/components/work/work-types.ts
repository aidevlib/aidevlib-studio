export type WorkItemStatus = 'planning' | 'todo' | 'in_progress' | 'in_review' | 'done' | 'blocked'
export type BoardLaneStatus = 'planning' | 'todo' | 'in_progress' | 'in_review' | 'done'
export type WorkItemPriority = 'p0' | 'p1' | 'p2' | 'p3'
export type WorkItemKind = 'task' | 'feature' | 'bug'
export type BugSeverity = 'critical' | 'major' | 'minor' | 'trivial'

export interface ChangedFileStat {
  path: string
  additions: number
  deletions: number
}

export interface WorkItemMeta {
  // feature metadata
  release?: string
  specPath?: string
  // bug metadata
  severity?: BugSeverity | string
  reproSteps?: string
  errorLog?: string
  rootCause?: string
  // task metadata
  layer?: string
  sourceLine?: number
  // sync / workflow hints
  orphaned?: boolean
  blockedReason?: string
  requirementWorkItemId?: string
  isRequirementCard?: boolean
  // P2 triad task metadata
  dependsOn?: string[]
  smokeAcs?: string[]
  modifyFiles?: string[]
  createFiles?: string[]
  refFiles?: string[]
  outOfScope?: string
  basis?: string
  lastExecutionMode?: string
  planPreflightAt?: number
  [key: string]: unknown
}

export interface WorkItemStatusMeta {
  value: WorkItemStatus
  label: string
  description: string
  /** Muted semantic foreground color for icons and compact labels. */
  textClass: string
  /** Borderless subtle semantic zone tint (light 5%-8%, dark 10%-12%). */
  tintClass: string
  /** Subtle indicator dot fill class. */
  dotClass: string
  /** Whether this status corresponds to a primary Kanban column. */
  isBoardLane: boolean
}

export interface WorkItemPriorityMeta {
  value: WorkItemPriority
  code: 'P0' | 'P1' | 'P2' | 'P3'
  label: string
  shortLabel: string
  textClass: string
  tintClass: string
  rank: number
}

export interface WorkItemKindMeta {
  value: WorkItemKind
  label: string
  codePrefix: 'T' | 'F' | 'B'
  textClass: string
  tintClass: string
}

export const WORK_ITEM_STATUSES: Readonly<Record<WorkItemStatus, WorkItemStatusMeta>> = {
  planning: {
    value: 'planning',
    label: '待规划',
    description: '草案阶段，待拆解步骤与验收标准',
    textClass: 'text-[var(--text-tertiary)]',
    tintClass: 'bg-[var(--surface-pill)]',
    dotClass: 'bg-[var(--text-tertiary)]',
    isBoardLane: true
  },
  todo: {
    value: 'todo',
    label: '待实施',
    description: '范围明确，随时可交给 Agent 执行',
    textClass: 'text-[var(--text-secondary)]',
    tintClass: 'bg-[var(--surface-hover)]',
    dotClass: 'bg-[var(--text-secondary)]',
    isBoardLane: true
  },
  in_progress: {
    value: 'in_progress',
    label: '执行中',
    description: '正在开发或由 Agent 流式实施中',
    textClass: 'text-sky-600 dark:text-sky-400',
    tintClass: 'bg-sky-500/[0.07] dark:bg-sky-500/[0.12]',
    dotClass: 'bg-sky-500',
    isBoardLane: true
  },
  in_review: {
    value: 'in_review',
    label: '待验收',
    description: '改动已产出，等待 Diff 审查与确认',
    textClass: 'text-violet-600 dark:text-violet-400',
    tintClass: 'bg-violet-500/[0.07] dark:bg-violet-500/[0.12]',
    dotClass: 'bg-violet-500',
    isBoardLane: true
  },
  done: {
    value: 'done',
    label: '已完成',
    description: '验收通过并已闭环归档',
    textClass: 'text-emerald-600 dark:text-emerald-400',
    tintClass: 'bg-emerald-500/[0.07] dark:bg-emerald-500/[0.12]',
    dotClass: 'bg-emerald-500',
    isBoardLane: true
  },
  blocked: {
    value: 'blocked',
    label: '已阻塞',
    description: '因依赖、报错或审批受阻，需人工介入',
    textClass: 'text-rose-600 dark:text-rose-400',
    tintClass: 'bg-rose-500/[0.06] dark:bg-rose-500/[0.12]',
    dotClass: 'bg-rose-500',
    isBoardLane: false
  }
} as const

export const WORK_ITEM_STATUS_ORDER: readonly WorkItemStatus[] = [
  'planning',
  'todo',
  'in_progress',
  'in_review',
  'done',
  'blocked'
] as const

export const BOARD_LANE_STATUSES: readonly BoardLaneStatus[] = [
  'planning',
  'todo',
  'in_progress',
  'in_review',
  'done'
] as const

export const WORK_ITEM_PRIORITIES: Readonly<Record<WorkItemPriority, WorkItemPriorityMeta>> = {
  p0: {
    value: 'p0',
    code: 'P0',
    label: 'P0 紧急',
    shortLabel: '紧急',
    textClass: 'text-rose-600 dark:text-rose-400',
    tintClass: 'bg-rose-500/[0.07] dark:bg-rose-500/[0.12]',
    rank: 0
  },
  p1: {
    value: 'p1',
    code: 'P1',
    label: 'P1 高',
    shortLabel: '高',
    textClass: 'text-amber-600 dark:text-amber-400',
    tintClass: 'bg-amber-500/[0.07] dark:bg-amber-500/[0.12]',
    rank: 1
  },
  p2: {
    value: 'p2',
    code: 'P2',
    label: 'P2 中',
    shortLabel: '中',
    textClass: 'text-[var(--text-secondary)]',
    tintClass: 'bg-[var(--surface-pill)]',
    rank: 2
  },
  p3: {
    value: 'p3',
    code: 'P3',
    label: 'P3 低',
    shortLabel: '低',
    textClass: 'text-[var(--text-tertiary)]',
    tintClass: 'bg-[var(--surface-hover)]',
    rank: 3
  }
} as const

export const WORK_ITEM_PRIORITY_ORDER: readonly WorkItemPriority[] = [
  'p0',
  'p1',
  'p2',
  'p3'
] as const

export const WORK_ITEM_KINDS: Readonly<Record<WorkItemKind, WorkItemKindMeta>> = {
  task: {
    value: 'task',
    label: '任务',
    codePrefix: 'T',
    textClass: 'text-sky-600 dark:text-sky-400',
    tintClass: 'bg-sky-500/[0.07] dark:bg-sky-500/[0.12]'
  },
  feature: {
    value: 'feature',
    label: '功能',
    codePrefix: 'F',
    textClass: 'text-violet-600 dark:text-violet-400',
    tintClass: 'bg-violet-500/[0.07] dark:bg-violet-500/[0.12]'
  },
  bug: {
    value: 'bug',
    label: '缺陷',
    codePrefix: 'B',
    textClass: 'text-rose-600 dark:text-rose-400',
    tintClass: 'bg-rose-500/[0.07] dark:bg-rose-500/[0.12]'
  }
} as const

export const WORK_ITEM_KIND_ORDER: readonly WorkItemKind[] = ['task', 'feature', 'bug'] as const

export function isWorkItemStatus(value: string): value is WorkItemStatus {
  return Object.prototype.hasOwnProperty.call(WORK_ITEM_STATUSES, value)
}

export function isBoardLaneStatus(value: string): value is BoardLaneStatus {
  return isWorkItemStatus(value) && WORK_ITEM_STATUSES[value].isBoardLane
}

export function isWorkItemPriority(value: string): value is WorkItemPriority {
  return Object.prototype.hasOwnProperty.call(WORK_ITEM_PRIORITIES, value)
}

export function isWorkItemKind(value: string): value is WorkItemKind {
  return Object.prototype.hasOwnProperty.call(WORK_ITEM_KINDS, value)
}

export function normalizeWorkItemPriority(value: string): WorkItemPriority {
  const lowered = value.trim().toLowerCase()
  return isWorkItemPriority(lowered) ? lowered : 'p2'
}

export function getWorkItemStatusMeta(status: string): WorkItemStatusMeta {
  return isWorkItemStatus(status) ? WORK_ITEM_STATUSES[status] : WORK_ITEM_STATUSES.todo
}

export function getWorkItemPriorityMeta(priority: string): WorkItemPriorityMeta {
  return WORK_ITEM_PRIORITIES[normalizeWorkItemPriority(priority)]
}

export function getWorkItemKindMeta(kind: string): WorkItemKindMeta {
  return isWorkItemKind(kind) ? WORK_ITEM_KINDS[kind] : WORK_ITEM_KINDS.task
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Safely parses `work_items.meta_json` without throwing on empty or malformed JSON.
 */
export function parseWorkItemMeta(metaJson: string | null | undefined): WorkItemMeta {
  if (!metaJson || !metaJson.trim()) return {}

  let parsed: unknown
  try {
    parsed = JSON.parse(metaJson)
  } catch {
    return {}
  }

  if (!isPlainRecord(parsed)) return {}

  const result: WorkItemMeta = { ...parsed }

  const stringKeys = [
    'release',
    'specPath',
    'severity',
    'reproSteps',
    'errorLog',
    'rootCause',
    'layer',
    'blockedReason',
    'outOfScope',
    'basis',
    'lastExecutionMode'
  ] as const

  for (const key of stringKeys) {
    const raw = parsed[key]
    if (typeof raw === 'string') {
      result[key] = raw
    } else if (key in result) {
      delete result[key]
    }
  }

  const stringArrayKeys = ['dependsOn', 'smokeAcs', 'modifyFiles', 'createFiles', 'refFiles'] as const
  for (const key of stringArrayKeys) {
    const raw = parsed[key]
    if (Array.isArray(raw)) {
      const cleaned = raw.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      if (cleaned.length > 0) {
        result[key] = cleaned
      } else {
        delete result[key]
      }
    } else if (key in result) {
      delete result[key]
    }
  }

  if (typeof parsed.sourceLine === 'number' && Number.isFinite(parsed.sourceLine)) {
    result.sourceLine = Math.trunc(parsed.sourceLine)
  } else {
    delete result.sourceLine
  }

  if (typeof parsed.planPreflightAt === 'number' && Number.isFinite(parsed.planPreflightAt)) {
    result.planPreflightAt = Math.trunc(parsed.planPreflightAt)
  } else {
    delete result.planPreflightAt
  }

  if (typeof parsed.orphaned === 'boolean') {
    result.orphaned = parsed.orphaned
  } else {
    delete result.orphaned
  }

  return result
}

/**
 * Safely parses `work_items.changed_files_json` into normalized file diff statistics.
 */
export function parseChangedFiles(changedFilesJson: string | null | undefined): ChangedFileStat[] {
  if (!changedFilesJson || !changedFilesJson.trim()) return []

  let parsed: unknown
  try {
    parsed = JSON.parse(changedFilesJson)
  } catch {
    return []
  }

  if (!Array.isArray(parsed)) return []

  const items: ChangedFileStat[] = []
  for (const entry of parsed) {
    if (!isPlainRecord(entry)) continue
    if (typeof entry.path !== 'string') continue
    const trimmedPath = entry.path.trim()
    if (!trimmedPath) continue

    const additions =
      typeof entry.additions === 'number' && Number.isFinite(entry.additions)
        ? Math.max(0, Math.trunc(entry.additions))
        : 0
    const deletions =
      typeof entry.deletions === 'number' && Number.isFinite(entry.deletions)
        ? Math.max(0, Math.trunc(entry.deletions))
        : 0

    items.push({ path: trimmedPath, additions, deletions })
  }

  return items
}

/**
 * Safely parses `work_items.labels_json` into trimmed, deduplicated string labels.
 */
export function parseWorkItemLabels(labelsJson: string | null | undefined): string[] {
  if (!labelsJson || !labelsJson.trim()) return []

  let parsed: unknown
  try {
    parsed = JSON.parse(labelsJson)
  } catch {
    return []
  }

  if (!Array.isArray(parsed)) return []

  const seen = new Set<string>()
  const labels: string[] = []
  for (const entry of parsed) {
    if (typeof entry !== 'string') continue
    const normalized = entry.trim()
    if (!normalized || seen.has(normalized)) continue
    seen.add(normalized)
    labels.push(normalized)
  }

  return labels
}
