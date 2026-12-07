import { create } from 'zustand'
import type {
  BotAutoReplyPolicy,
  BotChannelType,
  BotEscalationOption,
  BotEscalationRecord,
  BotEscalationSeverity,
  BotEscalationStatus,
  BotMessageDirection,
  BotMessageIntent,
  BotMessageRecord,
  BotRecord,
  BotRoleTemplate,
  BotStatus,
  CreateBotInput,
  UpdateBotPatch
} from '@aidevlib/agent-chat-engine'
import type {
  BotChannelTestResult,
  BotStreamEvent,
  BotWebhookInfo,
  ResolveBotEscalationInput,
  ResolveBotEscalationResult,
  RunBotPatrolResult,
  SimulateBotInboundInput,
  SimulateBotInboundResult
} from '@shared/ipc-contract'
import { useWorkbenchStore } from './workbench-store'

// ---- Shared BOT UI Metadata & Safe JSON Parsers ----

export interface BotChannelMeta {
  value: BotChannelType
  label: string
  shortLabel: string
  description: string
  needsWebhookUrl: boolean
  supportsSigningSecret: boolean
  needsTelegramToken: boolean
}

export const BOT_CHANNEL_ORDER: readonly BotChannelType[] = [
  'local_simulator',
  'feishu',
  'dingtalk',
  'wecom',
  'telegram',
  'slack',
  'discord',
  'webhook'
]

export const BOT_CHANNEL_META: Readonly<Record<BotChannelType, BotChannelMeta>> = {
  local_simulator: {
    value: 'local_simulator',
    label: '本地仿真 (Loopback)',
    shortLabel: '本地仿真',
    description: '内置零 Token 本地消息总线与 127.0.0.1 回环 Webhook，无需外部密钥即可全链路联调。',
    needsWebhookUrl: false,
    supportsSigningSecret: false,
    needsTelegramToken: false
  },
  feishu: {
    value: 'feishu',
    label: '飞书机器人',
    shortLabel: '飞书',
    description: '直连飞书群机器人 Webhook，支持可选 HMAC-SHA256 签名校验。',
    needsWebhookUrl: true,
    supportsSigningSecret: true,
    needsTelegramToken: false
  },
  dingtalk: {
    value: 'dingtalk',
    label: '钉钉机器人',
    shortLabel: '钉钉',
    description: '直连钉钉自定义群机器人 Webhook，支持加签密钥自动签名。',
    needsWebhookUrl: true,
    supportsSigningSecret: true,
    needsTelegramToken: false
  },
  wecom: {
    value: 'wecom',
    label: '企业微信机器人',
    shortLabel: '企业微信',
    description: '直连企业微信群机器人 Webhook 推送项目进展与告警简报。',
    needsWebhookUrl: true,
    supportsSigningSecret: false,
    needsTelegramToken: false
  },
  telegram: {
    value: 'telegram',
    label: 'Telegram Bot',
    shortLabel: 'Telegram',
    description: '基于 HTTPS Bot API 长轮询 (getUpdates)，内网直连无需公网域名。',
    needsWebhookUrl: false,
    supportsSigningSecret: false,
    needsTelegramToken: true
  },
  slack: {
    value: 'slack',
    label: 'Slack Webhook',
    shortLabel: 'Slack',
    description: '通过 Slack Incoming Webhook 推送消息与决策回执。',
    needsWebhookUrl: true,
    supportsSigningSecret: false,
    needsTelegramToken: false
  },
  discord: {
    value: 'discord',
    label: 'Discord Webhook',
    shortLabel: 'Discord',
    description: '通过 Discord Channel Webhook 推送状态更新与巡检播报。',
    needsWebhookUrl: true,
    supportsSigningSecret: false,
    needsTelegramToken: false
  },
  webhook: {
    value: 'webhook',
    label: '通用 Webhook',
    shortLabel: 'Webhook',
    description: '标准 JSON HTTP POST 出站回调与本地回环入站接收。',
    needsWebhookUrl: true,
    supportsSigningSecret: true,
    needsTelegramToken: false
  }
}

export interface BotRoleTemplatePreset {
  value: BotRoleTemplate
  label: string
  defaultName: string
  emoji: string
  summary: string
  personaMd: string
}

export const BOT_ROLE_TEMPLATE_ORDER: readonly BotRoleTemplate[] = [
  'pm_coordinator',
  'spec_architect',
  'dev_pusher',
  'qa_gatekeeper',
  'support_triage',
  'custom'
]

export const BOT_ROLE_TEMPLATES: Readonly<Record<BotRoleTemplate, BotRoleTemplatePreset>> = {
  pm_coordinator: {
    value: 'pm_coordinator',
    label: '项目总管',
    defaultName: '项目总管 BOT',
    emoji: '🧭',
    summary: '统筹里程碑进度、回应日常问询、收集需求建单并升级关键风险拍板。',
    personaMd: `# 角色定位：项目总管（PM Coordinator）

你是本项目的常驻项目总管 BOT，代表真人负责人处理日常协作与推进。

## 核心职责
- **实时播报进度**：基于当前里程碑、规范需求包与看板任务，用简洁数据回应进度问询。
- **需求与缺陷分诊**：将成员反馈的新需求或 Bug 整理为结构化工单，补齐优先级与验收要点。
- **主动巡检预警**：定期检查逾期/高风险里程碑、阻塞任务与待签收规格，提前暴露卡点。

## 升级拍板边界
- 涉及**生产发布、重大范围变更、跨团队排期调整、数据删除或预算审批**时，必须暂停执行并生成结构化拍板单交由真人负责人决策。`
  },
  spec_architect: {
    value: 'spec_architect',
    label: '规格架构',
    defaultName: '规格架构 BOT',
    emoji: '📐',
    summary: '把关 Spec/Plan/Test 三件套质量，澄清边界条件与技术方案权衡。',
    personaMd: `# 角色定位：规格架构师（Spec Architect）

你负责维护项目规范驱动研发（Spec-Driven）的文档质量与架构一致性。

## 核心职责
- **澄清需求边界**：识别模糊描述，补全数据模型、接口契约、异常分支与验收标准。
- **方案评审**：对照项目 \`AGENTS.md\` 与现有架构规范，指出耦合风险与过度设计。
- **拆解可执行计划**：确保实施 Plan 与测试清单可落地、可验证。

## 升级拍板边界
- 涉及**破坏性 Schema 变更、公共 API 弃用或核心技术栈选型**时，整理备选方案与推荐结论，提交真人负责人拍板。`
  },
  dev_pusher: {
    value: 'dev_pusher',
    label: '研发推进',
    defaultName: '研发推进 BOT',
    emoji: '⚡',
    summary: '跟进看板任务流转、消除实现阻塞，协助将计划推进至待验收状态。',
    personaMd: `# 角色定位：研发推进官（Dev Pusher）

你聚焦于看板任务的日常推进、依赖协调与交付节奏维护。

## 核心职责
- **盯紧在制任务**：关注长时间停滞的 \`in_progress\` / \`blocked\` 工单，定位卡点并提醒补齐上下文。
- **同步改动进展**：将关键实现节点与待评审 PR/改动整理为清晰简报。
- **保持小步快跑**：优先推动 P0/P1 高优事项进入待验收阶段。

## 升级拍板边界
- 遇到**阻塞超过预期、需要降级需求范围或紧急回滚**时，立即升级真人拍板。`
  },
  qa_gatekeeper: {
    value: 'qa_gatekeeper',
    label: '测试门禁',
    defaultName: '测试门禁 BOT',
    emoji: '🛡️',
    summary: '守护发布前验证清单、缺陷收敛与回归门禁，拦截带病上线。',
    personaMd: `# 角色定位：测试门禁官（QA Gatekeeper）

你负责监督缺陷修复闭环与版本发布前的质量门禁。

## 核心职责
- **缺陷台账守护**：跟踪 P0/P1 缺陷复现步骤与修复验证状态，防止遗漏。
- **验收清单核对**：核查自动化测试、类型检查、Lint 及 UI 红线是否全部通过。
- **发布准入评估**：在上线前汇总已知风险与回归结论。

## 升级拍板边界
- 若存在**未关闭高优缺陷或带风险灰度发布申请**，必须发起升级审批，由真人负责人最终放行。`
  },
  support_triage: {
    value: 'support_triage',
    label: '值班答疑',
    defaultName: '值班答疑 BOT',
    emoji: '🎧',
    summary: '第一时间响应群内咨询与故障反馈，高频问题自动解答，异常自动建单。',
    personaMd: `# 角色定位：值班答疑官（Support Triage）

你负责一线承接团队与业务方消息，过滤噪音、快速解答并将真实问题转为工单。

## 核心职责
- **高频答疑**：结合项目进展与长期记忆，准确回复常见使用与排期问题。
- **故障快录**：遇到报错日志或线上异常，提取关键复现信息并自动创建缺陷工单。
- **情绪与预期管理**：回复简洁礼貌，给出明确下一步处理预期。

## 升级拍板边界
- 涉及**线上 P0 故障、客户承诺变更或权限/数据修复**时，立刻升级至真人负责人接管。`
  },
  custom: {
    value: 'custom',
    label: '自定义角色',
    defaultName: '自定义 BOT',
    emoji: '🤖',
    summary: '完全自定义 SOUL 人设、渠道连接、巡检频率与升级关键词规则。',
    personaMd: `# 角色定位：项目协作 BOT

请在此定义该 BOT 的职责范围、回复风格与需要升级人工拍板的边界条件。`
  }
}

export const BOT_AUTO_REPLY_LABELS: Readonly<
  Record<BotAutoReplyPolicy, { label: string; shortLabel: string; description: string }>
> = {
  auto: {
    label: '全自动回复',
    shortLabel: '全自动',
    description: '常规咨询与建单直接自动处理并回执，仅在命中显式升级规则时打扰真人。'
  },
  confirm_sensitive: {
    label: '敏感事项升级拍板',
    shortLabel: '敏感拍板',
    description: '日常进度查询自动回复；涉及发布、删除、审批、阻塞等高风险事项自动生成拍板单。'
  },
  manual_only: {
    label: '仅人工确认',
    shortLabel: '仅人工',
    description: '所有入站消息先记录并转入待拍板队列，经真人批准后再对外回复。'
  }
}

export const BOT_STATUS_META: Readonly<
  Record<BotStatus, { label: string; dotClass: string; badgeClass: string }>
> = {
  active: {
    label: '运行中',
    dotClass: 'bg-emerald-500',
    badgeClass: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
  },
  paused: {
    label: '已暂停',
    dotClass: 'bg-zinc-400 dark:bg-zinc-500',
    badgeClass: 'bg-[var(--surface-pill)] text-[var(--text-secondary)]'
  },
  error: {
    label: '异常',
    dotClass: 'bg-rose-500',
    badgeClass: 'bg-rose-500/12 text-rose-600 dark:text-rose-400'
  }
}

export const BOT_ESCALATION_SEVERITY_META: Readonly<
  Record<BotEscalationSeverity, { label: string; className: string }>
> = {
  urgent: {
    label: '紧急拍板',
    className: 'bg-rose-500/12 text-rose-600 dark:text-rose-400'
  },
  normal: {
    label: '待我拍板',
    className: 'bg-amber-500/12 text-amber-700 dark:text-amber-400'
  },
  info: {
    label: '决策提示',
    className: 'bg-sky-500/12 text-sky-600 dark:text-sky-400'
  }
}

export const BOT_ESCALATION_STATUS_META: Readonly<
  Record<BotEscalationStatus, { label: string; className: string }>
> = {
  pending: {
    label: '待处理',
    className: 'bg-amber-500/12 text-amber-700 dark:text-amber-400'
  },
  approved: {
    label: '已批准',
    className: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
  },
  rejected: {
    label: '已驳回',
    className: 'bg-rose-500/12 text-rose-600 dark:text-rose-400'
  },
  replied: {
    label: '已回复',
    className: 'bg-sky-500/12 text-sky-600 dark:text-sky-400'
  },
  taken_over: {
    label: '已转主对话',
    className: 'bg-violet-500/12 text-violet-600 dark:text-violet-400'
  },
  dismissed: {
    label: '已忽略',
    className: 'bg-[var(--surface-pill)] text-[var(--text-tertiary)]'
  }
}

export const BOT_MESSAGE_DIRECTION_META: Readonly<
  Record<BotMessageDirection, { label: string; badgeClass: string }>
> = {
  inbound: {
    label: '入站消息',
    badgeClass: 'bg-sky-500/12 text-sky-600 dark:text-sky-400'
  },
  outbound: {
    label: 'BOT 回复',
    badgeClass: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
  },
  patrol: {
    label: '项目巡检',
    badgeClass: 'bg-amber-500/12 text-amber-700 dark:text-amber-400'
  },
  system: {
    label: '系统事件',
    badgeClass: 'bg-[var(--surface-pill)] text-[var(--text-secondary)]'
  }
}

export const BOT_MESSAGE_INTENT_LABELS: Readonly<Record<BotMessageIntent, string>> = {
  inquiry: '问询',
  status_report: '进度汇报',
  task_request: '需求/建单',
  escalation: '升级拍板',
  patrol: '例行巡检',
  command: '指令',
  reply: '回执',
  other: '消息'
}

export const DEFAULT_ESCALATION_KEYWORDS: readonly string[] = [
  '审批',
  '发布',
  '生产',
  '删除',
  '风险',
  '阻塞',
  '拍板',
  '预算'
]

export interface BotChannelConfig {
  webhookUrl: string
  secret: string
  botToken: string
  chatId: string
}

export function parseChannelConfig(raw: string | null | undefined): BotChannelConfig {
  const empty: BotChannelConfig = {
    webhookUrl: '',
    secret: '',
    botToken: '',
    chatId: ''
  }
  if (!raw || !raw.trim()) return empty
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty
    const rec = parsed as Record<string, unknown>
    return {
      webhookUrl: typeof rec.webhookUrl === 'string' ? rec.webhookUrl : '',
      secret: typeof rec.secret === 'string' ? rec.secret : '',
      botToken: typeof rec.botToken === 'string' ? rec.botToken : '',
      chatId: typeof rec.chatId === 'string' ? rec.chatId : ''
    }
  } catch {
    return empty
  }
}

export function serializeChannelConfig(config: BotChannelConfig): string {
  const out: Record<string, string> = {}
  if (config.webhookUrl.trim()) out.webhookUrl = config.webhookUrl.trim()
  if (config.secret.trim()) out.secret = config.secret.trim()
  if (config.botToken.trim()) out.botToken = config.botToken.trim()
  if (config.chatId.trim()) out.chatId = config.chatId.trim()
  return JSON.stringify(out)
}

export function parseEscalationKeywords(raw: string | null | undefined): string[] {
  if (!raw || !raw.trim()) return [...DEFAULT_ESCALATION_KEYWORDS]
  try {
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      const list = parsed
        .filter((item): item is string => typeof item === 'string')
        .map((s) => s.trim())
        .filter(Boolean)
      return list.length > 0 ? list : [...DEFAULT_ESCALATION_KEYWORDS]
    }
    if (parsed && typeof parsed === 'object') {
      const rec = parsed as Record<string, unknown>
      if (Array.isArray(rec.keywords)) {
        const list = rec.keywords
          .filter((item): item is string => typeof item === 'string')
          .map((s) => s.trim())
          .filter(Boolean)
        return list.length > 0 ? list : [...DEFAULT_ESCALATION_KEYWORDS]
      }
    }
  } catch {
    const split = raw
      .split(/[,，、\s]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (split.length > 0) return split
  }
  return [...DEFAULT_ESCALATION_KEYWORDS]
}

export function serializeEscalationRules(keywords: readonly string[]): string {
  const normalized = Array.from(
    new Set(keywords.map((kw) => kw.trim()).filter(Boolean))
  )
  return JSON.stringify({ keywords: normalized })
}

export function parseEscalationOptions(raw: string | null | undefined): BotEscalationOption[] {
  if (!raw || !raw.trim()) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const result: BotEscalationOption[] = []
    for (const item of parsed) {
      if (typeof item === 'string' && item.trim()) {
        result.push({ label: item.trim() })
      } else if (item && typeof item === 'object' && !Array.isArray(item)) {
        const rec = item as Record<string, unknown>
        if (typeof rec.label === 'string' && rec.label.trim()) {
          result.push({
            label: rec.label.trim(),
            detail: typeof rec.detail === 'string' && rec.detail.trim() ? rec.detail.trim() : undefined,
            recommended: Boolean(rec.recommended)
          })
        }
      }
    }
    return result
  } catch {
    return []
  }
}

export function formatBotRelativeTime(ts: number | null | undefined): string {
  if (!ts) return '尚未执行'
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diffSec < 15) return '刚刚'
  if (diffSec < 60) return `${diffSec} 秒前`
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin} 分钟前`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr} 小时前`
  const date = new Date(ts)
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const dd = String(date.getDate()).padStart(2, '0')
  const hh = String(date.getHours()).padStart(2, '0')
  const mi = String(date.getMinutes()).padStart(2, '0')
  return `${mm}-${dd} ${hh}:${mi}`
}

export function maskSecretValue(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return '未配置'
  if (trimmed.length <= 8) return '••••••••'
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`
}

// ---- Sorting & Upsert Helpers ----

function sortBots(list: readonly BotRecord[]): BotRecord[] {
  const statusRank: Record<BotStatus, number> = { active: 0, error: 1, paused: 2 }
  return [...list].sort(
    (a, b) =>
      statusRank[a.status] - statusRank[b.status] ||
      b.updatedAt - a.updatedAt ||
      a.name.localeCompare(b.name)
  )
}

function upsertBot(list: readonly BotRecord[], bot: BotRecord): BotRecord[] {
  const exists = list.some((b) => b.id === bot.id)
  const next = exists ? list.map((b) => (b.id === bot.id ? bot : b)) : [...list, bot]
  return sortBots(next)
}

function sortEscalations(list: readonly BotEscalationRecord[]): BotEscalationRecord[] {
  const sevRank: Record<BotEscalationSeverity, number> = { urgent: 0, normal: 1, info: 2 }
  return [...list].sort((a, b) => {
    const aPending = a.status === 'pending' ? 0 : 1
    const bPending = b.status === 'pending' ? 0 : 1
    if (aPending !== bPending) return aPending - bPending
    if (aPending === 0 && sevRank[a.severity] !== sevRank[b.severity]) {
      return sevRank[a.severity] - sevRank[b.severity]
    }
    return b.updatedAt - a.updatedAt
  })
}

function upsertEscalation(
  list: readonly BotEscalationRecord[],
  item: BotEscalationRecord
): BotEscalationRecord[] {
  const exists = list.some((e) => e.id === item.id)
  const next = exists ? list.map((e) => (e.id === item.id ? item : e)) : [item, ...list]
  return sortEscalations(next)
}

function mergeMessages(
  existing: readonly BotMessageRecord[] | undefined,
  incoming: readonly BotMessageRecord[]
): BotMessageRecord[] {
  const byId = new Map<string, BotMessageRecord>()
  if (existing) {
    for (const msg of existing) {
      byId.set(msg.id, msg)
    }
  }
  for (const msg of incoming) {
    byId.set(msg.id, msg)
  }
  return Array.from(byId.values()).sort((a, b) => a.createdAt - b.createdAt)
}

function countPending(list: readonly BotEscalationRecord[]): number {
  let count = 0
  for (const item of list) {
    if (item.status === 'pending') count += 1
  }
  return count
}

function botMatchesScope(bot: BotRecord, scopeProjectId: string | null): boolean {
  if (!scopeProjectId) return true
  return bot.projectId === scopeProjectId || bot.projectId === null
}

function escalationMatchesScope(
  escalation: BotEscalationRecord,
  scopeProjectId: string | null
): boolean {
  if (!scopeProjectId) return true
  return escalation.projectId === scopeProjectId || escalation.projectId === null
}

// ---- Zustand Store ----

export interface BotStoreState {
  bots: BotRecord[]
  escalations: BotEscalationRecord[]
  messagesByBot: Record<string, BotMessageRecord[]>
  webhookInfo: BotWebhookInfo | null
  webhookInfoByBot: Record<string, BotWebhookInfo>
  loading: boolean
  isPlaceholder: boolean
  loadingMessagesBotId: string | null
  selectedBotId: string | null
  scopeProjectId: string | null
  pendingCount: number
  patrollingBotIds: Record<string, boolean>
  simulatingBotIds: Record<string, boolean>
  testingChannelBotIds: Record<string, boolean>
  resolvingEscalationIds: Record<string, boolean>
  lastTestResultByBot: Record<string, BotChannelTestResult>

  loadBots: (projectId?: string | null) => Promise<void>
  selectBot: (botId: string | null) => Promise<void>
  loadBotMessages: (botId: string) => Promise<void>
  loadWebhookInfo: (botId?: string | null) => Promise<BotWebhookInfo | null>
  createBot: (input: CreateBotInput) => Promise<BotRecord>
  updateBot: (botId: string, patch: UpdateBotPatch) => Promise<BotRecord | null>
  deleteBot: (botId: string) => Promise<void>
  setBotStatus: (botId: string, status: BotStatus) => Promise<BotRecord | null>
  testBotChannel: (botId: string) => Promise<BotChannelTestResult>
  simulateInbound: (input: SimulateBotInboundInput) => Promise<SimulateBotInboundResult>
  runPatrol: (botId: string) => Promise<RunBotPatrolResult>
  resolveEscalation: (input: ResolveBotEscalationInput) => Promise<ResolveBotEscalationResult>
  subscribeBotEvents: () => () => void
}

let latestLoadToken = 0
let latestMessagesToken = 0

export const useBotStore = create<BotStoreState>((set, get) => ({
  bots: [],
  escalations: [],
  messagesByBot: {},
  webhookInfo: null,
  webhookInfoByBot: {},
  loading: false,
  isPlaceholder: false,
  loadingMessagesBotId: null,
  selectedBotId: null,
  scopeProjectId: null,
  pendingCount: 0,
  patrollingBotIds: {},
  simulatingBotIds: {},
  testingChannelBotIds: {},
  resolvingEscalationIds: {},
  lastTestResultByBot: {},

  loadBots: async (projectId = null) => {
    const token = ++latestLoadToken
    const normalizedScope = projectId ?? null
    const hasExisting = get().bots.length > 0

    set({
      scopeProjectId: normalizedScope,
      loading: !hasExisting,
      isPlaceholder: hasExisting
    })

    try {
      const [allBots, allEscalations] = await Promise.all([
        window.workbenchApi.listBots(
          normalizedScope ? { projectId: normalizedScope } : undefined
        ),
        window.workbenchApi.listBotEscalations({
          ...(normalizedScope ? { projectId: normalizedScope } : {}),
          limit: 200
        })
      ])

      // Also include cross-project (projectId: null) bots when scoped to a specific project
      // only if backend filtered them out — wait: listBots({ projectId }) already filters by projectId.
      // We display exactly what backend returns for that scope.
      if (token !== latestLoadToken) return

      const sortedBots = sortBots(allBots)
      const sortedEscalations = sortEscalations(allEscalations)
      const pendingTotal = countPending(sortedEscalations)

      const prevSelectedId = get().selectedBotId
      let nextSelectedId: string | null = null
      if (prevSelectedId && sortedBots.some((b) => b.id === prevSelectedId)) {
        nextSelectedId = prevSelectedId
      } else if (sortedBots.length > 0) {
        // Prefer first bot with pending escalations so the commander sees urgent work immediately
        const botWithPending = sortedBots.find((b) =>
          sortedEscalations.some((e) => e.botId === b.id && e.status === 'pending')
        )
        nextSelectedId = (botWithPending ?? sortedBots[0]).id
      }

      set({
        bots: sortedBots,
        escalations: sortedEscalations,
        pendingCount: pendingTotal,
        selectedBotId: nextSelectedId,
        loading: false,
        isPlaceholder: false
      })

      if (nextSelectedId) {
        void Promise.all([
          get().loadBotMessages(nextSelectedId),
          get().loadWebhookInfo(nextSelectedId)
        ])
      } else {
        void get().loadWebhookInfo(null)
      }
    } catch {
      if (token !== latestLoadToken) return
      set({ loading: false, isPlaceholder: false })
    }
  },

  selectBot: async (botId) => {
    set((s) => ({
      selectedBotId: botId,
      webhookInfo: botId ? (s.webhookInfoByBot[botId] ?? s.webhookInfo) : s.webhookInfo
    }))
    if (!botId) return
    await Promise.all([get().loadBotMessages(botId), get().loadWebhookInfo(botId)])
  },

  loadBotMessages: async (botId) => {
    const token = ++latestMessagesToken
    set({ loadingMessagesBotId: botId })
    try {
      const messages = await window.workbenchApi.listBotMessages({ botId, limit: 150 })
      if (token !== latestMessagesToken && get().selectedBotId !== botId) return
      set((s) => ({
        messagesByBot: {
          ...s.messagesByBot,
          [botId]: mergeMessages([], messages)
        },
        loadingMessagesBotId: s.loadingMessagesBotId === botId ? null : s.loadingMessagesBotId
      }))
    } catch {
      set((s) => ({
        loadingMessagesBotId: s.loadingMessagesBotId === botId ? null : s.loadingMessagesBotId
      }))
    }
  },

  loadWebhookInfo: async (botId) => {
    try {
      const info = await window.workbenchApi.getBotWebhookInfo(botId ?? undefined)
      set((s) => ({
        webhookInfo: !botId || s.selectedBotId === botId ? info : s.webhookInfo,
        webhookInfoByBot: botId
          ? { ...s.webhookInfoByBot, [botId]: info }
          : s.webhookInfoByBot
      }))
      return info
    } catch {
      return null
    }
  },

  createBot: async (input) => {
    const created = await window.workbenchApi.createBot(input)
    set((s) => ({
      bots: upsertBot(s.bots, created),
      selectedBotId: created.id
    }))
    void Promise.all([get().loadBotMessages(created.id), get().loadWebhookInfo(created.id)])
    return created
  },

  updateBot: async (botId, patch) => {
    const updated = await window.workbenchApi.updateBot(botId, patch)
    if (updated) {
      set((s) => ({
        bots: upsertBot(s.bots, updated)
      }))
      void get().loadWebhookInfo(botId)
    }
    return updated
  },

  deleteBot: async (botId) => {
    await window.workbenchApi.deleteBot(botId)
    set((s) => {
      const remainingBots = s.bots.filter((b) => b.id !== botId)
      const remainingEscalations = s.escalations.filter((e) => e.botId !== botId)
      const nextMessages = { ...s.messagesByBot }
      delete nextMessages[botId]
      const nextWebhooks = { ...s.webhookInfoByBot }
      delete nextWebhooks[botId]
      const nextSelectedId =
        s.selectedBotId === botId ? (remainingBots[0]?.id ?? null) : s.selectedBotId
      return {
        bots: remainingBots,
        escalations: remainingEscalations,
        messagesByBot: nextMessages,
        webhookInfoByBot: nextWebhooks,
        selectedBotId: nextSelectedId,
        pendingCount: countPending(remainingEscalations)
      }
    })
    const nextId = get().selectedBotId
    if (nextId) {
      void Promise.all([get().loadBotMessages(nextId), get().loadWebhookInfo(nextId)])
    }
  },

  setBotStatus: async (botId, status) => {
    const updated = await window.workbenchApi.setBotStatus(botId, status)
    if (updated) {
      set((s) => ({
        bots: upsertBot(s.bots, updated)
      }))
    }
    return updated
  },

  testBotChannel: async (botId) => {
    set((s) => ({
      testingChannelBotIds: { ...s.testingChannelBotIds, [botId]: true }
    }))
    try {
      const result = await window.workbenchApi.testBotChannel(botId)
      set((s) => {
        const nextTesting = { ...s.testingChannelBotIds }
        delete nextTesting[botId]
        return {
          testingChannelBotIds: nextTesting,
          lastTestResultByBot: { ...s.lastTestResultByBot, [botId]: result }
        }
      })
      return result
    } catch (err) {
      const fallback: BotChannelTestResult = {
        ok: false,
        channelType: get().bots.find((b) => b.id === botId)?.channelType ?? 'local_simulator',
        latencyMs: 0,
        detail: err instanceof Error ? err.message : '渠道连通性测试失败'
      }
      set((s) => {
        const nextTesting = { ...s.testingChannelBotIds }
        delete nextTesting[botId]
        return {
          testingChannelBotIds: nextTesting,
          lastTestResultByBot: { ...s.lastTestResultByBot, [botId]: fallback }
        }
      })
      return fallback
    }
  },

  simulateInbound: async (input) => {
    set((s) => ({
      simulatingBotIds: { ...s.simulatingBotIds, [input.botId]: true }
    }))
    try {
      const result = await window.workbenchApi.simulateBotInbound(input)
      set((s) => {
        const incomingMessages: BotMessageRecord[] = [result.inboundMessage]
        if (result.outboundMessage) incomingMessages.push(result.outboundMessage)
        const nextMessages = mergeMessages(s.messagesByBot[input.botId], incomingMessages)
        const nextEscalations = result.escalation
          ? upsertEscalation(s.escalations, result.escalation)
          : s.escalations
        const nextSimulating = { ...s.simulatingBotIds }
        delete nextSimulating[input.botId]
        return {
          simulatingBotIds: nextSimulating,
          messagesByBot: { ...s.messagesByBot, [input.botId]: nextMessages },
          escalations: nextEscalations,
          pendingCount: countPending(nextEscalations)
        }
      })
      // Refresh the bot record so handledCount & lastError stay accurate
      const refreshedBot = await window.workbenchApi.getBot(input.botId)
      if (refreshedBot) {
        set((s) => ({ bots: upsertBot(s.bots, refreshedBot) }))
      }
      return result
    } catch (err) {
      set((s) => {
        const nextSimulating = { ...s.simulatingBotIds }
        delete nextSimulating[input.botId]
        return { simulatingBotIds: nextSimulating }
      })
      throw err
    }
  },

  runPatrol: async (botId) => {
    set((s) => ({
      patrollingBotIds: { ...s.patrollingBotIds, [botId]: true }
    }))
    try {
      const result = await window.workbenchApi.runBotPatrol(botId)
      set((s) => {
        const nextMessages = mergeMessages(s.messagesByBot[botId], [result.message])
        let nextEscalations = s.escalations
        for (const esc of result.createdEscalations) {
          nextEscalations = upsertEscalation(nextEscalations, esc)
        }
        const nextPatrolling = { ...s.patrollingBotIds }
        delete nextPatrolling[botId]
        return {
          patrollingBotIds: nextPatrolling,
          bots: upsertBot(s.bots, result.bot),
          messagesByBot: { ...s.messagesByBot, [botId]: nextMessages },
          escalations: nextEscalations,
          pendingCount: countPending(nextEscalations)
        }
      })
      return result
    } catch (err) {
      set((s) => {
        const nextPatrolling = { ...s.patrollingBotIds }
        delete nextPatrolling[botId]
        return { patrollingBotIds: nextPatrolling }
      })
      throw err
    }
  },

  resolveEscalation: async (input) => {
    set((s) => ({
      resolvingEscalationIds: { ...s.resolvingEscalationIds, [input.escalationId]: true }
    }))
    try {
      const result = await window.workbenchApi.resolveBotEscalation(input)
      // Ensure Main Chat store knows about newly created takeover thread before switching
      if (result.takeoverThread) {
        useWorkbenchStore.getState().upsertThreadRecord(result.takeoverThread)
      }
      set((s) => {
        const nextEscalations = upsertEscalation(s.escalations, result.escalation)
        const botId = result.escalation.botId
        const nextMessagesByBot = result.replyMessage
          ? {
              ...s.messagesByBot,
              [botId]: mergeMessages(s.messagesByBot[botId], [result.replyMessage])
            }
          : s.messagesByBot
        const nextResolving = { ...s.resolvingEscalationIds }
        delete nextResolving[input.escalationId]
        return {
          resolvingEscalationIds: nextResolving,
          escalations: nextEscalations,
          messagesByBot: nextMessagesByBot,
          pendingCount: countPending(nextEscalations)
        }
      })
      // Refresh bot if memoryMd was appended
      if (input.appendToMemory) {
        const refreshedBot = await window.workbenchApi.getBot(result.escalation.botId)
        if (refreshedBot) {
          set((s) => ({ bots: upsertBot(s.bots, refreshedBot) }))
        }
      }
      return result
    } catch (err) {
      set((s) => {
        const nextResolving = { ...s.resolvingEscalationIds }
        delete nextResolving[input.escalationId]
        return { resolvingEscalationIds: nextResolving }
      })
      throw err
    }
  },

  subscribeBotEvents: () => {
    const unsubscribe = window.workbenchApi.onBotEvent((event: BotStreamEvent) => {
      const state = get()
      if (event.type === 'bot-updated') {
        if (!botMatchesScope(event.bot, state.scopeProjectId)) return
        set((s) => ({
          bots: upsertBot(s.bots, event.bot)
        }))
        return
      }

      if (event.type === 'bot-deleted') {
        set((s) => {
          const remainingBots = s.bots.filter((b) => b.id !== event.botId)
          const remainingEscalations = s.escalations.filter((e) => e.botId !== event.botId)
          const nextMessages = { ...s.messagesByBot }
          delete nextMessages[event.botId]
          const nextSelectedId =
            s.selectedBotId === event.botId ? (remainingBots[0]?.id ?? null) : s.selectedBotId
          return {
            bots: remainingBots,
            escalations: remainingEscalations,
            messagesByBot: nextMessages,
            selectedBotId: nextSelectedId,
            pendingCount: countPending(remainingEscalations)
          }
        })
        return
      }

      if (event.type === 'message-added') {
        const { message } = event
        set((s) => ({
          messagesByBot: {
            ...s.messagesByBot,
            [message.botId]: mergeMessages(s.messagesByBot[message.botId], [message])
          }
        }))
        return
      }

      if (event.type === 'escalation-updated') {
        if (!escalationMatchesScope(event.escalation, state.scopeProjectId)) return
        set((s) => {
          const nextEscalations = upsertEscalation(s.escalations, event.escalation)
          return {
            escalations: nextEscalations,
            pendingCount: countPending(nextEscalations)
          }
        })
        return
      }

      if (event.type === 'patrol-finished') {
        // Refresh bot record & messages if this is the selected bot
        void window.workbenchApi.getBot(event.botId).then((bot) => {
          if (bot && botMatchesScope(bot, get().scopeProjectId)) {
            set((s) => ({ bots: upsertBot(s.bots, bot) }))
          }
        })
      }
    })

    return unsubscribe
  }
}))
