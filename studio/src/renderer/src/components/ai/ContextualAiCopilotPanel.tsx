import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowUp,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  Loader2,
  MessageSquarePlus,
  SlidersHorizontal,
  Sparkles,
  Square,
  X
} from 'lucide-react'
import type {
  EffortLevel,
  PermissionMode,
  ProviderId,
  ResolveQuestionInput,
  ThreadKind,
  TurnItemRecord
} from '@aidevlib/agent-chat-engine'
import {
  turnItemStore,
  useWorkbenchStore,
  type TurnShell
} from '@/store/workbench-store'
import { useKeyedEntities } from '@/store/keyed-entity-store'
import { StreamingMarkdown } from '@/components/markdown/StreamingMarkdown'
import {
  ApprovalInlineCard,
  ThinkingItemView,
  ToolClusterView
} from '@/components/chat/ActivityItems'
import { QuestionInlineCard } from '@/components/chat/QuestionInlineCard'
import { ModelPickerPopover } from '@/components/composer/ModelPickerPopover'
import {
  EffortSlider,
  STANDARD_EFFORT_OPTIONS
} from '@/components/composer/EffortSlider'
import { PermissionModePicker } from '@/components/composer/PermissionModePicker'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip } from '@/components/ui/tooltip'
import { showToast } from '@/components/ui/toast'
import { useKeyedZoneFeedback } from '@/lib/useZoneFeedback'
import { cn } from '@/lib/cn'
import {
  compileCopilotPrompt,
  extractCopilotUserRequest,
  splitCopilotPatchBlocks
} from './copilot-patches'

export type CopilotScope = 'milestone' | 'spec' | 'bot' | 'role'

export interface CopilotQuickPrompt {
  label: string
  prompt: string
  description?: string
}

export interface CopilotPatchSecondaryAction<TPatch> {
  label: (patch: TPatch) => string | null
  onAction: (patch: TPatch) => Promise<void> | void
}

export interface CopilotPatchAction<TPatch> {
  label: string
  onApply: (patch: TPatch) => Promise<void> | void
  secondaryAction?: CopilotPatchSecondaryAction<TPatch>
}

export interface CopilotTriggerPrompt {
  nonce: number
  text: string
}

export interface ContextualAiCopilotPanelProps<TPatch> {
  scope: CopilotScope
  entityKey: string
  projectId: string | null
  threadTitle: string
  title: string
  subtitle?: string
  scopeBadge?: string
  threadKind?: 'doc_assist' | 'spec' | 'bot'
  getSystemContextPrompt: () => string
  patchFenceTag: string
  parsePatch: (raw: unknown) => TPatch | null
  summarizePatch?: (patch: TPatch) => string[]
  patchAction: CopilotPatchAction<TPatch>
  quickPrompts: CopilotQuickPrompt[]
  existingThreadId?: string | null
  onThreadCreated?: (threadId: string) => void | Promise<void>
  triggerPrompt?: CopilotTriggerPrompt | null
  onClose?: () => void
  onOpenInMainChat?: (threadId: string) => void
  emptyTitle?: string
  emptyDescription?: string
  placeholder?: string
  className?: string
}

const DEFAULT_PLACEHOLDERS: Readonly<Record<CopilotScope, string>> = {
  milestone: '描述里程碑目标、排期调整或拆分需求…',
  spec: '让 AI 协助编写、审查或补全 Spec / Plan / Test…',
  bot: '描述如何调教 BOT 的人设、规则或升级边界…',
  role: '让 AI 协助完善角色职责说明与阶段门禁…'
}

const DEFAULT_THREAD_KIND: Readonly<Record<CopilotScope, ThreadKind>> = {
  milestone: 'doc_assist',
  spec: 'spec',
  bot: 'bot',
  role: 'doc_assist'
}

const THREAD_STORAGE_PREFIX = 'workbench.copilot.thread.'

function getThreadStorageKey(entityKey: string): string {
  return `${THREAD_STORAGE_PREFIX}${entityKey}`
}

function readStoredThreadId(entityKey: string): string | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null
    const value = window.localStorage.getItem(getThreadStorageKey(entityKey))
    return value && value.trim().length > 0 ? value.trim() : null
  } catch {
    return null
  }
}

function writeStoredThreadId(entityKey: string, threadId: string | null): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return
    const key = getThreadStorageKey(entityKey)
    if (threadId) {
      window.localStorage.setItem(key, threadId)
    } else {
      window.localStorage.removeItem(key)
    }
  } catch {
    // Ignore storage quota or private-mode restrictions
  }
}

interface PatchActionBlockProps {
  blockKey: string
  patch: unknown
  rawJson: string
  summaryBullets: string[]
  primaryLabel: string
  applied: boolean
  applying: boolean
  secondaryLabel: string | null
  secondaryRunning: boolean
  secondaryDone: boolean
  feedbackTone: 'idle' | 'success' | 'warning' | 'error'
  feedbackMessage: string | null
  onApply: () => void
  onSecondaryAction?: () => void
}

function PatchActionBlock({
  patch: _patch,
  rawJson,
  summaryBullets,
  primaryLabel,
  applied,
  applying,
  secondaryLabel,
  secondaryRunning,
  secondaryDone,
  feedbackTone,
  feedbackMessage,
  onApply,
  onSecondaryAction
}: PatchActionBlockProps): React.JSX.Element {
  const [showJson, setShowJson] = useState(false)

  const containerTint =
    feedbackTone === 'error'
      ? 'bg-rose-500/[0.06] dark:bg-rose-500/[0.12]'
      : 'bg-emerald-500/[0.06] dark:bg-emerald-500/[0.12]'

  return (
    <div className={cn('flex flex-col gap-2 px-3 py-2.5 transition-colors duration-500', containerTint)}>
      <div className="flex items-center justify-between gap-2">
        <div
          className={cn(
            'flex min-w-0 items-center gap-1.5 text-xs font-medium',
            feedbackTone === 'error'
              ? 'text-rose-600 dark:text-rose-400'
              : 'text-emerald-700 dark:text-emerald-300'
          )}
        >
          {feedbackTone === 'error' ? (
            <AlertCircle className="size-3.5 shrink-0" />
          ) : applied ? (
            <CheckCircle2 className="size-3.5 shrink-0" />
          ) : (
            <Sparkles className="size-3.5 shrink-0" />
          )}
          <span className="truncate">
            {feedbackMessage ?? (applied ? '已应用结构化改动方案' : '结构化改动方案')}
          </span>
        </div>

        <button
          type="button"
          onClick={() => setShowJson((v) => !v)}
          className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
        >
          {showJson ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
          <Code2 className="size-3" />
          <span>查看 JSON</span>
        </button>
      </div>

      {summaryBullets.length > 0 && (
        <ul className="flex flex-col gap-1 pl-0.5 text-[12px] leading-snug text-[var(--text-primary)]">
          {summaryBullets.map((bullet, idx) => (
            <li key={`${idx}:${bullet}`} className="flex items-start gap-1.5">
              <span className="mt-1.5 size-1 shrink-0 rounded-full bg-emerald-600/70 dark:bg-emerald-400/70" />
              <span className="min-w-0 flex-1">{bullet}</span>
            </li>
          ))}
        </ul>
      )}

      <div className="-m-1 flex flex-wrap items-center gap-1.5 p-1">
        <button
          type="button"
          disabled={applying}
          onClick={onApply}
          className={cn(
            'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-[background-color,color,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-50',
            applied
              ? 'bg-[var(--surface-active)] text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
              : 'bg-[var(--primary-bg)] text-[var(--primary-fg)] hover:opacity-90'
          )}
        >
          {applying ? (
            <Loader2 className="size-3 animate-spin" />
          ) : applied ? (
            <Check className="size-3 text-emerald-600 dark:text-emerald-400" />
          ) : (
            <Sparkles className="size-3" />
          )}
          <span>{applied ? '已应用 · 重新应用' : primaryLabel}</span>
        </button>

        {secondaryLabel && onSecondaryAction && (
          <button
            type="button"
            disabled={secondaryRunning}
            onClick={onSecondaryAction}
            className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--surface-pill)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {secondaryRunning ? (
              <Loader2 className="size-3 animate-spin" />
            ) : secondaryDone ? (
              <Check className="size-3 text-emerald-600 dark:text-emerald-400" />
            ) : null}
            <span>{secondaryDone ? `${secondaryLabel} · 再次执行` : secondaryLabel}</span>
          </button>
        )}
      </div>

      {showJson && (
        <pre className="thin-scroll max-h-52 overflow-auto border-t border-[var(--border-whisper)] pt-2 font-mono text-[11px] leading-relaxed text-[var(--text-secondary)]">
          <code>{rawJson}</code>
        </pre>
      )}
    </div>
  )
}

interface CopilotAssistantTurnBubbleProps {
  threadId: string
  turn: TurnShell
  isTurnRunning: boolean
  patchFenceTag: string
  parsePatch: (raw: unknown) => unknown
  summarizePatch?: (patch: unknown) => string[]
  primaryActionLabel: string
  getSecondaryLabel?: (patch: unknown) => string | null
  appliedKeys: Readonly<Record<string, boolean>>
  applyingKeys: Readonly<Record<string, boolean>>
  secondaryDoneKeys: Readonly<Record<string, boolean>>
  secondaryRunningKeys: Readonly<Record<string, boolean>>
  getFeedback: (key: string) => {
    tone: 'idle' | 'success' | 'warning' | 'error'
    message: string | null
  }
  onApplyPatch: (blockKey: string, patch: unknown) => void
  onSecondaryAction?: (blockKey: string, patch: unknown) => void
  onResolveApproval: (threadId: string, requestId: string, optionId: string) => void
  onResolveQuestion: (input: ResolveQuestionInput) => void
}

const CopilotAssistantTurnBubble = memo(function CopilotAssistantTurnBubble({
  threadId,
  turn,
  isTurnRunning,
  patchFenceTag,
  parsePatch,
  summarizePatch,
  primaryActionLabel,
  getSecondaryLabel,
  appliedKeys,
  applyingKeys,
  secondaryDoneKeys,
  secondaryRunningKeys,
  getFeedback,
  onApplyPatch,
  onSecondaryAction,
  onResolveApproval,
  onResolveQuestion
}: CopilotAssistantTurnBubbleProps): React.JSX.Element {
  const items = useKeyedEntities(turnItemStore, turn.itemIds)

  const combinedText = useMemo(() => {
    return items
      .filter((i) => i.kind === 'text')
      .map((i) => i.text)
      .join('\n')
  }, [items])

  const isStreaming =
    isTurnRunning ||
    turn.status === 'streaming' ||
    items.some((i) => i.status === 'streaming' || i.status === 'running')

  const parsed = useMemo(
    () => splitCopilotPatchBlocks(combinedText, patchFenceTag, parsePatch, isStreaming),
    [combinedText, patchFenceTag, parsePatch, isStreaming]
  )

  const toolItems = useMemo(() => items.filter((i) => i.kind === 'tool_call'), [items])
  const thinkingItems = useMemo(() => items.filter((i) => i.kind === 'thinking'), [items])
  const approvalItems = useMemo(() => items.filter((i) => i.kind === 'approval'), [items])
  const questionItems = useMemo(() => items.filter((i) => i.kind === 'question'), [items])
  const errorItems = useMemo(() => items.filter((i) => i.kind === 'error'), [items])

  return (
    <div className="flex flex-col gap-2 text-[13px] text-[var(--text-primary)]">
      {thinkingItems.map((item) => (
        <ThinkingItemView key={item.id} item={item} />
      ))}

      {toolItems.length > 0 && <ToolClusterView items={toolItems} />}

      {approvalItems.map((item) => (
        <ApprovalInlineCard
          key={item.id}
          threadId={threadId}
          item={item}
          onResolve={onResolveApproval}
        />
      ))}

      {questionItems.map((item) => (
        <QuestionInlineCard
          key={item.id}
          threadId={threadId}
          item={item}
          isThreadRunning={isTurnRunning}
          onResolve={onResolveQuestion}
        />
      ))}

      {parsed.proseMarkdown && (
        <StreamingMarkdown
          content={parsed.proseMarkdown}
          streaming={isStreaming && !parsed.hasUnclosedPatchBlock}
          className="text-[13px] leading-relaxed"
        />
      )}

      {parsed.hasUnclosedPatchBlock && (
        <div className="flex items-center gap-2 bg-blue-500/[0.06] px-3 py-2 text-xs text-blue-700 dark:bg-blue-500/[0.12] dark:text-blue-300">
          <Loader2 className="size-3.5 shrink-0 animate-spin" />
          <span>正在生成结构化改动方案…</span>
        </div>
      )}

      {!isStreaming &&
        parsed.patches.map((entry, idx) => {
          const blockKey = `${turn.id}:${idx}`
          const bullets = summarizePatch ? summarizePatch(entry.patch) : []
          const secondaryLabel = getSecondaryLabel ? getSecondaryLabel(entry.patch) : null
          const feedback = getFeedback(blockKey)

          return (
            <PatchActionBlock
              key={blockKey}
              blockKey={blockKey}
              patch={entry.patch}
              rawJson={entry.rawJson}
              summaryBullets={bullets}
              primaryLabel={primaryActionLabel}
              applied={Boolean(appliedKeys[blockKey])}
              applying={Boolean(applyingKeys[blockKey])}
              secondaryLabel={secondaryLabel}
              secondaryRunning={Boolean(secondaryRunningKeys[blockKey])}
              secondaryDone={Boolean(secondaryDoneKeys[blockKey])}
              feedbackTone={feedback.tone}
              feedbackMessage={feedback.message}
              onApply={() => onApplyPatch(blockKey, entry.patch)}
              onSecondaryAction={
                onSecondaryAction ? () => onSecondaryAction(blockKey, entry.patch) : undefined
              }
            />
          )
        })}

      {errorItems.map((item) => (
        <div
          key={item.id}
          className="flex items-start gap-2 bg-rose-500/[0.06] px-3 py-2 text-xs text-rose-600 dark:bg-rose-500/[0.12] dark:text-rose-400"
        >
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 whitespace-pre-wrap">{item.text}</span>
        </div>
      ))}

      {isStreaming && !combinedText && thinkingItems.length === 0 && toolItems.length === 0 && (
        <div className="flex items-center gap-1.5 py-1 text-xs text-[var(--text-tertiary)]">
          <Loader2 className="size-3.5 animate-spin" />
          <span>AI 助手思考中…</span>
        </div>
      )}
    </div>
  )
})

export function ContextualAiCopilotPanel<TPatch>({
  scope,
  entityKey,
  projectId,
  threadTitle,
  title,
  subtitle,
  scopeBadge,
  threadKind,
  getSystemContextPrompt,
  patchFenceTag,
  parsePatch,
  summarizePatch,
  patchAction,
  quickPrompts,
  existingThreadId,
  onThreadCreated,
  triggerPrompt,
  onClose,
  onOpenInMainChat,
  emptyTitle,
  emptyDescription,
  placeholder,
  className
}: ContextualAiCopilotPanelProps<TPatch>): React.JSX.Element {
  const settings = useWorkbenchStore((s) => s.settings)
  const preferencesByProject = useWorkbenchStore((s) => s.preferencesByProject)
  const providers = useWorkbenchStore((s) => s.providers)
  const modelsByProvider = useWorkbenchStore((s) => s.modelsByProvider)
  const ensureProviderModels = useWorkbenchStore((s) => s.ensureProviderModels)
  const resolveApproval = useWorkbenchStore((s) => s.resolveApproval)
  const resolveQuestion = useWorkbenchStore((s) => s.resolveQuestion)
  const upsertThreadRecord = useWorkbenchStore((s) => s.upsertThreadRecord)

  const draftKey = `__copilot__:${entityKey}`
  const inputText = useWorkbenchStore((s) => s.composerDraftsByKey[draftKey]?.text ?? '')
  const setComposerDraftText = useWorkbenchStore((s) => s.setComposerDraftText)
  const clearComposerDraft = useWorkbenchStore((s) => s.clearComposerDraft)
  const setInputText = useCallback(
    (next: string) => {
      setComposerDraftText(draftKey, next)
    },
    [draftKey, setComposerDraftText]
  )

  const projectPref = projectId ? preferencesByProject[projectId] : undefined
  const defaultProvider: ProviderId =
    projectPref?.provider ??
    providers.find((p) => p.installed)?.id ??
    settings.defaultProvider

  const [provider, setProvider] = useState<ProviderId>(defaultProvider)
  const [modelId, setModelId] = useState<string | null>(
    projectPref?.modelId ?? settings.defaultModelId
  )
  const [effort, setEffort] = useState<EffortLevel | null>(
    projectPref?.effort ?? settings.defaultEffort
  )
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(
    projectPref?.permissionMode ?? settings.defaultPermissionMode ?? 'auto'
  )

  const scopeSyncKey = `${entityKey}::${existingThreadId ?? ''}`
  const [threadOverride, setThreadOverride] = useState<{
    scopeKey: string
    threadId: string | null
  } | null>(null)
  const resolvedThreadId: string | null =
    threadOverride && threadOverride.scopeKey === scopeSyncKey
      ? threadOverride.threadId
      : (existingThreadId ?? readStoredThreadId(entityKey))

  const [transcriptState, setTranscriptState] = useState<{
    threadId: string
    turns: TurnShell[]
  } | null>(null)
  const [runningThreadId, setRunningThreadId] = useState<string | null>(null)

  const [appliedKeys, setAppliedKeys] = useState<Record<string, boolean>>({})
  const [applyingKeys, setApplyingKeys] = useState<Record<string, boolean>>({})
  const [secondaryDoneKeys, setSecondaryDoneKeys] = useState<Record<string, boolean>>({})
  const [secondaryRunningKeys, setSecondaryRunningKeys] = useState<Record<string, boolean>>({})
  const patchFeedback = useKeyedZoneFeedback<string>({ successDurationMs: 1600 })

  const activeThreadIdRef = useRef<string | null>(resolvedThreadId)
  const justCreatedThreadIdRef = useRef<string | null>(null)
  const sendingRef = useRef(false)
  const consumedTriggerNonceRef = useRef<number>(0)
  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  // Keep refs to caller callbacks so streaming turns never thrash memos
  const getSystemContextPromptRef = useRef(getSystemContextPrompt)
  const patchActionRef = useRef(patchAction)
  const onThreadCreatedRef = useRef(onThreadCreated)
  useEffect(() => {
    getSystemContextPromptRef.current = getSystemContextPrompt
  }, [getSystemContextPrompt])
  useEffect(() => {
    patchActionRef.current = patchAction
  }, [patchAction])
  useEffect(() => {
    onThreadCreatedRef.current = onThreadCreated
  }, [onThreadCreated])

  useEffect(() => {
    activeThreadIdRef.current = resolvedThreadId
  }, [resolvedThreadId])

  // Load models for active provider
  useEffect(() => {
    void ensureProviderModels(provider)
  }, [provider, ensureProviderModels])

  // Load transcript when resolvedThreadId changes
  useEffect(() => {
    if (!resolvedThreadId) return
    if (justCreatedThreadIdRef.current === resolvedThreadId) {
      justCreatedThreadIdRef.current = null
      return
    }

    let cancelled = false
    const targetThreadId = resolvedThreadId
    const syncKeyAtFetch = scopeSyncKey

    void window.workbenchApi
      .getThreadTranscript(targetThreadId)
      .then((transcript) => {
        if (cancelled) return
        if (!transcript) {
          // Stale or deleted thread: fall back cleanly to fresh thread state
          if (readStoredThreadId(entityKey) === targetThreadId) {
            writeStoredThreadId(entityKey, null)
          }
          if (activeThreadIdRef.current === targetThreadId) {
            activeThreadIdRef.current = null
            setThreadOverride({ scopeKey: syncKeyAtFetch, threadId: null })
            setTranscriptState(null)
            setRunningThreadId((curr) => (curr === targetThreadId ? null : curr))
          }
          return
        }

        const entries: Array<[string, TurnItemRecord]> = []
        const shells: TurnShell[] = transcript.turns.map((turn) => {
          const itemIds: string[] = []
          for (const item of turn.items) {
            itemIds.push(item.id)
            entries.push([item.id, item])
          }
          const { items: _items, ...rest } = turn
          return { ...rest, itemIds }
        })
        turnItemStore.setMany(entries)
        setTranscriptState({ threadId: targetThreadId, turns: shells })
        setProvider(transcript.thread.provider)
        setModelId(transcript.thread.modelId)
        setEffort(transcript.thread.effort)
        setPermissionMode(transcript.thread.permissionMode ?? 'auto')
        const hasStreaming = shells.some((t) => t.status === 'streaming')
        setRunningThreadId(hasStreaming ? targetThreadId : null)
      })
      .catch(() => {
        if (cancelled) return
        if (readStoredThreadId(entityKey) === targetThreadId) {
          writeStoredThreadId(entityKey, null)
        }
        if (activeThreadIdRef.current === targetThreadId) {
          activeThreadIdRef.current = null
          setThreadOverride({ scopeKey: syncKeyAtFetch, threadId: null })
          setTranscriptState(null)
          setRunningThreadId((curr) => (curr === targetThreadId ? null : curr))
        }
      })

    return () => {
      cancelled = true
    }
  }, [entityKey, resolvedThreadId, scopeSyncKey])

  // Subscribe to live engine stream events for this copilot thread
  useEffect(() => {
    const off = window.workbenchApi.onEngineEvent((event) => {
      const targetThreadId = activeThreadIdRef.current
      if (!targetThreadId) return
      if (!('threadId' in event) || event.threadId !== targetThreadId) return

      switch (event.type) {
        case 'turn.started': {
          setRunningThreadId(targetThreadId)
          setTranscriptState((prev) => {
            const base = prev?.threadId === targetThreadId ? prev.turns : []
            const nextTurns = [...base]
            if (!nextTurns.some((t) => t.id === event.userTurn.id)) {
              nextTurns.push({ ...event.userTurn, itemIds: [] })
            }
            if (!nextTurns.some((t) => t.id === event.assistantTurn.id)) {
              nextTurns.push({ ...event.assistantTurn, itemIds: [] })
            }
            return { threadId: targetThreadId, turns: nextTurns }
          })
          return
        }

        case 'item.updated': {
          turnItemStore.set(event.item.id, event.item)
          setTranscriptState((prev) => {
            if (!prev || prev.threadId !== targetThreadId) return prev
            const target = prev.turns.find((t) => t.id === event.turnId)
            if (!target || target.itemIds.includes(event.item.id)) return prev
            return {
              threadId: targetThreadId,
              turns: prev.turns.map((t) =>
                t.id === event.turnId ? { ...t, itemIds: [...t.itemIds, event.item.id] } : t
              )
            }
          })
          return
        }

        case 'approval.requested':
        case 'question.requested': {
          turnItemStore.set(event.item.id, event.item)
          setTranscriptState((prev) => {
            if (!prev || prev.threadId !== targetThreadId) return prev
            return {
              threadId: targetThreadId,
              turns: prev.turns.map((t) =>
                t.id === event.turnId && !t.itemIds.includes(event.item.id)
                  ? { ...t, itemIds: [...t.itemIds, event.item.id] }
                  : t
              )
            }
          })
          return
        }

        case 'approval.resolved':
        case 'question.resolved': {
          turnItemStore.set(event.item.id, event.item)
          return
        }

        case 'turn.completed': {
          setRunningThreadId((curr) => (curr === targetThreadId ? null : curr))
          setTranscriptState((prev) => {
            if (!prev || prev.threadId !== targetThreadId) return prev
            return {
              threadId: targetThreadId,
              turns: prev.turns.map((t) =>
                t.id === event.turnId
                  ? {
                      ...t,
                      status: event.status,
                      durationMs: event.durationMs,
                      usage: event.usage,
                      completedAt: Date.now()
                    }
                  : t
              )
            }
          })
          return
        }

        case 'turn.failed': {
          setRunningThreadId((curr) => (curr === targetThreadId ? null : curr))
          setTranscriptState((prev) => {
            if (!prev || prev.threadId !== targetThreadId) return prev
            return {
              threadId: targetThreadId,
              turns: prev.turns.map((t) =>
                t.id === event.turnId ? { ...t, status: 'error' } : t
              )
            }
          })
        }
      }
    })
    return off
  }, [])

  const turns = useMemo(
    () =>
      resolvedThreadId && transcriptState?.threadId === resolvedThreadId
        ? transcriptState.turns
        : [],
    [resolvedThreadId, transcriptState]
  )
  const loadingTranscript =
    Boolean(resolvedThreadId) && transcriptState?.threadId !== resolvedThreadId
  const isRunning = Boolean(resolvedThreadId) && runningThreadId === resolvedThreadId

  // Auto-scroll conversation feed when turns or running state changes
  useEffect(() => {
    const el = scrollContainerRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [turns.length, isRunning])

  const activeModels = modelsByProvider[provider] ?? []
  const activeModelObj = activeModels.find((m) => m.id === modelId) ?? activeModels[0]
  const availableEfforts =
    activeModelObj && activeModelObj.efforts.length > 0
      ? activeModelObj.efforts
      : STANDARD_EFFORT_OPTIONS

  const hasInstalledProvider = providers.length === 0 || providers.some((p) => p.installed)

  const handleModelSelectionChange = useCallback(
    (next: { provider: ProviderId; modelId: string | null; effort: EffortLevel | null }) => {
      setProvider(next.provider)
      setModelId(next.modelId)
      setEffort(next.effort)
      if (activeThreadIdRef.current) {
        void window.workbenchApi.updateThreadSelection(activeThreadIdRef.current, next)
      }
    },
    []
  )

  const handlePermissionModeChange = useCallback(
    (nextMode: PermissionMode) => {
      setPermissionMode(nextMode)
      if (activeThreadIdRef.current) {
        void window.workbenchApi.updateThreadSelection(activeThreadIdRef.current, {
          provider,
          modelId,
          effort,
          permissionMode: nextMode
        })
      }
      if (nextMode === 'full_access') {
        showToast('已切换为「全部权限」（仅当前对话生效）', 'info')
      }
    },
    [effort, modelId, provider]
  )

  const resolvedThreadKind: ThreadKind = threadKind ?? DEFAULT_THREAD_KIND[scope]

  const handleSend = useCallback(
    async (overrideText?: string) => {
      const rawText = (overrideText ?? inputText).trim()
      if (!rawText || isRunning || sendingRef.current) {
        return
      }

      sendingRef.current = true
      if (overrideText === undefined) {
        clearComposerDraft(draftKey)
      }

      try {
        let threadId = activeThreadIdRef.current
        if (!threadId) {
          const created = await window.workbenchApi.createThread({
            projectId,
            title: threadTitle,
            provider,
            modelId,
            effort,
            permissionMode,
            threadKind: resolvedThreadKind
          })
          threadId = created.id
          justCreatedThreadIdRef.current = threadId
          activeThreadIdRef.current = threadId
          setTranscriptState({ threadId, turns: [] })
          setThreadOverride({ scopeKey: scopeSyncKey, threadId })
          upsertThreadRecord(created)

          if (!existingThreadId) {
            writeStoredThreadId(entityKey, threadId)
          }
          if (onThreadCreatedRef.current) {
            await onThreadCreatedRef.current(threadId)
          }
        }

        const compiledPrompt = compileCopilotPrompt(
          getSystemContextPromptRef.current(),
          rawText
        )

        setRunningThreadId(threadId)
        await window.workbenchApi.sendTurn({
          threadId,
          text: compiledPrompt,
          provider,
          modelId,
          effort,
          permissionMode
        })
      } catch (err) {
        const currentTid = activeThreadIdRef.current
        if (currentTid) {
          setRunningThreadId((curr) => (curr === currentTid ? null : curr))
        }
        showToast(err instanceof Error ? err.message : '发送 AI 请求失败', 'error')
      } finally {
        sendingRef.current = false
      }
    },
    [
      clearComposerDraft,
      draftKey,
      effort,
      entityKey,
      existingThreadId,
      inputText,
      isRunning,
      modelId,
      permissionMode,
      projectId,
      provider,
      resolvedThreadKind,
      scopeSyncKey,
      threadTitle,
      upsertThreadRecord
    ]
  )

  // Programmatic triggerPrompt execution (guarded by nonce to prevent duplicate sends)
  useEffect(() => {
    if (!triggerPrompt) return
    if (consumedTriggerNonceRef.current === triggerPrompt.nonce) return
    const promptText = triggerPrompt.text.trim()
    if (!promptText || isRunning) return

    consumedTriggerNonceRef.current = triggerPrompt.nonce
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) {
        void handleSend(promptText)
      }
    })
    return () => {
      cancelled = true
    }
  }, [handleSend, isRunning, triggerPrompt])

  const handleStop = useCallback(async () => {
    const tid = activeThreadIdRef.current
    if (!tid) return
    await window.workbenchApi.stopTurn(tid)
    setRunningThreadId((curr) => (curr === tid ? null : curr))
  }, [])

  const handleResetSession = useCallback(() => {
    if (isRunning) return
    writeStoredThreadId(entityKey, null)
    activeThreadIdRef.current = null
    justCreatedThreadIdRef.current = null
    setThreadOverride({ scopeKey: scopeSyncKey, threadId: null })
    setTranscriptState(null)
    setRunningThreadId(null)
    textareaRef.current?.focus()
  }, [entityKey, isRunning, scopeSyncKey])

  const handleResolveApproval = useCallback(
    (tid: string, reqId: string, optionId: string) => {
      void resolveApproval(tid, reqId, optionId)
    },
    [resolveApproval]
  )

  const handleResolveQuestion = useCallback(
    (input: ResolveQuestionInput) => {
      void resolveQuestion(input)
    },
    [resolveQuestion]
  )

  const handleQuickPromptClick = useCallback(
    (promptText: string) => {
      if (isRunning || !hasInstalledProvider) {
        setInputText(promptText)
        textareaRef.current?.focus()
        return
      }
      void handleSend(promptText)
    },
    [handleSend, hasInstalledProvider, isRunning, setInputText]
  )

  const parsePatchUntyped = useCallback(
    (raw: unknown): unknown => parsePatch(raw),
    [parsePatch]
  )

  const summarizePatchUntyped = useMemo(() => {
    if (!summarizePatch) return undefined
    return (patch: unknown): string[] => summarizePatch(patch as TPatch)
  }, [summarizePatch])

  const getSecondaryLabelUntyped = useMemo(() => {
    if (!patchAction.secondaryAction) return undefined
    const labelFn = patchAction.secondaryAction.label
    return (patch: unknown): string | null => labelFn(patch as TPatch)
  }, [patchAction.secondaryAction])

  const handleApplyPatch = useCallback(
    (blockKey: string, rawPatch: unknown) => {
      if (applyingKeys[blockKey]) return
      setApplyingKeys((prev) => ({ ...prev, [blockKey]: true }))
      void Promise.resolve(patchActionRef.current.onApply(rawPatch as TPatch))
        .then(() => {
          setAppliedKeys((prev) => ({ ...prev, [blockKey]: true }))
          patchFeedback.triggerSuccess(blockKey, '已成功应用改动方案')
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : '应用改动方案失败'
          patchFeedback.triggerError(blockKey, msg)
          showToast(msg, 'error')
        })
        .finally(() => {
          setApplyingKeys((prev) => {
            if (!prev[blockKey]) return prev
            const next = { ...prev }
            delete next[blockKey]
            return next
          })
        })
    },
    [applyingKeys, patchFeedback]
  )

  const handleSecondaryAction = useCallback(
    (blockKey: string, rawPatch: unknown) => {
      const secondary = patchActionRef.current.secondaryAction
      if (!secondary || secondaryRunningKeys[blockKey]) return
      setSecondaryRunningKeys((prev) => ({ ...prev, [blockKey]: true }))
      void Promise.resolve(secondary.onAction(rawPatch as TPatch))
        .then(() => {
          setSecondaryDoneKeys((prev) => ({ ...prev, [blockKey]: true }))
          patchFeedback.triggerSuccess(blockKey, '已执行附加操作')
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : '执行操作失败'
          patchFeedback.triggerError(blockKey, msg)
          showToast(msg, 'error')
        })
        .finally(() => {
          setSecondaryRunningKeys((prev) => {
            if (!prev[blockKey]) return prev
            const next = { ...prev }
            delete next[blockKey]
            return next
          })
        })
    },
    [patchFeedback, secondaryRunningKeys]
  )

  const getFeedback = useCallback(
    (key: string) => {
      const entry = patchFeedback.get(key)
      return { tone: entry.tone, message: entry.message }
    },
    [patchFeedback]
  )

  const canSend = inputText.trim().length > 0 && !isRunning
  const sendWithModEnter = settings.sendKey === 'mod-enter'
  const effectivePlaceholder = placeholder ?? DEFAULT_PLACEHOLDERS[scope]
  const effectiveEmptyTitle = emptyTitle ?? title
  const effectiveEmptyDescription =
    emptyDescription ??
    subtitle ??
    '共享当前页面上下文，与 AI 协作推演并一键应用结构化改动方案。'

  return (
    <aside
      className={cn(
        'flex h-full min-h-0 w-full flex-col border-l border-[var(--border-whisper)] bg-[var(--surface-canvas)]',
        className
      )}
    >
      {/* Header: title + scope badge + subtle session/main-chat/close controls */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-whisper)] px-3 select-none">
        <div className="flex min-w-0 items-center gap-1.5">
          <Sparkles className="size-3.5 shrink-0 text-blue-500" />
          <span className="truncate text-xs font-semibold text-[var(--text-primary)]">{title}</span>
          {scopeBadge && (
            <span className="max-w-[140px] truncate rounded-full bg-[var(--surface-pill)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]">
              {scopeBadge}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {(resolvedThreadId || turns.length > 0) && (
            <Tooltip content="新建会话（清空当前伴随对话）" side="bottom">
              <button
                type="button"
                aria-label="新建会话"
                disabled={isRunning}
                onClick={handleResetSession}
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <MessageSquarePlus className="size-3.5 shrink-0" />
                <span>新建会话</span>
              </button>
            </Tooltip>
          )}

          {onOpenInMainChat && resolvedThreadId && (
            <Tooltip content="在主对话中打开" side="bottom">
              <button
                type="button"
                aria-label="在主对话中打开"
                onClick={() => onOpenInMainChat(resolvedThreadId)}
                className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                <ArrowUpRight className="size-3.5" />
              </button>
            </Tooltip>
          )}

          {onClose && (
            <Tooltip content="收起 AI 助手" side="bottom">
              <button
                type="button"
                aria-label="收起 AI 助手"
                onClick={onClose}
                className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                <X className="size-3.5" />
              </button>
            </Tooltip>
          )}
        </div>
      </div>

      {/* Scrollable conversation feed */}
      <div
        ref={scrollContainerRef}
        className="thin-scroll flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-3.5 py-4"
      >
        {loadingTranscript ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-xs text-[var(--text-tertiary)]">
            <Loader2 className="size-3.5 animate-spin" />
            <span>正在加载对话上下文…</span>
          </div>
        ) : turns.length === 0 ? (
          <div className="flex flex-1 flex-col justify-center gap-4 py-4">
            <div className="flex flex-col gap-1">
              <p className="text-sm font-medium text-[var(--text-primary)]">
                {effectiveEmptyTitle}
              </p>
              <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                {effectiveEmptyDescription}
              </p>
            </div>

            {quickPrompts.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <span className="text-[11px] font-medium text-[var(--text-tertiary)]">
                  快捷指令
                </span>
                {quickPrompts.map((item) => (
                  <button
                    key={`${item.label}:${item.prompt}`}
                    type="button"
                    onClick={() => handleQuickPromptClick(item.prompt)}
                    className="flex cursor-pointer flex-col gap-0.5 rounded-lg bg-[var(--surface-pill)] px-3 py-2 text-left transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  >
                    <span className="text-xs font-medium text-[var(--text-primary)]">
                      {item.label}
                    </span>
                    {item.description && (
                      <span className="text-[11px] leading-snug text-[var(--text-secondary)]">
                        {item.description}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          turns.map((turn) => {
            if (turn.role === 'system') {
              return (
                <div
                  key={turn.id}
                  role="separator"
                  className="my-3 flex items-center gap-2.5 select-none"
                >
                  <div className="h-px flex-1 bg-[var(--border-whisper)]" />
                  <span className="shrink-0 text-[11px] text-[var(--text-tertiary)]">
                    已清除上下文 · 新会话从此处开始
                  </span>
                  <div className="h-px flex-1 bg-[var(--border-whisper)]" />
                </div>
              )
            }
            if (turn.role === 'user') {
              const cleanPrompt = extractCopilotUserRequest(turn.userText)
              return (
                <div key={turn.id} className="flex justify-end">
                  <div className="max-w-[88%] rounded-2xl bg-[var(--surface-pill)] px-3.5 py-2 text-[13px] leading-relaxed whitespace-pre-wrap text-[var(--text-primary)]">
                    {cleanPrompt}
                  </div>
                </div>
              )
            }
            return (
              <CopilotAssistantTurnBubble
                key={turn.id}
                threadId={resolvedThreadId ?? ''}
                turn={turn}
                isTurnRunning={isRunning && turn.id === turns[turns.length - 1]?.id}
                patchFenceTag={patchFenceTag}
                parsePatch={parsePatchUntyped}
                summarizePatch={summarizePatchUntyped}
                primaryActionLabel={patchAction.label}
                getSecondaryLabel={getSecondaryLabelUntyped}
                appliedKeys={appliedKeys}
                applyingKeys={applyingKeys}
                secondaryDoneKeys={secondaryDoneKeys}
                secondaryRunningKeys={secondaryRunningKeys}
                getFeedback={getFeedback}
                onApplyPatch={handleApplyPatch}
                onSecondaryAction={
                  patchAction.secondaryAction ? handleSecondaryAction : undefined
                }
                onResolveApproval={handleResolveApproval}
                onResolveQuestion={handleResolveQuestion}
              />
            )
          })
        )}
      </div>

      {/* Bottom compact composer */}
      <div className="shrink-0 border-t border-[var(--border-whisper)] p-3">
        <div className="-m-1 p-1">
          <div className="flex flex-col gap-2 rounded-2xl border border-[var(--border-whisper)] bg-[var(--surface-sidebar)] px-3 py-2.5 transition-shadow focus-within:ring-2 focus-within:ring-[var(--focus-ring)]">
            <textarea
              ref={textareaRef}
              rows={2}
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter') {
                  const shouldSend = sendWithModEnter
                    ? e.metaKey || e.ctrlKey
                    : !e.shiftKey
                  if (shouldSend) {
                    e.preventDefault()
                    void handleSend()
                  }
                }
              }}
              placeholder={effectivePlaceholder}
              className="thin-scroll max-h-32 w-full resize-none bg-transparent text-[13px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
            />

            <div className="flex items-center justify-between gap-1.5">
              <div className="-m-1 flex min-w-0 items-center gap-0.5 overflow-x-auto p-1">
                <ModelPickerPopover
                  provider={provider}
                  modelId={modelId}
                  effort={effort}
                  onChange={handleModelSelectionChange}
                  compact
                />

                <Popover>
                  <PopoverTrigger
                    render={
                      <button
                        type="button"
                        aria-label="调整推理强度"
                        className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full px-2 text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                      >
                        <SlidersHorizontal className="size-3 shrink-0" />
                        <span className="uppercase">{effort ?? 'high'}</span>
                      </button>
                    }
                  />
                  <PopoverContent side="top" align="start" sideOffset={8} className="w-[260px] p-3">
                    <EffortSlider
                      value={effort ?? activeModelObj?.defaultEffort ?? 'high'}
                      options={availableEfforts}
                      onChange={(nextEffort) =>
                        handleModelSelectionChange({
                          provider,
                          modelId,
                          effort: nextEffort
                        })
                      }
                    />
                  </PopoverContent>
                </Popover>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <PermissionModePicker
                  value={permissionMode}
                  provider={provider}
                  hasProject={Boolean(projectId)}
                  compact
                  align="end"
                  disabled={isRunning}
                  onChange={handlePermissionModeChange}
                />

                {isRunning ? (
                <Tooltip content="停止生成" side="top">
                  <button
                    type="button"
                    aria-label="停止生成"
                    onClick={() => void handleStop()}
                    className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--primary-bg)] text-[var(--primary-fg)] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  >
                    <Square className="size-3 fill-current" />
                  </button>
                </Tooltip>
              ) : (
                <Tooltip content={sendWithModEnter ? '发送（⌘/Ctrl + Enter）' : '发送（Enter）'} side="top">
                  <button
                    type="button"
                    aria-label="发送请求"
                    disabled={!canSend}
                    onClick={() => void handleSend()}
                    className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--primary-bg)] text-[var(--primary-fg)] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-35"
                  >
                      <ArrowUp className="size-3.5" />
                    </button>
                  </Tooltip>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </aside>
  )
}
