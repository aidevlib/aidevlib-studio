import type {
  MilestoneStatus,
  SpecPackageStage,
  SpecRoleSignoff,
  SpecRoleSignoffStatus
} from '@aidevlib/agent-chat-engine'

export const MILESTONE_STATUS_ORDER: readonly MilestoneStatus[] = [
  'planned',
  'active',
  'at_risk',
  'completed',
  'archived'
]

export const MILESTONE_STATUS_META: Readonly<
  Record<
    MilestoneStatus,
    {
      label: string
      pillClass: string
      dotClass: string
    }
  >
> = {
  planned: {
    label: '规划中',
    pillClass: 'bg-[var(--surface-pill)] text-[var(--text-secondary)]',
    dotClass: 'bg-[var(--text-tertiary)]'
  },
  active: {
    label: '进行中',
    pillClass: 'bg-sky-500/[0.10] text-sky-700 dark:bg-sky-500/[0.16] dark:text-sky-300',
    dotClass: 'bg-sky-500'
  },
  at_risk: {
    label: '有风险',
    pillClass: 'bg-amber-500/[0.12] text-amber-700 dark:bg-amber-500/[0.18] dark:text-amber-300',
    dotClass: 'bg-amber-500'
  },
  completed: {
    label: '已完成',
    pillClass:
      'bg-emerald-500/[0.10] text-emerald-700 dark:bg-emerald-500/[0.16] dark:text-emerald-300',
    dotClass: 'bg-emerald-500'
  },
  archived: {
    label: '已归档',
    pillClass: 'bg-[var(--surface-pill)] text-[var(--text-tertiary)]',
    dotClass: 'bg-[var(--text-tertiary)]/60'
  }
}

export const SPEC_STAGE_ORDER: readonly SpecPackageStage[] = [
  'proposal',
  'spec',
  'plan',
  'implementing',
  'testing',
  'archived'
]

export const SPEC_STAGE_META: Readonly<
  Record<
    SpecPackageStage,
    {
      label: string
      shortLabel: string
      pillClass: string
    }
  >
> = {
  proposal: {
    label: '立项',
    shortLabel: '立项',
    pillClass: 'bg-[var(--surface-pill)] text-[var(--text-secondary)]'
  },
  spec: {
    label: '规格',
    shortLabel: '规格',
    pillClass: 'bg-sky-500/[0.10] text-sky-700 dark:bg-sky-500/[0.16] dark:text-sky-300'
  },
  plan: {
    label: '实施',
    shortLabel: '实施',
    pillClass: 'bg-indigo-500/[0.10] text-indigo-700 dark:bg-indigo-500/[0.16] dark:text-indigo-300'
  },
  implementing: {
    label: '研发',
    shortLabel: '研发',
    pillClass: 'bg-amber-500/[0.10] text-amber-700 dark:bg-amber-500/[0.16] dark:text-amber-300'
  },
  testing: {
    label: '测试',
    shortLabel: '测试',
    pillClass: 'bg-violet-500/[0.10] text-violet-700 dark:bg-violet-500/[0.16] dark:text-violet-300'
  },
  archived: {
    label: '归档',
    shortLabel: '归档',
    pillClass:
      'bg-emerald-500/[0.10] text-emerald-700 dark:bg-emerald-500/[0.16] dark:text-emerald-300'
  }
}

export const SIGNOFF_STATUS_META: Readonly<
  Record<
    SpecRoleSignoffStatus,
    {
      label: string
      pillClass: string
    }
  >
> = {
  pending: {
    label: '待签收',
    pillClass: 'bg-[var(--surface-pill)] text-[var(--text-secondary)]'
  },
  approved: {
    label: '已通过',
    pillClass:
      'bg-emerald-500/[0.10] text-emerald-700 dark:bg-emerald-500/[0.16] dark:text-emerald-300'
  },
  changes_requested: {
    label: '需修改',
    pillClass: 'bg-rose-500/[0.10] text-rose-700 dark:bg-rose-500/[0.16] dark:text-rose-300'
  }
}

export function parseStageGates(stageGatesJson: string): SpecPackageStage[] {
  try {
    const parsed = JSON.parse(stageGatesJson)
    if (!Array.isArray(parsed)) return []
    const valid = new Set<string>(SPEC_STAGE_ORDER)
    return parsed.filter((item): item is SpecPackageStage => typeof item === 'string' && valid.has(item))
  } catch {
    return []
  }
}

export function parseRoleSignoffs(roleSignoffsJson: string): SpecRoleSignoff[] {
  try {
    const parsed = JSON.parse(roleSignoffsJson)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is SpecRoleSignoff =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as SpecRoleSignoff).roleId === 'string' &&
        typeof (item as SpecRoleSignoff).status === 'string'
    )
  } catch {
    return []
  }
}

export function formatDateShort(ts: number | null | undefined): string {
  if (!ts || !Number.isFinite(ts)) return '未排期'
  const date = new Date(ts)
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function formatRelativeTimeShort(ts: number | null | undefined): string {
  if (!ts || !Number.isFinite(ts)) return ''
  const diffMs = Date.now() - ts
  const mins = Math.floor(diffMs / 60000)
  if (mins < 1) return '刚刚'
  if (mins < 60) return `${mins} 分钟前`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.floor(hours / 24)
  if (days < 14) return `${days} 天前`
  return formatDateShort(ts)
}

export function timestampToDateInput(ts: number | null | undefined): string {
  if (!ts || !Number.isFinite(ts)) return ''
  const date = new Date(ts)
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function dateInputToTimestamp(value: string): number | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  const parts = trimmed.split('-').map((n) => Number.parseInt(n, 10))
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null
  const [year, month, day] = parts
  const ts = new Date(year, month - 1, day, 12, 0, 0, 0).getTime()
  return Number.isFinite(ts) ? ts : null
}
