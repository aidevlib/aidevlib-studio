import { useMemo, useState } from 'react'
import {
  Bot,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderGit2,
  FolderKanban,
  FolderOpen,
  FolderPlus,
  LayoutGrid,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  Palette,
  PanelLeftClose,
  Pencil,
  Plus,
  Search,
  Settings,
  SquarePen,
  Trash2
} from 'lucide-react'
import type {
  ProjectRecord,
  PrototypeRecord,
  ProviderId,
  ThreadRecord
} from '@aidevlib/agent-chat-engine'
import { useWorkbenchStore } from '@/store/workbench-store'
import { useUpdateStore } from '@/store/update-store'
import { compareSemver } from '@shared/changelog-utils'
import {
  collectAllTeamInternalThreadIds,
  findParentSourceThreadId
} from '@shared/team-thread-utils'
import {
  hasPrototypeExtension,
  usePrototypeSidebarSnapshot
} from '@/extensions/studio-extension-registry'
import {
  isTeamRunActiveStatus,
  isTeamRunAttentionStatus,
  useTeamStore
} from '@/store/team-store'
import { PROVIDER_DISPLAY_NAMES } from '@/components/icons/ProviderIcons'
import { BrandLogo, WORKBENCH_BRAND_NAME } from '@/components/brand/BrandLogo'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/menu'
import { Tooltip } from '@/components/ui/tooltip'
import { showToast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'
import { SidebarThreadRow } from './SidebarThreadRow'
import {
  buildProjectSidebarEntries,
  formatRememberedModelLabel,
  isHiddenInternalSidebarThread,
  partitionSidebarThreads
} from './sidebar-utils'

interface SidebarPrototypeRowProps {
  prototype: PrototypeRecord
  isSelected: boolean
  isRunning: boolean
  isRenaming: boolean
  renameDraft: string
  onRenameDraftChange: (value: string) => void
  onStartRename: () => void
  onCommitRename: () => void
  onCancelRename: () => void
  onSelect: () => void
  onDelete: () => void
}

function SidebarPrototypeRow({
  prototype,
  isSelected,
  isRunning,
  isRenaming,
  renameDraft,
  onRenameDraftChange,
  onStartRename,
  onCommitRename,
  onCancelRename,
  onSelect,
  onDelete
}: SidebarPrototypeRowProps): React.JSX.Element {
  return (
    <div
      data-sidebar-prototype-id={prototype.id}
      className={cn(
        'group relative flex h-8 items-center gap-1 rounded-[10px] transition-[background-color,color] duration-120',
        isRenaming ? 'px-2.5' : 'pr-2.5',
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
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => onRenameDraftChange(e.target.value)}
            onBlur={onCommitRename}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === 'Enter') {
                e.preventDefault()
                onCommitRename()
              } else if (e.key === 'Escape') {
                e.preventDefault()
                onCancelRename()
              }
            }}
            aria-label="重命名原型"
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
            {isRunning ? (
              <Loader2
                aria-label="原型处理中"
                className="size-3.5 shrink-0 animate-spin text-blue-500"
                strokeWidth={2}
              />
            ) : (
              <Palette
                aria-label="原型设计"
                className="size-3.5 shrink-0 text-[var(--text-tertiary)]"
                strokeWidth={1.75}
              />
            )}
            <span className="truncate text-[13.5px] leading-5">{prototype.title}</span>
          </button>

          <div className={cn('relative flex h-7 shrink-0 items-center justify-end', isRunning && 'min-w-7')}>
            {isRunning && (
              <span className="pointer-events-none shrink-0 rounded-full bg-blue-500/10 px-1.5 py-0.5 text-[10px] font-medium text-blue-600 transition-opacity duration-120 group-focus-within:opacity-0 group-hover:opacity-0 group-has-[[data-popup-open]]:opacity-0 dark:bg-blue-500/18 dark:text-blue-300">
                处理中
              </span>
            )}
            <div
              className={cn(
                'flex items-center transition-opacity duration-120',
                isRunning
                  ? 'pointer-events-none absolute right-0 opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 group-has-[[data-popup-open]]:pointer-events-auto group-has-[[data-popup-open]]:opacity-100'
                  : 'pointer-events-none opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 group-has-[[data-popup-open]]:pointer-events-auto group-has-[[data-popup-open]]:opacity-100'
              )}
            >
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <button
                      type="button"
                      aria-label="原型操作"
                      className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--text-tertiary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] data-[popup-open]:bg-[var(--surface-active)] data-[popup-open]:text-[var(--text-primary)]"
                    >
                      <MoreHorizontal className="size-4" strokeWidth={1.75} />
                    </button>
                  }
                />
                <DropdownMenuContent side="bottom" align="end">
                  <DropdownMenuItem onClick={onStartRename}>
                    <Pencil className="size-3.5" strokeWidth={1.75} />
                    重命名原型
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem destructive onClick={onDelete}>
                    <Trash2 className="size-3.5" strokeWidth={1.75} />
                    删除原型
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

export function ProjectThreadsSidebar(): React.JSX.Element {
  const platform = useWorkbenchStore((s) => s.platform)
  const projects = useWorkbenchStore((s) => s.projects)
  const prototypesByProject = useWorkbenchStore((s) => s.prototypesByProject)
  const threads = useWorkbenchStore((s) => s.threads)
  const providers = useWorkbenchStore((s) => s.providers)
  const modelsByProvider = useWorkbenchStore((s) => s.modelsByProvider)
  const preferencesByProject = useWorkbenchStore((s) => s.preferencesByProject)
  const gitStatusByProject = useWorkbenchStore((s) => s.gitStatusByProject)
  const settings = useWorkbenchStore((s) => s.settings)
  const activeProjectId = useWorkbenchStore((s) => s.activeProjectId)
  const activeThreadId = useWorkbenchStore((s) => s.activeThreadId)
  const roleReturnThreadId = useWorkbenchStore((s) => s.roleReturnThreadId)
  const prototypeStudioOpen = useWorkbenchStore((s) => s.prototypeStudioOpen)
  const activePrototypeIdForStudio = useWorkbenchStore((s) => s.activePrototypeIdForStudio)
  const commandCenterOpen = useWorkbenchStore((s) => s.commandCenterOpen)
  const commandCenterTab = useWorkbenchStore((s) => s.commandCenterTab)
  const runningThreads = useWorkbenchStore((s) => s.runningThreads)
  const pendingApprovalThreads = useWorkbenchStore((s) => s.pendingApprovalThreads)
  const pendingQuestionThreads = useWorkbenchStore((s) => s.pendingQuestionThreads)
  const unreadThreads = useWorkbenchStore((s) => s.unreadThreads)
  const composerDraftsByKey = useWorkbenchStore((s) => s.composerDraftsByKey)
  const projectsSectionOpen = useWorkbenchStore((s) => s.projectsSectionOpen)
  const expandedProjects = useWorkbenchStore((s) => s.expandedProjects)
  const pendingEscalationCount = useWorkbenchStore((s) => s.pendingEscalationCount)

  const {
    sessionThreadIdsByProto,
    screenThreadByProto,
    activePrototypeId: studioActivePrototypeId,
    aiStreamingActive: studioAiStreamingActive
  } = usePrototypeSidebarSnapshot()
  const prototypeExtEnabled = hasPrototypeExtension()
  const teamRunsById = useTeamStore((s) => s.runsById)

  const addProjectByDialog = useWorkbenchStore((s) => s.addProjectByDialog)
  const removeProject = useWorkbenchStore((s) => s.removeProject)
  const selectThread = useWorkbenchStore((s) => s.selectThread)
  const openCreatePrototypeDialog = useWorkbenchStore((s) => s.openCreatePrototypeDialog)
  const openPrototypeStudio = useWorkbenchStore((s) => s.openPrototypeStudio)
  const openPrototypeByThreadId = useWorkbenchStore((s) => s.openPrototypeByThreadId)
  const renameProjectPrototype = useWorkbenchStore((s) => s.renameProjectPrototype)
  const deleteProjectPrototype = useWorkbenchStore((s) => s.deleteProjectPrototype)
  const createThreadInProject = useWorkbenchStore((s) => s.createThreadInProject)
  const moveThreadToProject = useWorkbenchStore((s) => s.moveThreadToProject)
  const renameThread = useWorkbenchStore((s) => s.renameThread)
  const pinThread = useWorkbenchStore((s) => s.pinThread)
  const deleteThread = useWorkbenchStore((s) => s.deleteThread)
  const setSidebarOpen = useWorkbenchStore((s) => s.setSidebarOpen)
  const setProjectsSectionOpen = useWorkbenchStore((s) => s.setProjectsSectionOpen)
  const toggleProjectExpanded = useWorkbenchStore((s) => s.toggleProjectExpanded)
  const setSettingsOpen = useWorkbenchStore((s) => s.setSettingsOpen)
  const openSettings = useWorkbenchStore((s) => s.openSettings)
  const setSearchDialogOpen = useWorkbenchStore((s) => s.setSearchDialogOpen)
  const openProjectPlugin = useWorkbenchStore((s) => s.openProjectPlugin)
  const openCommandCenter = useWorkbenchStore((s) => s.openCommandCenter)
  const ensureProviderModels = useWorkbenchStore((s) => s.ensureProviderModels)

  const [renamingKey, setRenamingKey] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')

  const isMac = platform === 'darwin'

  const projectNameById = useMemo(
    () => new Map(projects.map((project) => [project.id, project.name])),
    [projects]
  )

  const teamInternalThreadIds = useMemo(
    () => collectAllTeamInternalThreadIds(Object.values(teamRunsById)),
    [teamRunsById]
  )

  const { threadsByProject, pinnedGeneralThreads, generalTimeGroups } = useMemo(
    () => partitionSidebarThreads(threads, undefined, teamInternalThreadIds),
    [threads, teamInternalThreadIds]
  )

  const effectiveSelectedThreadId = useMemo(() => {
    if (!activeThreadId) return null
    const activeThread = threads.find((t) => t.id === activeThreadId)
    if (activeThread && !isHiddenInternalSidebarThread(activeThread, teamInternalThreadIds)) {
      return activeThreadId
    }
    return (
      findParentSourceThreadId(Object.values(teamRunsById), activeThreadId) ??
      roleReturnThreadId ??
      null
    )
  }, [activeThreadId, roleReturnThreadId, teamInternalThreadIds, teamRunsById, threads])

  const installedCliCount = useMemo(
    () => providers.filter((provider) => provider.installed).length,
    [providers]
  )
  const updateState = useUpdateStore((s) => s.state)
  const hasAppUpdate =
    updateState.status === 'downloaded' ||
    (updateState.status === 'available' &&
      Boolean(
        updateState.latestVersion &&
          compareSemver(updateState.latestVersion, updateState.currentVersion) > 0 &&
          updateState.ignoredVersion !== updateState.latestVersion
      ))

  const teamStatusByThread = useMemo(() => {
    const runningSet = new Set<string>()
    const attentionSet = new Set<string>()
    for (const run of Object.values(teamRunsById)) {
      if (!run.sourceThreadId) continue
      if (isTeamRunAttentionStatus(run.status)) {
        attentionSet.add(run.sourceThreadId)
      } else if (isTeamRunActiveStatus(run.status)) {
        runningSet.add(run.sourceThreadId)
      }
    }
    return { runningSet, attentionSet }
  }, [teamRunsById])

  const teamStatusByProject = useMemo(() => {
    const runningSet = new Set<string>()
    const attentionSet = new Set<string>()
    for (const run of Object.values(teamRunsById)) {
      if (isTeamRunAttentionStatus(run.status)) {
        attentionSet.add(run.projectId)
      } else if (isTeamRunActiveStatus(run.status)) {
        runningSet.add(run.projectId)
      }
    }
    return { runningSet, attentionSet }
  }, [teamRunsById])

  const isPrototypeRunning = (proto: PrototypeRecord): boolean => {
    if (studioAiStreamingActive && studioActivePrototypeId === proto.id) return true
    if (proto.threadId && runningThreads[proto.threadId]) return true
    const sessionIds = sessionThreadIdsByProto[proto.id]
    if (sessionIds?.some((tid) => Boolean(runningThreads[tid]))) return true
    const screenMap = screenThreadByProto[proto.id]
    if (screenMap && Object.values(screenMap).some((tid) => Boolean(runningThreads[tid]))) {
      return true
    }
    const title = proto.title.trim()
    if (title) {
      for (const thread of threads) {
        if (!runningThreads[thread.id]) continue
        if (thread.threadKind !== 'prototype' || thread.projectId !== proto.projectId) continue
        if (
          thread.title === title ||
          thread.title.startsWith(`${title} ·`) ||
          thread.title.startsWith(`原型设计 · ${title}`) ||
          thread.title.startsWith(`原型 · ${title}`)
        ) {
          return true
        }
      }
    }
    return false
  }

  const startRename = (rowKey: string, thread: ThreadRecord): void => {
    setRenamingKey(rowKey)
    setRenameDraft(thread.title)
  }

  const commitRename = (threadId: string): void => {
    const next = renameDraft.trim()
    setRenamingKey(null)
    if (next) {
      void renameThread(threadId, next)
    }
  }

  const cancelRename = (): void => {
    setRenamingKey(null)
  }

  const getRememberedProvider = (project: ProjectRecord): ProviderId =>
    preferencesByProject[project.id]?.provider ?? settings.defaultProvider

  const rememberedLabel = (project: ProjectRecord): string => {
    const pref = preferencesByProject[project.id]
    const provider = pref?.provider ?? settings.defaultProvider
    return formatRememberedModelLabel(
      PROVIDER_DISPLAY_NAMES[provider],
      pref?.modelId,
      modelsByProvider[provider]
    )
  }

  const handleCreateThread = (targetProjectId: string | null): void => {
    void createThreadInProject(targetProjectId)
  }

  const handleQuickNewChat = (): void => {
    handleCreateThread(activeProjectId ?? null)
  }

  const handleNewPrototype = async (targetProjectId?: string): Promise<void> => {
    const resolvedProjectId = targetProjectId ?? activeProjectId ?? projects[0]?.id
    if (resolvedProjectId) {
      openCreatePrototypeDialog(resolvedProjectId)
      return
    }
    showToast('请先添加一个本地工程后再新建原型设计', 'info')
    const added = await addProjectByDialog({ createThread: false })
    if (added) {
      openCreatePrototypeDialog(added.id)
    }
  }

  const handleSelectThread = (thread: ThreadRecord): void => {
    if (thread.threadKind === 'prototype' && thread.projectId) {
      void openPrototypeByThreadId(thread.projectId, thread.id)
      return
    }
    void selectThread(thread.id)
  }

  const handleMoveThreadToProject = (threadId: string, targetProjectId: string | null): void => {
    void moveThreadToProject(threadId, targetProjectId)
    const targetName = targetProjectId ? (projectNameById.get(targetProjectId) ?? '工程') : null
    showToast(targetName ? `已移至「${targetName}」` : '已移出工程并设为通用对话', 'info')
  }

  const handleDeleteThread = (threadId: string): void => {
    void deleteThread(threadId)
    showToast('已删除对话', 'info')
  }

  const renderThreadRow = (
    thread: ThreadRecord,
    rowKey: string,
    options: { compact: boolean; showPinIcon: boolean }
  ): React.JSX.Element => (
    <SidebarThreadRow
      key={rowKey}
      thread={thread}
      projects={projects}
      isSelected={
        !prototypeStudioOpen && !commandCenterOpen && effectiveSelectedThreadId === thread.id
      }
      isRunning={Boolean(runningThreads[thread.id]) || teamStatusByThread.runningSet.has(thread.id)}
      waitingApproval={
        (pendingApprovalThreads[thread.id] ?? 0) > 0 ||
        teamStatusByThread.attentionSet.has(thread.id)
      }
      waitingQuestion={(pendingQuestionThreads[thread.id] ?? 0) > 0}
      unreadStatus={unreadThreads[thread.id]?.kind ?? null}
      hasDraft={Boolean(
        (composerDraftsByKey[thread.id]?.text ?? '').trim() ||
          (composerDraftsByKey[thread.id]?.attachments.length ?? 0) > 0
      )}
      compact={options.compact}
      showProjectTag={false}
      projectName={thread.projectId ? projectNameById.get(thread.projectId) : undefined}
      showPinIcon={options.showPinIcon}
      isRenaming={renamingKey === rowKey}
      renameDraft={renameDraft}
      onRenameDraftChange={setRenameDraft}
      onStartRename={() => startRename(rowKey, thread)}
      onCommitRename={() => commitRename(thread.id)}
      onCancelRename={cancelRename}
      onSelect={() => handleSelectThread(thread)}
      onTogglePin={() => void pinThread(thread.id, !thread.pinned)}
      onMoveToProject={(targetProjectId) => handleMoveThreadToProject(thread.id, targetProjectId)}
      onDelete={() => handleDeleteThread(thread.id)}
    />
  )

  return (
    <aside className="flex h-full w-[260px] shrink-0 flex-col border-r border-[var(--border-whisper)] bg-[var(--surface-sidebar)] select-none">
      {/* Zone A: Minimal drag header aligned with traffic lights on macOS or subtle brand mark on Windows/Linux */}
      <div
        className={cn(
          'app-drag flex h-11 shrink-0 items-center pr-2.5',
          isMac
            ? 'justify-end pl-[82px]'
            : 'justify-between pl-[calc(0.75rem+var(--wb-titlebar-inset-left,0px))]'
        )}
      >
        {!isMac && (
          <div className="pointer-events-none flex min-w-0 items-center gap-2">
            <BrandLogo size="xs" />
            <span className="truncate text-[13px] font-medium tracking-[-0.01em] text-[var(--text-secondary)]">
              {WORKBENCH_BRAND_NAME}
            </span>
          </div>
        )}
        <div className="app-no-drag flex items-center">
          <Tooltip content={`收起侧栏（${isMac ? '⌘B' : 'Ctrl+B'}）`} side="bottom">
            <button
              type="button"
              aria-label="收起侧栏"
              onClick={() => setSidebarOpen(false)}
              className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition-[background-color,color] duration-140 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              <PanelLeftClose className="size-4" strokeWidth={1.75} />
            </button>
          </Tooltip>
        </div>
      </div>

      {/* Zone B: Fixed Primary Quick Actions */}
      <div className="flex shrink-0 flex-col gap-0.5 px-2 pb-2">
        <div className="group relative flex h-9 w-full items-center rounded-[10px] pr-1.5 transition-[background-color] duration-120 hover:bg-[var(--surface-hover)] has-[[data-popup-open]]:bg-[var(--surface-hover)]">
          <button
            type="button"
            onClick={handleQuickNewChat}
            className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-[10px] pl-2.5 text-[13.5px] font-normal text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          >
            <SquarePen
              className="size-4 shrink-0 text-[var(--text-secondary)] transition-colors duration-120 group-hover:text-[var(--text-primary)]"
              strokeWidth={1.75}
            />
            <span className="min-w-0 flex-1 truncate text-left">新对话</span>
          </button>

          {/* Hover-revealed shortcut + always-discoverable target picker menu */}
          <div className="flex shrink-0 items-center gap-1">
            <kbd className="pointer-events-none font-sans text-[11px] text-[var(--text-tertiary)] opacity-0 transition-opacity duration-120 group-focus-within:opacity-100 group-hover:opacity-100 group-has-[[data-popup-open]]:opacity-100">
              {isMac ? '⌘N' : 'Ctrl+N'}
            </kbd>
            <div className="opacity-55 transition-opacity duration-120 group-focus-within:opacity-100 group-hover:opacity-100 group-has-[[data-popup-open]]:opacity-100">
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <button
                      type="button"
                      aria-label="选择归属并新建对话"
                      className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-tertiary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] data-[popup-open]:bg-[var(--surface-active)] data-[popup-open]:text-[var(--text-primary)]"
                    >
                      <ChevronDown className="size-3.5" strokeWidth={1.75} />
                    </button>
                  }
                />
                <DropdownMenuContent side="bottom" align="start" className="min-w-[216px] max-w-[260px]">
                  <DropdownMenuLabel>选择新对话归属</DropdownMenuLabel>
                  <DropdownMenuItem onClick={() => handleCreateThread(null)}>
                    <MessageSquare
                      className="size-3.5 shrink-0 text-[var(--text-secondary)]"
                      strokeWidth={1.75}
                    />
                    <span className="truncate">通用对话</span>
                  </DropdownMenuItem>
                  {projects.length > 0 && (
                    <>
                      <DropdownMenuSeparator />
                      {projects.map((project) => (
                        <DropdownMenuItem
                          key={project.id}
                          onClick={() => handleCreateThread(project.id)}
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
                    </>
                  )}
                  <DropdownMenuSeparator />
                  {prototypeExtEnabled && (
                    <DropdownMenuItem onClick={() => void handleNewPrototype()}>
                      <Palette
                        className="size-3.5 shrink-0 text-[var(--text-secondary)]"
                        strokeWidth={1.75}
                      />
                      <span className="min-w-0 flex-1 truncate">新建原型设计</span>
                      <span className="shrink-0 text-[11px] text-[var(--text-tertiary)]">PC / iOS</span>
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onClick={() => void addProjectByDialog()}>
                    <FolderPlus
                      className="size-3.5 shrink-0 text-[var(--text-secondary)]"
                      strokeWidth={1.75}
                    />
                    添加本地工程…
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </div>

        {prototypeExtEnabled && (
          <button
            type="button"
            onClick={() => void handleNewPrototype()}
            className="group flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-2.5 text-[13.5px] font-normal text-[var(--text-primary)] transition-[background-color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          >
            <Palette
              className="size-4 shrink-0 text-[var(--text-secondary)] transition-colors duration-120 group-hover:text-[var(--text-primary)]"
              strokeWidth={1.75}
            />
            <span className="min-w-0 flex-1 truncate text-left">新建原型</span>
            <span className="text-[11px] text-[var(--text-tertiary)] opacity-0 transition-opacity duration-120 group-focus-visible:opacity-100 group-hover:opacity-100">
              PC / iOS
            </span>
          </button>
        )}

        <button
          type="button"
          onClick={() => openCommandCenter('overview', activeProjectId ?? null)}
          className={cn(
            'group flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-2.5 text-[13.5px] transition-[background-color] duration-120 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
            commandCenterOpen && commandCenterTab !== 'bots'
              ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
              : 'font-normal text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
          )}
        >
          <FolderKanban
            className="size-4 shrink-0 text-[var(--text-secondary)] transition-colors duration-120 group-hover:text-[var(--text-primary)]"
            strokeWidth={1.75}
          />
          <span className="min-w-0 flex-1 truncate text-left">项目管理</span>
          <kbd className="font-sans text-[11px] text-[var(--text-tertiary)] opacity-0 transition-opacity duration-120 group-focus-visible:opacity-100 group-hover:opacity-100">
            {isMac ? '⌘⇧P' : 'Ctrl+⇧P'}
          </kbd>
        </button>

        <button
          type="button"
          onClick={() => openCommandCenter('bots', null)}
          className={cn(
            'group flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-2.5 text-[13.5px] transition-[background-color] duration-120 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
            commandCenterOpen && commandCenterTab === 'bots'
              ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
              : 'font-normal text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
          )}
        >
          <Bot
            className="size-4 shrink-0 text-[var(--text-secondary)] transition-colors duration-120 group-hover:text-[var(--text-primary)]"
            strokeWidth={1.75}
          />
          <span className="min-w-0 flex-1 truncate text-left">BOT 指挥台</span>
          {pendingEscalationCount > 0 ? (
            <span className="inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-amber-500/18 px-1.5 text-[11px] font-medium tabular-nums text-amber-700 dark:text-amber-300">
              {pendingEscalationCount}
            </span>
          ) : (
            <kbd className="font-sans text-[11px] text-[var(--text-tertiary)] opacity-0 transition-opacity duration-120 group-focus-visible:opacity-100 group-hover:opacity-100">
              {isMac ? '⌘⇧B' : 'Ctrl+⇧B'}
            </kbd>
          )}
        </button>

        <button
          type="button"
          onClick={() => setSearchDialogOpen(true)}
          className="group flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-2.5 text-[13.5px] font-normal text-[var(--text-primary)] transition-[background-color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
        >
          <Search
            className="size-4 shrink-0 text-[var(--text-secondary)] transition-colors duration-120 group-hover:text-[var(--text-primary)]"
            strokeWidth={1.75}
          />
          <span className="min-w-0 flex-1 truncate text-left">搜索对话</span>
          <kbd className="font-sans text-[11px] text-[var(--text-tertiary)] opacity-0 transition-opacity duration-120 group-focus-visible:opacity-100 group-hover:opacity-100">
            {isMac ? '⌘K' : 'Ctrl+K'}
          </kbd>
        </button>
      </div>

      {/* Zone C: Scrollable Projects + Pinned + Time-Grouped History */}
      <div className="thin-scroll min-h-0 flex-1 overflow-y-auto px-2 pt-1 pb-3">
        {/* Projects Section */}
        <section>
          <div className="flex h-7 items-center justify-between gap-1 px-1">
            <button
              type="button"
              onClick={() => setProjectsSectionOpen(!projectsSectionOpen)}
              className="group flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-md px-1.5 text-left text-[12px] font-medium text-[var(--text-secondary)] transition-colors duration-120 hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              <span>项目</span>
              <ChevronRight
                className={cn(
                  'size-3 text-[var(--text-tertiary)] transition-[transform,opacity] duration-150',
                  projectsSectionOpen
                    ? 'rotate-90 opacity-0 group-focus-visible:opacity-100 group-hover:opacity-100'
                    : 'opacity-100'
                )}
                strokeWidth={1.75}
              />
            </button>

            <Tooltip content="添加本地工程" side="right">
              <button
                type="button"
                aria-label="添加本地工程"
                onClick={() => void addProjectByDialog()}
                className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                <Plus className="size-3.5" strokeWidth={1.75} />
              </button>
            </Tooltip>
          </div>

          {projectsSectionOpen && (
            <div className="mt-0.5 flex flex-col gap-0.5">
              {projects.map((project) => {
                const isExpanded = expandedProjects[project.id] === true
                const projectPrototypes = prototypeExtEnabled
                  ? (prototypesByProject[project.id] ?? [])
                  : []
                const projectThreads = threadsByProject.get(project.id) ?? []
                const sidebarEntries = buildProjectSidebarEntries(
                  projectPrototypes,
                  projectThreads,
                  teamInternalThreadIds
                )
                const branch = gitStatusByProject[project.id]?.branch
                const hasPendingApproval =
                  projectThreads.some((t) => (pendingApprovalThreads[t.id] ?? 0) > 0) ||
                  teamStatusByProject.attentionSet.has(project.id)
                const hasPendingQuestion = projectThreads.some(
                  (t) => (pendingQuestionThreads[t.id] ?? 0) > 0
                )
                const hasUnreadFailed = projectThreads.some(
                  (t) => unreadThreads[t.id]?.kind === 'failed'
                )
                const hasUnreadCompleted = projectThreads.some(
                  (t) => unreadThreads[t.id]?.kind === 'completed'
                )
                const hasRunning =
                  projectThreads.some((t) => Boolean(runningThreads[t.id])) ||
                  projectPrototypes.some((p) => isPrototypeRunning(p)) ||
                  teamStatusByProject.runningSet.has(project.id)

                return (
                  <div key={project.id} className="flex flex-col">
                    {/* Project header row — sibling of inline threads so hover group never bleeds */}
                    <div className="group relative flex h-9 items-center gap-1 rounded-[10px] pr-2.5 transition-[background-color] duration-120 hover:bg-[var(--surface-hover)] has-[[data-popup-open]]:bg-[var(--surface-hover)]">
                      <button
                        type="button"
                        onClick={() => toggleProjectExpanded(project.id)}
                        className={cn(
                          'flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-[10px] pl-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                          !branch &&
                            'group-focus-within:pr-[78px] group-hover:pr-[78px] group-has-[[data-popup-open]]:pr-[78px]'
                        )}
                      >
                        {/* In-place crossfade between folder icon and expand chevron */}
                        <span className="relative flex size-4 shrink-0 items-center justify-center">
                          {isExpanded ? (
                            <FolderOpen
                              className="size-4 text-[var(--text-secondary)] transition-opacity duration-120 group-hover:opacity-0"
                              strokeWidth={1.75}
                            />
                          ) : project.isGitRepo ? (
                            <FolderGit2
                              className="size-4 text-[var(--text-secondary)] transition-opacity duration-120 group-hover:opacity-0"
                              strokeWidth={1.75}
                            />
                          ) : (
                            <Folder
                              className="size-4 text-[var(--text-secondary)] transition-opacity duration-120 group-hover:opacity-0"
                              strokeWidth={1.75}
                            />
                          )}
                          {isExpanded ? (
                            <ChevronDown
                              className="absolute size-3.5 text-[var(--text-secondary)] opacity-0 transition-opacity duration-120 group-hover:opacity-100"
                              strokeWidth={1.75}
                            />
                          ) : (
                            <ChevronRight
                              className="absolute size-3.5 text-[var(--text-secondary)] opacity-0 transition-opacity duration-120 group-hover:opacity-100"
                              strokeWidth={1.75}
                            />
                          )}
                        </span>

                        <span
                          className={cn(
                            'truncate text-[13.5px] leading-5 text-[var(--text-primary)]',
                            project.id === activeProjectId ? 'font-medium' : 'font-normal'
                          )}
                        >
                          {project.name}
                        </span>

                        {!isExpanded &&
                          (hasPendingApproval ? (
                            <span
                              aria-label="存在待审批操作"
                              className="size-2 shrink-0 animate-pulse rounded-full bg-amber-500"
                            />
                          ) : hasPendingQuestion ? (
                            <span
                              aria-label="存在待回答提问"
                              className="size-2 shrink-0 animate-pulse rounded-full bg-violet-500"
                            />
                          ) : hasUnreadFailed ? (
                            <span
                              aria-label="存在执行失败对话"
                              className="size-2 shrink-0 rounded-full bg-red-500"
                            />
                          ) : hasRunning ? (
                            <Loader2
                              aria-label="对话处理中"
                              className="size-3 shrink-0 animate-spin text-blue-500"
                              strokeWidth={2}
                            />
                          ) : hasUnreadCompleted ? (
                            <span
                              aria-label="存在已完成对话"
                              className="size-2 shrink-0 rounded-full bg-emerald-500"
                            />
                          ) : null)}
                      </button>

                      {/* Right branch label / hover action cluster — never display:none */}
                      <div
                        className={cn(
                          'relative flex h-7 shrink-0 items-center justify-end',
                          branch && 'min-w-[74px]'
                        )}
                      >
                        {branch && (
                          <span className="pointer-events-none max-w-[72px] truncate pl-1.5 text-[11px] text-[var(--text-tertiary)] transition-opacity duration-120 group-focus-within:opacity-0 group-hover:opacity-0 group-has-[[data-popup-open]]:opacity-0">
                            {branch}
                          </span>
                        )}

                        <div className="pointer-events-none absolute right-0 flex items-center gap-0.5 opacity-0 transition-opacity duration-120 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 group-has-[[data-popup-open]]:pointer-events-auto group-has-[[data-popup-open]]:opacity-100">
                          <Tooltip content="打开项目看板" side="right">
                            <button
                              type="button"
                              aria-label={`打开 ${project.name} 项目看板`}
                              onClick={() => openProjectPlugin('board', project.id)}
                              className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                            >
                              <LayoutGrid className="size-3.5" strokeWidth={1.75} />
                            </button>
                          </Tooltip>

                          {prototypeExtEnabled ? (
                            <DropdownMenu
                              onOpenChange={(open) => {
                                if (open) void ensureProviderModels(getRememberedProvider(project))
                              }}
                            >
                              <Tooltip content="新建对话或原型设计" side="right">
                                <DropdownMenuTrigger
                                  render={
                                    <button
                                      type="button"
                                      aria-label={`在 ${project.name} 中新建`}
                                      className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] data-[popup-open]:bg-[var(--surface-active)] data-[popup-open]:text-[var(--text-primary)]"
                                    >
                                      <Plus className="size-3.5" strokeWidth={1.75} />
                                    </button>
                                  }
                                />
                              </Tooltip>
                              <DropdownMenuContent
                                side="bottom"
                                align="start"
                                sideOffset={6}
                                className="flex w-[248px] flex-col gap-0.5"
                              >
                                <DropdownMenuItem
                                  onClick={() => handleCreateThread(project.id)}
                                  className="items-start gap-2.5 py-2"
                                >
                                  <SquarePen
                                    className="mt-0.5 size-4 shrink-0 text-[var(--text-secondary)]"
                                    strokeWidth={1.75}
                                  />
                                  <div className="min-w-0 flex-1 space-y-0.5">
                                    <div className="truncate text-[13px] font-medium leading-[18px] text-[var(--text-primary)]">
                                      新建对话
                                    </div>
                                    <div className="truncate text-[11px] leading-4 text-[var(--text-tertiary)]">
                                      {rememberedLabel(project)}
                                    </div>
                                  </div>
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  onClick={() => void handleNewPrototype(project.id)}
                                  className="items-start gap-2.5 py-2"
                                >
                                  <Palette
                                    className="mt-0.5 size-4 shrink-0 text-[var(--text-secondary)]"
                                    strokeWidth={1.75}
                                  />
                                  <div className="min-w-0 flex-1 space-y-0.5">
                                    <div className="truncate text-[13px] font-medium leading-[18px] text-[var(--text-primary)]">
                                      新建原型设计
                                    </div>
                                    <div className="truncate text-[11px] leading-4 text-[var(--text-tertiary)]">
                                      PC / iOS 交互原型
                                    </div>
                                  </div>
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          ) : (
                            <Tooltip content={`新建对话（${rememberedLabel(project)}）`} side="right">
                              <button
                                type="button"
                                aria-label={`在 ${project.name} 中新建对话`}
                                onClick={() => handleCreateThread(project.id)}
                                className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                              >
                                <Plus className="size-3.5" strokeWidth={1.75} />
                              </button>
                            </Tooltip>
                          )}

                          <DropdownMenu>
                            <DropdownMenuTrigger
                              render={
                                <button
                                  type="button"
                                  aria-label="工程操作"
                                  className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] data-[popup-open]:bg-[var(--surface-active)] data-[popup-open]:text-[var(--text-primary)]"
                                >
                                  <MoreHorizontal className="size-4" strokeWidth={1.75} />
                                </button>
                              }
                            />
                            <DropdownMenuContent side="bottom" align="end">
                              <DropdownMenuItem
                                onClick={() => openCommandCenter('overview', project.id)}
                              >
                                <FolderKanban className="size-3.5" strokeWidth={1.75} />
                                项目管理
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                onClick={() => openProjectPlugin('board', project.id)}
                              >
                                <LayoutGrid className="size-3.5" strokeWidth={1.75} />
                                打开项目看板
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                onClick={() => handleCreateThread(project.id)}
                              >
                                <SquarePen className="size-3.5" strokeWidth={1.75} />
                                新建对话
                              </DropdownMenuItem>
                              {prototypeExtEnabled && (
                                <DropdownMenuItem
                                  onClick={() => void handleNewPrototype(project.id)}
                                >
                                  <Palette className="size-3.5" strokeWidth={1.75} />
                                  新建原型设计…
                                </DropdownMenuItem>
                              )}
                              <DropdownMenuItem
                                onClick={() =>
                                  void window.workbenchApi.openInFinder(project.rootPath)
                                }
                              >
                                <FolderOpen className="size-3.5" strokeWidth={1.75} />
                                在访达中打开
                              </DropdownMenuItem>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                destructive
                                onClick={() => {
                                  void removeProject(project.id)
                                  showToast(`已移除工程「${project.name}」`, 'info')
                                }}
                              >
                                <Trash2 className="size-3.5" strokeWidth={1.75} />
                                从工作台移除
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </div>
                    </div>

                    {/* Expanded project-scoped entries: 1:1 Prototypes + regular Chats */}
                    {isExpanded && (
                      <div className="mt-0.5 mb-1 flex flex-col gap-0.5 pl-4">
                        {sidebarEntries.length === 0 ? (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleCreateThread(project.id)}
                              className="flex h-8 flex-1 cursor-pointer items-center gap-1.5 rounded-[10px] px-2.5 text-xs text-[var(--text-tertiary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                            >
                              <Plus className="size-3.5" strokeWidth={1.75} />
                              <span>新建对话</span>
                            </button>
                            {prototypeExtEnabled && (
                              <button
                                type="button"
                                onClick={() => handleNewPrototype(project.id)}
                                className="flex h-8 cursor-pointer items-center gap-1 rounded-[10px] px-2 text-xs text-[var(--text-tertiary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                              >
                                <Palette className="size-3" strokeWidth={1.75} />
                                <span>原型</span>
                              </button>
                            )}
                          </div>
                        ) : (
                          sidebarEntries.map((entry) => {
                            if (entry.kind === 'prototype') {
                              const proto = entry.prototype
                              const rowKey = `proto:${project.id}:${proto.id}`
                              const isSelected =
                                prototypeStudioOpen &&
                                (activePrototypeIdForStudio === proto.id ||
                                  studioActivePrototypeId === proto.id)
                              return (
                                <SidebarPrototypeRow
                                  key={rowKey}
                                  prototype={proto}
                                  isSelected={isSelected}
                                  isRunning={isPrototypeRunning(proto)}
                                  isRenaming={renamingKey === rowKey}
                                  renameDraft={renameDraft}
                                  onRenameDraftChange={setRenameDraft}
                                  onStartRename={() => {
                                    setRenamingKey(rowKey)
                                    setRenameDraft(proto.title)
                                  }}
                                  onCommitRename={() => {
                                    const next = renameDraft.trim()
                                    setRenamingKey(null)
                                    if (next && next !== proto.title) {
                                      void renameProjectPrototype(project.id, proto.id, next)
                                    }
                                  }}
                                  onCancelRename={cancelRename}
                                  onSelect={() => openPrototypeStudio(project.id, proto.id)}
                                  onDelete={() => {
                                    void deleteProjectPrototype(project.id, proto.id)
                                    showToast(`已删除原型「${proto.title}」`, 'info')
                                  }}
                                />
                              )
                            }
                            return renderThreadRow(
                              entry.thread,
                              `project:${project.id}:${entry.thread.id}`,
                              {
                                compact: true,
                                showPinIcon: true
                              }
                            )
                          })
                        )}
                      </div>
                    )}
                  </div>
                )
              })}

              {projects.length === 0 && (
                <p className="px-2.5 py-1.5 text-[12px] leading-relaxed text-[var(--text-tertiary)]">
                  点击右上角 + 添加本地工程
                </p>
              )}
            </div>
          )}
        </section>

        {/* Pinned General Threads Section (General Chats only — project threads live strictly inside their project) */}
        {pinnedGeneralThreads.length > 0 && (
          <section className="mt-4">
            <div className="flex h-7 items-center px-2.5 text-[12px] font-medium text-[var(--text-secondary)]">
              置顶
            </div>
            <div className="mt-0.5 flex flex-col gap-0.5">
              {pinnedGeneralThreads.map((thread) =>
                renderThreadRow(thread, `pinned:${thread.id}`, {
                  compact: false,
                  showPinIcon: false
                })
              )}
            </div>
          </section>
        )}

        {/* Time-Grouped General Conversation History (strictly projectId === null) */}
        {generalTimeGroups.length > 0 && (
          <div className="mt-4 flex flex-col gap-4">
            {generalTimeGroups.map((group) => (
              <section key={group.key}>
                <div className="flex h-7 items-center px-2.5 text-[12px] font-medium text-[var(--text-secondary)]">
                  {group.label}
                </div>
                <div className="mt-0.5 flex flex-col gap-0.5">
                  {group.threads.map((thread) =>
                    renderThreadRow(thread, `history:${thread.id}`, {
                      compact: false,
                      showPinIcon: false
                    })
                  )}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>

      {/* Zone D: Single-row ChatGPT-style footer with unified BrandLogo slot */}
      <div className="shrink-0 border-t border-[var(--border-whisper)] p-2">
        <button
          type="button"
          onClick={() => {
            if (hasAppUpdate) {
              openSettings('about')
            } else if (installedCliCount === 0) {
              openSettings('providers')
            } else {
              setSettingsOpen(true)
            }
          }}
          className="group flex h-11 w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-2 text-left transition-[background-color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
        >
          <span className="relative inline-flex shrink-0">
            <BrandLogo size="sm" />
            <span
              aria-hidden="true"
              className={cn(
                'absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-[var(--surface-sidebar)]',
                installedCliCount > 0 ? 'bg-emerald-500' : 'bg-amber-500'
              )}
            />
          </span>

          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] leading-4 font-medium text-[var(--text-primary)]">
              {WORKBENCH_BRAND_NAME}
            </span>
            <span className="mt-0.5 block truncate text-[11px] leading-3.5 text-[var(--text-tertiary)]">
              {updateState.status === 'downloaded'
                ? `v${updateState.latestVersion} 已就绪 · 点击重启更新`
                : hasAppUpdate
                  ? `发现新版本 v${updateState.latestVersion}`
                  : installedCliCount > 0
                    ? `${installedCliCount} 个本机 CLI 已就绪`
                    : '点击安装本机 Agent CLI'}
            </span>
          </span>

          {hasAppUpdate ? (
            <span className="shrink-0 rounded-md bg-violet-500/14 px-1.5 py-0.5 text-[10.5px] font-medium text-violet-700 dark:bg-violet-500/22 dark:text-violet-300">
              {updateState.status === 'downloaded' ? '更新' : '新版本'}
            </span>
          ) : (
            <Settings
              className="size-4 shrink-0 text-[var(--text-tertiary)] transition-colors duration-120 group-hover:text-[var(--text-primary)]"
              strokeWidth={1.75}
            />
          )}
        </button>
      </div>
    </aside>
  )
}
