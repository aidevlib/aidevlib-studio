/**
 * Ported faithfully from Orca's `daemon-stream-binary-framing.ts`.
 * Wire format:
 * - [kind: u8][bodyLen: u32 BE][body]
 * - kind === 1 (EVENT_FRAME): UTF-8 JSON DaemonEvent
 * - kind === 2 (DATA_FRAME): [metaLen: u16 BE][meta JSON][raw UTF-8 PTY data bytes]
 */
import { MAX_FRAME_BYTES, type DaemonEvent } from "./protocol.js";

const EVENT_FRAME = 1;
const DATA_FRAME = 2;
const FRAME_HEADER_BYTES = 5;
const DATA_META_LENGTH_BYTES = 2;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeDataFrame(body: Buffer): DaemonEvent | null {
  if (body.length < DATA_META_LENGTH_BYTES) return null;
  const metaEnd = DATA_META_LENGTH_BYTES + body.readUInt16BE(0);
  if (metaEnd > body.length) return null;
  const meta: unknown = JSON.parse(body.toString("utf8", DATA_META_LENGTH_BYTES, metaEnd));
  if (!isRecord(meta) || !isRecord(meta.payload)) return null;
  if (meta.event === "data") {
    meta.payload.data = body.toString("utf8", metaEnd);
    return meta as unknown as DaemonEvent;
  }
  return null;
}

export interface BinaryStreamFrameReader {
  feed(chunk: Buffer): void;
}

export function createBinaryStreamFrameReader(
  onEvent: (event: DaemonEvent) => void,
  onFatal: (error: Error) => void,
  maxFrameBytes = MAX_FRAME_BYTES
): BinaryStreamFrameReader {
  let chunks: Buffer[] = [];
  let bufferedBytes = 0;
  let failed = false;

  const contiguousHead = (bytes: number): Buffer => {
    if (chunks[0].length < bytes) {
      chunks = [Buffer.concat(chunks, bufferedBytes)];
    }
    return chunks[0];
  };

  const consume = (head: Buffer, bytes: number): void => {
    if (head.length === bytes) {
      chunks.shift();
    } else {
      chunks[0] = head.subarray(bytes);
    }
    bufferedBytes -= bytes;
  };

  const ownPendingHead = (): void => {
    const head = chunks[0];
    if (
      head &&
      head.buffer.byteLength > Buffer.poolSize &&
      head.length * 2 < head.buffer.byteLength
    ) {
      chunks[0] = Buffer.from(head);
    }
  };

  const deliver = (kind: number, body: Buffer): void => {
    let event: unknown;
    try {
      event = kind === DATA_FRAME ? decodeDataFrame(body) : JSON.parse(body.toString("utf8"));
    } catch {
      return;
    }
    if (isRecord(event) && event.type === "event") {
      onEvent(event as unknown as DaemonEvent);
    }
  };

  return {
    feed(chunk: Buffer) {
      if (failed || chunk.length === 0) return;
      chunks.push(chunk);
      bufferedBytes += chunk.length;
      while (bufferedBytes >= FRAME_HEADER_BYTES) {
        const header = contiguousHead(FRAME_HEADER_BYTES);
        const kind = header[0];
        const bodyBytes = header.readUInt32BE(1);
        if ((kind !== EVENT_FRAME && kind !== DATA_FRAME) || bodyBytes > maxFrameBytes) {
          failed = true;
          chunks = [];
          bufferedBytes = 0;
          onFatal(new Error(`Invalid daemon stream frame (kind ${kind}, ${bodyBytes} bytes)`));
          return;
        }
        const frameBytes = FRAME_HEADER_BYTES + bodyBytes;
        if (bufferedBytes < frameBytes) break;
        const head = contiguousHead(frameBytes);
        const body = head.subarray(FRAME_HEADER_BYTES, frameBytes);
        consume(head, frameBytes);
        deliver(kind, body);
      }
      ownPendingHead();
    },
  };
}
