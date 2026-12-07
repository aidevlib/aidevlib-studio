import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Clock,
  FolderGit2,
  Globe,
  Loader2,
  MessageSquare,
  Pause,
  Play,
  PlugZap,
  Plus,
  Radar,
  Settings2,
  ShieldAlert,
  Sparkles
} from 'lucide-react'
import type { BotRecord } from '@aidevlib/agent-chat-engine'
import {
  BOT_AUTO_REPLY_LABELS,
  BOT_CHANNEL_META,
  BOT_ROLE_TEMPLATES,
  BOT_STATUS_META,
  DEFAULT_ESCALATION_KEYWORDS,
  formatBotRelativeTime,
  maskSecretValue,
  parseChannelConfig,
  parseEscalationKeywords,
  serializeEscalationRules,
  useBotStore
} from '@/store/bot-store'
import { useWorkbenchStore } from '@/store/workbench-store'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTab } from '@/components/ui/tabs'
import { Tooltip } from '@/components/ui/tooltip'
import { showToast } from '@/components/ui/toast'
import { StreamingMarkdown } from '@/components/markdown/StreamingMarkdown'
import { useZoneFeedback } from '@/lib/useZoneFeedback'
import { cn } from '@/lib/cn'
import { BotEscalationQueue } from './BotEscalationQueue'
import { BotMessageSimulator } from './BotMessageSimulator'
import { BotWorkspaceEditor, type BotWorkspaceSection } from './BotWorkspaceEditor'

export interface BotCommandCenterSubView {
  backLabel: string
  title: string
  onBack: () => void
}

export interface BotCommandCenterTabProps {
  scopeProjectId: string | null
  createBotTriggerNonce?: number
  onOpenChatThread: (threadId: string) => void
  onActiveSubViewChange?: (subView: BotCommandCenterSubView | null) => void
}

type DetailTab = 'escalations' | 'messages' | 'profile'

type BotEditorState =
  | { sessionId: number; mode: 'create'; initialSection?: BotWorkspaceSection }
  | { sessionId: number; mode: 'edit'; botId: string; initialSection?: BotWorkspaceSection }
  | null

interface MetricStripItem {
  label: string
  value: string | number
  suffix?: string
  valueClassName?: string
}

export function BotCommandCenterTab({
  scopeProjectId,
  createBotTriggerNonce,
  onOpenChatThread,
  onActiveSubViewChange
}: BotCommandCenterTabProps): React.JSX.Element {
  const projects = useWorkbenchStore((s) => s.projects)
  const activeProjectId = useWorkbenchStore((s) => s.activeProjectId)
  const settings = useWorkbenchStore((s) => s.settings)

  const bots = useBotStore((s) => s.bots)
  const escalations = useBotStore((s) => s.escalations)
  const messagesByBot = useBotStore((s) => s.messagesByBot)
  const webhookInfo = useBotStore((s) => s.webhookInfo)
  const webhookInfoByBot = useBotStore((s) => s.webhookInfoByBot)
  const loading = useBotStore((s) => s.loading)
  const isPlaceholder = useBotStore((s) => s.isPlaceholder)
  const loadingMessagesBotId = useBotStore((s) => s.loadingMessagesBotId)
  const selectedBotId = useBotStore((s) => s.selectedBotId)
  const pendingCount = useBotStore((s) => s.pendingCount)
  const patrollingBotIds = useBotStore((s) => s.patrollingBotIds)
  const testingChannelBotIds = useBotStore((s) => s.testingChannelBotIds)
  const lastTestResultByBot = useBotStore((s) => s.lastTestResultByBot)

  const loadBots = useBotStore((s) => s.loadBots)
  const selectBot = useBotStore((s) => s.selectBot)
  const createBot = useBotStore((s) => s.createBot)
  const setBotStatus = useBotStore((s) => s.setBotStatus)
  const runPatrol = useBotStore((s) => s.runPatrol)
  const testBotChannel = useBotStore((s) => s.testBotChannel)
  const subscribeBotEvents = useBotStore((s) => s.subscribeBotEvents)

  const [detailTab, setDetailTab] = useState<DetailTab>('escalations')
  const [editorState, setEditorState] = useState<BotEditorState>(null)
  const [creatingQuickBot, setCreatingQuickBot] = useState(false)

  const profileTestFeedback = useZoneFeedback({ successDurationMs: 3200 })
  const handledCreateNonceRef = useRef<number>(0)
  const editorSessionRef = useRef<number>(0)
  const onActiveSubViewChangeRef = useRef(onActiveSubViewChange)

  useEffect(() => {
    onActiveSubViewChangeRef.current = onActiveSubViewChange
  }, [onActiveSubViewChange])

  const closeEditor = useCallback(() => {
    setEditorState(null)
    onActiveSubViewChangeRef.current?.(null)
  }, [])

  const openCreateEditor = useCallback(
    (initialSection: BotWorkspaceSection = 'soul'): void => {
      editorSessionRef.current += 1
      setEditorState({
        sessionId: editorSessionRef.current,
        mode: 'create',
        initialSection
      })
      onActiveSubViewChangeRef.current?.({
        backLabel: '返回 BOT 指挥中心',
        title: '新建 BOT',
        onBack: closeEditor
      })
    },
    [closeEditor]
  )

  const openEditEditor = useCallback(
    (bot: BotRecord, initialSection: BotWorkspaceSection = 'soul'): void => {
      editorSessionRef.current += 1
      setEditorState({
        sessionId: editorSessionRef.current,
        mode: 'edit',
        botId: bot.id,
        initialSection
      })
      onActiveSubViewChangeRef.current?.({
        backLabel: '返回 BOT 指挥中心',
        title: `配置 ${bot.name}`,
        onBack: closeEditor
      })
    },
    [closeEditor]
  )

  // Initial load & scope reload
  useEffect(() => {
    void loadBots(scopeProjectId)
  }, [scopeProjectId, loadBots])

  // Real-time IPC push subscription
  useEffect(() => {
    return subscribeBotEvents()
  }, [subscribeBotEvents])

  // External "+ 新建 BOT" CTA trigger from ProjectCommandCenter header
  useEffect(() => {
    if (
      typeof createBotTriggerNonce === 'number' &&
      createBotTriggerNonce > 0 &&
      createBotTriggerNonce !== handledCreateNonceRef.current
    ) {
      handledCreateNonceRef.current = createBotTriggerNonce
      openCreateEditor('soul')
    }
  }, [createBotTriggerNonce, openCreateEditor])

  const editingBot = useMemo(() => {
    if (editorState?.mode !== 'edit') return null
    return bots.find((b) => b.id === editorState.botId) ?? null
  }, [bots, editorState])

  const isEditorVisible =
    editorState !== null && (editorState.mode === 'create' || editingBot !== null)

  // Sync full-page editor breadcrumb & single-back-arrow state with ProjectCommandCenter header
  useEffect(() => {
    if (isEditorVisible) {
      onActiveSubViewChangeRef.current?.({
        backLabel: '返回 BOT 指挥中心',
        title: editingBot ? `配置 ${editingBot.name}` : '新建 BOT',
        onBack: closeEditor
      })
    } else {
      onActiveSubViewChangeRef.current?.(null)
    }
  }, [closeEditor, editingBot, isEditorVisible])

  // Always clear header sub-view when BotCommandCenterTab unmounts
  useEffect(() => {
    return () => {
      onActiveSubViewChangeRef.current?.(null)
    }
  }, [])

  const projectNameById = useMemo(() => {
    const map = new Map<string, string>()
    for (const p of projects) {
      map.set(p.id, p.name)
    }
    return map
  }, [projects])

  const pendingCountByBot = useMemo(() => {
    const counts: Record<string, number> = {}
    for (const esc of escalations) {
      if (esc.status === 'pending') {
        counts[esc.botId] = (counts[esc.botId] ?? 0) + 1
      }
    }
    return counts
  }, [escalations])

  const selectedBot = useMemo(
    () => bots.find((b) => b.id === selectedBotId) ?? bots[0] ?? null,
    [bots, selectedBotId]
  )
  const resolvedSelectedBotId = selectedBot?.id ?? null

  const selectedBotEscalations = useMemo(
    () =>
      resolvedSelectedBotId
        ? escalations.filter((e) => e.botId === resolvedSelectedBotId)
        : [],
    [escalations, resolvedSelectedBotId]
  )

  const selectedBotPendingCount = resolvedSelectedBotId
    ? (pendingCountByBot[resolvedSelectedBotId] ?? 0)
    : 0
  const selectedBotMessages = resolvedSelectedBotId
    ? (messagesByBot[resolvedSelectedBotId] ?? [])
    : []
  const selectedBotWebhookInfo = resolvedSelectedBotId
    ? (webhookInfoByBot[resolvedSelectedBotId] ?? webhookInfo)
    : webhookInfo

  let otherBotPendingHint: { botId: string; botName: string; count: number } | null = null
  if (resolvedSelectedBotId) {
    for (const bot of bots) {
      if (bot.id === resolvedSelectedBotId) continue
      const count = pendingCountByBot[bot.id] ?? 0
      if (count > 0) {
        otherBotPendingHint = { botId: bot.id, botName: bot.name, count }
        break
      }
    }
  }

  // KPI strip computations
  const activeBotCount = useMemo(
    () => bots.filter((b) => b.status === 'active').length,
    [bots]
  )
  const totalHandledCount = useMemo(
    () => bots.reduce((sum, b) => sum + (b.handledCount || 0), 0),
    [bots]
  )
  const coveredProjectInfo = useMemo(() => {
    const ids = new Set<string>()
    let hasCrossProject = false
    for (const b of bots) {
      if (b.projectId) {
        ids.add(b.projectId)
      } else {
        hasCrossProject = true
      }
    }
    return { count: ids.size, hasCrossProject }
  }, [bots])

  const kpiMetrics: MetricStripItem[] = [
    {
      label: '活跃 BOT',
      value: activeBotCount,
      suffix: `/ ${bots.length}`,
      valueClassName:
        activeBotCount > 0
          ? 'text-emerald-600 dark:text-emerald-400'
          : 'text-[var(--text-primary)]'
    },
    {
      label: '待我拍板',
      value: pendingCount,
      valueClassName:
        pendingCount > 0
          ? 'text-amber-600 dark:text-amber-400'
          : 'text-[var(--text-primary)]'
    },
    {
      label: '累计自动处理',
      value: totalHandledCount
    },
    {
      label: '覆盖工程',
      value: coveredProjectInfo.hasCrossProject
        ? `${coveredProjectInfo.count} + 跨项目`
        : coveredProjectInfo.count
    }
  ]

  const handleQuickCreatePmBot = async (): Promise<void> => {
    if (creatingQuickBot) return
    setCreatingQuickBot(true)
    try {
      const targetProjectId = scopeProjectId ?? activeProjectId ?? projects[0]?.id ?? null
      const targetProjectName = targetProjectId
        ? (projectNameById.get(targetProjectId) ?? null)
        : null
      const preset = BOT_ROLE_TEMPLATES.pm_coordinator

      const created = await createBot({
        projectId: targetProjectId,
        name: targetProjectName ? `${targetProjectName} · 项目总管` : preset.defaultName,
        roleTemplate: 'pm_coordinator',
        avatarEmoji: preset.emoji,
        personaMd: preset.personaMd,
        channelType: 'local_simulator',
        provider: settings.defaultProvider ?? 'antigravity',
        modelId: settings.defaultModelId ?? null,
        effort: settings.defaultEffort ?? null,
        autoReplyPolicy: 'confirm_sensitive',
        escalationRulesJson: serializeEscalationRules(DEFAULT_ESCALATION_KEYWORDS),
        patrolIntervalMin: 30,
        status: 'active'
      })

      setDetailTab('messages')
      showToast(`已一键创建「${created.name}」，可立即使用下方仿真器体验闭环`, 'success')
    } catch (err) {
      showToast(err instanceof Error ? err.message : '快速创建 BOT 失败', 'error')
    } finally {
      setCreatingQuickBot(false)
    }
  }

  const handleToggleBotStatus = async (bot: BotRecord): Promise<void> => {
    const nextStatus = bot.status === 'active' ? 'paused' : 'active'
    try {
      await setBotStatus(bot.id, nextStatus)
      showToast(
        nextStatus === 'active' ? `已启动「${bot.name}」` : `已暂停「${bot.name}」`,
        'info'
      )
    } catch (err) {
      showToast(err instanceof Error ? err.message : '更新 BOT 状态失败', 'error')
    }
  }

  const handleRunPatrol = async (bot: BotRecord): Promise<void> => {
    if (patrollingBotIds[bot.id]) return
    try {
      const result = await runPatrol(bot.id)
      if (result.createdEscalations.length > 0) {
        showToast(
          `巡检完成：发现 ${result.createdEscalations.length} 项需拍板风险`,
          'info'
        )
        if (selectedBot?.id === bot.id) {
          setDetailTab('escalations')
        }
      } else {
        showToast(`巡检完成：${result.summary}`, 'success')
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '项目巡检执行失败', 'error')
    }
  }

  const handleProfileTestChannel = async (bot: BotRecord): Promise<void> => {
    if (testingChannelBotIds[bot.id]) return
    profileTestFeedback.clear()
    const result = await testBotChannel(bot.id)
    if (result.ok) {
      profileTestFeedback.triggerSuccess(
        `渠道连接正常 (${result.latencyMs}ms) · ${result.detail}`
      )
    } else {
      profileTestFeedback.triggerError(`连接失败 · ${result.detail}`)
    }
  }

  const selectedProjectLabel = selectedBot
    ? selectedBot.projectId
      ? (projectNameById.get(selectedBot.projectId) ?? '绑定工程')
      : '跨项目总控'
    : null

  if (isEditorVisible && editorState) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--surface-canvas)]">
        <BotWorkspaceEditor
          key={editorState.sessionId}
          mode={editorState.mode}
          bot={editingBot}
          defaultProjectId={scopeProjectId ?? activeProjectId ?? null}
          initialSection={editorState.initialSection}
          hasExternalBackNavigation={Boolean(onActiveSubViewChange)}
          onClose={closeEditor}
          onSaved={(savedBot) => {
            void selectBot(savedBot.id)
            setEditorState((prev) =>
              prev ? { ...prev, mode: 'edit', botId: savedBot.id } : null
            )
          }}
          onSaveAndSimulate={(savedBot) => {
            setEditorState(null)
            setDetailTab('messages')
            void selectBot(savedBot.id)
          }}
          onDeleted={() => setEditorState(null)}
          onOpenChatThread={onOpenChatThread}
        />
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--surface-canvas)]">
      {/* 1. Single-Row Flat KPI Strip (fixed h-9 aligns with Overview & Roles tabs) */}
      <div className="flex h-9 shrink-0 items-center border-b border-[var(--border-whisper)] bg-[var(--surface-sidebar)]/35 px-4">
        <div className="thin-scroll flex items-center divide-x divide-[var(--border-whisper)] overflow-x-auto">
          {kpiMetrics.map((metric, idx) => (
            <div
              key={metric.label}
              className={cn(
                'flex shrink-0 items-baseline gap-1.5 whitespace-nowrap',
                idx === 0
                  ? 'pr-3.5 pl-0'
                  : idx === kpiMetrics.length - 1
                    ? 'pr-0 pl-3.5'
                    : 'px-3.5'
              )}
            >
              <span className="text-[11.5px] text-[var(--text-tertiary)]">{metric.label}</span>
              <span
                className={cn(
                  'text-[13.5px] font-semibold tabular-nums',
                  metric.valueClassName ?? 'text-[var(--text-primary)]'
                )}
              >
                {metric.value}
              </span>
              {metric.suffix && (
                <span className="text-[11.5px] tabular-nums text-[var(--text-tertiary)]">
                  {metric.suffix}
                </span>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* 2. Locked Full-Height Master-Detail Workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left BOT Fleet Rail */}
        <aside className="flex w-[272px] shrink-0 flex-col border-r border-[var(--border-whisper)] bg-[var(--surface-sidebar)]/35">
          <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-whisper)] px-3.5">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-semibold text-[var(--text-primary)]">BOT 编队</span>
              <span className="rounded-full bg-[var(--surface-pill)] px-1.5 py-0.5 text-[10.5px] font-medium tabular-nums text-[var(--text-secondary)]">
                {bots.length}
              </span>
            </div>
            <Button
              variant="soft"
              size="sm"
              onClick={() => openCreateEditor('soul')}
              className="h-7 px-2 text-xs"
            >
              <Plus className="size-3.5" />
              <span>新建 BOT</span>
            </Button>
          </div>

          <div
            className={cn(
              'thin-scroll min-h-0 flex-1 overflow-y-auto px-2 py-2 transition-opacity duration-150',
              isPlaceholder && 'opacity-65'
            )}
          >
            {loading && bots.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-10 text-xs text-[var(--text-tertiary)]">
                <Loader2 className="size-3.5 animate-spin" />
                <span>正在加载 BOT 编队…</span>
              </div>
            ) : bots.length === 0 ? (
              <div className="space-y-3 px-2 py-6 text-center">
                <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                  当前范围尚未配置协作 BOT。
                </p>
                <div className="flex flex-col gap-1.5">
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={creatingQuickBot}
                    onClick={() => void handleQuickCreatePmBot()}
                    className="w-full"
                  >
                    {creatingQuickBot ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="size-3.5" />
                    )}
                    <span>一键创建项目总管 BOT</span>
                  </Button>
                  <Button
                    variant="soft"
                    size="sm"
                    onClick={() => openCreateEditor('soul')}
                    className="w-full"
                  >
                    <Plus className="size-3.5" />
                    <span>自定义新建 BOT</span>
                  </Button>
                </div>
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-whisper)]/60">
                {bots.map((bot) => {
                  const isSelected = selectedBot?.id === bot.id
                  const botPending = pendingCountByBot[bot.id] ?? 0
                  const statusMeta = BOT_STATUS_META[bot.status]
                  const channelMeta = BOT_CHANNEL_META[bot.channelType]
                  const projectLabel = bot.projectId
                    ? (projectNameById.get(bot.projectId) ?? '绑定工程')
                    : '跨项目总控'
                  const isPatrolling = Boolean(patrollingBotIds[bot.id])

                  return (
                    <div key={bot.id} className="py-1 first:pt-0 last:pb-0">
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                          profileTestFeedback.clear()
                          void selectBot(bot.id)
                        }}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing || e.keyCode === 229) return
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            profileTestFeedback.clear()
                            void selectBot(bot.id)
                          }
                        }}
                        className={cn(
                          // Strictly borderless rounded soft-fill selected state (ZERO border-l / ring-1!)
                          'group relative flex w-full cursor-pointer flex-col gap-1.5 rounded-md px-2.5 py-2 text-left transition-[background-color,color] duration-140 outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                          isSelected
                            ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
                        )}
                      >
                        {/* Row 1: Avatar + status dot + name + pending badge + hover quick actions */}
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            <span className="relative inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-[var(--surface-pill)] text-sm leading-none">
                              {bot.avatarEmoji || '🤖'}
                              <span
                                title={statusMeta.label}
                                className={cn(
                                  'absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-[var(--surface-sidebar)]',
                                  statusMeta.dotClass
                                )}
                              />
                            </span>
                            <span className="truncate text-[13px] text-[var(--text-primary)]">
                              {bot.name}
                            </span>
                          </div>

                          <div className="flex shrink-0 items-center gap-1">
                            {botPending > 0 && (
                              <span className="inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-amber-500/15 px-1.5 text-[10.5px] font-semibold tabular-nums text-amber-700 dark:text-amber-400">
                                {botPending}
                              </span>
                            )}

                            {/* Hover quick actions — use opacity (NEVER display:none around Base UI Tooltip!) */}
                            <div className="flex items-center gap-0.5 opacity-0 transition-opacity duration-120 group-hover:opacity-100 focus-within:opacity-100">
                              <Tooltip content="立即巡检" side="top">
                                <button
                                  type="button"
                                  aria-label={`对 ${bot.name} 执行立即巡检`}
                                  disabled={isPatrolling}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    void handleRunPatrol(bot)
                                  }}
                                  className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--surface-pill)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-40"
                                >
                                  {isPatrolling ? (
                                    <Loader2 className="size-3 animate-spin" />
                                  ) : (
                                    <Radar className="size-3" />
                                  )}
                                </button>
                              </Tooltip>

                              <Tooltip
                                content={bot.status === 'active' ? '暂停 BOT' : '启动 BOT'}
                                side="top"
                              >
                                <button
                                  type="button"
                                  aria-label={
                                    bot.status === 'active'
                                      ? `暂停 ${bot.name}`
                                      : `启动 ${bot.name}`
                                  }
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    void handleToggleBotStatus(bot)
                                  }}
                                  className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--surface-pill)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                                >
                                  {bot.status === 'active' ? (
                                    <Pause className="size-3" />
                                  ) : (
                                    <Play className="size-3" />
                                  )}
                                </button>
                              </Tooltip>
                            </div>
                          </div>
                        </div>

                        {/* Row 2: Project pill + channel badge */}
                        <div className="flex items-center justify-between gap-1.5 pl-8 text-[11px]">
                          <span className="inline-flex min-w-0 items-center gap-1 truncate rounded bg-[var(--surface-pill)]/80 px-1.5 py-0.5 text-[var(--text-secondary)]">
                            {bot.projectId ? (
                              <FolderGit2 className="size-2.5 shrink-0 opacity-75" />
                            ) : (
                              <Globe className="size-2.5 shrink-0 opacity-75" />
                            )}
                            <span className="truncate">{projectLabel}</span>
                          </span>
                          <span className="shrink-0 rounded bg-[var(--surface-pill)]/60 px-1.5 py-0.5 text-[10.5px] text-[var(--text-tertiary)]">
                            {channelMeta.shortLabel}
                          </span>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </aside>

        {/* Right Detail Stage */}
        <section className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--surface-canvas)]">
          {!selectedBot ? (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 px-8 py-12 text-center">
              <div className="flex size-12 items-center justify-center rounded-2xl bg-[var(--surface-pill)] text-[var(--text-primary)]">
                <Bot className="size-6" />
              </div>
              <div className="max-w-[440px] space-y-1.5">
                <h3 className="text-base font-semibold text-[var(--text-primary)]">
                  1 位真人负责人 × 多项目协作 BOT 编队
                </h3>
                <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                  为每个工程配备常驻 BOT，自动处理进度播报、需求与 Bug 分诊建单、例行巡检，只在发布审批或高风险阻塞时汇总到「待我拍板」队列请你一锤定音。
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                <Button
                  variant="primary"
                  size="md"
                  disabled={creatingQuickBot}
                  onClick={() => void handleQuickCreatePmBot()}
                >
                  {creatingQuickBot ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Sparkles className="size-4" />
                  )}
                  <span>一键创建项目总管 BOT</span>
                </Button>
                <Button variant="soft" size="md" onClick={() => openCreateEditor('soul')}>
                  <Plus className="size-4" />
                  <span>自定义新建 BOT</span>
                </Button>
              </div>
            </div>
          ) : (
            <div
              className={cn(
                'flex min-h-0 flex-1 flex-col overflow-hidden transition-opacity duration-150',
                isPlaceholder && 'opacity-70'
              )}
            >
              {/* Stage Header */}
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--border-whisper)] px-5 py-3">
                <div className="flex min-w-0 items-center gap-3">
                  <div className="relative flex size-9 shrink-0 items-center justify-center rounded-xl bg-[var(--surface-pill)] text-lg leading-none">
                    {selectedBot.avatarEmoji || '🤖'}
                    <span
                      className={cn(
                        'absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-[var(--surface-canvas)]',
                        BOT_STATUS_META[selectedBot.status].dotClass
                      )}
                    />
                  </div>
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="truncate text-[15px] font-semibold text-[var(--text-primary)]">
                        {selectedBot.name}
                      </h3>
                      <span
                        className={cn(
                          'inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium',
                          BOT_STATUS_META[selectedBot.status].badgeClass
                        )}
                      >
                        {BOT_STATUS_META[selectedBot.status].label}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-md bg-[var(--surface-pill)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
                        {selectedBot.projectId ? (
                          <FolderGit2 className="size-3 opacity-75" />
                        ) : (
                          <Globe className="size-3 opacity-75" />
                        )}
                        <span>{selectedProjectLabel}</span>
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11.5px] text-[var(--text-tertiary)]">
                      <span>{BOT_ROLE_TEMPLATES[selectedBot.roleTemplate].label}</span>
                      <span>·</span>
                      <span>{BOT_CHANNEL_META[selectedBot.channelType].label}</span>
                      <span>·</span>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="size-3" />
                        上次巡检：{formatBotRelativeTime(selectedBot.lastPatrolAt)}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Stage Header Controls */}
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    variant="soft"
                    size="sm"
                    onClick={() => void handleToggleBotStatus(selectedBot)}
                  >
                    {selectedBot.status === 'active' ? (
                      <>
                        <Pause className="size-3.5" />
                        <span>暂停</span>
                      </>
                    ) : (
                      <>
                        <Play className="size-3.5 text-emerald-500" />
                        <span>启动</span>
                      </>
                    )}
                  </Button>

                  <Button
                    variant="soft"
                    size="sm"
                    disabled={Boolean(patrollingBotIds[selectedBot.id])}
                    onClick={() => void handleRunPatrol(selectedBot)}
                  >
                    {patrollingBotIds[selectedBot.id] ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <Radar className="size-3.5" />
                    )}
                    <span>立即巡检</span>
                  </Button>

                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => openEditEditor(selectedBot, 'soul')}
                  >
                    <Settings2 className="size-3.5" />
                    <span>编辑配置</span>
                  </Button>
                </div>
              </div>

              {/* Error banner if bot.lastError is set (borderless unrounded tint) */}
              {selectedBot.lastError && (
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-whisper)] bg-rose-500/[0.06] px-5 py-2 text-xs text-rose-600 dark:bg-rose-500/[0.12] dark:text-rose-400">
                  <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                    <AlertCircle className="size-3.5 shrink-0" />
                    <span className="truncate">最近渠道/运行异常：{selectedBot.lastError}</span>
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => openEditEditor(selectedBot, 'channel')}
                    className="h-6 shrink-0 px-2 text-xs text-rose-600 hover:bg-rose-500/10 dark:text-rose-400"
                  >
                    排查配置
                  </Button>
                </div>
              )}

              {/* Inner 3-Tab Switcher (Base UI Tabs pill sm) */}
              <div className="shrink-0 border-b border-[var(--border-whisper)] px-5 py-2">
                <div className="-m-1 flex items-center justify-between gap-2 overflow-x-auto p-1">
                  <Tabs
                    value={detailTab}
                    onValueChange={(value) => {
                      if (value === 'escalations' || value === 'messages' || value === 'profile') {
                        setDetailTab(value)
                      }
                    }}
                  >
                    <TabsList size="sm" variant="pill">
                      <TabsTab value="escalations">
                        <ShieldAlert className="size-3.5" />
                        <span>待我拍板</span>
                        {selectedBotPendingCount > 0 && (
                          <span className="rounded-full bg-amber-500/18 px-1.5 py-0.5 text-[10.5px] font-semibold tabular-nums text-amber-700 dark:text-amber-400">
                            {selectedBotPendingCount}
                          </span>
                        )}
                      </TabsTab>
                      <TabsTab value="messages">
                        <MessageSquare className="size-3.5" />
                        <span>消息流与本地仿真</span>
                        {selectedBotMessages.length > 0 && (
                          <span className="text-[11px] tabular-nums opacity-70">
                            {selectedBotMessages.length}
                          </span>
                        )}
                      </TabsTab>
                      <TabsTab value="profile">
                        <Settings2 className="size-3.5" />
                        <span>人设与渠道</span>
                      </TabsTab>
                    </TabsList>
                  </Tabs>
                </div>
              </div>

              {/* Active Detail Tab Body */}
              {detailTab === 'escalations' && (
                <BotEscalationQueue
                  bot={selectedBot}
                  escalations={selectedBotEscalations}
                  otherBotPendingHint={otherBotPendingHint}
                  onJumpToBot={(targetId) => void selectBot(targetId)}
                  onOpenChatThread={onOpenChatThread}
                  onSwitchToSimulator={() => setDetailTab('messages')}
                />
              )}

              {detailTab === 'messages' && (
                <BotMessageSimulator
                  bot={selectedBot}
                  messages={selectedBotMessages}
                  loadingMessages={loadingMessagesBotId === selectedBot.id}
                  webhookInfo={selectedBotWebhookInfo}
                  projectName={selectedProjectLabel}
                  onSwitchToEscalations={() => setDetailTab('escalations')}
                />
              )}

              {detailTab === 'profile' && (
                <BotProfileSummary
                  bot={selectedBot}
                  isTestingChannel={Boolean(testingChannelBotIds[selectedBot.id])}
                  lastTestResult={lastTestResultByBot[selectedBot.id] ?? null}
                  feedback={profileTestFeedback}
                  onTestChannel={() => void handleProfileTestChannel(selectedBot)}
                  onEdit={(section) => openEditEditor(selectedBot, section)}
                />
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  )
}

// ---- Tab 3: Flat Inline Profile & Channel Summary (ZERO nested cards) ----

interface BotProfileSummaryProps {
  bot: BotRecord
  isTestingChannel: boolean
  lastTestResult: { ok: boolean; latencyMs: number; detail: string } | null
  feedback: ReturnType<typeof useZoneFeedback>
  onTestChannel: () => void
  onEdit: (section?: BotWorkspaceSection) => void
}

function BotProfileSummary({
  bot,
  isTestingChannel,
  lastTestResult,
  feedback,
  onTestChannel,
  onEdit
}: BotProfileSummaryProps): React.JSX.Element {
  const channelMeta = BOT_CHANNEL_META[bot.channelType]
  const channelCfg = parseChannelConfig(bot.channelConfigJson)
  const keywords = parseEscalationKeywords(bot.escalationRulesJson)
  const policyMeta = BOT_AUTO_REPLY_LABELS[bot.autoReplyPolicy]

  return (
    <div className="thin-scroll min-h-0 flex-1 overflow-y-auto px-5 py-4">
      <div className="divide-y divide-[var(--border-whisper)]">
        {/* Section 1: Channel connection & live test */}
        <section className="space-y-3 pb-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-[var(--text-secondary)]">渠道连接与状态</h4>
            <div className="flex items-center gap-1.5">
              <Button
                variant="soft"
                size="sm"
                disabled={isTestingChannel}
                onClick={onTestChannel}
                className="h-7 px-2.5 text-xs"
              >
                {isTestingChannel ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <PlugZap className="size-3.5" />
                )}
                <span>测试连接</span>
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => onEdit('channel')}
                className="h-7 px-2.5 text-xs"
              >
                <Settings2 className="size-3.5" />
                <span>编辑配置</span>
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-x-6 gap-y-2 text-xs sm:grid-cols-2">
            <div className="flex items-center justify-between gap-2 py-1">
              <span className="text-[var(--text-tertiary)]">消息渠道</span>
              <span className="font-medium text-[var(--text-primary)]">{channelMeta.label}</span>
            </div>
            <div className="flex items-center justify-between gap-2 py-1">
              <span className="text-[var(--text-tertiary)]">入站鉴权密钥</span>
              <span className="font-mono text-[var(--text-secondary)]">
                {maskSecretValue(bot.webhookSecret)}
              </span>
            </div>
            {channelMeta.needsWebhookUrl && (
              <div className="flex items-center justify-between gap-2 py-1 sm:col-span-2">
                <span className="shrink-0 text-[var(--text-tertiary)]">出站 Webhook</span>
                <span className="truncate font-mono text-[var(--text-secondary)]">
                  {channelCfg.webhookUrl || '未配置'}
                </span>
              </div>
            )}
            {channelMeta.needsTelegramToken && (
              <>
                <div className="flex items-center justify-between gap-2 py-1">
                  <span className="text-[var(--text-tertiary)]">Bot Token</span>
                  <span className="font-mono text-[var(--text-secondary)]">
                    {maskSecretValue(channelCfg.botToken)}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 py-1">
                  <span className="text-[var(--text-tertiary)]">目标 Chat ID</span>
                  <span className="font-mono text-[var(--text-secondary)]">
                    {channelCfg.chatId || '自动识别'}
                  </span>
                </div>
              </>
            )}
          </div>

          {(feedback.tone !== 'idle' && feedback.message) ? (
            <div
              className={cn(
                'flex items-center gap-2 px-3 py-2 text-xs',
                feedback.className,
                feedback.textClassName
              )}
            >
              {feedback.tone === 'success' ? (
                <CheckCircle2 className="size-3.5 shrink-0" />
              ) : (
                <AlertTriangle className="size-3.5 shrink-0" />
              )}
              <span>{feedback.message}</span>
            </div>
          ) : lastTestResult ? (
            <div
              className={cn(
                'flex items-center gap-2 px-3 py-2 text-xs',
                lastTestResult.ok
                  ? 'bg-emerald-500/[0.06] text-emerald-600 dark:bg-emerald-500/[0.11] dark:text-emerald-400'
                  : 'bg-rose-500/[0.06] text-rose-600 dark:bg-rose-500/[0.12] dark:text-rose-400'
              )}
            >
              {lastTestResult.ok ? (
                <CheckCircle2 className="size-3.5 shrink-0" />
              ) : (
                <AlertTriangle className="size-3.5 shrink-0" />
              )}
              <span>
                最近检测：{lastTestResult.ok ? '正常' : '失败'} ({lastTestResult.latencyMs}ms) ·{' '}
                {lastTestResult.detail}
              </span>
            </div>
          ) : null}
        </section>

        {/* Section 2: Model, Policy & Patrol Rules */}
        <section className="space-y-3 py-4">
          <h4 className="text-xs font-semibold text-[var(--text-secondary)]">引擎、回复策略与升级规则</h4>

          <div className="grid grid-cols-1 gap-x-6 gap-y-2 text-xs sm:grid-cols-2">
            <div className="flex items-center justify-between gap-2 py-1">
              <span className="text-[var(--text-tertiary)]">推理引擎 / 模型</span>
              <span className="font-medium text-[var(--text-primary)]">
                {bot.provider}
                {bot.modelId ? ` · ${bot.modelId}` : ' · 默认模型'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 py-1">
              <span className="text-[var(--text-tertiary)]">自动回复策略</span>
              <span className="font-medium text-[var(--text-primary)]">{policyMeta.label}</span>
            </div>
            <div className="flex items-center justify-between gap-2 py-1">
              <span className="text-[var(--text-tertiary)]">巡检周期</span>
              <span className="font-medium text-[var(--text-primary)]">
                {bot.patrolIntervalMin > 0 ? `每 ${bot.patrolIntervalMin} 分钟` : '仅手动巡检'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 py-1">
              <span className="text-[var(--text-tertiary)]">累计处理消息</span>
              <span className="font-medium tabular-nums text-[var(--text-primary)]">
                {bot.handledCount} 条
              </span>
            </div>
          </div>

          <div className="space-y-1.5 pt-1">
            <span className="block text-[11.5px] text-[var(--text-tertiary)]">
              触发「待我拍板」的敏感关键词
            </span>
            <div className="flex flex-wrap gap-1.5">
              {keywords.map((kw) => (
                <span
                  key={kw}
                  className="rounded-md bg-[var(--surface-pill)] px-2 py-0.5 text-[11.5px] text-[var(--text-secondary)]"
                >
                  {kw}
                </span>
              ))}
            </div>
          </div>
        </section>

        {/* Section 3: SOUL persona_md */}
        <section className="space-y-2.5 py-4">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-[var(--text-secondary)]">
              人设 SOUL（persona_md）
            </h4>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onEdit('soul')}
              className="h-6 px-2 text-[11px]"
            >
              编辑人设
            </Button>
          </div>
          {bot.personaMd.trim() ? (
            <div className="bg-[var(--surface-sidebar)]/45 px-3.5 py-3 text-[13px] text-[var(--text-primary)]">
              <StreamingMarkdown content={bot.personaMd} className="text-[13px]" />
            </div>
          ) : (
            <p className="text-xs text-[var(--text-tertiary)]">
              暂未编写人设文档，点击「编辑人设」可套用角色模板或自定义 SOUL。
            </p>
          )}
        </section>

        {/* Section 4: Long-Term Memory memory_md */}
        <section className="space-y-2.5 pt-4">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-[var(--text-secondary)]">
              长期记忆（memory_md）
            </h4>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onEdit('memory')}
              className="h-6 px-2 text-[11px]"
            >
              编辑记忆
            </Button>
          </div>
          {bot.memoryMd.trim() ? (
            <div className="bg-[var(--surface-sidebar)]/45 px-3.5 py-3 text-[13px] text-[var(--text-primary)]">
              <StreamingMarkdown content={bot.memoryMd} className="text-[13px]" />
            </div>
          ) : (
            <p className="text-xs text-[var(--text-tertiary)]">
              暂无沉淀记忆。在「待我拍板」队列批准决策时勾选「沉淀为 BOT 记忆」，或手动编辑补充项目约定。
            </p>
          )}
        </section>
      </div>
    </div>
  )
}
