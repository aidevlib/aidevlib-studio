import type * as React from 'react'
import { useDraggable } from '@dnd-kit/core'
import {
  Check,
  CheckSquare,
  ChevronRight,
  ClipboardCheck,
  Coins,
  ExternalLink,
  FileDiff,
  Loader2,
  MoreHorizontal,
  Play,
  RotateCcw,
  ShieldAlert,
  Trash2,
  Users
} from 'lucide-react'
import type { WorkItemRecord, WorkItemStatus } from '@aidevlib/agent-chat-engine'
import type { TeamRunRecord } from '@shared/ipc-contract'
import type { WorkbenchModuleHostApi } from '@/modules/module-registry'
import type { TeamDetailTab } from '@/store/team-store'
import { formatTokenCount } from '@/modules/team/team-constants'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/menu'
import { Tooltip } from '@/components/ui/tooltip'
import { KindBadge, PriorityGlyph, StatusGlyph } from '@/components/work/StatusGlyph'
import {
  WORK_ITEM_STATUSES,
  WORK_ITEM_STATUS_ORDER,
  parseChangedFiles,
  parseWorkItemMeta
} from '@/components/work/work-types'
import { cn } from '@/lib/cn'
import { getStepProgress, openWorkItemCopilot } from './board-utils'

export interface ParentRequirementSummary {
  id: string
  code: string
  title: string
}

export interface KanbanCardProps {
  item: WorkItemRecord
  host: WorkbenchModuleHostApi
  isLaunching: boolean
  teamRun?: TeamRunRecord | null
  parentRequirement?: ParentRequirementSummary | null
  unmetDeps?: string[]
  onOpenDetail: (id: string) => void
  onOpenTeamRun?: (runId: string, tab?: TeamDetailTab) => void
  onMoveStatus: (item: WorkItemRecord, nextStatus: WorkItemStatus) => void
  onDelete: (item: WorkItemRecord) => void
  onLaunchAgent: (item: WorkItemRecord) => void
  onLaunchPlanPreflight?: (item: WorkItemRecord) => void
  onLaunchTeam?: (item: WorkItemRecord) => void
  /** Disables drag wiring when rendered inside DragOverlay or static blocked grid. */
  draggable?: boolean
  isOverlay?: boolean
}

function stopCardEvent(e: React.SyntheticEvent): void {
  e.stopPropagation()
}

interface KanbanCardContentProps {
  item: WorkItemRecord
  host: WorkbenchModuleHostApi
  isLaunching: boolean
  teamRun?: TeamRunRecord | null
  parentRequirement?: ParentRequirementSummary | null
  unmetDeps?: string[]
  isDragging?: boolean
  isOverlay?: boolean
  onOpenDetail: (id: string) => void
  onOpenTeamRun?: (runId: string, tab?: TeamDetailTab) => void
  onMoveStatus: (item: WorkItemRecord, nextStatus: WorkItemStatus) => void
  onDelete: (item: WorkItemRecord) => void
  onLaunchAgent: (item: WorkItemRecord) => void
  onLaunchPlanPreflight?: (item: WorkItemRecord) => void
  onLaunchTeam?: (item: WorkItemRecord) => void
  dragRef?: (node: HTMLElement | null) => void
  dragAttributes?: React.HTMLAttributes<HTMLElement>
  dragListeners?: Record<string, unknown>
}

export function KanbanCardContent({
  item,
  host,
  isLaunching,
  teamRun = null,
  parentRequirement = null,
  unmetDeps = [],
  isDragging = false,
  isOverlay = false,
  onOpenDetail,
  onOpenTeamRun,
  onMoveStatus,
  onDelete,
  onLaunchAgent,
  onLaunchPlanPreflight,
  onLaunchTeam,
  dragRef,
  dragAttributes,
  dragListeners
}: KanbanCardContentProps): React.JSX.Element {
  const stepProgress = getStepProgress(item)
  const changedFiles = parseChangedFiles(item.changedFilesJson)
  const meta = parseWorkItemMeta(item.metaJson)
  const trimmedModuleTag = item.moduleTag.trim()

  const teamEnabledSteps = teamRun ? teamRun.steps.filter((s) => s.enabled) : []
  const teamDoneSteps = teamEnabledSteps.filter((s) => s.status === 'completed').length
  const effectiveProgress =
    teamEnabledSteps.length > 0
      ? { done: teamDoneSteps, total: teamEnabledSteps.length }
      : stepProgress
  const activeTeamStep =
    teamRun?.steps.find((s) => s.workItemId === item.id) ??
    teamRun?.steps.find(
      (s) =>
        s.status === 'running' ||
        s.status === 'awaiting_approval' ||
        s.status === 'awaiting_manual'
    ) ??
    null
  const triadMicroStatus =
    activeTeamStep?.status === 'queued' && (activeTeamStep.autoHealCount ?? 0) > 0
      ? 'A 类自愈中'
      : activeTeamStep?.status === 'awaiting_approval' ||
          (teamRun?.pendingApproval?.kind === 'tier_b_patch' &&
            teamRun.pendingApproval.stepId === activeTeamStep?.id)
        ? '待补丁审批'
        : activeTeamStep?.status === 'awaiting_manual'
          ? '待拍板'
          : activeTeamStep?.stepKind === 'preflight' && activeTeamStep.status === 'running'
            ? '预检中'
            : activeTeamStep?.stepKind === 'verify' && activeTeamStep.status === 'running'
              ? '验收中'
              : null
  const teamTokens = teamRun?.totalUsage?.totalTokens ?? 0

  const showKindBadge = item.kind === 'feature' || item.kind === 'bug'
  const showRunningState = !teamRun && (item.status === 'in_progress' || isLaunching)
  const showReviewState = !teamRun && !isLaunching && item.status === 'in_review'
  const showLaunchState =
    !teamRun &&
    !isLaunching &&
    (item.status === 'planning' || item.status === 'todo' || item.status === 'blocked')
  const hasFooter = Boolean(teamRun) || showRunningState || showReviewState || showLaunchState

  const showModuleTag =
    trimmedModuleTag.length > 0 && !(teamRun && trimmedModuleTag.toLowerCase() === 'team')

  const hasMetaRow =
    effectiveProgress.total > 0 ||
    changedFiles.length > 0 ||
    showModuleTag ||
    Boolean(parentRequirement) ||
    Boolean(activeTeamStep?.workerHandle) ||
    teamTokens > 0 ||
    item.status === 'blocked' ||
    Boolean(meta.orphaned) ||
    unmetDeps.length > 0 ||
    (meta.smokeAcs?.length ?? 0) > 0 ||
    Boolean(meta.planPreflightAt)

  const handleOpenGitDiff = (e: React.MouseEvent): void => {
    e.stopPropagation()
    host.openRightDrawer('git', changedFiles[0]?.path)
  }

  const handleOpenCopilot = (e: React.MouseEvent): void => {
    e.stopPropagation()
    openWorkItemCopilot(item, host)
  }

  const handleLaunchClick = (e: React.MouseEvent): void => {
    e.stopPropagation()
    onLaunchAgent(item)
  }

  const handleUnblockToTodo = (e: React.MouseEvent): void => {
    e.stopPropagation()
    onMoveStatus(item, 'todo')
  }

  return (
    <div
      ref={dragRef}
      role={!isOverlay && !dragAttributes ? 'button' : undefined}
      tabIndex={!isOverlay && !dragAttributes ? 0 : undefined}
      {...dragAttributes}
      {...dragListeners}
      onClick={() => {
        if (!isOverlay) onOpenDetail(item.id)
      }}
      onKeyDown={
        !isOverlay && !dragAttributes
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                onOpenDetail(item.id)
              }
            }
          : undefined
      }
      className={cn(
        'group relative flex flex-col gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-3 select-none',
        'shadow-[var(--shadow-card,0_1px_2px_rgba(0,0,0,0.04))] transition-[box-shadow,border-color,opacity,transform] duration-150',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
        isOverlay
          ? 'w-[272px] cursor-grabbing shadow-[var(--shadow-popover)] ring-1 ring-[var(--border-subtle)]'
          : 'cursor-pointer hover:shadow-[0_4px_14px_rgba(0,0,0,0.07)] dark:hover:shadow-[0_6px_18px_rgba(0,0,0,0.28)]',
        isDragging && !isOverlay && 'opacity-35'
      )}
    >
      {/* Row 1: Code + KindBadge (feature/bug) + PriorityGlyph + Hover Quick Menu */}
      <div className="flex items-start justify-between gap-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="shrink-0 whitespace-nowrap font-mono text-[11.5px] font-medium text-[var(--text-tertiary)]">
            {item.code}
          </span>
          {showKindBadge && <KindBadge kind={item.kind} />}
          {teamRun && (
            <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-violet-500/12 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-violet-700 dark:bg-violet-500/20 dark:text-violet-300">
              <Users className="size-2.5 shrink-0" />
              /team
            </span>
          )}
        </div>

        <div
          className="flex shrink-0 items-center gap-1"
          onClick={stopCardEvent}
          onPointerDown={stopCardEvent}
        >
          <PriorityGlyph priority={item.priority} />

          {!isOverlay && (
            <div className="pointer-events-none opacity-0 transition-opacity duration-120 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 group-has-[[data-popup-open]]:pointer-events-auto group-has-[[data-popup-open]]:opacity-100">
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <button
                      type="button"
                      aria-label={`操作 ${item.code}`}
                      className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-tertiary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] data-[popup-open]:bg-[var(--surface-active)] data-[popup-open]:text-[var(--text-primary)]"
                    >
                      <MoreHorizontal className="size-3.5" strokeWidth={1.75} />
                    </button>
                  }
                />
                <DropdownMenuContent side="bottom" align="end">
                  <DropdownMenuItem onClick={() => onOpenDetail(item.id)}>
                    <ExternalLink className="size-3.5 text-[var(--text-secondary)]" />
                    查看详情
                  </DropdownMenuItem>
                  {onLaunchPlanPreflight && item.status !== 'done' && (
                    <DropdownMenuItem onClick={() => onLaunchPlanPreflight(item)}>
                      <ClipboardCheck className="size-3.5 text-sky-600 dark:text-sky-400" />
                      Plan 模式预检（只读）
                    </DropdownMenuItem>
                  )}
                  {teamRun && onOpenTeamRun ? (
                    <DropdownMenuItem onClick={() => onOpenTeamRun(teamRun.id, 'board')}>
                      <Users className="size-3.5 text-violet-600 dark:text-violet-400" />
                      打开 /team 实时协同板
                    </DropdownMenuItem>
                  ) : onLaunchTeam && item.status !== 'done' ? (
                    <DropdownMenuItem onClick={() => onLaunchTeam(item)}>
                      <Users className="size-3.5 text-violet-600 dark:text-violet-400" />
                      用 /team 拆解并协同执行
                    </DropdownMenuItem>
                  ) : null}

                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger>
                      <StatusGlyph status={item.status} />
                      <span className="flex-1 truncate">移动状态</span>
                      <ChevronRight className="size-3.5 text-[var(--text-tertiary)]" />
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent>
                      {WORK_ITEM_STATUS_ORDER.map((status) => {
                        const statusMeta = WORK_ITEM_STATUSES[status]
                        const isCurrent = item.status === status
                        return (
                          <DropdownMenuItem
                            key={status}
                            onClick={() => {
                              if (!isCurrent) onMoveStatus(item, status)
                            }}
                          >
                            <StatusGlyph status={status} />
                            <span className="flex-1 truncate">{statusMeta.label}</span>
                            {isCurrent && (
                              <Check className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                            )}
                          </DropdownMenuItem>
                        )
                      })}
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>

                  <DropdownMenuSeparator />
                  <DropdownMenuItem destructive onClick={() => onDelete(item)}>
                    <Trash2 className="size-3.5" />
                    删除工作项
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )}
        </div>
      </div>

      {/* Row 2: Two-line clamped title */}
      <div className="line-clamp-2 text-[13.5px] leading-snug font-medium text-[var(--text-primary)]">
        {item.title}
      </div>

      {/* Row 3: Compact metadata signals (only when present; strictly borderless pills) */}
      {hasMetaRow && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
          {effectiveProgress.total > 0 && (
            <span
              className={cn(
                'inline-flex items-center gap-1 tabular-nums',
                effectiveProgress.done === effectiveProgress.total
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-[var(--text-secondary)]'
              )}
            >
              <CheckSquare className="size-3 shrink-0" strokeWidth={1.75} />
              <span>
                {effectiveProgress.done}/{effectiveProgress.total}
              </span>
            </span>
          )}

          {activeTeamStep?.workerHandle && (
            <span className="rounded-md bg-violet-500/10 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-violet-700 dark:bg-violet-500/18 dark:text-violet-300">
              @{activeTeamStep.workerHandle}
            </span>
          )}

          {triadMicroStatus && (
            <span className="rounded-md bg-sky-500/10 px-1.5 py-0.5 text-[10.5px] font-medium text-sky-700 dark:bg-sky-500/18 dark:text-sky-300">
              {triadMicroStatus}
            </span>
          )}

          {teamTokens > 0 && (
            <span className="inline-flex items-center gap-0.5 font-mono text-[10.5px] text-[var(--text-tertiary)]">
              <Coins className="size-2.5" />
              {formatTokenCount(teamTokens)}
            </span>
          )}

          {changedFiles.length > 0 && (
            <button
              type="button"
              onClick={handleOpenGitDiff}
              onPointerDown={stopCardEvent}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-[var(--surface-pill)] px-1.5 py-0.5 text-[11.5px] text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              <FileDiff className="size-3 shrink-0" strokeWidth={1.75} />
              <span className="tabular-nums">{changedFiles.length} 文件</span>
            </button>
          )}

          {parentRequirement && (
            <Tooltip content={`所属需求：${parentRequirement.code} ${parentRequirement.title}（点击跳转）`}>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  onOpenDetail(parentRequirement.id)
                }}
                onPointerDown={stopCardEvent}
                className="inline-flex max-w-[168px] cursor-pointer items-center gap-1 rounded-md bg-indigo-500/10 px-1.5 py-0.5 text-[11px] font-medium text-indigo-700 transition-colors hover:bg-indigo-500/18 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] dark:bg-indigo-500/18 dark:text-indigo-300 dark:hover:bg-indigo-500/26"
              >
                <span className="shrink-0">所属需求</span>
                <span className="truncate font-mono text-[10.5px] opacity-85">
                  {parentRequirement.code}
                </span>
              </button>
            </Tooltip>
          )}

          {showModuleTag && (
            <span className="max-w-[116px] truncate rounded-md bg-[var(--surface-pill)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
              {trimmedModuleTag}
            </span>
          )}

          {item.status === 'blocked' && (
            <span className="inline-flex items-center gap-1 rounded-md bg-rose-500/[0.08] px-1.5 py-0.5 text-[11px] font-medium text-rose-600 dark:bg-rose-500/[0.14] dark:text-rose-400">
              已阻塞
            </span>
          )}

          {meta.orphaned && (
            <span className="rounded-md bg-amber-500/[0.08] px-1.5 py-0.5 text-[11px] text-amber-600 dark:bg-amber-500/[0.14] dark:text-amber-400">
              文档已移除
            </span>
          )}

          {unmetDeps.length > 0 && (
            <span className="rounded-md bg-amber-500/[0.1] px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-amber-700 dark:bg-amber-500/[0.18] dark:text-amber-300">
              前置未完: {unmetDeps.join(', ')}
            </span>
          )}

          {(meta.smokeAcs?.length ?? 0) > 0 && (
            <span className="rounded-md bg-[var(--surface-pill)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
              {meta.smokeAcs?.length} AC
            </span>
          )}

          {meta.planPreflightAt && (
            <span className="rounded-md bg-sky-500/[0.1] px-1.5 py-0.5 text-[10.5px] font-medium text-sky-700 dark:bg-sky-500/[0.18] dark:text-sky-300">
              已预检
            </span>
          )}
        </div>
      )}

      {/* Row 4: Clean responsive action footer (borderless pills, zero nested cards) */}
      {hasFooter && (
        <div
          className="flex flex-wrap items-center gap-1.5 pt-0.5"
          onClick={stopCardEvent}
          onPointerDown={stopCardEvent}
        >
          {teamRun && onOpenTeamRun && (
            <>
              {teamRun.status === 'awaiting_approval' || teamRun.status === 'awaiting_manual' ? (
                <button
                  type="button"
                  onClick={() => onOpenTeamRun(teamRun.id, 'plan')}
                  className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-amber-500/[0.14] px-2 text-xs font-medium text-amber-800 transition-colors hover:bg-amber-500/[0.22] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] dark:bg-amber-500/[0.22] dark:text-amber-200"
                >
                  <ShieldAlert className="size-3.5 shrink-0" />
                  <span>{teamRun.status === 'awaiting_approval' ? '待授权 · 处理' : '待手动确认'}</span>
                </button>
              ) : teamRun.status === 'awaiting_run' ? (
                <button
                  type="button"
                  onClick={() => onOpenTeamRun(teamRun.id, 'plan')}
                  className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-violet-500/[0.12] px-2 text-xs font-medium text-violet-700 transition-colors hover:bg-violet-500/[0.18] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] dark:bg-violet-500/[0.2] dark:text-violet-300"
                >
                  <Play className="size-3 shrink-0 fill-current" />
                  <span>{teamRun.budgetPaused ? '预算已暂停 · 继续' : '审阅计划并启动'}</span>
                </button>
              ) : teamRun.status === 'planning' || teamRun.status === 'running' ? (
                <button
                  type="button"
                  onClick={() => onOpenTeamRun(teamRun.id, 'board')}
                  className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-violet-500/[0.1] px-2 text-xs font-medium text-violet-700 transition-colors hover:bg-violet-500/[0.16] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] dark:bg-violet-500/[0.18] dark:text-violet-300"
                >
                  <Loader2 className="size-3 shrink-0 animate-spin" />
                  <span>{teamRun.status === 'planning' ? '蓝图规划中 · 详情' : '实时协同板'}</span>
                </button>
              ) : teamRun.status === 'failed' ? (
                <button
                  type="button"
                  onClick={() => onOpenTeamRun(teamRun.id, 'plan')}
                  className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-rose-500/[0.1] px-2 text-xs font-medium text-rose-700 transition-colors hover:bg-rose-500/[0.16] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] dark:bg-rose-500/[0.18] dark:text-rose-300"
                >
                  <Users className="size-3 shrink-0" />
                  <span>换模型 / 查看详情</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => onOpenTeamRun(teamRun.id, 'delivery')}
                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg bg-[var(--surface-pill)] px-2 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                >
                  <Users className="size-3 shrink-0" />
                  <span>/team 交付详情</span>
                </button>
              )}
            </>
          )}

          {showRunningState && (
            <button
              type="button"
              onClick={handleOpenCopilot}
              className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-500/[0.08] px-2 text-xs font-medium text-emerald-700 transition-colors duration-140 hover:bg-emerald-500/[0.14] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] dark:bg-emerald-500/[0.14] dark:text-emerald-300 dark:hover:bg-emerald-500/[0.2]"
            >
              <span className="relative flex size-2 shrink-0">
                <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75 motion-safe:animate-ping" />
                <span className="relative inline-flex size-2 rounded-full bg-emerald-500" />
              </span>
              <span>
                {isLaunching && item.status !== 'in_progress' ? '启动 Agent…' : 'Agent 执行中'}
              </span>
            </button>
          )}

          {showReviewState && (
            <>
              <button
                type="button"
                onClick={handleOpenGitDiff}
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg bg-violet-500/[0.08] px-2 text-xs font-medium text-violet-700 transition-colors duration-140 hover:bg-violet-500/[0.14] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] dark:bg-violet-500/[0.14] dark:text-violet-300 dark:hover:bg-violet-500/[0.2]"
              >
                <FileDiff className="size-3 shrink-0" strokeWidth={1.75} />
                <span>Diff 验收</span>
              </button>
              <button
                type="button"
                onClick={() => onOpenDetail(item.id)}
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg bg-[var(--surface-pill)] px-2 text-xs font-medium text-[var(--text-secondary)] transition-[background-color,color] duration-140 hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                <span>详情/验收</span>
              </button>
            </>
          )}

          {showLaunchState && (
            <>
              <button
                type="button"
                onClick={handleLaunchClick}
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg bg-[var(--surface-pill)] px-2 text-xs font-medium text-[var(--text-secondary)] transition-[background-color,color] duration-140 hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                <Play className="size-3 shrink-0" strokeWidth={1.9} />
                <span>交给 Agent</span>
              </button>
              {item.status === 'blocked' && (
                <button
                  type="button"
                  onClick={handleUnblockToTodo}
                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 text-xs font-medium text-[var(--text-secondary)] transition-[background-color,color] duration-140 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                >
                  <RotateCcw className="size-3 shrink-0" strokeWidth={1.75} />
                  <span>移回待实施</span>
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

export function KanbanCard({
  draggable = true,
  isOverlay = false,
  ...props
}: KanbanCardProps): React.JSX.Element {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: props.item.id,
    data: { item: props.item },
    disabled: !draggable || isOverlay
  })

  return (
    <KanbanCardContent
      {...props}
      isDragging={isDragging}
      isOverlay={isOverlay}
      dragRef={draggable && !isOverlay ? setNodeRef : undefined}
      dragAttributes={draggable && !isOverlay ? attributes : undefined}
      dragListeners={draggable && !isOverlay ? listeners : undefined}
    />
  )
}
