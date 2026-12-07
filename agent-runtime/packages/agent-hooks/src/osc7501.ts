/**
 * Program Status Protocol (OSC 7501) parser and stateful stream scanner.
 * Faithfully extracted from Orca `src/shared/program-status/{protocol,osc-scanner}.ts`.
 */

export const PROGRAM_STATUS_OSC_PREFIX = "\x1b]7501;";
export const PROGRAM_STATUS_RUNTIME_CAPABILITY = "terminal.program-status.v1" as const;

const PROGRAM_STATUS_STATES = ["idle", "working", "done", "blocked", "error"] as const;
export type ProgramStatusState = (typeof PROGRAM_STATUS_STATES)[number];

const PROGRAM_STATUS_KINDS = ["permission", "question", "auth"] as const;
export type ProgramStatusKind = (typeof PROGRAM_STATUS_KINDS)[number];

export const PROGRAM_STATUS_QUERY_REPLY = `${PROGRAM_STATUS_OSC_PREFIX}?:states=${PROGRAM_STATUS_STATES.join(",")}:kinds=${PROGRAM_STATUS_KINDS.join(",")}\x1b\\`;

export const PROGRAM_STATUS_MAX_BODY_BYTES = 4087;
const MAX_KEY_BYTES = 16;
const MAX_MSG_ENCODED = 2732;
const MAX_MSG_DECODED = 2048;
const MAX_TITLE_ENCODED = 256;
const MAX_TITLE_DECODED = 192;
const MAX_ID_LENGTH = 128;
const MAX_ID_DEPTH = 8;
const MAX_APP_BYTES = 32;

export type ProgramStatusReport = {
  id: string | null;
  state: ProgramStatusState | "clear";
  kind?: ProgramStatusKind;
  progress?: number;
  app?: string;
  title?: string;
  msg?: string;
};

export type ProgramStatusMessage =
  | { type: "query" }
  | { type: "report"; report: ProgramStatusReport };

export type ProgramStatusStreamEvent =
  | (ProgramStatusMessage & { offset: number })
  | { type: "prompt-start"; offset: number }
  | { type: "full-reset"; offset: number };

const KEY_RE = /^[a-z]+$/;
const VALUE_RE = /^[A-Za-z0-9_.,+/=-]*$/;
const SEGMENT_RE = /^[A-Za-z0-9_.+-]{1,32}$/;
const APP_RE = /^[A-Za-z0-9_.+-]+$/;
const PROGRESS_RE = /^0*(\d{1,3})$/;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function isUtf8ByteLengthWithinLimit(value: string, maxBytes: number): boolean {
  return Buffer.byteLength(value, "utf8") <= maxBytes;
}

/** Avoids V8 sliced-string memory retention on large PTY chunks. */
function ownRetainedString(value: string): string {
  return value.length === 0 ? "" : Buffer.from(value, "utf8").toString("utf8");
}

export function isProgramStatusState(value: unknown): value is ProgramStatusState {
  return PROGRAM_STATUS_STATES.some((s) => s === value);
}

export function isProgramStatusKind(value: unknown): value is ProgramStatusKind {
  return PROGRAM_STATUS_KINDS.some((k) => k === value);
}

export function isTurnScopedProgramStatusKind(kind: ProgramStatusKind | undefined): boolean {
  return kind === "permission" || kind === "question";
}

export function programStatusStateCarriesProgress(state: ProgramStatusState | "clear"): boolean {
  return state === "working" || state === "blocked";
}

export function isProgramStatusQueryBody(body: string): boolean {
  return body.trim() === "?";
}

function isValidId(id: string): boolean {
  if (id.length > MAX_ID_LENGTH) return false;
  const segments = id.split("/");
  return segments.length <= MAX_ID_DEPTH && segments.every((s) => SEGMENT_RE.test(s));
}

function decodeText(encoded: string, maxDecoded: number): string | null {
  if (!BASE64_RE.test(encoded)) return null;
  const unpadded = encoded.replace(/=+$/, "");
  if (unpadded.length % 4 === 1) return null;
  let binary: string;
  try {
    binary = atob(unpadded + "=".repeat((4 - (unpadded.length % 4)) % 4));
  } catch {
    return null;
  }
  if (binary.length > maxDecoded) return null;
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  let text: string;
  try {
    text = utf8Decoder.decode(bytes);
  } catch {
    return null;
  }
  return CONTROL_RE.test(text) ? null : text;
}

export function parseProgramStatusBody(body: string): ProgramStatusMessage | null {
  if (!isUtf8ByteLengthWithinLimit(body, PROGRAM_STATUS_MAX_BODY_BYTES)) return null;
  if (isProgramStatusQueryBody(body)) return { type: "query" };

  const pairs = new Map<string, string>();
  const texts: Partial<Record<"msg" | "title", string>> = {};
  for (const pair of body.split(":")) {
    const equals = pair.indexOf("=");
    if (equals === -1) continue;
    const key = pair.slice(0, equals).trim();
    const value = pair.slice(equals + 1).trim();
    if (
      !isUtf8ByteLengthWithinLimit(key, MAX_KEY_BYTES) ||
      (key === "app" && !isUtf8ByteLengthWithinLimit(value, MAX_APP_BYTES)) ||
      (key === "msg" && !isUtf8ByteLengthWithinLimit(value, MAX_MSG_ENCODED)) ||
      (key === "title" && !isUtf8ByteLengthWithinLimit(value, MAX_TITLE_ENCODED)) ||
      (key === "id" && !isValidId(value))
    ) {
      return null;
    }
    if (!KEY_RE.test(key) || !VALUE_RE.test(value)) continue;
    if (key === "msg" || key === "title") {
      const text = decodeText(value, key === "msg" ? MAX_MSG_DECODED : MAX_TITLE_DECODED);
      if (text === null) return null;
      texts[key] = text;
      continue;
    }
    pairs.set(key, value);
  }

  const state = pairs.get("state");
  if (state === undefined || (state !== "clear" && !isProgramStatusState(state))) return null;

  const report: ProgramStatusReport = { id: pairs.get("id") ?? null, state };
  const kind = pairs.get("kind");
  if (state === "blocked" && kind !== undefined && isProgramStatusKind(kind)) {
    report.kind = kind;
  }
  const progressDigits = PROGRESS_RE.exec(pairs.get("progress") ?? "")?.[1];
  if (programStatusStateCarriesProgress(state) && progressDigits !== undefined) {
    const value = Number.parseInt(progressDigits, 10);
    if (value <= 100) report.progress = value;
  }
  const app = pairs.get("app");
  if (app !== undefined && APP_RE.test(app)) report.app = app;
  if (texts.msg) report.msg = texts.msg;
  if (texts.title) report.title = texts.title;
  return { type: "report", report };
}

const PROMPT_START_MARKER = "\x1b]133;A";
const FULL_RESET_MARKER = "\x1bc";
const MARKERS = [PROGRAM_STATUS_OSC_PREFIX, PROMPT_START_MARKER, FULL_RESET_MARKER] as const;
const MAX_BODY_LENGTH = PROGRAM_STATUS_MAX_BODY_BYTES;
const MAX_PROMPT_START_OPTIONS_LENGTH = 512;

function markerPrefixCarry(data: string): string {
  const lastEsc = data.lastIndexOf("\x1b");
  if (lastEsc === -1 || data.length - lastEsc >= PROGRAM_STATUS_OSC_PREFIX.length) return "";
  const suffix = data.slice(lastEsc);
  return MARKERS.some((m) => m.length > suffix.length && m.startsWith(suffix)) ? suffix : "";
}

type OscFrameEnd = { index: number; length: number; aborted?: true };

function findOscTerminator(data: string, from: number, limit: number): OscFrameEnd | null {
  const end = Math.min(limit, data.length);
  for (let index = from; index < end; index++) {
    const code = data.charCodeAt(index);
    if (code === 0x07) return { index, length: 1 };
    if (code === 0x18 || code === 0x1a) return { index, length: 1, aborted: true };
    if (code === 0x1b && index + 1 < data.length) {
      return { index, length: data.charCodeAt(index + 1) === 0x5c ? 2 : 0 };
    }
  }
  return null;
}

/** Stateful OSC 7501 scanner for one PTY stream. */
export function createProgramStatusOscScanner(): (data: string) => ProgramStatusStreamEvent[] {
  let pending = "";

  return (data) => {
    if (pending.length === 0 && !data.includes("\x1b")) return [];
    if (
      pending.length === 0 &&
      !data.includes(PROGRAM_STATUS_OSC_PREFIX) &&
      !data.includes(PROMPT_START_MARKER) &&
      !data.includes(FULL_RESET_MARKER)
    ) {
      pending = markerPrefixCarry(data);
      return [];
    }

    const carried = pending.length;
    const combined = pending + data;
    pending = "";
    const events: ProgramStatusStreamEvent[] = [];
    const offsetOf = (end: number): number => Math.max(0, end - carried);
    let cursor = 0;

    while (cursor < combined.length) {
      const esc = combined.indexOf("\x1b", cursor);
      if (esc === -1) break;

      if (combined.startsWith(FULL_RESET_MARKER, esc)) {
        cursor = esc + FULL_RESET_MARKER.length;
        events.push({ type: "full-reset", offset: offsetOf(cursor) });
        continue;
      }

      if (combined.startsWith(PROMPT_START_MARKER, esc)) {
        const afterMark = esc + PROMPT_START_MARKER.length;
        const next = combined.charCodeAt(afterMark);
        const isPromptStart = next === 0x07 || next === 0x1b || next === 0x3b;
        const terminator = isPromptStart
          ? findOscTerminator(combined, afterMark, afterMark + MAX_PROMPT_START_OPTIONS_LENGTH)
          : null;
        if (terminator !== null) {
          cursor = terminator.index + terminator.length;
          if (!terminator.aborted) {
            events.push({ type: "prompt-start", offset: offsetOf(cursor) });
          }
          continue;
        }
        if (
          (Number.isNaN(next) || isPromptStart) &&
          combined.length - afterMark < MAX_PROMPT_START_OPTIONS_LENGTH
        ) {
          pending = ownRetainedString(combined.slice(esc));
          break;
        }
        cursor = afterMark;
        continue;
      }

      if (!combined.startsWith(PROGRAM_STATUS_OSC_PREFIX, esc)) {
        if (combined.length - esc < PROGRAM_STATUS_OSC_PREFIX.length) {
          pending = markerPrefixCarry(combined.slice(esc));
          if (pending.length > 0) break;
        }
        cursor = esc + 1;
        continue;
      }

      const bodyStart = esc + PROGRAM_STATUS_OSC_PREFIX.length;
      const terminator = findOscTerminator(combined, bodyStart, bodyStart + MAX_BODY_LENGTH + 1);
      if (terminator === null) {
        const retainable = MAX_BODY_LENGTH + (combined.endsWith("\x1b") ? 1 : 0);
        if (combined.length - bodyStart <= retainable) {
          pending = ownRetainedString(combined.slice(esc));
          break;
        }
        cursor = bodyStart;
        continue;
      }

      cursor = terminator.index + terminator.length;
      const message = terminator.aborted
        ? null
        : parseProgramStatusBody(combined.slice(bodyStart, terminator.index));
      if (message) {
        events.push({ ...message, offset: offsetOf(cursor) });
      }
    }

    return events;
  };
}

/** Maps OSC 7501 `app=` values to our canonical AgentCliId. */
export const APP_TO_AGENT_CLI: Record<string, string> = {
  "claude-code": "claude",
  claude: "claude",
  codex: "codex",
  "kimi-code": "kimi",
  kimi: "kimi",
  antigravity: "antigravity",
  agy: "antigravity",
  cursor: "cursor",
  opencode: "opencode",
  gemini: "gemini",
};
