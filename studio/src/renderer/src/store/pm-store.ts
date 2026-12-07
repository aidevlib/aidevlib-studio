import { create } from 'zustand'
import type {
  BotRecord,
  CreateMilestoneInput,
  CreateSpecPackageInput,
  ProjectMilestoneRecord,
  ProjectPortfolioSummary,
  ProjectRoleRecord,
  SpecPackageRecord,
  UpdateMilestonePatch,
  UpdateProjectRolePatch,
  UpdateSpecPackagePatch,
  UpsertProjectRoleInput,
  WorkItemRecord
} from '@aidevlib/agent-chat-engine'
import type {
  PmArchiveSpecPackInput,
  PmArchiveSpecPackResult,
  PmDecomposeSpecPackInput,
  PmDecomposeSpecPackResult,
  PmGenerateSpecPackInput,
  PmGenerateSpecPackResult,
  PmSignoffSpecPackInput,
  PmSyncEvent
} from '@shared/ipc-contract'

function sortMilestones(list: readonly ProjectMilestoneRecord[]): ProjectMilestoneRecord[] {
  return [...list].sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder
    const ta = a.targetDate ?? Number.MAX_SAFE_INTEGER
    const tb = b.targetDate ?? Number.MAX_SAFE_INTEGER
    if (ta !== tb) return ta - tb
    return a.createdAt - b.createdAt
  })
}

function sortRoles(list: readonly ProjectRoleRecord[]): ProjectRoleRecord[] {
  return [...list].sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt)
}

function sortSpecs(list: readonly SpecPackageRecord[]): SpecPackageRecord[] {
  return [...list].sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt)
}

function upsertById<T extends { id: string }>(list: readonly T[], item: T): T[] {
  const exists = list.some((entry) => entry.id === item.id)
  return exists ? list.map((entry) => (entry.id === item.id ? item : entry)) : [...list, item]
}

export interface PmStoreState {
  portfolio: ProjectPortfolioSummary | null
  portfolioLoading: boolean

  projectId: string | null
  milestones: ProjectMilestoneRecord[]
  roles: ProjectRoleRecord[]
  specPackages: SpecPackageRecord[]
  bots: BotRecord[]
  specWorkItemsBySpecId: Record<string, WorkItemRecord[]>
  loadingProject: boolean
  selectedSpecId: string | null

  // Lifecycle & loading
  loadPortfolio: (projectId?: string | null) => Promise<void>
  loadProjectPmData: (projectId: string | null) => Promise<void>
  loadBotsList: () => Promise<BotRecord[]>
  loadSpecWorkItems: (projectId: string, specPackageId: string) => Promise<WorkItemRecord[]>
  setSelectedSpecId: (specId: string | null) => void
  subscribePmEvents: () => () => void

  // Milestones
  createMilestone: (input: CreateMilestoneInput) => Promise<ProjectMilestoneRecord>
  updateMilestone: (
    milestoneId: string,
    patch: UpdateMilestonePatch
  ) => Promise<ProjectMilestoneRecord | null>
  deleteMilestone: (milestoneId: string) => Promise<void>

  // Roles
  ensureDefaultRoles: (projectId: string) => Promise<ProjectRoleRecord[]>
  upsertRole: (input: UpsertProjectRoleInput) => Promise<ProjectRoleRecord>
  updateRole: (
    roleId: string,
    patch: UpdateProjectRolePatch
  ) => Promise<ProjectRoleRecord | null>
  deleteRole: (roleId: string) => Promise<void>

  // Spec Packages
  createSpecPackage: (input: CreateSpecPackageInput) => Promise<SpecPackageRecord>
  updateSpecPackage: (
    specPackageId: string,
    patch: UpdateSpecPackagePatch
  ) => Promise<SpecPackageRecord | null>
  deleteSpecPackage: (specPackageId: string) => Promise<void>
  generateSpecDocs: (input: PmGenerateSpecPackInput) => Promise<PmGenerateSpecPackResult>
  decomposeSpec: (input: PmDecomposeSpecPackInput) => Promise<PmDecomposeSpecPackResult>
  signoffSpec: (input: PmSignoffSpecPackInput) => Promise<SpecPackageRecord | null>
  archiveSpec: (input: PmArchiveSpecPackInput) => Promise<PmArchiveSpecPackResult>
}

let portfolioLoadToken = 0
let projectLoadToken = 0

export const usePmStore = create<PmStoreState>((set, get) => ({
  portfolio: null,
  portfolioLoading: false,

  projectId: null,
  milestones: [],
  roles: [],
  specPackages: [],
  bots: [],
  specWorkItemsBySpecId: {},
  loadingProject: false,
  selectedSpecId: null,

  loadPortfolio: async (projectId) => {
    const token = ++portfolioLoadToken
    set({ portfolioLoading: true })
    try {
      const summary = await window.workbenchApi.getPortfolioSummary(projectId ?? undefined)
      if (token !== portfolioLoadToken) return
      set({ portfolio: summary, portfolioLoading: false })
    } catch {
      if (token !== portfolioLoadToken) return
      set({ portfolioLoading: false })
    }
  },

  loadBotsList: async () => {
    try {
      const bots = await window.workbenchApi.listBots()
      set({ bots })
      return bots
    } catch {
      return get().bots
    }
  },

  loadProjectPmData: async (projectId) => {
    const token = ++projectLoadToken
    if (!projectId) {
      set({
        projectId: null,
        loadingProject: false
      })
      await Promise.all([get().loadPortfolio(null), get().loadBotsList()])
      return
    }

    // Keep previous data dimmed (anti-jitter) while fetching new project scope
    set({ projectId, loadingProject: true })
    try {
      const [milestones, roles, specPackages, bots, portfolio] = await Promise.all([
        window.workbenchApi.listMilestones(projectId),
        window.workbenchApi.ensureDefaultProjectRoles(projectId),
        window.workbenchApi.listSpecPackages(projectId),
        window.workbenchApi.listBots(),
        window.workbenchApi.getPortfolioSummary(projectId)
      ])
      if (token !== projectLoadToken) return
      const sortedSpecs = sortSpecs(specPackages)
      const currentSelected = get().selectedSpecId
      const nextSelectedSpecId =
        currentSelected && sortedSpecs.some((sp) => sp.id === currentSelected)
          ? currentSelected
          : (sortedSpecs[0]?.id ?? null)

      set({
        projectId,
        milestones: sortMilestones(milestones),
        roles: sortRoles(roles),
        specPackages: sortedSpecs,
        bots,
        portfolio,
        selectedSpecId: nextSelectedSpecId,
        loadingProject: false
      })

      if (nextSelectedSpecId) {
        void get().loadSpecWorkItems(projectId, nextSelectedSpecId)
      }
    } catch {
      if (token !== projectLoadToken) return
      set({ loadingProject: false })
    }
  },

  loadSpecWorkItems: async (projectId, specPackageId) => {
    try {
      const items = await window.workbenchApi.listWorkItems(projectId, { specPackageId })
      set((s) => ({
        specWorkItemsBySpecId: {
          ...s.specWorkItemsBySpecId,
          [specPackageId]: items
        }
      }))
      return items
    } catch {
      return get().specWorkItemsBySpecId[specPackageId] ?? []
    }
  },

  setSelectedSpecId: (specId) => {
    set({ selectedSpecId: specId })
    const { projectId } = get()
    if (specId && projectId) {
      void get().loadSpecWorkItems(projectId, specId)
    }
  },

  subscribePmEvents: () => {
    const offPm = window.workbenchApi.onPmEvent((event: PmSyncEvent) => {
      const state = get()
      const matchesScope = state.projectId !== null && event.projectId === state.projectId

      switch (event.type) {
        case 'milestone.updated': {
          if (matchesScope) {
            set((s) => ({
              milestones: sortMilestones(upsertById(s.milestones, event.milestone))
            }))
          }
          break
        }
        case 'milestone.deleted': {
          if (matchesScope) {
            set((s) => ({
              milestones: s.milestones.filter((m) => m.id !== event.milestoneId)
            }))
          }
          break
        }
        case 'role.updated': {
          if (matchesScope) {
            set((s) => ({
              roles: sortRoles(upsertById(s.roles, event.role))
            }))
          }
          break
        }
        case 'role.deleted': {
          if (matchesScope) {
            set((s) => ({
              roles: s.roles.filter((r) => r.id !== event.roleId)
            }))
          }
          break
        }
        case 'spec.updated': {
          if (matchesScope) {
            set((s) => ({
              specPackages: sortSpecs(upsertById(s.specPackages, event.specPackage))
            }))
          }
          break
        }
        case 'spec.deleted': {
          if (matchesScope) {
            set((s) => {
              const remaining = s.specPackages.filter((sp) => sp.id !== event.specPackageId)
              const nextSelected =
                s.selectedSpecId === event.specPackageId
                  ? (remaining[0]?.id ?? null)
                  : s.selectedSpecId
              return {
                specPackages: remaining,
                selectedSpecId: nextSelected
              }
            })
          }
          break
        }
      }

      void get().loadPortfolio(state.projectId)
    })

    const offBot = window.workbenchApi.onBotEvent((event) => {
      if (event.type === 'bot-updated' || event.type === 'bot-deleted') {
        void get().loadBotsList()
      }
      if (
        event.type === 'bot-updated' ||
        event.type === 'bot-deleted' ||
        event.type === 'escalation-updated' ||
        event.type === 'patrol-finished'
      ) {
        void get().loadPortfolio(get().projectId)
      }
    })

    return () => {
      offPm()
      offBot()
    }
  },

  createMilestone: async (input) => {
    const created = await window.workbenchApi.createMilestone(input)
    if (get().projectId === created.projectId) {
      set((s) => ({
        milestones: sortMilestones(upsertById(s.milestones, created))
      }))
    }
    void get().loadPortfolio(get().projectId)
    return created
  },

  updateMilestone: async (milestoneId, patch) => {
    const updated = await window.workbenchApi.updateMilestone(milestoneId, patch)
    if (updated && get().projectId === updated.projectId) {
      set((s) => ({
        milestones: sortMilestones(upsertById(s.milestones, updated))
      }))
    }
    void get().loadPortfolio(get().projectId)
    return updated
  },

  deleteMilestone: async (milestoneId) => {
    await window.workbenchApi.deleteMilestone(milestoneId)
    set((s) => ({
      milestones: s.milestones.filter((m) => m.id !== milestoneId)
    }))
    void get().loadPortfolio(get().projectId)
  },

  ensureDefaultRoles: async (projectId) => {
    const roles = await window.workbenchApi.ensureDefaultProjectRoles(projectId)
    if (get().projectId === projectId) {
      set({ roles: sortRoles(roles) })
    }
    void get().loadPortfolio(get().projectId)
    return roles
  },

  upsertRole: async (input) => {
    const saved = await window.workbenchApi.upsertProjectRole(input)
    if (get().projectId === saved.projectId) {
      set((s) => ({
        roles: sortRoles(upsertById(s.roles, saved))
      }))
    }
    void get().loadPortfolio(get().projectId)
    return saved
  },

  updateRole: async (roleId, patch) => {
    const updated = await window.workbenchApi.updateProjectRole(roleId, patch)
    if (updated && get().projectId === updated.projectId) {
      set((s) => ({
        roles: sortRoles(upsertById(s.roles, updated))
      }))
    }
    void get().loadPortfolio(get().projectId)
    return updated
  },

  deleteRole: async (roleId) => {
    await window.workbenchApi.deleteProjectRole(roleId)
    set((s) => ({
      roles: s.roles.filter((r) => r.id !== roleId)
    }))
    void get().loadPortfolio(get().projectId)
  },

  createSpecPackage: async (input) => {
    const created = await window.workbenchApi.createSpecPackage(input)
    if (get().projectId === created.projectId) {
      set((s) => ({
        specPackages: sortSpecs(upsertById(s.specPackages, created)),
        selectedSpecId: created.id
      }))
    }
    void get().loadPortfolio(get().projectId)
    return created
  },

  updateSpecPackage: async (specPackageId, patch) => {
    const updated = await window.workbenchApi.updateSpecPackage(specPackageId, patch)
    if (updated && get().projectId === updated.projectId) {
      set((s) => ({
        specPackages: sortSpecs(upsertById(s.specPackages, updated))
      }))
    }
    void get().loadPortfolio(get().projectId)
    return updated
  },

  deleteSpecPackage: async (specPackageId) => {
    await window.workbenchApi.deleteSpecPackage(specPackageId)
    set((s) => {
      const remaining = s.specPackages.filter((sp) => sp.id !== specPackageId)
      const nextSelected =
        s.selectedSpecId === specPackageId ? (remaining[0]?.id ?? null) : s.selectedSpecId
      const nextWorkItems = { ...s.specWorkItemsBySpecId }
      delete nextWorkItems[specPackageId]
      return {
        specPackages: remaining,
        selectedSpecId: nextSelected,
        specWorkItemsBySpecId: nextWorkItems
      }
    })
    void get().loadPortfolio(get().projectId)
  },

  generateSpecDocs: async (input) => {
    const result = await window.workbenchApi.generateSpecPackageDocs(input)
    if (get().projectId === result.specPackage.projectId) {
      set((s) => ({
        specPackages: sortSpecs(upsertById(s.specPackages, result.specPackage))
      }))
    }
    void get().loadPortfolio(get().projectId)
    return result
  },

  decomposeSpec: async (input) => {
    const result = await window.workbenchApi.decomposeSpecPackage(input)
    if (get().projectId === result.specPackage.projectId) {
      set((s) => ({
        specPackages: sortSpecs(upsertById(s.specPackages, result.specPackage))
      }))
      void get().loadSpecWorkItems(result.specPackage.projectId, result.specPackage.id)
    }
    void get().loadPortfolio(get().projectId)
    return result
  },

  signoffSpec: async (input) => {
    const updated = await window.workbenchApi.signoffSpecPackage(input)
    if (updated && get().projectId === updated.projectId) {
      set((s) => ({
        specPackages: sortSpecs(upsertById(s.specPackages, updated))
      }))
    }
    void get().loadPortfolio(get().projectId)
    return updated
  },

  archiveSpec: async (input) => {
    const result = await window.workbenchApi.archiveSpecPackage(input)
    if (get().projectId === result.specPackage.projectId) {
      set((s) => ({
        specPackages: sortSpecs(upsertById(s.specPackages, result.specPackage))
      }))
    }
    void get().loadPortfolio(get().projectId)
    return result
  }
}))
