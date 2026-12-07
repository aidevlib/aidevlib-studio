import type { PrototypeRecord } from '@aidevlib/agent-chat-engine'
import type { PrototypeSharePort } from '../../shared/studio-extension-contract'

/**
 * Open-source edition stub (`AIDEVLIB_EDITION=oss`).
 * Returns `null` so no closed-source Prototype Share / Export code is bundled.
 */
export function createPrototypeShareExtension(_repo: {
  getPrototype(prototypeId: string): PrototypeRecord | null
}): PrototypeSharePort | null {
  return null
}
