import React, { useEffect, useRef } from "react";
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { FocusTieredOutputBatcher } from "./output-batcher.js";
import { TERMINAL_THEMES } from "./themes.js";
import { defaultWebglContextPool, type WebglContextPool } from "./webgl-pool.js";

export interface TerminalTransport {
  /** Subscribes to live output chunks from the PTY host; returns unsubscribe callback. */
  subscribeOutput(handler: (data: string) => void): () => void;
  /** Sends user keystrokes / paste payload to the PTY host. */
  sendInput(data: string): void;
  /** Notifies the PTY host of grid resize. */
  resize(cols: number, rows: number): void;
  /** Optional initial VT snapshot / scrollback ANSI to rehydrate on attach. */
  getInitialSnapshot?: () => Promise<string | null>;
}

export interface AgentTerminalPaneProps {
  sessionId: string;
  transport: TerminalTransport;
  visible?: boolean;
  focused?: boolean;
  themeMode?: "light" | "dark";
  customTheme?: ITheme;
  fontFamily?: string;
  fontSize?: number;
  scrollback?: number;
  webglEnabled?: boolean;
  webglPool?: WebglContextPool;
  className?: string;
  onFocus?: () => void;
  onTitleChange?: (title: string) => void;
}

/**
 * Pure, flat, borderless high-performance Agent terminal pane.
 * Uses Orca's patched @xterm/xterm + bounded WebGL context pooling + focus-tiered batching.
 */
export const AgentTerminalPane: React.FC<AgentTerminalPaneProps> = ({
  sessionId,
  transport,
  visible = true,
  focused = false,
  themeMode = "dark",
  customTheme,
  fontFamily = '"JetBrains Mono", "Geist Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  fontSize = 13,
  scrollback = 5000,
  webglEnabled = true,
  webglPool = defaultWebglContextPool,
  className,
  onFocus,
  onTitleChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const batcherRef = useRef<FocusTieredOutputBatcher | null>(null);
  const webglAddonRef = useRef<WebglAddon | null>(null);

  // Sync focus tier to batcher without recreating terminal
  useEffect(() => {
    batcherRef.current?.setFocused(focused);
    if (focused) {
      webglPool.touch(sessionId);
      terminalRef.current?.focus();
    }
  }, [focused, sessionId, webglPool]);

  // Sync theme smoothly
  useEffect(() => {
    if (terminalRef.current) {
      terminalRef.current.options.theme = customTheme ?? TERMINAL_THEMES[themeMode];
    }
  }, [themeMode, customTheme]);

  // Manage WebGL context pool strictly by visibility (zero GPU when hidden)
  useEffect(() => {
    if (!visible) {
      webglPool.release(sessionId);
      webglAddonRef.current = null;
      return;
    }

    const releaseClaim = webglPool.claimVisible(sessionId);
    const term = terminalRef.current;

    if (term && webglEnabled && !webglAddonRef.current) {
      try {
        const addon = new WebglAddon();
        addon.onContextLoss(() => {
          webglPool.release(sessionId);
          webglAddonRef.current = null;
        });
        term.loadAddon(addon);
        webglAddonRef.current = addon;
        webglPool.acquire(sessionId, () => {
          if (webglAddonRef.current === addon) {
            webglAddonRef.current = null;
          }
          addon.dispose();
        });
      } catch {
        // Gracefully stay on xterm default renderer if WebGL is unavailable
      }
    }

    if (term && fitAddonRef.current) {
      requestAnimationFrame(() => {
        try {
          fitAddonRef.current?.fit();
          transport.resize(term.cols, term.rows);
        } catch {
          // container might not be laid out yet
        }
      });
    }

    return () => {
      releaseClaim();
    };
  }, [visible, webglEnabled, sessionId, webglPool, transport]);

  // Lifecycle of xterm instance + transport subscription
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const term = new Terminal({
      allowProposedApi: true,
      cursorBlink: true,
      fontFamily,
      fontSize,
      lineHeight: 1.35,
      scrollback,
      theme: customTheme ?? TERMINAL_THEMES[themeMode],
    });

    const fitAddon = new FitAddon();
    const searchAddon = new SearchAddon();
    const unicode11 = new Unicode11Addon();
    const webLinks = new WebLinksAddon();

    term.loadAddon(fitAddon);
    term.loadAddon(searchAddon);
    term.loadAddon(unicode11);
    term.loadAddon(webLinks);
    term.unicode.activeVersion = "11";

    term.open(el);
    terminalRef.current = term;
    fitAddonRef.current = fitAddon;

    const batcher = new FocusTieredOutputBatcher({
      onFlush: (chunk) => term.write(chunk),
    });
    batcher.setFocused(focused);
    batcherRef.current = batcher;

    const dataDisp = term.onData((data) => transport.sendInput(data));
    const titleDisp = term.onTitleChange((title) => onTitleChange?.(title));

    let unsubscribed = false;
    const unsubscribeOutput = transport.subscribeOutput((chunk) => {
      if (!unsubscribed) batcher.push(chunk);
    });

    if (transport.getInitialSnapshot) {
      void transport.getInitialSnapshot().then((snapshot) => {
        if (!unsubscribed && snapshot) {
          term.write(snapshot);
        }
      });
    }

    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const ro = new ResizeObserver(() => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (unsubscribed) return;
        try {
          fitAddon.fit();
          transport.resize(term.cols, term.rows);
        } catch {
          // ignore hidden container
        }
      }, 32);
    });
    ro.observe(el);

    return () => {
      unsubscribed = true;
      if (resizeTimer) clearTimeout(resizeTimer);
      ro.disconnect();
      unsubscribeOutput();
      batcher.dispose();
      dataDisp.dispose();
      titleDisp.dispose();
      webglPool.release(sessionId);
      webglAddonRef.current = null;
      term.dispose();
      terminalRef.current = null;
      fitAddonRef.current = null;
      batcherRef.current = null;
    };
  }, [sessionId, transport, fontFamily, fontSize, scrollback]);

  return (
    <div
      ref={containerRef}
      className={className}
      style={{ width: "100%", height: "100%", overflow: "hidden" }}
      onMouseDown={() => onFocus?.()}
    />
  );
};
