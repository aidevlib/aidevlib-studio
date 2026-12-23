import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createRuntimeContext } from "@aidevlib/runtime-context";
import {
  AgentHookServer,
  createProgramStatusOscScanner,
  installAgentHook,
  parseProgramStatusBody,
  PROGRAM_STATUS_QUERY_REPLY,
  removeAgentHook,
} from "./index.js";

describe("OSC 7501 protocol & dual-channel precedence", () => {
  it("parses query probes and base64-encoded status reports across split chunks", () => {
    const scanner = createProgramStatusOscScanner();
    const encodedMsg = Buffer.from("approve Write: src/app.ts", "utf8").toString("base64");
    const stream = `hello \x1b]7501;?\x1b\\ mid \x1b]7501;state=blocked:kind=permission:app=claude-code:msg=${encodedMsg}\x07 tail`;

    // Split mid-escape to prove chunk carry works
    const e1 = scanner(stream.slice(0, 12));
    const e2 = scanner(stream.slice(12));
    const all = [...e1, ...e2];

    expect(all).toHaveLength(2);
    expect(all[0]).toMatchObject({ type: "query" });
    expect(all[1]).toMatchObject({
      type: "report",
      report: {
        id: null,
        state: "blocked",
        kind: "permission",
        app: "claude-code",
        msg: "approve Write: src/app.ts",
      },
    });
    expect(PROGRAM_STATUS_QUERY_REPLY).toContain("states=idle,working,done,blocked,error");
  });

  it("enforces hook authority over OSC 7501 until silence threshold", () => {
    const ctx = createRuntimeContext({ appNamespace: "test-hooks" });
    const server = new AgentHookServer(ctx, "secret");
    const t0 = 1_000_000;

    server.ingestHookPayload({ sessionId: "s1", agent: "claude", event: "PreToolUse", toolName: "Edit" }, t0);
    expect(server.getStatus("s1")?.state).toBe("working");
    expect(server.getStatus("s1")?.origin).toBe("hook");

    // 10s later, OSC 7501 tries to set idle — hook retains state authority, OSC msg rides as facet
    const report = parseProgramStatusBody("state=idle:app=claude-code:progress=50");
    expect(report?.type).toBe("report");
    if (report?.type === "report") {
      server.ingestProgramStatus("s1", report.report, t0 + 10_000);
    }
    expect(server.getStatus("s1")?.state).toBe("working");
    expect(server.getStatus("s1")?.origin).toBe("hook");

    // 3 minutes later (> 2m silence), OSC 7501 takes over
    const blocked = parseProgramStatusBody("state=blocked:kind=permission:app=claude-code");
    if (blocked?.type === "report") {
      server.ingestProgramStatus("s1", blocked.report, t0 + 180_000);
    }
    expect(server.getStatus("s1")?.state).toBe("waiting_approval");
    expect(server.getStatus("s1")?.origin).toBe("osc7501");
  });

  it("installs and removes JSON hooks cleanly when config starts with a UTF-8 BOM", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-hooks-bom-"));
    try {
      const settingsPath = path.join(tmpDir, "settings.json");
      fs.writeFileSync(settingsPath, `\uFEFF${JSON.stringify({ model: "opus", hooks: {} })}`, "utf8");
      const ctx = createRuntimeContext({ appNamespace: "test-hooks-bom", homeDir: tmpDir });
      installAgentHook(ctx, "claude", tmpDir);
      const installed = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as {
        model: string;
        hooks: Record<string, unknown[]>;
      };
      expect(installed.model).toBe("opus");
      expect(Object.keys(installed.hooks).length).toBeGreaterThan(0);

      fs.writeFileSync(settingsPath, `\uFEFF${fs.readFileSync(settingsPath, "utf8")}`, "utf8");
      removeAgentHook(ctx, "claude", tmpDir);
      const removed = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as {
        model: string;
      };
      expect(removed.model).toBe("opus");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
