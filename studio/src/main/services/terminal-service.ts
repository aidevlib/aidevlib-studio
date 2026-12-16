import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createRuntimeContext } from '@aidevlib/runtime-context'
import { ensureTerminalHost, type TerminalHostClient } from '@aidevlib/terminal-client'
import type { TerminalStreamEvent } from '../../shared/ipc-contract'

/**
 * Lazy-initialized Rust PTY terminal manager backed by our compiled `aidevlib-terminal-host`.
 * Zero startup overhead: daemon is only spawned the first time a user opens the Terminal tab.
 */
export class WorkbenchTerminalService {
  private readonly dataDir: string
  private readonly emitEvent: (event: TerminalStreamEvent) => void
  private client: TerminalHostClient | null = null
  private connectPromise: Promise<TerminalHostClient> | null = null
  private offClientEvent: (() => void) | null = null
  private readonly activeSessions = new Set<string>()

  constructor(dataDir: string, emitEvent: (event: TerminalStreamEvent) => void) {
    this.dataDir = dataDir
    this.emitEvent = emitEvent
  }

  private resolveBinaryPath(): string | undefined {
    const binName =
      process.platform === 'win32' ? 'aidevlib-terminal-host.exe' : 'aidevlib-terminal-host'
    const candidates = [
      process.env.AIDEVLIB_TERMINAL_HOST_BIN,
      process.resourcesPath ? join(process.resourcesPath, 'bin', binName) : undefined,
      resolve(__dirname, '../../resources/bin', binName),
      resolve(process.cwd(), 'resources/bin', binName),
      resolve(process.cwd(), '../agent-runtime/native/terminal-host/target/release', binName),
      resolve(__dirname, '../../../agent-runtime/native/terminal-host/target/release', binName)
    ].filter((p): p is string => Boolean(p))

    return candidates.find((p) => existsSync(p))
  }

  private async getClient(): Promise<TerminalHostClient> {
    if (this.client?.isConnected) {
      return this.client
    }
    this.connectPromise ??= (async () => {
      const context = createRuntimeContext({
        appNamespace: 'aidevlib-studio',
        dataRoot: join(this.dataDir, 'terminal-runtime')
      })
      const client = await ensureTerminalHost({
        context,
        binaryPath: this.resolveBinaryPath()
      })
      this.offClientEvent?.()
      this.offClientEvent = client.onEvent((ev) => {
        if (ev.event === 'data' && ev.sessionId) {
          const payload = ev.payload as { data?: string } | undefined
          if (typeof payload?.data === 'string') {
            this.emitEvent({ type: 'data', sessionId: ev.sessionId, data: payload.data })
          }
        } else if (ev.event === 'exit' && ev.sessionId) {
          const payload = ev.payload as { exitCode?: number | null } | undefined
          this.activeSessions.delete(ev.sessionId)
          this.emitEvent({
            type: 'exit',
            sessionId: ev.sessionId,
            exitCode: typeof payload?.exitCode === 'number' ? payload.exitCode : null
          })
        }
      })
      client.onClose(() => {
        if (this.client === client) {
          this.client = null
          this.connectPromise = null
        }
      })
      this.client = client
      return client
    })().catch((err) => {
      this.connectPromise = null
      throw err
    })
    return this.connectPromise
  }

  async createSession(input: {
    sessionId: string
    cwd: string
    cols: number
    rows: number
  }): Promise<{ ok: boolean; snapshotAnsi?: string; error?: string }> {
    try {
      const client = await this.getClient()
      const res = await client.createOrAttach({
        sessionId: input.sessionId,
        cwd: input.cwd,
        cols: Math.max(20, input.cols),
        rows: Math.max(5, input.rows)
      })
      this.activeSessions.add(input.sessionId)
      let snapshotAnsi = res.snapshot
        ? `${res.snapshot.scrollbackAnsi ?? ''}${res.snapshot.snapshotAnsi ?? ''}`
        : undefined
      if (!res.isNew && (!snapshotAnsi || snapshotAnsi.length === 0)) {
        const replay = await client.getReplayBuffer(input.sessionId).catch(() => null)
        if (replay?.data) {
          snapshotAnsi = replay.data
        }
      }
      return { ok: true, snapshotAnsi }
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      }
    }
  }

  async write(sessionId: string, data: string): Promise<void> {
    if (!this.client?.isConnected) return
    await this.client.write(sessionId, data)
  }

  async resize(sessionId: string, cols: number, rows: number): Promise<void> {
    if (!this.client?.isConnected) return
    await this.client.resize(sessionId, Math.max(20, cols), Math.max(5, rows))
  }

  async kill(sessionId: string): Promise<void> {
    this.activeSessions.delete(sessionId)
    if (!this.client?.isConnected) return
    await this.client.kill(sessionId).catch(() => {})
  }

  async clear(sessionId: string): Promise<void> {
    if (!this.client?.isConnected) return
    await this.client.clearScrollback(sessionId).catch(() => {})
  }

  async disposeAll(): Promise<void> {
    const client = this.client
    if (client?.isConnected) {
      for (const sid of this.activeSessions) {
        await client.kill(sid).catch(() => {})
      }
      await client.shutdownIfIdle().catch(() => {})
    }
    this.activeSessions.clear()
    this.offClientEvent?.()
    this.offClientEvent = null
    client?.disconnect()
    this.client = null
    this.connectPromise = null
  }
}
