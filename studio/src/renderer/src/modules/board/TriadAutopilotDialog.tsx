import { useState } from 'react'
import { Checkbox as BaseCheckbox } from '@base-ui/react/checkbox'
import { AlertTriangle, Check, Loader2, Play, ShieldCheck } from 'lucide-react'
import type { PlanRecord, ProjectRecord } from '@aidevlib/agent-chat-engine'
import type {
  PlanBundleInspection,
  TeamExecutionMode,
  TriadAutopilotPolicy,
  TriadContextReusePolicy,
  TriadVerifyAccess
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

interface NumberFieldProps {
  id: string
  label: string
  hint: string
  value: number
  min: number
  max: number
  step?: number
  onChange: (value: number) => void
}

function NumberField({
  id,
  label,
  hint,
  value,
  min,
  max,
  step = 1,
  onChange
}: NumberFieldProps): React.JSX.Element {
  const [draft, setDraft] = useState(String(value))
  const commit = (): void => {
    const parsed = Number(draft)
    const next = Number.isFinite(parsed) ? Math.max(min, Math.min(max, Math.round(parsed))) : value
    setDraft(String(next))
    onChange(next)
  }
  return (
    <label htmlFor={id} className="block space-y-1.5 text-xs">
      <span className="block text-[11px] text-[var(--text-tertiary)]">{label}</span>
      <input
        id={id}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        step={step}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        className="h-7 w-full rounded-md bg-[var(--surface-hover)] px-2 text-xs text-[var(--text-primary)] tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
      />
      <span className="block text-[10px] text-[var(--text-tertiary)]">{hint}</span>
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
    runPreflight: false,
    maxAutoHealPerStep: 2,
    maxReviewRounds: 2,
    enforceFileScopeGuard: true,
    tokenBudgetSoftLimit: null,
    confirmBeforeVerify: false,
    strictDirectives: true,
    maxDirectiveNudges: 1,
    leadBriefTierC: true,
    verifyAccess: 'run_commands',
    singleImplementer: true,
    contextReuse: {
      cacheIdleTtlSec: 300,
      maxReuseContextTokens: 40_000,
      reworkDiffMaxLines: 200
    }
  })
  const [showContextReuse, setShowContextReuse] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const setContextReuse = (patch: Partial<TriadContextReusePolicy>): void =>
    setPolicy((p) => ({ ...p, contextReuse: { ...p.contextReuse, ...patch } }))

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
      className="h-[min(86vh,680px)] w-[min(560px,92vw)]"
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
            id="triad-tier-c-brief"
            checked={policy.leadBriefTierC}
            onCheckedChange={(v) => setPolicy((p) => ({ ...p, leadBriefTierC: v }))}
            label="Tier C 由主控先出推荐方案"
            hint="需要你拍板时，先由主控只读整理 1–3 个方案并给出推荐，再交你选择。"
          />
          <PolicySwitchRow
            id="triad-strict"
            checked={policy.strictDirectives}
            onCheckedChange={(v) => setPolicy((p) => ({ ...p, strictDirectives: v }))}
            label="缺结论标签时补问，不自动推进"
            hint="模型回复末尾没有 [done] / @lead [blocked] 时，先在同一会话补问一次，仍缺则转你处理。"
          />
          <PolicySwitchRow
            id="triad-verify-gate"
            checked={policy.confirmBeforeVerify}
            onCheckedChange={(v) => setPolicy((p) => ({ ...p, confirmBeforeVerify: v }))}
            label="实施完成后先确认再开测"
            hint="全部实施步骤完成后暂停，展示改动摘要，由你确认后再唤醒测试端。"
          />
          <PolicySwitchRow
            id="triad-scope"
            checked={policy.enforceFileScopeGuard}
            onCheckedChange={(v) => setPolicy((p) => ({ ...p, enforceFileScopeGuard: v }))}
            label="文件边界审计"
            hint="每个步骤结束自动核对相对本步骤基线的 Diff 范围，上游改动不计入。"
          />
        </div>

        {/* Verifier Access */}
        <div className="space-y-2 py-3 text-xs">
          <div className="font-medium text-[var(--text-primary)]">测试端权限</div>
          <div className="-m-1 p-1">
            <Tabs
              value={policy.verifyAccess}
              onValueChange={(v) =>
                setPolicy((p) => ({ ...p, verifyAccess: v as TriadVerifyAccess }))
              }
            >
              <TabsList size="sm" variant="pill">
                <TabsTab value="read_only">只读核验</TabsTab>
                <TabsTab value="run_commands">可执行命令并写验收清单</TabsTab>
              </TabsList>
            </Tabs>
          </div>
          <div className="text-[11px] leading-relaxed text-[var(--text-tertiary)]">
            {policy.verifyAccess === 'read_only'
              ? '测试端在只读 Plan 模式下对照 Diff 核验，AC 结论由系统回写 -accept.md。'
              : '测试端可启动服务、调接口、跑测试，只允许写 -accept.md；改动其他文件会转你确认。'}
          </div>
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

        {/* Context Reuse */}
        <div className="py-3 text-xs">
          <button
            type="button"
            onClick={() => setShowContextReuse((v) => !v)}
            className="flex w-full items-center justify-between rounded-md py-1 text-left font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          >
            <span>上下文复用（省 Token）</span>
            <span className="text-[11px] font-normal text-[var(--text-tertiary)]">
              {showContextReuse ? '收起' : '展开'}
            </span>
          </button>
          {showContextReuse && (
            <div className="grid grid-cols-3 gap-3 pt-2">
              <NumberField
                id="triad-ctx-ttl"
                label="空闲复用时长（秒）"
                hint="30–3600"
                value={policy.contextReuse.cacheIdleTtlSec}
                min={30}
                max={3600}
                onChange={(v) => setContextReuse({ cacheIdleTtlSec: v })}
              />
              <NumberField
                id="triad-ctx-size"
                label="复用上下文上限（Token）"
                hint="5000–400000"
                value={policy.contextReuse.maxReuseContextTokens}
                min={5_000}
                max={400_000}
                step={1000}
                onChange={(v) => setContextReuse({ maxReuseContextTokens: v })}
              />
              <NumberField
                id="triad-ctx-diff"
                label="返工补丁行数上限"
                hint="0–1000"
                value={policy.contextReuse.reworkDiffMaxLines}
                min={0}
                max={1000}
                onChange={(v) => setContextReuse({ reworkDiffMaxLines: v })}
              />
            </div>
          )}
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
