import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TeamCollabStore } from '../services/team-collab-store'
import { TeamOrchestratorService } from '../services/team-orchestrator-service'
import { cleanupTempDirs, createMockEngine } from './helpers/team-orchestrator-harness'

describe('Effective team roster ordering', () => {
  const tempDirs: string[] = []
  afterEach(() => cleanupTempDirs(tempDirs))

  function makeDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'team-roster-order-'))
    tempDirs.push(dir)
    return dir
  }

  it('prefers an explicitly configured coordinator over a legacy role whose slot is only inferred', async () => {
    const store = new TeamCollabStore(makeDir())
    const harness = createMockEngine(makeDir())
    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: vi.fn().mockResolvedValue('aaa11111'),
        getWorkingDiffStats: vi.fn().mockResolvedValue([])
      },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    // Legacy seeded「产品」sorts first and matches the coordinator name heuristic, but has no config.
    harness.engine.upsertProjectRole({
      projectId: 'proj_1',
      roleKey: 'product',
      name: '产品',
      provider: 'antigravity',
      sortOrder: 0
    })
    harness.engine.upsertProjectRole({
      projectId: 'proj_1',
      roleKey: 'lead',
      name: '主控',
      provider: 'codex',
      sortOrder: 1
    })
    store.upsertRoleConfig({ projectId: 'proj_1', roleKey: 'lead', teamSlot: 'coordinator' })

    const run = await service.startTeamPlanning({
      projectId: 'proj_1',
      sourceThreadId: 'chat_thread_1',
      prompt: '修复登录白屏'
    })

    const coordinatorThread = harness.engine.getThread(run.coordinatorThreadId!)
    expect(coordinatorThread?.provider).toBe('codex')
  })
})
