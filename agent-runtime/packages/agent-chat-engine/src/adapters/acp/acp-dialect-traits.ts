import type { ProviderId } from '../../types.js'

/**
 * Per-provider ACP dialect feature flags.
 * Ported from upstream orca:
 * - `src/main/acp/acp-dialects/acp-dialect.ts`
 * - `src/main/acp/acp-dialects/antigravity-dialect.ts`
 * - `src/main/acp/acp-dialects/antigravity-task-kill.ts` (`ANTIGRAVITY_AGENT_TASK_KILL`)
 * - `src/main/acp/timeline/acp-session-update.ts` (`advancesPastRunningExecute`)
 */
export interface AcpDialectTraits {
  /** `usage_update` after visible prose marks the end of a model step even if background work holds the turn open. */
  usageEndsModelStep: boolean
  /** Running `execute` calls followed by prose/plan/tool_call are promoted to live background tasks. */
  inTurnBackgroundExecute: boolean
  /** Out-of-turn updates arriving after `end_turn` are recorded as reactive background reports. */
  reactiveWakeups: boolean
  /** Provider emits extended `plan_update` / `plan_removed` frames in addition to standard `plan`. */
  structuredPlanTasks: boolean
}

const DEFAULT_ACP_TRAITS: Readonly<AcpDialectTraits> = {
  usageEndsModelStep: false,
  inTurnBackgroundExecute: false,
  reactiveWakeups: false,
  structuredPlanTasks: false
}

const ANTIGRAVITY_ACP_TRAITS: Readonly<AcpDialectTraits> = {
  usageEndsModelStep: true,
  inTurnBackgroundExecute: true,
  reactiveWakeups: true,
  structuredPlanTasks: true
}

/**
 * Returns ACP dialect traits by provider. Only Antigravity enables the four traits (Contract §12.4 rule 1);
 * Cursor, Kimi, OpenCode and any other ACP CLIs stay completely unchanged.
 */
export function getAcpDialectTraits(providerId: ProviderId): AcpDialectTraits {
  if (providerId === 'antigravity') {
    return { ...ANTIGRAVITY_ACP_TRAITS }
  }
  return { ...DEFAULT_ACP_TRAITS }
}

/**
 * Upstream orca `src/main/acp/timeline/acp-session-update.ts` (`advancesPastRunningExecute`):
 * True when an update proves the planner advanced past a still-running `execute` call in the same turn.
 */
export function advancesPastRunningExecute(
  update: Record<string, unknown>,
  traits: Pick<AcpDialectTraits, 'structuredPlanTasks'>
): boolean {
  const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : ''
  if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
    const content =
      update.content && typeof update.content === 'object' && !Array.isArray(update.content)
        ? (update.content as Record<string, unknown>)
        : null
    if (!content) return false
    return content.type !== 'text' || (typeof content.text === 'string' && content.text.length > 0)
  }
  return (
    kind === 'plan' ||
    (traits.structuredPlanTasks && kind === 'plan_update') ||
    kind === 'tool_call'
  )
}

/**
 * Upstream orca `src/main/acp/acp-dialects/antigravity-task-kill.ts` (`ANTIGRAVITY_AGENT_TASK_KILL`):
 * agy ends a run_command killed by `manage_task(Action: "kill")` with status=failed, exit_code=-1,
 * and message "Command was terminated by signal or canceled.".
 */
const ANTIGRAVITY_TERMINATED_PREFIX = 'Command was terminated by signal or canceled.'

export function isAntigravityTaskKillCall(
  toolName: string,
  rawInput: unknown,
  status: string
): boolean {
  if (status !== 'completed') return false
  const normalizedName = toolName.trim().toLowerCase()
  if (normalizedName !== 'manage_task') return false
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) return false
  const rec = rawInput as Record<string, unknown>
  return rec.Action === 'kill' || rec.action === 'kill'
}

export function isAntigravityTaskKillTermination(
  status: string,
  exitCode: number | undefined,
  output: string | undefined
): boolean {
  return (
    (status === 'failed' || status === 'error') &&
    exitCode === -1 &&
    typeof output === 'string' &&
    output.startsWith(ANTIGRAVITY_TERMINATED_PREFIX)
  )
}

const CURSOR_BILLING_NOTICE = /^\n\n(?:Upgrade your plan|Add a payment method) to continue$/
const CURSOR_TRANSPORT_NOTICE = /^\n\nError: RetriableError: [^\n]+$/

/**
 * Upstream orca `src/main/acp/acp-dialects/cursor-dialect.ts`:
 * cursor-agent sends billing refusals and retriable transport failures as ordinary reply chunks
 * followed by `end_turn`. Transport notices are provisional: later output or a tool call releases
 * them as normal prose; ending the turn on them fails the turn with the notice text.
 */
export function matchCursorReplyNotice(
  text: string
): { detail: string; provisional: boolean } | null {
  if (CURSOR_BILLING_NOTICE.test(text)) {
    return { detail: text.trim(), provisional: false }
  }
  if (CURSOR_TRANSPORT_NOTICE.test(text)) {
    return { detail: text.trim(), provisional: true }
  }
  return null
}
