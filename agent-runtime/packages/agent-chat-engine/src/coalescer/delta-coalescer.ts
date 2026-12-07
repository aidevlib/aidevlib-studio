// Adapted from Orca's agent-session-delta-coalescer.ts (MIT).
// Coalesces high-frequency token deltas into 60ms snapshots with O(1) chunked appends
// and flushes all buffered text before lifecycle barriers (tool calls, approvals, turn completion).

export const DELTA_COALESCE_MS = 60
export const STREAMED_TEXT_MAX_BYTES = 16 * 1024 * 1024
export const STREAMED_TEXT_TOTAL_MAX_BYTES = 32 * 1024 * 1024
export const MAX_COALESCED_STREAMS = 256
export const STREAMED_TEXT_TRUNCATION_MARKER = '\n\n[output truncated at 16 MB limit]'
const APPENDS_PER_COPY = 64

export interface DeltaSnapshot {
  text: string
  observedBytes: number
  truncated: boolean
}

export interface DeltaCoalescerDeps {
  emit: (key: string, text: string, snapshot: DeltaSnapshot) => unknown
  onEvict?: (key: string, text: string, snapshot: DeltaSnapshot) => unknown
  windowMs?: number
  maxRetainedBytes?: number
  maxTotalRetainedBytes?: number
  maxStreams?: number
  schedule?: (run: () => void, ms: number) => () => void
}

export interface DeltaCoalescer {
  append: (key: string, delta: string) => boolean
  flush: (key: string) => boolean
  flushAll: () => boolean
  forget: (key: string) => void
  snapshot: (key: string) => DeltaSnapshot | null
  has: (key: string) => boolean
  dispose: () => void
}

interface StreamBuffer {
  chunks: string[]
  retainedBytes: number
  observedBytes: number
  truncated: boolean
  dirty: boolean
  unemitted: boolean
  links: number
}

function defaultSchedule(run: () => void, ms: number): () => void {
  const timer = setTimeout(run, ms)
  timer.unref?.()
  return () => clearTimeout(timer)
}

function sliceToUtf8ByteLimit(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || text.length === 0) {
    return ''
  }
  const totalBytes = Buffer.byteLength(text, 'utf8')
  if (totalBytes <= maxBytes) {
    return text
  }
  // Binary search on UTF-16 code unit index, avoiding splitting surrogate pairs.
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1
    if (Buffer.byteLength(text.slice(0, mid), 'utf8') <= maxBytes) {
      lo = mid
    } else {
      hi = mid - 1
    }
  }
  if (lo > 0) {
    const code = text.charCodeAt(lo - 1)
    if (code >= 0xd800 && code <= 0xdbff) {
      lo -= 1
    }
  }
  return text.slice(0, lo)
}

export function createDeltaCoalescer(deps: DeltaCoalescerDeps): DeltaCoalescer {
  const windowMs = deps.windowMs ?? DELTA_COALESCE_MS
  const schedule = deps.schedule ?? defaultSchedule
  const maxRetainedBytes = deps.maxRetainedBytes ?? STREAMED_TEXT_MAX_BYTES
  const maxTotalRetainedBytes = deps.maxTotalRetainedBytes ?? STREAMED_TEXT_TOTAL_MAX_BYTES
  const maxStreams = Math.max(1, deps.maxStreams ?? MAX_COALESCED_STREAMS)

  const streams = new Map<string, StreamBuffer>()
  let totalRetainedBytes = 0
  let cancelTimer: (() => void) | null = null

  const joinChunks = (stream: StreamBuffer): string => {
    if (stream.chunks.length === 0) {
      return ''
    }
    if (stream.chunks.length === 1) {
      return stream.chunks[0] ?? ''
    }
    const flat = stream.chunks.join('')
    stream.links = (stream.links + 1) % APPENDS_PER_COPY
    stream.chunks = [flat]
    return flat
  }

  const emitStream = (
    key: string,
    stream: StreamBuffer,
    target: DeltaCoalescerDeps['emit']
  ): boolean => {
    const text = joinChunks(stream)
    const result = target(key, text, {
      text,
      observedBytes: stream.observedBytes,
      truncated: stream.truncated
    })
    if (result === false) {
      return false
    }
    stream.dirty = false
    stream.unemitted = false
    return true
  }

  const flushKey = (key: string): boolean => {
    const stream = streams.get(key)
    if (!stream?.dirty) {
      return true
    }
    return emitStream(key, stream, deps.emit)
  }

  const flushAll = (): boolean => {
    if (cancelTimer) {
      cancelTimer()
      cancelTimer = null
    }
    let ok = true
    for (const key of streams.keys()) {
      if (!flushKey(key)) {
        ok = false
      }
    }
    return ok
  }

  const scheduleFlush = (): void => {
    cancelTimer ??= schedule(() => {
      cancelTimer = null
      flushAll()
    }, windowMs)
  }

  const evictOldestIfNeeded = (incomingKey: string): boolean => {
    if (streams.has(incomingKey) || streams.size < maxStreams) {
      return true
    }
    const oldestKey = streams.keys().next().value
    if (oldestKey === undefined) {
      return true
    }
    const oldest = streams.get(oldestKey)
    if (oldest && (oldest.dirty || oldest.unemitted)) {
      const ok = emitStream(oldestKey, oldest, deps.onEvict ?? deps.emit)
      if (!ok) {
        return false
      }
    }
    if (oldest) {
      totalRetainedBytes -= oldest.retainedBytes
    }
    streams.delete(oldestKey)
    return true
  }

  const append = (key: string, delta: string): boolean => {
    if (delta.length === 0) {
      return true
    }
    if (!evictOldestIfNeeded(key)) {
      return false
    }
    let stream = streams.get(key)
    if (!stream) {
      stream = {
        chunks: [],
        retainedBytes: 0,
        observedBytes: 0,
        truncated: false,
        dirty: false,
        unemitted: false,
        links: 0
      }
      streams.set(key, stream)
    }

    const deltaBytes = Buffer.byteLength(delta, 'utf8')
    stream.observedBytes += deltaBytes

    if (!stream.truncated) {
      const remainingKeyBytes = Math.max(0, maxRetainedBytes - stream.retainedBytes)
      const remainingTotalBytes = Math.max(0, maxTotalRetainedBytes - totalRetainedBytes)
      const allowedBytes = Math.min(remainingKeyBytes, remainingTotalBytes)

      if (deltaBytes <= allowedBytes) {
        stream.chunks.push(delta)
        stream.retainedBytes += deltaBytes
        totalRetainedBytes += deltaBytes
      } else {
        const markerBytes = Buffer.byteLength(STREAMED_TEXT_TRUNCATION_MARKER, 'utf8')
        const prefixBudget = Math.max(0, allowedBytes - markerBytes)
        const prefix = sliceToUtf8ByteLimit(delta, prefixBudget)
        if (prefix.length > 0) {
          const prefixBytes = Buffer.byteLength(prefix, 'utf8')
          stream.chunks.push(prefix)
          stream.retainedBytes += prefixBytes
          totalRetainedBytes += prefixBytes
        }
        stream.chunks.push(STREAMED_TEXT_TRUNCATION_MARKER)
        stream.retainedBytes += markerBytes
        totalRetainedBytes += markerBytes
        stream.truncated = true
      }

      if (stream.chunks.length >= APPENDS_PER_COPY) {
        stream.chunks = [stream.chunks.join('')]
      }
    }

    stream.dirty = true
    stream.unemitted = true
    scheduleFlush()
    return true
  }

  const forget = (key: string): void => {
    const stream = streams.get(key)
    if (stream) {
      totalRetainedBytes -= stream.retainedBytes
      streams.delete(key)
    }
  }

  const snapshot = (key: string): DeltaSnapshot | null => {
    const stream = streams.get(key)
    if (!stream) {
      return null
    }
    return {
      text: joinChunks(stream),
      observedBytes: stream.observedBytes,
      truncated: stream.truncated
    }
  }

  const dispose = (): void => {
    if (cancelTimer) {
      cancelTimer()
      cancelTimer = null
    }
    streams.clear()
    totalRetainedBytes = 0
  }

  return {
    append,
    flush: flushKey,
    flushAll,
    forget,
    snapshot,
    has: (key) => streams.has(key),
    dispose
  }
}
