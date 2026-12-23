import { randomUUID } from 'node:crypto'
import type { ProviderId } from '@aidevlib/agent-chat-engine'
import type {
  TeamPendingApproval,
  TeamPlanStep,
  TeamRunNotice,
  TeamRunNoticeAction,
  TeamRunRecord
} from '../../shared/ipc-contract'
import type { ParsedAcceptanceCase } from './plan-importer'

export const MAX_STORED_RUN_NOTICES = 60
export const MAX_RUN_DIGEST_CHARS = 1500
const MAX_APPROVAL_DETAIL_CHARS = 400
const MAX_MANUAL_INSTRUCTION_CHARS = 600
const MAX_FAILED_ERROR_CHARS = 300
const MAX_STEP_LINE_CHARS = 80
const MAX_AC_EVIDENCE_CHARS = 60
const MAX_RESOLUTION_CHARS = 80

const PROVIDER_LABELS: Record<ProviderId, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
  cursor: 'Cursor',
  opencode: 'OpenCode',
  kimi: 'Kimi'
}

export interface RunAttentionItem {
  key: string
  title: string
  body: string
  stepId: string | null
}

export interface ReconcileRunNoticesContext {
  now: number
  bootAt: number
  acceptCases?: ParsedAcceptanceCase[]
}

export interface ReconcileRunNoticesResult {
  notices: TeamRunNotice[]
  posted: Array<{ notice: TeamRunNotice; item: RunAttentionItem }>
  resolved: TeamRunNotice[]
  changed: boolean
}

function truncateText(value: string, maxChars: number): string {
  const cleaned = value.trim()
  if (cleaned.length <= maxChars) return cleaned
  if (maxChars <= 1) return cleaned.slice(0, maxChars)
  return `${cleaned.slice(0, maxChars - 1).trimEnd()}…`
}

function firstSentence(value: string, maxChars: number): string {
  const normalized = value.replace(/\s+/g, ' ').trim()
  if (!normalized) return ''
  if (normalized.length <= maxChars) return normalized
  const slice = normalized.slice(0, maxChars)
  const boundaryIdx = Math.max(
    slice.lastIndexOf('。'),
    slice.lastIndexOf('！'),
    slice.lastIndexOf('？'),
    slice.lastIndexOf('；'),
    slice.lastIndexOf('. '),
    slice.lastIndexOf('; ')
  )
  if (boundaryIdx >= Math.floor(maxChars * 0.35)) {
    const ch = slice[boundaryIdx]
    return ch === '.' || ch === ';' ? `${slice.slice(0, boundaryIdx + 1).trim()}` : slice.slice(0, boundaryIdx + 1)
  }
  const softIdx = Math.max(slice.lastIndexOf('，'), slice.lastIndexOf(', '), slice.lastIndexOf('、'))
  if (softIdx >= Math.floor(maxChars * 0.45)) {
    return `${slice.slice(0, softIdx).trimEnd()}…`
  }
  return `${slice.slice(0, maxChars - 1).trimEnd()}…`
}

function formatDurationCompact(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms <= 0) return '—'
  const totalSec = Math.round(ms / 1000)
  if (totalSec < 60) return `${totalSec}s`
  const min = Math.floor(totalSec / 60)
  const sec = totalSec % 60
  if (min < 60) return sec > 0 ? `${min}m ${sec}s` : `${min}m`
  const hr = Math.floor(min / 60)
  const remMin = min % 60
  return remMin > 0 ? `${hr}h ${remMin}m` : `${hr}h`
}

function formatTokensCompact(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0'
  if (tokens >= 1000) {
    const k = tokens / 1000
    return `${k >= 100 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, '')}k`
  }
  return String(tokens)
}

function formatRoleLabel(
  roleName: string | null | undefined,
  workerHandle: string | null | undefined,
  provider: ProviderId | null | undefined
): string | null {
  const parts: string[] = []
  if (roleName?.trim()) parts.push(roleName.trim())
  if (workerHandle?.trim()) parts.push(`@${workerHandle.trim()}`)
  if (provider) parts.push(PROVIDER_LABELS[provider] ?? provider)
  return parts.length > 0 ? parts.join(' · ') : null
}

function formatStepTag(step: TeamPlanStep | undefined): string {
  if (!step) return ''
  return `#${step.order} ${step.title}`
}

function parseNoticeAction(run: TeamRunRecord, item: RunAttentionItem): TeamRunNoticeAction | undefined {
  if (item.key.startsWith('awaiting_run:')) {
    return { type: 'awaiting_run' }
  }
  if (item.key.startsWith('budget:')) {
    return { type: 'budget' }
  }
  if (item.key.startsWith('approval:')) {
    const requestId = item.key.slice('approval:'.length)
    return { type: 'approval', requestId }
  }
  if (item.key.startsWith('blocker:')) {
    const blockerId = item.key.slice('blocker:'.length)
    return { type: 'blocker', blockerId }
  }
  if (item.key.startsWith('manual:')) {
    const step = run.steps.find((s) => s.id === item.stepId)
    const manualKind: 'user_input' | 'question' | 'action' =
      step?.manualKind === 'user_input'
        ? 'user_input'
        : step?.manualKind === 'question'
          ? 'question'
          : 'action'
    return {
      type: 'manual',
      stepId: item.stepId ?? step?.id ?? '',
      manualKind
    }
  }
  return undefined
}

function formatApprovalOptions(approval: TeamPendingApproval): string {
  if (approval.options.length === 0) return ''
  const lines = approval.options.map((opt) => {
    const rec = opt.recommended ? '（推荐）' : ''
    const desc = opt.description?.trim() ? `：${truncateText(opt.description, 80)}` : ''
    return `- ${opt.label}${rec}${desc}`
  })
  return `可选操作：\n${lines.join('\n')}`
}

function formatApprovalKindLabel(
  kind: TeamPendingApproval['kind'],
  pauseReason?: TeamRunRecord['wfCheckpoint'] extends { pauseReason?: infer R } | null | undefined
    ? R
    : string | null | undefined
): string {
  switch (kind) {
    case 'wf_pause':
      return pauseReason === 'workspace_busy' ? '等待其他任务' : '任务已暂停'
    case 'do_plan_gate':
      return '确认计划与测试'
    case 'requirements_gate':
      return '需求文件确认'
    case 'freeze_decision':
      return '冻结前待拍板'
    case 'freeze_confirm':
      return '冻结计划确认'
    case 'test_cases_gate':
      return '测试用例确认'
    case 'verify_gate':
      return '开测确认'
    case 'tier_b_patch':
      return 'Tier B 补丁审批'
    default:
      return '工具授权'
  }
}

export function buildBlockingNotice(
  run: TeamRunRecord,
  item: RunAttentionItem,
  now: number
): TeamRunNotice {
  const action = parseNoticeAction(run, item)
  const step = item.stepId ? run.steps.find((s) => s.id === item.stepId) : undefined
  const stepTag = formatStepTag(step)

  let title = item.body
  let roleLabel: string | null = step
    ? formatRoleLabel(step.roleName, step.workerHandle, step.provider)
    : null
  const bodyLines: string[] = []

  if (action?.type === 'approval') {
    const approval = run.pendingApproval?.requestId === action.requestId ? run.pendingApproval : null
    if (approval) {
      roleLabel = formatRoleLabel(
        approval.roleName,
        step?.workerHandle,
        approval.provider
      )
      const kindLabel = formatApprovalKindLabel(approval.kind, run.wfCheckpoint?.pauseReason)
      const actor = step?.workerHandle ? `@${step.workerHandle}` : approval.roleName
      title = `${actor} · ${kindLabel}`
      if (stepTag) bodyLines.push(`步骤：${stepTag}`)
      if (approval.title?.trim()) bodyLines.push(`事项：${approval.title.trim()}`)
      if (approval.command?.trim()) bodyLines.push(`命令：\`${truncateText(approval.command, 200)}\``)

      if (approval.kind === 'verify_gate' && approval.verifyGate) {
        const vg = approval.verifyGate
        const flatGateResults = vg.gateResults.flatMap((entry) => entry.results)
        const gateSummary =
          flatGateResults.length === 0
            ? '无自动门禁结果'
            : flatGateResults
                .map((g) => `\`${g.command}\` ${g.passed ? '通过' : `失败(${g.exitCode})`}`)
                .join('、')
        bodyLines.push(`变更文件：${vg.changedFiles.length} 个`)
        bodyLines.push(`门禁结果：${gateSummary}`)
        if (vg.uncheckedTasks.length > 0) {
          bodyLines.push(`未勾选任务：${vg.uncheckedTasks.map((t) => t.title).join('、')}`)
        }
      } else if (approval.detail?.trim()) {
        bodyLines.push(`详情：${truncateText(approval.detail, MAX_APPROVAL_DETAIL_CHARS)}`)
      }

      if (approval.kind === 'tier_b_patch' && approval.affectedFiles && approval.affectedFiles.length > 0) {
        bodyLines.push(
          `影响文件：${approval.affectedFiles
            .slice(0, 8)
            .map((f) => `\`${f}\``)
            .join('、')}${approval.affectedFiles.length > 8 ? ` 等 ${approval.affectedFiles.length} 个` : ''}`
        )
      }

      const optsText = formatApprovalOptions(approval)
      if (optsText) bodyLines.push(optsText)
    } else {
      bodyLines.push(item.body)
    }
  } else if (action?.type === 'blocker') {
    const blocker = run.activeBlocker?.id === action.blockerId ? run.activeBlocker : null
    if (blocker) {
      const blockerStep = run.steps.find((s) => s.id === blocker.stepId) ?? step
      roleLabel = blockerStep
        ? formatRoleLabel(blockerStep.roleName, blockerStep.workerHandle, blockerStep.provider)
        : formatRoleLabel('主控规划', null, run.coordinatorProvider)
      const actor = blockerStep?.workerHandle ? `@${blockerStep.workerHandle}` : blocker.stepTitle
      title =
        blocker.source === 'verify_triage'
          ? `${actor} · 验收缺陷待拍板`
          : `${actor} · Tier C 待拍板`
      bodyLines.push(`步骤：${formatStepTag(blockerStep) || blocker.stepTitle}`)
      bodyLines.push(`阻断：${blocker.title}`)
      if (blocker.detail?.trim()) {
        bodyLines.push(`说明：${truncateText(blocker.detail, MAX_APPROVAL_DETAIL_CHARS)}`)
      }
      if (blocker.rootCause?.trim()) {
        bodyLines.push(`主控研判根因：${truncateText(blocker.rootCause, 200)}`)
      }
      if (blocker.source === 'verify_triage' && blocker.retestAcs && blocker.retestAcs.length > 0) {
        bodyLines.push(`待复测用例：${blocker.retestAcs.join('、')}`)
      }
      if (blocker.suggestedOptions && blocker.suggestedOptions.length > 0) {
        const optionLines = blocker.suggestedOptions.map((opt) => {
          const rec = blocker.recommendedOptionId === opt.id ? '（推荐）' : ''
          const tags = [
            opt.risk ? `风险:${opt.risk}` : '',
            opt.effort ? `工作量:${opt.effort}` : ''
          ]
            .filter(Boolean)
            .join('/')
          const desc = opt.description?.trim() ? `：${truncateText(opt.description, 80)}` : ''
          return `- **${opt.id}** ${opt.label}${rec}${tags ? ` [${tags}]` : ''}${desc}`
        })
        bodyLines.push(`候选方案：\n${optionLines.join('\n')}`)
      }
    } else {
      bodyLines.push(item.body)
    }
  } else if (action?.type === 'manual') {
    const actor = step?.workerHandle ? `@${step.workerHandle}` : step?.roleName || '协同角色'
    if (action.manualKind === 'user_input') {
      title = `${actor} 需要你提供信息`
    } else if (action.manualKind === 'question') {
      title = `${actor} 等待你回答提问`
    } else {
      title = `${actor} 等待你手动处理`
    }
    if (stepTag) bodyLines.push(`步骤：${stepTag}`)
    const instruction = step?.manualInstruction?.trim() || step?.description?.trim() || item.body
    bodyLines.push(truncateText(instruction, MAX_MANUAL_INSTRUCTION_CHARS))
  } else if (action?.type === 'awaiting_run') {
    const enabledCount = run.steps.filter((s) => s.enabled).length
    roleLabel = formatRoleLabel('主控规划', null, run.coordinatorProvider)
    title = `计划已就绪，等待批准启动`
    bodyLines.push(`共 ${enabledCount} 个生效步骤，确认后启动协同执行。`)
  } else if (action?.type === 'budget') {
    const used = run.totalUsage?.totalTokens ?? 0
    const limit = run.tokenBudgetSoftLimit ?? 0
    roleLabel = formatRoleLabel('协同编排器', null, null)
    title = `已达到 Token 软预算上限`
    bodyLines.push(
      limit > 0
        ? `当前累计消耗 ${formatTokensCompact(used)} / ${formatTokensCompact(limit)} tokens，等待你确认是否继续执行。`
        : `当前累计消耗 ${formatTokensCompact(used)} tokens，等待你确认是否继续执行。`
    )
  } else {
    bodyLines.push(item.body)
  }

  return {
    id: `ntc_${randomUUID().slice(0, 8)}`,
    key: item.key,
    kind: 'blocking',
    status: 'open',
    title,
    bodyMd: bodyLines.filter(Boolean).join('\n\n'),
    stepId: item.stepId,
    roleLabel,
    ...(action ? { action } : {}),
    createdAt: now
  }
}

export function isGuidedRunSkippedReview(run: TeamRunRecord): boolean {
  return (
    run.flowKind === 'guided_plan' &&
    (run.guidedTestPolicy === 'smoke_only' ||
      run.guidedTestCases?.status === 'skipped' ||
      run.verifyOutcome === 'unverified')
  )
}

function getRunKindLabel(kind: TeamRunRecord['kind']): string {
  return kind === 'bug' ? 'Bug 修复' : kind === 'feature' ? '需求交付' : '任务优化'
}

function getVerifyOutcomeLabel(run: TeamRunRecord, isGuidedSkipped: boolean): string {
  if (isGuidedSkipped) {
    if (run.guidedTestPolicy === 'smoke_only') {
      return `仅冒烟${run.leadFreeze?.resolvedTestPolicyReason ? `（${truncateText(run.leadFreeze.resolvedTestPolicyReason, 40)}）` : ''}`
    }
    return '跳过独立测试，已移交待验收'
  }
  if (run.verifyOutcome === 'verified') return '测试端验收通过'
  if (run.verifyOutcome === 'unverified') return '未经测试端验收'
  if (run.verifyOutcome === 'skipped_eco') return '按省流规则跳过 AI 验收'
  const outcomes = run.acceptanceOutcomes ?? []
  if (outcomes.length > 0) {
    const failed = outcomes.filter((o) => o.status === 'failed').length
    const limited = outcomes.filter((o) => o.status === 'limited').length
    if (failed > 0) return `验收存在 ${failed} 项未通过`
    if (limited > 0) return `验收完成（${limited} 项受限）`
    return '验收通过'
  }
  return '无独立验收记录'
}

export function buildRunDigest(
  run: TeamRunRecord,
  options?: { acceptCases?: ParsedAcceptanceCase[] }
): string {
  const isFailed = run.status === 'failed'
  const isGuidedSkipped = !isFailed && isGuidedRunSkippedReview(run)
  const durationMs =
    run.startedAt && run.completedAt
      ? Math.max(0, run.completedAt - run.startedAt)
      : run.startedAt
        ? Math.max(0, run.updatedAt - run.startedAt)
        : null
  const totalTokens = run.totalUsage?.totalTokens ?? 0
  const kindLabel = getRunKindLabel(run.kind)
  const outcomeLabel = isFailed
    ? '执行失败'
    : isGuidedSkipped
      ? '已移交待验收'
      : '已完成并归档'
  const verifyLabel = getVerifyOutcomeLabel(run, isGuidedSkipped)

  const conclusionParts = [
    kindLabel,
    outcomeLabel,
    verifyLabel,
    `耗时 ${formatDurationCompact(durationMs)}`,
    `Token ${formatTokensCompact(totalTokens)}`
  ]
  const conclusionSection = `**结论**：${conclusionParts.join(' · ')}`

  const failedSteps = run.steps.filter((s) => s.enabled && s.status === 'failed')
  const failureSection = isFailed
    ? [
        '**失败原因**',
        failedSteps.length > 0
          ? `- 失败步骤：${failedSteps.map((s) => formatStepTag(s)).join('、')}`
          : '',
        `- 原因：${truncateText(run.error?.trim() || '未知错误', MAX_FAILED_ERROR_CHARS)}`
      ]
        .filter(Boolean)
        .join('\n')
    : ''

  const enabledSteps = run.steps.filter((s) => s.enabled)
  const stepEntries = enabledSteps.map((step) => {
    const actor = step.workerHandle ? `${step.roleName} @${step.workerHandle}` : step.roleName
    const roundLabel = (step.roundCount ?? 1) > 1 ? `（第 ${step.roundCount} 轮）` : ''
    const rawSummary =
      step.status === 'failed'
        ? step.error || step.summary || '执行失败'
        : step.status === 'skipped'
          ? step.summary || '已跳过'
          : step.summary || step.title
    const oneLiner = firstSentence(rawSummary, MAX_STEP_LINE_CHARS) || step.title
    return `- #${step.order} ${actor}${roundLabel}：${oneLiner}`
  })

  // Acceptance outcomes + unverified diff from acceptCases
  const outcomes = run.acceptanceOutcomes ?? []
  const outcomeMap = new Map(outcomes.map((o) => [o.code.toUpperCase(), o]))
  const passedOutcomes = outcomes.filter((o) => o.status === 'passed')
  const failedOutcomes = outcomes.filter((o) => o.status === 'failed')
  const limitedOutcomes = outcomes.filter((o) => o.status === 'limited')
  const unverifiedCases = (options?.acceptCases ?? []).filter(
    (c) => !outcomeMap.has(c.code.toUpperCase())
  )

  const acceptLines: string[] = []
  if (
    outcomes.length > 0 ||
    unverifiedCases.length > 0
  ) {
    const countParts = [`通过 ${passedOutcomes.length} 条`]
    if (limitedOutcomes.length > 0) countParts.push(`受限 ${limitedOutcomes.length} 条`)
    if (failedOutcomes.length > 0) countParts.push(`失败 ${failedOutcomes.length} 条`)
    if (unverifiedCases.length > 0) countParts.push(`未验证 ${unverifiedCases.length} 条`)
    acceptLines.push(`**验收结果**（${countParts.join(' · ')}）`)
    for (const o of failedOutcomes) {
      acceptLines.push(
        `- ${o.code}（失败）：${truncateText(o.evidence || '未通过', MAX_AC_EVIDENCE_CHARS)}`
      )
    }
    for (const o of limitedOutcomes) {
      acceptLines.push(
        `- ${o.code}（受限）：${truncateText(o.evidence || '环境或条件受限', MAX_AC_EVIDENCE_CHARS)}`
      )
    }
    for (const c of unverifiedCases) {
      acceptLines.push(
        `- ${c.code}（未验证）：${truncateText(c.title || '未执行验收', MAX_AC_EVIDENCE_CHARS)}`
      )
    }
  } else if (run.verifyOutcome === 'unverified') {
    acceptLines.push('**验收结果**：未经测试端验收')
  } else if (run.verifyOutcome === 'skipped_eco') {
    acceptLines.push('**验收结果**：按省流规则跳过 AI 验收')
  }
  const acceptSection = acceptLines.join('\n')

  const totalAdds = run.changedFiles.reduce((acc, f) => acc + f.additions, 0)
  const totalDels = run.changedFiles.reduce((acc, f) => acc + f.deletions, 0)
  const makeChangeSection = (maxPaths: number): string => {
    const head = `**改动规模**：${run.changedFiles.length} 个文件（+${totalAdds} / -${totalDels}）`
    if (maxPaths <= 0 || run.changedFiles.length === 0) return head
    const shown = run.changedFiles.slice(0, maxPaths).map((f) => `\`${f.path}\``)
    const more =
      run.changedFiles.length > maxPaths ? ` 等 ${run.changedFiles.length} 个` : ''
    return `${head}\n${shown.join('、')}${more}`
  }

  // Remaining / follow-up items
  const leftoverItems: string[] = []
  if (failedOutcomes.length > 0) {
    leftoverItems.push(`- 失败用例：${failedOutcomes.map((o) => o.code).join('、')}`)
  }
  if (limitedOutcomes.length > 0) {
    leftoverItems.push(`- 受限用例：${limitedOutcomes.map((o) => o.code).join('、')}`)
  }
  if (unverifiedCases.length > 0) {
    leftoverItems.push(`- 未验证用例：${unverifiedCases.map((c) => c.code).join('、')}`)
  }
  const uncheckedTasks = run.pendingApproval?.verifyGate?.uncheckedTasks ?? []
  if (uncheckedTasks.length > 0) {
    leftoverItems.push(`- 未勾选任务：${uncheckedTasks.map((t) => t.title).join('、')}`)
  }
  if (isGuidedSkipped) {
    leftoverItems.push('- 工作项处于「待验收（in_review）」，需人工复核确认')
  }
  if (run.verifyOutcome === 'unverified' || run.verifyOutcome === 'skipped_eco') {
    leftoverItems.push('- 尚未完成独立测试验收，建议人工核验或补跑测试')
  }
  const queuedBlockers = run.blockerQueue ?? []
  if (queuedBlockers.length > 0) {
    leftoverItems.push(`- 未处理阻塞队列：${queuedBlockers.length} 项`)
  }
  const leftoverSection =
    leftoverItems.length > 0 ? ['**遗留项**', ...leftoverItems].join('\n') : ''

  const assemble = (stepsList: string[], maxPaths: number): string => {
    const stepsSection =
      stepsList.length > 0 ? ['**每步一句话**', ...stepsList].join('\n') : ''
    return [
      conclusionSection,
      failureSection,
      stepsSection,
      acceptSection,
      makeChangeSection(maxPaths),
      leftoverSection
    ]
      .filter(Boolean)
      .join('\n\n')
  }

  let candidate = assemble(stepEntries, 5)
  if (candidate.length <= MAX_RUN_DIGEST_CHARS) return candidate

  // Progressive compression preserving: 遗留项 → 验收结果 → 结论（+失败原因）
  for (const maxPaths of [3, 1, 0]) {
    candidate = assemble(stepEntries, maxPaths)
    if (candidate.length <= MAX_RUN_DIGEST_CHARS) return candidate
  }

  for (const maxStepChars of [50, 32]) {
    const compactSteps = enabledSteps.map((step) => {
      const actor = step.workerHandle ? `@${step.workerHandle}` : step.roleName
      const rawSummary =
        step.status === 'failed'
          ? step.error || step.summary || '失败'
          : step.summary || step.title
      return `- #${step.order} ${actor}：${firstSentence(rawSummary, maxStepChars) || step.title}`
    })
    candidate = assemble(compactSteps, 0)
    if (candidate.length <= MAX_RUN_DIGEST_CHARS) return candidate
  }

  // Drop step bullets before touching 遗留项 / 验收结果 / 结论
  candidate = assemble([], 0)
  if (candidate.length <= MAX_RUN_DIGEST_CHARS) return candidate

  // Final safeguard: keep conclusion + failure + leftover + acceptance truncated cleanly
  const priorityParts = [conclusionSection, failureSection, leftoverSection, acceptSection].filter(
    Boolean
  )
  const joined = priorityParts.join('\n\n')
  return truncateText(joined, MAX_RUN_DIGEST_CHARS)
}

export function buildAdvicePrompt(run: TeamRunRecord, digestMd: string): string {
  const statusWord = run.status === 'failed' ? '失败' : '完成'
  return [
    `[Studio 自动汇报回合 · 非新的用户指令]`,
    `协同运行「${run.title}」已${statusWord}。以下是基于运行数据生成的确定性摘要：`,
    digestMd,
    [
      '请你基于当前仓库的 `AGENTS.md` 与协作规范，只读给出简短的「建议下一步」：',
      '1. 这不是新的用户指令；**严禁修改任何文件、严禁执行命令**。',
      '2. 回复控制在 **300 字以内**，直接输出「建议下一步」精简条目。',
      '3. 视情况覆盖：回执/文档状态如何更新、受限或未验证用例如何记录、下一步由谁收尾、以及建议的提交信息格式。'
    ].join('\n')
  ].join('\n\n')
}

function deriveResolutionFromBoard(run: TeamRunRecord, notice: TeamRunNotice): string | null {
  const userMessages = run.boardMessages.filter((m) => m.fromRole === '用户')
  for (let i = userMessages.length - 1; i >= 0; i--) {
    const msg = userMessages[i]
    if (!msg) continue
    if (notice.stepId && msg.stepId !== notice.stepId) continue
    if (msg.createdAt < notice.createdAt) continue
    const text = msg.content.replace(/\s+/g, ' ').trim()
    if (text) return truncateText(text, MAX_RESOLUTION_CHARS)
  }
  return null
}

function trimNoticesToCap(notices: TeamRunNotice[]): TeamRunNotice[] {
  if (notices.length <= MAX_STORED_RUN_NOTICES) return notices
  const result = [...notices]
  while (result.length > MAX_STORED_RUN_NOTICES) {
    const evictIdx = result.findIndex(
      (n) => n.status === 'resolved' || n.status === 'dismissed'
    )
    if (evictIdx === -1) break
    result.splice(evictIdx, 1)
  }
  return result
}

export function stampNoticeResolution(
  notices: TeamRunNotice[] | undefined,
  predicate: (notice: TeamRunNotice) => boolean,
  resolution: string
): TeamRunNotice[] | undefined {
  if (!notices || notices.length === 0) return notices
  const trimmed = truncateText(resolution, MAX_RESOLUTION_CHARS)
  let changed = false
  const next = notices.map((n) => {
    if (n.status === 'open' && predicate(n)) {
      changed = true
      return { ...n, resolution: trimmed }
    }
    return n
  })
  return changed ? next : notices
}

export function reconcileRunNotices(
  run: TeamRunRecord,
  items: RunAttentionItem[],
  ctx: ReconcileRunNoticesContext
): ReconcileRunNoticesResult {
  const isTerminal = run.status === 'completed' || run.status === 'failed'
  const terminalAt = run.completedAt ?? run.updatedAt
  // D3: upgrade compatibility — pre-existing terminal runs before bootAt only get an empty ledger
  if (run.notices === undefined && isTerminal && terminalAt < ctx.bootAt) {
    return { notices: [], posted: [], resolved: [], changed: true }
  }

  let changed = false
  const activeKeys = new Set(items.map((item) => item.key))
  const resolved: TeamRunNotice[] = []
  const nextNotices: TeamRunNotice[] = (run.notices ?? []).map((existing) => {
    if (existing.status !== 'open') return existing
    if (run.status === 'cancelled') {
      changed = true
      const closed: TeamRunNotice = {
        ...existing,
        status: 'dismissed',
        resolvedAt: ctx.now,
        resolution: '运行已停止'
      }
      resolved.push(closed)
      return closed
    }
    if (!activeKeys.has(existing.key)) {
      changed = true
      const closed: TeamRunNotice = {
        ...existing,
        status: 'resolved',
        resolvedAt: ctx.now,
        resolution: existing.resolution ?? deriveResolutionFromBoard(run, existing) ?? '已处理'
      }
      resolved.push(closed)
      return closed
    }
    return existing
  })

  const existingKeys = new Set(nextNotices.map((n) => n.key))
  const posted: Array<{ notice: TeamRunNotice; item: RunAttentionItem }> = []

  const hasExistingTerminal = nextNotices.some(
    (n) => n.kind === 'completion' || n.kind === 'failure'
  )

  for (const item of items) {
    if (existingKeys.has(item.key)) continue
    if (item.key.startsWith('end:') && hasExistingTerminal) continue
    existingKeys.add(item.key)
    changed = true
    let notice: TeamRunNotice
    if (item.key.startsWith('end:')) {
      const isFailed = run.status === 'failed'
      const isGuidedSkipped = !isFailed && isGuidedRunSkippedReview(run)
      notice = {
        id: `ntc_${randomUUID().slice(0, 8)}`,
        key: item.key,
        kind: isFailed ? 'failure' : 'completion',
        status: 'final',
        title: isFailed
          ? '协同执行失败'
          : isGuidedSkipped
            ? '实施已完成，已移交待验收'
            : '协同执行已完成并归档',
        bodyMd: buildRunDigest(run, { acceptCases: ctx.acceptCases }),
        stepId: null,
        roleLabel: formatRoleLabel('协同编排器', null, null),
        createdAt: ctx.now
      }
    } else {
      notice = buildBlockingNotice(run, item, ctx.now)
    }
    nextNotices.push(notice)
    posted.push({ notice, item })
  }

  const trimmed = trimNoticesToCap(nextNotices)
  if (trimmed.length !== nextNotices.length) changed = true

  return { notices: trimmed, posted, resolved, changed }
}
