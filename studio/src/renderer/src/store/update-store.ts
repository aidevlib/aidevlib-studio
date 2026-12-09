import { create } from 'zustand'
import {
  APP_GITHUB_URL,
  APP_LICENSE,
  APP_RELEASES_URL,
  type AppUpdatePreferencesPatch,
  type AppUpdateState,
  type ReleaseNoteEntry
} from '@shared/update-contract'
import { showToast } from '@/components/ui/toast'

const INITIAL_UPDATE_STATE: AppUpdateState = {
  currentVersion: typeof __AIDEVLIB_APP_VERSION__ !== 'undefined' ? __AIDEVLIB_APP_VERSION__ : '0.1.0',
  license: APP_LICENSE,
  repoUrl: APP_GITHUB_URL,
  releasesUrl: APP_RELEASES_URL,
  status: 'idle',
  canAutoInstall: false,
  autoInstallHint: null,
  latestVersion: null,
  latestReleaseUrl: null,
  latestReleaseNotes: null,
  latestPublishedAt: null,
  progress: null,
  errorMessage: null,
  checkedAt: null,
  autoCheckEnabled: true,
  ignoredVersion: null
}

interface UpdateStoreState {
  state: AppUpdateState
  releaseNotes: ReleaseNoteEntry[]
  notesLoaded: boolean
  notesLoading: boolean
  changelogOpen: boolean
  selectedChangelogVersion: string | null

  init: () => () => void
  refreshState: () => Promise<void>
  checkForUpdates: () => Promise<AppUpdateState>
  downloadUpdate: () => Promise<AppUpdateState>
  quitAndInstall: () => Promise<{ ok: boolean; error?: string }>
  loadReleaseNotes: (forceRefresh?: boolean) => Promise<ReleaseNoteEntry[]>
  updatePreferences: (patch: AppUpdatePreferencesPatch) => Promise<AppUpdateState>
  openChangelog: (version?: string | null) => void
  setChangelogOpen: (open: boolean) => void
  setSelectedChangelogVersion: (version: string | null) => void
}

export const useUpdateStore = create<UpdateStoreState>((set, get) => ({
  state: INITIAL_UPDATE_STATE,
  releaseNotes: [],
  notesLoaded: false,
  notesLoading: false,
  changelogOpen: false,
  selectedChangelogVersion: null,

  init: () => {
    const api = window.workbenchApi
    if (!api?.getUpdateState || !api?.onUpdateState) {
      return () => {}
    }

    void api
      .getUpdateState()
      .then((next) => set({ state: next }))
      .catch(() => {})

    void get().loadReleaseNotes(false)

    return api.onUpdateState((next) => {
      const prevStatus = get().state.status
      set({ state: next })
      if (next.status === 'available' || next.status === 'downloaded') {
        void get().loadReleaseNotes(false)
      }
      if (prevStatus !== 'downloaded' && next.status === 'downloaded') {
        showToast(
          `新版本 v${next.latestVersion ?? ''} 已下载就绪，请点击「立即重启并更新」`,
          'success'
        )
      }
    })
  },

  refreshState: async () => {
    const next = await window.workbenchApi.getUpdateState()
    set({ state: next })
  },

  checkForUpdates: async () => {
    const next = await window.workbenchApi.checkForUpdates()
    set({ state: next })
    void get().loadReleaseNotes(true)
    return next
  },

  downloadUpdate: async () => {
    const next = await window.workbenchApi.downloadUpdate()
    set({ state: next })
    return next
  },

  quitAndInstall: async () => {
    return window.workbenchApi.quitAndInstallUpdate()
  },

  loadReleaseNotes: async (forceRefresh = false) => {
    if (get().notesLoading && !forceRefresh) {
      return get().releaseNotes
    }
    set({ notesLoading: true })
    try {
      const entries = await window.workbenchApi.listReleaseNotes(forceRefresh)
      set((prev) => ({
        releaseNotes: entries,
        notesLoaded: true,
        notesLoading: false,
        selectedChangelogVersion:
          prev.selectedChangelogVersion &&
          entries.some((e) => e.version === prev.selectedChangelogVersion)
            ? prev.selectedChangelogVersion
            : (entries[0]?.version ?? null)
      }))
      return entries
    } catch {
      set({ notesLoading: false, notesLoaded: true })
      return get().releaseNotes
    }
  },

  updatePreferences: async (patch) => {
    const next = await window.workbenchApi.updateUpdaterPreferences(patch)
    set({ state: next })
    return next
  },

  openChangelog: (version) => {
    set({
      changelogOpen: true,
      ...(version !== undefined ? { selectedChangelogVersion: version } : {})
    })
    void get().loadReleaseNotes(false)
  },

  setChangelogOpen: (open) => set({ changelogOpen: open }),
  setSelectedChangelogVersion: (version) => set({ selectedChangelogVersion: version })
}))
