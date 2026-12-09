# 更新日志（Changelog）

本文档记录 **AiDevLib Studio** 每个正式版本的变更内容，并同步展示于应用内「关于与更新 → 更新日志」以及 GitHub Releases。

---

## [0.2.4] - 2026-12-09

### 优化与修复
- **修复 macOS 未公证安装包下载完成后无法提示并重启更新**：绕过会拒绝未公证签名的原生 `Squirrel.Mac`，改由主进程直连 GitHub Releases 流式下载对应架构 `.zip`、校对 `latest-mac.yml` SHA-512 摘要并经 `ditto` 解压清理隔离属性；下载完成后稳定进入就绪态并弹出「立即重启并更新」Toast 提示，点击后退出并原子替换 `.app`（支持失败自动回滚）后自动重启。
- **macOS 只读运行环境兜底**：当应用从 DMG 磁盘映像或系统隔离路径（`AppTranslocation`）运行时，自动在访达中定位已解压的新版应用并引导手动拖入「应用程序」目录。
- **聊天栏权限选择器视觉与布局优化**：去除权限选择器常态背景色（仅在悬停与展开时呈现轻底色），移至输入栏右侧上下文占用指示器旁，并统一字号与高度比例。

## [0.2.3] - 2026-12-09

### 新增
- **聊天栏与随行 AI 助手三档执行权限控制**：新增 `PermissionModePicker`（**只读** / **自动** / **全部权限**），直接显示当前所选 CLI 对应的底层策略映射，并在「设置 → 本机 CLI 与模型」补充全局默认执行权限配置。
- **多 CLI 适配层原生权限透传与持久化**：打通 Codex（`read-only` / `workspace-write` / `danger-full-access` + `approvalPolicy`）、Claude Code（`plan` / `acceptEdits` / `bypassPermissions`）以及 ACP 系 CLI（Antigravity / Cursor / OpenCode / Kimi）动态权限生效，SQLite 升级至 Schema v5 持久化会话与工程权限偏好。

### 优化与修复
- **执行权限安全边界保护**：聊天栏切换为「全部权限」仅作用于当前对话，不污染工程或全局默认设置；「自动」模式下高危 Shell 命令与安全警告仍弹审批确认；交互提问卡片不被自动权限误拦截；`--plan` 与 `/team` 只读阶段优先级高于会话权限；无工程通用对话展示 `~` 目录风险提示。

## [0.2.2] - 2026-12-09

### 新增
- **官方安装包内置原型设计 Agent 扩展**：发布流水线自动拉取并集成 `@aidevlib/prototype-agent` SDK，Windows 与 macOS 安装包开箱即可使用新建原型设计（PC / iOS）工作台。

### 优化与修复
- **Claude API 模式 1M 上下文自动识别**：自动解析 `~/.claude/settings.json` 与环境变量中的 `[1M]` / `[1m]` / `[500k]` 模型配置及 `context-1m` 标记，修复多模型 `modelUsage` 被辅助 Haiku 抢占以及代理剥离后缀后误显示为 `200K` 的问题，并自动升级已有历史会话的窗口展示。
- **设置「关于与更新」排版与滚动条规范化**：新增 HTML 更新日志自动转 Markdown，修复新版本横幅出现原始 `<h3>`/`<ul>`/`<li>`/`<code>` 标签的问题；重构横幅与「最近更新日志」布局并去重；统一 Windows/macOS 无原生箭头细滚动条与紧凑 Markdown 排版（`.wb-prose-compact`）。
- **新建原型设计连续体验**：工作台尚未添加本地工程时点击「原型设计」，选定工程目录后自动衔接打开「新建交互原型」弹窗。

## [0.2.1] - 2026-12-09

### 新增
- **三档研发斜杠命令（`/do`、`/fix`、`/team`、`/spec`、`/log`）**：按任务规模分级接入单 Agent 轻量直做/快修、跨 CLI 多角色协同、三件套结构化交付与兜底交付补录，并在 `/do`、`/fix` 与 `/log` 后统一沉淀至看板与项目交付日志。
- **输入框命令参数 Chip 解析与交互**：在 `FloatingPillComposer` 与 TipTap Token 节点中新增 `CommandFlagChip`，支持 `/do`、`/fix`、`/team`、`/spec` 参数（如 `--plan`、`--auto`、`--gate`、`--roles`、`run` 等）可视化标签渲染、补全提示、回车直发及与纯文本双向序列化。

### 优化与修复
- **文档更新**：重写 `README.md`，系统补充三档研发工作流、执行模式、三档策略、多 CLI 配置与集成看板使用说明。

## [0.2.0] - 2026-12-09

### 新增
- **交互式 Agent 提问与表单征询**：在 `agent-chat-engine`（ACP / Claude Code / Codex）与聊天区新增 `QuestionInlineCard`，支持多步单选、多选与自定义回答并实时回传结果。
- **上下文窗口占用监控与快捷清理**：输入区新增 `ContextUsageBadge`，实时展示上下文 Token 占用比例，支持一键触发上下文压缩与清空上下文，并在设置中可切换显示。
- **Triad 结构化计划同步与自动驾驶**：增强 Markdown 计划双向同步与研发看板依赖/验收视图（`TriadBundleViews`），支持启动 Triad 自动驾驶与 Tier C 阻断拍板闭环。

### 优化与修复
- **Windows 顶部栏与窗口控制区适配**：基于 `windowControlsOverlay` 动态计算安全边距，全面修复主顶栏、右侧工作区抽屉、项目管理指挥台、原型设计工作台与右侧滑出抽屉（Sheet）在 Windows 下被 `- □ ×` 控制按钮遮挡的问题。
- **Windows 主题同步与视觉细节**：主进程在应用切换主题或系统主题变更时实时同步 `titleBarOverlay` 配色与 `43px` 高度（保留顶栏 `1px` 底边线）；非 macOS 侧栏顶栏新增轻量品牌标识，并将“访达”文案按平台适配为“资源管理器”。
- **Markdown 与聊天输入体验**：新增 `remark-safe-br` 安全换行解析避免 `<br>` 原始标签外露，优化输入区 Token 节点与侧栏对话交互。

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
