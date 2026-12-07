import { describe, expect, it, vi } from "vitest";
import { FocusTieredOutputBatcher } from "./output-batcher.js";
import { WebglContextPool } from "./webgl-pool.js";

describe("WebglContextPool", () => {
  it("evicts unpinned hidden contexts first and enforces maxActive cap", () => {
    const pool = new WebglContextPool(2);
    const d1 = vi.fn();
    const d2 = vi.fn();
    const d3 = vi.fn();

    const release1 = pool.claimVisible("s1");
    pool.acquire("s1", d1);
    pool.acquire("s2", d2); // unpinned (hidden)
    expect(pool.activeCount).toBe(2);

    // Acquiring s3 must evict hidden s2, NOT visible s1
    const release3 = pool.claimVisible("s3");
    pool.acquire("s3", d3);
    expect(d2).toHaveBeenCalledTimes(1);
    expect(d1).not.toHaveBeenCalled();
    expect(pool.activeCount).toBe(2);

    release1();
    release3();
    pool.release("s1");
    pool.release("s3");
    expect(pool.activeCount).toBe(0);
  });
});

describe("FocusTieredOutputBatcher", () => {
  it("coalesces burst chunks into a single flush", () => {
    vi.useFakeTimers();
    const flushed: string[] = [];
    const batcher = new FocusTieredOutputBatcher({
      focusedIntervalMs: 16,
      unfocusedIntervalMs: 66,
      onFlush: (chunk) => flushed.push(chunk),
    });

    batcher.setFocused(false);
    batcher.push("line1\n");
    batcher.push("line2\n");
    vi.advanceTimersByTime(20);
    expect(flushed).toHaveLength(0);

    vi.advanceTimersByTime(50);
    expect(flushed).toEqual(["line1\nline2\n"]);

    batcher.dispose();
    vi.useRealTimers();
  });
});
