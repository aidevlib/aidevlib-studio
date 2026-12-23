import {
  createContext,
  isValidElement,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown'
import remend from 'remend'
import remarkGfm from 'remark-gfm'
import remarkCjkFriendly from 'remark-cjk-friendly'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import { ArrowUpRight, Check, Copy, FileText, ImageOff } from 'lucide-react'
import { splitTopLevelMarkdownBlocks } from './markdown-blocks'
import { chatMarkdownBlocks, type ChatMarkdownBlock } from './chat-markdown'
import { MarkdownDocumentCard } from './MarkdownDocumentCard'
import { remarkSafeBr } from './remark-safe-br'
import { remarkAutolinkLiteralProseBoundary } from './remark-autolink-literal-prose-boundary'
import { remarkSafeInlineMath } from './remark-safe-inline-math'
import { CodeBlockView } from './CodeBlockView'
import { MermaidBlock } from './MermaidBlock'
import { ImageLightbox } from '@/components/chat/ImageLightbox'
import { useWorkbenchStore } from '@/store/workbench-store'
import { showToast } from '@/components/ui/toast'
import {
  classifyChatHref,
  isLikelyInlineFilePath,
  openChatLink
} from '@/lib/chat-link-router'
import { cn } from '@/lib/cn'

const REMARK_PLUGINS: React.ComponentProps<typeof ReactMarkdown>['remarkPlugins'] = [
  remarkGfm,
  remarkAutolinkLiteralProseBoundary as never,
  remarkCjkFriendly,
  [remarkMath, { singleDollarTextMath: false }],
  remarkSafeInlineMath as never,
  remarkSafeBr
]
const REHYPE_PLUGINS = [rehypeKatex]

interface LightboxPayload {
  src: string
  alt?: string
  title?: string
  absolutePath?: string | null
}

interface LocalImageCacheEntry {
  dataUrl: string
  absolutePath: string
}

const localImageCache = new Map<string, LocalImageCacheEntry>()
const MAX_LOCAL_IMAGE_CACHE = 60

const InsideLinkContext = createContext(false)
const InsidePreContext = createContext(false)
const ImageLightboxContext = createContext<((payload: LightboxPayload) => void) | null>(null)
/** Stable getter for the whole message text, used as file-path resolution hints on click. */
const MessageTextContext = createContext<() => string>(() => '')

function extractPlainText(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node)
  }
  if (Array.isArray(node)) {
    return node.map(extractPlainText).join('')
  }
  if (isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractPlainText(node.props.children)
  }
  return ''
}

function hasActiveSelection(): boolean {
  if (typeof window === 'undefined') return false
  const sel = window.getSelection()
  return Boolean(sel && !sel.isCollapsed && sel.toString().trim().length > 0)
}

function toSvgDataUrl(rawSvg: string): string {
  let content = rawSvg.trim()
  if (/<svg\b/i.test(content) && !/\bxmlns\s*=/i.test(content)) {
    content = content.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"')
  }
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(content)}`
}

/**
 * Safe URL transform for react-markdown v10: preserves `file://`, Windows paths,
 * `:line` file references, and `data:image/*` (for `<img>`) while still stripping
 * unsafe schemes like `javascript:` or `data:text/html`.
 */
function chatUrlTransform(value: string, key: string): string {
  const trimmed = value.trim()
  if (!trimmed) return ''
  if (key === 'src' && /^data:image\/[a-z0-9.+-]+;/i.test(trimmed)) {
    return trimmed
  }
  if (classifyChatHref(trimmed) === 'file') {
    return trimmed
  }
  return defaultUrlTransform(trimmed)
}

function MarkdownAnchor({
  href,
  children,
  className,
  ...props
}: React.AnchorHTMLAttributes<HTMLAnchorElement>): React.JSX.Element {
  const safeHref = href ?? ''
  const kind = classifyChatHref(safeHref)
  const label = extractPlainText(children).trim() || undefined
  const getMessageText = useContext(MessageTextContext)

  const title =
    kind === 'web'
      ? '点击在右侧预览 · ⌘点击用默认浏览器打开'
      : kind === 'file'
        ? '点击在右侧查看文件'
        : kind === 'mailto'
          ? '打开默认邮件客户端'
          : props.title

  const handleClick = (e: React.MouseEvent<HTMLAnchorElement>): void => {
    e.preventDefault()
    if (hasActiveSelection()) return
    if (!safeHref) return
    void openChatLink(safeHref, {
      openExternalDirectly: e.metaKey || e.ctrlKey,
      label,
      contextText: getMessageText()
    })
  }

  return (
    <a
      href={safeHref || undefined}
      title={title}
      onClick={handleClick}
      className={cn(
        'group/link cursor-pointer',
        kind === 'file' && 'inline-flex items-baseline gap-0.5',
        className
      )}
      {...props}
    >
      <InsideLinkContext.Provider value={true}>
        {kind === 'file' && (
          <FileText
            aria-hidden="true"
            className="mr-0.5 inline-block size-3.5 shrink-0 translate-y-[2px] text-[var(--text-tertiary)] transition-colors duration-150 group-hover/link:text-[var(--text-primary)]"
          />
        )}
        {children}
        {kind === 'web' && (
          <ArrowUpRight
            aria-hidden="true"
            className="ml-0.5 inline-block size-3 shrink-0 translate-y-[1px] opacity-60 transition-[transform,opacity] duration-150 group-hover/link:translate-x-[1px] group-hover/link:opacity-100"
          />
        )}
      </InsideLinkContext.Provider>
    </a>
  )
}

function MarkdownCode({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLElement>): React.JSX.Element {
  const insidePre = useContext(InsidePreContext)
  const insideLink = useContext(InsideLinkContext)
  const getMessageText = useContext(MessageTextContext)
  const match = /language-([^\s]+)/.exec(className ?? '')
  const rawText = extractPlainText(children).replace(/\n$/, '')
  const isBlock = insidePre || Boolean(match) || rawText.includes('\n')

  if (!isBlock) {
    if (!insideLink && isLikelyInlineFilePath(rawText)) {
      return (
        <button
          type="button"
          title="点击在右侧查看文件"
          onClick={(e) => {
            if (hasActiveSelection()) return
            e.preventDefault()
            e.stopPropagation()
            void openChatLink(rawText, { contextText: getMessageText() })
          }}
          className="inline cursor-pointer rounded-md bg-[var(--surface-pill)] px-[0.42em] py-[0.14em] font-mono text-[0.86em] text-[var(--text-primary)] underline-offset-3 decoration-dotted select-text transition-[background-color,text-decoration-color] duration-120 hover:bg-[var(--surface-active)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
        >
          {children}
        </button>
      )
    }
    return (
      <code className={className} {...props}>
        {children}
      </code>
    )
  }

  const language = match?.[1] ?? 'text'
  if (language.toLowerCase() === 'mermaid') {
    return <MermaidBlock source={rawText} />
  }
  return <CodeBlockView code={rawText} language={language} />
}

const MarkdownImage = memo(function MarkdownImage({
  src,
  alt,
  title
}: React.ImgHTMLAttributes<HTMLImageElement>): React.JSX.Element | null {
  const openLightbox = useContext(ImageLightboxContext)
  const insideLink = useContext(InsideLinkContext)
  const activeProjectId = useWorkbenchStore((s) => s.activeProjectId)
  const projects = useWorkbenchStore((s) => s.projects)

  const activeProjectRoot = useMemo(
    () =>
      activeProjectId ? (projects.find((p) => p.id === activeProjectId)?.rootPath ?? null) : null,
    [activeProjectId, projects]
  )

  const rawSrc = typeof src === 'string' ? src.trim() : ''
  const isDirectSrc = /^(?:https?:\/\/|data:|blob:)/i.test(rawSrc)
  const cacheKey = isDirectSrc ? '' : `${activeProjectRoot ?? ''}::${rawSrc}`
  const cached = cacheKey ? (localImageCache.get(cacheKey) ?? null) : null

  const [resolvedState, setResolvedState] = useState<{
    key: string
    dataUrl: string | null
    absolutePath: string | null
    status: 'loaded' | 'error'
  } | null>(null)
  const [imgErrorKey, setImgErrorKey] = useState<string | null>(null)

  useEffect(() => {
    if (!rawSrc || isDirectSrc || cached) return
    let cancelled = false

    void window.workbenchApi
      .resolveChatFilePath(rawSrc, activeProjectRoot)
      .then(async (resolved) => {
        if (cancelled) return
        if (!resolved.exists || resolved.isDirectory) {
          setResolvedState({ key: cacheKey, dataUrl: null, absolutePath: null, status: 'error' })
          return
        }
        const preview = await window.workbenchApi.readLocalFilePreview(
          resolved.absolutePath,
          activeProjectRoot
        )
        if (cancelled) return

        const dataUrl =
          preview.dataUrl ??
          (preview.kind === 'svg' && preview.content ? toSvgDataUrl(preview.content) : null)

        if (!dataUrl) {
          setResolvedState({
            key: cacheKey,
            dataUrl: null,
            absolutePath: resolved.absolutePath,
            status: 'error'
          })
          return
        }

        if (localImageCache.size >= MAX_LOCAL_IMAGE_CACHE) {
          const oldest = localImageCache.keys().next().value
          if (oldest) localImageCache.delete(oldest)
        }
        localImageCache.set(cacheKey, { dataUrl, absolutePath: resolved.absolutePath })
        setResolvedState({
          key: cacheKey,
          dataUrl,
          absolutePath: resolved.absolutePath,
          status: 'loaded'
        })
      })
      .catch(() => {
        if (!cancelled) {
          setResolvedState({ key: cacheKey, dataUrl: null, absolutePath: null, status: 'error' })
        }
      })

    return () => {
      cancelled = true
    }
  }, [activeProjectRoot, cacheKey, cached, isDirectSrc, rawSrc])

  if (!rawSrc) return null

  const currentLocal = cached
    ? { status: 'loaded' as const, dataUrl: cached.dataUrl, absolutePath: cached.absolutePath }
    : resolvedState?.key === cacheKey
      ? resolvedState
      : null

  const effectiveSrc = isDirectSrc ? rawSrc : (currentLocal?.dataUrl ?? null)
  const effectiveAbsPath = isDirectSrc ? null : (currentLocal?.absolutePath ?? null)
  const hasLoadError =
    imgErrorKey === (effectiveSrc ?? rawSrc) || (!isDirectSrc && currentLocal?.status === 'error')

  // Render phrasing elements ONLY (`button` / `span` / `img`), since Markdown wraps images in `<p>`.
  if (hasLoadError) {
    if (insideLink) {
      return (
        <span className="my-1.5 inline-flex max-w-full items-center gap-1.5 rounded-lg bg-[var(--surface-pill)] px-2.5 py-1 text-xs text-[var(--text-secondary)]">
          <ImageOff className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
          <span className="truncate">{alt || rawSrc}</span>
        </span>
      )
    }
    return (
      <button
        type="button"
        title={isDirectSrc ? '图片加载失败' : '点击在右侧尝试打开本地文件'}
        onClick={() => {
          if (!isDirectSrc) {
            void openChatLink(rawSrc, { label: alt || rawSrc })
          }
        }}
        className="my-1.5 inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--surface-pill)] px-2.5 py-1 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
      >
        <ImageOff className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
        <span className="truncate">{alt || rawSrc}</span>
      </button>
    )
  }

  if (!effectiveSrc) {
    return (
      <span className="my-1.5 inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-pill)] px-2.5 py-1 text-xs text-[var(--text-tertiary)]">
        <span className="size-2 animate-pulse rounded-full bg-[var(--text-tertiary)]" />
        <span>正在加载图片…</span>
      </span>
    )
  }

  if (insideLink) {
    return (
      <img
        src={effectiveSrc}
        alt={alt ?? ''}
        title={title}
        onError={() => setImgErrorKey(effectiveSrc)}
        className="!my-0 inline-block max-h-[420px] max-w-full rounded-xl object-contain"
      />
    )
  }

  return (
    <button
      type="button"
      title="点击放大查看图片"
      onClick={() => {
        openLightbox?.({
          src: effectiveSrc,
          alt: alt || undefined,
          title: title || alt || rawSrc.split(/[\\/]/).pop() || undefined,
          absolutePath: effectiveAbsPath
        })
      }}
      className="my-2 inline-block max-w-full cursor-zoom-in rounded-xl border-0 bg-transparent p-0 text-left align-middle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
    >
      <img
        src={effectiveSrc}
        alt={alt ?? ''}
        title={title}
        onError={() => setImgErrorKey(effectiveSrc)}
        className="!my-0 block max-h-[420px] max-w-full rounded-xl object-contain transition-opacity duration-150 hover:opacity-95"
      />
    </button>
  )
})

function MarkdownTable({
  children,
  className,
  ...props
}: React.TableHTMLAttributes<HTMLTableElement>): React.JSX.Element {
  const tableRef = useRef<HTMLTableElement | null>(null)
  const [copied, setCopied] = useState(false)

  const handleCopyTable = (): void => {
    const tableEl = tableRef.current
    if (!tableEl) return
    const rows = Array.from(tableEl.querySelectorAll('tr'))
    const tsv = rows
      .map((row) =>
        Array.from(row.querySelectorAll('th, td'))
          .map((cell) => (cell.textContent ?? '').replace(/\s+/g, ' ').trim())
          .join('\t')
      )
      .join('\n')
    if (!tsv) return

    void navigator.clipboard.writeText(tsv).then(() => {
      setCopied(true)
      showToast('表格已复制为 TSV', 'success')
      setTimeout(() => setCopied(false), 1600)
    })
  }

  return (
    <div className="group/table relative my-3">
      <button
        type="button"
        onClick={handleCopyTable}
        className="absolute top-1 right-1 z-10 inline-flex cursor-pointer items-center gap-1 rounded-md bg-[var(--surface-elevated)]/92 px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] opacity-0 shadow-xs backdrop-blur-sm transition-[opacity,background-color,color] duration-150 group-focus-within/table:opacity-100 group-hover/table:opacity-100 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
      >
        {copied ? (
          <>
            <Check className="size-3 text-emerald-500" />
            <span>已复制</span>
          </>
        ) : (
          <>
            <Copy className="size-3" />
            <span>复制表格</span>
          </>
        )}
      </button>
      <div className="thin-scroll overflow-x-auto">
        <table ref={tableRef} className={cn('!my-0', className)} {...props}>
          {children}
        </table>
      </div>
    </div>
  )
}

const markdownComponents: Components = {
  a: MarkdownAnchor,
  pre: ({ children }) => (
    <InsidePreContext.Provider value={true}>{children}</InsidePreContext.Provider>
  ),
  code: MarkdownCode,
  img: MarkdownImage,
  table: MarkdownTable
}

const MemoMarkdownBlock = memo(function MemoMarkdownBlock({
  content,
  streaming
}: {
  content: string
  streaming: boolean
}): React.JSX.Element {
  const safeContent = useMemo(() => (streaming ? remend(content) : content), [content, streaming])

  return (
    <div className={streaming ? 'wb-fade-word' : undefined}>
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={REHYPE_PLUGINS}
        urlTransform={chatUrlTransform}
        components={markdownComponents}
      >
        {safeContent}
      </ReactMarkdown>
    </div>
  )
})

export const StreamingMarkdown = memo(function StreamingMarkdown({
  content,
  streaming = false,
  chatItemId,
  className
}: {
  content: string
  streaming?: boolean
  chatItemId?: string
  className?: string
}): React.JSX.Element {
  const blocks = useMemo<ChatMarkdownBlock[]>(
    () => chatItemId ? chatMarkdownBlocks(content, streaming) : splitTopLevelMarkdownBlocks(content),
    [chatItemId, content, streaming]
  )
  const [lightboxImage, setLightboxImage] = useState<LightboxPayload | null>(null)
  const contentRef = useRef(content)
  useEffect(() => {
    contentRef.current = content
  }, [content])
  const getMessageText = useCallback(() => contentRef.current, [])

  const handleOpenImage = useCallback((payload: LightboxPayload) => {
    setLightboxImage(payload)
  }, [])

  return (
    <ImageLightboxContext.Provider value={handleOpenImage}>
      <MessageTextContext.Provider value={getMessageText}>
        <div className={cn('wb-prose', className)}>
          {blocks.map((block, index) => block.document && chatItemId ? (
            <MarkdownDocumentCard
              key={block.key}
              itemId={chatItemId}
              content={block.content}
              startOffset={block.startOffset}
              pending={Boolean(block.pending)}
            />
          ) : (
            <MemoMarkdownBlock
              key={block.key}
              content={block.content}
              streaming={streaming && index === blocks.length - 1}
            />
          ))}
        </div>
      </MessageTextContext.Provider>
      <ImageLightbox
        open={lightboxImage !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setLightboxImage(null)
        }}
        src={lightboxImage?.src ?? null}
        alt={lightboxImage?.alt}
        title={lightboxImage?.title}
        absolutePath={lightboxImage?.absolutePath}
      />
    </ImageLightboxContext.Provider>
  )
})
