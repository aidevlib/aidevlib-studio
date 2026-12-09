import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  Bot,
  Check,
  ChevronDown,
  FileText,
  Folder,
  FolderGit2,
  FolderKanban,
  FolderPlus,
  Layers,
  LayoutGrid,
  Play,
  Plus,
  Users
} from 'lucide-react'
import type { ProjectMilestoneRecord } from '@aidevlib/agent-chat-engine'
import { type CommandCenterTab, useWorkbenchStore } from '@/store/workbench-store'
import { usePmStore } from '@/store/pm-store'
import { BotCommandCenterTab } from '@/modules/bots/BotCommandCenterTab'
import { Tabs, TabsList, TabsTab } from '@/components/ui/tabs'
import { Button } from '@/components/ui/button'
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
import { useWorkbenchHost } from '@/modules/module-registry'
import { useWorkStore } from '@/store/work-store'
import BoardModule from '@/modules/board/BoardModule'
import { ProjectOverviewTab } from './ProjectOverviewTab'
import { MilestoneDetailView } from './MilestoneDetailView'
import { SpecPackagesTab } from './SpecPackagesTab'
import { ProjectRolesTab } from './ProjectRolesTab'

export interface CommandCenterSubView {
  backLabel: string
  title: string
  onBack: () => void
}

type ActiveMilestoneView =
  | { sessionId: number; mode: 'create' }
  | { sessionId: number; mode: 'edit'; milestoneId: string }
  | null

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return target.isContentEditable
}

export default function ProjectCommandCenter(): React.JSX.Element {
  const platform = useWorkbenchStore((s) => s.platform)
  const projects = useWorkbenchStore((s) => s.projects)
  const activeProjectId = useWorkbenchStore((s) => s.activeProjectId)
  const commandCenterTab = useWorkbenchStore((s) => s.commandCenterTab)
  const commandCenterProjectId = useWorkbenchStore((s) => s.commandCenterProjectId)
  const pendingEscalationCount = useWorkbenchStore((s) => s.pendingEscalationCount)

  const closeCommandCenter = useWorkbenchStore((s) => s.closeCommandCenter)
  const setCommandCenterTab = useWorkbenchStore((s) => s.setCommandCenterTab)
  const setCommandCenterProjectId = useWorkbenchStore((s) => s.setCommandCenterProjectId)
  const openProjectPlugin = useWorkbenchStore((s) => s.openProjectPlugin)
  const selectThread = useWorkbenchStore((s) => s.selectThread)
  const setActiveProjectScope = useWorkbenchStore((s) => s.setActiveProjectScope)
  const seedComposerDraft = useWorkbenchStore((s) => s.seedComposerDraft)
  const addProjectByDialog = useWorkbenchStore((s) => s.addProjectByDialog)

  const roles = usePmStore((s) => s.roles)
  const milestones = usePmStore((s) => s.milestones)
  const specPackages = usePmStore((s) => s.specPackages)
  const loadProjectPmData = usePmStore((s) => s.loadProjectPmData)
  const subscribePmEvents = usePmStore((s) => s.subscribePmEvents)
  const setSelectedSpecId = usePmStore((s) => s.setSelectedSpecId)

  // Unified single-back-arrow sub-view state: MilestoneDetailView is derived synchronously (0-frame flash),
  // while BotWorkspaceEditor reports its sub-view via onActiveSubViewChange.
  const [botSubView, setBotSubView] = useState<CommandCenterSubView | null>(null)

  const [milestoneView, setMilestoneView] = useState<ActiveMilestoneView>(null)
  const milestoneSessionRef = useRef(0)

  const [createSpecNonce, setCreateSpecNonce] = useState(0)
  const [createSpecPresetMilestoneId, setCreateSpecPresetMilestoneId] = useState<string | null>(
    null
  )
  const [createRoleNonce, setCreateRoleNonce] = useState(0)
  const [createBotNonce, setCreateBotNonce] = useState(0)

  const isMac = platform === 'darwin'
  const host = useWorkbenchHost()
  const openCreateWorkItemDialog = useWorkStore((s) => s.openCreateDialog)
  const isBotsTab = commandCenterTab === 'bots'

  // Project Management (overview / specs / roles) strictly operates on one explicit project.
  // Only BOT Command Center optionally supports a cross-project view.
  const effectiveProjectId = useMemo(() => {
    const validSelected =
      commandCenterProjectId && projects.some((p) => p.id === commandCenterProjectId)
        ? commandCenterProjectId
        : null
    if (isBotsTab) return validSelected
    const validActive =
      activeProjectId && projects.some((p) => p.id === activeProjectId) ? activeProjectId : null
    return validSelected ?? validActive ?? projects[0]?.id ?? null
  }, [activeProjectId, commandCenterProjectId, isBotsTab, projects])

  // Keep store in sync if effectiveProjectId auto-locked onto a concrete project
  useEffect(() => {
    if (!isBotsTab && effectiveProjectId && effectiveProjectId !== commandCenterProjectId) {
      setCommandCenterProjectId(effectiveProjectId)
    }
  }, [commandCenterProjectId, effectiveProjectId, isBotsTab, setCommandCenterProjectId])

  const scopedProject = effectiveProjectId
    ? (projects.find((p) => p.id === effectiveProjectId) ?? null)
    : null
  const kanbanTargetProjectId = effectiveProjectId ?? activeProjectId ?? projects[0]?.id ?? null

  const activeMilestoneRecord = useMemo(() => {
    if (milestoneView?.mode !== 'edit') return null
    return milestones.find((m) => m.id === milestoneView.milestoneId) ?? null
  }, [milestoneView, milestones])

  // Subscribe to PM & BOT push events while overlay is mounted
  useEffect(() => {
    return subscribePmEvents()
  }, [subscribePmEvents])

  // Load project-scoped PM data whenever scope changes
  useEffect(() => {
    void loadProjectPmData(effectiveProjectId)
  }, [effectiveProjectId, loadProjectPmData])

  // Derive MilestoneDetailView sub-view synchronously so entering/exiting has ZERO 1-frame header flicker
  const closeMilestoneView = useCallback(() => {
    setMilestoneView(null)
  }, [])

  const milestoneSubView = useMemo<CommandCenterSubView | null>(() => {
    if (commandCenterTab !== 'overview' || milestoneView === null) return null
    const title = activeMilestoneRecord
      ? `${activeMilestoneRecord.code} ${activeMilestoneRecord.title}`
      : '新建里程碑'
    return {
      backLabel: '返回里程碑列表',
      title,
      onBack: closeMilestoneView
    }
  }, [activeMilestoneRecord, closeMilestoneView, commandCenterTab, milestoneView])

  const subView =
    commandCenterTab === 'overview'
      ? milestoneSubView
      : commandCenterTab === 'bots'
        ? botSubView
        : null

  // Escape pops subView first, or closes Command Center when at top level
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.isComposing || e.keyCode === 229) return
      if (e.key !== 'Escape') return
      if (isEditableElement(e.target)) return
      if (document.querySelector('[role="dialog"], [role="menu"]')) return
      e.preventDefault()
      if (subView) {
        subView.onBack()
      } else {
        closeCommandCenter()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [closeCommandCenter, subView])

  const ensureProjectOrToast = useCallback((): string | null => {
    if (effectiveProjectId) return effectiveProjectId
    const fallback = activeProjectId ?? projects[0]?.id ?? null
    if (!fallback) {
      showToast('请先添加一个本地工程', 'info')
      void addProjectByDialog({ createThread: false })
      return null
    }
    setCommandCenterProjectId(fallback)
    return fallback
  }, [activeProjectId, addProjectByDialog, effectiveProjectId, projects, setCommandCenterProjectId])

  const handleTabChange = useCallback(
    (nextTab: CommandCenterTab): void => {
      setBotSubView(null)
      setMilestoneView(null)
      setCommandCenterTab(nextTab)
    },
    [setCommandCenterTab]
  )

  const handleProjectScopeChange = useCallback(
    (nextProjectId: string | null): void => {
      setBotSubView(null)
      setMilestoneView(null)
      setCommandCenterProjectId(nextProjectId)
    },
    [setCommandCenterProjectId]
  )

  const handleOpenCreateMilestone = useCallback((): void => {
    if (!ensureProjectOrToast()) return
    milestoneSessionRef.current += 1
    setCommandCenterTab('overview')
    setMilestoneView({ sessionId: milestoneSessionRef.current, mode: 'create' })
  }, [ensureProjectOrToast, setCommandCenterTab])

  const handleOpenEditMilestone = useCallback((milestone: ProjectMilestoneRecord): void => {
    milestoneSessionRef.current += 1
    setMilestoneView({
      sessionId: milestoneSessionRef.current,
      mode: 'edit',
      milestoneId: milestone.id
    })
  }, [])

  const handleOpenCreateSpec = useCallback(
    (presetMilestoneId: string | null = null, targetProjectId?: string): void => {
      if (targetProjectId) {
        setCommandCenterProjectId(targetProjectId)
      } else if (!ensureProjectOrToast()) {
        return
      }
      setBotSubView(null)
      setMilestoneView(null)
      setCreateSpecPresetMilestoneId(presetMilestoneId)
      setCreateSpecNonce((n) => n + 1)
      setCommandCenterTab('specs')
    },
    [ensureProjectOrToast, setCommandCenterProjectId, setCommandCenterTab]
  )

  const handleConsumeCreatePreset = useCallback(() => {
    setCreateSpecPresetMilestoneId(null)
  }, [])

  const handleOpenCreateRole = useCallback((): void => {
    if (!ensureProjectOrToast()) return
    setBotSubView(null)
    setMilestoneView(null)
    setCreateRoleNonce((n) => n + 1)
    setCommandCenterTab('roles')
  }, [ensureProjectOrToast, setCommandCenterTab])

  const handleStartTeamChat = useCallback(
    (prefillPrompt?: string): void => {
      const targetId = effectiveProjectId ?? activeProjectId ?? projects[0]?.id ?? null
      if (!targetId) {
        showToast('请先添加一个本地工程再发起 /team 协同', 'info')
        return
      }
      setActiveProjectScope(targetId)
      closeCommandCenter()
      const trimmed = prefillPrompt?.trim()
      seedComposerDraft(trimmed ? `/team ${trimmed}` : '/team ')
    },
    [
      activeProjectId,
      closeCommandCenter,
      effectiveProjectId,
      projects,
      seedComposerDraft,
      setActiveProjectScope
    ]
  )

  const handlePrimaryCta = (): void => {
    switch (commandCenterTab) {
      case 'overview':
        handleStartTeamChat()
        return
      case 'specs':
        handleOpenCreateSpec(null)
        return
      case 'board':
        if (!ensureProjectOrToast()) return
        openCreateWorkItemDialog()
        return
      case 'roles':
        handleOpenCreateRole()
        return
      case 'bots':
        setCreateBotNonce((n) => n + 1)
        return
    }
  }

  const primaryCtaLabel =
    commandCenterTab === 'overview'
      ? '发起 /team'
      : commandCenterTab === 'specs'
        ? '立项新需求'
        : commandCenterTab === 'board'
          ? '新建任务'
          : commandCenterTab === 'roles'
            ? '添加角色'
            : '新建 BOT'

  const handleOpenKanban = (projectId?: string | null): void => {
    const targetId = projectId ?? kanbanTargetProjectId
    if (!targetId) {
      showToast('请先添加一个本地工程后再打开看板', 'info')
      return
    }
    closeCommandCenter()
    openProjectPlugin('board', targetId)
  }

  const handleSwitchTabWithScope = (tab: CommandCenterTab, projectId?: string | null): void => {
    setBotSubView(null)
    setMilestoneView(null)
    if (projectId !== undefined) {
      setCommandCenterProjectId(projectId)
    }
    setCommandCenterTab(tab)
  }

  const handleOpenChatThread = useCallback(
    (threadId: string) => {
      closeCommandCenter()
      void selectThread(threadId)
    },
    [closeCommandCenter, selectThread]
  )

  const handleSelectSpecAndOpen = useCallback(
    (specId: string) => {
      setBotSubView(null)
      setMilestoneView(null)
      setSelectedSpecId(specId)
      setCommandCenterTab('specs')
    },
    [setCommandCenterTab, setSelectedSpecId]
  )

  return (
    <div className="fixed inset-0 z-40 flex h-full w-full flex-col overflow-hidden bg-[var(--surface-canvas)] text-[var(--text-primary)]">
      {/* Unified 44px Drag Header — Symmetric 3-column grid pins center tabs to 0px horizontal shift across all tabs & sub-views */}
      <header
        className={cn(
          'app-drag grid h-11 shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 border-b border-[var(--border-whisper)] bg-[var(--surface-canvas)] pr-[calc(0.75rem+var(--wb-titlebar-inset-right,0px))] select-none',
          isMac ? 'pl-[84px]' : 'pl-[calc(0.75rem+var(--wb-titlebar-inset-left,0px))]'
        )}
      >
        {/* Left: STRICTLY ONE ← button + Project Scope Dropdown or Breadcrumb */}
        <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
          {subView ? (
            <>
              <button
                type="button"
                onClick={subView.onBack}
                className="app-no-drag inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                <ArrowLeft className="size-3.5" />
                <span>{subView.backLabel}</span>
              </button>

              <span className="shrink-0 text-[var(--border-subtle)]">/</span>

              <div className="flex min-w-0 items-center gap-1.5 text-xs">
                <span className="max-w-[120px] shrink-0 truncate text-[var(--text-tertiary)]">
                  {scopedProject?.name ?? '全部项目'}
                </span>
                <span className="shrink-0 text-[var(--border-subtle)]">/</span>
                <span className="max-w-[220px] truncate font-semibold text-[var(--text-primary)]">
                  {subView.title}
                </span>
              </div>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => closeCommandCenter()}
                className="app-no-drag inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                <ArrowLeft className="size-3.5" />
                <span>返回</span>
              </button>

              <span className="text-[var(--border-subtle)]">/</span>

              <div className="app-no-drag min-w-0">
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <button
                        type="button"
                        className="inline-flex h-7 max-w-[200px] cursor-pointer items-center gap-1.5 rounded-lg px-2 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] data-[popup-open]:bg-[var(--surface-hover)]"
                      >
                        {scopedProject ? (
                          scopedProject.isGitRepo ? (
                            <FolderGit2 className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                          ) : (
                            <Folder className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                          )
                        ) : (
                          <Layers className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                        )}
                        <span className="truncate">
                          {scopedProject?.name ?? (isBotsTab ? '全部项目' : '选择项目')}
                        </span>
                        <ChevronDown className="size-3 shrink-0 text-[var(--text-tertiary)]" />
                      </button>
                    }
                  />
                  <DropdownMenuContent side="bottom" align="start" className="w-[240px]">
                    <DropdownMenuLabel>
                      {isBotsTab ? '切换 BOT 监控范围' : '切换当前管理的项目'}
                    </DropdownMenuLabel>
                    {isBotsTab && (
                      <>
                        <DropdownMenuItem
                          onClick={() => handleProjectScopeChange(null)}
                          className={cn(
                            effectiveProjectId === null && 'bg-[var(--surface-active)] font-medium'
                          )}
                        >
                          <Layers className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                          <span className="min-w-0 flex-1 truncate">全部项目（全局 BOT）</span>
                          {effectiveProjectId === null && <Check className="size-3.5 shrink-0" />}
                        </DropdownMenuItem>
                        {projects.length > 0 && <DropdownMenuSeparator />}
                      </>
                    )}
                    {projects.map((proj) => {
                      const isActive = proj.id === effectiveProjectId
                      return (
                        <DropdownMenuItem
                          key={proj.id}
                          onClick={() => handleProjectScopeChange(proj.id)}
                          className={cn(isActive && 'bg-[var(--surface-active)] font-medium')}
                        >
                          {proj.isGitRepo ? (
                            <FolderGit2 className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                          ) : (
                            <Folder className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                          )}
                          <span className="min-w-0 flex-1 truncate">{proj.name}</span>
                          {isActive && <Check className="size-3.5 shrink-0" />}
                        </DropdownMenuItem>
                      )
                    })}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onClick={() => {
                        void addProjectByDialog({ createThread: false }).then((added) => {
                          if (added) handleProjectScopeChange(added.id)
                        })
                      }}
                    >
                      <FolderPlus className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                      <span>添加本地工程…</span>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </>
          )}
        </div>

        {/* Center: Clean 3-tab single-project switcher for Project Management; dedicated title for BOT Command Center */}
        <div className="app-no-drag flex shrink-0 items-center justify-self-center">
          {isBotsTab ? (
            <div className="inline-flex h-8 items-center gap-2 rounded-lg bg-[var(--surface-pill)] px-3 text-xs font-semibold text-[var(--text-primary)]">
              <Bot className="size-3.5 text-[var(--text-secondary)]" />
              <span>BOT 指挥台</span>
              {pendingEscalationCount > 0 && (
                <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-amber-500/20 px-1 text-[10px] font-semibold tabular-nums text-amber-700 dark:text-amber-300">
                  {pendingEscalationCount} 待拍板
                </span>
              )}
            </div>
          ) : (
            <Tabs
              value={commandCenterTab}
              onValueChange={(value) => {
                if (
                  value === 'overview' ||
                  value === 'specs' ||
                  value === 'roles' ||
                  value === 'board'
                ) {
                  handleTabChange(value)
                }
              }}
            >
              <TabsList size="sm" variant="pill">
                <TabsTab value="overview">
                  <FolderKanban className="size-3.5" />
                  <span>项目概览</span>
                </TabsTab>
                <TabsTab value="specs">
                  <FileText className="size-3.5" />
                  <span>需求规范</span>
                </TabsTab>
                <TabsTab value="board">
                  <LayoutGrid className="size-3.5" />
                  <span>交付看板</span>
                </TabsTab>
                <TabsTab value="roles">
                  <Users className="size-3.5" />
                  <span>团队角色</span>
                </TabsTab>
              </TabsList>
            </Tabs>
          )}
        </div>

        {/* Right: Quick Kanban jump + Single Contextual Primary CTA */}
        <div className="app-no-drag flex min-w-0 items-center justify-end gap-1.5">
          {!isBotsTab && commandCenterTab !== 'board' && (
            <Tooltip content="关闭项目管理并在右侧打开任务看板" side="bottom">
              <Button
                variant="ghost"
                size="sm"
                disabled={!kanbanTargetProjectId}
                onClick={() => handleOpenKanban()}
              >
                <LayoutGrid className="size-3.5" />
                <span>看板</span>
              </Button>
            </Tooltip>
          )}
          {commandCenterTab === 'board' && (
            <Tooltip content="收起全屏并在右侧栏打开看板" side="bottom">
              <Button
                variant="ghost"
                size="sm"
                disabled={!kanbanTargetProjectId}
                onClick={() => handleOpenKanban()}
              >
                <LayoutGrid className="size-3.5" />
                <span>右侧栏</span>
              </Button>
            </Tooltip>
          )}

          {!subView && (
            <Button
              variant="primary"
              size="sm"
              onClick={handlePrimaryCta}
              className="min-w-[106px] justify-center"
            >
              {commandCenterTab === 'overview' ? (
                <Play className="size-3.5 fill-current" />
              ) : (
                <Plus className="size-3.5" />
              )}
              <span>{primaryCtaLabel}</span>
            </Button>
          )}
        </div>
      </header>

      {/* Main Tab Body */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {!isBotsTab && !effectiveProjectId ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 text-center">
            <Folder className="mb-3 size-9 text-[var(--text-tertiary)]" strokeWidth={1.5} />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              请先添加一个本地工程后再进入项目管理
            </h2>
            <p className="mt-1 max-w-md text-xs text-[var(--text-tertiary)]">
              每个工程拥有独立的里程碑、规范需求、/team 角色与 Agent 模型配置以及研发变更时间轴。
            </p>
            <Button
              variant="primary"
              size="sm"
              className="mt-4"
              onClick={() => {
                void addProjectByDialog({ createThread: false }).then((added) => {
                  if (added) handleProjectScopeChange(added.id)
                })
              }}
            >
              <FolderPlus className="size-3.5" />
              <span>添加本地工程</span>
            </Button>
          </div>
        ) : (
          <>
            {commandCenterTab === 'overview' &&
              (milestoneView ? (
                <MilestoneDetailView
                  key={milestoneView.sessionId}
                  projectId={effectiveProjectId}
                  projects={projects}
                  milestone={activeMilestoneRecord}
                  roles={roles}
                  specPackages={specPackages}
                  allMilestones={milestones}
                  onSaved={(saved) => {
                    if (milestoneView.mode === 'create') {
                      setMilestoneView({
                        sessionId: milestoneView.sessionId,
                        mode: 'edit',
                        milestoneId: saved.id
                      })
                    }
                  }}
                  onDeleted={() => setMilestoneView(null)}
                  onClose={closeMilestoneView}
                  onSelectSpec={handleSelectSpecAndOpen}
                  onCreateSpecForMilestone={(milestoneId, projId) =>
                    handleOpenCreateSpec(milestoneId, projId)
                  }
                  onOpenKanban={(projId) => handleOpenKanban(projId)}
                  onOpenThread={handleOpenChatThread}
                />
              ) : (
                <ProjectOverviewTab
                  scopeProjectId={effectiveProjectId}
                  projects={projects}
                  onSelectProjectScope={(projectId) => handleProjectScopeChange(projectId)}
                  onOpenTab={handleSwitchTabWithScope}
                  onOpenKanban={(projectId) => handleOpenKanban(projectId)}
                  onCreateMilestone={handleOpenCreateMilestone}
                  onEditMilestone={handleOpenEditMilestone}
                  onCreateSpec={() => handleOpenCreateSpec(null)}
                  onSelectSpecAndOpen={handleSelectSpecAndOpen}
                  onStartTeamChat={handleStartTeamChat}
                />
              ))}

            {commandCenterTab === 'specs' && (
              <SpecPackagesTab
                key={`specs:${effectiveProjectId}`}
                scopeProjectId={effectiveProjectId}
                projects={projects}
                createSpecTriggerNonce={createSpecNonce}
                createSpecPresetMilestoneId={createSpecPresetMilestoneId}
                onConsumeCreatePreset={handleConsumeCreatePreset}
                onSelectProjectScope={(projectId) => handleProjectScopeChange(projectId)}
                onOpenKanban={(projectId) => handleOpenKanban(projectId)}
                onOpenThread={handleOpenChatThread}
                onStartTeamChat={handleStartTeamChat}
              />
            )}

            {commandCenterTab === 'roles' && (
              <ProjectRolesTab
                key={`roles:${effectiveProjectId}`}
                scopeProjectId={effectiveProjectId}
                projects={projects}
                createRoleTriggerNonce={createRoleNonce}
                onSelectProjectScope={(projectId) => handleProjectScopeChange(projectId)}
                onOpenBotsTab={() => handleTabChange('bots')}
                onOpenThread={handleOpenChatThread}
                onStartTeamChat={() => handleStartTeamChat()}
              />
            )}

            {commandCenterTab === 'bots' && (
              <BotCommandCenterTab
                scopeProjectId={effectiveProjectId}
                createBotTriggerNonce={createBotNonce}
                onOpenChatThread={handleOpenChatThread}
                onActiveSubViewChange={setBotSubView}
              />
            )}

            {commandCenterTab === 'board' && (
              <div className="flex min-h-0 flex-1 flex-col">
                <BoardModule
                  activeProject={scopedProject}
                  openAssistantWithPrompt={host.openAssistantWithPrompt}
                  host={host}
                  fullScreen
                />
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
