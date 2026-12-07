import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { runProcess } from "@aidevlib/process-host";
import { SUPPORTED_AGENT_CLIS, type AgentCliId } from "@aidevlib/runtime-context";

export interface AgentCliSpec {
  id: AgentCliId;
  displayName: string;
  commands: readonly string[];
  versionArgs: readonly string[];
  loginCommand: string;
  supportsOsc7501: boolean;
  configEnvVar?: string;
}

export const AGENT_CLI_SPECS: Record<AgentCliId, AgentCliSpec> = {
  claude: {
    id: "claude",
    displayName: "Claude Code",
    commands: ["claude"],
    versionArgs: ["--version"],
    loginCommand: "claude",
    supportsOsc7501: true,
    configEnvVar: "CLAUDE_CONFIG_DIR",
  },
  codex: {
    id: "codex",
    displayName: "Codex CLI",
    commands: ["codex"],
    versionArgs: ["--version"],
    loginCommand: "codex login",
    supportsOsc7501: true,
    configEnvVar: "CODEX_HOME",
  },
  antigravity: {
    id: "antigravity",
    displayName: "Antigravity (agy)",
    commands: ["agy"],
    versionArgs: ["--version"],
    loginCommand: "agy login",
    supportsOsc7501: false,
    configEnvVar: "AGY_HOME",
  },
  gemini: {
    id: "gemini",
    displayName: "Gemini CLI",
    commands: ["gemini"],
    versionArgs: ["--version"],
    loginCommand: "gemini",
    supportsOsc7501: false,
    configEnvVar: "GEMINI_CLI_HOME",
  },
  cursor: {
    id: "cursor",
    displayName: "Cursor Agent",
    commands: ["cursor-agent", "agent"],
    versionArgs: ["--version"],
    loginCommand: "cursor-agent login",
    supportsOsc7501: false,
    configEnvVar: "CURSOR_CONFIG_DIR",
  },
  opencode: {
    id: "opencode",
    displayName: "OpenCode",
    commands: ["opencode"],
    versionArgs: ["--version"],
    loginCommand: "opencode auth login",
    supportsOsc7501: false,
    configEnvVar: "OPENCODE_CONFIG_DIR",
  },
  kimi: {
    id: "kimi",
    displayName: "Kimi Code",
    commands: ["kimi"],
    versionArgs: ["--version"],
    loginCommand: "kimi login",
    supportsOsc7501: true,
    configEnvVar: "KIMI_CODE_HOME",
  },
};

export interface DetectedAgentCli {
  id: AgentCliId;
  displayName: string;
  installed: boolean;
  resolvedPath: string | null;
  version: string | null;
  supportsOsc7501: boolean;
}

let cachedLoginShellPath: string | null | undefined = undefined;

export function sampleLoginShellPath(): string {
  if (process.platform === "win32") return process.env.PATH ?? "";
  if (cachedLoginShellPath !== undefined) return cachedLoginShellPath ?? "";
  try {
    const shell = process.env.SHELL || "/bin/zsh";
    cachedLoginShellPath = execFileSync(shell, ["-lc", 'printf "%s" "$PATH"'], {
      encoding: "utf8",
      timeout: 2_500,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    cachedLoginShellPath = "";
  }
  return cachedLoginShellPath || process.env.PATH || "";
}

function extraSearchDirs(): string[] {
  const home = os.homedir();
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming");
    const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    return [
      path.join(localAppData, "agy", "bin"),
      path.join(localAppData, "Programs", "Antigravity", "bin"),
      path.join(home, ".local", "bin"),
      path.join(appData, "npm"),
      path.join(localAppData, "pnpm"),
      path.join(home, ".volta", "bin"),
      path.join(home, "scoop", "shims"),
    ];
  }
  return [
    path.join(home, ".local", "bin"),
    path.join(home, ".opencode", "bin"),
    path.join(home, ".volta", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
}

export function resolveAgentBinary(cli: AgentCliId, customPath?: string): string | null {
  if (customPath && fs.existsSync(customPath)) return customPath;
  const spec = AGENT_CLI_SPECS[cli];
  const sep = process.platform === "win32" ? ";" : ":";
  const pathDirs = [
    ...sampleLoginShellPath().split(sep),
    ...(process.env.PATH ?? "").split(sep),
    ...extraSearchDirs(),
  ].filter(Boolean);
  const seen = new Set<string>();
  const exts = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];

  for (const dir of pathDirs) {
    if (seen.has(dir)) continue;
    seen.add(dir);
    for (const cmd of spec.commands) {
      for (const ext of exts) {
        const candidate = path.join(dir, `${cmd}${ext}`);
        try {
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            return candidate;
          }
        } catch {
          // ignore unreadable dir
        }
      }
    }
  }
  return null;
}

export async function detectAgentCli(cli: AgentCliId, customPath?: string): Promise<DetectedAgentCli> {
  const spec = AGENT_CLI_SPECS[cli];
  const resolvedPath = resolveAgentBinary(cli, customPath);
  if (!resolvedPath) {
    return {
      id: cli,
      displayName: spec.displayName,
      installed: false,
      resolvedPath: null,
      version: null,
      supportsOsc7501: spec.supportsOsc7501,
    };
  }

  let version: string | null = null;
  try {
    const res = await runProcess({
      program: resolvedPath,
      args: [...spec.versionArgs],
      timeoutMs: 4_000,
      maxOutputBytes: 16 * 1024,
    });
    const firstLine = (res.stdout || res.stderr).trim().split(/\r?\n/)[0]?.trim();
    if (firstLine) version = firstLine;
  } catch {
    // binary exists but version probe timed out
  }

  return {
    id: cli,
    displayName: spec.displayName,
    installed: true,
    resolvedPath,
    version,
    supportsOsc7501: spec.supportsOsc7501,
  };
}

export async function detectAllAgentClis(
  customPaths?: Partial<Record<AgentCliId, string>>
): Promise<DetectedAgentCli[]> {
  return Promise.all(
    SUPPORTED_AGENT_CLIS.map((cli) => detectAgentCli(cli, customPaths?.[cli]))
  );
}
