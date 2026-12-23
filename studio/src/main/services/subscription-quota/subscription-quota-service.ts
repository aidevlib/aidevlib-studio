import type {
  AgentChatEngine,
  EngineStreamEvent,
  ProviderId,
  ProviderProbeInfo,
  ThreadRecord
} from '@aidevlib/agent-chat-engine'
import {
  CORE_PROVIDER_IDS,
  type ProviderSubscriptionQuota,
  type SubscriptionQuotaSnapshot
} from '../../../shared/ipc-contract'
import {
  DEFAULT_PROVIDER_QUOTA_FETCHERS,
  type ProviderQuotaFetcher
} from './provider-fetchers'

const DEFAULT_CACHE_TTL_MS = 2 * 60_000
const POST_TURN_REFRESH_DEBOUNCE_MS = 2_000
const POST_TURN_MIN_INTERVAL_MS = 60_000
const CLAUDE_POST_TURN_MIN_INTERVAL_MS = 5 * 60_000

export interface SubscriptionQuotaEnginePort {
  probeProviders(forceRefresh?: boolean): Promise<ProviderProbeInfo[]>
  onEvent(listener: (event: EngineStreamEvent) => void): () => void
  getThread(threadId: string): ThreadRecord | null
}

export interface SubscriptionQuotaServiceOptions {
  engine: SubscriptionQuotaEnginePort
  onUpdate?: (snapshot: SubscriptionQuotaSnapshot) => void
  cacheTtlMs?: number
  fetchers?: Partial<Record<ProviderId, ProviderQuotaFetcher>>
  now?: () => number
}

function createInitialQuota(providerId: ProviderId): ProviderSubscriptionQuota {
  return {
    providerId,
    eligibility: 'unsupported',
    status: 'idle',
    planType: null,
    windows: [],
    updatedAt: 0,
    error: null
  }
}

export class SubscriptionQuotaService {
  private readonly engine: SubscriptionQuotaEnginePort
  private readonly onUpdate?: (snapshot: SubscriptionQuotaSnapshot) => void
  private readonly cacheTtlMs: number
  private readonly fetchers: Record<ProviderId, ProviderQuotaFetcher>
  private readonly now: () => number

  private readonly cache: Record<ProviderId, ProviderSubscriptionQuota>
  private readonly inflight = new Map<ProviderId, Promise<ProviderSubscriptionQuota>>()
  private readonly refreshTimers = new Map<ProviderId, ReturnType<typeof setTimeout>>()
  private readonly unsubscribeEngine: () => void
  private disposed = false

  constructor(options: SubscriptionQuotaServiceOptions) {
    this.engine = options.engine
    this.onUpdate = options.onUpdate
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
    this.fetchers = {
      ...DEFAULT_PROVIDER_QUOTA_FETCHERS,
      ...options.fetchers
    }
    this.now = options.now ?? Date.now

    this.cache = {
      antigravity: createInitialQuota('antigravity'),
      claude: createInitialQuota('claude'),
      codex: createInitialQuota('codex'),
      cursor: createInitialQuota('cursor'),
      opencode: createInitialQuota('opencode'),
      kimi: createInitialQuota('kimi')
    }

    this.unsubscribeEngine = this.engine.onEvent((event) => {
      this.handleEngineEvent(event)
    })
  }

  getSnapshot(): SubscriptionQuotaSnapshot {
    return {
      providers: {
        antigravity: { ...this.cache.antigravity },
        claude: { ...this.cache.claude },
        codex: { ...this.cache.codex },
        cursor: { ...this.cache.cursor },
        opencode: { ...this.cache.opencode },
        kimi: { ...this.cache.kimi }
      },
      fetchedAt: this.now()
    }
  }

  async getQuotas(options?: {
    forceRefresh?: boolean
    providerId?: ProviderId
    automatic?: boolean
  }): Promise<SubscriptionQuotaSnapshot> {
    if (this.disposed) {
      return this.getSnapshot()
    }

    const forceRefresh = options?.forceRefresh === true
    const manualRefresh = forceRefresh && options?.automatic !== true
    const probes = await this.engine.probeProviders(false)
    const probeById = new Map<ProviderId, ProviderProbeInfo>(probes.map((p) => [p.id, p]))
    const targetIds: readonly ProviderId[] = options?.providerId
      ? [options.providerId]
      : CORE_PROVIDER_IDS

    let mutated = false
    const tasks: Promise<void>[] = []

    for (const providerId of targetIds) {
      const probe = probeById.get(providerId)
      if (!probe || !probe.installed || !probe.executablePath) {
        const prev = this.cache[providerId]
        const next: ProviderSubscriptionQuota = {
          providerId,
          eligibility: 'not_installed',
          status: 'unavailable',
          planType: null,
          windows: [],
          updatedAt: this.now(),
          error: null
        }
        if (
          prev.eligibility !== next.eligibility ||
          prev.status !== next.status ||
          prev.updatedAt === 0
        ) {
          this.cache[providerId] = next
          mutated = true
        }
        continue
      }

      const cached = this.cache[providerId]
      const stale =
        forceRefresh ||
        cached.status === 'idle' ||
        cached.eligibility === 'not_installed' ||
        this.now() - cached.updatedAt >= this.cacheTtlMs

      if (!stale) {
        continue
      }

      tasks.push(
        this.fetchProviderSingleFlight(providerId, probe.executablePath, manualRefresh).then(() => {
          mutated = true
        })
      )
    }

    await Promise.all(tasks)

    const snapshot = this.getSnapshot()
    if (mutated) {
      this.onUpdate?.(snapshot)
    }
    return snapshot
  }

  private fetchProviderSingleFlight(
    providerId: ProviderId,
    executablePath: string,
    manualRefresh: boolean
  ): Promise<ProviderSubscriptionQuota> {
    const existing = this.inflight.get(providerId)
    if (existing) return existing

    const fetcher = this.fetchers[providerId]
    const promise = fetcher({ executablePath, manualRefresh, now: this.now })
      .catch(
        (): ProviderSubscriptionQuota => ({
          providerId,
          eligibility: 'unsupported',
          status: 'unavailable',
          planType: null,
          windows: [],
          updatedAt: this.now(),
          error: null
        })
      )
      .then((result) => {
        if (!this.disposed) {
          this.cache[providerId] = result
        }
        return result
      })
      .finally(() => {
        if (this.inflight.get(providerId) === promise) {
          this.inflight.delete(providerId)
        }
      })

    this.inflight.set(providerId, promise)
    return promise
  }

  private handleEngineEvent(event: EngineStreamEvent): void {
    if (this.disposed) return
    if (event.type !== 'turn.completed' || event.status !== 'completed') return
    const thread = this.engine.getThread(event.threadId)
    if (!thread) return

    const providerId = thread.provider
    const cached = this.cache[providerId]
    if (cached.status !== 'idle' && cached.eligibility !== 'subscription') {
      return
    }
    if (cached.status === 'error') {
      return
    }
    const minIntervalMs =
      providerId === 'claude' ? CLAUDE_POST_TURN_MIN_INTERVAL_MS : POST_TURN_MIN_INTERVAL_MS
    if (cached.status === 'ok' && this.now() - cached.updatedAt < minIntervalMs) {
      return
    }

    const prevTimer = this.refreshTimers.get(providerId)
    if (prevTimer !== undefined) {
      clearTimeout(prevTimer)
    }

    const timer = setTimeout(() => {
      this.refreshTimers.delete(providerId)
      if (!this.disposed) {
        void this.getQuotas({ forceRefresh: true, providerId, automatic: true })
      }
    }, POST_TURN_REFRESH_DEBOUNCE_MS)
    timer.unref?.()
    this.refreshTimers.set(providerId, timer)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.unsubscribeEngine()
    for (const timer of this.refreshTimers.values()) {
      clearTimeout(timer)
    }
    this.refreshTimers.clear()
    this.inflight.clear()
  }
}

export function createSubscriptionQuotaService(
  options: Omit<SubscriptionQuotaServiceOptions, 'engine'> & { engine: AgentChatEngine }
): SubscriptionQuotaService {
  return new SubscriptionQuotaService(options)
}
