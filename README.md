# AiDevLib Studio

**AiDevLib Studio** 是一款跨平台（Windows / macOS）多 Agent CLI 本地协作桌面工作台，将本机已登录的多种编码 Agent CLI 统一接入同一套桌面界面，提供**对话直做、`/team` 多角色协同、结构化三件套交付、双向同步研发看板、项目管理指挥台、BOT 巡检中心与内置原生终端**。

- **本地优先**：无需强制云端账号、零遥测上报，所有工程、对话、计划与看板数据均持久化于本机 SQLite（WAL）。
- **多 CLI 无缝复用**：直接探测并复用本机已登录的 Agent CLI（Antigravity / Claude Code / Codex / Cursor / OpenCode / Kimi），支持按工种混搭不同供应商与模型。
- **开箱即用**：内置首次引导、终端一键安装与检测、版本检查与自动更新。

---

## 一、核心研发工作流：三档流程 × 三个模式 × 三档策略

针对不同规模与复杂度的研发任务，工作台在输入框斜杠命令（`/`）与项目管理面板中提供清晰的分级协同能力：

### 1. 三档研发工作流

| 档位 | 命令 / 入口 | 适用场景 | 核心流转 |
| --- | --- | --- | --- |
| **1 档 · 轻量直做 / 快修** | `/do <任务描述>`<br>`/fix <Bug 现象>` | 单点功能开发、日常改动、Bug 定位修复 | 自动创建看板任务卡 / Bug 卡 → 单 Agent 实施或修复 → 验收后自动记录改动至看板与时间线 |
| **2 档 · 跨 CLI 多角色协同** | `/dev [参数] [补充说明]`<br>`/team <任务或 Bug 描述>` | 主对话定稿后一键多角色交付（`/dev`），或直接由总控拆解并行协同（`/team`） | `/dev` 自动识别走**流程 A**（已有定稿计划 → 实施端清空上下文冷读 → 主控优化冻结 → 实施 → 测试角色验收）或**流程 B**（仅有需求 → 主控整理 `{slug}.md` → 实施端原生 Plan → 主控冻结 → 实施 → 测试验收）；小改动仅冒烟交看板验收 |
| **3 档 · 三件套结构化交付** | `/spec <大型需求描述>`<br>`/spec run [<计划代号>]` | 大型需求从规范立项到多角色自动交付 | 在 `.coding/plans/` 生成标准 `plan_format: 3` 三件套文档（`{slug}.md` 需求契约、`{slug}-impl.md` 实施计划、`{slug}-accept.md` 验收清单）→ 经 `run` 编译为三角色闭环并驱动自动驾驶与验收回写 |

> **兜底补录**：在普通对话完成开发后，可随时输入 `/log [改动摘要]` 将当前对话结论与工作区改动直接登记进看板与项目交付时间线。

#### `/dev` 对话定稿一键交接闭环

```text
/dev [--from-plan | --from-req] [--by=lead|--by=impl] [--auto|--confirm] [--test|--no-test] [补充说明]
```

- **自动判定流程**：主对话存在定稿计划（原生 Plan 条目、`/plan` 回复或结构化计划回复且后续无新需求改动）时自动走 **流程 A**（存档 `{slug}-native.md` → 实施端干净上下文只读冷读一次 → 主控 fork 主对话优化并冻结）；否则走 **流程 B**（主控整理 `{slug}.md` 需求文件 → 实施端原生 Plan → 主控冻结，冻结后直接复用同一实施线程开工）。计划类回复下方也会直接提供 **「直接实施」** 与 **「多角色交付」** 两个快捷入口。
- **职责分工与小改动策略**：实施端只写代码并在末尾编译与冒烟一次，测试用例编写与独立验收统一由测试角色负责；符合硬性门槛的小改动自动标记为「小改动 · 仅冒烟」（也可用 `--test` / `--no-test` 覆盖），冒烟通过后进入看板待验收。
- **项目管理与看板自动同步**：`/dev` 启动后立即在项目管理中创建需求卡与规范包；主控冻结后以与 `/spec` 三件套相同的标准格式将 `{slug}-impl.md` 导入看板（一任务一卡、带「所属需求」标签跳转），实施期间 CLI 原生进度与文件勾选实时双向回流，`{slug}-accept.md` 自动同步至规范包测试页签。

### 2. 三个执行模式

在斜杠命令参数与任务执行中，支持以下三种运行模式：

1. **默认实施模式（Default）**：直接启动 Agent 进行代码读写、命令执行与任务实施（`/do`、`/fix` 默认即走实施）。
2. **只读预检模式（Plan · `--plan`）**：仅做只读代码分析、影响评估与方案预检，不直接改写工作区文件。可通过 `/do --plan`、`/fix --plan` 或在看板任务卡中选择 **「Plan 模式预检（只读）」** 触发；三件套交付中的 `Step 0 全局只读预检` 与最终验收步同样以只读 Plan 模式运行。
3. **协同启动模式（`--confirm` / `--auto`）**：
   - **`--confirm`（确认后启动）**：先由规划总控生成实施步骤与文件范围，支持人工微调各步骤角色、CLI 与模型后再点击启动执行。
   - **`--auto`（全自动 Auto）**：规划完成后自动启动多 CLI 协同、联调提问、本地门禁检查与打回修复闭环，仅在遇到授权审批或明确标记为手动确认的步骤时暂停等待。

### 3. 三档成本与推理策略（`/team`）

协同引擎支持按任务复杂度灵活切换三档成本策略，并在不同工种之间精准分配算力：

| 档位 | 参数 | 调度策略说明 |
| --- | --- | --- |
| **省流 Eco** | `--eco` | 强脑一次性输出共享架构蓝图 → 实施步骤使用低档推理按图改码 → 本地 0-Token 门禁（`typecheck` / `lint` / `test`）全绿后自动跳过重复 AI 复核，大幅降低 Token 消耗 |
| **均衡 Balanced** | 默认推荐 | 强脑输出蓝图与接口契约 → 中档推理协同实施 → 本地 0-Token 门禁先验拦截报错，通过后再做轻量 Diff 审查，兼顾质量与成本 |
| **顶配 Max** | `--max` | 全链路启用高推理强度 + 本地门禁 + 完整独立审查与验收，适合核心架构重构与高风险改动 |

同时支持 **三档协同授权策略**（可在项目角色与团队配置中调整）：
- **高危 / 外部操作需授权（推荐）**：普通读写流畅执行，CLI 请求高危审批或到达手动步骤时暂停展示详情；
- **步骤启动前均需人工确认**：每步启动及 CLI 授权均需人工点击批准；
- **工作区内自动放行**：仅在明确标记为手动确认的步骤处暂停。

---

## 二、多 CLI 配置与按角色混搭

AiDevLib Studio 直接复用本机已安装并登录的 Agent CLI，无需在应用内重复配置云端账号或中转 Key。

### 支持的本机 CLI 一览

| 供应商 | 命令名 | macOS / Linux 安装命令 | Windows (PowerShell) 安装命令 | 登录 / 初始化 |
| --- | --- | --- | --- | --- |
| **Antigravity** | `agy` | 安装 Antigravity 桌面端并启用命令行工具 `agy` | 同左 | `agy auth login` |
| **Claude Code** | `claude` | `npm install -g @anthropic-ai/claude-code` | `npm install -g @anthropic-ai/claude-code` | `claude login` |
| **Codex** | `codex` | `npm install -g @openai/codex` | `npm install -g @openai/codex` | `codex login` |
| **Cursor** | `cursor-agent` | `curl https://cursor.com/install -fsS \| bash` | `irm 'https://cursor.com/install?win32=true' \| iex` | `agent login` |
| **OpenCode** | `opencode` | `curl -fsSL https://opencode.ai/install \| bash` | `npm install -g opencode-ai` | `opencode` |
| **Kimi** | `kimi` | `curl -fsSL https://code.kimi.com/kimi-code/install.sh \| bash` | `irm https://code.kimi.com/kimi-code/install.ps1 \| iex` | `kimi` |

### 如何配置与切换

1. **一键安装与状态检测**：首次启动引导或打开 **设置（`⌘,` / `Ctrl+,`）→ Agent CLI**，可查看各 CLI 就绪状态；未安装时点击 **「安装本机 CLI」** 即可自动打开终端执行安装命令，登录完成后点击 **「重新检测」** 立即生效。
2. **模型与推理强度选择**：在聊天输入框底部点击模型选择器，可随时切换当前会话使用的 CLI 供应商、具体模型及推理强度（`Low` / `Medium` / `High` / `XHigh`）。
3. **按团队角色自由混搭**：在 **项目管理指挥台 → 团队角色** 中，可分别为 **规划总控（Coordinator）**、**研发实施（Implementer）**、**代码审查（Reviewer）**、**测试验收（Tester）** 指定不同的 CLI 与模型（例如用 Claude Code 做规划与审查、Codex 做批量编码、Kimi 处理中文长上下文），甚至在 `/team` 协同执行失败或待启动前**热切换**单步模型并保留上下文续跑。

---

## 三、集成研发看板、项目管理与工作台功能

### 1. 集成研发看板与 `.md` 计划双向同步
- **看板视图与列表视图**：支持拖拽流转状态、按计划/优先级/类型筛选、查看前置依赖与关联 `/team` 协同进度。
- **Plan 文档双向同步**：支持从工程内扫描并导入现有 `.md` 计划文件（含 `plan_format: 3` 三件套），勾选任务实施步骤后自动写回 Markdown 文档；当文档修改时也会自动同步到看板。
- **一键派单与验收提交**：支持从任务卡片直接发起只读 Plan 预检或派发给 Agent 执行；任务完成后可在详情抽屉内查看改动文件 Diff，一键验收通过并自动执行 Git Commit。
- **Triad 自动驾驶与 Tier C 拍板**：针对三件套计划，支持配置 Step 0 预检、机械性阻断 Lead 自愈（Tier A/B）及遇到歧义阻断（Tier C）时在协同面板中直接输入拍板决策并修订续跑。

### 2. 项目管理指挥台与 BOT 巡检中心
- **项目概览**：集中展示里程碑进度、研发变更时间轴、提交记录与待办统计。
- **需求规范（Spec / Plan / Test）**：内置规范文档三件套编辑器与 AI 共创助手，支持一键生成骨架、应用 `spec-patch` 与归档导出。
- **BOT 巡检中心（`⌘⇧B` / `Ctrl+⇧B`）**：管理项目巡检 Bot、查看巡检记录及处理待人工拍板的告警升级项。

### 3. 对话增强与右侧工作区
- **交互式 Agent 提问卡片**：当 Agent 发起澄清提问或 ACP 表单征询时，在对话流内直接以交互卡片展示单选、多选与补充输入，支持多步向导确认后实时回传。
- **上下文窗口占用监控**：输入区实时展示当前上下文 Token 占用进度，支持在浮层中一键触发 **上下文压缩** 或 **清空上下文（`/clear`）**。
- **右侧工作区抽屉（`⌘E` / `Ctrl+E`）**：统一集成 **变更审查（Git Diff / 分支 / 提交记录）**、**工程文件浏览与预览**、**本地原生终端（`⌘J` / `Ctrl+J`）** 以及网页预览。
- **实时概览面板（`⌘I` / `Ctrl+I`）**：在宽屏对话旁侧常驻展示当前工程的任务动态、变更计数与快速跳转入口。

### 常用快捷键与斜杠命令速查

| 快捷键（macOS / Windows） | 功能 | 斜杠命令 | 功能 |
| --- | --- | --- | --- |
| `⌘B` / `Ctrl+B` | 展开 / 收起左侧栏 | `/do` · `/fix` | 1 档轻量直做 / Bug 快修 |
| `⌘N` / `Ctrl+N` | 新建对话 | `/dev` · `/team` | 2 档对话定稿一键多角色交付 / 跨 CLI 协同 |
| `⌘K` / `Ctrl+K` | 全局搜索对话 | `/spec` | 3 档三件套规划与 `run` 闭环 |
| `⌘⇧P` / `Ctrl+⇧P` | 打开 / 关闭项目管理指挥台 | `/log` | 将结论与改动补录进看板 |
| `⌘⇧B` / `Ctrl+⇧B` | 打开 / 关闭 BOT 指挥台 | `/clear` · `/new` | 清空上下文 / 开启新对话 |
| `⌘E` / `Ctrl+E` | 展开 / 收起右侧工作区 | `/model` | 切换供应商、模型或推理强度 |
| `⌘J` / `Ctrl+J` | 打开右侧内置终端 | `/files` · `/git` · `/term` | 直达文件、Git 审查或终端标签 |
| `⌘,` / `Ctrl+,` | 打开偏好设置 | `@文件路径` | 在输入框引用工程文件或目录 |

---

## 四、安装与快速开始

### 方式 A：直接下载安装包（推荐）

前往本仓库 **[Releases](../../releases)** 页面下载对应平台的最新安装包：
- **Windows (x64)**：`AiDevLib-Setup-*-x64.exe`
- **macOS (Apple Silicon)**：`AiDevLib-*-arm64.dmg`

#### 首次打开安全提示放行说明
> 当前开源安装包尚未配置 Apple Developer 公证与 Windows EV 代码签名，系统首次安全拦截按以下方式放行即可：
- **macOS 提示「“AiDevLib”已损坏，无法打开」**：
  先将 `AiDevLib.app` 拖入「应用程序（Applications）」文件夹，再打开终端执行：
  ```bash
  xattr -cr /Applications/AiDevLib.app
  ```
  （若提示权限不足，改用 `sudo xattr -rd com.apple.quarantine /Applications/AiDevLib.app`），完成后即可双击打开。
- **Windows 提示「Windows 已保护你的电脑」**：点击 SmartScreen 弹窗中的 **「更多信息」→「仍要运行」** 即可继续安装。

#### 4 步上手
1. **检测 / 安装本机 CLI**：首次打开后根据引导检测本机 CLI，未安装的可一键唤起终端安装并登录。
2. **添加本地工程**：在左侧栏点击添加工程目录，关联你的本地代码仓库。
3. **开始对话或下发任务**：直接提问交流，或输入 `/do`、`/fix`、`/team`、`/spec` 启动对应档位工作流。
4. **看板跟踪与验收**：在右侧工作区（`⌘E` / `Ctrl+E`）或项目管理指挥台（`⌘⇧P` / `Ctrl+⇧P`）查看改动 Diff、终端与看板进度并完成验收提交。

---

### 方式 B：从源码运行与本地打包

#### 环境要求
- **Node.js >= 24**（内置 `node:sqlite`）
- **pnpm 12+**（`corepack enable` 或 `npm i -g pnpm`）
- **Git**
- **Rust / Cargo**（可选：仅内置终端需要编译 `aidevlib-terminal-host`，不装也不影响对话、`/team` 与看板功能）

#### 初始化与运行
```bash
# 1. 安装依赖并编译 agent-runtime（不含 Rust 终端）
pnpm run setup

# 如需同时编译内置 Rust 终端，改用：
# pnpm run setup:full

# 2. 构建并启动桌面应用
pnpm run build
pnpm run start
```

#### 本地打包与版本更新
```bash
# Windows 上打包安装程序（输出 studio/release/AiDevLib-Setup-*-x64.exe）
pnpm run pack:win

# macOS 上打包镜像（输出 studio/release/AiDevLib-*-arm64.dmg）
pnpm run pack:mac

# 升级版本号并插入 CHANGELOG.md 段落
node scripts/bump-version.mjs 0.3.0
```

---

## 五、开源协议

本项目基于 **[Apache License 2.0](./LICENSE)** 开源协议发布。
