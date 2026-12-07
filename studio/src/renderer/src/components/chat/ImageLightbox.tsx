import { useState } from 'react'
import { Check, Copy, ExternalLink, Grid2x2, Maximize2, X } from 'lucide-react'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Tooltip } from '@/components/ui/tooltip'
import { showToast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'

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

  const mode: 'fit' | 'actual' = fitState.src === src ? fitState.mode : 'fit'
  const naturalSize = sizeState && sizeState.src === src ? sizeState : null
  const displayTitle = deriveImageTitle(title, alt, absolutePath)
  const isRemoteHttp = Boolean(src && /^https?:\/\//i.test(src))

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

  return (
    <Dialog open={open && Boolean(src)} onOpenChange={onOpenChange}>
      <DialogContent
        title={displayTitle}
        hideHeader
        className="w-[min(92vw,980px)] max-w-[92vw]"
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
            {/* Fit vs 100% segmented pill */}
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

            <Tooltip content={checkerboard ? '关闭透明网格背景' : '开启透明网格背景'} side="bottom">
              <button
                type="button"
                aria-label="切换透明网格背景"
                aria-pressed={checkerboard}
                onClick={() => setCheckerboard((v) => !v)}
                className={cn(
                  'inline-flex size-7 cursor-pointer items-center justify-center rounded-lg transition-[background-color,color] duration-120',
                  checkerboard
                    ? 'bg-[var(--surface-active)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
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
                className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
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
                  className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                >
                  <ExternalLink className="size-3.5" />
                </button>
              </Tooltip>
            )}

            <Tooltip content="关闭" side="bottom">
              <button
                type="button"
                aria-label="关闭"
                onClick={() => onOpenChange(false)}
                className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="size-4" />
              </button>
            </Tooltip>
          </div>
        </div>

        {/* Full-resolution image viewport */}
        <div
          style={checkerboard ? CHECKERBOARD_STYLE : undefined}
          className={cn(
            'thin-scroll flex max-h-[80vh] min-h-[280px] overflow-auto p-6',
            !checkerboard && 'bg-[var(--surface-code)]'
          )}
        >
          {src && (
            <img
              src={src}
              alt={alt || displayTitle}
              onClick={() => handleToggleMode(mode === 'fit' ? 'actual' : 'fit')}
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
                'm-auto block shrink-0 select-none',
                mode === 'fit'
                  ? 'max-h-[72vh] max-w-full cursor-zoom-in object-contain'
                  : 'max-h-none max-w-none cursor-zoom-out'
              )}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
