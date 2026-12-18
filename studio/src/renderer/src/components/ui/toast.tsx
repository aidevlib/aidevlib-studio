import { createPortal } from 'react-dom'
import { create } from 'zustand'
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react'
import { cn } from '@/lib/cn'

export type ToastKind = 'success' | 'error' | 'info' | 'warning'

export interface ToastAction {
  label: string
  onClick: () => void
}

export interface ShowToastOptions {
  durationMs?: number
  action?: ToastAction
}

export interface ToastItem {
  id: string
  kind: ToastKind
  message: string
  action?: ToastAction
}

interface ToastStore {
  items: ToastItem[]
  push: (kind: ToastKind, message: string, options?: ShowToastOptions) => void
  dismiss: (id: string) => void
}

const toastTimers = new Map<string, ReturnType<typeof setTimeout>>()

function clearToastTimer(id: string): void {
  const timer = toastTimers.get(id)
  if (timer !== undefined) {
    clearTimeout(timer)
    toastTimers.delete(id)
  }
}

export const useToastStore = create<ToastStore>((set) => ({
  items: [],
  push: (kind, message, options) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    const durationMs = options?.durationMs ?? 2400
    set((s) => {
      const next = [...s.items, { id, kind, message, action: options?.action }]
      if (next.length > 3) {
        const dropped = next.slice(0, next.length - 3)
        for (const item of dropped) clearToastTimer(item.id)
      }
      return { items: next.slice(-3) }
    })
    const timer = setTimeout(() => {
      toastTimers.delete(id)
      set((s) => ({ items: s.items.filter((item) => item.id !== id) }))
    }, durationMs)
    toastTimers.set(id, timer)
  },
  dismiss: (id) => {
    clearToastTimer(id)
    set((s) => ({ items: s.items.filter((item) => item.id !== id) }))
  }
}))

export function showToast(
  message: string,
  kind: ToastKind = 'info',
  options?: ShowToastOptions
): void {
  useToastStore.getState().push(kind, message, options)
}

export function ToastViewport(): React.JSX.Element | null {
  const items = useToastStore((s) => s.items)
  const dismiss = useToastStore((s) => s.dismiss)

  if (items.length === 0 || typeof document === 'undefined') return null

  return createPortal(
    <div className="app-no-drag pointer-events-none fixed top-[52px] left-1/2 z-[100] flex -translate-x-1/2 flex-col items-center gap-2">
      {items.map((item) => {
        const handleAction = item.action
          ? () => {
              const fn = item.action?.onClick
              dismiss(item.id)
              fn?.()
            }
          : undefined

        return (
          <div
            key={item.id}
            role="status"
            className={cn(
              'pointer-events-auto flex max-w-[460px] items-center gap-2 rounded-full border border-[var(--border-whisper)] bg-[var(--surface-elevated)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] shadow-[var(--shadow-popover)] backdrop-blur-xl'
            )}
          >
            {item.kind === 'success' && <CheckCircle2 className="size-3.5 shrink-0 text-emerald-500" />}
            {item.kind === 'warning' && <AlertTriangle className="size-3.5 shrink-0 text-amber-500" />}
            {item.kind === 'error' && <AlertCircle className="size-3.5 shrink-0 text-red-500" />}
            {item.kind === 'info' && <Info className="size-3.5 shrink-0 text-[var(--text-secondary)]" />}

            {handleAction ? (
              <button
                type="button"
                onClick={handleAction}
                className="flex min-w-0 cursor-pointer items-center gap-2 text-left focus-visible:outline-none"
              >
                <span className="truncate">{item.message}</span>
                <span className="shrink-0 rounded-full bg-[var(--surface-hover)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-active)]">
                  {item.action!.label}
                </span>
              </button>
            ) : (
              <span className="truncate">{item.message}</span>
            )}

            <button
              type="button"
              aria-label="关闭通知"
              onClick={() => dismiss(item.id)}
              className="ml-0.5 shrink-0 cursor-pointer rounded-full p-0.5 text-[var(--text-tertiary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="size-3" />
            </button>
          </div>
        )
      })}
    </div>,
    document.body
  )
}
