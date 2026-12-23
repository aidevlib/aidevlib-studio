import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentCliId, RuntimeContext } from "@aidevlib/runtime-context";

export interface HookInstallResult {
  cli: AgentCliId;
  installed: boolean;
  configPath: string;
  scriptPath: string;
  mode: "json-hooks" | "toml-hooks" | "plugin";
}

const HOOK_EVENTS_BY_CLI: Record<AgentCliId, readonly string[]> = {
  claude: ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Notification", "Stop"],
  codex: ["UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop"],
  antigravity: ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Notification", "Stop"],
  cursor: ["beforeSubmitPrompt", "preToolUse", "postToolUse", "stop"],
  kimi: ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PermissionRequest", "Stop", "StopFailure", "Interrupt"],
  opencode: ["session.status", "tool.execute.before", "tool.execute.after", "session.idle"],
  gemini: ["BeforeTool", "AfterTool", "Notification", "SessionEnd"],
};

function getHookScriptPath(context: RuntimeContext, cli: AgentCliId): string {
  const ext = process.platform === "win32" ? ".mjs" : ".mjs";
  return path.join(context.hookScriptsDir, `${context.appNamespace}-${cli}-hook${ext}`);
}

/**
 * Generates a cross-platform (macOS + Windows) zero-dependency Node hook forwarder script.
 * Because it uses `node` + built-in `fetch`, it works identically on POSIX and Windows without
 * bash/curl quoting bugs, and fails open (`{}`) immediately when the host app is not running.
 */
function buildForwarderScript(context: RuntimeContext, cli: AgentCliId): string {
  const urlEnv = context.envVar("HOOK_URL");
  const tokenEnv = context.envVar("HOOK_TOKEN");
  const sessionEnv = context.envVar("SESSION_ID");

  return `#!/usr/bin/env node
// Managed by ${context.appNamespace} (@aidevlib/agent-hooks). Safe to delete.
const url = process.env.${urlEnv} || process.env.AIDEVLIB_HOOK_URL;
const token = process.env.${tokenEnv} || process.env.AIDEVLIB_HOOK_TOKEN;
const sessionId = process.env.${sessionEnv} || process.env.AIDEVLIB_SESSION_ID || process.env.AIDEVLIB_PANE_KEY;
if (!url || !token || !sessionId) {
  process.stdout.write("{}");
  process.exit(0);
}
const eventName = process.argv[2] || "unknown";
let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { raw += c; });
process.stdin.on("end", async () => {
  let input = {};
  try { input = raw.trim() ? JSON.parse(raw) : {}; } catch {}
  const body = {
    sessionId,
    agent: ${JSON.stringify(cli)},
    event: eventName,
    toolName: input.tool_name || input.toolName,
    toolInput: input.tool_input || input.toolInput,
    prompt: input.prompt || input.user_prompt,
    providerSessionId: input.session_id || input.sessionId,
    model: input.model,
    message: input.message || input.title,
  };
  const headers = {
    "content-type": "application/json",
    "x-aidevlib-hook-token": token,
  };
  const wantsDecision = ${JSON.stringify(cli)} === "claude" && eventName === "PreToolUse";
  if (wantsDecision) {
    headers["x-aidevlib-hook-decision"] = "claude-pre-tool-use-v1";
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), wantsDecision ? 7500 : 2500);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: ac.signal,
    });
    const text = res.ok ? await res.text() : "{}";
    process.stdout.write(text || "{}");
  } catch {
    process.stdout.write("{}");
  } finally {
    clearTimeout(timer);
  }
});
`;
}

function writeHookScript(context: RuntimeContext, cli: AgentCliId): string {
  fs.mkdirSync(context.hookScriptsDir, { recursive: true, mode: 0o700 });
  const scriptPath = getHookScriptPath(context, cli);
  fs.writeFileSync(scriptPath, buildForwarderScript(context, cli), { encoding: "utf8", mode: 0o755 });
  return scriptPath;
}

function buildHookCommand(scriptPath: string, eventName: string): string {
  const quoted = `"${scriptPath.replace(/"/g, '\\"')}"`;
  return `node ${quoted} ${eventName}`;
}

function isManagedCommand(context: RuntimeContext, cli: AgentCliId, command: unknown): boolean {
  if (typeof command !== "string") return false;
  return command.includes(`${context.appNamespace}-${cli}-hook.mjs`);
}

function getDefaultConfigPath(cli: AgentCliId, configDirOverride?: string): string {
  const home = os.homedir();
  switch (cli) {
    case "claude":
      return path.join(configDirOverride ?? path.join(home, ".claude"), "settings.json");
    case "codex":
      return path.join(configDirOverride ?? path.join(home, ".codex"), "hooks.json");
    case "antigravity":
      return path.join(
        configDirOverride ?? path.join(home, ".gemini", "antigravity"),
        "hooks.json"
      );
    case "cursor":
      return path.join(configDirOverride ?? path.join(home, ".cursor"), "hooks.json");
    case "gemini":
      return path.join(configDirOverride ?? path.join(home, ".gemini"), "settings.json");
    case "kimi":
      return path.join(configDirOverride ?? path.join(home, ".kimi"), "config.toml");
    case "opencode":
      return path.join(
        configDirOverride ?? path.join(home, ".config", "opencode"),
        "plugins",
        "aidevlib-status-hook.mjs"
      );
  }
}

function installJsonHooks(
  context: RuntimeContext,
  cli: AgentCliId,
  configPath: string,
  scriptPath: string
): void {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  let root: Record<string, unknown> = {};
  if (fs.existsSync(configPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(configPath, "utf8").replace(/^\uFEFF/, ""));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        root = parsed as Record<string, unknown>;
      }
    } catch {
      throw new Error(`Refusing to overwrite invalid JSON config at ${configPath}`);
    }
  }

  const hooksObj =
    root.hooks && typeof root.hooks === "object" && !Array.isArray(root.hooks)
      ? { ...(root.hooks as Record<string, unknown>) }
      : {};

  for (const eventName of HOOK_EVENTS_BY_CLI[cli]) {
    const existingList = Array.isArray(hooksObj[eventName])
      ? (hooksObj[eventName] as unknown[])
      : [];
    // Strip only entries owned by this appNamespace (preserves user hooks & official Orca hooks!).
    const preserved = existingList.filter((entry) => {
      if (!entry || typeof entry !== "object") return true;
      const rec = entry as Record<string, unknown>;
      if (isManagedCommand(context, cli, rec.command)) return false;
      if (Array.isArray(rec.hooks)) {
        const hasManaged = rec.hooks.some(
          (sub) =>
            sub && typeof sub === "object" && isManagedCommand(context, cli, (sub as Record<string, unknown>).command)
        );
        if (hasManaged) return false;
      }
      return true;
    });

    const cmd = buildHookCommand(scriptPath, eventName);
    if (cli === "claude" || cli === "gemini" || cli === "codex" || cli === "antigravity") {
      preserved.push({
        hooks: [{ type: "command", command: cmd, timeout: 10 }],
      });
    } else {
      preserved.push({ command: cmd });
    }
    hooksObj[eventName] = preserved;
  }

  root.hooks = hooksObj;
  fs.writeFileSync(configPath, `${JSON.stringify(root, null, 2)}\n`, "utf8");
}

function removeJsonHooks(context: RuntimeContext, cli: AgentCliId, configPath: string): void {
  if (!fs.existsSync(configPath)) return;
  const parsed = JSON.parse(fs.readFileSync(configPath, "utf8").replace(/^\uFEFF/, "")) as Record<string, unknown>;
  if (!parsed?.hooks || typeof parsed.hooks !== "object") return;
  const hooksObj = { ...(parsed.hooks as Record<string, unknown>) };

  for (const [eventName, list] of Object.entries(hooksObj)) {
    if (!Array.isArray(list)) continue;
    const next = list.filter((entry) => {
      if (!entry || typeof entry !== "object") return true;
      const rec = entry as Record<string, unknown>;
      if (isManagedCommand(context, cli, rec.command)) return false;
      if (Array.isArray(rec.hooks)) {
        return !rec.hooks.some(
          (sub) =>
            sub && typeof sub === "object" && isManagedCommand(context, cli, (sub as Record<string, unknown>).command)
        );
      }
      return true;
    });
    if (next.length === 0) delete hooksObj[eventName];
    else hooksObj[eventName] = next;
  }

  parsed.hooks = hooksObj;
  fs.writeFileSync(configPath, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
}

function installKimiTomlHooks(
  context: RuntimeContext,
  configPath: string,
  scriptPath: string
): void {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const startMarker = `# >>> ${context.appNamespace}-managed-kimi-hooks (do not edit) >>>`;
  const endMarker = `# <<< ${context.appNamespace}-managed-kimi-hooks <<<`;

  let content = fs.existsSync(configPath) ? fs.readFileSync(configPath, "utf8") : "";
  const blockRe = new RegExp(
    `\\n?${startMarker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\s\\S]*?${endMarker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\n?`,
    "g"
  );
  content = content.replace(blockRe, "\n").trimEnd();

  const tables = HOOK_EVENTS_BY_CLI.kimi
    .map(
      (eventName) =>
        `[[hooks]]\nevent = ${JSON.stringify(eventName)}\ncommand = ${JSON.stringify(buildHookCommand(scriptPath, eventName))}\ntimeout = 10`
    )
    .join("\n\n");

  const next = `${content ? `${content}\n\n` : ""}${startMarker}\n${tables}\n${endMarker}\n`;
  fs.writeFileSync(configPath, next, "utf8");
}

function removeKimiTomlHooks(context: RuntimeContext, configPath: string): void {
  if (!fs.existsSync(configPath)) return;
  const startMarker = `# >>> ${context.appNamespace}-managed-kimi-hooks (do not edit) >>>`;
  const endMarker = `# <<< ${context.appNamespace}-managed-kimi-hooks <<<`;
  const content = fs.readFileSync(configPath, "utf8");
  const blockRe = new RegExp(
    `\\n?${startMarker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\s\\S]*?${endMarker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\n?`,
    "g"
  );
  fs.writeFileSync(configPath, `${content.replace(blockRe, "\n").trimEnd()}\n`, "utf8");
}

function installOpencodePlugin(context: RuntimeContext, pluginPath: string): void {
  fs.mkdirSync(path.dirname(pluginPath), { recursive: true });
  const urlEnv = context.envVar("HOOK_URL");
  const tokenEnv = context.envVar("HOOK_TOKEN");
  const sessionEnv = context.envVar("SESSION_ID");
  const pluginSource = `// Managed by ${context.appNamespace} (@aidevlib/agent-hooks)
export default async function () {
  const url = process.env.${urlEnv} || process.env.AIDEVLIB_HOOK_URL;
  const token = process.env.${tokenEnv} || process.env.AIDEVLIB_HOOK_TOKEN;
  const sessionId = process.env.${sessionEnv} || process.env.AIDEVLIB_SESSION_ID;
  const send = async (event, extra = {}) => {
    if (!url || !token || !sessionId) return;
    try {
      await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-aidevlib-hook-token": token },
        body: JSON.stringify({ sessionId, agent: "opencode", event, ...extra }),
      });
    } catch {}
  };
  return {
    event: async ({ event }) => {
      if (event?.type) await send(event.type, { message: event?.properties?.status });
    },
  };
}
`;
  fs.writeFileSync(pluginPath, pluginSource, "utf8");
}

/**
 * Installs namespace-isolated hooks for one of the 7 supported CLIs without touching
 * user-defined hooks or official Orca hooks.
 */
export function installAgentHook(
  context: RuntimeContext,
  cli: AgentCliId,
  configDirOverride?: string
): HookInstallResult {
  const configPath = getDefaultConfigPath(cli, configDirOverride);
  if (cli === "opencode") {
    const pluginPath = path.join(
      path.dirname(configPath),
      `${context.appNamespace}-status-hook.mjs`
    );
    installOpencodePlugin(context, pluginPath);
    return { cli, installed: true, configPath: pluginPath, scriptPath: pluginPath, mode: "plugin" };
  }

  const scriptPath = writeHookScript(context, cli);
  if (cli === "kimi") {
    installKimiTomlHooks(context, configPath, scriptPath);
    return { cli, installed: true, configPath, scriptPath, mode: "toml-hooks" };
  }

  installJsonHooks(context, cli, configPath, scriptPath);
  return { cli, installed: true, configPath, scriptPath, mode: "json-hooks" };
}

export function removeAgentHook(
  context: RuntimeContext,
  cli: AgentCliId,
  configDirOverride?: string
): void {
  const configPath = getDefaultConfigPath(cli, configDirOverride);
  if (cli === "opencode") {
    const pluginPath = path.join(
      path.dirname(configPath),
      `${context.appNamespace}-status-hook.mjs`
    );
    if (fs.existsSync(pluginPath)) fs.unlinkSync(pluginPath);
    return;
  }
  if (cli === "kimi") {
    removeKimiTomlHooks(context, configPath);
  } else {
    removeJsonHooks(context, cli, configPath);
  }
  const scriptPath = getHookScriptPath(context, cli);
  if (fs.existsSync(scriptPath)) fs.unlinkSync(scriptPath);
}
