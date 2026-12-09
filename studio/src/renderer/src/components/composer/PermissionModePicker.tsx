import { useState } from 'react'
import { Check, ChevronDown, Eye, ShieldAlert, ShieldCheck } from 'lucide-react'
import type { PermissionMode, ProviderId } from '@aidevlib/agent-chat-engine'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { PROVIDER_DISPLAY_NAMES } from '@/components/icons/ProviderIcons'
import { Tooltip } from '@/components/ui/tooltip'
import { cn } from '@/lib/cn'

interface PermissionModePickerProps {
  value: PermissionMode
  provider: ProviderId
  hasProject?: boolean
  compact?: boolean
  align?: 'start' | 'end'
  disabled?: boolean
  onChange: (next: PermissionMode) => void
}

interface PermissionOptionMeta {
  value: PermissionMode
  label: string
  shortLabel: string
  description: string
  icon: React.ComponentType<{ className?: string }>
}

const PERMISSION_OPTIONS: readonly PermissionOptionMeta[] = [
  {
    value: 'read_only',
    label: '只读',
    shortLabel: '只读',
    description: '仅读取分析与规划，禁止修改文件或执行写命令',
    icon: Eye
  },
  {
    value: 'auto',
    label: '自动',
    shortLabel: '自动',
    description: '工作区内编辑与安全命令自动放行，高危操作仍需确认',
    icon: ShieldCheck
  },
  {
    value: 'full_access',
    label: '全部权限',
    shortLabel: '全部权限',
    description: '跳过权限与沙箱限制，直接放行所有工具调用（仅当前对话）',
    icon: ShieldAlert
  }
]

export function getProviderPermissionHint(provider: ProviderId, mode: PermissionMode): string {
  if (provider === 'codex') {
    if (mode === 'read_only') return 'read-only · 只读'
    if (mode === 'full_access') return 'danger-full-access'
    return 'workspace-write · 自动'
  }
  if (provider === 'claude') {
    if (mode === 'read_only') return 'plan (只读)'
    if (mode === 'full_access') return 'bypassPermissions'
    return 'acceptEdits + 安全命令'
  }
  if (mode === 'read_only') return '只读拦截'
  if (mode === 'full_access') return '全部自动放行'
  return '安全自动放行'
}

export function PermissionModePicker({
  value,
  provider,
  hasProject = true,
  compact = false,
  align = 'end',
  disabled = false,
  onChange
}: PermissionModePickerProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const activeOption =
    PERMISSION_OPTIONS.find((opt) => opt.value === value) ?? PERMISSION_OPTIONS[1]!
  const ActiveIcon = activeOption.icon

  const triggerToneClass =
    value === 'read_only'
      ? 'text-sky-600 hover:bg-[var(--surface-hover)] hover:text-sky-700 data-[popup-open]:bg-[var(--surface-active)] dark:text-sky-400 dark:hover:text-sky-300'
      : value === 'full_access'
        ? 'text-amber-600 hover:bg-[var(--surface-hover)] hover:text-amber-700 data-[popup-open]:bg-[var(--surface-active)] dark:text-amber-400 dark:hover:text-amber-300'
        : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] data-[popup-open]:bg-[var(--surface-active)]'

  return (
    <Popover open={open} onOpenChange={(next) => !disabled && setOpen(next)}>
      <Tooltip content={`执行权限：${activeOption.label}（${getProviderPermissionHint(provider, value)}）`}>
        <PopoverTrigger
          render={
            <button
              type="button"
              disabled={disabled}
              aria-label={`执行权限：${activeOption.label}`}
              className={cn(
                'inline-flex shrink-0 items-center rounded-full font-medium transition-[background-color,color,opacity] duration-140 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                compact ? 'h-7 gap-1 px-1.5 text-[11.5px]' : 'h-8 gap-1 px-2 text-[12px]',
                disabled ? 'cursor-not-allowed opacity-55' : 'cursor-pointer',
                triggerToneClass
              )}
            >
              <ActiveIcon
                className={cn(
                  'shrink-0',
                  compact ? 'size-3' : 'size-3.5',
                  value === 'auto' && 'text-[var(--text-tertiary)]'
                )}
              />
              <span>{activeOption.shortLabel}</span>
              <ChevronDown
                className={cn(
                  'shrink-0 opacity-60',
                  compact ? 'size-2.5' : 'size-3',
                  value === 'auto' && 'text-[var(--text-tertiary)]'
                )}
              />
            </button>
          }
        />
      </Tooltip>

      <PopoverContent side="top" align={align} sideOffset={10} className="w-[300px] p-2">
        <div className="flex items-center justify-between px-2.5 py-1.5 text-[11.5px] text-[var(--text-tertiary)]">
          <span className="font-medium text-[var(--text-secondary)]">执行权限</span>
          <span>{PROVIDER_DISPLAY_NAMES[provider]}</span>
        </div>

        <div className="mt-0.5 flex flex-col gap-0.5">
          {PERMISSION_OPTIONS.map((opt) => {
            const Icon = opt.icon
            const selected = opt.value === value
            const cliHint = getProviderPermissionHint(provider, opt.value)
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => {
                  onChange(opt.value)
                  setOpen(false)
                }}
                className={cn(
                  'flex w-full cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-[background-color,color] duration-120 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                  selected
                    ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
                )}
              >
                <Icon
                  className={cn(
                    'mt-0.5 size-4 shrink-0',
                    opt.value === 'read_only'
                      ? 'text-sky-600 dark:text-sky-400'
                      : opt.value === 'full_access'
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-[var(--text-secondary)]'
                  )}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[13px] leading-tight text-[var(--text-primary)]">
                      {opt.label}
                    </span>
                    <span className="truncate font-mono text-[10.5px] font-normal text-[var(--text-tertiary)]">
                      {cliHint}
                    </span>
                  </div>
                  <div className="mt-0.5 text-[11.5px] leading-snug font-normal text-[var(--text-tertiary)]">
                    {opt.description}
                  </div>
                </div>
                {selected && <Check className="mt-0.5 size-3.5 shrink-0 text-[var(--text-primary)]" />}
              </button>
            )
          })}
        </div>

        {!hasProject && (
          <div className="mt-1.5 bg-amber-500/[0.08] px-2.5 py-1.5 text-[11px] leading-snug text-amber-800 dark:bg-amber-500/[0.12] dark:text-amber-200">
            通用对话工作目录为用户主目录（~），使用全部权限请谨慎
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
