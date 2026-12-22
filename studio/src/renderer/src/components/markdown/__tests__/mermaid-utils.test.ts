import { describe, expect, it } from 'vitest'
import {
  computeInlineMermaidStyle,
  extractSvgNaturalSize,
  namespaceSvgIds
} from '../mermaid-utils'

describe('mermaid-utils', () => {
  it('extracts natural SVG size from viewBox first, falling back to numeric width/height', () => {
    expect(
      extractSvgNaturalSize(
        '<svg id="m1" width="100%" viewBox="0 0 1240.5 480" xmlns="http://www.w3.org/2000/svg"></svg>'
      )
    ).toEqual({ width: 1240.5, height: 480 })

    expect(
      extractSvgNaturalSize('<svg width="800px" height="320"></svg>')
    ).toEqual({ width: 800, height: 320 })

    expect(extractSvgNaturalSize('<svg width="100%" height="100%"></svg>')).toBeNull()
    expect(extractSvgNaturalSize('<div>not svg</div>')).toBeNull()
  })

  it('computes readable inline min/max widths for narrow, medium, and wide diagrams', () => {
    expect(computeInlineMermaidStyle(null)).toEqual({})
    expect(computeInlineMermaidStyle({ width: 360, height: 220 })).toEqual({
      minWidth: '360px',
      maxWidth: '360px'
    })
    expect(computeInlineMermaidStyle({ width: 700, height: 300 })).toEqual({
      minWidth: '520px',
      maxWidth: '700px'
    })
    expect(computeInlineMermaidStyle({ width: 1600, height: 600 })).toEqual({
      minWidth: '1152px',
      maxWidth: '1600px'
    })
  })

  it('namespaces internal SVG IDs and references without touching external links', () => {
    const svg = [
      '<svg id="graph-1">',
      '<defs><marker id="arrow"><path d="M0,0 L10,5 L0,10"/></marker></defs>',
      '<path marker-end="url(#arrow)" />',
      '<use href="#arrow" xlink:href="#arrow" />',
      '<a href="#external-section">link</a>',
      '</svg>'
    ].join('')
    const namespaced = namespaceSvgIds(svg, 'lb')
    expect(namespaced).toContain('id="graph-1-lb"')
    expect(namespaced).toContain('id="arrow-lb"')
    expect(namespaced).toContain('url(#arrow-lb)')
    expect(namespaced).toContain('href="#arrow-lb"')
    expect(namespaced).toContain('xlink:href="#arrow-lb"')
    expect(namespaced).toContain('href="#external-section"')
  })
})
