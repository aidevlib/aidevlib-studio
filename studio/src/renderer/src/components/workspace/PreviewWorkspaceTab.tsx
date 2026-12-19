import { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react'
import {
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileText,
  FileWarning,
  FolderOpen,
  Globe,
  Grid2x2,
  Image,
  MessageSquarePlus,
  MoreVertical,
  RefreshCw,
  Workflow,
  WrapText,
  X,
  ZoomIn,
  ZoomOut
} from 'lucide-react'
import type { FilePreviewData } from '@shared/ipc-contract'
import { turnItemStore, useWorkbenchStore, type PreviewTarget } from '@/store/workbench-store'
import { useKeyedEntity } from '@/store/keyed-entity-store'
import { chatDocuments, documentInfo, wrapMarkdown } from '@/components/markdown/chat-markdown'
import { downloadMarkdown } from '@/components/markdown/MarkdownDocumentCard'
import { MarkdownDocumentWithToc } from '@/components/markdown/MarkdownDocumentWithToc'
import { MermaidBlock } from '@/components/markdown/MermaidBlock'
import { CodeLinesView, FileViewerPane } from './FileViewerPane'
import { WebPreviewPane } from './WebPreviewPane'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/menu'
import { Tooltip } from '@/components/ui/tooltip'
import { showToast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'

const EXT_TO_SHIKI_LANG: Readonly<Record<string, string>> = {
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'jsx',
  json: 'json',
  jsonc: 'jsonc',
  md: 'markdown',
  mdx: 'mdx',
  css: 'css',
  scss: 'scss',
  less: 'less',
  html: 'html',
  htm: 'html',
  xml: 'xml',
  svg: 'xml',
  py: 'python',
  rs: 'rust',
  go: 'go',
  java: 'java',
  kt: 'kotlin',
  swift: 'swift',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  php: 'php',
  rb: 'ruby',
  sql: 'sql',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'toml',
  vue: 'vue',
  svelte: 'svelte',
  graphql: 'graphql',
  prisma: 'prisma',
  lua: 'lua',
  dart: 'dart'
}

function inferCodeLanguage(title: string, sourceFilePath?: string): string {
  const candidates = [sourceFilePath, title].filter((v): v is string => Boolean(v))
  for (const candidate of candidates) {
    const base = candidate.split(/[\\/]/).pop()?.trim().toLowerCase() ?? ''
    if (!base) continue
    if (base === 'dockerfile' || base.startsWith('dockerfile.')) return 'dockerfile'
    if (base === 'makefile') return 'makefile'
    const dotIdx = base.lastIndexOf('.')
    if (dotIdx > 0 && dotIdx < base.length - 1) {
      const ext = base.slice(dotIdx + 1)
      if (EXT_TO_SHIKI_LANG[ext]) return EXT_TO_SHIKI_LANG[ext]
    }
  }
  return 'text'
}

function toSvgDataUrl(rawSvg: string): string {
  let content = rawSvg.trim()
  if (/<svg\b/i.test(content) && !/\bxmlns\s*=/i.test(content)) {
    content = content.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"')
  }
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(content)}`
}

const CHECKERBOARD_STYLE: React.CSSProperties = {
  backgroundImage:
    'linear-gradient(45deg, rgba(128,128,128,0.12) 25%, transparent 25%), linear-gradient(-45deg, rgba(128,128,128,0.12) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(128,128,128,0.12) 75%), linear-gradient(-45deg, transparent 75%, rgba(128,128,128,0.12) 75%)',
  backgroundSize: '16px 16px',
  backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px'
}

function FilePreviewBody({
  target
}: {
  target: Extract<PreviewTarget, { kind: 'file' }>
}): React.JSX.Element {
  const activeProjectId = useWorkbenchStore((s) => s.activeProjectId)
  const projects = useWorkbenchStore((s) => s.projects)
  const seedComposerDraft = useWorkbenchStore((s) => s.seedComposerDraft)

  const activeProjectRoot = useMemo(
    () => (activeProjectId ? (projects.find((p) => p.id === activeProjectId)?.rootPath ?? null) : null),
    [activeProjectId, projects]
  )

  const [reloadSeq, setReloadSeq] = useState(0)
  const requestKey = `${target.absolutePath}::${target.nonce}::${activeProjectRoot ?? ''}::${reloadSeq}`
  const [fetchState, setFetchState] = useState<{
    resolvedKey: string | null
    preview: FilePreviewData | null
    error: string | null
  }>({
    resolvedKey: null,
    preview: null,
    error: null
  })

  useEffect(() => {
    let cancelled = false

    void window.workbenchApi
      .readLocalFilePreview(target.absolutePath, activeProjectRoot)
      .then((data) => {
        if (!cancelled) {
          setFetchState({
            resolvedKey: requestKey,
            preview: data,
            error: null
          })
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setFetchState((prev) => ({
            resolvedKey: requestKey,
            preview: prev.preview,
            error: err instanceof Error ? err.message : String(err)
          }))
        }
      })

    return () => {
      cancelled = true
    }
  }, [activeProjectRoot, requestKey, target.absolutePath])

  const isFetching = fetchState.resolvedKey !== requestKey
  const preview = fetchState.preview
  const error = fetchState.resolvedKey === requestKey ? fetchState.error : null

  const handleOpenExternally = useCallback(() => {
    void window.workbenchApi.openLocalPath(target.absolutePath).then((res) => {
      if (!res.ok) {
        showToast(res.error || '无法在默认应用中打开文件', 'error')
      }
    })
  }, [target.absolutePath])

  const highlightLines = useMemo(
    () =>
      target.startLine !== undefined
        ? { start: target.startLine, end: target.endLine }
        : null,
    [target.endLine, target.startLine]
  )

  if (error) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-[var(--surface-canvas)] px-6 text-center">
        <div className="inline-flex size-10 items-center justify-center rounded-full bg-rose-500/10 text-rose-500">
          <FileWarning className="size-5" />
        </div>
        <div className="space-y-1">
          <div className="text-sm font-medium text-[var(--text-primary)]">无法预览此本地文件</div>
          <div className="max-w-md break-all font-mono text-[11.5px] text-[var(--text-secondary)]">
            {target.absolutePath}
          </div>
          <div className="max-w-md text-xs text-[var(--text-tertiary)]">{error}</div>
        </div>
        <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
          <Button variant="soft" size="sm" onClick={() => setReloadSeq((n) => n + 1)}>
            <RefreshCw className="size-3.5" />
            重试
          </Button>
          <Button
            variant="soft"
            size="sm"
            onClick={() => void window.workbenchApi.openInFinder(target.absolutePath)}
          >
            <FolderOpen className="size-3.5" />
            在访达中显示
          </Button>
          <Button variant="primary" size="sm" onClick={handleOpenExternally}>
            <ExternalLink className="size-3.5" />
            用默认应用打开
          </Button>
        </div>
      </div>
    )
  }

  return (
    <FileViewerPane
      preview={preview}
      loading={isFetching && preview === null}
      isPlaceholderData={isFetching && preview !== null}
      error={null}
      showBackButton={false}
      highlightLines={highlightLines}
      highlightNonce={target.nonce}
      onOpenExternally={handleOpenExternally}
      onMentionInChat={(relPath) => seedComposerDraft(`@${relPath} `)}
    />
  )
}

function artifactLanguageMeta(
  language: Extract<PreviewTarget, { kind: 'artifact' }>['language']
): {
  label: string
  icon: React.ComponentType<{ className?: string }>
} {
  switch (language) {
    case 'markdown':
      return { label: 'Markdown', icon: FileText }
    case 'svg':
      return { label: 'SVG', icon: Image }
    case 'html':
      return { label: 'HTML', icon: Globe }
    case 'mermaid':
      return { label: 'Mermaid', icon: Workflow }
    case 'code':
      return { label: 'Code', icon: Code2 }
  }
}

function SvgArtifactViewer({
  title,
  content
}: {
  title: string
  content: string
}): React.JSX.Element {
  const [checkerboard, setCheckerboard] = useState(false)
  const [zoom, setZoom] = useState(100)
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null)

  const dataUrl = useMemo(() => toSvgDataUrl(content), [content])

  const handleZoomOut = (): void => setZoom((z) => Math.max(25, z - 25))
  const handleZoomIn = (): void => setZoom((z) => Math.min(300, z + 25))

  const sizedStyle: React.CSSProperties | undefined =
    naturalSize && naturalSize.w > 0 && naturalSize.h > 0
      ? {
          width: `${Math.round((naturalSize.w * zoom) / 100)}px`,
          height: `${Math.round((naturalSize.h * zoom) / 100)}px`,
          maxWidth: 'none'
        }
      : {
          transform: `scale(${zoom / 100})`,
          transformOrigin: 'center center'
        }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--surface-canvas)]">
      {/* Slim canvas controls for transparency grid & zoom */}
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-whisper)] bg-[var(--surface-canvas)] px-3.5">
        <span className="font-mono text-[11px] text-[var(--text-tertiary)] tabular-nums">
          {naturalSize ? `${naturalSize.w} × ${naturalSize.h} px` : '矢量预览'}
        </span>

        <div className="flex items-center gap-1">
          <Tooltip content={checkerboard ? '关闭透明网格背景' : '开启透明网格背景'} side="bottom">
            <button
              type="button"
              aria-label="切换网格背景"
              aria-pressed={checkerboard}
              onClick={() => setCheckerboard((v) => !v)}
              className={cn(
                'inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-[11px] transition-[background-color,color] duration-120',
                checkerboard
                  ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
              )}
            >
              <Grid2x2 className="size-3" />
              网格
            </button>
          </Tooltip>

          <div className="inline-flex items-center gap-0.5 rounded-md bg-[var(--surface-pill)] p-0.5">
            <Tooltip content="缩小" side="bottom">
              <button
                type="button"
                aria-label="缩小"
                disabled={zoom <= 25}
                onClick={handleZoomOut}
                className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-35"
              >
                <ZoomOut className="size-3" />
              </button>
            </Tooltip>

            <Tooltip content="重置为 100%" side="bottom">
              <button
                type="button"
                aria-label="重置缩放"
                onClick={() => setZoom(100)}
                className="inline-flex h-5 min-w-[40px] cursor-pointer items-center justify-center rounded px-1 font-mono text-[10.5px] text-[var(--text-primary)] tabular-nums hover:bg-[var(--surface-hover)]"
              >
                {zoom}%
              </button>
            </Tooltip>

            <Tooltip content="放大" side="bottom">
              <button
                type="button"
                aria-label="放大"
                disabled={zoom >= 300}
                onClick={handleZoomIn}
                className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-35"
              >
                <ZoomIn className="size-3" />
              </button>
            </Tooltip>
          </div>
        </div>
      </div>

      {/* SVG render viewport */}
      <div
        style={checkerboard ? CHECKERBOARD_STYLE : undefined}
        className={cn(
          'thin-scroll flex min-h-0 flex-1 items-center justify-center overflow-auto p-8',
          !checkerboard && 'bg-[var(--surface-canvas)]'
        )}
      >
        <img
          src={dataUrl}
          alt={title}
          onLoad={(e) => {
            const img = e.currentTarget
            if (img.naturalWidth > 0 && img.naturalHeight > 0) {
              setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight })
            }
          }}
          style={sizedStyle}
          className="shrink-0 object-contain transition-[width,height,transform] duration-150"
        />
      </div>
    </div>
  )
}

// Subscribe to the chosen document even when its chat row unmounts. Keep
// the preview nonce stable so streaming preserves scrolling and source mode.
function LiveMarkdownPreview({
  target,
  itemId,
  startOffset
}: {
  target: Extract<PreviewTarget, { kind: 'artifact' }>
  itemId: string
  startOffset: number
}): React.JSX.Element {
  const item = useDeferredValue(useKeyedEntity(turnItemStore, itemId))
  const current = useMemo(() => {
    if (!item) return target
    const doc = chatDocuments(item.text, item.status === 'streaming')
      .find((block) => block.startOffset === startOffset)
    if (!doc) return target
    return { ...target, title: documentInfo(doc.content).title, content: doc.content }
  }, [target, item, startOffset])
  return <ArtifactPreviewBody target={current} />
}

function ArtifactPreviewBody({
  target
}: {
  target: Extract<PreviewTarget, { kind: 'artifact' }>
}): React.JSX.Element {
  const defaultCodeWordWrap = useWorkbenchStore((s) => s.settings.codeWordWrap)
  const seedComposerDraft = useWorkbenchStore((s) => s.seedComposerDraft)
  const closePreview = useWorkbenchStore((s) => s.closePreview)

  const [viewModeState, setViewModeState] = useState<{
    nonce: number
    mode: 'preview' | 'source'
  } | null>(null)
  const [wrapOverride, setWrapOverride] = useState<boolean | null>(null)
  const [copied, setCopied] = useState(false)

  const hasPreviewToggle = target.language !== 'code'
  const viewMode: 'preview' | 'source' = !hasPreviewToggle
    ? 'source'
    : viewModeState?.nonce === target.nonce
      ? viewModeState.mode
      : 'preview'
  const wrap = wrapOverride ?? defaultCodeWordWrap

  const { label: langBadge, icon: LangIcon } = artifactLanguageMeta(target.language)
  const sourceLanguage = useMemo(() => {
    switch (target.language) {
      case 'markdown':
        return 'markdown'
      case 'svg':
        return 'xml'
      case 'html':
        return 'html'
      case 'mermaid':
        return 'mermaid'
      case 'code':
        return inferCodeLanguage(target.title, target.sourceFilePath)
    }
  }, [target.language, target.sourceFilePath, target.title])

  const handleCopy = (): void => {
    void navigator.clipboard.writeText(target.content).then(() => {
      setCopied(true)
      showToast(target.language === 'markdown' ? 'Markdown 已复制' : '内容已复制到剪贴板', 'success')
      setTimeout(() => setCopied(false), 1500)
    }).catch(() => showToast('复制失败，请切到源码后手动复制', 'error'))
  }

  const handleSendToChat = (): void => {
    let draft: string
    if (target.sourceFilePath) {
      draft = `关于「${target.title}」（${target.sourceFilePath}）：\n`
    } else if (target.content.length <= 2400) {
      const fenceLang = target.language === 'code' ? sourceLanguage : target.language
      const snippet = fenceLang === 'markdown'
        ? wrapMarkdown(target.content)
        : `\`\`\`${fenceLang}\n${target.content}\n\`\`\``
      draft = `请基于以下「${target.title}」继续修改：\n${snippet}\n`
    } else {
      draft = `请基于「${target.title}」继续修改：\n`
    }
    seedComposerDraft(draft)
    showToast('已填入对话输入框', 'info')
  }

  const handleOpenSourceFile = (): void => {
    if (!target.sourceFilePath) return
    void window.workbenchApi.openLocalPath(target.sourceFilePath).then((res) => {
      if (!res.ok) {
        showToast(res.error || '无法在默认应用中打开文件', 'error')
      }
    })
  }

  const isSourceVisible = !hasPreviewToggle || viewMode === 'source'

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--surface-canvas)]">
      {/* Single slim 40px Canvas / Document reader header — zero extra path sub-bar */}
      <div className="@container flex h-10 shrink-0 items-center justify-between gap-2.5 border-b border-[var(--border-whisper)] bg-[var(--surface-canvas)] px-3.5">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <LangIcon className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
          <Tooltip
            content={
              target.sourceFilePath ? `${target.title} · ${target.sourceFilePath}` : target.title
            }
            side="bottom"
          >
            <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
              {target.title}
            </span>
          </Tooltip>
          <span className="hidden shrink-0 rounded-md bg-[var(--surface-pill)] px-1.5 py-0.5 font-mono text-[10px] font-normal tracking-wide text-[var(--text-tertiary)] uppercase @min-[540px]:block">
            {langBadge}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {hasPreviewToggle && (
            <div className="inline-flex items-center gap-0.5 rounded-lg bg-[var(--surface-pill)] p-0.5">
              <button
                type="button"
                onClick={() => setViewModeState({ nonce: target.nonce, mode: 'preview' })}
                className={cn(
                  'inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-[11.5px] transition-[background-color,color] duration-120 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                  viewMode === 'preview'
                    ? 'bg-[var(--surface-elevated)] font-medium text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                )}
              >
                <Eye className="size-3" />
                预览
              </button>
              <button
                type="button"
                onClick={() => setViewModeState({ nonce: target.nonce, mode: 'source' })}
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

          <Tooltip content={target.language === 'markdown' ? '复制 Markdown' : '复制全文'} side="bottom">
            <button
              type="button"
              aria-label={target.language === 'markdown' ? '复制 Markdown' : '复制全文'}
              onClick={handleCopy}
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 text-xs text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              {copied ? (
                <Check className="size-3.5 text-emerald-500" />
              ) : (
                <Copy className="size-3.5" />
              )}
              <span className="hidden @min-[440px]:inline">复制</span>
            </button>
          </Tooltip>

          {target.language === 'markdown' && (
            <Tooltip content="下载 .md" side="bottom">
              <button
                type="button"
                aria-label="下载 .md"
                onClick={() => void downloadMarkdown(target.title, target.content)}
                className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                <Download className="size-3.5" />
              </button>
            </Tooltip>
          )}

          <Tooltip content="填入对话输入框" side="bottom">
            <button
              type="button"
              aria-label="填入对话"
              onClick={handleSendToChat}
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 text-xs text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              <MessageSquarePlus className="size-3.5" />
              <span className="hidden @min-[490px]:inline">填入对话</span>
            </button>
          </Tooltip>

          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <button
                  type="button"
                  aria-label="预览更多操作"
                  className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] data-[popup-open]:bg-[var(--surface-hover)] data-[popup-open]:text-[var(--text-primary)]"
                >
                  <MoreVertical className="size-3.5" />
                </button>
              }
            />
            <DropdownMenuContent side="bottom" align="end" className="w-[188px]">
              {isSourceVisible && (
                <DropdownMenuItem onClick={() => setWrapOverride(!wrap)}>
                  <WrapText className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                  <span className="flex-1">自动换行</span>
                  {wrap && <Check className="size-3.5 shrink-0 text-[var(--text-secondary)]" />}
                </DropdownMenuItem>
              )}
              {target.sourceFilePath && (
                <DropdownMenuItem onClick={handleOpenSourceFile}>
                  <ExternalLink className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                  <span>打开源文件</span>
                </DropdownMenuItem>
              )}
              {(isSourceVisible || target.sourceFilePath) && <DropdownMenuSeparator />}
              <DropdownMenuItem onClick={closePreview}>
                <X className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                <span>关闭当前预览</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* Artifact preview or source body */}
      {isSourceVisible ? (
        <CodeLinesView code={target.content} language={sourceLanguage} wrap={wrap} />
      ) : target.language === 'markdown' ? (
        <MarkdownDocumentWithToc
          content={target.content}
          scrollKey={`artifact:${target.nonce}`}
          maxWidthClassName="max-w-[46rem]"
          className="bg-[var(--surface-canvas)]"
        />
      ) : target.language === 'svg' ? (
        <SvgArtifactViewer key={target.nonce} title={target.title} content={target.content} />
      ) : target.language === 'html' ? (
        <iframe
          title={target.title}
          sandbox="allow-scripts"
          srcDoc={target.content}
          className="h-full min-h-0 w-full flex-1 border-0 bg-white"
        />
      ) : (
        <div className="thin-scroll min-h-0 flex-1 overflow-auto bg-[var(--surface-canvas)] px-6 py-5">
          <MermaidBlock source={target.content} />
        </div>
      )}
    </div>
  )
}

export interface PreviewWorkspaceTabProps {
  target: PreviewTarget
}

export function PreviewWorkspaceTab({ target }: PreviewWorkspaceTabProps): React.JSX.Element {
  switch (target.kind) {
    case 'web':
      return <WebPreviewPane target={target} />
    case 'file':
      return <FilePreviewBody target={target} />
    case 'artifact':
      if (target.liveMarkdown) return <LiveMarkdownPreview target={target} {...target.liveMarkdown} />
      return <ArtifactPreviewBody target={target} />
  }
}
