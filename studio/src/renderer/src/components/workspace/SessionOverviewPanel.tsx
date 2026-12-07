import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  BookOpen,
  Bot,
  ChevronRight,
  FileDiff,
  FileText,
  FolderKanban,
  FolderOpen,
  FolderPlus,
  Image as ImageIcon,
  MoreVertical,
  Palette,
  Puzzle,
  RefreshCw,
  Search,
  Settings,
  Terminal,
  TerminalSquare,
  X
} from 'lucide-react'
import type { ChatAttachment, ToolCallMeta } from '@aidevlib/agent-chat-engine'
import {
  getProjectPlugins,
  isProjectPluginId,
  type ProjectPluginId
} from '@/modules/module-registry'
import { turnItemStore, useWorkbenchStore } from '@/store/workbench-store'
import { hasPrototypeExtension } from '@/extensions/studio-extension-registry'
import { useWorkStore } from '@/store/work-store'
import { StatusGlyph } from '@/components/work/StatusGlyph'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/menu'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { showToast } from '@/components/ui/toast'
import { classifyChatHref, openChatLink } from '@/lib/chat-link-router'
import { cn } from '@/lib/cn'

function CountPill({ count }: { count: number }): React.JSX.Element {
  return (
    <span className="inline-flex h-[18px] min-w-[20px] items-center justify-center rounded-full bg-[var(--surface-pill)] px-1.5 text-[11px] font-normal tabular-nums text-[var(--text-tertiary)]">
      {count}
    </span>
  )
}

function changeStatusLetter(status: string): { label: string; className: string } {
  switch (status) {
    case 'A':
    case 'U':
    case 'added':
    case 'untracked':
      return { label: 'A', className: 'text-emerald-600 dark:text-emerald-400' }
    case 'D':
    case 'deleted':
      return { label: 'D', className: 'text-rose-600 dark:text-rose-400' }
    case 'R':
    case 'renamed':
      return { label: 'R', className: 'text-sky-600 dark:text-sky-400' }
    default:
      return { label: 'M', className: 'text-amber-600 dark:text-amber-400' }
  }
}

function getFileBaseName(relPath: string): string {
  const idx = relPath.lastIndexOf('/')
  return idx >= 0 ? relPath.slice(idx + 1) : relPath
}

function toProjectRelativePath(filePath: string, projectRoot: string | null): string {
  const normalized = filePath.replace(/\\/g, '/')
  if (!projectRoot) return normalized
  const root = projectRoot.replace(/\\/g, '/').replace(/\/+$/, '')
  if (normalized.startsWith(`${root}/`)) {
    return normalized.slice(root.length + 1)
  }
  return normalized
}

export function SessionOverviewPanel(): React.JSX.Element | null {
  const overviewPanelOpen = useWorkbenchStore((s) => s.overviewPanelOpen)
  const overviewAutoEligible = useWorkbenchStore((s) => s.overviewAutoEligible)
  const overviewNarrowOpen = useWorkbenchStore((s) => s.overviewNarrowOpen)
  const platform = useWorkbenchStore((s) => s.platform)
  const activeProjectId = useWorkbenchStore((s) => s.activeProjectId)
  const projects = useWorkbenchStore((s) => s.projects)
  const threads = useWorkbenchStore((s) => s.threads)
  const activeTurns = useWorkbenchStore((s) => s.activeTurns)
  const runningThreads = useWorkbenchStore((s) => s.runningThreads)
  const gitStatusByProject = useWorkbenchStore((s) => s.gitStatusByProject)
  const pendingEscalationCount = useWorkbenchStore((s) => s.pendingEscalationCount)

  const setOverviewPanelOpen = useWorkbenchStore((s) => s.setOverviewPanelOpen)
  const dismissOverviewNarrowOverlay = useWorkbenchStore((s) => s.dismissOverviewNarrowOverlay)
  const openRightDrawerTab = useWorkbenchStore((s) => s.openRightDrawerTab)
  const openProjectPlugin = useWorkbenchStore((s) => s.openProjectPlugin)
  const openPrototypeStudio = useWorkbenchStore((s) => s.openPrototypeStudio)
  const openCommandCenter = useWorkbenchStore((s) => s.openCommandCenter)
  const openPrototypeByThreadId = useWorkbenchStore((s) => s.openPrototypeByThreadId)
  const openFilePreview = useWorkbenchStore((s) => s.openFilePreview)
  const selectThread = useWorkbenchStore((s) => s.selectThread)
  const setSettingsOpen = useWorkbenchStore((s) => s.setSettingsOpen)
  const setSearchDialogOpen = useWorkbenchStore((s) => s.setSearchDialogOpen)
  const addProjectByDialog = useWorkbenchStore((s) => s.addProjectByDialog)
  const refreshGitStatus = useWorkbenchStore((s) => s.refreshGitStatus)

  const plans = useWorkStore((s) => s.plans)
  const workItems = useWorkStore((s) => s.workItems)
  const setSelectedPlanId = useWorkStore((s) => s.setSelectedPlanId)
  const openWorkItemDetail = useWorkStore((s) => s.openWorkItemDetail)

  const [pluginsExpanded, setPluginsExpanded] = useState(false)
  const [showAllActiveTasks, setShowAllActiveTasks] = useState(false)
  const [showAllCommands, setShowAllCommands] = useState(false)
  const [showAllUploads, setShowAllUploads] = useState(false)
  const [previewImage, setPreviewImage] = useState<ChatAttachment | null>(null)
  const panelRef = useRef<HTMLElement | null>(null)

  // Always purely floating (never alters chat width).
  // Wide mode (mainWidth >= 920px): sticky persistent overlay (stays open until user explicitly cancels display).
  // Narrow mode (mainWidth < 920px): auto-hides smoothly; manual click opens a dismissable overlay.
  const isStickyMode = overviewAutoEligible
  const isVisible = isStickyMode ? overviewPanelOpen : overviewNarrowOpen

  // Outside click & Escape dismiss ONLY apply to temporary manual overlay in narrow mode.
  // In wide sticky mode, Overview stays persistently visible until the user clicks ▤ or "取消常驻展示".
  useEffect(() => {
    if (!isVisible || isStickyMode) return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && previewImage === null) {
        dismissOverviewNarrowOverlay()
      }
    }
    const onPointerDown = (e: MouseEvent): void => {
      if (previewImage !== null) return
      const target = e.target as HTMLElement | null
      if (!target) return
      if (panelRef.current?.contains(target)) return
      if (target.closest('[data-overview-trigger="true"]')) return
      if (target.closest('[role="menu"]')) return
      dismissOverviewNarrowOverlay()
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('mousedown', onPointerDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('mousedown', onPointerDown)
    }
  }, [dismissOverviewNarrowOverlay, isStickyMode, isVisible, previewImage])

  const activeProject = activeProjectId
    ? (projects.find((p) => p.id === activeProjectId) ?? null)
    : null
  const gitStatus = activeProjectId ? gitStatusByProject[activeProjectId] : undefined
  const gitChanges = gitStatus?.changes ?? []
  const isMac = platform === 'darwin'
  const projectPlugins = useMemo(() => getProjectPlugins(), [])

  // Route artifact & @file clicks through chat-link-router so .md/.svg/.html open directly in Preview mode
  const handleOpenFileTarget = useCallback(
    async (rawPath: string) => {
      const target = rawPath.trim()
      if (!target) return

      if (classifyChatHref(target) === 'file') {
        await openChatLink(target)
        return
      }

      try {
        const resolved = await window.workbenchApi.resolveChatFilePath(
          target,
          activeProject?.rootPath ?? null
        )
        if (resolved.exists && resolved.isDirectory) {
          void window.workbenchApi.openInFinder(resolved.absolutePath)
          return
        }
        if (resolved.exists) {
          openFilePreview({
            absolutePath: resolved.absolutePath,
            relativePath: resolved.relativePath,
            startLine: resolved.startLine,
            endLine: resolved.endLine
          })
          return
        }
      } catch {
        // Fall back to project file explorer when available
      }

      if (activeProject) {
        openRightDrawerTab('files', target)
      } else {
        showToast(`未找到本地文件：${target}`, 'info')
      }
    },
    [activeProject, openFilePreview, openRightDrawerTab]
  )

  // Active running threads + in_progress work items
  const activeRuns = useMemo(() => {
    const items: Array<{
      id: string
      kind: 'thread' | 'work_item'
      title: string
      targetId: string
    }> = []

    const coveredThreadIds = new Set<string>()
    if (activeProject) {
      for (const wi of workItems) {
        if (wi.status === 'in_progress') {
          if (wi.activeThreadId) coveredThreadIds.add(wi.activeThreadId)
          items.push({
            id: `wi-${wi.id}`,
            kind: 'work_item',
            title: `${wi.code} ${wi.title}`,
            targetId: wi.id
          })
        }
      }
    }

    for (const thread of threads) {
      if (!runningThreads[thread.id] || coveredThreadIds.has(thread.id)) continue
      if (activeProject && thread.projectId !== activeProject.id) continue
      items.push({
        id: `th-${thread.id}`,
        kind: 'thread',
        title: thread.title,
        targetId: thread.id
      })
    }

    return items
  }, [activeProject, runningThreads, threads, workItems])

  // Extract command executions & Agent-touched files from activeTurns tool_call items
  const sessionToolActivity = useMemo(() => {
    const commands: Array<{ id: string; label: string; running: boolean }> = []
    const touchedFiles: Array<{ relPath: string; name: string }> = []
    const seenFiles = new Set<string>()
    const rootPath = activeProject?.rootPath ?? null

    for (let t = activeTurns.length - 1; t >= 0; t -= 1) {
      const turn = activeTurns[t]
      if (!turn) continue
      for (let i = turn.itemIds.length - 1; i >= 0; i -= 1) {
        const itemId = turn.itemIds[i]
        if (!itemId) continue
        const item = turnItemStore.get(itemId)
        if (!item || item.kind !== 'tool_call' || !item.meta) continue
        const tool = item.meta as Partial<ToolCallMeta>

        if (tool.kind === 'execute' || tool.command) {
          const cmdLabel = (tool.command || tool.title || tool.toolName || '').trim()
          if (cmdLabel) {
            commands.push({
              id: item.id,
              label: cmdLabel,
              running: item.status === 'running' || item.status === 'streaming'
            })
          }
        }

        if (tool.filePath && (tool.kind === 'edit' || tool.kind === 'other')) {
          const relPath = toProjectRelativePath(tool.filePath, rootPath)
          if (relPath && !seenFiles.has(relPath)) {
            seenFiles.add(relPath)
            touchedFiles.push({
              relPath,
              name: getFileBaseName(relPath)
            })
          }
        }
      }
    }

    return { commands, touchedFiles }
  }, [activeProject?.rootPath, activeTurns])

  // Plans, actionable work items, and Agent-produced files (analogous to Antigravity Artifacts)
  const projectWorkOverview = useMemo(() => {
    const entries: Array<{
      id: string
      type: 'plan' | 'work_item' | 'artifact_file'
      title: string
      planId?: string
      workItemId?: string
      relPath?: string
      status?: (typeof workItems)[number]['status']
    }> = []

    if (activeProject) {
      for (const plan of plans) {
        entries.push({
          id: `plan-${plan.id}`,
          type: 'plan',
          title: plan.title,
          planId: plan.id
        })
      }

      const prioritizedItems = [...workItems]
        .filter((item) => item.status !== 'done')
        .sort((a, b) => {
          const weight = (s: string): number =>
            s === 'in_review' ? 0 : s === 'in_progress' ? 1 : s === 'blocked' ? 2 : s === 'todo' ? 3 : 4
          return weight(a.status) - weight(b.status)
        })

      for (const item of prioritizedItems) {
        entries.push({
          id: `item-${item.id}`,
          type: 'work_item',
          title: `${item.code} ${item.title}`,
          workItemId: item.id,
          status: item.status
        })
      }
    }

    for (const file of sessionToolActivity.touchedFiles) {
      entries.push({
        id: `file-${file.relPath}`,
        type: 'artifact_file',
        title: file.name,
        relPath: file.relPath
      })
    }

    return {
      totalCount: entries.length,
      entries
    }
  }, [activeProject, plans, sessionToolActivity.touchedFiles, workItems])

  // Collect all unique attachments & @file mentions in the active conversation
  const sessionAttachments = useMemo(() => {
    const seen = new Set<string>()
    const list: ChatAttachment[] = []
    for (let i = activeTurns.length - 1; i >= 0; i -= 1) {
      const turn = activeTurns[i]
      if (!turn || !turn.attachments || turn.attachments.length === 0) continue
      for (const att of turn.attachments) {
        const key = att.kind === 'file' ? `file:${att.path ?? att.name}` : `img:${att.id}`
        if (seen.has(key)) continue
        seen.add(key)
        list.push(att)
      }
    }
    return list
  }, [activeTurns])

  const openTaskCount = useMemo(
    () => workItems.filter((w) => w.status !== 'done').length,
    [workItems]
  )
  const openTrackerCount = useMemo(
    () => workItems.filter((w) => (w.kind === 'feature' || w.kind === 'bug') && w.status !== 'done').length,
    [workItems]
  )

  const getPluginBadgeCount = (pluginId: ProjectPluginId): number =>
    pluginId === 'board' ? openTaskCount : openTrackerCount

  const visibleActiveRuns = showAllActiveTasks ? activeRuns : activeRuns.slice(0, 3)
  const visibleCommands = showAllCommands
    ? sessionToolActivity.commands
    : sessionToolActivity.commands.slice(0, 2)
  const visibleWorkEntries = projectWorkOverview.entries.slice(0, 4)
  const visibleGitChanges = gitChanges.slice(0, 4)
  const visibleUploads = showAllUploads ? sessionAttachments : sessionAttachments.slice(0, 4)

  return (
    <>
      <aside
        ref={panelRef}
        data-overview-mode={isStickyMode ? 'sticky-overlay' : 'narrow-overlay'}
        data-overview-visible={isVisible ? 'true' : 'false'}
        aria-label="会话与工程概览"
        aria-hidden={!isVisible}
        inert={!isVisible ? true : undefined}
        className={cn(
          'absolute top-1.5 right-3 z-40 flex max-h-[calc(100%-24px)] w-[300px] origin-top-right flex-col select-none will-change-transform transition-[opacity,transform] ease-[var(--motion-ease)] motion-reduce:transition-none',
          isVisible
            ? 'pointer-events-auto translate-x-0 translate-y-0 scale-100 opacity-100 duration-220'
            : 'pointer-events-none translate-x-1.5 -translate-y-1.5 scale-[0.97] opacity-0 duration-160'
        )}
      >
        {/* Single content-fitted floating card — never alters chat width, ZERO nested cards inside */}
        <div className="flex max-h-full flex-col overflow-hidden rounded-2xl border border-[var(--border-whisper)] bg-[var(--surface-elevated)]/96 shadow-[var(--shadow-popover)] backdrop-blur-xl">
          <div className="thin-scroll overflow-y-auto">
            {/* Section 1: Overview Navigation */}
            <section className="px-2.5 pt-2.5 pb-2">
              <div className="mb-1 flex items-center justify-between px-2">
                <span className="text-[12.5px] font-normal text-[var(--text-tertiary)]">
                  概览
                </span>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <button
                        type="button"
                        aria-label="概览更多操作"
                        className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-tertiary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] data-[popup-open]:bg-[var(--surface-hover)] data-[popup-open]:text-[var(--text-primary)]"
                      >
                        <MoreVertical className="size-3.5" strokeWidth={1.6} />
                      </button>
                    }
                  />
                  <DropdownMenuContent side="bottom" align="end">
                    {activeProject && (
                      <>
                        <DropdownMenuItem
                          onClick={() => {
                            void refreshGitStatus(activeProject.id)
                            showToast('已刷新工程状态', 'info')
                          }}
                        >
                          <RefreshCw className="size-3.5" strokeWidth={1.6} />
                          刷新变更与状态
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => void window.workbenchApi.openInFinder(activeProject.rootPath)}
                        >
                          <FolderOpen className="size-3.5" strokeWidth={1.6} />
                          在访达中打开工程
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                      </>
                    )}
                    <DropdownMenuItem onClick={() => setSettingsOpen(true)}>
                      <Settings className="size-3.5" strokeWidth={1.6} />
                      偏好设置（{isMac ? '⌘,' : 'Ctrl+,'}）
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() =>
                        isStickyMode ? setOverviewPanelOpen(false) : dismissOverviewNarrowOverlay()
                      }
                    >
                      <X className="size-3.5" strokeWidth={1.6} />
                      {isStickyMode ? '取消常驻展示' : '收起概览面板'}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>

              {activeProject ? (
                <div className="flex flex-col gap-0.5">
                  <button
                    type="button"
                    onClick={() => openRightDrawerTab('git')}
                    className="flex h-9 w-full cursor-pointer items-center gap-3 rounded-lg px-2 text-left text-[14px] font-normal text-[var(--text-primary)] transition-[background-color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  >
                    <FileDiff className="size-4 shrink-0 text-[var(--text-secondary)]" strokeWidth={1.6} />
                    <span className="flex-1 truncate">变更审查</span>
                    {activeProject.isGitRepo && gitChanges.length > 0 && (
                      <CountPill count={gitChanges.length} />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => openRightDrawerTab('files')}
                    className="flex h-9 w-full cursor-pointer items-center gap-3 rounded-lg px-2 text-left text-[14px] font-normal text-[var(--text-primary)] transition-[background-color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  >
                    <FileText className="size-4 shrink-0 text-[var(--text-secondary)]" strokeWidth={1.6} />
                    <span className="flex-1 truncate">工程文件</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => openRightDrawerTab('terminal')}
                    className="flex h-9 w-full cursor-pointer items-center gap-3 rounded-lg px-2 text-left text-[14px] font-normal text-[var(--text-primary)] transition-[background-color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  >
                    <TerminalSquare
                      className="size-4 shrink-0 text-[var(--text-secondary)]"
                      strokeWidth={1.6}
                    />
                    <span className="flex-1 truncate">本地终端</span>
                    <span className="text-[11px] font-normal text-[var(--text-tertiary)]">
                      {isMac ? '⌘J' : 'Ctrl+J'}
                    </span>
                  </button>

                  <button
                    type="button"
                    aria-expanded={pluginsExpanded}
                    onClick={() => setPluginsExpanded((v) => !v)}
                    className="flex h-9 w-full cursor-pointer items-center gap-3 rounded-lg px-2 text-left text-[14px] font-normal text-[var(--text-primary)] transition-[background-color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  >
                    <Puzzle className="size-4 shrink-0 text-[var(--text-secondary)]" strokeWidth={1.6} />
                    <span className="flex-1 truncate">项目插件</span>
                    <ChevronRight
                      className={cn(
                        'size-3.5 shrink-0 text-[var(--text-tertiary)] transition-transform duration-150',
                        pluginsExpanded && 'rotate-90'
                      )}
                      strokeWidth={1.6}
                    />
                  </button>

                  <div
                    aria-hidden={!pluginsExpanded}
                    inert={!pluginsExpanded ? true : undefined}
                    className={cn(
                      'grid transition-[grid-template-rows,opacity] duration-180 ease-[var(--motion-ease)] motion-reduce:transition-none',
                      pluginsExpanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
                    )}
                  >
                    <div className="overflow-hidden">
                      <div className="mt-0.5 mb-0.5 flex flex-col gap-0.5 pl-4">
                        {projectPlugins.map((plugin) => {
                          if (!isProjectPluginId(plugin.id)) return null
                          const pluginId = plugin.id
                          const PluginIcon = plugin.icon
                          const badgeCount = getPluginBadgeCount(pluginId)
                          return (
                            <button
                              key={pluginId}
                              type="button"
                              onClick={() => openProjectPlugin(pluginId)}
                              className="flex h-8.5 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left text-[13.5px] font-normal text-[var(--text-primary)] transition-[background-color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                            >
                              <PluginIcon className="size-[15px] shrink-0 text-[var(--text-secondary)]" />
                              <span className="flex-1 truncate">{plugin.label}</span>
                              {badgeCount > 0 && <CountPill count={badgeCount} />}
                            </button>
                          )
                        })}
                        {hasPrototypeExtension() && (
                          <button
                            type="button"
                            onClick={() => openPrototypeStudio()}
                            className="flex h-8.5 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left text-[13.5px] font-normal text-[var(--text-primary)] transition-[background-color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                          >
                            <Palette
                              className="size-[15px] shrink-0 text-[var(--text-secondary)]"
                              strokeWidth={1.6}
                            />
                            <span className="flex-1 truncate">原型设计</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openCommandCenter('overview', activeProject.id)}
                          className="flex h-8.5 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left text-[13.5px] font-normal text-[var(--text-primary)] transition-[background-color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                        >
                          <FolderKanban
                            className="size-[15px] shrink-0 text-[var(--text-secondary)]"
                            strokeWidth={1.6}
                          />
                          <span className="flex-1 truncate">项目管理</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openCommandCenter('bots', activeProject.id)}
                          className="flex h-8.5 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left text-[13.5px] font-normal text-[var(--text-primary)] transition-[background-color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                        >
                          <Bot
                            className="size-[15px] shrink-0 text-[var(--text-secondary)]"
                            strokeWidth={1.6}
                          />
                          <span className="flex-1 truncate">BOT 指挥台</span>
                          {pendingEscalationCount > 0 && (
                            <span className="inline-flex h-[18px] min-w-[20px] items-center justify-center rounded-full bg-amber-500/18 px-1.5 text-[11px] font-medium tabular-nums text-amber-700 dark:text-amber-300">
                              {pendingEscalationCount}
                            </span>
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setOverviewPanelOpen(false)
                      setSearchDialogOpen(true)
                    }}
                    className="flex h-9 w-full cursor-pointer items-center gap-3 rounded-lg px-2 text-left text-[14px] font-normal text-[var(--text-primary)] transition-[background-color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  >
                    <Search className="size-4 shrink-0 text-[var(--text-secondary)]" strokeWidth={1.6} />
                    <span className="flex-1 truncate">搜索历史对话</span>
                    <span className="text-[11px] font-normal text-[var(--text-tertiary)]">
                      {isMac ? '⌘K' : 'Ctrl+K'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOverviewPanelOpen(false)
                      void addProjectByDialog()
                    }}
                    className="flex h-9 w-full cursor-pointer items-center gap-3 rounded-lg px-2 text-left text-[14px] font-normal text-[var(--text-primary)] transition-[background-color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  >
                    <FolderPlus
                      className="size-4 shrink-0 text-[var(--text-secondary)]"
                      strokeWidth={1.6}
                    />
                    <span className="flex-1 truncate">添加本地工程</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOverviewPanelOpen(false)
                      setSettingsOpen(true)
                    }}
                    className="flex h-9 w-full cursor-pointer items-center gap-3 rounded-lg px-2 text-left text-[14px] font-normal text-[var(--text-primary)] transition-[background-color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  >
                    <Settings
                      className="size-4 shrink-0 text-[var(--text-secondary)]"
                      strokeWidth={1.6}
                    />
                    <span className="flex-1 truncate">偏好设置</span>
                  </button>
                </div>
              )}
            </section>

            {/* Section 2: Running Agent Turns & Executing Tasks */}
            <section className="border-t border-[var(--border-whisper)] px-2.5 py-2.5">
              <div className="flex items-center gap-2 px-2">
                <span className="text-[12.5px] font-normal text-[var(--text-tertiary)]">
                  活跃任务
                </span>
                <CountPill count={activeRuns.length} />
              </div>

              {visibleActiveRuns.length > 0 && (
                <div className="mt-1.5 flex flex-col gap-0.5">
                  {visibleActiveRuns.map((run) => (
                    <button
                      key={run.id}
                      type="button"
                      onClick={() => {
                        setOverviewPanelOpen(false)
                        if (run.kind === 'work_item') {
                          openWorkItemDetail(run.targetId)
                        } else {
                          const targetThread = threads.find((t) => t.id === run.targetId)
                          if (targetThread?.threadKind === 'prototype' && targetThread.projectId) {
                            void openPrototypeByThreadId(targetThread.projectId, targetThread.id)
                          } else {
                            void selectThread(run.targetId)
                          }
                        }
                      }}
                      className="flex h-8.5 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left text-[13.5px] font-normal text-[var(--text-primary)] transition-[background-color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                    >
                      <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500" />
                      <span className="min-w-0 flex-1 truncate">{run.title}</span>
                    </button>
                  ))}
                  {activeRuns.length > 3 && (
                    <button
                      type="button"
                      onClick={() => setShowAllActiveTasks((v) => !v)}
                      className="mt-0.5 w-fit cursor-pointer rounded-md px-2 py-1 text-[12.5px] font-normal text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                    >
                      {showAllActiveTasks ? '收起' : '查看全部'}
                    </button>
                  )}
                </div>
              )}
            </section>

            {/* Section 3: Command & Terminal Executions in this session */}
            <section className="border-t border-[var(--border-whisper)] px-2.5 py-2.5">
              <div className="flex items-center gap-2 px-2">
                <span className="text-[12.5px] font-normal text-[var(--text-tertiary)]">
                  执行命令
                </span>
                <CountPill count={sessionToolActivity.commands.length} />
              </div>

              {visibleCommands.length > 0 && (
                <div className="mt-1.5 flex flex-col gap-0.5">
                  {visibleCommands.map((cmd) => (
                    <button
                      key={cmd.id}
                      type="button"
                      onClick={() => {
                        if (activeProject) openRightDrawerTab('terminal')
                      }}
                      className="flex h-8.5 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left text-[13.5px] font-normal text-[var(--text-primary)] transition-[background-color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                    >
                      <Terminal
                        className="size-4 shrink-0 text-[var(--text-tertiary)]"
                        strokeWidth={1.6}
                      />
                      <span className="min-w-0 flex-1 truncate">{cmd.label}</span>
                      {cmd.running && (
                        <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500" />
                      )}
                    </button>
                  ))}
                  {sessionToolActivity.commands.length > 2 && (
                    <button
                      type="button"
                      onClick={() => setShowAllCommands((v) => !v)}
                      className="mt-0.5 w-fit cursor-pointer rounded-md px-2 py-1 text-[12.5px] font-normal text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                    >
                      {showAllCommands ? '收起' : '查看全部'}
                    </button>
                  )}
                </div>
              )}
            </section>

            {/* Section 4: Artifacts, Plans & Active Work Items */}
            <section className="border-t border-[var(--border-whisper)] px-2.5 py-2.5">
              <div className="flex items-center gap-2 px-2">
                <span className="text-[12.5px] font-normal text-[var(--text-tertiary)]">
                  产物与计划
                </span>
                <CountPill count={projectWorkOverview.totalCount} />
              </div>

              {visibleWorkEntries.length > 0 && (
                <div className="mt-1.5 flex flex-col gap-0.5">
                  {visibleWorkEntries.map((entry) => (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => {
                        if (entry.type === 'plan' && entry.planId) {
                          setSelectedPlanId(entry.planId)
                          openProjectPlugin('board')
                        } else if (entry.type === 'work_item' && entry.workItemId) {
                          setOverviewPanelOpen(false)
                          openWorkItemDetail(entry.workItemId)
                        } else if (entry.type === 'artifact_file' && entry.relPath) {
                          void handleOpenFileTarget(entry.relPath)
                        }
                      }}
                      className="flex h-8.5 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left text-[13.5px] font-normal text-[var(--text-primary)] transition-[background-color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                    >
                      {entry.type === 'plan' ? (
                        <BookOpen
                          className="size-4 shrink-0 text-[var(--text-tertiary)]"
                          strokeWidth={1.6}
                        />
                      ) : entry.type === 'artifact_file' ? (
                        <FileText
                          className="size-4 shrink-0 text-[var(--text-tertiary)]"
                          strokeWidth={1.6}
                        />
                      ) : (
                        <StatusGlyph
                          status={entry.status ?? 'todo'}
                          className="size-4 shrink-0"
                        />
                      )}
                      <span className="min-w-0 flex-1 truncate">{entry.title}</span>
                    </button>
                  ))}
                  {projectWorkOverview.entries.length > 4 && activeProject && (
                    <button
                      type="button"
                      onClick={() => openProjectPlugin('board')}
                      className="mt-0.5 w-fit cursor-pointer rounded-md px-2 py-1 text-[12.5px] font-normal text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                    >
                      查看全部
                    </button>
                  )}
                </div>
              )}
            </section>

            {/* Section 5: Git Changed Files (strictly hidden when !activeProject?.isGitRepo) */}
            {activeProject?.isGitRepo && (
              <section className="border-t border-[var(--border-whisper)] px-2.5 py-2.5">
                <div className="flex items-center gap-2 px-2">
                  <span className="text-[12.5px] font-normal text-[var(--text-tertiary)]">
                    工作区改动
                  </span>
                  <CountPill count={gitChanges.length} />
                </div>

                {visibleGitChanges.length > 0 && (
                  <div className="mt-1.5 flex flex-col gap-0.5">
                    {visibleGitChanges.map((change) => {
                      const badge = changeStatusLetter(change.status)
                      return (
                        <button
                          key={change.path}
                          type="button"
                          onClick={() => openRightDrawerTab('git', change.path)}
                          className="flex h-8.5 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left text-[13.5px] font-normal text-[var(--text-primary)] transition-[background-color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                        >
                          <span
                            className={cn(
                              'w-4 shrink-0 text-center font-mono text-[11px] font-medium',
                              badge.className
                            )}
                          >
                            {badge.label}
                          </span>
                          <span className="min-w-0 flex-1 truncate">
                            {getFileBaseName(change.path)}
                          </span>
                        </button>
                      )
                    })}
                    {gitChanges.length > 4 && (
                      <button
                        type="button"
                        onClick={() => openRightDrawerTab('git')}
                        className="mt-0.5 w-fit cursor-pointer rounded-md px-2 py-1 text-[12.5px] font-normal text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                      >
                        查看全部
                      </button>
                    )}
                  </div>
                )}
              </section>
            )}

            {/* Section 6: Session Uploads & Referenced Files */}
            <section className="border-t border-[var(--border-whisper)] px-2.5 py-2.5">
              <div className="flex items-center gap-2 px-2">
                <span className="text-[12.5px] font-normal text-[var(--text-tertiary)]">
                  附件与引用
                </span>
                <CountPill count={sessionAttachments.length} />
              </div>

              {visibleUploads.length > 0 && (
                <div className="mt-1.5 flex flex-col gap-0.5">
                  {visibleUploads.map((att) => (
                    <button
                      key={`${att.kind}-${att.id}`}
                      type="button"
                      onClick={() => {
                        if (att.kind === 'file' && (att.path || att.name)) {
                          void handleOpenFileTarget(att.path ?? att.name)
                        } else if (att.kind === 'image' && att.base64) {
                          setPreviewImage(att)
                        }
                      }}
                      className="flex h-8.5 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left text-[13.5px] font-normal text-[var(--text-primary)] transition-[background-color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                    >
                      {att.kind === 'image' ? (
                        <ImageIcon
                          className="size-4 shrink-0 text-[var(--text-tertiary)]"
                          strokeWidth={1.6}
                        />
                      ) : (
                        <FileText
                          className="size-4 shrink-0 text-[var(--text-tertiary)]"
                          strokeWidth={1.6}
                        />
                      )}
                      <span className="min-w-0 flex-1 truncate">{att.name}</span>
                    </button>
                  ))}
                  {sessionAttachments.length > 4 && (
                    <button
                      type="button"
                      onClick={() => setShowAllUploads((v) => !v)}
                      className="mt-0.5 w-fit cursor-pointer rounded-md px-2 py-1 text-[12.5px] font-normal text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                    >
                      {showAllUploads ? '收起' : '查看全部'}
                    </button>
                  )}
                </div>
              )}
            </section>
          </div>
        </div>
      </aside>

      {/* Lightweight lightbox when clicking an uploaded image in Overview */}
      <Dialog open={previewImage !== null} onOpenChange={(open) => !open && setPreviewImage(null)}>
        <DialogContent
          title={previewImage?.name ?? '图片预览'}
          className="w-[min(720px,90vw)] max-w-[720px]"
        >
          {previewImage?.base64 && (
            <div className="flex max-h-[70vh] items-center justify-center overflow-auto p-4">
              <img
                src={`data:${previewImage.mimeType};base64,${previewImage.base64}`}
                alt={previewImage.name}
                className="max-h-[66vh] max-w-full rounded-xl object-contain"
              />
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}
