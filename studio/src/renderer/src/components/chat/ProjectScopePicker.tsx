import { useMemo, useState } from 'react'
import {
  Check,
  ChevronDown,
  Folder,
  FolderGit2,
  FolderPlus,
  MessageSquare,
  Search
} from 'lucide-react'
import { useWorkbenchStore } from '@/store/workbench-store'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/cn'

interface ProjectScopePickerProps {
  activeProjectId: string | null
  onSelectProject: (projectId: string | null) => void
  onAddProject: () => void | Promise<void>
  variant?: 'pill' | 'ghost'
  side?: 'top' | 'bottom'
  align?: 'start' | 'center' | 'end'
}

export function ProjectScopePicker({
  activeProjectId,
  onSelectProject,
  onAddProject,
  variant = 'pill',
  side = 'bottom',
  align = 'center'
}: ProjectScopePickerProps): React.JSX.Element {
  const projects = useWorkbenchStore((s) => s.projects)
  const gitStatusByProject = useWorkbenchStore((s) => s.gitStatusByProject)

  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')

  const activeProject = useMemo(
    () => (activeProjectId ? (projects.find((p) => p.id === activeProjectId) ?? null) : null),
    [projects, activeProjectId]
  )

  const trimmedQuery = query.trim().toLowerCase()

  const showGeneralOption = useMemo(() => {
    if (!trimmedQuery) return true
    return (
      '通用对话'.includes(trimmedQuery) ||
      'general'.includes(trimmedQuery) ||
      '不绑定'.includes(trimmedQuery)
    )
  }, [trimmedQuery])

  const filteredProjects = useMemo(() => {
    if (!trimmedQuery) return projects
    return projects.filter((project) => project.name.toLowerCase().includes(trimmedQuery))
  }, [projects, trimmedQuery])

  const handleOpenChange = (nextOpen: boolean): void => {
    setOpen(nextOpen)
    if (nextOpen) {
      setQuery('')
    }
  }

  const handleChoose = (nextProjectId: string | null): void => {
    setOpen(false)
    onSelectProject(nextProjectId)
  }

  const handleAdd = (): void => {
    setOpen(false)
    void onAddProject()
  }

  const triggerButton = (
    <button
      type="button"
      aria-label={
        activeProject ? `对话归属：${activeProject.name}，点击切换` : '对话归属：通用对话，点击切换'
      }
      className={cn(
        'inline-flex cursor-pointer items-center gap-1.5 rounded-full transition-[background-color,color] duration-140 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
        variant === 'pill'
          ? 'h-8 bg-[var(--surface-pill)] px-3 text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-active)] data-[popup-open]:bg-[var(--surface-active)]'
          : 'h-7 px-2.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] data-[popup-open]:bg-[var(--surface-active)] data-[popup-open]:text-[var(--text-primary)]'
      )}
    >
      {activeProject ? (
        activeProject.isGitRepo ? (
          <FolderGit2
            className="size-3.5 shrink-0 text-[var(--text-secondary)]"
            strokeWidth={1.75}
          />
        ) : (
          <Folder className="size-3.5 shrink-0 text-[var(--text-secondary)]" strokeWidth={1.75} />
        )
      ) : (
        <MessageSquare
          className="size-3.5 shrink-0 text-[var(--text-secondary)]"
          strokeWidth={1.75}
        />
      )}
      <span className={cn('truncate', variant === 'pill' ? 'max-w-[180px]' : 'max-w-[136px]')}>
        {activeProject ? activeProject.name : '通用对话'}
      </span>
      <ChevronDown className="size-3 shrink-0 text-[var(--text-tertiary)]" strokeWidth={1.75} />
    </button>
  )

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger render={triggerButton} />

      {/* Strictly fixed-height popover (no max-h jitter), zero nested cards, pure soft-fill selected states */}
      <PopoverContent
        side={side}
        align={align}
        sideOffset={8}
        className="flex h-[304px] w-[272px] flex-col overflow-hidden p-2"
      >
        {/* Top search bar with p-1 -m-1 focus ring clearance */}
        <div className="shrink-0 border-b border-[var(--border-whisper)] pb-2">
          <div className="-m-1 p-1">
            <div className="flex h-8 items-center gap-2 rounded-lg bg-[var(--surface-pill)] px-2.5 focus-within:ring-2 focus-within:ring-[var(--focus-ring)]">
              <Search className="size-3.5 shrink-0 text-[var(--text-tertiary)]" strokeWidth={1.75} />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    setOpen(false)
                  }
                }}
                placeholder="筛选本地工程或通用对话…"
                aria-label="筛选本地工程或通用对话"
                className="w-full bg-transparent text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
              />
            </div>
          </div>
        </div>

        {/* Fixed-height internal scroll list (px-1 preserves focus ring clearance inside overflow-y-auto) */}
        <div className="thin-scroll min-h-0 flex-1 overflow-y-auto px-1 py-1.5">
          {showGeneralOption && (
            <button
              type="button"
              onClick={() => handleChoose(null)}
              className={cn(
                'flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left transition-[background-color,color] duration-120 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                activeProjectId === null
                  ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                  : 'font-normal text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
              )}
            >
              <MessageSquare
                className="size-3.5 shrink-0 text-[var(--text-secondary)]"
                strokeWidth={1.75}
              />
              <span className="min-w-0 flex-1 truncate text-[13px]">通用对话</span>
              {activeProjectId === null ? (
                <Check className="size-3.5 shrink-0 text-[var(--text-primary)]" strokeWidth={2} />
              ) : (
                <span className="shrink-0 text-[11px] text-[var(--text-tertiary)]">不绑定工程</span>
              )}
            </button>
          )}

          {showGeneralOption && (
            <div className="my-1.5 h-px bg-[var(--border-whisper)]" aria-hidden="true" />
          )}

          <div className="px-2.5 pb-1 text-[11px] font-medium text-[var(--text-tertiary)]">
            本地工程
          </div>

          {projects.length === 0 ? (
            <div className="px-2.5 py-4 text-center text-xs text-[var(--text-tertiary)]">
              尚未添加本地工程
            </div>
          ) : filteredProjects.length === 0 ? (
            <div className="px-2.5 py-4 text-center text-xs text-[var(--text-tertiary)]">
              未找到匹配的工程
            </div>
          ) : (
            <div className="flex flex-col gap-0.5">
              {filteredProjects.map((project) => {
                const isSelected = activeProjectId === project.id
                const branch = gitStatusByProject[project.id]?.branch
                return (
                  <button
                    key={project.id}
                    type="button"
                    onClick={() => handleChoose(project.id)}
                    className={cn(
                      'flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left transition-[background-color,color] duration-120 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                      isSelected
                        ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                        : 'font-normal text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
                    )}
                  >
                    {project.isGitRepo ? (
                      <FolderGit2
                        className="size-3.5 shrink-0 text-[var(--text-secondary)]"
                        strokeWidth={1.75}
                      />
                    ) : (
                      <Folder
                        className="size-3.5 shrink-0 text-[var(--text-secondary)]"
                        strokeWidth={1.75}
                      />
                    )}
                    <span className="min-w-0 flex-1 truncate text-[13px]">{project.name}</span>
                    {isSelected ? (
                      <Check
                        className="size-3.5 shrink-0 text-[var(--text-primary)]"
                        strokeWidth={2}
                      />
                    ) : branch ? (
                      <span className="max-w-[68px] shrink-0 truncate text-[11px] text-[var(--text-tertiary)]">
                        {branch}
                      </span>
                    ) : null}
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {/* Fixed bottom action */}
        <div className="shrink-0 border-t border-[var(--border-whisper)] pt-1.5">
          <button
            type="button"
            onClick={handleAdd}
            className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-[12.5px] font-normal text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          >
            <FolderPlus className="size-3.5 shrink-0" strokeWidth={1.75} />
            <span className="truncate">添加本地工程…</span>
          </button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
