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

const INSTALL_TROUBLESHOOTING_MD = `### 安装说明（首次打开必读）

> 当前开源安装包尚未配置 Apple Developer 公证与 Windows EV 代码签名，系统安全机制可能会在首次打开时拦截，按以下方式放行即可：

#### macOS（Apple Silicon）提示「“AiDevLib”已损坏，无法打开」
1. 打开 \`.dmg\` 后，先将 **AiDevLib.app** 拖入 **应用程序（Applications）** 文件夹。
2. 打开「终端（Terminal）」，执行以下命令清除下载隔离属性：
   \`\`\`bash
   xattr -cr /Applications/AiDevLib.app
   \`\`\`
   > 若提示权限不足，改用：
   > \`\`\`bash
   > sudo xattr -rd com.apple.quarantine /Applications/AiDevLib.app
   > \`\`\`
3. 完成后直接双击 **AiDevLib** 即可正常打开。

#### Windows（x64）提示「Windows 已保护你的电脑」
点击 SmartScreen 蓝色提示框中的 **「更多信息」→「仍要运行」** 即可继续安装。`

const output = [matchedBody, INSTALL_TROUBLESHOOTING_MD].filter(Boolean).join('\n\n---\n\n')
process.stdout.write(`${output}\n`)
