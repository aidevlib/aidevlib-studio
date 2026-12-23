import { Suspense, lazy, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Loader2 } from 'lucide-react'
import {
  applyDocumentTheme,
  getOverviewAutoShowMinWidth,
  useWorkbenchStore
} from '@/store/workbench-store'
import { useWorkStore } from '@/store/work-store'
import { useTeamStore } from '@/store/team-store'
import { useUpdateStore } from '@/store/update-store'
import { WorkbenchHostContext, type WorkbenchModuleHostApi } from '@/modules/module-registry'
import { ProjectThreadsSidebar } from '@/components/sidebar/ProjectThreadsSidebar'
import { SearchChatsDialog } from '@/components/sidebar/SearchChatsDialog'
import { TopHeaderBar } from '@/components/shell/TopHeaderBar'
import { ChatStage } from '@/components/chat/ChatStage'
import { RightWorkspaceDrawer } from '@/components/workspace/RightWorkspaceDrawer'
import { SessionOverviewPanel } from '@/components/workspace/SessionOverviewPanel'
import { SettingsDialog } from '@/components/settings/SettingsDialog'
import { ChangelogDialog } from '@/components/settings/ChangelogDialog'
import { OnboardingWizard } from '@/components/onboarding/OnboardingWizard'
import { FeatureGateDialog } from '@/components/account/FeatureGateDialog'
import { getPrototypeExtension } from '@/extensions/studio-extension-registry'
import { WorkItemDetailSheet } from '@/components/work/WorkItemDetailSheet'
import { CreateWorkItemDialog } from '@/components/work/CreateWorkItemDialog'
import { TeamRunDetailSheet } from '@/modules/team/TeamRunDetailSheet'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ToastViewport, showToast } from '@/components/ui/toast'
import { subscribeWindowChromeInsets } from '@/lib/window-chrome'

function ConcurrentExecutionDialog(): React.JSX.Element {
  const concurrentConflict = useWorkStore((s) => s.concurrentConflict)
  const confirmConcurrentLaunch = useWorkStore((s) => s.confirmConcurrentLaunch)
  const dismissConcurrentConflict = useWorkStore((s) => s.dismissConcurrentConflict)
  const openWorkItemDetail = useWorkStore((s) => s.openWorkItemDetail)
  const [confirming, setConfirming] = useState(false)

  const handleConfirm = async (): Promise<void> => {
    if (confirming) return
    setConfirming(true)
    try {
      const result = await confirmConcurrentLaunch()
      if (result) {
        openWorkItemDetail(null)
        showToast(`已并行启动 ${result.workItem.code}`, 'success')
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '启动执行失败', 'error')
    } finally {
      setConfirming(false)
    }
  }

  return (
    <Dialog
      open={concurrentConflict !== null}
      onOpenChange={(open) => {
        if (!open) dismissConcurrentConflict()
      }}
    >
      <DialogContent title="工作区并行执行提醒" className="w-[min(440px,92vw)]">
        <div className="space-y-3 px-4 py-4">
          <div className="-mx-4 flex items-start gap-2.5 bg-amber-500/[0.07] px-4 py-3 text-xs leading-relaxed text-amber-700 dark:bg-amber-500/[0.12] dark:text-amber-300">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            <div className="min-w-0 flex-1">
              当前工程已有正在执行的任务{' '}
              <span className="font-mono font-semibold">
                [{concurrentConflict?.runningItem.code}]
              </span>{' '}
              <span className="font-medium">{concurrentConflict?.runningItem.title}</span>
              ，并行修改同一本地工作区可能产生文件冲突。
            </div>
          </div>

          <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
            工作台直接操作当前 Git 工作目录（不自动创建 Worktree）。你可以等待当前任务完成后再启动，或直接确认并行启动。
          </p>
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-whisper)] px-4 py-3">
          <Button variant="ghost" size="sm" onClick={dismissConcurrentConflict}>
            取消
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={confirming}
            onClick={() => void handleConfirm()}
          >
            {confirming && <Loader2 className="size-3.5 animate-spin" />}
            仍并行启动
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

const LazyProjectCommandCenter = lazy(() => import('@/modules/pm/ProjectCommandCenter'))

export function App(): React.JSX.Element {
  const bootstrapped = useWorkbenchStore((s) => s.bootstrapped)
  const platform = useWorkbenchStore((s) => s.platform)
  const sidebarOpen = useWorkbenchStore((s) => s.sidebarOpen)
  const settingsTheme = useWorkbenchStore((s) => s.settings.theme)
  const chatWidth = useWorkbenchStore((s) => s.settings.chatWidth)
  const activeProjectId = useWorkbenchStore((s) => s.activeProjectId)
  const activeThreadId = useWorkbenchStore((s) => s.activeThreadId)
  const projects = useWorkbenchStore((s) => s.projects)
  const prototypeStudioOpen = useWorkbenchStore((s) => s.prototypeStudioOpen)
  const commandCenterOpen = useWorkbenchStore((s) => s.commandCenterOpen)
  const commandCenterTab = useWorkbenchStore((s) => s.commandCenterTab)
  const commandCenterProjectId = useWorkbenchStore((s) => s.commandCenterProjectId)
  const createPrototypeDialogOpen = useWorkbenchStore((s) => s.createPrototypeDialogOpen)
  const createPrototypeTargetProjectId = useWorkbenchStore((s) => s.createPrototypeTargetProjectId)
  const closeCreatePrototypeDialog = useWorkbenchStore((s) => s.closeCreatePrototypeDialog)
  const openPrototypeStudio = useWorkbenchStore((s) => s.openPrototypeStudio)
  const bootstrap = useWorkbenchStore((s) => s.bootstrap)
  const handleEngineEvent = useWorkbenchStore((s) => s.handleEngineEvent)
  const applyQuotaSnapshot = useWorkbenchStore((s) => s.applyQuotaSnapshot)
  const refreshSubscriptionQuotas = useWorkbenchStore((s) => s.refreshSubscriptionQuotas)
  const selectThread = useWorkbenchStore((s) => s.selectThread)
  const markThreadRead = useWorkbenchStore((s) => s.markThreadRead)
  const setOverviewAutoEligible = useWorkbenchStore((s) => s.setOverviewAutoEligible)
  const refreshPendingEscalations = useWorkbenchStore((s) => s.refreshPendingEscalations)

  const loadProjectWork = useWorkStore((s) => s.loadProjectWork)
  const subscribeWorkEvents = useWorkStore((s) => s.subscribeWorkEvents)
  const subscribeTeamEvents = useTeamStore((s) => s.subscribeTeamEvents)
  const loadAllTeamRuns = useTeamStore((s) => s.loadAllTeamRuns)
  const loadProjectTeamData = useTeamStore((s) => s.loadProjectTeamData)
  const initUpdateStore = useUpdateStore((s) => s.init)
  const mainStageRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    return initUpdateStore()
  }, [initUpdateStore])

  useEffect(() => {
    return subscribeWindowChromeInsets(platform)
  }, [platform])

  // Track <main> chat stage width relative to chatWidth so Overview auto-hides when narrowed
  // and auto-restores whenever width has room for docked side-by-side display without overlapping prose.
  useLayoutEffect(() => {
    if (!bootstrapped) return
    const el = mainStageRef.current
    if (!el) return
    const minWidth = getOverviewAutoShowMinWidth(chatWidth)
    const syncWidth = (width: number): void => {
      setOverviewAutoEligible(width >= minWidth)
    }
    syncWidth(el.getBoundingClientRect().width)
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (entry) {
        syncWidth(entry.contentRect.width)
      }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [bootstrapped, chatWidth, setOverviewAutoEligible])

  useEffect(() => {
    void bootstrap()
    const offEngine = window.workbenchApi.onEngineEvent((event) => {
      handleEngineEvent(event)
    })
    const offQuota = window.workbenchApi.onQuotaUpdated?.((snapshot) => {
      applyQuotaSnapshot(snapshot)
    })
    const offFocusThread = window.workbenchApi.onFocusThread?.((threadId) => {
      useWorkbenchStore.getState().dismissCoveringOverlays()
      useWorkStore.getState().openWorkItemDetail(null)
      useTeamStore.getState().closeTeamRunDetail()
      void selectThread(threadId)
    })
    const offWork = subscribeWorkEvents()
    const offTeam = subscribeTeamEvents()
    const offBot = window.workbenchApi.onBotEvent((event) => {
      if (
        event.type === 'escalation-updated' ||
        event.type === 'patrol-finished' ||
        event.type === 'bot-deleted'
      ) {
        void refreshPendingEscalations()
      }
    })
    return () => {
      offEngine()
      offQuota?.()
      offFocusThread?.()
      offWork()
      offTeam()
      offBot()
    }
  }, [
    applyQuotaSnapshot,
    bootstrap,
    handleEngineEvent,
    refreshPendingEscalations,
    selectThread,
    subscribeTeamEvents,
    subscribeWorkEvents
  ])

  useEffect(() => {
    if (!bootstrapped) return
    void refreshSubscriptionQuotas()
  }, [bootstrapped, refreshSubscriptionQuotas])

  const visibleThreadId = !commandCenterOpen && !prototypeStudioOpen ? activeThreadId : null

  useEffect(() => {
    window.workbenchApi.reportActiveThread?.(visibleThreadId)
    if (visibleThreadId && document.hasFocus()) {
      markThreadRead(visibleThreadId)
    }
  }, [visibleThreadId, markThreadRead])

  useEffect(() => {
    const onWindowFocus = (): void => {
      const state = useWorkbenchStore.getState()
      const currentVisible =
        !state.commandCenterOpen && !state.prototypeStudioOpen ? state.activeThreadId : null
      if (currentVisible) {
        state.markThreadRead(currentVisible)
      }
    }
    window.addEventListener('focus', onWindowFocus)
    return () => window.removeEventListener('focus', onWindowFocus)
  }, [])

  // Load project plans, work items & /team collaboration runs reactively
  useEffect(() => {
    if (!bootstrapped) return
    void loadAllTeamRuns()
  }, [bootstrapped, loadAllTeamRuns])

  const workScopeProjectId =
    commandCenterOpen && commandCenterTab !== 'bots' && commandCenterProjectId
      ? commandCenterProjectId
      : activeProjectId

  useEffect(() => {
    if (!bootstrapped) return
    void loadProjectWork(workScopeProjectId)
    void loadProjectTeamData(workScopeProjectId)
  }, [bootstrapped, workScopeProjectId, loadProjectWork, loadProjectTeamData])

  // Follow OS theme changes when set to 'system'
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)')
    if (!mq) return
    const onChange = (): void => {
      if (settingsTheme === 'system') {
        applyDocumentTheme('system')
      }
    }
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [settingsTheme])

  // Global desktop keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      const mod = e.metaKey || e.ctrlKey
      if (!mod) return
      const key = e.key.toLowerCase()
      if (key === 'b' && !e.shiftKey) {
        e.preventDefault()
        const state = useWorkbenchStore.getState()
        state.setSidebarOpen(!state.sidebarOpen)
      } else if (key === 'b' && e.shiftKey) {
        e.preventDefault()
        const state = useWorkbenchStore.getState()
        if (state.commandCenterOpen && state.commandCenterTab === 'bots') {
          state.closeCommandCenter()
        } else {
          state.openCommandCenter('bots', null)
        }
      } else if (key === 'p' && e.shiftKey) {
        e.preventDefault()
        const state = useWorkbenchStore.getState()
        if (state.commandCenterOpen && state.commandCenterTab !== 'bots') {
          state.closeCommandCenter()
        } else {
          state.openCommandCenter('overview', state.activeProjectId ?? null)
        }
      } else if (key === 'n') {
        e.preventDefault()
        const state = useWorkbenchStore.getState()
        if (state.searchDialogOpen) {
          state.setSearchDialogOpen(false)
        }
        void state.createThreadInProject(state.activeProjectId)
      } else if (key === 'k' && !e.shiftKey) {
        e.preventDefault()
        const state = useWorkbenchStore.getState()
        state.setSearchDialogOpen(!state.searchDialogOpen)
      } else if (key === ',') {
        e.preventDefault()
        const state = useWorkbenchStore.getState()
        if (state.searchDialogOpen) {
          state.setSearchDialogOpen(false)
        }
        state.setSettingsOpen(true)
      } else if (key === 'i' && !e.shiftKey) {
        e.preventDefault()
        useWorkbenchStore.getState().toggleOverviewPanel()
      } else if (key === 'e' && !e.shiftKey) {
        e.preventDefault()
        const state = useWorkbenchStore.getState()
        if (state.prototypeStudioOpen) return
        const targetProjectId =
          state.commandCenterOpen && state.commandCenterTab !== 'bots' && state.commandCenterProjectId
            ? state.commandCenterProjectId
            : state.activeProjectId
        if (targetProjectId) {
          if (targetProjectId !== state.activeProjectId) {
            state.setActiveProjectScope(targetProjectId)
          }
          state.toggleRightDrawerTab('files')
        }
      } else if (key === 'j' && !e.shiftKey) {
        e.preventDefault()
        const state = useWorkbenchStore.getState()
        if (state.prototypeStudioOpen) return
        const targetProjectId =
          state.commandCenterOpen && state.commandCenterTab !== 'bots' && state.commandCenterProjectId
            ? state.commandCenterProjectId
            : state.activeProjectId
        if (targetProjectId) {
          if (targetProjectId !== state.activeProjectId) {
            state.setActiveProjectScope(targetProjectId)
          }
          state.toggleRightDrawerTab('terminal')
        }
      } else if (key === 'g' && e.shiftKey) {
        e.preventDefault()
        const state = useWorkbenchStore.getState()
        if (state.prototypeStudioOpen) return
        const targetProjectId =
          state.commandCenterOpen && state.commandCenterTab !== 'bots' && state.commandCenterProjectId
            ? state.commandCenterProjectId
            : state.activeProjectId
        if (targetProjectId) {
          if (targetProjectId !== state.activeProjectId) {
            state.setActiveProjectScope(targetProjectId)
          }
          state.toggleRightDrawerTab('git')
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const moduleHost = useMemo<WorkbenchModuleHostApi>(
    () => ({
      openCopilot: (ctx) => {
        const state = useWorkbenchStore.getState()
        state.closeCommandCenter()
        state.closePrototypeStudio()
        state.openCopilot(ctx)
      },
      openAssistantWithPrompt: (prompt) => {
        const state = useWorkbenchStore.getState()
        state.closeCommandCenter()
        state.closePrototypeStudio()
        state.seedComposerDraft(prompt)
      },
      launchDedicatedThread: async (input) => {
        const state = useWorkbenchStore.getState()
        const thread = await window.workbenchApi.createThread({
          projectId: state.activeProjectId,
          title: input.title,
          workItemId: input.workItemId ?? null,
          threadKind: input.kind
        })
        state.upsertThreadRecord(thread)
        void state.selectThread(thread.id)

        if (input.workItemId) {
          state.setCopilotContext({
            entityType: 'work_item',
            entityId: input.workItemId,
            label: input.title
          })
        }

        if (input.initialPrompt.trim()) {
          await window.workbenchApi.sendTurn({
            threadId: thread.id,
            text: input.initialPrompt.trim(),
            provider: thread.provider,
            modelId: thread.modelId,
            effort: thread.effort
          })
        }

        return thread.id
      },
      openRightDrawer: (tab, focusFile) => {
        useWorkbenchStore.getState().openRightDrawerTab(tab, focusFile)
      },
      closeRightDrawer: () => {
        useWorkbenchStore.getState().setRightDrawerOpen(false)
      },
      searchKnowledge: async () => [],
      showToast: (message, tone = 'info') => {
        showToast(message, tone)
      }
    }),
    []
  )

  if (!bootstrapped) {
    return <div className="h-full w-full bg-[var(--surface-canvas)]" />
  }

  const activeProject = activeProjectId
    ? (projects.find((p) => p.id === activeProjectId) ?? null)
    : null
  const protoExt = getPrototypeExtension()
  const showPrototypeStage = Boolean(protoExt && prototypeStudioOpen && activeProject)

  return (
    <TooltipProvider>
      <WorkbenchHostContext.Provider value={moduleHost}>
        <div className="flex h-full w-full overflow-hidden bg-[var(--surface-canvas)] text-[var(--text-primary)]">
          {sidebarOpen && <ProjectThreadsSidebar />}

          <main
            ref={mainStageRef}
            className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--surface-canvas)]"
          >
            {showPrototypeStage && protoExt ? (
              <Suspense
                fallback={
                  <div className="flex min-h-0 flex-1 items-center justify-center gap-2 bg-[var(--surface-canvas)] text-xs text-[var(--text-secondary)]">
                    <Loader2 className="size-4 animate-spin" />
                    <span>正在加载原型设计工作台…</span>
                  </div>
                }
              >
                <protoExt.StudioView />
              </Suspense>
            ) : commandCenterOpen ? (
              <Suspense
                fallback={
                  <div className="flex min-h-0 flex-1 items-center justify-center gap-2 bg-[var(--surface-canvas)] text-xs text-[var(--text-secondary)]">
                    <Loader2 className="size-4 animate-spin" />
                    <span>正在加载项目管理与工作台…</span>
                  </div>
                }
              >
                <LazyProjectCommandCenter />
              </Suspense>
            ) : (
              <>
                <TopHeaderBar />
                <div className="relative flex min-h-0 flex-1 overflow-hidden">
                  <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
                    <ChatStage />
                  </div>
                  <SessionOverviewPanel />
                </div>
              </>
            )}
          </main>

          {!showPrototypeStage && <RightWorkspaceDrawer />}
        </div>

        {protoExt && createPrototypeDialogOpen && (
          <Suspense fallback={null}>
            <protoExt.CreateDialog
              open={createPrototypeDialogOpen}
              targetProjectId={createPrototypeTargetProjectId}
              onOpenChange={(nextOpen) => {
                if (!nextOpen) closeCreatePrototypeDialog()
              }}
              onCreated={(_mode, createdId, projectId) => {
                closeCreatePrototypeDialog()
                openPrototypeStudio(projectId, createdId)
              }}
            />
          </Suspense>
        )}

        <WorkItemDetailSheet />
        <TeamRunDetailSheet />
        <CreateWorkItemDialog />
        <ConcurrentExecutionDialog />
        <SettingsDialog />
        <ChangelogDialog />
        <OnboardingWizard />
        <FeatureGateDialog />
        <SearchChatsDialog />
        <ToastViewport />
      </WorkbenchHostContext.Provider>
    </TooltipProvider>
  )
}
