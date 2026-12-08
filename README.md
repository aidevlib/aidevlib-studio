# AiDevLib Studio

跨平台（Windows / macOS）多 Agent CLI 本地协作桌面工作台：集成多供应商对话、`/team` 多角色强脑协同与本地门禁、研发看板双向同步、项目管理指挥台、BOT 巡检中心与内置原生终端。

- **本地优先**：零强制云端账号、零遥测上报，所有工程与对话保存在本机 SQLite（WAL）。
- **多 CLI 复用**：直接复用本机已登录的 Agent CLI（Antigravity / Claude Code / Codex / Cursor / OpenCode / Kimi）。
- **Open-Core 扩展架构**：本仓库为完整开源宿主框架，预留独立商业扩展插槽（如闭源 `@aidevlib/prototype-agent` 产品原型设计 Agent）；未安装私有扩展包时自动以降级模式无缝构建与运行纯开源版本。

---

## 一、获取安装包（推荐 · 免配开发环境）

本项目已内置 GitHub Actions 跨平台自动打包流水线（`.github/workflows/build-release.yml`），会自动编译 Rust 内置终端并打包 Windows 安装程序（`.exe`）和 macOS 安装镜像（`.dmg`）：

1. **直接下载 Release**：前往本仓库 **Releases** 页面下载对应平台的最新安装包。
2. **手动触发构建**：在 **Actions → Build & Release AiDevLib → Run workflow** 触发构建并下载产物。
3. **打 Tag 自动发版**：
   ```bash
   git tag v0.1.0
   git push origin v0.1.0
   ```

### 首次安装说明（macOS / Windows 安全提示处理）
当前开源安装包尚未进行 Apple Developer 公证与 Windows EV 代码签名，首次打开若触发系统拦截，按以下方式放行即可：

- **macOS 提示「“AiDevLib”已损坏，无法打开」**：
  先将 `AiDevLib.app` 拖入「应用程序（Applications）」文件夹，再打开终端执行：
  ```bash
  xattr -cr /Applications/AiDevLib.app
  ```
  （若提示权限不足，改用 `sudo xattr -rd com.apple.quarantine /Applications/AiDevLib.app`），完成后即可双击打开。
- **Windows 提示「Windows 已保护你的电脑」**：点击 SmartScreen 弹窗中的 **「更多信息」→「仍要运行」** 即可继续安装。

### 首次安装后
- 双击安装并打开软件后，会自动初始化本地数据库并弹出 3 步首次使用引导。
- 若本机尚未安装任何 Agent CLI，可在引导页或 **设置 → Agent CLI** 中点击 **「安装本机 CLI」** 一键在终端安装并登录，完成后点击 **「重新检测」** 即可开始使用。

---

## 二、从源码运行（Windows / macOS）

### 环境要求
- **Node.js >= 24**（内置 `node:sqlite`）
- **pnpm 12+**（`corepack enable` 或 `npm i -g pnpm`）
- **Git**
- **Rust / Cargo**（可选：仅内置「终端」标签需要编译 `aidevlib-terminal-host`，不装也不影响聊天、`/team` 与看板功能）

### 一键初始化与启动
```bash
# 1. 初始化依赖并编译 agent-runtime（不含 Rust 终端）
pnpm run setup

# 如需同时编译内置 Rust 终端，改用：
# pnpm run setup:full

# 2. 构建并启动桌面应用
pnpm run build
pnpm run start
```

### 强制纯开源构建（禁用本地可能存在的扩展包）
```bash
pnpm --dir studio run build:oss
```

### 本地直接打包安装包
```bash
# Windows 上执行（输出 studio/release/AiDevLib-Setup-*-x64.exe）
pnpm run pack:win

# macOS 上执行（输出 studio/release/AiDevLib-*-arm64.dmg）
pnpm run pack:mac
```

---

## 三、版本管理与自动更新

- **升级版本号并生成日志模板**：
  ```bash
  pnpm run bump -- 0.2.0
  ```
  会自动同步更新根 `package.json`、`studio/package.json` 并在 `CHANGELOG.md` 顶部插入新版本段落。
- **自动更新与更新日志**：打 `v*` 标签发版后，GitHub Actions 会自动生成 `latest.yml` / `latest-mac.yml` 并提取对应版本的 `CHANGELOG.md` 作为 Release Notes，应用内「设置 → 关于与更新」可自动检测新版本、查看完整更新日志并一键更新。

---

## 四、开源协议（License）

本仓库开源核心代码采用 **[Apache License 2.0](./LICENSE)** 协议发布。

> 说明：可选商业扩展包（例如私有仓库中的 `@aidevlib/prototype-agent` 产品原型设计 Agent）采用独立商业许可，不在本仓库 Apache-2.0 授权范围内。

