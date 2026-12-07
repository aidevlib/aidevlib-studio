import type { PrototypeRecord } from '@aidevlib/agent-chat-engine'
import { createPrototypeShareExtension as createExternalPrototypeShareExtension } from '@aidevlib/prototype-agent/main'
import type { PrototypeSharePort } from '../../shared/studio-extension-contract'

/**
 * Main-process factory for the external closed-source `@aidevlib/prototype-agent` Share/Export service.
 * Aliased to `prototype-main-extension.noop.ts` when building OSS (`AIDEVLIB_EDITION=oss`)
 * or when `@aidevlib/prototype-agent` is not present on disk.
 */
export function createPrototypeShareExtension(repo: {
  getPrototype(prototypeId: string): PrototypeRecord | null
}): PrototypeSharePort | null {
  if (!__AIDEVLIB_ENABLE_PROTOTYPE_EXTENSION__) {
    return null
  }
  return createExternalPrototypeShareExtension(repo)
}
