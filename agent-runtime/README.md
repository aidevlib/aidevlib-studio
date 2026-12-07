# `@aidevlib/agent-runtime`

跨平台（macOS + Windows）本地 Agent 运行时公共底座，提纯自 `daxiangme/orca`（`v1.4.214`）的高价值核心基础设施，并采用 **`appNamespace` 命名空间完全隔离**（与官方 Orca 互不冲突），供 `CodeKanban` 及后续 `aidevlib/` 下各桌面端、设计器与研发工具共享消费。

---

## 目录结构与模块清单

| 路径 / 包名 | 来源与定位 | 核心能力 |
| :--- | :--- | :--- |
| `native/terminal-host` | 原样复用 `orca/native/orca-terminal-host`（Rust） | 707KB 单文件持久化 PTY 守护进程：macOS/Linux PTY + Windows ConPTY/WSL2、Alacritty 无头 VT 模拟器快照、`binary-v1` 二进制分帧与背压、热升级移交 |
| `@aidevlib/runtime-context` | 新建零依赖上下文底座 | `createRuntimeContext({ appNamespace })` 统一隔离数据目录、Socket 管道名、Hook 脚本与 Profile 目录 |
| `@aidevlib/process-host` | 原样复用 `orca/src/packages/process-host` | 零依赖跨平台子进程托管、Windows `.cmd` shim 与参数转义、进程树清理、有界输出 |
| `@aidevlib/terminal-client` | 提纯自 `orca/src/main/daemon/{protocol,transport,launch}` | 协议 v67 客户端、`binary-v1` 解帧器、Rust `aidevlib-terminal-host` 自动拉起与重连 |
| `@aidevlib/git-worktree` | 提纯自 `orca/src/main/git/worktrees` | 跨平台 Worktree 创建/列表/脏检查/Diff 摘要/安全删除（含 Windows `core.longpaths=true`） |
| `@aidevlib/agent-hooks` | 提纯自 `orca/src/shared/program-status` + `agent-hooks` | OSC 7501 协议全套 + 本地回环 Hook Server（含 Claude `PreToolUse` 6s 同步裁决）+ Hook 优先级仲裁 + **7 个 CLI** 命名空间安全安装器 |
| `@aidevlib/agent-accounts` | 提纯自 `orca` 账号/凭据/限流体系 + CodeKanban Gemini 探测 | **7 个 CLI**（`claude` / `codex` / `antigravity` / `gemini` / `cursor` / `opencode` / `kimi`）探测、macOS Keychain 保护、多订阅 Profile 隔离与限流故障转移 |
| `@aidevlib/terminal-ui` | 复用 `orca` `@xterm/*` 补丁 + 提纯 `parking/` 池化算法 | `WebglContextPool`（默认上限 4 路活跃上下文）、`FocusTieredOutputBatcher`（聚焦 60fps / 非聚焦 15fps）、平铺无嵌套 React `<AgentTerminalPane />` |

---

## 常用命令

```bash
# 安装依赖（自动应用 patches/@xterm__* 补丁）
pnpm install

# 编译 Rust 持久化 PTY 守护进程（产物在 native/terminal-host/target/release/aidevlib-terminal-host）
pnpm run build:rust
pnpm run test:rust

# 编译与测试全部 TypeScript 包
pnpm run build:packages
pnpm run typecheck
pnpm run test

# 端到端冒烟验证（拉起真实 Rust terminal-host -> 创建 PTY -> binary-v1 -> OSC 7501 状态解析 -> 探测本机 7 个 CLI）
pnpm run smoke:pty
```

---

## 在其他独立工程（如 CodeKanban）中接入

无需将已有工程立刻移入 `aidevlib/`，直接在消费方 `package.json` 中按路径引用即可：

```json
{
  "dependencies": {
    "@aidevlib/runtime-context": "file:../aidevlib/agent-runtime/packages/runtime-context",
    "@aidevlib/terminal-client": "file:../aidevlib/agent-runtime/packages/terminal-client",
    "@aidevlib/agent-hooks": "file:../aidevlib/agent-runtime/packages/agent-hooks",
    "@aidevlib/agent-accounts": "file:../aidevlib/agent-runtime/packages/agent-accounts",
    "@aidevlib/git-worktree": "file:../aidevlib/agent-runtime/packages/git-worktree",
    "@aidevlib/terminal-ui": "file:../aidevlib/agent-runtime/packages/terminal-ui"
  }
}
```

初始化时传入宿主专属命名空间，即可彻底避免与本机官方 Orca 或其他工具冲突：

```ts
import { createRuntimeContext } from "@aidevlib/runtime-context";
import { ensureTerminalHost } from "@aidevlib/terminal-client";
import { AgentHookServer } from "@aidevlib/agent-hooks";

const ctx = createRuntimeContext({ appNamespace: "codekanban" });
const hooks = new AgentHookServer(ctx);
await hooks.start();
const terminalHost = await ensureTerminalHost({ context: ctx });
```
