import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import {
  APP_GITHUB_OWNER,
  APP_GITHUB_REPO,
  APP_GITHUB_URL,
  APP_LICENSE,
  APP_RELEASES_URL,
  type AppUpdatePreferencesPatch,
  type AppUpdateState,
  type ReleaseNoteEntry
} from '../../shared/update-contract'
import {
  compareSemver,
  mergeReleaseNotes,
  normalizeReleaseNotesBody,
  normalizeVersion,
  parseChangelogMarkdown
} from '../../shared/changelog-utils'

interface PersistedUpdatePrefs {
  autoCheckEnabled: boolean
  ignoredVersion: string | null
}

interface GithubReleaseApiItem {
  tag_name?: string
  name?: string | null
  body?: string | null
  draft?: boolean
  prerelease?: boolean
  published_at?: string | null
  html_url?: string
}

interface AutoUpdaterLike {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  allowPrerelease: boolean
  on(event: string, listener: (...args: unknown[]) => void): void
  checkForUpdates(): Promise<{ updateInfo?: { version?: string; releaseNotes?: unknown; releaseDate?: string } } | null>
  downloadUpdate(): Promise<unknown>
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void
}

export interface AppUpdateServiceOptions {
  dataDir: string
  currentVersion?: string
  isPackaged?: boolean
  platform?: NodeJS.Platform
  changelogPath?: string
  fetchImpl?: typeof fetch
  onStateChanged?: (state: AppUpdateState) => void
}

const GITHUB_RELEASES_API = `https://api.github.com/repos/${APP_GITHUB_OWNER}/${APP_GITHUB_REPO}/releases?per_page=20`
const RELEASE_CACHE_TTL_MS = 5 * 60 * 1000
const STARTUP_CHECK_DELAY_MS = 5_000

export class AppUpdateService {
  private readonly prefsPath: string
  private readonly isPackaged: boolean
  private readonly platform: NodeJS.Platform
  private readonly explicitChangelogPath?: string
  private readonly fetchImpl: typeof fetch
  private readonly onStateChanged?: (state: AppUpdateState) => void

  private state: AppUpdateState
  private autoUpdater: AutoUpdaterLike | null = null
  private autoUpdaterInitPromise: Promise<AutoUpdaterLike | null> | null = null
  private startupTimer: ReturnType<typeof setTimeout> | null = null
  private githubReleasesCache: { fetchedAt: number; entries: ReleaseNoteEntry[] } | null = null
  private bundledNotesCache: ReleaseNoteEntry[] | null = null

  constructor(options: AppUpdateServiceOptions) {
    this.prefsPath = join(options.dataDir, 'updater-prefs.json')
    this.isPackaged = options.isPackaged ?? false
    this.platform = options.platform ?? process.platform
    this.explicitChangelogPath = options.changelogPath
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis)
    this.onStateChanged = options.onStateChanged

    const currentVersion = normalizeVersion(options.currentVersion ?? '0.1.0')
    const prefs = this.loadPrefsSync()
    const { canAutoInstall, hint } = this.resolveAutoInstallCapability()

    this.state = {
      currentVersion,
      license: APP_LICENSE,
      repoUrl: APP_GITHUB_URL,
      releasesUrl: APP_RELEASES_URL,
      status: 'idle',
      canAutoInstall,
      autoInstallHint: hint,
      latestVersion: null,
      latestReleaseUrl: null,
      latestReleaseNotes: null,
      latestPublishedAt: null,
      progress: null,
      errorMessage: null,
      checkedAt: null,
      autoCheckEnabled: prefs.autoCheckEnabled,
      ignoredVersion: prefs.ignoredVersion
    }
  }

  private resolveAutoInstallCapability(): { canAutoInstall: boolean; hint: string | null } {
    if (!this.isPackaged) {
      return {
        canAutoInstall: false,
        hint: '当前为源码开发运行模式，检测到新版本后可一键跳转 GitHub Releases 下载安装包。'
      }
    }
    if (this.platform === 'linux') {
      return {
        canAutoInstall: false,
        hint: '检测到新版本后请前往 GitHub Releases 下载对应安装包更新。'
      }
    }
    return { canAutoInstall: true, hint: null }
  }

  private loadPrefsSync(): PersistedUpdatePrefs {
    try {
      if (existsSync(this.prefsPath)) {
        const raw = JSON.parse(readFileSync(this.prefsPath, 'utf8')) as Partial<PersistedUpdatePrefs>
        return {
          autoCheckEnabled: typeof raw.autoCheckEnabled === 'boolean' ? raw.autoCheckEnabled : true,
          ignoredVersion: typeof raw.ignoredVersion === 'string' ? normalizeVersion(raw.ignoredVersion) : null
        }
      }
    } catch {
      // Fall back to defaults on corrupt prefs file
    }
    return { autoCheckEnabled: true, ignoredVersion: null }
  }

  private async savePrefs(): Promise<void> {
    const payload: PersistedUpdatePrefs = {
      autoCheckEnabled: this.state.autoCheckEnabled,
      ignoredVersion: this.state.ignoredVersion
    }
    await mkdir(dirname(this.prefsPath), { recursive: true })
    await writeFile(this.prefsPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  }

  private setState(patch: Partial<AppUpdateState>): AppUpdateState {
    this.state = { ...this.state, ...patch }
    this.onStateChanged?.(this.state)
    return this.state
  }

  getState(): AppUpdateState {
    return this.state
  }

  private resolveChangelogCandidates(): string[] {
    if (this.explicitChangelogPath) {
      return [this.explicitChangelogPath]
    }
    const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
    return [
      ...(resourcesPath ? [join(resourcesPath, 'CHANGELOG.md')] : []),
      resolve(__dirname, '../../../CHANGELOG.md'),
      resolve(__dirname, '../../resources/CHANGELOG.md'),
      resolve(process.cwd(), '../CHANGELOG.md'),
      resolve(process.cwd(), 'CHANGELOG.md'),
      resolve(process.cwd(), 'resources/CHANGELOG.md')
    ]
  }

  private async loadBundledChangelog(): Promise<ReleaseNoteEntry[]> {
    if (this.bundledNotesCache) return this.bundledNotesCache
    for (const candidate of this.resolveChangelogCandidates()) {
      try {
        if (!existsSync(candidate)) continue
        const md = await readFile(candidate, 'utf8')
        const parsed = parseChangelogMarkdown(md, APP_RELEASES_URL)
        if (parsed.length > 0) {
          this.bundledNotesCache = parsed
          return parsed
        }
      } catch {
        // Try next candidate
      }
    }
    this.bundledNotesCache = []
    return []
  }

  private async fetchGithubReleases(forceRefresh = false): Promise<ReleaseNoteEntry[]> {
    const now = Date.now()
    if (
      !forceRefresh &&
      this.githubReleasesCache &&
      now - this.githubReleasesCache.fetchedAt < RELEASE_CACHE_TTL_MS
    ) {
      return this.githubReleasesCache.entries
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 5_000)
    try {
      const response = await this.fetchImpl(GITHUB_RELEASES_API, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `AiDevLib-Studio/${this.state.currentVersion}`
        },
        signal: controller.signal
      })

      if (!response.ok) {
        if (response.status === 404) {
          // Private repository or no releases yet
          this.githubReleasesCache = { fetchedAt: now, entries: [] }
          return []
        }
        throw new Error(`GitHub Releases 请求失败 (HTTP ${response.status})`)
      }

      const raw = (await response.json()) as unknown
      if (!Array.isArray(raw)) {
        return []
      }

      const entries: ReleaseNoteEntry[] = []
      for (const item of raw as GithubReleaseApiItem[]) {
        if (!item || item.draft) continue
        const tag = typeof item.tag_name === 'string' ? item.tag_name.trim() : ''
        if (!tag) continue
        const version = normalizeVersion(tag)
        if (!/^\d+\.\d+\.\d+/.test(version)) continue
        entries.push({
          version,
          tagName: tag,
          title: item.name?.trim() || `AiDevLib ${tag}`,
          publishedAt: item.published_at ? item.published_at.slice(0, 10) : null,
          notesMarkdown: (item.body ?? '').trim(),
          releaseUrl: item.html_url || `${APP_RELEASES_URL}/tag/${tag}`,
          prerelease: Boolean(item.prerelease),
          source: 'github'
        })
      }

      this.githubReleasesCache = { fetchedAt: now, entries }
      return entries
    } finally {
      clearTimeout(timer)
    }
  }

  private async ensureAutoUpdater(): Promise<AutoUpdaterLike | null> {
    if (!this.state.canAutoInstall) return null
    if (this.autoUpdater) return this.autoUpdater
    if (this.autoUpdaterInitPromise) return this.autoUpdaterInitPromise

    this.autoUpdaterInitPromise = (async () => {
      try {
        const mod = (await import('electron-updater')) as {
          autoUpdater?: AutoUpdaterLike
          default?: { autoUpdater?: AutoUpdaterLike }
        }
        const updater = mod.autoUpdater ?? mod.default?.autoUpdater ?? null
        if (!updater) return null

        updater.autoDownload = false
        updater.autoInstallOnAppQuit = true
        updater.allowPrerelease = false

        updater.on('checking-for-update', () => {
          this.setState({ status: 'checking', errorMessage: null })
        })

        updater.on('update-available', (infoRaw: unknown) => {
          const info = (infoRaw ?? {}) as {
            version?: string
            releaseNotes?: unknown
            releaseDate?: string
          }
          const latestVersion = info.version ? normalizeVersion(info.version) : null
          const notes = normalizeReleaseNotesBody(info.releaseNotes)
          this.setState({
            status: 'available',
            latestVersion,
            latestReleaseUrl: latestVersion
              ? `${APP_RELEASES_URL}/tag/v${latestVersion}`
              : APP_RELEASES_URL,
            latestReleaseNotes: notes || this.state.latestReleaseNotes,
            latestPublishedAt: info.releaseDate ? info.releaseDate.slice(0, 10) : null,
            progress: null,
            errorMessage: null,
            checkedAt: Date.now()
          })
        })

        updater.on('update-not-available', () => {
          this.setState({
            status: 'not-available',
            progress: null,
            errorMessage: null,
            checkedAt: Date.now()
          })
        })

        updater.on('download-progress', (progRaw: unknown) => {
          const prog = (progRaw ?? {}) as {
            percent?: number
            transferred?: number
            total?: number
            bytesPerSecond?: number
          }
          this.setState({
            status: 'downloading',
            progress: {
              percent: Math.max(0, Math.min(100, Number(prog.percent ?? 0))),
              transferredBytes: Number(prog.transferred ?? 0),
              totalBytes: Number(prog.total ?? 0),
              bytesPerSecond: Number(prog.bytesPerSecond ?? 0)
            },
            errorMessage: null
          })
        })

        updater.on('update-downloaded', (infoRaw: unknown) => {
          const info = (infoRaw ?? {}) as { version?: string; releaseNotes?: unknown }
          const latestVersion = info.version
            ? normalizeVersion(info.version)
            : this.state.latestVersion
          const notes = normalizeReleaseNotesBody(info.releaseNotes)
          this.setState({
            status: 'downloaded',
            latestVersion,
            latestReleaseNotes: notes || this.state.latestReleaseNotes,
            progress: {
              percent: 100,
              transferredBytes: this.state.progress?.totalBytes ?? 0,
              totalBytes: this.state.progress?.totalBytes ?? 0,
              bytesPerSecond: 0
            },
            errorMessage: null
          })
        })

        updater.on('error', (errRaw: unknown) => {
          const rawMsg = errRaw instanceof Error ? errRaw.message : String(errRaw ?? '更新检查失败')
          const isMacSignatureError =
            this.platform === 'darwin' && /code signature|shipit|signing/i.test(rawMsg)
          if (isMacSignatureError) {
            this.setState({
              status: this.state.latestVersion ? 'available' : 'error',
              canAutoInstall: false,
              autoInstallHint:
                '当前 macOS 安装包未进行 Apple 公证签名，无法自动覆盖安装，请点击「前往下载」获取最新 DMG 安装包。',
              progress: null,
              errorMessage: null
            })
            return
          }
          this.setState({
            status: 'error',
            progress: null,
            errorMessage: rawMsg
          })
        })

        this.autoUpdater = updater
        return updater
      } catch {
        return null
      }
    })()

    return this.autoUpdaterInitPromise
  }

  async listReleaseNotes(options?: { forceRefresh?: boolean }): Promise<ReleaseNoteEntry[]> {
    const [bundled, github] = await Promise.all([
      this.loadBundledChangelog(),
      this.fetchGithubReleases(options?.forceRefresh ?? false).catch(() => [] as ReleaseNoteEntry[])
    ])
    return mergeReleaseNotes(github, bundled)
  }

  async checkForUpdates(options?: { silent?: boolean }): Promise<AppUpdateState> {
    if (this.state.status === 'downloading') {
      return this.state
    }

    this.setState({
      status: 'checking',
      errorMessage: null
    })

    // Try native electron-updater first in packaged production builds
    if (this.state.canAutoInstall) {
      try {
        const updater = await this.ensureAutoUpdater()
        if (updater) {
          const result = await updater.checkForUpdates()
          const remoteVer = result?.updateInfo?.version
            ? normalizeVersion(result.updateInfo.version)
            : null
          if (remoteVer && compareSemver(remoteVer, this.state.currentVersion) > 0) {
            const notes =
              normalizeReleaseNotesBody(result?.updateInfo?.releaseNotes) ||
              (await this.lookupNotesForVersion(remoteVer))
            return this.setState({
              status: 'available',
              latestVersion: remoteVer,
              latestReleaseUrl: `${APP_RELEASES_URL}/tag/v${remoteVer}`,
              latestReleaseNotes: notes,
              latestPublishedAt: result?.updateInfo?.releaseDate
                ? result.updateInfo.releaseDate.slice(0, 10)
                : this.state.latestPublishedAt,
              checkedAt: Date.now(),
              errorMessage: null
            })
          }
          return this.setState({
            status: 'not-available',
            latestVersion: remoteVer ?? this.state.currentVersion,
            checkedAt: Date.now(),
            errorMessage: null
          })
        }
      } catch (err) {
        // Fall through to GitHub Releases API check (e.g. latest.yml missing or network hiccup)
        if (!options?.silent) {
          const fallbackOk = await this.checkViaGithubReleasesApi()
          if (fallbackOk) return this.state
        }
        return this.setState({
          status: 'error',
          checkedAt: Date.now(),
          errorMessage: err instanceof Error ? err.message : String(err)
        })
      }
    }

    // Dev mode / non-autoInstall platforms: check live GitHub Releases directly
    try {
      await this.checkViaGithubReleasesApi(true)
      return this.state
    } catch (err) {
      if (options?.silent) {
        return this.setState({
          status: 'idle',
          checkedAt: Date.now(),
          errorMessage: null
        })
      }
      return this.setState({
        status: 'error',
        checkedAt: Date.now(),
        errorMessage: err instanceof Error ? err.message : '检查更新失败，请检查网络连接'
      })
    }
  }

  private async lookupNotesForVersion(version: string): Promise<string | null> {
    const notes = await this.listReleaseNotes({ forceRefresh: false }).catch(() => [])
    const matched = notes.find((n) => normalizeVersion(n.version) === normalizeVersion(version))
    return matched?.notesMarkdown || null
  }

  private async checkViaGithubReleasesApi(throwOnFailure = false): Promise<boolean> {
    try {
      const releases = await this.fetchGithubReleases(true)
      const stableReleases = releases.filter((r) => !r.prerelease)
      const newest = (stableReleases.length > 0 ? stableReleases : releases)[0] ?? null

      if (newest && compareSemver(newest.version, this.state.currentVersion) > 0) {
        const bundled = await this.loadBundledChangelog()
        const merged = mergeReleaseNotes([newest], bundled).find(
          (item) => normalizeVersion(item.version) === normalizeVersion(newest.version)
        )
        this.setState({
          status: 'available',
          latestVersion: newest.version,
          latestReleaseUrl: newest.releaseUrl,
          latestReleaseNotes: merged?.notesMarkdown || newest.notesMarkdown || null,
          latestPublishedAt: newest.publishedAt,
          checkedAt: Date.now(),
          errorMessage: null
        })
        return true
      }

      this.setState({
        status: 'not-available',
        latestVersion: newest?.version ?? this.state.currentVersion,
        latestReleaseUrl: newest?.releaseUrl ?? APP_RELEASES_URL,
        latestReleaseNotes: newest?.notesMarkdown ?? null,
        latestPublishedAt: newest?.publishedAt ?? null,
        checkedAt: Date.now(),
        errorMessage: null
      })
      return true
    } catch (err) {
      if (throwOnFailure) throw err
      return false
    }
  }

  async downloadUpdate(): Promise<AppUpdateState> {
    if (!this.state.canAutoInstall) {
      return this.state
    }
    const updater = await this.ensureAutoUpdater()
    if (!updater) {
      return this.setState({
        status: 'error',
        errorMessage: '自动更新引擎未就绪，请前往 GitHub Releases 手动下载更新。'
      })
    }
    try {
      this.setState({
        status: 'downloading',
        progress: { percent: 0, transferredBytes: 0, totalBytes: 0, bytesPerSecond: 0 },
        errorMessage: null
      })
      await updater.downloadUpdate()
      return this.state
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return this.setState({
        status: 'error',
        progress: null,
        errorMessage: msg
      })
    }
  }

  async quitAndInstall(): Promise<{ ok: boolean; error?: string }> {
    if (this.state.status !== 'downloaded') {
      return { ok: false, error: '更新包尚未下载完成' }
    }
    const updater = await this.ensureAutoUpdater()
    if (!updater) {
      return { ok: false, error: '当前运行环境不支持原地重启安装' }
    }
    try {
      setTimeout(() => {
        updater.quitAndInstall(false, true)
      }, 120)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async updatePreferences(patch: AppUpdatePreferencesPatch): Promise<AppUpdateState> {
    const nextPatch: Partial<AppUpdateState> = {}
    if (typeof patch.autoCheckEnabled === 'boolean') {
      nextPatch.autoCheckEnabled = patch.autoCheckEnabled
    }
    if (patch.ignoredVersion !== undefined) {
      nextPatch.ignoredVersion = patch.ignoredVersion
        ? normalizeVersion(patch.ignoredVersion)
        : null
    }
    this.setState(nextPatch)
    await this.savePrefs()
    return this.state
  }

  startBackgroundCheck(): void {
    if (!this.state.autoCheckEnabled) return
    if (this.startupTimer) {
      clearTimeout(this.startupTimer)
    }
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null
      void this.checkForUpdates({ silent: true })
    }, STARTUP_CHECK_DELAY_MS)
  }

  dispose(): void {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer)
      this.startupTimer = null
    }
  }
}
