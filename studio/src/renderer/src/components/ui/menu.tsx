import type * as React from 'react'
import { Menu as BaseMenu } from '@base-ui/react/menu'
import { cn } from '@/lib/cn'

export const DropdownMenu = BaseMenu.Root
export const DropdownMenuTrigger = BaseMenu.Trigger
export const DropdownMenuSub = BaseMenu.SubmenuRoot

export function DropdownMenuContent({
  children,
  className,
  side = 'bottom',
  align = 'end',
  sideOffset = 6
}: {
  children: React.ReactNode
  className?: string
  side?: 'top' | 'bottom' | 'left' | 'right'
  align?: 'start' | 'center' | 'end'
  sideOffset?: number
}): React.JSX.Element {
  return (
    <BaseMenu.Portal>
      <BaseMenu.Positioner
        side={side}
        align={align}
        sideOffset={sideOffset}
        collisionPadding={{ top: 48, right: 12, bottom: 12, left: 12 }}
        className="z-50"
      >
        <BaseMenu.Popup
          className={cn(
            'min-w-[172px] rounded-xl bg-[var(--surface-elevated)] p-1.5 text-[var(--text-primary)] shadow-[var(--shadow-popover)] backdrop-blur-xl outline-none',
            'origin-[var(--transform-origin)] transition-[opacity,transform] duration-140 ease-[var(--motion-ease)] data-[starting-style]:scale-95 data-[starting-style]:opacity-0 data-[ending-style]:scale-95 data-[ending-style]:opacity-0',
            className
          )}
        >
          {children}
        </BaseMenu.Popup>
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  )
}

export function DropdownMenuSubTrigger({
  children,
  className
}: {
  children: React.ReactNode
  className?: string
}): React.JSX.Element {
  return (
    <BaseMenu.SubmenuTrigger
      className={cn(
        'flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-[13px] font-normal text-[var(--text-primary)] outline-none select-none transition-[background-color,color] duration-120 data-[highlighted]:bg-[var(--surface-hover)] data-[popup-open]:bg-[var(--surface-hover)]',
        className
      )}
    >
      {children}
    </BaseMenu.SubmenuTrigger>
  )
}

export function DropdownMenuSubContent({
  children,
  className,
  sideOffset = 4,
  alignOffset = -4
}: {
  children: React.ReactNode
  className?: string
  sideOffset?: number
  alignOffset?: number
}): React.JSX.Element {
  return (
    <BaseMenu.Portal>
      <BaseMenu.Positioner
        sideOffset={sideOffset}
        alignOffset={alignOffset}
        collisionPadding={{ top: 48, right: 12, bottom: 12, left: 12 }}
        className="z-50"
      >
        <BaseMenu.Popup
          className={cn(
            'min-w-[176px] max-w-[240px] rounded-xl bg-[var(--surface-elevated)] p-1.5 text-[var(--text-primary)] shadow-[var(--shadow-popover)] backdrop-blur-xl outline-none',
            'origin-[var(--transform-origin)] transition-[opacity,transform] duration-140 ease-[var(--motion-ease)] data-[starting-style]:scale-95 data-[starting-style]:opacity-0 data-[ending-style]:scale-95 data-[ending-style]:opacity-0',
            className
          )}
        >
          {children}
        </BaseMenu.Popup>
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  )
}

export function DropdownMenuItem({
  children,
  className,
  destructive = false,
  onClick
}: {
  children: React.ReactNode
  className?: string
  destructive?: boolean
  onClick?: () => void
}): React.JSX.Element {
  return (
    <BaseMenu.Item
      onClick={onClick}
      className={cn(
        'flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13px] leading-[18px] font-normal outline-none select-none transition-[background-color,color] duration-120',
        destructive
          ? 'text-red-500 data-[highlighted]:bg-red-500/10 dark:text-red-400'
          : 'text-[var(--text-primary)] data-[highlighted]:bg-[var(--surface-hover)]',
        className
      )}
    >
      {children}
    </BaseMenu.Item>
  )
}

export function DropdownMenuLabel({
  children,
  className
}: {
  children: React.ReactNode
  className?: string
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'px-2.5 py-1 text-[11px] font-medium text-[var(--text-tertiary)] select-none',
        className
      )}
    >
      {children}
    </div>
  )
}

export function DropdownMenuSeparator(): React.JSX.Element {
  return <BaseMenu.Separator className="my-1 h-px bg-[var(--border-whisper)]" />
}
