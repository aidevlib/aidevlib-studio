import { useCallback, useEffect, useMemo, useState } from 'react'
import { ChevronsDownUp, RefreshCw, Search, X } from 'lucide-react'
import type { DirectoryEntry, FilePreviewData, ProjectFileEntry } from '@shared/ipc-contract'
import {
  FileTreeBranch,
  FileTreeLoadingRow,
  FileTreeMessageRow,
  FileTreeRow,
  FileTreeViewport,
  FileTypeIcon
} from '@/components/file-tree'
import { FileViewerPane } from './FileViewerPane'
import { Tooltip } from '@/components/ui/tooltip'
import { useWorkbenchStore } from '@/store/workbench-store'
import { cn } from '@/lib/cn'

interface FilesExplorerTabProps {
  projectPath: string
  projectId: string
  isWideLayout: boolean
  initialFilePath?: string | null
  onClearInitialFile?: () => void
}

const ROOT_KEY = ''

function gitStatusColor(status: string): string {
  switch (status) {
    case 'A':
    case 'U':
      return 'text-emerald-600 dark:text-emerald-400'
    case 'D':
      return 'text-rose-600 dark:text-rose-400'
    default:
      return 'text-amber-600 dark:text-amber-400'
  }
}

export function FilesExplorerTab({
  projectPath,
  projectId,
  isWideLayout,
  initialFilePath,
  onClearInitialFile
}: FilesExplorerTabProps): React.JSX.Element {
  const gitStatusByProject = useWorkbenchStore((s) => s.gitStatusByProject)
  const includeHidden = useWorkbenchStore((s) => s.settings.showHiddenFiles)
  const seedComposerDraft = useWorkbenchStore((s) => s.seedComposerDraft)

  const [entriesByDir, setEntriesByDir] = useState<Record<string, DirectoryEntry[]>>({})
  const [loadingDirs, setLoadingDirs] = useState<Record<string, boolean>>({})
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({})
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState<ProjectFileEntry[]>([])

  const [selectedPath, setSelectedPath] = useState<string | null>(null)
  const [preview, setPreview] = useState<FilePreviewData | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)

  const gitChangeMap = useMemo(() => {
    const map = new Map<string, string>()
    const changes = gitStatusByProject[projectId]?.changes ?? []
    for (const c of changes) {
      map.set(c.path, c.status)
    }
    return map
  }, [gitStatusByProject, projectId])

  const loadDir = useCallback(
    async (relDir: string) => {
      setLoadingDirs((prev) => ({ ...prev, [relDir]: true }))
      try {
        const list = await window.workbenchApi.listDirectory(projectPath, relDir, includeHidden)
        setEntriesByDir((prev) => ({ ...prev, [relDir]: list }))
      } finally {
        setLoadingDirs((prev) => ({ ...prev, [relDir]: false }))
      }
    },
    [projectPath, includeHidden]
  )

  // Load root directory whenever project or hidden filter changes
  useEffect(() => {
    let cancelled = false
    void window.workbenchApi.listDirectory(projectPath, ROOT_KEY, includeHidden).then((list) => {
      if (!cancelled) {
        setEntriesByDir({ [ROOT_KEY]: list })
        setExpandedDirs({})
      }
    })
    return () => {
      cancelled = true
    }
  }, [projectPath, includeHidden])

  const openFile = useCallback(
    async (relativePath: string) => {
      setSelectedPath(relativePath)
      setPreviewLoading(true)
      setPreviewError(null)
      try {
        const data = await window.workbenchApi.readFilePreview(projectPath, relativePath)
        setPreview(data)
      } catch (err) {
        setPreview(null)
        setPreviewError(err instanceof Error ? err.message : String(err))
      } finally {
        setPreviewLoading(false)
      }
    },
    [projectPath]
  )

  // Allow jumping straight to a file from the Git Changes tab
  useEffect(() => {
    if (!initialFilePath) return
    let cancelled = false
    void window.workbenchApi
      .readFilePreview(projectPath, initialFilePath)
      .then((data) => {
        if (!cancelled) {
          setSelectedPath(initialFilePath)
          setPreview(data)
          setPreviewError(null)
          onClearInitialFile?.()
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setSelectedPath(initialFilePath)
          setPreview(null)
          setPreviewError(err instanceof Error ? err.message : String(err))
          onClearInitialFile?.()
        }
      })
    return () => {
      cancelled = true
    }
  }, [initialFilePath, onClearInitialFile, projectPath])

  // Fast filename filter across the project
  useEffect(() => {
    const q = searchQuery.trim()
    if (!q) return
    let cancelled = false
    void window.workbenchApi.searchProjectFiles(projectPath, q).then((list) => {
      if (!cancelled) setSearchResults(list)
    })
    return () => {
      cancelled = true
    }
  }, [projectPath, searchQuery])

  const toggleDir = useCallback(
    (relDir: string) => {
      const nextOpen = !expandedDirs[relDir]
      setExpandedDirs((prev) => ({ ...prev, [relDir]: nextOpen }))
      if (nextOpen && !entriesByDir[relDir]) {
        void loadDir(relDir)
      }
    },
    [entriesByDir, expandedDirs, loadDir]
  )

  const handleRefresh = (): void => {
    void loadDir(ROOT_KEY)
    for (const [dir, isOpen] of Object.entries(expandedDirs)) {
      if (isOpen) void loadDir(dir)
    }
    if (selectedPath) {
      void openFile(selectedPath)
    }
  }

  const handleCollapseAll = (): void => {
    setExpandedDirs({})
  }

  const renderTreeNodes = (dirPath: string, depth: number): React.ReactNode => {
    if (loadingDirs[dirPath] && !entriesByDir[dirPath]) {
      return <FileTreeLoadingRow depth={depth} />
    }
    const entries = entriesByDir[dirPath]
    if (!entries) return null
    if (entries.length === 0) {
      return <FileTreeMessageRow depth={depth}>空目录</FileTreeMessageRow>
    }

    return entries.map((entry) => {
      if (entry.kind === 'dir') {
        const isOpen = expandedDirs[entry.relativePath] === true
        return (
          <FileTreeBranch
            key={entry.relativePath}
            path={entry.relativePath}
            name={entry.name}
            depth={depth}
            open={isOpen}
            dimmed={entry.ignored}
            onToggle={() => toggleDir(entry.relativePath)}
          >
            {renderTreeNodes(entry.relativePath, depth + 1)}
          </FileTreeBranch>
        )
      }

      const gitCode = gitChangeMap.get(entry.relativePath)
      return (
        <FileTreeRow
          key={entry.relativePath}
          depth={depth}
          kind="file"
          label={entry.name}
          title={entry.relativePath}
          selected={selectedPath === entry.relativePath}
          dimmed={entry.ignored}
          icon={<FileTypeIcon name={entry.name} />}
          trailing={
            gitCode ? (
              <span className={cn('shrink-0 font-mono text-[11px] font-semibold', gitStatusColor(gitCode))}>
                {gitCode}
              </span>
            ) : undefined
          }
          onClick={() => void openFile(entry.relativePath)}
        />
      )
    })
  }

  const showTreeColumn = isWideLayout || !selectedPath
  const showViewerColumn = isWideLayout || Boolean(selectedPath)
  const isSearching = searchQuery.trim().length > 0

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      {/* Left directory tree column (CodeKanban file-tree with sticky max-3-row headers) */}
      {showTreeColumn && (
        <div
          className={cn(
            'flex min-h-0 flex-col bg-[var(--surface-sidebar)]',
            isWideLayout ? 'w-[240px] shrink-0 border-r border-[var(--border-whisper)]' : 'min-w-0 flex-1'
          )}
        >
          {/* Compact search + tree toolbar with p-1 -m-1 focus ring clearance */}
          <div className="flex shrink-0 items-center gap-1 border-b border-[var(--border-whisper)] px-2.5 py-2">
            <div className="-m-1 min-w-0 flex-1 p-1">
              <div className="flex h-7 items-center gap-1.5 rounded-lg bg-[var(--surface-pill)] px-2 focus-within:ring-2 focus-within:ring-[var(--focus-ring)]">
                <Search className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="快速查找文件…"
                  className="w-full bg-transparent text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
                />
                {searchQuery && (
                  <button
                    type="button"
                    aria-label="清空搜索"
                    onClick={() => setSearchQuery('')}
                    className="cursor-pointer text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                  >
                    <X className="size-3" />
                  </button>
                )}
              </div>
            </div>

            <Tooltip content="全部收起" side="bottom">
              <button
                type="button"
                aria-label="收起全部目录"
                onClick={handleCollapseAll}
                className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              >
                <ChevronsDownUp className="size-3.5" />
              </button>
            </Tooltip>

            <Tooltip content="刷新目录" side="bottom">
              <button
                type="button"
                aria-label="刷新目录"
                onClick={handleRefresh}
                className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              >
                <RefreshCw className="size-3.5" />
              </button>
            </Tooltip>
          </div>

          {isSearching ? (
            <div className="thin-scroll min-h-0 flex-1 overflow-y-auto p-1.5">
              {searchResults.length === 0 ? (
                <div className="py-8 text-center text-xs text-[var(--text-tertiary)]">
                  未找到匹配文件
                </div>
              ) : (
                <div className="flex flex-col gap-0.5">
                  {searchResults.map((entry) => (
                    <button
                      key={entry.relativePath}
                      type="button"
                      onClick={() => void openFile(entry.relativePath)}
                      className={cn(
                        'flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-[background-color] duration-120',
                        selectedPath === entry.relativePath
                          ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                          : 'hover:bg-[var(--surface-hover)]'
                      )}
                    >
                      <FileTypeIcon name={entry.name} className="size-3.5 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[12.5px] text-[var(--text-primary)]">
                          {entry.name}
                        </div>
                        {entry.directory && (
                          <div className="truncate text-[11px] text-[var(--text-tertiary)]">
                            {entry.directory}
                          </div>
                        )}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <FileTreeViewport
              stickyHeaders
              maxStickyRows={3}
              onCollapseStickyDir={(dirPath) =>
                setExpandedDirs((prev) => ({ ...prev, [dirPath]: false }))
              }
            >
              {renderTreeNodes(ROOT_KEY, 0)}
            </FileTreeViewport>
          )}
        </div>
      )}

      {/* Right / drill-down universal file viewer */}
      {showViewerColumn && (
        <FileViewerPane
          preview={preview}
          loading={previewLoading}
          error={previewError}
          showBackButton={!isWideLayout}
          onBack={() => {
            setSelectedPath(null)
            setPreview(null)
            setPreviewError(null)
          }}
          onMentionInChat={(relPath) => seedComposerDraft(`@${relPath} `)}
        />
      )}
    </div>
  )
}
