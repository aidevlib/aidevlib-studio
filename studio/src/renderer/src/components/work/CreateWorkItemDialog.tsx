import { useState } from 'react'
import { Check, ChevronDown, Loader2, Plus, X } from 'lucide-react'
import type {
  PlanRecord,
  WorkItemKind,
  WorkItemPriority,
  WorkItemStatus
} from '@aidevlib/agent-chat-engine'
import { useWorkStore } from '@/store/work-store'
import { useWorkbenchStore } from '@/store/workbench-store'
import { Dialog, DialogContent } from '@/components/ui/dialog'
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
import { PriorityGlyph, StatusGlyph } from './StatusGlyph'
import {
  WORK_ITEM_KINDS,
  WORK_ITEM_KIND_ORDER,
  WORK_ITEM_PRIORITIES,
  WORK_ITEM_PRIORITY_ORDER,
  WORK_ITEM_STATUSES,
  WORK_ITEM_STATUS_ORDER,
  type BugSeverity
} from './work-types'
import { cn } from '@/lib/cn'

const BUG_SEVERITY_OPTIONS: ReadonlyArray<{ value: BugSeverity; label: string }> = [
  { value: 'critical', label: '严重 (Critical)' },
  { value: 'major', label: '主要 (Major)' },
  { value: 'minor', label: '次要 (Minor)' },
  { value: 'trivial', label: '轻微 (Trivial)' }
]

interface CreateWorkItemFormProps {
  activeProjectId: string | null
  plans: readonly PlanRecord[]
  defaultKind: WorkItemKind
  defaultPlanId: string | null
  defaultStatus: WorkItemStatus
  onClose: () => void
}

function CreateWorkItemForm({
  activeProjectId,
  plans,
  defaultKind,
  defaultPlanId,
  defaultStatus,
  onClose
}: CreateWorkItemFormProps): React.JSX.Element {
  const createWorkItem = useWorkStore((s) => s.createWorkItem)

  const [kind, setKind] = useState<WorkItemKind>(defaultKind)
  const [title, setTitle] = useState('')
  const [priority, setPriority] = useState<WorkItemPriority>(defaultKind === 'bug' ? 'p1' : 'p2')
  const [status, setStatus] = useState<WorkItemStatus>(defaultStatus)
  const [planId, setPlanId] = useState<string | null>(defaultPlanId)
  const [moduleTag, setModuleTag] = useState('')
  const [descriptionMd, setDescriptionMd] = useState('')
  const [acceptanceMd, setAcceptanceMd] = useState('')
  const [severity, setSeverity] = useState<BugSeverity>('major')
  const [errorLog, setErrorLog] = useState('')
  const [steps, setSteps] = useState<string[]>([])
  const [stepDraft, setStepDraft] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const selectedPlan = planId ? (plans.find((p) => p.id === planId) ?? null) : null
  const kindLabel = WORK_ITEM_KINDS[kind].label

  const handleAddDraftStep = (): void => {
    const trimmed = stepDraft.trim()
    if (!trimmed) return
    setSteps((prev) => [...prev, trimmed])
    setStepDraft('')
  }

  const handleRemoveDraftStep = (index: number): void => {
    setSteps((prev) => prev.filter((_, idx) => idx !== index))
  }

  const handleSubmit = async (): Promise<void> => {
    const trimmedTitle = title.trim()
    if (!trimmedTitle) {
      setErrorMessage('请输入标题')
      return
    }
    if (!activeProjectId) {
      setErrorMessage('请先选择一个本地工程')
      return
    }
    if (submitting) return

    setSubmitting(true)
    setErrorMessage(null)

    try {
      const pendingStep = stepDraft.trim()
      const finalSteps = pendingStep ? [...steps, pendingStep] : steps
      const meta: Record<string, unknown> = {}
      if (kind === 'bug') {
        meta.severity = severity
        if (errorLog.trim()) {
          meta.errorLog = errorLog.trim()
        }
      }

      const created = await createWorkItem({
        projectId: activeProjectId,
        planId,
        kind,
        title: trimmedTitle,
        descriptionMd: descriptionMd.trim(),
        acceptanceMd: acceptanceMd.trim(),
        status,
        priority,
        moduleTag: moduleTag.trim(),
        ...(Object.keys(meta).length > 0 ? { metaJson: JSON.stringify(meta) } : {}),
        ...(finalSteps.length > 0
          ? {
              steps: finalSteps.map((stepTitle, idx) => ({
                title: stepTitle,
                sortOrder: idx
              }))
            }
          : {})
      })

      showToast(`已创建 ${created.code} · ${created.title}`, 'success')
      onClose()
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '创建失败，请稍后重试')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <DialogContent title={`新建${kindLabel}`} className="h-[min(82vh,640px)] w-[min(560px,92vw)]">
      {/* Scrollable flat form body (16px padding keeps focus rings completely unclipped, ZERO nested cards) */}
      <div className="thin-scroll min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <div className="space-y-4">
          {/* Kind segmented Tabs */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Tabs
              value={kind}
              onValueChange={(value) => {
                if (value === 'task' || value === 'feature' || value === 'bug') {
                  setKind(value)
                }
              }}
            >
              <TabsList size="sm" variant="pill">
                {WORK_ITEM_KIND_ORDER.map((k) => (
                  <TabsTab key={k} value={k}>
                    {WORK_ITEM_KINDS[k].label}
                  </TabsTab>
                ))}
              </TabsList>
            </Tabs>

            {/* Status selector */}
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <button
                    type="button"
                    className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--surface-pill)] px-2 text-xs text-[var(--text-primary)] hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  >
                    <StatusGlyph status={status} />
                    <span>{WORK_ITEM_STATUSES[status].label}</span>
                    <ChevronDown className="size-3 text-[var(--text-tertiary)]" />
                  </button>
                }
              />
              <DropdownMenuContent side="bottom" align="end">
                {WORK_ITEM_STATUS_ORDER.map((st) => (
                  <DropdownMenuItem key={st} onClick={() => setStatus(st)}>
                    <StatusGlyph status={st} />
                    <span className="flex-1">{WORK_ITEM_STATUSES[st].label}</span>
                    {status === st && <Check className="size-3.5" />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          {/* Title input */}
          <div className="space-y-1.5">
            <label
              htmlFor="create-work-title"
              className="block text-xs font-medium text-[var(--text-secondary)]"
            >
              标题
            </label>
            <input
              id="create-work-title"
              type="text"
              autoFocus
              value={title}
              onChange={(e) => {
                setTitle(e.target.value)
                if (errorMessage) setErrorMessage(null)
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault()
                  void handleSubmit()
                }
              }}
              placeholder={
                kind === 'bug'
                  ? '简明描述缺陷现象，如：切换项目后侧栏滚动位置跳动'
                  : kind === 'feature'
                    ? '简明描述核心功能，如：支持本地 Markdown 计划双向同步'
                    : '简明描述待实施任务…'
              }
              className="h-9 w-full rounded-lg bg-[var(--surface-pill)] px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
            />
          </div>

          {/* Compact metadata row: priority, plan, module tag */}
          <div className="flex flex-wrap items-center gap-2">
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <button
                    type="button"
                    className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--surface-pill)] px-2.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  >
                    <PriorityGlyph priority={priority} />
                    <span>{WORK_ITEM_PRIORITIES[priority].label}</span>
                    <ChevronDown className="size-3 text-[var(--text-tertiary)]" />
                  </button>
                }
              />
              <DropdownMenuContent side="bottom" align="start">
                {WORK_ITEM_PRIORITY_ORDER.map((prio) => (
                  <DropdownMenuItem key={prio} onClick={() => setPriority(prio)}>
                    <PriorityGlyph priority={prio} />
                    <span className="flex-1">{WORK_ITEM_PRIORITIES[prio].label}</span>
                    {priority === prio && <Check className="size-3.5" />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>

            {plans.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <button
                      type="button"
                      className="inline-flex h-8 max-w-[200px] cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--surface-pill)] px-2.5 text-xs text-[var(--text-primary)] hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                    >
                      <span className="truncate">
                        {selectedPlan
                          ? `${selectedPlan.code} · ${selectedPlan.title}`
                          : '关联计划（可选）'}
                      </span>
                      <ChevronDown className="size-3 shrink-0 text-[var(--text-tertiary)]" />
                    </button>
                  }
                />
                <DropdownMenuContent side="bottom" align="start" className="max-w-[280px]">
                  <DropdownMenuItem onClick={() => setPlanId(null)}>
                    <span className="flex-1 text-[var(--text-secondary)]">不关联计划</span>
                    {planId === null && <Check className="size-3.5" />}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  {plans.map((p) => (
                    <DropdownMenuItem key={p.id} onClick={() => setPlanId(p.id)}>
                      <span className="flex-1 truncate">
                        {p.code} · {p.title}
                      </span>
                      {planId === p.id && <Check className="size-3.5 shrink-0" />}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}

            <input
              type="text"
              value={moduleTag}
              onChange={(e) => setModuleTag(e.target.value)}
              placeholder="# 模块标签（如 auth / board）"
              className="h-8 min-w-[140px] flex-1 rounded-lg bg-[var(--surface-pill)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
            />
          </div>

          {/* Bug-specific fields */}
          {kind === 'bug' && (
            <div className="space-y-3 border-t border-[var(--border-whisper)] pt-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[var(--text-secondary)]">
                  缺陷严重级别
                </span>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <button
                        type="button"
                        className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--surface-pill)] px-2.5 text-xs text-[var(--text-primary)] hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                      >
                        <span>
                          {BUG_SEVERITY_OPTIONS.find((o) => o.value === severity)?.label ??
                            severity}
                        </span>
                        <ChevronDown className="size-3 text-[var(--text-tertiary)]" />
                      </button>
                    }
                  />
                  <DropdownMenuContent side="bottom" align="end">
                    {BUG_SEVERITY_OPTIONS.map((opt) => (
                      <DropdownMenuItem key={opt.value} onClick={() => setSeverity(opt.value)}>
                        <span className="flex-1">{opt.label}</span>
                        {severity === opt.value && <Check className="size-3.5" />}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="create-bug-error-log"
                  className="block text-xs font-medium text-[var(--text-secondary)]"
                >
                  报错日志 / 堆栈（可选）
                </label>
                <textarea
                  id="create-bug-error-log"
                  value={errorLog}
                  onChange={(e) => setErrorLog(e.target.value)}
                  rows={3}
                  placeholder="粘贴报错信息或关键堆栈，便于 Agent 直接定位…"
                  className="thin-scroll w-full resize-y rounded-lg bg-[var(--surface-code)] px-3 py-2 font-mono text-[11.5px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                />
              </div>
            </div>
          )}

          {/* Description Markdown */}
          <div className="space-y-1.5 border-t border-[var(--border-whisper)] pt-3">
            <label
              htmlFor="create-work-desc"
              className="block text-xs font-medium text-[var(--text-secondary)]"
            >
              详细描述（Markdown）
            </label>
            <textarea
              id="create-work-desc"
              value={descriptionMd}
              onChange={(e) => setDescriptionMd(e.target.value)}
              rows={3}
              placeholder="补充上下文、复现步骤或关键设计约束…"
              className="thin-scroll w-full resize-y rounded-lg bg-[var(--surface-pill)] px-3 py-2 text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
            />
          </div>

          {/* Acceptance Criteria */}
          <div className="space-y-1.5">
            <label
              htmlFor="create-work-acceptance"
              className="block text-xs font-medium text-[var(--text-secondary)]"
            >
              验收标准（可选）
            </label>
            <textarea
              id="create-work-acceptance"
              value={acceptanceMd}
              onChange={(e) => setAcceptanceMd(e.target.value)}
              rows={2}
              placeholder="例如：typecheck / test 全通过，不破坏暗色模式样式…"
              className="thin-scroll w-full resize-y rounded-lg bg-[var(--surface-pill)] px-3 py-2 text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
            />
          </div>

          {/* Initial Checklist Steps */}
          <div className="space-y-2 border-t border-[var(--border-whisper)] pt-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-[var(--text-secondary)]">
                初始子步骤（可选）
              </span>
              {steps.length > 0 && (
                <span className="font-mono text-[11px] text-[var(--text-tertiary)] tabular-nums">
                  {steps.length} 项
                </span>
              )}
            </div>

            {steps.length > 0 && (
              <div className="flex flex-col gap-1">
                {steps.map((step, idx) => (
                  <div
                    key={`${step}-${idx}`}
                    className="flex items-center justify-between gap-2 rounded-lg bg-[var(--surface-pill)]/60 px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {idx + 1}. {step}
                    </span>
                    <button
                      type="button"
                      aria-label="移除该步骤"
                      onClick={() => handleRemoveDraftStep(idx)}
                      className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--text-tertiary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                    >
                      <X className="size-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={stepDraft}
                onChange={(e) => setStepDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    handleAddDraftStep()
                  }
                }}
                placeholder="输入步骤后按 Enter 添加…"
                className="h-8 min-w-0 flex-1 rounded-lg bg-[var(--surface-pill)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
              />
              <Button
                variant="soft"
                size="sm"
                disabled={!stepDraft.trim()}
                onClick={handleAddDraftStep}
              >
                <Plus className="size-3.5" />
                添加
              </Button>
            </div>
          </div>

          {errorMessage && (
            <div
              role="alert"
              className={cn(
                '-mx-4 bg-rose-500/[0.06] px-4 py-2 text-xs text-rose-600 dark:bg-rose-500/[0.12] dark:text-rose-400'
              )}
            >
              {errorMessage}
            </div>
          )}
        </div>
      </div>

      {/* Sticky dialog footer */}
      <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-whisper)] px-4 py-3">
        <Button variant="ghost" size="sm" onClick={onClose}>
          取消
        </Button>
        <Button
          variant="primary"
          size="sm"
          disabled={!title.trim() || submitting}
          onClick={() => void handleSubmit()}
        >
          {submitting && <Loader2 className="size-3.5 animate-spin" />}
          创建{kindLabel}
        </Button>
      </div>
    </DialogContent>
  )
}

export function CreateWorkItemDialog(): React.JSX.Element {
  const activeProjectId = useWorkbenchStore((s) => s.activeProjectId)
  const createDialogState = useWorkStore((s) => s.createDialogState)
  const plans = useWorkStore((s) => s.plans)
  const closeCreateDialog = useWorkStore((s) => s.closeCreateDialog)

  return (
    <Dialog
      open={createDialogState.open}
      onOpenChange={(open) => {
        if (!open) closeCreateDialog()
      }}
    >
      {createDialogState.open && (
        <CreateWorkItemForm
          activeProjectId={activeProjectId}
          plans={plans}
          defaultKind={createDialogState.defaultKind}
          defaultPlanId={createDialogState.defaultPlanId ?? null}
          defaultStatus={createDialogState.defaultStatus ?? 'todo'}
          onClose={closeCreateDialog}
        />
      )}
    </Dialog>
  )
}
