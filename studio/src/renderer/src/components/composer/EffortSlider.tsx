import { Slider } from '@base-ui/react/slider'
import type { EffortLevel, EffortOption } from '@aidevlib/agent-chat-engine'
import { cn } from '@/lib/cn'

export const STANDARD_EFFORT_OPTIONS: readonly EffortOption[] = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Med' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'XHigh' }
]

const EFFORT_HINTS: Readonly<Record<EffortLevel, string>> = {
  low: '快速响应',
  medium: '速度与质量均衡',
  high: '深度推理分析',
  xhigh: '极限思考深度'
}

interface EffortSliderProps {
  value: EffortLevel | null
  options?: readonly EffortOption[]
  disabled?: boolean
  label?: string
  showHint?: boolean
  onChange: (next: EffortLevel) => void
  className?: string
}

export function EffortSlider({
  value,
  options = STANDARD_EFFORT_OPTIONS,
  disabled = false,
  label = '推理强度',
  showHint = true,
  onChange,
  className
}: EffortSliderProps): React.JSX.Element {
  const stops = options.length > 0 ? options : STANDARD_EFFORT_OPTIONS
  const maxIndex = Math.max(1, stops.length - 1)
  const resolvedIndex = Math.max(
    0,
    stops.findIndex((o) => o.value === (value ?? 'high'))
  )
  const activeStop = stops[resolvedIndex] ?? stops[0]!

  const handleIndexChange = (nextVal: number): void => {
    if (disabled) return
    const clamped = Math.min(stops.length - 1, Math.max(0, Math.round(nextVal)))
    const target = stops[clamped]
    if (target && target.value !== activeStop.value) {
      onChange(target.value)
    }
  }

  return (
    <div className={cn('flex flex-col gap-2 select-none', disabled && 'opacity-40', className)}>
      {/* Header row: label left, live stop + hint right */}
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-medium text-[var(--text-secondary)]">{label}</span>
        <span className="text-xs text-[var(--text-primary)] tabular-nums">
          <span className="font-semibold">{activeStop.label}</span>
          {showHint && !disabled && (
            <span className="ml-1.5 font-normal text-[var(--text-tertiary)]">
              · {EFFORT_HINTS[activeStop.value]}
            </span>
          )}
        </span>
      </div>

      {/* Tactile draggable track with magnetic step detents */}
      <div className="px-2 py-0.5">
        <Slider.Root
          min={0}
          max={maxIndex}
          step={1}
          value={resolvedIndex}
          disabled={disabled || stops.length <= 1}
          onValueChange={(v) => {
            const numeric = Array.isArray(v) ? (v[0] ?? 0) : v
            handleIndexChange(numeric)
          }}
        >
          <Slider.Control className="relative flex h-5 w-full touch-none items-center cursor-pointer data-[disabled]:cursor-not-allowed">
            <Slider.Track className="relative h-1.5 w-full rounded-full bg-[var(--surface-active)]">
              <Slider.Indicator className="h-full rounded-full bg-[var(--primary-bg)] transition-[width] duration-75" />

              {/* Discrete step detent dots */}
              {stops.map((stop, idx) => {
                const pct = stops.length > 1 ? (idx / (stops.length - 1)) * 100 : 0
                const filled = idx <= resolvedIndex
                return (
                  <span
                    key={stop.value}
                    aria-hidden="true"
                    style={{ left: `${pct}%` }}
                    className={cn(
                      'pointer-events-none absolute top-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full transition-colors duration-120',
                      filled ? 'bg-[var(--primary-fg)]/70' : 'bg-[var(--text-tertiary)]/55'
                    )}
                  />
                )
              })}

              <Slider.Thumb
                aria-label={label}
                className={cn(
                  'size-4 rounded-full bg-[var(--primary-bg)] shadow-[0_1px_5px_rgba(0,0,0,0.34)] ring-2 ring-[var(--surface-elevated)] outline-none',
                  'cursor-grab transition-transform duration-120 hover:scale-110 active:cursor-grabbing data-[dragging]:scale-115',
                  'focus-visible:ring-[3px] focus-visible:ring-[var(--focus-ring)]'
                )}
              />
            </Slider.Track>
          </Slider.Control>
        </Slider.Root>
      </div>

      {/* Clickable aligned tick labels below track — matches track px-2 inset exactly */}
      <div className="px-2">
        <div className="relative h-4">
          {stops.map((stop, idx) => {
            const pct = stops.length > 1 ? (idx / (stops.length - 1)) * 100 : 0
            const isFirst = idx === 0
            const isLast = idx === stops.length - 1
            const active = idx === resolvedIndex && !disabled

            return (
              <button
                key={stop.value}
                type="button"
                disabled={disabled}
                onClick={() => handleIndexChange(idx)}
                style={{ left: `${pct}%` }}
                className={cn(
                  'absolute top-0 cursor-pointer text-[11px] leading-4 transition-colors duration-120 disabled:cursor-not-allowed',
                  isFirst ? '-translate-x-1' : isLast ? '-translate-x-[calc(100%-4px)]' : '-translate-x-1/2',
                  active
                    ? 'font-semibold text-[var(--text-primary)]'
                    : 'text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]'
                )}
              >
                {stop.label}
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}
