import { useRef, useSyncExternalStore } from 'react'

/**
 * Per-key external store (adapted from Orca's keyed-entity-store.ts).
 * Updating one streaming item wakes ONLY the component subscribed to that key,
 * preventing full-tree re-renders at 60ms streaming cadence.
 */
export class KeyedEntityStore<T> {
  private readonly values = new Map<string, T>()
  private readonly listeners = new Map<string, Set<() => void>>()

  get(key: string): T | undefined {
    return this.values.get(key)
  }

  set(key: string, value: T): void {
    const prev = this.values.get(key)
    if (Object.is(prev, value)) return
    this.values.set(key, value)
    const subs = this.listeners.get(key)
    if (subs) {
      for (const listener of subs) {
        listener()
      }
    }
  }

  setMany(entries: ReadonlyArray<[string, T]>): void {
    for (const [key, value] of entries) {
      this.set(key, value)
    }
  }

  delete(key: string): void {
    if (!this.values.has(key)) return
    this.values.delete(key)
    const subs = this.listeners.get(key)
    if (subs) {
      for (const listener of subs) {
        listener()
      }
    }
  }

  clear(): void {
    const keys = [...this.values.keys()]
    this.values.clear()
    for (const key of keys) {
      const subs = this.listeners.get(key)
      if (subs) {
        for (const listener of subs) {
          listener()
        }
      }
    }
  }

  subscribe(key: string, listener: () => void): () => void {
    let bucket = this.listeners.get(key)
    if (!bucket) {
      bucket = new Set()
      this.listeners.set(key, bucket)
    }
    bucket.add(listener)
    const owned = bucket
    return () => {
      owned.delete(listener)
      if (owned.size === 0 && this.listeners.get(key) === owned) {
        this.listeners.delete(key)
      }
    }
  }
}

export interface KeyedEntityReadableStore<T> {
  get(key: string): T | undefined
  subscribe(key: string, listener: () => void): () => void
}

export function useKeyedEntity<T>(
  store: KeyedEntityReadableStore<T>,
  key: string
): T | undefined {
  return useSyncExternalStore(
    (onStoreChange) => store.subscribe(key, onStoreChange),
    () => store.get(key)
  )
}

export function useKeyedEntities<T>(
  store: KeyedEntityReadableStore<T>,
  keys: readonly string[]
): T[] {
  const keysSignature = keys.join('\u0000')
  const snapshotRef = useRef<{ sig: string; values: T[] }>({ sig: '', values: [] })

  return useSyncExternalStore(
    (onStoreChange) => {
      const unsubs = keys.map((k) => store.subscribe(k, onStoreChange))
      return () => {
        for (const unsub of unsubs) unsub()
      }
    },
    () => {
      const next: T[] = []
      for (const k of keys) {
        const v = store.get(k)
        if (v !== undefined) next.push(v)
      }
      const prev = snapshotRef.current
      if (
        prev.sig === keysSignature &&
        prev.values.length === next.length &&
        prev.values.every((val, i) => Object.is(val, next[i]))
      ) {
        return prev.values
      }
      snapshotRef.current = { sig: keysSignature, values: next }
      return next
    }
  )
}
