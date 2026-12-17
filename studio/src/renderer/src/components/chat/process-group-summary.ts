import type { ToolCallMeta, TurnItemRecord } from '@aidevlib/agent-chat-engine'

type ToolKindBucket = 'read' | 'search' | 'edit' | 'execute' | 'other'

export interface ProcessGroupSummary {
  /** Primary label (without error tail), e.g. "已思考 12.4 秒 · 读取 3 个文件" or "正在执行: grep … · 已完成 5 项" */
  label: string
  /** Non-empty when settled and errorCount > 0, e.g. "1 项异常" (rendered as a subtle tinted suffix) */
  errorLabel: string | null
  isLive: boolean
  errorCount: number
  hasExpandableContent: boolean
}

export function formatThinkingDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 1000) return '1 秒'
  if (ms < 60_000) {
    return `${Number((ms / 1000).toFixed(1))} 秒`
  }
  const totalSec = Math.round(ms / 1000)
  const mins = Math.floor(totalSec / 60)
  const rem = totalSec % 60
  return rem > 0 ? `${mins} 分 ${rem} 秒` : `${mins} 分`
}

function normalizeToolKind(kind?: ToolCallMeta['kind']): ToolKindBucket {
  switch (kind) {
    case 'read':
    case 'search':
    case 'edit':
    case 'execute':
      return kind
    default:
      return 'other'
  }
}

function formatToolBucketClause(bucket: ToolKindBucket, count: number): string {
  switch (bucket) {
    case 'read':
      return `读取 ${count} 个文件`
    case 'search':
      return `搜索 ${count} 次`
    case 'edit':
      return `修改 ${count} 个文件`
    case 'execute':
      return `执行 ${count} 条命令`
    case 'other':
      return `调用 ${count} 项工具`
  }
}

export function summarizeToolActivity(toolItems: readonly TurnItemRecord[]): {
  label: string
  errorCount: number
} {
  const errorCount = toolItems.filter((i) => i.status === 'error').length
  if (toolItems.length === 0) {
    return { label: '', errorCount: 0 }
  }

  const counts = new Map<ToolKindBucket, number>()
  for (const item of toolItems) {
    const kind = normalizeToolKind((item.meta as Partial<ToolCallMeta> | null)?.kind)
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }

  const entries = [...counts.entries()]
  if (entries.length === 1) {
    const [bucket, count] = entries[0]!
    return { label: formatToolBucketClause(bucket, count), errorCount }
  }
  if (entries.length === 2) {
    const label = entries
      .map(([bucket, count]) => formatToolBucketClause(bucket, count))
      .join('、')
    return { label, errorCount }
  }

  const editCount = counts.get('edit') ?? 0
  const label =
    editCount > 0
      ? `完成 ${toolItems.length} 项操作（含 ${editCount} 处修改）`
      : `完成 ${toolItems.length} 项操作`
  return { label, errorCount }
}

function findLastItem(
  items: readonly TurnItemRecord[],
  predicate: (item: TurnItemRecord) => boolean
): TurnItemRecord | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    if (item && predicate(item)) return item
  }
  return undefined
}

export function buildProcessGroupSummary(items: readonly TurnItemRecord[]): ProcessGroupSummary {
  const thinkingItems: TurnItemRecord[] = []
  const toolItems: TurnItemRecord[] = []
  for (const item of items) {
    if (item.kind === 'thinking') {
      thinkingItems.push(item)
    } else if (item.kind === 'tool_call') {
      toolItems.push(item)
    }
  }

  const hasExpandableContent =
    toolItems.length > 0 || thinkingItems.some((i) => i.text.trim().length > 0)

  const runningTool = findLastItem(
    toolItems,
    (i) => i.status === 'running' || i.status === 'streaming'
  )
  const streamingThinking = findLastItem(thinkingItems, (i) => i.status === 'streaming')
  const isLive = Boolean(runningTool || streamingThinking)
  const errorCount = toolItems.filter((i) => i.status === 'error').length

  if (isLive) {
    const doneToolCount = toolItems.filter(
      (i) => i.status !== 'running' && i.status !== 'streaming'
    ).length
    let label: string
    if (runningTool) {
      const meta = runningTool.meta as Partial<ToolCallMeta> | null
      const activeTitle = (meta?.title || runningTool.text || '执行工具').trim()
      label =
        doneToolCount > 0
          ? `正在执行: ${activeTitle} · 已完成 ${doneToolCount} 项`
          : `正在执行: ${activeTitle}`
    } else {
      label = doneToolCount > 0 ? `正在思考… · 已完成 ${doneToolCount} 项` : '正在思考…'
    }
    return {
      label,
      errorLabel: null,
      isLive: true,
      errorCount,
      hasExpandableContent
    }
  }

  let totalThinkingMs = 0
  for (const item of thinkingItems) {
    const durationMs = item.meta?.durationMs
    if (typeof durationMs === 'number' && durationMs > 0) {
      totalThinkingMs += durationMs
    }
  }

  const parts: string[] = []
  if (thinkingItems.length > 0) {
    parts.push(`已思考 ${formatThinkingDuration(totalThinkingMs)}`)
  }
  const { label: toolLabel } = summarizeToolActivity(toolItems)
  if (toolLabel) {
    parts.push(toolLabel)
  }

  return {
    label: parts.join(' · ') || '已思考 1 秒',
    errorLabel: errorCount > 0 ? `${errorCount} 项异常` : null,
    isLive: false,
    errorCount,
    hasExpandableContent
  }
}
