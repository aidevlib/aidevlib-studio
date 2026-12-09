import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  Check,
  Circle,
  FileText,
  FolderOpen,
  Loader2,
  RefreshCw,
  Sparkles
} from 'lucide-react'
import type { PlanRecord, ProjectRecord } from '@aidevlib/agent-chat-engine'
import type { CandidatePlanFile, ParsedPlanDocument } from '@shared/ipc-contract'
import type { WorkbenchModuleHostApi } from '@/modules/module-registry'
import { useWorkStore } from '@/store/work-store'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { PriorityGlyph, StatusGlyph } from '@/components/work/StatusGlyph'
import { cn } from '@/lib/cn'
import { formatCompactBytes, formatPlanImportFormat } from './board-utils'

export interface ImportPlanDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  project: ProjectRecord | null
  plans: readonly PlanRecord[]
  host: WorkbenchModuleHostApi
}

interface ImportPlanDialogBodyProps {
  project: ProjectRecord
  plans: readonly PlanRecord[]
  host: WorkbenchModuleHostApi
  onClose: () => void
}

function fileNameFromRelPath(relPath: string): string {
  const parts = relPath.split(/[\\/]/)
  return parts[parts.length - 1] || relPath
}

function ImportPlanDialogBody({
  project,
  plans,
  host,
  onClose
}: ImportPlanDialogBodyProps): React.JSX.Element {
  const [candidates, setCandidates] = useState<CandidatePlanFile[]>([])
  const [customCandidates, setCustomCandidates] = useState<CandidatePlanFile[]>([])
  const [discovering, setDiscovering] = useState(true)
  const [discoverError, setDiscoverError] = useState<string | null>(null)

  const [selectedRelPath, setSelectedRelPath] = useState<string | null>(null)
  const [previewState, setPreviewState] = useState<{
    relPath: string
    doc: ParsedPlanDocument
  } | null>(null)
  const [previewErrorState, setPreviewErrorState] = useState<{
    relPath: string
    message: string
  } | null>(null)
  const [previewRetryNonce, setPreviewRetryNonce] = useState(0)

  const [planTitle, setPlanTitle] = useState('')
  const [includeArchived, setIncludeArchived] = useState(false)
  const [importing, setImporting] = useState(false)
  const [picking, setPicking] = useState(false)

  const discoverTokenRef = useRef(0)

  const existingPlanByPath = useMemo(() => {
    const map = new Map<string, PlanRecord>()
    for (const plan of plans) {
      if (plan.sourcePath) {
        map.set(plan.sourcePath, plan)
      }
    }
    return map
  }, [plans])

  const allCandidates = useMemo(() => {
    const seen = new Set<string>()
    const merged: CandidatePlanFile[] = []
    for (const item of [...customCandidates, ...candidates]) {
      if (seen.has(item.relPath)) continue
      seen.add(item.relPath)
      merged.push(item)
    }
    return merged
  }, [customCandidates, candidates])

  useEffect(() => {
    const token = ++discoverTokenRef.current
    let cancelled = false

    void window.workbenchApi
      .discoverPlanFiles(project.id, { includeArchived })
      .then((files) => {
        if (cancelled || token !== discoverTokenRef.current) return
        setCandidates(files)
        setDiscoverError(null)
        setDiscovering(false)
        setSelectedRelPath((prev) => prev ?? files[0]?.relPath ?? null)
      })
      .catch((err: unknown) => {
        if (cancelled || token !== discoverTokenRef.current) return
        setDiscoverError(err instanceof Error ? err.message : '扫描本地计划文件失败')
        setDiscovering(false)
      })

    return () => {
      cancelled = true
    }
  }, [project.id, includeArchived])

  const handleRefreshDiscoveries = useCallback(
    async (nextIncludeArchived = includeArchived) => {
      const token = ++discoverTokenRef.current
      setDiscovering(true)
      setDiscoverError(null)
      try {
        const files = await window.workbenchApi.discoverPlanFiles(project.id, {
          includeArchived: nextIncludeArchived
        })
        if (token !== discoverTokenRef.current) return
        setCandidates(files)
        setSelectedRelPath((prev) => prev ?? files[0]?.relPath ?? null)
      } catch (err) {
        if (token !== discoverTokenRef.current) return
        setDiscoverError(err instanceof Error ? err.message : '扫描本地计划文件失败')
      } finally {
        if (token === discoverTokenRef.current) {
          setDiscovering(false)
        }
      }
    },
    [project.id, includeArchived]
  )

  useEffect(() => {
    if (!selectedRelPath) return
    let cancelled = false

    void window.workbenchApi
      .previewPlanFile(project.id, selectedRelPath)
      .then((parsed) => {
        if (cancelled) return
        setPreviewState({ relPath: selectedRelPath, doc: parsed })
        setPreviewErrorState(null)
        setPlanTitle(parsed.title || fileNameFromRelPath(selectedRelPath))
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setPreviewErrorState({
          relPath: selectedRelPath,
          message: err instanceof Error ? err.message : '解析 Markdown 计划失败'
        })
      })

    return () => {
      cancelled = true
    }
  }, [project.id, selectedRelPath, previewRetryNonce])

  const preview = selectedRelPath ? (previewState?.doc ?? null) : null
  const previewError =
    selectedRelPath && previewErrorState?.relPath === selectedRelPath
      ? previewErrorState.message
      : null
  const previewLoading =
    selectedRelPath !== null &&
    previewState?.relPath !== selectedRelPath &&
    previewError === null

  const handleRetryPreview = (): void => {
    if (!selectedRelPath) return
    setPreviewErrorState(null)
    setPreviewRetryNonce((n) => n + 1)
  }

  const handlePickLocalFile = async (): Promise<void> => {
    if (picking) return
    setPicking(true)
    try {
      const pickedRelPath = await window.workbenchApi.pickPlanMarkdownFile(project.id)
      if (!pickedRelPath) return

      setCustomCandidates((prev) => {
        if (prev.some((c) => c.relPath === pickedRelPath)) return prev
        return [
          {
            relPath: pickedRelPath,
            title: fileNameFromRelPath(pickedRelPath),
            mtimeMs: Date.now(),
            size: 0
          },
          ...prev
        ]
      })
      setSelectedRelPath(pickedRelPath)
    } catch (err) {
      host.showToast(
        err instanceof Error ? err.message : '无法选择该文件（请选择当前工程目录内的 .md 文件）',
        'error'
      )
    } finally {
      setPicking(false)
    }
  }

  const handleImport = async (): Promise<void> => {
    if (!selectedRelPath || importing) return
    setImporting(true)
    try {
      const trimmedTitle = planTitle.trim()
      const result = await useWorkStore.getState().importPlanFile(project.id, selectedRelPath, {
        ...(trimmedTitle ? { title: trimmedTitle } : {}),
        activate: true
      })
      useWorkStore.getState().setSelectedPlanId(result.plan.id)

      const summaryParts: string[] = []
      if (result.addedTasks > 0) summaryParts.push(`新增 ${result.addedTasks} 项`)
      if (result.updatedTasks > 0) summaryParts.push(`更新 ${result.updatedTasks} 项`)
      if (result.addedSteps > 0) summaryParts.push(`${result.addedSteps} 个步骤`)

      const detail = summaryParts.length > 0 ? `（${summaryParts.join('，')}）` : ''
      host.showToast(
        `已导入计划「${result.plan.title}」${detail}，并开启 .md 双向同步`,
        'success'
      )
      onClose()
    } catch (err) {
      host.showToast(err instanceof Error ? err.message : '导入计划失败，请稍后重试', 'error')
    } finally {
      setImporting(false)
    }
  }

  const handleTitleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Enter') {
      e.preventDefault()
      if (selectedRelPath && !importing && !previewError && !previewLoading) {
        void handleImport()
      }
    }
  }

  const totalStepCount = useMemo(() => {
    if (!preview) return 0
    let total = 0
    for (const task of preview.tasks) {
      total += task.steps.length
    }
    return total
  }, [preview])

  const existingPlan = selectedRelPath ? (existingPlanByPath.get(selectedRelPath) ?? null) : null
  const isPlaceholderPreview = previewLoading && preview !== null

  return (
    <DialogContent
      title="导入本地 .md 计划"
      className="h-[min(82vh,640px)] w-[min(760px,92vw)]"
    >
      {/* Main split body (fixed-height dialog, internal scrolling only, ZERO nested cards) */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left pane: candidate .md files + local file picker */}
        <aside className="flex w-[240px] shrink-0 flex-col border-r border-[var(--border-whisper)] bg-[var(--surface-sidebar)]/55">
          <div className="shrink-0 border-b border-[var(--border-whisper)] p-3">
            <Button
              variant="soft"
              size="sm"
              className="w-full justify-center"
              disabled={picking}
              onClick={() => void handlePickLocalFile()}
            >
              {picking ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <FolderOpen className="size-3.5" />
              )}
              <span>选择本地 .md 文件…</span>
            </Button>
          </div>

          <div className="flex h-8 shrink-0 items-center justify-between px-3 text-[11px] font-medium text-[var(--text-tertiary)] select-none">
            <span>自动发现 ({allCandidates.length})</span>
            <div className="-m-1 flex items-center gap-1 p-1">
              <button
                type="button"
                aria-pressed={includeArchived}
                onClick={() => {
                  const next = !includeArchived
                  setIncludeArchived(next)
                  void handleRefreshDiscoveries(next)
                }}
                className={cn(
                  'cursor-pointer rounded px-1.5 py-0.5 text-[10.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                  includeArchived
                    ? 'bg-[var(--surface-active)] text-[var(--text-primary)]'
                    : 'text-[var(--text-tertiary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-secondary)]'
                )}
              >
                含归档
              </button>
              <button
                type="button"
                aria-label="重新扫描计划文档"
                disabled={discovering}
                onClick={() => void handleRefreshDiscoveries()}
                className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-[var(--text-tertiary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-40"
              >
                <RefreshCw className={cn('size-3', discovering && 'animate-spin')} />
              </button>
            </div>
          </div>

          <div className="thin-scroll min-h-0 flex-1 overflow-y-auto px-2 pt-1 pb-3">
            {discovering && allCandidates.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-8 text-xs text-[var(--text-tertiary)]">
                <Loader2 className="size-3.5 animate-spin" />
                <span>扫描计划文档…</span>
              </div>
            ) : discoverError ? (
              <div className="bg-rose-500/[0.06] px-2.5 py-2 text-xs text-rose-600 dark:bg-rose-500/[0.12] dark:text-rose-400">
                {discoverError}
              </div>
            ) : allCandidates.length === 0 ? (
              <div className="px-2 py-6 text-xs leading-relaxed text-[var(--text-tertiary)]">
                未在工程常见目录发现计划 `.md` 文件，点击上方按钮手动选择本地文件。
              </div>
            ) : (
              <div className="space-y-0.5">
                {allCandidates.map((candidate) => {
                  const isSelected = selectedRelPath === candidate.relPath
                  const boundPlan = existingPlanByPath.get(candidate.relPath)
                  return (
                    <button
                      key={candidate.relPath}
                      type="button"
                      onClick={() => setSelectedRelPath(candidate.relPath)}
                      className={cn(
                        // Pure borderless rounded soft-fill selection (ZERO indicator bars, ZERO ring)
                        'flex w-full cursor-pointer flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left transition-[background-color,color] duration-120 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                        isSelected
                          ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
                      )}
                    >
                      <div className="flex items-center gap-1.5">
                        <FileText className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
                        <span className="min-w-0 flex-1 truncate text-[12.5px] text-[var(--text-primary)]">
                          {candidate.title || fileNameFromRelPath(candidate.relPath)}
                        </span>
                        {candidate.tier === 'triad' && (
                          <span className="shrink-0 rounded bg-[var(--surface-pill)] px-1 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                            三件套
                          </span>
                        )}
                        {candidate.bundle?.implStatus === 'blocked' && (
                          <span className="shrink-0 rounded bg-rose-500/10 px-1 py-0.5 text-[10px] font-medium text-rose-600 dark:text-rose-400">
                            已阻塞
                          </span>
                        )}
                        {candidate.isArchived && (
                          <span className="shrink-0 rounded bg-[var(--surface-pill)] px-1 py-0.5 text-[10px] text-[var(--text-tertiary)]">
                            归档
                          </span>
                        )}
                        {boundPlan && (
                          <span className="shrink-0 rounded bg-[var(--surface-pill)] px-1 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                            已绑定
                          </span>
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-2 pl-5 text-[11px] text-[var(--text-tertiary)]">
                        <span className="min-w-0 flex-1 truncate font-mono">
                          {candidate.relPath}
                        </span>
                        {candidate.size > 0 && (
                          <span className="shrink-0 tabular-nums">
                            {formatCompactBytes(candidate.size)}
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

        {/* Right pane: live parsed preview with anti-jitter opacity transition */}
        <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--surface-canvas)]">
          {!selectedRelPath ? (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
              <FileText className="size-8 text-[var(--text-tertiary)] opacity-55" strokeWidth={1.5} />
              <p className="text-sm font-medium text-[var(--text-primary)]">选择要导入的计划文档</p>
              <p className="max-w-xs text-xs leading-relaxed text-[var(--text-secondary)]">
                支持 Antigravity、Claude Code 计划与标准 Markdown Checklist，导入后任务与步骤勾选态自动双向同步。
              </p>
            </div>
          ) : previewError ? (
            <div className="flex min-h-0 flex-1 flex-col justify-center px-6">
              <div className="flex items-start gap-2.5 bg-rose-500/[0.06] px-4 py-3 text-xs leading-relaxed text-rose-600 dark:bg-rose-500/[0.12] dark:text-rose-400">
                <AlertCircle className="mt-0.5 size-4 shrink-0" />
                <div className="min-w-0 flex-1 space-y-2">
                  <p className="font-medium">无法预览 {selectedRelPath}</p>
                  <p className="opacity-90">{previewError}</p>
                  <Button
                    variant="soft"
                    size="sm"
                    onClick={handleRetryPreview}
                  >
                    重试解析
                  </Button>
                </div>
              </div>
            </div>
          ) : preview === null ? (
            <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-xs text-[var(--text-secondary)]">
              <Loader2 className="size-4 animate-spin" />
              <span>正在解析计划结构…</span>
            </div>
          ) : (
            <div
              className={cn(
                'flex min-h-0 flex-1 flex-col transition-opacity duration-150',
                isPlaceholderPreview && 'opacity-60'
              )}
            >
              {/* Preview summary header (flat, separated by 1px border-b) */}
              <div className="shrink-0 space-y-2 border-b border-[var(--border-whisper)] px-4 py-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <h3 className="truncate text-sm font-semibold text-[var(--text-primary)]">
                      {preview.title || fileNameFromRelPath(selectedRelPath)}
                    </h3>
                    <p className="mt-0.5 truncate font-mono text-[11px] text-[var(--text-tertiary)]">
                      {selectedRelPath}
                    </p>
                  </div>
                  <span className="shrink-0 rounded-md bg-[var(--surface-pill)] px-2 py-0.5 font-mono text-[11px] font-medium text-[var(--text-secondary)]">
                    {preview.suggestedCode}
                  </span>
                </div>

                {/* Single flat inline metrics strip (1px vertical dividers, zero cards) */}
                <div className="flex flex-wrap items-center divide-x divide-[var(--border-whisper)] text-xs text-[var(--text-secondary)]">
                  <span className="pr-2.5">{formatPlanImportFormat(preview.detectedFormat)}</span>
                  <span className="px-2.5 tabular-nums">{preview.tasks.length} 个任务</span>
                  <span className="px-2.5 tabular-nums">{totalStepCount} 个步骤</span>
                  {preview.bundle?.handoffStatus && (
                    <span className="px-2.5">交接: {preview.bundle.handoffStatus}</span>
                  )}
                  {preview.bundle?.implStatus && (
                    <span className="px-2.5">实施: {preview.bundle.implStatus}</span>
                  )}
                  {(preview.acceptanceCases?.length ?? 0) > 0 && (
                    <span className="px-2.5 tabular-nums">
                      {preview.acceptanceCases?.length} 个验收项
                    </span>
                  )}
                  {(preview.selfChecks?.length ?? 0) > 0 && (
                    <span className="px-2.5 tabular-nums">
                      {preview.selfChecks?.length} 条自查
                    </span>
                  )}
                  {(preview.blockers?.length ?? 0) > 0 && (
                    <span className="pl-2.5 font-medium text-rose-600 dark:text-rose-400 tabular-nums">
                      {preview.blockers?.length} 处阻塞
                    </span>
                  )}
                </div>

                {preview.goal.trim().length > 0 && (
                  <p className="line-clamp-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                    {preview.goal.trim()}
                  </p>
                )}

                {existingPlan && (
                  <div className="-mx-4 mt-1 bg-amber-500/[0.07] px-4 py-2 text-xs text-amber-700 dark:bg-amber-500/[0.12] dark:text-amber-300">
                    该文件已绑定至计划{' '}
                    <span className="font-mono font-medium">{existingPlan.code}</span>「
                    {existingPlan.title}」，重新导入将增量合并更新任务与步骤。
                  </div>
                )}
              </div>

              {/* Parsed tasks & steps flat list */}
              <div className="thin-scroll min-h-0 flex-1 overflow-y-auto">
                {preview.tasks.length === 0 ? (
                  <div className="px-4 py-10 text-center text-xs leading-relaxed text-[var(--text-tertiary)]">
                    未解析到标准任务标题或复选框条目。导入后仍会建立计划绑定，后续编辑 `.md`
                    新增任务将自动增量同步。
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--border-whisper)]">
                    {preview.tasks.map((task, idx) => (
                      <div key={`${task.sourceLine}-${idx}`} className="px-4 py-2.5">
                        <div className="flex items-center gap-2">
                          <StatusGlyph status={task.status} />
                          {task.code && (
                            <span className="shrink-0 font-mono text-[11.5px] text-[var(--text-tertiary)]">
                              {task.code}
                            </span>
                          )}
                          <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--text-primary)]">
                            {task.title}
                          </span>
                          {task.moduleTag.trim() && (
                            <span className="max-w-[96px] shrink-0 truncate rounded-md bg-[var(--surface-pill)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
                              {task.moduleTag.trim()}
                            </span>
                          )}
                          <PriorityGlyph priority={task.priority} />
                        </div>

                        {task.steps.length > 0 && (
                          <ul className="mt-1.5 space-y-1 pl-5">
                            {task.steps.map((step, stepIdx) => (
                              <li
                                key={`${step.sourceLine}-${stepIdx}`}
                                className="flex items-start gap-1.5 text-xs leading-5 text-[var(--text-secondary)]"
                              >
                                {step.isDone ? (
                                  <Check className="mt-0.5 size-3.5 shrink-0 text-emerald-500" />
                                ) : step.isInProgress ? (
                                  <span className="mt-1.5 size-2 shrink-0 rounded-full bg-sky-500" />
                                ) : (
                                  <Circle className="mt-1 size-3 shrink-0 text-[var(--text-tertiary)]" />
                                )}
                                <span
                                  className={cn(
                                    'min-w-0 flex-1 break-words',
                                    step.isDone && 'line-through opacity-65'
                                  )}
                                >
                                  {step.title}
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Footer: Editable plan title + primary import CTA */}
      <div className="flex shrink-0 items-center justify-between gap-3 border-t border-[var(--border-whisper)] bg-[var(--surface-elevated)] px-4 py-3">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <label
            htmlFor="import-plan-title-input"
            className="shrink-0 text-xs font-medium text-[var(--text-secondary)]"
          >
            计划标题
          </label>
          <input
            id="import-plan-title-input"
            type="text"
            value={selectedRelPath ? planTitle : ''}
            onChange={(e) => setPlanTitle(e.target.value)}
            onKeyDown={handleTitleKeyDown}
            disabled={!selectedRelPath || importing}
            placeholder="选择文档后自动识别标题…"
            className="h-8 min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus-visible:border-[var(--text-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-50"
          />
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={importing}>
            取消
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={!selectedRelPath || importing || Boolean(previewError) || previewLoading}
            onClick={() => void handleImport()}
          >
            {importing ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Sparkles className="size-3.5" />
            )}
            <span>导入并开启双向同步</span>
          </Button>
        </div>
      </div>
    </DialogContent>
  )
}

export function ImportPlanDialog({
  open,
  onOpenChange,
  project,
  plans,
  host
}: ImportPlanDialogProps): React.JSX.Element {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && project && (
        <ImportPlanDialogBody
          key={project.id}
          project={project}
          plans={plans}
          host={host}
          onClose={() => onOpenChange(false)}
        />
      )}
    </Dialog>
  )
}
