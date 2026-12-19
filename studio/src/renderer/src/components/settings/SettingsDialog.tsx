import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowDownToLine,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Cpu,
  Database,
  Download,
  ExternalLink,
  FolderOpen,
  History,
  Info,
  Palette,
  RefreshCw,
  RotateCcw,
  Scale,
  Sparkles,
  Terminal
} from 'lucide-react'
import type {
  AppSettings,
  EffortLevel,
  PermissionMode,
  ProviderId
} from '@aidevlib/agent-chat-engine'
import { CORE_PROVIDER_IDS } from '@shared/ipc-contract'
import {
  compareSemver,
  normalizeReleaseNotesBody,
  normalizeVersion
} from '@shared/changelog-utils'
import { getCliInstallGuide, getPlatformInstallCommand } from '@shared/cli-install-catalog'
import { useWorkbenchStore, type SettingsSection } from '@/store/workbench-store'
import { useUpdateStore } from '@/store/update-store'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { showToast } from '@/components/ui/toast'
import { PROVIDER_DISPLAY_NAMES, ProviderIcon } from '@/components/icons/ProviderIcons'
import {
  formatQuotaPlanLabel,
  isSubscribedQuotaVisible,
  QuotaWindowsList
} from '@/components/quota/SubscriptionQuotaDisplay'
import { StreamingMarkdown } from '@/components/markdown/StreamingMarkdown'
import {
  BrandLogo,
  WORKBENCH_BRAND_NAME,
  WORKBENCH_BRAND_SUBTITLE,
  WORKBENCH_VERSION
} from '@/components/brand/BrandLogo'
import { EffortSlider } from '@/components/composer/EffortSlider'
import { cn } from '@/lib/cn'

const SECTIONS: ReadonlyArray<{
  id: SettingsSection
  label: string
  icon: React.ComponentType<{ className?: string }>
}> = [
  { id: 'appearance', label: '外观与交互', icon: Palette },
  { id: 'providers', label: '本机 CLI 与模型', icon: Cpu },
  { id: 'data', label: '数据与隐私', icon: Database },
  { id: 'about', label: '关于与更新', icon: Info }
]

const SHORTCUTS_MAC = [
  { keys: '⌘N', label: '新建对话' },
  { keys: '⌘B', label: '展开 / 收起侧边栏' },
  { keys: '⌘,', label: '打开工作台设置' },
  { keys: '⌘K', label: '全局搜索对话' },
  { keys: '/', label: '唤起技能与 /team 协同' },
  { keys: '@', label: '引用当前工程文件或目录' }
] as const

const SHORTCUTS_OTHER = [
  { keys: 'Ctrl+N', label: '新建对话' },
  { keys: 'Ctrl+B', label: '展开 / 收起侧边栏' },
  { keys: 'Ctrl+,', label: '打开工作台设置' },
  { keys: 'Ctrl+K', label: '全局搜索对话' },
  { keys: '/', label: '唤起技能与 /team 协同' },
  { keys: '@', label: '引用当前工程文件或目录' }
] as const

function SegmentedOption<T extends string>({
  value,
  options,
  onChange
}: {
  value: T
  options: ReadonlyArray<{ value: T; label: string }>
  onChange: (next: T) => void
}): React.JSX.Element {
  return (
    <div className="inline-flex shrink-0 items-center gap-0.5 rounded-lg bg-[var(--surface-pill)] p-0.5">
      {options.map((opt) => {
        const active = value === opt.value
        return (
          <button
            key={opt.value}
            type="button"
            onClick={() => onChange(opt.value)}
            className={cn(
              'h-7 cursor-pointer rounded-md px-3 text-xs transition-[background-color,color] duration-120 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
              active
                ? 'bg-[var(--surface-elevated)] font-medium text-[var(--text-primary)] shadow-xs'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            )}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}

function CommandSnippetRow({
  label,
  command,
  copiedKey,
  copyId,
  onCopy
}: {
  label?: string
  command: string
  copiedKey: string | null
  copyId: string
  onCopy: (text: string, key: string) => void
}): React.JSX.Element {
  const isCopied = copiedKey === copyId
  return (
    <div className="flex flex-col gap-1">
      {label && <span className="text-[11px] text-[var(--text-tertiary)]">{label}</span>}
      <div className="flex items-center justify-between gap-2 rounded-lg bg-[var(--surface-canvas)]/85 px-2.5 py-1.5">
        <code className="min-w-0 flex-1 overflow-x-auto font-mono text-[11.5px] whitespace-nowrap text-[var(--text-primary)]">
          {command}
        </code>
        <button
          type="button"
          onClick={() => onCopy(command, copyId)}
          className={cn(
            'inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
            isCopied
              ? 'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
              : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
          )}
        >
          {isCopied ? <Check className="size-3" /> : <Copy className="size-3" />}
          <span>{isCopied ? '已复制' : '复制'}</span>
        </button>
      </div>
    </div>
  )
}

export function SettingsDialog(): React.JSX.Element {
  const open = useWorkbenchStore((s) => s.settingsOpen)
  const section = useWorkbenchStore((s) => s.settingsSection)
  const focusProvider = useWorkbenchStore((s) => s.settingsFocusProvider)
  const setOpen = useWorkbenchStore((s) => s.setSettingsOpen)
  const setSection = useWorkbenchStore((s) => s.setSettingsSection)
  const setFocusProvider = useWorkbenchStore((s) => s.setSettingsFocusProvider)
  const settings = useWorkbenchStore((s) => s.settings)
  const providers = useWorkbenchStore((s) => s.providers)
  const subscriptionQuotas = useWorkbenchStore((s) => s.subscriptionQuotas)
  const quotasLoading = useWorkbenchStore((s) => s.quotasLoading)
  const quotasLoadingProviderId = useWorkbenchStore((s) => s.quotasLoadingProviderId)
  const refreshSubscriptionQuotas = useWorkbenchStore((s) => s.refreshSubscriptionQuotas)
  const platform = useWorkbenchStore((s) => s.platform)
  const dataDir = useWorkbenchStore((s) => s.dataDir)
  const updateSettings = useWorkbenchStore((s) => s.updateSettings)
  const refreshProviders = useWorkbenchStore((s) => s.refreshProviders)
  const reopenOnboarding = useWorkbenchStore((s) => s.reopenOnboarding)

  const updateState = useUpdateStore((s) => s.state)
  const releaseNotes = useUpdateStore((s) => s.releaseNotes)
  const notesLoaded = useUpdateStore((s) => s.notesLoaded)
  const loadReleaseNotes = useUpdateStore((s) => s.loadReleaseNotes)
  const checkForUpdates = useUpdateStore((s) => s.checkForUpdates)
  const downloadUpdate = useUpdateStore((s) => s.downloadUpdate)
  const quitAndInstall = useUpdateStore((s) => s.quitAndInstall)
  const updateUpdaterPrefs = useUpdateStore((s) => s.updatePreferences)
  const openChangelog = useUpdateStore((s) => s.openChangelog)

  const hasActiveUpdate =
    updateState.status === 'downloaded' ||
    (updateState.status === 'available' &&
      Boolean(
        updateState.latestVersion &&
          compareSemver(updateState.latestVersion, updateState.currentVersion) > 0 &&
          updateState.ignoredVersion !== updateState.latestVersion
      ))

  useEffect(() => {
    if (open && section === 'about' && !notesLoaded) {
      void loadReleaseNotes(false)
    }
  }, [open, section, notesLoaded, loadReleaseNotes])

  useEffect(() => {
    if (open && section === 'providers') {
      void refreshSubscriptionQuotas()
    }
  }, [open, section, refreshSubscriptionQuotas])

  const latestReleaseEntry = releaseNotes[0] ?? null

  const activeUpdateNotesMarkdown = useMemo(() => {
    const latestVer = updateState.latestVersion ? normalizeVersion(updateState.latestVersion) : null
    const matchedEntry = latestVer
      ? releaseNotes.find((entry) => normalizeVersion(entry.version) === latestVer)
      : null
    const rawNotes = matchedEntry?.notesMarkdown?.trim() || updateState.latestReleaseNotes || ''
    return normalizeReleaseNotesBody(rawNotes)
  }, [releaseNotes, updateState.latestVersion, updateState.latestReleaseNotes])

  const shouldShowLatestReleaseSection = Boolean(
    latestReleaseEntry &&
      !(
        updateState.status === 'available' &&
        activeUpdateNotesMarkdown &&
        updateState.latestVersion &&
        normalizeVersion(latestReleaseEntry.version) === normalizeVersion(updateState.latestVersion)
      )
  )

  const handleCheckUpdates = async (): Promise<void> => {
    const next = await checkForUpdates()
    if (next.status === 'available' && next.latestVersion) {
      showToast(`发现新版本 v${next.latestVersion}`, 'info')
    } else if (next.status === 'not-available') {
      showToast(`当前已是最新版本 v${next.currentVersion}`, 'success')
    } else if (next.status === 'error' && next.errorMessage) {
      showToast(next.errorMessage, 'error')
    }
  }

  const handleDownloadOrOpenRelease = async (): Promise<void> => {
    if (!updateState.canAutoInstall) {
      await window.workbenchApi.openExternal(updateState.latestReleaseUrl ?? updateState.releasesUrl)
      return
    }
    const next = await downloadUpdate()
    if (next.status === 'error' && next.errorMessage) {
      showToast(next.errorMessage, 'error')
    }
  }

  const handleQuitAndInstall = async (): Promise<void> => {
    const res = await quitAndInstall()
    if (!res.ok) {
      showToast(res.error ?? '重启安装失败', 'error')
    }
  }

  const [probing, setProbing] = useState(false)
  const [probingProviderId, setProbingProviderId] = useState<ProviderId | null>(null)
  const [launchingTerminalFor, setLaunchingTerminalFor] = useState<ProviderId | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const expandedInstallId = focusProvider
  const setExpandedInstallId = setFocusProvider

  const providerRowRefs = useRef<Partial<Record<ProviderId, HTMLDivElement | null>>>({})
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const installedCount = useMemo(
    () => providers.filter((p) => p.installed).length,
    [providers]
  )
  const totalCount = providers.length > 0 ? providers.length : CORE_PROVIDER_IDS.length
  const defaultProviderProbe = useMemo(
    () => providers.find((p) => p.id === settings.defaultProvider) ?? null,
    [providers, settings.defaultProvider]
  )

  // Scroll focused CLI install guide into view when deep-linked from ModelPickerPopover
  useEffect(() => {
    if (!open || !focusProvider) return
    const timer = setTimeout(() => {
      providerRowRefs.current[focusProvider]?.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest'
      })
    }, 80)
    return () => clearTimeout(timer)
  }, [open, focusProvider])

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  const handleCopyText = (text: string, key: string, toastMessage = '已复制到剪贴板'): void => {
    void navigator.clipboard.writeText(text)
    setCopiedKey(key)
    showToast(toastMessage, 'success')
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => {
      setCopiedKey((current) => (current === key ? null : current))
    }, 1600)
  }

  const handleRefreshProviders = async (targetId?: ProviderId): Promise<void> => {
    if (probing) return
    setProbing(true)
    setProbingProviderId(targetId ?? null)
    try {
      await refreshProviders()
      void refreshSubscriptionQuotas({ forceRefresh: true, ...(targetId ? { providerId: targetId } : {}) })
      const latest = useWorkbenchStore.getState().providers
      if (targetId) {
        const probe = latest.find((p) => p.id === targetId)
        if (probe?.installed) {
          setExpandedInstallId(null)
          showToast(
            `已检测到 ${probe.name}${probe.version ? ` (${probe.version})` : ''}，现在可以直接使用`,
            'success'
          )
        } else {
          showToast(
            `暂未检测到 ${probe?.command ?? targetId}，安装完成后如未生效请重开工作台或确认 PATH`,
            'info'
          )
        }
      } else {
        const ready = latest.filter((p) => p.installed).length
        showToast(`探测完成：本机已就绪 ${ready} / ${latest.length} 个 CLI`, 'info')
      }
    } finally {
      setProbing(false)
      setProbingProviderId(null)
    }
  }

  const handleLaunchTerminalInstall = async (providerId: ProviderId): Promise<void> => {
    if (launchingTerminalFor) return
    setLaunchingTerminalFor(providerId)
    try {
      const result = await window.workbenchApi.launchCliInstallInTerminal(providerId)
      if (result.ok && result.launched) {
        showToast('已在系统终端启动安装命令，完成后请点击「重新检测」', 'success')
      } else if (result.command) {
        handleCopyText(
          result.command,
          `install:${providerId}`,
          '已复制安装命令到剪贴板，请粘贴到终端执行'
        )
      } else {
        showToast(result.error ?? '请按下方指引完成安装', 'info')
      }
    } catch (err) {
      const fallbackCmd = getPlatformInstallCommand(providerId, platform)
      if (fallbackCmd) {
        handleCopyText(
          fallbackCmd,
          `install:${providerId}`,
          '拉起终端失败，已为你复制安装命令，请在终端中粘贴执行'
        )
      } else {
        showToast(err instanceof Error ? err.message : '无法打开终端', 'error')
      }
    } finally {
      setLaunchingTerminalFor(null)
    }
  }

  const handleJumpToProviderInstall = (providerId: ProviderId): void => {
    setFocusProvider(providerId)
    requestAnimationFrame(() => {
      providerRowRefs.current[providerId]?.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest'
      })
    })
  }

  const isMac = platform === 'darwin'
  const shortcuts = isMac ? SHORTCUTS_MAC : SHORTCUTS_OTHER
  const platformLabel =
    platform === 'darwin'
      ? 'macOS (Apple Silicon / Intel)'
      : platform === 'win32'
        ? 'Windows'
        : `Linux (${platform})`

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {/* Strictly fixed-height Dialog, zero nested cards inside */}
      <DialogContent title="AiDevLib 设置" className="h-[min(84vh,600px)] w-[min(92vw,780px)]">
        <div className="flex min-h-0 flex-1">
          {/* Left borderless navigation rail with reserved BrandLogo anchor */}
          <aside className="flex w-[212px] shrink-0 flex-col border-r border-[var(--border-whisper)]">
            <button
              type="button"
              onClick={() => setSection('about')}
              data-settings-brand-slot
              className="group flex shrink-0 cursor-pointer items-center gap-2.5 border-b border-[var(--border-whisper)] px-3.5 py-3 text-left transition-colors hover:bg-[var(--surface-hover)]/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] focus-visible:ring-inset"
            >
              <BrandLogo size="md" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                    {WORKBENCH_BRAND_NAME}
                  </span>
                  <span className="shrink-0 font-mono text-[10px] text-[var(--text-tertiary)]">
                    {WORKBENCH_VERSION}
                  </span>
                </div>
                <div className="mt-0.5 truncate text-[11px] text-[var(--text-tertiary)] transition-colors group-hover:text-[var(--text-secondary)]">
                  {WORKBENCH_BRAND_SUBTITLE}
                </div>
              </div>
            </button>

            <nav className="flex flex-1 flex-col gap-0.5 p-2.5">
              {SECTIONS.map((item) => {
                const Icon = item.icon
                const active = section === item.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-settings-nav={item.id}
                    onClick={() => setSection(item.id)}
                    className={cn(
                      'flex h-9 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-left text-[13px] transition-[background-color,color] duration-120 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                      active
                        ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
                    )}
                  >
                    <Icon className="size-4 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {item.id === 'providers' && (
                      <span
                        className={cn(
                          'shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums',
                          installedCount === totalCount
                            ? 'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                            : 'bg-[var(--surface-pill)] text-[var(--text-tertiary)]'
                        )}
                      >
                        {installedCount}/{totalCount}
                      </span>
                    )}
                    {item.id === 'about' && hasActiveUpdate && (
                      <span
                        aria-label="有可用更新"
                        className="size-2 shrink-0 rounded-full bg-violet-500"
                      />
                    )}
                  </button>
                )
              })}
            </nav>
          </aside>

          {/* Right scrollable settings pane (flat divide-y sections, zero nested cards) */}
          <div className="thin-scroll min-h-0 flex-1 overflow-y-auto px-6 py-4">
            {section === 'appearance' && (
              <div className="flex flex-col divide-y divide-[var(--border-whisper)]">
                <div className="flex items-center justify-between gap-4 py-3.5 first:pt-0">
                  <div>
                    <div className="text-sm font-medium text-[var(--text-primary)]">主题外观</div>
                    <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
                      暖炭灰暗色与暖白浅色双主题
                    </div>
                  </div>
                  <SegmentedOption<AppSettings['theme']>
                    value={settings.theme}
                    options={[
                      { value: 'light', label: '浅色' },
                      { value: 'dark', label: '暗色' },
                      { value: 'system', label: '跟随系统' }
                    ]}
                    onChange={(theme) => void updateSettings({ theme })}
                  />
                </div>

                <div className="flex items-center justify-between gap-4 py-3.5">
                  <div>
                    <div className="text-sm font-medium text-[var(--text-primary)]">正文阅读字号</div>
                    <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
                      调整对话内容区阅读字号
                    </div>
                  </div>
                  <SegmentedOption<AppSettings['fontSize']>
                    value={settings.fontSize}
                    options={[
                      { value: 'default', label: '标准 15px' },
                      { value: 'comfortable', label: '舒适 16px' }
                    ]}
                    onChange={(fontSize) => void updateSettings({ fontSize })}
                  />
                </div>

                <div className="flex items-center justify-between gap-4 py-3.5">
                  <div>
                    <div className="text-sm font-medium text-[var(--text-primary)]">聊天区域宽度</div>
                    <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
                      调整对话内容与宽表格的展示宽度
                    </div>
                  </div>
                  <SegmentedOption<AppSettings['chatWidth']>
                    value={settings.chatWidth}
                    options={[
                      { value: 'standard', label: '标准' },
                      { value: 'wide', label: '宽屏' },
                      { value: 'full', label: '铺满' }
                    ]}
                    onChange={(chatWidth) => void updateSettings({ chatWidth })}
                  />
                </div>

                <div className="flex items-center justify-between gap-4 py-3.5">
                  <div>
                    <div className="text-sm font-medium text-[var(--text-primary)]">
                      输入框显示上下文用量
                    </div>
                    <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
                      在输入框右侧实时展示当前上下文窗口占用百分比与快捷清理入口
                    </div>
                  </div>
                  <SegmentedOption<'off' | 'on'>
                    value={settings.showContextUsage ? 'on' : 'off'}
                    options={[
                      { value: 'off', label: '关闭' },
                      { value: 'on', label: '开启' }
                    ]}
                    onChange={(v) => void updateSettings({ showContextUsage: v === 'on' })}
                  />
                </div>

                <div className="flex items-center justify-between gap-4 py-3.5">
                  <div>
                    <div className="text-sm font-medium text-[var(--text-primary)]">发送快捷键</div>
                    <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
                      均内置中文输入法防误发守卫
                    </div>
                  </div>
                  <SegmentedOption<AppSettings['sendKey']>
                    value={settings.sendKey}
                    options={[
                      { value: 'enter', label: 'Enter 发送' },
                      { value: 'mod-enter', label: isMac ? '⌘Enter 发送' : 'Ctrl+Enter' }
                    ]}
                    onChange={(sendKey) => void updateSettings({ sendKey })}
                  />
                </div>

                <div className="flex items-center justify-between gap-4 py-3.5">
                  <div>
                    <div className="text-sm font-medium text-[var(--text-primary)]">生成时发送新消息</div>
                    <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
                      可在输入框临时切换。不支持本轮补充的 Agent 默认排队。
                    </div>
                  </div>
                  <SegmentedOption<'next' | 'now'>
                    value={settings.queueFollowUps === false ? 'now' : 'next'}
                    options={[
                      { value: 'next', label: '下轮发送' },
                      { value: 'now', label: '立即发送' }
                    ]}
                    onChange={(mode) => void updateSettings({ queueFollowUps: mode === 'next' })}
                  />
                </div>

                <div className="flex items-center justify-between gap-4 py-3.5">
                  <div>
                    <div className="text-sm font-medium text-[var(--text-primary)]">
                      目录显示隐藏与忽略项
                    </div>
                    <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
                      控制右侧文件树是否展示 .git、node_modules 等忽略目录
                    </div>
                  </div>
                  <SegmentedOption<'hide' | 'show'>
                    value={settings.showHiddenFiles ? 'show' : 'hide'}
                    options={[
                      { value: 'hide', label: '隐藏' },
                      { value: 'show', label: '显示' }
                    ]}
                    onChange={(v) => void updateSettings({ showHiddenFiles: v === 'show' })}
                  />
                </div>

                <div className="flex items-center justify-between gap-4 py-3.5">
                  <div>
                    <div className="text-sm font-medium text-[var(--text-primary)]">
                      代码预览默认自动换行
                    </div>
                    <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
                      在右侧查看源码文件时默认开启或关闭自动折行
                    </div>
                  </div>
                  <SegmentedOption<'off' | 'on'>
                    value={settings.codeWordWrap ? 'on' : 'off'}
                    options={[
                      { value: 'off', label: '关闭' },
                      { value: 'on', label: '开启' }
                    ]}
                    onChange={(v) => void updateSettings({ codeWordWrap: v === 'on' })}
                  />
                </div>
              </div>
            )}

            {section === 'providers' && (
              <div className="flex flex-col gap-5">
                {/* Global default fallback */}
                <div className="flex flex-col gap-3 border-b border-[var(--border-whisper)] pb-5">
                  <div>
                    <div className="text-sm font-medium text-[var(--text-primary)]">
                      新工程兜底默认供应商
                    </div>
                    <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
                      每个工程首次使用后会自动记住你上次选的供应商、模型与推理强度
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {CORE_PROVIDER_IDS.map((pid: ProviderId) => {
                      const active = settings.defaultProvider === pid
                      const probe = providers.find((p) => p.id === pid)
                      const installed = probe?.installed ?? false
                      return (
                        <button
                          key={pid}
                          type="button"
                          onClick={() => void updateSettings({ defaultProvider: pid })}
                          className={cn(
                            'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs transition-[background-color,color,opacity] duration-120 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                            active
                              ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                              : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]',
                            !installed && !active && 'opacity-65'
                          )}
                        >
                          <ProviderIcon provider={pid} className="size-3.5" />
                          <span>{PROVIDER_DISPLAY_NAMES[pid]}</span>
                          <span
                            aria-hidden="true"
                            className={cn(
                              'size-1.5 rounded-full',
                              installed ? 'bg-emerald-500' : 'bg-[var(--text-tertiary)]/40'
                            )}
                          />
                        </button>
                      )
                    })}
                  </div>

                  {defaultProviderProbe && !defaultProviderProbe.installed && (
                    <div className="flex items-center justify-between gap-2 rounded-xl bg-amber-500/[0.07] px-3 py-2 text-xs text-amber-800 dark:bg-amber-500/[0.12] dark:text-amber-200">
                      <span>
                        当前默认供应商 <strong>{defaultProviderProbe.name}</strong> 尚未在本机安装
                      </span>
                      <button
                        type="button"
                        onClick={() => handleJumpToProviderInstall(defaultProviderProbe.id)}
                        className="shrink-0 cursor-pointer font-medium underline underline-offset-2 hover:opacity-80"
                      >
                        查看安装引导
                      </button>
                    </div>
                  )}

                  <div className="pt-1.5">
                    <EffortSlider
                      label="默认推理强度"
                      value={settings.defaultEffort ?? 'high'}
                      onChange={(defaultEffort: EffortLevel) => void updateSettings({ defaultEffort })}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-4 pt-1.5">
                    <div>
                      <div className="text-sm font-medium text-[var(--text-primary)]">
                        默认执行权限
                      </div>
                      <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
                        新工程与通用对话的初始权限档位；聊天栏切换「全部权限」仅作用于当前对话
                      </div>
                    </div>
                    <SegmentedOption<PermissionMode>
                      value={settings.defaultPermissionMode ?? 'auto'}
                      options={[
                        { value: 'read_only', label: '只读' },
                        { value: 'auto', label: '自动' },
                        { value: 'full_access', label: '全部权限' }
                      ]}
                      onChange={(defaultPermissionMode) =>
                        void updateSettings({ defaultPermissionMode })
                      }
                    />
                  </div>
                </div>

                {/* Detected & installable local CLIs list */}
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-[var(--text-primary)]">
                        本机 Agent CLI 探测与安装
                      </span>
                      <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
                        已就绪 {installedCount} · 未安装 {Math.max(0, totalCount - installedCount)}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={quotasLoading}
                        onClick={() => void refreshSubscriptionQuotas({ forceRefresh: true })}
                      >
                        <RefreshCw
                          className={cn(
                            'size-3.5',
                            quotasLoading && !quotasLoadingProviderId && 'animate-spin'
                          )}
                        />
                        刷新额度
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={probing}
                        onClick={() => void handleRefreshProviders()}
                      >
                        <RefreshCw className={cn('size-3.5', probing && !probingProviderId && 'animate-spin')} />
                        重新探测
                      </Button>
                    </div>
                  </div>

                  <div className="flex flex-col divide-y divide-[var(--border-whisper)]">
                    {providers.map((probe) => {
                      const guide = getCliInstallGuide(probe.id)
                      const platformCommand = getPlatformInstallCommand(probe.id, platform)
                      const isExpanded = !probe.installed && expandedInstallId === probe.id
                      const isProbingThis = probing && probingProviderId === probe.id
                      const quota = subscriptionQuotas[probe.id]
                      const showSubscribedQuota = probe.installed && isSubscribedQuotaVisible(quota)
                      const planLabel = showSubscribedQuota
                        ? formatQuotaPlanLabel(quota.planType)
                        : null
                      const isRefreshingThisQuota =
                        quotasLoading &&
                        (quotasLoadingProviderId === probe.id || quotasLoadingProviderId === null)

                      return (
                        <div
                          key={probe.id}
                          ref={(el) => {
                            providerRowRefs.current[probe.id] = el
                          }}
                          data-settings-cli-row={probe.id}
                          className="py-2.5"
                        >
                          <div className="flex items-center justify-between gap-3">
                            <div
                              role={!probe.installed ? 'button' : undefined}
                              tabIndex={!probe.installed ? 0 : undefined}
                              onClick={() => {
                                if (!probe.installed) {
                                  setExpandedInstallId(expandedInstallId === probe.id ? null : probe.id)
                                }
                              }}
                              onKeyDown={(e) => {
                                if (!probe.installed && (e.key === 'Enter' || e.key === ' ')) {
                                  e.preventDefault()
                                  setExpandedInstallId(expandedInstallId === probe.id ? null : probe.id)
                                }
                              }}
                              className={cn(
                                'flex min-w-0 flex-1 items-center gap-2.5 rounded-lg py-0.5 text-left',
                                !probe.installed &&
                                  'cursor-pointer transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]'
                              )}
                            >
                              <ProviderIcon provider={probe.id} className="size-4 shrink-0" />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2 text-[13px] font-medium text-[var(--text-primary)]">
                                  <span>{probe.name}</span>
                                  <span className="font-mono text-[11px] font-normal text-[var(--text-tertiary)]">
                                    {probe.installed && probe.version
                                      ? probe.version
                                      : probe.command}
                                  </span>
                                  {planLabel && (
                                    <span className="rounded bg-[var(--surface-pill)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                                      {planLabel}
                                    </span>
                                  )}
                                </div>
                                <div className="truncate font-mono text-[11px] text-[var(--text-tertiary)]">
                                  {probe.installed
                                    ? probe.executablePath
                                    : (platformCommand ?? guide.installNote)}
                                </div>
                              </div>
                            </div>

                            {probe.installed ? (
                              <div className="flex shrink-0 items-center gap-1.5">
                                {showSubscribedQuota && (
                                  <button
                                    type="button"
                                    title={`刷新 ${probe.name} 订阅额度`}
                                    disabled={quotasLoading}
                                    onClick={() =>
                                      void refreshSubscriptionQuotas({
                                        forceRefresh: true,
                                        providerId: probe.id
                                      })
                                    }
                                    className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-tertiary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                                  >
                                    <RefreshCw
                                      className={cn(
                                        'size-3',
                                        isRefreshingThisQuota && 'animate-spin'
                                      )}
                                    />
                                  </button>
                                )}
                                {probe.executablePath && (
                                  <button
                                    type="button"
                                    title="复制可执行文件路径"
                                    onClick={() =>
                                      handleCopyText(
                                        probe.executablePath!,
                                        `path:${probe.id}`,
                                        `已复制 ${probe.name} 路径`
                                      )
                                    }
                                    className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-tertiary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                                  >
                                    {copiedKey === `path:${probe.id}` ? (
                                      <Check className="size-3 text-emerald-500" />
                                    ) : (
                                      <Copy className="size-3" />
                                    )}
                                  </button>
                                )}
                                <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                                  <CheckCircle2 className="size-3.5" />
                                  已就绪
                                </span>
                              </div>
                            ) : (
                              <button
                                type="button"
                                data-cli-install-toggle={probe.id}
                                aria-expanded={isExpanded}
                                onClick={() =>
                                  setExpandedInstallId(expandedInstallId === probe.id ? null : probe.id)
                                }
                                className={cn(
                                  'inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                                  isExpanded
                                    ? 'bg-amber-500/18 text-amber-800 dark:bg-amber-500/24 dark:text-amber-200'
                                    : 'bg-[var(--surface-pill)] text-[var(--text-primary)] hover:bg-[var(--surface-active)]'
                                )}
                              >
                                <Download className="size-3" />
                                <span>{isExpanded ? '收起指引' : '点击安装'}</span>
                                <ChevronDown
                                  className={cn(
                                    'size-3 transition-transform duration-150',
                                    isExpanded && 'rotate-180'
                                  )}
                                />
                              </button>
                            )}
                          </div>

                          {showSubscribedQuota && quota && (
                            <div
                              data-settings-cli-quota={probe.id}
                              className="mt-2 ml-6.5 rounded-lg border border-[var(--border-whisper)] bg-[var(--surface-canvas)]/70 px-2.5 py-2"
                            >
                              {quota.status === 'ok' ? (
                                <QuotaWindowsList windows={quota.windows} />
                              ) : (
                                <div className="flex items-center justify-between gap-2 text-[11.5px] text-[var(--text-tertiary)]">
                                  <span className="truncate">{quota.error ?? '暂时无法获取额度'}</span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void refreshSubscriptionQuotas({
                                        forceRefresh: true,
                                        providerId: probe.id
                                      })
                                    }
                                    className="shrink-0 cursor-pointer font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                  >
                                    重试
                                  </button>
                                </div>
                              )}
                            </div>
                          )}

                          {/* Borderless full-bleed inline install guide (zero nested card!) */}
                          {isExpanded && (
                            <div
                              data-cli-install-panel={probe.id}
                              className="mt-2.5 -mx-6 -mb-2.5 border-t border-[var(--border-whisper)] bg-amber-500/[0.05] px-6 py-3.5 dark:bg-amber-500/[0.09]"
                            >
                              <div className="text-xs font-medium text-[var(--text-primary)]">
                                {guide.tagline}
                              </div>
                              <div className="mt-0.5 text-[11.5px] text-[var(--text-secondary)]">
                                环境要求：{guide.prerequisites}
                              </div>

                              <div className="mt-3 flex flex-col gap-2.5">
                                {platformCommand ? (
                                  <CommandSnippetRow
                                    label="1. 安装命令"
                                    command={platformCommand}
                                    copiedKey={copiedKey}
                                    copyId={`install:${probe.id}`}
                                    onCopy={(cmd, key) => handleCopyText(cmd, key, '已复制安装命令')}
                                  />
                                ) : (
                                  <div className="text-xs leading-relaxed text-[var(--text-secondary)]">
                                    1. {guide.installNote}
                                  </div>
                                )}

                                {guide.altInstallCommand && (
                                  <CommandSnippetRow
                                    label={`备选方式 · ${guide.altInstallCommand.label}`}
                                    command={guide.altInstallCommand.command}
                                    copiedKey={copiedKey}
                                    copyId={`alt:${probe.id}`}
                                    onCopy={(cmd, key) => handleCopyText(cmd, key, '已复制备选安装命令')}
                                  />
                                )}

                                {guide.loginCommand && (
                                  <CommandSnippetRow
                                    label="2. 首次本机登录认证"
                                    command={guide.loginCommand}
                                    copiedKey={copiedKey}
                                    copyId={`login:${probe.id}`}
                                    onCopy={(cmd, key) => handleCopyText(cmd, key, '已复制登录命令')}
                                  />
                                )}
                              </div>

                              {platformCommand && (
                                <p className="mt-2 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                                  {guide.installNote}
                                </p>
                              )}

                              <div className="mt-3 flex flex-wrap items-center gap-2">
                                {platformCommand && (
                                  <Button
                                    size="sm"
                                    variant="primary"
                                    disabled={launchingTerminalFor === probe.id}
                                    onClick={() => void handleLaunchTerminalInstall(probe.id)}
                                  >
                                    <Terminal className="size-3.5" />
                                    {launchingTerminalFor === probe.id
                                      ? '正在打开终端…'
                                      : '在终端中安装'}
                                  </Button>
                                )}
                                <Button
                                  size="sm"
                                  variant="soft"
                                  onClick={() => void window.workbenchApi.openExternal(guide.docsUrl)}
                                >
                                  <ExternalLink className="size-3.5" />
                                  官方安装文档
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={probing}
                                  onClick={() => void handleRefreshProviders(probe.id)}
                                >
                                  <RefreshCw className={cn('size-3.5', isProbingThis && 'animate-spin')} />
                                  安装完成 · 重新检测
                                </Button>
                              </div>
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>
              </div>
            )}

            {section === 'data' && (
              <div className="flex flex-col divide-y divide-[var(--border-whisper)]">
                <div className="flex items-center justify-between gap-4 py-3.5 first:pt-0">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-[var(--text-primary)]">本地数据目录</div>
                    <div className="mt-0.5 truncate font-mono text-xs text-[var(--text-secondary)]">
                      {dataDir}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        dataDir && handleCopyText(dataDir, 'dataDir', '已复制本地数据目录路径')
                      }
                    >
                      {copiedKey === 'dataDir' ? (
                        <Check className="size-3.5 text-emerald-500" />
                      ) : (
                        <Copy className="size-3.5" />
                      )}
                      {copiedKey === 'dataDir' ? '已复制' : '复制'}
                    </Button>
                    <Button
                      size="sm"
                      variant="soft"
                      onClick={() => dataDir && void window.workbenchApi.openInFinder(dataDir)}
                    >
                      <FolderOpen className="size-3.5" />
                      打开目录
                    </Button>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-4 py-3.5">
                  <div>
                    <div className="text-sm font-medium text-[var(--text-primary)]">运行环境</div>
                    <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
                      {platformLabel} · 本地 SQLite (WAL) 存储 · 已就绪 {installedCount}/{totalCount} 个 CLI
                    </div>
                  </div>
                </div>

                <div className="py-3.5">
                  <div className="text-sm font-medium text-[var(--text-primary)]">隐私与订阅复用</div>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                    所有工程配置、对话历史、看板进度与偏好均保存在本机 SQLite（WAL）数据库中。工作台直接调用你本机已登录的 Agent CLI，零云端账号登录、零遥测上报、零隐式 Worktree 创建。
                  </p>
                </div>
              </div>
            )}

            {section === 'about' && (
              <div className="flex flex-col divide-y divide-[var(--border-whisper)]">
                {/* Clean product identity header */}
                <div className="flex items-center justify-between gap-4 pb-4">
                  <div className="flex min-w-0 items-center gap-3.5">
                    <BrandLogo size="lg" />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-base font-semibold tracking-tight text-[var(--text-primary)]">
                          {WORKBENCH_BRAND_NAME}
                        </span>
                        <span className="rounded-md bg-[var(--surface-pill)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--text-secondary)]">
                          v{updateState.currentVersion}
                        </span>
                        <span className="inline-flex items-center gap-1 rounded-md bg-[var(--surface-pill)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]">
                          <Scale className="size-3 text-[var(--text-tertiary)]" />
                          {updateState.license}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-[var(--text-secondary)]">
                        多 Agent CLI 本地协作与看板同步工作台
                      </p>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="ghost"
                      data-open-changelog-btn
                      onClick={() => openChangelog(updateState.latestVersion ?? updateState.currentVersion)}
                    >
                      <History className="size-3.5" />
                      更新日志
                    </Button>
                    <Button
                      size="sm"
                      variant="soft"
                      data-check-update-btn
                      disabled={
                        updateState.status === 'checking' || updateState.status === 'downloading'
                      }
                      onClick={() => void handleCheckUpdates()}
                    >
                      <RefreshCw
                        className={cn(
                          'size-3.5',
                          updateState.status === 'checking' && 'animate-spin'
                        )}
                      />
                      检查更新
                    </Button>
                  </div>
                </div>

                {/* Live update status section */}
                {updateState.status === 'available' && updateState.latestVersion && (
                  <div className="py-3.5">
                    <div className="flex flex-col gap-2.5 rounded-xl border border-[var(--border-whisper)] bg-[var(--surface-hover)]/70 px-4 py-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
                          <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                            <Sparkles className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                            <span>发现新版本</span>
                          </span>
                          <span className="rounded-md bg-[var(--surface-active)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--text-primary)]">
                            v{updateState.latestVersion}
                          </span>
                          {updateState.latestPublishedAt && (
                            <span className="text-[var(--text-tertiary)] tabular-nums">
                              · {updateState.latestPublishedAt}
                            </span>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => openChangelog(updateState.latestVersion)}
                          >
                            查看完整日志
                          </Button>
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() => void handleDownloadOrOpenRelease()}
                          >
                            {updateState.canAutoInstall ? (
                              <>
                                <ArrowDownToLine className="size-3.5" />
                                下载更新
                              </>
                            ) : (
                              <>
                                <ExternalLink className="size-3.5" />
                                前往下载
                              </>
                            )}
                          </Button>
                        </div>
                      </div>
                      {updateState.autoInstallHint && (
                        <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                          {updateState.autoInstallHint}
                        </p>
                      )}
                      {activeUpdateNotesMarkdown && (
                        <div className="thin-scroll max-h-40 overflow-y-auto border-t border-[var(--border-whisper)] pt-2.5 pr-2">
                          <StreamingMarkdown
                            content={activeUpdateNotesMarkdown}
                            streaming={false}
                            className="wb-prose-compact text-[var(--text-secondary)]"
                          />
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {updateState.status === 'downloading' && updateState.progress && (
                  <div className="flex flex-col gap-2.5 py-3.5">
                    <div className="flex items-center justify-between text-xs text-[var(--text-primary)]">
                      <span className="font-medium">
                        正在下载新版本 v{updateState.latestVersion}…
                      </span>
                      <span className="font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                        {Math.round(updateState.progress.percent)}%
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-active)]">
                      <div
                        className="h-full rounded-full bg-[var(--primary-bg)] transition-[width] duration-150"
                        style={{
                          width: `${Math.max(4, Math.min(100, updateState.progress.percent))}%`
                        }}
                      />
                    </div>
                  </div>
                )}

                {updateState.status === 'downloaded' && (
                  <div className="py-3">
                    <div className="flex items-center justify-between gap-3 rounded-xl bg-emerald-500/[0.08] px-3.5 py-3 dark:bg-emerald-500/[0.14]">
                      <div className="flex items-center gap-2 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                        <CheckCircle2 className="size-4 shrink-0" />
                        <span>
                          新版本 v{updateState.latestVersion} 已下载就绪，重启应用即可自动安装
                        </span>
                      </div>
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() => void handleQuitAndInstall()}
                      >
                        <RotateCcw className="size-3.5" />
                        立即重启并更新
                      </Button>
                    </div>
                  </div>
                )}

                {updateState.status === 'error' && updateState.errorMessage && (
                  <div className="py-3">
                    <div className="flex items-center justify-between gap-3 rounded-xl bg-amber-500/[0.08] px-3.5 py-3 dark:bg-amber-500/[0.14]">
                      <div className="flex min-w-0 items-center gap-2 text-xs text-amber-700 dark:text-amber-300">
                        <AlertCircle className="size-3.5 shrink-0" />
                        <span className="truncate">{updateState.errorMessage}</span>
                      </div>
                      <Button size="sm" variant="ghost" onClick={() => void handleCheckUpdates()}>
                        重试
                      </Button>
                    </div>
                  </div>
                )}

                {/* Auto-check toggle row */}
                <div className="flex items-center justify-between gap-4 py-3.5">
                  <div>
                    <div className="text-sm font-medium text-[var(--text-primary)]">
                      启动时自动检查更新
                    </div>
                    <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
                      {updateState.status === 'not-available'
                        ? `当前已是最新版本 v${updateState.currentVersion}`
                        : updateState.checkedAt
                          ? `上次检查：${new Date(updateState.checkedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`
                          : '基于 GitHub Releases 检查正式版本与更新日志'}
                    </div>
                  </div>
                  <SegmentedOption<'on' | 'off'>
                    value={updateState.autoCheckEnabled ? 'on' : 'off'}
                    options={[
                      { value: 'on', label: '开启' },
                      { value: 'off', label: '关闭' }
                    ]}
                    onChange={(v) => void updateUpdaterPrefs({ autoCheckEnabled: v === 'on' })}
                  />
                </div>

                {/* Inline latest changelog preview (omitted when the same version is already expanded above) */}
                {shouldShowLatestReleaseSection && latestReleaseEntry && (
                  <div className="py-4">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium text-[var(--text-primary)]">
                          最近更新日志
                        </span>
                        <span className="rounded-md bg-[var(--surface-pill)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]">
                          {latestReleaseEntry.tagName}
                        </span>
                        {latestReleaseEntry.publishedAt && (
                          <span className="text-[11px] text-[var(--text-tertiary)] tabular-nums">
                            {latestReleaseEntry.publishedAt}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => openChangelog(latestReleaseEntry.version)}
                        className="cursor-pointer text-xs text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
                      >
                        查看全部版本 →
                      </button>
                    </div>
                    <div className="relative mt-2.5 max-h-36 overflow-hidden">
                      <StreamingMarkdown
                        content={normalizeReleaseNotesBody(latestReleaseEntry.notesMarkdown)}
                        streaming={false}
                        className="wb-prose-compact text-[var(--text-secondary)]"
                      />
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-[var(--surface-elevated)] to-transparent"
                      />
                    </div>
                  </div>
                )}

                {/* Keyboard Shortcuts Cheatsheet */}
                <div className="py-4">
                  <div className="text-sm font-medium text-[var(--text-primary)]">常用快捷键</div>
                  <div className="mt-2.5 grid grid-cols-2 gap-x-6 gap-y-2">
                    {shortcuts.map((item) => (
                      <div
                        key={item.keys}
                        className="flex items-center justify-between gap-2 py-1 text-xs"
                      >
                        <span className="text-[var(--text-secondary)]">{item.label}</span>
                        <kbd className="rounded-md bg-[var(--surface-pill)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-primary)]">
                          {item.keys}
                        </kbd>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Open-source license & runtime summary */}
                <div className="flex items-center justify-between gap-4 pt-4 pb-2">
                  <div>
                    <div className="text-sm font-medium text-[var(--text-primary)]">
                      开源协议与运行状态
                    </div>
                    <p className="mt-1 text-xs text-[var(--text-secondary)]">
                      Apache-2.0 开源协议 · {platformLabel} · 已就绪 {installedCount}/{totalCount} 个本机 CLI
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void window.workbenchApi.openExternal(updateState.repoUrl)}
                    >
                      <ExternalLink className="size-3.5" />
                      GitHub
                    </Button>
                    <Button size="sm" variant="soft" onClick={reopenOnboarding}>
                      重新查看引导
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
