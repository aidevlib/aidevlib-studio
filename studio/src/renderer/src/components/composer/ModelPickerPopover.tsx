import { useEffect, useMemo, useState } from 'react'
import { Check, ChevronDown, Copy, Download, Loader2, Search } from 'lucide-react'
import type { EffortLevel, ModelOption, ProviderId } from '@aidevlib/agent-chat-engine'
import { CORE_PROVIDER_IDS } from '@shared/ipc-contract'
import { getPlatformInstallCommand } from '@shared/cli-install-catalog'
import { useWorkbenchStore } from '@/store/workbench-store'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip } from '@/components/ui/tooltip'
import { showToast } from '@/components/ui/toast'
import { PROVIDER_DISPLAY_NAMES, ProviderIcon } from '@/components/icons/ProviderIcons'
import { EffortSlider, STANDARD_EFFORT_OPTIONS } from './EffortSlider'
import { cn } from '@/lib/cn'

const CLAUDE_VERSIONED_MODEL_RE =
  /^claude-(opus|sonnet|haiku|fable)-(\d+)-(\d+)(?:-\d{8})?(?:\[[^\]]+\])?$/i

function formatUnlistedModelLabel(modelId: string): string {
  const match = CLAUDE_VERSIONED_MODEL_RE.exec(modelId.trim())
  if (match?.[1] && match[2] && match[3]) {
    const family = match[1].charAt(0).toUpperCase() + match[1].slice(1).toLowerCase()
    return `${family} ${match[2]}.${match[3]}`
  }
  return modelId
}

interface ModelPickerPopoverProps {
  provider: ProviderId
  modelId: string | null
  effort: EffortLevel | null
  onChange: (next: { provider: ProviderId; modelId: string | null; effort: EffortLevel | null }) => void
  openExternal?: boolean
  onOpenExternalChange?: (open: boolean) => void
  compact?: boolean
  disabled?: boolean
  side?: 'top' | 'bottom'
  align?: 'start' | 'end'
  triggerVariant?: 'ghost' | 'pill' | 'compact'
  showEffortBadge?: boolean
  allowInheritDefault?: boolean
  isInherited?: boolean
  onSelectInheritDefault?: () => void
  /** When true and modelId is null, display "<CLI> · CLI 默认" instead of pretending the first model is selected. */
  showDefaultWhenModelNull?: boolean
}

const EFFORT_BADGE_LABELS: Readonly<Record<EffortLevel, string>> = {
  low: 'Low',
  medium: 'Med',
  high: 'High',
  xhigh: 'XHigh'
}

const EMPTY_MODELS: ModelOption[] = []

export function ModelPickerPopover({
  provider,
  modelId,
  effort,
  onChange,
  openExternal,
  onOpenExternalChange,
  compact = false,
  disabled = false,
  side = 'top',
  align = 'start',
  triggerVariant = 'ghost',
  showEffortBadge = false,
  allowInheritDefault = false,
  isInherited = false,
  onSelectInheritDefault,
  showDefaultWhenModelNull = false
}: ModelPickerPopoverProps): React.JSX.Element {
  const [internalOpen, setInternalOpen] = useState(false)
  const open = openExternal ?? internalOpen
  const [browsingProvider, setBrowsingProvider] = useState<ProviderId>(provider)
  const [query, setQuery] = useState('')

  const providers = useWorkbenchStore((s) => s.providers)
  const platform = useWorkbenchStore((s) => s.platform)
  const modelsByProvider = useWorkbenchStore((s) => s.modelsByProvider)
  const loadingModelsByProvider = useWorkbenchStore((s) => s.loadingModelsByProvider)
  const ensureProviderModels = useWorkbenchStore((s) => s.ensureProviderModels)
  const openSettings = useWorkbenchStore((s) => s.openSettings)

  const setOpen = (next: boolean): void => {
    setInternalOpen(next)
    onOpenExternalChange?.(next)
    if (next) {
      setBrowsingProvider(provider)
      setQuery('')
      void ensureProviderModels(provider)
    }
  }

  useEffect(() => {
    if (open) {
      void ensureProviderModels(provider)
    }
  }, [open, provider, ensureProviderModels])

  const activeModels = modelsByProvider[provider] ?? EMPTY_MODELS
  const browsingModels = modelsByProvider[browsingProvider] ?? EMPTY_MODELS
  const isLoading = loadingModelsByProvider[browsingProvider] === true

  const matchedModelObj: ModelOption | undefined = modelId
    ? activeModels.find((m) => m.id === modelId)
    : undefined
  const activeModelObj: ModelOption | undefined =
    matchedModelObj ?? (!modelId ? activeModels[0] : undefined)
  const browsingProbe = providers.find((p) => p.id === browsingProvider)

  const filteredModels = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return browsingModels
    return browsingModels.filter(
      (m) => m.label.toLowerCase().includes(q) || m.id.toLowerCase().includes(q)
    )
  }, [browsingModels, query])

  const unlistedModelRow = useMemo(() => {
    if (browsingProvider !== provider || !modelId || matchedModelObj) return null
    const label = formatUnlistedModelLabel(modelId)
    const q = query.trim().toLowerCase()
    if (q && !label.toLowerCase().includes(q) && !modelId.toLowerCase().includes(q)) {
      return null
    }
    return { id: modelId, label }
  }, [browsingProvider, matchedModelObj, modelId, provider, query])

  const availableEfforts = useMemo(() => {
    const targetModel =
      browsingProvider === provider
        ? activeModelObj
        : browsingModels[0]
    if (!targetModel) return []
    return targetModel.efforts.length > 0 ? targetModel.efforts : []
  }, [activeModelObj, browsingModels, browsingProvider, provider])

  const handleSelectProviderTab = (nextProvider: ProviderId): void => {
    setBrowsingProvider(nextProvider)
    setQuery('')
    void ensureProviderModels(nextProvider)
  }

  const handleSelectModel = (model: ModelOption): void => {
    const validEffort =
      effort && model.efforts.some((e) => e.value === effort)
        ? effort
        : (model.defaultEffort ?? model.efforts[0]?.value ?? null)
    onChange({
      provider: model.provider,
      modelId: model.id,
      effort: validEffort
    })
    setOpen(false)
  }

  const handleSelectEffort = (nextEffort: EffortLevel): void => {
    const targetModels = modelsByProvider[browsingProvider] ?? []
    const chosenModel =
      browsingProvider === provider
        ? (modelId ?? targetModels[0]?.id ?? null)
        : (targetModels[0]?.id ?? null)
    onChange({
      provider: browsingProvider,
      modelId: chosenModel,
      effort: nextEffort
    })
  }

  const isUnpinnedDefault = Boolean(showDefaultWhenModelNull && !modelId)
  const triggerLabel = isUnpinnedDefault
    ? `${PROVIDER_DISPLAY_NAMES[provider]} · CLI 默认`
    : activeModelObj?.label ||
      (modelId ? formatUnlistedModelLabel(modelId) : null) ||
      PROVIDER_DISPLAY_NAMES[provider]

  const triggerClass =
    triggerVariant === 'pill'
      ? 'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md bg-[var(--surface-pill)] px-2 text-xs font-medium text-[var(--text-primary)] transition-[background-color,color] duration-140 hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]'
      : triggerVariant === 'compact'
        ? 'inline-flex h-6 cursor-pointer items-center gap-1 rounded-md bg-[var(--surface-hover)] px-2 text-[11px] font-medium text-[var(--text-primary)] transition-[background-color,color] duration-140 hover:bg-[var(--surface-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]'
        : 'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-[13px] font-medium text-[var(--text-secondary)] transition-[background-color,color] duration-140 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]'

  return (
    <Popover open={open && !disabled} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            disabled={disabled}
            aria-label={disabled ? triggerLabel : undefined}
            title={disabled ? `${triggerLabel}（当前回合结束后可切换模型）` : undefined}
            className={cn(triggerClass, 'min-w-0 disabled:cursor-not-allowed disabled:opacity-65')}
          >
            <ProviderIcon
              provider={provider}
              className={cn(triggerVariant === 'compact' ? 'size-3' : 'size-3.5', 'shrink-0')}
            />
            <span
              className={cn(
                'truncate',
                disabled && 'hidden @min-[390px]:inline',
                triggerVariant === 'compact'
                  ? 'max-w-[148px]'
                  : compact
                    ? 'max-w-[116px]'
                    : 'max-w-[180px]'
              )}
            >
              {triggerLabel}
            </span>
            {isInherited && (
              <span className="shrink-0 rounded bg-[var(--surface-hover)] px-1 py-0.2 text-[10px] font-normal text-[var(--text-tertiary)]">
                工程默认
              </span>
            )}
            {showEffortBadge && effort && (
              <span className="shrink-0 text-[10.5px] font-normal text-[var(--text-tertiary)]">
                · {EFFORT_BADGE_LABELS[effort]}
              </span>
            )}
            {!disabled && <ChevronDown className="size-3 shrink-0 text-[var(--text-tertiary)]" />}
          </button>
        }
      />

      {/* Strictly fixed-height popover — zero resize jitter; strictly zero indicator bars */}
      <PopoverContent
        side={side}
        align={align}
        sideOffset={8}
        className="flex h-[438px] w-[356px] flex-col overflow-hidden p-2.5"
      >
        {/* Top 6-CLI provider icon strip — pure borderless soft-fill selected state */}
        <div
          role="tablist"
          aria-label="选择本机 Agent 供应商"
          className="flex shrink-0 items-center gap-1 pb-2"
        >
          {CORE_PROVIDER_IDS.map((pid) => {
            const probe = providers.find((p) => p.id === pid)
            const installed = probe?.installed ?? false
            const selected = browsingProvider === pid
            const tooltipText = installed
              ? `${PROVIDER_DISPLAY_NAMES[pid]}${probe?.version ? ` · ${probe.version}` : ''}`
              : `${PROVIDER_DISPLAY_NAMES[pid]}（本机未安装）`

            return (
              <Tooltip key={pid} content={tooltipText} side="top">
                <button
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => handleSelectProviderTab(pid)}
                  className={cn(
                    'flex h-9 flex-1 cursor-pointer items-center justify-center rounded-xl transition-[background-color,opacity] duration-140 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                    selected
                      ? 'bg-[var(--surface-active)] text-[var(--text-primary)]'
                      : 'bg-transparent text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]',
                    !installed && !selected && 'opacity-45',
                    !installed && selected && 'opacity-75'
                  )}
                >
                  <ProviderIcon provider={pid} className="size-[18px]" />
                </button>
              </Tooltip>
            )
          })}
        </div>

        {/* Search bar with p-1 -m-1 focus ring clearance */}
        <div className="shrink-0 border-y border-[var(--border-whisper)] py-2">
          <div className="-m-1 p-1">
            <div className="flex h-8 items-center gap-2 rounded-lg bg-[var(--surface-pill)] px-2.5 focus-within:ring-2 focus-within:ring-[var(--focus-ring)]">
              <Search className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`搜索 ${PROVIDER_DISPLAY_NAMES[browsingProvider]} 模型…`}
                className="w-full bg-transparent text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
              />
            </div>
          </div>
        </div>

        {/* Fixed-height internal scroll model list */}
        <div className="thin-scroll min-h-0 flex-1 overflow-y-auto py-1.5">
          {browsingProbe && !browsingProbe.installed && (() => {
            const installCmd = getPlatformInstallCommand(browsingProbe.id, platform)
            return (
              <div
                data-picker-cli-install-banner={browsingProbe.id}
                className="mb-1.5 border-y border-amber-500/15 bg-amber-500/[0.07] px-2.5 py-2 text-xs text-amber-800 dark:bg-amber-500/[0.12] dark:text-amber-200"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate">
                    本机未安装 <code className="font-mono font-medium">{browsingProbe.command}</code>
                  </span>
                  <div className="flex shrink-0 items-center gap-1">
                    {installCmd && (
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard.writeText(installCmd)
                          showToast(`已复制 ${browsingProbe.name} 安装命令`, 'success')
                        }}
                        className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-amber-800 transition-colors hover:bg-amber-500/15 dark:text-amber-200"
                      >
                        <Copy className="size-3" />
                        复制命令
                      </button>
                    )}
                    <button
                      type="button"
                      data-picker-open-cli-install={browsingProbe.id}
                      onClick={() => {
                        setOpen(false)
                        openSettings('providers', browsingProbe.id)
                      }}
                      className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md bg-amber-500/18 px-2 text-[11px] font-medium text-amber-900 transition-colors hover:bg-amber-500/26 dark:bg-amber-500/26 dark:text-amber-100"
                    >
                      <Download className="size-3" />
                      点击安装
                    </button>
                  </div>
                </div>
                <div className="mt-1 truncate font-mono text-[10.5px] opacity-80">
                  {installCmd ?? browsingProbe.installHint}
                </div>
              </div>
            )
          })()}

          {isLoading ? (
            <div className="flex h-full items-center justify-center gap-2 text-xs text-[var(--text-secondary)]">
              <Loader2 className="size-3.5 animate-spin" />
              <span>正在读取可用模型…</span>
            </div>
          ) : filteredModels.length === 0 && !unlistedModelRow ? (
            <div className="flex h-full items-center justify-center text-xs text-[var(--text-tertiary)]">
              未找到匹配的模型
            </div>
          ) : (
            <div className="flex flex-col gap-0.5">
              {unlistedModelRow && (
                <button
                  key={`unlisted-${unlistedModelRow.id}`}
                  type="button"
                  onClick={() => setOpen(false)}
                  className="flex h-9 w-full cursor-pointer items-center justify-between gap-2 rounded-lg bg-[var(--surface-active)] px-2.5 text-left text-[13px] font-medium text-[var(--text-primary)] transition-[background-color,color] duration-120"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate">{unlistedModelRow.label}</span>
                    <span className="shrink-0 rounded bg-[var(--surface-pill)] px-1.5 py-0.5 text-[10px] font-normal text-[var(--text-secondary)]">
                      当前模型
                    </span>
                  </span>
                  <Check className="size-3.5 shrink-0 text-[var(--text-primary)]" />
                </button>
              )}
              {filteredModels.map((model) => {
                const isSelected =
                  browsingProvider === provider &&
                  (modelId === model.id ||
                    (!isUnpinnedDefault && !modelId && activeModelObj?.id === model.id))
                return (
                  <button
                    key={model.id}
                    type="button"
                    onClick={() => handleSelectModel(model)}
                    className={cn(
                      'flex h-9 w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 text-left text-[13px] transition-[background-color,color] duration-120',
                      isSelected
                        ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                        : 'text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
                    )}
                  >
                    <span className="truncate">{model.label}</span>
                    {isSelected && <Check className="size-3.5 shrink-0 text-[var(--text-primary)]" />}
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {/* Bottom ChatGPT-style draggable reasoning effort slider */}
        <div className="shrink-0 border-t border-[var(--border-whisper)] px-1 pt-2.5 pb-0.5">
          <EffortSlider
            value={effort ?? activeModelObj?.defaultEffort ?? 'high'}
            options={availableEfforts.length > 0 ? availableEfforts : STANDARD_EFFORT_OPTIONS}
            disabled={availableEfforts.length === 0}
            onChange={handleSelectEffort}
          />
          {allowInheritDefault && onSelectInheritDefault && !isInherited && (
            <div className="mt-2 flex justify-end border-t border-[var(--border-whisper)] pt-2">
              <button
                type="button"
                onClick={() => {
                  onSelectInheritDefault()
                  setOpen(false)
                }}
                className="cursor-pointer rounded-md px-2 py-1 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              >
                恢复跟随当前工程默认 Agent
              </button>
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
