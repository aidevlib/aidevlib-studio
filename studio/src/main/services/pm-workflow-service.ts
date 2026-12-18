import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type {
  AppSettings,
  CreateWorkItemInput,
  CreateWorkItemStepInput,
  EffortLevel,
  PermissionMode,
  ProjectMilestoneRecord,
  ProjectRecord,
  ProjectRoleRecord,
  ProviderId,
  SendTurnInput,
  SpecPackageRecord,
  SpecPackageStage,
  SpecRoleSignoff,
  ThreadKind,
  ThreadRecord,
  UpdateSpecPackagePatch,
  WorkItemFilter,
  WorkItemKind,
  WorkItemPriority,
  WorkItemRecord,
  WorkItemStatus,
  WorkItemStepRecord
} from '@aidevlib/agent-chat-engine'
import type {
  PmArchiveSpecPackInput,
  PmArchiveSpecPackResult,
  PmDecomposeSpecPackInput,
  PmDecomposeSpecPackResult,
  PmGenerateSpecPackInput,
  PmGenerateSpecPackResult,
  PmSignoffSpecPackInput,
  PmSyncEvent,
  TeamRoleConfig,
  TeamRoleSlot,
  WorkSyncEvent
} from '../../shared/ipc-contract'
import {
  extractMarkdownCheckboxes,
  normalizeTitleForMatch,
  parsePlanMarkdown,
  resolveInRepo
} from './plan-importer'
import { resolveEffectiveRolesForProject } from './role-selection-resolver'

const MAX_AGENTS_MD_EXCERPT = 1800
const EARLY_STAGES: ReadonlySet<SpecPackageStage> = new Set(['proposal', 'spec', 'plan'])

export interface PmWorkflowEngine {
  getProject(projectId: string): ProjectRecord | null
  getMilestone(milestoneId: string): ProjectMilestoneRecord | null
  listProjectRoles(projectId: string): ProjectRoleRecord[]
  getProjectRole(roleId: string): ProjectRoleRecord | null
  getSpecPackage(specPackageId: string): SpecPackageRecord | null
  updateSpecPackage(
    specPackageId: string,
    patch: UpdateSpecPackagePatch
  ): SpecPackageRecord | null
  listWorkItems(projectId: string, filter?: WorkItemFilter): WorkItemRecord[]
  getWorkItem(workItemId: string): WorkItemRecord | null
  createWorkItem(input: CreateWorkItemInput): WorkItemRecord
  deleteWorkItem(workItemId: string): void
  createWorkItemStep(input: CreateWorkItemStepInput): WorkItemStepRecord
  getThread(threadId: string): ThreadRecord | null
  createThread(input?: {
    projectId?: string | null
    title?: string
    provider?: ProviderId
    modelId?: string | null
    effort?: EffortLevel | null
    workItemId?: string | null
    threadKind?: ThreadKind
  }): ThreadRecord
  sendTurn(input: SendTurnInput): Promise<{ userTurnId: string; assistantTurnId: string }>
  getEffectiveProjectPreference?(projectId: string | null): {
    provider: ProviderId
    modelId: string | null
    effort: EffortLevel | null
    permissionMode?: PermissionMode
  }
  getAppSettings?(): AppSettings
}

export interface PmWorkflowServiceOptions {
  engine: PmWorkflowEngine
  listTeamRoleConfigs?: (projectId: string) => TeamRoleConfig[]
  onPmEvent: (event: PmSyncEvent) => void
  onWorkEvent: (event: WorkSyncEvent) => void
}

function truncateExcerpt(text: string, maxChars: number): string {
  const trimmed = text.trim()
  if (trimmed.length <= maxChars) return trimmed
  return `${trimmed.slice(0, maxChars).trimEnd()}\n\n...（已按上下文预算截断）`
}

async function readProjectAgentsGuide(projectRoot: string): Promise<string | null> {
  try {
    const raw = await readFile(join(projectRoot, 'AGENTS.md'), 'utf8')
    const trimmed = raw.trim()
    if (!trimmed) return null
    return truncateExcerpt(trimmed, MAX_AGENTS_MD_EXCERPT)
  } catch {
    return null
  }
}

function parseRoleSignoffs(rawJson: string | null | undefined): SpecRoleSignoff[] {
  if (!rawJson || !rawJson.trim()) return []
  try {
    const parsed: unknown = JSON.parse(rawJson)
    if (!Array.isArray(parsed)) return []
    const items: SpecRoleSignoff[] = []
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue
      const obj = entry as Record<string, unknown>
      if (typeof obj.roleId !== 'string' || !obj.roleId.trim()) continue
      items.push({
        roleId: obj.roleId,
        roleKey: typeof obj.roleKey === 'string' ? obj.roleKey : obj.roleId,
        roleName: typeof obj.roleName === 'string' ? obj.roleName : obj.roleId,
        stage: isSpecStage(obj.stage) ? obj.stage : 'spec',
        status: isSignoffStatus(obj.status) ? obj.status : 'pending',
        reviewerName: typeof obj.reviewerName === 'string' ? obj.reviewerName : '',
        reviewerType: obj.reviewerType === 'bot' ? 'bot' : 'human',
        comment: typeof obj.comment === 'string' ? obj.comment : '',
        updatedAt: typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt)
          ? obj.updatedAt
          : Date.now()
      })
    }
    return items
  } catch {
    return []
  }
}

function isSpecStage(value: unknown): value is SpecPackageStage {
  return (
    value === 'proposal' ||
    value === 'spec' ||
    value === 'plan' ||
    value === 'implementing' ||
    value === 'testing' ||
    value === 'archived'
  )
}

function isSignoffStatus(value: unknown): value is SpecRoleSignoff['status'] {
  return value === 'pending' || value === 'approved' || value === 'changes_requested'
}

function slugifyCodeAndTitle(code: string, title: string): string {
  const cleanCode = code
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
  const cleanTitle = title
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 40)
    .replaceAll(/-+$/g, '')
  const base = cleanCode || 'spec'
  return cleanTitle ? `${base}-${cleanTitle}` : base
}

function formatIsoDate(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10)
}

function inferRoleIdForTask(
  roles: readonly ProjectRoleRecord[],
  moduleTag: string,
  title: string
): string | null {
  if (roles.length === 0) return null
  const haystack = `${moduleTag} ${title}`.toLowerCase()
  const matchKey = (keys: string[]): ProjectRoleRecord | undefined => {
    for (const key of keys) {
      const hit = roles.find((role) => role.enabled && role.roleKey.toLowerCase() === key)
      if (hit) return hit
    }
    return undefined
  }

  if (/qa|test|e2e|测试|验收|回归/.test(haystack)) {
    return matchKey(['qa', 'tester', 'test', 'testing'])?.id ?? null
  }
  if (/frontend|web|ui|renderer|前端|页面|组件|交互/.test(haystack)) {
    return matchKey(['frontend', 'ui', 'implementer'])?.id ?? null
  }
  if (/backend|api|db|sqlite|main|ipc|server|后端|数据|接口|服务/.test(haystack)) {
    return matchKey(['backend', 'server', 'implementer'])?.id ?? null
  }
  if (/prototype|design|原型|设计/.test(haystack)) {
    return matchKey(['prototype', 'design', 'implementer', 'lead'])?.id ?? null
  }
  if (/spec|product|prd|lead|plan|产品|需求|规范|主控|规划/.test(haystack)) {
    return matchKey(['product', 'pm', 'lead', 'coordinator'])?.id ?? null
  }
  if (/implement|dev|实施|开发/.test(haystack)) {
    return matchKey(['implementer'])?.id ?? null
  }
  return null
}

function inferWorkItemKind(title: string, moduleTag: string): WorkItemKind {
  const haystack = `${moduleTag} ${title}`.toLowerCase()
  if (/bug|fix|defect|缺陷|修复|故障/.test(haystack)) return 'bug'
  if (/feat|feature|功能|页面|模块/.test(haystack)) return 'feature'
  return 'task'
}

function buildSpecMarkdown(params: {
  spec: SpecPackageRecord
  project: ProjectRecord
  milestone: ProjectMilestoneRecord | null
  roles: ProjectRoleRecord[]
  agentsGuide: string | null
  extraInstruction?: string
}): string {
  const { spec, project, milestone, roles, agentsGuide, extraInstruction } = params
  const summaryText =
    spec.summary.trim() || `围绕「${spec.title}」完成规范设计、实施拆解与闭环验收。`
  const enabledRoles = roles.filter((r) => r.enabled)

  const lines: string[] = [
    `# [${spec.code}] ${spec.title} — 需求规格说明书 (Spec)`,
    '',
    `- **所属项目**：${project.name}`,
    ...(milestone
      ? [`- **关联里程碑**：\`${milestone.code}\` ${milestone.title}`]
      : ['- **关联里程碑**：未绑定（可在里程碑视图补充关联）']),
    `- **当前阶段**：\`${spec.stage}\``,
    '',
    '## 1. 业务目标与背景',
    summaryText
  ]

  if (extraInstruction?.trim()) {
    lines.push('', '### 补充要求与约束', extraInstruction.trim())
  }

  lines.push(
    '',
    '## 2. 范围边界',
    '### In-Scope（本期覆盖）',
    `- 完成「${spec.title}」核心数据契约、服务逻辑与界面交互闭环。`,
    '- 保持与项目现有看板（Work Items）、里程碑进度及主对话流程联动。',
    '- 提供可验证的单元测试与边界异常兜底。',
    '',
    '### Out-of-Scope（本期不做）',
    '- 不引入无关的第三方云中继或跨仓库重构。',
    '- 不破坏现有已稳定运行的业务接口与持久化数据。',
    '',
    '## 3. 核心数据模型与接口契约',
    '- **主实体与关联**：明确读写字段、默认值、外键级联/置空约束及唯一键。',
    '- **状态流转**：定义合法状态枚举及前后端一致的实时事件同步机制。',
    '- **错误处理**：非法参数、越界路径与外部调用失败均返回可解释错误信息，不静默丢数据。',
    '',
    '## 4. 页面交互与状态设计',
    '- **首次进入 / 空态**：提供清晰引导文案与单步主操作按钮，不展示空白错误区。',
    '- **加载与切换态**：切换筛选或选中项保持定高容器与平滑过渡，避免整块闪烁抖动。',
    '- **反馈机制**：保存/签收等局部操作提供就地语义反馈，跨区动作（如拆解任务到看板）使用全局 Toast。',
    '',
    '## 5. 角色协作与阶段签收'
  )

  if (enabledRoles.length > 0) {
    for (const role of enabledRoles) {
      const tag = role.assigneeType === 'human' ? '真人' : 'BOT'
      const assignee = role.assigneeName.trim() || role.name
      lines.push(`- **${role.name}**（${tag} · ${assignee}）：负责对应阶段产出与签收把关。`)
    }
  } else {
    lines.push(
      '- **产品 / 规范负责**：确认业务边界与验收标准。',
      '- **前后端开发**：按实施计划拆解交付并完成自测。',
      '- **测试 / 审核人**：执行测试清单并完成最终签收归档。'
    )
  }

  if (agentsGuide) {
    lines.push(
      '',
      '## 6. 项目规范与红线约束（摘自 `AGENTS.md`）',
      '> 以下项目级约束在设计与实现阶段必须严格遵守：',
      '',
      agentsGuide
    )
  }

  lines.push(
    '',
    `## ${agentsGuide ? '7' : '6'}. 验收标准`,
    '- [ ] 核心流程端到端跑通，状态持久化且刷新后数据一致。',
    '- [ ] 关键边界条件与错误路径具备清晰反馈与自动化测试覆盖。',
    '- [ ] Typecheck、Lint 与单元测试全部通过且零新增告警。'
  )

  return lines.join('\n')
}

function buildPlanMarkdown(params: {
  spec: SpecPackageRecord
  project: ProjectRecord
  milestone: ProjectMilestoneRecord | null
  extraInstruction?: string
}): string {
  const { spec, project, milestone, extraInstruction } = params
  const goalLine =
    spec.summary.trim() ||
    `落地「${spec.title}」的完整实现并通过自动化检查与角色签收。`

  const lines: string[] = [
    `# [${spec.code}] ${spec.title} — 实施计划 (Plan)`,
    '',
    '## 目标',
    `${goalLine}（项目：${project.name}${milestone ? `，里程碑：${milestone.code} ${milestone.title}` : ''}）`
  ]

  if (extraInstruction?.trim()) {
    lines.push('', `> 补充指令：${extraInstruction.trim()}`)
  }

  lines.push(
    '',
    '## 实施计划',
    '',
    `### T-01 [P1] [spec] 确认「${spec.title}」规格边界与数据契约`,
    '对齐核心数据字段、异常边界及既有模块复用点，确保前后端契约一致。',
    '- [ ] 核对数据模型、IPC/API 入参与返回值类型定义',
    '- [ ] 确认依赖模块与项目红线约束无冲突',
    '- 验收：契约字段清晰、无类型歧义并通过相关角色签收',
    '',
    `### T-02 [P1] [backend] 实现「${spec.title}」核心服务与持久化逻辑`,
    '完成主逻辑、校验与事件广播，确保状态变更实时同步到看板与上游视图。',
    '- [ ] 实现核心业务服务方法与输入校验',
    '- [ ] 接入持久化存储并处理幂等与异常回退',
    '- [ ] 补充事件通知确保视图实时刷新',
    '- 验收：核心路径与异常分支均有稳定返回且不产生脏数据',
    '',
    `### T-03 [P1] [frontend] 实现「${spec.title}」交互界面与状态联动`,
    '遵循项目 UI 规范完成列表/详情/表单交互与就地反馈。',
    '- [ ] 接入数据加载与操作回调，保持容器定高防抖动',
    '- [ ] 完善空态、错误态及保存/签收后的就地反馈',
    '- [ ] 校验无嵌套卡片、无边框选中态与聚焦环防裁切',
    '- 验收：主要交互流程流畅，符合项目视觉与交互红线',
    '',
    `### T-04 [P2] [qa] 编写「${spec.title}」自动化测试与回归验证`,
    '覆盖正常路径、边界输入与回归检查，确保可安全归档。',
    '- [ ] 编写核心逻辑与边界场景单元测试',
    '- [ ] 运行 Typecheck、Lint 与测试套件验证全绿',
    '- [ ] 完成角色签收并归档最终文档',
    '- 验收：测试全部通过，产出归档记录'
  )

  return lines.join('\n')
}

function buildTestMarkdown(params: {
  spec: SpecPackageRecord
  project: ProjectRecord
  agentsGuide: string | null
}): string {
  const { spec, project, agentsGuide } = params
  const hasUiRedlines = Boolean(
    agentsGuide && /(反嵌套|聚焦环|选中态|防抖动|AGENTS|UI)/i.test(agentsGuide)
  )

  const lines: string[] = [
    `# [${spec.code}] ${spec.title} — 测试验证清单 (Test Plan)`,
    '',
    `- **所属项目**：${project.name}`,
    `- **需求包**：\`${spec.code}\` ${spec.title}`,
    '',
    '## 1. 核心正常路径 (Happy Path)',
    `- [ ] 创建并查看「${spec.title}」主数据，关键字段展示准确。`,
    '- [ ] 执行核心业务操作后，状态正确更新并持久化到数据库。',
    '- [ ] 关联里程碑、看板任务与实时事件推送保持一致，无需手动强刷。',
    '',
    '## 2. 边界与异常场景 (Edge Cases)',
    '- [ ] 空输入、超长文本或重复提交时能够幂等处理并给出清晰提示。',
    '- [ ] 关联实体不存在、路径越界或外部依赖不可用时安全降级，不崩溃不写脏数据。',
    '- [ ] 并发操作或快速切换视图时不会出现旧状态覆盖新状态。',
    '',
    '## 3. UI 与交互检查门',
    ...(hasUiRedlines
      ? [
          '- [ ] **反嵌套容器**：无卡片套卡片；弹窗与抽屉内部无冗余子卡片。',
          '- [ ] **选中态规范**：侧栏/列表选中行仅使用无边框圆角淡底色，无左侧竖条或描边。',
          '- [ ] **聚焦环防裁切**：滚动/裁切容器内输入类控件保留 `>=4px` 内边距或 `p-1 -m-1`。',
          '- [ ] **动态内容防抖动**：切换数据保持定高容器与占位数据，不闪烁清空。'
        ]
      : [
          '- [ ] 页面布局层次清晰，空态/加载态/错误态提示完整。',
          '- [ ] 键盘聚焦、表单提交与操作反馈清晰一致。'
        ]),
    '',
    '## 4. 自动化回归命令',
    '```bash',
    'pnpm run typecheck',
    'pnpm run lint',
    'pnpm run test',
    '```'
  ]

  return lines.join('\n')
}

function buildArchiveMarkdown(params: {
  spec: SpecPackageRecord
  project: ProjectRecord
  milestone: ProjectMilestoneRecord | null
  workItems: WorkItemRecord[]
  signoffs: SpecRoleSignoff[]
  archivedAt: number
}): string {
  const { spec, project, milestone, workItems, signoffs, archivedAt } = params
  const total = workItems.length
  const doneCount = workItems.filter((w) => w.status === 'done').length
  const inProgressCount = workItems.filter(
    (w) => w.status === 'in_progress' || w.status === 'in_review'
  ).length
  const blockedCount = workItems.filter((w) => w.status === 'blocked').length
  const rate = total > 0 ? Math.round((doneCount / total) * 100) : 100

  const lines: string[] = [
    `# [${spec.code}] ${spec.title} — 需求归档总结`,
    '',
    `- **项目**：${project.name}`,
    `- **需求包编号**：\`${spec.code}\``,
    `- **关联里程碑**：${milestone ? `\`${milestone.code}\` ${milestone.title}` : '无'}`,
    `- **归档日期**：${formatIsoDate(archivedAt)}`,
    `- **任务完成率**：${doneCount}/${total}（${rate}%）`,
    '',
    '## 1. 需求概览',
    spec.summary.trim() || '（未填写需求摘要）'
  ]

  if (spec.specMd.trim()) {
    lines.push('', '## 2. 规格要点摘录', truncateExcerpt(spec.specMd, 1600))
  }

  lines.push(
    '',
    '## 3. 关联任务完成统计',
    `- 总任务数：${total}`,
    `- 已完成：${doneCount}`,
    `- 进行中/待验收：${inProgressCount}`,
    `- 阻塞：${blockedCount}`
  )

  if (workItems.length > 0) {
    lines.push('', '| 编号 | 状态 | 优先级 | 标题 |', '| --- | --- | --- | --- |')
    for (const item of workItems) {
      const safeTitle = item.title.replaceAll('|', '\\|')
      lines.push(
        `| \`${item.code}\` | \`${item.status}\` | \`${item.priority.toUpperCase()}\` | ${safeTitle} |`
      )
    }
  }

  lines.push('', '## 4. 角色签收记录')
  if (signoffs.length > 0) {
    lines.push('', '| 角色 | 阶段 | 状态 | 评审人 | 备注 |', '| --- | --- | --- | --- | --- |')
    for (const s of signoffs) {
      const safeComment = (s.comment || '—').replaceAll('|', '\\|')
      const safeReviewer = (s.reviewerName || '—').replaceAll('|', '\\|')
      lines.push(
        `| ${s.roleName} | \`${s.stage}\` | \`${s.status}\` | ${safeReviewer} | ${safeComment} |`
      )
    }
  } else {
    lines.push('- 暂无角色签收记录。')
  }

  return lines.join('\n')
}

export class PmWorkflowService {
  private readonly engine: PmWorkflowEngine
  private readonly listTeamRoleConfigs?: (projectId: string) => TeamRoleConfig[]
  private readonly onPmEvent: (event: PmSyncEvent) => void
  private readonly onWorkEvent: (event: WorkSyncEvent) => void

  constructor(options: PmWorkflowServiceOptions) {
    this.engine = options.engine
    this.listTeamRoleConfigs = options.listTeamRoleConfigs
    this.onPmEvent = options.onPmEvent
    this.onWorkEvent = options.onWorkEvent
  }

  async generateSpecPackageDocs(
    input: PmGenerateSpecPackInput
  ): Promise<PmGenerateSpecPackResult> {
    const spec = this.engine.getSpecPackage(input.specPackageId)
    if (!spec) {
      throw new Error(`Spec package not found: ${input.specPackageId}`)
    }
    const project = this.engine.getProject(spec.projectId)
    if (!project) {
      throw new Error(`Project not found: ${spec.projectId}`)
    }

    const milestone = spec.milestoneId ? this.engine.getMilestone(spec.milestoneId) : null
    const roles = this.engine.listProjectRoles(project.id)
    const agentsGuide = await readProjectAgentsGuide(project.rootPath)

    const requestedTargets =
      input.targets && input.targets.length > 0 ? input.targets : (['spec', 'plan', 'test'] as const)
    const targetSet = new Set<'spec' | 'plan' | 'test'>(requestedTargets)

    const patch: UpdateSpecPackagePatch = {}
    const generatedNames: string[] = []

    if (targetSet.has('spec')) {
      patch.specMd = buildSpecMarkdown({
        spec,
        project,
        milestone,
        roles,
        agentsGuide,
        extraInstruction: input.extraInstruction
      })
      generatedNames.push('Spec')
    }
    if (targetSet.has('plan')) {
      patch.planMd = buildPlanMarkdown({
        spec,
        project,
        milestone,
        extraInstruction: input.extraInstruction
      })
      generatedNames.push('Plan')
    }
    if (targetSet.has('test')) {
      patch.testMd = buildTestMarkdown({
        spec,
        project,
        agentsGuide
      })
      generatedNames.push('Test')
    }

    if (spec.stage === 'proposal' && generatedNames.length > 0) {
      patch.stage = 'spec'
    }

    let updated = this.engine.updateSpecPackage(spec.id, patch) ?? spec

    if (input.useAgent) {
      try {
        let resolvedProvider = input.provider
        let resolvedModelId = input.modelId
        let resolvedEffort = input.effort
        if (resolvedProvider === undefined) {
          const pref = this.engine.getEffectiveProjectPreference?.(project.id) ?? null
          const appSettings = this.engine.getAppSettings?.()
          const defaultProvider = pref?.provider ?? appSettings?.defaultProvider
          const targetSlot: TeamRoleSlot =
            requestedTargets.length === 1 && requestedTargets[0] === 'test'
              ? 'tester'
              : 'coordinator'
          const effectiveRoles = resolveEffectiveRolesForProject({
            roles,
            roleConfigs: this.listTeamRoleConfigs?.(project.id) ?? [],
            defaultProvider,
            projectPref: pref
          })
          const matchedRole =
            effectiveRoles.find(
              (r) =>
                r.enabled &&
                r.enabledForTeam &&
                r.assigneeType === 'bot' &&
                r.teamSlot === targetSlot
            ) ??
            effectiveRoles.find(
              (r) => r.enabled && r.assigneeType === 'bot' && r.teamSlot === targetSlot
            )
          if (matchedRole) {
            resolvedProvider = matchedRole.provider
            resolvedModelId = matchedRole.modelId
            resolvedEffort = matchedRole.effort
          } else {
            resolvedProvider = pref?.provider ?? appSettings?.defaultProvider
            resolvedModelId = pref?.modelId ?? null
            resolvedEffort = pref?.effort ?? null
          }
        }

        let thread = updated.activeThreadId ? this.engine.getThread(updated.activeThreadId) : null
        if (!thread) {
          thread = this.engine.createThread({
            projectId: project.id,
            title: `Spec · ${updated.code} ${updated.title}`,
            provider: resolvedProvider,
            modelId: resolvedModelId ?? null,
            effort: resolvedEffort ?? null,
            threadKind: 'spec'
          })
        }

        const promptLines = [
          `请为项目「${project.name}」的需求包 [${updated.code}] ${updated.title} 深度完善以下规范文档：${generatedNames.join(' / ')}。`,
          '',
          `需求摘要：${updated.summary || '（暂无）'}`,
          ...(milestone ? [`关联里程碑：${milestone.code} ${milestone.title}`] : []),
          ...(input.extraInstruction?.trim()
            ? ['', `补充要求：${input.extraInstruction.trim()}`]
            : []),
          ...(agentsGuide ? ['', '项目 AGENTS.md 规范约束：', agentsGuide] : []),
          '',
          '请输出可直接落盘的 Markdown 内容：',
          '- Spec 包含业务目标、范围边界、数据模型、页面交互与验收标准；',
          '- Plan 包含 `### T-01 [P1] [module] ...` 与 `- [ ] ...` 可勾选清单（兼容计划导入器）；',
          '- Test 包含正常路径、边界异常与 UI 检查门。'
        ]

        await this.engine.sendTurn({
          threadId: thread.id,
          text: promptLines.join('\n'),
          provider: resolvedProvider,
          modelId: resolvedModelId,
          effort: resolvedEffort,
          persistPreference: false
        })

        updated =
          this.engine.updateSpecPackage(updated.id, { activeThreadId: thread.id }) ?? updated
        this.onPmEvent({ type: 'spec.updated', projectId: updated.projectId, specPackage: updated })
        return {
          specPackage: updated,
          mode: 'agent',
          threadId: thread.id,
          summary: `已生成 ${generatedNames.join(' / ')} 初始脚手架并启动 Agent 深度完善线程。`
        }
      } catch {
        // Provider unavailable or thread busy — fall back cleanly to deterministic template output
      }
    }

    this.onPmEvent({ type: 'spec.updated', projectId: updated.projectId, specPackage: updated })
    return {
      specPackage: updated,
      mode: 'template',
      threadId: updated.activeThreadId,
      summary: `已基于项目上下文${agentsGuide ? '与 AGENTS.md 规范' : ''}生成 ${generatedNames.join(' / ')} 文档。`
    }
  }

  async decomposeSpecPackage(
    input: PmDecomposeSpecPackInput
  ): Promise<PmDecomposeSpecPackResult> {
    const spec = this.engine.getSpecPackage(input.specPackageId)
    if (!spec) {
      throw new Error(`Spec package not found: ${input.specPackageId}`)
    }

    if (!spec.planMd.trim()) {
      return {
        specPackage: spec,
        createdWorkItems: [],
        skippedCount: 0
      }
    }

    const parsedDoc = parsePlanMarkdown(spec.planMd)
    let tasksToCreate: Array<{
      title: string
      descriptionMd: string
      acceptanceMd: string
      status: WorkItemStatus
      priority: WorkItemPriority
      moduleTag: string
      steps: Array<{ title: string; isDone: boolean; sourceLine: number }>
    }> = parsedDoc.tasks.map((task) => ({
      title: task.title,
      descriptionMd: task.descriptionMd,
      acceptanceMd: task.acceptanceMd,
      status: task.status,
      priority: task.priority,
      moduleTag: task.moduleTag,
      steps: task.steps.map((step) => ({
        title: step.title,
        isDone: step.isDone,
        sourceLine: step.sourceLine
      }))
    }))

    if (tasksToCreate.length === 0) {
      const checkboxes = extractMarkdownCheckboxes(spec.planMd)
      tasksToCreate = checkboxes.map((cb) => ({
        title: cb.title,
        descriptionMd: cb.heading ? `来源章节：${cb.heading}` : '',
        acceptanceMd: '',
        status: cb.isDone ? 'done' : cb.isInProgress ? 'in_progress' : 'todo',
        priority: 'p2',
        moduleTag: '',
        steps: []
      }))
    }

    let existingItems = this.engine.listWorkItems(spec.projectId, { specPackageId: spec.id })
    if (input.replaceExisting && existingItems.length > 0) {
      for (const item of existingItems) {
        this.engine.deleteWorkItem(item.id)
        this.onWorkEvent({
          type: 'workItem.deleted',
          projectId: spec.projectId,
          workItemId: item.id
        })
      }
      existingItems = []
    }

    const existingTitleKeys = new Set<string>()
    for (const item of existingItems) {
      const key = normalizeTitleForMatch(item.title) || item.title.trim().toLowerCase()
      if (key) existingTitleKeys.add(key)
    }

    const roles = this.engine.listProjectRoles(spec.projectId)
    const createdWorkItems: WorkItemRecord[] = []
    let skippedCount = 0

    for (const task of tasksToCreate) {
      const title = task.title.trim()
      if (!title) continue
      const titleKey = normalizeTitleForMatch(title) || title.toLowerCase()
      if (existingTitleKeys.has(titleKey)) {
        skippedCount += 1
        continue
      }

      const assigneeRoleId = inferRoleIdForTask(roles, task.moduleTag, title)
      const created = this.engine.createWorkItem({
        projectId: spec.projectId,
        planId: spec.planId,
        milestoneId: spec.milestoneId,
        specPackageId: spec.id,
        assigneeRoleId,
        kind: inferWorkItemKind(title, task.moduleTag),
        title,
        descriptionMd: task.descriptionMd,
        acceptanceMd: task.acceptanceMd,
        status: task.status,
        priority: task.priority,
        moduleTag: task.moduleTag
      })

      for (const step of task.steps) {
        this.engine.createWorkItemStep({
          workItemId: created.id,
          title: step.title,
          isDone: step.isDone,
          sourceMarker: 'manual',
          sourceLine: step.sourceLine
        })
      }

      const fullItem = this.engine.getWorkItem(created.id) ?? created
      existingTitleKeys.add(titleKey)
      createdWorkItems.push(fullItem)
      this.onWorkEvent({
        type: 'workItem.updated',
        projectId: spec.projectId,
        workItem: fullItem
      })
    }

    let latestSpec = spec
    if (createdWorkItems.length > 0 && EARLY_STAGES.has(spec.stage)) {
      latestSpec = this.engine.updateSpecPackage(spec.id, { stage: 'implementing' }) ?? spec
    }

    this.onPmEvent({
      type: 'spec.updated',
      projectId: latestSpec.projectId,
      specPackage: latestSpec
    })

    return {
      specPackage: latestSpec,
      createdWorkItems,
      skippedCount
    }
  }

  signoffSpecPackage(input: PmSignoffSpecPackInput): SpecPackageRecord | null {
    const spec = this.engine.getSpecPackage(input.specPackageId)
    if (!spec) return null

    const role = this.engine.getProjectRole(input.roleId)
    const stage: SpecPackageStage = input.stage ?? spec.stage
    const signoffs = parseRoleSignoffs(spec.roleSignoffsJson)

    const nextEntry: SpecRoleSignoff = {
      roleId: role ? role.id : input.roleId,
      roleKey: role ? role.roleKey : input.roleId,
      roleName: role ? role.name : input.reviewerName?.trim() || input.roleId,
      stage,
      status: input.status,
      reviewerName: input.reviewerName?.trim() || role?.assigneeName || role?.name || '审核人',
      reviewerType: role?.assigneeType ?? 'human',
      comment: input.comment?.trim() ?? '',
      updatedAt: Date.now()
    }

    const matchIndex = signoffs.findIndex(
      (entry) => entry.roleId === nextEntry.roleId && entry.stage === nextEntry.stage
    )
    if (matchIndex >= 0) {
      signoffs[matchIndex] = nextEntry
    } else {
      signoffs.push(nextEntry)
    }

    const updated = this.engine.updateSpecPackage(spec.id, {
      roleSignoffsJson: JSON.stringify(signoffs)
    })
    if (updated) {
      this.onPmEvent({
        type: 'spec.updated',
        projectId: updated.projectId,
        specPackage: updated
      })
    }
    return updated
  }

  async archiveSpecPackage(input: PmArchiveSpecPackInput): Promise<PmArchiveSpecPackResult> {
    const spec = this.engine.getSpecPackage(input.specPackageId)
    if (!spec) {
      throw new Error(`Spec package not found: ${input.specPackageId}`)
    }
    const project = this.engine.getProject(spec.projectId)
    if (!project) {
      throw new Error(`Project not found: ${spec.projectId}`)
    }

    const archivedAt = Date.now()
    const milestone = spec.milestoneId ? this.engine.getMilestone(spec.milestoneId) : null
    const workItems = this.engine.listWorkItems(spec.projectId, { specPackageId: spec.id })
    const signoffs = parseRoleSignoffs(spec.roleSignoffsJson)

    const archiveMd =
      input.archiveMd && input.archiveMd.trim().length > 0
        ? input.archiveMd.trim()
        : buildArchiveMarkdown({
            spec,
            project,
            milestone,
            workItems,
            signoffs,
            archivedAt
          })

    let archivePath: string | null = null
    if (input.writeToDisk !== false) {
      const slug = slugifyCodeAndTitle(spec.code, spec.title)
      const relPath = `docs/archives/${slug}.md`
      const absPath = resolveInRepo(project.rootPath, relPath)
      await mkdir(dirname(absPath), { recursive: true })
      await writeFile(absPath, `${archiveMd}\n`, 'utf8')
      archivePath = relPath
    }

    const updated =
      this.engine.updateSpecPackage(spec.id, {
        stage: 'archived',
        archiveMd,
        archivedAt
      }) ?? spec

    this.onPmEvent({
      type: 'spec.updated',
      projectId: updated.projectId,
      specPackage: updated
    })

    return {
      specPackage: updated,
      archivePath
    }
  }
}
