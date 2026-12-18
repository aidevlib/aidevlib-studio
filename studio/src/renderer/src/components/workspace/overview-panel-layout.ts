export const OVERVIEW_CARD_IDS = [
  'team',
  'context',
  'quota',
  'stats',
  'tokens',
  'navigation',
  'active_tasks',
  'commands',
  'work_items',
  'git_changes',
  'uploads'
] as const

export type OverviewCardId = (typeof OVERVIEW_CARD_IDS)[number]

export interface OverviewPanelLayout {
  order: OverviewCardId[]
  collapsed: Partial<Record<OverviewCardId, boolean>>
}

const OVERVIEW_LAYOUT_STORAGE_KEY = 'aidevlib.studio.overviewPanelLayout.v1'
const CARD_ID_SET: ReadonlySet<string> = new Set(OVERVIEW_CARD_IDS)

function isOverviewCardId(value: unknown): value is OverviewCardId {
  return typeof value === 'string' && CARD_ID_SET.has(value)
}

export function createDefaultOverviewPanelLayout(): OverviewPanelLayout {
  return {
    order: [...OVERVIEW_CARD_IDS],
    collapsed: {}
  }
}

export function normalizeCardOrder(raw: unknown): OverviewCardId[] {
  const result: OverviewCardId[] = []
  const seen = new Set<OverviewCardId>()

  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (isOverviewCardId(item) && !seen.has(item)) {
        seen.add(item)
        result.push(item)
      }
    }
  }

  for (const id of OVERVIEW_CARD_IDS) {
    if (!seen.has(id)) {
      seen.add(id)
      result.push(id)
    }
  }

  return result
}

export function normalizeCollapsedMap(raw: unknown): Partial<Record<OverviewCardId, boolean>> {
  const result: Partial<Record<OverviewCardId, boolean>> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return result
  }

  for (const [key, value] of Object.entries(raw)) {
    if (isOverviewCardId(key) && typeof value === 'boolean') {
      result[key] = value
    }
  }

  return result
}

export function reorderCardList(
  order: readonly OverviewCardId[],
  activeId: OverviewCardId,
  overId: OverviewCardId
): OverviewCardId[] {
  if (activeId === overId) return [...order]
  const fromIndex = order.indexOf(activeId)
  const toIndex = order.indexOf(overId)
  if (fromIndex < 0 || toIndex < 0) return [...order]

  const next = [...order]
  const [moved] = next.splice(fromIndex, 1)
  if (!moved) return [...order]
  next.splice(toIndex, 0, moved)
  return next
}

export function loadOverviewPanelLayout(
  storage?: Pick<Storage, 'getItem'> | null
): OverviewPanelLayout {
  try {
    const target =
      storage !== undefined ? storage : typeof window !== 'undefined' ? window.localStorage : null
    if (!target) return createDefaultOverviewPanelLayout()
    const raw = target.getItem(OVERVIEW_LAYOUT_STORAGE_KEY)
    if (!raw) return createDefaultOverviewPanelLayout()
    const parsed = JSON.parse(raw) as { order?: unknown; collapsed?: unknown } | null
    if (!parsed || typeof parsed !== 'object') return createDefaultOverviewPanelLayout()
    return {
      order: normalizeCardOrder(parsed.order),
      collapsed: normalizeCollapsedMap(parsed.collapsed)
    }
  } catch {
    return createDefaultOverviewPanelLayout()
  }
}

export function saveOverviewPanelLayout(
  layout: OverviewPanelLayout,
  storage?: Pick<Storage, 'setItem'> | null
): void {
  try {
    const target =
      storage !== undefined ? storage : typeof window !== 'undefined' ? window.localStorage : null
    if (!target) return
    target.setItem(OVERVIEW_LAYOUT_STORAGE_KEY, JSON.stringify(layout))
  } catch {
    // Ignore storage quota / private mode failures
  }
}

export function resetOverviewPanelLayout(
  storage?: Pick<Storage, 'removeItem'> | null
): OverviewPanelLayout {
  try {
    const target =
      storage !== undefined ? storage : typeof window !== 'undefined' ? window.localStorage : null
    target?.removeItem(OVERVIEW_LAYOUT_STORAGE_KEY)
  } catch {
    // Ignore storage access errors
  }
  return createDefaultOverviewPanelLayout()
}
