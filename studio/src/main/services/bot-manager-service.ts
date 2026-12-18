import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type {
  BotChannelType,
  BotEscalationFilter,
  BotEscalationOption,
  BotEscalationRecord,
  BotFilter,
  BotMessageIntent,
  BotMessageRecord,
  BotRecord,
  BotRoleTemplate,
  BotStatus,
  CreateBotEscalationInput,
  CreateBotInput,
  CreateBotMessageInput,
  CreateWorkItemInput,
  EffortLevel,
  EngineStreamEvent,
  ProjectMilestoneRecord,
  ProjectPortfolioSummary,
  ProjectRecord,
  ProjectRoleRecord,
  ProviderId,
  SendTurnInput,
  SpecPackageRecord,
  ThreadKind,
  ThreadRecord,
  ThreadTranscript,
  UpdateBotEscalationPatch,
  UpdateBotPatch,
  WorkItemFilter,
  WorkItemKind,
  WorkItemPriority,
  WorkItemRecord
} from '@aidevlib/agent-chat-engine'
import type {
  BotChannelTestResult,
  BotStreamEvent,
  BotWebhookInfo,
  ResolveBotEscalationInput,
  ResolveBotEscalationResult,
  RunBotPatrolResult,
  SimulateBotInboundInput,
  SimulateBotInboundResult,
  WorkSyncEvent
} from '../../shared/ipc-contract'

const MAX_WEBHOOK_BODY_BYTES = 256 * 1024
const CHANNEL_FETCH_TIMEOUT_MS = 10_000
const TELEGRAM_POLL_TIMEOUT_SEC = 20
const TELEGRAM_ERROR_BACKOFF_MS = 3_000
const MIN_PATROL_INTERVAL_MIN = 1

const STRICT_ESCALATION_KEYWORDS = [
  '审批',
  '批准',
  '发布',
  '上线',
  '生产',
  '拍板',
  '删除',
  '权限',
  '回滚',
  'approve',
  'approval',
  'release',
  'deploy',
  'production',
  'delete'
]

const SOFT_ESCALATION_KEYWORDS = ['阻塞', '风险', 'blocker', 'blocked', 'risk']

const TASK_REQUEST_KEYWORDS = [
  'bug',
  '缺陷',
  '故障',
  '报错',
  '崩溃',
  '建单',
  '新建任务',
  '创建任务',
  '提单',
  '新需求',
  '新增需求',
  '提需求',
  '加需求',
  '修复',
  '提报',
  'create task',
  'new task',
  'issue',
  'ticket'
]

const STATUS_INQUIRY_KEYWORDS = [
  '进度',
  '里程碑',
  '状态',
  '汇总',
  '周报',
  '日报',
  '进展',
  '概况',
  '看板',
  '/status',
  'status',
  'progress',
  'milestone',
  'summary',
  'report'
]

const DEFAULT_PERSONA_BY_TEMPLATE: Record<BotRoleTemplate, string> = {
  pm_coordinator:
    '你是项目进度与协同负责人 BOT：负责同步里程碑进展、汇总需求与看板任务状态、接收日常需求/Bug 建单，并在遇到发布审批或阻塞风险时第一时间升级给真人指挥官拍板。',
  spec_architect:
    '你是规范与架构 BOT：负责整理需求边界、维护 Spec/Plan/Test 三件套文档，并把关关键契约变更。',
  dev_pusher:
    '你是开发推进 BOT：负责跟进看板任务执行、识别阻塞项并及时汇总代码交付进度。',
  qa_gatekeeper:
    '你是质量把关 BOT：负责跟踪缺陷修复、回归测试清单和发布前风险巡检。',
  support_triage:
    '你是值班分诊 BOT：负责快速响应外部成员提问、将缺陷自动建单并把高危事项升级给负责人。',
  custom:
    '你是项目专属智能协作 BOT：基于项目实时上下文提供准确答复，并在涉及关键决策时升级给真人负责人。'
}

export interface BotManagerEngine {
  onEvent(listener: (event: EngineStreamEvent) => void): () => void
  listProjects(): ProjectRecord[]
  getProject(projectId: string): ProjectRecord | null
  getProjectPortfolioSummary(projectId?: string): ProjectPortfolioSummary
  listMilestones(projectId: string): ProjectMilestoneRecord[]
  listProjectRoles(projectId: string): ProjectRoleRecord[]
  listSpecPackages(projectId: string): SpecPackageRecord[]
  listWorkItems(projectId: string, filter?: WorkItemFilter): WorkItemRecord[]
  createWorkItem(input: CreateWorkItemInput): WorkItemRecord
  getThread(threadId: string): ThreadRecord | null
  getThreadTranscript(threadId: string): ThreadTranscript | null
  createThread(input?: {
    projectId?: string | null
    title?: string
    provider?: ProviderId
    modelId?: string | null
    effort?: EffortLevel | null
    workItemId?: string | null
    threadKind?: ThreadKind
  }): ThreadRecord
  sendTurn(input: SendTurnInput): Promise<{ userTurnId: string; assistantTurnId: string }>
  listBots(filter?: BotFilter): BotRecord[]
  getBot(botId: string): BotRecord | null
  createBot(input: CreateBotInput): BotRecord
  updateBot(botId: string, patch: UpdateBotPatch): BotRecord | null
  deleteBot(botId: string): void
  incrementBotHandledCount(botId: string, delta?: number): BotRecord | null
  createBotMessage(input: CreateBotMessageInput): BotMessageRecord
  listBotEscalations(filter?: BotEscalationFilter): BotEscalationRecord[]
  getBotEscalation(escalationId: string): BotEscalationRecord | null
  createBotEscalation(input: CreateBotEscalationInput): BotEscalationRecord
  updateBotEscalation(
    escalationId: string,
    patch: UpdateBotEscalationPatch
  ): BotEscalationRecord | null
}

export interface BotManagerServiceOptions {
  engine: BotManagerEngine
  onBotEvent: (event: BotStreamEvent) => void
  onWorkEvent: (event: WorkSyncEvent) => void
  fetchImpl?: typeof fetch
  enableBackgroundPollers?: boolean
}

interface ParsedChannelConfig {
  webhookUrl?: string
  secret?: string
  botToken?: string
  chatId?: string
  headers?: Record<string, string>
  pollIntervalMs?: number
}

interface LiveProjectSnapshot {
  project: ProjectRecord | null
  milestones: ProjectMilestoneRecord[]
  specPackages: SpecPackageRecord[]
  workItems: WorkItemRecord[]
  roles: ProjectRoleRecord[]
  portfolio: ProjectPortfolioSummary | null
}

function parseChannelConfig(rawJson: string | null | undefined): ParsedChannelConfig {
  if (!rawJson || !rawJson.trim()) return {}
  try {
    const parsed: unknown = JSON.parse(rawJson)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const obj = parsed as Record<string, unknown>
    const config: ParsedChannelConfig = {}
    if (typeof obj.webhookUrl === 'string' && obj.webhookUrl.trim()) {
      config.webhookUrl = obj.webhookUrl.trim()
    }
    if (typeof obj.secret === 'string' && obj.secret.trim()) {
      config.secret = obj.secret.trim()
    }
    if (typeof obj.botToken === 'string' && obj.botToken.trim()) {
      config.botToken = obj.botToken.trim()
    }
    if (typeof obj.chatId === 'string' && obj.chatId.trim()) {
      config.chatId = obj.chatId.trim()
    } else if (typeof obj.chatId === 'number' && Number.isFinite(obj.chatId)) {
      config.chatId = String(obj.chatId)
    }
    if (
      typeof obj.pollIntervalMs === 'number' &&
      Number.isFinite(obj.pollIntervalMs) &&
      obj.pollIntervalMs >= 500
    ) {
      config.pollIntervalMs = obj.pollIntervalMs
    }
    if (obj.headers && typeof obj.headers === 'object' && !Array.isArray(obj.headers)) {
      const headers: Record<string, string> = {}
      for (const [k, v] of Object.entries(obj.headers as Record<string, unknown>)) {
        if (typeof v === 'string') {
          headers[k] = v
        }
      }
      if (Object.keys(headers).length > 0) {
        config.headers = headers
      }
    }
    return config
  } catch {
    return {}
  }
}

function parseEscalationKeywords(rawJson: string | null | undefined): string[] {
  if (!rawJson || !rawJson.trim()) return []
  try {
    const parsed: unknown = JSON.parse(rawJson)
    if (Array.isArray(parsed)) {
      return parsed
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim().toLowerCase())
    }
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>
      if (Array.isArray(obj.keywords)) {
        return obj.keywords
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .map((item) => item.trim().toLowerCase())
      }
    }
  } catch {
    // Fallback to comma-separated keywords if plain text
    return rawJson
      .split(/[,，\n]/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  }
  return []
}

function safeSecretEqual(expected: string, actual: string): boolean {
  if (!expected || !actual) return false
  const a = Buffer.from(expected, 'utf8')
  const b = Buffer.from(actual, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function truncateInline(text: string, maxLen: number): string {
  const oneLine = text.replaceAll(/\s+/g, ' ').trim()
  if (oneLine.length <= maxLen) return oneLine
  return `${oneLine.slice(0, Math.max(1, maxLen - 1))}…`
}

function classifyInboundIntent(content: string, bot: BotRecord): BotMessageIntent {
  const lower = content.toLowerCase()
  const customKeywords = parseEscalationKeywords(bot.escalationRulesJson)
  const strictEscalationKeywords = [...customKeywords, ...STRICT_ESCALATION_KEYWORDS]

  if (strictEscalationKeywords.some((kw) => lower.includes(kw))) {
    return 'escalation'
  }
  if (TASK_REQUEST_KEYWORDS.some((kw) => lower.includes(kw))) {
    return 'task_request'
  }
  if (STATUS_INQUIRY_KEYWORDS.some((kw) => lower.includes(kw))) {
    return 'status_report'
  }
  if (SOFT_ESCALATION_KEYWORDS.some((kw) => lower.includes(kw))) {
    return 'escalation'
  }
  return 'inquiry'
}

function deriveTaskDetailsFromMessage(content: string): {
  kind: WorkItemKind
  priority: WorkItemPriority
  title: string
} {
  const lower = content.toLowerCase()
  const kind: WorkItemKind = /bug|缺陷|报错|崩溃|故障|异常|修复/.test(lower)
    ? 'bug'
    : /需求|feature|功能/.test(lower)
      ? 'feature'
      : 'task'

  let priority: WorkItemPriority = 'p2'
  if (/p0|紧急|崩溃|线上|阻塞|urgent|critical/.test(lower)) {
    priority = 'p0'
  } else if (/p1|高优|尽快|重要|high/.test(lower)) {
    priority = 'p1'
  } else if (/p3|低优|后续|low/.test(lower)) {
    priority = 'p3'
  }

  const stripped = content
    .trim()
    .replace(
      /^(?:请帮我|帮我|麻烦|请)?(?:提报|新建|创建|记录)?(?:一个|一条)?(?:紧急|高优)?(?:bug|缺陷|任务|需求|工单|问题)?\s*[:：\-–—]?\s*/i,
      ''
    )
    .trim()

  const title = truncateInline(stripped || content, 96)
  return { kind, priority, title }
}

function formatStatusBriefing(bot: BotRecord, snapshot: LiveProjectSnapshot): string {
  if (snapshot.project) {
    const { project, milestones, specPackages, workItems } = snapshot
    const total = workItems.length
    const done = workItems.filter((w) => w.status === 'done').length
    const inProgress = workItems.filter((w) => w.status === 'in_progress').length
    const inReview = workItems.filter((w) => w.status === 'in_review').length
    const blocked = workItems.filter((w) => w.status === 'blocked')
    const progress = total > 0 ? Math.round((done / total) * 100) : 0

    const lines: string[] = [
      `📊 **${project.name} · 实时进度简报**（由 ${bot.name} 汇总）`,
      `- **任务看板**：共 ${total} 项｜已完成 ${done}（${progress}%）｜进行中 ${inProgress}｜待验收 ${inReview}｜阻塞 ${blocked.length}`
    ]

    if (milestones.length > 0) {
      const milestoneParts = milestones.slice(0, 4).map((m) => {
        const tag =
          m.status === 'at_risk'
            ? '⚠️ 风险'
            : m.status === 'completed'
              ? '✅ 完成'
              : m.status === 'active'
                ? '🚀 进行中'
                : m.status
        return `\`${m.code}\` ${m.title}（${tag}）`
      })
      lines.push(`- **里程碑（${milestones.length}）**：${milestoneParts.join('；')}`)
    } else {
      lines.push('- **里程碑**：暂未创建里程碑。')
    }

    if (specPackages.length > 0) {
      const activeSpecs = specPackages.filter((s) => s.stage !== 'archived')
      const specSummary = activeSpecs
        .slice(0, 4)
        .map((s) => `\`${s.code}\` ${s.title} [${s.stage}]`)
        .join('；')
      lines.push(
        `- **规范需求包**：活跃 ${activeSpecs.length} / 总计 ${specPackages.length}${specSummary ? `（${specSummary}）` : ''}`
      )
    }

    if (blocked.length > 0) {
      const blockedList = blocked
        .slice(0, 3)
        .map((item) => `\`${item.code}\` ${item.title}`)
        .join('；')
      lines.push(`- **阻塞预警**：${blockedList}`)
    }

    return lines.join('\n')
  }

  const portfolio = snapshot.portfolio
  if (!portfolio || portfolio.projects.length === 0) {
    return `📊 **全局项目简报**（由 ${bot.name} 汇总）\n- 当前尚未添加本地工程，请先在工作台添加项目。`
  }

  const { totals } = portfolio
  const lines: string[] = [
    `📊 **全局项目组合实时简报**（由 ${bot.name} 汇总）`,
    `- **总览**：覆盖 ${totals.projectCount} 个项目｜任务 ${totals.workItemDone}/${totals.workItemTotal}（${totals.progressPercent}%）｜阻塞 ${totals.workItemBlocked}｜风险里程碑 ${totals.atRiskMilestoneCount}｜待拍板 ${totals.pendingEscalationCount}`
  ]
  for (const entry of portfolio.projects.slice(0, 5)) {
    lines.push(
      `- **${entry.projectName}**：完成率 ${entry.progressPercent}%（${entry.workItemDone}/${entry.workItemTotal}），规范包 ${entry.specActive} 活跃，风险里程碑 ${entry.atRiskMilestoneCount}`
    )
  }
  return lines.join('\n')
}

function buildEscalationOptions(isUrgent: boolean): BotEscalationOption[] {
  if (isUrgent) {
    return [
      {
        label: '批准执行并同步群内结果',
        detail: '确认风险可控，授权 BOT 回复批准结论并推进后续动作',
        recommended: true
      },
      {
        label: '暂缓操作并要求补充验证证据',
        detail: '要求提交回滚方案、测试报告或范围清单后再复审'
      },
      {
        label: '转主对话由我亲自接管处理',
        detail: '打开专属接管对话线程，由指挥官直接排查与操作'
      }
    ]
  }
  return [
    {
      label: '同意并由 BOT 代为回复确认',
      detail: '记录本次拍板决定并自动同步给发起方',
      recommended: true
    },
    {
      label: '驳回或补充限制条件',
      detail: '附带备注说明退回原因与前置要求'
    },
    {
      label: '转主对话深度协同',
      detail: '将上下文带入主对话区进行进一步分析'
    }
  ]
}

function defaultDecisionLabel(action: ResolveBotEscalationInput['action']): string {
  switch (action) {
    case 'approved':
      return '已批准'
    case 'rejected':
      return '已驳回'
    case 'replied':
      return '已回复指令'
    case 'taken_over':
      return '已转主对话接管'
    case 'dismissed':
      return '已忽略关闭'
  }
}

function buildFeishuPayload(text: string, secret?: string): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    msg_type: 'text',
    content: { text }
  }
  if (secret) {
    const timestamp = String(Math.floor(Date.now() / 1000))
    const sign = createHmac('sha256', `${timestamp}\n${secret}`).update('').digest('base64')
    payload.timestamp = timestamp
    payload.sign = sign
  }
  return payload
}

function buildDingTalkUrl(webhookUrl: string, secret?: string): string {
  if (!secret) return webhookUrl
  const timestamp = Date.now()
  const stringToSign = `${timestamp}\n${secret}`
  const sign = encodeURIComponent(
    createHmac('sha256', secret).update(stringToSign).digest('base64')
  )
  const sep = webhookUrl.includes('?') ? '&' : '?'
  return `${webhookUrl}${sep}timestamp=${timestamp}&sign=${sign}`
}

function extractWebhookInboundPayload(body: Record<string, unknown>): {
  challenge?: string
  content: string
  senderName: string
  externalChatId: string
  mode?: 'fast' | 'agent'
} {
  // Feishu URL verification handshake
  if (body.type === 'url_verification' && typeof body.challenge === 'string') {
    return {
      challenge: body.challenge,
      content: '',
      senderName: 'feishu-verification',
      externalChatId: 'webhook'
    }
  }

  let content = ''
  if (typeof body.content === 'string') {
    content = body.content
  } else if (typeof body.text === 'string') {
    content = body.text
  } else if (body.text && typeof body.text === 'object') {
    const textObj = body.text as Record<string, unknown>
    if (typeof textObj.content === 'string') {
      content = textObj.content
    }
  } else if (body.event && typeof body.event === 'object') {
    const ev = body.event as Record<string, unknown>
    if (ev.message && typeof ev.message === 'object') {
      const msg = ev.message as Record<string, unknown>
      if (typeof msg.content === 'string') {
        try {
          const parsedMsg: unknown = JSON.parse(msg.content)
          if (
            parsedMsg &&
            typeof parsedMsg === 'object' &&
            typeof (parsedMsg as Record<string, unknown>).text === 'string'
          ) {
            content = (parsedMsg as Record<string, unknown>).text as string
          } else {
            content = msg.content
          }
        } catch {
          content = msg.content
        }
      }
    }
  }

  let senderName = 'Webhook 外部成员'
  if (typeof body.senderName === 'string' && body.senderName.trim()) {
    senderName = body.senderName.trim()
  } else if (typeof body.sender === 'string' && body.sender.trim()) {
    senderName = body.sender.trim()
  } else if (typeof body.senderNick === 'string' && body.senderNick.trim()) {
    senderName = body.senderNick.trim()
  } else if (typeof body.user_name === 'string' && body.user_name.trim()) {
    senderName = body.user_name.trim()
  } else if (body.author && typeof body.author === 'object') {
    const author = body.author as Record<string, unknown>
    if (typeof author.username === 'string' && author.username.trim()) {
      senderName = author.username.trim()
    }
  }

  let externalChatId = 'webhook'
  if (typeof body.externalChatId === 'string' && body.externalChatId.trim()) {
    externalChatId = body.externalChatId.trim()
  } else if (typeof body.chatId === 'string' && body.chatId.trim()) {
    externalChatId = body.chatId.trim()
  }

  const mode = body.mode === 'agent' ? 'agent' : body.mode === 'fast' ? 'fast' : undefined
  return {
    content: content.trim(),
    senderName,
    externalChatId,
    mode
  }
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let totalBytes = 0

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    totalBytes += buf.length
    if (totalBytes > MAX_WEBHOOK_BODY_BYTES) {
      throw new Error('PAYLOAD_TOO_LARGE')
    }
    chunks.push(buf)
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  const parsed: unknown = JSON.parse(raw)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('INVALID_JSON_OBJECT')
  }
  return parsed as Record<string, unknown>
}

function sendJsonResponse(res: ServerResponse, statusCode: number, body: unknown): void {
  const json = JSON.stringify(body)
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(json)
  })
  res.end(json)
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolveSleep) => {
    if (signal.aborted) {
      resolveSleep()
      return
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolveSleep()
    }, ms)
    timer.unref?.()
    const onAbort = (): void => {
      clearTimeout(timer)
      resolveSleep()
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export class BotManagerService {
  private readonly engine: BotManagerEngine
  private readonly onBotEvent: (event: BotStreamEvent) => void
  private readonly onWorkEvent: (event: WorkSyncEvent) => void
  private readonly fetchImpl: typeof fetch
  private readonly enableBackgroundPollers: boolean

  private server: Server | null = null
  private serverPort: number | null = null
  private startPromise: Promise<void> | null = null
  private disposed = false

  private readonly telegramPollers = new Map<string, AbortController>()
  private readonly telegramOffsets = new Map<string, number>()
  private readonly patrolTimers = new Map<string, ReturnType<typeof setInterval>>()
  private readonly activeTurnUnsubscribers = new Set<() => void>()

  constructor(options: BotManagerServiceOptions) {
    this.engine = options.engine
    this.onBotEvent = options.onBotEvent
    this.onWorkEvent = options.onWorkEvent
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis)
    this.enableBackgroundPollers = options.enableBackgroundPollers ?? true
  }

  async start(): Promise<void> {
    if (this.disposed) return
    if (!this.startPromise) {
      this.startPromise = this.ensureWebhookServer()
    }
    await this.startPromise
    if (this.disposed) return

    if (this.enableBackgroundPollers) {
      const bots = this.engine.listBots()
      for (const bot of bots) {
        this.reconcileBotRuntime(bot)
      }
    }
  }

  createBot(input: CreateBotInput): BotRecord {
    const template: BotRoleTemplate = input.roleTemplate ?? 'pm_coordinator'
    const webhookSecret =
      input.webhookSecret && input.webhookSecret.trim().length > 0
        ? input.webhookSecret.trim()
        : randomBytes(16).toString('hex')
    const personaMd =
      input.personaMd && input.personaMd.trim().length > 0
        ? input.personaMd
        : DEFAULT_PERSONA_BY_TEMPLATE[template]

    const created = this.engine.createBot({
      ...input,
      roleTemplate: template,
      webhookSecret,
      personaMd
    })

    if (this.enableBackgroundPollers && !this.disposed) {
      this.reconcileBotRuntime(created)
    }
    this.onBotEvent({ type: 'bot-updated', bot: created })
    return created
  }

  updateBot(botId: string, patch: UpdateBotPatch): BotRecord | null {
    const updated = this.engine.updateBot(botId, patch)
    if (!updated) return null
    if (this.enableBackgroundPollers && !this.disposed) {
      this.reconcileBotRuntime(updated)
    }
    this.onBotEvent({ type: 'bot-updated', bot: updated })
    return updated
  }

  deleteBot(botId: string): void {
    this.stopTelegramPoller(botId)
    this.stopPatrolTimer(botId)
    this.engine.deleteBot(botId)
    this.onBotEvent({ type: 'bot-deleted', botId })
  }

  setBotStatus(botId: string, status: BotStatus): BotRecord | null {
    const updated = this.engine.updateBot(botId, {
      status,
      ...(status === 'active' ? { lastError: null } : {})
    })
    if (!updated) return null
    if (this.enableBackgroundPollers && !this.disposed) {
      this.reconcileBotRuntime(updated)
    }
    this.onBotEvent({ type: 'bot-updated', bot: updated })
    return updated
  }

  async getBotWebhookInfo(botId?: string): Promise<BotWebhookInfo> {
    if (!this.disposed) {
      await this.ensureWebhookServer().catch(() => {})
    }
    const running = this.server !== null && this.serverPort !== null
    const baseUrl = running ? `http://127.0.0.1:${this.serverPort}` : null

    if (!botId) {
      return {
        running,
        port: this.serverPort,
        baseUrl,
        botUrl: null,
        secret: null,
        sampleCurl: null
      }
    }

    const bot = this.engine.getBot(botId)
    if (!bot) {
      return {
        running,
        port: this.serverPort,
        baseUrl,
        botUrl: null,
        secret: null,
        sampleCurl: null
      }
    }

    const botUrl = baseUrl ? `${baseUrl}/hooks/bot/${bot.id}` : null
    const secret = bot.webhookSecret
    const sampleCurl = botUrl
      ? `curl -sS -X POST "${botUrl}" -H "Content-Type: application/json" -H "x-bot-secret: ${secret}" -d '{"senderName":"团队成员","content":"请汇报当前项目里程碑进度"}'`
      : null

    return {
      running,
      port: this.serverPort,
      baseUrl,
      botUrl,
      secret,
      sampleCurl
    }
  }

  async testBotChannel(botId: string): Promise<BotChannelTestResult> {
    const bot = this.engine.getBot(botId)
    if (!bot) {
      throw new Error(`Bot not found: ${botId}`)
    }

    const startedAt = Date.now()
    if (bot.channelType === 'local_simulator') {
      return {
        ok: true,
        channelType: 'local_simulator',
        latencyMs: Date.now() - startedAt,
        detail: '本地仿真渠道已就绪（无需外部密钥，支持内置仿真器与 127.0.0.1 环回 Webhook）'
      }
    }

    const config = parseChannelConfig(bot.channelConfigJson)

    if (bot.channelType === 'telegram') {
      if (!config.botToken) {
        return {
          ok: false,
          channelType: 'telegram',
          latencyMs: Date.now() - startedAt,
          detail: '未配置 Telegram botToken'
        }
      }
      try {
        const res = await this.fetchWithTimeout(
          `https://api.telegram.org/bot${encodeURIComponent(config.botToken)}/getMe`,
          { method: 'GET' }
        )
        const latencyMs = Date.now() - startedAt
        if (!res.ok) {
          return {
            ok: false,
            channelType: 'telegram',
            latencyMs,
            detail: `Telegram API 返回 HTTP ${res.status}`
          }
        }
        const json = (await res.json()) as {
          ok?: boolean
          result?: { username?: string; first_name?: string }
          description?: string
        }
        if (!json.ok) {
          return {
            ok: false,
            channelType: 'telegram',
            latencyMs,
            detail: json.description || 'Telegram Token 校验失败'
          }
        }
        const handle = json.result?.username
          ? `@${json.result.username}`
          : json.result?.first_name || 'Bot'
        return {
          ok: true,
          channelType: 'telegram',
          latencyMs,
          detail: `Telegram 连接成功（${handle}）`
        }
      } catch (err) {
        return {
          ok: false,
          channelType: 'telegram',
          latencyMs: Date.now() - startedAt,
          detail: err instanceof Error ? err.message : String(err)
        }
      }
    }

    // Outbound webhook channels: feishu / dingtalk / wecom / slack / discord / webhook
    if (!config.webhookUrl) {
      return {
        ok: false,
        channelType: bot.channelType,
        latencyMs: Date.now() - startedAt,
        detail: `未配置 ${bot.channelType} 的 webhookUrl`
      }
    }

    const testText = `[Workbench BOT 连接测试] ${bot.name} 渠道连通性验证成功`
    const delivery = await this.deliverOutboundToChannel(bot, testText, config.chatId)
    return {
      ok: delivery.ok,
      channelType: bot.channelType,
      latencyMs: Date.now() - startedAt,
      detail: delivery.detail
    }
  }

  async simulateBotInbound(input: SimulateBotInboundInput): Promise<SimulateBotInboundResult> {
    return this.handleInboundMessage({
      botId: input.botId,
      content: input.content,
      senderName: input.senderName,
      externalChatId: input.externalChatId,
      mode: input.mode ?? 'fast'
    })
  }

  async handleInboundMessage(input: {
    botId: string
    content: string
    senderName?: string
    externalChatId?: string
    channelType?: BotChannelType
    mode?: 'fast' | 'agent'
  }): Promise<SimulateBotInboundResult> {
    const bot = this.engine.getBot(input.botId)
    if (!bot) {
      throw new Error(`Bot not found: ${input.botId}`)
    }

    const trimmedContent = input.content.trim()
    if (!trimmedContent) {
      throw new Error('Inbound message content cannot be empty')
    }

    const senderName = input.senderName?.trim() || '团队成员'
    const externalChatId = input.externalChatId?.trim() || 'local-sim'
    const channelType = input.channelType ?? bot.channelType
    const intent = classifyInboundIntent(trimmedContent, bot)

    const inboundMessage = this.engine.createBotMessage({
      botId: bot.id,
      projectId: bot.projectId,
      direction: 'inbound',
      channelType,
      externalSender: senderName,
      externalChatId,
      content: trimmedContent,
      intent
    })
    this.onBotEvent({ type: 'message-added', message: inboundMessage })

    const snapshot = this.collectLiveSnapshot(bot.projectId)

    // Optional Agent engine execution path
    if (input.mode === 'agent') {
      const agentAttempt = await this.tryHandleViaAgentEngine({
        bot,
        inboundMessage,
        senderName,
        externalChatId,
        snapshot
      })
      if (agentAttempt) {
        const incremented = this.engine.incrementBotHandledCount(bot.id, 1)
        if (incremented) {
          this.onBotEvent({ type: 'bot-updated', bot: incremented })
        }
        return agentAttempt
      }
      // Fall back cleanly to deterministic fast responder when provider is unavailable
    }

    let outboundMessage: BotMessageRecord | null = null
    let escalation: BotEscalationRecord | null = null
    let createdWorkItem: WorkItemRecord | null = null

    if (bot.autoReplyPolicy === 'manual_only' || intent === 'escalation') {
      const isUrgent = /生产|发布|上线|删除|崩溃|回滚|紧急|p0|prod|production|urgent|critical/i.test(
        trimmedContent
      )
      const escTitle = `待拍板 · ${truncateInline(trimmedContent, 44)}`
      const briefing = formatStatusBriefing(bot, snapshot)
      const contextMd = [
        `### 触发来源`,
        `- **发送人**：${senderName}（渠道：\`${channelType}\`）`,
        `- **原始消息**：${trimmedContent}`,
        '',
        '### 当前项目实时上下文',
        briefing
      ].join('\n')

      const question =
        bot.autoReplyPolicy === 'manual_only'
          ? `当前 BOT 处于「仅人工审批」策略，请确认应如何回复或处置「${senderName}」的请求？`
          : `收到涉及高风险/审批边界的请求，请指挥官拍板确认下一步处理方式：`

      escalation = this.engine.createBotEscalation({
        botId: bot.id,
        projectId: bot.projectId,
        messageId: inboundMessage.id,
        title: escTitle,
        contextMd,
        question,
        optionsJson: JSON.stringify(buildEscalationOptions(isUrgent)),
        severity: isUrgent ? 'urgent' : 'normal',
        status: 'pending'
      })
      this.onBotEvent({ type: 'escalation-updated', escalation })

      const replyContent = `⚠️ 已收到你的请求（涉及关键审批/风险边界）。我已将完整项目上下文提交给真人指挥官待拍板队列（**${escalation.title}**），决策后将第一时间同步结果。`
      outboundMessage = this.engine.createBotMessage({
        botId: bot.id,
        projectId: bot.projectId,
        direction: 'outbound',
        channelType,
        externalSender: bot.name,
        externalChatId,
        content: replyContent,
        intent: 'escalation',
        linkedEscalationId: escalation.id
      })
      this.onBotEvent({ type: 'message-added', message: outboundMessage })
      await this.deliverOutboundSafely(bot, replyContent, externalChatId)
    } else if (intent === 'task_request') {
      const targetProjectId = bot.projectId ?? this.engine.listProjects()[0]?.id ?? null
      if (targetProjectId) {
        const parsedTask = deriveTaskDetailsFromMessage(trimmedContent)
        createdWorkItem = this.engine.createWorkItem({
          projectId: targetProjectId,
          kind: parsedTask.kind,
          title: parsedTask.title,
          descriptionMd: [
            `由 BOT **${bot.name}** 自动接收建单。`,
            `- 提报人：${senderName}`,
            `- 渠道：\`${channelType}\``,
            `- 原始描述：${trimmedContent}`
          ].join('\n'),
          priority: parsedTask.priority,
          status: 'todo',
          moduleTag: 'bot-intake'
        })
        this.onWorkEvent({
          type: 'workItem.updated',
          projectId: targetProjectId,
          workItem: createdWorkItem
        })

        const replyContent = `✅ 已为你自动建单：**[${createdWorkItem.code}] ${createdWorkItem.title}**（类型：\`${createdWorkItem.kind}\`，优先级：\`${createdWorkItem.priority.toUpperCase()}\`），已实时同步到项目看板。`
        outboundMessage = this.engine.createBotMessage({
          botId: bot.id,
          projectId: targetProjectId,
          direction: 'outbound',
          channelType,
          externalSender: bot.name,
          externalChatId,
          content: replyContent,
          intent: 'task_request',
          linkedWorkItemId: createdWorkItem.id
        })
        this.onBotEvent({ type: 'message-added', message: outboundMessage })
        await this.deliverOutboundSafely(bot, replyContent, externalChatId)
      } else {
        const replyContent =
          '当前 BOT 尚未绑定本地项目且工作台暂无可用工程，请先添加并绑定项目后再自动建单。'
        outboundMessage = this.engine.createBotMessage({
          botId: bot.id,
          projectId: bot.projectId,
          direction: 'outbound',
          channelType,
          externalSender: bot.name,
          externalChatId,
          content: replyContent,
          intent: 'reply'
        })
        this.onBotEvent({ type: 'message-added', message: outboundMessage })
        await this.deliverOutboundSafely(bot, replyContent, externalChatId)
      }
    } else if (intent === 'status_report') {
      const replyContent = formatStatusBriefing(bot, snapshot)
      outboundMessage = this.engine.createBotMessage({
        botId: bot.id,
        projectId: bot.projectId,
        direction: 'outbound',
        channelType,
        externalSender: bot.name,
        externalChatId,
        content: replyContent,
        intent: 'status_report'
      })
      this.onBotEvent({ type: 'message-added', message: outboundMessage })
      await this.deliverOutboundSafely(bot, replyContent, externalChatId)
    } else {
      const scopeLabel = snapshot.project ? `项目「${snapshot.project.name}」` : '全部项目组合'
      const totalTasks = snapshot.project
        ? snapshot.workItems.length
        : (snapshot.portfolio?.totals.workItemTotal ?? 0)
      const doneTasks = snapshot.project
        ? snapshot.workItems.filter((w) => w.status === 'done').length
        : (snapshot.portfolio?.totals.workItemDone ?? 0)
      const replyContent = [
        `收到，${senderName}！我是 ${bot.name}（负责${scopeLabel}）。`,
        `- 当前跟踪任务：${doneTasks}/${totalTasks} 已完成，里程碑 ${snapshot.milestones.length} 个，规范需求包 ${snapshot.specPackages.length} 个。`,
        '- 你可以直接向我询问**里程碑进度**、**提报 Bug/新建任务**，或发起**生产发布审批**（高风险事项将自动升级给指挥官拍板）。'
      ].join('\n')

      outboundMessage = this.engine.createBotMessage({
        botId: bot.id,
        projectId: bot.projectId,
        direction: 'outbound',
        channelType,
        externalSender: bot.name,
        externalChatId,
        content: replyContent,
        intent: 'reply'
      })
      this.onBotEvent({ type: 'message-added', message: outboundMessage })
      await this.deliverOutboundSafely(bot, replyContent, externalChatId)
    }

    const incremented = this.engine.incrementBotHandledCount(bot.id, 1)
    if (incremented) {
      this.onBotEvent({ type: 'bot-updated', bot: incremented })
    }

    return {
      inboundMessage,
      outboundMessage,
      escalation,
      createdWorkItem,
      threadId: bot.homeThreadId
    }
  }

  async runBotPatrol(botId: string): Promise<RunBotPatrolResult> {
    const bot = this.engine.getBot(botId)
    if (!bot) {
      throw new Error(`Bot not found: ${botId}`)
    }

    const now = Date.now()
    const targetProjects: ProjectRecord[] = bot.projectId
      ? (() => {
          const p = this.engine.getProject(bot.projectId)
          return p ? [p] : []
        })()
      : this.engine.listProjects()

    const atRiskMilestones: Array<{ project: ProjectRecord; milestone: ProjectMilestoneRecord }> = []
    const blockedOrUrgentItems: Array<{ project: ProjectRecord; item: WorkItemRecord }> = []
    const pendingSpecs: Array<{ project: ProjectRecord; spec: SpecPackageRecord }> = []

    for (const project of targetProjects) {
      const milestones = this.engine.listMilestones(project.id)
      for (const m of milestones) {
        const isOverdue =
          m.status !== 'completed' &&
          m.status !== 'archived' &&
          m.targetDate !== null &&
          m.targetDate < now
        if (m.status === 'at_risk' || isOverdue) {
          atRiskMilestones.push({ project, milestone: m })
        }
      }

      const items = this.engine.listWorkItems(project.id)
      for (const item of items) {
        if (item.status === 'blocked' || (item.priority === 'p0' && item.status !== 'done')) {
          blockedOrUrgentItems.push({ project, item })
        }
      }

      const specs = this.engine.listSpecPackages(project.id)
      for (const spec of specs) {
        if (spec.stage === 'spec' || spec.stage === 'plan' || spec.stage === 'testing') {
          if (hasPendingOrRequestedSignoffs(spec.roleSignoffsJson)) {
            pendingSpecs.push({ project, spec })
          }
        }
      }
    }

    const summary = `巡检完成（覆盖 ${targetProjects.length} 个项目）：风险/逾期里程碑 ${atRiskMilestones.length} 个，阻塞/P0 任务 ${blockedOrUrgentItems.length} 个，待签收规范包 ${pendingSpecs.length} 个。`

    const digestLines: string[] = [`🛰️ **${bot.name} · 定时巡检报告**`, summary]
    if (atRiskMilestones.length > 0) {
      digestLines.push(
        '',
        '**风险 / 逾期里程碑：**',
        ...atRiskMilestones
          .slice(0, 6)
          .map(
            ({ project, milestone }) =>
              `- [${project.name}] \`${milestone.code}\` ${milestone.title}（状态：\`${milestone.status}\`）`
          )
      )
    }
    if (blockedOrUrgentItems.length > 0) {
      digestLines.push(
        '',
        '**阻塞 / P0 紧急任务：**',
        ...blockedOrUrgentItems
          .slice(0, 8)
          .map(
            ({ project, item }) =>
              `- [${project.name}] \`${item.code}\` ${item.title}（\`${item.status}\` / \`${item.priority.toUpperCase()}\`）`
          )
      )
    }
    if (pendingSpecs.length > 0) {
      digestLines.push(
        '',
        '**待签收规范包：**',
        ...pendingSpecs
          .slice(0, 6)
          .map(
            ({ project, spec }) =>
              `- [${project.name}] \`${spec.code}\` ${spec.title}（阶段：\`${spec.stage}\`）`
          )
      )
    }
    if (
      atRiskMilestones.length === 0 &&
      blockedOrUrgentItems.length === 0 &&
      pendingSpecs.length === 0
    ) {
      digestLines.push('', '✅ 当前未发现阻塞项或延期风险，一切正常。')
    }

    const patrolMessage = this.engine.createBotMessage({
      botId: bot.id,
      projectId: bot.projectId,
      direction: 'patrol',
      channelType: bot.channelType,
      externalSender: bot.name,
      externalChatId: 'patrol',
      content: digestLines.join('\n'),
      intent: 'patrol'
    })
    this.onBotEvent({ type: 'message-added', message: patrolMessage })

    // Deduplicate new escalations against existing pending escalations with the same title
    const existingPendingTitles = new Set(
      this.engine
        .listBotEscalations({ botId: bot.id, status: 'pending' })
        .map((e) => e.title.trim())
    )
    const createdEscalations: BotEscalationRecord[] = []

    if (atRiskMilestones.length > 0) {
      const title = '巡检预警 · 里程碑存在延期或风险'
      if (!existingPendingTitles.has(title)) {
        const first = atRiskMilestones[0]!
        const esc = this.engine.createBotEscalation({
          botId: bot.id,
          projectId: bot.projectId ?? first.project.id,
          messageId: patrolMessage.id,
          title,
          contextMd: atRiskMilestones
            .map(
              ({ project, milestone }) =>
                `- **${project.name}** \`${milestone.code}\` ${milestone.title}（状态：\`${milestone.status}\`）`
            )
            .join('\n'),
          question: `巡检发现 ${atRiskMilestones.length} 个里程碑处于风险或已逾期，是否调整排期或缩减范围？`,
          optionsJson: JSON.stringify([
            {
              label: '保持目标日期并聚焦核心 P0/P1 任务',
              detail: '由 BOT 督促推进当前关键路径并延后低优项',
              recommended: true
            },
            {
              label: '顺延里程碑截止日期并同步干系人',
              detail: '调整排期以保障交付质量'
            },
            {
              label: '转主对话逐项排查延期原因',
              detail: '进入主对话线程拆解缓解方案'
            }
          ] satisfies BotEscalationOption[]),
          severity: 'urgent',
          status: 'pending'
        })
        existingPendingTitles.add(title)
        createdEscalations.push(esc)
        this.onBotEvent({ type: 'escalation-updated', escalation: esc })
      }
    }

    if (blockedOrUrgentItems.length > 0) {
      const title = '巡检预警 · 存在阻塞或 P0 紧急任务'
      if (!existingPendingTitles.has(title)) {
        const first = blockedOrUrgentItems[0]!
        const esc = this.engine.createBotEscalation({
          botId: bot.id,
          projectId: bot.projectId ?? first.project.id,
          messageId: patrolMessage.id,
          workItemId: first.item.id,
          title,
          contextMd: blockedOrUrgentItems
            .map(
              ({ project, item }) =>
                `- **${project.name}** \`${item.code}\` ${item.title}（\`${item.status}\` / \`${item.priority.toUpperCase()}\`）`
            )
            .join('\n'),
          question: `巡检发现 ${blockedOrUrgentItems.length} 项阻塞或未完成的 P0 任务，请指示优先处置策略：`,
          optionsJson: JSON.stringify([
            {
              label: '立即优先处理阻塞项并上报进展',
              detail: '指派对应执行 BOT/成员解除阻塞',
              recommended: true
            },
            {
              label: '降级优先级并移出当前迭代',
              detail: '保留任务记录但不再阻断当前里程碑'
            },
            {
              label: '转主对话直接接管排查',
              detail: '在主工作区打开新线程处理阻塞任务'
            }
          ] satisfies BotEscalationOption[]),
          severity: blockedOrUrgentItems.some(({ item }) => item.status === 'blocked')
            ? 'urgent'
            : 'normal',
          status: 'pending'
        })
        existingPendingTitles.add(title)
        createdEscalations.push(esc)
        this.onBotEvent({ type: 'escalation-updated', escalation: esc })
      }
    }

    const updatedBot = this.engine.updateBot(bot.id, { lastPatrolAt: now }) ?? bot
    this.onBotEvent({ type: 'bot-updated', bot: updatedBot })
    this.onBotEvent({
      type: 'patrol-finished',
      botId: updatedBot.id,
      summary,
      createdEscalationCount: createdEscalations.length
    })

    return {
      bot: updatedBot,
      message: patrolMessage,
      createdEscalations,
      summary
    }
  }

  async resolveBotEscalation(
    input: ResolveBotEscalationInput
  ): Promise<ResolveBotEscalationResult> {
    const existing = this.engine.getBotEscalation(input.escalationId)
    if (!existing) {
      throw new Error(`Bot escalation not found: ${input.escalationId}`)
    }

    const bot = this.engine.getBot(existing.botId)
    const humanDecision = input.decision?.trim() || defaultDecisionLabel(input.action)
    const humanNote = input.note?.trim() || null
    const resolvedAt = Date.now()

    const updated =
      this.engine.updateBotEscalation(existing.id, {
        status: input.action,
        humanDecision,
        humanNote,
        resolvedAt
      }) ?? existing

    this.onBotEvent({ type: 'escalation-updated', escalation: updated })

    let replyMessage: BotMessageRecord | null = null
    if (input.action !== 'dismissed' && bot) {
      const replyLines = [
        `🧭 **指挥官拍板结果**：${humanDecision}（议题：${updated.title}）`,
        ...(humanNote ? [`- 补充指示：${humanNote}`] : [])
      ]
      const replyText = replyLines.join('\n')
      replyMessage = this.engine.createBotMessage({
        botId: bot.id,
        projectId: updated.projectId ?? bot.projectId,
        direction: 'outbound',
        channelType: bot.channelType,
        externalSender: '指挥官',
        externalChatId: 'escalation',
        content: replyText,
        intent: 'reply',
        linkedWorkItemId: updated.workItemId,
        linkedEscalationId: updated.id
      })
      this.onBotEvent({ type: 'message-added', message: replyMessage })
      await this.deliverOutboundSafely(bot, replyText)
    }

    if (input.appendToMemory && bot) {
      const stamp = new Date(resolvedAt).toISOString().slice(0, 16).replace('T', ' ')
      const memoryLine = `- [${stamp}] ${updated.title} -> ${humanDecision}${humanNote ? `（${humanNote}）` : ''}`
      const nextMemory = bot.memoryMd.trim()
        ? `${bot.memoryMd.trimEnd()}\n${memoryLine}`
        : memoryLine
      const updatedBot = this.engine.updateBot(bot.id, { memoryMd: nextMemory })
      if (updatedBot) {
        this.onBotEvent({ type: 'bot-updated', bot: updatedBot })
      }
    }

    let takeoverThread: ThreadRecord | null = null
    if (input.action === 'taken_over') {
      const projectId = updated.projectId ?? bot?.projectId ?? null
      takeoverThread = this.engine.createThread({
        projectId,
        title: `接管 · ${updated.title}`,
        provider: bot?.provider,
        modelId: bot?.modelId ?? null,
        effort: bot?.effort ?? null,
        workItemId: updated.workItemId,
        threadKind: 'chat'
      })
    }

    return {
      escalation: updated,
      replyMessage,
      takeoverThread
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true

    for (const [botId, controller] of this.telegramPollers) {
      controller.abort()
      this.telegramPollers.delete(botId)
    }
    this.telegramOffsets.clear()

    for (const [botId, timer] of this.patrolTimers) {
      clearInterval(timer)
      this.patrolTimers.delete(botId)
    }

    for (const unsub of this.activeTurnUnsubscribers) {
      try {
        unsub()
      } catch {
        // ignore cleanup errors
      }
    }
    this.activeTurnUnsubscribers.clear()

    const activeServer = this.server
    this.server = null
    this.serverPort = null
    this.startPromise = null

    if (activeServer) {
      await new Promise<void>((resolveClose) => {
        activeServer.close(() => {
          resolveClose()
        })
      })
    }
  }

  // ---- Internal Helpers ----

  private collectLiveSnapshot(projectId: string | null): LiveProjectSnapshot {
    if (projectId) {
      const project = this.engine.getProject(projectId)
      if (project) {
        return {
          project,
          milestones: this.engine.listMilestones(project.id),
          specPackages: this.engine.listSpecPackages(project.id),
          workItems: this.engine.listWorkItems(project.id),
          roles: this.engine.listProjectRoles(project.id),
          portfolio: null
        }
      }
    }
    return {
      project: null,
      milestones: [],
      specPackages: [],
      workItems: [],
      roles: [],
      portfolio: this.engine.getProjectPortfolioSummary()
    }
  }

  private async tryHandleViaAgentEngine(params: {
    bot: BotRecord
    inboundMessage: BotMessageRecord
    senderName: string
    externalChatId: string
    snapshot: LiveProjectSnapshot
  }): Promise<SimulateBotInboundResult | null> {
    const { bot, inboundMessage, senderName, externalChatId, snapshot } = params
    try {
      let thread = bot.homeThreadId ? this.engine.getThread(bot.homeThreadId) : null
      if (!thread) {
        thread = this.engine.createThread({
          projectId: bot.projectId,
          title: `BOT · ${bot.name}`,
          provider: bot.provider,
          modelId: bot.modelId,
          effort: bot.effort,
          threadKind: 'bot'
        })
        const updatedBot = this.engine.updateBot(bot.id, { homeThreadId: thread.id })
        if (updatedBot) {
          this.onBotEvent({ type: 'bot-updated', bot: updatedBot })
        }
      }

      const briefing = formatStatusBriefing(bot, snapshot)
      const prompt = [
        `# BOT 身份与人设\n${bot.personaMd || DEFAULT_PERSONA_BY_TEMPLATE[bot.roleTemplate]}`,
        ...(bot.memoryMd.trim() ? [`\n# 长期记忆 (MEMORY)\n${bot.memoryMd.trim()}`] : []),
        `\n# 实时项目上下文\n${briefing}`,
        `\n# 外部消息`,
        `- 发送人：${senderName}`,
        `- 渠道：${inboundMessage.channelType}`,
        `- 内容：${inboundMessage.content}`,
        '\n请以该 BOT 身份给出简洁、准确、可直接回复给外部成员的中文答复。'
      ].join('\n')

      const { assistantTurnId } = await this.engine.sendTurn({
        threadId: thread.id,
        text: prompt,
        provider: bot.provider,
        modelId: bot.modelId,
        effort: bot.effort,
        persistPreference: false
      })

      // Subscribe for final assistant output so real Agent reply posts back to bot_messages & channel
      const targetThreadId = thread.id
      const unsub = this.engine.onEvent((ev) => {
        if (ev.type !== 'turn.completed' && ev.type !== 'turn.failed') return
        if (ev.threadId !== targetThreadId || ev.turnId !== assistantTurnId) return
        unsub()
        this.activeTurnUnsubscribers.delete(unsub)

        if (ev.type === 'turn.completed') {
          const transcript = this.engine.getThreadTranscript(targetThreadId)
          const turn = transcript?.turns.find((t) => t.id === assistantTurnId)
          const replyText = turn?.items
            .filter((item) => item.kind === 'text' && item.text.trim().length > 0)
            .map((item) => item.text.trim())
            .join('\n\n')
          if (replyText) {
            const msg = this.engine.createBotMessage({
              botId: bot.id,
              projectId: bot.projectId,
              direction: 'outbound',
              channelType: inboundMessage.channelType,
              externalSender: bot.name,
              externalChatId,
              content: replyText,
              intent: 'reply'
            })
            this.onBotEvent({ type: 'message-added', message: msg })
            void this.deliverOutboundSafely(bot, replyText, externalChatId)
          }
        }
      })
      this.activeTurnUnsubscribers.add(unsub)

      const ackMessage = this.engine.createBotMessage({
        botId: bot.id,
        projectId: bot.projectId,
        direction: 'outbound',
        channelType: inboundMessage.channelType,
        externalSender: bot.name,
        externalChatId,
        content: `🤖 已交由 Agent 引擎（\`${bot.provider}\`）深度处理中，最终回复将在完成后自动回传。`,
        intent: 'reply'
      })
      this.onBotEvent({ type: 'message-added', message: ackMessage })

      return {
        inboundMessage,
        outboundMessage: ackMessage,
        escalation: null,
        createdWorkItem: null,
        threadId: thread.id
      }
    } catch {
      return null
    }
  }

  private async ensureWebhookServer(): Promise<void> {
    if (this.server && this.serverPort !== null) return

    const srv = createServer((req, res) => {
      void this.handleHttpRequest(req, res)
    })

    await new Promise<void>((resolveListen, rejectListen) => {
      srv.once('error', (err) => {
        rejectListen(err)
      })
      srv.listen(0, '127.0.0.1', () => {
        resolveListen()
      })
    })

    const addr = srv.address()
    if (!addr || typeof addr === 'string') {
      srv.close()
      throw new Error('Failed to obtain loopback webhook port')
    }
    this.server = srv
    this.serverPort = addr.port
  }

  private async handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const rawUrl = req.url ?? '/'
    const url = new URL(rawUrl, 'http://127.0.0.1')

    if (req.method === 'GET' && url.pathname === '/health') {
      sendJsonResponse(res, 200, { ok: true })
      return
    }

    const match = url.pathname.match(/^\/hooks\/bot\/([^/]+)$/)
    if (req.method !== 'POST' || !match) {
      sendJsonResponse(res, 404, { ok: false, error: 'Not Found' })
      return
    }

    const botId = decodeURIComponent(match[1]!)
    const bot = this.engine.getBot(botId)
    if (!bot) {
      sendJsonResponse(res, 404, { ok: false, error: 'Bot not found' })
      return
    }

    const headerSecret = req.headers['x-bot-secret']
    const providedSecret =
      (Array.isArray(headerSecret) ? headerSecret[0] : headerSecret)?.trim() ||
      url.searchParams.get('secret')?.trim() ||
      ''

    if (!safeSecretEqual(bot.webhookSecret, providedSecret)) {
      sendJsonResponse(res, 401, { ok: false, error: 'Invalid webhook secret' })
      return
    }

    let body: Record<string, unknown>
    try {
      body = await readJsonBody(req)
    } catch (err) {
      const code = err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400
      sendJsonResponse(res, code, {
        ok: false,
        error: code === 413 ? 'Payload too large' : 'Invalid JSON payload'
      })
      return
    }

    const extracted = extractWebhookInboundPayload(body)
    if (extracted.challenge) {
      sendJsonResponse(res, 200, { challenge: extracted.challenge })
      return
    }
    if (!extracted.content) {
      sendJsonResponse(res, 400, { ok: false, error: 'Message content is required' })
      return
    }

    try {
      const result = await this.handleInboundMessage({
        botId: bot.id,
        content: extracted.content,
        senderName: extracted.senderName,
        externalChatId: extracted.externalChatId,
        channelType: bot.channelType,
        mode: extracted.mode ?? 'fast'
      })
      sendJsonResponse(res, 200, { ok: true, result })
    } catch (err) {
      sendJsonResponse(res, 500, {
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      })
    }
  }

  private reconcileBotRuntime(bot: BotRecord): void {
    // Reconcile Telegram long-poller
    const config = parseChannelConfig(bot.channelConfigJson)
    const shouldPollTelegram =
      bot.status === 'active' &&
      bot.channelType === 'telegram' &&
      Boolean(config.botToken)

    if (shouldPollTelegram) {
      this.startTelegramPoller(bot.id, config.botToken!, config.pollIntervalMs)
    } else {
      this.stopTelegramPoller(bot.id)
    }

    // Reconcile patrol timer
    this.stopPatrolTimer(bot.id)
    if (bot.status === 'active' && bot.patrolIntervalMin >= MIN_PATROL_INTERVAL_MIN) {
      const intervalMs = bot.patrolIntervalMin * 60_000
      const timer = setInterval(() => {
        if (this.disposed) return
        void this.runBotPatrol(bot.id).catch(() => {})
      }, intervalMs)
      timer.unref?.()
      this.patrolTimers.set(bot.id, timer)
    }
  }

  private stopPatrolTimer(botId: string): void {
    const existing = this.patrolTimers.get(botId)
    if (existing) {
      clearInterval(existing)
      this.patrolTimers.delete(botId)
    }
  }

  private startTelegramPoller(botId: string, botToken: string, pollIntervalMs?: number): void {
    this.stopTelegramPoller(botId)
    const controller = new AbortController()
    this.telegramPollers.set(botId, controller)
    void this.pollTelegramLoop(botId, botToken, controller.signal, pollIntervalMs)
  }

  private stopTelegramPoller(botId: string): void {
    const controller = this.telegramPollers.get(botId)
    if (controller) {
      controller.abort()
      this.telegramPollers.delete(botId)
    }
  }

  private async pollTelegramLoop(
    botId: string,
    botToken: string,
    signal: AbortSignal,
    pollIntervalMs?: number
  ): Promise<void> {
    while (!signal.aborted && !this.disposed) {
      try {
        const offset = this.telegramOffsets.get(botId)
        const query = new URLSearchParams({
          timeout: String(TELEGRAM_POLL_TIMEOUT_SEC)
        })
        if (offset !== undefined) {
          query.set('offset', String(offset))
        }
        const url = `https://api.telegram.org/bot${encodeURIComponent(botToken)}/getUpdates?${query.toString()}`
        const res = await this.fetchImpl(url, { method: 'GET', signal })
        if (!res.ok) {
          await abortableSleep(TELEGRAM_ERROR_BACKOFF_MS, signal)
          continue
        }
        const data = (await res.json()) as {
          ok?: boolean
          result?: Array<{
            update_id: number
            message?: {
              text?: string
              chat?: { id?: number | string }
              from?: { username?: string; first_name?: string }
            }
          }>
        }
        if (data.ok && Array.isArray(data.result)) {
          for (const update of data.result) {
            this.telegramOffsets.set(botId, update.update_id + 1)
            const text = update.message?.text?.trim()
            if (!text) continue
            const senderName =
              update.message?.from?.username ||
              update.message?.from?.first_name ||
              'Telegram 用户'
            const chatId =
              update.message?.chat?.id !== undefined ? String(update.message.chat.id) : 'telegram'
            await this.handleInboundMessage({
              botId,
              content: text,
              senderName,
              externalChatId: chatId,
              channelType: 'telegram',
              mode: 'fast'
            }).catch(() => {})
          }
        }
        if (pollIntervalMs && pollIntervalMs > 0) {
          await abortableSleep(pollIntervalMs, signal)
        }
      } catch {
        if (signal.aborted || this.disposed) break
        await abortableSleep(TELEGRAM_ERROR_BACKOFF_MS, signal)
      }
    }
  }

  private async deliverOutboundSafely(
    bot: BotRecord,
    text: string,
    overrideChatId?: string
  ): Promise<void> {
    if (bot.channelType === 'local_simulator') return
    const result = await this.deliverOutboundToChannel(bot, text, overrideChatId)
    if (!result.ok) {
      const updated = this.engine.updateBot(bot.id, { lastError: result.detail })
      if (updated) {
        this.onBotEvent({ type: 'bot-updated', bot: updated })
      }
    }
  }

  private async deliverOutboundToChannel(
    bot: BotRecord,
    text: string,
    overrideChatId?: string
  ): Promise<{ ok: boolean; detail: string }> {
    if (bot.channelType === 'local_simulator') {
      return { ok: true, detail: '本地仿真交付完成' }
    }

    const config = parseChannelConfig(bot.channelConfigJson)

    if (bot.channelType === 'telegram') {
      const chatId = overrideChatId || config.chatId
      if (!config.botToken || !chatId) {
        return { ok: false, detail: '缺少 Telegram botToken 或 chatId' }
      }
      try {
        const res = await this.fetchWithTimeout(
          `https://api.telegram.org/bot${encodeURIComponent(config.botToken)}/sendMessage`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: chatId, text })
          }
        )
        if (!res.ok) {
          return { ok: false, detail: `Telegram sendMessage 返回 HTTP ${res.status}` }
        }
        return { ok: true, detail: 'Telegram 消息发送成功' }
      } catch (err) {
        return { ok: false, detail: err instanceof Error ? err.message : String(err) }
      }
    }

    if (!config.webhookUrl) {
      return { ok: false, detail: `未配置 ${bot.channelType} webhookUrl` }
    }

    let url = config.webhookUrl
    let payload: Record<string, unknown>
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...config.headers
    }

    switch (bot.channelType) {
      case 'feishu':
        payload = buildFeishuPayload(text, config.secret)
        break
      case 'dingtalk':
        url = buildDingTalkUrl(config.webhookUrl, config.secret)
        payload = { msgtype: 'text', text: { content: text } }
        break
      case 'wecom':
        payload = { msgtype: 'text', text: { content: text } }
        break
      case 'slack':
        payload = { text }
        break
      case 'discord':
        payload = { content: text }
        break
      case 'webhook':
      default:
        if (config.secret) {
          headers['x-bot-secret'] = config.secret
        }
        payload = {
          botId: bot.id,
          botName: bot.name,
          text,
          timestamp: Date.now()
        }
        break
    }

    try {
      const res = await this.fetchWithTimeout(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload)
      })
      if (!res.ok) {
        return { ok: false, detail: `渠道 Webhook 返回 HTTP ${res.status}` }
      }
      return { ok: true, detail: `${bot.channelType} 渠道推送成功（HTTP ${res.status}）` }
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) }
    }
  }

  private async fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController()
    const timer = setTimeout(() => {
      controller.abort()
    }, CHANNEL_FETCH_TIMEOUT_MS)
    timer.unref?.()
    try {
      return await this.fetchImpl(url, {
        ...init,
        signal: controller.signal
      })
    } finally {
      clearTimeout(timer)
    }
  }
}

function hasPendingOrRequestedSignoffs(roleSignoffsJson: string | null | undefined): boolean {
  if (!roleSignoffsJson || !roleSignoffsJson.trim()) return true
  try {
    const parsed: unknown = JSON.parse(roleSignoffsJson)
    if (!Array.isArray(parsed) || parsed.length === 0) return true
    return parsed.some((entry) => {
      if (!entry || typeof entry !== 'object') return false
      const status = (entry as Record<string, unknown>).status
      return status === 'pending' || status === 'changes_requested'
    })
  } catch {
    return true
  }
}
