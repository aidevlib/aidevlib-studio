import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

/**
 * Locates a built `@aidevlib/prototype-agent` extension package directory.
 *
 * Resolution priority:
 *   1. `AIDEVLIB_PROTOTYPE_AGENT_DIR` env var (used in CI / custom layouts)
 *   2. `studio/node_modules/@aidevlib/prototype-agent` (npm/pnpm installed package)
 *   3. `../../aidevlib-prototype-agent` (local sibling private repo checkout)
 *
 * Returns `null` when building pure OSS (`AIDEVLIB_EDITION=oss`) or when the
 * private extension package is not present on disk, allowing open-source
 * contributors to build `aidevlib-studio` cleanly without private access.
 */
export function resolvePrototypeAgentDir(studioRoot) {
  if (process.env.AIDEVLIB_EDITION === 'oss') {
    return null
  }

  const candidates = [
    process.env.AIDEVLIB_PROTOTYPE_AGENT_DIR
      ? resolve(process.env.AIDEVLIB_PROTOTYPE_AGENT_DIR)
      : null,
    resolve(studioRoot, 'node_modules/@aidevlib/prototype-agent'),
    resolve(studioRoot, '../../aidevlib-prototype-agent')
  ].filter(Boolean)

  for (const dir of candidates) {
    if (
      existsSync(join(dir, 'dist/renderer.js')) &&
      existsSync(join(dir, 'dist/main.js'))
    ) {
      return dir
    }
  }

  return null
}
