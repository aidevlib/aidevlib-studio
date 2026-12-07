import type {
  BotAutoReplyPolicy,
  BotRoleTemplate,
  MilestoneStatus,
  ProjectRoleAssigneeType,
  SpecPackageStage
} from '@aidevlib/agent-chat-engine'

export const COPILOT_CONTEXT_PREFIX = '[COPILOT_CONTEXT]'
export const COPILOT_USER_REQUEST_MARKER = '\nUserRequest:\n'

export const COPILOT_PATCH_FENCE_TAGS = {
  milestone: 'milestone-patch',
  spec: 'spec-patch',
  bot: 'bot-patch',
  role: 'role-patch'
} as const

export interface SuggestedSpecItem {
  title: string
  summary?: string
}

export interface MilestonePatchPayload {
  title?: string
  code?: string
  goal?: string
  status?: MilestoneStatus
  startDate?: string | null
  targetDate?: string | null
  progressOverride?: number | null
  suggestedSpecs?: SuggestedSpecItem[]
  summary?: string
}

export interface SpecPatchPayload {
  title?: string
  summary?: string
  stage?: SpecPackageStage
  specMd?: string
  planMd?: string
  testMd?: string
  summaryNote?: string
}

export interface BotPatchPayload {
  name?: string
  avatarEmoji?: string
  roleTemplate?: BotRoleTemplate
  personaMd?: string
  memoryMd?: string
  autoReplyPolicy?: BotAutoReplyPolicy
  escalationKeywords?: string[]
  patrolIntervalMin?: number
  summary?: string
}

export interface RolePatchPayload {
  name?: string
  assigneeType?: ProjectRoleAssigneeType
  responsibilitiesMd?: string
  stageGates?: SpecPackageStage[]
  summary?: string
}

export interface ParsedCopilotPatchBlock<T> {
  patch: T
  rawJson: string
}

export interface SplitCopilotPatchResult<T> {
  proseMarkdown: string
  patches: ParsedCopilotPatchBlock<T>[]
  hasUnclosedPatchBlock: boolean
}

const VALID_MILESTONE_STATUSES: ReadonlySet<MilestoneStatus> = new Set([
  'planned',
  'active',
  'at_risk',
  'completed',
  'archived'
])

const VALID_SPEC_STAGES: ReadonlySet<SpecPackageStage> = new Set([
  'proposal',
  'spec',
  'plan',
  'implementing',
  'testing',
  'archived'
])

const VALID_BOT_ROLE_TEMPLATES: ReadonlySet<BotRoleTemplate> = new Set([
  'pm_coordinator',
  'spec_architect',
  'dev_pusher',
  'qa_gatekeeper',
  'support_triage',
  'custom'
])

const VALID_BOT_AUTO_REPLY_POLICIES: ReadonlySet<BotAutoReplyPolicy> = new Set([
  'auto',
  'confirm_sensitive',
  'manual_only'
])

const VALID_ROLE_ASSIGNEE_TYPES: ReadonlySet<ProjectRoleAssigneeType> = new Set(['human', 'bot'])

const MILESTONE_STATUS_LABELS: Readonly<Record<MilestoneStatus, string>> = {
  planned: '规划中',
  active: '进行中',
  at_risk: '有风险',
  completed: '已完成',
  archived: '已归档'
}

const SPEC_STAGE_LABELS: Readonly<Record<SpecPackageStage, string>> = {
  proposal: '立项',
  spec: '规格',
  plan: '实施',
  implementing: '研发',
  testing: '测试',
  archived: '归档'
}

const BOT_ROLE_TEMPLATE_LABELS: Readonly<Record<BotRoleTemplate, string>> = {
  pm_coordinator: '项目协调',
  spec_architect: '规范架构',
  dev_pusher: '研发推进',
  qa_gatekeeper: '质量守门',
  support_triage: '客诉分诊',
  custom: '自定义'
}

const BOT_AUTO_REPLY_LABELS: Readonly<Record<BotAutoReplyPolicy, string>> = {
  auto: '全自动回复',
  confirm_sensitive: '敏感动作人工确认',
  manual_only: '仅草稿/人工发送'
}

function asPlainObject(raw: unknown): Record<string, unknown> | null {
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return null
    try {
      const parsed: unknown = JSON.parse(trimmed)
      return isPlainRecord(parsed) ? parsed : null
    } catch {
      return null
    }
  }
  return isPlainRecord(raw) ? raw : null
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function pickField(obj: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    if (key in obj && obj[key] !== undefined) {
      return obj[key]
    }
  }
  return undefined
}

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function readStringAllowEmpty(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function readDateField(value: unknown): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null

  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return undefined
    const y = date.getUTCFullYear()
    const m = String(date.getUTCMonth() + 1).padStart(2, '0')
    const d = String(date.getUTCDate()).padStart(2, '0')
    return `${y}-${m}-${d}`
  }

  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return null
    const isoDateMatch = /^(\d{4})-(\d{2})-(\d{2})(?:$|T|\s)/.exec(trimmed)
    if (isoDateMatch) {
      const year = Number.parseInt(isoDateMatch[1], 10)
      const month = Number.parseInt(isoDateMatch[2], 10)
      const day = Number.parseInt(isoDateMatch[3], 10)
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        const probe = new Date(Date.UTC(year, month - 1, day))
        if (
          probe.getUTCFullYear() === year &&
          probe.getUTCMonth() === month - 1 &&
          probe.getUTCDate() === day
        ) {
          return `${isoDateMatch[1]}-${isoDateMatch[2]}-${isoDateMatch[3]}`
        }
      }
    }
  }

  return undefined
}

function readEnumValue<T extends string>(value: unknown, allowed: ReadonlySet<T>): T | undefined {
  if (typeof value !== 'string') return undefined
  const normalized = value.trim() as T
  return allowed.has(normalized) ? normalized : undefined
}

function readProgressOverride(value: unknown): number | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(0, Math.min(100, Math.round(value)))
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return null
    const parsed = Number(trimmed)
    if (Number.isFinite(parsed)) {
      return Math.max(0, Math.min(100, Math.round(parsed)))
    }
  }
  return undefined
}

function readSuggestedSpecs(value: unknown): SuggestedSpecItem[] | undefined {
  if (!Array.isArray(value)) return undefined
  const result: SuggestedSpecItem[] = []
  for (const item of value) {
    if (typeof item === 'string') {
      const title = item.trim()
      if (title) result.push({ title })
      continue
    }
    if (isPlainRecord(item)) {
      const title = readNonEmptyString(item.title)
      if (!title) continue
      const summary = readNonEmptyString(item.summary)
      result.push(summary ? { title, summary } : { title })
    }
  }
  return result.length > 0 ? result : undefined
}

function readStringList(value: unknown): string[] | undefined {
  if (Array.isArray(value)) {
    const seen = new Set<string>()
    const out: string[] = []
    for (const entry of value) {
      if (typeof entry !== 'string') continue
      const trimmed = entry.trim()
      if (!trimmed || seen.has(trimmed)) continue
      seen.add(trimmed)
      out.push(trimmed)
    }
    return out
  }
  if (typeof value === 'string') {
    const parts = value
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean)
    return Array.from(new Set(parts))
  }
  return undefined
}

function readPatrolIntervalMin(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.round(value)
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return undefined
    const parsed = Number(trimmed)
    if (Number.isFinite(parsed) && parsed >= 0) {
      return Math.round(parsed)
    }
  }
  return undefined
}

function readStageGates(value: unknown): SpecPackageStage[] | undefined {
  if (!Array.isArray(value)) return undefined
  if (value.length === 0) return []
  const seen = new Set<SpecPackageStage>()
  const out: SpecPackageStage[] = []
  for (const item of value) {
    const stage = readEnumValue(item, VALID_SPEC_STAGES)
    if (stage && !seen.has(stage)) {
      seen.add(stage)
      out.push(stage)
    }
  }
  return out.length > 0 ? out : undefined
}

export function parseMilestonePatch(raw: unknown): MilestonePatchPayload | null {
  const obj = asPlainObject(raw)
  if (!obj) return null

  const patch: MilestonePatchPayload = {}
  let hasActionableField = false

  const title = readNonEmptyString(pickField(obj, 'title'))
  if (title !== undefined) {
    patch.title = title
    hasActionableField = true
  }

  const code = readNonEmptyString(pickField(obj, 'code'))
  if (code !== undefined) {
    patch.code = code
    hasActionableField = true
  }

  const goal = readStringAllowEmpty(pickField(obj, 'goal'))
  if (goal !== undefined) {
    patch.goal = goal
    hasActionableField = true
  }

  const status = readEnumValue(pickField(obj, 'status'), VALID_MILESTONE_STATUSES)
  if (status !== undefined) {
    patch.status = status
    hasActionableField = true
  }

  const startDate = readDateField(pickField(obj, 'startDate', 'start_date'))
  if (startDate !== undefined) {
    patch.startDate = startDate
    hasActionableField = true
  }

  const targetDate = readDateField(pickField(obj, 'targetDate', 'target_date'))
  if (targetDate !== undefined) {
    patch.targetDate = targetDate
    hasActionableField = true
  }

  const progressOverride = readProgressOverride(
    pickField(obj, 'progressOverride', 'progress_override')
  )
  if (progressOverride !== undefined) {
    patch.progressOverride = progressOverride
    hasActionableField = true
  }

  const suggestedSpecs = readSuggestedSpecs(pickField(obj, 'suggestedSpecs', 'suggested_specs'))
  if (suggestedSpecs !== undefined) {
    patch.suggestedSpecs = suggestedSpecs
    hasActionableField = true
  }

  const summary = readNonEmptyString(pickField(obj, 'summary'))
  if (summary !== undefined) {
    patch.summary = summary
  }

  return hasActionableField ? patch : null
}

export function parseSpecPatch(raw: unknown): SpecPatchPayload | null {
  const obj = asPlainObject(raw)
  if (!obj) return null

  const patch: SpecPatchPayload = {}
  let hasActionableField = false

  const title = readNonEmptyString(pickField(obj, 'title'))
  if (title !== undefined) {
    patch.title = title
    hasActionableField = true
  }

  const summary = readStringAllowEmpty(pickField(obj, 'summary'))
  if (summary !== undefined) {
    patch.summary = summary
    hasActionableField = true
  }

  const stage = readEnumValue(pickField(obj, 'stage'), VALID_SPEC_STAGES)
  if (stage !== undefined) {
    patch.stage = stage
    hasActionableField = true
  }

  const specMd = readStringAllowEmpty(pickField(obj, 'specMd', 'spec_md'))
  if (specMd !== undefined) {
    patch.specMd = specMd
    hasActionableField = true
  }

  const planMd = readStringAllowEmpty(pickField(obj, 'planMd', 'plan_md'))
  if (planMd !== undefined) {
    patch.planMd = planMd
    hasActionableField = true
  }

  const testMd = readStringAllowEmpty(pickField(obj, 'testMd', 'test_md'))
  if (testMd !== undefined) {
    patch.testMd = testMd
    hasActionableField = true
  }

  const summaryNote = readNonEmptyString(pickField(obj, 'summaryNote', 'summary_note'))
  if (summaryNote !== undefined) {
    patch.summaryNote = summaryNote
  }

  return hasActionableField ? patch : null
}

export function parseBotPatch(raw: unknown): BotPatchPayload | null {
  const obj = asPlainObject(raw)
  if (!obj) return null

  const patch: BotPatchPayload = {}
  let hasActionableField = false

  const name = readNonEmptyString(pickField(obj, 'name'))
  if (name !== undefined) {
    patch.name = name
    hasActionableField = true
  }

  const avatarEmoji = readNonEmptyString(pickField(obj, 'avatarEmoji', 'avatar_emoji'))
  if (avatarEmoji !== undefined) {
    patch.avatarEmoji = avatarEmoji
    hasActionableField = true
  }

  const roleTemplate = readEnumValue(
    pickField(obj, 'roleTemplate', 'role_template'),
    VALID_BOT_ROLE_TEMPLATES
  )
  if (roleTemplate !== undefined) {
    patch.roleTemplate = roleTemplate
    hasActionableField = true
  }

  const personaMd = readStringAllowEmpty(pickField(obj, 'personaMd', 'persona_md'))
  if (personaMd !== undefined) {
    patch.personaMd = personaMd
    hasActionableField = true
  }

  const memoryMd = readStringAllowEmpty(pickField(obj, 'memoryMd', 'memory_md'))
  if (memoryMd !== undefined) {
    patch.memoryMd = memoryMd
    hasActionableField = true
  }

  const autoReplyPolicy = readEnumValue(
    pickField(obj, 'autoReplyPolicy', 'auto_reply_policy'),
    VALID_BOT_AUTO_REPLY_POLICIES
  )
  if (autoReplyPolicy !== undefined) {
    patch.autoReplyPolicy = autoReplyPolicy
    hasActionableField = true
  }

  const escalationKeywords = readStringList(
    pickField(obj, 'escalationKeywords', 'escalation_keywords')
  )
  if (escalationKeywords !== undefined) {
    patch.escalationKeywords = escalationKeywords
    hasActionableField = true
  }

  const patrolIntervalMin = readPatrolIntervalMin(
    pickField(obj, 'patrolIntervalMin', 'patrol_interval_min')
  )
  if (patrolIntervalMin !== undefined) {
    patch.patrolIntervalMin = patrolIntervalMin
    hasActionableField = true
  }

  const summary = readNonEmptyString(pickField(obj, 'summary'))
  if (summary !== undefined) {
    patch.summary = summary
  }

  return hasActionableField ? patch : null
}

export function parseRolePatch(raw: unknown): RolePatchPayload | null {
  const obj = asPlainObject(raw)
  if (!obj) return null

  const patch: RolePatchPayload = {}
  let hasActionableField = false

  const name = readNonEmptyString(pickField(obj, 'name'))
  if (name !== undefined) {
    patch.name = name
    hasActionableField = true
  }

  const assigneeType = readEnumValue(
    pickField(obj, 'assigneeType', 'assignee_type'),
    VALID_ROLE_ASSIGNEE_TYPES
  )
  if (assigneeType !== undefined) {
    patch.assigneeType = assigneeType
    hasActionableField = true
  }

  const responsibilitiesMd = readStringAllowEmpty(
    pickField(obj, 'responsibilitiesMd', 'responsibilities_md')
  )
  if (responsibilitiesMd !== undefined) {
    patch.responsibilitiesMd = responsibilitiesMd
    hasActionableField = true
  }

  const stageGates = readStageGates(pickField(obj, 'stageGates', 'stage_gates'))
  if (stageGates !== undefined) {
    patch.stageGates = stageGates
    hasActionableField = true
  }

  const summary = readNonEmptyString(pickField(obj, 'summary'))
  if (summary !== undefined) {
    patch.summary = summary
  }

  return hasActionableField ? patch : null
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function splitCopilotPatchBlocks<T>(
  markdown: string,
  fenceTag: string,
  parsePatch: (raw: unknown) => T | null,
  isStreaming: boolean
): SplitCopilotPatchResult<T> {
  if (!markdown) {
    return { proseMarkdown: '', patches: [], hasUnclosedPatchBlock: false }
  }

  const normalizedTag = fenceTag.trim().toLowerCase()
  const patches: ParsedCopilotPatchBlock<T>[] = []
  const fenceRegex = /```([a-zA-Z0-9_-]*)[ \t]*\r?\n([\s\S]*?)```/g

  const proseWithoutClosedPatches = markdown.replace(
    fenceRegex,
    (fullMatch, rawLang: string, body: string) => {
      const lang = (rawLang || '').trim().toLowerCase()
      const trimmedBody = body.trim()
      if (!trimmedBody) return fullMatch

      const isTargetTag = normalizedTag.length > 0 && lang === normalizedTag
      const isJsonFallback = lang === 'json' || lang === ''
      if (!isTargetTag && !isJsonFallback) {
        return fullMatch
      }

      let parsedJson: unknown
      try {
        parsedJson = JSON.parse(trimmedBody)
      } catch {
        return fullMatch
      }

      const patch = parsePatch(parsedJson)
      if (patch === null) {
        return fullMatch
      }

      patches.push({ patch, rawJson: trimmedBody })
      return ''
    }
  )

  let hasUnclosedPatchBlock = false
  let cleanedProse = proseWithoutClosedPatches

  if (isStreaming && normalizedTag.length > 0) {
    const unclosedRegex = new RegExp(
      `\`\`\`${escapeRegExp(normalizedTag)}(?:[ \\t]*\\r?\\n|[ \\t]*$)`,
      'i'
    )
    const unclosedIdx = cleanedProse.search(unclosedRegex)
    if (unclosedIdx !== -1) {
      hasUnclosedPatchBlock = true
      cleanedProse = cleanedProse.slice(0, unclosedIdx)
    }
  }

  return {
    proseMarkdown: cleanedProse.replace(/\n{3,}/g, '\n\n').trim(),
    patches,
    hasUnclosedPatchBlock
  }
}

export function compileCopilotPrompt(systemContext: string, userRequest: string): string {
  const cleanContext = systemContext.trim()
  const cleanRequest = userRequest.trim()
  if (!cleanContext) return cleanRequest
  return `${COPILOT_CONTEXT_PREFIX}\n${cleanContext}${COPILOT_USER_REQUEST_MARKER}${cleanRequest}`
}

export function extractCopilotUserRequest(rawUserText: string | null | undefined): string {
  if (!rawUserText) return ''
  const trimmed = rawUserText.trim()
  if (trimmed.startsWith(COPILOT_CONTEXT_PREFIX)) {
    const idx = trimmed.lastIndexOf(COPILOT_USER_REQUEST_MARKER)
    if (idx !== -1) {
      return trimmed.slice(idx + COPILOT_USER_REQUEST_MARKER.length).trim()
    }
    const crlfMarker = '\r\nUserRequest:\r\n'
    const crlfIdx = trimmed.lastIndexOf(crlfMarker)
    if (crlfIdx !== -1) {
      return trimmed.slice(crlfIdx + crlfMarker.length).trim()
    }
  }
  return trimmed
}

export function summarizeMilestonePatch(patch: MilestonePatchPayload): string[] {
  const items: string[] = []
  if (patch.title) {
    items.push(`更新标题为「${patch.title}」`)
  }
  if (patch.code) {
    items.push(`更新编号为 ${patch.code}`)
  }
  if (patch.status) {
    items.push(`调整状态为「${MILESTONE_STATUS_LABELS[patch.status]}」`)
  }
  if (patch.goal !== undefined) {
    items.push('更新目标说明与验收标准')
  }
  if (patch.startDate && patch.targetDate) {
    items.push(`建议排期 ${patch.startDate} 至 ${patch.targetDate}`)
  } else if (patch.targetDate) {
    items.push(`建议排期 ${patch.targetDate}`)
  } else if (patch.targetDate === null) {
    items.push('清空目标排期')
  }
  if (patch.startDate && !patch.targetDate) {
    items.push(`建议开始日期 ${patch.startDate}`)
  } else if (patch.startDate === null) {
    items.push('清空开始日期')
  }
  if (typeof patch.progressOverride === 'number') {
    items.push(`手动进度调整为 ${patch.progressOverride}%`)
  } else if (patch.progressOverride === null) {
    items.push('恢复进度为自动计算')
  }
  if (patch.suggestedSpecs && patch.suggestedSpecs.length > 0) {
    items.push(`附带 ${patch.suggestedSpecs.length} 项候选规范需求`)
  }
  if (items.length === 0 && patch.summary) {
    items.push(patch.summary)
  }
  return items
}

export function summarizeSpecPatch(patch: SpecPatchPayload): string[] {
  const items: string[] = []
  if (patch.title) {
    items.push(`更新需求标题为「${patch.title}」`)
  }
  if (patch.stage) {
    items.push(`调整阶段为「${SPEC_STAGE_LABELS[patch.stage]}」`)
  }
  if (patch.summary !== undefined) {
    items.push('更新需求摘要')
  }
  if (patch.specMd !== undefined) {
    items.push('更新规格说明（Spec）')
  }
  if (patch.planMd !== undefined) {
    items.push('更新实施计划（Plan）')
  }
  if (patch.testMd !== undefined) {
    items.push('更新测试验收（Test）')
  }
  if (patch.summaryNote) {
    items.push(`变更说明：${patch.summaryNote}`)
  }
  return items
}

export function summarizeBotPatch(patch: BotPatchPayload): string[] {
  const items: string[] = []
  if (patch.name && patch.avatarEmoji) {
    items.push(`更新身份为「${patch.avatarEmoji} ${patch.name}」`)
  } else if (patch.name) {
    items.push(`更新名称为「${patch.name}」`)
  } else if (patch.avatarEmoji) {
    items.push(`更新头像为 ${patch.avatarEmoji}`)
  }
  if (patch.roleTemplate) {
    items.push(`切换角色模板为「${BOT_ROLE_TEMPLATE_LABELS[patch.roleTemplate]}」`)
  }
  if (patch.personaMd !== undefined) {
    items.push('更新人设规范（SOUL.md）')
  }
  if (patch.memoryMd !== undefined) {
    items.push('更新长期记忆（MEMORY.md）')
  }
  if (patch.autoReplyPolicy) {
    items.push(`调整回复策略为「${BOT_AUTO_REPLY_LABELS[patch.autoReplyPolicy]}」`)
  }
  if (patch.escalationKeywords !== undefined) {
    if (patch.escalationKeywords.length > 0) {
      items.push(`配置 ${patch.escalationKeywords.length} 个敏感升级关键词`)
    } else {
      items.push('清空敏感升级关键词')
    }
  }
  if (patch.patrolIntervalMin !== undefined) {
    if (patch.patrolIntervalMin === 0) {
      items.push('巡检频率设为仅手动巡检')
    } else {
      items.push(`巡检频率设为每 ${patch.patrolIntervalMin} 分钟`)
    }
  }
  if (items.length === 0 && patch.summary) {
    items.push(patch.summary)
  }
  return items
}

export function summarizeRolePatch(patch: RolePatchPayload): string[] {
  const items: string[] = []
  if (patch.name) {
    items.push(`更新角色名称为「${patch.name}」`)
  }
  if (patch.assigneeType) {
    items.push(`执行主体设为「${patch.assigneeType === 'bot' ? 'BOT 自动执行' : '真人负责'}」`)
  }
  if (patch.responsibilitiesMd !== undefined) {
    items.push('更新职责说明与交付规范')
  }
  if (patch.stageGates !== undefined) {
    if (patch.stageGates.length > 0) {
      const labels = patch.stageGates.map((stage) => SPEC_STAGE_LABELS[stage])
      items.push(`配置门禁阶段：${labels.join(' / ')}`)
    } else {
      items.push('清空阶段门禁')
    }
  }
  if (items.length === 0 && patch.summary) {
    items.push(patch.summary)
  }
  return items
}
