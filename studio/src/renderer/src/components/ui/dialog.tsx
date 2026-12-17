import type * as React from 'react'
import { Dialog as BaseDialog } from '@base-ui/react/dialog'
import { X } from 'lucide-react'
import { cn } from '@/lib/cn'

export const Dialog = BaseDialog.Root
export const DialogTrigger = BaseDialog.Trigger

interface DialogContentProps {
  title: string
  children: React.ReactNode
  className?: string
  hideHeader?: boolean
}

export function DialogContent({
  title,
  children,
  className,
  hideHeader = false
}: DialogContentProps): React.JSX.Element {
  return (
    <BaseDialog.Portal>
      <BaseDialog.Backdrop className="fixed inset-0 z-50 bg-black/25 backdrop-blur-[2px] transition-opacity duration-180 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0 dark:bg-black/55" />
      <BaseDialog.Popup
        className={cn(
          'wb-dialog-surface fixed top-1/2 left-1/2 z-50 flex -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[24px] bg-[var(--surface-elevated)] text-[var(--text-primary)] shadow-[var(--shadow-dialog)] outline-none',
          'transition-[opacity,transform] duration-180 ease-[var(--motion-ease)] data-[starting-style]:scale-[0.97] data-[starting-style]:opacity-0 data-[ending-style]:scale-[0.97] data-[ending-style]:opacity-0',
          className
        )}
      >
        {hideHeader ? (
          <BaseDialog.Title className="sr-only">{title}</BaseDialog.Title>
        ) : (
          <div className="flex h-[52px] shrink-0 items-center justify-between border-b border-[var(--border-whisper)] px-5">
            <BaseDialog.Title className="text-sm font-semibold text-[var(--text-primary)]">
              {title}
            </BaseDialog.Title>
            <BaseDialog.Close
              aria-label="关闭"
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition-[background-color,color] duration-150 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="size-4" />
            </BaseDialog.Close>
          </div>
        )}
        {children}
      </BaseDialog.Popup>
    </BaseDialog.Portal>
  )
}
