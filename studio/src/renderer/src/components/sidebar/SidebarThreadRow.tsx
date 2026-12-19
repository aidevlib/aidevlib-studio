import { useEffect, useRef } from 'react'
import {
  Bug,
  ChevronRight,
  Folder,
  FolderGit2,
  FolderInput,
  GitFork,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  Palette,
  Pencil,
  Pin,
  Trash2,
  Zap
} from 'lucide-react'
import type { ProjectRecord, ThreadRecord } from '@aidevlib/agent-chat-engine'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/menu'
import { cn } from '@/lib/cn'
import { useWorkbenchStore } from '@/store/workbench-store'

interface SidebarThreadRowProps {
  thread: ThreadRecord
  projects: readonly ProjectRecord[]
  isSelected: boolean
  isRunning: boolean
  waitingApproval: boolean
  waitingQuestion?: boolean
  unreadStatus?: 'completed' | 'failed' | null
  hasDraft?: boolean
  compact?: boolean
  showProjectTag?: boolean
  projectName?: string
  showPinIcon?: boolean
  isRenaming: boolean
  renameDraft: string
  onRenameDraftChange: (value: string) => void
  onStartRename: () => void
  onCommitRename: () => void
  onCancelRename: () => void
  onSelect: () => void
  onTogglePin: () => void
  onMoveToProject: (projectId: string | null) => void
  onDelete: () => void
}

export function SidebarThreadRow({
  thread,
  projects,
  isSelected,
  isRunning,
  waitingApproval,
  waitingQuestion = false,
  unreadStatus = null,
  hasDraft = false,
  compact = false,
  showProjectTag = false,
  projectName,
  showPinIcon = false,
  isRenaming,
  renameDraft,
  onRenameDraftChange,
  onStartRename,
  onCommitRename,
  onCancelRename,
  onSelect,
  onTogglePin,
  onMoveToProject,
  onDelete
}: SidebarThreadRowProps): React.JSX.Element {
  const renameCancelledRef = useRef(false)
  const waitingCount = useWorkbenchStore(s => s.queueByThread[thread.id]?.length ?? 0)
  const pendingRenameRef = useRef(false)
  const renameRafRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (renameRafRef.current !== null) {
        window.cancelAnimationFrame(renameRafRef.current)
      }
    }
  }, [])

  const handleRenameKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Enter') {
      e.preventDefault()
      onCommitRename()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      renameCancelledRef.current = true
      onCancelRename()
    }
  }

  const handleRenameBlur = (): void => {
    if (renameCancelledRef.current) {
      renameCancelledRef.current = false
      return
    }
    onCommitRename()
  }

  const handleMenuOpenChangeComplete = (menuOpen: boolean): void => {
    if (!menuOpen && pendingRenameRef.current) {
      pendingRenameRef.current = false
      if (renameRafRef.current !== null) {
        window.cancelAnimationFrame(renameRafRef.current)
      }
      // Defer 1 frame after FloatingFocusManager's return-focus microtask so input autoFocus is never stolen
      renameRafRef.current = window.requestAnimationFrame(() => {
        renameRafRef.current = null
        onStartRename()
      })
    }
  }

  const showRightTag = Boolean(showProjectTag && projectName)
  const hasStatusPill =
    waitingApproval || waitingQuestion || isRunning || unreadStatus === 'completed' || unreadStatus === 'failed'
  const otherProjects = projects.filter((project) => project.id !== thread.projectId)
  const hasMoveActions = otherProjects.length > 0 || thread.projectId !== null

  return (
    <div
      className={cn(
        'group relative flex items-center gap-1 rounded-[10px] transition-[background-color,color] duration-120',
        isRenaming ? 'px-2.5' : 'pr-2.5',
        compact ? 'h-8' : 'h-9',
        isSelected
          ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
          : 'font-normal text-[var(--text-primary)]/90 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] has-[[data-popup-open]]:bg-[var(--surface-hover)]'
      )}
    >
      {isRenaming ? (
        <div className="-m-1 min-w-0 flex-1 p-1">
          <input
            type="text"
            autoFocus
            value={renameDraft}
            onFocus={(e) => {
              renameCancelledRef.current = false
              e.currentTarget.select()
            }}
            onChange={(e) => onRenameDraftChange(e.target.value)}
            onBlur={handleRenameBlur}
            onKeyDown={handleRenameKeyDown}
            aria-label="重命名对话"
            className="h-7 w-full rounded-md bg-[var(--surface-elevated)] px-2 text-[13.5px] font-normal text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
          />
        </div>
      ) : (
        <>
          <button
            type="button"
            onClick={onSelect}
            className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-[10px] pl-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          >
            {waitingApproval ? (
              <span
                aria-label="等待审批"
                className="size-2 shrink-0 animate-pulse rounded-full bg-amber-500"
              />
            ) : waitingQuestion ? (
              <span
                aria-label="等待回答"
                className="size-2 shrink-0 animate-pulse rounded-full bg-violet-500"
              />
            ) : unreadStatus === 'failed' ? (
              <span
                aria-label="执行失败"
                className="size-2 shrink-0 rounded-full bg-red-500"
              />
            ) : isRunning ? (
              <Loader2
                aria-label="处理中"
                className="size-3.5 shrink-0 animate-spin text-blue-500"
                strokeWidth={2}
              />
            ) : unreadStatus === 'completed' ? (
              <span
                aria-label="已完成"
                className="size-2 shrink-0 rounded-full bg-emerald-500"
              />
            ) : thread.threadKind === 'bug_fix' ? (
              <Bug
                aria-label="缺陷修复对话"
                className="size-3 shrink-0 text-[var(--text-tertiary)]"
                strokeWidth={1.75}
              />
            ) : thread.threadKind === 'task_exec' ? (
              <Zap
                aria-label="任务执行对话"
                className="size-3 shrink-0 text-[var(--text-tertiary)]"
                strokeWidth={1.75}
              />
            ) : thread.threadKind === 'prototype' ? (
              <Palette
                aria-label="原型设计"
                className="size-3 shrink-0 text-[var(--text-tertiary)]"
                strokeWidth={1.75}
              />
            ) : showPinIcon && thread.pinned ? (
              <Pin className="size-3 shrink-0 text-[var(--text-tertiary)]" strokeWidth={1.75} />
            ) : null}
            {thread.forkedFrom && <GitFork aria-label="对话分支" className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />}
            <span className="truncate text-[13.5px] leading-5">{thread.title}</span>
            {waitingCount > 0 && (
              <span className="shrink-0 text-[10.5px] text-[var(--text-secondary)]">待发 {waitingCount}</span>
            )}
            {hasDraft && !isSelected && (
              <span className="shrink-0 text-[10.5px] font-medium text-amber-600 dark:text-amber-400">
                草稿
              </span>
            )}
          </button>

          <div
            className={cn(
              'relative flex h-7 shrink-0 items-center justify-end',
              (showRightTag || hasStatusPill) && 'min-w-7'
            )}
          >
            {waitingApproval ? (
              <span className="pointer-events-none shrink-0 rounded-full bg-amber-500/12 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 transition-opacity duration-120 group-focus-within:opacity-0 group-hover:opacity-0 group-has-[[data-popup-open]]:opacity-0 dark:bg-amber-500/20 dark:text-amber-300">
                待审批
              </span>
            ) : waitingQuestion ? (
              <span className="pointer-events-none shrink-0 rounded-full bg-violet-500/12 px-1.5 py-0.5 text-[10px] font-medium text-violet-700 transition-opacity duration-120 group-focus-within:opacity-0 group-hover:opacity-0 group-has-[[data-popup-open]]:opacity-0 dark:bg-violet-500/20 dark:text-violet-300">
                待回答
              </span>
            ) : unreadStatus === 'failed' ? (
              <span className="pointer-events-none shrink-0 rounded-full bg-red-500/12 px-1.5 py-0.5 text-[10px] font-medium text-red-600 transition-opacity duration-120 group-focus-within:opacity-0 group-hover:opacity-0 group-has-[[data-popup-open]]:opacity-0 dark:bg-red-500/20 dark:text-red-300">
                失败
              </span>
            ) : isRunning ? (
              <span className="pointer-events-none shrink-0 rounded-full bg-blue-500/10 px-1.5 py-0.5 text-[10px] font-medium text-blue-600 transition-opacity duration-120 group-focus-within:opacity-0 group-hover:opacity-0 group-has-[[data-popup-open]]:opacity-0 dark:bg-blue-500/18 dark:text-blue-300">
                处理中
              </span>
            ) : unreadStatus === 'completed' ? (
              <span className="pointer-events-none shrink-0 rounded-full bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 transition-opacity duration-120 group-focus-within:opacity-0 group-hover:opacity-0 group-has-[[data-popup-open]]:opacity-0 dark:bg-emerald-500/20 dark:text-emerald-300">
                已完成
              </span>
            ) : showRightTag ? (
              <span className="pointer-events-none max-w-[72px] truncate pl-1.5 text-[11px] text-[var(--text-tertiary)] transition-opacity duration-120 group-focus-within:opacity-0 group-hover:opacity-0 group-has-[[data-popup-open]]:opacity-0">
                {projectName}
              </span>
            ) : null}

            <div
              className={cn(
                'flex items-center transition-opacity duration-120',
                showRightTag || hasStatusPill
                  ? 'pointer-events-none absolute right-0 opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 group-has-[[data-popup-open]]:pointer-events-auto group-has-[[data-popup-open]]:opacity-100'
                  : 'pointer-events-none opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 group-has-[[data-popup-open]]:pointer-events-auto group-has-[[data-popup-open]]:opacity-100'
              )}
            >
              <DropdownMenu onOpenChangeComplete={handleMenuOpenChangeComplete}>
                <DropdownMenuTrigger
                  render={
                    <button
                      type="button"
                      aria-label="对话操作"
                      className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--text-tertiary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] data-[popup-open]:bg-[var(--surface-active)] data-[popup-open]:text-[var(--text-primary)]"
                    >
                      <MoreHorizontal className="size-4" strokeWidth={1.75} />
                    </button>
                  }
                />
                <DropdownMenuContent side="bottom" align="end">
                  <DropdownMenuItem
                    onClick={() => {
                      pendingRenameRef.current = true
                    }}
                  >
                    <Pencil className="size-3.5" strokeWidth={1.75} />
                    重命名
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={onTogglePin}>
                    <Pin className="size-3.5" strokeWidth={1.75} />
                    {thread.pinned ? '取消置顶' : '置顶对话'}
                  </DropdownMenuItem>
                  {hasMoveActions && (
                    <>
                      <DropdownMenuSeparator />
                      {otherProjects.length > 0 && (
                        <DropdownMenuSub>
                          <DropdownMenuSubTrigger>
                            <FolderInput className="size-3.5 shrink-0" strokeWidth={1.75} />
                            <span className="flex-1 truncate">移至工程</span>
                            <ChevronRight
                              className="size-3.5 shrink-0 text-[var(--text-tertiary)]"
                              strokeWidth={1.75}
                            />
                          </DropdownMenuSubTrigger>
                          <DropdownMenuSubContent>
                            {otherProjects.map((project) => (
                              <DropdownMenuItem
                                key={project.id}
                                onClick={() => onMoveToProject(project.id)}
                              >
                                {project.isGitRepo ? (
                                  <FolderGit2
                                    className="size-3.5 shrink-0 text-[var(--text-secondary)]"
                                    strokeWidth={1.75}
                                  />
                                ) : (
                                  <Folder
                                    className="size-3.5 shrink-0 text-[var(--text-secondary)]"
                                    strokeWidth={1.75}
                                  />
                                )}
                                <span className="truncate">{project.name}</span>
                              </DropdownMenuItem>
                            ))}
                          </DropdownMenuSubContent>
                        </DropdownMenuSub>
                      )}
                      {thread.projectId !== null && (
                        <DropdownMenuItem onClick={() => onMoveToProject(null)}>
                          <MessageSquare className="size-3.5 shrink-0" strokeWidth={1.75} />
                          移出工程（设为通用对话）
                        </DropdownMenuItem>
                      )}
                    </>
                  )}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem destructive onClick={onDelete}>
                    <Trash2 className="size-3.5" strokeWidth={1.75} />
                    删除对话
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
