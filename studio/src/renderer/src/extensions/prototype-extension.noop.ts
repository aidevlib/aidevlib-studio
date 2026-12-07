import { registerPrototypeExtension } from './studio-extension-registry'

/**
 * Open-source edition stub (`AIDEVLIB_EDITION=oss`).
 * Leaves the closed-source Prototype Design Agent unregistered with zero bytes bundled.
 */
export function registerBuiltinStudioExtensions(): void {
  registerPrototypeExtension(null)
}
