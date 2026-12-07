import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, '..')

const rawArg = process.argv[2]?.trim() ?? ''
const nextVersion = rawArg.replace(/^v/i, '')

if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(nextVersion)) {
  console.error('用法: pnpm run bump -- <semver>  (例如: pnpm run bump -- 0.2.0)')
  process.exit(1)
}

const packageFiles = [
  resolve(repoRoot, 'package.json'),
  resolve(repoRoot, 'studio/package.json')
]

for (const filePath of packageFiles) {
  const pkg = JSON.parse(readFileSync(filePath, 'utf8'))
  const prev = pkg.version
  pkg.version = nextVersion
  writeFileSync(filePath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8')
  console.log(`✓ ${filePath.replace(`${repoRoot}/`, '')}: ${prev} -> ${nextVersion}`)
}

const changelogPath = resolve(repoRoot, 'CHANGELOG.md')
const changelog = readFileSync(changelogPath, 'utf8')
const headingPattern = new RegExp(`^##\\s+\\[?v?${nextVersion.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]?\\b`, 'm')
if (!headingPattern.test(changelog)) {
  const today = new Date().toISOString().slice(0, 10)
  const templateSection = [
    `## [${nextVersion}] - ${today}`,
    '',
    '### 新增',
    '- （请在此补充本版本新增功能）',
    '',
    '### 优化与修复',
    '- （请在此补充本版本优化与问题修复）',
    ''
  ].join('\n')

  const insertIndex = changelog.indexOf('\n## [')
  const updatedChangelog =
    insertIndex >= 0
      ? `${changelog.slice(0, insertIndex + 1)}${templateSection}\n${changelog.slice(insertIndex + 1)}`
      : `${changelog.trimEnd()}\n\n${templateSection}`

  writeFileSync(changelogPath, updatedChangelog, 'utf8')
  console.log(`✓ CHANGELOG.md: 已插入 ## [${nextVersion}] - ${today} 模板段落`)
} else {
  console.log(`ℹ CHANGELOG.md 已存在 ${nextVersion} 条目，保持原样`)
}

console.log(`\n下一步：完善 CHANGELOG.md 后提交并打标签发布：`)
console.log(`  git add package.json studio/package.json CHANGELOG.md`)
console.log(`  git commit -m "🔖 release: 发布 v${nextVersion}"`)
console.log(`  git tag v${nextVersion} && git push origin main --tags`)
