import type { AppSettings, ChatDelivery, ProviderId } from '@aidevlib/agent-chat-engine'

export const DELIVERY_LABELS: Record<ChatDelivery, string> = {
  next: '下轮发送',
  now: '立即发送',
  interrupt: '中断并发送'
}

export function followUpOptions(provider: ProviderId, queueFollowUps = true) {
  const supportsSteer = provider === 'codex' || provider === 'claude' || provider === 'antigravity'
  const primary: ChatDelivery = !supportsSteer || queueFollowUps ? 'next' : 'now'
  const alternate: ChatDelivery = supportsSteer ? (primary === 'next' ? 'now' : 'next') : 'interrupt'
  return { primary, alternate }
}

export function followUpKeys(sendKey: AppSettings['sendKey'], platform: NodeJS.Platform) {
  const mod = platform === 'darwin' ? '⌘' : 'Ctrl+'
  return sendKey === 'mod-enter'
    ? { primary: mod + 'Enter', alternate: mod + 'Shift+Enter' }
    : { primary: 'Enter', alternate: mod + 'Enter' }
}

export function composerEnterAction(
  event: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'shiftKey'>,
  sendKey: AppSettings['sendKey'],
  isRunning: boolean
): 'primary' | 'alternate' | null {
  const modified = event.metaKey || event.ctrlKey
  if (sendKey === 'mod-enter') {
    if (!modified) return null
    return isRunning && event.shiftKey ? 'alternate' : 'primary'
  }
  if (event.shiftKey) return null
  return isRunning && modified ? 'alternate' : 'primary'
}

export function isCommandDraft(text: string): boolean {
  return /^\/[\w:-]+(?:\s|$)/.test(text.trimStart())
}
