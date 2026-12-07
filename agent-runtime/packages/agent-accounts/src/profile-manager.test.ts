import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createRuntimeContext } from "@aidevlib/runtime-context";
import { AccountProfileManager, JsonFileAccountStorage } from "./index.js";

describe("AccountProfileManager", () => {
  it("preserves System Default Keychain identity and isolates extra profiles", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "aidevlib-accounts-"));
    const ctx = createRuntimeContext({ appNamespace: "codekanban-test", dataRoot: tmpRoot });
    const manager = new AccountProfileManager(ctx, new JsonFileAccountStorage(ctx));

    // System default must NOT set CLAUDE_CONFIG_DIR
    const sysEnv = await manager.buildLaunchEnvironment("claude");
    expect(sysEnv.profile.isSystemDefault).toBe(true);
    expect(sysEnv.env.CLAUDE_CONFIG_DIR).toBeUndefined();

    // Extra profile gets isolated configDir under dataRoot/profiles/claude/<id>
    const backup = await manager.createIsolatedProfile({
      cli: "claude",
      label: "Claude Max Backup",
    });
    const backupEnv = await manager.buildLaunchEnvironment("claude", backup.id);
    expect(backupEnv.env.CLAUDE_CONFIG_DIR).toBe(backup.configDir);
    expect(backup.configDir?.startsWith(ctx.profilesDir)).toBe(true);

    // Rate-limiting system default automatically fails over to backup profile
    await manager.markRateLimited(sysEnv.profile.id, 60_000);
    const failover = await manager.pickAvailableProfile("claude", sysEnv.profile.id);
    expect(failover.id).toBe(backup.id);

    // Antigravity isolated profile scrubs sign-in selectors
    const agyProfile = await manager.createIsolatedProfile({
      cli: "antigravity",
      label: "Agy Work",
    });
    const agyEnv = await manager.buildLaunchEnvironment("antigravity", agyProfile.id, {
      AGY_ACCOUNT: "personal",
      AGY_ADC_AUTH: "1",
      PATH: "/usr/bin",
    });
    expect(agyEnv.envToDelete).toContain("AGY_ACCOUNT");
    expect(agyEnv.envToDelete).toContain("AGY_ADC_AUTH");

    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });
});
