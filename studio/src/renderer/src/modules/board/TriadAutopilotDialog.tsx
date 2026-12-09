import { useState } from 'react'
import { Checkbox as BaseCheckbox } from '@base-ui/react/checkbox'
import { AlertTriangle, Check, Loader2, Play, ShieldCheck } from 'lucide-react'
import type { PlanRecord, ProjectRecord } from '@aidevlib/agent-chat-engine'
import type {
  PlanBundleInspection,
  TeamExecutionMode,
  TriadAutopilotPolicy
} from '@shared/ipc-contract'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTab } from '@/components/ui/tabs'
import { showToast } from '@/components/ui/toast'
import { useTeamStore } from '@/store/team-store'
import { cn } from '@/lib/cn'

export interface TriadAutopilotDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  project: ProjectRecord | null
  plan: PlanRecord | null
  inspection: PlanBundleInspection | null
  onLaunched?: (runId: string, executionMode: TeamExecutionMode) => void
}

interface PolicySwitchRowProps {
  id: string
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  label: string
  hint: string
}

function PolicySwitchRow({
  id,
  checked,
  onCheckedChange,
  label,
  hint
}: PolicySwitchRowProps): React.JSX.Element {
  return (
    <label
      htmlFor={id}
      className="flex cursor-pointer items-start gap-2.5 py-2 text-xs select-none"
    >
      <BaseCheckbox.Root
        id={id}
        checked={checked}
        onCheckedChange={(v) => onCheckedChange(Boolean(v))}
        className={cn(
          'mt-0.5 flex size-4 shrink-0 cursor-pointer items-center justify-center rounded border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
          checked
            ? 'border-transparent bg-[var(--text-primary)] text-[var(--surface-canvas)]'
            : 'border-[var(--border-subtle)] bg-transparent'
        )}
      >
        <BaseCheckbox.Indicator className="flex items-center justify-center">
          <Check className="size-3" strokeWidth={2.5} />
        </BaseCheckbox.Indicator>
      </BaseCheckbox.Root>
      <div className="min-w-0 flex-1">
        <div className="font-medium text-[var(--text-primary)]">{label}</div>
        <div className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-tertiary)]">
          {hint}
        </div>
      </div>
    </label>
  )
}

function TriadAutopilotDialogBody({
  project,
  plan,
  inspection,
  onClose,
  onLaunched
}: {
  project: ProjectRecord
  plan: PlanRecord
  inspection: PlanBundleInspection | null
  onClose: () => void
  onLaunched?: (runId: string, executionMode: TeamExecutionMode) => void
}): React.JSX.Element {
  const startTriadAutopilot = useTeamStore((s) => s.startTriadAutopilot)
  const openTeamRunDetail = useTeamStore((s) => s.openTeamRunDetail)

  const [executionMode, setExecutionMode] = useState<TeamExecutionMode>('auto')
  const [policy, setPolicy] = useState<TriadAutopilotPolicy>({
    autoHealTierA: true,
    requireTierBApproval: true,
    runPreflight: true,
    maxAutoHealPerStep: 2,
    maxReviewRounds: 2,
    enforceFileScopeGuard: true,
    tokenBudgetSoftLimit: null
  })
  const [submitting, setSubmitting] = useState(false)

  const taskCount = inspection?.tasks.filter((t) => t.status !== 'done').length ?? 0
  const acCount = inspection?.acceptanceCases?.length ?? 0
  const blockerCount = inspection?.blockers?.length ?? 0

  const handleLaunch = async (): Promise<void> => {
    if (submitting) return
    setSubmitting(true)
    try {
      const run = await startTriadAutopilot({
        projectId: project.id,
        planId: plan.id,
        executionMode,
        policy
      })
      showToast(
        executionMode === 'auto'
          ? `已启动「${plan.code}」三角色自动闭环（${run.steps.length} 步）`
          : `已生成「${plan.code}」闭环 DAG，请确认后启动`,
        'success'
      )
      if (executionMode === 'confirm') {
        openTeamRunDetail(run.id, 'plan')
      }
      onLaunched?.(run.id, executionMode)
      onClose()
    } catch (err) {
      showToast(err instanceof Error ? err.message : '启动三角色闭环失败', 'error')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <DialogContent
      title="启动三角色自动闭环"
      className="h-[min(82vh,580px)] w-[min(540px,92vw)]"
    >
      <div className="thin-scroll flex min-h-0 flex-1 flex-col divide-y divide-[var(--border-whisper)] overflow-y-auto px-5 py-3">
        {/* Target Plan & Compile Summary */}
        <div className="space-y-1.5 pb-3 text-xs">
          <div className="font-medium text-[var(--text-primary)]">
            {plan.code} · {plan.title}
          </div>
          <div className="flex flex-wrap items-center divide-x divide-[var(--border-whisper)] text-[11px] text-[var(--text-secondary)]">
            <span className="pr-2.5 tabular-nums">待实施任务 {taskCount} 项</span>
            <span className="px-2.5 tabular-nums">验收清单 {acCount} 条</span>
            {blockerCount > 0 && (
              <span className="pl-2.5 font-medium text-amber-600 tabular-nums dark:text-amber-400">
                开工核对 {blockerCount} 处提示
              </span>
            )}
          </div>
          {blockerCount > 0 && (
            <div className="mt-1.5 flex items-start gap-1.5 bg-amber-500/[0.07] px-2.5 py-2 text-[11px] text-amber-800 dark:bg-amber-500/[0.12] dark:text-amber-200">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>
                文档存在开工核对阻断项，建议保持「前置只读 Plan 预检」与「Tier A/B 策略」开启。
              </span>
            </div>
          )}
        </div>

        {/* Execution Mode */}
        <div className="space-y-2 py-3 text-xs">
          <div className="font-medium text-[var(--text-primary)]">启动方式</div>
          <div className="-m-1 p-1">
            <Tabs
              value={executionMode}
              onValueChange={(v) => setExecutionMode(v as TeamExecutionMode)}
            >
              <TabsList size="sm" variant="pill">
                <TabsTab value="auto">直接全自动运行</TabsTab>
                <TabsTab value="confirm">先预览 DAG 再启动</TabsTab>
              </TabsList>
            </Tabs>
          </div>
        </div>

        {/* Blocker & Role Guardrail Switches */}
        <div className="divide-y divide-[var(--border-whisper)] py-1">
          <PolicySwitchRow
            id="triad-preflight"
            checked={policy.runPreflight}
            onCheckedChange={(v) => setPolicy((p) => ({ ...p, runPreflight: v }))}
            label="Step 0 全局只读预检（Plan 模式）"
            hint="派发 Worker 写代码前，先由 Lead 只读核对路径别名与依赖。"
          />
          <PolicySwitchRow
            id="triad-tier-a"
            checked={policy.autoHealTierA}
            onCheckedChange={(v) => setPolicy((p) => ({ ...p, autoHealTierA: v }))}
            label="Tier A 阻断自动自愈"
            hint="遇到漏列路径/字段命名等机械性阻断时，由 Lead 自动修订三件套文档并重跑。"
          />
          <PolicySwitchRow
            id="triad-tier-b"
            checked={policy.requireTierBApproval}
            onCheckedChange={(v) => setPolicy((p) => ({ ...p, requireTierBApproval: v }))}
            label="Tier B 需先出只读方案并经审批"
            hint="涉及共享底座包修改时，先由 Lead 只读给出方案，待你一键批准后再落盘。"
          />
          <PolicySwitchRow
            id="triad-scope"
            checked={policy.enforceFileScopeGuard}
            onCheckedChange={(v) => setPolicy((p) => ({ ...p, enforceFileScopeGuard: v }))}
            label="文件边界审计与 Verifier 只读验收"
            hint="实施步结束自动核对 Diff 范围；验收步强制运行在只读 Plan 模式并回写 -accept.md。"
          />
        </div>

        {/* Guardrail Circuit Breaker Thresholds */}
        <div className="grid grid-cols-2 gap-4 py-3 text-xs">
          <div className="space-y-1.5">
            <span className="block text-[11px] text-[var(--text-tertiary)]">
              单步自动自愈上限（次）
            </span>
            <div className="-m-1 p-1">
              <Tabs
                value={String(policy.maxAutoHealPerStep)}
                onValueChange={(v) =>
                  setPolicy((p) => ({ ...p, maxAutoHealPerStep: Number(v) }))
                }
              >
                <TabsList size="sm" variant="pill">
                  {[1, 2, 3, 4].map((n) => (
                    <TabsTab key={n} value={String(n)}>
                      {n}
                    </TabsTab>
                  ))}
                </TabsList>
              </Tabs>
            </div>
          </div>
          <div className="space-y-1.5">
            <span className="block text-[11px] text-[var(--text-tertiary)]">
              验收打回上限（轮）
            </span>
            <div className="-m-1 p-1">
              <Tabs
                value={String(policy.maxReviewRounds)}
                onValueChange={(v) =>
                  setPolicy((p) => ({ ...p, maxReviewRounds: Number(v) }))
                }
              >
                <TabsList size="sm" variant="pill">
                  {[1, 2, 3, 4].map((n) => (
                    <TabsTab key={n} value={String(n)}>
                      {n}
                    </TabsTab>
                  ))}
                </TabsList>
              </Tabs>
            </div>
          </div>
        </div>
      </div>

      <div className="flex shrink-0 items-center justify-between border-t border-[var(--border-whisper)] px-5 py-3">
        <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-tertiary)]">
          <ShieldCheck className="size-3.5" />
          <span>按互斥目标文件自动并行/串行调度</span>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" size="sm" disabled={submitting} onClick={() => void handleLaunch()}>
            {submitting ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Play className="size-3.5" />
            )}
            <span>{executionMode === 'auto' ? '启动闭环' : '生成执行图'}</span>
          </Button>
        </div>
      </div>
    </DialogContent>
  )
}

export function TriadAutopilotDialog({
  open,
  onOpenChange,
  project,
  plan,
  inspection,
  onLaunched
}: TriadAutopilotDialogProps): React.JSX.Element {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && project && plan ? (
        <TriadAutopilotDialogBody
          project={project}
          plan={plan}
          inspection={inspection}
          onClose={() => onOpenChange(false)}
          onLaunched={onLaunched}
        />
      ) : null}
    </Dialog>
  )
}
