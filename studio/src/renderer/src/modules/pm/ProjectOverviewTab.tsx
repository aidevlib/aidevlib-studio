import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  Bot,
  Calendar,
  ChevronRight,
  Clock,
  FileDiff,
  Flag,
  GitCommitHorizontal,
  Loader2,
  Pencil,
  Play,
  Plus,
  Trash2,
  User,
  Users
} from 'lucide-react'
import type {
  MilestoneStatus,
  ProjectMilestoneRecord,
  ProjectRecord,
  ProjectRoleRecord,
  SpecPackageRecord,
  WorkItemKind
} from '@aidevlib/agent-chat-engine'
import { usePmStore } from '@/store/pm-store'
import { useTeamStore } from '@/store/team-store'
import { useWorkbenchStore } from '@/store/workbench-store'
import { PROVIDER_DISPLAY_NAMES, ProviderIcon } from '@/components/icons/ProviderIcons'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTab } from '@/components/ui/tabs'
import { showToast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'
import {
  formatDurationShort,
  formatShortDateTime,
  formatShortModel,
  TEAM_RUN_STATUS_META,
  WORK_ITEM_KIND_TEAM_META
} from '@/modules/team/team-constants'
import { RoleAvatar } from './RoleAvatar'
import {
  MILESTONE_STATUS_META,
  SPEC_STAGE_META,
  formatDateShort,
  formatRelativeTimeShort
} from './pm-constants'

export interface ProjectOverviewTabProps {
  scopeProjectId: string | null
  projects: readonly ProjectRecord[]
  onSelectProjectScope: (projectId: string) => void
  onOpenTab: (tab: 'overview' | 'specs' | 'roles' | 'bots', projectId?: string | null) => void
  onOpenKanban: (projectId: string) => void
  onCreateMilestone: () => void
  onEditMilestone: (milestone: ProjectMilestoneRecord) => void
  onCreateSpec: () => void
  onSelectSpecAndOpen: (specId: string) => void
  onStartTeamChat?: (prefillPrompt?: string) => void
}

function computeMilestoneProgress(
  milestone: ProjectMilestoneRecord,
  specs: readonly SpecPackageRecord[]
): { percent: number; sourceLabel: string } {
  if (milestone.progressOverride !== null && milestone.progressOverride !== undefined) {
    return { percent: Math.max(0, Math.min(100, milestone.progressOverride)), sourceLabel: '手动' }
  }
  if (milestone.status === 'completed' || milestone.status === 'archived') {
    return { percent: 100, sourceLabel: '已完成' }
  }
  const linkedSpecs = specs.filter((sp) => sp.milestoneId === milestone.id)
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
    return { percent: avg, sourceLabel: `${linkedSpecs.length} 需求` }
  }
  return {
    percent: milestone.status === 'active' ? 25 : milestone.status === 'at_risk' ? 40 : 0,
    sourceLabel: '状态估算'
  }
}

export function ProjectOverviewTab({
  scopeProjectId,
  onOpenTab,
  onCreateMilestone,
  onEditMilestone,
  onCreateSpec,
  onSelectSpecAndOpen,
  onStartTeamChat
}: ProjectOverviewTabProps): React.JSX.Element {
  const milestones = usePmStore((s) => s.milestones)
  const roles = usePmStore((s) => s.roles)
  const specPackages = usePmStore((s) => s.specPackages)
  const loadingProject = usePmStore((s) => s.loadingProject)
  const deleteMilestone = usePmStore((s) => s.deleteMilestone)

  const preferencesByProject = useWorkbenchStore((s) => s.preferencesByProject)
  const settings = useWorkbenchStore((s) => s.settings)

  const teamRunsById = useTeamStore((s) => s.runsById)
  const roleConfigsByProject = useTeamStore((s) => s.roleConfigsByProject)
  const changeLogsByProject = useTeamStore((s) => s.changeLogsByProject)
  const loadProjectTeamData = useTeamStore((s) => s.loadProjectTeamData)
  const openTeamRunDetail = useTeamStore((s) => s.openTeamRunDetail)

  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'at_risk' | 'completed'>(
    'all'
  )
  const [changelogKindFilter, setChangelogKindFilter] = useState<'all' | WorkItemKind>('all')
  const [nowTs] = useState(() => Date.now())

  useEffect(() => {
    if (scopeProjectId) {
      void loadProjectTeamData(scopeProjectId)
    }
  }, [scopeProjectId, loadProjectTeamData])

  const roleById = useMemo(() => {
    const map = new Map<string, ProjectRoleRecord>()
    for (const role of roles) map.set(role.id, role)
    return map
  }, [roles])

  const teamConfigByKey = useMemo(() => {
    const configs = scopeProjectId ? (roleConfigsByProject[scopeProjectId] ?? []) : []
    return new Map(configs.map((c) => [c.roleKey, c]))
  }, [roleConfigsByProject, scopeProjectId])

  const enabledRoles = useMemo(() => roles.filter((r) => r.enabled), [roles])

  const filteredMilestones = useMemo(() => {
    if (statusFilter === 'all') return milestones
    if (statusFilter === 'active') {
      return milestones.filter((m) => m.status === 'active' || m.status === 'planned')
    }
    if (statusFilter === 'at_risk') {
      return milestones.filter((m) => m.status === 'at_risk')
    }
    return milestones.filter((m) => m.status === 'completed' || m.status === 'archived')
  }, [milestones, statusFilter])

  const projectChangeLogs = useMemo(
    () => (scopeProjectId ? (changeLogsByProject[scopeProjectId] ?? []) : []),
    [changeLogsByProject, scopeProjectId]
  )

  const scopedChangeLogs = useMemo(() => {
    if (changelogKindFilter === 'all') return projectChangeLogs
    return projectChangeLogs.filter((entry) => entry.kind === changelogKindFilter)
  }, [changelogKindFilter, projectChangeLogs])

  const changelogCounts = useMemo(
    () => ({
      all: projectChangeLogs.length,
      bug: projectChangeLogs.filter((e) => e.kind === 'bug').length,
      feature: projectChangeLogs.filter((e) => e.kind === 'feature').length,
      task: projectChangeLogs.filter((e) => e.kind === 'task').length
    }),
    [projectChangeLogs]
  )

  const activeTeamRuns = useMemo(() => {
    if (!scopeProjectId) return []
    return Object.values(teamRunsById)
      .filter((run) => {
        if (run.projectId !== scopeProjectId) return false
        return (
          run.status === 'planning' ||
          run.status === 'awaiting_run' ||
          run.status === 'running' ||
          run.status === 'awaiting_approval' ||
          run.status === 'awaiting_manual'
        )
      })
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }, [scopeProjectId, teamRunsById])

  const handleQuickDeleteMilestone = async (
    e: React.MouseEvent,
    milestone: ProjectMilestoneRecord
  ): Promise<void> => {
    e.stopPropagation()
    try {
      await deleteMilestone(milestone.id)
      showToast(`已删除里程碑 ${milestone.code}`, 'info')
    } catch (err) {
      showToast(err instanceof Error ? err.message : '删除失败', 'error')
    }
  }

  const projectPref = scopeProjectId ? preferencesByProject[scopeProjectId] : undefined

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--surface-canvas)]">
      <div
        className={cn(
          'thin-scroll min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable] transition-opacity duration-150',
          loadingProject && 'opacity-60'
        )}
      >
        <div className="mx-auto w-full max-w-[1040px] space-y-7 px-6 py-6">
          {/* 1. Primary Focus: Active /team Plans & Project Delivery / Change Log Timeline */}
          <section>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  研发变更与交付时间轴
                </h2>
                {changelogCounts.all > 0 && (
                  <div className="thin-scroll -m-1 overflow-x-auto p-1">
                    <Tabs
                      value={changelogKindFilter}
                      onValueChange={(val) => {
                        if (val === 'all' || val === 'bug' || val === 'feature' || val === 'task') {
                          setChangelogKindFilter(val)
                        }
                      }}
                    >
                      <TabsList size="sm" variant="pill">
                        <TabsTab value="all">全部 ({changelogCounts.all})</TabsTab>
                        <TabsTab value="bug">Bug 修复 ({changelogCounts.bug})</TabsTab>
                        <TabsTab value="feature">需求交付 ({changelogCounts.feature})</TabsTab>
                        <TabsTab value="task">任务优化 ({changelogCounts.task})</TabsTab>
                      </TabsList>
                    </Tabs>
                  </div>
                )}
              </div>

              <span className="text-[11px] text-[var(--text-tertiary)]">
                <code className="font-mono">/team</code> 验收完成后自动沉淀时间、模型与代码改动
              </span>
            </div>

            {/* Active / awaiting-run /team plans */}
            {activeTeamRuns.length > 0 && (
              <div className="mb-3 divide-y divide-[var(--border-whisper)] border-t border-b border-[var(--border-whisper)] bg-blue-500/[0.04] dark:bg-blue-500/[0.08]">
                {activeTeamRuns.map((run) => {
                  const stMeta = TEAM_RUN_STATUS_META[run.status]
                  const kindMeta = WORK_ITEM_KIND_TEAM_META[run.kind]
                  const enabled = run.steps.filter((s) => s.enabled)
                  const done = enabled.filter((s) => s.status === 'completed').length
                  return (
                    <button
                      key={run.id}
                      type="button"
                      onClick={() => openTeamRunDetail(run.id, 'plan')}
                      className="flex w-full cursor-pointer items-center gap-3 px-2.5 py-2.5 text-left transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                    >
                      <span className="rounded bg-[var(--surface-pill)] px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-[var(--text-primary)]">
                        /team
                      </span>
                      <span
                        className={cn(
                          'rounded px-1.5 py-0.5 text-[10.5px] font-medium',
                          kindMeta.pillClass
                        )}
                      >
                        {kindMeta.label}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--text-primary)]">
                        {run.title}
                      </span>
                      <span
                        className={cn(
                          'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium',
                          stMeta.pillClass
                        )}
                      >
                        {(run.status === 'planning' || run.status === 'running') && (
                          <Loader2 className="size-3 animate-spin" />
                        )}
                        {stMeta.label}
                      </span>
                      {enabled.length > 0 && (
                        <span className="font-mono text-[11px] tabular-nums text-[var(--text-tertiary)]">
                          {done}/{enabled.length}
                        </span>
                      )}
                      <ChevronRight className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
                    </button>
                  )
                })}
              </div>
            )}

            {scopedChangeLogs.length === 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-b border-[var(--border-whisper)] py-5">
                <div className="space-y-0.5">
                  <p className="text-xs font-medium text-[var(--text-primary)]">
                    {changelogCounts.all === 0
                      ? '尚无已交付的 /team 研发变更记录'
                      : '该分类下暂无变更记录'}
                  </p>
                  <p className="text-xs text-[var(--text-tertiary)]">
                    在对话中输入 <code className="font-mono">/team 需求或 Bug 描述</code>，规划并启动执行后自动归档至此。
                  </p>
                </div>
                {onStartTeamChat && changelogCounts.all === 0 && (
                  <Button variant="soft" size="sm" onClick={() => onStartTeamChat()}>
                    <Play className="size-3.5 fill-current" />
                    <span>发起首个 /team 协同</span>
                  </Button>
                )}
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-whisper)] border-t border-b border-[var(--border-whisper)]">
                {scopedChangeLogs.map((entry) => {
                  const kindMeta = WORK_ITEM_KIND_TEAM_META[entry.kind]
                  const totalAdd = entry.changedFiles.reduce((acc, f) => acc + f.additions, 0)
                  const totalDel = entry.changedFiles.reduce((acc, f) => acc + f.deletions, 0)
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => {
                        if (entry.runId) openTeamRunDetail(entry.runId, 'delivery')
                      }}
                      className="group flex w-full cursor-pointer items-start gap-3 px-2 py-3 text-left transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                    >
                      <span className="mt-0.5 w-[92px] shrink-0 font-mono text-[11px] tabular-nums text-[var(--text-tertiary)]">
                        {formatShortDateTime(entry.completedAt)}
                      </span>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={cn(
                              'rounded px-1.5 py-0.5 text-[10.5px] font-medium',
                              kindMeta.pillClass
                            )}
                          >
                            {kindMeta.label}
                          </span>
                          <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                            {entry.title}
                          </span>
                        </div>
                        {entry.summary && (
                          <p className="line-clamp-1 text-xs text-[var(--text-secondary)]">
                            {entry.summary}
                          </p>
                        )}
                        <div className="flex flex-wrap items-center gap-1.5">
                          {entry.rolesUsed.map((r, idx) => (
                            <span
                              key={`${r.roleKey}-${idx}`}
                              className="inline-flex items-center gap-1 rounded bg-[var(--surface-pill)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-secondary)]"
                            >
                              <ProviderIcon provider={r.provider} className="size-2.5 shrink-0" />
                              <span>
                                {r.roleName} · {PROVIDER_DISPLAY_NAMES[r.provider]}
                                {r.modelId ? ` (${formatShortModel(r.modelId)})` : ''}
                              </span>
                            </span>
                          ))}
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-col items-end gap-1 text-[11px] tabular-nums text-[var(--text-tertiary)]">
                        {entry.changedFiles.length > 0 && (
                          <span className="inline-flex items-center gap-1 font-mono">
                            <FileDiff className="size-3" />
                            <span>{entry.changedFiles.length} 文件</span>
                            <span className="text-emerald-600 dark:text-emerald-400">
                              +{totalAdd}
                            </span>
                            <span className="text-rose-600 dark:text-rose-400">-{totalDel}</span>
                          </span>
                        )}
                        <span className="inline-flex items-center gap-2">
                          {entry.commitHash && (
                            <span className="inline-flex items-center gap-0.5 font-mono">
                              <GitCommitHorizontal className="size-3" />
                              {entry.commitHash.slice(0, 7)}
                            </span>
                          )}
                          <span className="inline-flex items-center gap-0.5">
                            <Clock className="size-3" />
                            {formatDurationShort(entry.durationMs)}
                          </span>
                          <ChevronRight className="size-3.5 text-[var(--text-tertiary)] transition-transform group-hover:translate-x-0.5" />
                        </span>
                      </div>
                    </button>
                  )
                })}
              </div>
            )}
          </section>

          {/* 2. Current Project AI Team Roster Preview Strip */}
          <section>
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  当前项目 AI 团队
                </h3>
                <span className="text-xs tabular-nums text-[var(--text-tertiary)]">
                  {enabledRoles.length} 位成员启用
                </span>
              </div>
              <Button variant="ghost" size="sm" onClick={() => onOpenTab('roles')}>
                <Users className="size-3.5" />
                <span>管理角色与模型</span>
                <ChevronRight className="size-3.5" />
              </Button>
            </div>

            {enabledRoles.length === 0 ? (
              <div className="flex items-center justify-between gap-3 border-t border-b border-[var(--border-whisper)] py-3.5 text-xs text-[var(--text-tertiary)]">
                <span>
                  尚未配置团队角色，点击右侧快速组建 <code className="font-mono">/team</code> 多角色阵容。
                </span>
                <Button variant="soft" size="sm" onClick={() => onOpenTab('roles')}>
                  去配置角色
                </Button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2 border-t border-b border-[var(--border-whisper)] py-3">
                {enabledRoles.map((role) => {
                  const cfg = teamConfigByKey.get(role.roleKey)
                  const effProvider =
                    role.provider ?? projectPref?.provider ?? settings.defaultProvider
                  return (
                    <button
                      key={role.id}
                      type="button"
                      onClick={() => onOpenTab('roles')}
                      className="inline-flex cursor-pointer items-center gap-2 rounded-full bg-[var(--surface-pill)]/75 py-1 pr-3 pl-1 text-xs transition-colors hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                    >
                      <RoleAvatar
                        roleKey={role.roleKey}
                        name={role.name}
                        teamSlot={cfg?.teamSlot}
                        assigneeType={role.assigneeType}
                        size="sm"
                      />
                      <span className="font-medium text-[var(--text-primary)]">{role.name}</span>
                      {role.assigneeType === 'bot' ? (
                        <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-tertiary)]">
                          <ProviderIcon provider={effProvider} className="size-3 shrink-0" />
                          <span className="max-w-[110px] truncate">
                            {role.modelId
                              ? formatShortModel(role.modelId)
                              : PROVIDER_DISPLAY_NAMES[effProvider]}
                          </span>
                        </span>
                      ) : (
                        <span className="text-[11px] text-[var(--text-tertiary)]">真人审核</span>
                      )}
                    </button>
                  )
                })}
              </div>
            )}
          </section>

          {/* 3. Milestones & Sprints (Compact 1-row when empty; full list when populated; ONE CTA only) */}
          <section>
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2.5">
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  里程碑与迭代
                </h3>
                {milestones.length > 0 && (
                  <div className="thin-scroll -m-1 overflow-x-auto p-1">
                    <Tabs
                      value={statusFilter}
                      onValueChange={(value) => {
                        if (
                          value === 'all' ||
                          value === 'active' ||
                          value === 'at_risk' ||
                          value === 'completed'
                        ) {
                          setStatusFilter(value)
                        }
                      }}
                    >
                      <TabsList size="sm" variant="pill">
                        <TabsTab value="all">全部 ({milestones.length})</TabsTab>
                        <TabsTab value="active">
                          进行/规划 (
                          {
                            milestones.filter(
                              (m) => m.status === 'active' || m.status === 'planned'
                            ).length
                          }
                          )
                        </TabsTab>
                        <TabsTab value="at_risk">
                          有风险 ({milestones.filter((m) => m.status === 'at_risk').length})
                        </TabsTab>
                        <TabsTab value="completed">
                          已完成 (
                          {
                            milestones.filter(
                              (m) => m.status === 'completed' || m.status === 'archived'
                            ).length
                          }
                          )
                        </TabsTab>
                      </TabsList>
                    </Tabs>
                  </div>
                )}
              </div>

              <Button variant="ghost" size="sm" onClick={onCreateMilestone}>
                <Plus className="size-3.5" />
                <span>新建里程碑</span>
              </Button>
            </div>

            {filteredMilestones.length === 0 ? (
              <div className="flex items-center gap-2 border-t border-b border-[var(--border-whisper)] py-3.5 text-xs text-[var(--text-tertiary)]">
                <Flag className="size-3.5 shrink-0" />
                <span>
                  {milestones.length === 0
                    ? '暂无里程碑排期，需要做版本/迭代管理时点击右上角「新建里程碑」。'
                    : '该筛选条件下暂无里程碑。'}
                </span>
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-whisper)] border-t border-b border-[var(--border-whisper)]">
                {filteredMilestones.map((ms) => {
                  const meta = MILESTONE_STATUS_META[ms.status as MilestoneStatus]
                  const progress = computeMilestoneProgress(ms, specPackages)
                  const ownerRole = ms.ownerRoleId ? roleById.get(ms.ownerRoleId) : null
                  const isOverdue =
                    ms.targetDate !== null &&
                    ms.targetDate < nowTs &&
                    ms.status !== 'completed' &&
                    ms.status !== 'archived'

                  return (
                    <div
                      key={ms.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => onEditMilestone(ms)}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.keyCode === 229) return
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          onEditMilestone(ms)
                        }
                      }}
                      className="group flex cursor-pointer items-center gap-4 px-2 py-3 transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-3">
                        <span className="mt-0.5 shrink-0 font-mono text-[11.5px] font-medium text-[var(--text-tertiary)]">
                          {ms.code}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate text-[13.5px] font-medium text-[var(--text-primary)]">
                              {ms.title}
                            </span>
                            <span
                              className={cn(
                                'inline-flex h-5 items-center gap-1 rounded-full px-2 text-[11px] font-medium',
                                meta.pillClass
                              )}
                            >
                              <span className={cn('size-1.5 rounded-full', meta.dotClass)} />
                              {meta.label}
                            </span>
                            {ownerRole && (
                              <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-tertiary)]">
                                {ownerRole.assigneeType === 'bot' ? (
                                  <Bot className="size-3" />
                                ) : (
                                  <User className="size-3" />
                                )}
                                {ownerRole.name}
                              </span>
                            )}
                          </div>
                          {ms.goal && (
                            <p className="mt-0.5 line-clamp-1 text-xs text-[var(--text-secondary)]">
                              {ms.goal}
                            </p>
                          )}
                        </div>
                      </div>

                      <div
                        className={cn(
                          'flex w-[112px] shrink-0 items-center gap-1.5 text-xs tabular-nums',
                          isOverdue
                            ? 'font-medium text-rose-600 dark:text-rose-400'
                            : 'text-[var(--text-secondary)]'
                        )}
                      >
                        {isOverdue ? (
                          <AlertTriangle className="size-3.5 shrink-0" />
                        ) : (
                          <Calendar className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
                        )}
                        <span>{formatDateShort(ms.targetDate)}</span>
                      </div>

                      <div className="w-[140px] shrink-0">
                        <div className="flex items-center justify-between text-[11px] tabular-nums">
                          <span className="font-medium text-[var(--text-primary)]">
                            {progress.percent}%
                          </span>
                          <span className="text-[var(--text-tertiary)]">
                            {progress.sourceLabel}
                          </span>
                        </div>
                        <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-pill)]">
                          <div
                            className={cn(
                              'h-full rounded-full transition-[width] duration-300',
                              ms.status === 'at_risk'
                                ? 'bg-amber-500'
                                : ms.status === 'completed' || progress.percent >= 100
                                  ? 'bg-emerald-500'
                                  : 'bg-[var(--primary-bg)]'
                            )}
                            style={{ width: `${progress.percent}%` }}
                          />
                        </div>
                      </div>

                      <div className="flex w-20 shrink-0 items-center justify-end gap-1">
                        <div className="flex items-center gap-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
                          <button
                            type="button"
                            aria-label={`打开 ${ms.title} 详情`}
                            onClick={(e) => {
                              e.stopPropagation()
                              onEditMilestone(ms)
                            }}
                            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                          >
                            <Pencil className="size-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label={`删除 ${ms.title}`}
                            onClick={(e) => void handleQuickDeleteMilestone(e, ms)}
                            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-rose-500/12 hover:text-rose-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] dark:hover:text-rose-400"
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        </div>
                        <ChevronRight className="size-3.5 shrink-0 text-[var(--text-tertiary)] transition-transform group-hover:translate-x-0.5 group-hover:text-[var(--text-secondary)]" />
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </section>

          {/* 4. Recent Spec Packages (Compact 1-row when empty) */}
          <section>
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  需求规范
                </h3>
                {specPackages.length > 0 && (
                  <span className="text-xs tabular-nums text-[var(--text-tertiary)]">
                    共 {specPackages.length} 项
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1">
                {specPackages.length > 0 && (
                  <Button variant="ghost" size="sm" onClick={() => onOpenTab('specs')}>
                    <span>全部规范</span>
                    <ChevronRight className="size-3.5" />
                  </Button>
                )}
                <Button variant="ghost" size="sm" onClick={onCreateSpec}>
                  <Plus className="size-3.5" />
                  <span>立项新需求</span>
                </Button>
              </div>
            </div>

            {specPackages.length === 0 ? (
              <div className="border-t border-b border-[var(--border-whisper)] py-3.5 text-xs text-[var(--text-tertiary)]">
                尚无规范需求文档，复杂需求可先立项编写 Spec / Plan 再一键派给{' '}
                <code className="font-mono">/team</code> 执行。
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-whisper)] border-t border-b border-[var(--border-whisper)]">
                {specPackages.slice(0, 6).map((sp) => {
                  const stageMeta = SPEC_STAGE_META[sp.stage]
                  return (
                    <button
                      key={sp.id}
                      type="button"
                      onClick={() => onSelectSpecAndOpen(sp.id)}
                      className="flex w-full cursor-pointer items-center gap-3 px-2 py-2.5 text-left transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                    >
                      <span className="w-14 shrink-0 font-mono text-[11.5px] text-[var(--text-tertiary)]">
                        {sp.code}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--text-primary)]">
                        {sp.title}
                      </span>
                      <span
                        className={cn(
                          'inline-flex h-5 shrink-0 items-center rounded-full px-2 text-[11px] font-medium',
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
        </div>
      </div>
    </div>
  )
}
