import { useEffect, useState } from 'react'
import { PreviewCard } from '@base-ui/react/preview-card'
import { ArrowRight, Clock, FileCode2, Terminal } from 'lucide-react'
import type { ThreadRecord } from '@aidevlib/agent-chat-engine'
import type { TeamRoleSlot } from '@shared/ipc-contract'
import { PROVIDER_DISPLAY_NAMES, ProviderIcon } from '@/components/icons/ProviderIcons'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger
} from '@/components/ui/menu'
import { cn } from '@/lib/cn'
import {
  TEAM_ROLE_SLOT_META,
  formatCacheHitRate,
  formatDurationShort,
  formatTokenCount,
  type RoleSessionSummary
} from './team-constants'
import {
  ROLE_ACTIVITY_META,
  formatCompactModelName,
  formatEffortShortLabel,
  formatElapsedShort,
  resolveRoleActivity,
  type RoleActivityPose,
  type ThreadLiveActivity
} from './role-activity'
import { RoleCharacterSprite } from './RoleCharacterSprite'

const SLOT_AVATAR_CONTAINER: Readonly<Record<TeamRoleSlot, string>> = {
  coordinator: 'bg-violet-500/10 dark:bg-violet-500/16',
  implementer: 'bg-blue-500/10 dark:bg-blue-500/16',
  tester: 'bg-emerald-500/10 dark:bg-emerald-500/16',
  reviewer: 'bg-amber-500/10 dark:bg-amber-500/16'
}

export interface RoleAvatarProps {
  teamSlot: TeamRoleSlot
  pose: RoleActivityPose
  dotClass: string
  size?: 'xs' | 'sm' | 'lg'
  className?: string
}

/**
 * Dedicated character/avatar slot for a Team role.
 * Renders the layered RoleCharacterSprite + bottom-right live pose indicator.
 */
export function RoleAvatar({
  teamSlot,
  pose,
  dotClass,
  size = 'sm',
  className
}: RoleAvatarProps): React.JSX.Element {
  const containerBg = SLOT_AVATAR_CONTAINER[teamSlot] ?? SLOT_AVATAR_CONTAINER.implementer
  const sizeClass =
    size === 'xs'
      ? 'size-7 rounded-lg p-0.5'
      : size === 'lg'
        ? 'size-13 rounded-xl p-1'
        : 'size-9 rounded-lg p-0.5'
  const dotSizeClass = size === 'xs' ? 'size-2' : size === 'lg' ? 'size-3' : 'size-2.5'

  return (
    <div
      data-role-slot={teamSlot}
      data-role-pose={pose}
      className={cn(
        'relative flex shrink-0 items-center justify-center border border-[var(--border-whisper)]',
        sizeClass,
        containerBg,
        pose === 'waiting' && 'ring-1 ring-amber-500/45',
        className
      )}
    >
      <RoleCharacterSprite teamSlot={teamSlot} pose={pose} className="size-full" />
      <span
        aria-hidden="true"
        className={cn(
          'absolute -right-0.5 -bottom-0.5 rounded-full ring-2 ring-[var(--surface-elevated)]',
          dotSizeClass,
          dotClass
        )}
      />
    </div>
  )
}

export interface TeamRoleCardItemProps {
  role: RoleSessionSummary
  isCurrentThread: boolean
  isPlanning?: boolean
  primaryThread?: Pick<ThreadRecord, 'provider' | 'modelId' | 'effort'> | null
  liveActivity?: ThreadLiveActivity | null
  onSelectThread: (threadId: string) => void
  onOpenFile?: (filePath: string) => void
  onOpenTerminal?: () => void
  onOpenRunDetail?: () => void
  resolveSubThreadLabel?: (threadId: string, index: number) => string
}

export function TeamRoleCardItem({
  role,
  isCurrentThread,
  isPlanning = false,
  primaryThread,
  liveActivity,
  onSelectThread,
  onOpenFile,
  onOpenTerminal,
  onOpenRunDetail,
  resolveSubThreadLabel
}: TeamRoleCardItemProps): React.JSX.Element {
  const [previewOpen, setPreviewOpen] = useState(false)
  const [nowTick, setNowTick] = useState(() => Date.now())

  const isRunningWithStart = Boolean(
    previewOpen && role.status === 'running' && liveActivity?.startedAt
  )
  useEffect(() => {
    if (!isRunningWithStart) return
    const tick = window.setInterval(() => {
      setNowTick(Date.now())
    }, 1000)
    return () => window.clearInterval(tick)
  }, [isRunningWithStart])

  const provider = role.provider
  const modelId = role.modelId ?? primaryThread?.modelId ?? null
  const effort = role.effort ?? primaryThread?.effort ?? null
  const modelShort = formatCompactModelName(modelId)
  const effortShort = formatEffortShortLabel(effort)
  const providerName = PROVIDER_DISPLAY_NAMES[provider]

  const activity = resolveRoleActivity({
    status: role.status,
    hasAwaitingStep: role.hasAwaitingStep,
    isPlanning,
    liveActivity
  })
  const isWaiting = activity.pose === 'waiting'

  const pct =
    role.latestContextTokens !== null && role.contextWindow && role.contextWindow > 0
      ? Math.min(100, Math.round((role.latestContextTokens / role.contextWindow) * 100))
      : null
  const ctxText =
    role.latestContextTokens === null
      ? null
      : role.latestContextTokens === 0
        ? '已清空'
        : role.contextWindow
          ? `${formatTokenCount(role.latestContextTokens)} / ${formatTokenCount(role.contextWindow)}`
          : formatTokenCount(role.latestContextTokens)

  const engineTitle = `${providerName} · ${modelId ?? '默认模型'}${effortShort ? ` · ${effortShort}` : ''}`
  const cacheRateText = formatCacheHitRate(role.usage)
  const durationText = formatDurationShort(role.totalDurationMs)
  const recentActions = liveActivity?.recentActions ?? []

  const handleActionJump = (): void => {
    setPreviewOpen(false)
    if (role.primaryThreadId) {
      onSelectThread(role.primaryThreadId)
    } else if (onOpenRunDetail) {
      onOpenRunDetail()
    }
  }

  return (
    <div
      className={cn(
        'rounded-lg px-2 py-2 transition-colors',
        isWaiting
          ? 'bg-amber-500/[0.06] ring-1 ring-amber-500/35 dark:bg-amber-500/[0.10]'
          : isCurrentThread
            ? 'bg-[var(--surface-hover)]'
            : 'hover:bg-[var(--surface-hover)]/70'
      )}
    >
      <div className="flex items-start gap-2.5">
        <PreviewCard.Root
          open={previewOpen}
          onOpenChange={(nextOpen) => {
            if (nextOpen) setNowTick(Date.now())
            setPreviewOpen(nextOpen)
          }}
        >
          <PreviewCard.Trigger
            delay={280}
            closeDelay={160}
            render={
              <button
                type="button"
                disabled={!role.primaryThreadId}
                onClick={() => {
                  if (role.primaryThreadId) {
                    setPreviewOpen(false)
                    onSelectThread(role.primaryThreadId)
                  }
                }}
                className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 text-left disabled:cursor-default"
              >
                <RoleAvatar
                  teamSlot={role.teamSlot}
                  pose={activity.pose}
                  dotClass={activity.dotClass}
                />

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                      {role.roleName}
                    </span>
                    <span className={cn('shrink-0 text-[10.5px] font-medium', activity.textClass)}>
                      {activity.label}
                    </span>
                  </div>

                  <div
                    title={engineTitle}
                    className="mt-1 flex min-w-0 items-center gap-1 text-[10.5px] text-[var(--text-secondary)]"
                  >
                    <ProviderIcon provider={provider} className="size-3 shrink-0" />
                    <span className="min-w-0 truncate font-mono">{modelShort}</span>
                    {effortShort && (
                      <span className="shrink-0 rounded bg-[var(--surface-pill)] px-1 py-px font-mono text-[9.5px] leading-tight text-[var(--text-tertiary)]">
                        {effortShort}
                      </span>
                    )}
                  </div>
                </div>
              </button>
            }
          />

          <PreviewCard.Portal>
            <PreviewCard.Positioner
              side="left"
              align="start"
              sideOffset={10}
              collisionPadding={{ top: 48, right: 12, bottom: 12, left: 12 }}
              className="z-50"
            >
              <PreviewCard.Popup
                data-overview-popup="true"
                className={cn(
                  'w-[276px] rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-3.5 text-[var(--text-primary)] shadow-[var(--shadow-popover)] backdrop-blur-xl outline-none',
                  'origin-[var(--transform-origin)] transition-[opacity,transform] duration-150 ease-[var(--motion-ease)] data-[starting-style]:scale-[0.97] data-[starting-style]:opacity-0 data-[ending-style]:scale-[0.97] data-[ending-style]:opacity-0'
                )}
              >
                <div className="flex items-start gap-3">
                  <RoleAvatar
                    size="lg"
                    teamSlot={role.teamSlot}
                    pose={activity.pose}
                    dotClass={activity.dotClass}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                        {role.roleName}
                      </span>
                      <span className="shrink-0 rounded bg-[var(--surface-pill)] px-1.5 py-0.5 text-[10px] text-[var(--text-tertiary)]">
                        {TEAM_ROLE_SLOT_META[role.teamSlot].shortLabel}
                      </span>
                    </div>

                    <div className="mt-1 flex items-center gap-2">
                      <span className={cn('text-[11px] font-medium', activity.textClass)}>
                        {activity.label}
                      </span>
                      {role.status === 'running' && liveActivity?.startedAt && (
                        <span className="inline-flex items-center gap-1 font-mono text-[10.5px] tabular-nums text-[var(--text-tertiary)]">
                          <Clock className="size-2.5 shrink-0" />
                          {formatElapsedShort(liveActivity.startedAt, nowTick)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Engine & Telemetry Summary */}
                <div className="mt-3 rounded-xl border border-[var(--border-whisper)] bg-[var(--surface-canvas)]/70 px-2.5 py-2">
                  <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-primary)]">
                    <ProviderIcon provider={provider} className="size-3.5 shrink-0" />
                    <span className="font-medium">{providerName}</span>
                    <span className="text-[var(--text-tertiary)]">·</span>
                    <span className="min-w-0 flex-1 truncate font-mono text-[var(--text-secondary)]">
                      {modelId ?? '默认模型'}
                    </span>
                    {effortShort && (
                      <span className="shrink-0 rounded bg-[var(--surface-pill)] px-1.5 py-px font-mono text-[10px] text-[var(--text-secondary)]">
                        {effortShort}
                      </span>
                    )}
                  </div>

                  <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 border-t border-[var(--border-whisper)] pt-1.5 font-mono text-[10.5px] tabular-nums">
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[var(--text-tertiary)]">用量</span>
                      <span className="text-[var(--text-primary)]">
                        {role.usage.totalTokens > 0
                          ? `${formatTokenCount(role.usage.totalTokens)} tok`
                          : '—'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[var(--text-tertiary)]">耗时</span>
                      <span className="text-[var(--text-primary)]">{durationText}</span>
                    </div>
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[var(--text-tertiary)]">步骤</span>
                      <span className="text-[var(--text-primary)]">
                        {role.totalStepCount > 0
                          ? `${role.completedStepCount}/${role.totalStepCount}`
                          : '—'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[var(--text-tertiary)]">缓存</span>
                      <span className="text-emerald-600 dark:text-emerald-400">
                        {cacheRateText ?? '—'}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Recent Action Trail */}
                {recentActions.length > 0 && (
                  <div className="mt-2.5">
                    <div className="mb-1 text-[10.5px] font-medium text-[var(--text-tertiary)]">
                      近期动态
                    </div>
                    <div className="space-y-1">
                      {recentActions.map((act, idx) => {
                        const meta = ROLE_ACTIVITY_META[act.pose]
                        const canOpenActFile = Boolean(act.filePath && onOpenFile)
                        return (
                          <div
                            key={`${act.pose}-${act.at}-${idx}`}
                            className="flex items-center justify-between gap-2 text-[11px]"
                          >
                            <span className={cn('shrink-0 font-medium', meta.textClass)}>
                              {meta.label}
                            </span>
                            {canOpenActFile && act.filePath ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setPreviewOpen(false)
                                  onOpenFile?.(act.filePath!)
                                }}
                                className="min-w-0 cursor-pointer truncate font-mono text-[10.5px] text-[var(--text-secondary)] underline decoration-[var(--border-subtle)] underline-offset-2 hover:text-[var(--text-primary)]"
                              >
                                {act.detail ?? act.filePath}
                              </button>
                            ) : (
                              <span className="min-w-0 truncate font-mono text-[10.5px] text-[var(--text-tertiary)]">
                                {act.detail ?? '—'}
                              </span>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )}

                {/* Footer quick actions */}
                {(role.primaryThreadId || onOpenRunDetail) && (
                  <div className="mt-3 flex items-center justify-end gap-1.5 border-t border-[var(--border-whisper)] pt-2">
                    {onOpenRunDetail && (
                      <button
                        type="button"
                        onClick={() => {
                          setPreviewOpen(false)
                          onOpenRunDetail()
                        }}
                        className="cursor-pointer rounded-md px-2 py-1 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                      >
                        协同详情
                      </button>
                    )}
                    {role.primaryThreadId && (
                      <button
                        type="button"
                        onClick={handleActionJump}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-[var(--surface-pill)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-active)]"
                      >
                        <span>进入对话</span>
                        <ArrowRight className="size-3" />
                      </button>
                    )}
                  </div>
                )}
              </PreviewCard.Popup>
            </PreviewCard.Positioner>
          </PreviewCard.Portal>
        </PreviewCard.Root>

        <div className="flex shrink-0 flex-col items-end gap-1">
          <div className="flex items-center gap-1">
            {isWaiting && (role.primaryThreadId || onOpenRunDetail) && (
              <button
                type="button"
                onClick={handleActionJump}
                className="cursor-pointer rounded bg-amber-500/18 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 transition-colors hover:bg-amber-500/28 dark:text-amber-300"
              >
                去处理
              </button>
            )}
            {role.totalStepCount > 0 && (
              <span className="font-mono text-[10.5px] tabular-nums text-[var(--text-tertiary)]">
                {role.completedStepCount}/{role.totalStepCount}
              </span>
            )}
            {role.extraThreadIds.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <button
                      type="button"
                      className="cursor-pointer rounded bg-[var(--surface-pill)] px-1 py-0.5 font-mono text-[10px] text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                    >
                      +{role.extraThreadIds.length}
                    </button>
                  }
                />
                <DropdownMenuContent side="left" align="start">
                  <DropdownMenuLabel>{role.roleName} 子对话</DropdownMenuLabel>
                  {role.extraThreadIds.map((tid, idx) => {
                    const label = resolveSubThreadLabel
                      ? resolveSubThreadLabel(tid, idx)
                      : `子对话 #${idx + 1}`
                    return (
                      <DropdownMenuItem
                        key={tid}
                        className="max-w-[220px]"
                        onClick={() => onSelectThread(tid)}
                      >
                        <span className="truncate" title={label}>
                          {label}
                        </span>
                      </DropdownMenuItem>
                    )
                  })}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>

          <span className="font-mono text-[10.5px] tabular-nums text-[var(--text-tertiary)]">
            {role.usage.totalTokens > 0 ? `${formatTokenCount(role.usage.totalTokens)} tok` : '待触发'}
          </span>
        </div>
      </div>

      {/* Live clickable file / command target line */}
      {role.status === 'running' && activity.detail && (
        <div className="mt-1 pl-[46px]">
          {activity.filePath && onOpenFile ? (
            <button
              type="button"
              title={`点击预览：${activity.filePath}`}
              onClick={() => onOpenFile(activity.filePath!)}
              className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded px-1 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              <FileCode2 className="size-3 shrink-0 text-[var(--text-tertiary)]" />
              <span className="truncate">{activity.detail}</span>
            </button>
          ) : activity.command && onOpenTerminal ? (
            <button
              type="button"
              title={`点击查看终端：${activity.command}`}
              onClick={onOpenTerminal}
              className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded px-1 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              <Terminal className="size-3 shrink-0 text-[var(--text-tertiary)]" />
              <span className="truncate">{activity.detail}</span>
            </button>
          ) : (
            <div className="truncate font-mono text-[10.5px] text-[var(--text-tertiary)]">
              {activity.detail}
            </div>
          )}
        </div>
      )}

      {ctxText !== null && (
        <div className="mt-1.5 pl-[46px]">
          {pct !== null && (
            <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--surface-pill)]">
              <div
                className={cn(
                  'h-full rounded-full transition-[width] duration-200',
                  pct >= 80 ? 'bg-rose-500' : pct >= 60 ? 'bg-amber-500' : 'bg-blue-500'
                )}
                style={{ width: `${Math.max(2, pct)}%` }}
              />
            </div>
          )}
          <div className="mt-0.5 font-mono text-[10px] tabular-nums text-[var(--text-tertiary)]">
            上下文 {ctxText}
          </div>
        </div>
      )}
    </div>
  )
}
