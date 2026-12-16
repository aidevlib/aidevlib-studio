import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import { createBinaryStreamFrameReader } from "./binary-framing.js";
import {
  BINARY_STREAM_FRAMING,
  MAX_FRAME_BYTES,
  TERMINAL_HOST_PROTOCOL_VERSION,
  type CreateOrAttachOptions,
  type CreateOrAttachResult,
  type DaemonEndpointIdentity,
  type DaemonEvent,
  type HelloMessage,
  type HelloResponse,
  type SessionInfo,
  type StreamFraming,
  type TerminalReplayBuffer,
  type TerminalSnapshot,
} from "./protocol.js";

export interface TerminalHostClientOptions {
  socketPath: string;
  tokenPath: string;
  clientId?: string;
  connectTimeoutMs?: number;
  requestTimeoutMs?: number;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

function connectSocket(socketPath: string, timeoutMs: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(socketPath);
    const timer = setTimeout(() => {
      cleanup();
      socket.destroy();
      reject(new Error(`Timed out connecting to terminal-host socket: ${socketPath}`));
    }, timeoutMs);

    const cleanup = () => {
      clearTimeout(timer);
      socket.off("connect", onConnect);
      socket.off("error", onError);
    };
    const onConnect = () => {
      cleanup();
      resolve(socket);
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    socket.on("connect", onConnect);
    socket.on("error", onError);
  });
}

function sendHello(
  socket: net.Socket,
  hello: HelloMessage,
  timeoutMs: number
): Promise<{ response: HelloResponse; remainder: Buffer }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bufferedBytes = 0;
    let settled = false;

    const timer = setTimeout(() => {
      finish(new Error(`Timed out waiting for terminal-host hello (${hello.role})`));
    }, timeoutMs);

    const cleanup = () => {
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
    };

    const finish = (err?: Error, value?: { response: HelloResponse; remainder: Buffer }) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err || !value) {
        reject(err ?? new Error("Invalid terminal-host hello response"));
        return;
      }
      resolve(value);
    };

    const onData = (chunk: Buffer) => {
      const nl = chunk.indexOf(0x0a);
      const total = bufferedBytes + (nl === -1 ? chunk.length : nl);
      if (total > MAX_FRAME_BYTES) {
        socket.destroy();
        finish(new Error("Hello line exceeds maximum frame bytes"));
        return;
      }
      if (nl === -1) {
        chunks.push(chunk);
        bufferedBytes = total;
        return;
      }
      socket.pause();
      chunks.push(chunk.subarray(0, nl));
      const line = Buffer.concat(chunks, total).toString("utf8");
      const remainder = chunk.subarray(nl + 1);
      try {
        const parsed = JSON.parse(line) as HelloResponse;
        if (!parsed.ok) {
          finish(new Error(parsed.error || "terminal-host rejected hello handshake"));
          return;
        }
        finish(undefined, { response: parsed, remainder });
      } catch (err) {
        finish(err instanceof Error ? err : new Error(String(err)));
      }
    };

    const onError = (err: Error) => finish(err);
    const onClose = () => finish(new Error("Socket closed during terminal-host hello"));

    socket.on("data", onData);
    socket.on("error", onError);
    socket.on("close", onClose);
    socket.write(`${JSON.stringify(hello)}\n`, "utf8");
  });
}

export class TerminalHostClient {
  private readonly socketPath: string;
  private readonly tokenPath: string;
  private readonly clientId: string;
  private readonly connectTimeoutMs: number;
  private readonly requestTimeoutMs: number;

  private controlSocket: net.Socket | null = null;
  private streamSocket: net.Socket | null = null;
  private identity: DaemonEndpointIdentity | null = null;
  private streamFraming: StreamFraming = "ndjson";
  private rpcSeq = 0;
  private pending = new Map<string, PendingRpc>();
  private eventListeners = new Set<(event: DaemonEvent) => void>();
  private closeListeners = new Set<() => void>();
  private controlLineBuffer = "";
  private streamLineBuffer = "";

  constructor(options: TerminalHostClientOptions) {
    this.socketPath = options.socketPath;
    this.tokenPath = options.tokenPath;
    this.clientId = options.clientId ?? `ck-${crypto.randomUUID()}`;
    this.connectTimeoutMs = options.connectTimeoutMs ?? 5_000;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 15_000;
  }

  get isConnected(): boolean {
    return this.controlSocket !== null && !this.controlSocket.destroyed;
  }

  get daemonIdentity(): DaemonEndpointIdentity | null {
    return this.identity;
  }

  get negotiatedFraming(): StreamFraming {
    return this.streamFraming;
  }

  onEvent(listener: (event: DaemonEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onClose(listener: () => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  async connect(): Promise<void> {
    if (this.isConnected) return;
    const token = fs.readFileSync(this.tokenPath, "utf8").trim();
    if (!token) {
      throw new Error(`Empty terminal-host auth token at ${this.tokenPath}`);
    }

    const control = await connectSocket(this.socketPath, this.connectTimeoutMs);
    let stream: net.Socket | null = null;
    try {
      const controlHello = await sendHello(
        control,
        {
          type: "hello",
          version: TERMINAL_HOST_PROTOCOL_VERSION,
          token,
          clientId: this.clientId,
          role: "control",
        },
        this.connectTimeoutMs
      );
      this.identity = controlHello.response.daemonIdentity ?? null;

      stream = await connectSocket(this.socketPath, this.connectTimeoutMs);
      const streamHello = await sendHello(
        stream,
        {
          type: "hello",
          version: TERMINAL_HOST_PROTOCOL_VERSION,
          token,
          clientId: this.clientId,
          role: "stream",
          streamFraming: BINARY_STREAM_FRAMING,
        },
        this.connectTimeoutMs
      );

      this.streamFraming =
        streamHello.response.streamFraming === BINARY_STREAM_FRAMING
          ? BINARY_STREAM_FRAMING
          : "ndjson";

      this.controlSocket = control;
      this.streamSocket = stream;

      this.armControlSocket(control, controlHello.remainder);
      this.armStreamSocket(stream, streamHello.remainder);
    } catch (err) {
      control.destroy();
      stream?.destroy();
      throw err;
    }
  }

  disconnect(): void {
    const control = this.controlSocket;
    const stream = this.streamSocket;
    this.controlSocket = null;
    this.streamSocket = null;
    this.rejectAllPending(new Error("TerminalHostClient disconnected"));
    control?.destroy();
    stream?.destroy();
  }

  async ping(): Promise<{ pong: boolean }> {
    return this.request("ping", {});
  }

  async createOrAttach(options: CreateOrAttachOptions): Promise<CreateOrAttachResult> {
    return this.request("createOrAttach", options);
  }

  async write(sessionId: string, data: string): Promise<void> {
    await this.request("write", { sessionId, data });
  }

  async resize(sessionId: string, cols: number, rows: number): Promise<void> {
    await this.request("resize", { sessionId, cols, rows });
  }

  async pausePty(sessionId: string): Promise<void> {
    await this.request("pausePty", { sessionId });
  }

  async resumePty(sessionId: string): Promise<void> {
    await this.request("resumePty", { sessionId });
  }

  async setSessionBackground(sessionId: string, backgrounded: boolean): Promise<void> {
    await this.request("setSessionBackground", { sessionId, backgrounded });
  }

  async kill(sessionId: string): Promise<void> {
    await this.request("kill", { sessionId });
  }

  async signal(sessionId: string, signal: string): Promise<void> {
    await this.request("signal", { sessionId, signal });
  }

  async detach(sessionId: string): Promise<void> {
    await this.request("detach", { sessionId });
  }

  async listSessions(): Promise<SessionInfo[]> {
    const result = await this.request<{ sessions?: SessionInfo[] } | SessionInfo[]>(
      "listSessions",
      {}
    );
    return Array.isArray(result) ? result : (result.sessions ?? []);
  }

  async getSnapshot(sessionId: string): Promise<TerminalSnapshot> {
    return this.request("getSnapshot", { sessionId });
  }

  async getReplayBuffer(sessionId: string): Promise<TerminalReplayBuffer> {
    return this.request("getReplayBuffer", { sessionId });
  }

  async clearScrollback(sessionId: string): Promise<void> {
    await this.request("clearScrollback", { sessionId });
  }

  async shutdown(): Promise<void> {
    await this.request("shutdown", {});
  }

  async shutdownIfIdle(): Promise<{ shutdown: boolean }> {
    return this.request("shutdownIfIdle", {});
  }

  request<T = unknown>(type: string, payload: unknown, timeoutMs = this.requestTimeoutMs): Promise<T> {
    const socket = this.controlSocket;
    if (!socket || socket.destroyed) {
      return Promise.reject(new Error(`TerminalHostClient is not connected (request: ${type})`));
    }
    const id = `req_${++this.rpcSeq}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`terminal-host RPC timeout (${type}, id=${id})`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });
      socket.write(`${JSON.stringify({ id, type, payload })}\n`, "utf8");
    });
  }

  private armControlSocket(socket: net.Socket, remainder: Buffer): void {
    const handleChunk = (chunk: Buffer) => {
      this.controlLineBuffer += chunk.toString("utf8");
      let nl = this.controlLineBuffer.indexOf("\n");
      while (nl !== -1) {
        const line = this.controlLineBuffer.slice(0, nl).trim();
        this.controlLineBuffer = this.controlLineBuffer.slice(nl + 1);
        if (line) this.handleRpcResponse(line);
        nl = this.controlLineBuffer.indexOf("\n");
      }
    };

    socket.on("data", handleChunk);
    socket.on("error", () => this.handleDisconnect());
    socket.on("close", () => this.handleDisconnect());
    if (remainder.length > 0) handleChunk(remainder);
    socket.resume();
  }

  private armStreamSocket(socket: net.Socket, remainder: Buffer): void {
    const emitEvent = (event: DaemonEvent) => {
      for (const listener of this.eventListeners) {
        try {
          listener(event);
        } catch {
          // isolate subscriber exceptions
        }
      }
    };

    if (this.streamFraming === BINARY_STREAM_FRAMING) {
      const reader = createBinaryStreamFrameReader(emitEvent, () => this.handleDisconnect());
      socket.on("data", (chunk: Buffer) => reader.feed(chunk));
      socket.on("error", () => this.handleDisconnect());
      socket.on("close", () => this.handleDisconnect());
      if (remainder.length > 0) reader.feed(remainder);
      socket.resume();
      return;
    }

    const handleNdjson = (chunk: Buffer) => {
      this.streamLineBuffer += chunk.toString("utf8");
      let nl = this.streamLineBuffer.indexOf("\n");
      while (nl !== -1) {
        const line = this.streamLineBuffer.slice(0, nl).trim();
        this.streamLineBuffer = this.streamLineBuffer.slice(nl + 1);
        if (line) {
          try {
            const parsed = JSON.parse(line) as DaemonEvent;
            if (parsed.type === "event") emitEvent(parsed);
          } catch {
            // drop malformed stream line
          }
        }
        nl = this.streamLineBuffer.indexOf("\n");
      }
    };

    socket.on("data", handleNdjson);
    socket.on("error", () => this.handleDisconnect());
    socket.on("close", () => this.handleDisconnect());
    if (remainder.length > 0) handleNdjson(remainder);
    socket.resume();
  }

  private handleRpcResponse(line: string): void {
    let parsed: { id?: string; ok?: boolean; payload?: unknown; error?: string };
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    if (!parsed.id) return;
    const entry = this.pending.get(parsed.id);
    if (!entry) return;
    this.pending.delete(parsed.id);
    clearTimeout(entry.timer);
    if (parsed.ok) {
      entry.resolve(parsed.payload);
    } else {
      entry.reject(new Error(parsed.error || "terminal-host RPC failed"));
    }
  }

  private handleDisconnect(): void {
    if (!this.controlSocket && !this.streamSocket) return;
    this.disconnect();
    for (const listener of this.closeListeners) {
      try {
        listener();
      } catch {
        // isolate subscriber exceptions
      }
    }
  }

  private rejectAllPending(err: Error): void {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
  }
}
