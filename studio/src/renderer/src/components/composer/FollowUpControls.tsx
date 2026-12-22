import { useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  Clock3,
  Ellipsis,
  ListEnd,
  Pencil,
  Trash2,
  Zap
} from 'lucide-react'
import type {
  ChangeQueuedMessageInput,
  ChatDelivery,
  PermissionMode,
  ProviderId,
  QueuedMessage
} from '@aidevlib/agent-chat-engine'
import { useWorkbenchStore } from '@/store/workbench-store'
import { FormattedUserMessageText } from '@/components/chat/FormattedUserMessageText'
import { PROVIDER_DISPLAY_NAMES } from '@/components/icons/ProviderIcons'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/menu'
import { Tooltip } from '@/components/ui/tooltip'
import { showToast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'
import { DELIVERY_LABELS, followUpOptions, followUpKeys, isCommandDraft } from './follow-up'

function onActionError(err: unknown) {
  showToast(err instanceof Error ? err.message : '操作失败，请稍后重试', 'error')
}

export function FollowUpSend({
  provider,
  onSend,
  disabled
}: {
  provider: ProviderId
  onSend: (delivery: ChatDelivery) => void
  disabled: boolean
}): React.JSX.Element {
  const settings = useWorkbenchStore((s) => s.settings)
  const platform = useWorkbenchStore((s) => s.platform)
  const updateSettings = useWorkbenchStore((s) => s.updateSettings)
  const { primary, alternate } = followUpOptions(provider, settings.queueFollowUps)
  const keys = followUpKeys(settings.sendKey, platform)
  const PrimaryIcon = primary === 'next' ? ListEnd : Zap
  const AlternateIcon = alternate === 'next' ? ListEnd : Zap
  return (
    <div className="flex shrink-0 items-center rounded-full bg-[var(--primary-bg)] text-[var(--primary-fg)]">
      <Tooltip content={DELIVERY_LABELS[primary] + '（' + keys.primary + '）'}>
        <button
          type="button"
          disabled={disabled}
          aria-label={DELIVERY_LABELS[primary]}
          onClick={() => onSend(primary)}
          className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-full pr-1 pl-2.5 text-xs font-medium hover:opacity-80 disabled:opacity-50"
        >
          <PrimaryIcon className="size-4" />
          <span className="hidden @min-[460px]:inline">{DELIVERY_LABELS[primary]}</span>
        </button>
      </Tooltip>
      <DropdownMenu>
        <DropdownMenuTrigger
          disabled={disabled}
          aria-label="选择发送方式"
          className="inline-flex h-8 w-6 cursor-pointer items-center justify-center rounded-full pr-1.5 hover:opacity-80 disabled:opacity-50"
        >
          <ChevronDown className="size-3.5" />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" sideOffset={8} className="w-[222px]">
          <DropdownMenuItem
            destructive={alternate === 'interrupt'}
            onClick={() => onSend(alternate)}
          >
            <AlternateIcon className="size-3.5" />
            <span className="flex-1">{DELIVERY_LABELS[alternate]}</span>
            {alternate !== 'interrupt' && (
              <span className="text-[11px] text-[var(--text-tertiary)]">{keys.alternate}</span>
            )}
          </DropdownMenuItem>
          {alternate !== 'interrupt' && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={() => {
                  void updateSettings({ queueFollowUps: alternate === 'next' }).catch(onActionError)
                }}
              >
                默认改为{DELIVERY_LABELS[alternate]}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

function queueStatus(message: QueuedMessage, permissionMode: PermissionMode): string {
  const currentMode =
    permissionMode === 'full_access' ? '全部权限' : permissionMode === 'auto' ? '自动' : '只读'
  const changed = message.permissionMode && message.permissionMode !== permissionMode
  if (message.state === 'sending') return '发送中…'
  if (message.state === 'unknown') {
    return changed ? `请核实是否送达，重试将使用「${currentMode}」` : '发送结果未知，请核实后重试'
  }
  if (changed) return `权限已变更，继续将使用当前权限「${currentMode}」`
  if (message.state === 'paused') return message.reason || '已暂停'
  return message.reason || (message.delivery === 'now' ? '等待补充到本轮' : '')
}

export function FollowUpQueue({
  messages,
  provider,
  running,
  permissionMode,
  compact = false
}: {
  messages: QueuedMessage[]
  provider: ProviderId
  running: boolean
  permissionMode: PermissionMode
  compact?: boolean
}): React.JSX.Element {
  const change = useWorkbenchStore((s) => s.changeQueuedMessage)
  const [edit, setEdit] = useState<{ id: string; text: string; resume: boolean } | null>(null)
  const [pending, setPending] = useState(false)
  const paused = messages.filter((m) => m.state === 'paused' && m.reason !== '编辑中')
  const interruptOnly = followUpOptions(provider).alternate === 'interrupt'
  const editing = edit && messages.find((m) => m.id === edit.id)
  const isSingleCompact =
    messages.length === 1 &&
    !editing &&
    messages[0]!.state !== 'paused' &&
    messages[0]!.state !== 'unknown'
  const action = async (
    m: QueuedMessage,
    name: ChangeQueuedMessageInput['action'],
    text?: string
  ) => {
    if (pending) return
    setPending(true)
    const address = { id: m.id, threadId: m.threadId }
    try {
      if (name === 'pause') {
        if (m.state !== 'paused') await change({ ...address, action: 'pause' })
        setEdit({ id: m.id, text: m.text, resume: m.state === 'waiting' })
      } else if (name === 'edit') {
        if (text !== undefined && text !== m.text)
          await change({ ...address, action: 'edit', text })
        const queue = useWorkbenchStore.getState().queueByThread[m.threadId]
        const current = queue?.find((row) => row.id === m.id)
        if (edit?.resume && current?.state === 'paused' && current.reason === '编辑中') {
          await change({ ...address, action: 'resume' })
        }
        setEdit(null)
      } else {
        await change({ ...address, action: name })
      }
    } catch (err) {
      onActionError(err)
    } finally {
      setPending(false)
    }
  }

  return (
    <section
      aria-label="待发消息"
      className={cn(
        'rounded-t-2xl border border-b-0 border-[var(--border-composer)] bg-[var(--surface-sidebar)] px-3.5 transition-colors dark:bg-[var(--surface-elevated)]',
        compact ? 'mx-4' : 'mx-6',
        isSingleCompact ? 'py-1.5' : 'pt-2 pb-1.5'
      )}
    >
      {!isSingleCompact && (
        <div className="mb-1 flex h-5 items-center gap-1.5 text-[11px] font-medium text-[var(--text-tertiary)]">
          <Clock3 className="size-3" />
          <span>待发消息 · {messages.length}</span>
          {paused.length > 1 && (
            <Button
              size="sm"
              disabled={pending || Boolean(editing)}
              className="ml-auto h-5 rounded-md bg-[var(--surface-active)] px-2 text-[11px] text-[var(--text-primary)] hover:opacity-85"
              onClick={() => void action(paused[0]!, 'resumeAll')}
            >
              继续队列
            </Button>
          )}
        </div>
      )}
      <ol className="thin-scroll -m-1 max-h-[min(168px,25vh)] overflow-y-auto p-1">
        {messages.map((m, index) => {
          const sending = m.state === 'sending'
          const unknown = m.state === 'unknown'
          const disabled = sending || pending || Boolean(editing)
          const count = m.attachments?.length ?? 0
          const preview = m.displayText || m.text || m.attachments?.[0]?.name || '附件'
          const status = queueStatus(m, permissionMode)
          const otherProvider = m.provider && m.provider !== provider ? m.provider : null
          const delivery = running && (otherProvider || interruptOnly) ? 'interrupt' : 'now'
          const isEditing = edit?.id === m.id
          return (
            <li key={m.id} className="min-w-0 text-xs">
              {isEditing ? (
                <div className="flex flex-col gap-1.5 py-1">
                  <textarea
                    autoFocus
                    aria-label="编辑待发消息"
                    value={edit.text}
                    onChange={(e) => setEdit({ ...edit, text: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return
                      if (e.key === 'Escape') {
                        e.preventDefault()
                        e.stopPropagation()
                        void action(m, 'edit')
                      }
                    }}
                    className="thin-scroll h-16 resize-none rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-composer)] p-2 text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  />
                  <div className="flex items-center justify-end gap-1.5">
                    {count > 0 && (
                      <span className="mr-auto text-[var(--text-tertiary)]">
                        保留 {count} 个附件
                      </span>
                    )}
                    <Button
                      size="sm"
                      className="h-7 px-2.5 text-xs"
                      disabled={pending}
                      onClick={() => void action(m, 'edit')}
                    >
                      取消
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      className="h-7 px-2.5 text-xs"
                      disabled={
                        pending || (!edit.text.trim() && !count) || isCommandDraft(edit.text)
                      }
                      onClick={() => void action(m, 'edit', edit.text.trim())}
                    >
                      保存
                    </Button>
                  </div>
                </div>
              ) : (
                <div
                  className={cn(
                    '-mx-1.5 flex items-center gap-2 rounded-lg px-1.5 transition-colors hover:bg-[var(--surface-hover)]',
                    isSingleCompact ? 'min-h-7' : 'min-h-8'
                  )}
                >
                  {isSingleCompact ? (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--surface-hover)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                      <Clock3 className="size-3" />
                      待发
                    </span>
                  ) : messages.length > 1 ? (
                    <span className="w-4 shrink-0 text-center font-mono text-[11px] tabular-nums text-[var(--text-tertiary)]">
                      {index + 1}
                    </span>
                  ) : null}
                  <div className="min-w-0 flex-1">
                    <p
                      className="truncate text-[var(--text-primary)]"
                      title={[preview, ...(m.attachments ?? []).map((a) => a.name)].join('\n')}
                    >
                      {otherProvider && (
                        <span className="mr-1.5 text-[var(--text-secondary)]">
                          {PROVIDER_DISPLAY_NAMES[otherProvider]} ·
                        </span>
                      )}
                      <FormattedUserMessageText text={preview} compact />
                      {count > 0 && (
                        <span className="ml-1.5 text-[var(--text-secondary)]">· 附件 {count}</span>
                      )}
                    </p>
                    {status && (
                      <p
                        className={cn(
                          'text-[11px]',
                          unknown
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-[var(--text-secondary)]'
                        )}
                        title={status}
                      >
                        {status}
                      </p>
                    )}
                  </div>
                  {!sending && (
                    <>
                      {m.state === 'paused' || unknown ? (
                        <Button
                          size="sm"
                          variant={unknown ? 'destructive' : 'ghost'}
                          className={cn(
                            'h-6 rounded-md px-2 text-[11px]',
                            !unknown &&
                              'bg-[var(--surface-active)] text-[var(--text-primary)] hover:opacity-85'
                          )}
                          disabled={disabled}
                          onClick={() => void action(m, 'resume')}
                        >
                          {unknown ? '确认重试' : '继续'}
                        </Button>
                      ) : m.delivery === 'next' ? (
                        <Button
                          size="sm"
                          variant={delivery === 'interrupt' ? 'destructive' : 'ghost'}
                          disabled={disabled}
                          className={cn(
                            'h-6 gap-1 rounded-md px-2 text-[11px]',
                            delivery !== 'interrupt' &&
                              'bg-[var(--surface-active)] text-[var(--text-primary)] hover:opacity-85'
                          )}
                          onClick={() => void action(m, delivery)}
                        >
                          <Zap className="size-3" />
                          {DELIVERY_LABELS[delivery]}
                        </Button>
                      ) : null}
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          disabled={disabled}
                          title="更多操作"
                          aria-label={`管理第 ${index + 1} 条待发消息`}
                          className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-50"
                        >
                          <Ellipsis className="size-4" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent side="top" sideOffset={6}>
                          {m.state === 'paused' && (
                            <DropdownMenuItem
                              destructive={delivery === 'interrupt'}
                              onClick={() => void action(m, delivery)}
                            >
                              <Zap className="size-3.5" /> {DELIVERY_LABELS[delivery]}
                            </DropdownMenuItem>
                          )}
                          {!unknown && (
                            <DropdownMenuItem onClick={() => void action(m, 'pause')}>
                              <Pencil className="size-3.5" /> 编辑
                            </DropdownMenuItem>
                          )}
                          {index > 0 && messages[index - 1]?.state !== 'sending' && (
                            <DropdownMenuItem onClick={() => void action(m, 'up')}>
                              <ArrowUp className="size-3.5" /> 上移
                            </DropdownMenuItem>
                          )}
                          {index < messages.length - 1 &&
                            messages[index + 1]?.state !== 'sending' && (
                              <DropdownMenuItem onClick={() => void action(m, 'down')}>
                                <ArrowDown className="size-3.5" /> 下移
                              </DropdownMenuItem>
                            )}
                          <DropdownMenuItem destructive onClick={() => void action(m, 'remove')}>
                            <Trash2 className="size-3.5" /> 移除
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </>
                  )}
                </div>
              )}
            </li>
          )
        })}
      </ol>
    </section>
  )
}
