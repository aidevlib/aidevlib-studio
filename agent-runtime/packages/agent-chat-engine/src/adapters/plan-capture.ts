import { fileURLToPath } from 'node:url'
import type { PlanEntry, PlanEntryStatus, PlanItemPayload } from '../types.js'

/**
 * Standard & named ACP plan IDs.
 * Ported from upstream orca:
 * - `src/shared/native-chat/input/task-lists/native-chat-task-list-frames.ts` (`ACP_STANDARD_PLAN_ID`, `acpNamedPlanId`)
 * - `src/main/acp/timeline/acp-plan-update.ts` (`structuredPlanSpec`)
 */
export const ACP_STANDARD_PLAN_ID = 'acp-plan-default'

export function acpNamedPlanId(planId: unknown): string | undefined {
  if (typeof planId !== 'string') return undefined
  const trimmed = planId.trim()
  return trimmed.length > 0 ? `acp-plan:${trimmed}` : undefined
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

/**
 * Normalizes provider task/plan entry statuses.
 * Ported from upstream orca `src/shared/native-chat/input/task-lists/native-chat-task-list.ts` (`parseTaskStatus`):
 * - `in_progress` / `inProgress` -> `in_progress`
 * - `completed` / `done` -> `completed`
 * - `skipped` / `failed` preserved (not counted as completed)
 * - everything else -> `pending`
 */
export function normalizePlanEntryStatus(raw: unknown): PlanEntryStatus {
  if (typeof raw !== 'string') return 'pending'
  const normalized = raw.trim().toLowerCase().replace(/[\s-]+/g, '_')
  if (
    normalized === 'completed' ||
    normalized === 'complete' ||
    normalized === 'done' ||
    normalized === 'finished'
  ) {
    return 'completed'
  }
  if (
    normalized === 'in_progress' ||
    normalized === 'inprogress' ||
    normalized === 'running' ||
    normalized === 'active' ||
    normalized === 'working'
  ) {
    return 'in_progress'
  }
  if (normalized === 'skipped') {
    return 'skipped'
  }
  if (normalized === 'failed' || normalized === 'error') {
    return 'failed'
  }
  return 'pending'
}

function extractEntries(rawList: unknown, textKeys: readonly string[]): PlanEntry[] {
  if (!Array.isArray(rawList)) return []
  const entries: PlanEntry[] = []
  for (const rawItem of rawList) {
    const rec = asRecord(rawItem)
    if (!rec) continue
    let text: string | undefined
    for (const key of textKeys) {
      const candidate = nonEmptyString(rec[key])
      if (candidate) {
        text = candidate
        break
      }
    }
    if (!text) continue
    entries.push({
      text,
      status: normalizePlanEntryStatus(rec.status)
    })
  }
  return entries
}

/**
 * Maps Claude Code `tool_use` calls (`ExitPlanMode` / `TodoWrite`) to unified `PlanItemPayload`.
 * Unknown tools or malformed payloads return `null`.
 */
export function mapClaudeToolUseToPlan(
  toolName: string,
  input: unknown
): PlanItemPayload | null {
  const rec = asRecord(input)
  if (!rec) return null

  if (toolName === 'ExitPlanMode') {
    const markdown = nonEmptyString(rec.plan)
    const filePath =
      nonEmptyString(rec.filePath) ??
      nonEmptyString(rec.planFilePath) ??
      nonEmptyString(rec.plan_file_path)
    if (!markdown && !filePath) return null
    return {
      source: 'claude_exit_plan',
      ...(markdown ? { markdown } : {}),
      ...(filePath ? { filePath } : {})
    }
  }

  if (toolName === 'TodoWrite') {
    const entries = extractEntries(rec.todos, ['content', 'text', 'title'])
    if (entries.length === 0) return null
    return {
      source: 'claude_todo',
      entries
    }
  }

  return null
}

function extractCodexPlanItemMarkdown(item: Record<string, unknown>): string | undefined {
  const direct = nonEmptyString(item.text) ?? nonEmptyString(item.markdown) ?? nonEmptyString(item.plan)
  if (direct) return direct
  if (Array.isArray(item.content)) {
    const joined = item.content
      .map((part) => {
        const rec = asRecord(part)
        return typeof rec?.text === 'string' ? rec.text.trim() : ''
      })
      .filter(Boolean)
      .join('\n\n')
      .trim()
    if (joined) return joined
  }
  return undefined
}

/**
 * Maps Codex app-server notifications (`turn/plan/updated`, `item/started|completed` with `item.type==='plan'`)
 * to unified `PlanItemPayload`. Unknown methods or malformed payloads return `null`.
 */
export function mapCodexNotificationToPlan(
  method: string,
  params: unknown
): PlanItemPayload | null {
  const rec = asRecord(params)
  if (!rec) return null

  if (method === 'turn/plan/updated' || method === 'codex/event/plan_update') {
    const rawPlan = rec.plan ?? rec.steps ?? rec.entries
    const entries = extractEntries(rawPlan, ['step', 'content', 'text', 'title'])
    const explanation = nonEmptyString(rec.explanation)
    if (entries.length === 0 && !explanation) return null
    return {
      source: 'codex_plan',
      ...(entries.length > 0 ? { entries } : {}),
      ...(explanation ? { explanation } : {})
    }
  }

  if (method === 'item/started' || method === 'item/completed') {
    const item = asRecord(rec.item)
    if (!item || item.type !== 'plan') return null
    const markdown = extractCodexPlanItemMarkdown(item)
    if (!markdown) return null
    const planId = nonEmptyString(item.id)
    return {
      source: 'codex_plan_item',
      ...(planId ? { planId } : {}),
      markdown
    }
  }

  return null
}

function fileUriToLocalPath(rawUri: unknown): string | undefined {
  const uri = nonEmptyString(rawUri)
  if (!uri || !/^file:\/\//i.test(uri)) return undefined
  try {
    return fileURLToPath(uri)
  } catch {
    return undefined
  }
}

/**
 * Maps ACP `session/update` notifications (`plan`, `plan_update`, `plan_removed`) to unified `PlanItemPayload`.
 * Ported from upstream orca:
 * - `src/main/acp/generated/acp-protocol.generated.ts` (`PlanUpdateContentSchema`, `PlanRemovedSchema`)
 * - `src/main/acp/timeline/acp-plan-update.ts` (`structuredPlanSpec`)
 * - `src/shared/native-chat/input/task-lists/native-chat-task-list-frames.ts` (`readAntigravityPlanFrame`)
 */
export function mapAcpSessionUpdateToPlan(update: unknown): PlanItemPayload | null {
  const rec = asRecord(update)
  if (!rec || typeof rec.sessionUpdate !== 'string') return null

  if (rec.sessionUpdate === 'plan') {
    if (!Array.isArray(rec.entries)) return null
    const entries = extractEntries(rec.entries, ['content', 'text', 'title'])
    if (entries.length === 0) {
      return {
        source: 'acp_plan',
        planId: ACP_STANDARD_PLAN_ID,
        removed: true
      }
    }
    return {
      source: 'acp_plan',
      planId: ACP_STANDARD_PLAN_ID,
      entries
    }
  }

  if (rec.sessionUpdate === 'plan_update') {
    const plan = asRecord(rec.plan)
    if (!plan) return null
    const planId = acpNamedPlanId(plan.planId)
    if (!planId) return null

    if (plan.type === 'items') {
      if (!Array.isArray(plan.entries)) return null
      const entries = extractEntries(plan.entries, ['content', 'text', 'title'])
      if (entries.length === 0) {
        return { source: 'acp_plan', planId, removed: true }
      }
      return { source: 'acp_plan', planId, entries }
    }

    if (plan.type === 'markdown') {
      const markdown = nonEmptyString(plan.content)
      if (!markdown) return null
      return { source: 'acp_plan', planId, markdown }
    }

    if (plan.type === 'file') {
      const filePath = fileUriToLocalPath(plan.uri)
      if (!filePath) return null
      return { source: 'acp_plan', planId, filePath }
    }

    return null
  }

  if (rec.sessionUpdate === 'plan_removed') {
    const planId = acpNamedPlanId(rec.planId)
    if (!planId) return null
    return {
      source: 'acp_plan',
      planId,
      removed: true
    }
  }

  return null
}
