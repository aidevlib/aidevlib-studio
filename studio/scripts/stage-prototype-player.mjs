import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolvePrototypeAgentDir } from './resolve-prototype-agent.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const studioRoot = resolve(__dirname, '..')
const destPath = resolve(studioRoot, 'out/main/prototype-player-template.html')

const agentDir = resolvePrototypeAgentDir(studioRoot)

if (!agentDir) {
  if (existsSync(destPath)) {
    rmSync(destPath, { force: true })
  }
  console.log('ℹ OSS edition (or @aidevlib/prototype-agent not found): skipped prototype player template.')
  process.exit(0)
}

const sourcePath = join(agentDir, 'dist/prototype-player-template.html')
if (!existsSync(sourcePath)) {
  console.error(`✖ Prototype player template missing at ${sourcePath}. Run \`pnpm run build\` in aidevlib-prototype-agent first.`)
  process.exit(1)
}

mkdirSync(dirname(destPath), { recursive: true })
copyFileSync(sourcePath, destPath)
console.log(`✓ Staged prototype player template from @aidevlib/prototype-agent -> ${destPath}`)
