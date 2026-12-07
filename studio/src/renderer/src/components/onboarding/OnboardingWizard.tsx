import { useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Download,
  ExternalLink,
  FolderGit2,
  FolderPlus,
  Layers,
  Lock,
  Monitor,
  Moon,
  RefreshCw,
  Sun,
  Terminal,
  Users
} from 'lucide-react'
import type { AppSettings, ProviderId } from '@aidevlib/agent-chat-engine'
import { getCliInstallGuide, getPlatformInstallCommand } from '@shared/cli-install-catalog'
import { useWorkbenchStore } from '@/store/workbench-store'
import { BrandLogo, WORKBENCH_BRAND_NAME } from '@/components/brand/BrandLogo'
import { ProviderIcon } from '@/components/icons/ProviderIcons'
import { Button } from '@/components/ui/button'
import { showToast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'

type WizardStep = 'welcome' | 'cli' | 'project'

const STEPS: ReadonlyArray<{ id: WizardStep; num: number; label: string }> = [
  { id: 'welcome', num: 1, label: '外观' },
  { id: 'cli', num: 2, label: '本机 CLI' },
  { id: 'project', num: 3, label: '添加工程' }
]

const THEME_CHOICES: ReadonlyArray<{
  value: AppSettings['theme']
  label: string
  icon: React.ComponentType<{ className?: string }>
}> = [
  { value: 'light', label: '浅色', icon: Sun },
  { value: 'dark', label: '暗色', icon: Moon },
  { value: 'system', label: '跟随系统', icon: Monitor }
]

export function OnboardingWizard(): React.JSX.Element | null {
  const open = useWorkbenchStore((s) => s.onboardingOpen)
  const settings = useWorkbenchStore((s) => s.settings)
  const providers = useWorkbenchStore((s) => s.providers)
  const projects = useWorkbenchStore((s) => s.projects)
  const platform = useWorkbenchStore((s) => s.platform)
  const updateSettings = useWorkbenchStore((s) => s.updateSettings)
  const refreshProviders = useWorkbenchStore((s) => s.refreshProviders)
  const addProjectByDialog = useWorkbenchStore((s) => s.addProjectByDialog)
  const completeOnboarding = useWorkbenchStore((s) => s.completeOnboarding)

  const [step, setStep] = useState<WizardStep>('welcome')
  const [expandedInstallId, setExpandedInstallId] = useState<ProviderId | null>(null)
  const [probing, setProbing] = useState(false)
  const [launchingFor, setLaunchingFor] = useState<ProviderId | null>(null)
  const [pickingFolder, setPickingFolder] = useState(false)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const installedCount = useMemo(
    () => providers.filter((p) => p.installed).length,
    [providers]
  )

  if (!open) return null

  const handleCopy = (text: string, key: string, msg = '已复制到剪贴板'): void => {
    void navigator.clipboard.writeText(text)
    setCopiedKey(key)
    showToast(msg, 'success')
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => {
      setCopiedKey((curr) => (curr === key ? null : curr))
    }, 1600)
  }

  const handleRefreshProviders = async (targetId?: ProviderId): Promise<void> => {
    if (probing) return
    setProbing(true)
    try {
      await refreshProviders()
      const latest = useWorkbenchStore.getState().providers
      const readyList = latest.filter((p) => p.installed)
      if (targetId) {
        const probe = latest.find((p) => p.id === targetId)
        if (probe?.installed) {
          setExpandedInstallId(null)
          void updateSettings({ defaultProvider: probe.id })
          showToast(`已检测到 ${probe.name} 并设为默认供应商`, 'success')
        } else {
          showToast(`暂未检测到 ${probe?.command ?? targetId}，安装完成后可再次点击检测`, 'info')
        }
      } else {
        if (readyList.length > 0 && !readyList.some((p) => p.id === settings.defaultProvider)) {
          void updateSettings({ defaultProvider: readyList[0]!.id })
        }
        showToast(`探测完成：本机已就绪 ${readyList.length} / ${latest.length} 个 CLI`, 'info')
      }
    } finally {
      setProbing(false)
    }
  }

  const handleLaunchTerminalInstall = async (providerId: ProviderId): Promise<void> => {
    if (launchingFor) return
    setLaunchingFor(providerId)
    try {
      const res = await window.workbenchApi.launchCliInstallInTerminal(providerId)
      if (res.ok && res.launched) {
        showToast('已在系统终端启动安装命令，完成后请点击「重新检测」', 'success')
      } else if (res.command) {
        handleCopy(res.command, `cmd:${providerId}`, '已复制安装命令，请在终端中粘贴执行')
      } else {
        showToast(res.error ?? '请按指引完成安装', 'info')
      }
    } catch {
      const cmd = getPlatformInstallCommand(providerId, platform)
      if (cmd) {
        handleCopy(cmd, `cmd:${providerId}`, '已复制安装命令，请在终端中粘贴执行')
      }
    } finally {
      setLaunchingFor(null)
    }
  }

  const handlePickProject = async (): Promise<void> => {
    if (pickingFolder) return
    setPickingFolder(true)
    try {
      const added = await addProjectByDialog({ createThread: false })
      if (added) {
        showToast(`已添加工程「${added.name}」`, 'success')
      }
    } finally {
      setPickingFolder(false)
    }
  }

  const handleFinish = (): void => {
    setStep('welcome')
    setExpandedInstallId(null)
    completeOnboarding()
  }

  return (
    <div
      data-onboarding-wizard
      role="dialog"
      aria-modal="true"
      aria-label={`${WORKBENCH_BRAND_NAME} 首次使用引导`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--surface-canvas)]/95 p-4 backdrop-blur-sm"
    >
      {/* Single strictly fixed-height surface container (zero nested cards inside) */}
      <div className="flex h-[min(86vh,584px)] w-[min(94vw,656px)] flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] shadow-[var(--shadow-popover)]">
        {/* Top slim progress bar */}
        <header className="flex h-13 shrink-0 items-center justify-between gap-4 border-b border-[var(--border-whisper)] px-6">
          <div className="flex items-center gap-2">
            <BrandLogo size="xs" />
            <span className="text-[13px] font-semibold text-[var(--text-primary)]">
              {WORKBENCH_BRAND_NAME} 初始化
            </span>
          </div>

          <div className="flex items-center gap-1">
            {STEPS.map((s) => {
              const active = s.id === step
              const stepIdx = STEPS.findIndex((item) => item.id === step)
              const done = STEPS.findIndex((item) => item.id === s.id) < stepIdx
              return (
                <button
                  key={s.id}
                  type="button"
                  data-onboarding-step-tab={s.id}
                  onClick={() => setStep(s.id)}
                  className={cn(
                    'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                    active
                      ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                      : 'text-[var(--text-tertiary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-secondary)]'
                  )}
                >
                  <span
                    className={cn(
                      'inline-flex size-4 items-center justify-center rounded-full font-mono text-[10px]',
                      done
                        ? 'bg-emerald-500/15 text-emerald-600 dark:bg-emerald-500/22 dark:text-emerald-300'
                        : active
                          ? 'bg-[var(--text-primary)] text-[var(--surface-canvas)]'
                          : 'bg-[var(--surface-pill)] text-[var(--text-tertiary)]'
                    )}
                  >
                    {done ? <Check className="size-2.5" strokeWidth={2.5} /> : s.num}
                  </span>
                  <span>{s.label}</span>
                </button>
              )
            })}
          </div>
        </header>

        {/* Scrollable body */}
        <div className="thin-scroll min-h-0 flex-1 overflow-y-auto px-6 py-5">
          {step === 'welcome' && (
            <div className="flex flex-col divide-y divide-[var(--border-whisper)]">
              <div className="flex items-center gap-4 pb-5">
                <BrandLogo size="lg" />
                <div className="min-w-0 flex-1">
                  <h1 className="text-lg font-semibold tracking-tight text-[var(--text-primary)]">
                    欢迎使用 {WORKBENCH_BRAND_NAME}
                  </h1>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                    多 Agent CLI 本地协作桌面工作台。花 30 秒确认外观与本机 CLI，即可开始对话、/team 协同与看板推进。
                  </p>
                </div>
              </div>

              {/* Quick Theme Switcher */}
              <div className="flex items-center justify-between gap-4 py-4">
                <div>
                  <div className="text-sm font-medium text-[var(--text-primary)]">选择界面外观</div>
                  <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
                    可随时在设置中切换浅色、暗色或跟随系统
                  </div>
                </div>
                <div className="inline-flex shrink-0 items-center gap-0.5 rounded-lg bg-[var(--surface-pill)] p-0.5">
                  {THEME_CHOICES.map((choice) => {
                    const Icon = choice.icon
                    const active = settings.theme === choice.value
                    return (
                      <button
                        key={choice.value}
                        type="button"
                        onClick={() => void updateSettings({ theme: choice.value })}
                        className={cn(
                          'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs transition-[background-color,color] duration-120 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                          active
                            ? 'bg-[var(--surface-elevated)] font-medium text-[var(--text-primary)] shadow-xs'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        )}
                      >
                        <Icon className="size-3.5" />
                        <span>{choice.label}</span>
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* Flat 3-feature overview */}
              <div className="flex flex-col gap-3 pt-4">
                <div className="flex items-start gap-3">
                  <Terminal className="mt-0.5 size-4 shrink-0 text-[var(--text-secondary)]" />
                  <div>
                    <div className="text-[13px] font-medium text-[var(--text-primary)]">
                      直连本机已登录 Agent CLI
                    </div>
                    <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                      支持 Antigravity、Claude Code、Codex、Cursor、OpenCode 与 Kimi，复用已有订阅无需重填 Key。
                    </p>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <Users className="mt-0.5 size-4 shrink-0 text-violet-600 dark:text-violet-400" />
                  <div>
                    <div className="text-[13px] font-medium text-[var(--text-primary)]">
                      /team 多工种编排 + 实时看板同步
                    </div>
                    <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                      强脑一次规划 + 0-Token 本地确定性门禁，步骤状态与交付 Diff 实时同步到看板。
                    </p>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <Lock className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  <div>
                    <div className="text-[13px] font-medium text-[var(--text-primary)]">
                      100% 本地优先，隐私可控
                    </div>
                    <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                      工程索引、对话与计划均保存在本机 SQLite（WAL），零云端账号、零遥测上报。
                    </p>
                  </div>
                </div>
              </div>
            </div>
          )}

          {step === 'cli' && (
            <div className="flex flex-col gap-3">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-[var(--text-primary)]">
                    检测本机 Agent CLI
                  </h2>
                  <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                    {installedCount > 0
                      ? `已检测到 ${installedCount} 个可用 CLI，点击已就绪项可切换默认供应商；未安装项支持点击展开安装引导。`
                      : '尚未检测到已安装的 Agent CLI。点击下方任意一项「点击安装」即可一键在终端中安装并登录。'}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={probing}
                  onClick={() => void handleRefreshProviders()}
                >
                  <RefreshCw className={cn('size-3.5', probing && 'animate-spin')} />
                  重新检测
                </Button>
              </div>

              <div className="flex flex-col divide-y divide-[var(--border-whisper)]">
                {providers.map((probe) => {
                  const guide = getCliInstallGuide(probe.id)
                  const platformCmd = getPlatformInstallCommand(probe.id, platform)
                  const isDefault = settings.defaultProvider === probe.id
                  const isExpanded = !probe.installed && expandedInstallId === probe.id

                  return (
                    <div key={probe.id} className="py-2.5">
                      <div className="flex items-center justify-between gap-3">
                        <button
                          type="button"
                          onClick={() => {
                            if (probe.installed) {
                              void updateSettings({ defaultProvider: probe.id })
                              showToast(`已将 ${probe.name} 设为默认供应商`, 'success')
                            } else {
                              setExpandedInstallId((curr) => (curr === probe.id ? null : probe.id))
                            }
                          }}
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-lg py-0.5 text-left transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                        >
                          <ProviderIcon provider={probe.id} className="size-4 shrink-0" />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 text-[13px] font-medium text-[var(--text-primary)]">
                              <span>{probe.name}</span>
                              {probe.installed && probe.version && (
                                <span className="font-mono text-[11px] font-normal text-[var(--text-tertiary)]">
                                  {probe.version}
                                </span>
                              )}
                              {probe.installed && isDefault && (
                                <span className="rounded-md bg-[var(--surface-active)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-primary)]">
                                  默认
                                </span>
                              )}
                            </div>
                            <div className="truncate font-mono text-[11px] text-[var(--text-tertiary)]">
                              {probe.installed
                                ? probe.executablePath
                                : (platformCmd ?? guide.installNote)}
                            </div>
                          </div>
                        </button>

                        {probe.installed ? (
                          <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                            <CheckCircle2 className="size-3.5" />
                            已就绪
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedInstallId((curr) => (curr === probe.id ? null : probe.id))
                            }
                            className={cn(
                              'inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                              isExpanded
                                ? 'bg-amber-500/18 text-amber-800 dark:bg-amber-500/24 dark:text-amber-200'
                                : 'bg-[var(--surface-pill)] text-[var(--text-primary)] hover:bg-[var(--surface-active)]'
                            )}
                          >
                            <Download className="size-3" />
                            <span>{isExpanded ? '收起' : '点击安装'}</span>
                            <ChevronDown
                              className={cn(
                                'size-3 transition-transform duration-150',
                                isExpanded && 'rotate-180'
                              )}
                            />
                          </button>
                        )}
                      </div>

                      {isExpanded && (
                        <div className="mt-2.5 -mx-6 -mb-2.5 border-t border-[var(--border-whisper)] bg-amber-500/[0.05] px-6 py-3 dark:bg-amber-500/[0.09]">
                          <div className="text-xs text-[var(--text-secondary)]">
                            {guide.prerequisites}
                          </div>

                          {platformCmd ? (
                            <div className="mt-2 flex items-center justify-between gap-2 rounded-lg bg-[var(--surface-canvas)]/85 px-2.5 py-1.5">
                              <code className="min-w-0 flex-1 overflow-x-auto font-mono text-[11.5px] whitespace-nowrap text-[var(--text-primary)]">
                                {platformCmd}
                              </code>
                              <button
                                type="button"
                                onClick={() => handleCopy(platformCmd, `cmd:${probe.id}`, '已复制安装命令')}
                                className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                              >
                                {copiedKey === `cmd:${probe.id}` ? (
                                  <Check className="size-3 text-emerald-500" />
                                ) : (
                                  <Copy className="size-3" />
                                )}
                                <span>{copiedKey === `cmd:${probe.id}` ? '已复制' : '复制'}</span>
                              </button>
                            </div>
                          ) : (
                            <p className="mt-1.5 text-xs text-[var(--text-secondary)]">
                              {guide.installNote}
                            </p>
                          )}

                          {guide.loginCommand && (
                            <div className="mt-1.5 flex items-center justify-between gap-2 rounded-lg bg-[var(--surface-canvas)]/85 px-2.5 py-1.5">
                              <code className="min-w-0 flex-1 overflow-x-auto font-mono text-[11.5px] whitespace-nowrap text-[var(--text-primary)]">
                                {guide.loginCommand}
                              </code>
                              <button
                                type="button"
                                onClick={() =>
                                  handleCopy(guide.loginCommand!, `login:${probe.id}`, '已复制登录命令')
                                }
                                className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                              >
                                {copiedKey === `login:${probe.id}` ? (
                                  <Check className="size-3 text-emerald-500" />
                                ) : (
                                  <Copy className="size-3" />
                                )}
                                <span>登录命令</span>
                              </button>
                            </div>
                          )}

                          <div className="mt-2.5 flex flex-wrap items-center gap-2">
                            {platformCmd && (
                              <Button
                                size="sm"
                                variant="primary"
                                disabled={launchingFor === probe.id}
                                onClick={() => void handleLaunchTerminalInstall(probe.id)}
                              >
                                <Terminal className="size-3.5" />
                                {launchingFor === probe.id ? '正在打开终端…' : '在终端中安装'}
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
                              <RefreshCw className={cn('size-3.5', probing && 'animate-spin')} />
                              重新检测
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {step === 'project' && (
            <div className="flex flex-col divide-y divide-[var(--border-whisper)]">
              <div className="pb-5">
                <h2 className="text-base font-semibold text-[var(--text-primary)]">
                  添加你的第一个本地工程（可选）
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                  导入本地代码目录后，即可使用 <code className="font-mono">@</code> 文件引用、Git Diff 审查、
                  <code className="font-mono">/team</code> 多工种协同与实时看板。你也可以先跳过，直接开始通用对话。
                </p>

                <div className="mt-4 flex flex-wrap items-center gap-2.5">
                  <Button
                    variant="primary"
                    size="md"
                    disabled={pickingFolder}
                    onClick={() => void handlePickProject()}
                  >
                    <FolderPlus className="size-4" />
                    <span>{pickingFolder ? '正在打开目录选择…' : '选择本地代码仓库'}</span>
                  </Button>
                </div>
              </div>

              <div className="pt-4">
                {projects.length > 0 ? (
                  <div className="flex flex-col divide-y divide-[var(--border-whisper)]">
                    {projects.map((proj) => (
                      <div key={proj.id} className="flex items-center justify-between gap-3 py-2.5">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <FolderGit2 className="size-4 shrink-0 text-[var(--text-secondary)]" />
                          <div className="min-w-0">
                            <div className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                              {proj.name}
                            </div>
                            <div className="truncate font-mono text-[11px] text-[var(--text-tertiary)]">
                              {proj.rootPath}
                            </div>
                          </div>
                        </div>
                        <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                          <CheckCircle2 className="size-3.5" />
                          已导入
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="flex items-center gap-2.5 py-2 text-xs text-[var(--text-tertiary)]">
                    <Layers className="size-4 shrink-0" />
                    <span>尚未添加工程，点击右下角「进入 {WORKBENCH_BRAND_NAME}」也可随时在左侧栏「项目 +」添加。</span>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Fixed bottom navigation bar */}
        <footer className="flex h-14 shrink-0 items-center justify-between gap-3 border-t border-[var(--border-whisper)] px-6">
          {step === 'welcome' ? (
            <Button size="sm" variant="ghost" onClick={handleFinish}>
              跳过引导
            </Button>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setStep(step === 'project' ? 'cli' : 'welcome')}
            >
              <ArrowLeft className="size-3.5" />
              上一步
            </Button>
          )}

          {step === 'welcome' ? (
            <Button size="md" variant="primary" onClick={() => setStep('cli')}>
              <span>开始配置</span>
              <ArrowRight className="size-3.5" />
            </Button>
          ) : step === 'cli' ? (
            <Button size="md" variant="primary" onClick={() => setStep('project')}>
              <span>{installedCount > 0 ? '下一步' : '稍后配置，继续'}</span>
              <ArrowRight className="size-3.5" />
            </Button>
          ) : (
            <Button
              size="md"
              variant="primary"
              data-onboarding-finish
              onClick={handleFinish}
            >
              <Check className="size-3.5" />
              <span>进入 {WORKBENCH_BRAND_NAME}</span>
            </Button>
          )}
        </footer>
      </div>
    </div>
  )
}
