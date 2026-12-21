import { useEffect, useMemo, useRef, useState } from 'react'
import { Loader2, MessageSquare, Palette, Search, SquarePen, X } from 'lucide-react'
import type { PrototypeRecord, ThreadRecord } from '@aidevlib/agent-chat-engine'
import { useWorkbenchStore } from '@/store/workbench-store'
import { useTeamStore } from '@/store/team-store'
import { collectAllTeamInternalThreadIds } from '@shared/team-thread-utils'
import { hasPrototypeExtension } from '@/extensions/studio-extension-registry'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { cn } from '@/lib/cn'
import {
  formatRelativeThreadTime,
  groupThreadsByTime,
  isHiddenInternalSidebarThread
} from './sidebar-utils'

type SearchActionItem =
  | { kind: 'new-chat' }
  | { kind: 'prototype'; prototype: PrototypeRecord }
  | { kind: 'thread'; thread: ThreadRecord }

interface SearchSection {
  key: string
  label: string
  threads: ThreadRecord[]
}

function SearchChatsDialogBody({ onClose }: { onClose: () => void }): React.JSX.Element {
  const projects = useWorkbenchStore((s) => s.projects)
  const prototypesByProject = useWorkbenchStore((s) => s.prototypesByProject)
  const threads = useWorkbenchStore((s) => s.threads)
  const activeProjectId = useWorkbenchStore((s) => s.activeProjectId)
  const activeThreadId = useWorkbenchStore((s) => s.activeThreadId)
  const runningThreads = useWorkbenchStore((s) => s.runningThreads)
  const pendingApprovalThreads = useWorkbenchStore((s) => s.pendingApprovalThreads)
  const pendingQuestionThreads = useWorkbenchStore((s) => s.pendingQuestionThreads)
  const teamRunsById = useTeamStore((s) => s.runsById)

  const selectThread = useWorkbenchStore((s) => s.selectThread)
  const openPrototypeStudio = useWorkbenchStore((s) => s.openPrototypeStudio)
  const createThreadInProject = useWorkbenchStore((s) => s.createThreadInProject)
  const setActiveModuleId = useWorkbenchStore((s) => s.setActiveModuleId)

  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [keyboardScrollNonce, setKeyboardScrollNonce] = useState(0)

  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const projectNameById = useMemo(
    () => new Map(projects.map((project) => [project.id, project.name])),
    [projects]
  )

  const targetProject = useMemo(
    () => (activeProjectId ? (projects.find((project) => project.id === activeProjectId) ?? null) : null),
    [projects, activeProjectId]
  )

  const trimmedQuery = query.trim().toLowerCase()

  const matchedPrototypes = useMemo(() => {
    if (!hasPrototypeExtension()) return []
    const all = Object.values(prototypesByProject)
      .flat()
      .sort((a, b) => b.updatedAt - a.updatedAt)
    if (!trimmedQuery) return all
    return all.filter((proto) => {
      if (proto.title.toLowerCase().includes(trimmedQuery)) return true
      const projName = projectNameById.get(proto.projectId) ?? ''
      return projName.toLowerCase().includes(trimmedQuery)
    })
  }, [prototypesByProject, trimmedQuery, projectNameById])

  const teamInternalThreadIds = useMemo(
    () => collectAllTeamInternalThreadIds(Object.values(teamRunsById)),
    [teamRunsById]
  )

  const matchedThreads = useMemo(() => {
    const regularThreads = threads.filter((t) => !isHiddenInternalSidebarThread(t, teamInternalThreadIds))
    if (!trimmedQuery) return regularThreads
    return regularThreads.filter((thread) => {
      if (thread.title.toLowerCase().includes(trimmedQuery)) return true
      const scopeLabel = thread.projectId
        ? (projectNameById.get(thread.projectId) ?? '')
        : '通用对话'
      return scopeLabel.toLowerCase().includes(trimmedQuery)
    })
  }, [threads, trimmedQuery, projectNameById, teamInternalThreadIds])

  const sections = useMemo<SearchSection[]>(() => {
    const pinned = matchedThreads
      .filter((thread) => thread.pinned)
      .sort((a, b) => b.updatedAt - a.updatedAt)
    const nonPinned = matchedThreads.filter((thread) => !thread.pinned)
    const timeGroups = groupThreadsByTime(nonPinned)

    const result: SearchSection[] = []
    if (pinned.length > 0) {
      result.push({ key: 'pinned', label: '置顶', threads: pinned })
    }
    for (const group of timeGroups) {
      result.push(group)
    }
    return result
  }, [matchedThreads])

  const showQuickNewChat = trimmedQuery.length === 0

  const { flatItems, protoIndexMap, threadIndexMap } = useMemo(() => {
    const items: SearchActionItem[] = []
    const pMap = new Map<string, number>()
    const indexMap = new Map<string, number>()

    if (showQuickNewChat) {
      items.push({ kind: 'new-chat' })
    }
    for (const proto of matchedPrototypes) {
      pMap.set(proto.id, items.length)
      items.push({ kind: 'prototype', prototype: proto })
    }
    for (const section of sections) {
      for (const thread of section.threads) {
        indexMap.set(thread.id, items.length)
        items.push({ kind: 'thread', thread })
      }
    }
    return { flatItems: items, protoIndexMap: pMap, threadIndexMap: indexMap }
  }, [showQuickNewChat, matchedPrototypes, sections])

  const clampedIndex =
    flatItems.length === 0 ? -1 : Math.min(activeIndex, flatItems.length - 1)

  useEffect(() => {
    const rafId = window.requestAnimationFrame(() => {
      inputRef.current?.focus()
    })
    return () => window.cancelAnimationFrame(rafId)
  }, [])

  useEffect(() => {
    if (keyboardScrollNonce === 0) return
    const activeEl = listRef.current?.querySelector<HTMLElement>('[data-search-active="true"]')
    activeEl?.scrollIntoView({ block: 'nearest' })
  }, [keyboardScrollNonce])

  const activateItem = (index: number): void => {
    const item = flatItems[index]
    if (!item) return
    onClose()
    if (item.kind === 'new-chat') {
      setActiveModuleId('chat')
      void createThreadInProject(targetProject?.id ?? null)
      return
    }
    if (item.kind === 'prototype') {
      openPrototypeStudio(item.prototype.projectId, item.prototype.id)
      return
    }
    setActiveModuleId('chat')
    void selectThread(item.thread.id)
  }

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return

    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (flatItems.length > 0) {
        setActiveIndex((prev) => (prev + 1) % flatItems.length)
        setKeyboardScrollNonce((n) => n + 1)
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (flatItems.length > 0) {
        setActiveIndex((prev) => (prev - 1 + flatItems.length) % flatItems.length)
        setKeyboardScrollNonce((n) => n + 1)
      }
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (clampedIndex >= 0) {
        activateItem(clampedIndex)
      }
    } else if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    }
  }

  return (
    <>
      {/* Top search input header */}
      <div className="flex h-[52px] shrink-0 items-center gap-2.5 border-b border-[var(--border-whisper)] px-4">
        <Search
          className="size-[18px] shrink-0 text-[var(--text-tertiary)]"
          strokeWidth={1.75}
        />
        <input
          ref={inputRef}
          type="text"
          autoFocus
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setActiveIndex(0)
          }}
          onKeyDown={handleInputKeyDown}
          placeholder="搜索对话标题或工程名称…"
          aria-label="搜索对话标题或工程名称"
          className="h-full min-w-0 flex-1 bg-transparent text-[14.5px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
        />
        {query.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setQuery('')
              setActiveIndex(0)
              inputRef.current?.focus()
            }}
            className="inline-flex h-6 shrink-0 cursor-pointer items-center justify-center rounded-md px-2 text-[11.5px] text-[var(--text-tertiary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          >
            清除
          </button>
        )}
        <button
          type="button"
          aria-label="关闭搜索"
          onClick={onClose}
          className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
        >
          <X className="size-4" strokeWidth={1.75} />
        </button>
      </div>

      {/* Fixed-height internal scrollable results body */}
      <div ref={listRef} className="thin-scroll min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {trimmedQuery.length > 0 && matchedThreads.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-1.5 text-center">
            <Search className="size-5 text-[var(--text-tertiary)]/70" strokeWidth={1.75} />
            <div className="text-[13.5px] font-medium text-[var(--text-secondary)]">
              未找到匹配的对话
            </div>
            <div className="text-xs text-[var(--text-tertiary)]">
              试试其他标题关键词或工程名称
            </div>
          </div>
        ) : (
          <div className="flex flex-col">
            {showQuickNewChat && (
              <button
                type="button"
                data-search-active={clampedIndex === 0 ? 'true' : undefined}
                onMouseEnter={() => setActiveIndex(0)}
                onClick={() => activateItem(0)}
                className={cn(
                  'flex h-10 w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-3 text-left transition-[background-color,color] duration-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                  clampedIndex === 0
                    ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                    : 'text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
                )}
              >
                <SquarePen
                  className="size-4 shrink-0 text-[var(--text-secondary)]"
                  strokeWidth={1.75}
                />
                <span className="min-w-0 flex-1 truncate text-[13.5px]">新建对话</span>
                <span className="max-w-[160px] shrink-0 truncate text-[11.5px] text-[var(--text-tertiary)]">
                  {targetProject ? targetProject.name : '通用对话'}
                </span>
              </button>
            )}

            {matchedPrototypes.length > 0 && (
              <div className={cn('flex flex-col gap-0.5', showQuickNewChat ? 'mt-2.5' : 'mt-0')}>
                <div className="flex h-7 items-center px-3 text-[11.5px] font-medium text-[var(--text-secondary)]">
                  原型设计
                </div>
                {matchedPrototypes.map((proto) => {
                  const itemIndex = protoIndexMap.get(proto.id) ?? -1
                  const isActive = itemIndex === clampedIndex
                  const scopeLabel = projectNameById.get(proto.projectId)
                  const isRunning = Boolean(proto.threadId && runningThreads[proto.threadId])

                  return (
                    <button
                      key={proto.id}
                      type="button"
                      data-search-active={isActive ? 'true' : undefined}
                      onMouseEnter={() => {
                        if (itemIndex >= 0) setActiveIndex(itemIndex)
                      }}
                      onClick={() => {
                        if (itemIndex >= 0) activateItem(itemIndex)
                      }}
                      className={cn(
                        'flex h-10 w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-3 text-left transition-[background-color,color] duration-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                        isActive
                          ? 'bg-[var(--surface-active)] text-[var(--text-primary)]'
                          : 'text-[var(--text-primary)]/90 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
                      )}
                    >
                      {isRunning ? (
                        <Loader2 className="size-4 shrink-0 animate-spin text-blue-500" />
                      ) : (
                        <Palette
                          className="size-4 shrink-0 text-[var(--text-tertiary)]"
                          strokeWidth={1.75}
                        />
                      )}
                      <span
                        className={cn(
                          'min-w-0 flex-1 truncate text-[13.5px]',
                          isActive && 'font-medium'
                        )}
                      >
                        {proto.title}
                      </span>
                      <span className="flex shrink-0 items-center gap-2 text-[11.5px] text-[var(--text-tertiary)]">
                        {isRunning && (
                          <span className="rounded-full bg-blue-500/10 px-1.5 py-0.5 text-[10px] font-medium text-blue-600 dark:bg-blue-500/18 dark:text-blue-300">
                            处理中
                          </span>
                        )}
                        {scopeLabel && (
                          <span className="max-w-[120px] truncate">{scopeLabel}</span>
                        )}
                        <span className="tabular-nums">
                          {formatRelativeThreadTime(proto.updatedAt)}
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>
            )}

            {sections.length === 0 && matchedPrototypes.length === 0 ? (
              <div className="px-3 py-10 text-center text-xs text-[var(--text-tertiary)]">
                暂无历史对话
              </div>
            ) : (
              sections.map((section, sectionIdx) => (
                <div
                  key={section.key}
                  className={cn(
                    'flex flex-col gap-0.5',
                    showQuickNewChat || sectionIdx > 0 ? 'mt-2.5' : 'mt-0'
                  )}
                >
                  <div className="flex h-7 items-center px-3 text-[11.5px] font-medium text-[var(--text-secondary)]">
                    {section.label}
                  </div>
                  {section.threads.map((thread) => {
                    const itemIndex = threadIndexMap.get(thread.id) ?? -1
                    const isActive = itemIndex === clampedIndex
                    const isCurrent = thread.id === activeThreadId
                    const isRunning = Boolean(runningThreads[thread.id])
                    const waitingApproval =
                      (pendingApprovalThreads[thread.id] ?? 0) > 0 ||
                      (pendingQuestionThreads[thread.id] ?? 0) > 0
                    const scopeLabel = thread.projectId
                      ? projectNameById.get(thread.projectId)
                      : '通用对话'

                    return (
                      <button
                        key={thread.id}
                        type="button"
                        data-search-active={isActive ? 'true' : undefined}
                        onMouseEnter={() => {
                          if (itemIndex >= 0) setActiveIndex(itemIndex)
                        }}
                        onClick={() => {
                          if (itemIndex >= 0) activateItem(itemIndex)
                        }}
                        className={cn(
                          'flex h-10 w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-3 text-left transition-[background-color,color] duration-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                          isActive
                            ? 'bg-[var(--surface-active)] text-[var(--text-primary)]'
                            : 'text-[var(--text-primary)]/90 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
                        )}
                      >
                        {waitingApproval ? (
                          <span
                            aria-label="等待审批"
                            className="flex size-4 shrink-0 items-center justify-center"
                          >
                            <span className="size-2 rounded-full bg-amber-500" />
                          </span>
                        ) : isRunning ? (
                          <Loader2
                            aria-label="处理中"
                            className="size-4 shrink-0 animate-spin text-blue-500"
                          />
                        ) : (
                          <MessageSquare
                            className="size-4 shrink-0 text-[var(--text-tertiary)]"
                            strokeWidth={1.75}
                          />
                        )}

                        <span
                          className={cn(
                            'min-w-0 flex-1 truncate text-[13.5px]',
                            (isActive || isCurrent) && 'font-medium'
                          )}
                        >
                          {thread.title}
                        </span>

                        <span className="flex shrink-0 items-center gap-2 text-[11.5px] text-[var(--text-tertiary)]">
                          {isRunning && (
                            <span className="rounded-full bg-blue-500/10 px-1.5 py-0.5 text-[10px] font-medium text-blue-600 dark:bg-blue-500/18 dark:text-blue-300">
                              处理中
                            </span>
                          )}
                          {scopeLabel && (
                            <span className="max-w-[120px] truncate">{scopeLabel}</span>
                          )}
                          <span className="tabular-nums">
                            {formatRelativeThreadTime(thread.updatedAt)}
                          </span>
                        </span>
                      </button>
                    )
                  })}
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="flex h-9 shrink-0 items-center justify-between border-t border-[var(--border-whisper)] px-4 text-[11px] text-[var(--text-tertiary)]">
        <span>↑↓ 选择 · Enter 打开 · Esc 关闭</span>
        <span className="tabular-nums">{matchedThreads.length} 条对话</span>
      </div>
    </>
  )
}

export function SearchChatsDialog(): React.JSX.Element {
  const open = useWorkbenchStore((s) => s.searchDialogOpen)
  const setOpen = useWorkbenchStore((s) => s.setSearchDialogOpen)

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {/* Strictly fixed-height Dialog, zero nested cards; Portal unmounts body after exit transition */}
      <DialogContent
        title="搜索对话"
        hideHeader
        className="h-[min(74vh,520px)] w-[min(92vw,600px)]"
      >
        <SearchChatsDialogBody onClose={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  )
}
