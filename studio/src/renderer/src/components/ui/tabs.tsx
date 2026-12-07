import * as React from 'react'
import { Tabs as BaseTabs } from '@base-ui/react/tabs'
import { cn } from '@/lib/cn'

export type TabsSize = 'sm' | 'md'
export type TabsVariant = 'pill' | 'soft'

interface TabsStyleContextValue {
  size: TabsSize
  variant: TabsVariant
}

const TabsStyleContext = React.createContext<TabsStyleContextValue>({
  size: 'md',
  variant: 'pill'
})

function mergeBaseClassName<State>(
  base: string,
  className?: string | ((state: State) => string | undefined)
): string | ((state: State) => string | undefined) {
  if (typeof className === 'function') {
    return (state: State) => cn(base, className(state))
  }
  return cn(base, className)
}

export type TabsProps = BaseTabs.Root.Props

export function Tabs({ className, ...props }: TabsProps): React.JSX.Element {
  return (
    <BaseTabs.Root
      className={mergeBaseClassName(
        'flex data-[orientation=horizontal]:flex-col data-[orientation=vertical]:flex-row',
        className
      )}
      {...props}
    />
  )
}

export interface TabsListProps extends BaseTabs.List.Props {
  /** Compact toolbar size (`sm`: 32px) or standard form/section size (`md`: 36px). */
  size?: TabsSize
  /** `pill` renders a borderless soft segmented track; `soft` renders standalone borderless soft-fill tabs. */
  variant?: TabsVariant
}

export function TabsList({
  size = 'md',
  variant = 'pill',
  className,
  children,
  ...props
}: TabsListProps): React.JSX.Element {
  const ctxValue = React.useMemo<TabsStyleContextValue>(() => ({ size, variant }), [size, variant])

  const baseClass =
    variant === 'pill'
      ? cn(
          'app-no-drag inline-flex w-fit shrink-0 items-center gap-0.5 rounded-lg bg-[var(--surface-pill)] p-0.5 select-none',
          size === 'sm' ? 'h-8' : 'h-9'
        )
      : cn(
          'app-no-drag inline-flex w-fit shrink-0 items-center gap-1 select-none',
          size === 'sm' ? 'h-8' : 'h-9'
        )

  return (
    <TabsStyleContext.Provider value={ctxValue}>
      <BaseTabs.List className={mergeBaseClassName(baseClass, className)} {...props}>
        {children}
      </BaseTabs.List>
    </TabsStyleContext.Provider>
  )
}

export interface TabsTabProps extends BaseTabs.Tab.Props {
  size?: TabsSize
  variant?: TabsVariant
}

export function TabsTab({
  size,
  variant,
  className,
  ...props
}: TabsTabProps): React.JSX.Element {
  const ctx = React.useContext(TabsStyleContext)
  const resolvedSize = size ?? ctx.size
  const resolvedVariant = variant ?? ctx.variant

  // Strictly borderless rounded soft-fill active state — zero underline or side indicator bars.
  // Keep font-medium constant across active/inactive states so switching tabs causes 0px width jitter.
  const baseClass =
    resolvedVariant === 'pill'
      ? cn(
          'inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md font-medium whitespace-nowrap select-none',
          'text-[var(--text-secondary)] transition-[background-color,color,opacity] duration-140',
          'hover:text-[var(--text-primary)]',
          'data-[active]:bg-[var(--surface-elevated)] data-[active]:text-[var(--text-primary)] data-[active]:shadow-xs',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
          'disabled:pointer-events-none disabled:opacity-40 data-[disabled]:pointer-events-none data-[disabled]:opacity-40',
          '[&_svg]:pointer-events-none [&_svg]:shrink-0',
          resolvedSize === 'sm' ? 'h-7 px-2.5 text-xs' : 'h-8 px-3 text-sm'
        )
      : cn(
          'inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg font-medium whitespace-nowrap select-none',
          'text-[var(--text-secondary)] transition-[background-color,color,opacity] duration-140',
          'hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]',
          'data-[active]:bg-[var(--surface-active)] data-[active]:text-[var(--text-primary)]',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
          'disabled:pointer-events-none disabled:opacity-40 data-[disabled]:pointer-events-none data-[disabled]:opacity-40',
          '[&_svg]:pointer-events-none [&_svg]:shrink-0',
          resolvedSize === 'sm' ? 'h-8 px-2.5 text-xs' : 'h-9 px-3 text-sm'
        )

  return <BaseTabs.Tab className={mergeBaseClassName(baseClass, className)} {...props} />
}

export type TabsPanelProps = BaseTabs.Panel.Props

export function TabsPanel({ className, ...props }: TabsPanelProps): React.JSX.Element {
  return (
    <BaseTabs.Panel
      className={mergeBaseClassName(
        'outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
        className
      )}
      {...props}
    />
  )
}
