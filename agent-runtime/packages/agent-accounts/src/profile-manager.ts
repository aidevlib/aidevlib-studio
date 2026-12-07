import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AgentCliId, RuntimeContext } from "@aidevlib/runtime-context";
import { AGENT_CLI_SPECS } from "./cli-registry.js";

export type AccountAuthState = "unknown" | "authenticated" | "unauthenticated" | "rate_limited";

export interface AgentAccountProfile {
  id: string;
  cli: AgentCliId;
  label: string;
  /** True for the user's native system default installation (preserves native Keychain identity). */
  isSystemDefault: boolean;
  /** Isolated config directory for non-system-default profiles. */
  configDir?: string;
  defaultModel?: string;
  authState: AccountAuthState;
  subscriptionLabel?: string;
  /** Epoch ms until which this profile is known to be rate-limited. */
  rateLimitedUntil?: number;
  createdAt: number;
  updatedAt: number;
}

export interface LaunchEnvironmentPatch {
  env: Record<string, string>;
  envToDelete: string[];
  profile: AgentAccountProfile;
}

export interface AccountStorageAdapter {
  listProfiles(): Promise<AgentAccountProfile[]> | AgentAccountProfile[];
  saveProfiles(profiles: AgentAccountProfile[]): Promise<void> | void;
}

/** Simple JSON file storage adapter for standalone / CLI use; host apps can inject SQLite. */
export class JsonFileAccountStorage implements AccountStorageAdapter {
  private readonly filePath: string;

  constructor(context: RuntimeContext, fileName = "agent-profiles.json") {
    this.filePath = path.join(context.dataRoot, fileName);
  }

  listProfiles(): AgentAccountProfile[] {
    if (!fs.existsSync(this.filePath)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
      return Array.isArray(parsed) ? (parsed as AgentAccountProfile[]) : [];
    } catch {
      return [];
    }
  }

  saveProfiles(profiles: AgentAccountProfile[]): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(this.filePath, `${JSON.stringify(profiles, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
  }
}

const AGY_SIGN_IN_SELECTOR_RE = /^(?:AGY_ADC_AUTH|AGY_ACCOUNT|AGY_LLM_GATEWAY_.*)$/i;

/**
 * Multi-subscription profile manager preserving Orca's Keychain-safe routing invariants:
 * - System-default Claude/Codex profiles NEVER inject CLAUDE_CONFIG_DIR / CODEX_HOME
 *   (injecting them alters Claude's macOS Keychain service hash).
 * - Extra profiles get an isolated directory under `~/.<appNamespace>/profiles/<cli>/<id>`.
 * - Antigravity isolated profiles scrub `AGY_ADC_AUTH` / `AGY_ACCOUNT` / `AGY_LLM_GATEWAY_*`.
 */
export class AccountProfileManager {
  constructor(
    private readonly context: RuntimeContext,
    private readonly storage: AccountStorageAdapter
  ) {}

  async listProfiles(cli?: AgentCliId): Promise<AgentAccountProfile[]> {
    const all = await this.storage.listProfiles();
    return cli ? all.filter((p) => p.cli === cli) : all;
  }

  async ensureSystemDefaultProfile(cli: AgentCliId): Promise<AgentAccountProfile> {
    const all = await this.storage.listProfiles();
    const existing = all.find((p) => p.cli === cli && p.isSystemDefault);
    if (existing) return existing;

    const now = Date.now();
    const created: AgentAccountProfile = {
      id: `${cli}-system-default`,
      cli,
      label: `${AGENT_CLI_SPECS[cli].displayName} (System Default)`,
      isSystemDefault: true,
      authState: "unknown",
      createdAt: now,
      updatedAt: now,
    };
    await this.storage.saveProfiles([...all, created]);
    return created;
  }

  async createIsolatedProfile(input: {
    cli: AgentCliId;
    label: string;
    defaultModel?: string;
    subscriptionLabel?: string;
  }): Promise<AgentAccountProfile> {
    const all = await this.storage.listProfiles();
    const id = `${input.cli}-${crypto.randomUUID().slice(0, 8)}`;
    const configDir = this.context.getProfileConfigDir(input.cli, id);
    fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });

    const now = Date.now();
    const profile: AgentAccountProfile = {
      id,
      cli: input.cli,
      label: input.label.trim() || `${AGENT_CLI_SPECS[input.cli].displayName} Profile`,
      isSystemDefault: false,
      configDir,
      defaultModel: input.defaultModel,
      subscriptionLabel: input.subscriptionLabel,
      authState: "unauthenticated",
      createdAt: now,
      updatedAt: now,
    };
    await this.storage.saveProfiles([...all, profile]);
    return profile;
  }

  async markRateLimited(profileId: string, retryAfterMs: number): Promise<void> {
    const all = await this.storage.listProfiles();
    const now = Date.now();
    const next = all.map((p) =>
      p.id === profileId
        ? {
            ...p,
            authState: "rate_limited" as const,
            rateLimitedUntil: now + Math.max(1_000, retryAfterMs),
            updatedAt: now,
          }
        : p
    );
    await this.storage.saveProfiles(next);
  }

  /** Picks the first non-rate-limited profile for a CLI (for automatic/one-click failover). */
  async pickAvailableProfile(
    cli: AgentCliId,
    preferredProfileId?: string,
    now = Date.now()
  ): Promise<AgentAccountProfile> {
    await this.ensureSystemDefaultProfile(cli);
    const profiles = await this.listProfiles(cli);

    const isAvailable = (p: AgentAccountProfile) =>
      p.rateLimitedUntil === undefined || p.rateLimitedUntil <= now;

    if (preferredProfileId) {
      const preferred = profiles.find((p) => p.id === preferredProfileId);
      if (preferred && isAvailable(preferred)) return preferred;
    }

    const available = profiles.find(isAvailable);
    return available ?? profiles[0];
  }

  /**
   * Produces `{ env, envToDelete }` to pass straight into `TerminalHostClient.createOrAttach()`.
   */
  async buildLaunchEnvironment(
    cli: AgentCliId,
    profileId?: string,
    inheritedEnv: NodeJS.ProcessEnv = process.env
  ): Promise<LaunchEnvironmentPatch> {
    const profile = await this.pickAvailableProfile(cli, profileId);
    const spec = AGENT_CLI_SPECS[cli];
    const env: Record<string, string> = {};
    const envToDelete: string[] = [];

    if (profile.isSystemDefault) {
      // Preserve native Keychain / Credential Manager identity: do NOT inject override config dir.
      return { env, envToDelete, profile };
    }

    if (profile.configDir) {
      fs.mkdirSync(profile.configDir, { recursive: true, mode: 0o700 });
      if (spec.configEnvVar) {
        env[spec.configEnvVar] = profile.configDir;
      }
      if (cli === "opencode") {
        env.XDG_CONFIG_HOME = profile.configDir;
      }
    }

    if (cli === "antigravity") {
      // Faithfully mirrors Orca's `scrubAgyOrcaHomeEnvironment`.
      for (const key of Object.keys(inheritedEnv)) {
        if (AGY_SIGN_IN_SELECTOR_RE.test(key)) {
          envToDelete.push(key);
        }
      }
    }

    return { env, envToDelete, profile };
  }

  getInteractiveLoginCommand(cli: AgentCliId): string {
    return AGENT_CLI_SPECS[cli].loginCommand;
  }
}
