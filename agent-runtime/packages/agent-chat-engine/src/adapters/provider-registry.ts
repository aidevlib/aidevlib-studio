import {
  CORE_PROVIDER_IDS,
  type ModelOption,
  type ProviderId,
  type ProviderProbeInfo,
  type SlashCommandItem
} from '../types.js'
import { discoverLocalSlashCommands } from '../discovery/slash-command-scanner.js'
import type { StructuredAgentAdapter } from './adapter-contract.js'
import { AcpAgentAdapter } from './acp/acp-adapter.js'
import { ClaudeSdkAdapter } from './claude/claude-sdk-adapter.js'
import { CodexAppServerAdapter } from './codex/codex-app-server-adapter.js'

export class ProviderRegistry {
  private readonly adapters: ReadonlyMap<ProviderId, StructuredAgentAdapter>
  private probeCache: ProviderProbeInfo[] | null = null

  constructor() {
    const map = new Map<ProviderId, StructuredAgentAdapter>()
    map.set('antigravity', new AcpAgentAdapter('antigravity'))
    map.set('claude', new ClaudeSdkAdapter())
    map.set('codex', new CodexAppServerAdapter())
    map.set('cursor', new AcpAgentAdapter('cursor'))
    map.set('opencode', new AcpAgentAdapter('opencode'))
    map.set('kimi', new AcpAgentAdapter('kimi'))
    this.adapters = map
  }

  get(providerId: ProviderId): StructuredAgentAdapter {
    const adapter = this.adapters.get(providerId)
    if (!adapter) {
      throw new Error(`Unsupported provider: ${providerId}`)
    }
    return adapter
  }

  async probeAll(forceRefresh = false): Promise<ProviderProbeInfo[]> {
    if (this.probeCache && !forceRefresh) {
      return this.probeCache
    }
    const results = await Promise.all(
      CORE_PROVIDER_IDS.map((id) => this.get(id).probe())
    )
    this.probeCache = results
    return results
  }

  async listModels(providerId: ProviderId, cwd?: string): Promise<ModelOption[]> {
    return this.get(providerId).listModels(cwd)
  }

  async listCommands(providerId: ProviderId, cwd?: string): Promise<SlashCommandItem[]> {
    const adapter = this.get(providerId)
    if (adapter.listCommands) {
      return adapter.listCommands(cwd)
    }
    return discoverLocalSlashCommands(providerId, cwd)
  }

  async disposeThread(threadId: string): Promise<void> {
    await Promise.all(
      CORE_PROVIDER_IDS.map((id) => this.get(id).disposeThread?.(threadId) ?? Promise.resolve())
    )
  }

  async disposeAll(): Promise<void> {
    await Promise.all(CORE_PROVIDER_IDS.map((id) => this.get(id).disposeAll()))
  }
}
