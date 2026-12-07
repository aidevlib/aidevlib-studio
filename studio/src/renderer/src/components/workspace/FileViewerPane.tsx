import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  AtSign,
  Braces,
  Check,
  Code2,
  Copy,
  ExternalLink,
  Eye,
  FileWarning,
  FolderOpen,
  Link2,
  Loader2,
  MoreVertical,
  Table2,
  WrapText
} from 'lucide-react'
import type { FilePreviewData } from '@shared/ipc-contract'
import { FileTypeIcon } from '@/components/file-tree'
import { StreamingMarkdown } from '@/components/markdown/StreamingMarkdown'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/menu'
import { Tooltip } from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'
import { useWorkbenchStore } from '@/store/workbench-store'
import { showToast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'

export interface FileViewerHighlightLines {
  start: number
  end?: number
}

interface HighlightToken {
  content: string
  color?: string
  fontStyle?: number
}

interface ShikiBundle {
  highlightHtml: (code: string, lang: string, isDark: boolean) => Promise<string | null>
  highlightTokens: (code: string, lang: string, isDark: boolean) => Promise<HighlightToken[][] | null>
}

let shikiPromise: Promise<ShikiBundle> | null = null
const shikiHtmlCache = new Map<string, string>()
const shikiTokensCache = new Map<string, HighlightToken[][]>()

function makeShikiKey(code: string, lang: string, isDark: boolean): string {
  return `${isDark ? 'd' : 'l'}:${lang}:${code.length}:${code.slice(0, 64)}:${code.slice(-32)}`
}

function loadShiki(): Promise<ShikiBundle> {
  shikiPromise ??= import('shiki').then(({ codeToHtml, codeToTokens }) => ({
    highlightHtml: async (code, lang, isDark) => {
      const key = makeShikiKey(code, lang, isDark)
      const hit = shikiHtmlCache.get(key)
      if (hit) return hit
      try {
        const html = await codeToHtml(code, {
          lang: (lang || 'text') as Parameters<typeof codeToHtml>[1]['lang'],
          theme: isDark ? 'github-dark-default' : 'github-light'
        })
        if (shikiHtmlCache.size > 80) {
          const first = shikiHtmlCache.keys().next().value
          if (first) shikiHtmlCache.delete(first)
        }
        shikiHtmlCache.set(key, html)
        return html
      } catch {
        return null
      }
    },
    highlightTokens: async (code, lang, isDark) => {
      const key = makeShikiKey(code, lang, isDark)
      const hit = shikiTokensCache.get(key)
      if (hit) return hit
      try {
        const result = await codeToTokens(code, {
          lang: (lang || 'text') as Parameters<typeof codeToTokens>[1]['lang'],
          theme: isDark ? 'github-dark-default' : 'github-light'
        })
        const lines: HighlightToken[][] = result.tokens.map((line) =>
          line.map((tok) => ({
            content: tok.content,
            color: tok.color,
            fontStyle: tok.fontStyle
          }))
        )
        if (shikiTokensCache.size > 60) {
          const first = shikiTokensCache.keys().next().value
          if (first) shikiTokensCache.delete(first)
        }
        shikiTokensCache.set(key, lines)
        return lines
      } catch {
        return null
      }
    }
  }))
  return shikiPromise
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function getParentDir(relativePath: string): string | null {
  const normalized = relativePath.replace(/\\/g, '/')
  const idx = normalized.lastIndexOf('/')
  if (idx <= 0) return null
  return normalized.slice(0, idx + 1)
}

function normalizeHighlightRange(
  highlightLines: FileViewerHighlightLines | null | undefined
): { start: number; end: number } | null {
  if (!highlightLines || !Number.isFinite(highlightLines.start) || highlightLines.start < 1) {
    return null
  }
  const start = Math.floor(highlightLines.start)
  const rawEnd =
    highlightLines.end !== undefined &&
    Number.isFinite(highlightLines.end) &&
    highlightLines.end >= 1
      ? Math.floor(highlightLines.end)
      : start
  return {
    start: Math.min(start, rawEnd),
    end: Math.max(start, rawEnd)
  }
}

export const CodeLinesView = memo(function CodeLinesView({
  code,
  language,
  wrap,
  highlightLines,
  highlightNonce
}: {
  code: string
  language: string
  wrap: boolean
  highlightLines?: FileViewerHighlightLines | null
  highlightNonce?: number
}): React.JSX.Element {
  const [htmlState, setHtmlState] = useState<{ key: string; html: string } | null>(null)
  const [tokensState, setTokensState] = useState<{
    key: string
    lines: HighlightToken[][]
  } | null>(null)
  const [isDark, setIsDark] = useState(() =>
    typeof document !== 'undefined' ? document.documentElement.classList.contains('dark') : true
  )
  const startLineRef = useRef<HTMLTableRowElement | null>(null)

  const highlightRange = useMemo(
    () => normalizeHighlightRange(highlightLines),
    [highlightLines]
  )
  const forceLineRows = highlightRange !== null || wrap
  const cleanLang = language.trim().toLowerCase() || 'text'
  const cacheKey = makeShikiKey(code, cleanLang, isDark)

  useEffect(() => {
    const obs = new MutationObserver(() => {
      setIsDark(document.documentElement.classList.contains('dark'))
    })
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    return () => obs.disconnect()
  }, [])

  useEffect(() => {
    let active = true
    if (cleanLang === 'text' || cleanLang === 'plaintext') {
      return
    }
    if (forceLineRows) {
      if (code.length > 80_000) return
      void loadShiki()
        .then((bundle) => bundle.highlightTokens(code, cleanLang, isDark))
        .then((tokenLines) => {
          if (active && tokenLines) {
            setTokensState({ key: cacheKey, lines: tokenLines })
          }
        })
      return () => {
        active = false
      }
    }

    if (code.length > 180_000) {
      return
    }
    void loadShiki()
      .then((bundle) => bundle.highlightHtml(code, cleanLang, isDark))
      .then((html) => {
        if (active && html) {
          setHtmlState({ key: cacheKey, html })
        }
      })
    return () => {
      active = false
    }
  }, [cacheKey, cleanLang, code, forceLineRows, isDark])

  const lines = useMemo(() => code.split('\n'), [code])

  useEffect(() => {
    if (!highlightRange) return
    const frame = requestAnimationFrame(() => {
      startLineRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    })
    return () => cancelAnimationFrame(frame)
  }, [code, highlightNonce, highlightRange])

  const highlightedHtml = htmlState?.key === cacheKey ? htmlState.html : null
  const tokenLines = tokensState?.key === cacheKey ? tokensState.lines : null
  const showFastHtml =
    !forceLineRows &&
    highlightedHtml !== null &&
    cleanLang !== 'text' &&
    cleanLang !== 'plaintext' &&
    code.length <= 180_000

  if (showFastHtml) {
    return (
      <div className="thin-scroll flex min-h-0 flex-1 overflow-auto bg-[var(--surface-canvas)] py-3.5 font-mono text-[12.5px] leading-[1.68]">
        {/* Line number gutter */}
        <div
          aria-hidden="true"
          className="shrink-0 pr-3.5 pl-4 text-right text-[11.5px] text-[var(--text-tertiary)] select-none tabular-nums"
        >
          {lines.map((_, idx) => (
            <div key={idx}>{idx + 1}</div>
          ))}
        </div>
        {/* Highlighted code */}
        <div
          className="min-w-0 flex-1 pr-5 [&>pre]:!m-0 [&>pre]:!bg-transparent [&>pre]:!p-0 [&>pre>code]:font-mono"
          dangerouslySetInnerHTML={{ __html: highlightedHtml }}
        />
      </div>
    )
  }

  return (
    <div className="thin-scroll min-h-0 flex-1 overflow-auto bg-[var(--surface-canvas)] py-3.5 font-mono text-[12.5px] leading-[1.68]">
      <table className="w-full border-collapse">
        <tbody>
          {lines.map((line, idx) => {
            const lineNo = idx + 1
            const isHighlighted =
              highlightRange !== null &&
              lineNo >= highlightRange.start &&
              lineNo <= highlightRange.end
            const lineTokens = tokenLines?.[idx]
            return (
              <tr
                key={idx}
                ref={
                  highlightRange !== null && lineNo === highlightRange.start
                    ? startLineRef
                    : undefined
                }
                data-line-number={lineNo}
                data-highlighted={isHighlighted ? 'true' : undefined}
                className={cn(isHighlighted && 'bg-amber-500/12 dark:bg-amber-400/15')}
              >
                <td
                  className={cn(
                    'w-12 shrink-0 align-top pr-3.5 pl-4 text-right text-[11.5px] select-none tabular-nums',
                    isHighlighted
                      ? 'font-medium text-amber-700 dark:text-amber-300'
                      : 'text-[var(--text-tertiary)]'
                  )}
                >
                  {lineNo}
                </td>
                <td
                  className={cn(
                    'pr-5 text-[var(--text-primary)]',
                    wrap ? 'break-all whitespace-pre-wrap' : 'whitespace-pre'
                  )}
                >
                  {lineTokens && lineTokens.length > 0
                    ? lineTokens.map((tok, tIdx) => (
                        <span
                          key={tIdx}
                          style={{
                            color: tok.color,
                            fontStyle: tok.fontStyle && (tok.fontStyle & 1) ? 'italic' : undefined,
                            fontWeight: tok.fontStyle && (tok.fontStyle & 2) ? 600 : undefined,
                            textDecoration:
                              tok.fontStyle && (tok.fontStyle & 4) ? 'underline' : undefined
                          }}
                        >
                          {tok.content}
                        </span>
                      ))
                    : line || ' '}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
})

export interface FileViewerPaneProps {
  preview: FilePreviewData | null
  loading: boolean
  error: string | null
  showBackButton: boolean
  onBack?: () => void
  onMentionInChat?: (relativePath: string) => void
  highlightLines?: FileViewerHighlightLines | null
  highlightNonce?: number
  onOpenExternally?: () => void
  isPlaceholderData?: boolean
}

export function FileViewerPane({
  preview,
  loading,
  error,
  showBackButton,
  onBack,
  onMentionInChat,
  highlightLines,
  highlightNonce,
  onOpenExternally,
  isPlaceholderData = false
}: FileViewerPaneProps): React.JSX.Element {
  const defaultCodeWordWrap = useWorkbenchStore((s) => s.settings.codeWordWrap)
  const [wrapOverride, setWrapOverride] = useState<boolean | null>(null)
  const wrap = wrapOverride ?? defaultCodeWordWrap
  const [prettyJson, setPrettyJson] = useState(true)
  const [imgDimsState, setImgDimsState] = useState<{
    key: string
    w: number
    h: number
  } | null>(null)

  const normalizedHighlight = useMemo(
    () => normalizeHighlightRange(highlightLines),
    [highlightLines]
  )

  const fileKey = `${preview?.absolutePath ?? ''}:${preview?.relativePath ?? ''}:${normalizedHighlight ? `${normalizedHighlight.start}-${normalizedHighlight.end}` : 'preview'}`
  const defaultViewMode: 'preview' | 'source' =
    normalizedHighlight !== null &&
    (preview?.kind === 'markdown' ||
      preview?.kind === 'svg' ||
      preview?.kind === 'html' ||
      preview?.kind === 'csv')
      ? 'source'
      : 'preview'
  const [viewModeState, setViewModeState] = useState<{
    key: string
    mode: 'preview' | 'source'
  } | null>(null)
  const viewMode: 'preview' | 'source' =
    viewModeState?.key === fileKey ? viewModeState.mode : defaultViewMode

  const setViewMode = useCallback(
    (mode: 'preview' | 'source') => {
      setViewModeState({ key: fileKey, mode })
    },
    [fileKey]
  )

  const displayCode = useMemo(() => {
    if (!preview?.content) return ''
    if (preview.kind === 'json' && prettyJson) {
      try {
        return JSON.stringify(JSON.parse(preview.content), null, 2)
      } catch {
        return preview.content
      }
    }
    return preview.content
  }, [preview, prettyJson])

  const openInDefaultApp = useCallback(
    (absolutePath: string) => {
      if (onOpenExternally) {
        onOpenExternally()
        return
      }
      void window.workbenchApi.openLocalPath(absolutePath).then((res) => {
        if (!res.ok) {
          showToast(res.error || '无法在默认应用中打开文件', 'error')
        }
      })
    },
    [onOpenExternally]
  )

  if (loading && !preview) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center gap-2 bg-[var(--surface-canvas)] text-xs text-[var(--text-secondary)]">
        <Loader2 className="size-4 animate-spin" />
        <span>正在读取文件…</span>
      </div>
    )
  }

  if (error) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 bg-[var(--surface-canvas)] px-6 text-center">
        <FileWarning className="size-6 text-rose-500" />
        <div className="text-xs text-[var(--text-secondary)]">{error}</div>
      </div>
    )
  }

  if (!preview) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center bg-[var(--surface-canvas)] px-6 text-center">
        <div className="text-xs text-[var(--text-tertiary)]">
          从左侧目录选择任意文件即可预览代码、Markdown、HTML、图片、PDF 或表格
        </div>
      </div>
    )
  }

  const hasPreviewToggle =
    preview.kind === 'markdown' ||
    preview.kind === 'svg' ||
    preview.kind === 'html' ||
    preview.kind === 'csv'
  const isCodeVisible =
    preview.kind === 'code' ||
    preview.kind === 'json' ||
    (hasPreviewToggle && viewMode === 'source')

  const imgDims =
    imgDimsState?.key === preview.absolutePath
      ? { w: imgDimsState.w, h: imgDimsState.h }
      : null

  const parentDir = getParentDir(preview.relativePath)

  const handleCopyContent = (): void => {
    if (preview.content === undefined) return
    void navigator.clipboard.writeText(preview.content).then(() => {
      showToast('文件内容已复制', 'success')
    })
  }

  const handleCopyPath = (): void => {
    void navigator.clipboard.writeText(preview.relativePath).then(() => {
      showToast('文件路径已复制', 'success')
    })
  }

  const lineBadge = normalizedHighlight
    ? normalizedHighlight.end > normalizedHighlight.start
      ? `L${normalizedHighlight.start}-L${normalizedHighlight.end}`
      : `L${normalizedHighlight.start}`
    : null

  return (
    <div
      className={cn(
        'flex min-h-0 flex-1 flex-col bg-[var(--surface-canvas)] transition-opacity duration-150',
        isPlaceholderData && 'opacity-60'
      )}
    >
      {/* Single slim 40px white file bar — ZERO redundant path sub-bar */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2.5 border-b border-[var(--border-whisper)] bg-[var(--surface-canvas)] px-3.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {showBackButton && onBack && (
            <Tooltip content="返回目录树" side="bottom">
              <button
                type="button"
                aria-label="返回目录树"
                onClick={onBack}
                className="mr-0.5 inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                <ArrowLeft className="size-3.5" />
              </button>
            </Tooltip>
          )}
          <FileTypeIcon name={preview.name} className="size-3.5 shrink-0" />
          <Tooltip content={preview.relativePath} side="bottom">
            <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
              {preview.name}
            </span>
          </Tooltip>
          {parentDir && (
            <span
              title={preview.relativePath}
              className="min-w-0 shrink-[3] truncate font-mono text-[11.5px] text-[var(--text-tertiary)]"
            >
              {parentDir}
            </span>
          )}
          {lineBadge && (
            <span className="shrink-0 rounded-md bg-amber-500/12 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-amber-700 tabular-nums dark:bg-amber-400/15 dark:text-amber-300">
              {lineBadge}
            </span>
          )}
          <span className="shrink-0 text-[11.5px] text-[var(--text-tertiary)] tabular-nums">
            {formatBytes(preview.size)}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {hasPreviewToggle && (
            <div className="inline-flex items-center gap-0.5 rounded-lg bg-[var(--surface-pill)] p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('preview')}
                className={cn(
                  'inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-[11.5px] transition-[background-color,color] duration-120 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                  viewMode === 'preview'
                    ? 'bg-[var(--surface-elevated)] font-medium text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                )}
              >
                {preview.kind === 'csv' ? <Table2 className="size-3" /> : <Eye className="size-3" />}
                预览
              </button>
              <button
                type="button"
                onClick={() => setViewMode('source')}
                className={cn(
                  'inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-[11.5px] transition-[background-color,color] duration-120 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                  viewMode === 'source'
                    ? 'bg-[var(--surface-elevated)] font-medium text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                )}
              >
                <Code2 className="size-3" />
                源码
              </button>
            </div>
          )}

          {onMentionInChat && (
            <Tooltip content="在对话中引用此文件（@）" side="bottom">
              <button
                type="button"
                aria-label="在对话中引用此文件"
                onClick={() => {
                  onMentionInChat(preview.relativePath)
                  showToast(`已将 @${preview.name} 填入输入框`, 'info')
                }}
                className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                <AtSign className="size-3.5" />
              </button>
            </Tooltip>
          )}

          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <button
                  type="button"
                  aria-label="文件更多操作"
                  className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] data-[popup-open]:bg-[var(--surface-hover)] data-[popup-open]:text-[var(--text-primary)]"
                >
                  <MoreVertical className="size-3.5" />
                </button>
              }
            />
            <DropdownMenuContent side="bottom" align="end" className="w-[196px]">
              {preview.kind === 'json' && (
                <DropdownMenuItem onClick={() => setPrettyJson((v) => !v)}>
                  <Braces className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                  <span className="flex-1">格式化 JSON</span>
                  {prettyJson && <Check className="size-3.5 shrink-0 text-[var(--text-secondary)]" />}
                </DropdownMenuItem>
              )}

              {isCodeVisible && (
                <DropdownMenuItem onClick={() => setWrapOverride(!wrap)}>
                  <WrapText className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                  <span className="flex-1">自动换行</span>
                  {wrap && <Check className="size-3.5 shrink-0 text-[var(--text-secondary)]" />}
                </DropdownMenuItem>
              )}

              {(preview.kind === 'json' || isCodeVisible) && <DropdownMenuSeparator />}

              {preview.content !== undefined && (
                <DropdownMenuItem onClick={handleCopyContent}>
                  <Copy className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                  <span>复制全文</span>
                </DropdownMenuItem>
              )}

              <DropdownMenuItem onClick={handleCopyPath}>
                <Link2 className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                <span>复制路径</span>
              </DropdownMenuItem>

              <DropdownMenuSeparator />

              <DropdownMenuItem onClick={() => openInDefaultApp(preview.absolutePath)}>
                <ExternalLink className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                <span>用默认应用打开</span>
              </DropdownMenuItem>

              <DropdownMenuItem
                onClick={() => void window.workbenchApi.openInFinder(preview.absolutePath)}
              >
                <FolderOpen className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                <span>在访达中显示</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* Body rendered by file kind on pure clean canvas surface */}
      {preview.kind === 'markdown' && viewMode === 'preview' && (
        <div className="thin-scroll min-h-0 flex-1 overflow-y-auto bg-[var(--surface-canvas)]">
          <StreamingMarkdown
            content={preview.content ?? ''}
            className="mx-auto max-w-[46rem] px-6 py-5"
          />
        </div>
      )}

      {preview.kind === 'html' && viewMode === 'preview' && (
        <iframe
          title={preview.name}
          sandbox="allow-scripts"
          srcDoc={preview.content ?? ''}
          className="min-h-0 w-full flex-1 border-0 bg-white"
        />
      )}

      {preview.kind === 'svg' && viewMode === 'preview' && preview.dataUrl && (
        <div className="thin-scroll flex min-h-0 flex-1 flex-col items-center justify-center overflow-auto bg-[var(--surface-canvas)] p-8">
          <img
            src={preview.dataUrl}
            alt={preview.name}
            className="max-h-[72vh] max-w-full rounded-xl object-contain"
          />
        </div>
      )}

      {preview.kind === 'image' && preview.dataUrl && (
        <div className="thin-scroll flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-auto bg-[var(--surface-canvas)] p-8">
          <img
            src={preview.dataUrl}
            alt={preview.name}
            onLoad={(e) => {
              const el = e.currentTarget
              setImgDimsState({
                key: preview.absolutePath,
                w: el.naturalWidth,
                h: el.naturalHeight
              })
            }}
            className="max-h-[72vh] max-w-full rounded-xl object-contain shadow-xs"
          />
          {imgDims && (
            <span className="font-mono text-[11.5px] text-[var(--text-tertiary)] tabular-nums">
              {imgDims.w} × {imgDims.h} px · {preview.mimeType}
            </span>
          )}
        </div>
      )}

      {preview.kind === 'pdf' && preview.dataUrl && (
        <iframe
          title={preview.name}
          src={preview.dataUrl}
          className="min-h-0 w-full flex-1 border-0 bg-[var(--surface-canvas)]"
        />
      )}

      {preview.kind === 'audio' && preview.fileUrl && (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-[var(--surface-canvas)] px-6">
          <audio controls src={preview.fileUrl} className="w-full max-w-sm" />
          <span className="font-mono text-xs text-[var(--text-tertiary)]">{preview.mimeType}</span>
        </div>
      )}

      {preview.kind === 'video' && preview.fileUrl && (
        <div className="flex min-h-0 flex-1 items-center justify-center bg-[var(--surface-canvas)] p-6">
          <video controls src={preview.fileUrl} className="max-h-full max-w-full rounded-xl" />
        </div>
      )}

      {preview.kind === 'csv' && viewMode === 'preview' && preview.csvRows && (
        <div className="thin-scroll min-h-0 flex-1 overflow-auto bg-[var(--surface-canvas)]">
          <table className="w-full border-collapse text-left text-xs">
            {preview.csvRows[0] && (
              <thead className="sticky top-0 bg-[var(--surface-canvas)] text-[var(--text-secondary)]">
                <tr className="border-b border-[var(--border-whisper)]">
                  {preview.csvRows[0].map((cell, idx) => (
                    <th key={idx} className="px-3.5 py-2 font-medium whitespace-nowrap">
                      {cell}
                    </th>
                  ))}
                </tr>
              </thead>
            )}
            <tbody className="divide-y divide-[var(--border-whisper)]">
              {preview.csvRows.slice(1).map((row, rIdx) => (
                <tr key={rIdx} className="hover:bg-[var(--surface-hover)]">
                  {row.map((cell, cIdx) => (
                    <td
                      key={cIdx}
                      className="max-w-[260px] truncate px-3.5 py-2 text-[var(--text-primary)]"
                    >
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {preview.truncated && (
            <div className="border-t border-[var(--border-whisper)] px-3.5 py-2.5 text-center text-[11.5px] text-[var(--text-tertiary)]">
              仅预览前 200 行，切换「源码」或使用系统应用查看全部内容
            </div>
          )}
        </div>
      )}

      {isCodeVisible && (
        <CodeLinesView
          code={displayCode}
          language={preview.language ?? 'text'}
          wrap={wrap}
          highlightLines={normalizedHighlight}
          highlightNonce={highlightNonce}
        />
      )}

      {(preview.kind === 'binary' || preview.kind === 'too-large') && (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-[var(--surface-canvas)] px-6 text-center">
          <FileTypeIcon name={preview.name} className="size-8" />
          <div className="text-sm font-medium text-[var(--text-primary)]">{preview.name}</div>
          <div className="text-xs text-[var(--text-secondary)]">
            {preview.kind === 'too-large'
              ? `文件较大（${formatBytes(preview.size)}），为保持工作台流畅已跳过内嵌预览`
              : `二进制文件（${formatBytes(preview.size)} · ${preview.mimeType}）`}
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="primary"
              onClick={() => openInDefaultApp(preview.absolutePath)}
            >
              <ExternalLink className="size-3.5" />
              用默认应用打开
            </Button>
            <Button
              size="sm"
              variant="soft"
              onClick={() => void window.workbenchApi.openInFinder(preview.absolutePath)}
            >
              <FolderOpen className="size-3.5" />
              在访达中显示
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
