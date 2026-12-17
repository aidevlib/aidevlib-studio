import { createPortal } from 'react-dom'
import { create } from 'zustand'
import { CheckCircle2, AlertCircle, Info, X } from 'lucide-react'
import { cn } from '@/lib/cn'

export type ToastKind = 'success' | 'error' | 'info'

export interface ToastItem {
  id: string
  kind: ToastKind
  message: string
}

interface ToastStore {
  items: ToastItem[]
  push: (kind: ToastKind, message: string, durationMs?: number) => void
  dismiss: (id: string) => void
}

export const useToastStore = create<ToastStore>((set) => ({
  items: [],
  push: (kind, message, durationMs = 2400) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    set((s) => ({ items: [...s.items.slice(-2), { id, kind, message }] }))
    setTimeout(() => {
      set((s) => ({ items: s.items.filter((item) => item.id !== id) }))
    }, durationMs)
  },
  dismiss: (id) => set((s) => ({ items: s.items.filter((item) => item.id !== id) }))
}))

export function showToast(message: string, kind: ToastKind = 'info'): void {
  useToastStore.getState().push(kind, message)
}

export function ToastViewport(): React.JSX.Element | null {
  const items = useToastStore((s) => s.items)
  const dismiss = useToastStore((s) => s.dismiss)

  if (items.length === 0 || typeof document === 'undefined') return null

  return createPortal(
    <div className="app-no-drag pointer-events-none fixed top-[52px] left-1/2 z-[100] flex -translate-x-1/2 flex-col items-center gap-2">
      {items.map((item) => (
        <div
          key={item.id}
          role="status"
          className={cn(
            'pointer-events-auto flex items-center gap-2 rounded-full bg-[var(--surface-elevated)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] shadow-[var(--shadow-popover)] backdrop-blur-xl'
          )}
        >
          {item.kind === 'success' && <CheckCircle2 className="size-3.5 text-emerald-500" />}
          {item.kind === 'error' && <AlertCircle className="size-3.5 text-red-500" />}
          {item.kind === 'info' && <Info className="size-3.5 text-[var(--text-secondary)]" />}
          <span>{item.message}</span>
          <button
            type="button"
            aria-label="关闭通知"
            onClick={() => dismiss(item.id)}
            className="ml-1 rounded-full p-0.5 text-[var(--text-tertiary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="size-3" />
          </button>
        </div>
      ))}
    </div>,
    document.body
  )
}
