import type * as React from 'react'
import {
  Check,
  CheckSquare,
  ChevronRight,
  ClipboardCheck,
  ExternalLink,
  FileDiff,
  Loader2,
  MoreHorizontal,
  Play,
  ShieldAlert,
  Trash2,
  Users
} from 'lucide-react'
import type { WorkItemRecord, WorkItemStatus } from '@aidevlib/agent-chat-engine'
import type { TeamRunRecord } from '@shared/ipc-contract'
import type { WorkbenchModuleHostApi } from '@/modules/module-registry'
import type { TeamDetailTab } from '@/store/team-store'
import { Button } from '@/components/ui/button'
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
import { KindBadge, PriorityGlyph, StatusGlyph } from '@/components/work/StatusGlyph'
import {
  WORK_ITEM_STATUSES,
  WORK_ITEM_STATUS_ORDER,
  parseChangedFiles,
  parseWorkItemMeta
} from '@/components/work/work-types'
import { useKeyedZoneFeedback } from '@/lib/useZoneFeedback'
import { cn } from '@/lib/cn'
import { getStepProgress, openWorkItemCopilot } from './board-utils'

export interface BoardListViewProps {
  items: readonly WorkItemRecord[]
  host: WorkbenchModuleHostApi
  launchingWorkItemIds: Record<string, boolean>
  teamRunsByWorkItemId: Record<string, TeamRunRecord>
  unmetDepsByItemId?: Record<string, string[]>
  isRefreshing: boolean
  hasActiveFilters: boolean
  onClearFilters: () => void
  onOpenDetail: (id: string) => void
  onOpenTeamRun: (runId: string, tab?: TeamDetailTab) => void
  onMoveStatus: (item: WorkItemRecord, nextStatus: WorkItemStatus) => Promise<void>
  onDelete: (item: WorkItemRecord) => void
  onLaunchAgent: (item: WorkItemRecord) => void
  onLaunchPlanPreflight?: (item: WorkItemRecord) => void
  onLaunchTeam: (item: WorkItemRecord) => void
}

const LIST_GRID_COLS =
  'grid-cols-[28px_72px_minmax(220px,1fr)_72px_88px_132px_148px]'

function stopRowClick(e: React.SyntheticEvent): void {
  e.stopPropagation()
}

export function BoardListView({
  items,
  host,
  launchingWorkItemIds,
  teamRunsByWorkItemId,
  unmetDepsByItemId,
  isRefreshing,
  hasActiveFilters,
  onClearFilters,
  onOpenDetail,
  onOpenTeamRun,
  onMoveStatus,
  onDelete,
  onLaunchAgent,
  onLaunchPlanPreflight,
  onLaunchTeam
}: BoardListViewProps): React.JSX.Element {
  const rowFeedback = useKeyedZoneFeedback()

  const handleQuickStatusChange = (item: WorkItemRecord, nextStatus: WorkItemStatus): void => {
    if (item.status === nextStatus) return
    void onMoveStatus(item, nextStatus)
      .then(() => {
        rowFeedback.triggerSuccess(item.id, WORK_ITEM_STATUSES[nextStatus].label)
      })
      .catch(() => {
        rowFeedback.triggerError(item.id, '更新失败')
      })
  }

  return (
    <div
      className={cn(
        'flex min-h-0 flex-1 flex-col bg-[var(--surface-canvas)] transition-opacity duration-150',
        isRefreshing && 'opacity-70'
      )}
    >
      <div className="thin-scroll min-h-0 flex-1 overflow-auto">
        <div className="min-w-[800px]">
          {/* Sticky flat header aligned strictly to the 16px (px-4) guideline */}
          <div
            role="row"
            className={cn(
              'sticky top-0 z-10 grid h-9 items-center gap-3 border-b border-[var(--border-whisper)] bg-[var(--surface-sidebar)]/85 px-4 text-[11.5px] font-medium text-[var(--text-tertiary)] backdrop-blur-sm select-none',
              LIST_GRID_COLS
            )}
          >
            <span className="text-center" aria-label="状态">
              状态
            </span>
            <span>编号</span>
            <span>标题</span>
            <span>类型</span>
            <span>优先级</span>
            <span>进度 / 改动</span>
            <span className="text-right">操作</span>
          </div>

          {items.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 px-4 py-16 text-center">
              <p className="text-sm text-[var(--text-secondary)]">
                {hasActiveFilters ? '当前筛选条件下没有匹配的工作项' : '当前视图暂无工作项'}
              </p>
              {hasActiveFilters && (
                <Button variant="soft" size="sm" onClick={onClearFilters}>
                  清除筛选条件
                </Button>
              )}
            </div>
          ) : (
            <div role="rowgroup" className="divide-y divide-[var(--border-whisper)]">
              {items.map((item) => {
                const isLaunching = Boolean(launchingWorkItemIds[item.id])
                const teamRun = teamRunsByWorkItemId[item.id] ?? null
                const stepProgress = getStepProgress(item)
                const changedFiles = parseChangedFiles(item.changedFilesJson)
                const meta = parseWorkItemMeta(item.metaJson)
                const trimmedModuleTag = item.moduleTag.trim()
                const feedback = rowFeedback.get(item.id)
                const statusMeta = WORK_ITEM_STATUSES[item.status]

                const isRunning = !teamRun && (item.status === 'in_progress' || isLaunching)
                const isInReview = !teamRun && !isLaunching && item.status === 'in_review'
                const canLaunch =
                  !teamRun &&
                  !isLaunching &&
                  (item.status === 'planning' ||
                    item.status === 'todo' ||
                    item.status === 'blocked')

                return (
                  <div
                    key={item.id}
                    role="row"
                    onClick={() => onOpenDetail(item.id)}
                    className={cn(
                      // Pure flat row with strict 16px guideline, zero borders/rings/cards, borderless hover & zone feedback
                      'group grid min-h-[44px] cursor-pointer items-center gap-3 px-4 py-2 transition-[background-color] duration-120 hover:bg-[var(--surface-hover)]',
                      LIST_GRID_COLS,
                      feedback.className
                    )}
                  >
                    {/* Col 1: Clickable Status Glyph quick-status DropdownMenu */}
                    <div
                      className="flex items-center justify-center"
                      onClick={stopRowClick}
                    >
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          render={
                            <button
                              type="button"
                              aria-label={`修改 ${item.code} 状态（当前：${statusMeta.label}）`}
                              title={statusMeta.label}
                              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md transition-colors duration-120 hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] data-[popup-open]:bg-[var(--surface-active)]"
                            >
                              <StatusGlyph status={item.status} animated={isRunning} />
                            </button>
                          }
                        />
                        <DropdownMenuContent side="bottom" align="start">
                          {WORK_ITEM_STATUS_ORDER.map((status) => {
                            const optMeta = WORK_ITEM_STATUSES[status]
                            const isCurrent = item.status === status
                            return (
                              <DropdownMenuItem
                                key={status}
                                onClick={() => handleQuickStatusChange(item, status)}
                              >
                                <StatusGlyph status={status} />
                                <span className="flex-1 truncate">{optMeta.label}</span>
                                {isCurrent && (
                                  <Check className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                                )}
                              </DropdownMenuItem>
                            )
                          })}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>

                    {/* Col 2: Code */}
                    <div className="truncate font-mono text-xs text-[var(--text-tertiary)]">
                      {item.code}
                    </div>

                    {/* Col 3: Title + /team badge + Module Tag + Blocked / Orphaned subtle badge */}
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-[13.5px] font-medium text-[var(--text-primary)]">
                        {item.title}
                      </span>
                      {teamRun && (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-violet-500/12 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-violet-700 dark:bg-violet-500/20 dark:text-violet-300">
                          <Users className="size-2.5" />
                          /team
                        </span>
                      )}
                      {trimmedModuleTag.length > 0 && (
                        <span className="max-w-[112px] shrink-0 truncate rounded-md bg-[var(--surface-pill)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
                          {trimmedModuleTag}
                        </span>
                      )}
                      {item.status === 'blocked' && (
                        <span className="shrink-0 rounded-md bg-rose-500/[0.08] px-1.5 py-0.5 text-[11px] font-medium text-rose-600 dark:bg-rose-500/[0.14] dark:text-rose-400">
                          已阻塞
                        </span>
                      )}
                      {meta.orphaned && (
                        <span className="shrink-0 rounded-md bg-amber-500/[0.08] px-1.5 py-0.5 text-[11px] text-amber-600 dark:bg-amber-500/[0.14] dark:text-amber-400">
                          文档已移除
                        </span>
                      )}
                      {(unmetDepsByItemId?.[item.id]?.length ?? 0) > 0 && (
                        <span className="shrink-0 rounded-md bg-amber-500/[0.1] px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-amber-700 dark:bg-amber-500/[0.18] dark:text-amber-300">
                          前置: {(unmetDepsByItemId?.[item.id] ?? []).join(', ')}
                        </span>
                      )}
                      {(meta.smokeAcs?.length ?? 0) > 0 && (
                        <span className="shrink-0 rounded-md bg-[var(--surface-pill)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
                          {meta.smokeAcs?.length} AC
                        </span>
                      )}
                      {meta.planPreflightAt && (
                        <span className="shrink-0 rounded-md bg-sky-500/[0.1] px-1.5 py-0.5 text-[10.5px] font-medium text-sky-700 dark:bg-sky-500/[0.18] dark:text-sky-300">
                          已预检
                        </span>
                      )}
                    </div>

                    {/* Col 4: Kind */}
                    <div>
                      <KindBadge kind={item.kind} />
                    </div>

                    {/* Col 5: Priority */}
                    <div>
                      <PriorityGlyph priority={item.priority} showLabel />
                    </div>

                    {/* Col 6: Step Progress / Diff Count */}
                    <div className="flex items-center gap-2 text-xs">
                      {stepProgress.total > 0 && (
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 tabular-nums',
                            stepProgress.done === stepProgress.total
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-[var(--text-secondary)]'
                          )}
                        >
                          <CheckSquare className="size-3 shrink-0" strokeWidth={1.75} />
                          <span>
                            {stepProgress.done}/{stepProgress.total}
                          </span>
                        </span>
                      )}

                      {changedFiles.length > 0 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            host.openRightDrawer('git', changedFiles[0]?.path)
                          }}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-[var(--surface-pill)] px-1.5 py-0.5 text-[11.5px] text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                        >
                          <FileDiff className="size-3 shrink-0" strokeWidth={1.75} />
                          <span className="tabular-nums">{changedFiles.length} 文件</span>
                        </button>
                      )}

                      {stepProgress.total === 0 && changedFiles.length === 0 && (
                        <span className="text-[var(--text-tertiary)]">—</span>
                      )}
                    </div>

                    {/* Col 7: Quick Action + Opacity-only Hover Menu */}
                    <div
                      className="flex items-center justify-end gap-1"
                      onClick={stopRowClick}
                    >
                      {teamRun && (
                        <button
                          type="button"
                          onClick={() =>
                            onOpenTeamRun(
                              teamRun.id,
                              teamRun.status === 'awaiting_approval' ||
                                teamRun.status === 'awaiting_manual' ||
                                teamRun.status === 'awaiting_run' ||
                                teamRun.status === 'failed'
                                ? 'plan'
                                : teamRun.status === 'completed'
                                  ? 'delivery'
                                  : 'board'
                            )
                          }
                          className={cn(
                            'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                            teamRun.status === 'awaiting_approval' ||
                              teamRun.status === 'awaiting_manual'
                              ? 'bg-amber-500/[0.14] text-amber-800 hover:bg-amber-500/[0.22] dark:bg-amber-500/[0.22] dark:text-amber-200'
                              : teamRun.status === 'failed'
                                ? 'bg-rose-500/[0.1] text-rose-700 hover:bg-rose-500/[0.16] dark:bg-rose-500/[0.18] dark:text-rose-300'
                                : 'bg-violet-500/[0.1] text-violet-700 hover:bg-violet-500/[0.16] dark:bg-violet-500/[0.18] dark:text-violet-300'
                          )}
                        >
                          {teamRun.status === 'awaiting_approval' ||
                          teamRun.status === 'awaiting_manual' ? (
                            <ShieldAlert className="size-3.5 shrink-0" />
                          ) : teamRun.status === 'running' || teamRun.status === 'planning' ? (
                            <Loader2 className="size-3 shrink-0 animate-spin" />
                          ) : (
                            <Users className="size-3 shrink-0" />
                          )}
                          <span>
                            {teamRun.status === 'awaiting_approval'
                              ? '待授权'
                              : teamRun.status === 'awaiting_manual'
                                ? '待手动'
                                : teamRun.status === 'awaiting_run'
                                  ? '启动 /team'
                                  : teamRun.status === 'completed'
                                    ? '交付详情'
                                    : '实时详情'}
                          </span>
                        </button>
                      )}

                      {isRunning && (
                        <button
                          type="button"
                          onClick={() => openWorkItemCopilot(item, host)}
                          className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-500/[0.08] px-2 text-xs font-medium text-emerald-700 transition-colors duration-120 hover:bg-emerald-500/[0.14] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] dark:bg-emerald-500/[0.14] dark:text-emerald-300 dark:hover:bg-emerald-500/[0.2]"
                        >
                          <span className="relative flex size-2 shrink-0">
                            <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75 motion-safe:animate-ping" />
                            <span className="relative inline-flex size-2 rounded-full bg-emerald-500" />
                          </span>
                          <span>查看执行</span>
                        </button>
                      )}

                      {isInReview && (
                        <button
                          type="button"
                          onClick={() => host.openRightDrawer('git', changedFiles[0]?.path)}
                          className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg bg-violet-500/[0.08] px-2 text-xs font-medium text-violet-700 transition-colors duration-120 hover:bg-violet-500/[0.14] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] dark:bg-violet-500/[0.14] dark:text-violet-300 dark:hover:bg-violet-500/[0.2]"
                        >
                          <FileDiff className="size-3 shrink-0" strokeWidth={1.75} />
                          <span>Diff 验收</span>
                        </button>
                      )}

                      {canLaunch && (
                        <button
                          type="button"
                          onClick={() => onLaunchAgent(item)}
                          className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg bg-[var(--surface-pill)] px-2 text-xs font-medium text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                        >
                          <Play className="size-3 shrink-0" strokeWidth={1.9} />
                          <span>交给 Agent</span>
                        </button>
                      )}

                      {!teamRun && item.status === 'done' && (
                        <button
                          type="button"
                          onClick={() => onOpenDetail(item.id)}
                          className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 text-xs font-medium text-[var(--text-tertiary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                        >
                          <span>详情</span>
                        </button>
                      )}

                      <div className="pointer-events-none opacity-0 transition-opacity duration-120 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 group-has-[[data-popup-open]]:pointer-events-auto group-has-[[data-popup-open]]:opacity-100">
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            render={
                              <button
                                type="button"
                                aria-label={`更多操作 ${item.code}`}
                                className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-[var(--text-tertiary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] data-[popup-open]:bg-[var(--surface-active)] data-[popup-open]:text-[var(--text-primary)]"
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
                            {teamRun ? (
                              <DropdownMenuItem onClick={() => onOpenTeamRun(teamRun.id, 'board')}>
                                <Users className="size-3.5 text-violet-600 dark:text-violet-400" />
                                打开 /team 实时协同板
                              </DropdownMenuItem>
                            ) : item.status !== 'done' ? (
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
                                  const optMeta = WORK_ITEM_STATUSES[status]
                                  const isCurrent = item.status === status
                                  return (
                                    <DropdownMenuItem
                                      key={status}
                                      onClick={() => handleQuickStatusChange(item, status)}
                                    >
                                      <StatusGlyph status={status} />
                                      <span className="flex-1 truncate">{optMeta.label}</span>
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
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
