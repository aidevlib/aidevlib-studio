import { memo, useEffect, useState } from 'react'
import { Check, ChevronDown, ChevronUp, Copy, Eye, WrapText } from 'lucide-react'
import { useWorkbenchStore } from '@/store/workbench-store'
import { showToast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'

type HighlightFn = (code: string, lang: string, isDark: boolean) => Promise<string | null>

let shikiPromise: Promise<HighlightFn> | null = null
const highlightCache = new Map<string, string>()

const COLLAPSE_LINE_THRESHOLD = 36

function resolvePreviewArtifactLang(
  rawLang: string,
  code: string
): 'svg' | 'html' | 'markdown' | null {
  const lower = rawLang.trim().toLowerCase()
  if (lower === 'svg') return 'svg'
  if (lower === 'xml' && code.includes('<svg')) return 'svg'
  if (lower === 'html' || lower === 'htm') return 'html'
  if (lower === 'markdown' || lower === 'md') return 'markdown'
  return null
}

function loadShikiHighlighter(): Promise<HighlightFn> {
  shikiPromise ??= import('shiki').then(({ codeToHtml }) => {
    return async (code: string, lang: string, isDark: boolean) => {
      const cacheKey = `${isDark ? 'd' : 'l'}:${lang}:${code}`
      const hit = highlightCache.get(cacheKey)
      if (hit) return hit
      try {
        const html = await codeToHtml(code, {
          lang: lang || 'text',
          theme: isDark ? 'github-dark-default' : 'github-light'
        })
        if (highlightCache.size > 300) {
          const oldest = highlightCache.keys().next().value
          if (oldest) highlightCache.delete(oldest)
        }
        highlightCache.set(cacheKey, html)
        return html
      } catch {
        return null
      }
    }
  })
  return shikiPromise
}

export const CodeBlockView = memo(function CodeBlockView({
  code,
  language
}: {
  code: string
  language: string
}): React.JSX.Element {
  const defaultWordWrap = useWorkbenchStore((s) => s.settings.codeWordWrap)
  const [copied, setCopied] = useState(false)
  const [wrapOverride, setWrapOverride] = useState<boolean | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [highlightState, setHighlightState] = useState<{ key: string; html: string } | null>(null)
  const [isDark, setIsDark] = useState(() =>
    typeof document !== 'undefined' ? document.documentElement.classList.contains('dark') : true
  )

  const wordWrap = wrapOverride ?? defaultWordWrap
  const lineCount = code.length === 0 ? 0 : code.split('\n').length
  const isCollapsible = lineCount > COLLAPSE_LINE_THRESHOLD
  const isCollapsed = isCollapsible && !expanded
  const previewLang = resolvePreviewArtifactLang(language, code)
  const cleanLang = language.trim().toLowerCase() || 'text'
  const canHighlight = cleanLang !== 'text' && cleanLang !== 'plaintext' && code.length <= 40_000
  const highlightKey = `${cleanLang}\0${isDark ? '1' : '0'}\0${code}`
  const highlightedHtml =
    canHighlight && highlightState?.key === highlightKey ? highlightState.html : null

  useEffect(() => {
    const observer = new MutationObserver(() => {
      setIsDark(document.documentElement.classList.contains('dark'))
    })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!canHighlight) return
    let active = true
    const shikiLang = cleanLang === 'svg' ? 'xml' : cleanLang
    void loadShikiHighlighter()
      .then((fn) => fn(code, shikiLang, isDark))
      .then((html) => {
        if (active && html) {
          setHighlightState({ key: highlightKey, html })
        }
      })
    return () => {
      active = false
    }
  }, [canHighlight, cleanLang, code, highlightKey, isDark])

  const handleCopy = (): void => {
    void navigator.clipboard.writeText(code).then(() => {
      setCopied(true)
      showToast('代码已复制到剪贴板', 'success')
      setTimeout(() => setCopied(false), 1600)
    })
  }

  const handlePreview = (): void => {
    if (!previewLang) return
    const labelLang = (language.trim() || previewLang).toUpperCase()
    useWorkbenchStore.getState().openArtifactPreview({
      title: `${labelLang} 预览`,
      language: previewLang,
      content: code
    })
  }

  return (
    <div className="my-3.5 overflow-hidden rounded-2xl bg-[var(--surface-code)]">
      <div className="flex h-9 items-center justify-between gap-2 bg-[var(--surface-code-header)] px-3.5 text-xs text-[var(--text-secondary)]">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-mono text-[11px] font-medium tracking-wide lowercase">
            {language || 'text'}
          </span>
          {isCollapsible && (
            <span className="shrink-0 font-mono text-[10.5px] text-[var(--text-tertiary)] tabular-nums">
              {lineCount} 行
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            aria-pressed={wordWrap}
            title={wordWrap ? '关闭自动换行' : '开启自动换行'}
            onClick={() => setWrapOverride(!wordWrap)}
            className={cn(
              'inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] transition-[background-color,color] duration-150',
              wordWrap
                ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                : 'font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
            )}
          >
            <WrapText className="size-3.5" />
            <span>换行</span>
          </button>

          {previewLang && (
            <button
              type="button"
              title="在右侧画布预览"
              onClick={handlePreview}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] transition-[background-color,color] duration-150 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              <Eye className="size-3.5" />
              <span>预览</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] transition-[background-color,color] duration-150 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
          >
            {copied ? (
              <>
                <Check className="size-3.5 text-emerald-500" />
                <span>已复制</span>
              </>
            ) : (
              <>
                <Copy className="size-3.5" />
                <span>复制代码</span>
              </>
            )}
          </button>
        </div>
      </div>

      <div className={cn('relative', isCollapsed && 'max-h-[420px] overflow-y-hidden')}>
        <div
          className={cn(
            'thin-scroll px-4 py-3.5 font-mono text-[13px] leading-[1.6]',
            wordWrap ? 'overflow-x-hidden' : 'overflow-x-auto'
          )}
        >
          {highlightedHtml ? (
            <div
              className={cn(
                '[&>pre]:!m-0 [&>pre]:!bg-transparent [&>pre]:!p-0 [&>pre>code]:font-mono',
                wordWrap &&
                  '[&>pre]:break-words [&>pre]:whitespace-pre-wrap [&>pre>code]:break-words [&>pre>code]:whitespace-pre-wrap'
              )}
              dangerouslySetInnerHTML={{ __html: highlightedHtml }}
            />
          ) : (
            <pre
              className={cn(
                'm-0 bg-transparent p-0 text-[var(--text-primary)]',
                wordWrap && 'break-words whitespace-pre-wrap'
              )}
            >
              <code>{code}</code>
            </pre>
          )}
        </div>

        {isCollapsed && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-[var(--surface-code)] via-[var(--surface-code)]/85 to-transparent"
          />
        )}
      </div>

      {isCollapsible && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex w-full cursor-pointer items-center justify-center gap-1.5 border-t border-[var(--border-whisper)] bg-[var(--surface-code-header)]/45 py-1.5 text-[11.5px] font-medium text-[var(--text-secondary)] transition-[background-color,color] duration-150 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
        >
          {expanded ? (
            <>
              <ChevronUp className="size-3.5" />
              <span>收起</span>
            </>
          ) : (
            <>
              <ChevronDown className="size-3.5" />
              <span>展开全部 {lineCount} 行</span>
            </>
          )}
        </button>
      )}
    </div>
  )
})
