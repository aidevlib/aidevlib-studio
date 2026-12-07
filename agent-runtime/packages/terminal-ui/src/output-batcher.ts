/**
 * Focus-tiered PTY write coalescer:
 * - Focused terminal flushes every 16ms (~60fps) for zero-lag typing & live reading.
 * - Unfocused visible terminals coalesce at 66ms (~15fps) so 4 concurrent agents
 *   streaming massive logs never saturate the single Electron renderer JS thread.
 */
export interface FocusTieredBatcherOptions {
  focusedIntervalMs?: number;
  unfocusedIntervalMs?: number;
  maxBufferedChars?: number;
  onFlush: (chunk: string) => void;
}

export class FocusTieredOutputBatcher {
  private readonly focusedMs: number;
  private readonly unfocusedMs: number;
  private readonly maxChars: number;
  private readonly onFlush: (chunk: string) => void;

  private focused = true;
  private buffer = "";
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(options: FocusTieredBatcherOptions) {
    this.focusedMs = options.focusedIntervalMs ?? 16;
    this.unfocusedMs = options.unfocusedIntervalMs ?? 66;
    this.maxChars = options.maxBufferedChars ?? 128 * 1024;
    this.onFlush = options.onFlush;
  }

  setFocused(focused: boolean): void {
    this.focused = focused;
    if (focused && this.buffer.length > 0 && this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
      this.flushNow();
    }
  }

  push(data: string): void {
    if (this.disposed || !data) return;
    this.buffer += data;
    if (this.buffer.length >= this.maxChars) {
      this.flushNow();
      return;
    }
    if (this.timer === null) {
      const delay = this.focused ? this.focusedMs : this.unfocusedMs;
      this.timer = setTimeout(() => {
        this.timer = null;
        this.flushNow();
      }, delay);
    }
  }

  flushNow(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.buffer) return;
    const out = this.buffer;
    this.buffer = "";
    this.onFlush(out);
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.buffer = "";
  }
}
