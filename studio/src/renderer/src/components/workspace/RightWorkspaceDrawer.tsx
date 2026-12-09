import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  Eye,
  FileDiff,
  FolderTree,
  Globe,
  Loader2,
  Maximize2,
  Minimize2,
  Palette,
  TerminalSquare,
  X
} from 'lucide-react'
import {
  getProjectPlugins,
  getWorkbenchModule,
  isProjectPluginId,
  renderWorkbenchModule,
  useWorkbenchHost,
  type RightDrawerTab
} from '@/modules/module-registry'
import { useWorkbenchStore } from '@/store/workbench-store'
import { hasPrototypeExtension } from '@/extensions/studio-extension-registry'
import { FilesExplorerTab } from './FilesExplorerTab'
import { GitChangesTab } from './GitChangesTab'
import { PreviewWorkspaceTab } from './PreviewWorkspaceTab'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/menu'
import { Tooltip } from '@/components/ui/tooltip'
import { cn } from '@/lib/cn'

const LazyTerminalWorkspaceTab = lazy(() =>
  import('./TerminalWorkspaceTab').then((m) => ({ default: m.TerminalWorkspaceTab }))
)

const MIN_WIDTH = 380
const DEFAULT_WIDTH = 480
const SIDEBAR_WIDTH = 260
const MIN_CHAT_WIDTH = 440
const PREVIEW_MIN_WIDTH = 540
const PLUGIN_MIN_WIDTH = 640

function getViewportWidth(): number {
  return typeof window !== 'undefined' ? window.innerWidth : 1360
}

function getAvailableWidth(sidebarOpen: boolean, viewportWidth: number): number {
  return Math.max(MIN_WIDTH, viewportWidth - (sidebarOpen ? SIDEBAR_WIDTH : 0))
}

function getMaxDrawerWidth(sidebarOpen: boolean, viewportWidth: number): number {
  const availableWidth = getAvailableWidth(sidebarOpen, viewportWidth)
  const maxByRatio = Math.max(920, Math.floor(viewportWidth * 0.78))
  const viewportCap = Math.max(MIN_WIDTH, availableWidth - MIN_CHAT_WIDTH)
  return Math.min(maxByRatio, viewportCap)
}

function clampDrawerWidth(desired: number, sidebarOpen: boolean, viewportWidth: number): number {
  return Math.min(getMaxDrawerWidth(sidebarOpen, viewportWidth), Math.max(MIN_WIDTH, desired))
}

function OverviewMiniIcon({ className }: { className?: string }): React.JSX.Element {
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

export function RightWorkspaceDrawer(): React.JSX.Element | null {
  const host = useWorkbenchHost()

  const sidebarOpen = useWorkbenchStore((s) => s.sidebarOpen)
  const rightDrawerOpen = useWorkbenchStore((s) => s.rightDrawerOpen)
  const rawRightDrawerTab = useWorkbenchStore((s) => s.rightDrawerTab)
  const previewTarget = useWorkbenchStore((s) => s.previewTarget)
  const gitFocusFile = useWorkbenchStore((s) => s.gitFocusFile)
  const explorerFocusFile = useWorkbenchStore((s) => s.explorerFocusFile)
  const setRightDrawerOpen = useWorkbenchStore((s) => s.setRightDrawerOpen)
  const setRightDrawerTab = useWorkbenchStore((s) => s.setRightDrawerTab)
  const returnToOverview = useWorkbenchStore((s) => s.returnToOverview)
  const openProjectPlugin = useWorkbenchStore((s) => s.openProjectPlugin)
  const openPrototypeStudio = useWorkbenchStore((s) => s.openPrototypeStudio)
  const clearGitFocusFile = useWorkbenchStore((s) => s.clearGitFocusFile)
  const clearExplorerFocusFile = useWorkbenchStore((s) => s.clearExplorerFocusFile)
  const activeProjectId = useWorkbenchStore((s) => s.activeProjectId)
  const projects = useWorkbenchStore((s) => s.projects)
  const gitStatusByProject = useWorkbenchStore((s) => s.gitStatusByProject)

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null
  const changeCount = activeProjectId ? (gitStatusByProject[activeProjectId]?.changes.length ?? 0) : 0
  const projectPlugins = useMemo(() => getProjectPlugins(), [])

  const [viewportWidth, setViewportWidth] = useState(getViewportWidth)
  const [width, setWidth] = useState(DEFAULT_WIDTH)
  const [dragging, setDragging] = useState(false)
  const [mountedTerminalProjectId, setMountedTerminalProjectId] = useState<string | null>(null)
  const [pendingExplorerFile, setPendingExplorerFile] = useState<string | null>(null)
  const [syncedWidthKey, setSyncedWidthKey] = useState<string | null>(null)
  const [prevSidebarOpen, setPrevSidebarOpen] = useState(sidebarOpen)
  const dragStartRef = useRef<{ x: number; w: number } | null>(null)

  const normalizedTab: RightDrawerTab =
    rawRightDrawerTab === 'copilot' ? 'files' : rawRightDrawerTab
  const effectiveTab: RightDrawerTab = !activeProject
    ? 'preview'
    : normalizedTab === 'preview' && !previewTarget
      ? 'files'
      : normalizedTab

  // Keep Rust PTY terminal mounted once opened in the active project so running shells survive tab switches
  if (
    activeProject !== null &&
    rightDrawerOpen &&
    effectiveTab === 'terminal' &&
    mountedTerminalProjectId !== activeProject.id
  ) {
    setMountedTerminalProjectId(activeProject.id)
  }

  // Re-clamp stored width synchronously during render when sidebar toggles so Main Chat always keeps >= MIN_CHAT_WIDTH
  if (prevSidebarOpen !== sidebarOpen) {
    setPrevSidebarOpen(sidebarOpen)
    const clamped = clampDrawerWidth(width, sidebarOpen, viewportWidth)
    if (clamped !== width) {
      setWidth(clamped)
    }
  }

  // Smoothly auto-expand when entering spacious views (plugins or preview), respecting left sidebar + MIN_CHAT_WIDTH
  const widthSyncKey = !rightDrawerOpen
    ? null
    : effectiveTab === 'preview' && previewTarget
      ? `preview:${previewTarget.nonce}`
      : effectiveTab
  if (syncedWidthKey !== widthSyncKey) {
    setSyncedWidthKey(widthSyncKey)
    if (widthSyncKey !== null) {
      const availableWidth = getAvailableWidth(sidebarOpen, viewportWidth)
      const clampedCurrent = clampDrawerWidth(width, sidebarOpen, viewportWidth)
      if (isProjectPluginId(effectiveTab) && clampedCurrent < PLUGIN_MIN_WIDTH) {
        const target = clampDrawerWidth(
          Math.min(760, Math.floor(availableWidth * 0.6)),
          sidebarOpen,
          viewportWidth
        )
        if (target > clampedCurrent) setWidth(target)
      } else if (effectiveTab === 'preview' && previewTarget && clampedCurrent < PREVIEW_MIN_WIDTH) {
        const target = clampDrawerWidth(
          Math.min(620, Math.floor(availableWidth * 0.54)),
          sidebarOpen,
          viewportWidth
        )
        if (target > clampedCurrent) setWidth(target)
      }
    }
  }

  // Normalize stale store tab if preview was cleared while on preview tab
  useEffect(() => {
    if (!activeProject) return
    if (rawRightDrawerTab === 'copilot' || (rawRightDrawerTab === 'preview' && !previewTarget)) {
      setRightDrawerTab('files')
    }
  }, [activeProject, previewTarget, rawRightDrawerTab, setRightDrawerTab])

  // Re-clamp drawer width when the window resizes so Main Chat always keeps >= MIN_CHAT_WIDTH
  useEffect(() => {
    const onResize = (): void => {
      const nextVw = getViewportWidth()
      setViewportWidth(nextVw)
      setWidth((current) => clampDrawerWidth(current, sidebarOpen, nextVw))
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [sidebarOpen])

  useEffect(() => {
    if (!dragging) return
    const onMove = (e: MouseEvent): void => {
      const start = dragStartRef.current
      if (!start) return
      const delta = start.x - e.clientX
      setWidth(clampDrawerWidth(start.w + delta, sidebarOpen, getViewportWidth()))
    }
    const onUp = (): void => {
      setDragging(false)
      dragStartRef.current = null
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [dragging, sidebarOpen])

  const handleSelectView = useCallback(
    (tab: RightDrawerTab) => {
      if (isProjectPluginId(tab)) {
        openProjectPlugin(tab)
        return
      }
      setRightDrawerTab(tab)
    },
    [openProjectPlugin, setRightDrawerTab]
  )

  const handleOpenFileFromGit = useCallback(
    (relativePath: string) => {
      setPendingExplorerFile(relativePath)
      setRightDrawerTab('files')
      const clampedCurrent = clampDrawerWidth(width, sidebarOpen, viewportWidth)
      if (clampedCurrent < 620) {
        setWidth(clampDrawerWidth(660, sidebarOpen, viewportWidth))
      }
    },
    [setRightDrawerTab, sidebarOpen, viewportWidth, width]
  )

  const resolvedInitialExplorerFile = pendingExplorerFile ?? explorerFocusFile
  const handleClearInitialExplorerFile = useCallback(() => {
    setPendingExplorerFile(null)
    clearExplorerFocusFile()
  }, [clearExplorerFocusFile])

  const canRenderDrawer =
    rightDrawerOpen &&
    (activeProject !== null || (effectiveTab === 'preview' && previewTarget !== null))
  if (!canRenderDrawer) return null

  const shouldRenderTerminal =
    activeProject !== null &&
    (mountedTerminalProjectId === activeProject.id || effectiveTab === 'terminal')

  const maxDrawerWidth = getMaxDrawerWidth(sidebarOpen, viewportWidth)
  const effectiveWidth = clampDrawerWidth(width, sidebarOpen, viewportWidth)
  const isWideForExplorer = effectiveWidth >= 620
  const isPluginView = isProjectPluginId(effectiveTab)

  const spaciousTarget = maxDrawerWidth
  const standardTarget = clampDrawerWidth(
    isPluginView ? (maxDrawerWidth <= 680 ? 500 : 580) : 460,
    sidebarOpen,
    viewportWidth
  )
  const isSpacious = effectiveWidth >= spaciousTarget - 24

  const handleToggleWidth = (): void => {
    setWidth(isSpacious ? standardTarget : spaciousTarget)
  }

  // Active header indicator metadata
  const activeHeaderMeta = ((): {
    label: string
    icon: React.ComponentType<{ className?: string }>
    badge?: number
  } => {
    switch (effectiveTab) {
      case 'files':
        return { label: '工程文件', icon: FolderTree }
      case 'git':
        return {
          label: '变更审查',
          icon: FileDiff,
          badge: changeCount > 0 ? changeCount : undefined
        }
      case 'terminal':
        return { label: '本地终端', icon: TerminalSquare }
      case 'preview':
        return previewTarget?.kind === 'web'
          ? { label: '浏览器', icon: Globe }
          : { label: '预览', icon: Eye }
      default: {
        const mod = getWorkbenchModule(effectiveTab)
        return {
          label: mod?.label ?? '工作区',
          icon: mod?.icon ?? FolderTree
        }
      }
    }
  })()

  const ActiveIcon = activeHeaderMeta.icon
  const widthToggleTooltip = isSpacious
    ? '收窄右侧面板'
    : isPluginView
      ? '展开更宽视角'
      : effectiveTab === 'files'
        ? '展开宽屏视图（目录 + 预览并排）'
        : '展开宽屏视图'

  return (
    <aside
      style={{ width: effectiveWidth }}
      className={cn(
        'relative flex h-full shrink-0 flex-col border-l border-[var(--border-whisper)] bg-[var(--surface-canvas)]',
        !dragging && 'transition-[width] duration-200 ease-[var(--motion-ease)]'
      )}
    >
      {/* Left drag-to-resize edge */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="调整右侧工作区宽度"
        onMouseDown={(e) => {
          e.preventDefault()
          dragStartRef.current = { x: e.clientX, w: effectiveWidth }
          setDragging(true)
        }}
        className={cn(
          'absolute top-0 bottom-0 -left-1 z-30 w-2 cursor-col-resize transition-colors duration-150',
          dragging ? 'bg-[var(--focus-ring)]' : 'hover:bg-[var(--border-subtle)]'
        )}
      />

      {/* SINGLE 44px Unified Header — View & Plugin Switcher Dropdown + Width/Close controls */}
      <header className="app-drag flex h-11 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-whisper)] bg-[var(--surface-canvas)] pl-3 pr-[calc(0.75rem+var(--wb-titlebar-inset-right,0px))] select-none">
        <div className="app-no-drag flex min-w-0 items-center">
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <button
                  type="button"
                  aria-label="切换右侧工作区视图或插件"
                  className="inline-flex h-7 max-w-full cursor-pointer items-center gap-1.5 rounded-lg px-2 text-[13px] font-medium text-[var(--text-primary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] data-[popup-open]:bg-[var(--surface-hover)]"
                >
                  <ActiveIcon className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                  <span className="truncate">{activeHeaderMeta.label}</span>
                  {activeHeaderMeta.badge !== undefined && (
                    <span className="inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-[var(--surface-pill)] px-1.5 text-[11px] font-normal tabular-nums text-[var(--text-secondary)]">
                      {activeHeaderMeta.badge}
                    </span>
                  )}
                  <ChevronDown className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
                </button>
              }
            />

            <DropdownMenuContent side="bottom" align="start" className="w-[220px]">
              {activeProject && (
                <>
                  <DropdownMenuItem
                    onClick={() => handleSelectView('git')}
                    className={cn(
                      effectiveTab === 'git' && 'bg-[var(--surface-active)] font-medium'
                    )}
                  >
                    <FileDiff className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                    <span className="min-w-0 flex-1 truncate">变更审查</span>
                    {changeCount > 0 && (
                      <span className="inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-[var(--surface-pill)] px-1.5 text-[11px] font-normal tabular-nums text-[var(--text-secondary)]">
                        {changeCount}
                      </span>
                    )}
                    {effectiveTab === 'git' && (
                      <Check className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                    )}
                  </DropdownMenuItem>

                  <DropdownMenuItem
                    onClick={() => handleSelectView('files')}
                    className={cn(
                      effectiveTab === 'files' && 'bg-[var(--surface-active)] font-medium'
                    )}
                  >
                    <FolderTree className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                    <span className="min-w-0 flex-1 truncate">工程文件</span>
                    {effectiveTab === 'files' && (
                      <Check className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                    )}
                  </DropdownMenuItem>

                  <DropdownMenuItem
                    onClick={() => handleSelectView('terminal')}
                    className={cn(
                      effectiveTab === 'terminal' && 'bg-[var(--surface-active)] font-medium'
                    )}
                  >
                    <TerminalSquare className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                    <span className="min-w-0 flex-1 truncate">本地终端</span>
                    {effectiveTab === 'terminal' && (
                      <Check className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                    )}
                  </DropdownMenuItem>
                </>
              )}

              {previewTarget !== null && (
                <DropdownMenuItem
                  onClick={() => handleSelectView('preview')}
                  className={cn(
                    effectiveTab === 'preview' && 'bg-[var(--surface-active)] font-medium'
                  )}
                >
                  {previewTarget.kind === 'web' ? (
                    <Globe className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                  ) : (
                    <Eye className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                  )}
                  <span className="min-w-0 flex-1 truncate">
                    {previewTarget.kind === 'web' ? '浏览器' : '当前预览'}
                  </span>
                  {effectiveTab === 'preview' && (
                    <Check className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                  )}
                </DropdownMenuItem>
              )}

              {activeProject && projectPlugins.length > 0 && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel>项目插件</DropdownMenuLabel>
                  {projectPlugins.map((plugin) => {
                    if (!isProjectPluginId(plugin.id)) return null
                    const pluginId = plugin.id
                    const PluginIcon = plugin.icon
                    const isActive = effectiveTab === pluginId
                    return (
                      <DropdownMenuItem
                        key={pluginId}
                        onClick={() => handleSelectView(pluginId)}
                        className={cn(isActive && 'bg-[var(--surface-active)] font-medium')}
                      >
                        <PluginIcon className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                        <span className="min-w-0 flex-1 truncate">{plugin.label}</span>
                        {isActive && (
                          <Check className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                        )}
                      </DropdownMenuItem>
                    )
                  })}
                  {hasPrototypeExtension() && (
                    <DropdownMenuItem onClick={() => openPrototypeStudio()}>
                      <Palette className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                      <span className="min-w-0 flex-1 truncate">原型设计</span>
                    </DropdownMenuItem>
                  )}
                </>
              )}

              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => returnToOverview()}>
                <OverviewMiniIcon className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                <span className="min-w-0 flex-1 truncate">返回概览</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <div className="app-no-drag flex shrink-0 items-center gap-0.5">
          <Tooltip content={widthToggleTooltip} side="bottom">
            <button
              type="button"
              aria-label="切换右侧面板宽度"
              onClick={handleToggleWidth}
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              {isSpacious ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
            </button>
          </Tooltip>
          <Tooltip content="关闭右侧面板" side="bottom">
            <button
              type="button"
              aria-label="关闭右侧面板"
              onClick={() => setRightDrawerOpen(false)}
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              <X className="size-4" />
            </button>
          </Tooltip>
        </div>
      </header>

      {/* Pane bodies — Terminal stays mounted once opened so running shells persist across view switches */}
      {effectiveTab === 'preview' && previewTarget && (
        <PreviewWorkspaceTab target={previewTarget} />
      )}

      {activeProject && effectiveTab === 'files' && (
        <FilesExplorerTab
          key={activeProject.id}
          projectId={activeProject.id}
          projectPath={activeProject.rootPath}
          isWideLayout={isWideForExplorer}
          initialFilePath={resolvedInitialExplorerFile}
          onClearInitialFile={handleClearInitialExplorerFile}
        />
      )}

      {activeProject && effectiveTab === 'git' && (
        <GitChangesTab
          key={activeProject.id}
          projectId={activeProject.id}
          projectPath={activeProject.rootPath}
          focusFile={gitFocusFile}
          onFocusFileConsumed={clearGitFocusFile}
          onOpenFileInExplorer={handleOpenFileFromGit}
        />
      )}

      {activeProject && shouldRenderTerminal && (
        <Suspense
          fallback={
            <div className="flex min-h-0 flex-1 items-center justify-center gap-2 bg-[var(--surface-canvas)] text-xs text-[var(--text-secondary)]">
              <Loader2 className="size-4 animate-spin" />
              <span>正在启动本地终端…</span>
            </div>
          }
        >
          <LazyTerminalWorkspaceTab
            key={`term-${activeProject.id}`}
            projectPath={activeProject.rootPath}
            visible={effectiveTab === 'terminal'}
          />
        </Suspense>
      )}

      {activeProject && isProjectPluginId(effectiveTab) && (
        <Suspense
          fallback={
            <div className="flex min-h-0 flex-1 items-center justify-center gap-2 bg-[var(--surface-canvas)] text-xs text-[var(--text-secondary)]">
              <Loader2 className="size-4 animate-spin" />
              <span>正在加载项目插件…</span>
            </div>
          }
        >
          {renderWorkbenchModule(effectiveTab, {
            activeProject,
            openAssistantWithPrompt: host.openAssistantWithPrompt,
            host
          })}
        </Suspense>
      )}
    </aside>
  )
}
