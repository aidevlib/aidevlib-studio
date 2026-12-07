import { afterEach, describe, expect, it } from 'vitest'
import {
  getPrototypeExtension,
  hasPrototypeExtension,
  registerPrototypeExtension
} from '../studio-extension-registry'
import { evaluateFeatureAccess, useAccountStore } from '@/store/account-store'

describe('Open-Core extension registry & beta -> Pro entitlement gating', () => {
  afterEach(() => {
    registerPrototypeExtension(null)
    useAccountStore.setState({
      user: null,
      tier: 'beta',
      betaFreeAccess: true,
      gatedFeature: null,
      gatedDecision: null
    })
  })

  it('reports unavailable in OSS builds when prototype extension is not registered', () => {
    registerPrototypeExtension(null)
    expect(hasPrototypeExtension()).toBe(false)
    expect(getPrototypeExtension()).toBeNull()

    const decision = useAccountStore.getState().checkFeatureAccess('prototype-agent')
    expect(decision.allowed).toBe(false)
    expect(decision.reason).toBe('extension_unavailable')
  })

  it('allows free access during beta and transitions cleanly to login / Pro membership gating', () => {
    // Beta free access (default)
    expect(
      evaluateFeatureAccess(
        'prototype-agent',
        { user: null, tier: 'beta', betaFreeAccess: true },
        true
      )
    ).toMatchObject({ allowed: true, reason: 'beta_free' })

    // Post-beta anonymous user -> login_required
    expect(
      evaluateFeatureAccess(
        'prototype-agent',
        { user: null, tier: 'free', betaFreeAccess: false },
        true
      )
    ).toMatchObject({ allowed: false, reason: 'login_required' })

    // Post-beta signed-in free user -> pro_required
    expect(
      evaluateFeatureAccess(
        'prototype-agent',
        {
          user: { id: 'u1', name: 'Test', email: 'test@aidevlib.dev' },
          tier: 'free',
          betaFreeAccess: false
        },
        true
      )
    ).toMatchObject({ allowed: false, reason: 'pro_required' })

    // Post-beta Pro member -> pro_active
    expect(
      evaluateFeatureAccess(
        'prototype-agent',
        {
          user: { id: 'u1', name: 'Test', email: 'test@aidevlib.dev' },
          tier: 'pro',
          betaFreeAccess: false
        },
        true
      )
    ).toMatchObject({ allowed: true, reason: 'pro_active' })
  })
})
