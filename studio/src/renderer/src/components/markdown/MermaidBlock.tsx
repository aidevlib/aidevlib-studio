import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Check, Code2, Copy, Eye, Maximize2, Minus, Plus, RotateCcw, X } from 'lucide-react'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Tooltip } from '@/components/ui/tooltip'
import { showToast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'
import { CodeBlockView } from './CodeBlockView'
import {
  computeInlineMermaidStyle,
  extractSvgNaturalSize,
  namespaceSvgIds,
  type SvgNaturalSize
} from './mermaid-utils'

let mermaidReady: Promise<typeof import('mermaid').default> | null = null
let renderQueue: Promise<unknown> = Promise.resolve()

function getMermaid(): Promise<typeof import('mermaid').default> {
  mermaidReady ??= import('mermaid').then((mod) => mod.default)
  return mermaidReady
}

const MIN_ZOOM = 0.25
const MAX_ZOOM = 4
const ZOOM_STEP = 0.25

function clampZoom(next: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(next * 100) / 100))
}

function useDocumentIsDark(): boolean {
  const [isDark, setIsDark] = useState<boolean>(() =>
    typeof document !== 'undefined' ? document.documentElement.classList.contains('dark') : false
  )

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
    const sync = (): void => {
      setIsDark(document.documentElement.classList.contains('dark'))
    }
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class']
    })
    return () => observer.disconnect()
  }, [])

  return isDark
}

interface MermaidLightboxProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  svg: string
  source: string
  naturalSize: SvgNaturalSize | null
  diagramId: string
}

function MermaidLightbox({
  open,
  onOpenChange,
  svg,
  source,
  naturalSize,
  diagramId
}: MermaidLightboxProps): React.JSX.Element {
  const [zoomMode, setZoomMode] = useState<'fit' | 'custom'>('fit')
  const [zoom, setZoom] = useState(1)
  const [copied, setCopied] = useState(false)
  const [dragging, setDragging] = useState(false)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const panRef = useRef<{ startX: number; startY: number; scrollLeft: number; scrollTop: number } | null>(null)

  const modalSvg = useMemo(() => namespaceSvgIds(svg, `lb-${diagramId}`), [svg, diagramId])

  const computeFitScale = useCallback((): number => {
    const stage = stageRef.current
    if (!stage || !naturalSize) return 1
    const availW = Math.max(200, stage.clientWidth - 48)
    const availH = Math.max(200, stage.clientHeight - 48)
    return clampZoom(Math.min(availW / naturalSize.width, availH / naturalSize.height, 1.5))
  }, [naturalSize])

  const applyZoomDelta = useCallback(
    (delta: number): void => {
      setZoomMode('custom')
      setZoom((prev) => clampZoom((zoomMode === 'fit' ? computeFitScale() : prev) + delta))
    },
    [computeFitScale, zoomMode]
  )

  const handleResetFit = (): void => {
    setZoomMode('fit')
    setZoom(1)
  }

  const handleActualSize = (): void => {
    setZoomMode('custom')
    setZoom(1)
  }

  const handleCopySource = (): void => {
    void navigator.clipboard
      ?.writeText(source)
      .then(() => {
        setCopied(true)
        setTimeout(() => setCopied(false), 1500)
        showToast('已复制 Mermaid 源码', 'success')
      })
      .catch(() => {
        showToast('复制失败，请切换源码手动复制', 'error')
      })
  }

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>): void => {
    if (!e.ctrlKey && !e.metaKey) return
    e.preventDefault()
    const direction = e.deltaY < 0 ? 1 : -1
    applyZoomDelta(direction * 0.15)
  }

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0 || zoomMode === 'fit') return
    const stage = stageRef.current
    if (!stage) return
    panRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      scrollLeft: stage.scrollLeft,
      scrollTop: stage.scrollTop
    }
    setDragging(true)
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    const pan = panRef.current
    const stage = stageRef.current
    if (!pan || !stage) return
    stage.scrollLeft = pan.scrollLeft - (e.clientX - pan.startX)
    stage.scrollTop = pan.scrollTop - (e.clientY - pan.startY)
  }

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (!panRef.current) return
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    panRef.current = null
    setDragging(false)
  }

  const displayedZoomLabel = zoomMode === 'fit' ? '适应' : `${Math.round(zoom * 100)}%`

  const handleOpenChange = (nextOpen: boolean): void => {
    if (!nextOpen) {
      setZoomMode('fit')
      setZoom(1)
      setDragging(false)
      panRef.current = null
    }
    onOpenChange(nextOpen)
  }

  const customSvgStyle: React.CSSProperties | undefined =
    zoomMode === 'custom'
      ? naturalSize
        ? {
            width: `${Math.round(naturalSize.width * zoom)}px`,
            maxWidth: 'none'
          }
        : {
            transform: `scale(${zoom})`,
            transformOrigin: 'center top'
          }
      : undefined

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        title="Mermaid 图表预览"
        hideHeader
        className="h-[min(90vh,860px)] w-[min(94vw,1200px)]"
      >
        <div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-whisper)] px-4">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm font-medium text-[var(--text-primary)]">
              Mermaid 图表预览
            </span>
            {naturalSize && (
              <span className="shrink-0 font-mono text-[11px] text-[var(--text-tertiary)]">
                {Math.round(naturalSize.width)} × {Math.round(naturalSize.height)}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <Tooltip content="缩小">
              <button
                type="button"
                aria-label="缩小图表"
                onClick={() => applyZoomDelta(-ZOOM_STEP)}
                className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                <Minus className="size-3.5" />
              </button>
            </Tooltip>

            <span className="min-w-[44px] text-center font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
              {displayedZoomLabel}
            </span>

            <Tooltip content="放大">
              <button
                type="button"
                aria-label="放大图表"
                onClick={() => applyZoomDelta(ZOOM_STEP)}
                className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                <Plus className="size-3.5" />
              </button>
            </Tooltip>

            <button
              type="button"
              onClick={handleResetFit}
              className={cn(
                'inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                zoomMode === 'fit'
                  ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
              )}
            >
              <RotateCcw className="size-3" />
              适应窗口
            </button>

            <button
              type="button"
              onClick={handleActualSize}
              className={cn(
                'inline-flex h-7 cursor-pointer items-center rounded-lg px-2 font-mono text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                zoomMode === 'custom' && zoom === 1
                  ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
              )}
            >
              100%
            </button>

            <Tooltip content="复制源码">
              <button
                type="button"
                aria-label="复制 Mermaid 源码"
                onClick={handleCopySource}
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                <span>{copied ? '已复制' : '复制'}</span>
              </button>
            </Tooltip>

            <Tooltip content="关闭 (Esc)">
              <button
                type="button"
                aria-label="关闭预览"
                onClick={() => handleOpenChange(false)}
                className="ml-1 inline-flex size-7 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                <X className="size-4" />
              </button>
            </Tooltip>
          </div>
        </div>

        <div
          ref={stageRef}
          onWheel={handleWheel}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className={cn(
            'thin-scroll flex min-h-0 flex-1 overflow-auto bg-[var(--surface-code)] p-6',
            zoomMode === 'fit'
              ? 'items-center justify-center'
              : dragging
                ? 'cursor-grabbing select-none'
                : 'cursor-grab'
          )}
        >
          {zoomMode === 'fit' ? (
            <div
              className="flex h-full w-full items-center justify-center [&>svg]:max-h-full [&>svg]:max-w-full [&>svg]:h-auto [&>svg]:w-auto"
              dangerouslySetInnerHTML={{ __html: modalSvg }}
            />
          ) : (
            <div
              className="m-auto shrink-0 [&>svg]:block [&>svg]:h-auto [&>svg]:w-full [&>svg]:max-w-none"
              style={customSvgStyle}
              dangerouslySetInnerHTML={{ __html: modalSvg }}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

export const MermaidBlock = memo(function MermaidBlock({
  source
}: {
  source: string
}): React.JSX.Element {
  const rawId = useId().replace(/[^a-zA-Z0-9]/g, '')
  const isDark = useDocumentIsDark()
  const [svg, setSvg] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [showSource, setShowSource] = useState(false)
  const [zoomOpen, setZoomOpen] = useState(false)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let active = true
    const job = async (): Promise<void> => {
      try {
        const m = await getMermaid()
        m.initialize({
          startOnLoad: false,
          theme: isDark ? 'dark' : 'default',
          securityLevel: 'strict'
        })
        const uid = `wb-mmd-${rawId}-${isDark ? 'd' : 'l'}-${Math.random().toString(36).slice(2, 6)}`
        const { svg: rendered } = await m.render(uid, source)
        if (active) {
          setSvg(rendered)
          setFailed(false)
        }
      } catch {
        if (active) setFailed(true)
      }
    }

    renderQueue = renderQueue.then(job, job)
    return () => {
      active = false
    }
  }, [rawId, source, isDark])

  const naturalSize = useMemo(() => (svg ? extractSvgNaturalSize(svg) : null), [svg])
  const inlineStyle = useMemo(() => computeInlineMermaidStyle(naturalSize), [naturalSize])

  const handleCopySource = (): void => {
    void navigator.clipboard
      ?.writeText(source)
      .then(() => {
        setCopied(true)
        setTimeout(() => setCopied(false), 1500)
        showToast('已复制 Mermaid 源码', 'success')
      })
      .catch(() => {
        showToast('复制失败，请切换源码手动复制', 'error')
      })
  }

  if (failed || showSource) {
    return (
      <div className="my-3.5">
        {!failed && (
          <div className="mb-1 flex justify-end">
            <button
              type="button"
              onClick={() => setShowSource(false)}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              <Eye className="size-3.5" />
              查看图表
            </button>
          </div>
        )}
        <CodeBlockView code={source} language="mermaid" />
      </div>
    )
  }

  return (
    <>
      <div className="my-3.5 overflow-hidden rounded-2xl bg-[var(--surface-code)]">
        <div className="flex h-9 items-center justify-between bg-[var(--surface-code-header)] px-3.5 text-xs text-[var(--text-secondary)]">
          <span className="font-mono text-[11px] font-medium">mermaid</span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={handleCopySource}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              {copied ? '已复制' : '复制'}
            </button>
            <button
              type="button"
              onClick={() => setShowSource(true)}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              <Code2 className="size-3.5" />
              源码
            </button>
            {svg && (
              <Tooltip content="放大查看（可滚轮缩放与拖拽）">
                <button
                  type="button"
                  aria-label="放大查看 Mermaid 图表"
                  onClick={() => setZoomOpen(true)}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                >
                  <Maximize2 className="size-3.5" />
                  放大
                </button>
              </Tooltip>
            )}
          </div>
        </div>
        <div className="thin-scroll overflow-x-auto p-4">
          {svg ? (
            <div className="mx-auto w-fit">
              <div
                role="button"
                tabIndex={0}
                aria-label="放大查看 Mermaid 图表"
                onClick={() => setZoomOpen(true)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    setZoomOpen(true)
                  }
                }}
                style={inlineStyle}
                className="cursor-zoom-in rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] [&>svg]:block [&>svg]:h-auto [&>svg]:w-full"
                dangerouslySetInnerHTML={{ __html: svg }}
              />
            </div>
          ) : (
            <div className="py-4 text-center text-xs text-[var(--text-tertiary)]">
              正在渲染图表…
            </div>
          )}
        </div>
      </div>

      {svg && (
        <MermaidLightbox
          open={zoomOpen}
          onOpenChange={setZoomOpen}
          svg={svg}
          source={source}
          naturalSize={naturalSize}
          diagramId={rawId}
        />
      )}
    </>
  )
})
