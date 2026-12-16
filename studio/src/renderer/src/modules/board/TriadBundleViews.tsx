import { useMemo, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  ExternalLink,
  FileText,
  Loader2,
  ShieldAlert,
  Sparkles,
  XCircle
} from 'lucide-react'
import type {
  ParsedAcceptanceCase,
  ParsedBlockerItem,
  ParsedSelfCheckItem,
  PlanBundleInspection,
  ResolveTriadBlockerInput,
  TeamRunRecord
} from '@shared/ipc-contract'
import type { WorkbenchModuleHostApi } from '@/modules/module-registry'
import type { TeamDetailTab } from '@/store/team-store'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTab } from '@/components/ui/tabs'
import { MarkdownDocumentWithToc } from '@/components/markdown/MarkdownDocumentWithToc'
import { WORK_ITEM_PRIORITIES } from '@/components/work/work-types'
import { cn } from '@/lib/cn'

const BLOCKER_TIER_META: Record<
  ParsedBlockerItem['tier'],
  { label: string; className: string }
> = {
  tier_c: {
    label: 'C 类·高风险阻断',
    className: 'bg-rose-500/12 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
  },
  tier_b: {
    label: 'B 类·需决策',
    className: 'bg-amber-500/12 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
  },
  tier_a: {
    label: 'A 类·自动核查',
    className: 'bg-[var(--surface-pill)] text-[var(--text-secondary)]'
  }
}

const ACCEPTANCE_STATUS_META: Record<
  ParsedAcceptanceCase['status'],
  { label: string; className: string }
> = {
  pending: {
    label: '待验收',
    className: 'bg-[var(--surface-pill)] text-[var(--text-secondary)]'
  },
  passed: {
    label: '通过',
    className: 'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
  },
  failed: {
    label: '失败',
    className: 'bg-rose-500/12 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
  },
  limited: {
    label: '受限',
    className: 'bg-amber-500/12 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
  }
}

interface TriadBlockerBannerProps {
  inspection: PlanBundleInspection
  activeTriadRun?: TeamRunRecord | null
  onHandOffToLead: () => void
  onResolveBlocker?: (input: ResolveTriadBlockerInput) => Promise<void> | void
  onOpenTeamRun?: (runId: string, tab?: TeamDetailTab) => void
}

export function TriadBlockerBanner({
  inspection,
  activeTriadRun = null,
  onHandOffToLead,
  onResolveBlocker,
  onOpenTeamRun
}: TriadBlockerBannerProps): React.JSX.Element | null {
  const [expanded, setExpanded] = useState(false)
  const [decisionDraft, setDecisionDraft] = useState('')
  const [busyAction, setBusyAction] = useState<string | null>(null)

  const liveBlocker = activeTriadRun?.activeBlocker ?? null
  const liveTierBApproval =
    activeTriadRun?.pendingApproval?.kind === 'tier_b_patch'
      ? activeTriadRun.pendingApproval
      : null
  const liveHealingStep =
    activeTriadRun?.steps.find((s) => s.status === 'queued' && (s.autoHealCount ?? 0) > 0) ?? null

  if (activeTriadRun && (liveTierBApproval || liveBlocker || liveHealingStep)) {
    const isTierB = Boolean(liveTierBApproval) || liveBlocker?.tier === 'tier_b'
    const isTierA = !isTierB && (liveBlocker?.tier === 'tier_a' || Boolean(liveHealingStep))

    const runAction = async (input: ResolveTriadBlockerInput): Promise<void> => {
      if (!onResolveBlocker || busyAction) return
      setBusyAction(input.action)
      try {
        await onResolveBlocker(input)
        setDecisionDraft('')
      } finally {
        setBusyAction(null)
      }
    }

    if (isTierA) {
      const round = liveHealingStep?.autoHealCount ?? 1
      const maxHeal = activeTriadRun.autopilotPolicy?.maxAutoHealPerStep ?? 2
      return (
        <div
          role="status"
          className="shrink-0 border-b border-[var(--border-whisper)] bg-sky-500/[0.06] px-4 py-2.5 dark:bg-sky-500/[0.12]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-sky-700 dark:text-sky-300">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <Loader2 className="size-3.5 shrink-0 animate-spin" />
              <span className="truncate font-medium">
                Tier A 自动自愈中（第 {round}/{maxHeal} 次）：
                {liveBlocker?.title ?? liveHealingStep?.summary ?? '主控正在对齐三件套文档…'}
              </span>
            </div>
            {onOpenTeamRun && (
              <Button
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-[11px]"
                onClick={() => onOpenTeamRun(activeTriadRun.id, 'board')}
              >
                查看协同板
              </Button>
            )}
          </div>
        </div>
      )
    }

    const blockerId = liveBlocker?.id ?? liveTierBApproval?.blockerId ?? ''
    return (
      <div
        role="status"
        className="shrink-0 border-b border-[var(--border-whisper)] bg-amber-500/[0.07] px-4 py-2.5 dark:bg-amber-500/[0.13]"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2 text-xs text-amber-800 dark:text-amber-200">
            <ShieldAlert className="size-3.5 shrink-0" />
            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10.5px] font-medium">
              {isTierB ? 'Tier B · 需审批补丁' : 'Tier C · 需人工拍板'}
            </span>
            <span className="truncate font-medium">
              {liveBlocker?.title ?? liveTierBApproval?.title ?? '协同步骤阻断待确认'}
            </span>
          </div>
          <div className="-m-1 flex shrink-0 items-center gap-1.5 p-1">
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              {expanded ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
              <span>{expanded ? '收起方案' : '查看详情'}</span>
            </button>
            {onOpenTeamRun && (
              <Button
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-[11px]"
                onClick={() => onOpenTeamRun(activeTriadRun.id, 'board')}
              >
                协同板
              </Button>
            )}
          </div>
        </div>

        {expanded && (
          <div className="mt-2 space-y-2 border-t border-[var(--border-whisper)] pt-2 text-xs text-[var(--text-secondary)]">
            {liveBlocker?.detail && (
              <p className="whitespace-pre-wrap leading-relaxed">{liveBlocker.detail}</p>
            )}
            {liveBlocker?.proposalMd && (
              <pre className="thin-scroll max-h-36 overflow-auto rounded-lg bg-[var(--surface-canvas)]/80 px-2.5 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap">
                {liveBlocker.proposalMd}
              </pre>
            )}
            {((liveBlocker?.affectedFiles?.length ?? 0) > 0 ||
              (liveTierBApproval?.affectedFiles?.length ?? 0) > 0) && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="text-[var(--text-tertiary)]">涉及文件：</span>
                {(liveBlocker?.affectedFiles ?? liveTierBApproval?.affectedFiles ?? []).map((fp) => (
                  <span
                    key={fp}
                    className="rounded bg-[var(--surface-pill)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-primary)]"
                  >
                    {fp}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {blockerId && onResolveBlocker && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {isTierB ? (
              <>
                <Button
                  size="sm"
                  variant="primary"
                  className="h-7 px-2.5 text-xs"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void runAction({
                      runId: activeTriadRun.id,
                      blockerId,
                      action: 'approve_patch'
                    })
                  }
                >
                  {busyAction === 'approve_patch' && <Loader2 className="size-3 animate-spin" />}
                  批准主控打补丁并继续
                </Button>
                <Button
                  size="sm"
                  variant="soft"
                  className="h-7 px-2.5 text-xs"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void runAction({
                      runId: activeTriadRun.id,
                      blockerId,
                      action: 'manual_takeover'
                    })
                  }
                >
                  改为我手动处理
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void runAction({
                      runId: activeTriadRun.id,
                      blockerId,
                      action: 'skip_step'
                    })
                  }
                >
                  跳过此步
                </Button>
              </>
            ) : (
              <>
                <div className="-m-1 min-w-[220px] flex-1 p-1">
                  <input
                    type="text"
                    value={decisionDraft}
                    onChange={(e) => setDecisionDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return
                      if (e.key === 'Enter' && decisionDraft.trim()) {
                        e.preventDefault()
                        void runAction({
                          runId: activeTriadRun.id,
                          blockerId,
                          action: 'apply_decision',
                          decisionText: decisionDraft.trim()
                        })
                      }
                    }}
                    placeholder="输入你的拍板结论，主控将按此修订契约与实施计划并恢复下游…"
                    className="h-7 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                  />
                </div>
                <Button
                  size="sm"
                  variant="primary"
                  className="h-7 px-2.5 text-xs"
                  disabled={!decisionDraft.trim() || busyAction !== null}
                  onClick={() =>
                    void runAction({
                      runId: activeTriadRun.id,
                      blockerId,
                      action: 'apply_decision',
                      decisionText: decisionDraft.trim()
                    })
                  }
                >
                  {busyAction === 'apply_decision' && <Loader2 className="size-3 animate-spin" />}
                  确认拍板并修订
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void runAction({
                      runId: activeTriadRun.id,
                      blockerId,
                      action: 'skip_step'
                    })
                  }
                >
                  跳过此步
                </Button>
              </>
            )}
          </div>
        )}
      </div>
    )
  }

  const blockers = inspection.blockers ?? []
  const isBlocked = inspection.bundle?.implStatus === 'blocked' || blockers.length > 0
  if (!isBlocked) return null

  const tierCounts = blockers.reduce(
    (acc, b) => {
      acc[b.tier] += 1
      return acc
    },
    { tier_a: 0, tier_b: 0, tier_c: 0 }
  )

  return (
    <div
      role="status"
      className="shrink-0 border-b border-[var(--border-whisper)] bg-rose-500/[0.06] px-4 py-2.5 dark:bg-rose-500/[0.12]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2 text-xs text-rose-700 dark:text-rose-300">
          <AlertTriangle className="size-3.5 shrink-0" />
          <span className="font-medium">
            {blockers.length > 0
              ? `开工核对发现 ${blockers.length} 处阻断/待确认项`
              : '实施计划当前标记为 blocked，建议先核对再执行'}
          </span>
          {blockers.length > 0 && (
            <span className="flex flex-wrap items-center gap-1 text-[11px]">
              {tierCounts.tier_c > 0 && (
                <span className="rounded bg-rose-500/15 px-1.5 py-0.5 tabular-nums">
                  C 类 {tierCounts.tier_c}
                </span>
              )}
              {tierCounts.tier_b > 0 && (
                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-700 tabular-nums dark:text-amber-300">
                  B 类 {tierCounts.tier_b}
                </span>
              )}
              {tierCounts.tier_a > 0 && (
                <span className="rounded bg-[var(--surface-pill)] px-1.5 py-0.5 text-[var(--text-secondary)] tabular-nums">
                  A 类 {tierCounts.tier_a}
                </span>
              )}
            </span>
          )}
        </div>

        <div className="-m-1 flex shrink-0 items-center gap-1.5 p-1">
          {blockers.length > 0 && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              {expanded ? (
                <ChevronDown className="size-3" />
              ) : (
                <ChevronRight className="size-3" />
              )}
              <span>{expanded ? '收起详情' : '查看详情'}</span>
            </button>
          )}
          <Button
            size="sm"
            variant="soft"
            className="h-6 gap-1 px-2 text-[11px]"
            onClick={onHandOffToLead}
          >
            <Sparkles className="size-3" />
            <span>交由主控修订</span>
          </Button>
        </div>
      </div>

      {expanded && blockers.length > 0 && (
        <div className="mt-2 divide-y divide-[var(--border-whisper)] border-t border-[var(--border-whisper)] pt-1">
          {blockers.map((blocker, idx) => {
            const tierMeta = BLOCKER_TIER_META[blocker.tier]
            return (
              <div key={`${blocker.sourceLine}-${idx}`} className="py-2 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={cn(
                      'rounded px-1.5 py-0.5 text-[10.5px] font-medium',
                      tierMeta.className
                    )}
                  >
                    {tierMeta.label}
                  </span>
                  <span className="font-medium text-[var(--text-primary)]">{blocker.title}</span>
                  <span className="text-[10.5px] text-[var(--text-tertiary)] tabular-nums">
                    L{blocker.sourceLine}
                  </span>
                </div>
                {blocker.detail && (
                  <p className="mt-1 whitespace-pre-wrap leading-relaxed text-[var(--text-secondary)]">
                    {blocker.detail}
                  </p>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

interface TriadSpecContractViewProps {
  inspection: PlanBundleInspection
  host: WorkbenchModuleHostApi
}

export function TriadSpecContractView({
  inspection,
  host
}: TriadSpecContractViewProps): React.JSX.Element {
  const bundle = inspection.bundle
  const fileLinks = [
    { label: '需求契约', path: bundle?.specPath },
    { label: '实施计划', path: bundle?.implPath },
    { label: '验收清单', path: bundle?.acceptPath },
    { label: '冻结记录', path: bundle?.freezePath }
  ].filter((entry): entry is { label: string; path: string } => Boolean(entry.path))

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {(fileLinks.length > 0 || (inspection.dependencyOrder?.length ?? 0) > 0) && (
        <div className="shrink-0 px-4 pt-3">
          {fileLinks.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-[var(--border-whisper)] pb-3 text-xs">
              {fileLinks.map((entry) => (
                <button
                  key={entry.path}
                  type="button"
                  onClick={() => host.openRightDrawer('files', entry.path)}
                  className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                >
                  <FileText className="size-3 shrink-0 text-[var(--text-tertiary)]" />
                  <span className="font-medium">{entry.label}:</span>
                  <span className="max-w-[240px] truncate font-mono text-[11px]">{entry.path}</span>
                  <ExternalLink className="size-2.5 shrink-0 text-[var(--text-tertiary)]" />
                </button>
              ))}
            </div>
          )}

          {(inspection.dependencyOrder?.length ?? 0) > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-whisper)] py-2.5 text-xs">
              <span className="text-[11px] font-medium text-[var(--text-tertiary)]">依赖拓扑</span>
              {inspection.dependencyOrder?.map((item, idx) => (
                <span key={`${item}-${idx}`} className="inline-flex items-center gap-1">
                  <span className="rounded bg-[var(--surface-pill)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-primary)]">
                    {item}
                  </span>
                  {idx < (inspection.dependencyOrder?.length ?? 0) - 1 && (
                    <span className="text-[var(--text-tertiary)]">→</span>
                  )}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {inspection.specMarkdown ? (
        <MarkdownDocumentWithToc
          content={inspection.specMarkdown}
          scrollKey={inspection.canonicalSourcePath}
        />
      ) : (
        <div className="px-4 py-12 text-center text-xs text-[var(--text-tertiary)]">
          未关联同级需求契约正文（仅解析到 `{inspection.canonicalSourcePath}`）
        </div>
      )}
    </div>
  )
}

type AcceptanceFilter = 'all' | 'pending' | 'passed' | 'issues'

interface TriadAcceptanceViewProps {
  cases: ParsedAcceptanceCase[]
}

export function TriadAcceptanceView({ cases }: TriadAcceptanceViewProps): React.JSX.Element {
  const [filter, setFilter] = useState<AcceptanceFilter>('all')

  const counts = useMemo(() => {
    let pending = 0
    let passed = 0
    let issues = 0
    for (const c of cases) {
      if (c.status === 'passed') passed += 1
      else if (c.status === 'failed' || c.status === 'limited') issues += 1
      else pending += 1
    }
    return { all: cases.length, pending, passed, issues }
  }, [cases])

  const filtered = useMemo(() => {
    if (filter === 'all') return cases
    if (filter === 'issues') {
      return cases.filter((c) => c.status === 'failed' || c.status === 'limited')
    }
    return cases.filter((c) => c.status === filter)
  }, [cases, filter])

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-whisper)] px-4 py-2">
        <Tabs value={filter} onValueChange={(v) => setFilter(v as AcceptanceFilter)}>
          <TabsList size="sm" variant="pill">
            <TabsTab value="all">全部 ({counts.all})</TabsTab>
            <TabsTab value="pending">待验 ({counts.pending})</TabsTab>
            <TabsTab value="passed">通过 ({counts.passed})</TabsTab>
            <TabsTab value="issues">失败/受限 ({counts.issues})</TabsTab>
          </TabsList>
        </Tabs>
      </div>

      <div className="thin-scroll min-h-0 flex-1 divide-y divide-[var(--border-whisper)] overflow-y-auto px-4">
        {filtered.length === 0 ? (
          <div className="py-12 text-center text-xs text-[var(--text-tertiary)]">
            当前筛选条件下无验收用例
          </div>
        ) : (
          filtered.map((ac) => {
            const statusMeta = ACCEPTANCE_STATUS_META[ac.status]
            const priorityMeta = WORK_ITEM_PRIORITIES[ac.priority]
            return (
              <div key={`${ac.code}-${ac.sourceLine}`} className="py-3 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono font-semibold text-[var(--text-primary)]">
                    {ac.code}
                  </span>
                  {ac.category && (
                    <span className="rounded bg-[var(--surface-pill)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-secondary)]">
                      {ac.category}
                    </span>
                  )}
                  <span className="rounded bg-[var(--surface-pill)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-secondary)]">
                    {priorityMeta.shortLabel}
                  </span>
                  <span
                    className={cn(
                      'rounded px-1.5 py-0.5 text-[10.5px] font-medium',
                      statusMeta.className
                    )}
                  >
                    {statusMeta.label}
                  </span>
                  <span className="min-w-0 flex-1 font-medium text-[var(--text-primary)]">
                    {ac.title}
                  </span>
                </div>

                {(ac.basis || ac.precondition) && (
                  <div className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] text-[var(--text-tertiary)]">
                    {ac.basis && <span>依据: {ac.basis}</span>}
                    {ac.precondition && <span>前置: {ac.precondition}</span>}
                  </div>
                )}

                {ac.stepsMd && (
                  <div className="mt-1.5 whitespace-pre-wrap leading-relaxed text-[var(--text-secondary)]">
                    <span className="font-medium text-[var(--text-tertiary)]">步骤：</span>
                    {ac.stepsMd}
                  </div>
                )}

                {ac.expectedMd && (
                  <div className="mt-1 whitespace-pre-wrap leading-relaxed text-[var(--text-secondary)]">
                    <span className="font-medium text-[var(--text-tertiary)]">预期：</span>
                    {ac.expectedMd}
                  </div>
                )}

                {ac.evidenceMd && (
                  <div className="mt-1 whitespace-pre-wrap leading-relaxed text-[var(--text-tertiary)]">
                    <span className="font-medium">证据：</span>
                    {ac.evidenceMd}
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}

interface TriadSelfCheckViewProps {
  checks: ParsedSelfCheckItem[]
}

export function TriadSelfCheckView({ checks }: TriadSelfCheckViewProps): React.JSX.Element {
  const doneCount = checks.filter((c) => c.isDone).length
  const failedCount = checks.length - doneCount

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-whisper)] px-4 py-2 text-xs text-[var(--text-secondary)]">
        <span>自查门禁要点（{checks.length} 条）</span>
        <div className="flex items-center gap-3 tabular-nums">
          <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
            <CheckCircle2 className="size-3.5" />
            <span>通过 {doneCount}</span>
          </span>
          {failedCount > 0 && (
            <span className="inline-flex items-center gap-1 text-[var(--text-tertiary)]">
              <XCircle className="size-3.5" />
              <span>待检 {failedCount}</span>
            </span>
          )}
        </div>
      </div>

      <div className="thin-scroll min-h-0 flex-1 divide-y divide-[var(--border-whisper)] overflow-y-auto px-4">
        {checks.length === 0 ? (
          <div className="py-12 text-center text-xs text-[var(--text-tertiary)]">
            该计划暂未解析到自查要点表格（S1..Sn）
          </div>
        ) : (
          checks.map((check) => (
            <div
              key={`${check.code}-${check.sourceLine}`}
              className="flex items-start gap-2.5 py-2.5 text-xs"
            >
              {check.isDone ? (
                <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <Circle className="mt-0.5 size-3.5 shrink-0 text-[var(--text-tertiary)]" />
              )}
              <span className="w-10 shrink-0 font-mono font-medium text-[var(--text-primary)]">
                {check.code}
              </span>
              <div className="min-w-0 flex-1 space-y-1">
                <div className="leading-relaxed text-[var(--text-primary)]">
                  {check.requirement}
                </div>
                {check.evidence && (
                  <div className="text-[11px] leading-relaxed text-[var(--text-tertiary)]">
                    证据: {check.evidence}
                  </div>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  )
}
