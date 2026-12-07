# aidevlib Workbench Agent 规范

## 运行环境约束
- 所有 Node / pnpm / 构建命令必须使用 Node 24（`export PATH="/opt/homebrew/opt/node@24/bin:$PATH"`），与 Electron 45 内置 Node 24 与 `node:sqlite` 保持同构。
- 禁止引入 Orca Cloud 登录逻辑、Worktree 自动创建逻辑与任何遥测代码。

## 绝对不可逾越的 UI 设计红线
1. **绝对禁止任何方向的选中指示条**：严禁在任何 Tab、图标切换栏、侧栏行、下拉项、分段切换器上添加顶部/底部/左侧/右侧指示条（`border-t` / `border-b` / `border-l` / `border-r` 或 `::before` / `::after` 线条），严禁外圈描边（`ring-1` / `border`）与「圆角底色 + 单侧边框」混用。**所有选中态唯一允许使用纯净无边框圆角柔和填充（`rounded-lg bg-[var(--surface-active)] font-medium text-[var(--text-primary)]`，悬停 `hover:bg-[var(--surface-hover)]`）**。
2. **反嵌套容器（容器最多一层）**：Dialog、Sheet、Popover 本身已是容器，内部严禁再套卡片；卡片内严禁再套卡片；层级仅使用间距阶梯（`8/16/24px`）、字阶、`1px` 极淡分隔线或无边框无圆角的极淡语义底色（浅色 `5%–8%`，深色 `10%–12%`）。
3. **聚焦环防裁切**：凡 `overflow-hidden|auto|scroll` 容器内输入/选择控件距边缘不足 `4px` 时，容器必须加 `p-1 -m-1`，严禁靠取消 focus ring 逃避。
4. **动态弹窗定高防抖动**：模型选择器、文件引用列表、设置页等动态弹窗必须固定高度并在内部滚动，严禁只设 `max-h` 导致内容切换时跳动。
5. **中文输入法安全**：所有键盘 `Enter` 发送监听必须显式守卫 `event.isComposing || event.keyCode === 229`（受 `ime-enter-guard` 规则强制约束）。
6. **流式性能边界**：流式文本更新必须走 `KeyedEntityStore` 按 `itemId` 细粒度订阅，禁止把高频 delta 写入全量 Zustand store。
