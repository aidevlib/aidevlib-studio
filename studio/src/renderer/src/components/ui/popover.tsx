import type * as React from 'react'
import { Popover as BasePopover } from '@base-ui/react/popover'
import { cn } from '@/lib/cn'

export const Popover = BasePopover.Root
export const PopoverTrigger = BasePopover.Trigger

interface PopoverContentProps {
  children: React.ReactNode
  className?: string
  side?: 'top' | 'bottom' | 'left' | 'right'
  align?: 'start' | 'center' | 'end'
  sideOffset?: number
}

export function PopoverContent({
  children,
  className,
  side = 'top',
  align = 'start',
  sideOffset = 8
}: PopoverContentProps): React.JSX.Element {
  return (
    <BasePopover.Portal>
      <BasePopover.Positioner
        side={side}
        align={align}
        sideOffset={sideOffset}
        collisionPadding={{ top: 48, right: 12, bottom: 12, left: 12 }}
        className="z-50"
      >
        <BasePopover.Popup
          className={cn(
            'rounded-2xl bg-[var(--surface-elevated)] text-[var(--text-primary)] shadow-[var(--shadow-popover)] backdrop-blur-xl outline-none',
            'origin-[var(--transform-origin)] transition-[opacity,transform] duration-160 ease-[var(--motion-ease)] data-[starting-style]:scale-[0.97] data-[starting-style]:opacity-0 data-[ending-style]:scale-[0.97] data-[ending-style]:opacity-0',
            className
          )}
        >
          {children}
        </BasePopover.Popup>
      </BasePopover.Positioner>
    </BasePopover.Portal>
  )
}
