import type { Readable, Writable } from 'node:stream'

const MAX_LINE_BYTES = 16 * 1024 * 1024

export class JsonRpcError extends Error {
  readonly code: number
  readonly data?: unknown

  constructor(code: number, message: string, data?: unknown) {
    super(message)
    this.name = 'JsonRpcError'
    this.code = code
    this.data = data
  }
}

export interface JsonRpcPeerHandlers {
  onNotification?: (method: string, params: unknown) => void
  onRequest?: (method: string, params: unknown) => Promise<unknown> | unknown
  onOtherLine?: (line: string) => void
  onClose?: (error?: Error) => void
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer?: ReturnType<typeof setTimeout>
}

/**
 * Bidirectional newline-delimited JSON-RPC 2.0 peer over stdio streams.
 * Adapted from Orca's acp-json-rpc-peer.ts with bounded line buffers and clean shutdown.
 */
export class AcpJsonRpcPeer {
  private readonly input: Readable
  private readonly output: Writable
  private readonly handlers: JsonRpcPeerHandlers
  private nextId = 1
  private readonly pending = new Map<string, PendingRequest>()
  private buffer = ''
  private _closed = false

  constructor(input: Readable, output: Writable, handlers: JsonRpcPeerHandlers = {}) {
    this.input = input
    this.output = output
    this.handlers = handlers

    this.input.setEncoding('utf8')
    this.input.on('data', this.handleData)
    this.input.on('end', () => this.close(new Error('JSON-RPC stream ended')))
    this.input.on('error', (err) => this.close(err))
    this.output.on('error', (err) => this.close(err))
  }

  get closed(): boolean {
    return this._closed
  }

  request<T = unknown>(
    method: string,
    params?: unknown,
    timeoutMs: number | null = 30_000
  ): Promise<T> {
    if (this._closed) {
      return Promise.reject(new Error(`JSON-RPC peer is closed (cannot call ${method})`))
    }
    const id = this.nextId++
    const key = String(id)

    return new Promise<T>((resolve, reject) => {
      const entry: PendingRequest = {
        resolve: resolve as (v: unknown) => void,
        reject
      }
      if (timeoutMs !== null && timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          this.pending.delete(key)
          reject(new Error(`JSON-RPC request "${method}" timed out after ${timeoutMs}ms`))
        }, timeoutMs)
        entry.timer.unref?.()
      }
      this.pending.set(key, entry)
      this.writeMessage({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) })
    })
  }

  notify(method: string, params?: unknown): void {
    if (this._closed) {
      return
    }
    this.writeMessage({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) })
  }

  close(error?: Error): void {
    if (this._closed) {
      return
    }
    this._closed = true
    this.input.off('data', this.handleData)
    const reason = error ?? new Error('JSON-RPC peer closed')
    for (const [key, entry] of this.pending) {
      if (entry.timer) {
        clearTimeout(entry.timer)
      }
      entry.reject(reason)
      this.pending.delete(key)
    }
    this.handlers.onClose?.(error)
  }

  private writeMessage(payload: Record<string, unknown>): void {
    if (this._closed || !this.output.writable) {
      return
    }
    try {
      this.output.write(`${JSON.stringify(payload)}\n`)
    } catch (err) {
      this.close(err instanceof Error ? err : new Error(String(err)))
    }
  }

  private readonly handleData = (chunk: string): void => {
    this.buffer += chunk
    if (Buffer.byteLength(this.buffer, 'utf8') > MAX_LINE_BYTES) {
      this.buffer = ''
      this.close(new Error(`JSON-RPC frame exceeded ${MAX_LINE_BYTES} bytes`))
      return
    }
    let newlineIndex = this.buffer.indexOf('\n')
    while (newlineIndex !== -1) {
      const rawLine = this.buffer.slice(0, newlineIndex).replace(/\r$/, '')
      this.buffer = this.buffer.slice(newlineIndex + 1)
      if (rawLine.trim().length > 0) {
        this.processLine(rawLine)
      }
      newlineIndex = this.buffer.indexOf('\n')
    }
  }

  private processLine(line: string): void {
    let message: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(line)
      if (typeof parsed !== 'object' || parsed === null) {
        this.handlers.onOtherLine?.(line)
        return
      }
      message = parsed as Record<string, unknown>
    } catch {
      this.handlers.onOtherLine?.(line)
      return
    }

    const hasId = message.id !== undefined && message.id !== null
    const hasMethod = typeof message.method === 'string'

    // Response to our outgoing request
    if (hasId && !hasMethod) {
      const key = String(message.id)
      const entry = this.pending.get(key)
      if (!entry) {
        return
      }
      this.pending.delete(key)
      if (entry.timer) {
        clearTimeout(entry.timer)
      }
      if (message.error && typeof message.error === 'object') {
        const errObj = message.error as { code?: number; message?: string; data?: unknown }
        entry.reject(
          new JsonRpcError(
            typeof errObj.code === 'number' ? errObj.code : -32000,
            typeof errObj.message === 'string' ? errObj.message : 'JSON-RPC error',
            errObj.data
          )
        )
      } else {
        entry.resolve(message.result)
      }
      return
    }

    // Incoming request from server (e.g. session/request_permission)
    if (hasId && hasMethod) {
      const id = message.id as string | number
      const method = message.method as string
      void this.handleIncomingRequest(id, method, message.params)
      return
    }

    // Notification from server (e.g. session/update)
    if (hasMethod) {
      this.handlers.onNotification?.(message.method as string, message.params)
    }
  }

  private async handleIncomingRequest(
    id: string | number,
    method: string,
    params: unknown
  ): Promise<void> {
    if (!this.handlers.onRequest) {
      this.writeMessage({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not handled: ${method}` }
      })
      return
    }
    try {
      const result = await this.handlers.onRequest(method, params)
      this.writeMessage({ jsonrpc: '2.0', id, result: result ?? null })
    } catch (err) {
      const code = err instanceof JsonRpcError ? err.code : -32000
      const message = err instanceof Error ? err.message : String(err)
      this.writeMessage({ jsonrpc: '2.0', id, error: { code, message } })
    }
  }
}
