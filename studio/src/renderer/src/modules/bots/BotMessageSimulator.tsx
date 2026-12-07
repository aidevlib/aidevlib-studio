import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  Bug,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Gauge,
  Loader2,
  MessageSquare,
  Radar,
  Rocket,
  Send,
  Sparkles,
  Terminal,
  User,
  Zap
} from 'lucide-react'
import type { BotMessageRecord, BotRecord } from '@aidevlib/agent-chat-engine'
import type { BotWebhookInfo } from '@shared/ipc-contract'
import {
  BOT_MESSAGE_DIRECTION_META,
  BOT_MESSAGE_INTENT_LABELS,
  formatBotRelativeTime,
  useBotStore
} from '@/store/bot-store'
import { useWorkStore } from '@/store/work-store'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTab } from '@/components/ui/tabs'
import { showToast } from '@/components/ui/toast'
import { StreamingMarkdown } from '@/components/markdown/StreamingMarkdown'
import { useZoneFeedback } from '@/lib/useZoneFeedback'
import { cn } from '@/lib/cn'

export interface BotMessageSimulatorProps {
  bot: BotRecord
  messages: readonly BotMessageRecord[]
  loadingMessages: boolean
  webhookInfo: BotWebhookInfo | null
  projectName: string | null
  onSwitchToEscalations: () => void
}

type SimulatorMode = 'fast' | 'agent'

interface QuickScenario {
  id: string
  label: string
  senderName: string
  content: string
  icon: 'progress' | 'bug' | 'release'
}

const QUICK_SCENARIOS: readonly QuickScenario[] = [
  {
    id: 'milestone-progress',
    label: '询问里程碑进度',
    senderName: '产品同学',
    content: '帮我同步一下当前项目的里程碑进度、需求包状态和看板任务完成情况。',
    icon: 'progress'
  },
  {
    id: 'urgent-bug',
    label: '提报紧急 Bug 并建单',
    senderName: '测试值班',
    content: '提报紧急 Bug：弱网环境下提交按钮会重复触发创建请求，请立即建单并标为高优先级修复。',
    icon: 'bug'
  },
  {
    id: 'prod-release',
    label: '请求审批生产发布',
    senderName: '发布协调人',
    content: '核心功能已回归通过，请求审批今晚 22:00 的生产发布窗口，是否批准上线发布？',
    icon: 'release'
  }
]

function buildFallbackCurl(bot: BotRecord, webhookInfo: BotWebhookInfo | null): string | null {
  if (webhookInfo?.sampleCurl) return webhookInfo.sampleCurl
  if (!webhookInfo?.botUrl) return null
  const secret = webhookInfo.secret || bot.webhookSecret
  const headerPart = secret ? ` \\\n  -H "x-bot-secret: ${secret}"` : ''
  return `curl -X POST "${webhookInfo.botUrl}"${headerPart} \\\n  -H "Content-Type: application/json" \\\n  -d '{"senderName":"外部群成员","content":"查询当前里程碑进度"}'`
}

export function BotMessageSimulator({
  bot,
  messages,
  loadingMessages,
  webhookInfo,
  projectName,
  onSwitchToEscalations
}: BotMessageSimulatorProps): React.JSX.Element {
  const simulateInbound = useBotStore((s) => s.simulateInbound)
  const isSimulating = useBotStore((s) => Boolean(s.simulatingBotIds[bot.id]))
  const workItems = useWorkStore((s) => s.workItems)

  const [mode, setMode] = useState<SimulatorMode>('fast')
  const [draft, setDraft] = useState('')
  const [senderName, setSenderName] = useState('项目成员')
  const [webhookOpen, setWebhookOpen] = useState(false)
  const [copiedCurl, setCopiedCurl] = useState(false)
  const feedback = useZoneFeedback({ successDurationMs: 1800 })

  const feedEndRef = useRef<HTMLDivElement | null>(null)
  const prevCountRef = useRef<number>(messages.length)

  const workItemById = useMemo(() => {
    const map = new Map<string, { code: string; title: string }>()
    for (const item of workItems) {
      map.set(item.id, { code: item.code, title: item.title })
    }
    return map
  }, [workItems])

  useEffect(() => {
    if (messages.length > prevCountRef.current) {
      feedEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
    }
    prevCountRef.current = messages.length
  }, [messages.length, bot.id])

  const sampleCurl = useMemo(() => buildFallbackCurl(bot, webhookInfo), [bot, webhookInfo])

  const handleCopyCurl = async (): Promise<void> => {
    if (!sampleCurl) return
    try {
      await navigator.clipboard.writeText(sampleCurl)
      setCopiedCurl(true)
      showToast('已复制回环 Webhook cURL 命令', 'success')
      globalThis.setTimeout(() => setCopiedCurl(false), 1600)
    } catch {
      showToast('复制失败，请手动选中复制', 'error')
    }
  }

  const runSimulation = async (content: string, customSender?: string): Promise<void> => {
    const trimmed = content.trim()
    if (!trimmed || isSimulating) return

    feedback.clear()
    try {
      const result = await simulateInbound({
        botId: bot.id,
        content: trimmed,
        senderName: (customSender ?? senderName).trim() || '项目成员',
        mode
      })

      if (result.escalation && result.createdWorkItem) {
        feedback.triggerSuccess(
          `已创建工单 ${result.createdWorkItem.code} 并生成待拍板项`
        )
      } else if (result.escalation) {
        feedback.triggerSuccess(`已触发升级拍板「${result.escalation.title}」`)
      } else if (result.createdWorkItem) {
        feedback.triggerSuccess(
          `已自动建单 ${result.createdWorkItem.code} · ${result.createdWorkItem.title}`
        )
      } else if (mode === 'agent' && result.threadId) {
        feedback.triggerSuccess('已派发至真实 Agent 会话处理')
      } else {
        feedback.triggerSuccess('已完成入站仿真并生成 BOT 回复')
      }
    } catch (err) {
      feedback.triggerError(err instanceof Error ? err.message : '消息仿真发送失败')
    }
  }

  const handleSendDraft = async (): Promise<void> => {
    const trimmed = draft.trim()
    if (!trimmed) return
    setDraft('')
    await runSimulation(trimmed)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Collapsible Loopback Webhook Bar */}
      <div className="shrink-0 border-b border-[var(--border-whisper)] bg-[var(--surface-sidebar)]/30">
        <div className="flex items-center justify-between gap-2 px-5 py-2">
          <button
            type="button"
            onClick={() => setWebhookOpen((open) => !open)}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-1 py-0.5 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          >
            {webhookOpen ? (
              <ChevronDown className="size-3.5 text-[var(--text-tertiary)]" />
            ) : (
              <ChevronRight className="size-3.5 text-[var(--text-tertiary)]" />
            )}
            <Terminal className="size-3.5 text-[var(--text-tertiary)]" />
            <span className="font-medium">本地回环 Webhook 接口</span>
            <span
              className={cn(
                'ml-1 inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10.5px]',
                webhookInfo?.running
                  ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                  : 'bg-[var(--surface-pill)] text-[var(--text-tertiary)]'
              )}
            >
              <span
                className={cn(
                  'size-1.5 rounded-full',
                  webhookInfo?.running ? 'bg-emerald-500' : 'bg-zinc-400'
                )}
              />
              {webhookInfo?.running && webhookInfo.port
                ? `127.0.0.1:${webhookInfo.port}`
                : '未启动'}
            </span>
          </button>

          {sampleCurl && (
            <Button variant="ghost" size="sm" onClick={() => void handleCopyCurl()}>
              {copiedCurl ? (
                <Check className="size-3.5 text-emerald-500" />
              ) : (
                <Copy className="size-3.5" />
              )}
              <span>{copiedCurl ? '已复制 cURL' : '复制测试 cURL'}</span>
            </Button>
          )}
        </div>

        {webhookOpen && (
          <div className="border-t border-[var(--border-whisper)] bg-[var(--surface-code)] px-5 py-3">
            {sampleCurl ? (
              <div className="space-y-1.5">
                <p className="text-[11px] text-[var(--text-tertiary)]">
                  直接在终端执行以下命令即可向「{bot.name}」投递真实 HTTP Webhook 入站消息（零云端中转）：
                </p>
                <pre className="thin-scroll overflow-x-auto font-mono text-[11.5px] leading-relaxed text-[var(--text-primary)]">
                  {sampleCurl}
                </pre>
              </div>
            ) : (
              <p className="text-xs text-[var(--text-tertiary)]">
                本地 Webhook 服务尚未就绪，请确认 BOT 管理器已启动。
              </p>
            )}
          </div>
        )}
      </div>

      {/* Scrollable Real-time Message Feed (anti-jitter: never wipes to spinner) */}
      <div
        className={cn(
          'thin-scroll min-h-0 flex-1 overflow-y-auto transition-opacity duration-150',
          loadingMessages && messages.length > 0 && 'opacity-65'
        )}
      >
        {messages.length === 0 ? (
          <div className="flex h-full min-h-[240px] flex-col items-center justify-center gap-3 px-6 py-10 text-center">
            <div className="flex size-10 items-center justify-center rounded-xl bg-[var(--surface-pill)] text-[var(--text-secondary)]">
              <MessageSquare className="size-5" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-medium text-[var(--text-primary)]">
                {bot.name} 还没有消息记录
              </p>
              <p className="max-w-[400px] text-xs leading-relaxed text-[var(--text-secondary)]">
                点击下方一键场景按钮，立即零 Token 体验「进度实时播报」「Bug 自动建单」与「生产发布升级拍板」全闭环
                {projectName ? `（当前绑定：${projectName}）` : ''}。
              </p>
            </div>
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-whisper)]">
            {messages.map((msg) => {
              const dirMeta = BOT_MESSAGE_DIRECTION_META[msg.direction]
              const intentLabel = BOT_MESSAGE_INTENT_LABELS[msg.intent] ?? msg.intent
              const linkedWork = msg.linkedWorkItemId
                ? (workItemById.get(msg.linkedWorkItemId) ?? null)
                : null

              const senderLabel =
                msg.direction === 'outbound' || msg.direction === 'patrol'
                  ? `${bot.avatarEmoji || '🤖'} ${bot.name}`
                  : msg.externalSender || '外部成员'

              return (
                <div
                  key={msg.id}
                  className={cn(
                    'space-y-2 px-5 py-3.5',
                    msg.direction === 'outbound' && 'bg-[var(--surface-sidebar)]/25',
                    msg.direction === 'patrol' && 'bg-amber-500/[0.04] dark:bg-amber-500/[0.06]'
                  )}
                >
                  {/* Message Meta Row */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]">
                        {msg.direction === 'inbound' && (
                          <User className="size-3.5 text-[var(--text-tertiary)]" />
                        )}
                        {msg.direction === 'outbound' && (
                          <Bot className="size-3.5 text-emerald-500" />
                        )}
                        {msg.direction === 'patrol' && (
                          <Radar className="size-3.5 text-amber-500" />
                        )}
                        <span>{senderLabel}</span>
                      </span>

                      <span
                        className={cn(
                          'inline-flex items-center rounded-full px-1.5 py-0.5 text-[10.5px] font-medium',
                          dirMeta.badgeClass
                        )}
                      >
                        {dirMeta.label}
                      </span>

                      <span className="rounded-md bg-[var(--surface-pill)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-tertiary)]">
                        {intentLabel}
                      </span>
                    </div>

                    <span className="text-[11px] tabular-nums text-[var(--text-tertiary)]">
                      {formatBotRelativeTime(msg.createdAt)}
                    </span>
                  </div>

                  {/* Message Content */}
                  <div className="text-[13px] leading-relaxed text-[var(--text-primary)]">
                    <StreamingMarkdown content={msg.content} className="text-[13px]" />
                  </div>

                  {/* Linked Work Item / Escalation Chips */}
                  {(msg.linkedWorkItemId || msg.linkedEscalationId) && (
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      {msg.linkedWorkItemId && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                          <Bug className="size-3" />
                          <span>
                            {linkedWork
                              ? `已建单 ${linkedWork.code} · ${linkedWork.title}`
                              : `关联工单 #${msg.linkedWorkItemId.slice(0, 6)}`}
                          </span>
                        </span>
                      )}

                      {msg.linkedEscalationId && (
                        <button
                          type="button"
                          onClick={onSwitchToEscalations}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-amber-500/12 px-2 py-0.5 text-[11px] font-medium text-amber-700 transition-colors hover:bg-amber-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] dark:text-amber-400"
                        >
                          <AlertTriangle className="size-3" />
                          <span>已生成待拍板项 · 前往处理</span>
                          <ArrowRight className="size-3" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
            <div ref={feedEndRef} />
          </div>
        )}
      </div>

      {/* Inline Zone Feedback Strip (borderless, unrounded) */}
      {feedback.tone !== 'idle' && feedback.message && (
        <div
          className={cn(
            'flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border-whisper)] px-5 py-1.5 text-xs',
            feedback.className,
            feedback.textClassName
          )}
        >
          <span className="inline-flex items-center gap-1.5 font-medium">
            {feedback.tone === 'success' ? (
              <Check className="size-3.5" />
            ) : (
              <AlertTriangle className="size-3.5" />
            )}
            <span>{feedback.message}</span>
          </span>
        </div>
      )}

      {/* Bottom Zero-Token Simulator Bar */}
      <div className="shrink-0 space-y-2.5 border-t border-[var(--border-whisper)] bg-[var(--surface-sidebar)]/40 px-4 py-3">
        {/* Scenario Presets + Mode Switch (p-1 -m-1 inside overflow-x-auto for focus-ring clearance) */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="thin-scroll -m-1 flex items-center gap-1.5 overflow-x-auto p-1">
            <span className="shrink-0 text-[11px] font-medium text-[var(--text-tertiary)]">
              一键仿真：
            </span>
            {QUICK_SCENARIOS.map((sc) => (
              <Button
                key={sc.id}
                variant="soft"
                size="sm"
                disabled={isSimulating}
                onClick={() => void runSimulation(sc.content, sc.senderName)}
                className="h-7 shrink-0 px-2.5 text-[11.5px]"
              >
                {sc.icon === 'progress' && <Gauge className="size-3 text-sky-500" />}
                {sc.icon === 'bug' && <Bug className="size-3 text-rose-500" />}
                {sc.icon === 'release' && <Rocket className="size-3 text-amber-500" />}
                <span>{sc.label}</span>
              </Button>
            ))}
          </div>

          <div className="-m-1 shrink-0 p-1">
            <Tabs
              value={mode}
              onValueChange={(value) => {
                if (value === 'fast' || value === 'agent') {
                  setMode(value)
                }
              }}
            >
              <TabsList size="sm" variant="pill">
                <TabsTab value="fast">
                  <Zap className="size-3" />
                  <span>项目快答</span>
                </TabsTab>
                <TabsTab value="agent">
                  <Sparkles className="size-3" />
                  <span>真实 Agent</span>
                </TabsTab>
              </TabsList>
            </Tabs>
          </div>
        </div>

        {/* Custom Message Composer Row (p-1 -m-1 clearance + CJK IME guard) */}
        <div className="-m-1 flex items-center gap-2 p-1">
          <input
            type="text"
            value={senderName}
            disabled={isSimulating}
            onChange={(e) => setSenderName(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === 'Enter') {
                e.preventDefault()
                void handleSendDraft()
              }
            }}
            aria-label="模拟发送人"
            placeholder="发送人"
            className="h-9 w-[96px] shrink-0 rounded-lg bg-[var(--surface-pill)] px-2.5 text-xs text-[var(--text-secondary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)] disabled:opacity-50"
          />
          <input
            type="text"
            value={draft}
            disabled={isSimulating}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void handleSendDraft()
              }
            }}
            placeholder={
              mode === 'fast'
                ? '输入模拟群消息（Enter 发送，零 Token 即时联调项目上下文、自动建单与拍板流）…'
                : '输入消息派发给真实 Agent 引擎执行（Enter 发送）…'
            }
            className="h-9 min-w-0 flex-1 rounded-lg bg-[var(--surface-pill)] px-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)] disabled:opacity-50"
          />
          <Button
            variant="primary"
            size="sm"
            disabled={isSimulating || !draft.trim()}
            onClick={() => void handleSendDraft()}
            className="h-9 shrink-0 px-3.5"
          >
            {isSimulating ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Send className="size-3.5" />
            )}
            <span>发送仿真</span>
          </Button>
        </div>
      </div>
    </div>
  )
}
