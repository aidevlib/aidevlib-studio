import type { EffortLevel, ToolCallMeta, TurnItemRecord } from '@aidevlib/agent-chat-engine'

export type RoleActivityPose =
  | 'thinking'
  | 'reading'
  | 'editing'
  | 'running_cmd'
  | 'writing'
  | 'waiting'
  | 'resting'
  | 'blocked'

export interface RoleActionTraceItem {
  pose: RoleActivityPose
  detail?: string
  filePath?: string
  command?: string
  at: number
}

export interface ThreadLiveActivity {
  pose: RoleActivityPose
  detail?: string
  filePath?: string
  command?: string
  startedAt: number
  recentActions: RoleActionTraceItem[]
  updatedAt: number
}

export interface DerivedTurnActivity {
  pose: RoleActivityPose
  detail?: string
  filePath?: string
  command?: string
}

export interface RoleActivityPresentation {
  pose: RoleActivityPose
  label: string
  dotClass: string
  textClass: string
  detail?: string
  filePath?: string
  command?: string
}

export const ROLE_ACTIVITY_META: Readonly<
  Record<RoleActivityPose, { label: string; dotClass: string; textClass: string }>
> = {
  thinking: {
    label: '思考中',
    dotClass: 'bg-violet-500 animate-pulse',
    textClass: 'text-violet-600 dark:text-violet-400'
  },
  reading: {
    label: '查阅中',
    dotClass: 'bg-sky-500 animate-pulse',
    textClass: 'text-sky-600 dark:text-sky-400'
  },
  editing: {
    label: '修改中',
    dotClass: 'bg-blue-500 animate-pulse',
    textClass: 'text-blue-600 dark:text-blue-400'
  },
  running_cmd: {
    label: '执行中',
    dotClass: 'bg-cyan-500 animate-pulse',
    textClass: 'text-cyan-600 dark:text-cyan-400'
  },
  writing: {
    label: '输出中',
    dotClass: 'bg-blue-500 animate-pulse',
    textClass: 'text-blue-600 dark:text-blue-400'
  },
  waiting: {
    label: '等待确认',
    dotClass: 'bg-amber-500 animate-pulse',
    textClass: 'text-amber-600 dark:text-amber-400'
  },
  resting: {
    label: '休息中',
    dotClass: 'bg-emerald-500',
    textClass: 'text-[var(--text-tertiary)]'
  },
  blocked: {
    label: '失败',
    dotClass: 'bg-rose-500',
    textClass: 'text-rose-600 dark:text-rose-400'
  }
}

const MAX_DETAIL_LEN = 28
const MAX_RECENT_ACTIONS = 4

function shortTarget(raw?: string | null): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim().replace(/\s+/g, ' ')
  if (!trimmed) return undefined
  const normalized = trimmed.replace(/\\/g, '/')
  const base =
    !normalized.includes(' ') && normalized.includes('/')
      ? normalized.split('/').filter(Boolean).pop() || normalized
      : normalized
  const chars = Array.from(base)
  return chars.length > MAX_DETAIL_LEN
    ? `${chars.slice(0, MAX_DETAIL_LEN).join('').trimEnd()}…`
    : base
}

export function deriveActivityFromTurnItem(
  item: Pick<TurnItemRecord, 'kind' | 'status' | 'meta'>
): DerivedTurnActivity | null {
  if (item.kind === 'approval' || item.kind === 'question') {
    if (item.status === 'running' || item.status === 'streaming') {
      return { pose: 'waiting' }
    }
    return null
  }

  if (item.status !== 'running' && item.status !== 'streaming') {
    return null
  }

  if (item.kind === 'thinking') {
    return { pose: 'thinking' }
  }

  if (item.kind === 'text') {
    return { pose: 'writing' }
  }

  if (item.kind === 'tool_call') {
    const tool = item.meta as Partial<ToolCallMeta> | undefined
    if (tool?.kind === 'edit') {
      return {
        pose: 'editing',
        detail: shortTarget(tool.filePath ?? tool.title),
        filePath: tool.filePath?.trim() || undefined
      }
    }
    if (tool?.kind === 'execute' || tool?.command) {
      return {
        pose: 'running_cmd',
        detail: shortTarget(tool?.command ?? tool?.title ?? tool?.toolName),
        command: tool?.command?.trim() || undefined
      }
    }
    if (tool?.kind === 'read' || tool?.kind === 'search') {
      return {
        pose: 'reading',
        detail: shortTarget(tool.filePath ?? tool.title ?? tool.toolName),
        filePath: tool.filePath?.trim() || undefined
      }
    }
    return {
      pose: 'running_cmd',
      detail: shortTarget(tool?.title ?? tool?.toolName)
    }
  }

  return null
}

export function mergeThreadLiveActivity(
  prev: ThreadLiveActivity | undefined,
  next: DerivedTurnActivity,
  now = Date.now()
): ThreadLiveActivity | null {
  if (
    prev &&
    prev.pose === next.pose &&
    prev.detail === next.detail &&
    prev.filePath === next.filePath &&
    prev.command === next.command
  ) {
    return null
  }

  const startedAt = prev?.pose === next.pose ? prev.startedAt : now
  let recentActions = prev?.recentActions ?? []

  if (next.pose !== 'resting') {
    const item: RoleActionTraceItem = {
      pose: next.pose,
      detail: next.detail,
      filePath: next.filePath,
      command: next.command,
      at: now
    }
    const head = recentActions[0]
    if (head && head.pose === item.pose && head.detail === item.detail) {
      recentActions = [item, ...recentActions.slice(1)]
    } else {
      recentActions = [item, ...recentActions].slice(0, MAX_RECENT_ACTIONS)
    }
  }

  return {
    pose: next.pose,
    detail: next.detail,
    filePath: next.filePath,
    command: next.command,
    startedAt,
    recentActions,
    updatedAt: now
  }
}

export function settleThreadLiveActivity(
  prev: ThreadLiveActivity | undefined,
  pose: 'resting' | 'blocked',
  now = Date.now()
): ThreadLiveActivity | undefined {
  if (!prev) return undefined
  return {
    pose,
    startedAt: now,
    updatedAt: now,
    recentActions: prev.recentActions
  }
}

export function resolveRoleActivity(input: {
  status: 'running' | 'completed' | 'failed' | 'idle'
  hasAwaitingStep?: boolean
  isPlanning?: boolean
  liveActivity?: ThreadLiveActivity | null
}): RoleActivityPresentation {
  if (input.hasAwaitingStep || input.liveActivity?.pose === 'waiting') {
    return {
      pose: 'waiting',
      ...ROLE_ACTIVITY_META.waiting,
      detail: input.liveActivity?.detail
    }
  }

  if (input.status === 'running') {
    if (input.liveActivity && input.liveActivity.pose !== 'resting') {
      return {
        pose: input.liveActivity.pose,
        ...ROLE_ACTIVITY_META[input.liveActivity.pose],
        detail: input.liveActivity.detail,
        filePath: input.liveActivity.filePath,
        command: input.liveActivity.command
      }
    }
    if (input.isPlanning) {
      return {
        pose: 'thinking',
        ...ROLE_ACTIVITY_META.thinking,
        label: '规划中'
      }
    }
    return {
      pose: 'thinking',
      ...ROLE_ACTIVITY_META.thinking
    }
  }

  if (input.status === 'failed') {
    return {
      pose: 'blocked',
      ...ROLE_ACTIVITY_META.blocked
    }
  }

  if (input.status === 'completed') {
    return {
      pose: 'resting',
      ...ROLE_ACTIVITY_META.resting
    }
  }

  return {
    pose: 'resting',
    label: '待命',
    dotClass: 'bg-[var(--text-tertiary)]/55',
    textClass: 'text-[var(--text-tertiary)]'
  }
}

export function formatElapsedShort(startedAt: number, now: number): string {
  const sec = Math.max(0, Math.floor((now - startedAt) / 1000))
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  return rem > 0 ? `${min}m ${rem}s` : `${min}m`
}

export function formatCompactModelName(modelId: string | null | undefined): string {
  const trimmed = modelId?.trim()
  if (!trimmed) return '默认模型'
  return trimmed
    .replace(/^models\//, '')
    .replace(/^claude-(?=(?:opus|sonnet|haiku)\b)/i, '')
    .replace(/-202\d{5}$/, '')
}

const EFFORT_SHORT_LABELS: Readonly<Record<EffortLevel, string>> = {
  low: 'Low',
  medium: 'Med',
  high: 'High',
  xhigh: 'XHigh'
}

export function formatEffortShortLabel(effort: EffortLevel | null | undefined): string | null {
  if (!effort) return null
  return EFFORT_SHORT_LABELS[effort] ?? null
}
