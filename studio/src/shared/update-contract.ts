export const APP_GITHUB_OWNER = 'aidevlib'
export const APP_GITHUB_REPO = 'aidevlib-studio'
export const APP_GITHUB_URL = `https://github.com/${APP_GITHUB_OWNER}/${APP_GITHUB_REPO}`
export const APP_RELEASES_URL = `${APP_GITHUB_URL}/releases`
export const APP_LICENSE = 'Apache-2.0'

export type AppUpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'error'

export interface ReleaseNoteEntry {
  version: string
  tagName: string
  title: string
  publishedAt: string | null
  notesMarkdown: string
  releaseUrl: string
  prerelease: boolean
  source: 'github' | 'bundled'
}

export interface AppUpdateProgress {
  percent: number
  transferredBytes: number
  totalBytes: number
  bytesPerSecond: number
}

export interface AppUpdateState {
  currentVersion: string
  license: string
  repoUrl: string
  releasesUrl: string
  status: AppUpdateStatus
  /** True when native electron-updater can download & install in-place on this runtime. */
  canAutoInstall: boolean
  /** Optional guidance when native in-place installation is unavailable (e.g. dev mode). */
  autoInstallHint: string | null
  latestVersion: string | null
  latestReleaseUrl: string | null
  latestReleaseNotes: string | null
  latestPublishedAt: string | null
  progress: AppUpdateProgress | null
  errorMessage: string | null
  checkedAt: number | null
  autoCheckEnabled: boolean
  ignoredVersion: string | null
}

export interface AppUpdatePreferencesPatch {
  autoCheckEnabled?: boolean
  ignoredVersion?: string | null
}
