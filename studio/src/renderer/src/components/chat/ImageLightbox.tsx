import { useRef, useState } from 'react'
import {
  Check,
  Copy,
  ExternalLink,
  Grid2x2,
  MapPin,
  Maximize2,
  Pencil,
  Send,
  Square,
  Trash2,
  Undo2,
  X
} from 'lucide-react'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Tooltip } from '@/components/ui/tooltip'
import { showToast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'
import { useWorkbenchStore } from '@/store/workbench-store'
import {
  clamp01,
  formatAnnotationPromptText,
  normalizeAnnotationRect,
  reindexAnnotations,
  renderAnnotatedImageToDataUrl,
  type AnnotationTool,
  type ImageAnnotation
} from './image-annotation-utils'

export interface ImageLightboxProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  src: string | null
  alt?: string
  title?: string
  absolutePath?: string | null
}

const CHECKERBOARD_STYLE: React.CSSProperties = {
  backgroundImage:
    'linear-gradient(45deg, rgba(128,128,128,0.14) 25%, transparent 25%), linear-gradient(-45deg, rgba(128,128,128,0.14) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(128,128,128,0.14) 75%), linear-gradient(-45deg, transparent 75%, rgba(128,128,128,0.14) 75%)',
  backgroundSize: '16px 16px',
  backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px'
}

function deriveImageTitle(title?: string, alt?: string, absolutePath?: string | null): string {
  const fromTitle = title?.trim()
  if (fromTitle) return fromTitle
  if (absolutePath) {
    const base = absolutePath.split(/[\\/]/).pop()?.trim()
    if (base) return base
  }
  const fromAlt = alt?.trim()
  if (fromAlt) return fromAlt
  return '图片预览'
}

export function ImageLightbox({
  open,
  onOpenChange,
  src,
  alt,
  title,
  absolutePath
}: ImageLightboxProps): React.JSX.Element {
  const [fitState, setFitState] = useState<{ src: string | null; mode: 'fit' | 'actual' }>({
    src: null,
    mode: 'fit'
  })
  const [sizeState, setSizeState] = useState<{
    src: string | null
    w: number
    h: number
  } | null>(null)
  const [checkerboard, setCheckerboard] = useState(true)
  const [copied, setCopied] = useState(false)

  // Annotation state (scoped to current src; cleared on close or src change)
  const [annotateSrc, setAnnotateSrc] = useState<string | null>(null)
  const [tool, setTool] = useState<AnnotationTool>('pin')
  const [annotationsState, setAnnotationsState] = useState<{
    src: string | null
    items: ImageAnnotation[]
  }>({ src: null, items: [] })
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [dragRectState, setDragRectState] = useState<{
    start: { x: number; y: number }
    current: { x: number; y: number }
  } | null>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)

  const annotating = Boolean(src && annotateSrc === src)
  const annotations = annotationsState.src === src ? annotationsState.items : []
  const mode: 'fit' | 'actual' = annotating
    ? 'fit'
    : fitState.src === src
      ? fitState.mode
      : 'fit'
  const naturalSize = sizeState && sizeState.src === src ? sizeState : null
  const displayTitle = deriveImageTitle(title, alt, absolutePath)
  const isRemoteHttp = Boolean(src && /^https?:\/\//i.test(src))

  const resetAnnotationSession = (): void => {
    setAnnotateSrc(null)
    setAnnotationsState({ src: null, items: [] })
    setSelectedId(null)
    setDragRectState(null)
  }

  const handleDialogOpenChange = (nextOpen: boolean): void => {
    if (!nextOpen) {
      resetAnnotationSession()
    }
    onOpenChange(nextOpen)
  }

  const handleToggleAnnotate = (): void => {
    if (!src) return
    if (annotating) {
      resetAnnotationSession()
    } else {
      setAnnotateSrc(src)
      setFitState({ src, mode: 'fit' })
    }
  }

  const setCurrentAnnotations = (updater: (prev: ImageAnnotation[]) => ImageAnnotation[]): void => {
    setAnnotationsState((prev) => {
      const current = prev.src === src ? prev.items : []
      return {
        src,
        items: reindexAnnotations(updater(current))
      }
    })
  }

  const getRelativePoint = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const imgEl = imgRef.current
    if (!imgEl) return null
    const rect = imgEl.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    return {
      x: clamp01((clientX - rect.left) / rect.width),
      y: clamp01((clientY - rect.top) / rect.height)
    }
  }

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (!annotating || e.button !== 0) return
    const target = e.target as HTMLElement
    if (target.closest('[data-annotation-marker="true"]')) return

    const point = getRelativePoint(e.clientX, e.clientY)
    if (!point) return

    if (tool === 'pin') {
      const id = crypto.randomUUID()
      setCurrentAnnotations((prev) => [
        ...prev,
        { id, index: prev.length + 1, kind: 'pin', x: point.x, y: point.y, note: '' }
      ])
      setSelectedId(id)
      return
    }

    e.currentTarget.setPointerCapture(e.pointerId)
    setDragRectState({ start: point, current: point })
  }

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (!dragRectState) return
    const point = getRelativePoint(e.clientX, e.clientY)
    if (!point) return
    setDragRectState((prev) => (prev ? { ...prev, current: point } : null))
  }

  const handleStagePointerUp = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (!dragRectState) return
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    const normalized = normalizeAnnotationRect(dragRectState.start, dragRectState.current)
    setDragRectState(null)
    if (normalized.width < 0.01 && normalized.height < 0.01) {
      return
    }
    const id = crypto.randomUUID()
    setCurrentAnnotations((prev) => [
      ...prev,
      {
        id,
        index: prev.length + 1,
        kind: 'rect',
        x: normalized.x,
        y: normalized.y,
        width: normalized.width,
        height: normalized.height,
        note: ''
      }
    ])
    setSelectedId(id)
  }

  const handleSendToComposer = (): void => {
    if (annotations.length === 0) return
    const noteText = formatAnnotationPromptText(displayTitle, annotations)
    const imgEl = imgRef.current
    const safeBaseName = displayTitle.replace(/\.[^/.]+$/, '').replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '-')

    let attachment: {
      id: string
      kind: 'image'
      name: string
      mimeType: string
      base64: string
      sizeBytes: number
    } | null = null

    if (imgEl) {
      try {
        const dataUrl = renderAnnotatedImageToDataUrl(imgEl, annotations)
        const base64 = dataUrl.replace(/^data:image\/png;base64,/, '')
        attachment = {
          id: crypto.randomUUID(),
          kind: 'image',
          name: `annotated-${safeBaseName || 'image'}.png`,
          mimeType: 'image/png',
          base64,
          sizeBytes: Math.floor((base64.length * 3) / 4)
        }
      } catch {
        showToast('跨域图片无法导出批注截图，已将批注说明填入输入框', 'info')
      }
    }

    useWorkbenchStore.getState().appendComposerAnnotatedImage(attachment, noteText)
    if (attachment) {
      showToast('已将批注图片和说明添加到输入框', 'success')
    }
    handleDialogOpenChange(false)
  }

  const handleToggleMode = (nextMode: 'fit' | 'actual'): void => {
    setFitState({ src, mode: nextMode })
  }

  const handleCopyName = (): void => {
    const textToCopy = absolutePath?.trim() || displayTitle
    if (!textToCopy) return
    void navigator.clipboard.writeText(textToCopy).then(() => {
      setCopied(true)
      showToast(absolutePath ? '已复制文件路径' : '已复制图片名称', 'success')
      setTimeout(() => setCopied(false), 1500)
    })
  }

  const handleOpenExternal = (): void => {
    if (absolutePath) {
      void window.workbenchApi.openLocalPath(absolutePath).then((res) => {
        if (!res.ok) {
          showToast(res.error || '无法在默认应用中打开图片', 'error')
        }
      })
      return
    }
    if (isRemoteHttp && src) {
      void window.workbenchApi.openExternal(src)
    }
  }

  const liveDraftRect = dragRectState
    ? normalizeAnnotationRect(dragRectState.start, dragRectState.current)
    : null

  return (
    <Dialog open={open && Boolean(src)} onOpenChange={handleDialogOpenChange}>
      <DialogContent
        title={displayTitle}
        hideHeader
        className={cn(
          annotating ? 'w-[min(94vw,1140px)] max-w-[94vw]' : 'w-[min(92vw,980px)] max-w-[92vw]'
        )}
      >
        {/* Flat 1px-separated header row (zero nested cards inside Dialog) */}
        <div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-whisper)] px-4">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm font-medium text-[var(--text-primary)]">
              {displayTitle}
            </span>
            {naturalSize && (
              <span className="shrink-0 font-mono text-[11px] text-[var(--text-tertiary)] tabular-nums">
                {naturalSize.w} × {naturalSize.h}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {!annotating && (
              <div className="mr-1 inline-flex items-center gap-0.5 rounded-lg bg-[var(--surface-pill)] p-0.5">
                <button
                  type="button"
                  onClick={() => handleToggleMode('fit')}
                  className={cn(
                    'inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-[11px] transition-[background-color,color] duration-120',
                    mode === 'fit'
                      ? 'bg-[var(--surface-elevated)] font-medium text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  )}
                >
                  <Maximize2 className="size-3" />
                  适应
                </button>
                <button
                  type="button"
                  onClick={() => handleToggleMode('actual')}
                  className={cn(
                    'inline-flex h-6 cursor-pointer items-center rounded-md px-2 font-mono text-[11px] tabular-nums transition-[background-color,color] duration-120',
                    mode === 'actual'
                      ? 'bg-[var(--surface-elevated)] font-medium text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  )}
                >
                  100%
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={handleToggleAnnotate}
              aria-pressed={annotating}
              className={cn(
                'mr-1 inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs transition-[background-color,color] duration-120',
                annotating
                  ? 'bg-accent font-medium text-foreground'
                  : 'text-[var(--text-secondary)] hover:bg-accent/60 hover:text-[var(--text-primary)]'
              )}
            >
              <Pencil className="size-3.5" />
              批注
            </button>

            <Tooltip content={checkerboard ? '关闭透明网格背景' : '开启透明网格背景'} side="bottom">
              <button
                type="button"
                aria-label="切换透明网格背景"
                aria-pressed={checkerboard}
                onClick={() => setCheckerboard((v) => !v)}
                className={cn(
                  'inline-flex size-7 cursor-pointer items-center justify-center rounded-md transition-[background-color,color] duration-120',
                  checkerboard
                    ? 'bg-accent text-foreground'
                    : 'text-[var(--text-secondary)] hover:bg-accent/60 hover:text-[var(--text-primary)]'
                )}
              >
                <Grid2x2 className="size-3.5" />
              </button>
            </Tooltip>

            <Tooltip content={absolutePath ? '复制文件路径' : '复制文件名'} side="bottom">
              <button
                type="button"
                aria-label={absolutePath ? '复制文件路径' : '复制文件名'}
                onClick={handleCopyName}
                className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-accent/60 hover:text-[var(--text-primary)]"
              >
                {copied ? (
                  <Check className="size-3.5 text-emerald-500" />
                ) : (
                  <Copy className="size-3.5" />
                )}
              </button>
            </Tooltip>

            {(absolutePath || isRemoteHttp) && (
              <Tooltip
                content={absolutePath ? '用默认应用打开' : '在默认浏览器打开'}
                side="bottom"
              >
                <button
                  type="button"
                  aria-label={absolutePath ? '用默认应用打开' : '在默认浏览器打开'}
                  onClick={handleOpenExternal}
                  className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-accent/60 hover:text-[var(--text-primary)]"
                >
                  <ExternalLink className="size-3.5" />
                </button>
              </Tooltip>
            )}

            <Tooltip content="关闭" side="bottom">
              <button
                type="button"
                aria-label="关闭"
                onClick={() => handleDialogOpenChange(false)}
                className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-accent/60 hover:text-[var(--text-primary)]"
              >
                <X className="size-4" />
              </button>
            </Tooltip>
          </div>
        </div>

        {/* Annotation toolbar strip (only visible when annotating) */}
        {annotating && (
          <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-whisper)] px-4">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setTool('pin')}
                className={cn(
                  'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs transition-[background-color,color] duration-120',
                  tool === 'pin'
                    ? 'bg-accent font-medium text-foreground'
                    : 'text-[var(--text-secondary)] hover:bg-accent/60 hover:text-[var(--text-primary)]'
                )}
              >
                <MapPin className="size-3.5" />
                图钉
              </button>
              <button
                type="button"
                onClick={() => setTool('rect')}
                className={cn(
                  'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs transition-[background-color,color] duration-120',
                  tool === 'rect'
                    ? 'bg-accent font-medium text-foreground'
                    : 'text-[var(--text-secondary)] hover:bg-accent/60 hover:text-[var(--text-primary)]'
                )}
              >
                <Square className="size-3.5" />
                框选
              </button>

              <span className="mx-1 h-4 w-px bg-[var(--border-whisper)]" />

              <button
                type="button"
                disabled={annotations.length === 0}
                onClick={() => setCurrentAnnotations((prev) => prev.slice(0, -1))}
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-xs text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-accent/60 hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Undo2 className="size-3.5" />
                撤销
              </button>
              <button
                type="button"
                disabled={annotations.length === 0}
                onClick={() => {
                  setCurrentAnnotations(() => [])
                  setSelectedId(null)
                }}
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-xs text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-accent/60 hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Trash2 className="size-3.5" />
                清空
              </button>
            </div>

            <button
              type="button"
              disabled={annotations.length === 0}
              onClick={handleSendToComposer}
              className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md bg-[var(--text-primary)] px-3 text-xs font-medium text-[var(--surface-root)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Send className="size-3.5" />
              发送到对话
            </button>
          </div>
        )}

        {/* Full-resolution image viewport + optional right-side note list */}
        <div className="flex max-h-[78vh] min-h-[320px] overflow-hidden">
          <div
            style={checkerboard ? CHECKERBOARD_STYLE : undefined}
            className={cn(
              'thin-scroll flex flex-1 overflow-auto p-6',
              !checkerboard && 'bg-[var(--surface-code)]'
            )}
          >
            {src && (
              <div
                onPointerDown={handleStagePointerDown}
                onPointerMove={handleStagePointerMove}
                onPointerUp={handleStagePointerUp}
                className={cn(
                  'relative m-auto inline-block shrink-0 select-none leading-none',
                  annotating && 'cursor-crosshair touch-none'
                )}
              >
                <img
                  ref={imgRef}
                  src={src}
                  alt={alt || displayTitle}
                  draggable={false}
                  onClick={() => {
                    if (!annotating) {
                      handleToggleMode(mode === 'fit' ? 'actual' : 'fit')
                    }
                  }}
                  onLoad={(e) => {
                    const img = e.currentTarget
                    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                      setSizeState({ src, w: img.naturalWidth, h: img.naturalHeight })
                    }
                  }}
                  style={
                    mode === 'actual' && naturalSize
                      ? { width: `${naturalSize.w}px`, height: `${naturalSize.h}px` }
                      : undefined
                  }
                  className={cn(
                    'block shrink-0 select-none',
                    mode === 'fit'
                      ? cn(
                          'max-h-[68vh] max-w-full object-contain',
                          !annotating && 'cursor-zoom-in'
                        )
                      : 'max-h-none max-w-none cursor-zoom-out'
                  )}
                />

                {/* Overlay layer */}
                {annotating &&
                  annotations.map((item) => {
                    const isSelected = item.id === selectedId
                    if (item.kind === 'rect') {
                      return (
                        <div
                          key={item.id}
                          data-annotation-marker="true"
                          onClick={(e) => {
                            e.stopPropagation()
                            setSelectedId(item.id)
                          }}
                          style={{
                            left: `${item.x * 100}%`,
                            top: `${item.y * 100}%`,
                            width: `${(item.width ?? 0) * 100}%`,
                            height: `${(item.height ?? 0) * 100}%`
                          }}
                          className={cn(
                            'absolute border-2 border-red-500 bg-red-500/15 transition-shadow',
                            isSelected && 'ring-2 ring-white/80'
                          )}
                        >
                          <span className="absolute -top-2.5 -left-2.5 inline-flex size-5 items-center justify-center rounded-full border border-white bg-red-500 text-[11px] font-bold text-white shadow-xs">
                            {item.index}
                          </span>
                        </div>
                      )
                    }

                    return (
                      <button
                        key={item.id}
                        type="button"
                        data-annotation-marker="true"
                        onClick={(e) => {
                          e.stopPropagation()
                          setSelectedId(item.id)
                        }}
                        style={{
                          left: `${item.x * 100}%`,
                          top: `${item.y * 100}%`
                        }}
                        className={cn(
                          'absolute inline-flex size-6 -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border-2 border-white bg-red-500 text-[11px] font-bold text-white shadow-sm transition-transform hover:scale-110',
                          isSelected && 'scale-110 ring-2 ring-red-300'
                        )}
                      >
                        {item.index}
                      </button>
                    )
                  })}

                {liveDraftRect && (
                  <div
                    style={{
                      left: `${liveDraftRect.x * 100}%`,
                      top: `${liveDraftRect.y * 100}%`,
                      width: `${liveDraftRect.width * 100}%`,
                      height: `${liveDraftRect.height * 100}%`
                    }}
                    className="pointer-events-none absolute border-2 border-dashed border-red-400 bg-red-500/10"
                  />
                )}
              </div>
            )}
          </div>

          {annotating && (
            <div className="flex w-72 shrink-0 flex-col border-l border-[var(--border-whisper)] bg-[var(--surface-panel)]">
              <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--border-whisper)] px-3 text-xs text-[var(--text-secondary)]">
                <span>批注说明</span>
                <span className="font-mono tabular-nums">{annotations.length} 处</span>
              </div>

              {annotations.length === 0 ? (
                <div className="flex flex-1 items-center justify-center px-4 text-center text-xs leading-relaxed text-[var(--text-tertiary)]">
                  点击图片添加图钉，或切换「框选」拖拽区域，随后填写修改说明并发送到对话。
                </div>
              ) : (
                <div className="thin-scroll flex-1 divide-y divide-[var(--border-whisper)] overflow-y-auto px-3 py-2">
                  {annotations.map((item) => (
                    <div
                      key={item.id}
                      onClick={() => setSelectedId(item.id)}
                      className={cn(
                        'py-2.5 first:pt-1 transition-colors',
                        item.id === selectedId && 'bg-accent/40 -mx-2 px-2 rounded-md'
                      )}
                    >
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <span className="inline-flex size-5 items-center justify-center rounded-full bg-red-500 text-[11px] font-bold text-white">
                            {item.index}
                          </span>
                          <span className="text-xs font-medium text-[var(--text-primary)]">
                            {item.kind === 'rect' ? '框选区域' : '图钉位置'}
                          </span>
                        </div>
                        <button
                          type="button"
                          aria-label={`删除批注 #${item.index}`}
                          onClick={(e) => {
                            e.stopPropagation()
                            setCurrentAnnotations((prev) => prev.filter((a) => a.id !== item.id))
                            if (selectedId === item.id) setSelectedId(null)
                          }}
                          className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-tertiary)] hover:bg-accent hover:text-[var(--text-primary)]"
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      </div>
                      <textarea
                        rows={2}
                        value={item.note}
                        onChange={(e) => {
                          const val = e.target.value
                          setCurrentAnnotations((prev) =>
                            prev.map((a) => (a.id === item.id ? { ...a, note: val } : a))
                          )
                        }}
                        placeholder="描述希望修改的内容..."
                        className="w-full resize-none rounded-md border border-[var(--border-subtle)] bg-[var(--surface-root)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--ring-focus)]"
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
