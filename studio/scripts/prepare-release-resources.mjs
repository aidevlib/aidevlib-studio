import { chmodSync, copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const workbenchRoot = resolve(__dirname, '..')
const binName =
  process.platform === 'win32' ? 'aidevlib-terminal-host.exe' : 'aidevlib-terminal-host'

const sourceCandidates = [
  process.env.AIDEVLIB_TERMINAL_HOST_BIN,
  resolve(workbenchRoot, '../agent-runtime/native/terminal-host/target/release', binName),
  resolve(workbenchRoot, 'resources/bin', binName)
].filter(Boolean)

const found = sourceCandidates.find((p) => existsSync(p))
const destDir = resolve(workbenchRoot, 'resources/bin')
const destPath = resolve(destDir, binName)

mkdirSync(destDir, { recursive: true })

if (found) {
  if (resolve(found) !== resolve(destPath)) {
    copyFileSync(found, destPath)
  }
  if (process.platform !== 'win32') {
    chmodSync(destPath, 0o755)
  }
  console.log(`✓ Staged native terminal host binary -> ${destPath}`)
} else {
  console.warn(
    `⚠ Native terminal host binary (${binName}) not found. Packaging will proceed without bundled PTY binary.`
  )
  console.warn(
    '  To include the integrated terminal, build Rust host first: pnpm --dir ../agent-runtime run build:rust'
  )
}

// Stage root CHANGELOG.md into resources/ so packaged apps can display bundled release notes offline
const rootChangelogPath = resolve(workbenchRoot, '../CHANGELOG.md')
const destChangelogPath = resolve(workbenchRoot, 'resources/CHANGELOG.md')
if (existsSync(rootChangelogPath)) {
  mkdirSync(dirname(destChangelogPath), { recursive: true })
  copyFileSync(rootChangelogPath, destChangelogPath)
  console.log(`✓ Staged bundled CHANGELOG.md -> ${destChangelogPath}`)
}
