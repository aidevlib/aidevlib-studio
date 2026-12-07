import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Eye,
  FolderGit2,
  Globe,
  Loader2,
  PencilLine,
  PlayCircle,
  PlugZap,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Sparkles,
  Terminal,
  Trash2,
  X
} from 'lucide-react'
import type {
  BotAutoReplyPolicy,
  BotChannelType,
  BotRecord,
  BotRoleTemplate,
  EffortLevel,
  ProviderId
} from '@aidevlib/agent-chat-engine'
import { CORE_PROVIDER_IDS } from '@shared/ipc-contract'
import {
  BOT_AUTO_REPLY_LABELS,
  BOT_CHANNEL_META,
  BOT_CHANNEL_ORDER,
  BOT_ROLE_TEMPLATE_ORDER,
  BOT_ROLE_TEMPLATES,
  BOT_STATUS_META,
  DEFAULT_ESCALATION_KEYWORDS,
  parseChannelConfig,
  parseEscalationKeywords,
  serializeChannelConfig,
  serializeEscalationRules,
  useBotStore
} from '@/store/bot-store'
import { useWorkbenchStore } from '@/store/workbench-store'
import {
  ContextualAiCopilotPanel,
  type CopilotQuickPrompt,
  type CopilotTriggerPrompt
} from '@/components/ai/ContextualAiCopilotPanel'
import {
  COPILOT_PATCH_FENCE_TAGS,
  parseBotPatch,
  summarizeBotPatch,
  type BotPatchPayload
} from '@/components/ai/copilot-patches'
import { StreamingMarkdown } from '@/components/markdown/StreamingMarkdown'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/menu'
import { Tabs, TabsList, TabsTab } from '@/components/ui/tabs'
import { Tooltip } from '@/components/ui/tooltip'
import { showToast } from '@/components/ui/toast'
import { useZoneFeedback } from '@/lib/useZoneFeedback'
import { cn } from '@/lib/cn'

export type BotWorkspaceSection = 'soul' | 'memory' | 'channel'

export interface BotWorkspaceEditorProps {
  mode: 'create' | 'edit'
  bot: BotRecord | null
  defaultProjectId: string | null
  initialSection?: BotWorkspaceSection
  hasExternalBackNavigation?: boolean
  onClose: () => void
  onSaved?: (bot: BotRecord) => void
  onSaveAndSimulate?: (bot: BotRecord) => void
  onDeleted?: (botId: string) => void
  onOpenChatThread?: (threadId: string) => void
}

const AVATAR_EMOJI_CHOICES: readonly string[] = [
  '🧭',
  '📐',
  '⚡',
  '🛡️',
  '🎧',
  '🤖',
  '🚀',
  '📡',
  '🔍',
  '🎯',
  '🧪',
  '📣'
]

const PATROL_INTERVAL_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 0, label: '关闭（仅手动巡检）' },
  { value: 15, label: '每 15 分钟' },
  { value: 30, label: '每 30 分钟' },
  { value: 60, label: '每 60 分钟' },
  { value: 120, label: '每 120 分钟' },
  { value: 240, label: '每 4 小时' }
]

const EFFORT_OPTIONS: ReadonlyArray<{ value: EffortLevel | null; label: string }> = [
  { value: null, label: '跟随默认' },
  { value: 'low', label: '低 (快速)' },
  { value: 'medium', label: '中 (均衡)' },
  { value: 'high', label: '高 (深度)' }
]

const AUTO_REPLY_ORDER: readonly BotAutoReplyPolicy[] = [
  'auto',
  'confirm_sensitive',
  'manual_only'
]

const ROLE_TEMPLATE_DEFAULTS: Readonly<
  Record<
    BotRoleTemplate,
    {
      autoReplyPolicy: BotAutoReplyPolicy
      patrolIntervalMin: number
      keywords: readonly string[]
    }
  >
> = {
  pm_coordinator: {
    autoReplyPolicy: 'confirm_sensitive',
    patrolIntervalMin: 30,
    keywords: [...DEFAULT_ESCALATION_KEYWORDS]
  },
  spec_architect: {
    autoReplyPolicy: 'confirm_sensitive',
    patrolIntervalMin: 60,
    keywords: ['破坏性变更', 'Schema', 'API 弃用', '技术选型', '审批', '拍板']
  },
  dev_pusher: {
    autoReplyPolicy: 'auto',
    patrolIntervalMin: 30,
    keywords: ['阻塞', '回滚', '降级', '范围变更', '生产', '审批']
  },
  qa_gatekeeper: {
    autoReplyPolicy: 'confirm_sensitive',
    patrolIntervalMin: 15,
    keywords: ['发布', '上线', '生产', '灰度', 'P0', '回归', '带病上线', '审批']
  },
  support_triage: {
    autoReplyPolicy: 'auto',
    patrolIntervalMin: 60,
    keywords: ['P0 故障', '数据修复', '权限', '客户承诺', '删除', '拍板']
  },
  custom: {
    autoReplyPolicy: 'confirm_sensitive',
    patrolIntervalMin: 30,
    keywords: [...DEFAULT_ESCALATION_KEYWORDS]
  }
}

const BOT_COPILOT_QUICK_PROMPTS: CopilotQuickPrompt[] = [
  {
    label: '生成专业 SOUL.md 人设与职责边界',
    description: '基于当前角色定位与绑定工程，重写清晰可执行的人设规范与升级边界',
    prompt:
      '请结合当前 BOT 的角色定位与绑定项目，生成一份结构清晰、可直接落地的专业 SOUL.md 人设与职责边界文档，并通过 bot-patch 输出。'
  },
  {
    label: '补充高风险敏感词与升级拍板规则',
    description: '查漏补缺生产发布、数据变更、权限与预算等高危触发词',
    prompt:
      '请审视当前敏感升级关键词与自动回复策略，补充遗漏的高风险触发词，并同步强化 SOUL.md 中的升级拍板规则，通过 bot-patch 输出。'
  },
  {
    label: '按当前项目打磨主动巡检关注清单',
    description: '细化巡检频率与重点盯防的里程碑、阻塞工单及风险信号',
    prompt:
      '请按当前绑定项目特点，打磨一份可执行的主动巡检（Look Around）关注清单，写入 SOUL.md 或 MEMORY.md 并建议合适的 patrolIntervalMin，通过 bot-patch 输出。'
  },
  {
    label: '将当前配置调成严格发布守门员',
    description: '收紧发布与数据变更拦截策略，强化质量门禁与高频巡检',
    prompt:
      '请将当前 BOT 配置调整为严格的发布守门员：回复策略设为 confirm_sensitive，补齐上线/发布/数据库变更/删除/回滚/灰度等敏感词，巡检周期设为每 15 分钟，并重写 SOUL.md，通过 bot-patch 输出。'
  }
]

function normalizeKeywordList(list: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of list) {
    const trimmed = raw.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

function buildSnapshotSignature(input: {
  name: string
  avatarEmoji: string
  roleTemplate: BotRoleTemplate
  projectId: string | null
  channelType: BotChannelType
  webhookUrl: string
  channelSecret: string
  botToken: string
  chatId: string
  webhookSecret: string
  provider: ProviderId
  modelId: string | null
  effort: EffortLevel | null
  autoReplyPolicy: BotAutoReplyPolicy
  escalationKeywords: readonly string[]
  patrolIntervalMin: number
  personaMd: string
  memoryMd: string
}): string {
  return JSON.stringify(input)
}

export function BotWorkspaceEditor({
  mode,
  bot,
  defaultProjectId,
  initialSection = 'soul',
  hasExternalBackNavigation = false,
  onClose,
  onSaved,
  onSaveAndSimulate,
  onDeleted,
  onOpenChatThread
}: BotWorkspaceEditorProps): React.JSX.Element {
  const projects = useWorkbenchStore((s) => s.projects)
  const providers = useWorkbenchStore((s) => s.providers)
  const modelsByProvider = useWorkbenchStore((s) => s.modelsByProvider)
  const loadingModelsByProvider = useWorkbenchStore((s) => s.loadingModelsByProvider)
  const settings = useWorkbenchStore((s) => s.settings)
  const ensureProviderModels = useWorkbenchStore((s) => s.ensureProviderModels)

  const createBot = useBotStore((s) => s.createBot)
  const updateBot = useBotStore((s) => s.updateBot)
  const deleteBot = useBotStore((s) => s.deleteBot)
  const testBotChannel = useBotStore((s) => s.testBotChannel)
  const loadWebhookInfo = useBotStore((s) => s.loadWebhookInfo)
  const webhookInfo = useBotStore((s) => s.webhookInfo)
  const webhookInfoByBot = useBotStore((s) => s.webhookInfoByBot)
  const isTestingChannel = useBotStore((s) =>
    bot ? Boolean(s.testingChannelBotIds[bot.id]) : false
  )

  const initialPreset = BOT_ROLE_TEMPLATES[bot?.roleTemplate ?? 'pm_coordinator']
  const initialChannelCfg = parseChannelConfig(bot?.channelConfigJson)
  const initialKeywords = bot
    ? parseEscalationKeywords(bot.escalationRulesJson)
    : [...DEFAULT_ESCALATION_KEYWORDS]

  const [roleTemplate, setRoleTemplate] = useState<BotRoleTemplate>(
    bot?.roleTemplate ?? 'pm_coordinator'
  )
  const [name, setName] = useState(bot?.name ?? initialPreset.defaultName)
  const [avatarEmoji, setAvatarEmoji] = useState(bot?.avatarEmoji ?? initialPreset.emoji)
  const [projectId, setProjectId] = useState<string | null>(
    bot ? bot.projectId : defaultProjectId
  )
  const [channelType, setChannelType] = useState<BotChannelType>(
    bot?.channelType ?? 'local_simulator'
  )
  const [webhookUrl, setWebhookUrl] = useState(initialChannelCfg.webhookUrl)
  const [channelSecret, setChannelSecret] = useState(initialChannelCfg.secret)
  const [botToken, setBotToken] = useState(initialChannelCfg.botToken)
  const [chatId, setChatId] = useState(initialChannelCfg.chatId)
  const [webhookSecret, setWebhookSecret] = useState(bot?.webhookSecret ?? '')

  const [provider, setProvider] = useState<ProviderId>(
    bot?.provider ?? settings.defaultProvider ?? 'antigravity'
  )
  const [modelId, setModelId] = useState<string | null>(
    bot ? bot.modelId : settings.defaultModelId
  )
  const [effort, setEffort] = useState<EffortLevel | null>(
    bot ? bot.effort : settings.defaultEffort
  )
  const [autoReplyPolicy, setAutoReplyPolicy] = useState<BotAutoReplyPolicy>(
    bot?.autoReplyPolicy ?? 'confirm_sensitive'
  )
  const [escalationKeywords, setEscalationKeywords] = useState<string[]>(initialKeywords)
  const [keywordDraft, setKeywordDraft] = useState('')
  const [patrolIntervalMin, setPatrolIntervalMin] = useState<number>(
    bot?.patrolIntervalMin ?? 30
  )
  const [personaMd, setPersonaMd] = useState(bot?.personaMd ?? initialPreset.personaMd)
  const [memoryMd, setMemoryMd] = useState(bot?.memoryMd ?? '')

  const [activeSection, setActiveSection] = useState<BotWorkspaceSection>(initialSection)
  const [soulViewMode, setSoulViewMode] = useState<'edit' | 'preview'>('edit')
  const [memoryViewMode, setMemoryViewMode] = useState<'edit' | 'preview'>('edit')
  const [copilotOpen, setCopilotOpen] = useState(true)
  const [triggerPrompt, setTriggerPrompt] = useState<CopilotTriggerPrompt | null>(null)
  const triggerNonceRef = useRef(0)

  const [submitting, setSubmitting] = useState(false)
  const [savingForSim, setSavingForSim] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [copiedField, setCopiedField] = useState<'url' | 'curl' | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const editorFeedback = useZoneFeedback({ successDurationMs: 2200 })
  const channelTestFeedback = useZoneFeedback({ successDurationMs: 3200 })

  const [savedSignature, setSavedSignature] = useState<string | null>(() =>
    mode === 'edit' && bot
      ? buildSnapshotSignature({
          name: bot.name,
          avatarEmoji: bot.avatarEmoji,
          roleTemplate: bot.roleTemplate,
          projectId: bot.projectId,
          channelType: bot.channelType,
          webhookUrl: initialChannelCfg.webhookUrl,
          channelSecret: initialChannelCfg.secret,
          botToken: initialChannelCfg.botToken,
          chatId: initialChannelCfg.chatId,
          webhookSecret: bot.webhookSecret,
          provider: bot.provider,
          modelId: bot.modelId,
          effort: bot.effort,
          autoReplyPolicy: bot.autoReplyPolicy,
          escalationKeywords: initialKeywords,
          patrolIntervalMin: bot.patrolIntervalMin,
          personaMd: bot.personaMd,
          memoryMd: bot.memoryMd
        })
      : null
  )

  const currentSignature = useMemo(
    () =>
      buildSnapshotSignature({
        name,
        avatarEmoji,
        roleTemplate,
        projectId,
        channelType,
        webhookUrl,
        channelSecret,
        botToken,
        chatId,
        webhookSecret,
        provider,
        modelId,
        effort,
        autoReplyPolicy,
        escalationKeywords,
        patrolIntervalMin,
        personaMd,
        memoryMd
      }),
    [
      avatarEmoji,
      autoReplyPolicy,
      botToken,
      channelSecret,
      channelType,
      chatId,
      effort,
      escalationKeywords,
      memoryMd,
      modelId,
      name,
      patrolIntervalMin,
      personaMd,
      projectId,
      provider,
      roleTemplate,
      webhookSecret,
      webhookUrl
    ]
  )

  const isDirty = mode === 'create' || savedSignature !== currentSignature

  useEffect(() => {
    void ensureProviderModels(provider)
  }, [provider, ensureProviderModels])

  useEffect(() => {
    if (bot?.id) {
      void loadWebhookInfo(bot.id)
    } else {
      void loadWebhookInfo(null)
    }
  }, [bot?.id, loadWebhookInfo])

  const providerOptions = useMemo(() => {
    const probedMap = new Map(providers.map((p) => [p.id, p]))
    return CORE_PROVIDER_IDS.map((id) => {
      const probed = probedMap.get(id)
      return {
        id,
        label: probed?.name ?? id,
        available: probed ? probed.installed : true
      }
    })
  }, [providers])

  const availableModels = modelsByProvider[provider] ?? []
  const loadingModels = Boolean(loadingModelsByProvider[provider])
  const selectedProject = projectId ? (projects.find((p) => p.id === projectId) ?? null) : null
  const channelMeta = BOT_CHANNEL_META[channelType]
  const currentPreset = BOT_ROLE_TEMPLATES[roleTemplate]
  const activeWebhookInfo = bot ? (webhookInfoByBot[bot.id] ?? webhookInfo) : webhookInfo

  const selectedPatrolLabel =
    PATROL_INTERVAL_OPTIONS.find((opt) => opt.value === patrolIntervalMin)?.label ??
    `每 ${patrolIntervalMin} 分钟`
  const selectedEffortLabel =
    EFFORT_OPTIONS.find((opt) => opt.value === effort)?.label ?? '跟随默认'

  const sampleCurl = useMemo(() => {
    if (!bot) return null
    if (activeWebhookInfo?.sampleCurl) return activeWebhookInfo.sampleCurl
    if (!activeWebhookInfo?.botUrl) return null
    const secret = webhookSecret.trim() || activeWebhookInfo.secret || bot.webhookSecret
    const headerPart = secret ? ` \\\n  -H "x-bot-secret: ${secret}"` : ''
    return `curl -X POST "${activeWebhookInfo.botUrl}"${headerPart} \\\n  -H "Content-Type: application/json" \\\n  -d '{"senderName":"外部群成员","content":"查询当前里程碑进度"}'`
  }, [activeWebhookInfo, bot, webhookSecret])

  const handleApplyRoleTemplate = (nextRole: BotRoleTemplate): void => {
    const prevPreset = BOT_ROLE_TEMPLATES[roleTemplate]
    const nextPreset = BOT_ROLE_TEMPLATES[nextRole]
    const defaults = ROLE_TEMPLATE_DEFAULTS[nextRole]

    setRoleTemplate(nextRole)
    if (!name.trim() || name.trim() === prevPreset.defaultName) {
      setName(nextPreset.defaultName)
    }
    setAvatarEmoji(nextPreset.emoji)
    setPersonaMd(nextPreset.personaMd)
    setEscalationKeywords([...defaults.keywords])
    setAutoReplyPolicy(defaults.autoReplyPolicy)
    setPatrolIntervalMin(defaults.patrolIntervalMin)
    editorFeedback.triggerSuccess(
      `已套用「${nextPreset.label}」模板（人设、关键词、回复策略与巡检周期）`
    )
  }

  const commitKeywordDraft = (rawInput: string): void => {
    const tokens = rawInput
      .split(/[,，、;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (tokens.length === 0) {
      setKeywordDraft('')
      return
    }
    setEscalationKeywords((prev) => normalizeKeywordList([...prev, ...tokens]))
    setKeywordDraft('')
  }

  const removeKeyword = (target: string): void => {
    setEscalationKeywords((prev) => prev.filter((kw) => kw !== target))
  }

  const buildChannelConfigPayload = (): string =>
    serializeChannelConfig({
      webhookUrl,
      secret: channelSecret,
      botToken,
      chatId
    })

  const persistBot = async (): Promise<BotRecord | null> => {
    const trimmedName = name.trim()
    if (!trimmedName) {
      setErrorMessage('请输入 BOT 名称')
      return null
    }

    const pendingKeywords = keywordDraft.trim()
      ? normalizeKeywordList([
          ...escalationKeywords,
          ...keywordDraft
            .split(/[,，、;\n]+/)
            .map((s) => s.trim())
            .filter(Boolean)
        ])
      : escalationKeywords

    if (keywordDraft.trim()) {
      setEscalationKeywords(pendingKeywords)
      setKeywordDraft('')
    }

    const channelConfigJson = buildChannelConfigPayload()
    const escalationRulesJson = serializeEscalationRules(pendingKeywords)

    if (mode === 'create' || !bot) {
      const created = await createBot({
        projectId,
        name: trimmedName,
        roleTemplate,
        avatarEmoji: avatarEmoji.trim() || '🤖',
        personaMd: personaMd.trim(),
        memoryMd: memoryMd.trim(),
        channelType,
        channelConfigJson,
        webhookSecret: webhookSecret.trim() || undefined,
        provider,
        modelId,
        effort,
        autoReplyPolicy,
        escalationRulesJson,
        patrolIntervalMin,
        status: 'active'
      })
      // Promote any draft AI tuning thread so the newly created BOT inherits it cleanly
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          const draftStorageKey = `workbench.copilot.thread.bot-tune:draft:${defaultProjectId ?? 'all'}`
          const draftThreadId = window.localStorage.getItem(draftStorageKey)
          if (draftThreadId) {
            window.localStorage.setItem(
              `workbench.copilot.thread.bot-tune:${created.id}`,
              draftThreadId
            )
            window.localStorage.removeItem(draftStorageKey)
          }
        }
      } catch {
        // Ignore storage errors
      }
      return created
    }

    const updated = await updateBot(bot.id, {
      projectId,
      name: trimmedName,
      roleTemplate,
      avatarEmoji: avatarEmoji.trim() || '🤖',
      personaMd: personaMd.trim(),
      memoryMd: memoryMd.trim(),
      channelType,
      channelConfigJson,
      webhookSecret: webhookSecret.trim(),
      provider,
      modelId,
      effort,
      autoReplyPolicy,
      escalationRulesJson,
      patrolIntervalMin
    })
    return updated ?? bot
  }

  const handleSave = async (): Promise<void> => {
    if (submitting || savingForSim) return
    setSubmitting(true)
    setErrorMessage(null)

    try {
      const saved = await persistBot()
      if (!saved) return
      const nextCfg = parseChannelConfig(saved.channelConfigJson)
      const nextKeywords = parseEscalationKeywords(saved.escalationRulesJson)
      setWebhookSecret(saved.webhookSecret)
      setSavedSignature(
        buildSnapshotSignature({
          name: saved.name,
          avatarEmoji: saved.avatarEmoji,
          roleTemplate: saved.roleTemplate,
          projectId: saved.projectId,
          channelType: saved.channelType,
          webhookUrl: nextCfg.webhookUrl,
          channelSecret: nextCfg.secret,
          botToken: nextCfg.botToken,
          chatId: nextCfg.chatId,
          webhookSecret: saved.webhookSecret,
          provider: saved.provider,
          modelId: saved.modelId,
          effort: saved.effort,
          autoReplyPolicy: saved.autoReplyPolicy,
          escalationKeywords: nextKeywords,
          patrolIntervalMin: saved.patrolIntervalMin,
          personaMd: saved.personaMd,
          memoryMd: saved.memoryMd
        })
      )
      editorFeedback.triggerSuccess(
        mode === 'create' ? `已创建 BOT「${saved.name}」` : `已保存「${saved.name}」配置`
      )
      onSaved?.(saved)
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '保存失败，请检查配置后重试')
    } finally {
      setSubmitting(false)
    }
  }

  const handleSaveRef = useRef(handleSave)
  useEffect(() => {
    handleSaveRef.current = handleSave
  })

  const handleSaveAndSimulate = async (): Promise<void> => {
    if (submitting || savingForSim) return
    setSavingForSim(true)
    setErrorMessage(null)

    try {
      const saved = await persistBot()
      if (!saved) return
      showToast(`已保存「${saved.name}」，正在前往仿真验证`, 'success')
      onSaveAndSimulate?.(saved)
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '保存失败，请检查配置后重试')
    } finally {
      setSavingForSim(false)
    }
  }

  // Global Cmd/Ctrl+S shortcut inside the editor
  useEffect(() => {
    const onWindowKeyDown = (e: KeyboardEvent): void => {
      if (e.isComposing || e.keyCode === 229) return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void handleSaveRef.current()
      }
    }
    window.addEventListener('keydown', onWindowKeyDown)
    return () => window.removeEventListener('keydown', onWindowKeyDown)
  }, [])

  const handleTestChannelLive = async (): Promise<void> => {
    if (!bot || isTestingChannel) return
    channelTestFeedback.clear()
    try {
      await updateBot(bot.id, {
        channelType,
        channelConfigJson: buildChannelConfigPayload(),
        webhookSecret: webhookSecret.trim()
      })
      const result = await testBotChannel(bot.id)
      if (result.ok) {
        channelTestFeedback.triggerSuccess(
          `连接正常 (${result.latencyMs}ms) · ${result.detail}`
        )
      } else {
        channelTestFeedback.triggerError(`连接失败 · ${result.detail}`)
      }
    } catch (err) {
      channelTestFeedback.triggerError(
        err instanceof Error ? err.message : '渠道连通性测试失败'
      )
    }
  }

  const handleCopyText = async (text: string, field: 'url' | 'curl', label: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedField(field)
      showToast(`已复制${label}`, 'success')
      globalThis.setTimeout(() => {
        setCopiedField((curr) => (curr === field ? null : curr))
      }, 1600)
    } catch {
      showToast('复制失败，请手动选中复制', 'error')
    }
  }

  const handleDelete = async (): Promise<void> => {
    if (!bot || deleting) return
    setDeleting(true)
    try {
      await deleteBot(bot.id)
      showToast(`已删除 BOT「${bot.name}」`, 'info')
      onDeleted?.(bot.id)
      onClose()
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '删除失败，请重试')
      setDeleting(false)
      setConfirmDelete(false)
    }
  }

  const handleTriggerAiPolishSoul = (): void => {
    setCopilotOpen(true)
    triggerNonceRef.current += 1
    setTriggerPrompt({
      nonce: triggerNonceRef.current,
      text:
        '请结合当前 BOT 的角色定位、绑定工程与已有配置，帮我深度打磨一份专业、可执行的 SOUL.md 人设规范与职责边界，并检查敏感升级关键词与巡检周期是否合理，通过 bot-patch 返回完整修改建议。'
    })
  }

  const getSystemContextPrompt = (): string => {
    const projectSummary = selectedProject
      ? `${selectedProject.name} (rootPath: ${selectedProject.rootPath})`
      : '跨项目总控（覆盖工作台全部工程）'

    return [
      '你是 CodeKanban 工作台的「BOT AI 调教助手」，负责帮助用户打磨协作 BOT 的人设（SOUL.md）、长期记忆（MEMORY.md）、敏感升级关键词、回复策略与定时巡检配置。',
      '',
      '当前 BOT 配置状态：',
      `- 名称：${name.trim() || '(未命名)'}`,
      `- 头像 Emoji：${avatarEmoji}`,
      `- 角色模板：${roleTemplate}（${BOT_ROLE_TEMPLATES[roleTemplate].label}）`,
      `- 绑定工程：${projectSummary}`,
      `- 消息渠道：${channelType}（${BOT_CHANNEL_META[channelType].label}）`,
      `- 自动回复策略：${autoReplyPolicy}（${BOT_AUTO_REPLY_LABELS[autoReplyPolicy].label}）`,
      `- 主动巡检周期：${patrolIntervalMin === 0 ? '关闭（仅手动巡检）' : `每 ${patrolIntervalMin} 分钟`}`,
      `- 敏感升级触发词：${escalationKeywords.length > 0 ? escalationKeywords.join('、') : '(空)'}`,
      '',
      '当前 SOUL.md（personaMd）：',
      personaMd.trim() || '(空)',
      '',
      '当前 MEMORY.md（memoryMd）：',
      memoryMd.trim() || '(空)',
      '',
      '输出规范：',
      '1. 先用简洁清晰的中文说明你的调优思路与关键变更点。',
      '2. 如需修改左侧配置，在回复末尾输出一个 ```bot-patch JSON 代码块，仅包含需要更新的字段：',
      '   {',
      '     "name"?: string,',
      '     "avatarEmoji"?: string,',
      '     "roleTemplate"?: "pm_coordinator" | "spec_architect" | "dev_pusher" | "qa_gatekeeper" | "support_triage" | "custom",',
      '     "personaMd"?: string,',
      '     "memoryMd"?: string,',
      '     "autoReplyPolicy"?: "auto" | "confirm_sensitive" | "manual_only",',
      '     "escalationKeywords"?: string[],',
      '     "patrolIntervalMin"?: number,',
      '     "summary"?: string',
      '   }',
      '3. 所有值严格遵守上述枚举与 JSON 转义规则，切勿输出多余注释。'
    ].join('\n')
  }

  const handleApplyBotPatch = (patch: BotPatchPayload): void => {
    if (patch.name !== undefined) setName(patch.name)
    if (patch.avatarEmoji !== undefined) setAvatarEmoji(patch.avatarEmoji)
    if (patch.roleTemplate !== undefined) setRoleTemplate(patch.roleTemplate)
    if (patch.personaMd !== undefined) setPersonaMd(patch.personaMd)
    if (patch.memoryMd !== undefined) setMemoryMd(patch.memoryMd)
    if (patch.autoReplyPolicy !== undefined) setAutoReplyPolicy(patch.autoReplyPolicy)
    if (patch.escalationKeywords !== undefined) {
      setEscalationKeywords(normalizeKeywordList(patch.escalationKeywords))
    }
    if (patch.patrolIntervalMin !== undefined) {
      setPatrolIntervalMin(patch.patrolIntervalMin)
    }

    // Focus the relevant document tab so the user immediately sees the applied update
    if (patch.personaMd !== undefined && activeSection === 'channel') {
      setActiveSection('soul')
    } else if (
      patch.memoryMd !== undefined &&
      patch.personaMd === undefined &&
      activeSection !== 'memory'
    ) {
      setActiveSection('memory')
    }

    const summary = summarizeBotPatch(patch)
    editorFeedback.triggerSuccess(
      summary.length > 0
        ? `已应用 AI 调教方案（${summary.slice(0, 2).join('；')}），点击「保存」生效`
        : '已应用 AI 调教方案至当前草稿，点击「保存」生效'
    )
  }

  const copilotPatchAction = {
    label: '应用到 BOT 配置',
    onApply: handleApplyBotPatch
  }

  // CRITICAL: NEVER pass bot.homeThreadId to existingThreadId — reserved for live inbound IM!
  const copilotEntityKey = bot
    ? `bot-tune:${bot.id}`
    : `bot-tune:draft:${defaultProjectId ?? 'all'}`

  const isKeywordsDefault = useMemo(() => {
    if (escalationKeywords.length !== DEFAULT_ESCALATION_KEYWORDS.length) return false
    return DEFAULT_ESCALATION_KEYWORDS.every((kw, idx) => escalationKeywords[idx] === kw)
  }, [escalationKeywords])

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden bg-[var(--surface-canvas)]">
      {/* Left Document & Config Canvas */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {/* Compact Top Action Bar */}
        <div className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-whisper)] px-6">
          <div className="flex min-w-0 items-center gap-2">
            {!hasExternalBackNavigation && (
              <Button variant="ghost" size="sm" onClick={onClose} className="h-7 px-2 text-xs">
                <ArrowLeft className="size-3.5" />
                <span>返回 BOT 指挥中心</span>
              </Button>
            )}

            {mode === 'edit' && bot ? (
              <span
                className={cn(
                  'inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium',
                  BOT_STATUS_META[bot.status].badgeClass
                )}
              >
                <span className={cn('size-1.5 rounded-full', BOT_STATUS_META[bot.status].dotClass)} />
                <span>{BOT_STATUS_META[bot.status].label}</span>
              </span>
            ) : (
              <span className="inline-flex shrink-0 items-center rounded-full bg-[var(--surface-pill)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                新建 BOT
              </span>
            )}

            {isDirty ? (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-500/12 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                <span className="size-1.5 rounded-full bg-amber-500" />
                <span>未保存修改</span>
              </span>
            ) : (
              <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-[var(--text-tertiary)]">
                <Check className="size-3 text-emerald-500" />
                <span>已同步</span>
              </span>
            )}
          </div>

          {/* Right Toolbar Controls (p-1 -m-1 focus-ring clearance) */}
          <div className="thin-scroll -m-1 flex shrink-0 items-center gap-1.5 overflow-x-auto p-1">
            {mode === 'edit' && bot && (
              confirmDelete ? (
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    variant="destructive"
                    size="sm"
                    disabled={deleting}
                    onClick={() => void handleDelete()}
                    className="h-7 px-2.5 text-xs"
                  >
                    {deleting ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="size-3.5" />
                    )}
                    <span>确认删除</span>
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={deleting}
                    onClick={() => setConfirmDelete(false)}
                    className="h-7 px-2 text-xs"
                  >
                    取消
                  </Button>
                </div>
              ) : (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setConfirmDelete(true)}
                  className="h-7 px-2 text-xs text-rose-500 hover:bg-rose-500/10 hover:text-rose-600 dark:text-rose-400"
                >
                  <Trash2 className="size-3.5" />
                  <span>删除</span>
                </Button>
              )
            )}

            <Button
              variant="ghost"
              size="sm"
              onClick={() => setCopilotOpen((v) => !v)}
              className={cn(
                'h-7 px-2.5 text-xs font-medium',
                copilotOpen && 'bg-[var(--surface-active)] text-[var(--text-primary)]'
              )}
            >
              <Sparkles className="size-3.5 text-blue-500" />
              <span>AI 调教助手</span>
            </Button>

            {onSaveAndSimulate && (
              <Button
                variant="soft"
                size="sm"
                disabled={submitting || savingForSim || !name.trim()}
                onClick={() => void handleSaveAndSimulate()}
                className="h-7 px-2.5 text-xs"
              >
                {savingForSim ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <PlayCircle className="size-3.5" />
                )}
                <span>保存并去仿真验证</span>
              </Button>
            )}

            <Button
              variant="primary"
              size="sm"
              disabled={submitting || savingForSim || !name.trim()}
              onClick={() => void handleSave()}
              className="h-7 px-3 text-xs"
            >
              {submitting ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Save className="size-3.5" />
              )}
              <span>{mode === 'create' ? '创建 BOT' : '保存 BOT'}</span>
            </Button>
          </div>
        </div>

        {/* Inline Error / Zone Feedback Banner (borderless, unrounded semantic tint) */}
        {errorMessage && (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-whisper)] bg-rose-500/[0.06] px-6 py-2 text-xs text-rose-600 dark:bg-rose-500/[0.12] dark:text-rose-400">
            <span className="inline-flex items-center gap-1.5">
              <AlertCircle className="size-3.5 shrink-0" />
              <span>{errorMessage}</span>
            </span>
            <button
              type="button"
              aria-label="关闭错误提示"
              onClick={() => setErrorMessage(null)}
              className="inline-flex size-5 cursor-pointer items-center justify-center rounded hover:bg-rose-500/10"
            >
              <X className="size-3" />
            </button>
          </div>
        )}

        {!errorMessage && editorFeedback.tone !== 'idle' && editorFeedback.message && (
          <div
            className={cn(
              'flex shrink-0 items-center gap-2 border-b border-[var(--border-whisper)] px-6 py-2 text-xs transition-colors duration-300',
              editorFeedback.className,
              editorFeedback.textClassName
            )}
          >
            {editorFeedback.tone === 'success' ? (
              <CheckCircle2 className="size-3.5 shrink-0" />
            ) : (
              <AlertCircle className="size-3.5 shrink-0" />
            )}
            <span>{editorFeedback.message}</span>
          </div>
        )}

        {/* Scrollable Editorial Workspace */}
        <div className="thin-scroll min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable] px-8 py-6">
          <div className="mx-auto w-full max-w-[840px] space-y-6">
            {/* 1. Header Identity Row + Role Template Quick-Apply Pill Strip */}
            <section className="space-y-4">
              <div className="flex items-center gap-3">
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <button
                        type="button"
                        aria-label="选择 BOT 徽标表情"
                        className="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-xl bg-[var(--surface-pill)] text-2xl leading-none transition-colors hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                      >
                        {avatarEmoji}
                      </button>
                    }
                  />
                  <DropdownMenuContent side="bottom" align="start" className="min-w-[220px]">
                    <div className="grid grid-cols-4 gap-1 p-1">
                      {AVATAR_EMOJI_CHOICES.map((em) => (
                        <button
                          key={em}
                          type="button"
                          onClick={() => setAvatarEmoji(em)}
                          className={cn(
                            'flex h-9 cursor-pointer items-center justify-center rounded-md text-lg transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                            avatarEmoji === em && 'bg-[var(--surface-active)]'
                          )}
                        >
                          {em}
                        </button>
                      ))}
                    </div>
                  </DropdownMenuContent>
                </DropdownMenu>

                <div className="-m-1 min-w-0 flex-1 p-1">
                  <input
                    id="bot-workspace-name"
                    type="text"
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value)
                      if (errorMessage) setErrorMessage(null)
                    }}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return
                      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                        e.preventDefault()
                        void handleSave()
                      }
                    }}
                    placeholder="输入 BOT 名称，例如：CodeKanban 发布守门员…"
                    className="w-full rounded-md bg-transparent px-1 py-0.5 text-2xl font-semibold tracking-tight text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)]/70 focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                  />
                </div>
              </div>

              {/* Role Template Quick-Apply Pill Strip */}
              <div className="space-y-1.5">
                <div className="thin-scroll -m-1 flex items-center gap-1.5 overflow-x-auto p-1">
                  <span className="shrink-0 text-[11px] font-medium text-[var(--text-tertiary)]">
                    角色模板：
                  </span>
                  {BOT_ROLE_TEMPLATE_ORDER.map((key) => {
                    const preset = BOT_ROLE_TEMPLATES[key]
                    const selected = roleTemplate === key
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => handleApplyRoleTemplate(key)}
                        className={cn(
                          'inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs transition-[background-color,color] duration-140 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                          selected
                            ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                            : 'bg-[var(--surface-pill)]/70 text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
                        )}
                      >
                        <span className="text-sm leading-none">{preset.emoji}</span>
                        <span>{preset.label}</span>
                      </button>
                    )
                  })}
                </div>
                <p className="text-[11.5px] leading-relaxed text-[var(--text-tertiary)]">
                  {currentPreset.summary}
                </p>
              </div>
            </section>

            {/* 2. Inline Hairline Property Strip (flat layout, ZERO nested cards) */}
            <section className="space-y-3 border-y border-[var(--border-whisper)] py-3.5">
              <div className="-m-1 flex flex-wrap items-center gap-x-5 gap-y-2.5 p-1">
                {/* Bound Project */}
                <div className="flex items-center gap-1.5">
                  <span className="text-[11.5px] text-[var(--text-tertiary)]">绑定项目</span>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <button
                          type="button"
                          className="inline-flex h-7 max-w-[200px] cursor-pointer items-center gap-1.5 rounded-md bg-[var(--surface-pill)] px-2 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                        >
                          {selectedProject ? (
                            <FolderGit2 className="size-3 shrink-0 text-[var(--text-secondary)]" />
                          ) : (
                            <Globe className="size-3 shrink-0 text-[var(--text-secondary)]" />
                          )}
                          <span className="truncate">
                            {selectedProject ? selectedProject.name : '跨项目总控'}
                          </span>
                          <ChevronDown className="size-3 shrink-0 text-[var(--text-tertiary)]" />
                        </button>
                      }
                    />
                    <DropdownMenuContent side="bottom" align="start" className="w-[260px]">
                      <DropdownMenuItem onClick={() => setProjectId(null)}>
                        <Globe className="size-3.5 text-[var(--text-secondary)]" />
                        <span className="flex-1 truncate">跨项目总控（全部工程）</span>
                        {projectId === null && <Check className="size-3.5" />}
                      </DropdownMenuItem>
                      {projects.length > 0 && <DropdownMenuSeparator />}
                      {projects.map((proj) => (
                        <DropdownMenuItem key={proj.id} onClick={() => setProjectId(proj.id)}>
                          <FolderGit2 className="size-3.5 text-[var(--text-secondary)]" />
                          <span className="flex-1 truncate">{proj.name}</span>
                          {projectId === proj.id && <Check className="size-3.5" />}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>

                {/* Engine Provider / Model / Effort */}
                <div className="flex items-center gap-1.5">
                  <span className="text-[11.5px] text-[var(--text-tertiary)]">推理引擎</span>
                  <div className="flex items-center gap-1">
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <button
                            type="button"
                            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md bg-[var(--surface-pill)] px-2 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                          >
                            <span className="max-w-[110px] truncate">
                              {providerOptions.find((p) => p.id === provider)?.label ?? provider}
                            </span>
                            <ChevronDown className="size-3 shrink-0 text-[var(--text-tertiary)]" />
                          </button>
                        }
                      />
                      <DropdownMenuContent side="bottom" align="start">
                        {providerOptions.map((item) => (
                          <DropdownMenuItem
                            key={item.id}
                            onClick={() => {
                              setProvider(item.id)
                              setModelId(null)
                            }}
                          >
                            <span className="flex-1 truncate">{item.label}</span>
                            {!item.available && (
                              <span className="text-[10.5px] text-[var(--text-tertiary)]">
                                未安装
                              </span>
                            )}
                            {provider === item.id && <Check className="size-3.5" />}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>

                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <button
                            type="button"
                            className="inline-flex h-7 max-w-[160px] cursor-pointer items-center gap-1 rounded-md bg-[var(--surface-pill)] px-2 text-xs text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                          >
                            <span className="truncate">
                              {loadingModels
                                ? '加载模型…'
                                : (availableModels.find((m) => m.id === modelId)?.label ??
                                  modelId ??
                                  '默认模型')}
                            </span>
                            <ChevronDown className="size-3 shrink-0 text-[var(--text-tertiary)]" />
                          </button>
                        }
                      />
                      <DropdownMenuContent
                        side="bottom"
                        align="start"
                        className="max-h-[240px] overflow-y-auto"
                      >
                        <DropdownMenuItem onClick={() => setModelId(null)}>
                          <span className="flex-1">跟随默认模型</span>
                          {modelId === null && <Check className="size-3.5" />}
                        </DropdownMenuItem>
                        {availableModels.length > 0 && <DropdownMenuSeparator />}
                        {availableModels.map((m) => (
                          <DropdownMenuItem key={m.id} onClick={() => setModelId(m.id)}>
                            <span className="flex-1 truncate">{m.label}</span>
                            {modelId === m.id && <Check className="size-3.5" />}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>

                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <button
                            type="button"
                            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md bg-[var(--surface-pill)] px-2 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                          >
                            <span>{selectedEffortLabel}</span>
                            <ChevronDown className="size-3 shrink-0 text-[var(--text-tertiary)]" />
                          </button>
                        }
                      />
                      <DropdownMenuContent side="bottom" align="start">
                        {EFFORT_OPTIONS.map((opt) => (
                          <DropdownMenuItem key={opt.label} onClick={() => setEffort(opt.value)}>
                            <span className="flex-1">{opt.label}</span>
                            {effort === opt.value && <Check className="size-3.5" />}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>

                {/* Auto-Reply Policy */}
                <div className="flex items-center gap-1.5">
                  <span className="text-[11.5px] text-[var(--text-tertiary)]">自动回复</span>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <button
                          type="button"
                          className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md bg-[var(--surface-pill)] px-2 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                        >
                          <span>{BOT_AUTO_REPLY_LABELS[autoReplyPolicy].label}</span>
                          <ChevronDown className="size-3 shrink-0 text-[var(--text-tertiary)]" />
                        </button>
                      }
                    />
                    <DropdownMenuContent side="bottom" align="start" className="w-[290px]">
                      {AUTO_REPLY_ORDER.map((pol) => (
                        <DropdownMenuItem
                          key={pol}
                          onClick={() => setAutoReplyPolicy(pol)}
                          className="flex items-start gap-2 py-2"
                        >
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="text-xs font-medium text-[var(--text-primary)]">
                              {BOT_AUTO_REPLY_LABELS[pol].label}
                            </div>
                            <div className="text-[11px] leading-snug text-[var(--text-tertiary)]">
                              {BOT_AUTO_REPLY_LABELS[pol].description}
                            </div>
                          </div>
                          {autoReplyPolicy === pol && (
                            <Check className="mt-0.5 size-3.5 shrink-0" />
                          )}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>

                {/* Patrol Interval */}
                <div className="flex items-center gap-1.5">
                  <span className="text-[11.5px] text-[var(--text-tertiary)]">主动巡检</span>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <button
                          type="button"
                          className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md bg-[var(--surface-pill)] px-2 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                        >
                          <RefreshCw className="size-3 text-[var(--text-tertiary)]" />
                          <span>{selectedPatrolLabel}</span>
                          <ChevronDown className="size-3 shrink-0 text-[var(--text-tertiary)]" />
                        </button>
                      }
                    />
                    <DropdownMenuContent side="bottom" align="start">
                      {PATROL_INTERVAL_OPTIONS.map((opt) => (
                        <DropdownMenuItem
                          key={opt.value}
                          onClick={() => setPatrolIntervalMin(opt.value)}
                        >
                          <span className="flex-1">{opt.label}</span>
                          {patrolIntervalMin === opt.value && <Check className="size-3.5" />}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>

              {/* Escalation Keywords Editable Pill Row */}
              <div className="space-y-2 border-t border-[var(--border-whisper)]/60 pt-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                    敏感升级触发词
                    <span className="ml-1.5 font-normal text-[var(--text-tertiary)]">
                      命中任一词自动转入「待我拍板」队列
                    </span>
                  </span>
                  {!isKeywordsDefault && (
                    <button
                      type="button"
                      onClick={() => setEscalationKeywords([...DEFAULT_ESCALATION_KEYWORDS])}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--text-tertiary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                    >
                      <RotateCcw className="size-3" />
                      <span>恢复默认</span>
                    </button>
                  )}
                </div>

                <div className="-m-1 flex flex-wrap items-center gap-1.5 p-1">
                  {escalationKeywords.map((kw) => (
                    <span
                      key={kw}
                      className="inline-flex h-6 items-center gap-1 rounded-md bg-[var(--surface-pill)] pr-1 pl-2 text-xs text-[var(--text-primary)]"
                    >
                      <span>{kw}</span>
                      <button
                        type="button"
                        aria-label={`移除触发词 ${kw}`}
                        onClick={() => removeKeyword(kw)}
                        className="inline-flex size-4 cursor-pointer items-center justify-center rounded text-[var(--text-tertiary)] transition-colors hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                      >
                        <X className="size-2.5" />
                      </button>
                    </span>
                  ))}

                  <div className="inline-flex items-center gap-1">
                    <input
                      type="text"
                      value={keywordDraft}
                      onChange={(e) => setKeywordDraft(e.target.value)}
                      onBlur={() => {
                        if (keywordDraft.trim()) {
                          commitKeywordDraft(keywordDraft)
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.keyCode === 229) return
                        if (e.key === 'Enter' || e.key === ',' || e.key === '，') {
                          e.preventDefault()
                          commitKeywordDraft(keywordDraft)
                        } else if (
                          e.key === 'Backspace' &&
                          !keywordDraft &&
                          escalationKeywords.length > 0
                        ) {
                          setEscalationKeywords((prev) => prev.slice(0, -1))
                        }
                      }}
                      aria-label="新增敏感升级触发词"
                      placeholder="+ 添加触发词，回车确认"
                      className="h-6 w-[148px] rounded-md bg-[var(--surface-pill)]/60 px-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:bg-[var(--surface-pill)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                    />
                    {keywordDraft.trim() && (
                      <button
                        type="button"
                        aria-label="确认添加触发词"
                        onClick={() => commitKeywordDraft(keywordDraft)}
                        className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md bg-[var(--surface-pill)] text-[var(--text-secondary)] hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                      >
                        <Plus className="size-3" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </section>

            {/* 3. Spacious Document & Channel Tabs */}
            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="-m-1 overflow-x-auto p-1">
                  <Tabs
                    value={activeSection}
                    onValueChange={(value) => {
                      if (value === 'soul' || value === 'memory' || value === 'channel') {
                        setActiveSection(value)
                      }
                    }}
                  >
                    <TabsList size="sm" variant="pill">
                      <TabsTab value="soul">人设规范 (SOUL.md)</TabsTab>
                      <TabsTab value="memory">长期记忆 (MEMORY.md)</TabsTab>
                      <TabsTab value="channel">
                        <span>IM 渠道与接入</span>
                        <span className="rounded bg-[var(--surface-pill)] px-1.5 py-0.5 text-[10.5px] font-normal text-[var(--text-tertiary)]">
                          {channelMeta.shortLabel}
                        </span>
                      </TabsTab>
                    </TabsList>
                  </Tabs>
                </div>

                {/* Contextual Right Controls per Active Tab */}
                {activeSection === 'soul' && (
                  <div className="-m-1 flex items-center gap-2 p-1">
                    <Tabs
                      value={soulViewMode}
                      onValueChange={(v) => {
                        if (v === 'edit' || v === 'preview') setSoulViewMode(v)
                      }}
                    >
                      <TabsList size="sm" variant="pill">
                        <TabsTab value="edit">
                          <PencilLine className="size-3" />
                          <span>编辑</span>
                        </TabsTab>
                        <TabsTab value="preview">
                          <Eye className="size-3" />
                          <span>预览</span>
                        </TabsTab>
                      </TabsList>
                    </Tabs>

                    <Button
                      variant="soft"
                      size="sm"
                      onClick={handleTriggerAiPolishSoul}
                      className="h-8 px-2.5 text-xs"
                    >
                      <Sparkles className="size-3.5 text-blue-500" />
                      <span>让 AI 帮我打磨人设与规则</span>
                    </Button>
                  </div>
                )}

                {activeSection === 'memory' && (
                  <div className="-m-1 flex items-center gap-2 p-1">
                    <Tabs
                      value={memoryViewMode}
                      onValueChange={(v) => {
                        if (v === 'edit' || v === 'preview') setMemoryViewMode(v)
                      }}
                    >
                      <TabsList size="sm" variant="pill">
                        <TabsTab value="edit">
                          <PencilLine className="size-3" />
                          <span>编辑</span>
                        </TabsTab>
                        <TabsTab value="preview">
                          <Eye className="size-3" />
                          <span>预览</span>
                        </TabsTab>
                      </TabsList>
                    </Tabs>
                  </div>
                )}

                {activeSection === 'channel' && (
                  <div className="-m-1 flex items-center gap-2 p-1">
                    {mode === 'edit' && bot ? (
                      <Button
                        variant="soft"
                        size="sm"
                        disabled={isTestingChannel}
                        onClick={() => void handleTestChannelLive()}
                        className="h-8 px-2.5 text-xs"
                      >
                        {isTestingChannel ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <PlugZap className="size-3.5" />
                        )}
                        <span>测试连接</span>
                      </Button>
                    ) : (
                      <Tooltip content="先点击右上角「创建 BOT」后即可测试渠道连通性" side="top">
                        <span className="inline-flex h-8 items-center rounded-lg bg-[var(--surface-pill)]/60 px-2.5 text-xs text-[var(--text-tertiary)]">
                          创建后可测试连接
                        </span>
                      </Tooltip>
                    )}
                  </div>
                )}
              </div>

              {/* Tab 1: SOUL.md */}
              {activeSection === 'soul' && (
                <div className="space-y-2">
                  <p className="text-[11.5px] leading-relaxed text-[var(--text-tertiary)]">
                    定义该 BOT 的角色定位、日常自动处理职责、回复语气，以及必须暂停并升级给真人拍板的敏感边界。支持 Markdown。
                  </p>

                  {soulViewMode === 'edit' ? (
                    <div className="-m-1 p-1">
                      <textarea
                        id="bot-workspace-soul"
                        value={personaMd}
                        onChange={(e) => setPersonaMd(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing || e.keyCode === 229) return
                          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                            e.preventDefault()
                            void handleSave()
                          }
                        }}
                        placeholder="# 角色定位&#10;&#10;描述该 BOT 的核心职责、沟通风格与升级拍板边界…"
                        className="thin-scroll min-h-[300px] w-full resize-y rounded-lg bg-[var(--surface-sidebar)]/55 px-4 py-3.5 font-mono text-[13px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                      />
                    </div>
                  ) : (
                    <div className="min-h-[300px] bg-[var(--surface-sidebar)]/40 px-4 py-3.5 text-[13px] leading-relaxed text-[var(--text-primary)]">
                      {personaMd.trim() ? (
                        <StreamingMarkdown content={personaMd} className="text-[13px]" />
                      ) : (
                        <p className="text-xs text-[var(--text-tertiary)]">
                          暂未编写 SOUL.md 内容，可切换至「编辑」模式手写，或点击上方「让 AI 帮我打磨人设与规则」。
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Tab 2: MEMORY.md */}
              {activeSection === 'memory' && (
                <div className="space-y-2">
                  <p className="text-[11.5px] leading-relaxed text-[var(--text-tertiary)]">
                    沉淀团队长期约定、发布窗口偏好与历次拍板经验。在「待我拍板」队列批准决策时勾选「沉淀为 BOT 记忆」也会自动追加到此。
                  </p>

                  {memoryViewMode === 'edit' ? (
                    <div className="-m-1 p-1">
                      <textarea
                        id="bot-workspace-memory"
                        value={memoryMd}
                        onChange={(e) => setMemoryMd(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing || e.keyCode === 229) return
                          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                            e.preventDefault()
                            void handleSave()
                          }
                        }}
                        placeholder="- 常规发布窗口为每周二、周四晚 20:00 后&#10;- 涉及数据库 Schema 变更必须附带回滚脚本再申请审批…"
                        className="thin-scroll min-h-[300px] w-full resize-y rounded-lg bg-[var(--surface-sidebar)]/55 px-4 py-3.5 font-mono text-[13px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                      />
                    </div>
                  ) : (
                    <div className="min-h-[300px] bg-[var(--surface-sidebar)]/40 px-4 py-3.5 text-[13px] leading-relaxed text-[var(--text-primary)]">
                      {memoryMd.trim() ? (
                        <StreamingMarkdown content={memoryMd} className="text-[13px]" />
                      ) : (
                        <p className="text-xs text-[var(--text-tertiary)]">
                          暂无长期记忆沉淀。可切换至「编辑」手动记录团队规范，或通过右侧 AI 调教助手整理。
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Tab 3: IM Channels & Credentials */}
              {activeSection === 'channel' && (
                <div className="space-y-4">
                  {/* 8-Channel Selector */}
                  <div className="space-y-2">
                    <div className="-m-1 grid grid-cols-4 gap-1.5 p-1">
                      {BOT_CHANNEL_ORDER.map((ch) => {
                        const meta = BOT_CHANNEL_META[ch]
                        const active = channelType === ch
                        return (
                          <button
                            key={ch}
                            type="button"
                            onClick={() => {
                              setChannelType(ch)
                              channelTestFeedback.clear()
                            }}
                            className={cn(
                              'flex h-8 cursor-pointer items-center justify-center rounded-md px-2 text-xs transition-[background-color,color] duration-140 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                              active
                                ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                                : 'bg-[var(--surface-pill)]/70 text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
                            )}
                          >
                            {meta.shortLabel}
                          </button>
                        )
                      })}
                    </div>
                    <p className="text-[11.5px] leading-relaxed text-[var(--text-tertiary)]">
                      {channelMeta.description}
                    </p>
                  </div>

                  {/* Dynamic Credential Fields */}
                  <div className="space-y-3 border-t border-[var(--border-whisper)] pt-4">
                    {channelMeta.needsWebhookUrl && (
                      <div className="space-y-1.5">
                        <label
                          htmlFor="bot-workspace-webhook-url"
                          className="block text-[11.5px] font-medium text-[var(--text-secondary)]"
                        >
                          出站 Webhook URL
                        </label>
                        <div className="-m-1 p-1">
                          <input
                            id="bot-workspace-webhook-url"
                            type="url"
                            value={webhookUrl}
                            onChange={(e) => setWebhookUrl(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.nativeEvent.isComposing || e.keyCode === 229) return
                              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                                e.preventDefault()
                                void handleSave()
                              }
                            }}
                            placeholder={
                              channelType === 'feishu'
                                ? 'https://open.feishu.cn/open-apis/bot/v2/hook/...'
                                : channelType === 'dingtalk'
                                  ? 'https://oapi.dingtalk.com/robot/send?access_token=...'
                                  : channelType === 'wecom'
                                    ? 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...'
                                    : 'https://...'
                            }
                            className="h-9 w-full rounded-lg bg-[var(--surface-pill)] px-3 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                          />
                        </div>
                      </div>
                    )}

                    {channelMeta.supportsSigningSecret && (
                      <div className="space-y-1.5">
                        <label
                          htmlFor="bot-workspace-channel-secret"
                          className="block text-[11.5px] font-medium text-[var(--text-secondary)]"
                        >
                          签名密钥 Secret（可选）
                        </label>
                        <div className="-m-1 p-1">
                          <input
                            id="bot-workspace-channel-secret"
                            type="password"
                            value={channelSecret}
                            onChange={(e) => setChannelSecret(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.nativeEvent.isComposing || e.keyCode === 229) return
                              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                                e.preventDefault()
                                void handleSave()
                              }
                            }}
                            placeholder="用于飞书 / 钉钉 HMAC-SHA256 出站加签"
                            className="h-9 w-full rounded-lg bg-[var(--surface-pill)] px-3 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                          />
                        </div>
                      </div>
                    )}

                    {channelMeta.needsTelegramToken && (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="space-y-1.5">
                          <label
                            htmlFor="bot-workspace-telegram-token"
                            className="block text-[11.5px] font-medium text-[var(--text-secondary)]"
                          >
                            Telegram Bot Token
                          </label>
                          <div className="-m-1 p-1">
                            <input
                              id="bot-workspace-telegram-token"
                              type="password"
                              value={botToken}
                              onChange={(e) => setBotToken(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                                  e.preventDefault()
                                  void handleSave()
                                }
                              }}
                              placeholder="123456789:AAH..."
                              className="h-9 w-full rounded-lg bg-[var(--surface-pill)] px-3 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                            />
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <label
                            htmlFor="bot-workspace-telegram-chatid"
                            className="block text-[11.5px] font-medium text-[var(--text-secondary)]"
                          >
                            默认 Chat ID（可选）
                          </label>
                          <div className="-m-1 p-1">
                            <input
                              id="bot-workspace-telegram-chatid"
                              type="text"
                              value={chatId}
                              onChange={(e) => setChatId(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                                  e.preventDefault()
                                  void handleSave()
                                }
                              }}
                              placeholder="-1001234567890"
                              className="h-9 w-full rounded-lg bg-[var(--surface-pill)] px-3 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                            />
                          </div>
                        </div>
                      </div>
                    )}

                    <div className="space-y-1.5">
                      <label
                        htmlFor="bot-workspace-inbound-secret"
                        className="block text-[11.5px] font-medium text-[var(--text-secondary)]"
                      >
                        本地入站 Webhook 鉴权密钥（留空自动生成）
                      </label>
                      <div className="-m-1 p-1">
                        <input
                          id="bot-workspace-inbound-secret"
                          type="text"
                          value={webhookSecret}
                          onChange={(e) => setWebhookSecret(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.nativeEvent.isComposing || e.keyCode === 229) return
                            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                              e.preventDefault()
                              void handleSave()
                            }
                          }}
                          placeholder="用于校验 POST /hooks/bot/:botId 请求头 x-bot-secret"
                          className="h-9 w-full rounded-lg bg-[var(--surface-pill)] px-3 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Live Channel Test Semantic Feedback */}
                  {channelTestFeedback.tone !== 'idle' && channelTestFeedback.message && (
                    <div
                      className={cn(
                        'flex items-center gap-2 px-3 py-2 text-xs',
                        channelTestFeedback.className,
                        channelTestFeedback.textClassName
                      )}
                    >
                      {channelTestFeedback.tone === 'success' ? (
                        <CheckCircle2 className="size-3.5 shrink-0" />
                      ) : (
                        <AlertCircle className="size-3.5 shrink-0" />
                      )}
                      <span>{channelTestFeedback.message}</span>
                    </div>
                  )}

                  {/* Local Inbound Loopback Webhook Copy Helper (flat borderless subtle tint) */}
                  <div className="space-y-2 border-t border-[var(--border-whisper)] pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)]">
                        <Terminal className="size-3.5 text-[var(--text-tertiary)]" />
                        <span>本地入站 Webhook 回调地址</span>
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10.5px]',
                            activeWebhookInfo?.running
                              ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                              : 'bg-[var(--surface-pill)] text-[var(--text-tertiary)]'
                          )}
                        >
                          <span
                            className={cn(
                              'size-1.5 rounded-full',
                              activeWebhookInfo?.running ? 'bg-emerald-500' : 'bg-zinc-400'
                            )}
                          />
                          {activeWebhookInfo?.running && activeWebhookInfo.port
                            ? `127.0.0.1:${activeWebhookInfo.port}`
                            : '未启动'}
                        </span>
                      </div>

                      <div className="flex items-center gap-1">
                        {activeWebhookInfo?.botUrl && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() =>
                              void handleCopyText(
                                activeWebhookInfo.botUrl!,
                                'url',
                                '入站 Webhook 地址'
                              )
                            }
                            className="h-7 px-2 text-xs"
                          >
                            {copiedField === 'url' ? (
                              <Check className="size-3 text-emerald-500" />
                            ) : (
                              <Copy className="size-3" />
                            )}
                            <span>{copiedField === 'url' ? '已复制地址' : '复制地址'}</span>
                          </Button>
                        )}
                        {sampleCurl && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => void handleCopyText(sampleCurl, 'curl', '测试 cURL')}
                            className="h-7 px-2 text-xs"
                          >
                            {copiedField === 'curl' ? (
                              <Check className="size-3 text-emerald-500" />
                            ) : (
                              <Copy className="size-3" />
                            )}
                            <span>{copiedField === 'curl' ? '已复制 cURL' : '复制 cURL'}</span>
                          </Button>
                        )}
                      </div>
                    </div>

                    <div className="bg-[var(--surface-code)] px-3.5 py-2.5 font-mono text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                      {activeWebhookInfo?.botUrl ? (
                        <div className="truncate select-all text-[var(--text-primary)]">
                          POST {activeWebhookInfo.botUrl}
                        </div>
                      ) : (
                        <span className="text-[var(--text-tertiary)]">
                          {mode === 'create'
                            ? '创建 BOT 后将自动分配专属本地回环 Webhook 地址（127.0.0.1，零云端中转）。'
                            : '本地回环 Webhook 服务尚未就绪，请确认 BOT 管理器已启动。'}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </section>
          </div>
        </div>
      </div>

      {/* Right Collapsible BOT AI Tuning Copilot */}
      {copilotOpen && (
        <div className="h-full w-[400px] shrink-0 overflow-hidden">
          <ContextualAiCopilotPanel<BotPatchPayload>
            scope="bot"
            entityKey={copilotEntityKey}
            projectId={projectId}
            threadTitle={`BOT 调教 · ${name.trim() || '新建 BOT'}`}
            title="BOT AI 调教助手"
            subtitle="共享当前 BOT 人设、敏感词与工程上下文，通过对话持续调教并一键应用至左侧配置。"
            scopeBadge={name.trim() || '新建草稿'}
            threadKind="bot"
            getSystemContextPrompt={getSystemContextPrompt}
            patchFenceTag={COPILOT_PATCH_FENCE_TAGS.bot}
            parsePatch={parseBotPatch}
            summarizePatch={summarizeBotPatch}
            patchAction={copilotPatchAction}
            quickPrompts={BOT_COPILOT_QUICK_PROMPTS}
            triggerPrompt={triggerPrompt}
            onClose={() => setCopilotOpen(false)}
            onOpenInMainChat={onOpenChatThread}
            emptyTitle="开始调教你的专属协作 BOT"
            emptyDescription="点击下方快捷指令或直接描述需求，AI 将输出结构化 bot-patch，点击「应用到 BOT 配置」即可写入左侧表单。"
          />
        </div>
      )}
    </div>
  )
}
