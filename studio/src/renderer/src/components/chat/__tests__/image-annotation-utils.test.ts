import { describe, expect, it } from 'vitest'
import {
  clamp01,
  formatAnnotationPromptText,
  normalizeAnnotationRect,
  reindexAnnotations,
  type ImageAnnotation
} from '../image-annotation-utils'

describe('image-annotation-utils', () => {
  it('clamps normalized coordinates to [0, 1]', () => {
    expect(clamp01(-0.2)).toBe(0)
    expect(clamp01(1.8)).toBe(1)
    expect(clamp01(0.45)).toBe(0.45)
    expect(clamp01(Number.NaN)).toBe(0)
  })

  it('normalizes drag rectangles across all drag directions', () => {
    const diag = normalizeAnnotationRect({ x: 0.7, y: 0.8 }, { x: 0.2, y: 0.3 })
    expect(diag.x).toBeCloseTo(0.2)
    expect(diag.y).toBeCloseTo(0.3)
    expect(diag.width).toBeCloseTo(0.5)
    expect(diag.height).toBeCloseTo(0.5)
    expect(normalizeAnnotationRect({ x: -0.5, y: 1.5 }, { x: 0.5, y: 0.5 })).toEqual({
      x: 0,
      y: 0.5,
      width: 0.5,
      height: 0.5
    })
  })

  it('reindexes annotations sequentially starting at 1', () => {
    const items: ImageAnnotation[] = [
      { id: 'a', index: 3, kind: 'pin', x: 0.1, y: 0.2, note: 'First' },
      { id: 'b', index: 7, kind: 'rect', x: 0.2, y: 0.2, width: 0.3, height: 0.3, note: 'Second' }
    ]
    expect(reindexAnnotations(items).map((item) => item.index)).toEqual([1, 2])
  })

  it('formats numbered annotation prompt text for composer injection', () => {
    expect(formatAnnotationPromptText('mock.png', [])).toBe('')
    const text = formatAnnotationPromptText('screenshot.png', [
      { id: '1', index: 1, kind: 'pin', x: 0.2, y: 0.2, note: '把按钮间距改宽一些' },
      { id: '2', index: 2, kind: 'rect', x: 0.4, y: 0.5, width: 0.3, height: 0.2, note: '' }
    ])
    expect(text).toBe(
      '图片批注（screenshot.png）：\n- #1 [图钉] 把按钮间距改宽一些\n- #2 [框选] （请查看此处标注位置）'
    )
  })
})
