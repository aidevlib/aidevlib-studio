/**
 * Bounded LRU WebGL context pool inspired by Orca's terminal parking/retention subsystem.
 * Prevents Chromium's active WebGL context exhaustion across multi-agent workspaces while
 * allowing instant fallback to xterm's standard renderer on context loss or eviction.
 */

export interface WebglLeaseEntry {
  id: string;
  dispose: () => void;
  lastUsedAt: number;
  pinned: boolean;
}

export class WebglContextPool {
  private readonly maxActive: number;
  private readonly entries = new Map<string, WebglLeaseEntry>();
  private readonly visibleClaims = new Map<symbol, string>();

  constructor(maxActive = 4) {
    this.maxActive = Math.max(1, maxActive);
  }

  get activeCount(): number {
    return this.entries.size;
  }

  /** Tokenized visibility claim (mirrors Orca's foreground-terminal-tabs.ts). */
  claimVisible(id: string): () => void {
    const token = Symbol(id);
    this.visibleClaims.set(token, id);
    const existing = this.entries.get(id);
    if (existing) {
      existing.pinned = true;
      existing.lastUsedAt = Date.now();
    }
    return () => {
      this.visibleClaims.delete(token);
      const stillVisible = Array.from(this.visibleClaims.values()).includes(id);
      const entry = this.entries.get(id);
      if (entry) {
        entry.pinned = stillVisible;
        entry.lastUsedAt = Date.now();
      }
    };
  }

  acquire(id: string, dispose: () => void): void {
    const existing = this.entries.get(id);
    if (existing) {
      existing.lastUsedAt = Date.now();
      return;
    }

    while (this.entries.size >= this.maxActive) {
      const victim = this.pickEvictionCandidate();
      if (!victim) break;
      this.release(victim.id);
    }

    const pinned = Array.from(this.visibleClaims.values()).includes(id);
    this.entries.set(id, {
      id,
      dispose,
      lastUsedAt: Date.now(),
      pinned,
    });
  }

  touch(id: string): void {
    const entry = this.entries.get(id);
    if (entry) entry.lastUsedAt = Date.now();
  }

  release(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.entries.delete(id);
    try {
      entry.dispose();
    } catch {
      // ignore teardown errors on lost context
    }
  }

  private pickEvictionCandidate(): WebglLeaseEntry | null {
    let candidate: WebglLeaseEntry | null = null;
    for (const entry of this.entries.values()) {
      if (!candidate) {
        candidate = entry;
        continue;
      }
      // Prefer evicting unpinned (hidden) contexts before pinned ones; break ties by LRU.
      if (candidate.pinned && !entry.pinned) {
        candidate = entry;
      } else if (candidate.pinned === entry.pinned && entry.lastUsedAt < candidate.lastUsedAt) {
        candidate = entry;
      }
    }
    return candidate;
  }
}

export const defaultWebglContextPool = new WebglContextPool(4);
