const ELECTRON_IPC_PREFIX_RE = /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/

/** Strips Electron's `Error invoking remote method '...': Error: ` wrapper for user-facing messages. */
export function formatIpcError(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : ''
  const cleaned = raw.replace(ELECTRON_IPC_PREFIX_RE, '').trim()
  return cleaned || fallback
}
