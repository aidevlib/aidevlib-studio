import { execFile, spawn } from 'node:child_process'
import {
  BACKGROUND_PROBE_NO_INSTALL_ENV,
  buildSpawnEnv,
  needsWindowsCmdShell
} from '@aidevlib/agent-chat-engine'

export const DEFAULT_MAX_OUTPUT_BYTES = 512 * 1024
const KEYCHAIN_TIMEOUT_MS = 3_000

export function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(100, Math.max(0, Math.round(value)))
}

export function parseUsageNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return null
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

/**
 * Normalizes epoch seconds (< 1e11), epoch milliseconds (>= 1e11), numeric strings,
 * and ISO date strings into Unix epoch ms. Returns `null` for <= 0 (e.g. 1970-01-01).
 */
export function parseEpochTimestampMs(value: unknown): number | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null
    const ms = value > 10_000_000_000 ? value : value * 1000
    return ms > 0 ? ms : null
  }
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed)
    if (!Number.isFinite(num) || num <= 0) return null
    const ms = num > 10_000_000_000 ? num : num * 1000
    return ms > 0 ? ms : null
  }
  const parsed = Date.parse(trimmed)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

export function extractSemver(raw: string): string | null {
  const match = /\b(\d+\.\d+\.\d+)\b/.exec(raw)
  return match?.[1] ?? null
}

export function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0)
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0)
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const va = pa[i] ?? 0
    const vb = pb[i] ?? 0
    if (va !== vb) return va > vb ? 1 : -1
  }
  return 0
}

export interface BoundedExecOptions {
  cwd?: string
  extraEnv?: Record<string, string>
  timeoutMs?: number
  maxOutputBytes?: number
  signal?: AbortSignal
}

export interface BoundedExecResult {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}

export function execFileBounded(
  command: string,
  args: readonly string[],
  options: BoundedExecOptions = {}
): Promise<BoundedExecResult> {
  const timeoutMs = options.timeoutMs ?? 20_000
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES

  return new Promise((resolve) => {
    if (options.signal?.aborted) {
      resolve({ code: null, stdout: '', stderr: 'Aborted', timedOut: false })
      return
    }

    const env = buildSpawnEnv({
      ...BACKGROUND_PROBE_NO_INSTALL_ENV,
      ...options.extraEnv
    })
    const child = spawn(command, [...args], {
      ...(options.cwd ? { cwd: options.cwd } : {}),
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      shell: needsWindowsCmdShell(command)
    })

    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let stdoutBytes = 0
    let stderrBytes = 0
    let settled = false
    let timedOut = false

    const finish = (code: number | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      resolve({
        code,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        timedOut
      })
    }

    const killChild = (): void => {
      try {
        child.kill('SIGTERM')
      } catch {
        // Ignore already exited
      }
    }

    const onAbort = (): void => {
      killChild()
      finish(null)
    }

    const timer = setTimeout(() => {
      timedOut = true
      killChild()
      finish(null)
    }, timeoutMs)
    timer.unref?.()

    options.signal?.addEventListener('abort', onAbort, { once: true })

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdoutBytes >= maxOutputBytes) return
      const remaining = maxOutputBytes - stdoutBytes
      const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk
      stdoutChunks.push(slice)
      stdoutBytes += slice.length
    })

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBytes >= maxOutputBytes) return
      const remaining = maxOutputBytes - stderrBytes
      const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk
      stderrChunks.push(slice)
      stderrBytes += slice.length
    })

    child.on('error', (err) => {
      if (stderrBytes < maxOutputBytes) {
        stderrChunks.push(Buffer.from(err.message, 'utf8'))
      }
      finish(null)
    })

    child.on('close', (code) => {
      finish(code)
    })
  })
}

export async function readMacKeychainPassword(
  service: string,
  account: string
): Promise<string | null> {
  if (process.platform !== 'darwin') return null
  return new Promise((resolve) => {
    let settled = false
    let child: ReturnType<typeof execFile> | undefined

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try {
        child?.kill()
      } catch {
        // Ignore
      }
      resolve(null)
    }, KEYCHAIN_TIMEOUT_MS)
    timer.unref?.()

    try {
      child = execFile(
        'security',
        ['find-generic-password', '-s', service, '-a', account, '-w'],
        { timeout: KEYCHAIN_TIMEOUT_MS },
        (error, stdout) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          if (error) {
            resolve(null)
            return
          }
          const trimmed = String(stdout ?? '').trim()
          resolve(trimmed || null)
        }
      )
    } catch {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        resolve(null)
      }
    }
  })
}

export async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 10_000
): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort(new Error(`Request timed out after ${timeoutMs}ms`))
  }, timeoutMs)
  timer.unref?.()

  const callerSignal = init.signal
  const onCallerAbort = (): void => {
    controller.abort(callerSignal?.reason)
  }
  if (callerSignal) {
    if (callerSignal.aborted) {
      clearTimeout(timer)
      controller.abort(callerSignal.reason)
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true })
    }
  }

  try {
    return await globalThis.fetch(url, {
      ...init,
      signal: controller.signal
    })
  } finally {
    clearTimeout(timer)
    callerSignal?.removeEventListener('abort', onCallerAbort)
  }
}
