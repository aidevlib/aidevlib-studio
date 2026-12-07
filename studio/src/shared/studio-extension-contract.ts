import type {
  ExportPrototypeHtmlInput,
  ExportPrototypeHtmlResult,
  PrototypeShareState,
  UpdatePrototypeShareInput
} from './ipc-contract'

/**
 * Open-Core commercial extension & entitlement contract.
 *
 * Keeps the open-source host (`aidevlib-studio`) strictly decoupled from any
 * closed-source commercial extension (such as `@aidevlib/prototype-studio`) and
 * prepares a seamless transition from "beta free" -> "login + Pro membership".
 */
export type StudioEdition = 'oss' | 'studio'

export type StudioEntitlementTier = 'beta' | 'free' | 'pro'

export type StudioFeatureFlag = 'prototype-agent'

export type FeatureAccessReason =
  | 'extension_unavailable'
  | 'beta_free'
  | 'pro_active'
  | 'login_required'
  | 'pro_required'

export interface FeatureAccessDecision {
  allowed: boolean
  reason: FeatureAccessReason
  message?: string
}

export interface StudioUserProfile {
  id: string
  name: string
  email: string | null
  avatarUrl?: string | null
}

/**
 * Main-process port for optional closed-source Prototype Share / Export service.
 * When building the open-source edition (`AIDEVLIB_EDITION=oss`), this port is `null`.
 */
export interface PrototypeSharePort {
  notifyPrototypeUpdated(prototypeId: string): void
  notifyPrototypeDeleted(prototypeId: string): void
  exportHtmlToPath(
    input: ExportPrototypeHtmlInput,
    filePath: string
  ): Promise<ExportPrototypeHtmlResult>
  getShareState(prototypeId: string): Promise<PrototypeShareState>
  updateShareSettings(
    prototypeId: string,
    input: UpdatePrototypeShareInput
  ): Promise<PrototypeShareState>
  stopShare(prototypeId: string): Promise<PrototypeShareState>
  dispose(): Promise<void>
}
