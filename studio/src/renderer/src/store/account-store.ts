import { create } from 'zustand'
import type {
  FeatureAccessDecision,
  StudioEntitlementTier,
  StudioFeatureFlag,
  StudioUserProfile
} from '@shared/studio-extension-contract'
import { hasPrototypeExtension } from '@/extensions/studio-extension-registry'

export interface AccountStoreState {
  /** Signed-in user profile (null during anonymous beta or OSS usage). */
  user: StudioUserProfile | null
  /** Active subscription tier; defaults to `'beta'` during public/private beta. */
  tier: StudioEntitlementTier
  /** Global beta-free flag so Prototype Agent works free without login during beta. */
  betaFreeAccess: boolean
  /** Optional feature currently blocked by a gate modal (for future login/Pro flow). */
  gatedFeature: StudioFeatureFlag | null
  gatedDecision: FeatureAccessDecision | null

  checkFeatureAccess: (feature: StudioFeatureFlag) => FeatureAccessDecision
  ensureFeatureAccess: (feature: StudioFeatureFlag) => boolean
  closeFeatureGate: () => void
  setEntitlementPolicy: (patch: {
    user?: StudioUserProfile | null
    tier?: StudioEntitlementTier
    betaFreeAccess?: boolean
  }) => void
}

export function evaluateFeatureAccess(
  feature: StudioFeatureFlag,
  state: Pick<AccountStoreState, 'user' | 'tier' | 'betaFreeAccess'>,
  extensionInstalled: boolean
): FeatureAccessDecision {
  if (feature === 'prototype-agent') {
    if (!extensionInstalled) {
      return {
        allowed: false,
        reason: 'extension_unavailable',
        message: '当前为 AiDevLib 开源版，未内置闭源产品原型设计 Agent 扩展。'
      }
    }
    if (state.tier === 'pro') {
      return { allowed: true, reason: 'pro_active' }
    }
    if (state.betaFreeAccess || state.tier === 'beta') {
      return {
        allowed: true,
        reason: 'beta_free',
        message: '内测阶段免费开放使用'
      }
    }
    if (!state.user) {
      return {
        allowed: false,
        reason: 'login_required',
        message: '请登录 AiDevLib 账号并开通 Pro 会员后使用产品原型设计 Agent。'
      }
    }
    return {
      allowed: false,
      reason: 'pro_required',
      message: '产品原型设计 Agent 为 Pro 会员专属能力，升级后即可解锁。'
    }
  }

  return { allowed: true, reason: 'pro_active' }
}

export const useAccountStore = create<AccountStoreState>((set, get) => ({
  user: null,
  tier: 'beta',
  betaFreeAccess: true,
  gatedFeature: null,
  gatedDecision: null,

  checkFeatureAccess: (feature) => {
    const state = get()
    const installed = feature === 'prototype-agent' ? hasPrototypeExtension() : true
    return evaluateFeatureAccess(feature, state, installed)
  },

  ensureFeatureAccess: (feature) => {
    const decision = get().checkFeatureAccess(feature)
    if (decision.allowed) return true
    set({ gatedFeature: feature, gatedDecision: decision })
    return false
  },

  closeFeatureGate: () => set({ gatedFeature: null, gatedDecision: null }),

  setEntitlementPolicy: (patch) =>
    set((s) => ({
      user: patch.user !== undefined ? patch.user : s.user,
      tier: patch.tier ?? s.tier,
      betaFreeAccess: patch.betaFreeAccess ?? s.betaFreeAccess
    }))
}))
