import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  BookOpen,
  Bot,
  ChevronDown,
  ChevronRight,
  FileDiff,
  FileText,
  FolderKanban,
  FolderOpen,
  FolderPlus,
  GripVertical,
  Image as ImageIcon,
  MoreVertical,
  Palette,
  Puzzle,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Terminal,
  TerminalSquare,
  Users,
  X
} from 'lucide-react'
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type Modifier
} from '@dnd-kit/core'
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import type { ChatAttachment, ToolCallMeta } from '@aidevlib/agent-chat-engine'
import {
  getProjectPlugins,
  isProjectPluginId,
  type ProjectPluginId
} from '@/modules/module-registry'
import { turnItemStore, useWorkbenchStore } from '@/store/workbench-store'
import { useTeamStore } from '@/store/team-store'
import {
  buildRoleSessionSummaries,
  TEAM_RUN_STATUS_META
} from '@/modules/team/team-constants'
import { TeamRoleCardItem } from '@/modules/team/TeamRoleCardItem'
import {
  computeActiveContextUsage,
  computeSessionTelemetry,
  formatCompactTokens,
  formatTelemetrySeconds
} from '@/components/composer/context-usage'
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
import { PROVIDER_DISPLAY_NAMES, ProviderIcon } from '@/components/icons/ProviderIcons'
import {
  formatQuotaPlanLabel,
  isSubscribedQuotaVisible,
  QuotaWindowsList,
  sortSubscribedQuotas
} from '@/components/quota/SubscriptionQuotaDisplay'
import {
  loadOverviewPanelLayout,
  reorderCardList,
  resetOverviewPanelLayout,
  saveOverviewPanelLayout,
  type OverviewCardId,
  type OverviewPanelLayout
} from './overview-panel-layout'

const CARD_CLASS =
  'shrink-0 rounded-xl border border-[var(--border-whisper)] bg-[var(--surface-elevated)] shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.22)]'

const restrictToVerticalAxis: Modifier = ({ transform }) => ({
  ...transform,
  x: 0
})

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

interface SortableOverviewCardProps {
  id: OverviewCardId
  title: string
  icon?: React.ReactNode
  badge?: React.ReactNode
  collapsedSummary?: string
  headerAction?: React.ReactNode
  hasBody?: boolean
  collapsed: boolean
  onToggleCollapse: (id: OverviewCardId) => void
  bodyClassName?: string
  children?: React.ReactNode
}

function SortableOverviewCard({
  id,
  title,
  icon,
  badge,
  collapsedSummary,
  headerAction,
  hasBody = true,
  collapsed,
  onToggleCollapse,
  bodyClassName,
  children
}: SortableOverviewCardProps): React.JSX.Element {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id })

  const style: React.CSSProperties = {
    transform: CSS.Translate.toString(transform),
    transition
  }

  const headerTitleContent = (
    <>
      {icon}
      <span className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">{title}</span>
      {badge}
      {hasBody && collapsed && collapsedSummary && (
        <span className="truncate font-mono text-[11px] tabular-nums text-[var(--text-tertiary)]">
          {collapsedSummary}
        </span>
      )}
      {hasBody && (
        <ChevronDown
          aria-hidden="true"
          className={cn(
            'size-3.5 shrink-0 text-[var(--text-tertiary)] transition-[opacity,transform,color] duration-150 group-hover/card-header:text-[var(--text-secondary)]',
            collapsed
              ? '-rotate-90 opacity-65 group-hover/card-header:opacity-100'
              : isDragging
                ? 'opacity-100'
                : 'opacity-0 group-hover/card-header:opacity-100 group-focus-within/card-header:opacity-100'
          )}
          strokeWidth={1.7}
        />
      )}
    </>
  )

  return (
    <section
      ref={setNodeRef}
      style={style}
      data-overview-card={id}
      className={cn(
        CARD_CLASS,
        isDragging &&
          'relative z-30 opacity-95 ring-1 ring-[var(--border-subtle)] shadow-[0_8px_24px_rgba(0,0,0,0.12)] dark:shadow-[0_10px_28px_rgba(0,0,0,0.45)]'
      )}
    >
      <div className="group/card-header flex items-center justify-between gap-1.5 px-3 py-2">
        {hasBody ? (
          <button
            type="button"
            aria-label={collapsed ? `展开 ${title}` : `收起 ${title}`}
            aria-expanded={!collapsed}
            title={collapsed ? '展开' : '收起'}
            onClick={() => onToggleCollapse(id)}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded py-0.5 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--focus-ring)]"
          >
            {headerTitleContent}
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-1.5 py-0.5">{headerTitleContent}</div>
        )}

        <div className="flex shrink-0 items-center gap-1">
          {headerAction}
          <div
            className={cn(
              'flex shrink-0 items-center overflow-hidden transition-[width,opacity] duration-150',
              isDragging
                ? 'pointer-events-auto w-5 opacity-100'
                : headerAction
                  ? 'pointer-events-none w-0 opacity-0 group-hover/card-header:pointer-events-auto group-hover/card-header:w-5 group-hover/card-header:opacity-100 group-focus-within/card-header:pointer-events-auto group-focus-within/card-header:w-5 group-focus-within/card-header:opacity-100'
                  : 'pointer-events-none w-5 opacity-0 group-hover/card-header:pointer-events-auto group-hover/card-header:opacity-100 group-focus-within/card-header:pointer-events-auto group-focus-within/card-header:opacity-100'
            )}
          >
            <button
              type="button"
              aria-label={`拖动排序 ${title}`}
              title="拖动排序"
              {...attributes}
              {...listeners}
              className="inline-flex size-5 shrink-0 cursor-grab items-center justify-center rounded text-[var(--text-tertiary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--focus-ring)] active:cursor-grabbing"
            >
              <GripVertical className="size-3.5" strokeWidth={1.6} />
            </button>
          </div>
        </div>
      </div>

      {hasBody && (
        <div
          aria-hidden={collapsed}
          inert={collapsed ? true : undefined}
          className={cn(
            'grid transition-[grid-template-rows,opacity] duration-180 ease-[var(--motion-ease)] motion-reduce:transition-none',
            collapsed ? 'grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr] opacity-100'
          )}
        >
          <div className="overflow-hidden">
            <div className={cn('px-3 pb-2.5', bodyClassName)}>{children}</div>
          </div>
        </div>
      )}
    </section>
  )
}

export function SessionOverviewPanel(): React.JSX.Element | null {
  const overviewPanelOpen = useWorkbenchStore((s) => s.overviewPanelOpen)
  const overviewAutoEligible = useWorkbenchStore((s) => s.overviewAutoEligible)
  const overviewNarrowOpen = useWorkbenchStore((s) => s.overviewNarrowOpen)
  const platform = useWorkbenchStore((s) => s.platform)
  const activeProjectId = useWorkbenchStore((s) => s.activeProjectId)
  const activeThreadId = useWorkbenchStore((s) => s.activeThreadId)
  const projects = useWorkbenchStore((s) => s.projects)
  const threads = useWorkbenchStore((s) => s.threads)
  const activeTurns = useWorkbenchStore((s) => s.activeTurns)
  const runningThreads = useWorkbenchStore((s) => s.runningThreads)
  const threadLiveActivity = useWorkbenchStore((s) => s.threadLiveActivity)
  const modelsByProvider = useWorkbenchStore((s) => s.modelsByProvider)
  const providers = useWorkbenchStore((s) => s.providers)
  const subscriptionQuotas = useWorkbenchStore((s) => s.subscriptionQuotas)
  const quotasLoading = useWorkbenchStore((s) => s.quotasLoading)
  const refreshSubscriptionQuotas = useWorkbenchStore((s) => s.refreshSubscriptionQuotas)
  const settings = useWorkbenchStore((s) => s.settings)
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
  const enterRoleThread = useWorkbenchStore((s) => s.enterRoleThread)
  const sendTurn = useWorkbenchStore((s) => s.sendTurn)
  const clearActiveThreadContext = useWorkbenchStore((s) => s.clearActiveThreadContext)
  const setSettingsOpen = useWorkbenchStore((s) => s.setSettingsOpen)
  const setSearchDialogOpen = useWorkbenchStore((s) => s.setSearchDialogOpen)
  const addProjectByDialog = useWorkbenchStore((s) => s.addProjectByDialog)
  const refreshGitStatus = useWorkbenchStore((s) => s.refreshGitStatus)

  const teamRunsById = useTeamStore((s) => s.runsById)
  const openRunDetail = useTeamStore((s) => s.openTeamRunDetail)

  const plans = useWorkStore((s) => s.plans)
  const workItems = useWorkStore((s) => s.workItems)
  const setSelectedPlanId = useWorkStore((s) => s.setSelectedPlanId)
  const openWorkItemDetail = useWorkStore((s) => s.openWorkItemDetail)

  const [layout, setLayout] = useState<OverviewPanelLayout>(() => loadOverviewPanelLayout())
  const [pluginsExpanded, setPluginsExpanded] = useState(false)
  const [showAllActiveTasks, setShowAllActiveTasks] = useState(false)
  const [showAllCommands, setShowAllCommands] = useState(false)
  const [showAllWorkEntries, setShowAllWorkEntries] = useState(false)
  const [showAllUploads, setShowAllUploads] = useState(false)
  const [previewImage, setPreviewImage] = useState<ChatAttachment | null>(null)
  const panelRef = useRef<HTMLElement | null>(null)

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )

  const toggleCardCollapsed = useCallback((id: OverviewCardId) => {
    setLayout((prev) => {
      const next: OverviewPanelLayout = {
        ...prev,
        collapsed: {
          ...prev.collapsed,
          [id]: !prev.collapsed[id]
        }
      }
      saveOverviewPanelLayout(next)
      return next
    })
  }, [])

  const handleDragEnd = useCallback((event: DragEndEvent) => {
    const { active, over } = event
    if (!over || active.id === over.id) return
    const activeId = String(active.id) as OverviewCardId
    const overId = String(over.id) as OverviewCardId
    setLayout((prev) => {
      const nextOrder = reorderCardList(prev.order, activeId, overId)
      const next: OverviewPanelLayout = {
        ...prev,
        order: nextOrder
      }
      saveOverviewPanelLayout(next)
      return next
    })
  }, [])

  const handleResetLayout = useCallback(() => {
    const next = resetOverviewPanelLayout()
    setLayout(next)
    showToast('已重置右侧面板布局', 'info')
  }, [])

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
      if (target.closest('[data-overview-popup="true"]')) return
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
  const visibleWorkEntries =
    !activeProject && showAllWorkEntries
      ? projectWorkOverview.entries
      : projectWorkOverview.entries.slice(0, 4)
  const visibleGitChanges = gitChanges.slice(0, 4)
  const visibleUploads = showAllUploads ? sessionAttachments : sessionAttachments.slice(0, 4)

  const activeThread = useMemo(
    () => (activeThreadId ? (threads.find((t) => t.id === activeThreadId) ?? null) : null),
    [activeThreadId, threads]
  )
  const isThreadRunning = Boolean(activeThreadId && runningThreads[activeThreadId])
  const activeProvider = activeThread?.provider ?? settings.defaultProvider
  const activeModelId = activeThread?.modelId ?? settings.defaultModelId
  const activeModels = useMemo(
    () => modelsByProvider[activeProvider] ?? [],
    [activeProvider, modelsByProvider]
  )
  const supportsCompact = activeProvider === 'claude'

  const contextUsage = useMemo(
    () =>
      computeActiveContextUsage(
        activeThreadId ? activeTurns : [],
        activeProvider,
        activeModelId,
        activeModels
      ),
    [activeModelId, activeModels, activeProvider, activeThreadId, activeTurns]
  )

  const telemetry = useMemo(
    () =>
      computeSessionTelemetry({
        turns: activeThreadId ? activeTurns : [],
        getItem: (id) => turnItemStore.get(id),
        contextUsage
      }),
    [activeThreadId, activeTurns, contextUsage]
  )

  const relevantTeamRun = useMemo(() => {
    const runs = Object.values(teamRunsById)
    if (runs.length === 0) return null
    if (activeThreadId) {
      const linked = runs
        .filter(
          (r) =>
            r.sourceThreadId === activeThreadId ||
            r.coordinatorThreadId === activeThreadId ||
            r.steps.some((st) => st.threadId === activeThreadId) ||
            Object.values(r.roleThreadHistory ?? {}).some((ids) => ids.includes(activeThreadId)) ||
            Object.values(r.leadThreadByUnit ?? {}).includes(activeThreadId)
        )
        .sort((a, b) => b.updatedAt - a.updatedAt)
      if (linked[0]) return linked[0]
    }
    const projectRuns = runs
      .filter((r) => (!activeProjectId || r.projectId === activeProjectId) && r.status !== 'cancelled')
      .sort((a, b) => b.updatedAt - a.updatedAt)
    const liveRun = projectRuns.find(
      (r) =>
        r.status === 'running' ||
        r.status === 'planning' ||
        r.status === 'awaiting_approval' ||
        r.status === 'awaiting_manual'
    )
    return liveRun ?? null
  }, [activeProjectId, activeThreadId, teamRunsById])

  const roleSessions = useMemo(
    () => (relevantTeamRun ? buildRoleSessionSummaries(relevantTeamRun) : []),
    [relevantTeamRun]
  )
  const threadsById = useMemo(() => new Map(threads.map((t) => [t.id, t])), [threads])

  const [compacting, setCompacting] = useState(false)
  const handleCompactOrClear = useCallback(async () => {
    if (!activeThreadId || isThreadRunning || compacting) return
    setCompacting(true)
    try {
      if (supportsCompact) {
        await sendTurn('/compact')
      } else {
        const res = await clearActiveThreadContext()
        if (res.cleared) showToast('已清空当前上下文', 'info')
      }
    } finally {
      setCompacting(false)
    }
  }, [activeThreadId, clearActiveThreadContext, compacting, isThreadRunning, sendTurn, supportsCompact])

  const hasTokenUsage = Boolean(
    activeThread &&
      telemetry.rounds > 0 &&
      (telemetry.totalInputTokens > 0 ||
        telemetry.totalCachedReadTokens > 0 ||
        telemetry.totalOutputTokens > 0)
  )

  const subscribedQuotas = useMemo(
    () =>
      sortSubscribedQuotas(subscriptionQuotas, activeThread?.provider ?? null).filter(
        isSubscribedQuotaVisible
      ),
    [subscriptionQuotas, activeThread?.provider]
  )

  const visibleCardIds = useMemo(() => {
    const isCardVisible = (id: OverviewCardId): boolean => {
      switch (id) {
        case 'team':
          return Boolean(relevantTeamRun && roleSessions.length > 0)
        case 'context':
          return Boolean(activeThread && contextUsage.hasActiveContext)
        case 'quota':
          return subscribedQuotas.length > 0
        case 'stats':
          return Boolean(activeThread && telemetry.rounds > 0)
        case 'tokens':
          return hasTokenUsage
        case 'navigation':
          return true
        case 'active_tasks':
          return true
        case 'commands':
          return true
        case 'work_items':
          return true
        case 'git_changes':
          return Boolean(activeProject?.isGitRepo)
        case 'uploads':
          return true
      }
    }
    return layout.order.filter(isCardVisible)
  }, [
    activeProject?.isGitRepo,
    activeThread,
    contextUsage.hasActiveContext,
    hasTokenUsage,
    layout.order,
    relevantTeamRun,
    roleSessions.length,
    subscribedQuotas.length,
    telemetry.rounds
  ])

  const renderCard = (cardId: OverviewCardId): React.ReactNode => {
    const collapsed = Boolean(layout.collapsed[cardId])

    switch (cardId) {
      case 'team': {
        if (!relevantTeamRun || roleSessions.length === 0) return null
        return (
          <SortableOverviewCard
            key="team"
            id="team"
            title="Team 角色"
            icon={<Users className="size-3.5 shrink-0 text-[var(--text-secondary)]" strokeWidth={1.7} />}
            badge={
              <span
                className={cn(
                  'shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium',
                  TEAM_RUN_STATUS_META[relevantTeamRun.status].pillClass
                )}
              >
                {TEAM_RUN_STATUS_META[relevantTeamRun.status].label}
              </span>
            }
            headerAction={
              <button
                type="button"
                onClick={() => openRunDetail(relevantTeamRun.id)}
                className="shrink-0 cursor-pointer rounded px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              >
                详情
              </button>
            }
            collapsed={collapsed}
            onToggleCollapse={toggleCardCollapsed}
          >
            <div
              className={cn(
                'space-y-1.5',
                roleSessions.length > 4 && 'thin-scroll max-h-[280px] overflow-y-auto pr-0.5'
              )}
            >
              {roleSessions.map((role) => {
                const isCurrentThread = Boolean(
                  activeThreadId &&
                    (role.primaryThreadId === activeThreadId ||
                      role.extraThreadIds.includes(activeThreadId))
                )
                const primaryThread = role.primaryThreadId
                  ? (threadsById.get(role.primaryThreadId) ?? null)
                  : null
                const liveActivity =
                  (role.primaryThreadId ? threadLiveActivity[role.primaryThreadId] : undefined) ??
                  role.extraThreadIds.map((tid) => threadLiveActivity[tid]).find(Boolean) ??
                  null

                return (
                  <TeamRoleCardItem
                    key={role.roleKey}
                    role={role}
                    isCurrentThread={isCurrentThread}
                    isPlanning={relevantTeamRun.status === 'planning' && role.roleKey === 'lead'}
                    primaryThread={primaryThread}
                    liveActivity={liveActivity}
                    onSelectThread={(threadId) => void enterRoleThread(threadId)}
                    onOpenFile={(filePath) => void handleOpenFileTarget(filePath)}
                    onOpenTerminal={
                      activeProject ? () => openRightDrawerTab('terminal') : undefined
                    }
                    onOpenRunDetail={() => openRunDetail(relevantTeamRun.id)}
                  />
                )
              })}
            </div>
          </SortableOverviewCard>
        )
      }

      case 'context': {
        if (!activeThread || !contextUsage.hasActiveContext) return null
        const summary =
          contextUsage.percent !== null
            ? `${contextUsage.percent}%`
            : formatCompactTokens(contextUsage.usedTokens)
        return (
          <SortableOverviewCard
            key="context"
            id="context"
            title="上下文"
            collapsedSummary={summary}
            collapsed={collapsed}
            onToggleCollapse={toggleCardCollapsed}
          >
            <div className="flex items-baseline justify-between gap-2 text-[12px] tabular-nums">
              <span className="font-medium text-[var(--text-primary)]">
                {contextUsage.percent !== null ? `已用 ${contextUsage.percent}%` : '已用上下文'}
              </span>
              <span className="font-mono text-[11.5px] text-[var(--text-secondary)]">
                {formatCompactTokens(contextUsage.usedTokens)}
                {contextUsage.windowTokens
                  ? ` / ${formatCompactTokens(contextUsage.windowTokens)}`
                  : ''}
              </span>
            </div>
            <div className="mt-0.5 text-[10.5px] text-[var(--text-tertiary)]">分段按内容估算</div>

            {/* Multi-color stacked context bar */}
            <div className="mt-1.5 flex h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-pill)]">
              {telemetry.segments.map((seg) => (
                <div
                  key={seg.key}
                  className={cn('h-full first:rounded-l-full last:rounded-r-full', seg.colorClass)}
                  style={{ width: `${Math.max(1.5, seg.percent)}%` }}
                  title={`${seg.label}: ${formatCompactTokens(seg.tokens)} (${seg.percent}%)`}
                />
              ))}
            </div>

            {telemetry.segments.length > 0 && (
              <div className="mt-2.5 space-y-1 text-[11.5px] tabular-nums">
                {telemetry.segments.map((seg) => (
                  <div key={seg.key} className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-1.5 text-[var(--text-secondary)]">
                      <span className={cn('size-2 shrink-0 rounded-[2px]', seg.colorClass)} />
                      <span className="truncate">{seg.label}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2 font-mono text-[11px]">
                      <span className="text-[var(--text-secondary)]">
                        {formatCompactTokens(seg.tokens)}
                      </span>
                      <span className="w-10 text-right text-[var(--text-tertiary)]">
                        {seg.percent}%
                      </span>
                    </span>
                  </div>
                ))}
                {telemetry.remainingTokens !== null && telemetry.remainingPercent !== null && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-1.5 text-[var(--text-tertiary)]">
                      <span className="size-2 shrink-0 rounded-[2px] bg-[var(--surface-pill)]" />
                      <span className="truncate">剩余空间</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2 font-mono text-[11px]">
                      <span className="text-[var(--text-tertiary)]">
                        {formatCompactTokens(telemetry.remainingTokens)}
                      </span>
                      <span className="w-10 text-right text-[var(--text-tertiary)]">
                        {telemetry.remainingPercent}%
                      </span>
                    </span>
                  </div>
                )}
              </div>
            )}

            <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-[var(--border-whisper)] pt-2">
              <span className="text-[11px] tabular-nums text-[var(--text-tertiary)]">
                {telemetry.remainingTokens !== null
                  ? `剩余 ${formatCompactTokens(telemetry.remainingTokens)}`
                  : `已用 ${formatCompactTokens(contextUsage.usedTokens)}`}
              </span>
              <button
                type="button"
                disabled={isThreadRunning || compacting}
                onClick={() => void handleCompactOrClear()}
                className="cursor-pointer rounded-md border border-[var(--border-whisper)] bg-[var(--surface-canvas)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-45"
              >
                {supportsCompact ? '压缩会话' : '清空上下文'}
              </button>
            </div>
          </SortableOverviewCard>
        )
      }

      case 'quota': {
        if (subscribedQuotas.length === 0) return null
        const primary = subscribedQuotas[0]!
        const primaryName =
          providers.find((p) => p.id === primary.providerId)?.name ??
          PROVIDER_DISPLAY_NAMES[primary.providerId]
        const tightestWindow =
          primary.windows.length > 0
            ? primary.windows.reduce((best, cur) =>
                cur.usedPercent > best.usedPercent ? cur : best
              )
            : null
        const summary = tightestWindow
          ? `${primaryName} · 剩 ${Math.max(0, Math.round(100 - tightestWindow.usedPercent))}%`
          : primaryName

        return (
          <SortableOverviewCard
            key="quota"
            id="quota"
            title="订阅额度"
            badge={<CountPill count={subscribedQuotas.length} />}
            collapsedSummary={summary}
            collapsed={collapsed}
            onToggleCollapse={toggleCardCollapsed}
            headerAction={
              <button
                type="button"
                aria-label="刷新订阅额度"
                title="刷新订阅额度"
                disabled={quotasLoading}
                onClick={() => void refreshSubscriptionQuotas({ forceRefresh: true })}
                className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-[var(--text-tertiary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RefreshCw className={cn('size-3', quotasLoading && 'animate-spin')} />
              </button>
            }
          >
            <div className="flex flex-col divide-y divide-[var(--border-whisper)]">
              {subscribedQuotas.map((quota, index) => {
                const displayName =
                  providers.find((p) => p.id === quota.providerId)?.name ??
                  PROVIDER_DISPLAY_NAMES[quota.providerId]
                const planLabel = formatQuotaPlanLabel(quota.planType)
                const isCurrent = activeThread?.provider === quota.providerId
                return (
                  <div
                    key={quota.providerId}
                    className={cn('flex flex-col gap-1.5', index > 0 && 'pt-2.5', index < subscribedQuotas.length - 1 && 'pb-2.5')}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <ProviderIcon provider={quota.providerId} className="size-3.5 shrink-0" />
                        <span className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                          {displayName}
                        </span>
                        {planLabel && (
                          <span className="shrink-0 rounded bg-[var(--surface-pill)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                            {planLabel}
                          </span>
                        )}
                      </div>
                      {isCurrent && (
                        <span className="shrink-0 rounded bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-medium text-emerald-600 dark:bg-emerald-500/20 dark:text-emerald-400">
                          当前
                        </span>
                      )}
                    </div>

                    {quota.status === 'ok' ? (
                      <QuotaWindowsList windows={quota.windows} compact />
                    ) : (
                      <div className="flex items-center justify-between gap-2 rounded-lg bg-[var(--surface-canvas)]/70 px-2 py-1.5 text-[11px] text-[var(--text-tertiary)]">
                        <span className="truncate">{quota.error ?? '暂时无法获取额度'}</span>
                        <button
                          type="button"
                          onClick={() =>
                            void refreshSubscriptionQuotas({
                              forceRefresh: true,
                              providerId: quota.providerId
                            })
                          }
                          className="shrink-0 cursor-pointer font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        >
                          重试
                        </button>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </SortableOverviewCard>
        )
      }

      case 'stats': {
        if (!activeThread || telemetry.rounds <= 0) return null
        const displaySpeed =
          telemetry.latestOutputTokensPerSec ?? telemetry.avgOutputTokensPerSec
        const speedLabel =
          telemetry.rounds > 1 && telemetry.latestOutputTokensPerSec !== null
            ? '本次速度'
            : '输出速度'
        const speedTitle =
          telemetry.rounds > 1 &&
          telemetry.latestOutputTokensPerSec !== null &&
          telemetry.avgOutputTokensPerSec !== null &&
          telemetry.avgOutputTokensPerSec !== telemetry.latestOutputTokensPerSec
            ? `本次 ${telemetry.latestOutputTokensPerSec} tok/s · 会话均速 ${telemetry.avgOutputTokensPerSec} tok/s`
            : undefined
        return (
          <SortableOverviewCard
            key="stats"
            id="stats"
            title="会话统计"
            collapsedSummary={`${telemetry.rounds} 回合`}
            collapsed={collapsed}
            onToggleCollapse={toggleCardCollapsed}
          >
            <div className="space-y-1 text-[11.5px] tabular-nums">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--text-tertiary)]">回合</span>
                <span className="font-mono text-[var(--text-primary)]">{telemetry.rounds}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--text-tertiary)]">步骤</span>
                <span className="font-mono text-[var(--text-primary)]">{telemetry.toolSteps}</span>
              </div>
              {displaySpeed !== null && (
                <div className="flex items-center justify-between gap-2" title={speedTitle}>
                  <span className="text-[var(--text-tertiary)]">{speedLabel}</span>
                  <span className="font-mono text-[var(--text-primary)]">
                    {displaySpeed} tok/s
                  </span>
                </div>
              )}
              {telemetry.avgTtftMs !== null && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--text-tertiary)]">首 token 平均</span>
                  <span className="font-mono text-[var(--text-primary)]">
                    {formatTelemetrySeconds(telemetry.avgTtftMs)}
                  </span>
                </div>
              )}
              {telemetry.totalModelDurationMs > 0 && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--text-tertiary)]">模型用时</span>
                  <span className="font-mono text-[var(--text-primary)]">
                    {formatTelemetrySeconds(telemetry.totalModelDurationMs)}
                  </span>
                </div>
              )}
              {telemetry.totalToolDurationMs > 0 && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--text-tertiary)]">工具调用用时</span>
                  <span className="font-mono text-[var(--text-primary)]">
                    {formatTelemetrySeconds(telemetry.totalToolDurationMs)}
                  </span>
                </div>
              )}
            </div>
          </SortableOverviewCard>
        )
      }

      case 'tokens': {
        if (!hasTokenUsage) return null
        const tokenSummary =
          telemetry.cacheHitPercent !== null
            ? `缓存 ${telemetry.cacheHitPercent}%`
            : `${formatCompactTokens(telemetry.totalOutputTokens)} 输出`
        return (
          <SortableOverviewCard
            key="tokens"
            id="tokens"
            title="Token 用量"
            collapsedSummary={tokenSummary}
            collapsed={collapsed}
            onToggleCollapse={toggleCardCollapsed}
          >
            <div className="space-y-1 text-[11.5px] tabular-nums">
              {telemetry.cacheHitPercent !== null && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--text-tertiary)]">缓存命中</span>
                  <span className="font-mono text-emerald-600 dark:text-emerald-400">
                    {telemetry.cacheHitPercent}%
                  </span>
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--text-tertiary)]">未缓存输入</span>
                <span className="font-mono text-[var(--text-primary)]">
                  {formatCompactTokens(telemetry.totalInputTokens)} tok
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--text-tertiary)]">缓存读取</span>
                <span className="font-mono text-[var(--text-primary)]">
                  {formatCompactTokens(telemetry.totalCachedReadTokens)} tok
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--text-tertiary)]">缓存写入</span>
                <span className="font-mono text-[var(--text-primary)]">
                  {formatCompactTokens(telemetry.totalCacheCreationTokens)} tok
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--text-tertiary)]">输出</span>
                <span className="font-mono text-[var(--text-primary)]">
                  {formatCompactTokens(telemetry.totalOutputTokens)} tok
                </span>
              </div>
            </div>
          </SortableOverviewCard>
        )
      }

      case 'navigation':
        return (
          <SortableOverviewCard
            key="navigation"
            id="navigation"
            title="概览"
            headerAction={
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
                  <DropdownMenuItem onClick={handleResetLayout}>
                    <RotateCcw className="size-3.5" strokeWidth={1.6} />
                    重置面板布局
                  </DropdownMenuItem>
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
            }
            collapsed={collapsed}
            onToggleCollapse={toggleCardCollapsed}
            bodyClassName="px-2 pb-2"
          >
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
                    dismissOverviewNarrowOverlay()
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
                    dismissOverviewNarrowOverlay()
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
                    dismissOverviewNarrowOverlay()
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
          </SortableOverviewCard>
        )

      case 'active_tasks':
        return (
          <SortableOverviewCard
            key="active_tasks"
            id="active_tasks"
            title="活跃任务"
            badge={<CountPill count={activeRuns.length} />}
            hasBody={activeRuns.length > 0}
            collapsed={collapsed}
            onToggleCollapse={toggleCardCollapsed}
            bodyClassName="px-2 pb-2"
          >
            <div
              className={cn(
                'flex flex-col gap-0.5',
                showAllActiveTasks &&
                  activeRuns.length > 3 &&
                  'thin-scroll max-h-[240px] overflow-y-auto pr-0.5'
              )}
            >
              {visibleActiveRuns.map((run) => (
                <button
                  key={run.id}
                  type="button"
                  onClick={() => {
                    dismissOverviewNarrowOverlay()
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
                  className="flex h-8.5 w-full shrink-0 cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left text-[13.5px] font-normal text-[var(--text-primary)] transition-[background-color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                >
                  <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500" />
                  <span className="min-w-0 flex-1 truncate">{run.title}</span>
                </button>
              ))}
            </div>
            {activeRuns.length > 3 && (
              <button
                type="button"
                onClick={() => setShowAllActiveTasks((v) => !v)}
                className="mt-0.5 w-fit cursor-pointer rounded-md px-2 py-1 text-[12.5px] font-normal text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              >
                {showAllActiveTasks ? '收起' : '查看全部'}
              </button>
            )}
          </SortableOverviewCard>
        )

      case 'commands':
        return (
          <SortableOverviewCard
            key="commands"
            id="commands"
            title="执行命令"
            badge={<CountPill count={sessionToolActivity.commands.length} />}
            hasBody={sessionToolActivity.commands.length > 0}
            collapsed={collapsed}
            onToggleCollapse={toggleCardCollapsed}
            bodyClassName="px-2 pb-2"
          >
            <div
              className={cn(
                'flex flex-col gap-0.5',
                showAllCommands &&
                  sessionToolActivity.commands.length > 2 &&
                  'thin-scroll max-h-[240px] overflow-y-auto pr-0.5'
              )}
            >
              {visibleCommands.map((cmd) => (
                <button
                  key={cmd.id}
                  type="button"
                  onClick={() => {
                    if (activeProject) openRightDrawerTab('terminal')
                  }}
                  className="flex h-8.5 w-full shrink-0 cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left text-[13.5px] font-normal text-[var(--text-primary)] transition-[background-color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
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
            </div>
            {sessionToolActivity.commands.length > 2 && (
              <button
                type="button"
                onClick={() => setShowAllCommands((v) => !v)}
                className="mt-0.5 w-fit cursor-pointer rounded-md px-2 py-1 text-[12.5px] font-normal text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              >
                {showAllCommands ? '收起' : '查看全部'}
              </button>
            )}
          </SortableOverviewCard>
        )

      case 'work_items':
        return (
          <SortableOverviewCard
            key="work_items"
            id="work_items"
            title="产物与计划"
            badge={<CountPill count={projectWorkOverview.totalCount} />}
            hasBody={projectWorkOverview.entries.length > 0}
            collapsed={collapsed}
            onToggleCollapse={toggleCardCollapsed}
            bodyClassName="px-2 pb-2"
          >
            <div
              className={cn(
                'flex flex-col gap-0.5',
                !activeProject &&
                  showAllWorkEntries &&
                  projectWorkOverview.entries.length > 4 &&
                  'thin-scroll max-h-[240px] overflow-y-auto pr-0.5'
              )}
            >
              {visibleWorkEntries.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => {
                    if (entry.type === 'plan' && entry.planId) {
                      setSelectedPlanId(entry.planId)
                      openProjectPlugin('board')
                    } else if (entry.type === 'work_item' && entry.workItemId) {
                      dismissOverviewNarrowOverlay()
                      openWorkItemDetail(entry.workItemId)
                    } else if (entry.type === 'artifact_file' && entry.relPath) {
                      void handleOpenFileTarget(entry.relPath)
                    }
                  }}
                  className="flex h-8.5 w-full shrink-0 cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left text-[13.5px] font-normal text-[var(--text-primary)] transition-[background-color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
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
                    <StatusGlyph status={entry.status ?? 'todo'} className="size-4 shrink-0" />
                  )}
                  <span className="min-w-0 flex-1 truncate">{entry.title}</span>
                </button>
              ))}
            </div>
            {projectWorkOverview.entries.length > 4 &&
              (activeProject ? (
                <button
                  type="button"
                  onClick={() => openProjectPlugin('board')}
                  className="mt-0.5 w-fit cursor-pointer rounded-md px-2 py-1 text-[12.5px] font-normal text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                >
                  查看全部
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowAllWorkEntries((v) => !v)}
                  className="mt-0.5 w-fit cursor-pointer rounded-md px-2 py-1 text-[12.5px] font-normal text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                >
                  {showAllWorkEntries ? '收起' : '查看全部'}
                </button>
              ))}
          </SortableOverviewCard>
        )

      case 'git_changes':
        if (!activeProject?.isGitRepo) return null
        return (
          <SortableOverviewCard
            key="git_changes"
            id="git_changes"
            title="工作区改动"
            badge={<CountPill count={gitChanges.length} />}
            hasBody={gitChanges.length > 0}
            collapsed={collapsed}
            onToggleCollapse={toggleCardCollapsed}
            bodyClassName="px-2 pb-2"
          >
            <div className="flex flex-col gap-0.5">
              {visibleGitChanges.map((change) => {
                const badge = changeStatusLetter(change.status)
                return (
                  <button
                    key={change.path}
                    type="button"
                    onClick={() => openRightDrawerTab('git', change.path)}
                    className="flex h-8.5 w-full shrink-0 cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left text-[13.5px] font-normal text-[var(--text-primary)] transition-[background-color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  >
                    <span
                      className={cn(
                        'w-4 shrink-0 text-center font-mono text-[11px] font-medium',
                        badge.className
                      )}
                    >
                      {badge.label}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{getFileBaseName(change.path)}</span>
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
          </SortableOverviewCard>
        )

      case 'uploads':
        return (
          <SortableOverviewCard
            key="uploads"
            id="uploads"
            title="附件与引用"
            badge={<CountPill count={sessionAttachments.length} />}
            hasBody={sessionAttachments.length > 0}
            collapsed={collapsed}
            onToggleCollapse={toggleCardCollapsed}
            bodyClassName="px-2 pb-2"
          >
            <div
              className={cn(
                'flex flex-col gap-0.5',
                showAllUploads &&
                  sessionAttachments.length > 4 &&
                  'thin-scroll max-h-[240px] overflow-y-auto pr-0.5'
              )}
            >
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
                  className="flex h-8.5 w-full shrink-0 cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left text-[13.5px] font-normal text-[var(--text-primary)] transition-[background-color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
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
            </div>
            {sessionAttachments.length > 4 && (
              <button
                type="button"
                onClick={() => setShowAllUploads((v) => !v)}
                className="mt-0.5 w-fit cursor-pointer rounded-md px-2 py-1 text-[12.5px] font-normal text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              >
                {showAllUploads ? '收起' : '查看全部'}
              </button>
            )}
          </SortableOverviewCard>
        )
    }
  }

  return (
    <>
      <aside
        ref={panelRef}
        data-overview-mode={isStickyMode ? 'sticky-docked' : 'narrow-overlay'}
        data-overview-visible={isVisible ? 'true' : 'false'}
        aria-label="会话与工程概览"
        aria-hidden={!isVisible}
        inert={!isVisible ? true : undefined}
        className={cn(
          'select-none motion-reduce:transition-none',
          isStickyMode
            ? cn(
                'shrink-0 overflow-hidden transition-[width,opacity] duration-200 ease-[var(--motion-ease)]',
                isVisible
                  ? 'w-[304px] py-1.5 pr-3 pl-1 opacity-100'
                  : 'pointer-events-none w-0 p-0 opacity-0'
              )
            : cn(
                'absolute top-1.5 right-3 z-40 flex max-h-[calc(100%-24px)] w-[308px] origin-top-right flex-col will-change-transform transition-[opacity,transform] ease-[var(--motion-ease)]',
                isVisible
                  ? 'pointer-events-auto translate-x-0 translate-y-0 scale-100 opacity-100 duration-220'
                  : 'pointer-events-none translate-x-1.5 -translate-y-1.5 scale-[0.97] opacity-0 duration-160'
              )
        )}
      >
        <div
          className={cn(
            'thin-scroll flex flex-col gap-2.5 overflow-y-auto',
            isStickyMode
              ? 'h-full w-[292px] pb-2'
              : 'min-h-0 max-h-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)]/95 p-2 shadow-[0_12px_32px_rgba(0,0,0,0.10)] backdrop-blur-md dark:shadow-[0_16px_40px_rgba(0,0,0,0.45)]'
          )}
        >
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            modifiers={[restrictToVerticalAxis]}
            onDragEnd={handleDragEnd}
          >
            <SortableContext items={visibleCardIds} strategy={verticalListSortingStrategy}>
              {visibleCardIds.map((cardId) => renderCard(cardId))}
            </SortableContext>
          </DndContext>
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
