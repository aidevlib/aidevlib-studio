import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRuntimeContext } from "../packages/runtime-context/dist/index.js";
import { ensureTerminalHost } from "../packages/terminal-client/dist/index.js";
import {
  AgentHookServer,
  createProgramStatusOscScanner,
} from "../packages/agent-hooks/dist/index.js";
import { detectAllAgentClis } from "../packages/agent-accounts/dist/index.js";

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "aidevlib-smoke-"));
  const ctx = createRuntimeContext({ appNamespace: "aidevlib-smoke", dataRoot: tmpRoot });
  const hookServer = new AgentHookServer(ctx);
  const { endpointUrl } = await hookServer.start();
  console.log(`[1/4] HookServer listening at ${endpointUrl}`);

  const client = await ensureTerminalHost({ context: ctx });
  console.log(
    `[2/4] Connected to Rust aidevlib-terminal-host (pid=${client.daemonIdentity?.pid}, framing=${client.negotiatedFraming})`
  );

  const sessionId = "smoke-session-1";
  const scanner = createProgramStatusOscScanner();
  let capturedOutput = "";

  const donePromise = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out waiting for PTY output & OSC 7501")), 10_000);
    client.onEvent((event) => {
      if (event.sessionId !== sessionId) return;
      if (event.event === "data" && typeof event.payload?.data === "string") {
        capturedOutput += event.payload.data;
        for (const item of scanner(event.payload.data)) {
          if (item.type === "report") {
            hookServer.ingestProgramStatus(sessionId, item.report);
          }
        }
        const status = hookServer.getStatus(sessionId);
        if (capturedOutput.includes("AIDEVLIB_PTY_OK") && status?.state === "done") {
          clearTimeout(timer);
          resolve();
        }
      }
    });
  });

  const msgB64 = Buffer.from("Smoke completed", "utf8").toString("base64");
  const cmd =
    process.platform === "win32"
      ? `echo AIDEVLIB_PTY_OK`
      : `printf 'AIDEVLIB_PTY_OK\\n\\033]7501;state=done:app=claude-code:msg=${msgB64}\\007'`;

  const created = await client.createOrAttach({
    sessionId,
    cols: 100,
    rows: 30,
    cwd: tmpRoot,
    env: hookServer.getPtyHookEnv(sessionId),
    command: cmd,
  });

  if (!created.isNew) {
    throw new Error("Expected newly created PTY session");
  }

  await donePromise;
  const finalStatus = hookServer.getStatus(sessionId);
  console.log(
    `[3/4] Live Rust PTY -> binary-v1 -> OSC 7501 verified:`,
    JSON.stringify({ state: finalStatus?.state, agent: finalStatus?.agent, msg: finalStatus?.message })
  );

  const detected = await detectAllAgentClis();
  console.log(
    `[4/4] Local CLI probe summary:`,
    detected.map((d) => `${d.id}=${d.installed ? d.version || "installed" : "not-found"}`).join(", ")
  );

  await client.kill(sessionId).catch(() => {});
  await client.shutdown().catch(() => {});
  client.disconnect();
  await hookServer.stop();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  console.log("ALL SMOKE CHECKS PASSED");
}

main().catch((err) => {
  console.error("SMOKE CHECK FAILED:", err);
  process.exit(1);
});
