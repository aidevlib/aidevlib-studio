import { useCallback, useRef, type KeyboardEvent, type ReactNode } from "react";
import { ChevronsDownUp, Loader2 } from "lucide-react";
import { cn } from "@/lib/cn";
import { FolderIcon } from "./FileTreeIcons";
import { useStickyTreeHeaders, type StickyTreeItem } from "./useStickyTreeHeaders";

export const TREE_ROW_HEIGHT = 28;
export const TREE_INDENT_STEP = 14;
export const TREE_BASE_PADDING = 8;

export function getTreeIndentPadding(depth: number): number {
  return depth * TREE_INDENT_STEP + TREE_BASE_PADDING;
}

export interface FileTreeViewportProps {
  children: ReactNode;
  className?: string;
  /** 是否开启顶部祖先目录吸顶（默认开启） */
  stickyHeaders?: boolean;
  /** 吸顶区最多显示几行，超过时将剩余更深目录合并到最后一行以 `a / b / ...` 展示（默认 3） */
  maxStickyRows?: number;
  /** 吸顶栏右侧可选快捷折叠回调 */
  onCollapseStickyDir?: (path: string) => void;
  /** 为吸顶目录行渲染自定义尾部元信息（如变更红点、文档数等） */
  renderStickyTrailing?: (item: StickyTreeItem) => ReactNode;
}

/**
 * 统一目录树滚动视口：
 * - 零抖动 Sticky Scroll（顶部祖先目录吸顶 + 底部细分隔线；超过 maxStickyRows 时末行合并为 `a / b / ...`）
 * - 完整键盘导航（↑ ↓ ← → Home End，自动避让吸顶栏高度）
 * - 兼容全量树与按层懒加载树
 */
export function FileTreeViewport({
  children,
  className,
  stickyHeaders = true,
  maxStickyRows = 3,
  onCollapseStickyDir,
  renderStickyTrailing,
}: FileTreeViewportProps) {
  const scrollRef = useRef<HTMLDivElement>(null);

  const { stickyItems, scrollToBranch, scheduleRecompute } = useStickyTreeHeaders({
    scrollRef,
    enabled: stickyHeaders,
    rowHeight: TREE_ROW_HEIGHT,
    maxStickyRows,
  });

  const visibleStickyRowCount = Math.min(stickyItems.length, maxStickyRows);

  const ensureRowVisible = useCallback(
    (target: HTMLElement) => {
      const container = scrollRef.current;
      if (!container) return;
      const stickyHeight = visibleStickyRowCount * TREE_ROW_HEIGHT;
      const cRect = container.getBoundingClientRect();
      const tRect = target.getBoundingClientRect();

      if (tRect.top < cRect.top + stickyHeight) {
        container.scrollTop -= cRect.top + stickyHeight - tRect.top + 2;
      } else if (tRect.bottom > cRect.bottom) {
        container.scrollTop += tRect.bottom - cRect.bottom + 2;
      }
    },
    [visibleStickyRowCount]
  );

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      const container = scrollRef.current;
      if (!container) return;

      const active = document.activeElement as HTMLElement | null;
      if (!active || active.dataset.treeRow !== "true" || !container.contains(active)) return;

      const getRows = () =>
        Array.from(container.querySelectorAll<HTMLElement>('[data-tree-row="true"]'));

      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const rows = getRows();
        const idx = rows.indexOf(active);
        if (idx === -1) return;
        const nextIdx = e.key === "ArrowDown" ? Math.min(rows.length - 1, idx + 1) : Math.max(0, idx - 1);
        const next = rows[nextIdx];
        if (next && next !== active) {
          next.focus({ preventScroll: true });
          ensureRowVisible(next);
        }
        return;
      }

      if (e.key === "Home" || e.key === "End") {
        e.preventDefault();
        const rows = getRows();
        const target = e.key === "Home" ? rows[0] : rows[rows.length - 1];
        if (target) {
          target.focus({ preventScroll: true });
          ensureRowVisible(target);
        }
        return;
      }

      if (e.key === "ArrowRight") {
        if (active.dataset.treeKind === "dir") {
          e.preventDefault();
          if (active.dataset.treeOpen !== "true") {
            active.click();
          } else {
            const rows = getRows();
            const idx = rows.indexOf(active);
            const next = rows[idx + 1];
            if (next) {
              next.focus({ preventScroll: true });
              ensureRowVisible(next);
            }
          }
        }
        return;
      }

      if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (active.dataset.treeKind === "dir" && active.dataset.treeOpen === "true") {
          active.click();
          return;
        }
        const ownBranch = active.closest<HTMLElement>('[data-tree-branch="true"]');
        const isBranchHeader = ownBranch?.firstElementChild === active;
        const parentBranch = isBranchHeader
          ? ownBranch?.parentElement?.closest<HTMLElement>('[data-tree-branch="true"]')
          : ownBranch;
        const parentHeader = parentBranch?.querySelector<HTMLElement>('[data-tree-row="true"]');
        if (parentHeader) {
          parentHeader.focus({ preventScroll: true });
          ensureRowVisible(parentHeader);
        }
      }
    },
    [ensureRowVisible]
  );

  // 将超出 maxStickyRows 的深层祖先聚合到最后一行展示为 `dirA / dirB / ...`
  const hasMergedOverflow = stickyItems.length > maxStickyRows;
  const singleStickyItems = hasMergedOverflow
    ? stickyItems.slice(0, Math.max(0, maxStickyRows - 1))
    : stickyItems;
  const mergedStickyItems = hasMergedOverflow
    ? stickyItems.slice(Math.max(0, maxStickyRows - 1))
    : [];
  const lastMergedItem = mergedStickyItems[mergedStickyItems.length - 1];
  const mergedDepth = Math.max(0, maxStickyRows - 1);

  return (
    <div
      ref={scrollRef}
      role="tree"
      onScroll={scheduleRecompute}
      onKeyDown={handleKeyDown}
      className={cn(
        "thin-scroll relative min-h-0 flex-1 overflow-y-auto bg-[var(--surface-sidebar)] select-none",
        className
      )}
    >
      {/* 零占位高度的吸顶覆盖层：不挤压滚动流、不遮挡滚动条、彻底杜绝抖动 */}
      {stickyHeaders && stickyItems.length > 0 && (
        <div className="sticky top-0 z-20 h-0 overflow-visible">
          <div className="border-b border-[var(--border-whisper)] bg-[var(--surface-sidebar)] px-1.5 shadow-[0_2px_6px_rgba(0,0,0,0.06)] dark:shadow-[0_2px_8px_rgba(0,0,0,0.32)]">
            {singleStickyItems.map((item) => (
              <div
                key={`sticky:${item.path}`}
                style={{ height: TREE_ROW_HEIGHT }}
                className="group/sticky flex w-full items-center rounded-lg transition-[background-color] duration-120 hover:bg-[var(--surface-hover)]"
              >
                <button
                  type="button"
                  onClick={() => scrollToBranch(item.path)}
                  title={`定位到 ${item.path}`}
                  style={{ paddingLeft: `${getTreeIndentPadding(item.depth)}px` }}
                  className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 pr-2 text-left text-[12.5px] text-[var(--text-primary)]"
                >
                  <FolderIcon name={item.name} open />
                  <span className="min-w-0 flex-1 truncate">{item.name}</span>
                  {renderStickyTrailing?.(item)}
                </button>
                {onCollapseStickyDir && (
                  <button
                    type="button"
                    title={`收起 ${item.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onCollapseStickyDir(item.path);
                    }}
                    className="mr-1 hidden size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground group-hover/sticky:flex"
                  >
                    <ChevronsDownUp className="size-3" />
                  </button>
                )}
              </div>
            ))}

            {/* 超过 maxStickyRows 时的聚合路径行：dirA / dirB / dirC */}
            {hasMergedOverflow && lastMergedItem && (
              <div
                style={{ height: TREE_ROW_HEIGHT }}
                className="group/sticky flex w-full items-center rounded-lg transition-[background-color] duration-120 hover:bg-[var(--surface-hover)]"
              >
                <div
                  style={{ paddingLeft: `${getTreeIndentPadding(mergedDepth)}px` }}
                  title={mergedStickyItems.map((m) => m.name).join(" / ")}
                  className="flex h-full min-w-0 flex-1 items-center gap-2 pr-2 text-left text-[12.5px] text-[var(--text-primary)]"
                >
                  <button
                    type="button"
                    onClick={() => scrollToBranch(lastMergedItem.path)}
                    className="shrink-0"
                    title={`定位到 ${lastMergedItem.path}`}
                  >
                    <FolderIcon name={mergedStickyItems[0].name} open />
                  </button>
                  <div className="min-w-0 flex-1 truncate">
                    {mergedStickyItems.map((seg, idx) => (
                      <span key={seg.path} className="inline">
                        {idx > 0 && <span className="mx-1 text-muted-foreground/60">/</span>}
                        <button
                          type="button"
                          onClick={() => scrollToBranch(seg.path)}
                          title={`定位到 ${seg.path}`}
                          className="inline cursor-pointer hover:text-foreground hover:underline"
                        >
                          {seg.name}
                        </button>
                      </span>
                    ))}
                  </div>
                  {renderStickyTrailing?.(lastMergedItem)}
                </div>
                {onCollapseStickyDir && (
                  <button
                    type="button"
                    title={`收起 ${lastMergedItem.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onCollapseStickyDir(lastMergedItem.path);
                    }}
                    className="mr-1 hidden size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground group-hover/sticky:flex"
                  >
                    <ChevronsDownUp className="size-3" />
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 目录树内容主体 */}
      <div className="px-1.5 py-1">{children}</div>
    </div>
  );
}

export interface FileTreeRowProps {
  depth: number;
  kind: "dir" | "file";
  label: string;
  icon: ReactNode;
  open?: boolean;
  selected?: boolean;
  muted?: boolean;
  dimmed?: boolean;
  title?: string;
  trailing?: ReactNode;
  onClick?: () => void;
  className?: string;
}

/**
 * 统一目录树单行节点（文件夹 / 文件通用）：
 * - 图标在同层级严格垂直对齐，不使用冗余 chevron 箭头与竖向连接线
 * - 选中态采用纯净柔和圆角背景（无边框、无左侧竖条）
 */
export function FileTreeRow({
  depth,
  kind,
  label,
  icon,
  open = false,
  selected = false,
  muted = false,
  dimmed = false,
  title,
  trailing,
  onClick,
  className,
}: FileTreeRowProps) {
  return (
    <button
      type="button"
      role="treeitem"
      aria-selected={selected}
      aria-expanded={kind === "dir" ? open : undefined}
      data-tree-row="true"
      data-tree-kind={kind}
      data-tree-open={kind === "dir" ? String(open) : undefined}
      onClick={onClick}
      title={title}
      style={{
        height: TREE_ROW_HEIGHT,
        paddingLeft: `${getTreeIndentPadding(depth)}px`,
      }}
      className={cn(
        "flex w-full cursor-pointer items-center gap-2 rounded-lg pr-2 text-left text-[12.5px] transition-[background-color,color] duration-120 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus-ring)]",
        selected
          ? "bg-[var(--surface-active)] font-medium text-[var(--text-primary)]"
          : "hover:bg-[var(--surface-hover)]",
        !selected && (dimmed ? "text-[var(--text-tertiary)]" : muted ? "text-[var(--text-secondary)]" : "text-[var(--text-primary)]/90"),
        className
      )}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {trailing}
    </button>
  );
}

export interface FileTreeBranchProps {
  path: string;
  name: string;
  depth: number;
  open: boolean;
  muted?: boolean;
  dimmed?: boolean;
  title?: string;
  trailing?: ReactNode;
  onToggle: () => void;
  children?: ReactNode;
}

/**
 * 可展开目录分支节点：
 * - 自动挂载 `data-tree-branch` 元数据供 Sticky Scroll 与键盘导航识别
 * - 无竖向连接线，保持清爽缩进
 */
export function FileTreeBranch({
  path,
  name,
  depth,
  open,
  muted,
  dimmed,
  title,
  trailing,
  onToggle,
  children,
}: FileTreeBranchProps) {
  return (
    <div
      data-tree-branch="true"
      data-tree-path={path}
      data-tree-name={name}
      data-tree-depth={depth}
      data-tree-open={String(open)}
    >
      <FileTreeRow
        depth={depth}
        kind="dir"
        label={name}
        open={open}
        muted={muted}
        dimmed={dimmed}
        title={title ?? path}
        icon={<FolderIcon name={name} open={open} />}
        trailing={trailing}
        onClick={onToggle}
      />
      {open && <div role="group">{children}</div>}
    </div>
  );
}

export function FileTreeLoadingRow({ depth, label = "加载中..." }: { depth: number; label?: string }) {
  return (
    <div
      style={{
        height: TREE_ROW_HEIGHT,
        paddingLeft: `${getTreeIndentPadding(depth)}px`,
      }}
      className="flex items-center gap-2 pr-2 text-[11.5px] text-muted-foreground"
    >
      <Loader2 className="size-3.5 shrink-0 animate-spin opacity-75" />
      <span>{label}</span>
    </div>
  );
}

export function FileTreeMessageRow({
  depth,
  tone = "muted",
  children,
}: {
  depth: number;
  tone?: "muted" | "error";
  children: ReactNode;
}) {
  return (
    <div
      style={{
        height: TREE_ROW_HEIGHT,
        paddingLeft: `${getTreeIndentPadding(depth)}px`,
      }}
      className={cn(
        "flex items-center pr-2 text-[11.5px]",
        tone === "error" ? "text-rose-500" : "text-muted-foreground"
      )}
    >
      {children}
    </div>
  );
}
