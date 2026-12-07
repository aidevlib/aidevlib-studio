import { Lock, Sparkles } from 'lucide-react'
import { useAccountStore } from '@/store/account-store'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'

/**
 * Clean, anti-nesting entitlement gate dialog shown when a user attempts to open
 * a closed-source / Pro-only extension (e.g., Prototype Design Agent) without access.
 * During beta (`tier: 'beta'`, `betaFreeAccess: true`), this dialog never triggers.
 */
export function FeatureGateDialog(): React.JSX.Element {
  const gatedFeature = useAccountStore((s) => s.gatedFeature)
  const gatedDecision = useAccountStore((s) => s.gatedDecision)
  const closeFeatureGate = useAccountStore((s) => s.closeFeatureGate)

  const open = gatedFeature !== null && gatedDecision !== null
  const isUnavailable = gatedDecision?.reason === 'extension_unavailable'

  return (
    <Dialog open={open} onOpenChange={(next) => !next && closeFeatureGate()}>
      <DialogContent
        title={isUnavailable ? '扩展未安装' : '解锁产品原型设计 Agent'}
        className="w-[min(92vw,440px)]"
      >
        <div className="flex flex-col gap-4 px-6 py-5">
          <div className="flex items-start gap-3">
            <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl bg-violet-500/12 text-violet-600 dark:bg-violet-500/20 dark:text-violet-300">
              {isUnavailable ? <Lock className="size-4" /> : <Sparkles className="size-4" />}
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold text-[var(--text-primary)]">
                {isUnavailable ? '当前构建未包含原型设计扩展' : '需要登录并具备 Pro 会员权益'}
              </div>
              <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                {gatedDecision?.message ??
                  '产品原型设计 Agent 为官方发行版扩展能力，请使用官方安装包或登录后解锁。'}
              </p>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-[var(--border-whisper)] pt-3.5">
            <Button size="sm" variant="primary" onClick={closeFeatureGate}>
              知道了
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
