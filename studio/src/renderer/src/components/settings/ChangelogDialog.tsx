import { useEffect, useMemo } from 'react'
import {
  ArrowDownToLine,
  ExternalLink,
  History,
  Loader2,
  RefreshCw,
  RotateCcw,
  Sparkles
} from 'lucide-react'
import {
  compareSemver,
  normalizeReleaseNotesBody,
  normalizeVersion
} from '@shared/changelog-utils'
import { useUpdateStore } from '@/store/update-store'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { showToast } from '@/components/ui/toast'
import { StreamingMarkdown } from '@/components/markdown/StreamingMarkdown'
import { cn } from '@/lib/cn'

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB'
  const mb = bytes / (1024 * 1024)
  if (mb >= 1) return `${mb.toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

export function ChangelogDialog(): React.JSX.Element {
  const open = useUpdateStore((s) => s.changelogOpen)
  const setOpen = useUpdateStore((s) => s.setChangelogOpen)
  const state = useUpdateStore((s) => s.state)
  const releaseNotes = useUpdateStore((s) => s.releaseNotes)
  const notesLoaded = useUpdateStore((s) => s.notesLoaded)
  const notesLoading = useUpdateStore((s) => s.notesLoading)
  const selectedVersion = useUpdateStore((s) => s.selectedChangelogVersion)
  const setSelectedVersion = useUpdateStore((s) => s.setSelectedChangelogVersion)
  const loadReleaseNotes = useUpdateStore((s) => s.loadReleaseNotes)
  const checkForUpdates = useUpdateStore((s) => s.checkForUpdates)
  const downloadUpdate = useUpdateStore((s) => s.downloadUpdate)
  const quitAndInstall = useUpdateStore((s) => s.quitAndInstall)

  useEffect(() => {
    if (open && !notesLoaded) {
      void loadReleaseNotes(false)
    }
  }, [open, notesLoaded, loadReleaseNotes])

  const activeEntry = useMemo(() => {
    if (releaseNotes.length === 0) return null
    if (selectedVersion) {
      const matched = releaseNotes.find(
        (item) => normalizeVersion(item.version) === normalizeVersion(selectedVersion)
      )
      if (matched) return matched
    }
    return releaseNotes[0] ?? null
  }, [releaseNotes, selectedVersion])

  const currentNorm = normalizeVersion(state.currentVersion)
  const isUpdateAvailable =
    state.status === 'available' &&
    Boolean(state.latestVersion && compareSemver(state.latestVersion, currentNorm) > 0)

  const handleCheck = async (): Promise<void> => {
    const next = await checkForUpdates()
    if (next.status === 'available' && next.latestVersion) {
      setSelectedVersion(next.latestVersion)
      showToast(`发现新版本 v${next.latestVersion}`, 'info')
    } else if (next.status === 'not-available') {
      showToast(`当前已是最新版本 v${next.currentVersion}`, 'success')
    } else if (next.status === 'error' && next.errorMessage) {
      showToast(next.errorMessage, 'error')
    }
  }

  const handleDownloadOrOpen = async (): Promise<void> => {
    if (!state.canAutoInstall) {
      const url = state.latestReleaseUrl ?? activeEntry?.releaseUrl ?? state.releasesUrl
      await window.workbenchApi.openExternal(url)
      return
    }
    const next = await downloadUpdate()
    if (next.status === 'error' && next.errorMessage) {
      showToast(next.errorMessage, 'error')
    }
  }

  const handleRestartInstall = async (): Promise<void> => {
    const res = await quitAndInstall()
    if (!res.ok) {
      showToast(res.error ?? '重启安装失败', 'error')
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {/* Fixed-height Dialog with internal scroll to avoid layout jitter when switching versions */}
      <DialogContent title="版本更新日志" className="h-[min(82vh,620px)] w-[min(92vw,760px)]">
        <div className="flex min-h-0 flex-1">
          {/* Left version rail (borderless soft-fill selection per AGENTS.md) */}
          <aside className="flex w-[196px] shrink-0 flex-col border-r border-[var(--border-whisper)]">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-whisper)] px-3.5 py-2.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)]">
                <History className="size-3.5" />
                <span>版本记录</span>
              </div>
              <button
                type="button"
                disabled={notesLoading}
                onClick={() => void loadReleaseNotes(true)}
                title="刷新更新日志"
                className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-tertiary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
              >
                <RefreshCw className={cn('size-3.5', notesLoading && 'animate-spin')} />
              </button>
            </div>

            <nav className="thin-scroll flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-2">
              {releaseNotes.map((entry) => {
                const entryNorm = normalizeVersion(entry.version)
                const active = activeEntry?.version === entry.version
                const isCurrent = entryNorm === currentNorm
                const isNewer = compareSemver(entryNorm, currentNorm) > 0

                return (
                  <button
                    key={entry.version}
                    type="button"
                    data-changelog-version={entry.version}
                    onClick={() => setSelectedVersion(entry.version)}
                    className={cn(
                      'flex w-full cursor-pointer flex-col gap-0.5 rounded-md px-2.5 py-2 text-left transition-colors duration-120 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                      active
                        ? 'bg-[var(--surface-active)] text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
                    )}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className={cn('font-mono text-xs', active ? 'font-semibold' : 'font-medium')}>
                        v{entry.version}
                      </span>
                      {isNewer ? (
                        <span className="rounded bg-violet-500/14 px-1.5 py-0.5 text-[10px] font-medium text-violet-700 dark:bg-violet-500/22 dark:text-violet-300">
                          新版本
                        </span>
                      ) : isCurrent ? (
                        <span className="rounded bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
                          当前
                        </span>
                      ) : null}
                    </div>
                    <span className="text-[11px] text-[var(--text-tertiary)] tabular-nums">
                      {entry.publishedAt ?? '本地版本'}
                    </span>
                  </button>
                )
              })}

              {releaseNotes.length === 0 && !notesLoading && (
                <div className="px-2.5 py-6 text-center text-xs text-[var(--text-tertiary)]">
                  暂无版本日志
                </div>
              )}
            </nav>
          </aside>

          {/* Right release notes markdown viewer */}
          <div
            className={cn(
              'thin-scroll min-h-0 flex-1 overflow-y-auto px-6 py-5 transition-opacity duration-150',
              notesLoading && releaseNotes.length > 0 && 'opacity-60'
            )}
          >
            {activeEntry ? (
              <div className="flex flex-col gap-4">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-whisper)] pb-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base font-semibold tracking-tight text-[var(--text-primary)]">
                        {activeEntry.title}
                      </h3>
                      <span className="rounded-md bg-[var(--surface-pill)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]">
                        {activeEntry.tagName}
                      </span>
                      {normalizeVersion(activeEntry.version) === currentNorm && (
                        <span className="rounded-md bg-emerald-500/12 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
                          当前运行版本
                        </span>
                      )}
                      {compareSemver(activeEntry.version, currentNorm) > 0 && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-violet-500/14 px-1.5 py-0.5 text-[11px] font-medium text-violet-700 dark:bg-violet-500/22 dark:text-violet-300">
                          <Sparkles className="size-3" />
                          可更新版本
                        </span>
                      )}
                    </div>
                    <div className="mt-1.5 flex items-center gap-2 text-xs text-[var(--text-tertiary)]">
                      <span>发布日期：{activeEntry.publishedAt ?? '未标注'}</span>
                      <span>·</span>
                      <span>{activeEntry.source === 'github' ? 'GitHub Releases' : '内置 CHANGELOG'}</span>
                    </div>
                  </div>

                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void window.workbenchApi.openExternal(activeEntry.releaseUrl)}
                  >
                    <ExternalLink className="size-3.5" />
                    在 GitHub 查看
                  </Button>
                </div>

                {activeEntry.notesMarkdown.trim() ? (
                  <StreamingMarkdown
                    content={normalizeReleaseNotesBody(activeEntry.notesMarkdown)}
                    streaming={false}
                    className="text-[13.5px] leading-[1.65]"
                  />
                ) : (
                  <p className="text-xs text-[var(--text-tertiary)]">
                    该版本暂未提供详细更新说明，可点击右上角前往 GitHub Releases 查看。
                  </p>
                )}
              </div>
            ) : (
              <div className="flex h-full items-center justify-center gap-2 text-xs text-[var(--text-secondary)]">
                {notesLoading ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    <span>正在加载更新日志…</span>
                  </>
                ) : (
                  <span>暂无可展示的更新日志</span>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Bottom action bar */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-[var(--border-whisper)] px-5 py-3">
          <div className="min-w-0 text-xs text-[var(--text-secondary)]">
            {state.status === 'downloading' && state.progress ? (
              <span className="tabular-nums">
                正在下载 v{state.latestVersion}：{Math.round(state.progress.percent)}%（
                {formatBytes(state.progress.transferredBytes)} /{' '}
                {formatBytes(state.progress.totalBytes)}）
              </span>
            ) : state.status === 'downloaded' ? (
              <span className="font-medium text-emerald-700 dark:text-emerald-300">
                新版本 v{state.latestVersion} 已下载完成，重启应用即可完成更新
              </span>
            ) : isUpdateAvailable ? (
              <span>
                检测到新版本 <strong className="font-mono text-[var(--text-primary)]">v{state.latestVersion}</strong>
                （当前 v{state.currentVersion}）
              </span>
            ) : (
              <span>
                当前版本 <span className="font-mono text-[var(--text-primary)]">v{state.currentVersion}</span> ·{' '}
                {state.license} 开源协议
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {state.status === 'downloaded' ? (
              <Button size="sm" variant="primary" onClick={() => void handleRestartInstall()}>
                <RotateCcw className="size-3.5" />
                立即重启并更新
              </Button>
            ) : isUpdateAvailable ? (
              <Button size="sm" variant="primary" onClick={() => void handleDownloadOrOpen()}>
                {state.canAutoInstall ? (
                  <>
                    <ArrowDownToLine className="size-3.5" />
                    下载 v{state.latestVersion}
                  </>
                ) : (
                  <>
                    <ExternalLink className="size-3.5" />
                    前往 GitHub 下载
                  </>
                )}
              </Button>
            ) : (
              <Button
                size="sm"
                variant="soft"
                disabled={state.status === 'checking' || state.status === 'downloading'}
                onClick={() => void handleCheck()}
              >
                <RefreshCw className={cn('size-3.5', state.status === 'checking' && 'animate-spin')} />
                检查更新
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
