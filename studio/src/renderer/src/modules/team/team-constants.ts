import type { EffortLevel, WorkItemKind } from '@aidevlib/agent-chat-engine'
import type {
  TeamApprovalPolicy,
  TeamBoardMessage,
  TeamCapabilityTag,
  TeamCostProfile,
  TeamExecutionMode,
  TeamRoleSlot,
  TeamRunStatus,
  TeamStepStatus,
  TeamTokenUsage
} from '../../../../shared/ipc-contract'

export const TEAM_COST_PROFILE_META: Readonly<
  Record<TeamCostProfile, { label: string; shortLabel: string; hint: string; pillClass: string }>
> = {
  eco: {
    label: '省流 Eco',
    shortLabel: '省流 Eco',
    hint: '强脑一次出蓝图 → 低档推理按图改码 → 零 Token 本地门禁通过后自动跳过重复 AI 复核（省 60%+ Token）',
    pillClass: 'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
  },
  balanced: {
    label: '均衡 Balanced',
    shortLabel: '均衡',
    hint: '强脑出蓝图与契约 → 中档执行 → 本地 0-Token 门禁先验拦截报错，全绿后再做轻量 Diff 审查（推荐）',
    pillClass: 'bg-[var(--surface-pill)] text-[var(--text-secondary)]'
  },
  max: {
    label: '顶配 Max',
    shortLabel: '顶配 Max',
    hint: '全链路高推理强度 + 本地门禁 + 完整独立审查，适合核心架构重构',
    pillClass: 'bg-violet-500/12 text-violet-700 dark:bg-violet-500/20 dark:text-violet-300'
  }
}

export const TEAM_TOKEN_BUDGET_OPTIONS: readonly { value: number | null; label: string }[] = [
  { value: null, label: '不限预算' },
  { value: 100_000, label: '100k tokens' },
  { value: 300_000, label: '300k tokens' },
  { value: 500_000, label: '500k tokens' }
]

export const TEAM_EXECUTION_MODE_META: Readonly<
  Record<TeamExecutionMode, { label: string; shortLabel: string; hint: string; pillClass: string }>
> = {
  confirm: {
    label: '确认后启动',
    shortLabel: '确认启动',
    hint: '先生成动态计划，审阅或微调各工种 CLI/模型后再点击 Run 启动',
    pillClass: 'bg-[var(--surface-pill)] text-[var(--text-secondary)]'
  },
  auto: {
    label: '全自动 Auto',
    shortLabel: '全自动 Auto',
    hint: '规划完成后自动启动多 CLI 协同、联调提问与验收打回闭环，遇授权或手动步骤时暂停',
    pillClass: 'bg-sky-500/12 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300'
  }
}

export const TEAM_CAPABILITY_LABELS: Readonly<Record<TeamCapabilityTag, string>> = {
  planning: '架构规划',
  frontend: '前端界面',
  backend: '后端服务',
  fullstack: '全栈研发',
  testing: '测试验收',
  review: '代码审查',
  docs: '文档规范',
  research: '调研分析'
}

export const TEAM_RUN_STATUS_META: Readonly<
  Record<
    TeamRunStatus,
    { label: string; pillClass: string; isActive: boolean; needsAttention: boolean }
  >
> = {
  planning: {
    label: '规划中…',
    pillClass: 'bg-blue-500/10 text-blue-700 dark:bg-blue-500/18 dark:text-blue-300',
    isActive: true,
    needsAttention: false
  },
  awaiting_run: {
    label: '待确认启动',
    pillClass: 'bg-violet-500/10 text-violet-700 dark:bg-violet-500/18 dark:text-violet-300',
    isActive: false,
    needsAttention: false
  },
  running: {
    label: '协同执行中',
    pillClass: 'bg-blue-500/10 text-blue-700 dark:bg-blue-500/18 dark:text-blue-300',
    isActive: true,
    needsAttention: false
  },
  awaiting_approval: {
    label: '待授权操作',
    pillClass: 'bg-amber-500/14 text-amber-700 dark:bg-amber-500/22 dark:text-amber-300',
    isActive: true,
    needsAttention: true
  },
  awaiting_manual: {
    label: '待手动确认',
    pillClass: 'bg-amber-500/14 text-amber-700 dark:bg-amber-500/22 dark:text-amber-300',
    isActive: true,
    needsAttention: true
  },
  completed: {
    label: '已完成并归档',
    pillClass: 'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300',
    isActive: false,
    needsAttention: false
  },
  failed: {
    label: '执行失败',
    pillClass: 'bg-rose-500/12 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300',
    isActive: false,
    needsAttention: false
  },
  cancelled: {
    label: '已停止',
    pillClass: 'bg-[var(--surface-pill)] text-[var(--text-secondary)]',
    isActive: false,
    needsAttention: false
  }
}

export const TEAM_STEP_STATUS_META: Readonly<
  Record<TeamStepStatus, { label: string; textClass: string }>
> = {
  pending: { label: '待执行', textClass: 'text-[var(--text-tertiary)]' },
  queued: { label: '排队中', textClass: 'text-[var(--text-secondary)]' },
  running: { label: '执行中', textClass: 'text-blue-600 dark:text-blue-400' },
  awaiting_approval: { label: '待授权', textClass: 'text-amber-600 dark:text-amber-400' },
  awaiting_manual: { label: '待手动操作', textClass: 'text-amber-600 dark:text-amber-400' },
  completed: { label: '已完成', textClass: 'text-emerald-600 dark:text-emerald-400' },
  failed: { label: '失败', textClass: 'text-rose-600 dark:text-rose-400' },
  skipped: { label: '已跳过', textClass: 'text-[var(--text-tertiary)]' }
}

export const TEAM_ROLE_SLOT_META: Readonly<
  Record<TeamRoleSlot, { label: string; shortLabel: string; hint: string }>
> = {
  coordinator: {
    label: '规划总控 (Coordinator)',
    shortLabel: '规划总控',
    hint: '只读分析仓库，拆解互斥文件步骤，不直接修改代码'
  },
  implementer: {
    label: '研发实施 (Implementer)',
    shortLabel: '研发实施',
    hint: '在限定目录内并行实施功能开发或缺陷修复'
  },
  reviewer: {
    label: '代码审查 (Reviewer)',
    shortLabel: '代码审查',
    hint: '审查架构规范、边界风险与代码质量'
  },
  tester: {
    label: '测试验收 (Tester)',
    shortLabel: '测试验收',
    hint: '执行类型检查、单元测试、构建与端到端回归验收'
  }
}

export const TEAM_ROLE_SLOT_ORDER: readonly TeamRoleSlot[] = [
  'coordinator',
  'implementer',
  'reviewer',
  'tester'
]

export const TEAM_APPROVAL_POLICY_META: Readonly<
  Record<TeamApprovalPolicy, { label: string; hint: string }>
> = {
  gate_high_risk: {
    label: '高危/外部操作需授权（推荐）',
    hint: '普通读写流畅执行，CLI 触发审批或手动步骤时暂停并展示详情'
  },
  manual_start: {
    label: '步骤启动前均需人工确认',
    hint: '最严格模式，每次执行或 CLI 请求授权均需人工点击批准'
  },
  auto: {
    label: '工作区内自动放行',
    hint: '仅在明确标记为手动步骤时暂停等待人工操作'
  }
}

export const TEAM_EFFORT_OPTIONS: readonly { value: EffortLevel; label: string }[] = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'XHigh' }
]

export const WORK_ITEM_KIND_TEAM_META: Readonly<
  Record<WorkItemKind, { label: string; pillClass: string }>
> = {
  bug: {
    label: 'Bug 修复',
    pillClass: 'bg-rose-500/10 text-rose-700 dark:bg-rose-500/18 dark:text-rose-300'
  },
  feature: {
    label: '需求交付',
    pillClass: 'bg-blue-500/10 text-blue-700 dark:bg-blue-500/18 dark:text-blue-300'
  },
  task: {
    label: '任务优化',
    pillClass: 'bg-[var(--surface-pill)] text-[var(--text-secondary)]'
  }
}

export const BOARD_MESSAGE_KIND_LABELS: Readonly<
  Record<TeamBoardMessage['kind'], { label: string; pillClass: string }>
> = {
  plan: {
    label: '计划',
    pillClass: 'bg-violet-500/10 text-violet-700 dark:bg-violet-500/18 dark:text-violet-300'
  },
  brief: {
    label: '派单',
    pillClass: 'bg-blue-500/10 text-blue-700 dark:bg-blue-500/18 dark:text-blue-300'
  },
  update: {
    label: '进展',
    pillClass: 'bg-[var(--surface-pill)] text-[var(--text-secondary)]'
  },
  done: {
    label: '完成',
    pillClass: 'bg-emerald-500/10 text-emerald-700 dark:bg-emerald-500/18 dark:text-emerald-300'
  },
  review: {
    label: '验收',
    pillClass: 'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
  },
  ask: {
    label: '联调提问',
    pillClass: 'bg-sky-500/12 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300'
  },
  reject: {
    label: '打回修复',
    pillClass: 'bg-rose-500/12 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
  },
  gate: {
    label: '0-Token 门禁',
    pillClass: 'bg-teal-500/12 text-teal-700 dark:bg-teal-500/20 dark:text-teal-300'
  },
  approval: {
    label: '授权',
    pillClass: 'bg-amber-500/12 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
  },
  manual: {
    label: '人工',
    pillClass: 'bg-amber-500/12 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
  },
  blocked: {
    label: '阻断',
    pillClass: 'bg-rose-500/12 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
  },
  heal: {
    label: '主控自愈',
    pillClass: 'bg-sky-500/12 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300'
  },
  error: {
    label: '异常',
    pillClass: 'bg-rose-500/12 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
  },
  delivery: {
    label: '交付',
    pillClass: 'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
  }
}

export function formatDurationShort(ms: number | null | undefined): string {
  if (!ms || ms < 0) return '—'
  const sec = Math.round(ms / 1000)
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  if (min < 60) return rem > 0 ? `${min}m ${rem}s` : `${min}m`
  const hr = Math.floor(min / 60)
  const remMin = min % 60
  return remMin > 0 ? `${hr}h ${remMin}m` : `${hr}h`
}

export function formatShortDateTime(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number): string => String(n).padStart(2, '0')
  const now = new Date()
  const sameYear = d.getFullYear() === now.getFullYear()
  const datePart = sameYear
    ? `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  return `${datePart} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function formatShortModel(modelId: string | null | undefined): string {
  if (!modelId) return '默认模型'
  return modelId.replace(/^models\//, '')
}

export function formatTokenCount(tokens: number | null | undefined): string {
  if (!tokens || tokens <= 0) return '0'
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`
  return String(Math.round(tokens))
}

export function formatCacheHitRate(usage: TeamTokenUsage | null | undefined): string | null {
  if (!usage || usage.inputTokens <= 0 || usage.cachedInputTokens <= 0) return null
  const pct = Math.min(99, Math.round((usage.cachedInputTokens / usage.inputTokens) * 100))
  return pct > 0 ? `${pct}% 缓存` : null
}
