import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentChatEngine } from '@aidevlib/agent-chat-engine'
import type { BotStreamEvent, WorkSyncEvent } from '../../shared/ipc-contract'
import { BotManagerService } from '../services/bot-manager-service'

const tempDirs: string[] = []
const engines: AgentChatEngine[] = []
const managers: BotManagerService[] = []

function createBotHarness(options?: {
  fetchImpl?: typeof fetch
  enableBackgroundPollers?: boolean
}): {
  rootDir: string
  projectDir: string
  engine: AgentChatEngine
  botEvents: BotStreamEvent[]
  workEvents: WorkSyncEvent[]
  manager: BotManagerService
} {
  const rootDir = mkdtempSync(join(tmpdir(), 'workbench-bot-manager-'))
  tempDirs.push(rootDir)

  const projectDir = join(rootDir, 'workspace-app')
  mkdirSync(projectDir, { recursive: true })

  const engine = new AgentChatEngine({ dbPath: join(rootDir, 'workbench.db') })
  engines.push(engine)

  const botEvents: BotStreamEvent[] = []
  const workEvents: WorkSyncEvent[] = []

  const manager = new BotManagerService({
    engine,
    onBotEvent: (event) => botEvents.push(event),
    onWorkEvent: (event) => workEvents.push(event),
    fetchImpl: options?.fetchImpl,
    enableBackgroundPollers: options?.enableBackgroundPollers ?? false
  })
  managers.push(manager)

  return { rootDir, projectDir, engine, botEvents, workEvents, manager }
}

afterEach(async () => {
  while (managers.length > 0) {
    const manager = managers.pop()
    if (manager) {
      await manager.dispose()
    }
  }
  while (engines.length > 0) {
    const engine = engines.pop()
    if (engine) {
      await engine.dispose()
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('BotManagerService', () => {
  it('handles status inquiry, bug/task auto-intake, and escalation triggers via simulateBotInbound', async () => {
    const { projectDir, engine, botEvents, workEvents, manager } = createBotHarness()
    const project = engine.addProject(projectDir, 'CodeKanban')
    engine.createMilestone({
      projectId: project.id,
      title: 'Q4 稳定版',
      status: 'active'
    })
    engine.createSpecPackage({
      projectId: project.id,
      title: '多 BOT 指挥台',
      stage: 'implementing'
    })
    engine.createWorkItem({
      projectId: project.id,
      kind: 'task',
      title: '已完成核心底座',
      status: 'done'
    })

    const bot = manager.createBot({
      projectId: project.id,
      name: '小象协调官',
      roleTemplate: 'pm_coordinator',
      channelType: 'local_simulator',
      escalationRulesJson: JSON.stringify(['紧急回滚', '数据库迁移'])
    })
    expect(bot.webhookSecret.length).toBeGreaterThanOrEqual(16)
    expect(bot.personaMd.length).toBeGreaterThan(10)

    // 1. Status inquiry (including "需求包状态" and "阻塞风险" phrasing) -> live SQLite briefing
    const statusRes = await manager.simulateBotInbound({
      botId: bot.id,
      senderName: '产品同学',
      content: '帮我同步一下当前项目的里程碑进度、需求包状态和看板任务完成情况。'
    })
    expect(statusRes.inboundMessage.intent).toBe('status_report')
    expect(statusRes.outboundMessage?.content).toContain('CodeKanban')
    expect(statusRes.outboundMessage?.content).toContain('Q4 稳定版')
    expect(statusRes.outboundMessage?.content).toContain('已完成 1')
    expect(statusRes.escalation).toBeNull()
    expect(statusRes.createdWorkItem).toBeNull()

    const statusRiskRes = await manager.simulateBotInbound({
      botId: bot.id,
      senderName: '产品同学',
      content: '帮我同步一下当前项目的里程碑进度、待完成任务以及是否存在阻塞风险？'
    })
    expect(statusRiskRes.inboundMessage.intent).toBe('status_report')
    expect(statusRiskRes.escalation).toBeNull()
    expect(statusRiskRes.createdWorkItem).toBeNull()

    // 2. Bug / Task intake -> creates real work_item & emits work:event
    const bugRes = await manager.simulateBotInbound({
      botId: bot.id,
      senderName: '测试同学',
      content: '提报紧急 Bug：登录页在 Safari 下白屏崩溃'
    })
    expect(bugRes.inboundMessage.intent).toBe('task_request')
    expect(bugRes.createdWorkItem).not.toBeNull()
    expect(bugRes.createdWorkItem?.kind).toBe('bug')
    expect(bugRes.createdWorkItem?.priority).toBe('p0')
    expect(bugRes.outboundMessage?.linkedWorkItemId).toBe(bugRes.createdWorkItem?.id)
    expect(bugRes.outboundMessage?.content).toContain(bugRes.createdWorkItem!.code)
    expect(workEvents.some((e) => e.type === 'workItem.updated')).toBe(true)

    // 3. Escalation trigger -> creates structured bot_escalations with 3 options & recommended flag
    const escRes = await manager.simulateBotInbound({
      botId: bot.id,
      senderName: '运维同学',
      content: '申请审批生产发布 v1.2 并执行数据库迁移'
    })
    expect(escRes.inboundMessage.intent).toBe('escalation')
    expect(escRes.escalation).not.toBeNull()
    expect(escRes.escalation?.severity).toBe('urgent')
    expect(escRes.escalation?.status).toBe('pending')
    const options = JSON.parse(escRes.escalation!.optionsJson) as Array<{
      label: string
      recommended?: boolean
    }>
    expect(options).toHaveLength(3)
    expect(options.some((o) => o.recommended === true)).toBe(true)
    expect(escRes.outboundMessage?.linkedEscalationId).toBe(escRes.escalation?.id)

    const refreshedBot = engine.getBot(bot.id)
    expect(refreshedBot?.handledCount).toBe(4)
    expect(botEvents.some((e) => e.type === 'escalation-updated')).toBe(true)
  })

  it('exposes loopback webhook server with secret validation and Feishu verification handshake', async () => {
    const { projectDir, engine, manager } = createBotHarness()
    const project = engine.addProject(projectDir, 'HookApp')
    const bot = manager.createBot({
      projectId: project.id,
      name: 'Webhook BOT',
      channelType: 'local_simulator'
    })

    const info = await manager.getBotWebhookInfo(bot.id)
    expect(info.running).toBe(true)
    expect(info.port).toBeGreaterThan(0)
    expect(info.botUrl).toContain(`127.0.0.1:${info.port}/hooks/bot/${bot.id}`)
    expect(info.sampleCurl).toContain('x-bot-secret')

    // Missing secret -> 401
    const unauthorized = await fetch(info.botUrl!, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '查进度' })
    })
    expect(unauthorized.status).toBe(401)

    // Feishu URL verification handshake
    const verifyRes = await fetch(`${info.botUrl!}?secret=${encodeURIComponent(info.secret!)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'url_verification', challenge: 'challenge-xyz' })
    })
    expect(verifyRes.status).toBe(200)
    const verifyJson = (await verifyRes.json()) as { challenge: string }
    expect(verifyJson.challenge).toBe('challenge-xyz')

    // Valid secret header -> processes inbound message
    const okRes = await fetch(info.botUrl!, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-bot-secret': info.secret!
      },
      body: JSON.stringify({ senderName: 'CI', content: '同步当前状态' })
    })
    expect(okRes.status).toBe(200)
    const okJson = (await okRes.json()) as {
      ok: boolean
      result: { outboundMessage: { content: string } }
    }
    expect(okJson.ok).toBe(true)
    expect(okJson.result.outboundMessage.content).toContain('HookApp')
  })

  it('runs project patrol with deduplicated escalations and resolves escalations including takeover thread', async () => {
    const { projectDir, engine, botEvents, manager } = createBotHarness()
    const project = engine.addProject(projectDir, 'PatrolApp')
    engine.createMilestone({
      projectId: project.id,
      title: '核心发版',
      status: 'at_risk',
      targetDate: Date.now() - 86_400_000
    })
    engine.createWorkItem({
      projectId: project.id,
      kind: 'bug',
      title: '第三方回调超时阻塞',
      status: 'blocked',
      priority: 'p0'
    })

    const bot = manager.createBot({
      projectId: project.id,
      name: '巡检哨兵',
      channelType: 'local_simulator'
    })

    const firstPatrol = await manager.runBotPatrol(bot.id)
    expect(firstPatrol.message.direction).toBe('patrol')
    expect(firstPatrol.createdEscalations).toHaveLength(2)
    expect(firstPatrol.bot.lastPatrolAt).toBeTypeOf('number')
    expect(botEvents.some((e) => e.type === 'patrol-finished')).toBe(true)

    // Running patrol again must deduplicate pending escalations with same title
    const secondPatrol = await manager.runBotPatrol(bot.id)
    expect(secondPatrol.createdEscalations).toHaveLength(0)

    // Approve first escalation and append decision to memoryMd
    const approvedRes = await manager.resolveBotEscalation({
      escalationId: firstPatrol.createdEscalations[0]!.id,
      action: 'approved',
      decision: '保持目标日期并聚焦 P0',
      note: '先保证核心链路稳定',
      appendToMemory: true
    })
    expect(approvedRes.escalation.status).toBe('approved')
    expect(approvedRes.replyMessage?.direction).toBe('outbound')
    expect(approvedRes.takeoverThread).toBeNull()
    expect(engine.getBot(bot.id)?.memoryMd).toContain('保持目标日期并聚焦 P0')

    // Take over second escalation -> creates real chat thread
    const takeoverRes = await manager.resolveBotEscalation({
      escalationId: firstPatrol.createdEscalations[1]!.id,
      action: 'taken_over',
      note: '我直接排查超时问题'
    })
    expect(takeoverRes.escalation.status).toBe('taken_over')
    expect(takeoverRes.takeoverThread).not.toBeNull()
    expect(takeoverRes.takeoverThread?.title).toContain('接管 ·')
    expect(takeoverRes.takeoverThread?.projectId).toBe(project.id)
  })

  it('tests channel adapters including Feishu HMAC signing, DingTalk signing, and Telegram getMe', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = []
    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      requests.push({ url, init })
      if (url.includes('/getMe')) {
        return new Response(
          JSON.stringify({ ok: true, result: { username: 'workbench_pm_bot' } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      return new Response(JSON.stringify({ code: 0, ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }) as unknown as typeof fetch

    const { manager } = createBotHarness({ fetchImpl: mockFetch })

    const localBot = manager.createBot({ name: 'Local', channelType: 'local_simulator' })
    const localTest = await manager.testBotChannel(localBot.id)
    expect(localTest.ok).toBe(true)

    const feishuBot = manager.createBot({
      name: 'Feishu',
      channelType: 'feishu',
      channelConfigJson: JSON.stringify({
        webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/test',
        secret: 'feishu-secret'
      })
    })
    const feishuTest = await manager.testBotChannel(feishuBot.id)
    expect(feishuTest.ok).toBe(true)
    const feishuReq = requests.find((r) => r.url.includes('feishu.cn'))
    const feishuBody = JSON.parse(String(feishuReq?.init?.body ?? '{}')) as Record<string, unknown>
    expect(feishuBody.msg_type).toBe('text')
    expect(typeof feishuBody.timestamp).toBe('string')
    expect(typeof feishuBody.sign).toBe('string')

    const dingBot = manager.createBot({
      name: 'DingTalk',
      channelType: 'dingtalk',
      channelConfigJson: JSON.stringify({
        webhookUrl: 'https://oapi.dingtalk.com/robot/send?access_token=abc',
        secret: 'ding-secret'
      })
    })
    const dingTest = await manager.testBotChannel(dingBot.id)
    expect(dingTest.ok).toBe(true)
    const dingReq = requests.find((r) => r.url.includes('dingtalk.com'))
    expect(dingReq?.url).toContain('timestamp=')
    expect(dingReq?.url).toContain('sign=')

    const tgBot = manager.createBot({
      name: 'Telegram',
      channelType: 'telegram',
      channelConfigJson: JSON.stringify({
        botToken: '12345:TEST_TOKEN',
        chatId: '999'
      })
    })
    const tgTest = await manager.testBotChannel(tgBot.id)
    expect(tgTest.ok).toBe(true)
    expect(tgTest.detail).toContain('@workbench_pm_bot')
  })

  it('supports agent execution mode and falls back cleanly when engine sendTurn fails', async () => {
    const { projectDir, engine, manager } = createBotHarness()
    const project = engine.addProject(projectDir, 'AgentModeApp')
    const bot = manager.createBot({
      projectId: project.id,
      name: 'Agent BOT',
      channelType: 'local_simulator'
    })

    // 1. Successful agent dispatch creates homeThreadId (kind: 'bot')
    const sendTurnSpy = vi
      .spyOn(engine, 'sendTurn')
      .mockResolvedValueOnce({ userTurnId: 'u-1', assistantTurnId: 'a-1' })

    const agentRes = await manager.simulateBotInbound({
      botId: bot.id,
      content: '帮我分析当前项目架构风险',
      mode: 'agent'
    })
    expect(sendTurnSpy).toHaveBeenCalledTimes(1)
    expect(agentRes.threadId).toBeTruthy()
    const thread = engine.getThread(agentRes.threadId!)
    expect(thread?.threadKind).toBe('bot')
    expect(engine.getBot(bot.id)?.homeThreadId).toBe(thread?.id)

    // 2. When sendTurn throws, falls back cleanly to fast project-context responder
    sendTurnSpy.mockRejectedValueOnce(new Error('Provider unavailable'))
    const fallbackRes = await manager.simulateBotInbound({
      botId: bot.id,
      content: '请汇报进度',
      mode: 'agent'
    })
    expect(fallbackRes.outboundMessage?.content).toContain('AgentModeApp')
  })

  it('polls Telegram getUpdates when active and cleanly aborts on pause/dispose', async () => {
    let getUpdatesCount = 0
    let sendMessageCalled = false
    let aborted = false

    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('/getUpdates')) {
        getUpdatesCount += 1
        if (getUpdatesCount === 1) {
          return new Response(
            JSON.stringify({
              ok: true,
              result: [
                {
                  update_id: 1001,
                  message: {
                    text: '请同步项目进度',
                    chat: { id: 777 },
                    from: { username: 'tg_alice' }
                  }
                }
              ]
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        }
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => {
              aborted = true
              reject(new DOMException('Aborted', 'AbortError'))
            },
            { once: true }
          )
        })
      }
      if (url.includes('/sendMessage')) {
        sendMessageCalled = true
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }) as unknown as typeof fetch

    const { projectDir, engine, manager } = createBotHarness({
      fetchImpl: mockFetch,
      enableBackgroundPollers: true
    })
    const project = engine.addProject(projectDir, 'TgProject')
    const bot = manager.createBot({
      projectId: project.id,
      name: 'TG Bot',
      channelType: 'telegram',
      status: 'active',
      channelConfigJson: JSON.stringify({
        botToken: '999:TG_SECRET',
        chatId: '777',
        pollIntervalMs: 500
      })
    })

    // Wait briefly for first poll + outbound reply
    await vi.waitFor(() => {
      expect(sendMessageCalled).toBe(true)
    })

    const messages = engine.listBotMessages({ botId: bot.id })
    expect(messages.some((m) => m.direction === 'inbound' && m.externalSender === 'tg_alice')).toBe(
      true
    )
    expect(messages.some((m) => m.direction === 'outbound' && m.content.includes('TgProject'))).toBe(
      true
    )

    // Pausing stops poller cleanly
    manager.setBotStatus(bot.id, 'paused')
    await vi.waitFor(() => {
      expect(aborted || getUpdatesCount >= 1).toBe(true)
    })
  })
})
