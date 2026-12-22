export interface SvgNaturalSize {
  width: number
  height: number
}

const ROOT_SVG_TAG_RE = /<svg\b([^>]*)>/i
const VIEWBOX_ATTR_RE = /\bviewBox\s*=\s*["']([^"']+)["']/i
const WIDTH_ATTR_RE = /\bwidth\s*=\s*["']([^"']+)["']/i
const HEIGHT_ATTR_RE = /\bheight\s*=\s*["']([^"']+)["']/i

function parsePositivePx(raw: string | undefined): number | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.endsWith('%')) return null
  const match = /^([0-9]+(?:\.[0-9]+)?)(?:px)?$/i.exec(trimmed)
  if (!match?.[1]) return null
  const value = Number.parseFloat(match[1])
  return Number.isFinite(value) && value > 0 ? value : null
}

/**
 * Extracts natural pixel dimensions from a rendered Mermaid SVG root element,
 * preferring `viewBox` and falling back to numeric `width`/`height` attributes.
 */
export function extractSvgNaturalSize(svg: string): SvgNaturalSize | null {
  const tagMatch = ROOT_SVG_TAG_RE.exec(svg)
  if (!tagMatch?.[1]) return null
  const attrs = tagMatch[1]

  const viewBoxMatch = VIEWBOX_ATTR_RE.exec(attrs)
  if (viewBoxMatch?.[1]) {
    const parts = viewBoxMatch[1].trim().split(/[\s,]+/)
    if (parts.length === 4) {
      const width = Number.parseFloat(parts[2] ?? '')
      const height = Number.parseFloat(parts[3] ?? '')
      if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
        return { width, height }
      }
    }
  }

  const width = parsePositivePx(WIDTH_ATTR_RE.exec(attrs)?.[1])
  const height = parsePositivePx(HEIGHT_ATTR_RE.exec(attrs)?.[1])
  if (width !== null && height !== null) {
    return { width, height }
  }
  return null
}

/**
 * Keeps narrow diagrams centered at natural width, lets medium diagrams shrink gently,
 * and stops wide diagrams from being squashed unreadably (triggering horizontal scroll instead).
 */
export function computeInlineMermaidStyle(
  naturalSize: SvgNaturalSize | null
): { minWidth?: string; maxWidth?: string } {
  if (!naturalSize) return {}
  const minWidth = Math.min(naturalSize.width, Math.max(520, Math.round(naturalSize.width * 0.72)))
  return {
    minWidth: `${Math.round(minWidth)}px`,
    maxWidth: `${Math.round(naturalSize.width)}px`
  }
}

/**
 * Rewrites internal SVG IDs and references (`url(#...)`, `href="#..."`, `xlink:href="#..."`)
 * so inline and lightbox copies of the same Mermaid SVG never collide in the DOM.
 */
export function namespaceSvgIds(svg: string, suffix: string): string {
  const safeSuffix = suffix.replace(/[^a-zA-Z0-9_-]/g, '')
  if (!safeSuffix) return svg

  const ids = new Set<string>()
  const idAttrRe = /\bid\s*=\s*"([^"]+)"/g
  let match: RegExpExecArray | null
  while ((match = idAttrRe.exec(svg)) !== null) {
    if (match[1]) ids.add(match[1])
  }
  if (ids.size === 0) return svg

  const remap = (id: string): string => (ids.has(id) ? `${id}-${safeSuffix}` : id)

  return svg
    .replace(/\bid\s*=\s*"([^"]+)"/g, (full, id: string) =>
      ids.has(id) ? `id="${remap(id)}"` : full
    )
    .replace(/url\(#([^)\s"']+)\)/g, (full, id: string) =>
      ids.has(id) ? `url(#${remap(id)})` : full
    )
    .replace(/\b(xlink:href|href)\s*=\s*"#([^"]+)"/g, (full, attr: string, id: string) =>
      ids.has(id) ? `${attr}="#${remap(id)}"` : full
    )
}
