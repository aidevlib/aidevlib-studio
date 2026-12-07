import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  AlertTriangle,
  Bot,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  Eye,
  FileText,
  Flag,
  Folder,
  FolderGit2,
  LayoutGrid,
  Loader2,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Plus,
  Save,
  Sparkles,
  Trash2,
  User,
  X
} from 'lucide-react'
import type {
  MilestoneStatus,
  ProjectMilestoneRecord,
  ProjectRecord,
  ProjectRoleRecord,
  SpecPackageRecord,
  WorkItemRecord
} from '@aidevlib/agent-chat-engine'
import { usePmStore } from '@/store/pm-store'
import { useWorkStore } from '@/store/work-store'
import {
  ContextualAiCopilotPanel,
  type CopilotQuickPrompt,
  type CopilotTriggerPrompt
} from '@/components/ai/ContextualAiCopilotPanel'
import {
  COPILOT_PATCH_FENCE_TAGS,
  type MilestonePatchPayload,
  parseMilestonePatch,
  summarizeMilestonePatch
} from '@/components/ai/copilot-patches'
import { StreamingMarkdown } from '@/components/markdown/StreamingMarkdown'
import { StatusGlyph } from '@/components/work/StatusGlyph'
import { Button } from '@/components/ui/button'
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
  MILESTONE_STATUS_META,
  MILESTONE_STATUS_ORDER,
  SPEC_STAGE_META,
  dateInputToTimestamp,
  formatDateShort,
  formatRelativeTimeShort,
  timestampToDateInput
} from './pm-constants'

export interface MilestoneDetailViewProps {
  projectId: string | null
  projects: readonly ProjectRecord[]
  milestone: ProjectMilestoneRecord | null
  roles: readonly ProjectRoleRecord[]
  specPackages: readonly SpecPackageRecord[]
  allMilestones: readonly ProjectMilestoneRecord[]
  onSaved?: (milestone: ProjectMilestoneRecord) => void
  onDeleted?: (milestoneId: string) => void
  onClose: () => void
  onSelectSpec: (specId: string) => void
  onCreateSpecForMilestone: (milestoneId: string, projectId: string) => void
  onOpenKanban: (projectId: string) => void
  onOpenThread?: (threadId: string) => void
}

const MILESTONE_QUICK_PROMPTS: CopilotQuickPrompt[] = [
  {
    label: '完善里程碑目标与验收标准',
    prompt:
      '请结合当前工程与已有背景，帮我完善这个里程碑的目标陈述、核心交付成果、非目标边界与可量化的验收标准，并输出 milestone-patch。',
    description: '补充清晰的交付范围与可验收标准'
  },
  {
    label: '拆解交付范围与候选规范需求',
    prompt:
      '请根据当前里程碑目标，拆解 3~5 项结构清晰、粒度适中的候选规范需求（suggestedSpecs），同时完善里程碑 goal 说明，输出 milestone-patch。',
    description: '生成可一键立项的关联 Spec 清单'
  },
  {
    label: '评估风险并给出合理排期',
    prompt:
      '请评估当前里程碑的潜在交付风险、依赖阻塞点，并结合起止日期给出更合理的排期建议与状态判断，输出 milestone-patch。',
    description: '识别关键风险并校准时间窗口'
  },
  {
    label: '结合现有规范检查缺口',
    prompt:
      '请对照本工程已有的规范需求列表和其它里程碑，检查当前里程碑是否存在范围遗漏、重复定义或验收缺口，并给出 milestone-patch 补齐建议。',
    description: '查漏补缺，对齐已有需求与迭代'
  }
]

const MILESTONE_GOAL_PLACEHOLDER = `## 核心目标
描述该里程碑要解决的关键问题与业务/技术价值…

## 交付范围
- 交付项 1
- 交付项 2

## 验收标准
- [ ] 核心主流程打通并通过回归测试
- [ ] 关键指标 / 性能 / 安全边界满足要求

## 非目标与风险边界
- 明确本期不纳入的内容及已知依赖风险`

export function MilestoneDetailView({
  projectId,
  projects,
  milestone,
  roles,
  specPackages,
  allMilestones,
  onSaved,
  onDeleted,
  onClose,
  onSelectSpec,
  onCreateSpecForMilestone,
  onOpenKanban,
  onOpenThread
}: MilestoneDetailViewProps): React.JSX.Element {
  const createMilestone = usePmStore((s) => s.createMilestone)
  const updateMilestone = usePmStore((s) => s.updateMilestone)
  const deleteMilestone = usePmStore((s) => s.deleteMilestone)
  const createSpecPackage = usePmStore((s) => s.createSpecPackage)
  const openWorkItemDetail = useWorkStore((s) => s.openWorkItemDetail)

  const feedback = useZoneFeedback()

  const initialProjectId = milestone?.projectId ?? projectId ?? projects[0]?.id ?? ''
  const [persistedMilestone, setPersistedMilestone] = useState<ProjectMilestoneRecord | null>(
    milestone
  )

  // Keep persistedMilestone synced when parent store updates the same milestone record
  const activeMilestone = useMemo(() => {
    const id = persistedMilestone?.id ?? milestone?.id
    if (!id) return null
    return allMilestones.find((m) => m.id === id) ?? persistedMilestone ?? milestone
  }, [allMilestones, milestone, persistedMilestone])

  const isEdit = activeMilestone !== null

  const [targetProjectId, setTargetProjectId] = useState(
    activeMilestone?.projectId ?? initialProjectId
  )
  const [title, setTitle] = useState(activeMilestone?.title ?? '')
  const [code, setCode] = useState(activeMilestone?.code ?? '')
  const [goal, setGoal] = useState(activeMilestone?.goal ?? '')
  const [status, setStatus] = useState<MilestoneStatus>(activeMilestone?.status ?? 'planned')
  const [startDateStr, setStartDateStr] = useState(timestampToDateInput(activeMilestone?.startDate))
  const [targetDateStr, setTargetDateStr] = useState(
    timestampToDateInput(activeMilestone?.targetDate)
  )
  const [ownerRoleId, setOwnerRoleId] = useState<string | null>(
    activeMilestone?.ownerRoleId ?? null
  )
  const [progressMode, setProgressMode] = useState<'auto' | 'manual'>(
    activeMilestone?.progressOverride !== null && activeMilestone?.progressOverride !== undefined
      ? 'manual'
      : 'auto'
  )
  const [progressValue, setProgressValue] = useState<string>(
    activeMilestone?.progressOverride !== null && activeMilestone?.progressOverride !== undefined
      ? String(activeMilestone.progressOverride)
      : '0'
  )
  const [goalViewMode, setGoalViewMode] = useState<'edit' | 'preview'>(
    activeMilestone?.goal?.trim() ? 'preview' : 'edit'
  )

  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [copilotOpen, setCopilotOpen] = useState(true)
  const [copilotTrigger, setCopilotTrigger] = useState<CopilotTriggerPrompt | null>(null)
  const triggerNonceRef = useRef(0)

  // Keep a stable entityKey for the current editor session so saving a brand-new draft
  // does not wipe the active AI Copilot conversation mid-session.
  const [copilotEntityKey] = useState<string>(() =>
    milestone
      ? `milestone:${milestone.id}`
      : `milestone:draft:${initialProjectId || 'all'}`
  )

  // Linked work items state (anti-jitter: keep previous data dimmed while reloading)
  const [workItemsState, setWorkItemsState] = useState<{
    milestoneId: string
    items: WorkItemRecord[]
  } | null>(null)

  const activeMilestoneId = activeMilestone?.id ?? null
  const activeMilestoneProjectId = activeMilestone?.projectId ?? targetProjectId

  useEffect(() => {
    if (!activeMilestoneId || !activeMilestoneProjectId) {
      return
    }
    let cancelled = false
    void window.workbenchApi
      .listWorkItems(activeMilestoneProjectId, { milestoneId: activeMilestoneId })
      .then((items) => {
        if (!cancelled) {
          setWorkItemsState({ milestoneId: activeMilestoneId, items })
        }
      })
      .catch(() => {
        if (!cancelled) {
          setWorkItemsState((prev) =>
            prev?.milestoneId === activeMilestoneId
              ? prev
              : { milestoneId: activeMilestoneId, items: prev?.items ?? [] }
          )
        }
      })
    return () => {
      cancelled = true
    }
  }, [activeMilestoneId, activeMilestoneProjectId])

  const linkedWorkItems = useMemo(
    () => (activeMilestoneId ? (workItemsState?.items ?? []) : []),
    [activeMilestoneId, workItemsState]
  )
  const loadingWorkItems =
    Boolean(activeMilestoneId && activeMilestoneProjectId) &&
    workItemsState?.milestoneId !== activeMilestoneId

  const selectedProject = useMemo(
    () => projects.find((p) => p.id === targetProjectId) ?? null,
    [projects, targetProjectId]
  )
  const selectedRole = useMemo(
    () => (ownerRoleId ? (roles.find((r) => r.id === ownerRoleId) ?? null) : null),
    [ownerRoleId, roles]
  )
  const linkedSpecs = useMemo(() => {
    if (!activeMilestone) return []
    return specPackages.filter((sp) => sp.milestoneId === activeMilestone.id)
  }, [activeMilestone, specPackages])

  const workItemStats = useMemo(() => {
    const total = linkedWorkItems.length
    const done = linkedWorkItems.filter((item) => item.status === 'done').length
    const blocked = linkedWorkItems.filter((item) => item.status === 'blocked').length
    const percent = total > 0 ? Math.round((done / total) * 100) : null
    return { total, done, blocked, percent }
  }, [linkedWorkItems])

  const computedProgress = useMemo(() => {
    if (progressMode === 'manual') {
      const parsed = Number.parseInt(progressValue, 10)
      return {
        percent: Number.isFinite(parsed) ? Math.max(0, Math.min(100, parsed)) : 0,
        label: '手动覆盖'
      }
    }
    if (workItemStats.percent !== null) {
      return {
        percent: workItemStats.percent,
        label: `${workItemStats.done}/${workItemStats.total} 任务`
      }
    }
    if (status === 'completed' || status === 'archived') {
      return { percent: 100, label: '已完成' }
    }
    if (linkedSpecs.length > 0) {
      const stageWeights: Record<SpecPackageRecord['stage'], number> = {
        proposal: 10,
        spec: 30,
        plan: 50,
        implementing: 75,
        testing: 90,
        archived: 100
      }
      const avg = Math.round(
        linkedSpecs.reduce((acc, sp) => acc + (stageWeights[sp.stage] ?? 0), 0) / linkedSpecs.length
      )
      return { percent: avg, label: `${linkedSpecs.length} 规范估算` }
    }
    return {
      percent: status === 'active' ? 25 : status === 'at_risk' ? 40 : 0,
      label: '自动计算'
    }
  }, [linkedSpecs, progressMode, progressValue, status, workItemStats])

  const isDirty = useMemo(() => {
    if (!activeMilestone) {
      return Boolean(
        title.trim() ||
          code.trim() ||
          goal.trim() ||
          status !== 'planned' ||
          startDateStr ||
          targetDateStr ||
          ownerRoleId !== null ||
          progressMode === 'manual'
      )
    }
    const currentProgressOverride =
      progressMode === 'manual'
        ? Math.max(0, Math.min(100, Number.parseInt(progressValue, 10) || 0))
        : null
    return (
      title !== activeMilestone.title ||
      code !== activeMilestone.code ||
      goal !== activeMilestone.goal ||
      status !== activeMilestone.status ||
      startDateStr !== timestampToDateInput(activeMilestone.startDate) ||
      targetDateStr !== timestampToDateInput(activeMilestone.targetDate) ||
      ownerRoleId !== activeMilestone.ownerRoleId ||
      currentProgressOverride !== (activeMilestone.progressOverride ?? null)
    )
  }, [
    activeMilestone,
    code,
    goal,
    ownerRoleId,
    progressMode,
    progressValue,
    startDateStr,
    status,
    targetDateStr,
    title
  ])

  const persistCurrentMilestone = useCallback(
    async (fallbackTitle?: string): Promise<ProjectMilestoneRecord | null> => {
      const trimmedTitle = (title.trim() || fallbackTitle?.trim() || '').trim()
      if (!trimmedTitle) {
        feedback.triggerError('请输入里程碑标题')
        return null
      }
      if (!targetProjectId) {
        feedback.triggerError('请先选择一个归属工程')
        return null
      }

      let resolvedProgressOverride: number | null = null
      if (progressMode === 'manual') {
        const parsed = Number.parseInt(progressValue, 10)
        resolvedProgressOverride = Number.isFinite(parsed) ? Math.max(0, Math.min(100, parsed)) : 0
      }

      const startDate = dateInputToTimestamp(startDateStr)
      const targetDate = dateInputToTimestamp(targetDateStr)

      setSaving(true)
      try {
        if (activeMilestone) {
          const updated = await updateMilestone(activeMilestone.id, {
            ...(code.trim() ? { code: code.trim() } : {}),
            title: trimmedTitle,
            goal: goal.trim(),
            status,
            startDate,
            targetDate,
            completedAt: status === 'completed' ? (activeMilestone.completedAt ?? Date.now()) : null,
            ownerRoleId,
            progressOverride: resolvedProgressOverride
          })
          if (updated) {
            setPersistedMilestone(updated)
            setCode(updated.code)
            setTitle(updated.title)
            setGoal(updated.goal)
            feedback.triggerSuccess(`已保存里程碑 ${updated.code}`)
            onSaved?.(updated)
            return updated
          }
          return activeMilestone
        }

        const created = await createMilestone({
          projectId: targetProjectId,
          ...(code.trim() ? { code: code.trim() } : {}),
          title: trimmedTitle,
          goal: goal.trim(),
          status,
          startDate,
          targetDate,
          completedAt: status === 'completed' ? Date.now() : null,
          ownerRoleId,
          progressOverride: resolvedProgressOverride
        })
        // Copy draft copilot thread binding to the newly created milestone key
        try {
          const draftThread = window.localStorage.getItem(
            `workbench.copilot.thread.${copilotEntityKey}`
          )
          if (draftThread) {
            window.localStorage.setItem(`workbench.copilot.thread.milestone:${created.id}`, draftThread)
          }
        } catch {
          // Ignore storage restrictions
        }
        setPersistedMilestone(created)
        setCode(created.code)
        setTitle(created.title)
        setGoal(created.goal)
        feedback.triggerSuccess(`已创建里程碑 ${created.code} · ${created.title}`)
        onSaved?.(created)
        return created
      } catch (err) {
        feedback.triggerError(err instanceof Error ? err.message : '保存失败，请稍后重试')
        return null
      } finally {
        setSaving(false)
      }
    },
    [
      activeMilestone,
      code,
      copilotEntityKey,
      createMilestone,
      feedback,
      goal,
      onSaved,
      ownerRoleId,
      progressMode,
      progressValue,
      startDateStr,
      status,
      targetDateStr,
      targetProjectId,
      title,
      updateMilestone
    ]
  )

  const handleSaveClick = useCallback(async (): Promise<void> => {
    if (saving) return
    await persistCurrentMilestone()
  }, [persistCurrentMilestone, saving])

  // Cmd+S / Ctrl+S global save shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.isComposing || e.keyCode === 229) return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void handleSaveClick()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handleSaveClick])

  const handleDelete = async (): Promise<void> => {
    if (!activeMilestone || deleting) return
    setDeleting(true)
    try {
      await deleteMilestone(activeMilestone.id)
      showToast(`已删除里程碑 ${activeMilestone.code}`, 'info')
      onDeleted?.(activeMilestone.id)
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

  const handleCreateSpecClick = async (): Promise<void> => {
    let targetMs = activeMilestone
    if (!targetMs) {
      if (!title.trim()) {
        feedback.triggerWarning('请先填写里程碑标题并保存，再立项关联规范')
        return
      }
      targetMs = await persistCurrentMilestone()
      if (!targetMs) return
    }
    onCreateSpecForMilestone(targetMs.id, targetMs.projectId)
  }

  const getSystemContextPrompt = useCallback((): string => {
    const projectLabel = selectedProject
      ? `${selectedProject.name} (${selectedProject.rootPath})`
      : '未指定工程'
    const otherMilestones = allMilestones
      .filter((m) => m.projectId === targetProjectId && m.id !== activeMilestone?.id)
      .slice(0, 8)
      .map(
        (m) =>
          `- ${m.code} ${m.title} [${MILESTONE_STATUS_META[m.status].label}, 截止 ${formatDateShort(m.targetDate)}]`
      )
      .join('\n')

    const projectSpecs = specPackages
      .filter((sp) => sp.projectId === targetProjectId)
      .slice(0, 12)
      .map(
        (sp) =>
          `- ${sp.code} ${sp.title} [${SPEC_STAGE_META[sp.stage].label}]${sp.milestoneId === activeMilestone?.id ? ' (已关联本里程碑)' : ''}`
      )
      .join('\n')

    return [
      '你是项目里程碑规划与交付顾问（AI-Native PM Copilot）。',
      `当前工程：${projectLabel}`,
      '',
      '【当前编辑中的里程碑草稿】',
      `- 编号：${code.trim() || '(自动生成)'}`,
      `- 标题：${title.trim() || '(未命名)'}`,
      `- 状态：${status} (${MILESTONE_STATUS_META[status].label})`,
      `- 开始日期：${startDateStr || '未设定'}`,
      `- 目标截止日：${targetDateStr || '未设定'}`,
      `- 负责角色：${selectedRole ? `${selectedRole.name} (${selectedRole.assigneeType})` : '未指定'}`,
      `- 进度模式：${progressMode === 'manual' ? `手动 ${progressValue}%` : `自动计算 (${computedProgress.percent}%)`}`,
      '- 当前目标与验收文档：',
      goal.trim() || '(空白)',
      '',
      otherMilestones ? `【本工程其他里程碑】\n${otherMilestones}` : '',
      projectSpecs ? `【本工程现有规范需求】\n${projectSpecs}` : '',
      '',
      '【结构化输出规范】',
      '当你提出修改里程碑内容、排期或拆解候选规范需求时，请先用简洁中文说明思路，然后在回复末尾附带一个合法的 JSON 代码块，语言标签必须为 `milestone-patch`：',
      '```milestone-patch',
      '{',
      '  "title": "可选，优化后的里程碑标题",',
      '  "code": "可选，例如 M-002",',
      '  "status": "可选，planned | active | at_risk | completed | archived",',
      '  "startDate": "可选，YYYY-MM-DD 或 null",',
      '  "targetDate": "可选，YYYY-MM-DD 或 null",',
      '  "progressOverride": "可选，0-100 数字或 null 表示自动计算",',
      '  "goal": "可选，完整的 Markdown 目标、交付范围、验收标准与风险边界",',
      '  "suggestedSpecs": [{ "title": "候选规范标题", "summary": "一句话背景与目标" }],',
      '  "summary": "一句话概括本次建议"',
      '}',
      '```',
      '只输出需要变更的字段，不要编造不存在的文件路径。'
    ]
      .filter(Boolean)
      .join('\n')
  }, [
    activeMilestone?.id,
    allMilestones,
    code,
    computedProgress.percent,
    goal,
    progressMode,
    progressValue,
    selectedProject,
    selectedRole,
    specPackages,
    startDateStr,
    status,
    targetDateStr,
    targetProjectId,
    title
  ])

  const handleApplyPatch = useCallback(
    (patch: MilestonePatchPayload): void => {
      if (patch.title !== undefined) setTitle(patch.title)
      if (patch.code !== undefined) setCode(patch.code)
      if (patch.goal !== undefined) {
        setGoal(patch.goal)
        setGoalViewMode('edit')
      }
      if (patch.status !== undefined) setStatus(patch.status)
      if (patch.startDate !== undefined) setStartDateStr(patch.startDate ?? '')
      if (patch.targetDate !== undefined) setTargetDateStr(patch.targetDate ?? '')
      if (patch.progressOverride !== undefined) {
        if (patch.progressOverride === null) {
          setProgressMode('auto')
        } else {
          setProgressMode('manual')
          setProgressValue(String(patch.progressOverride))
        }
      }
      feedback.triggerSuccess('已将 AI 方案写入里程碑表单，确认无误后按 ⌘S 或点击「保存」生效')
    },
    [feedback]
  )

  const handleCreateSuggestedSpecs = useCallback(
    async (patch: MilestonePatchPayload): Promise<void> => {
      const suggestions = patch.suggestedSpecs
      if (!suggestions || suggestions.length === 0) return

      let ensuredMilestone = activeMilestone
      if (!ensuredMilestone) {
        ensuredMilestone = await persistCurrentMilestone(patch.title || '新里程碑')
        if (!ensuredMilestone) {
          throw new Error('请先输入里程碑标题，再批量创建关联规范')
        }
      }

      const existingTitles = new Set(
        specPackages
          .filter((sp) => sp.milestoneId === ensuredMilestone.id)
          .map((sp) => sp.title.trim().toLowerCase())
      )

      let createdCount = 0
      let skippedCount = 0
      for (const item of suggestions) {
        const cleanTitle = item.title.trim()
        if (!cleanTitle) continue
        if (existingTitles.has(cleanTitle.toLowerCase())) {
          skippedCount += 1
          continue
        }
        await createSpecPackage({
          projectId: ensuredMilestone.projectId,
          milestoneId: ensuredMilestone.id,
          title: cleanTitle,
          summary: (item.summary ?? '').trim(),
          stage: 'proposal'
        })
        existingTitles.add(cleanTitle.toLowerCase())
        createdCount += 1
      }

      if (createdCount > 0) {
        const msg =
          skippedCount > 0
            ? `已为 ${ensuredMilestone.code} 创建 ${createdCount} 项关联规范（跳过 ${skippedCount} 项重名）`
            : `已为 ${ensuredMilestone.code} 创建 ${createdCount} 项关联规范需求`
        feedback.triggerSuccess(msg)
        showToast(msg, 'success')
      } else {
        feedback.triggerWarning('候选规范需求均已关联到当前里程碑')
      }
    },
    [activeMilestone, createSpecPackage, feedback, persistCurrentMilestone, specPackages]
  )

  const patchAction = useMemo(
    () => ({
      label: '一键应用到里程碑',
      onApply: handleApplyPatch,
      secondaryAction: {
        label: (patch: MilestonePatchPayload): string | null =>
          patch.suggestedSpecs && patch.suggestedSpecs.length > 0
            ? `一键创建 ${patch.suggestedSpecs.length} 项关联规范`
            : null,
        onAction: handleCreateSuggestedSpecs
      }
    }),
    [handleApplyPatch, handleCreateSuggestedSpecs]
  )

  const statusMeta = MILESTONE_STATUS_META[status]

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden bg-[var(--surface-canvas)]">
      {/* Left Document-First Milestone Canvas */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {/* Compact Top Action Bar (Zero duplicate back arrows) */}
        <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-whisper)] px-6">
          <div className="flex min-w-0 items-center gap-2">
            <input
              type="text"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault()
                  void handleSaveClick()
                }
              }}
              aria-label="里程碑编号"
              placeholder="自动 M-001"
              className="h-6 w-[88px] shrink-0 rounded-md bg-[var(--surface-pill)] px-2 font-mono text-[11px] font-medium text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
            />
            <span
              className={cn(
                'inline-flex h-5 shrink-0 items-center gap-1 rounded-full px-2 text-[11px] font-medium',
                statusMeta.pillClass
              )}
            >
              <span className={cn('size-1.5 rounded-full', statusMeta.dotClass)} />
              <span>{statusMeta.label}</span>
            </span>
            {isDirty ? (
              <span className="truncate text-[11px] text-amber-600 dark:text-amber-400">
                有未保存修改（⌘S）
              </span>
            ) : !isEdit ? (
              <span className="truncate text-[11px] text-[var(--text-tertiary)]">新建草稿</span>
            ) : (
              <span className="truncate text-[11px] text-[var(--text-tertiary)]">
                更新于 {formatRelativeTimeShort(activeMilestone.updatedAt)}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {isEdit && !confirmDelete && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setConfirmDelete(true)}
                className="text-[var(--text-secondary)] hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400"
              >
                <Trash2 className="size-3.5" />
                <span>删除</span>
              </Button>
            )}

            <Button
              variant={copilotOpen ? 'soft' : 'ghost'}
              size="sm"
              onClick={() => setCopilotOpen((v) => !v)}
            >
              {copilotOpen ? (
                <PanelRightClose className="size-3.5" />
              ) : (
                <PanelRightOpen className="size-3.5" />
              )}
              <span>AI 助手</span>
            </Button>

            <Button
              variant="primary"
              size="sm"
              disabled={saving || !title.trim()}
              onClick={() => void handleSaveClick()}
            >
              {saving ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Save className="size-3.5" />
              )}
              <span>{isEdit ? '保存里程碑' : '创建里程碑'}</span>
            </Button>
          </div>
        </div>

        {/* Inline Delete Confirmation Bar (borderless semantic tint, zero modal) */}
        {isEdit && confirmDelete && (
          <div className="flex shrink-0 items-center justify-between gap-3 bg-rose-500/[0.07] px-6 py-2.5 text-xs text-rose-700 dark:bg-rose-500/[0.12] dark:text-rose-300">
            <span className="flex items-center gap-1.5">
              <AlertTriangle className="size-3.5 shrink-0" />
              <span>
                确认删除里程碑 {activeMilestone.code}？关联的规范需求与看板任务将保留并解除绑定。
              </span>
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
                <span>确认删除</span>
              </Button>
            </div>
          </div>
        )}

        {/* Borderless In-Place Semantic Feedback Strip */}
        {feedback.tone !== 'idle' && feedback.message && (
          <div
            className={cn(
              'flex shrink-0 items-center justify-between gap-2 px-6 py-2 text-xs',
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

        {/* Scrollable Document Body */}
        <div className="thin-scroll min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable] px-8 py-6">
          <div className="mx-auto w-full max-w-[820px]">
            {/* Large Borderless Document Title */}
            <input
              type="text"
              autoFocus={!isEdit}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault()
                  void handleSaveClick()
                }
              }}
              aria-label="里程碑标题"
              placeholder="未命名里程碑，例如：v1.2 多端协同发布"
              className="w-full rounded-md bg-transparent px-1 py-1 text-2xl font-semibold tracking-tight text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)]/75 focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
            />

            {/* Inline Horizontal Hairline Property Strip (ZERO nested cards) */}
            <div className="mt-4 border-y border-[var(--border-whisper)] py-3">
              <div className="-m-1 flex flex-wrap items-center gap-x-5 gap-y-2.5 p-1 text-xs">
                {/* 所属项目 */}
                <div className="flex items-center gap-1.5">
                  <span className="text-[var(--text-tertiary)]">工程</span>
                  {!isEdit && projects.length > 1 ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <button
                            type="button"
                            className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md bg-[var(--surface-pill)] px-2 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                          >
                            {selectedProject?.isGitRepo ? (
                              <FolderGit2 className="size-3 text-[var(--text-secondary)]" />
                            ) : (
                              <Folder className="size-3 text-[var(--text-secondary)]" />
                            )}
                            <span className="max-w-[140px] truncate">
                              {selectedProject?.name ?? '选择工程'}
                            </span>
                            <ChevronDown className="size-3 text-[var(--text-tertiary)]" />
                          </button>
                        }
                      />
                      <DropdownMenuContent side="bottom" align="start" className="w-[240px]">
                        {projects.map((proj) => {
                          const active = proj.id === targetProjectId
                          return (
                            <DropdownMenuItem
                              key={proj.id}
                              onClick={() => setTargetProjectId(proj.id)}
                              className={cn(active && 'bg-[var(--surface-active)] font-medium')}
                            >
                              <span className="min-w-0 flex-1 truncate">{proj.name}</span>
                              {active && <Check className="size-3.5 shrink-0" />}
                            </DropdownMenuItem>
                          )
                        })}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : (
                    <span className="inline-flex h-7 items-center gap-1.5 rounded-md bg-[var(--surface-pill)]/70 px-2 text-xs font-medium text-[var(--text-primary)]">
                      {selectedProject?.isGitRepo ? (
                        <FolderGit2 className="size-3 text-[var(--text-secondary)]" />
                      ) : (
                        <Folder className="size-3 text-[var(--text-secondary)]" />
                      )}
                      <span className="max-w-[150px] truncate">
                        {selectedProject?.name ?? '当前工程'}
                      </span>
                    </span>
                  )}
                </div>

                {/* 状态 */}
                <div className="flex items-center gap-1.5">
                  <span className="text-[var(--text-tertiary)]">状态</span>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <button
                          type="button"
                          className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md bg-[var(--surface-pill)] px-2 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                        >
                          <span className={cn('size-1.5 rounded-full', statusMeta.dotClass)} />
                          <span>{statusMeta.label}</span>
                          <ChevronDown className="size-3 text-[var(--text-tertiary)]" />
                        </button>
                      }
                    />
                    <DropdownMenuContent side="bottom" align="start" className="w-[160px]">
                      {MILESTONE_STATUS_ORDER.map((st) => {
                        const active = st === status
                        return (
                          <DropdownMenuItem
                            key={st}
                            onClick={() => setStatus(st)}
                            className={cn(active && 'bg-[var(--surface-active)] font-medium')}
                          >
                            <span
                              className={cn(
                                'size-1.5 shrink-0 rounded-full',
                                MILESTONE_STATUS_META[st].dotClass
                              )}
                            />
                            <span className="flex-1">{MILESTONE_STATUS_META[st].label}</span>
                            {active && <Check className="size-3.5 shrink-0" />}
                          </DropdownMenuItem>
                        )
                      })}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>

                {/* 起止日期 */}
                <div className="flex items-center gap-1.5">
                  <Calendar className="size-3.5 text-[var(--text-tertiary)]" />
                  <input
                    type="date"
                    aria-label="开始日期"
                    value={startDateStr}
                    onChange={(e) => setStartDateStr(e.target.value)}
                    className="h-7 rounded-md bg-[var(--surface-pill)] px-2 text-xs tabular-nums text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                  />
                  <span className="text-[var(--text-tertiary)]">~</span>
                  <input
                    type="date"
                    aria-label="目标截止日"
                    value={targetDateStr}
                    onChange={(e) => setTargetDateStr(e.target.value)}
                    className="h-7 rounded-md bg-[var(--surface-pill)] px-2 text-xs tabular-nums text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                  />
                </div>

                {/* 负责角色 */}
                <div className="flex items-center gap-1.5">
                  <span className="text-[var(--text-tertiary)]">负责角色</span>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <button
                          type="button"
                          className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md bg-[var(--surface-pill)] px-2 text-xs text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                        >
                          {selectedRole ? (
                            <>
                              {selectedRole.assigneeType === 'bot' ? (
                                <Bot className="size-3 text-[var(--text-secondary)]" />
                              ) : (
                                <User className="size-3 text-[var(--text-secondary)]" />
                              )}
                              <span className="max-w-[120px] truncate font-medium">
                                {selectedRole.name}
                              </span>
                            </>
                          ) : (
                            <span className="text-[var(--text-tertiary)]">未指定</span>
                          )}
                          <ChevronDown className="size-3 text-[var(--text-tertiary)]" />
                        </button>
                      }
                    />
                    <DropdownMenuContent side="bottom" align="start" className="w-[220px]">
                      <DropdownMenuItem
                        onClick={() => setOwnerRoleId(null)}
                        className={cn(ownerRoleId === null && 'bg-[var(--surface-active)] font-medium')}
                      >
                        <span className="flex-1 text-[var(--text-secondary)]">未指定</span>
                        {ownerRoleId === null && <Check className="size-3.5 shrink-0" />}
                      </DropdownMenuItem>
                      {roles.length > 0 && <DropdownMenuSeparator />}
                      {roles.map((role) => {
                        const active = role.id === ownerRoleId
                        return (
                          <DropdownMenuItem
                            key={role.id}
                            onClick={() => setOwnerRoleId(role.id)}
                            className={cn(active && 'bg-[var(--surface-active)] font-medium')}
                          >
                            {role.assigneeType === 'bot' ? (
                              <Bot className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                            ) : (
                              <User className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                            )}
                            <span className="min-w-0 flex-1 truncate">{role.name}</span>
                            {active && <Check className="size-3.5 shrink-0" />}
                          </DropdownMenuItem>
                        )
                      })}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>

                {/* 进度计算 */}
                <div className="flex items-center gap-2">
                  <span className="text-[var(--text-tertiary)]">进度</span>
                  <Tabs
                    value={progressMode}
                    onValueChange={(value) => {
                      if (value === 'auto' || value === 'manual') {
                        setProgressMode(value)
                      }
                    }}
                  >
                    <TabsList size="sm" variant="pill">
                      <TabsTab value="auto">自动</TabsTab>
                      <TabsTab value="manual">手动</TabsTab>
                    </TabsList>
                  </Tabs>
                  {progressMode === 'manual' ? (
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        min={0}
                        max={100}
                        aria-label="手动进度百分比"
                        value={progressValue}
                        onChange={(e) => setProgressValue(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing || e.keyCode === 229) return
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            void handleSaveClick()
                          }
                        }}
                        className="h-7 w-14 rounded-md bg-[var(--surface-pill)] px-2 text-center text-xs tabular-nums text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                      />
                      <span className="text-[var(--text-tertiary)]">%</span>
                    </div>
                  ) : (
                    <span className="font-medium tabular-nums text-[var(--text-primary)]">
                      {computedProgress.percent}%
                      <span className="ml-1 font-normal text-[var(--text-tertiary)]">
                        ({computedProgress.label})
                      </span>
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Spacious Markdown Goal / Scope / Acceptance Document */}
            <section className="mt-6">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-semibold text-[var(--text-primary)]">
                  目标、交付范围与验收标准（Markdown）
                </h2>
                <div className="flex items-center gap-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      handleTriggerCopilot(
                        '请帮我润色并完善当前里程碑的目标陈述、交付范围、验收标准与风险边界，输出 milestone-patch。'
                      )
                    }
                    className="h-7 text-xs text-blue-600 hover:bg-blue-500/10 hover:text-blue-600 dark:text-blue-400"
                  >
                    <Sparkles className="size-3.5" />
                    <span>让 AI 完善里程碑描述</span>
                  </Button>

                  <Tabs
                    value={goalViewMode}
                    onValueChange={(value) => {
                      if (value === 'edit' || value === 'preview') setGoalViewMode(value)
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
              </div>

              {goalViewMode === 'edit' ? (
                <textarea
                  value={goal}
                  onChange={(e) => setGoal(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return
                    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                      e.preventDefault()
                      void handleSaveClick()
                    }
                  }}
                  placeholder={MILESTONE_GOAL_PLACEHOLDER}
                  aria-label="里程碑目标与验收文档"
                  className="thin-scroll min-h-[240px] w-full resize-y rounded-lg bg-[var(--surface-pill)]/55 p-4 font-mono text-[13px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                />
              ) : goal.trim() ? (
                <div className="min-h-[200px] border-t border-[var(--border-whisper)] pt-3">
                  <StreamingMarkdown content={goal} className="text-[13.5px] leading-relaxed" />
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center border-t border-[var(--border-whisper)] py-10 text-center">
                  <Flag className="mb-2 size-6 text-[var(--text-tertiary)]" strokeWidth={1.5} />
                  <p className="text-xs text-[var(--text-secondary)]">
                    尚未编写里程碑目标与验收文档
                  </p>
                  <div className="mt-3 flex items-center gap-2">
                    <Button
                      variant="soft"
                      size="sm"
                      onClick={() =>
                        handleTriggerCopilot(
                          '请根据当前工程与里程碑标题，起草一份完整的目标、交付范围与验收标准文档，并输出 milestone-patch。'
                        )
                      }
                    >
                      <Sparkles className="size-3.5" />
                      <span>用 AI 起草文档</span>
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setGoalViewMode('edit')}>
                      <Pencil className="size-3.5" />
                      <span>手动编写</span>
                    </Button>
                  </div>
                </div>
              )}
            </section>

            {/* Linked Entities Section — Flat divide-y hairlines, ZERO nested cards */}
            <div className="mt-8 space-y-7 border-t border-[var(--border-whisper)] pt-6">
              {/* 1. Linked Spec Packages */}
              <section>
                <div className="mb-2.5 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <FileText className="size-3.5 text-[var(--text-secondary)]" />
                    <h3 className="text-xs font-semibold text-[var(--text-primary)]">
                      关联规范需求（Spec Packages）
                    </h3>
                    <span className="text-xs tabular-nums text-[var(--text-tertiary)]">
                      {linkedSpecs.length}
                    </span>
                  </div>
                  <Button
                    variant="soft"
                    size="sm"
                    onClick={() => void handleCreateSpecClick()}
                  >
                    <Plus className="size-3.5" />
                    <span>立项关联规范</span>
                  </Button>
                </div>

                {linkedSpecs.length === 0 ? (
                  <div className="border-t border-[var(--border-whisper)] py-5 text-xs text-[var(--text-tertiary)]">
                    {isEdit
                      ? '暂无关联规范需求。点击右上角「立项关联规范」，或让右侧 AI 助手拆解候选规范清单并一键创建。'
                      : '保存里程碑后即可关联或一键批量创建规范需求。'}
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--border-whisper)] border-t border-b border-[var(--border-whisper)]">
                    {linkedSpecs.map((sp) => {
                      const stageMeta = SPEC_STAGE_META[sp.stage]
                      return (
                        <button
                          key={sp.id}
                          type="button"
                          onClick={() => onSelectSpec(sp.id)}
                          className="flex w-full cursor-pointer items-center gap-3 px-2 py-2.5 text-left transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                        >
                          <span className="w-16 shrink-0 font-mono text-[11px] text-[var(--text-tertiary)]">
                            {sp.code}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-xs font-medium text-[var(--text-primary)]">
                            {sp.title}
                          </span>
                          <span
                            className={cn(
                              'inline-flex h-5 shrink-0 items-center rounded-full px-2 text-[10.5px] font-medium',
                              stageMeta.pillClass
                            )}
                          >
                            {stageMeta.label}
                          </span>
                          <span className="w-20 shrink-0 text-right text-[11px] tabular-nums text-[var(--text-tertiary)]">
                            {formatRelativeTimeShort(sp.updatedAt)}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                )}
              </section>

              {/* 2. Linked Kanban Work Items */}
              <section>
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <LayoutGrid className="size-3.5 text-[var(--text-secondary)]" />
                    <h3 className="text-xs font-semibold text-[var(--text-primary)]">
                      关联看板任务（Work Items）
                    </h3>
                    <span className="text-xs tabular-nums text-[var(--text-tertiary)]">
                      {workItemStats.done}/{workItemStats.total} 已完成
                      {workItemStats.percent !== null ? ` · ${workItemStats.percent}%` : ''}
                      {workItemStats.blocked > 0 && (
                        <span className="ml-1 text-rose-600 dark:text-rose-400">
                          · {workItemStats.blocked} 阻塞
                        </span>
                      )}
                    </span>
                  </div>

                  {targetProjectId && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => onOpenKanban(targetProjectId)}
                    >
                      <LayoutGrid className="size-3.5" />
                      <span>打开看板</span>
                    </Button>
                  )}
                </div>

                {workItemStats.total > 0 && (
                  <div className="mb-3 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-pill)]">
                    <div
                      className={cn(
                        'h-full rounded-full transition-[width] duration-300',
                        workItemStats.blocked > 0
                          ? 'bg-amber-500'
                          : (workItemStats.percent ?? 0) >= 100
                            ? 'bg-emerald-500'
                            : 'bg-[var(--primary-bg)]'
                      )}
                      style={{ width: `${workItemStats.percent ?? 0}%` }}
                    />
                  </div>
                )}

                <div
                  className={cn(
                    'transition-opacity duration-150',
                    loadingWorkItems && 'opacity-60'
                  )}
                >
                  {linkedWorkItems.length === 0 ? (
                    <div className="border-t border-[var(--border-whisper)] py-5 text-xs text-[var(--text-tertiary)]">
                      {isEdit
                        ? '尚无关联到此里程碑的看板任务。将关联规范拆解到看板后，任务进度会自动汇总到这里。'
                        : '保存里程碑并拆解规范后，关联任务会在此展示。'}
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--border-whisper)] border-t border-b border-[var(--border-whisper)]">
                      {linkedWorkItems.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => openWorkItemDetail(item.id)}
                          className="flex w-full cursor-pointer items-center gap-2.5 px-2 py-2.5 text-left transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                        >
                          <StatusGlyph status={item.status} className="size-4 shrink-0" />
                          <span className="w-16 shrink-0 font-mono text-[11px] text-[var(--text-tertiary)]">
                            {item.code}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-xs font-medium text-[var(--text-primary)]">
                            {item.title}
                          </span>
                          <span className="shrink-0 rounded bg-[var(--surface-pill)] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[var(--text-tertiary)]">
                            {item.priority}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </section>
            </div>
          </div>
        </div>
      </div>

      {/* Right Collapsible Contextual AI Copilot */}
      {copilotOpen && (
        <div className="flex min-h-0 w-[400px] shrink-0 flex-col">
          <ContextualAiCopilotPanel<MilestonePatchPayload>
            scope="milestone"
            entityKey={copilotEntityKey}
            projectId={targetProjectId || null}
            threadTitle={title.trim() ? `里程碑助手 · ${title.trim()}` : '里程碑规划助手'}
            title="里程碑 AI 助手"
            subtitle="共享当前里程碑草稿与工程规范，推演交付范围、排期风险与候选需求，一键应用到左侧画布。"
            scopeBadge={code.trim() || (activeMilestone ? activeMilestone.code : '新草稿')}
            threadKind="doc_assist"
            getSystemContextPrompt={getSystemContextPrompt}
            patchFenceTag={COPILOT_PATCH_FENCE_TAGS.milestone}
            parsePatch={parseMilestonePatch}
            summarizePatch={summarizeMilestonePatch}
            patchAction={patchAction}
            quickPrompts={MILESTONE_QUICK_PROMPTS}
            triggerPrompt={copilotTrigger}
            onClose={() => setCopilotOpen(false)}
            onOpenInMainChat={onOpenThread}
          />
        </div>
      )}
    </div>
  )
}
