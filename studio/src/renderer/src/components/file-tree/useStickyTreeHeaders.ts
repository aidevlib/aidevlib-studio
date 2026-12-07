import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

export interface StickyTreeItem {
  path: string;
  name: string;
  depth: number;
}

interface UseStickyTreeHeadersOptions {
  scrollRef: RefObject<HTMLDivElement | null>;
  enabled?: boolean;
  rowHeight?: number;
  /** 吸顶区域最多展示的行数；超过此层级的祖先目录会合并显示在最后一行（默认 3 行） */
  maxStickyRows?: number;
}

function isSameStickyList(a: StickyTreeItem[], b: StickyTreeItem[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].path !== b[i].path || a[i].depth !== b[i].depth || a[i].name !== b[i].name) {
      return false;
    }
  }
  return true;
}

/**
 * 监听目录树滚动容器，计算当前滚过视口顶部但仍处于视口内的完整祖先目录链。
 * 当深度超过 maxStickyRows 时，顶部固定保留前 maxStickyRows - 1 层，
 * 后续更深层级的祖先自动聚合到最后一行（如 `dirA / dirB / ...`）。
 */
export function useStickyTreeHeaders({
  scrollRef,
  enabled = true,
  rowHeight = 28,
  maxStickyRows = 3,
}: UseStickyTreeHeadersOptions) {
  const [stickyItems, setStickyItems] = useState<StickyTreeItem[]>([]);
  const rafRef = useRef<number | null>(null);

  const recompute = useCallback(() => {
    const el = scrollRef.current;
    if (!enabled || !el) {
      setStickyItems((prev) => (prev.length === 0 ? prev : []));
      return;
    }

    if (el.scrollTop <= 1) {
      setStickyItems((prev) => (prev.length === 0 ? prev : []));
      return;
    }

    const containerTop = el.getBoundingClientRect().top;
    const branches = el.querySelectorAll<HTMLElement>('[data-tree-branch="true"][data-tree-open="true"]');

    const stack: StickyTreeItem[] = [];

    for (let i = 0; i < branches.length; i++) {
      const branch = branches[i];
      const path = branch.dataset.treePath;
      const name = branch.dataset.treeName;
      const depth = Number(branch.dataset.treeDepth ?? "0");
      if (!path || !name) continue;

      const header = branch.firstElementChild as HTMLElement | null;
      if (!header) continue;

      // 移除深度 >= 当前节点的非祖先项
      while (stack.length > 0 && stack[stack.length - 1].depth >= depth) {
        stack.pop();
      }

      const occupiedRows = Math.min(stack.length, maxStickyRows);
      const stickyOffset = occupiedRows * rowHeight;

      const headerRect = header.getBoundingClientRect();
      const branchRect = branch.getBoundingClientRect();

      // 未达到上限行时，该分支会新增一行吸顶槽；已达上限行时，该分支会并入最后一行，不再增高吸顶区
      const nextOccupiedRows = Math.min(stack.length + 1, maxStickyRows);
      const bottomThreshold = nextOccupiedRows * rowHeight + 4;

      const headerPassed = headerRect.top < containerTop + stickyOffset - 0.5;
      const branchStillVisible = branchRect.bottom > containerTop + bottomThreshold;

      if (headerPassed && branchStillVisible) {
        stack.push({ path, name, depth });
      }
    }

    setStickyItems((prev) => (isSameStickyList(prev, stack) ? prev : stack));
  }, [scrollRef, enabled, rowHeight, maxStickyRows]);

  const scheduleRecompute = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      recompute();
    });
  }, [recompute]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!enabled || !el) {
      return;
    }

    scheduleRecompute();

    el.addEventListener("scroll", scheduleRecompute, { passive: true });

    const ro = new ResizeObserver(scheduleRecompute);
    ro.observe(el);

    const mo = new MutationObserver(scheduleRecompute);
    mo.observe(el, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-tree-open"],
    });

    return () => {
      el.removeEventListener("scroll", scheduleRecompute);
      ro.disconnect();
      mo.disconnect();
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [scrollRef, enabled, scheduleRecompute]);

  const scrollToBranch = useCallback(
    (path: string) => {
      const el = scrollRef.current;
      if (!el) return;

      const escaped =
        typeof CSS !== "undefined" && typeof CSS.escape === "function"
          ? CSS.escape(path)
          : path.replace(/"/g, '\\"');
      const branch = el.querySelector<HTMLElement>(`[data-tree-branch="true"][data-tree-path="${escaped}"]`);
      if (!branch) return;

      const depth = Number(branch.dataset.treeDepth ?? "0");
      const parentStickyRows = Math.min(depth, maxStickyRows);
      const containerTop = el.getBoundingClientRect().top;
      const branchTop = branch.getBoundingClientRect().top;
      const targetScrollTop = Math.max(0, branchTop - containerTop + el.scrollTop - parentStickyRows * rowHeight);

      el.scrollTo({ top: targetScrollTop, behavior: "smooth" });

      const headerBtn = branch.querySelector<HTMLElement>('[data-tree-row="true"]');
      headerBtn?.focus({ preventScroll: true });
    },
    [scrollRef, maxStickyRows, rowHeight]
  );

  return {
    stickyItems: enabled ? stickyItems : [],
    scrollToBranch,
    scheduleRecompute,
  };
}
