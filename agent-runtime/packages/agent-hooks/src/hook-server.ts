import crypto from "node:crypto";
import http from "node:http";
import type { AgentCliId, RuntimeContext } from "@aidevlib/runtime-context";
import {
  APP_TO_AGENT_CLI,
  type ProgramStatusKind,
  type ProgramStatusReport,
  type ProgramStatusState,
} from "./osc7501.js";

/** Matches Orca's `HOOK_SILENCE_BEFORE_PROGRAM_STATUS_FALLBACK_MS` (2 minutes). */
export const HOOK_SILENCE_FALLBACK_MS = 2 * 60 * 1000;

export type AgentUnifiedState =
  | "idle"
  | "working"
  | "waiting_approval"
  | "waiting_input"
  | "auth_required"
  | "rate_limited"
  | "done"
  | "error";

export interface AgentStatusRow {
  sessionId: string;
  agent: AgentCliId | string;
  state: AgentUnifiedState;
  origin: "hook" | "osc7501";
  updatedAt: number;
  hookUpdatedAt?: number;
  blockedKind?: ProgramStatusKind;
  progress?: number;
  message?: string;
  toolName?: string;
  toolInput?: unknown;
  prompt?: string;
  assistantReply?: string;
  providerSessionId?: string;
  model?: string;
  subagents?: Record<string, { state: ProgramStatusState; msg?: string }>;
}

export interface IncomingHookPayload {
  sessionId?: string;
  paneKey?: string;
  agent: AgentCliId | string;
  event: string;
  state?: AgentUnifiedState;
  message?: string;
  toolName?: string;
  toolInput?: unknown;
  prompt?: string;
  assistantReply?: string;
  providerSessionId?: string;
  model?: string;
  blockedKind?: ProgramStatusKind;
}

export interface PreToolDecision {
  decision?: "allow" | "deny";
  reason?: string;
  updatedInput?: Record<string, unknown>;
}

export type PreToolDecisionHandler = (
  payload: IncomingHookPayload
) => Promise<PreToolDecision | null> | PreToolDecision | null;

function mapProgramStatusToUnified(
  state: ProgramStatusState,
  kind?: ProgramStatusKind
): AgentUnifiedState {
  if (state === "blocked") {
    if (kind === "permission") return "waiting_approval";
    if (kind === "question") return "waiting_input";
    if (kind === "auth") return "auth_required";
    return "waiting_approval";
  }
  return state;
}

function mapHookEventToState(payload: IncomingHookPayload): AgentUnifiedState {
  if (payload.state) return payload.state;
  const ev = payload.event.toLowerCase();
  if (ev.includes("permission") || ev.includes("approval")) return "waiting_approval";
  if (ev.includes("question") || ev.includes("notification")) return "waiting_input";
  if (ev.includes("stopfailure") || ev.includes("error")) return "error";
  if (ev.includes("stop") || ev.includes("complete") || ev.includes("idle")) return "done";
  if (ev.includes("interrupt")) return "idle";
  return "working";
}

/**
 * Dual-channel Agent Status Server (Managed HTTP Hooks + OSC 7501 fallback).
 * Implements Orca's precedence rule: hooks win while active; OSC 7501 fills in
 * when hooks are absent or silent for >2 minutes, and always carries progress/subagents.
 */
export class AgentHookServer {
  private readonly context: RuntimeContext;
  private readonly authToken: string;
  private server: http.Server | null = null;
  private port: number | null = null;
  private readonly rows = new Map<string, AgentStatusRow>();
  private readonly listeners = new Set<(row: AgentStatusRow) => void>();
  private preToolHandler: PreToolDecisionHandler | null = null;

  constructor(context: RuntimeContext, authToken?: string) {
    this.context = context;
    this.authToken = authToken ?? crypto.randomBytes(24).toString("hex");
  }

  get token(): string {
    return this.authToken;
  }

  get endpointUrl(): string {
    if (this.port === null) {
      throw new Error("AgentHookServer has not been started");
    }
    return `http://127.0.0.1:${this.port}/hooks/agent`;
  }

  /** Environment variables to inject into a spawned PTY so installed hook scripts can report back. */
  getPtyHookEnv(sessionId: string): Record<string, string> {
    const base: Record<string, string> = {
      [this.context.envVar("HOOK_URL")]: this.endpointUrl,
      [this.context.envVar("HOOK_TOKEN")]: this.authToken,
      [this.context.envVar("SESSION_ID")]: sessionId,
      [this.context.envVar("PANE_KEY")]: sessionId,
      AIDEVLIB_HOOK_URL: this.endpointUrl,
      AIDEVLIB_HOOK_TOKEN: this.authToken,
      AIDEVLIB_SESSION_ID: sessionId,
      AIDEVLIB_PANE_KEY: sessionId,
    };
    return base;
  }

  setPreToolDecisionHandler(handler: PreToolDecisionHandler | null): void {
    this.preToolHandler = handler;
  }

  onStatusChange(listener: (row: AgentStatusRow) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getStatus(sessionId: string): AgentStatusRow | undefined {
    return this.rows.get(sessionId);
  }

  listStatuses(): AgentStatusRow[] {
    return Array.from(this.rows.values());
  }

  clearSession(sessionId: string): void {
    this.rows.delete(sessionId);
  }

  async start(): Promise<{ port: number; endpointUrl: string }> {
    if (this.server && this.port !== null) {
      return { port: this.port, endpointUrl: this.endpointUrl };
    }

    const server = http.createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });

    const address = server.address();
    if (!address || typeof address === "string") {
      server.close();
      throw new Error("Failed to bind loopback hook server port");
    }
    this.server = server;
    this.port = address.port;
    return { port: this.port, endpointUrl: this.endpointUrl };
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.port = null;
    if (!server) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /** Feeds an OSC 7501 report parsed from the PTY stream into the unified status store. */
  ingestProgramStatus(sessionId: string, report: ProgramStatusReport, now = Date.now()): AgentStatusRow | null {
    const prev = this.rows.get(sessionId);

    // Child/subagent record updates attach as facet without overriding root state.
    if (report.id !== null) {
      if (!prev) return null;
      const subagents = { ...(prev.subagents ?? {}) };
      if (report.state === "clear") {
        delete subagents[report.id];
      } else {
        subagents[report.id] = { state: report.state, msg: report.msg };
      }
      const next: AgentStatusRow = { ...prev, subagents, updatedAt: now };
      this.rows.set(sessionId, next);
      this.emit(next);
      return next;
    }

    if (report.state === "clear") {
      if (prev && prev.origin === "osc7501") {
        this.rows.delete(sessionId);
      }
      return null;
    }

    const mappedState = mapProgramStatusToUnified(report.state, report.kind);
    const resolvedAgent =
      (report.app && APP_TO_AGENT_CLI[report.app]) ?? report.app ?? prev?.agent ?? "unknown";

    // Orca hook-precedence rule: hooks hold authority while recently active (< 2m).
    const hookActive =
      prev?.origin === "hook" &&
      prev.hookUpdatedAt !== undefined &&
      now - prev.hookUpdatedAt < HOOK_SILENCE_FALLBACK_MS &&
      prev.state !== "done";

    if (hookActive && prev) {
      // Attach OSC 7501 facet (progress / one-line msg) without taking state authority.
      const next: AgentStatusRow = {
        ...prev,
        progress: report.progress ?? prev.progress,
        message: report.msg ?? prev.message,
        updatedAt: now,
      };
      this.rows.set(sessionId, next);
      this.emit(next);
      return next;
    }

    const next: AgentStatusRow = {
      ...(prev ?? {}),
      sessionId,
      agent: resolvedAgent,
      state: mappedState,
      origin: "osc7501",
      updatedAt: now,
      blockedKind: report.kind,
      progress: report.progress,
      message: report.msg ?? report.title ?? prev?.message,
    };
    this.rows.set(sessionId, next);
    this.emit(next);
    return next;
  }

  /** Feeds a structured hook event into the unified status store (hooks win authority). */
  ingestHookPayload(payload: IncomingHookPayload, now = Date.now()): AgentStatusRow | null {
    const sessionId = payload.sessionId || payload.paneKey;
    if (!sessionId) return null;

    const prev = this.rows.get(sessionId);
    const next: AgentStatusRow = {
      ...(prev ?? {}),
      sessionId,
      agent: payload.agent || prev?.agent || "unknown",
      state: mapHookEventToState(payload),
      origin: "hook",
      updatedAt: now,
      hookUpdatedAt: now,
      blockedKind: payload.blockedKind,
      message: payload.message ?? prev?.message,
      toolName: payload.toolName ?? prev?.toolName,
      toolInput: payload.toolInput ?? prev?.toolInput,
      prompt: payload.prompt ?? prev?.prompt,
      assistantReply: payload.assistantReply ?? prev?.assistantReply,
      providerSessionId: payload.providerSessionId ?? prev?.providerSessionId,
      model: payload.model ?? prev?.model,
    };
    this.rows.set(sessionId, next);
    this.emit(next);
    return next;
  }

  private emit(row: AgentStatusRow): void {
    for (const listener of this.listeners) {
      try {
        listener(row);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  private async handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    if (req.method !== "POST" || !req.url?.startsWith("/hooks/agent")) {
      res.writeHead(404).end();
      return;
    }
    const token = req.headers["x-aidevlib-hook-token"] || req.headers["authorization"]?.replace(/^Bearer\s+/i, "");
    if (token !== this.authToken) {
      res.writeHead(401).end();
      return;
    }

    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > 1024 * 1024) {
        res.writeHead(413).end();
        return;
      }
      chunks.push(buf);
    }

    let payload: IncomingHookPayload;
    try {
      payload = JSON.parse(Buffer.concat(chunks).toString("utf8")) as IncomingHookPayload;
    } catch {
      res.writeHead(400).end();
      return;
    }

    this.ingestHookPayload(payload);

    // Support Orca-style synchronous PreToolUse decision protocol (6s fail-open timeout).
    const wantsDecision =
      req.headers["x-aidevlib-hook-decision"] === "claude-pre-tool-use-v1" &&
      this.preToolHandler !== null;

    if (wantsDecision && this.preToolHandler) {
      try {
        const decision = await Promise.race([
          Promise.resolve(this.preToolHandler(payload)),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 6_000)),
        ]);
        if (decision && (decision.decision === "deny" || decision.updatedInput)) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              hookSpecificOutput: {
                hookEventName: "PreToolUse",
                ...(decision.decision === "deny"
                  ? { permissionDecision: "deny", permissionDecisionReason: decision.reason ?? "Denied by host" }
                  : {}),
                ...(decision.updatedInput ? { updatedInput: decision.updatedInput } : {}),
              },
            })
          );
          return;
        }
      } catch {
        // fail open
      }
    }

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end("{}");
  }
}
