import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  CornerUpLeft,
  GitFork,
  Loader2,
  MoreHorizontal,
  Play,
  Quote,
  RotateCcw,
  Users
} from 'lucide-react'
import type {
  ResolveQuestionInput,
  ToolCallMeta
} from '@aidevlib/agent-chat-engine'
import { turnItemStore, useWorkbenchStore, type TurnShell } from '@/store/workbench-store'
import { useKeyedEntities, useKeyedEntity } from '@/store/keyed-entity-store'
import { StreamingMarkdown } from '@/components/markdown/StreamingMarkdown'
import { markdownForReading } from '@/components/markdown/chat-markdown'
import { FileTypeIcon } from '@/components/file-tree'
import {
  ApprovalInlineCard,
  PROCESS_TIMELINE_CLASS,
  ProcessGroupTrigger,
  ProcessStepContent,
  ThinkingItemView,
  ToolClusterView
} from './ActivityItems'
import { buildProcessGroupSummary } from './process-group-summary'
import { QuestionInlineCard } from './QuestionInlineCard'
import { NativePlanCard, composeAssistantMarkdown } from './NativePlanCard'
import { SubagentRunView } from './SubagentItems'
import { FormattedUserMessageText } from './FormattedUserMessageText'
import { layoutTurnItems } from './subagent-view-model'
import { ImageLightbox } from './ImageLightbox'
import { PROVIDER_DISPLAY_NAMES } from '@/components/icons/ProviderIcons'
import {
  computeTurnSpeedMetrics,
  formatCompactTokens,
  formatTelemetrySeconds
} from '@/components/composer/context-usage'
import { Tooltip } from '@/components/ui/tooltip'
import { showToast } from '@/components/ui/toast'
import { openChatLink } from '@/lib/chat-link-router'
import { cn } from '@/lib/cn'
import { looksLikeImplementationPlan } from '@shared/plan-detection'

function formatTurnDuration(ms: number | null): string | null {
  if (!ms || ms < 500) return null
  return `${(ms / 1000).toFixed(1)}s`
}

function getFileBasename(filePath: string): string {
  const cleaned = filePath.trim().replace(/[\\/]+$/, '')
  const base = cleaned.split(/[\\/]/).pop()
  return base || cleaned
}

function formatQuotedReplyExcerpt(markdown: string): string {
  const cleaned = markdown.trim()
  if (!cleaned) return ''
  const maxChars = 280
  const lines = cleaned.split(/\r?\n/).filter((line) => line.trim().length > 0)
  let excerpt = lines.slice(0, 4).join('\n')
  if (excerpt.length > maxChars) {
    excerpt = `${excerpt.slice(0, maxChars).trimEnd()}…`
  } else if (lines.length > 4) {
    excerpt = `${excerpt}…`
  }
  return `> ${excerpt.replace(/\n/g, '\n> ')}\n\n`
}

const LiveTextItem = memo(function LiveTextItem({
  itemId,
  onContentChange
}: {
  itemId: string
  onContentChange?: () => void
}): React.JSX.Element | null {
  const item = useKeyedEntity(turnItemStore, itemId)
  if (!item || !/\S/.test(item.text)) return null
  onContentChange?.()
  return (
    <StreamingMarkdown
      chatItemId={item.id}
      content={item.text}
      streaming={item.status === 'streaming'}
      className="my-1"
    />
  )
})

const LiveSingleActivity = memo(function LiveSingleActivity({
  threadId,
  itemId,
  isThreadRunning,
  onResolveApproval,
  onResolveQuestion
}: {
  threadId: string
  itemId: string
  isThreadRunning?: boolean
  onResolveApproval: (threadId: string, requestId: string, optionId: string) => void
  onResolveQuestion: (input: ResolveQuestionInput) => void
}): React.JSX.Element | null {
  const item = useKeyedEntity(turnItemStore, itemId)
  if (!item) return null

  if (item.kind === 'thinking') {
    return <ThinkingItemView item={item} />
  }
  if (item.kind === 'approval') {
    return <ApprovalInlineCard threadId={threadId} item={item} onResolve={onResolveApproval} />
  }
  if (item.kind === 'question') {
    return (
      <QuestionInlineCard
        threadId={threadId}
        item={item}
        isThreadRunning={isThreadRunning}
        onResolve={onResolveQuestion}
      />
    )
  }
  if (item.kind === 'error') {
    return (
      <div className="my-2 flex items-start gap-2.5 rounded-xl bg-rose-500/[0.06] px-3.5 py-2.5 text-[13px] text-rose-600 dark:bg-rose-500/[0.12] dark:text-rose-400">
        <AlertCircle className="mt-0.5 size-4 shrink-0" />
        <div className="min-w-0 flex-1 whitespace-pre-wrap">{item.text}</div>
      </div>
    )
  }
  if (item.kind === 'tool_call') {
    return <ToolClusterView items={[item]} />
  }
  if (item.kind === 'plan') {
    return <NativePlanCard item={item} />
  }
  if (item.kind === 'background_report') {
    return (
      <div className="my-1.5 flex items-start gap-2 rounded-lg bg-[var(--surface-sidebar)] px-3 py-2 text-[12px] text-[var(--text-secondary)]">
        <span className="shrink-0 font-medium text-[var(--text-tertiary)]">后台回报</span>
        <div className="min-w-0 flex-1 whitespace-pre-wrap">{item.text}</div>
      </div>
    )
  }
  return null
})

const ProcessGroupHeaderSubscriber = memo(function ProcessGroupHeaderSubscriber({
  itemIds,
  open,
  onToggle
}: {
  itemIds: string[]
  open: boolean
  onToggle: () => void
}): React.JSX.Element | null {
  const items = useKeyedEntities(turnItemStore, itemIds)
  if (items.length === 0) return null
  const summary = buildProcessGroupSummary(items)
  return <ProcessGroupTrigger summary={summary} open={open} onToggle={onToggle} />
})

const LiveProcessStep = memo(function LiveProcessStep({
  itemId
}: {
  itemId: string
}): React.JSX.Element | null {
  const item = useKeyedEntity(turnItemStore, itemId)
  if (!item) return null
  return <ProcessStepContent item={item} />
})

const ProcessGroupSubscriber = memo(function ProcessGroupSubscriber({
  itemIds
}: {
  itemIds: string[]
}): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  const handleToggle = useCallback(() => setOpen((v) => !v), [])
  if (itemIds.length === 0) return null

  return (
    <div className="my-1.5">
      <ProcessGroupHeaderSubscriber itemIds={itemIds} open={open} onToggle={handleToggle} />
      {open && (
        <div className={PROCESS_TIMELINE_CLASS}>
          {itemIds.map((id) => (
            <LiveProcessStep key={id} itemId={id} />
          ))}
        </div>
      )}
    </div>
  )
})

const GeneratedFilesStrip = memo(function GeneratedFilesStrip({
  itemIds
}: {
  itemIds: string[]
}): React.JSX.Element | null {
  const items = useKeyedEntities(turnItemStore, itemIds)

  const generatedFiles = useMemo(() => {
    const seen = new Set<string>()
    const result: Array<{ filePath: string; basename: string }> = []
    for (const item of items) {
      if (item.kind !== 'tool_call') continue
      const meta = (item.meta ?? {}) as Partial<ToolCallMeta>
      if (meta.kind !== 'edit' && meta.kind !== 'other') continue
      const rawPath = typeof meta.filePath === 'string' ? meta.filePath.trim() : ''
      if (!rawPath || seen.has(rawPath)) continue
      seen.add(rawPath)
      result.push({
        filePath: rawPath,
        basename: getFileBasename(rawPath)
      })
    }
    return result
  }, [items])

  if (generatedFiles.length === 0) return null

  return (
    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
      {generatedFiles.map((file) => (
        <Tooltip key={file.filePath} content={file.filePath}>
          <button
            type="button"
            onClick={() => void openChatLink(file.filePath, { label: file.basename })}
            className="inline-flex max-w-full cursor-pointer items-center gap-2 rounded-xl border border-[var(--border-whisper)] bg-[var(--surface-sidebar)] px-3 py-1.5 text-xs transition-[background-color,color] duration-150 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          >
            <FileTypeIcon name={file.basename} className="size-3.5 shrink-0" />
            <span className="max-w-[220px] truncate font-medium text-[var(--text-primary)]">
              {file.basename}
            </span>
            <span className="shrink-0 text-[11px] text-[var(--text-tertiary)]">右侧预览</span>
          </button>
        </Tooltip>
      ))}
    </div>
  )
})

export interface MessageTurnRowProps {
  canFork?: boolean
  turn: TurnShell
  isLatestAssistant: boolean
  isThreadRunning?: boolean
  isPlanPromptReply?: boolean
  isLatestPlanReply?: boolean
  isTeamAdvicePrompt?: boolean
  onCopyText: (text: string) => void
  onReusePrompt: (text: string) => void
  onRegenerate: (turnId: string) => void
  onResolveApproval: (threadId: string, requestId: string, optionId: string) => void
  onResolveQuestion: (input: ResolveQuestionInput) => void
  onStartGuidedPlan?: (turnId: string, planText: string) => void
  onStartGuidedDev?: (turnId: string) => void
  startingGuidedPlanTurnId?: string | null
  onStreamingResize?: () => void
}

const LONG_USER_MESSAGE_MAX_LINES = 12
const LONG_USER_MESSAGE_MAX_CHARS = 600

const UserTurnRow = memo(function UserTurnRow({
  turn,
  supplement,
  onCopyText,
  onReusePrompt
}: {
  turn: Pick<TurnShell, 'id' | 'userText' | 'promptText' | 'attachments'>
  supplement?: boolean
  onCopyText: (text: string) => void
  onReusePrompt: (text: string) => void
}): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  const [copiedPrompt, setCopiedPrompt] = useState(false)
  const [promptOpen, setPromptOpen] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [lightboxImage, setLightboxImage] = useState<{
    src: string
    alt: string
    title: string
    absolutePath?: string | null
  } | null>(null)

  const text = turn.userText ?? ''
  const lineCount = text ? text.split(/\r?\n/).length : 0
  const isLongMessage =
    lineCount > LONG_USER_MESSAGE_MAX_LINES || text.length > LONG_USER_MESSAGE_MAX_CHARS
  const promptText = turn.promptText && turn.promptText !== text ? turn.promptText : null
  const images = turn.attachments.filter((a) => a.kind === 'image' && a.base64)
  const files = turn.attachments.filter((a) => a.kind === 'file')

  const handleCopyUser = (): void => {
    onCopyText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  const handleCopyPrompt = (): void => {
    if (!promptText) return
    onCopyText(promptText)
    setCopiedPrompt(true)
    setTimeout(() => setCopiedPrompt(false), 1500)
  }

  const handleOpenLongInCanvas = (): void => {
    useWorkbenchStore.getState().openArtifactPreview({
      title: '消息全文',
      language: 'code',
      content: text
    })
  }

  return (
    <div data-turn-anchor={turn.id} className="group flex flex-col items-end py-3">
      {supplement && <span className="mb-1 text-xs text-[var(--text-tertiary)]">本轮补充</span>}
      {images.length > 0 && (
        <div className="mb-2 flex max-w-[78%] flex-wrap justify-end gap-2">
          {images.map((img) => {
            const dataSrc = `data:${img.mimeType};base64,${img.base64}`
            return (
              <button
                key={img.id}
                type="button"
                title="点击放大查看图片"
                onClick={() =>
                  setLightboxImage({
                    src: dataSrc,
                    alt: img.name,
                    title: img.name,
                    absolutePath: img.path ?? null
                  })
                }
                className="cursor-zoom-in overflow-hidden rounded-2xl border-0 bg-transparent p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                <img
                  src={dataSrc}
                  alt={img.name}
                  className="block max-h-44 rounded-2xl object-cover shadow-sm transition-opacity duration-150 hover:opacity-92"
                />
              </button>
            )
          })}
        </div>
      )}
      {files.length > 0 && (
        <div className="mb-1.5 flex max-w-[78%] flex-wrap justify-end gap-1.5">
          {files.map((file) => (
            <Tooltip key={file.id} content="在右侧查看文件">
              <button
                type="button"
                onClick={() => void openChatLink(file.path ?? file.name, { label: file.name })}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--surface-pill)] px-2.5 py-1 font-mono text-xs text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                <FileTypeIcon name={file.name} className="size-3.5 shrink-0" />
                <span>{file.name}</span>
              </button>
            </Tooltip>
          ))}
        </div>
      )}
      {text.length > 0 && (
        <div className="min-w-0 max-w-[78%] overflow-hidden rounded-[22px] bg-[var(--surface-pill)] text-[var(--text-primary)]">
          <div
            className={cn(
              'relative min-w-0 px-4.5 py-2.5 text-[15px] leading-[1.6] break-words whitespace-pre-wrap [overflow-wrap:anywhere]',
              isLongMessage && !expanded ? 'max-h-[240px] overflow-hidden' : ''
            )}
          >
            <FormattedUserMessageText text={text} />
            {isLongMessage && !expanded && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute right-0 bottom-0 left-0 h-14 bg-gradient-to-t from-[var(--surface-pill)] via-[var(--surface-pill)]/85 to-transparent"
              />
            )}
          </div>
          {isLongMessage && (
            <div className="flex items-center justify-between gap-3 border-t border-[var(--border-whisper)] px-4 py-1.5 text-[11.5px] text-[var(--text-tertiary)]">
              <span className="truncate tabular-nums">
                共 {lineCount} 行 · {text.length} 字
              </span>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={handleOpenLongInCanvas}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                >
                  <BookOpen className="size-3" />
                  <span>右侧阅读</span>
                </button>
                <button
                  type="button"
                  onClick={() => setExpanded((v) => !v)}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] font-medium text-[var(--text-primary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                >
                  <ChevronDown
                    className={cn(
                      'size-3 transition-transform duration-150',
                      expanded ? 'rotate-180' : ''
                    )}
                  />
                  <span>{expanded ? '收起' : '展开全部'}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      {promptText && (
        <div className="mt-1.5 flex max-w-[78%] flex-col items-end">
          <button
            type="button"
            onClick={() => setPromptOpen((v) => !v)}
            className="inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] text-[var(--text-tertiary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          >
            <ChevronDown
              className={cn(
                'size-3 transition-transform duration-150',
                promptOpen ? 'rotate-180' : ''
              )}
            />
            <span>
              {promptOpen
                ? '收起完整指令'
                : `查看发送给 Agent 的完整指令（${promptText.length} 字）`}
            </span>
          </button>
          {promptOpen && (
            <div className="mt-1.5 w-full rounded-xl border border-[var(--border-whisper)] bg-[var(--surface-sidebar)] p-3 text-left">
              <div className="mb-1.5 flex items-center justify-between gap-3">
                <span className="text-[11px] font-medium text-[var(--text-tertiary)]">
                  发送给 Agent 的实际上下文指令
                </span>
                <button
                  type="button"
                  onClick={handleCopyPrompt}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--text-tertiary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                >
                  {copiedPrompt ? (
                    <Check className="size-3 text-emerald-500" />
                  ) : (
                    <Copy className="size-3" />
                  )}
                  <span>{copiedPrompt ? '已复制' : '复制'}</span>
                </button>
              </div>
              <pre className="thin-scroll max-h-64 overflow-y-auto font-mono text-[12px] leading-[1.55] break-words whitespace-pre-wrap text-[var(--text-secondary)]">
                {promptText}
              </pre>
            </div>
          )}
        </div>
      )}
      <div className="mt-1 flex items-center gap-0.5 opacity-0 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100">
        <Tooltip content="复制消息">
          <button
            type="button"
            aria-label="复制消息"
            onClick={handleCopyUser}
            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-tertiary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
          >
            {copied ? <Check className="size-3.5 text-emerald-500" /> : <Copy className="size-3.5" />}
          </button>
        </Tooltip>
        <Tooltip content="填入输入框重新编辑">
          <button
            type="button"
            aria-label="填入输入框重新编辑"
            onClick={() => onReusePrompt(text)}
            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-tertiary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
          >
            <CornerUpLeft className="size-3.5" />
          </button>
        </Tooltip>
      </div>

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
    </div>
  )
})

const AssistantTurnRow = memo(function AssistantTurnRow({
  turn,
  canFork,
  isLatestAssistant,
  isThreadRunning,
  isPlanPromptReply,
  isLatestPlanReply,
  onCopyText,
  onReusePrompt,
  onRegenerate,
  onResolveApproval,
  onResolveQuestion,
  onStartGuidedPlan,
  onStartGuidedDev,
  startingGuidedPlanTurnId,
  onStreamingResize
}: MessageTurnRowProps): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  const [planMenuOpen, setPlanMenuOpen] = useState(false)
  const planMenuRef = useRef<HTMLDivElement | null>(null)
  const [selectionQuote, setSelectionQuote] = useState<{
    text: string
    top: number
    left: number
  } | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const pillRef = useRef<HTMLButtonElement | null>(null)

  const isStreaming = turn.status === 'streaming'
  const forking = useWorkbenchStore(s => s.forkingThreads[turn.threadId])
  const forkThread = useWorkbenchStore(s => s.forkThread)
  const turnPhase = useWorkbenchStore((s) =>
    isStreaming ? s.turnPhaseByThread[turn.threadId] : undefined
  )
  const { segments, childrenByParent } = layoutTurnItems(turn.itemIds, (id) => turnItemStore.get(id))
  const turnItems = turn.itemIds.map((id) => turnItemStore.get(id))
  const hasNativePlan = !isStreaming && turnItems.some((item) => {
    if (!item || item.kind !== 'plan') return false
    const payload = item.plan ?? (item.meta as typeof item.plan | null)
    if (!payload || payload.removed) return false
    return Boolean(payload.markdown?.trim() || (payload.entries && payload.entries.length > 0))
  })
  const finalAssistantMarkdown = isStreaming ? '' : composeAssistantMarkdown(turnItems)
  const isPlanLikeReply =
    !isStreaming &&
    (hasNativePlan ||
      (Boolean(finalAssistantMarkdown) &&
        (Boolean(isPlanPromptReply) ||
          looksLikeImplementationPlan(finalAssistantMarkdown, { hasNativePlan }))))
  const isStartingGuidedPlan = startingGuidedPlanTurnId === turn.id

  useEffect(() => {
    if (!planMenuOpen) return
    const onPointerDown = (ev: MouseEvent): void => {
      if (planMenuRef.current && !planMenuRef.current.contains(ev.target as Node)) {
        setPlanMenuOpen(false)
      }
    }
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape') setPlanMenuOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [planMenuOpen])
  const durationLabel = formatTurnDuration(turn.durationMs)
  const providerName = turn.provider ? PROVIDER_DISPLAY_NAMES[turn.provider] : null
  const turnSpeed = computeTurnSpeedMetrics(turn)
  const speedLabel =
    turnSpeed.outputTokensPerSec !== null ? `${turnSpeed.outputTokensPerSec} tok/s` : null
  const speedTooltipParts: string[] = []
  if (turnSpeed.modelDurationMs !== null) {
    speedTooltipParts.push(`模型用时 ${formatTelemetrySeconds(turnSpeed.modelDurationMs)}`)
  }
  if (turnSpeed.toolDurationMs !== null) {
    speedTooltipParts.push(`工具 ${formatTelemetrySeconds(turnSpeed.toolDurationMs)}`)
  }
  if (turnSpeed.avgTtftMs !== null) {
    speedTooltipParts.push(`首字 ${formatTelemetrySeconds(turnSpeed.avgTtftMs)}`)
  }
  if (turnSpeed.outputTokens > 0) {
    speedTooltipParts.push(`输出 ${formatCompactTokens(turnSpeed.outputTokens)} tok`)
  }
  const speedTooltip = speedTooltipParts.join(' · ')

  const hasSelectionQuote = selectionQuote !== null
  useEffect(() => {
    if (!hasSelectionQuote) return

    const handleSelectionChange = (): void => {
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed || sel.toString().trim().length < 3) {
        setSelectionQuote(null)
      }
    }

    const handlePointerDown = (e: MouseEvent): void => {
      const target = e.target as Node | null
      if (target && pillRef.current?.contains(target)) return
      setSelectionQuote(null)
    }

    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setSelectionQuote(null)
      }
    }

    document.addEventListener('selectionchange', handleSelectionChange)
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('selectionchange', handleSelectionChange)
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [hasSelectionQuote])

  const collectAssistantMarkdown = useCallback((): string => {
    return composeAssistantMarkdown(turn.itemIds.map((id) => turnItemStore.get(id)))
  }, [turn.itemIds])

  const handleCopyAssistant = (): void => {
    const md = collectAssistantMarkdown()
    if (!md) return
    onCopyText(md)
    setCopied(true)
    showToast('回复已复制到剪贴板', 'success')
    setTimeout(() => setCopied(false), 1600)
  }

  const handleReadInCanvas = (): void => {
    const md = collectAssistantMarkdown()
    if (!md) {
      showToast('当前回复暂无可阅读文本', 'info')
      return
    }
    const state = useWorkbenchStore.getState()
    const thread = state.threads.find((t) => t.id === turn.threadId)
    const { title, content } = markdownForReading(md)
    state.openArtifactPreview({
      title: title || thread?.title?.trim() || '回复文档',
      language: 'markdown',
      content
    })
  }

  const handleQuoteWholeReply = (): void => {
    const md = collectAssistantMarkdown()
    if (!md) return
    const quoted = formatQuotedReplyExcerpt(md)
    if (quoted) {
      onReusePrompt(quoted)
    }
  }

  const handleBodyMouseUp = (): void => {
    requestAnimationFrame(() => {
      const bodyEl = bodyRef.current
      if (!bodyEl) return
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        setSelectionQuote(null)
        return
      }
      const range = sel.getRangeAt(0)
      if (!bodyEl.contains(range.startContainer) || !bodyEl.contains(range.endContainer)) {
        setSelectionQuote(null)
        return
      }
      const trimmed = sel.toString().trim()
      if (trimmed.length < 3 || trimmed.length > 1200) {
        setSelectionQuote(null)
        return
      }
      const containerRect = bodyEl.getBoundingClientRect()
      const rect = range.getBoundingClientRect()
      const targetRect =
        rect.width === 0 && rect.height === 0 ? (range.getClientRects()[0] ?? rect) : rect
      if (targetRect.width === 0 && targetRect.height === 0) {
        setSelectionQuote(null)
        return
      }
      const top = Math.max(-34, targetRect.top - containerRect.top - 38)
      const rawLeft = targetRect.left - containerRect.left + targetRect.width / 2
      const left = Math.min(Math.max(56, rawLeft), Math.max(56, containerRect.width - 56))
      setSelectionQuote({ text: trimmed, top, left })
    })
  }

  const handleApplySelectionQuote = (): void => {
    if (!selectionQuote) return
    const quoted = `> ${selectionQuote.text.replace(/\r?\n/g, '\n> ')}\n\n`
    onReusePrompt(quoted)
    window.getSelection()?.removeAllRanges()
    setSelectionQuote(null)
  }

  return (
    <div className="group py-3">
      <div ref={bodyRef} onMouseUp={handleBodyMouseUp} className="relative">
        {selectionQuote && (
          <button
            ref={pillRef}
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={handleApplySelectionQuote}
            style={{ top: selectionQuote.top, left: selectionQuote.left }}
            className="absolute z-30 inline-flex -translate-x-1/2 cursor-pointer items-center gap-1.5 rounded-full bg-[var(--primary-bg)] px-3 py-1 text-xs font-medium text-[var(--primary-fg)] shadow-[var(--shadow-popover)] transition-opacity duration-120 hover:opacity-92 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          >
            <Quote className="size-3" />
            <span>引用追问</span>
          </button>
        )}

        {segments.length > 0 && (
          <div className="flex flex-col gap-1">
            {segments.map((segment) => {
              if (segment.type === 'process_group') {
                return (
                  <ProcessGroupSubscriber
                    key={`process:${segment.ids[0]}`}
                    itemIds={segment.ids}
                  />
                )
              }
              if (segment.type === 'subagent') {
                return (
                  <SubagentRunView
                    key={segment.id}
                    threadId={turn.threadId}
                    itemId={segment.id}
                    childrenByParent={childrenByParent}
                    isThreadRunning={isThreadRunning}
                  />
                )
              }
              if (segment.kind === 'steer') {
                const item = turnItemStore.get(segment.id)
                if (!item) return null
                return (
                  <UserTurnRow
                    key={item.id}
                    supplement
                    turn={{
                      id: item.id,
                      userText: item.text,
                      promptText: typeof item.meta?.promptText === 'string' ? item.meta.promptText : null,
                      attachments: Array.isArray(item.meta?.attachments) ? item.meta.attachments : []
                    }}
                    onCopyText={onCopyText}
                    onReusePrompt={onReusePrompt}
                  />
                )
              }
              if (segment.kind === 'text') {
                return (
                  <LiveTextItem
                    key={segment.id}
                    itemId={segment.id}
                    onContentChange={onStreamingResize}
                  />
                )
              }
              return (
                <LiveSingleActivity
                  key={segment.id}
                  threadId={turn.threadId}
                  itemId={segment.id}
                  isThreadRunning={isThreadRunning}
                  onResolveApproval={onResolveApproval}
                  onResolveQuestion={onResolveQuestion}
                />
              )
            })}
          </div>
        )}
        {isStreaming && (!segments.length || turnItemStore.get(turn.itemIds.at(-1) ?? '')?.kind === 'steer') && (
          <div className="flex items-center gap-2 py-2 text-sm text-[var(--text-secondary)]">
            <span className="size-2 animate-pulse rounded-full bg-[var(--text-secondary)]" />
            <span className="wb-thinking-shimmer text-[13px] font-medium">
              {turnPhase === 'waiting_model' || segments.length ? '已发送，等待模型响应…' : '正在连接 Agent…'}
            </span>
          </div>
        )}
      </div>

      {!isStreaming && <GeneratedFilesStrip itemIds={turn.itemIds} />}

      {!isStreaming && (
        <div
          className={cn(
            'mt-2 flex flex-wrap items-center gap-1 transition-opacity duration-150',
            isLatestAssistant
              ? 'opacity-100'
              : 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100'
          )}
        >
          <Tooltip content="复制全文">
            <button
              type="button"
              aria-label="复制全文"
              onClick={handleCopyAssistant}
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-tertiary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              {copied ? <Check className="size-3.5 text-emerald-500" /> : <Copy className="size-3.5" />}
            </button>
          </Tooltip>
          <Tooltip content="在右侧画布阅读全文">
            <button
              type="button"
              aria-label="右侧阅读"
              onClick={handleReadInCanvas}
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-tertiary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              <BookOpen className="size-3.5" />
            </button>
          </Tooltip>
          <Tooltip content="引用此回复追问">
            <button
              type="button"
              aria-label="引用追问"
              onClick={handleQuoteWholeReply}
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-tertiary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              <Quote className="size-3.5" />
            </button>
          </Tooltip>
          {canFork && turn.status === 'completed' && finalAssistantMarkdown.trim() && (
            <Tooltip content="从此回复创建对话分支">
              <button
                type="button"
                aria-label="从此回复创建对话分支"
                disabled={forking}
                onClick={() => void forkThread(turn.threadId, turn.id).catch(error =>
                  showToast(error instanceof Error ? error.message : '创建分支失败', 'error')
                )}
                className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-tertiary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:cursor-wait"
              >
                {forking ? <Loader2 className="size-3.5 animate-spin" /> : <GitFork className="size-3.5" />}
              </button>
            </Tooltip>
          )}
          <Tooltip content="重新生成">
            <button
              type="button"
              aria-label="重新生成"
              onClick={() => onRegenerate(turn.id)}
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-tertiary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              <RotateCcw className="size-3.5" />
            </button>
          </Tooltip>
          {isPlanLikeReply && (onStartGuidedPlan || onStartGuidedDev) && (
            isLatestPlanReply ? (
              <div className="ml-1 inline-flex items-center gap-1.5">
                {onStartGuidedPlan && (
                  <Tooltip content="单角色直接按此计划入库，并复用热会话启动实施">
                    <button
                      type="button"
                      disabled={Boolean(startingGuidedPlanTurnId)}
                      onClick={() => onStartGuidedPlan(turn.id, finalAssistantMarkdown)}
                      className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg bg-[var(--surface-pill)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-55"
                    >
                      {isStartingGuidedPlan ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <Play className="size-3 fill-current" />
                      )}
                      <span>直接实施</span>
                    </button>
                  </Tooltip>
                )}
                {onStartGuidedDev && (
                  <Tooltip content="按此计划启动 /team：冷读 → 主控修改 → 实施 → 测试 → 评审">
                    <button
                      type="button"
                      disabled={Boolean(startingGuidedPlanTurnId)}
                      onClick={() => onStartGuidedDev(turn.id)}
                      className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg bg-[var(--surface-active)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-55"
                    >
                      {isStartingGuidedPlan ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <Users className="size-3.5" />
                      )}
                      <span>多角色交付</span>
                    </button>
                  </Tooltip>
                )}
              </div>
            ) : (
              <div ref={planMenuRef} className="relative ml-1 inline-flex">
                <Tooltip content="历史计划操作">
                  <button
                    type="button"
                    aria-label="历史计划操作"
                    aria-haspopup="menu"
                    aria-expanded={planMenuOpen}
                    disabled={Boolean(startingGuidedPlanTurnId)}
                    onClick={() => setPlanMenuOpen((prev) => !prev)}
                    className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-tertiary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-55"
                  >
                    {isStartingGuidedPlan ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <MoreHorizontal className="size-3.5" />
                    )}
                  </button>
                </Tooltip>
                {planMenuOpen && (
                  <div
                    role="menu"
                    className="absolute bottom-8 left-0 z-30 min-w-[144px] rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-1 shadow-lg"
                  >
                    {onStartGuidedPlan && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setPlanMenuOpen(false)
                          onStartGuidedPlan(turn.id, finalAssistantMarkdown)
                        }}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                      >
                        <Play className="size-3 shrink-0 fill-current text-[var(--text-secondary)]" />
                        <span>直接实施</span>
                      </button>
                    )}
                    {onStartGuidedDev && (
                      <button
                        type="button"
                        role="menuitem"
                        title="按此计划启动 /team：冷读 → 主控修改 → 实施 → 测试 → 评审"
                        onClick={() => {
                          setPlanMenuOpen(false)
                          onStartGuidedDev(turn.id)
                        }}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                      >
                        <Users className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                        <span>多角色交付</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )
          )}
          {(providerName || turn.modelId || durationLabel || speedLabel) && (
            speedTooltip ? (
              <Tooltip content={speedTooltip}>
                <span className="ml-1.5 cursor-default text-xs text-[var(--text-tertiary)] tabular-nums">
                  {[providerName, turn.modelId, durationLabel, speedLabel].filter(Boolean).join(' · ')}
                  {turn.status === 'stopped' ? ' · 已停止' : ''}
                </span>
              </Tooltip>
            ) : (
              <span className="ml-1.5 text-xs text-[var(--text-tertiary)] tabular-nums">
                {[providerName, turn.modelId, durationLabel, speedLabel].filter(Boolean).join(' · ')}
                {turn.status === 'stopped' ? ' · 已停止' : ''}
              </span>
            )
          )}
        </div>
      )}
    </div>
  )
})

const SystemDividerRow = memo(function SystemDividerRow({
  turn
}: {
  turn: TurnShell
}): React.JSX.Element {
  const freedTokens =
    turn.usage?.contextTokens ??
    ((turn.usage?.inputTokens ?? 0) + (turn.usage?.cachedInputTokens ?? 0))
  const timeLabel = new Date(turn.createdAt).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit'
  })

  return (
    <div
      data-context-divider={turn.id}
      className="my-4 flex items-center gap-3 select-none"
      role="separator"
      aria-label="已清除上下文"
    >
      <div className="h-px flex-1 bg-[var(--border-whisper)]" />
      <span className="shrink-0 text-[11.5px] text-[var(--text-tertiary)] tabular-nums">
        已清除上下文 · 新会话从此处开始
        {freedTokens > 0 ? ` · 已释放 ${formatCompactTokens(freedTokens)}` : ''}
        {` · ${timeLabel}`}
      </span>
      <div className="h-px flex-1 bg-[var(--border-whisper)]" />
    </div>
  )
})

export const MessageTurnRow = memo(function MessageTurnRow(
  props: MessageTurnRowProps
): React.JSX.Element {
  if (props.turn.role === 'system') {
    return <SystemDividerRow turn={props.turn} />
  }
  if (props.turn.role === 'user') {
    if (props.isTeamAdvicePrompt) {
      return (
        <div
          data-turn-anchor={props.turn.id}
          className="my-2 flex items-center gap-2 select-none px-1 py-0.5 text-[11.5px] text-[var(--text-tertiary)]"
        >
          <div className="h-px flex-1 bg-[var(--border-whisper)]" />
          <span className="shrink-0">Studio 请求下一步建议</span>
          <div className="h-px flex-1 bg-[var(--border-whisper)]" />
        </div>
      )
    }
    return (
      <UserTurnRow
        turn={props.turn}
        onCopyText={props.onCopyText}
        onReusePrompt={props.onReusePrompt}
      />
    )
  }
  return <AssistantTurnRow {...props} />
})
