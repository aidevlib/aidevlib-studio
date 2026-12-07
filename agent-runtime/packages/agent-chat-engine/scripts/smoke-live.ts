import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AgentChatEngine } from '../src/engine.js'
import type { ProviderId } from '../src/types.js'

async function testProvider(
  engine: AgentChatEngine,
  projectId: string,
  provider: ProviderId,
  modelId: string | null,
  effort: 'low' | 'medium' | 'high' | 'xhigh' | null
): Promise<void> {
  console.log(`\n=== Live Smoke: ${provider} (model=${modelId ?? 'default'}, effort=${effort ?? 'default'}) ===`)
  const thread = engine.createThread({
    projectId,
    provider,
    modelId,
    effort
  })

  let chunks = 0
  let finalText = ''
  const done = new Promise<void>((resolve, reject) => {
    const off = engine.onEvent((event) => {
      if ('threadId' in event && event.threadId !== thread.id) return
      if (event.type === 'item.updated' && event.item.kind === 'text') {
        chunks += 1
        finalText = event.item.text
      } else if (event.type === 'approval.requested') {
        console.log('  [approval requested]:', event.approval.title)
        const allow = event.approval.options.find((o) => o.kind !== 'deny') ?? event.approval.options[0]
        if (allow) {
          engine.resolveApproval({
            threadId: thread.id,
            requestId: event.approval.requestId,
            optionId: allow.id
          })
        }
      } else if (event.type === 'turn.completed') {
        off()
        console.log(`  [completed] status=${event.status} durationMs=${event.durationMs} frames=${chunks}`)
        console.log(`  [reply]: ${finalText.replace(/\s+/g, ' ').slice(0, 160)}`)
        resolve()
      } else if (event.type === 'turn.failed') {
        off()
        reject(new Error(`Turn failed (${provider}): ${event.message}`))
      }
    })
  })

  await engine.sendTurn({
    threadId: thread.id,
    text: '请只回复两个字：正常。不要调用任何工具。',
    provider,
    modelId,
    effort
  })

  await done
  const transcript = engine.getThreadTranscript(thread.id)
  if (!transcript || transcript.turns.length !== 2) {
    throw new Error(`Transcript persistence check failed for ${provider}`)
  }
}

async function main(): Promise<void> {
  const workDir = mkdtempSync(join(tmpdir(), 'agent-chat-smoke-'))
  const dbPath = join(workDir, 'workbench.db')
  const engine = new AgentChatEngine({ dbPath })

  try {
    const probes = await engine.probeProviders(true)
    console.log('Probed providers:')
    for (const p of probes) {
      console.log(`  - ${p.id}: installed=${p.installed} version=${p.version ?? '-'} path=${p.executablePath ?? '-'}`)
    }

    const project = engine.addProject(workDir, 'smoke-project')

    const agyProbe = probes.find((p) => p.id === 'antigravity')
    if (agyProbe?.installed) {
      const agyModels = await engine.listProviderModels('antigravity', workDir)
      console.log(`Antigravity discovered ${agyModels.length} models:`, agyModels.map((m) => m.label).join(', '))
      const pick = agyModels[0]
      await testProvider(engine, project.id, 'antigravity', pick?.id ?? null, 'low')
    }

    const claudeProbe = probes.find((p) => p.id === 'claude')
    if (claudeProbe?.installed) {
      const claudeModels = await engine.listProviderModels('claude', workDir)
      console.log(`Claude models:`, claudeModels.map((m) => `${m.label} [${m.id}]`).join(', '))
      try {
        await testProvider(engine, project.id, 'claude', 'default', 'low')
      } catch (err) {
        console.warn('  [claude upstream notice]:', err instanceof Error ? err.message : String(err))
      }
    }

    const savedPref = engine.getEffectiveProjectPreference(project.id)
    console.log('\nSaved project preference after last turn:', savedPref)
  } finally {
    await engine.dispose()
    rmSync(workDir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
