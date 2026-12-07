# 更新日志（Changelog）

本文档记录 **AiDevLib Studio** 每个正式版本的变更内容，并同步展示于应用内「关于与更新 → 更新日志」以及 GitHub Releases。

---

## [0.1.0] - 2026-12-07

### 新增
- **多 Agent CLI 统一桌面工作台**：本地集成 Antigravity、Claude Code、Codex、Cursor、OpenCode、Kimi，零强制云端账号、零遥测上报，所有会话与工程数据持久化于本机 SQLite（WAL）。
- **`/team` 多角色强脑协同引擎与看板实时联动**：支持多角色分工、增量上下文省 Token 门禁与本地研发看板双向同步。
- **项目管理指挥台与 BOT 巡检中心**：内置里程碑、规格包、角色配置、任务执行回路及多渠道 BOT 告警升级管理。
- **内置原生 PTY 终端**：基于 Rust `aidevlib-terminal-host` 的低延迟跨平台集成终端。
- **首次启动 3 步引导与本机 CLI 一键安装**：自动探测本机 CLI 就绪状态，未安装时可在设置或引导中一键唤起终端安装。
- **应用内版本管理与自动更新**：支持基于 GitHub Releases 的版本检查、下载进度展示、一键重启安装及版本更新日志浏览。

### 架构
- **Open-Core 扩展插槽与 Apache-2.0 开源协议**：开源宿主与闭源商业扩展（如 `@aidevlib/prototype-agent`）完全解耦，社区可直接无依赖构建并运行完整开源版。
- **跨平台自动发布流水线**：内置 Windows NSIS（`.exe`）与 macOS Apple Silicon（`.dmg` / `.zip`）GitHub Actions 打包与自动更新元数据生成。
