import os from "node:os";
import path from "node:path";

/** Supported local AI coding CLI identifiers across the runtime. */
export const SUPPORTED_AGENT_CLIS = [
  "claude",
  "codex",
  "antigravity",
  "gemini",
  "cursor",
  "opencode",
  "kimi",
] as const;

export type AgentCliId = (typeof SUPPORTED_AGENT_CLIS)[number];

export interface RuntimeContextOptions {
  /**
   * Application namespace used to isolate sockets, hook markers, config dirs,
   * and account profile directories from official Orca and other apps.
   * Defaults to "aidevlib". Example for CodeKanban: "codekanban".
   */
  appNamespace?: string;
  /** Override base data directory. Defaults to `~/.<appNamespace>`. */
  dataRoot?: string;
  /** Override default worktrees root. Defaults to `<dataRoot>/worktrees`. */
  worktreesRoot?: string;
}

export interface RuntimeContext {
  readonly appNamespace: string;
  readonly envPrefix: string;
  readonly dataRoot: string;
  readonly daemonDir: string;
  readonly daemonSocketPath: string;
  readonly daemonTokenPath: string;
  readonly daemonLogPath: string;
  readonly hooksDir: string;
  readonly hookScriptsDir: string;
  readonly profilesDir: string;
  readonly worktreesRoot: string;
  /** Returns an isolated profile config directory for a specific CLI account. */
  getProfileConfigDir(cli: AgentCliId, profileId: string): string;
  /** Returns the worktree base directory for a given project key. */
  getProjectWorktreesDir(projectKey: string): string;
  /** Builds a namespaced environment variable name (e.g. CODEKANBAN_PANE_KEY). */
  envVar(suffix: string): string;
}

function sanitizeNamespace(raw?: string): string {
  const cleaned = (raw ?? "aidevlib")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "aidevlib";
}

function sanitizeSegment(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, "-")
    .replace(/^\.+/, "")
    .replace(/-+/g, "-");
  if (!cleaned) {
    throw new Error(`Invalid path segment: "${raw}"`);
  }
  return cleaned;
}

/**
 * Creates a namespace-isolated runtime context so multiple apps (e.g. CodeKanban,
 * standalone Agent tools, official Orca) never collide on sockets, hooks, or profiles.
 */
export function createRuntimeContext(options: RuntimeContextOptions = {}): RuntimeContext {
  const appNamespace = sanitizeNamespace(options.appNamespace);
  const envPrefix = appNamespace.toUpperCase().replace(/[^A-Z0-9]/g, "_");
  const dataRoot = path.resolve(options.dataRoot ?? path.join(os.homedir(), `.${appNamespace}`));
  const daemonDir = path.join(dataRoot, "daemon");
  const hooksDir = path.join(dataRoot, "hooks");
  const hookScriptsDir = path.join(hooksDir, "scripts");
  const profilesDir = path.join(dataRoot, "profiles");
  const worktreesRoot = path.resolve(options.worktreesRoot ?? path.join(dataRoot, "worktrees"));

  const daemonSocketPath =
    process.platform === "win32"
      ? `\\\\.\\pipe\\${appNamespace}-terminal-host`
      : path.join(daemonDir, "terminal-host.sock");

  return {
    appNamespace,
    envPrefix,
    dataRoot,
    daemonDir,
    daemonSocketPath,
    daemonTokenPath: path.join(daemonDir, "terminal-host.token"),
    daemonLogPath: path.join(daemonDir, "terminal-host.log"),
    hooksDir,
    hookScriptsDir,
    profilesDir,
    worktreesRoot,
    getProfileConfigDir(cli: AgentCliId, profileId: string): string {
      return path.join(profilesDir, cli, sanitizeSegment(profileId));
    },
    getProjectWorktreesDir(projectKey: string): string {
      return path.join(worktreesRoot, sanitizeSegment(projectKey));
    },
    envVar(suffix: string): string {
      const normalized = suffix.replace(/^_+/, "").toUpperCase();
      return `${envPrefix}_${normalized}`;
    },
  };
}
