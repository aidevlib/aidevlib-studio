import { describe, expect, it } from 'vitest'
import {
  OVERVIEW_CARD_IDS,
  createDefaultOverviewPanelLayout,
  loadOverviewPanelLayout,
  normalizeCardOrder,
  normalizeCollapsedMap,
  reorderCardList,
  resetOverviewPanelLayout,
  saveOverviewPanelLayout
} from '../overview-panel-layout'

function createMemoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear() {
      map.clear()
    },
    getItem(key: string) {
      return map.get(key) ?? null
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null
    },
    removeItem(key: string) {
      map.delete(key)
    },
    setItem(key: string, value: string) {
      map.set(key, value)
    }
  }
}

describe('normalizeCardOrder', () => {
  it('deduplicates, drops unknown ids, and appends missing canonical ids', () => {
    const order = normalizeCardOrder([
      'uploads',
      'unknown_card',
      'context',
      'uploads',
      42,
      'navigation'
    ])
    expect(order.slice(0, 3)).toEqual(['uploads', 'context', 'navigation'])
    expect(order).toContain('quota')
    expect(order).toHaveLength(OVERVIEW_CARD_IDS.length)
    expect(new Set(order).size).toBe(OVERVIEW_CARD_IDS.length)
  })

  it('returns canonical order for non-array input', () => {
    expect(normalizeCardOrder(null)).toEqual([...OVERVIEW_CARD_IDS])
    expect(normalizeCardOrder({ a: 1 })).toEqual([...OVERVIEW_CARD_IDS])
  })
})

describe('normalizeCollapsedMap', () => {
  it('keeps only boolean entries for valid card ids', () => {
    expect(
      normalizeCollapsedMap({
        context: true,
        stats: false,
        tokens: 'yes',
        unknown: true
      })
    ).toEqual({
      context: true,
      stats: false
    })
  })
})

describe('reorderCardList', () => {
  it('moves cards forward and backward cleanly, including non-adjacent cards', () => {
    const base = [...OVERVIEW_CARD_IDS]
    const movedForward = reorderCardList(base, 'team', 'navigation')
    expect(movedForward.indexOf('team')).toBe(base.indexOf('navigation'))
    expect(movedForward[0]).toBe('context')

    const movedBackward = reorderCardList(movedForward, 'uploads', 'context')
    expect(movedBackward[0]).toBe('uploads')
    expect(movedBackward[1]).toBe('context')
  })

  it('returns a copy unchanged when activeId equals overId or ids are invalid', () => {
    const base = [...OVERVIEW_CARD_IDS]
    expect(reorderCardList(base, 'context', 'context')).toEqual(base)
    expect(reorderCardList(base, 'context', 'missing' as never)).toEqual(base)
  })
})

describe('overview panel layout persistence', () => {
  it('saves, loads, falls back on malformed JSON, and resets cleanly', () => {
    const storage = createMemoryStorage()
    expect(loadOverviewPanelLayout(storage)).toEqual(createDefaultOverviewPanelLayout())

    const custom = {
      order: reorderCardList([...OVERVIEW_CARD_IDS], 'uploads', 'team'),
      collapsed: { context: true, quota: true, stats: true }
    }
    saveOverviewPanelLayout(custom, storage)
    expect(loadOverviewPanelLayout(storage)).toEqual(custom)

    storage.setItem('aidevlib.studio.overviewPanelLayout.v1', '{bad-json')
    expect(loadOverviewPanelLayout(storage)).toEqual(createDefaultOverviewPanelLayout())

    saveOverviewPanelLayout(custom, storage)
    const reset = resetOverviewPanelLayout(storage)
    expect(reset).toEqual(createDefaultOverviewPanelLayout())
    expect(loadOverviewPanelLayout(storage)).toEqual(createDefaultOverviewPanelLayout())
  })
})
