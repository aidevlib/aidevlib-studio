import type { WorkbenchDb } from './storage/workbench-db.js'
import type {
  ChangeQueuedMessageInput,
  EngineStreamEvent,
  QueuedMessage,
  SubmitMessageInput,
  ThreadRecord
} from './types.js'

export interface ChatRun {
  steerReady?: boolean
  /** True when a step-bounded ACP dialect settled its visible reply while background tasks keep the turn open (Contract §12.4, D27). */
  replySettled?: boolean
  closing?: boolean
  steering?: Promise<void>
  reserveSteer?: () => (message: QueuedMessage) => void
  abortController: AbortController
  provider: ThreadRecord['provider']
  modelId: ThreadRecord['modelId']
  effort: ThreadRecord['effort']
  permissionMode: ThreadRecord['permissionMode']
  executionMode: 'plan' | 'default'
  turnId: string
}

interface DeliveryHost {
  running(threadId: string): ChatRun | undefined
  blocked(threadId: string): boolean
  start(message: QueuedMessage): void
  interrupt(threadId: string): void
  steer(message: QueuedMessage, run: ChatRun): Promise<'accepted' | 'unavailable'>
  emit(event: EngineStreamEvent): void
}

export class ChatDeliveryQueue {
  private disposed = false

  constructor(
    private readonly db: WorkbenchDb,
    private readonly host: DeliveryHost
  ) {
    // Crash recovery cannot distinguish an unwritten prompt from a lost acknowledgement.
    for (const message of db.listQueuedMessages()) {
      if (message.state === 'sending') {
        db.updateQueuedMessage({
          ...message,
          state: 'unknown',
          reason: '发送结果未知，请核对后再重试'
        })
      } else if (message.state === 'waiting' || message.reason === '编辑中') {
        db.updateQueuedMessage({ ...message, state: 'paused', reason: '已恢复，请确认后继续' })
      }
    }
  }

  dispose(): void {
    this.disposed = true
  }

  private publish(threadId: string): void {
    if (!this.disposed) {
      this.host.emit({
        type: 'queue.updated',
        threadId,
        messages: this.db.listQueuedMessages(threadId)
      })
    }
  }

  pause(threadId: string, reason: string): void {
    const messages = this.db.listQueuedMessages(threadId)
    for (const message of messages) {
      if (message.state === 'waiting' || message.state === 'paused') {
        this.db.updateQueuedMessage({ ...message, state: 'paused', delivery: 'next', reason })
      }
    }
    if (messages.length) this.publish(threadId)
  }

  submit(input: SubmitMessageInput): void {
    const { threadId, clientMessageId, expectedTurnId, ...body } = input
    const thread = this.db.getThread(threadId)
    if (this.disposed || !thread || thread.threadKind !== 'chat') throw new Error('对话不可用')
    if (!clientMessageId || (!input.text.trim() && !input.attachments?.length))
      throw new Error('消息不能为空')
    const run = this.host.running(threadId)
    const message: QueuedMessage = {
      ...body,
      threadId,
      id: clientMessageId,
      state: 'waiting',
      createdAt: Date.now(),
      targetTurnId: run?.turnId,
      provider: input.provider ?? thread.provider,
      modelId: input.modelId === undefined ? thread.modelId : input.modelId,
      effort: input.effort === undefined ? thread.effort : input.effort,
      permissionMode: input.permissionMode ?? thread.permissionMode
    }
    // Keep normal sends off the queue path, especially when they include large images.
    // Any work paused by the user stays paused until explicitly resumed.
    if (!run) {
      if (this.db.hasMessage(threadId, clientMessageId)) return
      if (thread.permissionMode !== message.permissionMode)
        throw new Error('权限已变更，请核对后再发送')
      this.host.start(message)
      return
    }
    if (expectedTurnId && expectedTurnId !== run.turnId && message.delivery !== 'next') {
      message.delivery = 'next'
      message.reason = '原回合已结束，已改为下轮发送'
    }
    if (!this.db.enqueueMessage(message)) return
    this.pump(threadId, true)
  }

  change({ threadId, id, expectedTurnId, action, text }: ChangeQueuedMessageInput): void {
    if (expectedTurnId && this.host.running(threadId)?.turnId !== expectedTurnId) {
      throw new Error('原回合已结束，请检查待发消息')
    }
    const messages = this.db.listQueuedMessages(threadId)
    const index = messages.findIndex((m) => m.id === id)
    const permissionMode = this.db.getThread(threadId)?.permissionMode
    const message = messages[index]
    if (!message || message.state === 'sending') throw new Error('消息已发出或正在发送')
    const update = (patch: Partial<QueuedMessage>) =>
      this.db.updateQueuedMessage({ ...message, ...patch })
    switch (action) {
      case 'remove':
        this.db.consumeMessage(threadId, id, () => undefined)
        break
      case 'pause':
        if (message.state === 'waiting') update({ state: 'paused', reason: '编辑中' })
        break
      case 'edit':
        if (!text?.trim() && !message.attachments?.length) throw new Error('消息不能为空')
        update({ text: text?.trim() ?? '', displayText: undefined })
        break
      case 'up':
      case 'down': {
        const target = index + (action === 'up' ? -1 : 1)
        if (!messages[target] || messages[target]?.state === 'sending') return
        messages.splice(index, 1)
        messages.splice(target, 0, message)
        this.db.reorderMessages(threadId, messages)
        break
      }
      case 'resumeAll':
        for (const m of messages) {
          if (m.state === 'paused' && m.reason !== '编辑中') {
            this.db.updateQueuedMessage({
              ...m,
              state: 'waiting',
              delivery: 'next',
              permissionMode,
              reason: undefined
            })
          }
        }
        break
      case 'resume':
      case 'now':
      case 'interrupt':
        update({
          state: 'waiting',
          reason: undefined,
          permissionMode,
          targetTurnId: this.host.running(threadId)?.turnId,
          delivery: action === 'resume' ? 'next' : action
        })
        if (action !== 'resume') {
          messages.splice(index, 1)
          this.db.reorderMessages(threadId, [message, ...messages])
        }
        break
    }
    this.pump(threadId, true)
  }

  pump(threadId: string, changed = false): void {
    if (this.disposed) return
    if (this.dispatch(threadId) || changed) this.publish(threadId)
  }

  private dispatch(threadId: string): boolean {
    const run = this.host.running(threadId)
    if (run?.steering || run?.closing || run?.abortController.signal.aborted) return false
    const messages = this.db.listQueuedMessages(threadId)
    if (!messages.length) return false
    const first = messages[0]!
    const immediate = messages.find(
      (m) =>
        m.state === 'waiting' && m.delivery !== 'next' && (!run || m.targetTurnId === run.turnId)
    )
    const settledNext =
      run?.replySettled && !immediate && first.state === 'waiting' && run.steerReady && run.reserveSteer
        ? first
        : undefined
    const message = run ? (immediate ?? settledNext) : first.state === 'waiting' ? first : immediate
    if (!message || message.state !== 'waiting') return false
    const thread = this.db.getThread(threadId)
    if (!thread || thread.threadKind !== 'chat') return false
    if (thread.permissionMode !== message.permissionMode) {
      this.pause(threadId, '权限已变更，请核对后重新发送')
      return false
    }
    if (!run) {
      try {
        this.host.start(message)
      } catch {
        this.pause(threadId, '未能启动，请核对后重试')
      }
      return true
    }
    if (message.delivery === 'interrupt') {
      this.db.updateQueuedMessage({ ...message, delivery: 'next' })
      this.db.reorderMessages(threadId, [message, ...messages.filter((m) => m.id !== message.id)])
      this.host.interrupt(threadId)
      return true
    }
    if (this.host.blocked(threadId) || !run.steerReady || !run.reserveSteer) return false
    const compatible =
      message.provider === run.provider &&
      message.modelId === run.modelId &&
      message.effort === run.effort &&
      message.permissionMode === run.permissionMode &&
      (message.executionMode ?? 'default') === run.executionMode
    if (!compatible || /^\s*\/[\w:-]+(?:\s|$)/.test(message.text)) {
      this.db.updateQueuedMessage({
        ...message,
        delivery: 'next',
        reason: '本轮无法追加，已转为下轮发送'
      })
      queueMicrotask(() => this.pump(threadId))
      return true
    }

    // Keep a single writer per active turn. A receipt belongs to this exact run, even
    // if its provider reports completion while the acknowledgement is in flight.
    this.db.updateQueuedMessage({ ...message, state: 'sending' })
    const accept = run.reserveSteer()
    run.steering = this.host
      .steer(message, run)
      .then((result) => {
        if (this.disposed) return
        if (result === 'accepted') {
          accept(message)
        } else {
          const stopped = run.abortController.signal.aborted
          this.db.updateQueuedMessage({
            ...message,
            delivery: 'next',
            state: stopped ? 'paused' : 'waiting',
            reason: stopped ? '已停止生成' : '本轮无法追加，已转为下轮发送'
          })
        }
      })
      .catch(() => {
        if (!this.disposed) {
          this.db.updateQueuedMessage({
            ...message,
            state: 'unknown',
            reason: '发送结果未知，请核对后再重试'
          })
          this.pause(threadId, '发送结果待核对')
        }
      })
      .finally(() => {
        run.steering = undefined
        this.pump(threadId, true)
      })
    return true
  }
}
