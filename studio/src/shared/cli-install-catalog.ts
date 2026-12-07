import type { ProviderId } from '@aidevlib/agent-chat-engine'

export interface CliInstallGuide {
  providerId: ProviderId
  displayName: string
  binaryName: string
  tagline: string
  prerequisites: string
  /** Primary one-line shell install command for macOS / Linux (null if GUI / manual installer). */
  installCommandMacLinux: string | null
  /** Primary one-line install command for Windows PowerShell (null if GUI / manual installer). */
  installCommandWindows: string | null
  /** Optional alternative install command (e.g. Homebrew or npm). */
  altInstallCommand?: {
    label: string
    command: string
  } | null
  /** Login / first-run verification command after installation. */
  loginCommand: string | null
  /** Human-readable note for desktop-bundled CLIs or post-install PATH tips. */
  installNote: string
  /** Official installation documentation URL. */
  docsUrl: string
}

export const CLI_INSTALL_CATALOG: Readonly<Record<ProviderId, CliInstallGuide>> = {
  antigravity: {
    providerId: 'antigravity',
    displayName: 'Antigravity',
    binaryName: 'agy',
    tagline: 'Google Antigravity 本地 Agent CLI，支持桌面客户端账号态共享',
    prerequisites: '需先安装 Antigravity 桌面客户端或官方 CLI 包',
    installCommandMacLinux: null,
    installCommandWindows: null,
    altInstallCommand: null,
    loginCommand: 'agy auth login',
    installNote:
      '请先安装 Antigravity 桌面端并在客户端菜单中启用命令行工具（agy），或在终端执行 agy auth login 完成授权。',
    docsUrl: 'https://antigravity.google'
  },
  claude: {
    providerId: 'claude',
    displayName: 'Claude Code',
    binaryName: 'claude',
    tagline: 'Anthropic 官方编码 Agent CLI，适合架构规划、复杂推理与代码验收',
    prerequisites: '需要 Node.js 18+（建议 Node 20/24）及 Claude 订阅或 API Key',
    installCommandMacLinux: 'npm install -g @anthropic-ai/claude-code',
    installCommandWindows: 'npm install -g @anthropic-ai/claude-code',
    altInstallCommand: {
      label: '官方安装脚本',
      command: 'curl -fsSL https://claude.ai/install.sh | bash'
    },
    loginCommand: 'claude login',
    installNote: '安装后运行 claude login 完成浏览器授权，再点击下方「重新检测」即可启用。',
    docsUrl: 'https://docs.anthropic.com/en/docs/claude-code/overview'
  },
  codex: {
    providerId: 'codex',
    displayName: 'Codex',
    binaryName: 'codex',
    tagline: 'OpenAI 官方编码 Agent CLI，适合工程实现、单测补齐与批量重构',
    prerequisites: '需要 Node.js 18+ 及 ChatGPT / OpenAI 账号',
    installCommandMacLinux: 'npm install -g @openai/codex',
    installCommandWindows: 'npm install -g @openai/codex',
    altInstallCommand: {
      label: 'Homebrew (macOS)',
      command: 'brew install --cask codex'
    },
    loginCommand: 'codex login',
    installNote: '安装后运行 codex login 绑定本机登录态，工作台会自动复用凭证无需重复填 Key。',
    docsUrl: 'https://github.com/openai/codex'
  },
  cursor: {
    providerId: 'cursor',
    displayName: 'Cursor',
    binaryName: 'cursor-agent',
    tagline: 'Cursor 官方命令行 Agent，支持多模型切换与本机代码库编辑',
    prerequisites: 'macOS / Linux 需 curl；Windows 需 PowerShell',
    installCommandMacLinux: 'curl https://cursor.com/install -fsS | bash',
    installCommandWindows: "irm 'https://cursor.com/install?win32=true' | iex",
    altInstallCommand: null,
    loginCommand: 'agent login',
    installNote: '安装完成后请确认 ~/.local/bin 已加入 PATH，运行 agent login 登录后重新检测。',
    docsUrl: 'https://docs.cursor.com/cli/overview'
  },
  opencode: {
    providerId: 'opencode',
    displayName: 'OpenCode',
    binaryName: 'opencode',
    tagline: '开源多模型终端编码 Agent，支持接入自定义与本地模型',
    prerequisites: 'macOS / Linux 支持官方脚本、Homebrew 或 npm',
    installCommandMacLinux: 'curl -fsSL https://opencode.ai/install | bash',
    installCommandWindows: 'npm install -g opencode-ai',
    altInstallCommand: {
      label: 'Homebrew (macOS)',
      command: 'brew install anomalyco/tap/opencode'
    },
    loginCommand: 'opencode',
    installNote: '安装后首次运行 opencode 按提示配置模型供应商，再回到工作台点击「重新检测」。',
    docsUrl: 'https://opencode.ai/docs'
  },
  kimi: {
    providerId: 'kimi',
    displayName: 'Kimi',
    binaryName: 'kimi',
    tagline: 'Moonshot Kimi Code CLI，长上下文中文研发助手',
    prerequisites: '推荐使用官方脚本（免 Node.js），或 Node.js 22+ 通过 npm 安装',
    installCommandMacLinux: 'curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash',
    installCommandWindows: 'irm https://code.kimi.com/kimi-code/install.ps1 | iex',
    altInstallCommand: {
      label: 'npm 全局安装',
      command: 'npm install -g @moonshot-ai/kimi-code'
    },
    loginCommand: 'kimi',
    installNote: '安装后在终端运行 kimi 完成登录初始化，再点击「重新检测」即可接入。',
    docsUrl: 'https://code.kimi.com'
  }
}

export function getCliInstallGuide(providerId: ProviderId): CliInstallGuide {
  return CLI_INSTALL_CATALOG[providerId]
}

export function getPlatformInstallCommand(
  providerId: ProviderId,
  platform: string = typeof process !== 'undefined' ? process.platform : 'darwin'
): string | null {
  const guide = CLI_INSTALL_CATALOG[providerId]
  return platform === 'win32' ? guide.installCommandWindows : guide.installCommandMacLinux
}
