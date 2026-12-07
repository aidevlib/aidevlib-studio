import * as React from 'react'
import { Kanban, ListChecks } from 'lucide-react'
import type { ProjectRecord, ThreadKind } from '@aidevlib/agent-chat-engine'
import type { ToastKind } from '@/components/ui/toast'

export type WorkbenchModuleScope = 'global' | 'project'

export type WorkbenchModulePlacement = 'right_pane'

export type ProjectPluginId = 'board' | 'tracker'

export type RightDrawerTab = 'files' | 'git' | 'terminal' | 'preview' | 'board' | 'tracker'

export interface CopilotContext {
  entityType: 'work_item' | 'doc' | 'prototype'
  entityId: string
  label: string
  seedPrompt?: string
}

export interface KnowledgeHit {
  docId: string
  relPath: string
  title: string
  headingPath: string
  snippet: string
  score: number
}

export interface LaunchDedicatedThreadInput {
  kind: Extract<ThreadKind, 'task_exec' | 'bug_fix' | 'doc_assist' | 'prototype'>
  title: string
  workItemId?: string
  initialPrompt: string
  /** Retained for caller compatibility; dedicated threads always open in Main Chat beside the right pane. */
  openIn?: 'copilot' | 'main_chat'
}

export interface WorkbenchModuleHostApi {
  /** Focuses/seeds the Main Chat composer directly with optional entity context (legacy alias for inline collaboration). */
  openCopilot: (ctx?: CopilotContext) => void
  /** Seeds and focuses the Main Chat composer with a prompt string. */
  openAssistantWithPrompt: (prompt: string) => void
  /** Creates or focuses a dedicated Agent thread in Main Chat and immediately executes it. */
  launchDedicatedThread: (input: LaunchDedicatedThreadInput) => Promise<string>
  /** Opens a specific Right Side Pane tab or project plugin (e.g. Git diff, file explorer, board, tracker). */
  openRightDrawer: (tab: RightDrawerTab, focusFile?: string) => void
  /** Closes the Right Side Pane and returns to pure Main Chat. */
  closeRightDrawer: () => void
  /** Queries local hybrid RAG project knowledge (Phase 3 hook; currently returns an empty array). */
  searchKnowledge: (query: string, topK?: number) => Promise<KnowledgeHit[]>
  /** Displays a top-centered global toast notification. */
  showToast: (message: string, tone?: ToastKind) => void
}

export interface WorkbenchModuleProps {
  activeProject: ProjectRecord | null
  openAssistantWithPrompt: (prompt: string) => void
  host: WorkbenchModuleHostApi
}

export interface WorkbenchModuleDefinition {
  id: string
  label: string
  icon: React.ComponentType<{ className?: string }>
  order: number
  /** 'project' plugins are available whenever a local project is active. */
  scope: WorkbenchModuleScope
  /** Project plugins render inside the Right Side Pane alongside Main Chat. */
  placement: WorkbenchModulePlacement
  /** Whether enabled by default; heavy plugins can be toggled per project later. */
  defaultEnabled?: boolean
  /** Lazy-loaded plugin view component rendered inside RightWorkspaceDrawer. */
  loadComponent?: () => Promise<{ default: React.ComponentType<WorkbenchModuleProps> }>
}

const registry: WorkbenchModuleDefinition[] = [
  {
    id: 'board',
    label: '看板与任务',
    icon: Kanban,
    order: 10,
    scope: 'project',
    placement: 'right_pane',
    defaultEnabled: true,
    loadComponent: () => import('./board/BoardModule')
  },
  {
    id: 'tracker',
    label: '功能与缺陷',
    icon: ListChecks,
    order: 20,
    scope: 'project',
    placement: 'right_pane',
    defaultEnabled: true,
    loadComponent: () => import('./tracker/TrackerModule')
  }
]

export const WORKBENCH_MODULES: readonly WorkbenchModuleDefinition[] = registry

const lazyComponents = new Map<
  string,
  React.LazyExoticComponent<React.ComponentType<WorkbenchModuleProps>>
>()

for (const mod of registry) {
  if (mod.loadComponent) {
    lazyComponents.set(mod.id, React.lazy(mod.loadComponent))
  }
}

export function registerWorkbenchModule(definition: WorkbenchModuleDefinition): void {
  if (registry.some((m) => m.id === definition.id)) return
  registry.push(definition)
  registry.sort((a, b) => a.order - b.order)
  if (definition.loadComponent) {
    lazyComponents.set(definition.id, React.lazy(definition.loadComponent))
  }
}

export function isProjectPluginId(id: string): id is ProjectPluginId {
  return id === 'board' || id === 'tracker'
}

export function getProjectPlugins(): readonly WorkbenchModuleDefinition[] {
  return registry.filter(
    (m) => m.scope === 'project' && m.placement === 'right_pane' && m.defaultEnabled !== false
  )
}

export function getWorkbenchModule(moduleId: string): WorkbenchModuleDefinition | undefined {
  return registry.find((m) => m.id === moduleId)
}

export function renderWorkbenchModule(
  moduleId: string,
  props: WorkbenchModuleProps
): React.JSX.Element | null {
  const LazyComponent = lazyComponents.get(moduleId)
  if (!LazyComponent) return null
  return React.createElement(LazyComponent, props)
}

export const WorkbenchHostContext = React.createContext<WorkbenchModuleHostApi | null>(null)

export function useWorkbenchHost(): WorkbenchModuleHostApi {
  const host = React.useContext(WorkbenchHostContext)
  if (!host) {
    throw new Error('useWorkbenchHost must be used within a WorkbenchHostContext.Provider')
  }
  return host
}
