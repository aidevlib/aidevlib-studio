/**
 * Protocol contract matching native/terminal-host (Rust aidevlib-terminal-host, protocol v67).
 * Preserves Orca's exact binary-v1 stream framing and RPC payload shapes.
 */

export const TERMINAL_HOST_PROTOCOL_VERSION = 67;
export const BINARY_STREAM_FRAMING = "binary-v1" as const;
export const MAX_FRAME_BYTES = 16 * 1024 * 1024;
export const DAEMON_EXIT_ENDPOINT_OCCUPIED = 20;

export type StreamFraming = "ndjson" | typeof BINARY_STREAM_FRAMING;

export interface DaemonEndpointIdentity {
  pid: number;
  startedAtMs: number;
  launchNonce: string;
  entryPath?: string;
  appVersion?: string;
  spawnerExecPath?: string;
}

export interface HelloMessage {
  type: "hello";
  version: number;
  token: string;
  clientId: string;
  role: "control" | "stream";
  streamFraming?: StreamFraming;
}

export interface HelloResponse {
  type: "hello";
  ok: boolean;
  error?: string;
  retryable?: boolean;
  daemonIdentity?: DaemonEndpointIdentity;
  streamFraming?: StreamFraming;
  visibleProjectionSnapshots?: boolean;
  resizeModel?: string;
}

export interface TerminalModes {
  bracketedPaste: boolean;
  mouseTracking: boolean;
  mouseTrackingMode?: string;
  sgrMouseMode?: boolean;
  sgrMousePixelsMode?: boolean;
  applicationCursor: boolean;
  alternateScreen: boolean;
  kittyKeyboardFlags: number;
  modifyOtherKeys?: number;
}

export interface TerminalOscLinkRange {
  row: number;
  startCol: number;
  endCol: number;
  uri: string;
}

export interface TerminalSnapshot {
  snapshotAnsi: string;
  pendingEscapeTailAnsi?: string;
  scrollbackAnsi: string;
  oscLinks?: TerminalOscLinkRange[];
  rehydrateSequences: string;
  frameRestoreAnsi?: string;
  cwd: string | null;
  modes: TerminalModes;
  cols: number;
  rows: number;
  scrollbackLines: number;
  lastTitle?: string;
  outputSequence?: number;
}

export interface TerminalReplayBuffer {
  data: string;
  bytes: number;
  truncated: boolean;
}

export interface SessionInfo {
  sessionId: string;
  incarnationId: string;
  state: "created" | "spawning" | "running" | "exiting" | "exited";
  shellState: "pending" | "ready" | "timed_out" | "unsupported";
  isAlive: boolean;
  paneKey?: string;
  wslDistro: string | null;
  pid: number | null;
  cwd: string | null;
  cols: number;
  rows: number;
  createdAt: number;
  foregroundProcess?: string;
  agentSessionOwners: unknown[];
}

export interface CreateOrAttachOptions {
  sessionId: string;
  cols: number;
  rows: number;
  cwd?: string;
  env?: Record<string, string>;
  envToDelete?: string[];
  command?: string;
  attachOnly?: boolean;
  shellOverride?: string;
  terminalShellArgs?: string[];
  terminalWindowsWslDistro?: string | null;
  terminalWindowsPowerShellImplementation?: string;
  launchAgent?: string;
  historySeed?: string;
  cancelAfterMs?: number;
}

export interface CreateOrAttachResult {
  isNew: boolean;
  snapshot: TerminalSnapshot | null;
  pid: number | null;
  shellState: string;
  historySeeded?: boolean;
  launchAgent?: string;
  launchNote?: string | null;
  wslDistro?: string | null;
}

export interface DaemonDataEvent {
  type: "event";
  event: "data";
  sessionId: string;
  payload: {
    data: string;
    seq?: number;
    rawLength?: number;
    sequenceChars?: number;
  };
}

export interface DaemonExitEvent {
  type: "event";
  event: "exit";
  sessionId: string;
  payload: {
    exitCode?: number | null;
    signal?: number | string | null;
  };
}

export interface DaemonGenericEvent {
  type: "event";
  event: string;
  sessionId?: string;
  payload?: Record<string, unknown>;
}

export type DaemonEvent = DaemonDataEvent | DaemonExitEvent | DaemonGenericEvent;
