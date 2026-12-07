import type {
  WorkItemPriority,
  WorkItemRecord,
  WorkItemStatus
} from '@aidevlib/agent-chat-engine'
import {
  parseWorkItemMeta,
  type BugSeverity
} from '@/components/work/work-types'

export type TrackerTab = 'feature' | 'bug'

export interface TrackerFilters {
  search: string
  status: WorkItemStatus | 'all'
  priority: WorkItemPriority | 'all'
  moduleTag: string
}

export const UNGROUPED_MODULE_VALUE = '__ungrouped__'
export const UNGROUPED_MODULE_LABEL = '未分类模块'

export const DEFAULT_TRACKER_FILTERS: TrackerFilters = {
  search: '',
  status: 'all',
  priority: 'all',
  moduleTag: 'all'
}

export interface FeatureMetrics {
  total: number
  activeOrReview: number
  done: number
  completionPct: number
  moduleCount: number
}

export interface BugMetrics {
  openCount: number
  highPriorityOpen: number
  fixingOrReview: number
  resolvedCount: number
}

export interface FeatureModuleGroup {
  key: string
  label: string
  isUngrouped: boolean
  items: WorkItemRecord[]
  doneCount: number
  totalCount: number
  completionPct: number
}

export interface BugExcerpt {
  kind: 'error' | 'repro' | 'root_cause' | 'desc'
  text: string
}

export interface BugSeverityMeta {
  value: BugSeverity
  label: string
  shortLabel: string
  textClass: string
  tintClass: string
}

export const BUG_SEVERITY_OPTIONS: readonly BugSeverityMeta[] = [
  {
    value: 'critical',
    label: '严重 (Critical)',
    shortLabel: '严重',
    textClass: 'text-rose-600 dark:text-rose-400',
    tintClass: 'bg-rose-500/[0.07] dark:bg-rose-500/[0.12]'
  },
  {
    value: 'major',
    label: '主要 (Major)',
    shortLabel: '主要',
    textClass: 'text-amber-600 dark:text-amber-400',
    tintClass: 'bg-amber-500/[0.07] dark:bg-amber-500/[0.12]'
  },
  {
    value: 'minor',
    label: '次要 (Minor)',
    shortLabel: '次要',
    textClass: 'text-[var(--text-secondary)]',
    tintClass: 'bg-[var(--surface-pill)]'
  },
  {
    value: 'trivial',
    label: '轻微 (Trivial)',
    shortLabel: '轻微',
    textClass: 'text-[var(--text-tertiary)]',
    tintClass: 'bg-[var(--surface-hover)]'
  }
] as const

export function getBugSeverityMeta(severity: string | undefined): BugSeverityMeta | null {
  if (!severity) return null
  const normalized = severity.trim().toLowerCase()
  return BUG_SEVERITY_OPTIONS.find((opt) => opt.value === normalized) ?? null
}

export function hasActiveFilters(filters: TrackerFilters): boolean {
  return (
    filters.search.trim().length > 0 ||
    filters.status !== 'all' ||
    filters.priority !== 'all' ||
    filters.moduleTag !== 'all'
  )
}

export function deriveModuleTags(items: readonly WorkItemRecord[]): {
  tags: string[]
  hasUngrouped: boolean
} {
  const tagSet = new Set<string>()
  let hasUngrouped = false

  for (const item of items) {
    const trimmed = item.moduleTag.trim()
    if (trimmed) {
      tagSet.add(trimmed)
    } else {
      hasUngrouped = true
    }
  }

  const tags = Array.from(tagSet).sort((a, b) => a.localeCompare(b, 'zh-CN'))
  return { tags, hasUngrouped }
}

export function filterTrackerItems(
  items: readonly WorkItemRecord[],
  filters: TrackerFilters
): WorkItemRecord[] {
  const query = filters.search.trim().toLowerCase()

  return items.filter((item) => {
    if (filters.status !== 'all' && item.status !== filters.status) {
      return false
    }
    if (filters.priority !== 'all' && item.priority !== filters.priority) {
      return false
    }
    if (filters.moduleTag !== 'all') {
      const trimmedTag = item.moduleTag.trim()
      if (filters.moduleTag === UNGROUPED_MODULE_VALUE) {
        if (trimmedTag.length > 0) return false
      } else if (trimmedTag !== filters.moduleTag) {
        return false
      }
    }

    if (!query) return true

    if (
      item.code.toLowerCase().includes(query) ||
      item.title.toLowerCase().includes(query) ||
      item.moduleTag.toLowerCase().includes(query) ||
      item.descriptionMd.toLowerCase().includes(query)
    ) {
      return true
    }

    const meta = parseWorkItemMeta(item.metaJson)
    return Boolean(
      meta.errorLog?.toLowerCase().includes(query) ||
        meta.reproSteps?.toLowerCase().includes(query) ||
        meta.rootCause?.toLowerCase().includes(query) ||
        meta.release?.toLowerCase().includes(query) ||
        meta.specPath?.toLowerCase().includes(query)
    )
  })
}

export function computeFeatureMetrics(features: readonly WorkItemRecord[]): FeatureMetrics {
  let activeOrReview = 0
  let done = 0
  const modules = new Set<string>()

  for (const item of features) {
    if (item.status === 'in_progress' || item.status === 'in_review') {
      activeOrReview += 1
    } else if (item.status === 'done') {
      done += 1
    }
    const mod = item.moduleTag.trim()
    if (mod) {
      modules.add(mod)
    }
  }

  const total = features.length
  const completionPct = total > 0 ? Math.round((done / total) * 100) : 0

  return {
    total,
    activeOrReview,
    done,
    completionPct,
    moduleCount: modules.size
  }
}

export function computeBugMetrics(bugs: readonly WorkItemRecord[]): BugMetrics {
  let openCount = 0
  let highPriorityOpen = 0
  let fixingOrReview = 0
  let resolvedCount = 0

  for (const item of bugs) {
    if (item.status === 'done') {
      resolvedCount += 1
      continue
    }
    openCount += 1
    if (item.priority === 'p0' || item.priority === 'p1') {
      highPriorityOpen += 1
    }
    if (item.status === 'in_progress' || item.status === 'in_review') {
      fixingOrReview += 1
    }
  }

  return {
    openCount,
    highPriorityOpen,
    fixingOrReview,
    resolvedCount
  }
}

export function groupFeaturesByModule(
  features: readonly WorkItemRecord[]
): FeatureModuleGroup[] {
  const buckets = new Map<string, WorkItemRecord[]>()

  for (const item of features) {
    const trimmed = item.moduleTag.trim()
    const key = trimmed || UNGROUPED_MODULE_VALUE
    const list = buckets.get(key)
    if (list) {
      list.push(item)
    } else {
      buckets.set(key, [item])
    }
  }

  const sortedKeys = Array.from(buckets.keys()).sort((a, b) => {
    if (a === UNGROUPED_MODULE_VALUE) return 1
    if (b === UNGROUPED_MODULE_VALUE) return -1
    return a.localeCompare(b, 'zh-CN')
  })

  return sortedKeys.map((key) => {
    const items = buckets.get(key) ?? []
    const isUngrouped = key === UNGROUPED_MODULE_VALUE
    const doneCount = items.filter((item) => item.status === 'done').length
    const totalCount = items.length
    const completionPct = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0

    return {
      key,
      label: isUngrouped ? UNGROUPED_MODULE_LABEL : key,
      isUngrouped,
      items,
      doneCount,
      totalCount,
      completionPct
    }
  })
}

function firstMeaningfulLine(raw: string | undefined): string | null {
  if (!raw) return null
  const lines = raw.split(/\r?\n/)
  for (const line of lines) {
    const cleaned = line
      .trim()
      .replace(/^#{1,6}\s+/, '')
      .replace(/^[-*+]\s+/, '')
      .replace(/^>\s+/, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (cleaned.length > 0) {
      return cleaned
    }
  }
  return null
}

export function extractBugExcerpt(item: WorkItemRecord): BugExcerpt | null {
  const meta = parseWorkItemMeta(item.metaJson)

  const errorLine = firstMeaningfulLine(meta.errorLog)
  if (errorLine) {
    return { kind: 'error', text: errorLine }
  }

  const reproLine = firstMeaningfulLine(meta.reproSteps)
  if (reproLine) {
    return { kind: 'repro', text: reproLine }
  }

  const rootCauseLine = firstMeaningfulLine(meta.rootCause)
  if (rootCauseLine) {
    return { kind: 'root_cause', text: rootCauseLine }
  }

  const descLine = firstMeaningfulLine(item.descriptionMd)
  if (descLine) {
    return { kind: 'desc', text: descLine }
  }

  return null
}

export function formatShortCommit(hash: string | null | undefined): string | null {
  if (!hash) return null
  const trimmed = hash.trim()
  return trimmed.length > 0 ? trimmed.slice(0, 7) : null
}
