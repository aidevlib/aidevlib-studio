import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  Archive,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  Eye,
  FileText,
  Flag,
  Folder,
  FolderGit2,
  GitBranch,
  LayoutGrid,
  ListChecks,
  Loader2,
  MoreHorizontal,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Play,
  Plus,
  Save,
  Search,
  Sparkles,
  Trash2,
  User,
  X,
  XCircle
} from 'lucide-react'
import type {
  ProjectMilestoneRecord,
  ProjectRecord,
  SpecPackageRecord,
  SpecPackageStage,
  SpecRoleSignoff
} from '@aidevlib/agent-chat-engine'
import { usePmStore } from '@/store/pm-store'
import { useTeamStore } from '@/store/team-store'
import { useWorkbenchStore } from '@/store/workbench-store'
import { useWorkStore } from '@/store/work-store'
import {
  ContextualAiCopilotPanel,
  type CopilotQuickPrompt,
  type CopilotTriggerPrompt
} from '@/components/ai/ContextualAiCopilotPanel'
import {
  COPILOT_PATCH_FENCE_TAGS,
  type SpecPatchPayload,
  parseSpecPatch,
  summarizeSpecPatch
} from '@/components/ai/copilot-patches'
import { StreamingMarkdown } from '@/components/markdown/StreamingMarkdown'
import { MarkdownDocumentWithToc } from '@/components/markdown/MarkdownDocumentWithToc'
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
  SIGNOFF_STATUS_META,
  SPEC_STAGE_META,
  SPEC_STAGE_ORDER,
  formatDateShort,
  formatRelativeTimeShort,
  parseRoleSignoffs,
  parseStageGates
} from './pm-constants'

type InnerSpecTab = 'spec' | 'plan' | 'test' | 'signoffs'
type MarkdownTab = 'spec' | 'plan' | 'test'

export interface SpecPackagesTabProps {
  scopeProjectId: string | null
  projects: readonly ProjectRecord[]
  createSpecTriggerNonce?: number
  createSpecPresetMilestoneId?: string | null
  onConsumeCreatePreset?: () => void
  onSelectProjectScope: (projectId: string) => void
  onOpenKanban: (projectId: string) => void
  onOpenThread: (threadId: string) => void
  onStartTeamChat?: (prefillPrompt?: string) => void
}

const SPEC_QUICK_PROMPTS: CopilotQuickPrompt[] = [
  {
    label: '起草完整三件套 (Spec/Plan/Test)',
    prompt:
      '请结合工程代码结构、AGENTS.md 规范与当前需求标题/摘要，起草完整的规格说明（specMd）、含 `- [ ]` 任务清单的实施计划（planMd）以及测试验收方案（testMd），并以 spec-patch 输出。',
    description: '一次性生成高质量 Spec + Plan + Test'
  },
  {
    label: '补全技术方案与任务清单 (- [ ])',
    prompt:
      '请根据当前规格说明，补全详细的技术实现方案与可直接拆解到看板的 `- [ ]` 实施任务清单（planMd），每条任务注明优先级和负责角色，并以 spec-patch 输出。',
    description: '生成可直接「拆解到看板」的标准任务清单'
  },
  {
    label: '生成测试用例与边界验收',
    prompt:
      '请基于当前规格与实施计划，编写覆盖核心主路径、异常边界、并发/输入法与回归检查点的测试验收文档（testMd），并以 spec-patch 输出。',
    description: '补齐自动化与人工验收标准'
  },
  {
    label: '审校当前规范找遗漏风险',
    prompt:
      '请审校当前 Spec / Plan / Test 三件套，指出需求歧义、架构风险、遗漏边界条件或角色门禁缺口，并在必要时给出改进后的 spec-patch。',
    description: '查漏补缺，提前消除研发返工'
  }
]

const CHECKLIST_REGEX = /^\s*[-*]\s*\[[ xX]\]\s+\S/m

interface InlineCreateSpecCanvasProps {
  initialProjectId: string
  projects: readonly ProjectRecord[]
  milestones: readonly ProjectMilestoneRecord[]
  presetMilestoneId: string | null
  onCancel: () => void
  onCreated: (spec: SpecPackageRecord, startAiCoAuthor: boolean) => void
}

function InlineCreateSpecCanvas({
  initialProjectId,
  projects,
  milestones,
  presetMilestoneId,
  onCancel,
  onCreated
}: InlineCreateSpecCanvasProps): React.JSX.Element {
  const createSpecPackage = usePmStore((s) => s.createSpecPackage)
  const generateSpecDocs = usePmStore((s) => s.generateSpecDocs)

  const [targetProjectId, setTargetProjectId] = useState(initialProjectId)
  const [title, setTitle] = useState('')
  const [summary, setSummary] = useState('')
  const [milestoneId, setMilestoneId] = useState<string | null>(presetMilestoneId)
  const [seedMode, setSeedMode] = useState<'template' | 'blank'>('template')
  const [submittingMode, setSubmittingMode] = useState<'manual' | 'ai' | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const selectedProject = projects.find((p) => p.id === targetProjectId) ?? null
  const projectMilestones = useMemo(
    () => milestones.filter((m) => m.projectId === targetProjectId),
    [milestones, targetProjectId]
  )
  const selectedMilestone = milestoneId
    ? (projectMilestones.find((m) => m.id === milestoneId) ?? null)
    : null

  const handleSubmit = async (startAiCoAuthor: boolean): Promise<void> => {
    const trimmedTitle = title.trim()
    if (!trimmedTitle) {
      setErrorMessage('请输入规范需求标题')
      return
    }
    if (!targetProjectId) {
      setErrorMessage('请先选择一个本地工程')
      return
    }
    if (submittingMode !== null) return

    setSubmittingMode(startAiCoAuthor ? 'ai' : 'manual')
    setErrorMessage(null)

    try {
      const created = await createSpecPackage({
        projectId: targetProjectId,
        milestoneId,
        title: trimmedTitle,
        summary: summary.trim(),
        stage: 'proposal'
      })

      let finalSpec = created
      if (seedMode === 'template') {
        try {
          const gen = await generateSpecDocs({
            specPackageId: created.id,
            targets: ['spec', 'plan', 'test'],
            useAgent: false
          })
          finalSpec = gen.specPackage
        } catch {
          // Keep created spec even if template seed fails
        }
      }

      showToast(
        startAiCoAuthor
          ? `已立项 ${finalSpec.code}，正在启动右侧 AI 深度共创`
          : seedMode === 'template'
            ? `已立项 ${finalSpec.code} 并生成三件套骨架`
            : `已立项 ${finalSpec.code} · ${finalSpec.title}`,
        'success'
      )
      onCreated(finalSpec, startAiCoAuthor)
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '立项失败，请稍后重试')
    } finally {
      setSubmittingMode(null)
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--surface-canvas)]">
      {/* Compact Inline Creation Header */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-whisper)] px-6">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-5 items-center rounded-full bg-blue-500/[0.10] px-2 text-[11px] font-medium text-blue-700 dark:bg-blue-500/[0.16] dark:text-blue-300">
            立项新需求
          </span>
          <span className="text-xs text-[var(--text-tertiary)]">
            填写标题与背景后，可直接进入编写或唤醒 AI 深度共创 Spec / Plan / Test 三件套
          </span>
        </div>
        <Button variant="ghost" size="sm" disabled={submittingMode !== null} onClick={onCancel}>
          <X className="size-3.5" />
          <span>取消</span>
        </Button>
      </div>

      {errorMessage && (
        <div className="flex shrink-0 items-center justify-between gap-2 bg-rose-500/[0.07] px-6 py-2 text-xs text-rose-600 dark:bg-rose-500/[0.12] dark:text-rose-400">
          <span className="flex items-center gap-1.5">
            <AlertCircle className="size-3.5 shrink-0" />
            <span>{errorMessage}</span>
          </span>
          <button
            type="button"
            aria-label="关闭错误提示"
            onClick={() => setErrorMessage(null)}
            className="inline-flex size-5 cursor-pointer items-center justify-center rounded hover:bg-black/10 dark:hover:bg-white/10"
          >
            <X className="size-3" />
          </button>
        </div>
      )}

      {/* Spacious Document-First Creation Canvas */}
      <div className="thin-scroll min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable] px-8 py-8">
        <div className="mx-auto w-full max-w-[780px]">
          <input
            type="text"
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                void handleSubmit(true)
              }
            }}
            aria-label="规范需求标题"
            placeholder="未命名规范需求，例如：支持飞书与 Telegram 双向消息接入与审批流"
            className="w-full rounded-md bg-transparent px-1 py-1 text-2xl font-semibold tracking-tight text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)]/75 focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
          />

          {/* Inline Hairline Property Strip */}
          <div className="mt-4 border-y border-[var(--border-whisper)] py-3">
            <div className="-m-1 flex flex-wrap items-center gap-x-5 gap-y-2.5 p-1 text-xs">
              {/* Project */}
              <div className="flex items-center gap-1.5">
                <span className="text-[var(--text-tertiary)]">工程</span>
                {projects.length > 1 ? (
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
                          <span className="max-w-[150px] truncate">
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
                            onClick={() => {
                              setTargetProjectId(proj.id)
                              setMilestoneId(null)
                            }}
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
                    <FolderGit2 className="size-3 text-[var(--text-secondary)]" />
                    <span className="max-w-[160px] truncate">
                      {selectedProject?.name ?? '当前工程'}
                    </span>
                  </span>
                )}
              </div>

              {/* Milestone */}
              <div className="flex items-center gap-1.5">
                <span className="text-[var(--text-tertiary)]">所属里程碑</span>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <button
                        type="button"
                        className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md bg-[var(--surface-pill)] px-2 text-xs text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                      >
                        <Flag className="size-3 text-[var(--text-tertiary)]" />
                        <span className="max-w-[200px] truncate">
                          {selectedMilestone
                            ? `${selectedMilestone.code} · ${selectedMilestone.title}`
                            : '不绑定里程碑'}
                        </span>
                        <ChevronDown className="size-3 text-[var(--text-tertiary)]" />
                      </button>
                    }
                  />
                  <DropdownMenuContent side="bottom" align="start" className="w-[280px]">
                    <DropdownMenuItem
                      onClick={() => setMilestoneId(null)}
                      className={cn(milestoneId === null && 'bg-[var(--surface-active)] font-medium')}
                    >
                      <span className="flex-1 text-[var(--text-secondary)]">不绑定里程碑</span>
                      {milestoneId === null && <Check className="size-3.5 shrink-0" />}
                    </DropdownMenuItem>
                    {projectMilestones.length > 0 && <DropdownMenuSeparator />}
                    {projectMilestones.map((ms) => {
                      const active = ms.id === milestoneId
                      return (
                        <DropdownMenuItem
                          key={ms.id}
                          onClick={() => setMilestoneId(ms.id)}
                          className={cn(active && 'bg-[var(--surface-active)] font-medium')}
                        >
                          <span className="shrink-0 font-mono text-[11px] text-[var(--text-tertiary)]">
                            {ms.code}
                          </span>
                          <span className="min-w-0 flex-1 truncate">{ms.title}</span>
                          <span className="shrink-0 text-[11px] tabular-nums text-[var(--text-tertiary)]">
                            {formatDateShort(ms.targetDate)}
                          </span>
                          {active && <Check className="size-3.5 shrink-0" />}
                        </DropdownMenuItem>
                      )
                    })}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>

              {/* Template mode */}
              <div className="flex items-center gap-2">
                <span className="text-[var(--text-tertiary)]">文档模板</span>
                <Tabs
                  value={seedMode}
                  onValueChange={(value) => {
                    if (value === 'template' || value === 'blank') setSeedMode(value)
                  }}
                >
                  <TabsList size="sm" variant="pill">
                    <TabsTab value="template">自动预填骨架</TabsTab>
                    <TabsTab value="blank">保持空白</TabsTab>
                  </TabsList>
                </Tabs>
              </div>
            </div>
          </div>

          {/* Spacious Background & Goal Textarea */}
          <div className="mt-6 space-y-2">
            <label
              htmlFor="inline-create-spec-summary"
              className="block text-xs font-medium text-[var(--text-secondary)]"
            >
              一句话背景与核心目标（将作为三件套生成与 AI 共创上下文）
            </label>
            <textarea
              id="inline-create-spec-summary"
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault()
                  void handleSubmit(true)
                }
              }}
              placeholder="简述用户痛点、期望达成的核心能力、关键约束边界与验收标准…"
              className="thin-scroll min-h-[168px] w-full resize-y rounded-lg bg-[var(--surface-pill)]/55 p-4 text-[13.5px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
            />
          </div>

          {/* Primary Actions */}
          <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-whisper)] pt-5">
            <span className="text-xs text-[var(--text-tertiary)]">
              提示：按 ⌘/Ctrl + Enter 快速立项并启动 AI 深度共创
            </span>
            <div className="flex items-center gap-2">
              <Button
                variant="soft"
                size="sm"
                disabled={submittingMode !== null || !title.trim()}
                onClick={() => void handleSubmit(false)}
              >
                {submittingMode === 'manual' ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Pencil className="size-3.5" />
                )}
                <span>立项并进入编写</span>
              </Button>
              <Button
                variant="primary"
                size="sm"
                disabled={submittingMode !== null || !title.trim()}
                onClick={() => void handleSubmit(true)}
              >
                {submittingMode === 'ai' ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Sparkles className="size-3.5" />
                )}
                <span>立项并启动 AI 深度共创</span>
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

interface SpecDetailEditorProps {
  spec: SpecPackageRecord
  project: ProjectRecord | null
  milestones: readonly ProjectMilestoneRecord[]
  initialAiPrompt?: CopilotTriggerPrompt | null
  onOpenKanban: (projectId: string) => void
  onOpenThread: (threadId: string) => void
  onStartTeamChat?: (prefillPrompt?: string) => void
}

function SpecDetailEditor({
  spec,
  project,
  milestones,
  initialAiPrompt,
  onOpenKanban,
  onOpenThread,
  onStartTeamChat
}: SpecDetailEditorProps): React.JSX.Element {
  const roles = usePmStore((s) => s.roles)
  const specWorkItemsBySpecId = usePmStore((s) => s.specWorkItemsBySpecId)
  const loadSpecWorkItems = usePmStore((s) => s.loadSpecWorkItems)
  const updateSpecPackage = usePmStore((s) => s.updateSpecPackage)
  const deleteSpecPackage = usePmStore((s) => s.deleteSpecPackage)
  const generateSpecDocs = usePmStore((s) => s.generateSpecDocs)
  const decomposeSpec = usePmStore((s) => s.decomposeSpec)
  const signoffSpec = usePmStore((s) => s.signoffSpec)
  const archiveSpec = usePmStore((s) => s.archiveSpec)

  const openWorkItemDetail = useWorkStore((s) => s.openWorkItemDetail)
  const loadProjectWork = useWorkStore((s) => s.loadProjectWork)
  const startTriadAutopilot = useTeamStore((s) => s.startTriadAutopilot)
  const openTeamRunDetail = useTeamStore((s) => s.openTeamRunDetail)
  const [launchingTeam, setLaunchingTeam] = useState(false)

  /**
   * A spec bound to a frozen three-piece plan runs it directly (one implementer + tester, no LLM
   * re-decomposition). Specs without a plan file fall back to the free-text /team composer flow.
   */
  const handleDispatchTeam = async (): Promise<void> => {
    if (launchingTeam) return
    const fallbackPrompt = `基于规范需求 [${spec.code}] ${draftTitle || spec.title}${draftSummary ? `（${draftSummary}）` : ''} 实施交付与回归验收`
    setLaunchingTeam(true)
    try {
      const plans = spec.planId ? await window.workbenchApi.listPlans(spec.projectId) : []
      const plan = plans.find((p) => p.id === spec.planId && Boolean(p.sourcePath)) ?? null
      if (!plan) {
        onStartTeamChat?.(fallbackPrompt)
        return
      }
      const { preferencesByProject, settings } = useWorkbenchStore.getState()
      const permissionMode =
        preferencesByProject[spec.projectId]?.permissionMode ?? settings.defaultPermissionMode ?? 'auto'
      const run = await startTriadAutopilot({
        projectId: spec.projectId,
        planId: plan.id,
        permissionMode
      })
      openTeamRunDetail(run.id, run.executionMode === 'auto' ? 'board' : 'plan')
      showToast(
        run.executionMode === 'auto'
          ? `已启动「${plan.code}」：一体实施 → 冒烟 → 测试验收`
          : `已生成「${plan.code}」执行计划，请确认后启动`,
        'success'
      )
    } catch (err) {
      showToast(err instanceof Error ? err.message : '派发 /team 执行失败', 'error')
    } finally {
      setLaunchingTeam(false)
    }
  }

  const feedback = useZoneFeedback()

  const [innerTab, setInnerTab] = useState<InnerSpecTab>('spec')
  const [viewMode, setViewMode] = useState<'preview' | 'edit'>('preview')
  const [draftState, setDraftState] = useState<{
    baseUpdatedAt: number
    title?: string
    summary?: string
    specMd?: string
    planMd?: string
    testMd?: string
  }>({ baseUpdatedAt: spec.updatedAt })
  const [saving, setSaving] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [decomposing, setDecomposing] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const [signoffComments, setSignoffComments] = useState<Record<string, string>>({})
  const [signingRoleId, setSigningRoleId] = useState<string | null>(null)

  // Collapsible Right Spec AI Copilot state
  const [copilotOpen, setCopilotOpen] = useState<boolean>(true)
  const [localTrigger, setLocalTrigger] = useState<CopilotTriggerPrompt | null>(
    initialAiPrompt ?? null
  )
  const triggerNonceRef = useRef(initialAiPrompt?.nonce ?? 1000)

  const triggerCopilotPrompt = useCallback((promptText: string) => {
    setCopilotOpen(true)
    triggerNonceRef.current += 1
    setLocalTrigger({ nonce: triggerNonceRef.current, text: promptText })
  }, [])

  const currentDraft =
    draftState.baseUpdatedAt === spec.updatedAt ? draftState : { baseUpdatedAt: spec.updatedAt }
  const draftTitle = currentDraft.title ?? spec.title
  const draftSummary = currentDraft.summary ?? spec.summary
  const draftSpecMd = currentDraft.specMd ?? spec.specMd
  const draftPlanMd = currentDraft.planMd ?? spec.planMd
  const draftTestMd = currentDraft.testMd ?? spec.testMd

  const updateDraft = useCallback(
    (
      patch: Partial<{
        title: string
        summary: string
        specMd: string
        planMd: string
        testMd: string
      }>
    ) => {
      setDraftState((prev) => ({
        ...(prev.baseUpdatedAt === spec.updatedAt ? prev : { baseUpdatedAt: spec.updatedAt }),
        ...patch
      }))
    },
    [spec.updatedAt]
  )

  useEffect(() => {
    void loadSpecWorkItems(spec.projectId, spec.id)
  }, [loadSpecWorkItems, spec.id, spec.projectId])

  const linkedWorkItems = specWorkItemsBySpecId[spec.id] ?? []
  const signoffs = useMemo(() => parseRoleSignoffs(spec.roleSignoffsJson), [spec.roleSignoffsJson])
  const signoffByRoleId = useMemo(() => {
    const map = new Map<string, SpecRoleSignoff>()
    for (const s of signoffs) {
      const existing = map.get(s.roleId)
      if (
        !existing ||
        s.stage === spec.stage ||
        (existing.stage !== spec.stage && s.updatedAt >= existing.updatedAt)
      ) {
        map.set(s.roleId, s)
      }
    }
    return map
  }, [signoffs, spec.stage])

  const isDirty =
    draftTitle !== spec.title ||
    draftSummary !== spec.summary ||
    draftSpecMd !== spec.specMd ||
    draftPlanMd !== spec.planMd ||
    draftTestMd !== spec.testMd

  const selectedMilestone = spec.milestoneId
    ? (milestones.find((m) => m.id === spec.milestoneId) ?? null)
    : null

  const activeStageIndex = SPEC_STAGE_ORDER.indexOf(spec.stage)

  const handleSave = useCallback(async (): Promise<void> => {
    if (saving || !isDirty) return
    const trimmedTitle = draftTitle.trim()
    if (!trimmedTitle) {
      feedback.triggerError('标题不能为空')
      return
    }
    setSaving(true)
    try {
      await updateSpecPackage(spec.id, {
        title: trimmedTitle,
        summary: draftSummary.trim(),
        specMd: draftSpecMd,
        planMd: draftPlanMd,
        testMd: draftTestMd
      })
      feedback.triggerSuccess('已保存规范文档变更')
    } catch (err) {
      feedback.triggerError(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }, [
    draftPlanMd,
    draftSpecMd,
    draftSummary,
    draftTestMd,
    draftTitle,
    feedback,
    isDirty,
    saving,
    spec.id,
    updateSpecPackage
  ])

  // Cmd+S / Ctrl+S shortcut for saving active spec
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.isComposing || e.keyCode === 229) return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        if (!isDirty) return
        e.preventDefault()
        void handleSave()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handleSave, isDirty])

  const handleStageChange = async (nextStage: SpecPackageStage): Promise<void> => {
    if (nextStage === spec.stage) return
    try {
      await updateSpecPackage(spec.id, { stage: nextStage })
      feedback.triggerSuccess(`阶段已推进至「${SPEC_STAGE_META[nextStage].label}」`)
    } catch (err) {
      feedback.triggerError(err instanceof Error ? err.message : '阶段更新失败')
    }
  }

  const handleMilestoneChange = async (nextMilestoneId: string | null): Promise<void> => {
    try {
      await updateSpecPackage(spec.id, { milestoneId: nextMilestoneId })
      feedback.triggerSuccess(nextMilestoneId ? '已更新关联里程碑' : '已解除里程碑绑定')
    } catch (err) {
      feedback.triggerError(err instanceof Error ? err.message : '里程碑更新失败')
    }
  }

  const handleGenerateTemplateDocs = async (): Promise<void> => {
    if (generating) return
    setGenerating(true)
    try {
      if (isDirty) {
        await updateSpecPackage(spec.id, {
          title: draftTitle.trim() || spec.title,
          summary: draftSummary.trim(),
          specMd: draftSpecMd,
          planMd: draftPlanMd,
          testMd: draftTestMd
        })
      }
      const res = await generateSpecDocs({
        specPackageId: spec.id,
        targets: ['spec', 'plan', 'test'],
        useAgent: false
      })
      feedback.triggerSuccess(res.summary || '已生成 Spec / Plan / Test 三件套模板')
    } catch (err) {
      feedback.triggerError(err instanceof Error ? err.message : '生成三件套失败')
    } finally {
      setGenerating(false)
    }
  }

  const handleTriggerAiDeepWrite = useCallback(() => {
    triggerCopilotPrompt(
      `请结合当前工程代码结构与 AGENTS.md 规范，深度编写需求「${draftTitle || spec.title}」的完整三件套：\n1. specMd：背景、目标、功能与交互契约、边界条件\n2. planMd：技术架构方案与标准的 \`- [ ]\` 可拆解实施任务清单（含优先级与角色建议）\n3. testMd：核心验收场景与边界回归测试清单\n\n请以 \`spec-patch\` 代码块输出，方便我一键应用到三件套。`
    )
  }, [draftTitle, spec.title, triggerCopilotPrompt])

  const handleDecompose = async (): Promise<void> => {
    if (decomposing) return

    // Smart Task Decomposition fallback: if planMd lacks `- [ ]` checklist items,
    // smoothly open the right Spec AI Copilot and trigger a prompt to structure planMd!
    if (!CHECKLIST_REGEX.test(draftPlanMd)) {
      setInnerTab('plan')
      feedback.triggerWarning(
        '当前「实施 Plan」尚未包含 `- [ ]` 任务清单，已为你唤醒右侧 AI 助手自动整理可拆解任务'
      )
      triggerCopilotPrompt(
        '当前「实施 Plan」缺少标准的 `- [ ]` Markdown 任务清单，无法直接拆解到看板。请结合当前 Spec 规格说明与项目角色分工，帮我把实施计划整理为清晰、粒度适中的 `- [ ]` 任务清单（每项简明写清目标与建议负责角色），并输出包含 `planMd` 的 `spec-patch`，方便我一键应用后再拆解到看板。'
      )
      return
    }

    setDecomposing(true)
    try {
      if (isDirty) {
        await updateSpecPackage(spec.id, {
          planMd: draftPlanMd,
          specMd: draftSpecMd,
          testMd: draftTestMd
        })
      }
      const res = await decomposeSpec({ specPackageId: spec.id })
      void loadProjectWork(spec.projectId)
      const count = res.createdWorkItems.length
      if (count > 0) {
        showToast(`已拆解 ${count} 个任务到看板`, 'success')
        feedback.triggerSuccess(
          `已拆解 ${count} 个新任务到看板${res.skippedCount > 0 ? `（跳过 ${res.skippedCount} 个已有任务）` : ''}`
        )
        setInnerTab('signoffs')
      } else if (res.skippedCount > 0) {
        feedback.triggerWarning(`实施计划中的 ${res.skippedCount} 个任务均已存在于看板`)
      } else {
        setInnerTab('plan')
        feedback.triggerWarning('未解析到可拆解任务项，已唤醒右侧 AI 助手协助整理 `- [ ]` 清单')
        triggerCopilotPrompt(
          '当前 Plan 未解析到有效任务项，请将实施计划改写为标准 `- [ ] 任务标题` 列表格式并输出 `spec-patch`（planMd）。'
        )
      }
    } catch (err) {
      feedback.triggerError(err instanceof Error ? err.message : '拆解到看板失败')
    } finally {
      setDecomposing(false)
    }
  }

  const handleArchive = async (): Promise<void> => {
    if (archiving) return
    setArchiving(true)
    try {
      if (isDirty) {
        await updateSpecPackage(spec.id, {
          title: draftTitle.trim() || spec.title,
          summary: draftSummary.trim(),
          specMd: draftSpecMd,
          planMd: draftPlanMd,
          testMd: draftTestMd
        })
      }
      const res = await archiveSpec({ specPackageId: spec.id, writeToDisk: true })
      showToast(
        res.archivePath
          ? `已归档 ${spec.code} 并写入工程文档`
          : `已归档规范需求 ${spec.code}`,
        'success'
      )
      feedback.triggerSuccess(
        res.archivePath ? `已归档并导出至 ${res.archivePath}` : '已完成归档并锁定状态'
      )
    } catch (err) {
      feedback.triggerError(err instanceof Error ? err.message : '归档失败')
    } finally {
      setArchiving(false)
    }
  }

  const handleDelete = async (): Promise<void> => {
    try {
      await deleteSpecPackage(spec.id)
      showToast(`已删除规范需求 ${spec.code}`, 'info')
    } catch (err) {
      showToast(err instanceof Error ? err.message : '删除失败', 'error')
    }
  }

  const handleRoleSignoff = async (
    roleId: string,
    status: 'approved' | 'changes_requested'
  ): Promise<void> => {
    if (signingRoleId) return
    setSigningRoleId(roleId)
    try {
      const comment = (signoffComments[roleId] ?? '').trim()
      await signoffSpec({
        specPackageId: spec.id,
        roleId,
        stage: spec.stage,
        status,
        comment
      })
      feedback.triggerSuccess(status === 'approved' ? '角色签收已通过' : '已标记为需修改')
    } catch (err) {
      feedback.triggerError(err instanceof Error ? err.message : '签收更新失败')
    } finally {
      setSigningRoleId(null)
    }
  }

  const handleThreadCreated = useCallback(
    async (threadId: string) => {
      try {
        await updateSpecPackage(spec.id, { activeThreadId: threadId })
      } catch {
        // Non-fatal: ContextualAiCopilotPanel also keeps fallback thread ref
      }
    },
    [spec.id, updateSpecPackage]
  )

  const getSystemContextPrompt = useCallback((): string => {
    const enabledRolesSummary = roles
      .filter((r) => r.enabled)
      .map((r) => {
        const gates = parseStageGates(r.stageGatesJson)
          .map((g) => SPEC_STAGE_META[g].label)
          .join('/')
        return `- ${r.name} (${r.assigneeType === 'bot' ? 'BOT' : '真人'}${gates ? `, 门禁: ${gates}` : ''})${r.responsibilitiesMd ? `: ${r.responsibilitiesMd.slice(0, 120)}` : ''}`
      })
      .join('\n')

    return [
      '你是规范驱动研发（Spec → Plan → Test）的资深架构与产品 AI 共创助手。',
      project ? `当前工程：${project.name} (${project.rootPath})` : '',
      `规范编号：${spec.code}`,
      `当前阶段：${spec.stage} (${SPEC_STAGE_META[spec.stage].label})`,
      selectedMilestone
        ? `所属里程碑：${selectedMilestone.code} ${selectedMilestone.title} (目标截止 ${formatDateShort(selectedMilestone.targetDate)})`
        : '所属里程碑：未绑定',
      '',
      '【当前需求草稿】',
      `标题：${draftTitle}`,
      `背景摘要：${draftSummary || '(空)'}`,
      '',
      '--- 当前 Spec (specMd) ---',
      draftSpecMd.trim() ? draftSpecMd.slice(0, 4000) : '(空白)',
      '',
      '--- 当前 Plan (planMd) ---',
      draftPlanMd.trim() ? draftPlanMd.slice(0, 4000) : '(空白)',
      '',
      '--- 当前 Test (testMd) ---',
      draftTestMd.trim() ? draftTestMd.slice(0, 3000) : '(空白)',
      '',
      enabledRolesSummary ? `【工程协作角色矩阵】\n${enabledRolesSummary}` : '',
      '',
      '【结构化输出规范】',
      '当你起草、改写或补全规范内容时，请先用简洁中文说明思路与关键变更，然后在回复末尾附带一个合法的 JSON 代码块，语言标签必须为 `spec-patch`：',
      '```spec-patch',
      '{',
      '  "title": "可选，更新后的标题",',
      '  "summary": "可选，更新后的摘要",',
      '  "stage": "可选，proposal | spec | plan | implementing | testing | archived",',
      '  "specMd": "可选，完整的规格说明 Markdown",',
      '  "planMd": "可选，完整的实施计划 Markdown（拆解任务请使用 `- [ ] 任务名` 清单格式）",',
      '  "testMd": "可选，完整的测试与验收方案 Markdown",',
      '  "summaryNote": "可选，一句话总结本次改动"',
      '}',
      '```',
      '只输出需要更新的字段；对 planMd 中的实施任务请务必使用标准 `- [ ]` 复选列表以便一键拆解到看板。'
    ]
      .filter(Boolean)
      .join('\n')
  }, [
    draftPlanMd,
    draftSpecMd,
    draftSummary,
    draftTestMd,
    draftTitle,
    project,
    roles,
    selectedMilestone,
    spec.code,
    spec.stage
  ])

  const handleApplySpecPatch = useCallback(
    async (patch: SpecPatchPayload): Promise<void> => {
      const draftUpdate: Partial<{
        title: string
        summary: string
        specMd: string
        planMd: string
        testMd: string
      }> = {}

      if (patch.title !== undefined) draftUpdate.title = patch.title
      if (patch.summary !== undefined) draftUpdate.summary = patch.summary
      if (patch.specMd !== undefined) draftUpdate.specMd = patch.specMd
      if (patch.planMd !== undefined) draftUpdate.planMd = patch.planMd
      if (patch.testMd !== undefined) draftUpdate.testMd = patch.testMd

      if (Object.keys(draftUpdate).length > 0) {
        updateDraft(draftUpdate)
      }

      // Focus the updated doc tab if only one of spec/plan/test was updated
      const updatedTabs: MarkdownTab[] = []
      if (patch.specMd !== undefined) updatedTabs.push('spec')
      if (patch.planMd !== undefined) updatedTabs.push('plan')
      if (patch.testMd !== undefined) updatedTabs.push('test')
      if (updatedTabs.length === 1) {
        setInnerTab(updatedTabs[0])
      } else if (updatedTabs.length > 1 && innerTab === 'signoffs') {
        setInnerTab(updatedTabs[0])
      }

      if (patch.stage && patch.stage !== spec.stage) {
        await updateSpecPackage(spec.id, { stage: patch.stage })
      }

      feedback.triggerSuccess('已将 AI 方案写入三件套草稿，核对后按 ⌘S 或点击「保存」生效')
    },
    [feedback, innerTab, spec.id, spec.stage, updateDraft, updateSpecPackage]
  )

  const patchAction = useMemo(
    () => ({
      label: '应用到三件套',
      onApply: handleApplySpecPatch
    }),
    [handleApplySpecPatch]
  )

  const getActiveMarkdownValue = (tab: MarkdownTab): string => {
    if (tab === 'spec') return draftSpecMd
    if (tab === 'plan') return draftPlanMd
    return draftTestMd
  }

  const setActiveMarkdownValue = (tab: MarkdownTab, next: string): void => {
    if (tab === 'spec') updateDraft({ specMd: next })
    else if (tab === 'plan') updateDraft({ planMd: next })
    else updateDraft({ testMd: next })
  }

  const markdownPlaceholder: Record<MarkdownTab, string> = {
    spec: '# 规格说明 (Spec)\n\n## 1. 背景与目标\n\n## 2. 功能与交互契约\n\n## 3. 边界条件与非目标\n',
    plan: '# 实施计划 (Plan)\n\n- [ ] 任务 1：数据模型与接口实现\n- [ ] 任务 2：前端交互与状态联动\n- [ ] 任务 3：测试验证与文档归档\n',
    test: '# 测试与验收方案 (Test)\n\n## 1. 核心验收场景\n\n## 2. 边界与回归检查\n'
  }

  const enabledRoles = roles.filter((r) => r.enabled)

  return (
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden bg-[var(--surface-canvas)]">
      {/* Center Spec Document Stage */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {/* Top Detail Header */}
        <div className="shrink-0 border-b border-[var(--border-whisper)] px-5 py-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="shrink-0 font-mono text-xs font-medium text-[var(--text-tertiary)]">
                  {spec.code}
                </span>
                <input
                  type="text"
                  value={draftTitle}
                  onChange={(e) => updateDraft({ title: e.target.value })}
                  onBlur={() => {
                    if (draftTitle.trim() && draftTitle !== spec.title) {
                      void handleSave()
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      void handleSave()
                    }
                  }}
                  aria-label="规范需求标题"
                  className="min-w-0 flex-1 rounded-md bg-transparent px-1.5 py-0.5 text-[15px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] focus:bg-[var(--surface-pill)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                />
              </div>

              <div className="mt-1.5 flex flex-wrap items-center gap-2 pl-1">
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <button
                        type="button"
                        className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md bg-[var(--surface-pill)] px-2 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                      >
                        <Flag className="size-3 text-[var(--text-tertiary)]" />
                        <span className="max-w-[160px] truncate">
                          {selectedMilestone
                            ? `${selectedMilestone.code} ${selectedMilestone.title}`
                            : '关联里程碑'}
                        </span>
                        <ChevronDown className="size-3 text-[var(--text-tertiary)]" />
                      </button>
                    }
                  />
                  <DropdownMenuContent side="bottom" align="start" className="w-[260px]">
                    <DropdownMenuItem
                      onClick={() => void handleMilestoneChange(null)}
                      className={cn(
                        spec.milestoneId === null && 'bg-[var(--surface-active)] font-medium'
                      )}
                    >
                      <span className="flex-1 truncate text-[var(--text-secondary)]">
                        不绑定里程碑
                      </span>
                      {spec.milestoneId === null && <Check className="size-3.5 shrink-0" />}
                    </DropdownMenuItem>
                    {milestones.length > 0 && <DropdownMenuSeparator />}
                    {milestones.map((ms) => {
                      const active = ms.id === spec.milestoneId
                      return (
                        <DropdownMenuItem
                          key={ms.id}
                          onClick={() => void handleMilestoneChange(ms.id)}
                          className={cn(active && 'bg-[var(--surface-active)] font-medium')}
                        >
                          <span className="shrink-0 font-mono text-[11px] text-[var(--text-tertiary)]">
                            {ms.code}
                          </span>
                          <span className="min-w-0 flex-1 truncate">{ms.title}</span>
                          {active && <Check className="size-3.5 shrink-0" />}
                        </DropdownMenuItem>
                      )
                    })}
                  </DropdownMenuContent>
                </DropdownMenu>

                <span className="text-[11px] text-[var(--text-tertiary)]">
                  更新于 {formatRelativeTimeShort(spec.updatedAt)}
                </span>
              </div>
            </div>

            {/* 1-click Workflow Action Cluster */}
            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              {isDirty && (
                <Button
                  variant="primary"
                  size="sm"
                  disabled={saving}
                  onClick={() => void handleSave()}
                >
                  {saving ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Save className="size-3.5" />
                  )}
                  <span>保存</span>
                </Button>
              )}

              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button variant="soft" size="sm" disabled={generating}>
                      {generating ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="size-3.5" />
                      )}
                      <span>生成三件套</span>
                      <ChevronDown className="size-3 opacity-70" />
                    </Button>
                  }
                />
                <DropdownMenuContent side="bottom" align="end" className="w-[248px]">
                  <DropdownMenuItem onClick={handleTriggerAiDeepWrite}>
                    <Bot className="size-3.5 shrink-0 text-blue-500" />
                    <div className="min-w-0 flex-1">
                      <div>调用 AI Agent 深度编写</div>
                      <div className="text-[11px] text-[var(--text-tertiary)]">
                        在右侧伴随助手实时共创并一键应用
                      </div>
                    </div>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => void handleGenerateTemplateDocs()}>
                    <Sparkles className="size-3.5 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div>快速生成三件套模板</div>
                      <div className="text-[11px] text-[var(--text-tertiary)]">
                        即时注入角色分工与验收骨架
                      </div>
                    </div>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>

              <Button
                variant="soft"
                size="sm"
                disabled={decomposing}
                onClick={() => void handleDecompose()}
              >
                {decomposing ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <GitBranch className="size-3.5" />
                )}
                <span>拆解到看板</span>
              </Button>

              {onStartTeamChat && (
                <Button
                  variant="primary"
                  size="sm"
                  disabled={launchingTeam}
                  onClick={() => void handleDispatchTeam()}
                >
                  {launchingTeam ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Play className="size-3.5 fill-current" />
                  )}
                  <span>派给 /team 执行</span>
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

              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <button
                      type="button"
                      aria-label="更多需求操作"
                      className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                    >
                      <MoreHorizontal className="size-4" />
                    </button>
                  }
                />
                <DropdownMenuContent side="bottom" align="end">
                  <DropdownMenuItem
                    onClick={() => {
                      if (!archiving) void handleArchive()
                    }}
                  >
                    <Archive className="size-3.5" />
                    <span>
                      {archiving
                        ? '正在归档…'
                        : spec.stage === 'archived'
                          ? '重新归档导出'
                          : '一键归档导出'}
                    </span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => onOpenKanban(spec.projectId)}>
                    <LayoutGrid className="size-3.5" />
                    <span>打开项目看板</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem destructive onClick={() => void handleDelete()}>
                    <Trash2 className="size-3.5" />
                    <span>删除此规范需求</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          {/* 6-Stage Inline Stepper */}
          <div className="mt-3">
            <div className="thin-scroll -m-1 flex items-center gap-1 overflow-x-auto p-1">
              {SPEC_STAGE_ORDER.map((stage, idx) => {
                const isCurrent = stage === spec.stage
                const isPassed = idx < activeStageIndex
                return (
                  <div key={stage} className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void handleStageChange(stage)}
                      className={cn(
                        'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                        isCurrent
                          ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                          : isPassed
                            ? 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
                            : 'text-[var(--text-tertiary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-secondary)]'
                      )}
                    >
                      <span
                        className={cn(
                          'inline-flex size-4 items-center justify-center rounded-full text-[10px] tabular-nums',
                          isCurrent
                            ? 'bg-[var(--primary-bg)] font-semibold text-[var(--primary-fg)]'
                            : isPassed
                              ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                              : 'bg-[var(--surface-pill)] text-[var(--text-tertiary)]'
                        )}
                      >
                        {isPassed ? <Check className="size-2.5" strokeWidth={2.5} /> : idx + 1}
                      </span>
                      <span>{SPEC_STAGE_META[stage].label}</span>
                    </button>
                    {idx < SPEC_STAGE_ORDER.length - 1 && (
                      <span
                        aria-hidden="true"
                        className="text-[11px] text-[var(--border-subtle)] select-none"
                      >
                        →
                      </span>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        </div>

        {/* Borderless, radius-free in-place semantic feedback banner */}
        {feedback.tone !== 'idle' && feedback.message && (
          <div
            className={cn(
              'flex shrink-0 items-center justify-between gap-2 px-5 py-2 text-xs',
              feedback.className,
              feedback.textClassName
            )}
          >
            <span className="flex items-center gap-1.5">
              {feedback.tone === 'success' ? (
                <CheckCircle2 className="size-3.5 shrink-0" />
              ) : (
                <XCircle className="size-3.5 shrink-0" />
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

        {/* 4 Inner Tabs + Markdown Edit/Preview Switch */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-whisper)] px-5 py-2">
          <div className="thin-scroll -m-1 overflow-x-auto p-1">
            <Tabs
              value={innerTab}
              onValueChange={(value) => {
                if (
                  value === 'spec' ||
                  value === 'plan' ||
                  value === 'test' ||
                  value === 'signoffs'
                ) {
                  setInnerTab(value)
                }
              }}
            >
              <TabsList size="sm" variant="pill">
                <TabsTab value="spec">规格 Spec</TabsTab>
                <TabsTab value="plan">实施 Plan</TabsTab>
                <TabsTab value="test">测试 Test</TabsTab>
                <TabsTab value="signoffs">
                  <ListChecks className="size-3.5" />
                  <span>角色签收与任务</span>
                  <span className="text-[11px] tabular-nums opacity-70">
                    {linkedWorkItems.length}
                  </span>
                </TabsTab>
              </TabsList>
            </Tabs>
          </div>

          {innerTab !== 'signoffs' && (
            <div className="flex items-center gap-2">
              {isDirty && (
                <span className="text-[11px] text-amber-600 dark:text-amber-400">
                  有未保存修改（⌘S）
                </span>
              )}
              <Tabs
                value={viewMode}
                onValueChange={(value) => {
                  if (value === 'preview' || value === 'edit') setViewMode(value)
                }}
              >
                <TabsList size="sm" variant="pill">
                  <TabsTab value="preview">
                    <Eye className="size-3.5" />
                    <span>预览</span>
                  </TabsTab>
                  <TabsTab value="edit">
                    <Pencil className="size-3.5" />
                    <span>编辑</span>
                  </TabsTab>
                </TabsList>
              </Tabs>
            </div>
          )}
        </div>

        {/* Inner Tab Content */}
        {innerTab !== 'signoffs' ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {viewMode === 'preview' ? (
              getActiveMarkdownValue(innerTab).trim() ? (
                <MarkdownDocumentWithToc
                  content={getActiveMarkdownValue(innerTab)}
                  scrollKey={`${spec.id}:${innerTab}`}
                />
              ) : (
                <div className="thin-scroll min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable] px-6 py-5">
                  <div className="flex flex-col items-center justify-center py-16 text-center">
                    <FileText
                      className="mb-2.5 size-7 text-[var(--text-tertiary)]"
                      strokeWidth={1.5}
                    />
                    <p className="text-xs font-medium text-[var(--text-primary)]">
                      尚未编写「
                      {innerTab === 'spec'
                        ? '规格 Spec'
                        : innerTab === 'plan'
                          ? '实施 Plan'
                          : '测试 Test'}
                      」文档
                    </p>
                    <p className="mt-1 max-w-sm text-xs text-[var(--text-tertiary)]">
                      可以直接在右侧让 AI 深度共创三件套，或一键生成骨架 / 切换至编辑模式编写。
                    </p>
                    <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                      <Button variant="primary" size="sm" onClick={handleTriggerAiDeepWrite}>
                        <Sparkles className="size-3.5" />
                        <span>AI 深度编写三件套</span>
                      </Button>
                      <Button
                        variant="soft"
                        size="sm"
                        disabled={generating}
                        onClick={() => void handleGenerateTemplateDocs()}
                      >
                        <span>生成标准骨架</span>
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setViewMode('edit')}>
                        <Pencil className="size-3.5" />
                        <span>手动编写</span>
                      </Button>
                    </div>
                  </div>
                </div>
              )
            ) : (
              <div className="flex min-h-0 flex-1 flex-col p-4">
                <textarea
                  value={getActiveMarkdownValue(innerTab)}
                  onChange={(e) => setActiveMarkdownValue(innerTab, e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return
                    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                      e.preventDefault()
                      void handleSave()
                    }
                  }}
                  placeholder={markdownPlaceholder[innerTab]}
                  className="thin-scroll min-h-0 flex-1 resize-none rounded-lg bg-[var(--surface-pill)]/60 p-4 font-mono text-[13px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                />
              </div>
            )}
          </div>
        ) : (
          /* Role Sign-offs & Linked Kanban Work Items (ZERO nested cards, flat divide-y hairlines) */
          <div className="thin-scroll min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable] px-5 py-4">
            <div className="mx-auto max-w-[880px] space-y-6">
              {/* Section 1: Role Sign-offs */}
              <section>
                <div className="mb-2 flex items-center justify-between">
                  <div>
                    <h3 className="text-xs font-semibold text-[var(--text-primary)]">
                      角色阶段签收矩阵
                    </h3>
                    <p className="mt-0.5 text-[11px] text-[var(--text-tertiary)]">
                      当前阶段：{SPEC_STAGE_META[spec.stage].label} · 支持真人审核人与 BOT 角色逐项签收与 AI 预审
                    </p>
                  </div>
                  <span className="text-xs tabular-nums text-[var(--text-tertiary)]">
                    已通过 {signoffs.filter((s) => s.status === 'approved').length} /{' '}
                    {enabledRoles.length}
                  </span>
                </div>

                {enabledRoles.length === 0 ? (
                  <div className="border-t border-[var(--border-whisper)] py-5 text-xs text-[var(--text-tertiary)]">
                    当前工程暂无启用角色，请前往「角色编排」配置参与角色。
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--border-whisper)] border-t border-b border-[var(--border-whisper)]">
                    {enabledRoles.map((role) => {
                      const current = signoffByRoleId.get(role.id)
                      const statusKey = current?.status ?? 'pending'
                      const statusMeta = SIGNOFF_STATUS_META[statusKey]
                      const gates = parseStageGates(role.stageGatesJson)
                      const isGateForCurrent = gates.includes(spec.stage)
                      const commentVal = signoffComments[role.id] ?? current?.comment ?? ''
                      const busy = signingRoleId === role.id

                      return (
                        <div key={role.id} className="flex flex-wrap items-center gap-3 py-3">
                          <div className="flex min-w-[160px] items-center gap-2">
                            {role.assigneeType === 'bot' ? (
                              <Bot className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                            ) : (
                              <User className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                            )}
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="text-xs font-medium text-[var(--text-primary)]">
                                  {role.name}
                                </span>
                                <span className="rounded bg-[var(--surface-pill)] px-1.5 py-0.5 text-[10px] text-[var(--text-tertiary)]">
                                  {role.assigneeType === 'bot' ? 'BOT' : '真人'}
                                </span>
                                {isGateForCurrent && (
                                  <span className="rounded bg-sky-500/12 px-1.5 py-0.5 text-[10px] text-sky-700 dark:text-sky-300">
                                    本阶段门禁
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-[var(--text-tertiary)]">
                                {role.assigneeName ||
                                  (role.assigneeType === 'bot' ? '自动执行' : '未指定')}
                              </div>
                            </div>
                          </div>

                          <span
                            className={cn(
                              'inline-flex h-5 shrink-0 items-center rounded-full px-2 text-[11px] font-medium',
                              statusMeta.pillClass
                            )}
                          >
                            {statusMeta.label}
                          </span>

                          <input
                            type="text"
                            value={commentVal}
                            onChange={(e) =>
                              setSignoffComments((prev) => ({
                                ...prev,
                                [role.id]: e.target.value
                              }))
                            }
                            onKeyDown={(e) => {
                              if (e.nativeEvent.isComposing || e.keyCode === 229) return
                              if (e.key === 'Enter') {
                                e.preventDefault()
                                void handleRoleSignoff(role.id, 'approved')
                              }
                            }}
                            placeholder="填写签收意见或修改建议…"
                            aria-label={`${role.name} 签收意见`}
                            className="h-7 min-w-[140px] flex-1 rounded-md bg-[var(--surface-pill)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                          />

                          <div className="flex shrink-0 items-center gap-1">
                            {role.assigneeType === 'bot' && (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() =>
                                  triggerCopilotPrompt(
                                    `请以工程角色「${role.name}」的视角（职责：${role.responsibilitiesMd || '按该角色专业标准审查'}）对当前需求「${draftTitle}」在「${SPEC_STAGE_META[spec.stage].label}」阶段进行预审，给出简洁审查意见、是否建议通过，以及需要补充的 spec-patch（如有）。`
                                  )
                                }
                                className="h-7 px-2 text-xs text-blue-600 hover:bg-blue-500/10 hover:text-blue-600 dark:text-blue-400"
                              >
                                <Sparkles className="size-3" />
                                <span>AI 预审</span>
                              </Button>
                            )}
                            <Button
                              variant="soft"
                              size="sm"
                              disabled={busy}
                              onClick={() => void handleRoleSignoff(role.id, 'approved')}
                              className="h-7 px-2 text-xs"
                            >
                              {busy ? (
                                <Loader2 className="size-3 animate-spin" />
                              ) : (
                                <Check className="size-3" />
                              )}
                              <span>通过</span>
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={busy}
                              onClick={() => void handleRoleSignoff(role.id, 'changes_requested')}
                              className="h-7 px-2 text-xs text-rose-600 hover:bg-rose-500/10 hover:text-rose-600 dark:text-rose-400"
                            >
                              <span>需修改</span>
                            </Button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>

              {/* Section 2: Linked Kanban Work Items */}
              <section>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-semibold text-[var(--text-primary)]">
                      关联看板任务（{linkedWorkItems.length}）
                    </h3>
                    <p className="mt-0.5 text-[11px] text-[var(--text-tertiary)]">
                      由「实施 Plan」自动拆解并与右侧项目看板实时同步
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      variant="soft"
                      size="sm"
                      disabled={decomposing}
                      onClick={() => void handleDecompose()}
                    >
                      {decomposing ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <GitBranch className="size-3.5" />
                      )}
                      <span>拆解到看板</span>
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => onOpenKanban(spec.projectId)}
                    >
                      <LayoutGrid className="size-3.5" />
                      <span>打开看板</span>
                    </Button>
                  </div>
                </div>

                {linkedWorkItems.length === 0 ? (
                  <div className="border-t border-[var(--border-whisper)] py-6 text-xs text-[var(--text-tertiary)]">
                    尚无关联任务。在「实施 Plan」中编写 `- [ ] 任务项` 后点击「拆解到看板」，或直接点击上方「拆解到看板」由 AI 协助整理任务清单。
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
              </section>

              {/* Section 3: Archive Summary (when present) */}
              {spec.archiveMd.trim() && (
                <section>
                  <div className="mb-2 flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-[var(--text-primary)]">归档摘要</h3>
                    {spec.archivedAt && (
                      <span className="text-[11px] tabular-nums text-[var(--text-tertiary)]">
                        归档于 {formatRelativeTimeShort(spec.archivedAt)}
                      </span>
                    )}
                  </div>
                  <div className="border-t border-[var(--border-whisper)] pt-3">
                    <StreamingMarkdown content={spec.archiveMd} />
                  </div>
                </section>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Collapsible Persistent Right Spec AI Copilot (bound to spec.activeThreadId) */}
      {copilotOpen && (
        <div className="flex min-h-0 w-[390px] shrink-0 flex-col">
          <ContextualAiCopilotPanel<SpecPatchPayload>
            scope="spec"
            entityKey={`spec:${spec.id}`}
            projectId={spec.projectId}
            threadTitle={`${spec.code} · ${draftTitle || spec.title}`}
            title="规范 AI 助手"
            subtitle="边看 Spec / Plan / Test 边与 AI 深度共创，改动一键写入草稿，无需跳离当前工作流。"
            scopeBadge={spec.code}
            threadKind="spec"
            existingThreadId={spec.activeThreadId}
            onThreadCreated={handleThreadCreated}
            getSystemContextPrompt={getSystemContextPrompt}
            patchFenceTag={COPILOT_PATCH_FENCE_TAGS.spec}
            parsePatch={parseSpecPatch}
            summarizePatch={summarizeSpecPatch}
            patchAction={patchAction}
            quickPrompts={SPEC_QUICK_PROMPTS}
            triggerPrompt={localTrigger}
            onClose={() => setCopilotOpen(false)}
            onOpenInMainChat={onOpenThread}
          />
        </div>
      )}
    </div>
  )
}

export function SpecPackagesTab({
  scopeProjectId,
  projects,
  createSpecTriggerNonce = 0,
  createSpecPresetMilestoneId = null,
  onConsumeCreatePreset,
  onSelectProjectScope,
  onOpenKanban,
  onOpenThread,
  onStartTeamChat
}: SpecPackagesTabProps): React.JSX.Element {
  const specPackages = usePmStore((s) => s.specPackages)
  const milestones = usePmStore((s) => s.milestones)
  const loadingProject = usePmStore((s) => s.loadingProject)
  const selectedSpecId = usePmStore((s) => s.selectedSpecId)
  const setSelectedSpecId = usePmStore((s) => s.setSelectedSpecId)

  const [searchQuery, setSearchQuery] = useState('')
  const [stageFilter, setStageFilter] = useState<SpecPackageStage | 'all'>('all')
  const [isCreating, setIsCreating] = useState(false)
  const [createPresetMilestoneId, setCreatePresetMilestoneId] = useState<string | null>(null)
  const [createCanvasKey, setCreateCanvasKey] = useState(0)
  const [pendingAiTrigger, setPendingAiTrigger] = useState<{
    specId: string
    prompt: CopilotTriggerPrompt
  } | null>(null)
  const lastConsumedNonceRef = useRef(createSpecTriggerNonce)
  const aiNonceRef = useRef(1)

  const startInlineCreate = useCallback((presetMsId: string | null = null) => {
    setCreatePresetMilestoneId(presetMsId)
    setCreateCanvasKey((k) => k + 1)
    setIsCreating(true)
  }, [])

  useEffect(() => {
    if (createSpecTriggerNonce > lastConsumedNonceRef.current) {
      lastConsumedNonceRef.current = createSpecTriggerNonce
      setCreatePresetMilestoneId(createSpecPresetMilestoneId ?? null)
      setCreateCanvasKey((k) => k + 1)
      setIsCreating(true)
      onConsumeCreatePreset?.()
    }
  }, [createSpecPresetMilestoneId, createSpecTriggerNonce, onConsumeCreatePreset])

  const milestoneById = useMemo(() => {
    const map = new Map<string, ProjectMilestoneRecord>()
    for (const ms of milestones) map.set(ms.id, ms)
    return map
  }, [milestones])

  const activeProject = useMemo(
    () => (scopeProjectId ? (projects.find((p) => p.id === scopeProjectId) ?? null) : null),
    [projects, scopeProjectId]
  )

  const filteredSpecs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return specPackages.filter((sp) => {
      if (stageFilter !== 'all' && sp.stage !== stageFilter) return false
      if (!q) return true
      return (
        sp.code.toLowerCase().includes(q) ||
        sp.title.toLowerCase().includes(q) ||
        sp.summary.toLowerCase().includes(q)
      )
    })
  }, [searchQuery, specPackages, stageFilter])

  const selectedSpec = useMemo(
    () =>
      specPackages.find((sp) => sp.id === selectedSpecId) ??
      filteredSpecs[0] ??
      null,
    [filteredSpecs, selectedSpecId, specPackages]
  )

  const handleSpecCreated = useCallback(
    (spec: SpecPackageRecord, startAiCoAuthor: boolean) => {
      setIsCreating(false)
      setCreatePresetMilestoneId(null)
      setSelectedSpecId(spec.id)
      if (startAiCoAuthor) {
        aiNonceRef.current += 1
        setPendingAiTrigger({
          specId: spec.id,
          prompt: {
            nonce: aiNonceRef.current,
            text: `我刚刚立项了新规范需求「${spec.title}」${spec.summary ? `（背景目标：${spec.summary}）` : ''}。请结合当前工程架构与 AGENTS.md 规范，帮我深度共创完整三件套（specMd 规格说明、含 \`- [ ]\` 清单的 planMd 实施计划、testMd 测试验收方案），并以 \`spec-patch\` 代码块输出。`
          }
        })
      }
    },
    [setSelectedSpecId]
  )

  // If scope is "全部项目", let user pick a project cleanly in 1 click
  if (scopeProjectId === null) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 text-center">
        <FileText className="mb-3 size-8 text-[var(--text-tertiary)]" strokeWidth={1.5} />
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">
          选择一个工程管理规范需求（Spec / Plan / Test）
        </h2>
        <p className="mt-1 max-w-md text-xs text-[var(--text-tertiary)]">
          规范需求包按工程独立维护，支持右侧 AI 实时共创三件套并一键拆解任务到看板。
        </p>
        {projects.length > 0 && (
          <div className="mt-5 w-full max-w-[420px] divide-y divide-[var(--border-whisper)] border-t border-b border-[var(--border-whisper)] text-left">
            {projects.map((proj) => (
              <button
                key={proj.id}
                type="button"
                onClick={() => onSelectProjectScope(proj.id)}
                className="flex w-full cursor-pointer items-center gap-2.5 px-3 py-2.5 transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                {proj.isGitRepo ? (
                  <FolderGit2 className="size-4 shrink-0 text-[var(--text-secondary)]" />
                ) : (
                  <Folder className="size-4 shrink-0 text-[var(--text-secondary)]" />
                )}
                <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--text-primary)]">
                  {proj.name}
                </span>
                <span className="text-xs text-[var(--text-tertiary)]">进入 →</span>
              </button>
            ))}
          </div>
        )}
      </div>
    )
  }

  return (
    <div
      className={cn(
        'flex min-h-0 flex-1 overflow-hidden transition-opacity duration-150',
        loadingProject && 'opacity-60'
      )}
    >
      {/* Left Master Rail: Spec Package List (unified w-[272px] aligns split line with Roles & BOTs tabs) */}
      <aside className="flex w-[272px] shrink-0 flex-col border-r border-[var(--border-whisper)] bg-[var(--surface-sidebar)]/30">
        {/* Search & Stage Filter Toolbar with p-1 -m-1 focus-ring clearance */}
        <div className="shrink-0 space-y-2 border-b border-[var(--border-whisper)] px-3 py-2.5">
          <div className="flex items-center gap-1.5">
            <div className="relative flex min-w-0 flex-1 items-center">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-2.5 size-3.5 text-[var(--text-tertiary)]"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return
                  if (e.key === 'Escape' && searchQuery) {
                    e.preventDefault()
                    setSearchQuery('')
                  }
                }}
                placeholder="搜索编号或标题…"
                aria-label="搜索规范需求"
                className="h-8 w-full rounded-lg bg-[var(--surface-pill)] pr-7 pl-8 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="清空搜索"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-1.5 inline-flex size-5 cursor-pointer items-center justify-center rounded-md text-[var(--text-tertiary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="size-3" />
                </button>
              )}
            </div>
            <button
              type="button"
              aria-label="立项新需求"
              title="立项新需求"
              onClick={() => startInlineCreate(null)}
              className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-[var(--surface-pill)] text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              <Plus className="size-3.5" />
            </button>
          </div>

          <div className="-m-1 flex flex-wrap items-center gap-1 p-1">
            <button
              type="button"
              onClick={() => setStageFilter('all')}
              className={cn(
                'h-6 shrink-0 cursor-pointer rounded-md px-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                stageFilter === 'all'
                  ? 'bg-[var(--surface-active)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]'
              )}
            >
              全部 ({specPackages.length})
            </button>
            {SPEC_STAGE_ORDER.map((stage) => {
              const active = stageFilter === stage
              const count = specPackages.filter((sp) => sp.stage === stage).length
              return (
                <button
                  key={stage}
                  type="button"
                  onClick={() => setStageFilter(stage)}
                  className={cn(
                    'h-6 shrink-0 cursor-pointer rounded-md px-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                    active
                      ? 'bg-[var(--surface-active)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]'
                  )}
                >
                  {SPEC_STAGE_META[stage].shortLabel}
                  {count > 0 ? ` ${count}` : ''}
                </button>
              )
            })}
          </div>
        </div>

        {/* Scrollable Spec List */}
        <div className="thin-scroll min-h-0 flex-1 overflow-y-auto p-2">
          {isCreating && (
            <div className="mb-1 flex items-center gap-2 rounded-md bg-[var(--surface-active)] px-2.5 py-2 text-xs font-medium text-[var(--text-primary)]">
              <Sparkles className="size-3.5 shrink-0 text-blue-500" />
              <span className="truncate">正在立项新规范需求…</span>
            </div>
          )}

          {filteredSpecs.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-3 py-12 text-center">
              <p className="text-xs font-medium text-[var(--text-primary)]">
                {specPackages.length === 0 ? '暂无规范需求' : '无匹配需求'}
              </p>
              <p className="mt-1 text-[11px] text-[var(--text-tertiary)]">
                {specPackages.length === 0
                  ? '立项首个需求并启动 AI 共创 Spec/Plan/Test 三件套'
                  : '调整搜索关键词或阶段筛选'}
              </p>
              {specPackages.length === 0 && !isCreating && (
                <Button
                  variant="soft"
                  size="sm"
                  className="mt-3"
                  onClick={() => startInlineCreate(null)}
                >
                  <Plus className="size-3.5" />
                  <span>立项新需求</span>
                </Button>
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-0.5">
              {filteredSpecs.map((sp) => {
                const isSelected = !isCreating && selectedSpec?.id === sp.id
                const stageMeta = SPEC_STAGE_META[sp.stage]
                const ms = sp.milestoneId ? milestoneById.get(sp.milestoneId) : null
                const signoffs = parseRoleSignoffs(sp.roleSignoffsJson)
                const approvedCount = signoffs.filter((s) => s.status === 'approved').length

                return (
                  <button
                    key={sp.id}
                    type="button"
                    onClick={() => {
                      setIsCreating(false)
                      setSelectedSpecId(sp.id)
                    }}
                    className={cn(
                      'flex w-full cursor-pointer flex-col gap-1 rounded-md px-2.5 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                      isSelected
                        ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                        : 'text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[11px] text-[var(--text-tertiary)]">
                        {sp.code}
                      </span>
                      <span
                        className={cn(
                          'inline-flex h-[18px] items-center rounded-full px-1.5 text-[10px] font-medium',
                          stageMeta.pillClass
                        )}
                      >
                        {stageMeta.label}
                      </span>
                    </div>

                    <div className="line-clamp-2 text-[13px] leading-snug text-[var(--text-primary)]">
                      {sp.title}
                    </div>

                    <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-tertiary)]">
                      <span className="truncate">
                        {ms ? `${ms.code} ${ms.title}` : formatRelativeTimeShort(sp.updatedAt)}
                      </span>
                      {signoffs.length > 0 && (
                        <span className="shrink-0 tabular-nums">
                          签收 {approvedCount}/{signoffs.length}
                        </span>
                      )}
                    </div>
                  </button>
                )
              })}
            </div>
          )}
        </div>
      </aside>

      {/* Right Stage: Inline Full-Page Creation Canvas OR Spec Detail + AI Copilot */}
      {isCreating ? (
        <InlineCreateSpecCanvas
          key={`${scopeProjectId}:${createCanvasKey}`}
          initialProjectId={scopeProjectId}
          projects={projects}
          milestones={milestones}
          presetMilestoneId={createPresetMilestoneId}
          onCancel={() => {
            setIsCreating(false)
            setCreatePresetMilestoneId(null)
          }}
          onCreated={handleSpecCreated}
        />
      ) : selectedSpec ? (
        <SpecDetailEditor
          key={selectedSpec.id}
          spec={selectedSpec}
          project={activeProject}
          milestones={milestones}
          initialAiPrompt={
            pendingAiTrigger?.specId === selectedSpec.id ? pendingAiTrigger.prompt : null
          }
          onOpenKanban={onOpenKanban}
          onOpenThread={onOpenThread}
          onStartTeamChat={onStartTeamChat}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 text-center">
          <FileText className="mb-3 size-8 text-[var(--text-tertiary)]" strokeWidth={1.5} />
          <p className="text-sm font-medium text-[var(--text-primary)]">
            规范驱动三件套（Spec · Plan · Test）
          </p>
          <p className="mt-1 max-w-sm text-xs text-[var(--text-tertiary)]">
            点击「立项新需求」，即可在全页画布与右侧 AI 实时共创三件套并一键拆解到看板。
          </p>
          <Button
            variant="primary"
            size="sm"
            className="mt-4"
            onClick={() => startInlineCreate(null)}
          >
            <Plus className="size-3.5" />
            <span>立项新需求</span>
          </Button>
        </div>
      )}
    </div>
  )
}
