import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, '..')

const rawTag = process.argv[2]?.trim() ?? ''
const targetVersion = rawTag.replace(/^v/i, '')

const changelog = readFileSync(resolve(repoRoot, 'CHANGELOG.md'), 'utf8')
const sections = changelog.split(/^##\s+/m).slice(1)

let matchedBody = ''
for (const section of sections) {
  const nl = section.indexOf('\n')
  const heading = (nl >= 0 ? section.slice(0, nl) : section).trim()
  const verMatch = /^\[?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\]?/.exec(heading)
  if (!verMatch) continue
  if (!targetVersion || verMatch[1] === targetVersion) {
    matchedBody = (nl >= 0 ? section.slice(nl + 1) : '').trim()
    break
  }
}

if (matchedBody) {
  process.stdout.write(`${matchedBody}\n`)
}
