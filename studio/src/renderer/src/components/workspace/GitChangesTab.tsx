import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  Copy,
  FileCode2,
  GitBranch,
  GitCommitHorizontal,
  RefreshCw
} from 'lucide-react'
import type {
  GitBranchEntry,
  GitCommitEntry,
  GitCommitFileChange,
  GitFileChange
} from '@shared/ipc-contract'
import { useWorkbenchStore } from '@/store/workbench-store'
import { FileTypeIcon } from '@/components/file-tree'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip } from '@/components/ui/tooltip'
import { showToast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'

function statusColor(status: GitFileChange['status'] | GitCommitFileChange['status']): string {
  switch (status) {
    case 'A':
    case 'U':
      return 'text-emerald-600 dark:text-emerald-400'
    case 'D':
      return 'text-rose-600 dark:text-rose-400'
    case 'R':
      return 'text-sky-600 dark:text-sky-400'
    default:
      return 'text-amber-600 dark:text-amber-400'
  }
}

function UnifiedDiffViewer({
  title,
  diffText,
  loading,
  onClose
}: {
  title: string
  diffText: string
  loading: boolean
  onClose: () => void
}): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  const lines = useMemo(() => (diffText ? diffText.split('\n') : []), [diffText])

  const handleCopy = (): void => {
    if (!diffText) return
    void navigator.clipboard.writeText(diffText).then(() => {
      setCopied(true)
      showToast('Diff 已复制', 'success')
      setTimeout(() => setCopied(false), 1500)
    })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--surface-code)]">
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-whisper)] bg-[var(--surface-code-header)] px-3 text-[11px] text-[var(--text-secondary)]">
        <span className="truncate font-mono">{title}</span>
        <div className="flex shrink-0 items-center gap-1">
          {diffText && (
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              {copied ? <Check className="size-3 text-emerald-500" /> : <Copy className="size-3" />}
              复制
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded px-1.5 py-0.5 text-[var(--text-tertiary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
          >
            收起
          </button>
        </div>
      </div>

      <div className="thin-scroll min-h-0 flex-1 overflow-auto py-2 font-mono text-[11.5px] leading-[1.6]">
        {loading ? (
          <div className="py-6 text-center text-xs text-[var(--text-tertiary)]">正在加载 Diff…</div>
        ) : lines.length === 0 ? (
          <div className="py-6 text-center text-xs text-[var(--text-tertiary)]">无可展示的文本差异</div>
        ) : (
          lines.map((line, i) => {
            const isAdd = line.startsWith('+') && !line.startsWith('+++')
            const isDel = line.startsWith('-') && !line.startsWith('---')
            const isHunk = line.startsWith('@@')
            const isMeta = line.startsWith('diff ') || line.startsWith('index ') || line.startsWith('---') || line.startsWith('+++')
            return (
              <div
                key={i}
                className={cn(
                  'px-3 whitespace-pre',
                  isAdd && 'bg-emerald-500/[0.10] text-emerald-700 dark:bg-emerald-500/[0.16] dark:text-emerald-300',
                  isDel && 'bg-rose-500/[0.10] text-rose-700 dark:bg-rose-500/[0.16] dark:text-rose-300',
                  isHunk && 'bg-sky-500/[0.06] py-0.5 text-sky-600 dark:bg-sky-500/[0.10] dark:text-sky-400',
                  isMeta && 'text-[var(--text-tertiary)]',
                  !isAdd && !isDel && !isHunk && !isMeta && 'text-[var(--text-secondary)]'
                )}
              >
                {line || ' '}
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}

interface GitChangesTabProps {
  projectId: string
  projectPath: string
  focusFile?: string | null
  onFocusFileConsumed?: () => void
  onOpenFileInExplorer: (relativePath: string) => void
}

export function GitChangesTab({
  projectId,
  projectPath,
  focusFile,
  onFocusFileConsumed,
  onOpenFileInExplorer
}: GitChangesTabProps): React.JSX.Element {
  const gitStatusByProject = useWorkbenchStore((s) => s.gitStatusByProject)
  const refreshGitStatus = useWorkbenchStore((s) => s.refreshGitStatus)
  const gitStatus = gitStatusByProject[projectId]

  const [subMode, setSubMode] = useState<'working' | 'history'>('working')
  const [branches, setBranches] = useState<GitBranchEntry[]>([])
  const [branchMenuOpen, setBranchMenuOpen] = useState(false)
  const [branchQuery, setBranchQuery] = useState('')
  const [refreshing, setRefreshing] = useState(false)

  // Working tree diff state
  const [selectedWorkingFile, setSelectedWorkingFile] = useState<string | null>(null)
  const [workingDiff, setWorkingDiff] = useState('')
  const [loadingWorkingDiff, setLoadingWorkingDiff] = useState(false)
  const [prevFocusFile, setPrevFocusFile] = useState<string | null>(null)
  const workingDiffReqIdRef = useRef(0)

  if ((focusFile ?? null) !== prevFocusFile) {
    setPrevFocusFile(focusFile ?? null)
    const normalized = focusFile?.replace(/^\.\//, '').trim() ?? ''
    if (normalized) {
      const matched = gitStatus?.changes.find(
        (change) => change.path === normalized || change.path.replace(/^\.\//, '') === normalized
      )
      setSubMode('working')
      setSelectedWorkingFile(matched?.path ?? normalized)
      setLoadingWorkingDiff(true)
    }
  }

  // Commit history state
  const [commits, setCommits] = useState<GitCommitEntry[]>([])
  const [selectedCommit, setSelectedCommit] = useState<GitCommitEntry | null>(null)
  const [commitFiles, setCommitFiles] = useState<GitCommitFileChange[]>([])
  const [selectedCommitFile, setSelectedCommitFile] = useState<string | null>(null)
  const [commitDiff, setCommitDiff] = useState('')
  const [loadingCommitDiff, setLoadingCommitDiff] = useState(false)

  useEffect(() => {
    let cancelled = false
    void refreshGitStatus(projectId)
    void window.workbenchApi.listGitBranches(projectPath).then((list) => {
      if (!cancelled) setBranches(list)
    })
    void window.workbenchApi.listGitCommits(projectPath, 40).then((list) => {
      if (!cancelled) setCommits(list)
    })
    return () => {
      cancelled = true
    }
  }, [projectId, projectPath, refreshGitStatus])

  const handleRefresh = useCallback(async () => {
    setRefreshing(true)
    const [, branchList, commitList] = await Promise.all([
      refreshGitStatus(projectId),
      window.workbenchApi.listGitBranches(projectPath),
      window.workbenchApi.listGitCommits(projectPath, 40)
    ])
    setBranches(branchList)
    setCommits(commitList)
    setRefreshing(false)
  }, [projectId, projectPath, refreshGitStatus])

  const handleCheckout = async (branchName: string): Promise<void> => {
    setBranchMenuOpen(false)
    const res = await window.workbenchApi.checkoutGitBranch(projectPath, branchName)
    if (res.ok) {
      showToast(`已切换到分支 ${branchName}`, 'success')
      setSelectedWorkingFile(null)
      setWorkingDiff('')
      setSelectedCommit(null)
      await handleRefresh()
    } else {
      showToast(`切换分支失败：${res.error ?? '请先处理工作区改动'}`, 'error')
    }
  }

  const loadWorkingDiff = useCallback(
    (filePath: string) => {
      const reqId = ++workingDiffReqIdRef.current
      setSelectedWorkingFile(filePath)
      setLoadingWorkingDiff(true)
      void window.workbenchApi
        .getGitDiff(projectPath, filePath)
        .then((diff) => {
          if (workingDiffReqIdRef.current !== reqId) return
          setWorkingDiff(diff)
          setLoadingWorkingDiff(false)
        })
        .catch(() => {
          if (workingDiffReqIdRef.current !== reqId) return
          setLoadingWorkingDiff(false)
        })
    },
    [projectPath]
  )

  useEffect(() => {
    if (!focusFile) return
    const normalized = focusFile.replace(/^\.\//, '').trim()
    onFocusFileConsumed?.()
    if (!normalized) return
    const matched = gitStatus?.changes.find(
      (change) => change.path === normalized || change.path.replace(/^\.\//, '') === normalized
    )
    const targetPath = matched?.path ?? normalized
    const reqId = ++workingDiffReqIdRef.current
    let cancelled = false
    void window.workbenchApi
      .getGitDiff(projectPath, targetPath)
      .then((diff) => {
        if (cancelled || workingDiffReqIdRef.current !== reqId) return
        setWorkingDiff(diff)
        setLoadingWorkingDiff(false)
      })
      .catch(() => {
        if (cancelled || workingDiffReqIdRef.current !== reqId) return
        setLoadingWorkingDiff(false)
      })
    return () => {
      cancelled = true
    }
  }, [focusFile, gitStatus?.changes, projectPath, onFocusFileConsumed])

  const handleSelectWorkingFile = (filePath: string): void => {
    if (selectedWorkingFile === filePath) {
      workingDiffReqIdRef.current += 1
      setSelectedWorkingFile(null)
      setWorkingDiff('')
      setLoadingWorkingDiff(false)
      return
    }
    loadWorkingDiff(filePath)
  }

  const handleSelectCommit = (commit: GitCommitEntry): void => {
    if (selectedCommit?.hash === commit.hash) {
      setSelectedCommit(null)
      setCommitFiles([])
      setSelectedCommitFile(null)
      setCommitDiff('')
      return
    }
    setSelectedCommit(commit)
    setSelectedCommitFile(null)
    setCommitDiff('')
    void window.workbenchApi.getGitCommitFiles(projectPath, commit.hash).then((files) => {
      setCommitFiles(files)
    })
  }

  const handleSelectCommitFile = (hash: string, filePath: string): void => {
    if (selectedCommitFile === filePath) {
      setSelectedCommitFile(null)
      setCommitDiff('')
      return
    }
    setSelectedCommitFile(filePath)
    setLoadingCommitDiff(true)
    void window.workbenchApi
      .getGitCommitDiff(projectPath, hash, filePath)
      .then((diff) => {
        setCommitDiff(diff)
        setLoadingCommitDiff(false)
      })
      .catch(() => setLoadingCommitDiff(false))
  }

  const filteredBranches = useMemo(() => {
    const q = branchQuery.trim().toLowerCase()
    if (!q) return branches
    return branches.filter((b) => b.name.toLowerCase().includes(q))
  }, [branches, branchQuery])

  if (!gitStatus?.isGitRepo) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-6 text-center text-xs text-[var(--text-tertiary)]">
        当前目录不是 Git 仓库，仍可正常浏览文件、使用终端和发起 Agent 对话。
      </div>
    )
  }

  const changes = gitStatus.changes

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--surface-sidebar)]">
      {/* Branch switcher + sub-mode switcher */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-whisper)] px-3 py-2">
        <Popover open={branchMenuOpen} onOpenChange={setBranchMenuOpen}>
          <PopoverTrigger
            render={
              <button
                type="button"
                className="inline-flex h-7 max-w-[180px] cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--surface-pill)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition-[background-color] duration-120 hover:bg-[var(--surface-active)]"
              >
                <GitBranch className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                <span className="truncate">{gitStatus.branch ?? 'HEAD'}</span>
                {(gitStatus.ahead > 0 || gitStatus.behind > 0) && (
                  <span className="shrink-0 font-mono text-[10.5px] text-[var(--text-tertiary)] tabular-nums">
                    {gitStatus.ahead > 0 ? `↑${gitStatus.ahead}` : ''}
                    {gitStatus.behind > 0 ? `↓${gitStatus.behind}` : ''}
                  </span>
                )}
                <ChevronDown className="size-3 shrink-0 text-[var(--text-tertiary)]" />
              </button>
            }
          />
          <PopoverContent side="bottom" align="start" className="flex h-[280px] w-[260px] flex-col p-2">
            <div className="-m-1 mb-1.5 shrink-0 p-1">
              <input
                type="text"
                value={branchQuery}
                onChange={(e) => setBranchQuery(e.target.value)}
                placeholder="筛选本地分支…"
                className="h-8 w-full rounded-lg bg-[var(--surface-pill)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
              />
            </div>
            <div className="thin-scroll min-h-0 flex-1 overflow-y-auto">
              {filteredBranches.map((b) => (
                <button
                  key={b.name}
                  type="button"
                  onClick={() => void handleCheckout(b.name)}
                  className={cn(
                    'flex h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 text-left text-xs transition-[background-color] duration-120',
                    b.current
                      ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                      : 'text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
                  )}
                >
                  <span className="truncate">{b.name}</span>
                  {b.current && <Check className="size-3.5 shrink-0" />}
                </button>
              ))}
            </div>
          </PopoverContent>
        </Popover>

        <div className="flex items-center gap-1">
          <div className="inline-flex items-center gap-0.5 rounded-lg bg-[var(--surface-pill)] p-0.5">
            <button
              type="button"
              onClick={() => setSubMode('working')}
              className={cn(
                'h-6 cursor-pointer rounded-md px-2 text-[11px] transition-[background-color,color] duration-120',
                subMode === 'working'
                  ? 'bg-[var(--surface-elevated)] font-medium text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              )}
            >
              变更{changes.length > 0 ? ` (${changes.length})` : ''}
            </button>
            <button
              type="button"
              onClick={() => setSubMode('history')}
              className={cn(
                'h-6 cursor-pointer rounded-md px-2 text-[11px] transition-[background-color,color] duration-120',
                subMode === 'history'
                  ? 'bg-[var(--surface-elevated)] font-medium text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              )}
            >
              提交记录
            </button>
          </div>

          <Tooltip content="刷新 Git 状态与历史" side="bottom">
            <button
              type="button"
              aria-label="刷新 Git"
              onClick={() => void handleRefresh()}
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              <RefreshCw className={cn('size-3.5', refreshing && 'animate-spin')} />
            </button>
          </Tooltip>
        </div>
      </div>

      {/* Mode 1: Working Tree Changes */}
      {subMode === 'working' && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div
            className={cn(
              'thin-scroll overflow-y-auto px-2 py-2',
              selectedWorkingFile ? 'max-h-[42%] shrink-0 border-b border-[var(--border-whisper)]' : 'min-h-0 flex-1'
            )}
          >
            {changes.length === 0 ? (
              <div className="py-10 text-center text-xs text-[var(--text-tertiary)]">
                工作区干净，暂无未提交改动
              </div>
            ) : (
              <div className="flex flex-col gap-0.5">
                {changes.map((file) => {
                  const active = selectedWorkingFile === file.path
                  const fileName = file.path.split('/').pop() ?? file.path
                  return (
                    <div
                      key={file.path}
                      className={cn(
                        'group flex h-8 items-center gap-2 rounded-lg px-2 text-xs transition-[background-color] duration-120',
                        active
                          ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                          : 'text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => handleSelectWorkingFile(file.path)}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                      >
                        <span className={cn('w-3.5 shrink-0 font-mono font-semibold', statusColor(file.status))}>
                          {file.status}
                        </span>
                        <FileTypeIcon name={fileName} className="size-3.5 shrink-0" />
                        <span className="min-w-0 flex-1 truncate" title={file.path}>
                          {file.path}
                        </span>
                      </button>

                      <div className="relative flex shrink-0 items-center justify-end">
                        {(file.additions > 0 || file.deletions > 0) && (
                          <span
                            className={cn(
                              'pointer-events-none font-mono text-[11px] tabular-nums transition-opacity duration-120',
                              file.status !== 'D' && 'group-hover:opacity-0'
                            )}
                          >
                            {file.additions > 0 && (
                              <span className="text-emerald-600 dark:text-emerald-400">+{file.additions}</span>
                            )}
                            {file.additions > 0 && file.deletions > 0 && ' '}
                            {file.deletions > 0 && (
                              <span className="text-rose-600 dark:text-rose-400">-{file.deletions}</span>
                            )}
                          </span>
                        )}

                        {file.status !== 'D' && (
                          <Tooltip content="查看完整文件" side="left">
                            <button
                              type="button"
                              aria-label="查看完整文件"
                              onClick={() => onOpenFileInExplorer(file.path)}
                              className="pointer-events-none absolute right-0 inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--text-secondary)] opacity-0 transition-opacity duration-120 group-hover:pointer-events-auto group-hover:opacity-100 hover:bg-[var(--surface-active)] hover:text-[var(--text-primary)]"
                            >
                              <FileCode2 className="size-3.5" />
                            </button>
                          </Tooltip>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>

          {selectedWorkingFile && (
            <UnifiedDiffViewer
              title={selectedWorkingFile}
              diffText={workingDiff}
              loading={loadingWorkingDiff}
              onClose={() => {
                setSelectedWorkingFile(null)
                setWorkingDiff('')
              }}
            />
          )}
        </div>
      )}

      {/* Mode 2: Commit History */}
      {subMode === 'history' && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div
            className={cn(
              'thin-scroll overflow-y-auto px-2 py-2',
              selectedCommitFile ? 'max-h-[45%] shrink-0 border-b border-[var(--border-whisper)]' : 'min-h-0 flex-1'
            )}
          >
            {commits.length === 0 ? (
              <div className="py-10 text-center text-xs text-[var(--text-tertiary)]">
                暂无提交记录
              </div>
            ) : (
              <div className="flex flex-col gap-0.5">
                {commits.map((commit) => {
                  const isOpen = selectedCommit?.hash === commit.hash
                  return (
                    <div key={commit.hash} className="flex flex-col">
                      <button
                        type="button"
                        onClick={() => handleSelectCommit(commit)}
                        className={cn(
                          'flex w-full cursor-pointer items-start gap-2 rounded-lg px-2.5 py-2 text-left transition-[background-color] duration-120',
                          isOpen
                            ? 'bg-[var(--surface-active)] text-[var(--text-primary)]'
                            : 'text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
                        )}
                      >
                        <GitCommitHorizontal className="mt-0.5 size-3.5 shrink-0 text-[var(--text-tertiary)]" />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">
                            {commit.subject || '(无提交说明)'}
                          </div>
                          <div className="mt-0.5 flex items-center gap-2 text-[11px] text-[var(--text-tertiary)]">
                            <span className="font-mono">{commit.shortHash}</span>
                            <span className="truncate">{commit.author}</span>
                            <span className="ml-auto shrink-0">{commit.relativeTime}</span>
                          </div>
                        </div>
                      </button>

                      {isOpen && commitFiles.length > 0 && (
                        <div className="mt-0.5 mb-1.5 ml-5 flex flex-col gap-0.5 border-l border-[var(--border-whisper)] pl-2">
                          {commitFiles.map((file) => {
                            const activeFile = selectedCommitFile === file.path
                            return (
                              <button
                                key={file.path}
                                type="button"
                                onClick={() => handleSelectCommitFile(commit.hash, file.path)}
                                className={cn(
                                  'flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-[11.5px] transition-[background-color] duration-100',
                                  activeFile
                                    ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                                    : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
                                )}
                              >
                                <span className={cn('w-3 shrink-0 font-mono font-semibold', statusColor(file.status))}>
                                  {file.status}
                                </span>
                                <span className="min-w-0 flex-1 truncate">{file.path}</span>
                                {(file.additions > 0 || file.deletions > 0) && (
                                  <span className="shrink-0 font-mono text-[10.5px] tabular-nums">
                                    {file.additions > 0 && (
                                      <span className="text-emerald-600 dark:text-emerald-400">+{file.additions}</span>
                                    )}
                                    {file.additions > 0 && file.deletions > 0 && ' '}
                                    {file.deletions > 0 && (
                                      <span className="text-rose-600 dark:text-rose-400">-{file.deletions}</span>
                                    )}
                                  </span>
                                )}
                              </button>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </div>

          {selectedCommit && selectedCommitFile && (
            <UnifiedDiffViewer
              title={`${selectedCommit.shortHash} · ${selectedCommitFile}`}
              diffText={commitDiff}
              loading={loadingCommitDiff}
              onClose={() => {
                setSelectedCommitFile(null)
                setCommitDiff('')
              }}
            />
          )}
        </div>
      )}
    </div>
  )
}
