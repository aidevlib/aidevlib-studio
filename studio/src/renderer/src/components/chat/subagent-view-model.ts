import type {
  BackgroundTaskInfo,
  SubagentMeta,
  ToolCallMeta,
  TurnItemRecord
} from '@aidevlib/agent-chat-engine'
import { formatCompactTokens } from '@/components/composer/context-usage'
import { stripToolAnsiSequences } from '@shared/ansi-strip'

export type TurnSegment =
  | { type: 'single'; id: string; kind: TurnItemRecord['kind'] }
  | { type: 'process_group'; ids: string[] }
  | { type: 'subagent'; id: string; toolUseId: string }

export interface TurnLayout {
  segments: TurnSegment[]
  /** Calls made inside a subagent, keyed by the spawning tool call id, in arrival order. */
  childrenByParent: Map<string, string[]>
}

function toolMetaOf(item: TurnItemRecord): Partial<ToolCallMeta> {
  return (item.meta ?? {}) as Partial<ToolCallMeta>
}

export function subagentOf(item: TurnItemRecord | undefined): SubagentMeta | null {
  if (!item || item.kind !== 'tool_call') return null
  const subagent = toolMetaOf(item).subagent
  return subagent && typeof subagent === 'object' ? subagent : null
}

/**
 * Lay out a turn's items: a subagent's own calls leave the main flow (they render inside its
 * row), each spawning call becomes its own segment (never folded into a process group), and
 * consecutive thinking segments and non-subagent tool calls merge into one process group
 * until broken by prose, approvals, questions, errors, or subagent spawns.
 */
export function layoutTurnItems(
  itemIds: readonly string[],
  getItem: (id: string) => TurnItemRecord | undefined
): TurnLayout {
  const segments: TurnSegment[] = []
  const childrenByParent = new Map<string, string[]>()

  const pushProcessItem = (id: string): void => {
    const prev = segments[segments.length - 1]
    if (prev && prev.type === 'process_group') {
      prev.ids.push(id)
    } else {
      segments.push({ type: 'process_group', ids: [id] })
    }
  }

  for (const id of itemIds) {
    const item = getItem(id)
    if (!item) continue
    if (item.kind === 'tool_call') {
      const meta = toolMetaOf(item)
      if (meta.parentToolUseId) {
        const siblings = childrenByParent.get(meta.parentToolUseId) ?? []
        siblings.push(id)
        childrenByParent.set(meta.parentToolUseId, siblings)
        continue
      }
      if (meta.subagent && meta.toolCallId) {
        segments.push({ type: 'subagent', id, toolUseId: meta.toolCallId })
        continue
      }
      pushProcessItem(id)
    } else if (item.kind === 'thinking') {
      pushProcessItem(id)
    } else if (item.kind === 'text' && !/\S/.test(item.text)) {
      continue
    } else {
      segments.push({ type: 'single', id, kind: item.kind })
    }
  }
  return { segments, childrenByParent }
}

export interface SubagentStep {
  id: string
  depth: number
}

const MAX_SUBAGENT_DEPTH = 8

/**
 * A subagent's steps in order, with a nested subagent's own steps right after its spawning
 * call (one level deeper). Depth is capped so a malformed parent chain cannot loop.
 */
export function flattenSubagentSteps(
  toolUseId: string,
  childrenByParent: ReadonlyMap<string, readonly string[]>,
  getItem: (id: string) => TurnItemRecord | undefined
): SubagentStep[] {
  const steps: SubagentStep[] = []
  const visit = (parent: string, depth: number, seen: Set<string>): void => {
    if (depth >= MAX_SUBAGENT_DEPTH || seen.has(parent)) return
    seen.add(parent)
    for (const id of childrenByParent.get(parent) ?? []) {
      steps.push({ id, depth })
      const childToolUseId = toolMetaOf(getItem(id) ?? ({} as TurnItemRecord)).toolCallId
      if (childToolUseId && childToolUseId !== parent) {
        visit(childToolUseId, depth + 1, seen)
      }
    }
  }
  visit(toolUseId, 0, new Set())
  return steps
}

export type SubagentTone = 'running' | 'success' | 'danger' | 'muted' | 'warning'

export function subagentStatusLabel(subagent: SubagentMeta): { label: string; tone: SubagentTone } {
  switch (subagent.status) {
    case 'running':
      return { label: subagent.isBackgrounded ? '后台运行中' : '运行中', tone: 'running' }
    case 'completed':
      return { label: '已完成', tone: 'success' }
    case 'failed':
      return { label: '失败', tone: 'danger' }
    case 'stopped':
      return { label: '已停止', tone: 'muted' }
    case 'interrupted':
      return { label: '已中断', tone: 'warning' }
  }
}

function firstLine(text: string | undefined): string | undefined {
  const line = text
    ?.split(/\r?\n/)
    .map((l) => l.replace(/^#+\s*/, '').trim())
    .find(Boolean)
  if (!line) return undefined
  return line.length > 160 ? `${line.slice(0, 160)}…` : line
}

/** What it is doing while running, or how it ended once settled. */
export function subagentDetailLine(subagent: SubagentMeta, output?: string): string {
  switch (subagent.status) {
    case 'running':
      return (
        subagent.summary ??
        subagent.activity ??
        (subagent.lastToolName ? `正在使用 ${subagent.lastToolName}` : '正在启动…')
      )
    case 'completed':
      return subagent.summary ?? firstLine(output ? stripToolAnsiSequences(output) : output) ?? '已完成，没有返回内容'
    case 'failed':
      return subagent.endReason ?? subagent.summary ?? '子代理执行失败'
    case 'stopped':
      return subagent.endReason ?? '已按请求停止'
    case 'interrupted':
      return subagent.endReason ?? '运行被中断，结果无法确认'
  }
}

export function formatSubagentDuration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds} 秒`
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return rest ? `${minutes} 分 ${rest} 秒` : `${minutes} 分`
}

export function subagentFacts(subagent: SubagentMeta): string[] {
  const facts: string[] = []
  if (subagent.model) facts.push(subagent.model)
  if (typeof subagent.toolUses === 'number') facts.push(`${subagent.toolUses} 次工具调用`)
  if (typeof subagent.totalTokens === 'number' && subagent.totalTokens > 0) {
    facts.push(`${formatCompactTokens(subagent.totalTokens)} tokens`)
  }
  if (typeof subagent.durationMs === 'number' && subagent.durationMs > 0) {
    facts.push(formatSubagentDuration(subagent.durationMs))
  }
  return facts
}

/** Only a running background subagent with a known task id can be stopped on its own. */
export function canStopSubagent(subagent: SubagentMeta, isThreadRunning: boolean): boolean {
  return (
    isThreadRunning &&
    subagent.status === 'running' &&
    subagent.isBackgrounded === true &&
    Boolean(subagent.taskId)
  )
}

export function backgroundTaskKindLabel(task: BackgroundTaskInfo): string {
  if (task.taskType === 'local_agent' || task.subagentType) return '子代理'
  if (task.taskType === 'local_bash') return '命令'
  if (task.taskType === 'local_workflow') return '工作流'
  return '任务'
}

/**
 * Task ids whose Stop is still in flight: a stop stays pending until that task leaves the
 * roster (the CLI acknowledges unknown ids too, so the ack alone proves nothing).
 */
export function prunePendingStops(
  pending: ReadonlySet<string>,
  tasks: readonly BackgroundTaskInfo[]
): Set<string> {
  const live = new Set(tasks.map((t) => t.taskId))
  return new Set([...pending].filter((id) => live.has(id)))
}
