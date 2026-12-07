import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { RuntimeContext } from "@aidevlib/runtime-context";
import { TerminalHostClient } from "./client.js";

export interface EnsureTerminalHostOptions {
  context: RuntimeContext;
  /** Explicit path to the compiled `aidevlib-terminal-host` binary. */
  binaryPath?: string;
  startupTimeoutMs?: number;
  pollIntervalMs?: number;
  extraEnv?: Record<string, string>;
}

const DEFAULT_STARTUP_TIMEOUT_MS = 6_000;
const DEFAULT_POLL_INTERVAL_MS = 50;

export function resolveTerminalHostBinary(explicitPath?: string): string {
  const binName =
    process.platform === "win32" ? "aidevlib-terminal-host.exe" : "aidevlib-terminal-host";

  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    explicitPath,
    process.env.AIDEVLIB_TERMINAL_HOST_BIN,
    // Monorepo dev checkout: packages/terminal-client/dist -> ../../.. -> native/terminal-host/target/release
    path.resolve(here, "../../../native/terminal-host/target/release", binName),
    path.resolve(here, "../../../native/terminal-host/target/debug", binName),
    // Packaged beside binary / resources
    path.resolve(path.dirname(process.execPath), binName),
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    `Could not locate ${binName}. Searched:\n${candidates.map((c) => `  - ${c}`).join("\n")}\nRun "pnpm run build:rust" or set AIDEVLIB_TERMINAL_HOST_BIN.`
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function tryConnectExisting(context: RuntimeContext): Promise<TerminalHostClient | null> {
  if (!fs.existsSync(context.daemonTokenPath)) return null;
  if (process.platform !== "win32" && !fs.existsSync(context.daemonSocketPath)) return null;

  const client = new TerminalHostClient({
    socketPath: context.daemonSocketPath,
    tokenPath: context.daemonTokenPath,
    connectTimeoutMs: 1_500,
  });
  try {
    await client.connect();
    await client.ping();
    return client;
  } catch {
    client.disconnect();
    return null;
  }
}

/**
 * Attaches to an already-running namespaced `aidevlib-terminal-host` daemon,
 * or spawns a detached Rust daemon and waits until it responds to `ping`.
 */
export async function ensureTerminalHost(
  options: EnsureTerminalHostOptions
): Promise<TerminalHostClient> {
  const { context } = options;
  fs.mkdirSync(context.daemonDir, { recursive: true, mode: 0o700 });

  const existing = await tryConnectExisting(context);
  if (existing) return existing;

  const binaryPath = resolveTerminalHostBinary(options.binaryPath);
  const args = [
    "--socket",
    context.daemonSocketPath,
    "--token",
    context.daemonTokenPath,
    "--log-file",
    context.daemonLogPath,
  ];

  const child = spawn(binaryPath, args, {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: {
      ...process.env,
      ...(options.extraEnv ?? {}),
    },
  });
  child.unref();

  const deadline = Date.now() + (options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS);
  const pollMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  let lastError: unknown = null;

  while (Date.now() < deadline) {
    try {
      const client = await tryConnectExisting(context);
      if (client) return client;
    } catch (err) {
      lastError = err;
    }
    await sleep(pollMs);
  }

  throw new Error(
    `Timed out starting aidevlib-terminal-host (${binaryPath}) on ${context.daemonSocketPath}${
      lastError ? `: ${String(lastError)}` : ""
    }`
  );
}
