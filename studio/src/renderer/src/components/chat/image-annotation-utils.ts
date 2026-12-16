export type AnnotationTool = 'pin' | 'rect'

export interface ImageAnnotation {
  id: string
  index: number
  kind: AnnotationTool
  /** Normalized [0..1] X coordinate (center for pin, top-left for rect) */
  x: number
  /** Normalized [0..1] Y coordinate (center for pin, top-left for rect) */
  y: number
  /** Normalized [0..1] width for rect annotations */
  width?: number
  /** Normalized [0..1] height for rect annotations */
  height?: number
  note: string
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  if (value <= 0) return 0
  if (value >= 1) return 1
  return value
}

export function normalizeAnnotationRect(
  start: { x: number; y: number },
  end: { x: number; y: number }
): { x: number; y: number; width: number; height: number } {
  const sx = clamp01(start.x)
  const sy = clamp01(start.y)
  const ex = clamp01(end.x)
  const ey = clamp01(end.y)
  const x = Math.min(sx, ex)
  const y = Math.min(sy, ey)
  return {
    x,
    y,
    width: Math.abs(ex - sx),
    height: Math.abs(ey - sy)
  }
}

export function reindexAnnotations(items: ReadonlyArray<ImageAnnotation>): ImageAnnotation[] {
  return items.map((item, idx) => ({
    ...item,
    index: idx + 1
  }))
}

export function formatAnnotationPromptText(
  imageTitle: string,
  items: ReadonlyArray<ImageAnnotation>
): string {
  if (items.length === 0) return ''
  const title = imageTitle.trim() || '图片'
  const lines = items.map((item) => {
    const typeLabel = item.kind === 'rect' ? '框选' : '图钉'
    const note = item.note.trim() || '（请查看此处标注位置）'
    return `- #${item.index} [${typeLabel}] ${note}`
  })
  return `图片批注（${title}）：\n${lines.join('\n')}`
}

function drawBadge(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  index: number,
  radius: number
): void {
  ctx.save()
  ctx.beginPath()
  ctx.arc(cx, cy, radius, 0, Math.PI * 2)
  ctx.fillStyle = '#ef4444'
  ctx.fill()
  ctx.lineWidth = Math.max(1.5, radius * 0.16)
  ctx.strokeStyle = '#ffffff'
  ctx.stroke()

  ctx.fillStyle = '#ffffff'
  ctx.font = `700 ${Math.round(radius * 1.05)}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(String(index), cx, cy + 0.5)
  ctx.restore()
}

/**
 * Renders annotated pins and highlight rectangles directly onto a flattened PNG data URL.
 * Caller should catch SecurityError when the underlying image is cross-origin tainted.
 */
export function renderAnnotatedImageToDataUrl(
  img: HTMLImageElement,
  items: ReadonlyArray<ImageAnnotation>
): string {
  const width = img.naturalWidth || img.width
  const height = img.naturalHeight || img.height
  if (width <= 0 || height <= 0) {
    throw new Error('Image dimensions unavailable for annotation export')
  }

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    throw new Error('2D canvas context unavailable')
  }

  ctx.drawImage(img, 0, 0, width, height)

  const scale = Math.max(1, Math.min(width, height) / 720)
  const badgeRadius = Math.round(13 * scale)
  const strokeWidth = Math.max(2, Math.round(2.5 * scale))

  for (const item of items) {
    if (item.kind === 'rect') {
      const rx = clamp01(item.x) * width
      const ry = clamp01(item.y) * height
      const rw = Math.max(4, clamp01(item.width ?? 0) * width)
      const rh = Math.max(4, clamp01(item.height ?? 0) * height)

      ctx.save()
      ctx.fillStyle = 'rgba(239, 68, 68, 0.14)'
      ctx.fillRect(rx, ry, rw, rh)
      ctx.lineWidth = strokeWidth
      ctx.strokeStyle = '#ef4444'
      ctx.strokeRect(rx, ry, rw, rh)
      ctx.restore()

      const badgeX = Math.min(width - badgeRadius, Math.max(badgeRadius, rx))
      const badgeY = Math.min(height - badgeRadius, Math.max(badgeRadius, ry))
      drawBadge(ctx, badgeX, badgeY, item.index, badgeRadius)
    } else {
      const cx = Math.min(width - badgeRadius, Math.max(badgeRadius, clamp01(item.x) * width))
      const cy = Math.min(height - badgeRadius, Math.max(badgeRadius, clamp01(item.y) * height))
      drawBadge(ctx, cx, cy, item.index, badgeRadius)
    }
  }

  return canvas.toDataURL('image/png')
}
