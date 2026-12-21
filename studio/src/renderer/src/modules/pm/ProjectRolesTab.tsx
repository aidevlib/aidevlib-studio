import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Coins,
  Eye,
  Leaf,
  Loader2,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Play,
  Plus,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  User,
  Users,
  X,
  Zap
} from 'lucide-react'
import type {
  BotRecord,
  EffortLevel,
  ProjectRecord,
  ProjectRoleAssigneeType,
  ProjectRoleRecord,
  ProviderId,
  SpecPackageStage
} from '@aidevlib/agent-chat-engine'
import type {
  GuidedPlannerRole,
  TeamApprovalPolicy,
  TeamCostProfile,
  TeamExecutionMode,
  TeamPlanStorageMode,
  TeamRoleConfig,
  TeamRoleSlot
} from '@shared/ipc-contract'
import { usePmStore } from '@/store/pm-store'
import { useTeamStore } from '@/store/team-store'
import { useWorkbenchStore } from '@/store/workbench-store'
import {
  ContextualAiCopilotPanel,
  type CopilotQuickPrompt,
  type CopilotTriggerPrompt
} from '@/components/ai/ContextualAiCopilotPanel'
import {
  COPILOT_PATCH_FENCE_TAGS,
  type RolePatchPayload,
  parseRolePatch,
  summarizeRolePatch
} from '@/components/ai/copilot-patches'
import { ModelPickerPopover } from '@/components/composer/ModelPickerPopover'
import { EffortSlider, STANDARD_EFFORT_OPTIONS } from '@/components/composer/EffortSlider'
import { StreamingMarkdown } from '@/components/markdown/StreamingMarkdown'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  Sheet,
  SheetBackdrop,
  SheetBody,
  SheetClose,
  SheetFooter,
  SheetHeader,
  SheetPopup,
  SheetPortal,
  SheetSection,
  SheetTitle
} from '@/components/ui/sheet'
import { Tabs, TabsList, TabsTab } from '@/components/ui/tabs'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/menu'
import { showToast } from '@/components/ui/toast'
import { useZoneFeedback } from '@/lib/useZoneFeedback'
import { cn } from '@/lib/cn'
import {
  TEAM_APPROVAL_POLICY_META,
  TEAM_COST_PROFILE_META,
  TEAM_EXECUTION_MODE_META,
  TEAM_ROLE_SLOT_META,
  TEAM_ROLE_SLOT_ORDER,
  TEAM_TOKEN_BUDGET_OPTIONS
} from '@/modules/team/team-constants'
import { RoleAvatar } from './RoleAvatar'
import { SPEC_STAGE_META, SPEC_STAGE_ORDER, parseStageGates } from './pm-constants'

export interface ProjectRolesTabProps {
  scopeProjectId: string | null
  projects: readonly ProjectRecord[]
  createRoleTriggerNonce?: number
  onSelectProjectScope: (projectId: string) => void
  onOpenBotsTab: () => void
  onOpenThread?: (threadId: string) => void
  onStartTeamChat?: () => void
}

const EFFORT_SHORT_LABELS: Readonly<Record<EffortLevel, string>> = {
  low: 'Low',
  medium: 'Med',
  high: 'High',
  xhigh: 'XHigh'
}

const ROLE_QUICK_PROMPTS: CopilotQuickPrompt[] = [
  {
    label: '完善角色职责与审查清单',
    prompt:
      '请结合当前工程角色定位与研发规范，为这个角色编写结构清晰、可落地的职责说明书与检查清单（responsibilitiesMd），输出 role-patch。',
    description: '补充具体交付物、检查清单与边界'
  },
  {
    label: '优化与相邻角色的职责边界',
    prompt:
      '请对照本工程现有的其他协作角色，厘清当前角色与上下游角色的交接界面与不越权范围，输出 role-patch。',
    description: '消除多角色重叠与责任盲区'
  },
  {
    label: '生成贴合本仓库规范的协作指引',
    prompt:
      '请结合当前工程的 AGENTS.md 和代码架构，为该角色制定可直接用于 /team 协同的专项质量红线清单，输出 role-patch。',
    description: '让 AI 执行严格对齐仓库红线'
  }
]

const ROLE_RESPONSIBILITIES_PLACEHOLDER = `## 核心职责
- 明确该角色在 /team 多角色协同中的核心产出与代码职责

## 质量检查清单
- [ ] 核对接口契约、类型安全与边界错误处理
- [ ] 确保改动符合当前仓库设计规范与测试要求`

interface TriadProjectAdaptRowProps {
  projectId: string
  allowPrefixes: string[]
  timeoutSec: number
  leadPostEditInstruction: string | null
  finalGateCommands: string[]
  mergeSameCapabilityInEco: boolean
  onSaved: (message: string) => void
  onError: (message: string) => void
}

/** D15/D16: project-level adaptation for triad autoloop (verify command allowlist & lead post-edit step). */
function TriadProjectAdaptRow({
  projectId,
  allowPrefixes,
  timeoutSec,
  leadPostEditInstruction,
  finalGateCommands,
  mergeSameCapabilityInEco,
  onSaved,
  onError
}: TriadProjectAdaptRowProps): React.JSX.Element {
  const updateTeamProjectSettings = useTeamStore((s) => s.updateTeamProjectSettings)
  const [expanded, setExpanded] = useState(false)
  const [prefixDraft, setPrefixDraft] = useState(allowPrefixes.join('\n'))
  const [timeoutDraft, setTimeoutDraft] = useState(String(timeoutSec))
  const [instructionDraft, setInstructionDraft] = useState(leadPostEditInstruction ?? '')
  const [finalGateDraft, setFinalGateDraft] = useState(finalGateCommands.join('\n'))
  const [mergeEcoDraft, setMergeEcoDraft] = useState(mergeSameCapabilityInEco)
  const [saving, setSaving] = useState(false)

  const summary = [
    allowPrefixes.length > 0 ? `放行前缀 ${allowPrefixes.length} 项` : '未放行额外命令',
    finalGateCommands.length > 0 ? `全量门禁 ${finalGateCommands.length} 条` : '未配置全量门禁',
    mergeSameCapabilityInEco ? 'Eco 自动合并同能力步' : 'Eco 不合并',
    `超时 ${timeoutSec}s`,
    leadPostEditInstruction ? '已配置主控附加指令' : '无主控附加指令'
  ].join(' · ')

  const handleSave = async (): Promise<void> => {
    if (saving) return
    setSaving(true)
    try {
      const parsedTimeout = Number(timeoutDraft)
      await updateTeamProjectSettings({
        projectId,
        verifyCommandAllowPrefixes: prefixDraft
          .split('\n')
          .map((line) => line.replace(/^\s+/, ''))
          .filter((line) => line.trim().length > 0),
        verifyCommandTimeoutSec: Number.isFinite(parsedTimeout) ? parsedTimeout : timeoutSec,
        leadPostEditInstruction: instructionDraft.trim() || null,
        finalGateCommands: finalGateDraft
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line.length > 0),
        mergeSameCapabilityInEco: mergeEcoDraft
      })
      onSaved('已保存三件套闭环与门禁分层设置')
    } catch (err) {
      onError(err instanceof Error ? err.message : '保存项目适配设置失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="py-3">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
      >
        <div className="min-w-0 flex-1">
          <div className="text-xs font-medium text-[var(--text-primary)]">三件套闭环 · 项目适配</div>
          <p className="mt-0.5 text-[11.5px] text-[var(--text-tertiary)]">{summary}</p>
        </div>
        {expanded ? (
          <ChevronDown className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
        ) : (
          <ChevronRight className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
        )}
      </button>
      {expanded && (
        <div className="-m-1 mt-2 grid grid-cols-1 gap-3 p-1 md:grid-cols-[1fr_140px]">
          <label className="block space-y-1 text-xs">
            <span className="block text-[11px] text-[var(--text-tertiary)]">
              验证命令放行前缀（一行一个，如 <code className="font-mono">mvn </code>）：从任务「完成标志」里提取的命令匹配这些前缀即由本地 0-Token 门禁执行；危险字符与命令始终拦截。
            </span>
            <textarea
              value={prefixDraft}
              onChange={(e) => setPrefixDraft(e.target.value)}
              rows={3}
              placeholder={'mvn \npython3 tools/quality/'}
              className="w-full resize-none rounded-lg bg-[var(--surface-hover)] px-2.5 py-2 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
            />
          </label>
          <label className="block space-y-1 text-xs">
            <span className="block text-[11px] text-[var(--text-tertiary)]">单条命令超时（秒，30–1800）</span>
            <input
              type="number"
              min={30}
              max={1800}
              value={timeoutDraft}
              onChange={(e) => setTimeoutDraft(e.target.value)}
              className="h-8 w-full rounded-lg bg-[var(--surface-hover)] px-2.5 text-xs text-[var(--text-primary)] tabular-nums focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
            />
          </label>
          <label className="block space-y-1 text-xs md:col-span-2">
            <span className="block text-[11px] text-[var(--text-tertiary)]">
              主控修订附加指令（追加到主控自愈 / 补丁 / 修订与主控静态任务的提示词中，可用 {'{specPath}'} {'{implPath}'} {'{acceptPath}'}）
            </span>
            <textarea
              value={instructionDraft}
              onChange={(e) => setInstructionDraft(e.target.value.slice(0, 600))}
              rows={3}
              placeholder="修订三件套后执行 python3 .agents/skills/plan-writing/scripts/check_plan.py --freeze {specPath}，ERROR 清零后再输出 [done]"
              className="w-full resize-none rounded-lg bg-[var(--surface-hover)] px-2.5 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
            />
          </label>
          <label className="block space-y-1 text-xs md:col-span-2">
            <span className="block text-[11px] text-[var(--text-tertiary)]">
              仓库级全量门禁命令（一行一条，如 <code className="font-mono">bash dxaiflow-platform/tools/quality/run-all.sh</code>）：仅由最终验收步执行一次，实施步禁止运行
            </span>
            <textarea
              value={finalGateDraft}
              onChange={(e) => setFinalGateDraft(e.target.value)}
              rows={2}
              placeholder={
                'bash dxaiflow-platform/tools/quality/run-all.sh\nmvn -f dxaiflow-platform/pom.xml clean verify -DskipTests'
              }
              className="w-full resize-none rounded-lg bg-[var(--surface-hover)] px-2.5 py-2 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
            />
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text-secondary)] md:col-span-2">
            <input
              type="checkbox"
              checked={mergeEcoDraft}
              onChange={(e) => setMergeEcoDraft(e.target.checked)}
              className="size-3.5 rounded accent-[var(--accent)]"
            />
            <span>省流 Eco 自动合并同能力实施步（如多段 backend 合并为一个步骤，减少冷启动与返工）</span>
          </label>
          <div className="flex items-center justify-end md:col-span-2">
            <Button variant="soft" size="sm" disabled={saving} onClick={() => void handleSave()}>
              {saving ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
              <span>保存</span>
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

const EMPTY_PREFIXES: string[] = []

function slugifyRoleKey(name: string): string {
  const ascii = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
  if (ascii) return ascii
  return `role_${Date.now().toString(36).slice(-5)}`
}

/** Role keys of the default /team preset (主控 / 实施 / 测试); kept in sync with applyDefaultTeamPreset. */
const DEFAULT_TEAM_ROLE_KEYS: ReadonlySet<string> = new Set(['lead', 'implementer', 'tester'])

function inferLocalTeamSlot(roleKey: string, name: string): TeamRoleSlot {
  const hay = `${roleKey} ${name}`.toLowerCase()
  if (/coord|master|architect|lead|pm|product|主控|规划|架构|总控|产品/.test(hay)) return 'coordinator'
  if (/review|audit|审查|审核|安全/.test(hay)) return 'reviewer'
  if (/test|qa|verify|验收|测试/.test(hay)) return 'tester'
  return 'implementer'
}

function extractShortRoleSummary(md: string, fallbackSlot: TeamRoleSlot): string {
  const lines = md
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^#{1,6}\s*/, '')
        .replace(/^[-*•]\s*(\[[ xX]\]\s*)?/, '')
        .trim()
    )
    .filter((line) => line.length > 0 && !/^核心职责$|^阶段审查|^质量检查/.test(line))
  if (lines.length > 0) {
    return lines[0]!
  }
  return TEAM_ROLE_SLOT_META[fallbackSlot].hint
}

// ---------------------------------------------------------------------------
// Layered Role Detail Sheet (Core 4 fields upfront, Advanced collapsed)
// ---------------------------------------------------------------------------

interface RoleDetailSheetContentProps {
  projectId: string
  project: ProjectRecord | null
  role: ProjectRoleRecord | null
  teamConfig: TeamRoleConfig | null
  allRoles: readonly ProjectRoleRecord[]
  bots: readonly BotRecord[]
  onSaved: (role: ProjectRoleRecord) => void
  onDeleted: (roleId: string) => void
  onClose: () => void
  onOpenBotsTab: () => void
  onOpenThread?: (threadId: string) => void
}

function RoleDetailSheetContent({
  projectId,
  project,
  role,
  teamConfig,
  allRoles,
  bots,
  onSaved,
  onDeleted,
  onClose,
  onOpenBotsTab,
  onOpenThread
}: RoleDetailSheetContentProps): React.JSX.Element {
  const upsertRole = usePmStore((s) => s.upsertRole)
  const updateRole = usePmStore((s) => s.updateRole)
  const deleteRole = usePmStore((s) => s.deleteRole)
  const upsertTeamRoleConfig = useTeamStore((s) => s.upsertTeamRoleConfig)
  const modelsByProvider = useWorkbenchStore((s) => s.modelsByProvider)
  const preferencesByProject = useWorkbenchStore((s) => s.preferencesByProject)
  const settings = useWorkbenchStore((s) => s.settings)
  const ensureProviderModels = useWorkbenchStore((s) => s.ensureProviderModels)

  const feedback = useZoneFeedback()
  const isEdit = role !== null

  const [name, setName] = useState(role?.name ?? '')
  const [roleKey, setRoleKey] = useState(role?.roleKey ?? '')
  const [assigneeType, setAssigneeType] = useState<ProjectRoleAssigneeType>(
    role?.assigneeType ?? 'bot'
  )
  const [assigneeName, setAssigneeName] = useState(role?.assigneeName ?? '')
  const [botId, setBotId] = useState<string | null>(role?.botId ?? null)
  const [provider, setProvider] = useState<ProviderId | null>(role?.provider ?? null)
  const [modelId, setModelId] = useState(role?.modelId ?? '')
  const [stageGates, setStageGates] = useState<SpecPackageStage[]>(() =>
    role ? parseStageGates(role.stageGatesJson) : ['spec']
  )
  const [responsibilitiesMd, setResponsibilitiesMd] = useState(role?.responsibilitiesMd ?? '')
  const [enabled, setEnabled] = useState(role?.enabled ?? true)
  const [docViewMode, setDocViewMode] = useState<'edit' | 'preview'>('edit')
  const [advancedOpen, setAdvancedOpen] = useState(false)

  const defaultSlot = role ? inferLocalTeamSlot(role.roleKey, role.name) : 'implementer'
  const [teamSlot, setTeamSlot] = useState<TeamRoleSlot>(teamConfig?.teamSlot ?? defaultSlot)
  const [teamEffort, setTeamEffort] = useState<EffortLevel>(teamConfig?.effort ?? 'high')
  const [teamWriteScope, setTeamWriteScope] = useState(teamConfig?.writeScope ?? '')
  const [teamApprovalPolicy, setTeamApprovalPolicy] = useState<TeamApprovalPolicy>(
    teamConfig?.approvalPolicy ?? 'gate_high_risk'
  )
  const [enabledForTeam, setEnabledForTeam] = useState<boolean>(
    teamConfig?.enabledForTeam ?? (role?.enabled ?? true)
  )

  const projectPref = preferencesByProject[projectId]
  const effectiveProvider: ProviderId =
    provider ?? projectPref?.provider ?? settings.defaultProvider
  const effectiveModelId: string | null =
    provider !== null
      ? modelId.trim() || null
      : (projectPref?.modelId ?? settings.defaultModelId)

  useEffect(() => {
    void ensureProviderModels(effectiveProvider)
  }, [effectiveProvider, ensureProviderModels])

  const effectiveModels = modelsByProvider[effectiveProvider] ?? []
  const activeModelObj =
    effectiveModels.find((m) => m.id === effectiveModelId) ?? effectiveModels[0]
  const effortOptions =
    activeModelObj && activeModelObj.efforts.length > 0
      ? activeModelObj.efforts
      : STANDARD_EFFORT_OPTIONS

  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [copilotOpen, setCopilotOpen] = useState(false)
  const [copilotTrigger, setCopilotTrigger] = useState<CopilotTriggerPrompt | null>(null)
  const triggerNonceRef = useRef(0)

  const selectedBot = botId ? (bots.find((b) => b.id === botId) ?? null) : null

  const toggleStageGate = (stage: SpecPackageStage): void => {
    setStageGates((prev) =>
      prev.includes(stage) ? prev.filter((s) => s !== stage) : [...prev, stage]
    )
  }

  const handleSave = useCallback(async (): Promise<void> => {
    const trimmedName = name.trim()
    if (!trimmedName) {
      feedback.triggerError('请输入角色名称')
      return
    }
    if (saving) return

    const resolvedKey = roleKey.trim() || slugifyRoleKey(trimmedName)
    const orderedGates = SPEC_STAGE_ORDER.filter((st) => stageGates.includes(st))
    const stageGatesJson = JSON.stringify(orderedGates)

    setSaving(true)
    try {
      if (isEdit && role) {
        const updated = await updateRole(role.id, {
          roleKey: resolvedKey,
          name: trimmedName,
          assigneeType,
          assigneeName: assigneeName.trim() || trimmedName,
          botId: assigneeType === 'bot' ? botId : null,
          provider: assigneeType === 'bot' ? provider : null,
          modelId: assigneeType === 'bot' && modelId.trim() ? modelId.trim() : null,
          responsibilitiesMd: responsibilitiesMd.trim(),
          stageGatesJson,
          enabled
        })
        if (updated) {
          await upsertTeamRoleConfig({
            projectId,
            roleKey: updated.roleKey,
            teamSlot,
            effort: teamEffort,
            writeScope: teamWriteScope.trim(),
            approvalPolicy: teamApprovalPolicy,
            enabledForTeam: enabled ? enabledForTeam : false
          })
          showToast(`已保存角色「${updated.name}」`, 'success')
          onSaved(updated)
          onClose()
        }
      } else {
        const created = await upsertRole({
          projectId,
          roleKey: resolvedKey,
          name: trimmedName,
          assigneeType,
          assigneeName: assigneeName.trim() || trimmedName,
          botId: assigneeType === 'bot' ? botId : null,
          provider: assigneeType === 'bot' ? provider : null,
          modelId: assigneeType === 'bot' && modelId.trim() ? modelId.trim() : null,
          responsibilitiesMd: responsibilitiesMd.trim(),
          stageGatesJson,
          enabled
        })
        await upsertTeamRoleConfig({
          projectId,
          roleKey: created.roleKey,
          teamSlot,
          effort: teamEffort,
          writeScope: teamWriteScope.trim(),
          approvalPolicy: teamApprovalPolicy,
          enabledForTeam: enabled ? enabledForTeam : false
        })
        showToast(`已添加团队角色「${created.name}」`, 'success')
        onSaved(created)
        onClose()
      }
    } catch (err) {
      feedback.triggerError(err instanceof Error ? err.message : '保存角色失败')
    } finally {
      setSaving(false)
    }
  }, [
    assigneeName,
    assigneeType,
    botId,
    enabled,
    enabledForTeam,
    feedback,
    isEdit,
    modelId,
    name,
    onClose,
    onSaved,
    projectId,
    provider,
    responsibilitiesMd,
    role,
    roleKey,
    saving,
    stageGates,
    teamApprovalPolicy,
    teamEffort,
    teamSlot,
    teamWriteScope,
    updateRole,
    upsertRole,
    upsertTeamRoleConfig
  ])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.isComposing || e.keyCode === 229) return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void handleSave()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handleSave])

  const handleDelete = async (): Promise<void> => {
    if (!role || deleting) return
    setDeleting(true)
    try {
      await deleteRole(role.id)
      showToast(`已移除角色「${role.name}」`, 'info')
      onDeleted(role.id)
      onClose()
    } catch (err) {
      feedback.triggerError(err instanceof Error ? err.message : '删除失败')
    } finally {
      setDeleting(false)
    }
  }

  const handleTriggerCopilot = useCallback((promptText: string) => {
    setCopilotOpen(true)
    triggerNonceRef.current += 1
    setCopilotTrigger({ nonce: triggerNonceRef.current, text: promptText })
  }, [])

  const getSystemContextPrompt = useCallback((): string => {
    const peerRoles = allRoles
      .filter((r) => r.id !== role?.id)
      .map((r) => `- ${r.name} (${r.roleKey})`)
      .join('\n')

    return [
      '你是工程多 Agent 角色编排专家（AI-Native Team Role Copilot）。',
      project ? `当前工程：${project.name} (${project.rootPath})` : '',
      `当前编辑角色：${name.trim() || '(未命名)'} · 定位：${TEAM_ROLE_SLOT_META[teamSlot].label}`,
      responsibilitiesMd.trim() ? `当前职责：\n${responsibilitiesMd.trim()}` : '',
      peerRoles ? `项目已有角色：\n${peerRoles}` : '',
      '请输出简洁中文说明，并在末尾附带 `role-patch` JSON 代码块：',
      '```role-patch\n{\n  "name": "可选",\n  "responsibilitiesMd": "Markdown 职责清单"\n}\n```'
    ]
      .filter(Boolean)
      .join('\n\n')
  }, [allRoles, name, project, responsibilitiesMd, role?.id, teamSlot])

  const handleApplyRolePatch = useCallback(
    (patch: RolePatchPayload): void => {
      if (patch.name !== undefined) setName(patch.name)
      if (patch.assigneeType !== undefined) setAssigneeType(patch.assigneeType)
      if (patch.stageGates !== undefined) setStageGates(patch.stageGates)
      if (patch.responsibilitiesMd !== undefined) {
        setResponsibilitiesMd(patch.responsibilitiesMd)
        setDocViewMode('edit')
      }
      feedback.triggerSuccess('已应用 AI 建议，点击右下角「保存设置」生效')
    },
    [feedback]
  )

  const patchAction = useMemo(
    () => ({
      label: '一键应用到角色',
      onApply: handleApplyRolePatch
    }),
    [handleApplyRolePatch]
  )

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <SheetHeader showClose>
          <div className="flex items-center gap-3 pr-2">
            <RoleAvatar
              roleKey={roleKey || name || 'dev'}
              name={name || '新角色'}
              teamSlot={teamSlot}
              assigneeType={assigneeType}
              size="lg"
            />
            <div className="min-w-0 flex-1">
              <SheetTitle className="truncate">
                {name.trim() || (isEdit ? role.name : '添加团队角色')}
              </SheetTitle>
              <p className="mt-0.5 text-xs text-[var(--text-tertiary)]">
                {TEAM_ROLE_SLOT_META[teamSlot].shortLabel} · {project?.name ?? '当前项目'}
              </p>
            </div>
            <Button
              variant={copilotOpen ? 'soft' : 'ghost'}
              size="sm"
              onClick={() => setCopilotOpen((v) => !v)}
              className="shrink-0"
            >
              {copilotOpen ? (
                <PanelRightClose className="size-3.5" />
              ) : (
                <PanelRightOpen className="size-3.5" />
              )}
              <span>AI 助手</span>
            </Button>
          </div>
        </SheetHeader>

        {/* Inline Delete Confirmation */}
        {isEdit && confirmDelete && (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-whisper)] bg-rose-500/[0.08] px-4 py-2.5 text-xs text-rose-700 dark:bg-rose-500/[0.14] dark:text-rose-300">
            <span className="flex items-center gap-1.5">
              <AlertTriangle className="size-3.5 shrink-0" />
              <span>确认移除角色「{role.name}」？</span>
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                variant="ghost"
                size="sm"
                disabled={deleting}
                onClick={() => setConfirmDelete(false)}
              >
                取消
              </Button>
              <Button
                variant="destructive"
                size="sm"
                disabled={deleting}
                onClick={() => void handleDelete()}
              >
                {deleting && <Loader2 className="size-3.5 animate-spin" />}
                确认移除
              </Button>
            </div>
          </div>
        )}

        {/* In-place feedback */}
        {feedback.tone !== 'idle' && feedback.message && (
          <div
            className={cn(
              'flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-whisper)] px-4 py-2 text-xs',
              feedback.className,
              feedback.textClassName
            )}
          >
            <span className="flex items-center gap-1.5">
              {feedback.tone === 'success' ? (
                <CheckCircle2 className="size-3.5 shrink-0" />
              ) : (
                <AlertCircle className="size-3.5 shrink-0" />
              )}
              <span>{feedback.message}</span>
            </span>
            {feedback.tone !== 'success' && (
              <button
                type="button"
                aria-label="关闭提示"
                onClick={feedback.clear}
                className="inline-flex size-5 cursor-pointer items-center justify-center rounded hover:bg-black/10 dark:hover:bg-white/10"
              >
                <X className="size-3" />
              </button>
            )}
          </div>
        )}

        <SheetBody className="space-y-0">
          {/* Core 1: Role Name & Enabled Toggle */}
          <SheetSection heading="基础信息">
            <div className="flex items-center gap-2.5">
              <div className="-m-1 min-w-0 flex-1 p-1">
                <input
                  type="text"
                  autoFocus={!isEdit}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                      e.preventDefault()
                      void handleSave()
                    }
                  }}
                  aria-label="角色名称"
                  placeholder="例如：架构规划总控、前端研发、后端研发、测试验收"
                  className="h-9 w-full rounded-lg bg-[var(--surface-pill)] px-3 text-sm font-medium text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                />
              </div>

              <Tabs
                value={enabled ? 'enabled' : 'disabled'}
                onValueChange={(v) => setEnabled(v === 'enabled')}
              >
                <TabsList size="sm" variant="pill">
                  <TabsTab value="enabled">启用</TabsTab>
                  <TabsTab value="disabled">停用</TabsTab>
                </TabsList>
              </Tabs>
            </div>
          </SheetSection>

          {/* Core 2: Team Slot */}
          <SheetSection heading="协同定位（/team 派单职责）">
            <div className="-m-1 overflow-x-auto p-1">
              <Tabs
                value={teamSlot}
                onValueChange={(val) => {
                  if (
                    val === 'coordinator' ||
                    val === 'implementer' ||
                    val === 'reviewer' ||
                    val === 'tester'
                  ) {
                    setTeamSlot(val)
                  }
                }}
              >
                <TabsList size="sm" variant="pill">
                  {TEAM_ROLE_SLOT_ORDER.map((slot) => (
                    <TabsTab key={slot} value={slot}>
                      {TEAM_ROLE_SLOT_META[slot].shortLabel}
                    </TabsTab>
                  ))}
                </TabsList>
              </Tabs>
            </div>
            <p className="text-[11.5px] text-[var(--text-tertiary)]">
              {TEAM_ROLE_SLOT_META[teamSlot].hint}
            </p>
          </SheetSection>

          {/* Core 3: Chat-Identical Agent + Model + Effort Picker */}
          {assigneeType === 'bot' && (
            <SheetSection heading="执行 Agent 与模型">
              <div className="-m-1 flex flex-wrap items-center gap-2 p-1">
                <ModelPickerPopover
                  provider={effectiveProvider}
                  modelId={effectiveModelId}
                  effort={teamEffort}
                  side="bottom"
                  align="start"
                  triggerVariant="pill"
                  allowInheritDefault
                  isInherited={provider === null}
                  showDefaultWhenModelNull={provider !== null}
                  onSelectInheritDefault={() => {
                    setProvider(null)
                    setModelId('')
                  }}
                  onChange={(next) => {
                    setProvider(next.provider)
                    setModelId(next.modelId ?? '')
                    if (next.effort) setTeamEffort(next.effort)
                  }}
                />

                <Popover>
                  <PopoverTrigger
                    render={
                      <button
                        type="button"
                        className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md bg-[var(--surface-pill)] px-2.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                      >
                        <SlidersHorizontal className="size-3 text-[var(--text-tertiary)]" />
                        <span>{EFFORT_SHORT_LABELS[teamEffort]}</span>
                        <ChevronDown className="size-3 text-[var(--text-tertiary)]" />
                      </button>
                    }
                  />
                  <PopoverContent
                    side="bottom"
                    align="start"
                    sideOffset={8}
                    className="w-[264px] p-3.5"
                  >
                    <EffortSlider
                      value={teamEffort}
                      options={effortOptions}
                      onChange={(nextEffort) => setTeamEffort(nextEffort)}
                    />
                  </PopoverContent>
                </Popover>
              </div>
              <p className="text-[11.5px] text-[var(--text-tertiary)]">
                与聊天窗口采用同一套本机 Agent CLI、模型与推理强度选择，<code className="font-mono">/team</code> 派单时直接使用此配置。
              </p>
            </SheetSection>
          )}

          {/* Core 4: Responsibilities */}
          <SheetSection
            heading="职责说明"
            action={
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    handleTriggerCopilot(
                      `请为角色「${name.trim() || '当前角色'}」编写简洁清晰的职责与代码检查清单，并输出 role-patch。`
                    )
                  }
                  className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-[11px] font-medium text-blue-600 transition-colors hover:bg-blue-500/10 dark:text-blue-400"
                >
                  <Sparkles className="size-3" />
                  <span>AI 起草</span>
                </button>
                <Tabs
                  value={docViewMode}
                  onValueChange={(v) => {
                    if (v === 'edit' || v === 'preview') setDocViewMode(v)
                  }}
                >
                  <TabsList size="sm" variant="pill">
                    <TabsTab value="edit">
                      <Pencil className="size-3" />
                      <span>编辑</span>
                    </TabsTab>
                    <TabsTab value="preview">
                      <Eye className="size-3" />
                      <span>预览</span>
                    </TabsTab>
                  </TabsList>
                </Tabs>
              </div>
            }
          >
            {docViewMode === 'edit' ? (
              <div className="-m-1 p-1">
                <textarea
                  value={responsibilitiesMd}
                  onChange={(e) => setResponsibilitiesMd(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return
                    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                      e.preventDefault()
                      void handleSave()
                    }
                  }}
                  rows={6}
                  placeholder={ROLE_RESPONSIBILITIES_PLACEHOLDER}
                  aria-label="职责说明"
                  className="thin-scroll min-h-[136px] w-full resize-y rounded-lg bg-[var(--surface-pill)]/55 p-3 font-mono text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                />
              </div>
            ) : responsibilitiesMd.trim() ? (
              <StreamingMarkdown
                content={responsibilitiesMd}
                className="text-xs leading-relaxed"
              />
            ) : (
              <p className="py-3 text-xs text-[var(--text-tertiary)]">
                暂无职责说明，可点击右上角「AI 起草」快速生成。
              </p>
            )}
          </SheetSection>

          {/* Progressive Disclosure: Advanced Settings (Collapsed by Default) */}
          <SheetSection>
            <button
              type="button"
              onClick={() => setAdvancedOpen((v) => !v)}
              className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md py-0.5 text-left text-xs font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              <span className="flex items-center gap-1.5">
                {advancedOpen ? (
                  <ChevronDown className="size-3.5 text-[var(--text-tertiary)]" />
                ) : (
                  <ChevronRight className="size-3.5 text-[var(--text-tertiary)]" />
                )}
                <span>高级设置（写入范围、授权策略、阶段门禁、外部 BOT）</span>
              </span>
              <span className="text-[11px] font-normal text-[var(--text-tertiary)]">
                {advancedOpen ? '收起' : '展开'}
              </span>
            </button>

            {advancedOpen && (
              <div className="space-y-4 pt-3 text-xs">
                {/* Assignee Type & Role Key */}
                <div className="-m-1 flex flex-wrap items-center gap-x-4 gap-y-2.5 p-1">
                  <div className="flex items-center gap-2">
                    <span className="text-[var(--text-tertiary)]">执行主体</span>
                    <Tabs
                      value={assigneeType}
                      onValueChange={(v) => {
                        if (v === 'bot' || v === 'human') setAssigneeType(v)
                      }}
                    >
                      <TabsList size="sm" variant="pill">
                        <TabsTab value="bot">
                          <Bot className="size-3" />
                          <span>AI Agent</span>
                        </TabsTab>
                        <TabsTab value="human">
                          <User className="size-3" />
                          <span>真人</span>
                        </TabsTab>
                      </TabsList>
                    </Tabs>
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="text-[var(--text-tertiary)]">参与 /team</span>
                    <Tabs
                      value={enabledForTeam ? 'yes' : 'no'}
                      onValueChange={(v) => setEnabledForTeam(v === 'yes')}
                    >
                      <TabsList size="sm" variant="pill">
                        <TabsTab value="yes">参与</TabsTab>
                        <TabsTab value="no">不参与</TabsTab>
                      </TabsList>
                    </Tabs>
                  </div>
                </div>

                {/* Write Scope & Approval Policy */}
                <div className="-m-1 grid grid-cols-2 gap-3 p-1">
                  <div className="space-y-1">
                    <label className="text-[11px] text-[var(--text-tertiary)]">
                      文件写入范围（互斥分区提示）
                    </label>
                    <input
                      type="text"
                      value={teamWriteScope}
                      onChange={(e) => setTeamWriteScope(e.target.value)}
                      placeholder="例如：src/renderer/** 或 只读"
                      className="h-8 w-full rounded-md bg-[var(--surface-pill)] px-2.5 font-mono text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] text-[var(--text-tertiary)]">
                      敏感操作授权策略
                    </label>
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <button
                            type="button"
                            className="inline-flex h-8 w-full cursor-pointer items-center justify-between gap-1.5 rounded-md bg-[var(--surface-pill)] px-2.5 text-xs text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                          >
                            <span className="truncate">
                              {TEAM_APPROVAL_POLICY_META[teamApprovalPolicy].label}
                            </span>
                            <ChevronDown className="size-3 shrink-0 text-[var(--text-tertiary)]" />
                          </button>
                        }
                      />
                      <DropdownMenuContent side="bottom" align="start" className="w-[260px]">
                        {(Object.keys(TEAM_APPROVAL_POLICY_META) as TeamApprovalPolicy[]).map(
                          (pol) => (
                            <DropdownMenuItem
                              key={pol}
                              onClick={() => setTeamApprovalPolicy(pol)}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="text-xs font-medium">
                                  {TEAM_APPROVAL_POLICY_META[pol].label}
                                </div>
                                <div className="text-[10.5px] text-[var(--text-tertiary)]">
                                  {TEAM_APPROVAL_POLICY_META[pol].hint}
                                </div>
                              </div>
                              {teamApprovalPolicy === pol && (
                                <Check className="size-3.5 shrink-0" />
                              )}
                            </DropdownMenuItem>
                          )
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>

                {/* Role Key & Display Name */}
                <div className="-m-1 grid grid-cols-2 gap-3 p-1">
                  <div className="space-y-1">
                    <label className="text-[11px] text-[var(--text-tertiary)]">
                      角色标识 Key（自动生成）
                    </label>
                    <input
                      type="text"
                      value={roleKey}
                      onChange={(e) => setRoleKey(e.target.value)}
                      placeholder="自动生成，如 frontend"
                      className="h-8 w-full rounded-md bg-[var(--surface-pill)] px-2.5 font-mono text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-[var(--text-tertiary)]">
                      {assigneeType === 'human' ? '负责人姓名' : '协同板署名'}
                    </label>
                    <input
                      type="text"
                      value={assigneeName}
                      onChange={(e) => setAssigneeName(e.target.value)}
                      placeholder={name || '默认同角色名'}
                      className="h-8 w-full rounded-md bg-[var(--surface-pill)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                    />
                  </div>
                </div>

                {/* External IM BOT binding */}
                {assigneeType === 'bot' && (
                  <div className="space-y-1">
                    <label className="text-[11px] text-[var(--text-tertiary)]">
                      绑定外部通知/巡检 BOT（可选）
                    </label>
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <button
                            type="button"
                            className="inline-flex h-8 w-full cursor-pointer items-center justify-between gap-1.5 rounded-md bg-[var(--surface-pill)] px-2.5 text-xs text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                          >
                            {selectedBot ? (
                              <span className="truncate">
                                {selectedBot.avatarEmoji || '🤖'} {selectedBot.name}
                              </span>
                            ) : (
                              <span className="text-[var(--text-tertiary)]">
                                不绑定外部 BOT（仅本地 CLI 执行）
                              </span>
                            )}
                            <ChevronDown className="size-3 shrink-0 text-[var(--text-tertiary)]" />
                          </button>
                        }
                      />
                      <DropdownMenuContent side="bottom" align="start" className="w-[260px]">
                        <DropdownMenuItem onClick={() => setBotId(null)}>
                          <span className="flex-1 text-[var(--text-secondary)]">不绑定外部 BOT</span>
                          {botId === null && <Check className="size-3.5 shrink-0" />}
                        </DropdownMenuItem>
                        {bots.length > 0 && <DropdownMenuSeparator />}
                        {bots.map((bot) => (
                          <DropdownMenuItem
                            key={bot.id}
                            onClick={() => setBotId(bot.id)}
                          >
                            <span className="shrink-0">{bot.avatarEmoji || '🤖'}</span>
                            <span className="min-w-0 flex-1 truncate">{bot.name}</span>
                            {bot.id === botId && <Check className="size-3.5 shrink-0" />}
                          </DropdownMenuItem>
                        ))}
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onClick={onOpenBotsTab}>
                          <Bot className="size-3.5 shrink-0" />
                          <span>前往 BOT 指挥台管理…</span>
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                )}

                {/* Spec Stage Gates */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] text-[var(--text-tertiary)]">
                    <span>参与规范签收的阶段门禁</span>
                    <span>已选 {stageGates.length} 项</span>
                  </div>
                  <div className="-m-1 flex flex-wrap items-center gap-1.5 p-1">
                    {SPEC_STAGE_ORDER.map((stage) => {
                      const active = stageGates.includes(stage)
                      return (
                        <button
                          key={stage}
                          type="button"
                          onClick={() => toggleStageGate(stage)}
                          className={cn(
                            'inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                            active
                              ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                              : 'bg-[var(--surface-pill)]/60 text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]'
                          )}
                        >
                          {active && (
                            <Check className="size-3 text-emerald-600 dark:text-emerald-400" />
                          )}
                          <span>{SPEC_STAGE_META[stage].label}</span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              </div>
            )}
          </SheetSection>
        </SheetBody>

        <SheetFooter className="justify-between">
          {isEdit ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={saving || deleting}
              onClick={() => setConfirmDelete(true)}
              className="text-rose-600 hover:bg-rose-500/10 hover:text-rose-600 dark:text-rose-400"
            >
              <Trash2 className="size-3.5" />
              <span>移除角色</span>
            </Button>
          ) : (
            <span />
          )}

          <div className="flex items-center gap-2">
            <SheetClose render={<Button variant="ghost" size="sm">取消</Button>} />
            <Button
              variant="primary"
              size="sm"
              disabled={saving || !name.trim()}
              onClick={() => void handleSave()}
            >
              {saving ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Save className="size-3.5" />
              )}
              <span>{isEdit ? '保存设置' : '创建角色'}</span>
            </Button>
          </div>
        </SheetFooter>
      </div>

      {/* Collapsible inline AI Copilot sidecar inside the Sheet */}
      {copilotOpen && (
        <div className="flex min-h-0 w-[320px] shrink-0 flex-col border-l border-[var(--border-whisper)]">
          <ContextualAiCopilotPanel<RolePatchPayload>
            scope="role"
            entityKey={role ? `role:${role.id}` : `role:draft:${projectId}`}
            projectId={projectId}
            threadTitle={name.trim() ? `角色助手 · ${name.trim()}` : '角色编排 AI 助手'}
            title="角色 AI 助手"
            subtitle="结合仓库规范打磨角色职责，一键填入左侧。"
            scopeBadge={name.trim() || '新角色'}
            threadKind="doc_assist"
            getSystemContextPrompt={getSystemContextPrompt}
            patchFenceTag={COPILOT_PATCH_FENCE_TAGS.role}
            parsePatch={parseRolePatch}
            summarizePatch={summarizeRolePatch}
            patchAction={patchAction}
            quickPrompts={ROLE_QUICK_PROMPTS}
            triggerPrompt={copilotTrigger}
            onClose={() => setCopilotOpen(false)}
            onOpenInMainChat={onOpenThread}
          />
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Main Role Card Grid View (Single-Layer Flat Cards + Inline Model Switch)
// ---------------------------------------------------------------------------

export function ProjectRolesTab({
  scopeProjectId,
  projects,
  createRoleTriggerNonce = 0,
  onOpenBotsTab,
  onOpenThread,
  onStartTeamChat
}: ProjectRolesTabProps): React.JSX.Element {
  const roles = usePmStore((s) => s.roles)
  const bots = usePmStore((s) => s.bots)
  const loadingProject = usePmStore((s) => s.loadingProject)
  const updateRole = usePmStore((s) => s.updateRole)
  const loadProjectPmData = usePmStore((s) => s.loadProjectPmData)

  const projectSettingsByProject = useTeamStore((s) => s.projectSettingsByProject)
  const roleConfigsByProject = useTeamStore((s) => s.roleConfigsByProject)
  const loadProjectTeamData = useTeamStore((s) => s.loadProjectTeamData)
  const updateTeamProjectSettings = useTeamStore((s) => s.updateTeamProjectSettings)
  const applyDefaultTeamPreset = useTeamStore((s) => s.applyDefaultTeamPreset)
  const upsertTeamRoleConfig = useTeamStore((s) => s.upsertTeamRoleConfig)

  const preferencesByProject = useWorkbenchStore((s) => s.preferencesByProject)
  const settings = useWorkbenchStore((s) => s.settings)
  const ensureProviderModels = useWorkbenchStore((s) => s.ensureProviderModels)

  const feedback = useZoneFeedback()
  const [applyingTeamPreset, setApplyingTeamPreset] = useState(false)
  const [confirmTeamPreset, setConfirmTeamPreset] = useState(false)
  const [sheetState, setSheetState] = useState<
    { mode: 'edit'; roleId: string } | { mode: 'create'; sessionKey: number } | null
  >(null)
  const handledCreateNonceRef = useRef(createRoleTriggerNonce)

  const openCreateSheet = useCallback(() => {
    setSheetState({ mode: 'create', sessionKey: Date.now() })
  }, [])

  useEffect(() => {
    if (createRoleTriggerNonce > handledCreateNonceRef.current) {
      handledCreateNonceRef.current = createRoleTriggerNonce
      queueMicrotask(() => openCreateSheet())
    }
  }, [createRoleTriggerNonce, openCreateSheet])

  useEffect(() => {
    if (scopeProjectId) {
      void loadProjectTeamData(scopeProjectId)
    }
  }, [scopeProjectId, loadProjectTeamData])

  // Preload probed models for providers used on cards so labels render cleanly immediately
  useEffect(() => {
    const provSet = new Set<ProviderId>()
    const prefProv = scopeProjectId ? preferencesByProject[scopeProjectId]?.provider : undefined
    provSet.add(prefProv ?? settings.defaultProvider)
    for (const r of roles) {
      if (r.provider) provSet.add(r.provider)
    }
    for (const pid of provSet) {
      void ensureProviderModels(pid)
    }
  }, [ensureProviderModels, preferencesByProject, roles, scopeProjectId, settings.defaultProvider])

  const activeProject = useMemo(
    () => (scopeProjectId ? (projects.find((p) => p.id === scopeProjectId) ?? null) : null),
    [projects, scopeProjectId]
  )

  const teamConfigByKey = useMemo(() => {
    const configs = scopeProjectId ? (roleConfigsByProject[scopeProjectId] ?? []) : []
    return new Map(configs.map((c) => [c.roleKey, c]))
  }, [roleConfigsByProject, scopeProjectId])

  const activeSheetRole = useMemo(() => {
    if (!sheetState || sheetState.mode !== 'edit') return null
    return roles.find((r) => r.id === sheetState.roleId) ?? null
  }, [roles, sheetState])

  const extraRoles = useMemo(
    () => roles.filter((r) => !DEFAULT_TEAM_ROLE_KEYS.has(r.roleKey)),
    [roles]
  )

  const handleApplyTeamPreset = async (): Promise<void> => {
    if (!scopeProjectId || applyingTeamPreset) return
    setApplyingTeamPreset(true)
    try {
      const removed = extraRoles.length
      await applyDefaultTeamPreset(scopeProjectId)
      await loadProjectPmData(scopeProjectId)
      setConfirmTeamPreset(false)
      feedback.triggerSuccess(
        removed > 0
          ? `已使用默认三角色（主控 / 实施 / 测试），并删除其余 ${removed} 个角色`
          : '已使用默认三角色（主控 / 实施 / 测试），并自动匹配本机已安装 CLI'
      )
    } catch (err) {
      feedback.triggerError(err instanceof Error ? err.message : '使用默认三角色失败')
    } finally {
      setApplyingTeamPreset(false)
    }
  }

  const handleQuickModelChange = async (
    role: ProjectRoleRecord,
    next: { provider: ProviderId; modelId: string | null; effort: EffortLevel | null }
  ): Promise<void> => {
    if (!scopeProjectId) return
    try {
      await updateRole(role.id, {
        provider: next.provider,
        modelId: next.modelId
      })
      const existingCfg = teamConfigByKey.get(role.roleKey)
      await upsertTeamRoleConfig({
        projectId: scopeProjectId,
        roleKey: role.roleKey,
        teamSlot: existingCfg?.teamSlot ?? inferLocalTeamSlot(role.roleKey, role.name),
        effort: next.effort ?? existingCfg?.effort ?? 'high',
        writeScope: existingCfg?.writeScope ?? '',
        approvalPolicy: existingCfg?.approvalPolicy ?? 'gate_high_risk',
        enabledForTeam: existingCfg?.enabledForTeam ?? role.enabled
      })
      showToast(`已更新「${role.name}」执行模型`, 'success')
    } catch (err) {
      showToast(err instanceof Error ? err.message : '切换模型失败', 'error')
    }
  }

  const handleQuickResetInherit = async (role: ProjectRoleRecord): Promise<void> => {
    try {
      await updateRole(role.id, { provider: null, modelId: null })
      showToast(`「${role.name}」已恢复跟随当前工程默认 Agent`, 'info')
    } catch (err) {
      showToast(err instanceof Error ? err.message : '重置失败', 'error')
    }
  }

  if (!scopeProjectId) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 text-center">
        <Users className="mb-3 size-8 text-[var(--text-tertiary)]" strokeWidth={1.5} />
        <p className="text-sm font-medium text-[var(--text-primary)]">请先选择一个工程</p>
      </div>
    )
  }

  const projectPref = preferencesByProject[scopeProjectId]
  const teamProjectSettings = projectSettingsByProject[scopeProjectId]
  const executionMode: TeamExecutionMode = teamProjectSettings?.defaultExecutionMode ?? 'confirm'
  const executionModeMeta = TEAM_EXECUTION_MODE_META[executionMode]
  const costProfile: TeamCostProfile = teamProjectSettings?.costProfile ?? 'balanced'
  const costProfileMeta = TEAM_COST_PROFILE_META[costProfile]
  const deterministicGateEnabled = teamProjectSettings?.enableDeterministicGate ?? true
  const tokenBudgetSoftLimit = teamProjectSettings?.tokenBudgetSoftLimit ?? null
  const planStorageMode: TeamPlanStorageMode = teamProjectSettings?.planStorageMode ?? 'repo_and_db'
  const guidedPlannerRole: GuidedPlannerRole = teamProjectSettings?.guidedPlannerRole ?? 'implementer'
  const guidedExecutionMode: TeamExecutionMode = teamProjectSettings?.guidedExecutionMode ?? 'auto'
  const guidedLeadForkSource = teamProjectSettings?.guidedLeadForkSource ?? true
  const guidedSmallChangeSkipTester = teamProjectSettings?.guidedSmallChangeSkipTester ?? true

  const handleExecutionModeChange = async (nextMode: TeamExecutionMode): Promise<void> => {
    if (!scopeProjectId || nextMode === executionMode) return
    try {
      await updateTeamProjectSettings({
        projectId: scopeProjectId,
        defaultExecutionMode: nextMode
      })
      feedback.triggerSuccess(
        nextMode === 'auto'
          ? '已设为「全自动 Auto」：/team 动态规划后将自动启动跨 CLI 协同与验收闭环'
          : '已设为「确认后启动」：/team 规划后可先核对或微调各工种 CLI 与模型'
      )
    } catch (err) {
      feedback.triggerError(err instanceof Error ? err.message : '更新执行模式失败')
    }
  }

  const handleCostProfileChange = async (nextProfile: TeamCostProfile): Promise<void> => {
    if (!scopeProjectId || nextProfile === costProfile) return
    try {
      await updateTeamProjectSettings({
        projectId: scopeProjectId,
        costProfile: nextProfile
      })
      feedback.triggerSuccess(`已切换 Token 策略为「${TEAM_COST_PROFILE_META[nextProfile].label}」`)
    } catch (err) {
      feedback.triggerError(err instanceof Error ? err.message : '更新省流策略失败')
    }
  }

  const handleToggleDeterministicGate = async (): Promise<void> => {
    if (!scopeProjectId) return
    const next = !deterministicGateEnabled
    try {
      await updateTeamProjectSettings({
        projectId: scopeProjectId,
        enableDeterministicGate: next
      })
      feedback.triggerSuccess(
        next
          ? '已开启 0-Token 本地确定性门禁（报错直接回打原作者，省去多余审查 Token）'
          : '已关闭本地确定性门禁'
      )
    } catch (err) {
      feedback.triggerError(err instanceof Error ? err.message : '更新门禁开关失败')
    }
  }

  const handleBudgetLimitChange = async (nextLimit: number | null): Promise<void> => {
    if (!scopeProjectId) return
    try {
      await updateTeamProjectSettings({
        projectId: scopeProjectId,
        tokenBudgetSoftLimit: nextLimit
      })
      feedback.triggerSuccess(
        nextLimit ? `已设置单次软预算上限：${(nextLimit / 1000).toFixed(0)}k tokens` : '已取消单次 Token 预算上限'
      )
    } catch (err) {
      feedback.triggerError(err instanceof Error ? err.message : '更新预算上限失败')
    }
  }

  const handlePlanStorageModeChange = async (nextMode: TeamPlanStorageMode): Promise<void> => {
    if (!scopeProjectId || nextMode === planStorageMode) return
    try {
      await updateTeamProjectSettings({
        projectId: scopeProjectId,
        planStorageMode: nextMode
      })
      feedback.triggerSuccess(
        nextMode === 'repo_and_db'
          ? '已设为「落盘 .coding/plans/ + 数据库」：/dev 产出的需求、计划、用例将同步写入工程目录与项目管理'
          : '已设为「仅存项目管理数据库」：不再向工程 .coding/plans/ 目录写入计划文档'
      )
    } catch (err) {
      feedback.triggerError(err instanceof Error ? err.message : '更新存储方式失败')
    }
  }

  const handleGuidedPlannerRoleChange = async (nextRole: GuidedPlannerRole): Promise<void> => {
    if (!scopeProjectId || nextRole === guidedPlannerRole) return
    try {
      await updateTeamProjectSettings({
        projectId: scopeProjectId,
        guidedPlannerRole: nextRole
      })
      feedback.triggerSuccess(
        nextRole === 'implementer'
          ? '已设为「实施端出 Plan」：/dev 将由实施角色先跑只读 Plan，核实后原会话直接开写代码'
          : '已设为「主控出 Plan」：/dev 将由主控规划角色统一整理需求并生成实施计划'
      )
    } catch (err) {
      feedback.triggerError(err instanceof Error ? err.message : '更新计划角色失败')
    }
  }

  const handleGuidedExecutionModeChange = async (nextMode: TeamExecutionMode): Promise<void> => {
    if (!scopeProjectId || nextMode === guidedExecutionMode) return
    try {
      await updateTeamProjectSettings({
        projectId: scopeProjectId,
        guidedExecutionMode: nextMode
      })
      feedback.triggerSuccess(
        nextMode === 'auto'
          ? '已设为「全自动 Auto」：/dev 冻结计划后自动开工并进入验收闭环'
          : '已设为「确认后推进」：/dev 需求整理与冻结计划后暂停等待人工确认'
      )
    } catch (err) {
      feedback.triggerError(err instanceof Error ? err.message : '更新 /dev 执行模式失败')
    }
  }

  const handleToggleGuidedLeadFork = async (): Promise<void> => {
    if (!scopeProjectId) return
    const next = !guidedLeadForkSource
    try {
      await updateTeamProjectSettings({
        projectId: scopeProjectId,
        guidedLeadForkSource: next
      })
      feedback.triggerSuccess(
        next
          ? '已开启主控继承主对话上下文（满足条件时自动 fork 主对话）'
          : '已关闭主控 fork，冻结时改为新建线程并注入交接包'
      )
    } catch (err) {
      feedback.triggerError(err instanceof Error ? err.message : '更新主控分支设置失败')
    }
  }

  const handleToggleSmallChangeSkipTester = async (): Promise<void> => {
    if (!scopeProjectId) return
    const next = !guidedSmallChangeSkipTester
    try {
      await updateTeamProjectSettings({
        projectId: scopeProjectId,
        guidedSmallChangeSkipTester: next
      })
      feedback.triggerSuccess(
        next
          ? '已开启小改动仅冒烟策略（符合硬性门槛时由用户在看板验收，节省测试轮次）'
          : '已关闭小改动跳过测试角色，所有 /dev 任务均安排测试角色验收'
      )
    } catch (err) {
      feedback.triggerError(err instanceof Error ? err.message : '更新小改动测试策略失败')
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--surface-canvas)]">
      {/* In-place feedback banner */}
      {feedback.tone !== 'idle' && feedback.message && (
        <div
          className={cn(
            'flex shrink-0 items-center gap-1.5 border-b border-[var(--border-whisper)] px-6 py-2 text-xs',
            feedback.className,
            feedback.textClassName
          )}
        >
          <CheckCircle2 className="size-3.5 shrink-0" />
          <span>{feedback.message}</span>
        </div>
      )}

      {/* Main Scrollable Card Grid */}
      <div
        className={cn(
          'thin-scroll min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable] transition-opacity duration-150',
          loadingProject && 'opacity-60'
        )}
      >
        <div className="mx-auto w-full max-w-[1060px] px-6 py-6">
          {/* Clean Page Header (zero redundant KPI bar) */}
          <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold tracking-tight text-[var(--text-primary)]">
                  团队角色
                </h2>
                <span className="rounded-full bg-[var(--surface-pill)] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[var(--text-secondary)]">
                  {roles.filter((r) => r.enabled).length} / {roles.length} 启用
                </span>
              </div>
              <p className="mt-1 text-xs text-[var(--text-tertiary)]">
                聊天中输入 <code className="font-mono">/team</code> 会按任务动态组建工种（无需预建）；下方卡片作为本项目的能力路由偏好，点击模型胶囊可直接切换默认 Agent 与模型。
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="soft"
                size="sm"
                disabled={applyingTeamPreset || confirmTeamPreset}
                onClick={() => setConfirmTeamPreset(true)}
              >
                {applyingTeamPreset ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Sparkles className="size-3.5" />
                )}
                <span>使用默认三角色</span>
              </Button>
              {onStartTeamChat && (
                <Button variant="soft" size="sm" onClick={onStartTeamChat}>
                  <Play className="size-3.5 fill-current" />
                  <span>发起 /team 协同</span>
                </Button>
              )}
            </div>
          </div>

          {confirmTeamPreset && (
            <div
              role="alert"
              className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-rose-500/[0.08] px-4 py-3 text-xs text-rose-700 dark:bg-rose-500/[0.14] dark:text-rose-300"
            >
              <span className="flex min-w-0 items-start gap-1.5">
                <AlertTriangle className="mt-px size-3.5 shrink-0" />
                <span className="leading-relaxed">
                  {extraRoles.length > 0 ? (
                    <>
                      将删除其余 {extraRoles.length} 个角色：
                      <span className="font-medium">{extraRoles.map((r) => r.name).join('、')}</span>
                      ，删除后不可恢复。
                    </>
                  ) : null}
                  主控 / 实施 / 测试的职责、Agent 与 /team 配置将重置为默认值。
                </span>
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={applyingTeamPreset}
                  onClick={() => setConfirmTeamPreset(false)}
                >
                  取消
                </Button>
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={applyingTeamPreset}
                  onClick={() => void handleApplyTeamPreset()}
                >
                  {applyingTeamPreset && <Loader2 className="size-3.5 animate-spin" />}
                  {extraRoles.length > 0 ? '确认删除并使用' : '确认重置'}
                </Button>
              </div>
            </div>
          )}

          {/* Slim Project-Level /team Strategy Strip (hairline dividers, zero nested cards) */}
          <div className="mb-5 divide-y divide-[var(--border-whisper)] border-y border-[var(--border-whisper)]">
            {/* Row 1: Execution Mode */}
            <div className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-[var(--text-primary)]">
                  <span>
                    <code className="font-mono">/team</code> 默认执行模式
                  </span>
                  <span className="rounded bg-[var(--surface-pill)] px-1.5 py-0.5 font-mono text-[10.5px] font-normal text-[var(--text-tertiary)]">
                    单次可用 /team --auto 覆盖
                  </span>
                </div>
                <p className="mt-0.5 text-[11.5px] text-[var(--text-tertiary)]">
                  {executionModeMeta.hint}
                </p>
              </div>
              <div className="-m-1 shrink-0 p-1">
                <Tabs
                  value={executionMode}
                  onValueChange={(val) => void handleExecutionModeChange(val as TeamExecutionMode)}
                >
                  <TabsList size="sm" variant="pill">
                    <TabsTab value="confirm">确认后启动</TabsTab>
                    <TabsTab value="auto">
                      <Zap className="size-3" />
                      全自动 Auto
                    </TabsTab>
                  </TabsList>
                </Tabs>
              </div>
            </div>

            {/* Row 2: Token Cost Profile + Zero-Token Gate + Soft Budget Guard */}
            <div className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-[var(--text-primary)]">
                  <span>Token 省流与门禁策略</span>
                  <span className="rounded bg-[var(--surface-pill)] px-1.5 py-0.5 font-mono text-[10.5px] font-normal text-[var(--text-tertiary)]">
                    单次可用 /team --eco 覆盖
                  </span>
                </div>
                <p className="mt-0.5 text-[11.5px] text-[var(--text-tertiary)]">
                  {costProfileMeta.hint}
                </p>
              </div>
              <div className="-m-1 flex flex-wrap items-center gap-2 p-1">
                <Tabs
                  value={costProfile}
                  onValueChange={(val) => void handleCostProfileChange(val as TeamCostProfile)}
                >
                  <TabsList size="sm" variant="pill">
                    <TabsTab value="eco">
                      <Leaf className="size-3" />
                      省流 Eco
                    </TabsTab>
                    <TabsTab value="balanced">均衡</TabsTab>
                    <TabsTab value="max">顶配 Max</TabsTab>
                  </TabsList>
                </Tabs>

                <button
                  type="button"
                  onClick={() => void handleToggleDeterministicGate()}
                  className={cn(
                    'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                    deterministicGateEnabled
                      ? 'bg-teal-500/12 text-teal-700 hover:bg-teal-500/18 dark:bg-teal-500/20 dark:text-teal-300'
                      : 'bg-[var(--surface-pill)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'
                  )}
                >
                  <ShieldCheck className="size-3.5" />
                  <span>0-Token 门禁</span>
                </button>

                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <button
                        type="button"
                        className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--surface-pill)] px-2.5 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                      >
                        <Coins className="size-3.5 text-[var(--text-tertiary)]" />
                        <span>
                          {TEAM_TOKEN_BUDGET_OPTIONS.find((o) => o.value === tokenBudgetSoftLimit)
                            ?.label ?? `${Math.round((tokenBudgetSoftLimit ?? 0) / 1000)}k tokens`}
                        </span>
                        <ChevronDown className="size-3 opacity-70" />
                      </button>
                    }
                  />
                  <DropdownMenuContent side="bottom" align="end">
                    {TEAM_TOKEN_BUDGET_OPTIONS.map((opt) => (
                      <DropdownMenuItem
                        key={String(opt.value)}
                        onClick={() => void handleBudgetLimitChange(opt.value)}
                      >
                        <span className="flex-1">{opt.label}</span>
                        {tokenBudgetSoftLimit === opt.value && (
                          <Check className="size-3.5 text-[var(--text-primary)]" />
                        )}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>

            {/* Row 3: Guided /dev Planner Role + Plan & Test-Case Storage Mode */}
            <div className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-[var(--text-primary)]">
                  <span>
                    <code className="font-mono">/dev</code> 计划生成角色
                  </span>
                  <span className="rounded bg-[var(--surface-pill)] px-1.5 py-0.5 font-mono text-[10.5px] font-normal text-[var(--text-tertiary)]">
                    单次可用 --by=lead / --by=impl 覆盖
                  </span>
                </div>
                <p className="mt-0.5 text-[11.5px] text-[var(--text-tertiary)]">
                  {guidedPlannerRole === 'implementer'
                    ? '由实施角色在只读 Plan 模式下出计划，核实通过后直接复用同一会话接着写代码'
                    : '由主控角色整理多轮讨论需求并产出实施计划，与后续并行编写测试用例保持上下文一致'}
                </p>
              </div>
              <div className="-m-1 shrink-0 p-1">
                <Tabs
                  value={guidedPlannerRole}
                  onValueChange={(val) =>
                    void handleGuidedPlannerRoleChange(val as GuidedPlannerRole)
                  }
                >
                  <TabsList size="sm" variant="pill">
                    <TabsTab value="implementer">实施端出 Plan（推荐）</TabsTab>
                    <TabsTab value="coordinator">主控出 Plan</TabsTab>
                  </TabsList>
                </Tabs>
              </div>
            </div>

            {/* Row 4: Plan & Test-Case Storage Mode (/dev) */}
            <div className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-[var(--text-primary)]">
                  <span>
                    <code className="font-mono">/dev</code> 需求计划存储方式
                  </span>
                </div>
                <p className="mt-0.5 text-[11.5px] text-[var(--text-tertiary)]">
                  {planStorageMode === 'repo_and_db'
                    ? '默认同时落盘到工程 .coding/plans/ 目录并同步至项目管理数据库（推荐，支持双向同步）'
                    : '仅同步保存到工作室项目管理数据库（不向代码仓库写入 .coding/plans/ 文档）'}
                </p>
              </div>
              <div className="-m-1 shrink-0 p-1">
                <Tabs
                  value={planStorageMode}
                  onValueChange={(val) => void handlePlanStorageModeChange(val as TeamPlanStorageMode)}
                >
                  <TabsList size="sm" variant="pill">
                    <TabsTab value="repo_and_db">落盘 .coding/plans/ + 数据库</TabsTab>
                    <TabsTab value="db_only">仅存项目管理数据库</TabsTab>
                  </TabsList>
                </Tabs>
              </div>
            </div>

            {/* Row 4b: Guided /dev Execution Mode, Lead Fork & Small-Change Smoke Policy (T11, AC-23) */}
            <div className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-[var(--text-primary)]">
                  <span>
                    <code className="font-mono">/dev</code> 一键交接闭环策略
                  </span>
                  <span className="rounded bg-[var(--surface-pill)] px-1.5 py-0.5 font-mono text-[10.5px] font-normal text-[var(--text-tertiary)]">
                    单次可用 --auto / --confirm / --test / --no-test 覆盖
                  </span>
                </div>
                <p className="mt-0.5 text-[11.5px] text-[var(--text-tertiary)]">
                  {guidedExecutionMode === 'auto'
                    ? '默认全自动推进：仅在主控无法自行决断时停下来请用户拍板'
                    : '确认模式：需求文件生成后与计划冻结后各暂停一次等待确认'}
                </p>
              </div>
              <div className="-m-1 flex flex-wrap items-center gap-2 p-1">
                <Tabs
                  value={guidedExecutionMode}
                  onValueChange={(val) =>
                    void handleGuidedExecutionModeChange(val as TeamExecutionMode)
                  }
                >
                  <TabsList size="sm" variant="pill">
                    <TabsTab value="auto">全自动 Auto（推荐）</TabsTab>
                    <TabsTab value="confirm">确认后推进</TabsTab>
                  </TabsList>
                </Tabs>

                <button
                  type="button"
                  aria-pressed={guidedLeadForkSource}
                  onClick={() => void handleToggleGuidedLeadFork()}
                  className={cn(
                    'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                    guidedLeadForkSource
                      ? 'bg-[var(--surface-active)] text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
                      : 'bg-[var(--surface-pill)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'
                  )}
                >
                  <span>主控继承主对话</span>
                </button>

                <button
                  type="button"
                  aria-pressed={guidedSmallChangeSkipTester}
                  onClick={() => void handleToggleSmallChangeSkipTester()}
                  className={cn(
                    'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                    guidedSmallChangeSkipTester
                      ? 'bg-[var(--surface-active)] text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
                      : 'bg-[var(--surface-pill)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'
                  )}
                >
                  <span>小改动仅冒烟</span>
                </button>
              </div>
            </div>

            {/* Row 5: Triad autoloop project adaptation (verify allowlist, timeout, lead post-edit step) */}
            {scopeProjectId && (
              <TriadProjectAdaptRow
                key={`${scopeProjectId}:${teamProjectSettings?.updatedAt ?? 0}`}
                projectId={scopeProjectId}
                allowPrefixes={teamProjectSettings?.verifyCommandAllowPrefixes ?? EMPTY_PREFIXES}
                timeoutSec={teamProjectSettings?.verifyCommandTimeoutSec ?? 300}
                leadPostEditInstruction={teamProjectSettings?.leadPostEditInstruction ?? null}
                finalGateCommands={teamProjectSettings?.finalGateCommands ?? EMPTY_PREFIXES}
                mergeSameCapabilityInEco={teamProjectSettings?.mergeSameCapabilityInEco ?? true}
                onSaved={(msg) => feedback.triggerSuccess(msg)}
                onError={(msg) => feedback.triggerError(msg)}
              />
            )}
          </div>

          {/* Empty State or 3-Column Single-Layer Role Card Grid */}
          {roles.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--border-subtle)] py-16 text-center">
              <Users className="mb-3 size-8 text-[var(--text-tertiary)]" strokeWidth={1.5} />
              <p className="text-sm font-medium text-[var(--text-primary)]">
                为「{activeProject?.name ?? '当前工程'}」组建 AI 协作团队
              </p>
              <p className="mt-1 max-w-md text-xs text-[var(--text-tertiary)]">
                默认团队为主控 / 实施 / 测试三个角色，并自动匹配本机已安装的 CLI；也可以按需添加自定义角色。
              </p>
              <div className="mt-4 flex items-center gap-2">
                <Button
                  variant="primary"
                  size="sm"
                  disabled={applyingTeamPreset}
                  onClick={() => void handleApplyTeamPreset()}
                >
                  <Sparkles className="size-3.5" />
                  <span>使用默认三角色</span>
                </Button>
                <Button variant="ghost" size="sm" onClick={openCreateSheet}>
                  <Plus className="size-3.5" />
                  <span>自定义添加</span>
                </Button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(290px,1fr))] gap-3.5">
              {roles.map((role) => {
                const cfg = teamConfigByKey.get(role.roleKey)
                const slot = cfg?.teamSlot ?? inferLocalTeamSlot(role.roleKey, role.name)
                const isBot = role.assigneeType === 'bot'
                const effProvider: ProviderId =
                  role.provider ?? projectPref?.provider ?? settings.defaultProvider
                const effModelId: string | null =
                  role.provider !== null
                    ? role.modelId
                    : (projectPref?.modelId ?? settings.defaultModelId)
                const effEffort: EffortLevel = cfg?.effort ?? projectPref?.effort ?? 'high'
                const summary = extractShortRoleSummary(role.responsibilitiesMd, slot)

                return (
                  <div
                    key={role.id}
                    role="button"
                    tabIndex={0}
                    data-role-card={role.roleKey}
                    onClick={() => setSheetState({ mode: 'edit', roleId: role.id })}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        setSheetState({ mode: 'edit', roleId: role.id })
                      }
                    }}
                    className={cn(
                      'group flex cursor-pointer flex-col justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-4 text-left shadow-[var(--shadow-card)] transition-[border-color,background-color,box-shadow] duration-150 hover:border-[var(--border-composer-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                      !role.enabled && 'opacity-60'
                    )}
                  >
                    {/* Card Header: Persona Avatar + Name + Slot Pill */}
                    <div className="space-y-2.5">
                      <div className="flex items-start gap-3">
                        <RoleAvatar
                          roleKey={role.roleKey}
                          name={role.name}
                          teamSlot={slot}
                          assigneeType={role.assigneeType}
                          size="md"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-[14.5px] font-semibold text-[var(--text-primary)]">
                              {role.name}
                            </span>
                            <span
                              title={role.enabled ? '已启用' : '已停用'}
                              className={cn(
                                'size-2 shrink-0 rounded-full',
                                role.enabled
                                  ? 'bg-emerald-500'
                                  : 'bg-[var(--text-tertiary)]/40'
                              )}
                            />
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            <span className="rounded-md bg-[var(--surface-pill)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)]">
                              {TEAM_ROLE_SLOT_META[slot].shortLabel}
                            </span>
                            {!isBot && (
                              <span className="rounded-md bg-emerald-500/10 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:bg-emerald-500/18 dark:text-emerald-300">
                                真人把关
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* 2-line concise summary */}
                      <p className="line-clamp-2 min-h-[34px] text-xs leading-relaxed text-[var(--text-secondary)]">
                        {summary}
                      </p>
                    </div>

                    {/* Card Footer: Inline Chat-Identical Model Picker + Details Hint */}
                    <div
                      className="flex items-center justify-between gap-2 border-t border-[var(--border-whisper)] pt-3"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {isBot ? (
                        <ModelPickerPopover
                          provider={effProvider}
                          modelId={effModelId}
                          effort={effEffort}
                          side="bottom"
                          align="start"
                          triggerVariant="compact"
                          showEffortBadge
                          allowInheritDefault
                          isInherited={role.provider === null}
                          showDefaultWhenModelNull={role.provider !== null}
                          onSelectInheritDefault={() => void handleQuickResetInherit(role)}
                          onChange={(next) => void handleQuickModelChange(role, next)}
                        />
                      ) : (
                        <span className="inline-flex h-6 items-center gap-1 rounded-md bg-[var(--surface-hover)] px-2 text-[11px] text-[var(--text-secondary)]">
                          <User className="size-3" />
                          <span>{role.assigneeName || '项目负责人'}</span>
                        </span>
                      )}

                      <button
                        type="button"
                        onClick={() => setSheetState({ mode: 'edit', roleId: role.id })}
                        className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded-md px-1.5 py-1 text-[11px] font-medium text-[var(--text-tertiary)] transition-colors group-hover:text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
                      >
                        <span>详情</span>
                        <ArrowRight className="size-3 transition-transform group-hover:translate-x-0.5" />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      {/* Single-Layer Right Slide-Over Sheet for Role Detail & Settings */}
      <Sheet
        open={sheetState !== null}
        onOpenChange={(open) => {
          if (!open) setSheetState(null)
        }}
      >
        <SheetPortal>
          <SheetBackdrop />
          <SheetPopup side="right" className="w-[min(560px,94vw)]">
            {sheetState && (
              <RoleDetailSheetContent
                key={
                  sheetState.mode === 'create'
                    ? `new:${scopeProjectId}:${sheetState.sessionKey}`
                    : `${activeSheetRole?.id}:${activeSheetRole?.updatedAt}:${activeSheetRole ? (teamConfigByKey.get(activeSheetRole.roleKey)?.updatedAt ?? 0) : 0}`
                }
                projectId={scopeProjectId}
                project={activeProject}
                role={activeSheetRole}
                teamConfig={
                  activeSheetRole ? (teamConfigByKey.get(activeSheetRole.roleKey) ?? null) : null
                }
                allRoles={roles}
                bots={bots}
                onSaved={() => {}}
                onDeleted={() => setSheetState(null)}
                onClose={() => setSheetState(null)}
                onOpenBotsTab={() => {
                  setSheetState(null)
                  onOpenBotsTab()
                }}
                onOpenThread={onOpenThread}
              />
            )}
          </SheetPopup>
        </SheetPortal>
      </Sheet>
    </div>
  )
}
