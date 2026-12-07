import type * as React from 'react'
import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip'
import { cn } from '@/lib/cn'

export function TooltipProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <BaseTooltip.Provider delay={260}>{children}</BaseTooltip.Provider>
}

interface TooltipProps {
  content: React.ReactNode
  side?: 'top' | 'bottom' | 'left' | 'right'
  sideOffset?: number
  children: React.ReactElement
}

export function Tooltip({
  content,
  side = 'top',
  sideOffset = 6,
  children
}: TooltipProps): React.JSX.Element {
  return (
    <BaseTooltip.Root>
      <BaseTooltip.Trigger render={children} />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner
          side={side}
          sideOffset={sideOffset}
          collisionPadding={{ top: 48, right: 10, bottom: 10, left: 10 }}
          className="z-50"
        >
          <BaseTooltip.Popup
            className={cn(
              'rounded-lg bg-[var(--surface-elevated)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] shadow-[var(--shadow-popover)] backdrop-blur-xl',
              'origin-[var(--transform-origin)] transition-[opacity,transform] duration-150 data-[starting-style]:scale-95 data-[starting-style]:opacity-0 data-[ending-style]:scale-95 data-[ending-style]:opacity-0'
            )}
          >
            {content}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  )
}
