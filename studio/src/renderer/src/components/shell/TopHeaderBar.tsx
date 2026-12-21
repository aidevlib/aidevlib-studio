import { useCallback, useMemo, useState } from 'react'
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Columns2,
  FolderOpen,
  MoreVertical,
  Palette,
  PanelLeftOpen,
  PanelRight,
  RefreshCw,
  Settings,
  SquarePen
} from 'lucide-react'
import type { AppSettings } from '@aidevlib/agent-chat-engine'
import { useWorkbenchStore } from '@/store/workbench-store'
import { useTeamStore } from '@/store/team-store'
import {
  findActiveTeamRoleContext,
  formatTokenCount
} from '@/modules/team/team-constants'
import {
  formatCompactModelName,
  formatEffortShortLabel,
  resolveRoleActivity
} from '@/modules/team/role-activity'
import { RoleAvatar } from '@/modules/team/TeamRoleCardItem'
import { PROVIDER_DISPLAY_NAMES, ProviderIcon } from '@/components/icons/ProviderIcons'
import { hasPrototypeExtension } from '@/extensions/studio-extension-registry'
import { ProjectScopePicker } from '@/components/chat/ProjectScopePicker'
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
import { Tooltip } from '@/components/ui/tooltip'
import { showToast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'

function OverviewBoxIcon({ className }: { className?: string }): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <rect x="2.75" y="3.25" width="14.5" height="13.5" rx="2.75" />
      <line x1="6.25" y1="7.25" x2="13.75" y2="7.25" />
      <line x1="6.25" y1="10.25" x2="13.75" y2="10.25" />
      <line x1="6.25" y1="13.25" x2="10.75" y2="13.25" />
    </svg>
  )
}

export function TopHeaderBar(): React.JSX.Element {
  const platform = useWorkbenchStore((s) => s.platform)
  const sidebarOpen = useWorkbenchStore((s) => s.sidebarOpen)
  const rightDrawerOpen = useWorkbenchStore((s) => s.rightDrawerOpen)
  const overviewPanelOpen = useWorkbenchStore((s) => s.overviewPanelOpen)
  const overviewAutoEligible = useWorkbenchStore((s) => s.overviewAutoEligible)
  const overviewNarrowOpen = useWorkbenchStore((s) => s.overviewNarrowOpen)
  const previewTarget = useWorkbenchStore((s) => s.previewTarget)
  const activeProjectId = useWorkbenchStore((s) => s.activeProjectId)
  const activeThreadId = useWorkbenchStore((s) => s.activeThreadId)
  const projects = useWorkbenchStore((s) => s.projects)
  const threads = useWorkbenchStore((s) => s.threads)
  const settings = useWorkbenchStore((s) => s.settings)
  const gitStatusByProject = useWorkbenchStore((s) => s.gitStatusByProject)
  const roleReturnThreadId = useWorkbenchStore((s) => s.roleReturnThreadId)
  const threadLiveActivity = useWorkbenchStore((s) => s.threadLiveActivity)
  const teamRunsById = useTeamStore((s) => s.runsById)

  const setSidebarOpen = useWorkbenchStore((s) => s.setSidebarOpen)
  const setRightDrawerOpen = useWorkbenchStore((s) => s.setRightDrawerOpen)
  const toggleOverviewPanel = useWorkbenchStore((s) => s.toggleOverviewPanel)
  const setSettingsOpen = useWorkbenchStore((s) => s.setSettingsOpen)
  const updateSettings = useWorkbenchStore((s) => s.updateSettings)
  const createThreadInProject = useWorkbenchStore((s) => s.createThreadInProject)
  const returnFromRoleThread = useWorkbenchStore((s) => s.returnFromRoleThread)
  const openCreatePrototypeDialog = useWorkbenchStore((s) => s.openCreatePrototypeDialog)
  const moveThreadToProject = useWorkbenchStore((s) => s.moveThreadToProject)
  const addProjectByDialog = useWorkbenchStore((s) => s.addProjectByDialog)
  const renameThread = useWorkbenchStore((s) => s.renameThread)
  const refreshGitStatus = useWorkbenchStore((s) => s.refreshGitStatus)
  const prototypeExtEnabled = hasPrototypeExtension()

  const [editingTitle, setEditingTitle] = useState(false)
  const [draftTitle, setDraftTitle] = useState('')

  const activeProject = activeProjectId
    ? (projects.find((p) => p.id === activeProjectId) ?? null)
    : null
  const activeThread = activeThreadId
    ? (threads.find((t) => t.id === activeThreadId) ?? null)
    : null
  const threadsById = useMemo(() => new Map(threads.map((t) => [t.id, t])), [threads])
  const activeRoleCtx = useMemo(
    () => findActiveTeamRoleContext(teamRunsById, activeThreadId, threadsById),
    [activeThreadId, teamRunsById, threadsById]
  )
  const backTargetId = activeRoleCtx
    ? (roleReturnThreadId ??
      (activeRoleCtx.run.sourceThreadId && activeRoleCtx.run.sourceThreadId !== activeThreadId
        ? activeRoleCtx.run.sourceThreadId
        : null))
    : null
  const backTargetThread = backTargetId
    ? (threads.find((t) => t.id === backTargetId) ?? null)
    : null
  const gitStatus = activeProjectId ? gitStatusByProject[activeProjectId] : undefined
  const changeCount = gitStatus?.changes.length ?? 0
  const isMac = platform === 'darwin'
  const canToggleRightPane = activeProject !== null || previewTarget !== null
  const isRightDrawerVisible = rightDrawerOpen && canToggleRightPane
  const headerPaddingLeft = !sidebarOpen
    ? isMac
      ? 'pl-[84px]'
      : 'pl-[calc(1rem+var(--wb-titlebar-inset-left,0px))]'
    : 'pl-4'
  const headerPaddingRight = !isRightDrawerVisible
    ? 'pr-[calc(1rem+var(--wb-titlebar-inset-right,0px))]'
    : 'pr-4'

  const handleSelectProjectScope = useCallback(
    (nextProjectId: string | null) => {
      if (!activeThread) return
      if (nextProjectId === activeThread.projectId) return
      void moveThreadToProject(activeThread.id, nextProjectId)
      const targetName = nextProjectId
        ? (projects.find((p) => p.id === nextProjectId)?.name ?? '工程')
        : null
      showToast(targetName ? `对话已归属到「${targetName}」` : '已切换为通用对话', 'info')
    },
    [activeThread, moveThreadToProject, projects]
  )

  const handleAddProjectForScope = useCallback(async () => {
    const added = await addProjectByDialog({ createThread: !activeThread })
    if (added && activeThread) {
      await moveThreadToProject(activeThread.id, added.id)
      showToast(`已添加工程「${added.name}」并关联当前对话`, 'success')
    }
  }, [activeThread, addProjectByDialog, moveThreadToProject])

  const startTitleEdit = (): void => {
    if (!activeThread) return
    setDraftTitle(activeThread.title)
    setEditingTitle(true)
  }

  const commitTitleEdit = (): void => {
    setEditingTitle(false)
    if (activeThread && draftTitle.trim() && draftTitle.trim() !== activeThread.title) {
      void renameThread(activeThread.id, draftTitle.trim())
    }
  }

  const handleToggleRightPane = (): void => {
    setRightDrawerOpen(!rightDrawerOpen)
  }

  const handleNewPrototype = async (): Promise<void> => {
    const resolvedId = activeProjectId ?? projects[0]?.id
    if (resolvedId) {
      openCreatePrototypeDialog(resolvedId)
      return
    }
    showToast('请先添加一个本地工程后再新建原型设计', 'info')
    const added = await addProjectByDialog({ createThread: false })
    if (added) {
      openCreatePrototypeDialog(added.id)
    }
  }

  const rightPaneTooltip = activeProject
    ? changeCount > 0
      ? `右侧工作区（文件、改动与插件 · ${changeCount} 项改动 · ${isMac ? '⌘E' : 'Ctrl+E'}）`
      : `右侧工作区（文件、改动、终端与插件 · ${isMac ? '⌘E' : 'Ctrl+E'}）`
    : rightDrawerOpen
      ? '收起右侧预览面板'
      : '展开右侧预览面板'

  const isOverviewVisible = overviewAutoEligible ? overviewPanelOpen : overviewNarrowOpen
  const overviewTooltip = overviewAutoEligible
    ? isOverviewVisible
      ? `取消常驻展示概览（${isMac ? '⌘I' : 'Ctrl+I'}）`
      : `常驻展示概览（${isMac ? '⌘I' : 'Ctrl+I'}）`
    : isOverviewVisible
      ? `收起概览（${isMac ? '⌘I' : 'Ctrl+I'}）`
      : `展开概览（当前区域较窄已自动隐藏 · ${isMac ? '⌘I' : 'Ctrl+I'}）`

  return (
    <header
      className={cn(
        'app-drag flex h-11 shrink-0 items-center justify-between gap-3 select-none',
        headerPaddingLeft,
        headerPaddingRight
      )}
    >
      {/* Left: empty header space stays 100% draggable; ONLY tight controls opt into app-no-drag */}
      <div className="flex min-w-0 items-center gap-1.5">
        {!sidebarOpen && (
          <div className="app-no-drag mr-1 flex shrink-0 items-center gap-0.5">
            <Tooltip content={`展开侧栏（${isMac ? '⌘B' : 'Ctrl+B'}）`} side="bottom">
              <button
                type="button"
                aria-label="展开侧栏"
                onClick={() => setSidebarOpen(true)}
                className="inline-flex size-8 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition-[background-color,color] duration-140 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              >
                <PanelLeftOpen className="size-4" />
              </button>
            </Tooltip>
            <Tooltip content={`新建对话（${isMac ? '⌘N' : 'Ctrl+N'}）`} side="bottom">
              <button
                type="button"
                aria-label="新建对话"
                onClick={() => void createThreadInProject(activeProjectId)}
                className="inline-flex size-8 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition-[background-color,color] duration-140 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              >
                <SquarePen className="size-4" />
              </button>
            </Tooltip>
            {prototypeExtEnabled && (
              <Tooltip content="新建原型设计（PC / iOS）" side="bottom">
                <button
                  type="button"
                  aria-label="新建原型设计"
                  onClick={() => void handleNewPrototype()}
                  className="inline-flex size-8 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition-[background-color,color] duration-140 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                >
                  <Palette className="size-4" />
                </button>
              </Tooltip>
            )}
          </div>
        )}

        {activeThread &&
          (activeRoleCtx ? (
            (() => {
              const role = activeRoleCtx.role
              const provider = role.provider
              const modelId = role.modelId ?? activeThread.modelId ?? null
              const effort = role.effort ?? activeThread.effort ?? null
              const modelShort = formatCompactModelName(modelId)
              const effortShort = formatEffortShortLabel(effort)
              const providerName = PROVIDER_DISPLAY_NAMES[provider]
              const liveActivity =
                (activeThreadId ? threadLiveActivity[activeThreadId] : undefined) ??
                (role.primaryThreadId ? threadLiveActivity[role.primaryThreadId] : undefined) ??
                null
              const activity = resolveRoleActivity({
                status: role.status,
                hasAwaitingStep: role.hasAwaitingStep,
                isPlanning: activeRoleCtx.run.status === 'planning' && role.roleKey === 'lead',
                liveActivity
              })
              const backTooltip = backTargetThread
                ? `返回「${backTargetThread.title}」`
                : '返回上一对话'
              return (
                <div
                  data-role-header={role.roleKey}
                  className="app-no-drag flex min-w-0 items-center gap-2"
                >
                  {backTargetId && (
                    <Tooltip content={backTooltip} side="bottom">
                      <button
                        type="button"
                        aria-label="返回上一界面"
                        onClick={() =>
                          void returnFromRoleThread(activeRoleCtx.run.sourceThreadId)
                        }
                        className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition-[background-color,color] duration-140 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                      >
                        <ArrowLeft className="size-4" />
                      </button>
                    </Tooltip>
                  )}

                  <RoleAvatar
                    size="xs"
                    teamSlot={role.teamSlot}
                    pose={activity.pose}
                    dotClass={activity.dotClass}
                  />

                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="shrink-0 text-[13.5px] font-semibold text-[var(--text-primary)]">
                      {role.roleName}
                    </span>

                    {activeRoleCtx.isExtraSubThread &&
                      activeRoleCtx.subThreadIndex !== null && (
                        <span className="shrink-0 rounded bg-[var(--surface-pill)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-tertiary)]">
                          子对话 #{activeRoleCtx.subThreadIndex}
                        </span>
                      )}

                    <span className={cn('shrink-0 text-[11.5px] font-medium', activity.textClass)}>
                      {activity.label}
                    </span>

                    <span className="hidden text-[var(--text-tertiary)]/60 sm:inline">·</span>

                    <span
                      title={`${providerName} · ${modelId ?? '默认模型'}${effortShort ? ` · ${effortShort}` : ''}`}
                      className="hidden min-w-0 items-center gap-1 text-[11.5px] text-[var(--text-secondary)] sm:inline-flex"
                    >
                      <ProviderIcon provider={provider} className="size-3.5 shrink-0" />
                      <span className="max-w-[160px] truncate font-mono">{modelShort}</span>
                      {effortShort && (
                        <span className="shrink-0 rounded bg-[var(--surface-pill)] px-1.5 py-px font-mono text-[10px] text-[var(--text-tertiary)]">
                          {effortShort}
                        </span>
                      )}
                    </span>

                    {role.usage.totalTokens > 0 && (
                      <span className="hidden shrink-0 font-mono text-[11px] tabular-nums text-[var(--text-tertiary)] md:inline">
                        · {formatTokenCount(role.usage.totalTokens)} tok
                      </span>
                    )}
                  </div>
                </div>
              )
            })()
          ) : editingTitle ? (
            <input
              type="text"
              autoFocus
              value={draftTitle}
              onChange={(e) => setDraftTitle(e.target.value)}
              onBlur={commitTitleEdit}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter') commitTitleEdit()
                if (e.key === 'Escape') setEditingTitle(false)
              }}
              className="app-no-drag h-7 w-64 rounded-lg bg-[var(--surface-pill)] px-2 text-sm font-medium text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
            />
          ) : (
            <div className="app-no-drag flex min-w-0 items-center gap-1">
              <button
                type="button"
                onClick={startTitleEdit}
                className="max-w-[300px] cursor-pointer truncate rounded-lg px-2 py-1 text-sm font-medium text-[var(--text-primary)] transition-[background-color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                {activeThread.title}
              </button>
              <ProjectScopePicker
                activeProjectId={activeThread.projectId}
                onSelectProject={handleSelectProjectScope}
                onAddProject={handleAddProjectForScope}
                variant="ghost"
                side="bottom"
                align="start"
              />
            </div>
          ))}
      </div>

      {/* Right: tight icon cluster; ▤ toggles sticky Overview when wide, or manual peek when narrow */}
      <div className="app-no-drag flex shrink-0 items-center gap-1">
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <button
                type="button"
                aria-label="更多操作"
                className="inline-flex size-8 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition-[background-color,color] duration-140 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] data-[popup-open]:bg-[var(--surface-active)] data-[popup-open]:text-[var(--text-primary)]"
              >
                <MoreVertical className="size-4" />
              </button>
            }
          />
          <DropdownMenuContent side="bottom" align="end">
            {activeProject && (
              <>
                <DropdownMenuItem
                  onClick={() => void window.workbenchApi.openInFinder(activeProject.rootPath)}
                >
                  <FolderOpen className="size-3.5" />
                  {isMac
                    ? '在访达中打开工程'
                    : platform === 'win32'
                      ? '在资源管理器中打开工程'
                      : '在文件管理器中打开工程'}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => {
                    void refreshGitStatus(activeProject.id)
                    showToast('已刷新工程状态', 'info')
                  }}
                >
                  <RefreshCw className="size-3.5" />
                  刷新分支与变更
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            )}
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <Columns2 className="size-3.5" />
                <span className="flex-1">聊天宽度</span>
                <ChevronRight className="size-3.5 text-[var(--text-tertiary)]" />
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                {(
                  [
                    { value: 'standard', label: '标准' },
                    { value: 'wide', label: '宽屏' },
                    { value: 'full', label: '铺满' }
                  ] as ReadonlyArray<{ value: AppSettings['chatWidth']; label: string }>
                ).map((opt) => (
                  <DropdownMenuItem
                    key={opt.value}
                    onClick={() => void updateSettings({ chatWidth: opt.value })}
                  >
                    <span className="flex-1">{opt.label}</span>
                    {settings.chatWidth === opt.value && (
                      <Check className="size-3.5 shrink-0 text-[var(--text-primary)]" />
                    )}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuItem onClick={() => setSettingsOpen(true)}>
              <Settings className="size-3.5" />
              偏好设置（{isMac ? '⌘,' : 'Ctrl+,'}）
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <Tooltip content={overviewTooltip} side="bottom">
          <button
            type="button"
            data-overview-trigger="true"
            aria-label={isOverviewVisible ? '取消展示概览面板' : '展示概览面板'}
            aria-pressed={isOverviewVisible}
            onClick={() => toggleOverviewPanel()}
            className={cn(
              'relative inline-flex size-8 cursor-pointer items-center justify-center rounded-full transition-[background-color,color] duration-140',
              isOverviewVisible
                ? 'bg-[var(--surface-active)] text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
            )}
          >
            <OverviewBoxIcon className="size-[18px]" />
            {changeCount > 0 && !isOverviewVisible && !rightDrawerOpen && (
              <span
                aria-hidden="true"
                className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-amber-500"
              />
            )}
          </button>
        </Tooltip>

        {canToggleRightPane && (
          <Tooltip content={rightPaneTooltip} side="bottom">
            <button
              type="button"
              aria-label="展开或收起右侧工作区"
              aria-pressed={rightDrawerOpen}
              onClick={handleToggleRightPane}
              className={cn(
                'relative inline-flex size-8 cursor-pointer items-center justify-center rounded-full transition-[background-color,color] duration-140',
                rightDrawerOpen
                  ? 'bg-[var(--surface-active)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
              )}
            >
              <PanelRight className="size-[17px]" />
            </button>
          </Tooltip>
        )}
      </div>
    </header>
  )
}
