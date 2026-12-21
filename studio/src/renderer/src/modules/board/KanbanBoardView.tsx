import { useMemo, useState } from 'react'
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCorners,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent
} from '@dnd-kit/core'
import { ArrowLeft, Plus } from 'lucide-react'
import type {
  ReorderWorkItemEntry,
  WorkItemRecord,
  WorkItemStatus
} from '@aidevlib/agent-chat-engine'
import type { TeamRunRecord } from '@shared/ipc-contract'
import type { WorkbenchModuleHostApi } from '@/modules/module-registry'
import type { TeamDetailTab } from '@/store/team-store'
import { useWorkStore } from '@/store/work-store'
import { Button } from '@/components/ui/button'
import { Tooltip } from '@/components/ui/tooltip'
import { StatusGlyph } from '@/components/work/StatusGlyph'
import {
  BOARD_LANE_STATUSES,
  WORK_ITEM_STATUSES,
  isBoardLaneStatus,
  parseWorkItemMeta,
  type BoardLaneStatus
} from '@/components/work/work-types'
import { cn } from '@/lib/cn'
import { KanbanCard, KanbanCardContent, type ParentRequirementSummary } from './KanbanCard'

export interface KanbanBoardViewProps {
  items: readonly WorkItemRecord[]
  allWorkItems: readonly WorkItemRecord[]
  host: WorkbenchModuleHostApi
  launchingWorkItemIds: Record<string, boolean>
  teamRunsByWorkItemId: Record<string, TeamRunRecord>
  unmetDepsByItemId?: Record<string, string[]>
  onlyBlocked: boolean
  isRefreshing: boolean
  onExitBlockedOnly: () => void
  onCreateInLane: (status: BoardLaneStatus) => void
  onOpenDetail: (id: string) => void
  onOpenTeamRun: (runId: string, tab?: TeamDetailTab) => void
  onMoveStatus: (item: WorkItemRecord, nextStatus: WorkItemStatus) => void
  onDelete: (item: WorkItemRecord) => void
  onLaunchAgent: (item: WorkItemRecord) => void
  onLaunchPlanPreflight?: (item: WorkItemRecord) => void
  onLaunchTeam: (item: WorkItemRecord) => void
}

const laneCollisionDetection: CollisionDetection = (args) => {
  const pointerHits = pointerWithin(args)
  if (pointerHits.length > 0) return pointerHits
  return closestCorners(args)
}

interface KanbanLaneColumnProps {
  status: BoardLaneStatus
  items: readonly WorkItemRecord[]
  host: WorkbenchModuleHostApi
  launchingWorkItemIds: Record<string, boolean>
  teamRunsByWorkItemId: Record<string, TeamRunRecord>
  parentRequirementByItemId: Record<string, ParentRequirementSummary>
  unmetDepsByItemId?: Record<string, string[]>
  isDraggingAny: boolean
  onCreateInLane: (status: BoardLaneStatus) => void
  onOpenDetail: (id: string) => void
  onOpenTeamRun: (runId: string, tab?: TeamDetailTab) => void
  onMoveStatus: (item: WorkItemRecord, nextStatus: WorkItemStatus) => void
  onDelete: (item: WorkItemRecord) => void
  onLaunchAgent: (item: WorkItemRecord) => void
  onLaunchPlanPreflight?: (item: WorkItemRecord) => void
  onLaunchTeam: (item: WorkItemRecord) => void
}

function KanbanLaneColumn({
  status,
  items,
  host,
  launchingWorkItemIds,
  teamRunsByWorkItemId,
  parentRequirementByItemId,
  unmetDepsByItemId,
  isDraggingAny,
  onCreateInLane,
  onOpenDetail,
  onOpenTeamRun,
  onMoveStatus,
  onDelete,
  onLaunchAgent,
  onLaunchPlanPreflight,
  onLaunchTeam
}: KanbanLaneColumnProps): React.JSX.Element {
  const { setNodeRef, isOver } = useDroppable({ id: status })
  const meta = WORK_ITEM_STATUSES[status]

  return (
    <section
      ref={setNodeRef}
      aria-label={`${meta.label} 泳道`}
      className={cn(
        // Borderless, radius-free full-height tinted column separated strictly by 1px vertical hairline
        'group/lane flex h-full min-w-[208px] flex-1 flex-col border-r border-[var(--border-whisper)] transition-colors duration-150 last:border-r-0',
        isOver ? 'bg-[var(--surface-active)]/45' : 'bg-[var(--surface-sidebar)]/40'
      )}
    >
      {/* Lane Header */}
      <header className="flex h-9 shrink-0 items-center justify-between gap-2 px-3">
        <div className="flex min-w-0 items-center gap-1.5">
          <StatusGlyph status={status} />
          <h2 className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">
            {meta.label}
          </h2>
          <span className="text-[11.5px] tabular-nums text-[var(--text-tertiary)]">
            {items.length}
          </span>
        </div>

        {/* Opacity-only hover trigger (NEVER display: none around Base UI Tooltip) */}
        <div className="pointer-events-none opacity-0 transition-opacity duration-120 group-focus-within/lane:pointer-events-auto group-focus-within/lane:opacity-100 group-hover/lane:pointer-events-auto group-hover/lane:opacity-100 group-has-[[data-popup-open]]/lane:pointer-events-auto group-has-[[data-popup-open]]/lane:opacity-100">
          <Tooltip content={`在「${meta.label}」新建任务`} side="bottom">
            <button
              type="button"
              aria-label={`在${meta.label}新建任务`}
              onClick={() => onCreateInLane(status)}
              className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-tertiary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              <Plus className="size-3.5" strokeWidth={1.85} />
            </button>
          </Tooltip>
        </div>
      </header>

      {/* Scrollable Card Stream (depth = 1: only KanbanCard carries a card surface) */}
      <div className="thin-scroll min-h-0 flex-1 space-y-2 overflow-y-auto px-2.5 pt-1 pb-4">
        {items.map((item) => (
          <KanbanCard
            key={item.id}
            item={item}
            host={host}
            isLaunching={Boolean(launchingWorkItemIds[item.id])}
            teamRun={teamRunsByWorkItemId[item.id] ?? null}
            parentRequirement={parentRequirementByItemId[item.id] ?? null}
            unmetDeps={unmetDepsByItemId?.[item.id]}
            onOpenDetail={onOpenDetail}
            onOpenTeamRun={onOpenTeamRun}
            onMoveStatus={onMoveStatus}
            onDelete={onDelete}
            onLaunchAgent={onLaunchAgent}
            onLaunchPlanPreflight={onLaunchPlanPreflight}
            onLaunchTeam={onLaunchTeam}
          />
        ))}

        {items.length === 0 && isDraggingAny && isOver && (
          <div className="flex h-16 items-center justify-center rounded-xl text-xs text-[var(--text-tertiary)]">
            释放以移至「{meta.label}」
          </div>
        )}
      </div>
    </section>
  )
}

export function KanbanBoardView({
  items,
  allWorkItems,
  host,
  launchingWorkItemIds,
  teamRunsByWorkItemId,
  unmetDepsByItemId,
  onlyBlocked,
  isRefreshing,
  onExitBlockedOnly,
  onCreateInLane,
  onOpenDetail,
  onOpenTeamRun,
  onMoveStatus,
  onDelete,
  onLaunchAgent,
  onLaunchPlanPreflight,
  onLaunchTeam
}: KanbanBoardViewProps): React.JSX.Element {
  const [activeDragId, setActiveDragId] = useState<string | null>(null)

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 6 }
    }),
    useSensor(KeyboardSensor)
  )

  const itemsByLane = useMemo(() => {
    const grouped: Record<BoardLaneStatus, WorkItemRecord[]> = {
      planning: [],
      todo: [],
      in_progress: [],
      in_review: [],
      done: []
    }
    for (const item of items) {
      if (isBoardLaneStatus(item.status)) {
        grouped[item.status].push(item)
      }
    }
    return grouped
  }, [items])

  const parentRequirementByItemId = useMemo(() => {
    const byId = new Map<string, WorkItemRecord>()
    for (const wi of allWorkItems) {
      byId.set(wi.id, wi)
    }
    const map: Record<string, ParentRequirementSummary> = {}
    for (const wi of items) {
      const meta = parseWorkItemMeta(wi.metaJson)
      const parentId =
        wi.parentId ??
        (typeof meta.requirementWorkItemId === 'string' && meta.requirementWorkItemId.trim()
          ? meta.requirementWorkItemId.trim()
          : null)
      if (!parentId || parentId === wi.id) continue
      const parent = byId.get(parentId)
      if (parent) {
        map[wi.id] = { id: parent.id, code: parent.code, title: parent.title }
      }
    }
    return map
  }, [allWorkItems, items])

  const activeDragItem = useMemo(
    () => (activeDragId ? (items.find((item) => item.id === activeDragId) ?? null) : null),
    [activeDragId, items]
  )

  const handleDragStart = (event: DragStartEvent): void => {
    setActiveDragId(String(event.active.id))
  }

  const handleDragCancel = (): void => {
    setActiveDragId(null)
  }

  const handleDragEnd = (event: DragEndEvent): void => {
    const { active, over } = event
    setActiveDragId(null)

    if (!over) return
    const targetKey = String(over.id)
    if (!isBoardLaneStatus(targetKey)) return

    const draggedId = String(active.id)
    const draggedItem = allWorkItems.find((w) => w.id === draggedId)
    if (!draggedItem || draggedItem.status === targetKey) return

    const existingInTarget = allWorkItems
      .filter((w) => w.status === targetKey && w.id !== draggedItem.id)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt)

    const updates: ReorderWorkItemEntry[] = [
      ...existingInTarget.map((w, idx) => ({
        id: w.id,
        status: targetKey,
        sortOrder: idx
      })),
      {
        id: draggedItem.id,
        status: targetKey,
        sortOrder: existingInTarget.length
      }
    ]

    void useWorkStore
      .getState()
      .reorderWorkItems(updates)
      .catch((err: unknown) => {
        host.showToast(
          err instanceof Error ? err.message : '移动任务状态失败，请稍后重试',
          'error'
        )
      })
  }

  if (onlyBlocked) {
    const blockedItems = items.filter((item) => item.status === 'blocked')
    return (
      <div
        className={cn(
          'flex min-h-0 flex-1 flex-col bg-[var(--surface-sidebar)]/55 transition-opacity duration-150',
          isRefreshing && 'opacity-70'
        )}
      >
        <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-whisper)] bg-rose-500/[0.05] px-4 dark:bg-rose-500/[0.1]">
          <div className="flex items-center gap-2 text-xs font-medium text-rose-700 dark:text-rose-300">
            <StatusGlyph status="blocked" />
            <span>已阻塞工作项</span>
            <span className="tabular-nums opacity-75">({blockedItems.length})</span>
          </div>
          <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={onExitBlockedOnly}>
            <ArrowLeft className="size-3.5" />
            返回看板泳道
          </Button>
        </div>

        <div className="thin-scroll min-h-0 flex-1 overflow-y-auto p-4">
          {blockedItems.length === 0 ? (
            <div className="flex h-full items-center justify-center text-xs text-[var(--text-tertiary)]">
              当前筛选条件下没有已阻塞工作项
            </div>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-2.5">
              {blockedItems.map((item) => (
                <KanbanCard
                  key={item.id}
                  item={item}
                  host={host}
                  draggable={false}
                  isLaunching={Boolean(launchingWorkItemIds[item.id])}
                  teamRun={teamRunsByWorkItemId[item.id] ?? null}
                  parentRequirement={parentRequirementByItemId[item.id] ?? null}
                  unmetDeps={unmetDepsByItemId?.[item.id]}
                  onOpenDetail={onOpenDetail}
                  onOpenTeamRun={onOpenTeamRun}
                  onMoveStatus={onMoveStatus}
                  onDelete={onDelete}
                  onLaunchAgent={onLaunchAgent}
                  onLaunchPlanPreflight={onLaunchPlanPreflight}
                  onLaunchTeam={onLaunchTeam}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={laneCollisionDetection}
      onDragStart={handleDragStart}
      onDragCancel={handleDragCancel}
      onDragEnd={handleDragEnd}
    >
      <div
        className={cn(
          'thin-scroll flex min-h-0 flex-1 overflow-x-auto bg-[var(--surface-canvas)] transition-opacity duration-150',
          isRefreshing && 'opacity-70'
        )}
      >
        {BOARD_LANE_STATUSES.map((laneStatus) => (
          <KanbanLaneColumn
            key={laneStatus}
            status={laneStatus}
            items={itemsByLane[laneStatus]}
            host={host}
            launchingWorkItemIds={launchingWorkItemIds}
            teamRunsByWorkItemId={teamRunsByWorkItemId}
            parentRequirementByItemId={parentRequirementByItemId}
            unmetDepsByItemId={unmetDepsByItemId}
            isDraggingAny={activeDragId !== null}
            onCreateInLane={onCreateInLane}
            onOpenDetail={onOpenDetail}
            onOpenTeamRun={onOpenTeamRun}
            onMoveStatus={onMoveStatus}
            onDelete={onDelete}
            onLaunchAgent={onLaunchAgent}
            onLaunchPlanPreflight={onLaunchPlanPreflight}
            onLaunchTeam={onLaunchTeam}
          />
        ))}
      </div>

      <DragOverlay dropAnimation={null}>
        {activeDragItem ? (
          <KanbanCardContent
            item={activeDragItem}
            host={host}
            isLaunching={Boolean(launchingWorkItemIds[activeDragItem.id])}
            teamRun={teamRunsByWorkItemId[activeDragItem.id] ?? null}
            parentRequirement={parentRequirementByItemId[activeDragItem.id] ?? null}
            unmetDeps={unmetDepsByItemId?.[activeDragItem.id]}
            isOverlay
            onOpenDetail={onOpenDetail}
            onOpenTeamRun={onOpenTeamRun}
            onMoveStatus={onMoveStatus}
            onDelete={onDelete}
            onLaunchAgent={onLaunchAgent}
            onLaunchPlanPreflight={onLaunchPlanPreflight}
            onLaunchTeam={onLaunchTeam}
          />
        ) : null}
      </DragOverlay>
    </DndContext>
  )
}
