import { useEffect } from 'react'
import { create } from 'zustand'
import type { ProviderId, SlashCommandItem } from '@aidevlib/agent-chat-engine'
import {
  BUILTIN_SLASH_CHIP_CATEGORIES,
  type SlashCommandCategory
} from '@/components/composer/composer-token-nodes'
import { useWorkbenchStore } from './workbench-store'

const EMPTY_CLI_COMMANDS: SlashCommandItem[] = []
const CACHE_TTL_MS = 30_000

const WORKBENCH_RESERVED_COMMANDS = new Set<string>(
  Object.entries(BUILTIN_SLASH_CHIP_CATEGORIES)
    .filter(([, category]) => category === 'workbench')
    .map(([name]) => name)
)

export const DEFAULT_KNOWN_SLASH_CATEGORIES: ReadonlyMap<string, SlashCommandCategory> =
  new Map<string, SlashCommandCategory>(Object.entries(BUILTIN_SLASH_CHIP_CATEGORIES))

export function getSlashCatalogScopeKey(
  provider: ProviderId,
  projectRootPath?: string | null
): string {
  return `${provider}::${projectRootPath ?? ''}`
}

export function buildKnownCommandCategories(
  cliCommands: readonly SlashCommandItem[]
): ReadonlyMap<string, SlashCommandCategory> {
  const map = new Map<string, SlashCommandCategory>(DEFAULT_KNOWN_SLASH_CATEGORIES)
  for (const item of cliCommands) {
    const key = item.name.trim().toLowerCase()
    if (!key) continue
    if (WORKBENCH_RESERVED_COMMANDS.has(key)) {
      map.set(key, 'workbench')
      continue
    }
    map.set(
      key,
      item.category === 'skill'
        ? 'skill'
        : item.category === 'workbench'
          ? 'workbench'
          : 'agent'
    )
  }
  return map
}

interface SlashCommandStoreState {
  commandsByScope: Record<string, SlashCommandItem[]>
  categoriesByScope: Record<string, ReadonlyMap<string, SlashCommandCategory>>
  loadedAtByScope: Record<string, number>
  ensureLoaded: (
    provider: ProviderId,
    projectRootPath?: string | null,
    options?: { force?: boolean }
  ) => Promise<void>
}

const inflightByScope = new Map<string, Promise<void>>()

export const useSlashCommandStore = create<SlashCommandStoreState>((set, get) => ({
  commandsByScope: {},
  categoriesByScope: {},
  loadedAtByScope: {},

  ensureLoaded: async (provider, projectRootPath, options) => {
    if (typeof window === 'undefined' || typeof window.workbenchApi?.listSlashCommands !== 'function') {
      return
    }
    const scopeKey = getSlashCatalogScopeKey(provider, projectRootPath)
    const loadedAt = get().loadedAtByScope[scopeKey]
    if (!options?.force && loadedAt && Date.now() - loadedAt < CACHE_TTL_MS) {
      return
    }

    const existing = inflightByScope.get(scopeKey)
    if (existing) {
      return existing
    }

    const req = window.workbenchApi
      .listSlashCommands(provider, projectRootPath ?? undefined)
      .then((items) => {
        const categories = buildKnownCommandCategories(items)
        set((state) => ({
          commandsByScope: { ...state.commandsByScope, [scopeKey]: items },
          categoriesByScope: { ...state.categoriesByScope, [scopeKey]: categories },
          loadedAtByScope: { ...state.loadedAtByScope, [scopeKey]: Date.now() }
        }))
      })
      .catch(() => {
        set((state) => ({
          commandsByScope: state.commandsByScope[scopeKey]
            ? state.commandsByScope
            : { ...state.commandsByScope, [scopeKey]: EMPTY_CLI_COMMANDS },
          categoriesByScope: state.categoriesByScope[scopeKey]
            ? state.categoriesByScope
            : { ...state.categoriesByScope, [scopeKey]: DEFAULT_KNOWN_SLASH_CATEGORIES },
          loadedAtByScope: { ...state.loadedAtByScope, [scopeKey]: Date.now() }
        }))
      })
      .finally(() => {
        inflightByScope.delete(scopeKey)
      })

    inflightByScope.set(scopeKey, req)
    return req
  }
}))

export function useSlashCommandCatalog(
  provider: ProviderId,
  projectRootPath?: string | null
): {
  cliCommands: SlashCommandItem[]
  knownCategories: ReadonlyMap<string, SlashCommandCategory>
} {
  const scopeKey = getSlashCatalogScopeKey(provider, projectRootPath)
  const cliCommands =
    useSlashCommandStore((s) => s.commandsByScope[scopeKey]) ?? EMPTY_CLI_COMMANDS
  const knownCategories =
    useSlashCommandStore((s) => s.categoriesByScope[scopeKey]) ?? DEFAULT_KNOWN_SLASH_CATEGORIES

  useEffect(() => {
    void useSlashCommandStore.getState().ensureLoaded(provider, projectRootPath)
  }, [provider, projectRootPath])

  return { cliCommands, knownCategories }
}

/**
 * Subscribes cheaply to the active thread/project slash command & skill category map
 * so read-only user bubbles format built-in commands and discovered skills identically to the composer.
 */
export function useActiveKnownSlashCategories(): ReadonlyMap<string, SlashCommandCategory> {
  const scope = useWorkbenchStore((s) => {
    const activeThread = s.activeThreadId
      ? s.threads.find((t) => t.id === s.activeThreadId)
      : undefined
    const projectId = activeThread?.projectId ?? s.activeProjectId
    const project = projectId ? s.projects.find((p) => p.id === projectId) : undefined
    const projectPref = projectId ? s.preferencesByProject[projectId] : undefined
    const provider: ProviderId =
      activeThread?.provider ?? projectPref?.provider ?? s.settings.defaultProvider
    return `${provider}::${project?.rootPath ?? ''}`
  })

  const knownCategories =
    useSlashCommandStore((s) => s.categoriesByScope[scope]) ?? DEFAULT_KNOWN_SLASH_CATEGORIES

  useEffect(() => {
    const sepIdx = scope.indexOf('::')
    if (sepIdx <= 0) return
    const provider = scope.slice(0, sepIdx) as ProviderId
    const rootPath = scope.slice(sepIdx + 2) || null
    void useSlashCommandStore.getState().ensureLoaded(provider, rootPath)
  }, [scope])

  return knownCategories
}
