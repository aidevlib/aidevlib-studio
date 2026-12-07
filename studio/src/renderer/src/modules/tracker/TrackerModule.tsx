import { useMemo, useState } from 'react'
import {
  Bug,
  Check,
  ChevronDown,
  FolderTree,
  Layers,
  List,
  Plus,
  RotateCcw,
  Search,
  Tag,
  X
} from 'lucide-react'
import type { WorkItemPriority, WorkItemStatus } from '@aidevlib/agent-chat-engine'
import type { WorkbenchModuleProps } from '@/modules/module-registry'
import { useWorkStore } from '@/store/work-store'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTab } from '@/components/ui/tabs'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/menu'
import { PriorityGlyph, StatusGlyph } from '@/components/work/StatusGlyph'
import {
  WORK_ITEM_PRIORITIES,
  WORK_ITEM_PRIORITY_ORDER,
  WORK_ITEM_STATUSES,
  WORK_ITEM_STATUS_ORDER
} from '@/components/work/work-types'
import { cn } from '@/lib/cn'
import {
  DEFAULT_TRACKER_FILTERS,
  UNGROUPED_MODULE_LABEL,
  UNGROUPED_MODULE_VALUE,
  computeBugMetrics,
  computeFeatureMetrics,
  deriveModuleTags,
  filterTrackerItems,
  hasActiveFilters,
  type TrackerFilters,
  type TrackerTab
} from './tracker-utils'
import { FeatureCatalogView } from './FeatureCatalogView'
import { BugTrackerView } from './BugTrackerView'

interface MetricStripItem {
  label: string
  value: string | number
  suffix?: string
  valueClassName?: string
}

export default function TrackerModule({
  activeProject,
  openAssistantWithPrompt,
  host
}: WorkbenchModuleProps): React.JSX.Element {
  const workItems = useWorkStore((s) => s.workItems)
  const loading = useWorkStore((s) => s.loading)
  const openCreateDialog = useWorkStore((s) => s.openCreateDialog)

  const [activeTab, setActiveTab] = useState<TrackerTab>('feature')
  const [groupedByModule, setGroupedByModule] = useState(true)
  const [filtersByTab, setFiltersByTab] = useState<Record<TrackerTab, TrackerFilters>>({
    feature: DEFAULT_TRACKER_FILTERS,
    bug: DEFAULT_TRACKER_FILTERS
  })

  const allFeatures = useMemo(
    () => workItems.filter((item) => item.kind === 'feature'),
    [workItems]
  )
  const allBugs = useMemo(() => workItems.filter((item) => item.kind === 'bug'), [workItems])

  const activeItems = activeTab === 'feature' ? allFeatures : allBugs
  const rawFilters = filtersByTab[activeTab]

  const { tags: moduleTags, hasUngrouped } = useMemo(
    () => deriveModuleTags(activeItems),
    [activeItems]
  )

  const allProjectModules = useMemo(() => deriveModuleTags(workItems).tags, [workItems])

  // Normalize stale moduleTag filter if the module no longer exists in active tab items
  const effectiveFilters = useMemo<TrackerFilters>(() => {
    if (rawFilters.moduleTag === 'all') return rawFilters
    if (rawFilters.moduleTag === UNGROUPED_MODULE_VALUE) {
      return hasUngrouped ? rawFilters : { ...rawFilters, moduleTag: 'all' }
    }
    return moduleTags.includes(rawFilters.moduleTag)
      ? rawFilters
      : { ...rawFilters, moduleTag: 'all' }
  }, [rawFilters, moduleTags, hasUngrouped])

  const filteredItems = useMemo(
    () => filterTrackerItems(activeItems, effectiveFilters),
    [activeItems, effectiveFilters]
  )

  const featureMetrics = useMemo(() => computeFeatureMetrics(allFeatures), [allFeatures])
  const bugMetrics = useMemo(() => computeBugMetrics(allBugs), [allBugs])

  const metrics: MetricStripItem[] =
    activeTab === 'feature'
      ? [
          {
            label: '总功能数',
            value: featureMetrics.total
          },
          {
            label: '进行中 / 待验收',
            value: featureMetrics.activeOrReview,
            valueClassName:
              featureMetrics.activeOrReview > 0
                ? 'text-sky-600 dark:text-sky-400'
                : 'text-[var(--text-primary)]'
          },
          {
            label: '已完成',
            value: featureMetrics.done,
            suffix: `(${featureMetrics.completionPct}%)`,
            valueClassName:
              featureMetrics.done > 0
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-[var(--text-primary)]'
          },
          {
            label: '涉及模块数',
            value: featureMetrics.moduleCount
          }
        ]
      : [
          {
            label: '待处理缺陷',
            value: bugMetrics.openCount
          },
          {
            label: 'P0/P1 高优',
            value: bugMetrics.highPriorityOpen,
            valueClassName:
              bugMetrics.highPriorityOpen > 0
                ? 'text-rose-600 dark:text-rose-400'
                : 'text-[var(--text-primary)]'
          },
          {
            label: '修复中 / 待验收',
            value: bugMetrics.fixingOrReview,
            valueClassName:
              bugMetrics.fixingOrReview > 0
                ? 'text-sky-600 dark:text-sky-400'
                : 'text-[var(--text-primary)]'
          },
          {
            label: '已解决',
            value: bugMetrics.resolvedCount,
            valueClassName:
              bugMetrics.resolvedCount > 0
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-[var(--text-primary)]'
          }
        ]

  if (!activeProject) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center bg-[var(--surface-canvas)] px-6 text-sm text-[var(--text-secondary)]">
        请先选择一个本地工程以管理功能目录与缺陷台账
      </div>
    )
  }

  const updateCurrentFilters = (patch: Partial<TrackerFilters>): void => {
    setFiltersByTab((prev) => ({
      ...prev,
      [activeTab]: { ...prev[activeTab], ...patch }
    }))
  }

  const resetCurrentFilters = (): void => {
    setFiltersByTab((prev) => ({
      ...prev,
      [activeTab]: DEFAULT_TRACKER_FILTERS
    }))
  }

  const filtersActive = hasActiveFilters(effectiveFilters)

  const selectedStatusLabel =
    effectiveFilters.status === 'all'
      ? '全部状态'
      : WORK_ITEM_STATUSES[effectiveFilters.status].label

  const selectedPriorityLabel =
    effectiveFilters.priority === 'all'
      ? '全部优先级'
      : WORK_ITEM_PRIORITIES[effectiveFilters.priority].code

  const selectedModuleLabel =
    effectiveFilters.moduleTag === 'all'
      ? '全部模块'
      : effectiveFilters.moduleTag === UNGROUPED_MODULE_VALUE
        ? UNGROUPED_MODULE_LABEL
        : effectiveFilters.moduleTag

  const handleOpenAssistantBreakdown = (): void => {
    openAssistantWithPrompt(
      `请基于当前工程「${activeProject.name}」的文档与代码结构，帮我梳理核心功能目录（按模块分组）并提出建议的拆解计划。`
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--surface-canvas)]">
      {/* 1. Top Bar: borderless soft-fill Tabs switcher (left) + Feature layout toggle & Primary CTA (right) */}
      <div className="flex min-h-10 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-whisper)] bg-[var(--surface-canvas)] px-4 py-2">
        <Tabs
          value={activeTab}
          onValueChange={(value) => {
            if (value === 'feature' || value === 'bug') {
              setActiveTab(value)
            }
          }}
        >
          <TabsList size="sm" variant="pill">
            <TabsTab value="feature">
              <Layers className="size-3.5" />
              <span>功能目录</span>
              <span className="text-[11px] tabular-nums opacity-70">{allFeatures.length}</span>
            </TabsTab>
            <TabsTab value="bug">
              <Bug className="size-3.5" />
              <span>缺陷跟踪</span>
              <span className="text-[11px] tabular-nums opacity-70">{allBugs.length}</span>
            </TabsTab>
          </TabsList>
        </Tabs>

        <div className="flex shrink-0 items-center gap-2">
          {activeTab === 'feature' && (
            <Tabs
              value={groupedByModule ? 'grouped' : 'flat'}
              onValueChange={(value) => {
                if (value === 'grouped' || value === 'flat') {
                  setGroupedByModule(value === 'grouped')
                }
              }}
            >
              <TabsList size="sm" variant="pill">
                <TabsTab value="grouped">
                  <FolderTree className="size-3.5" />
                  <span>按模块</span>
                </TabsTab>
                <TabsTab value="flat">
                  <List className="size-3.5" />
                  <span>平铺</span>
                </TabsTab>
              </TabsList>
            </Tabs>
          )}

          <Button
            variant="primary"
            size="sm"
            onClick={() => openCreateDialog({ kind: activeTab })}
          >
            <Plus className="size-3.5" />
            <span>{activeTab === 'feature' ? '新建功能' : '记录缺陷'}</span>
          </Button>
        </div>
      </div>

      {/* 2. Single Flat Metrics Strip: 1px vertical dividers, ZERO bordered mini-cards */}
      <div className="shrink-0 border-b border-[var(--border-whisper)] bg-[var(--surface-sidebar)]/35 px-4 py-2">
        <div className="thin-scroll flex items-center divide-x divide-[var(--border-whisper)] overflow-x-auto">
          {metrics.map((metric, idx) => (
            <div
              key={metric.label}
              className={cn(
                'flex shrink-0 items-baseline gap-1.5 whitespace-nowrap',
                idx === 0 ? 'pr-3.5 pl-0' : idx === metrics.length - 1 ? 'pr-0 pl-3.5' : 'px-3.5'
              )}
            >
              <span className="text-[11.5px] text-[var(--text-tertiary)]">{metric.label}</span>
              <span
                className={cn(
                  'text-[13.5px] font-semibold tabular-nums',
                  metric.valueClassName ?? 'text-[var(--text-primary)]'
                )}
              >
                {metric.value}
              </span>
              {metric.suffix && (
                <span className="text-[11.5px] tabular-nums text-[var(--text-tertiary)]">
                  {metric.suffix}
                </span>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* 3. High-Density Filter Toolbar: p-1 -m-1 inside overflow-x-auto prevents focus-ring clipping */}
      <div className="shrink-0 border-b border-[var(--border-whisper)] bg-[var(--surface-canvas)] px-4 py-1.5">
        <div className="thin-scroll -m-1 flex items-center gap-1.5 overflow-x-auto p-1">
          {/* Search input (CJK IME guarded) */}
          <div className="relative flex min-w-[160px] max-w-[240px] flex-1 items-center">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-2.5 size-3.5 text-[var(--text-tertiary)]"
            />
            <input
              type="text"
              value={effectiveFilters.search}
              onChange={(e) => updateCurrentFilters({ search: e.target.value })}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Escape' && effectiveFilters.search) {
                  e.preventDefault()
                  updateCurrentFilters({ search: '' })
                } else if (e.key === 'Enter') {
                  e.preventDefault()
                }
              }}
              placeholder={
                activeTab === 'feature'
                  ? '搜索编号、功能名或模块…'
                  : '搜索编号、缺陷或报错…'
              }
              aria-label="筛选工作项"
              className="h-8 w-full rounded-lg bg-[var(--surface-pill)] pr-7 pl-8 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
            />
            {effectiveFilters.search && (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => updateCurrentFilters({ search: '' })}
                className="absolute right-1.5 inline-flex size-5 cursor-pointer items-center justify-center rounded-md text-[var(--text-tertiary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                <X className="size-3" />
              </button>
            )}
          </div>

          {/* Status filter */}
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <button
                  type="button"
                  className={cn(
                    'inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs transition-[background-color,color] duration-120 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                    effectiveFilters.status !== 'all'
                      ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                      : 'bg-[var(--surface-pill)] text-[var(--text-secondary)] hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)]'
                  )}
                >
                  {effectiveFilters.status !== 'all' && (
                    <StatusGlyph status={effectiveFilters.status} />
                  )}
                  <span>{selectedStatusLabel}</span>
                  <ChevronDown className="size-3 text-[var(--text-tertiary)]" />
                </button>
              }
            />
            <DropdownMenuContent side="bottom" align="start">
              <DropdownMenuItem onClick={() => updateCurrentFilters({ status: 'all' })}>
                <span className="flex-1">全部状态</span>
                {effectiveFilters.status === 'all' && <Check className="size-3.5" />}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {WORK_ITEM_STATUS_ORDER.map((status: WorkItemStatus) => (
                <DropdownMenuItem
                  key={status}
                  onClick={() => updateCurrentFilters({ status })}
                >
                  <StatusGlyph status={status} />
                  <span className="flex-1">{WORK_ITEM_STATUSES[status].label}</span>
                  {effectiveFilters.status === status && <Check className="size-3.5" />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Priority filter */}
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <button
                  type="button"
                  className={cn(
                    'inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs transition-[background-color,color] duration-120 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                    effectiveFilters.priority !== 'all'
                      ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                      : 'bg-[var(--surface-pill)] text-[var(--text-secondary)] hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)]'
                  )}
                >
                  {effectiveFilters.priority !== 'all' && (
                    <PriorityGlyph priority={effectiveFilters.priority} />
                  )}
                  <span>{selectedPriorityLabel}</span>
                  <ChevronDown className="size-3 text-[var(--text-tertiary)]" />
                </button>
              }
            />
            <DropdownMenuContent side="bottom" align="start">
              <DropdownMenuItem onClick={() => updateCurrentFilters({ priority: 'all' })}>
                <span className="flex-1">全部优先级</span>
                {effectiveFilters.priority === 'all' && <Check className="size-3.5" />}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {WORK_ITEM_PRIORITY_ORDER.map((priority: WorkItemPriority) => (
                <DropdownMenuItem
                  key={priority}
                  onClick={() => updateCurrentFilters({ priority })}
                >
                  <PriorityGlyph priority={priority} />
                  <span className="flex-1">{WORK_ITEM_PRIORITIES[priority].label}</span>
                  {effectiveFilters.priority === priority && <Check className="size-3.5" />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Dynamic Module Tag filter */}
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <button
                  type="button"
                  className={cn(
                    'inline-flex h-8 max-w-[144px] shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs transition-[background-color,color] duration-120 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                    effectiveFilters.moduleTag !== 'all'
                      ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                      : 'bg-[var(--surface-pill)] text-[var(--text-secondary)] hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)]'
                  )}
                >
                  <Tag className="size-3 shrink-0 text-[var(--text-tertiary)]" />
                  <span className="truncate">{selectedModuleLabel}</span>
                  <ChevronDown className="size-3 shrink-0 text-[var(--text-tertiary)]" />
                </button>
              }
            />
            <DropdownMenuContent side="bottom" align="start" className="max-h-72 overflow-y-auto">
              <DropdownMenuItem onClick={() => updateCurrentFilters({ moduleTag: 'all' })}>
                <span className="flex-1">全部模块</span>
                {effectiveFilters.moduleTag === 'all' && <Check className="size-3.5" />}
              </DropdownMenuItem>
              {(moduleTags.length > 0 || hasUngrouped) && <DropdownMenuSeparator />}
              {moduleTags.map((tag) => (
                <DropdownMenuItem
                  key={tag}
                  onClick={() => updateCurrentFilters({ moduleTag: tag })}
                >
                  <span className="flex-1 truncate">{tag}</span>
                  {effectiveFilters.moduleTag === tag && <Check className="size-3.5" />}
                </DropdownMenuItem>
              ))}
              {hasUngrouped && (
                <DropdownMenuItem
                  onClick={() => updateCurrentFilters({ moduleTag: UNGROUPED_MODULE_VALUE })}
                >
                  <span className="flex-1 text-[var(--text-secondary)]">
                    {UNGROUPED_MODULE_LABEL}
                  </span>
                  {effectiveFilters.moduleTag === UNGROUPED_MODULE_VALUE && (
                    <Check className="size-3.5" />
                  )}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>

          {filtersActive && (
            <div className="ml-auto flex shrink-0 items-center gap-1.5 pl-1">
              <span className="text-[11px] tabular-nums text-[var(--text-tertiary)] whitespace-nowrap">
                {filteredItems.length} / {activeItems.length}
              </span>
              <button
                type="button"
                onClick={resetCurrentFilters}
                className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2 text-xs text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                <RotateCcw className="size-3" />
                <span>重置</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 4. Main Content Stage */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {activeTab === 'feature' ? (
          <div className="thin-scroll flex min-h-0 flex-1 flex-col overflow-y-auto">
            <FeatureCatalogView
              key={activeProject.id}
              features={filteredItems}
              totalFeatureCount={allFeatures.length}
              groupedByModule={groupedByModule}
              loading={loading}
              host={host}
              onClearFilters={resetCurrentFilters}
              onFilterByModule={(moduleTag) => updateCurrentFilters({ moduleTag })}
              onOpenCreateFeature={() => openCreateDialog({ kind: 'feature' })}
              onOpenAssistantBreakdown={handleOpenAssistantBreakdown}
            />
          </div>
        ) : (
          <BugTrackerView
            key={activeProject.id}
            projectId={activeProject.id}
            bugs={filteredItems}
            totalBugCount={allBugs.length}
            existingModules={allProjectModules}
            loading={loading}
            host={host}
            onClearFilters={resetCurrentFilters}
            onFilterByModule={(moduleTag) => updateCurrentFilters({ moduleTag })}
            onOpenCreateBug={() => openCreateDialog({ kind: 'bug' })}
          />
        )}
      </div>
    </div>
  )
}
