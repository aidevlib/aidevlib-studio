import type { WorkItemRecord } from '@aidevlib/agent-chat-engine'
import type { PlanImportFormat } from '@shared/ipc-contract'
import type { WorkbenchModuleHostApi } from '@/modules/module-registry'
import { useWorkbenchStore } from '@/store/workbench-store'

export interface StepProgress {
  done: number
  total: number
}

export function getStepProgress(item: WorkItemRecord): StepProgress {
  const steps = item.steps ?? []
  if (steps.length === 0) {
    return { done: 0, total: 0 }
  }
  let done = 0
  for (const step of steps) {
    if (step.isDone) done += 1
  }
  return { done, total: steps.length }
}

/**
 * Focuses the work item's active Agent thread (if present) and opens the right Copilot drawer.
 */
export function openWorkItemCopilot(item: WorkItemRecord, host: WorkbenchModuleHostApi): void {
  if (item.activeThreadId) {
    void useWorkbenchStore.getState().selectThread(item.activeThreadId)
  }
  host.openCopilot({
    entityType: 'work_item',
    entityId: item.id,
    label: `${item.code} ${item.title}`
  })
}

export function formatPlanImportFormat(format: PlanImportFormat): string {
  switch (format) {
    case 'antigravity':
      return 'Antigravity 计划'
    case 'claude':
      return 'Claude 计划'
    case 'checklist':
      return 'Checklist 清单'
    case 'generic':
      return '通用 Markdown'
  }
}

export function formatCompactBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`
  return `${(kb / 1024).toFixed(1)} MB`
}
