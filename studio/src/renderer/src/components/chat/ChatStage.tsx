import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUpRight, Download, MessageSquare, Palette, RefreshCw, Sparkles, X } from 'lucide-react'
import type { ResolveQuestionInput } from '@aidevlib/agent-chat-engine'
import { useWorkbenchStore, turnItemStore, type CopilotContext } from '@/store/workbench-store'
import { hasPrototypeExtension } from '@/extensions/studio-extension-registry'
import { useTeamStore } from '@/store/team-store'
import { useWorkStore } from '@/store/work-store'
import { usePmStore } from '@/store/pm-store'
import { useFollowScroll } from './useFollowScroll'
import { MessageTurnRow } from './MessageTurnRow'
import { composeAssistantMarkdown } from './NativePlanCard'
import { looksLikeImplementationPlan } from '@shared/plan-detection'
import { ProjectScopePicker } from './ProjectScopePicker'
import { FloatingPillComposer } from '@/components/composer/FloatingPillComposer'
import { BackgroundTasksBar } from './SubagentItems'
import { TeamPlanCard } from '@/modules/team/TeamPlanCard'
import { TeamNoticeRow } from '@/modules/team/TeamNoticeRow'
import { TEAM_RUN_STATUS_META } from '@/modules/team/team-constants'
import { collectAdviceUserTurnIds } from '@/modules/team/team-notice-logic'
import type { TeamRunNotice, TeamRunRecord } from '../../../../shared/ipc-contract'
import { Tooltip } from '@/components/ui/tooltip'
import { showToast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'
import { formatIpcError } from '@/lib/ipc-error'
import { ConversationRuler } from './ConversationRuler'
import { ProgressiveBlurEdges } from './ProgressiveBlurEdges'

const PROJECT_QUICK_PROMPTS = [
  '/team ',
  '梳理一下当前工程的目录结构与核心模块',
  '帮我检查当前分支最近的改动和潜在风险',
  '阅读关键入口文件并总结它的执行流程'
] as const

const COMPACT_QUICK_PROMPTS = [
  '总结当前任务的实施要点与风险',
  '检查当前分支未提交的代码改动'
] as const

const GENERAL_QUICK_PROMPTS = [
  '帮我把一个模糊的想法拆解成可执行的实施计划',
  '对比分析两种技术方案的优缺点与适用场景',
  '帮我润色一段技术文档或方案说明'
] as const

export interface ChatStageProps {
  compact?: boolean
  contextBadge?: CopilotContext | null
  onClearContext?: () => void
  onExpandToMain?: () => void
}

export function ChatStage({
  compact = false,
  contextBadge = null,
  onClearContext,
  onExpandToMain
}: ChatStageProps = {}): React.JSX.Element {
  const bootstrapped = useWorkbenchStore((s) => s.bootstrapped)
  const providers = useWorkbenchStore((s) => s.providers)
  const activeProjectId = useWorkbenchStore((s) => s.activeProjectId)
  const activeThreadId = useWorkbenchStore((s) => s.activeThreadId)
  const projects = useWorkbenchStore((s) => s.projects)
  const threads = useWorkbenchStore((s) => s.threads)
  const activeTurns = useWorkbenchStore((s) => s.activeTurns)
  const transcriptLoading = useWorkbenchStore((s) => s.transcriptLoading)
  const runningThreads = useWorkbenchStore((s) => s.runningThreads)
  const gitStatusByProject = useWorkbenchStore((s) => s.gitStatusByProject)
  const addProjectByDialog = useWorkbenchStore((s) => s.addProjectByDialog)
  const moveThreadToProject = useWorkbenchStore((s) => s.moveThreadToProject)
  const setActiveProjectScope = useWorkbenchStore((s) => s.setActiveProjectScope)
  const seedComposerDraft = useWorkbenchStore((s) => s.seedComposerDraft)
  const resolveApproval = useWorkbenchStore((s) => s.resolveApproval)
  const resolveQuestion = useWorkbenchStore((s) => s.resolveQuestion)
  const regenerateTurn = useWorkbenchStore((s) => s.regenerateTurn)
  const selectThread = useWorkbenchStore((s) => s.selectThread)
  const openSettings = useWorkbenchStore((s) => s.openSettings)
  const openCreatePrototypeDialog = useWorkbenchStore((s) => s.openCreatePrototypeDialog)
  const refreshProviders = useWorkbenchStore((s) => s.refreshProviders)
  const teamRunsById = useTeamStore((s) => s.runsById)
  const pendingFocusNoticeId = useTeamStore((s) => s.pendingFocusNoticeId)
  const clearPendingFocusNotice = useTeamStore((s) => s.clearPendingFocusNotice)
  const [probingCli, setProbingCli] = useState(false)
  const [startingGuidedPlanTurnId, setStartingGuidedPlanTurnId] = useState<string | null>(null)
  const prototypeExtEnabled = hasPrototypeExtension()

  const installedCliCount = useMemo(
    () => providers.filter((p) => p.installed).length,
    [providers]
  )
  const showZeroCliOnboarding = bootstrapped && providers.length > 0 && installedCliCount === 0

  const scrollRef = useRef<HTMLDivElement | null>(null)
  const { showJumpButton, scrollToBottom, followIfPinned } = useFollowScroll(scrollRef)

  const threadTeamRuns = useMemo(() => {
    if (!activeThreadId) return []
    return Object.values(teamRunsById)
      .filter((run) => run.sourceThreadId === activeThreadId)
      .sort((a, b) => a.createdAt - b.createdAt)
  }, [activeThreadId, teamRunsById])

  const hasActiveThreadTeamRun = useMemo(
    () => threadTeamRuns.some((r) => TEAM_RUN_STATUS_META[r.status].isActive),
    [threadTeamRuns]
  )

  const timelineEntries = useMemo(() => {
    type TimelineItem =
      | { kind: 'turn'; createdAt: number; turn: (typeof activeTurns)[number] }
      | { kind: 'team'; createdAt: number; run: (typeof threadTeamRuns)[number] }
      | { kind: 'notice'; createdAt: number; run: TeamRunRecord; notice: TeamRunNotice }
    const items: TimelineItem[] = [
      ...activeTurns.map((turn): TimelineItem => ({
        kind: 'turn',
        createdAt: turn.createdAt,
        turn
      })),
      ...threadTeamRuns.map((run): TimelineItem => ({
        kind: 'team',
        createdAt: run.createdAt,
        run
      })),
      ...threadTeamRuns.flatMap((run) =>
        (run.notices ?? []).map(
          (notice): TimelineItem => ({
            kind: 'notice',
            createdAt: notice.createdAt,
            run,
            notice
          })
        )
      )
    ]
    items.sort((a, b) => a.createdAt - b.createdAt)
    return items
  }, [activeTurns, threadTeamRuns])

  const adviceUserTurnIds = useMemo(
    () => collectAdviceUserTurnIds(threadTeamRuns),
    [threadTeamRuns]
  )

  useEffect(() => {
    if (!pendingFocusNoticeId || transcriptLoading) return
    const container = scrollRef.current
    if (!container) return
    const target = container.querySelector<HTMLElement>(
      `[data-team-notice-id="${CSS.escape(pendingFocusNoticeId)}"]`
    )
    if (!target) return
    target.scrollIntoView({ behavior: 'smooth', block: 'center' })
    clearPendingFocusNotice()
  }, [pendingFocusNoticeId, transcriptLoading, timelineEntries, clearPendingFocusNotice])

  const planPromptAssistantTurnIds = useMemo(() => {
    const ids = new Set<string>()
    for (let i = 1; i < activeTurns.length; i++) {
      const curr = activeTurns[i]
      const prev = activeTurns[i - 1]
      if (
        curr?.role === 'assistant' &&
        prev?.role === 'user' &&
        /^\/plan(?:\s|$)/i.test((prev.userText ?? '').trim())
      ) {
        ids.add(curr.id)
      }
    }
    return ids
  }, [activeTurns])

  const latestPlanTurnId = useMemo(() => {
    for (let i = activeTurns.length - 1; i >= 0; i--) {
      const turn = activeTurns[i]
      if (!turn || turn.role !== 'assistant' || turn.status === 'streaming') continue
      const items = turn.itemIds.map((id) => turnItemStore.get(id))
      const hasNativePlan = items.some((it) => {
        if (!it || it.kind !== 'plan') return false
        const payload = it.plan ?? (it.meta as typeof it.plan | null)
        if (!payload || payload.removed) return false
        return Boolean(payload.markdown?.trim() || (payload.entries && payload.entries.length > 0))
      })
      if (hasNativePlan) return turn.id
      const md = composeAssistantMarkdown(items)
      if (md && (planPromptAssistantTurnIds.has(turn.id) || looksLikeImplementationPlan(md))) {
        return turn.id
      }
    }
    return null
  }, [activeTurns, planPromptAssistantTurnIds])

  const activeProject = activeProjectId
    ? (projects.find((p) => p.id === activeProjectId) ?? null)
    : null
  const activeThread = activeThreadId
    ? (threads.find((t) => t.id === activeThreadId) ?? null)
    : null
  const gitStatus = activeProjectId ? gitStatusByProject[activeProjectId] : undefined

  // Scroll cleanly to bottom when switching to an existing populated thread
  useEffect(() => {
    if (!transcriptLoading && (activeTurns.length > 0 || threadTeamRuns.length > 0)) {
      requestAnimationFrame(() => scrollToBottom('auto'))
    }
  }, [activeThreadId, transcriptLoading, activeTurns.length, threadTeamRuns.length, scrollToBottom])

  const handleCopyText = useCallback((text: string) => {
    void navigator.clipboard.writeText(text)
    showToast('已复制到剪贴板', 'success')
  }, [])

  const handleReusePrompt = useCallback(
    (text: string) => {
      seedComposerDraft(text)
    },
    [seedComposerDraft]
  )

  const handleRegenerate = useCallback(
    (turnId: string) => {
      void regenerateTurn(turnId)
    },
    [regenerateTurn]
  )

  const handleResolveApproval = useCallback(
    (threadId: string, requestId: string, optionId: string) => {
      void resolveApproval(threadId, requestId, optionId)
    },
    [resolveApproval]
  )

  const handleResolveQuestion = useCallback(
    (input: ResolveQuestionInput) => {
      void resolveQuestion(input)
    },
    [resolveQuestion]
  )

  const handleStreamingResize = useCallback(() => {
    requestAnimationFrame(() => followIfPinned())
  }, [followIfPinned])

  const handleAfterSend = useCallback(() => {
    requestAnimationFrame(() => scrollToBottom('smooth'))
  }, [scrollToBottom])

  const handleStartGuidedPlan = useCallback(
    async (turnId: string, planText: string) => {
      const ws = useWorkbenchStore.getState()
      const currentThread = ws.activeThreadId
        ? (ws.threads.find((t) => t.id === ws.activeThreadId) ?? null)
        : null
      const targetProjectId = currentThread?.projectId ?? ws.activeProjectId
      if (!targetProjectId) {
        showToast('请先为当前对话关联一个本地工程后再入库并启动实施', 'info')
        return
      }
      if (startingGuidedPlanTurnId) return
      setStartingGuidedPlanTurnId(turnId)
      try {
        const pref = ws.preferencesByProject[targetProjectId]

        const run = await useTeamStore.getState().startGuidedPlanRun({
          projectId: targetProjectId,
          sourceThreadId: ws.activeThreadId,
          sourceTurnId: turnId,
          planMarkdown: planText,
          preferredProvider: currentThread?.provider ?? pref?.provider ?? ws.settings.defaultProvider,
          preferredModelId:
            currentThread?.modelId ?? pref?.modelId ?? ws.settings.defaultModelId,
          preferredEffort: currentThread?.effort ?? pref?.effort ?? ws.settings.defaultEffort
        })
        void useWorkStore.getState().loadProjectWork(targetProjectId)
        void usePmStore.getState().loadProjectPmData(targetProjectId)
        showToast(
          `已同步至项目管理（${run.planStorageMode === 'db_only' ? '仅数据库' : '.coding/plans/ + 数据库'}）并启动实施端`,
          'success'
        )
        requestAnimationFrame(() => scrollToBottom('smooth'))
      } catch (err) {
        showToast(formatIpcError(err, '入库并启动实施失败'), 'error')
      } finally {
        setStartingGuidedPlanTurnId(null)
      }
    },
    [scrollToBottom, startingGuidedPlanTurnId]
  )

  const handleStartGuidedDev = useCallback(
    async (turnId: string) => {
      const ws = useWorkbenchStore.getState()
      const currentThread = ws.activeThreadId
        ? (ws.threads.find((t) => t.id === ws.activeThreadId) ?? null)
        : null
      const targetProjectId = currentThread?.projectId ?? ws.activeProjectId
      if (!targetProjectId) {
        showToast('请先为当前对话关联一个本地工程后再启动多角色交付', 'info')
        return
      }
      if (startingGuidedPlanTurnId) return
      setStartingGuidedPlanTurnId(turnId)
      try {
        const pref = ws.preferencesByProject[targetProjectId]
        await useTeamStore.getState().startWorkflowRun({
          projectId: targetProjectId,
          sourceThreadId: ws.activeThreadId,
          sourceTurnId: turnId,
          workflowMode: 'team',
          flow: 'from_plan',
          preferredProvider: currentThread?.provider ?? pref?.provider ?? ws.settings.defaultProvider,
          preferredModelId:
            currentThread?.modelId ?? pref?.modelId ?? ws.settings.defaultModelId,
          preferredEffort: currentThread?.effort ?? pref?.effort ?? ws.settings.defaultEffort
        })
        void useWorkStore.getState().loadProjectWork(targetProjectId)
        void usePmStore.getState().loadProjectPmData(targetProjectId)
        showToast('已按此计划启动 /team：实施端先冷读，再由主控修改计划', 'success')
        requestAnimationFrame(() => scrollToBottom('smooth'))
      } catch (err) {
        showToast(formatIpcError(err, '启动 /team 失败'), 'error')
      } finally {
        setStartingGuidedPlanTurnId(null)
      }
    },
    [scrollToBottom, startingGuidedPlanTurnId]
  )

  const handleSelectProjectScope = useCallback(
    (nextProjectId: string | null) => {
      if (activeThreadId) {
        if (nextProjectId === (activeThread?.projectId ?? null)) return
        void moveThreadToProject(activeThreadId, nextProjectId)
        const targetName = nextProjectId
          ? (projects.find((p) => p.id === nextProjectId)?.name ?? '工程')
          : null
        showToast(targetName ? `对话已归属到「${targetName}」` : '已切换为通用对话', 'info')
        return
      }
      setActiveProjectScope(nextProjectId)
    },
    [activeThreadId, activeThread?.projectId, moveThreadToProject, projects, setActiveProjectScope]
  )

  const handleAddProjectForScope = useCallback(async () => {
    const added = await addProjectByDialog({ createThread: !activeThreadId })
    if (added && activeThreadId) {
      await moveThreadToProject(activeThreadId, added.id)
      showToast(`已添加工程「${added.name}」并关联当前对话`, 'success')
    }
  }, [activeThreadId, addProjectByDialog, moveThreadToProject])

  const handleOpenNewPrototype = useCallback(async () => {
    const targetId = activeProject?.id ?? projects[0]?.id
    if (targetId) {
      openCreatePrototypeDialog(targetId)
      return
    }
    showToast('请先添加一个本地工程后再新建原型设计', 'info')
    const added = await addProjectByDialog({ createThread: false })
    if (added) {
      openCreatePrototypeDialog(added.id)
    }
  }, [activeProject?.id, addProjectByDialog, openCreatePrototypeDialog, projects])

  const showCompactHeader = compact && (Boolean(contextBadge) || Boolean(onExpandToMain))

  const compactContextBanner = showCompactHeader ? (
    <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-whisper)] px-3.5">
      <div className="flex min-w-0 items-center gap-1.5">
        {contextBadge ? (
          <span className="inline-flex min-w-0 items-center gap-1.5 rounded-md bg-[var(--surface-pill)] px-2 py-0.5 text-[11.5px] text-[var(--text-secondary)]">
            <Sparkles className="size-3 shrink-0 text-[var(--text-tertiary)]" />
            <span className="truncate">关联上下文：{contextBadge.label}</span>
            {onClearContext && (
              <button
                type="button"
                aria-label="清除关联上下文"
                onClick={onClearContext}
                className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--text-tertiary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="size-2.5" />
              </button>
            )}
          </span>
        ) : (
          <span className="truncate text-xs font-medium text-[var(--text-secondary)]">
            {activeThread?.title ?? '随行 AI 助手'}
          </span>
        )}
      </div>

      {onExpandToMain && (
        <Tooltip content="展开到主舞台" side="left">
          <button
            type="button"
            aria-label="展开到主舞台"
            onClick={onExpandToMain}
            className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
          >
            <ArrowUpRight className="size-3.5" />
          </button>
        </Tooltip>
      )}
    </div>
  ) : null

  // Empty Thread (both Project Chat & General Chat)
  const isEmptyThread =
    activeTurns.length === 0 && threadTeamRuns.length === 0 && !transcriptLoading
  if (isEmptyThread) {
    if (compact) {
      return (
        <div className="flex min-h-0 flex-1 flex-col">
          {compactContextBanner}
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-3.5 pb-4">
            <div className="mb-4 flex flex-col items-center text-center">
              <h2 className="text-base font-medium tracking-tight text-[var(--text-primary)]">
                {contextBadge ? `围绕「${contextBadge.label}」协作` : '随行 AI 助手'}
              </h2>
              {activeProject && (
                <p className="mt-1 text-xs text-[var(--text-tertiary)]">
                  在 {activeProject.name} 中随时委派任务或排查代码
                </p>
              )}
            </div>

            <div className="w-full">
              <FloatingPillComposer centered compact onAfterSend={handleAfterSend} />
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-center gap-1.5">
              {COMPACT_QUICK_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => seedComposerDraft(prompt)}
                  className="cursor-pointer rounded-full bg-[var(--surface-hover)] px-3 py-1 text-[11.5px] text-[var(--text-secondary)] transition-[background-color,color] duration-150 hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        </div>
      )
    }

    const quickPrompts = activeProject ? PROJECT_QUICK_PROMPTS : GENERAL_QUICK_PROMPTS
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center px-4 pb-[10vh]">
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-3 flex flex-wrap items-center justify-center gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-xs text-[var(--text-tertiary)]">归属</span>
              <ProjectScopePicker
                activeProjectId={activeProject?.id ?? null}
                onSelectProject={handleSelectProjectScope}
                onAddProject={handleAddProjectForScope}
                variant="pill"
                side="bottom"
                align="center"
              />
            </div>

            {prototypeExtEnabled && (
              <div
                role="group"
                aria-label="创建模式"
                className="inline-flex items-center gap-0.5 rounded-full bg-[var(--surface-pill)] p-0.5"
              >
                <button
                  type="button"
                  aria-pressed={true}
                  className="inline-flex h-7 cursor-default items-center gap-1.5 rounded-full bg-[var(--surface-active)] px-3 text-xs font-medium text-[var(--text-primary)]"
                >
                  <MessageSquare className="size-3.5 shrink-0" />
                  <span>对话</span>
                </button>
                <button
                  type="button"
                  aria-pressed={false}
                  onClick={() => void handleOpenNewPrototype()}
                  className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-3 text-xs text-[var(--text-secondary)] transition-[background-color,color] duration-140 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                >
                  <Palette className="size-3.5 shrink-0" />
                  <span>原型设计</span>
                </button>
              </div>
            )}
          </div>

          <h1 className="text-2xl font-medium tracking-tight text-[var(--text-primary)]">
            {activeProject
              ? `今天想在 ${activeProject.name} 里做点什么？`
              : '今天想聊点什么？'}
          </h1>

          {activeProject && gitStatus?.branch && (
            <span className="mt-1.5 text-xs text-[var(--text-tertiary)]">
              当前分支 {gitStatus.branch}
              {gitStatus.changes.length > 0 ? ` · ${gitStatus.changes.length} 个未提交变更` : ''}
            </span>
          )}
        </div>

        {showZeroCliOnboarding && (
          <div
            data-zero-cli-onboarding
            className="mb-4 flex w-full max-w-[var(--wb-chat-max-w,64rem)] flex-wrap items-center justify-between gap-3 border-y border-amber-500/20 bg-amber-500/[0.07] px-4 py-3 text-xs text-amber-900 dark:bg-amber-500/[0.12] dark:text-amber-200"
          >
            <div className="min-w-0 flex-1">
              <div className="font-medium">欢迎使用 · 检测到本机尚未安装 Agent CLI</div>
              <div className="mt-0.5 text-[11.5px] opacity-85">
                安装并登录任意一个本机 CLI（如 Claude Code、Codex、Cursor、OpenCode）即可开始对话与 /team 协同
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                disabled={probingCli}
                onClick={async () => {
                  setProbingCli(true)
                  try {
                    await refreshProviders()
                    const ready = useWorkbenchStore
                      .getState()
                      .providers.filter((p) => p.installed).length
                    showToast(
                      ready > 0
                        ? `已检测到 ${ready} 个本机 CLI 就绪！`
                        : '仍未检测到已安装的 CLI，请先按安装指引完成安装',
                      ready > 0 ? 'success' : 'info'
                    )
                  } finally {
                    setProbingCli(false)
                  }
                }}
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2.5 text-xs font-medium text-amber-800 transition-colors hover:bg-amber-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] dark:text-amber-200"
              >
                <RefreshCw className={cn('size-3', probingCli && 'animate-spin')} />
                <span>重新检测</span>
              </button>
              <button
                type="button"
                onClick={() => openSettings('providers', 'claude')}
                className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-amber-600 px-3 text-xs font-medium text-white transition-colors hover:bg-amber-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] dark:bg-amber-500 dark:text-neutral-950 dark:hover:bg-amber-400"
              >
                <Download className="size-3.5" />
                <span>安装本机 CLI</span>
              </button>
            </div>
          </div>
        )}

        <FloatingPillComposer centered onAfterSend={handleAfterSend} />

        <div className="mt-4 flex max-w-[var(--wb-chat-max-w,64rem)] flex-wrap items-center justify-center gap-2 px-4">
          {quickPrompts.map((prompt) => (
            <button
              key={prompt}
              type="button"
              onClick={() => seedComposerDraft(prompt)}
              className="cursor-pointer rounded-full bg-[var(--surface-hover)] px-3.5 py-1.5 text-xs text-[var(--text-secondary)] transition-[background-color,color] duration-150 hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              {prompt === '/team ' ? '/team 多角色智能协同' : prompt}
            </button>
          ))}
        </div>
      </div>
    )
  }

  // Active Conversation Thread Stage
  const lastAssistantId =
    [...activeTurns].reverse().find((t) => t.role === 'assistant')?.id ?? null
  const contextFloor = activeTurns.findLast(t => t.role === 'system' && t.userText === 'context_cleared')?.seq ?? 0
  const fork = activeThread?.forkedFrom
  const parent = fork && threads.find(t => t.id === fork.threadId)

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      {compactContextBanner}

      {fork && (
        <div className="mx-auto flex w-full max-w-[var(--wb-chat-max-w,64rem)] items-center gap-2 px-4 py-2 text-xs text-[var(--text-secondary)]">
          <span className="shrink-0">对话分支</span>
          {parent ? (
            <button
              type="button"
              title="返回原对话"
              className="min-w-0 cursor-pointer truncate rounded-md px-2 py-1 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              onClick={() => void selectThread(parent.id)}
            >
              ↩ {parent.title}
            </button>
          ) : <span>原对话已移除</span>}
          <Tooltip content={fork.mode === 'history'
            ? '首次发送时交接最近约 12,000 字符的对话与工具摘要，不含附件原件。与原对话共用工作目录。'
            : '已复制独立的 Agent 会话，与原对话共用工作目录。'}>
            <span className="ml-auto shrink-0 cursor-help text-[var(--text-tertiary)]">
              {fork.mode === 'history' ? '历史交接' : '原生分支'}
            </span>
          </Tooltip>
        </div>
      )}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={scrollRef}
          className={cn(
            'thin-scroll min-h-0 flex-1 overflow-y-auto transition-opacity duration-150',
            // Non-compact keeps a 40px left gutter so the conversation ruler never covers assistant prose.
            compact ? 'px-3.5 pt-4 pb-8' : 'px-10 pt-5 pb-12',
            transcriptLoading && 'opacity-55'
          )}
        >
          <div className={cn('mx-auto flex w-full flex-col gap-2', !compact && 'max-w-[var(--wb-chat-max-w,64rem)]')}>
            {timelineEntries.map((entry) =>
              entry.kind === 'team' ? (
                <TeamPlanCard key={`team:${entry.run.id}`} run={entry.run} />
              ) : entry.kind === 'notice' ? (
                <TeamNoticeRow
                  key={`notice:${entry.notice.id}`}
                  run={entry.run}
                  notice={entry.notice}
                />
              ) : (
                <MessageTurnRow
                  key={entry.turn.id}
                  turn={entry.turn}
                  isLatestAssistant={entry.turn.id === lastAssistantId}
                  canFork={!transcriptLoading && activeThread?.threadKind === 'chat' && entry.turn.seq > contextFloor}
                  isThreadRunning={Boolean(activeThreadId && runningThreads[activeThreadId])}
                  isPlanPromptReply={planPromptAssistantTurnIds.has(entry.turn.id)}
                  isLatestPlanReply={entry.turn.id === latestPlanTurnId}
                  isTeamAdvicePrompt={adviceUserTurnIds.has(entry.turn.id)}
                  onCopyText={handleCopyText}
                  onReusePrompt={handleReusePrompt}
                  onRegenerate={handleRegenerate}
                  onResolveApproval={handleResolveApproval}
                  onResolveQuestion={handleResolveQuestion}
                  onStartGuidedPlan={
                    hasActiveThreadTeamRun
                      ? undefined
                      : (turnId, planText) => void handleStartGuidedPlan(turnId, planText)
                  }
                  onStartGuidedDev={
                    hasActiveThreadTeamRun
                      ? undefined
                      : (turnId) => void handleStartGuidedDev(turnId)
                  }
                  startingGuidedPlanTurnId={startingGuidedPlanTurnId}
                  onStreamingResize={handleStreamingResize}
                />
              )
            )}
          </div>
        </div>
        <ProgressiveBlurEdges
          scrollRef={scrollRef}
          contentKey={`${activeThreadId ?? ''}:${timelineEntries.length}:${Boolean(activeThreadId && runningThreads[activeThreadId])}`}
        />
        {!compact && (
          <ConversationRuler key={activeThreadId} turns={activeTurns} scrollRef={scrollRef} />
        )}

        {/* Floating circular jump-to-latest button */}
        <div
          className={cn(
            'pointer-events-none absolute right-0 left-0 z-20 flex justify-center transition-[opacity,transform] duration-180 ease-[var(--motion-ease)]',
            'bottom-3',
            showJumpButton ? 'translate-y-0 opacity-100' : 'translate-y-2 opacity-0'
          )}
        >
          <button
            type="button"
            aria-label="滚动到最新消息"
            tabIndex={showJumpButton ? 0 : -1}
            onClick={() => scrollToBottom('smooth')}
            className={cn(
              'inline-flex size-8 cursor-pointer items-center justify-center rounded-full bg-[var(--surface-elevated)] text-[var(--text-primary)] shadow-[var(--shadow-float-btn)] transition-[background-color,transform] duration-140 hover:bg-[var(--surface-pill)] active:scale-95',
              showJumpButton ? 'pointer-events-auto' : 'pointer-events-none'
            )}
          >
            <ArrowDown className="size-4" />
          </button>
        </div>
      </div>
      <BackgroundTasksBar threadId={activeThreadId} />
      <FloatingPillComposer compact={compact} onAfterSend={handleAfterSend} />
    </div>
  )
}
