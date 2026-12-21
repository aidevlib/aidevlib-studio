import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { TeamCollabStore } from '../services/team-collab-store'
import { createMockEngine } from './helpers/team-orchestrator-harness'

describe('T0 contract defaults, backward compatibility, and harness extensions', () => {
  const tempDirs: string[] = []

  const makeDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'wb-t0-contract-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()
      if (dir) rmSync(dir, { recursive: true, force: true })
    }
  })

  it('provides defaults and validates guided settings on TeamCollabStore', () => {
    const dir = makeDir()
    const store = new TeamCollabStore(dir)

    const defaults = store.getProjectSettings('proj_1')
    expect(defaults.guidedExecutionMode).toBe('auto')
    expect(defaults.guidedLeadForkSource).toBe(true)
    expect(defaults.guidedSmallChangeSkipTester).toBe(true)

    const updated = store.upsertProjectSettings({
      projectId: 'proj_1',
      guidedExecutionMode: 'confirm',
      guidedLeadForkSource: false,
      guidedSmallChangeSkipTester: false
    })
    expect(updated.guidedExecutionMode).toBe('confirm')
    expect(updated.guidedLeadForkSource).toBe(false)
    expect(updated.guidedSmallChangeSkipTester).toBe(false)

    const reloaded = new TeamCollabStore(dir).getProjectSettings('proj_1')
    expect(reloaded.guidedExecutionMode).toBe('confirm')
    expect(reloaded.guidedLeadForkSource).toBe(false)
    expect(reloaded.guidedSmallChangeSkipTester).toBe(false)
  })

  it('loads legacy settings and runs without new optional guided fields', () => {
    const dir = makeDir()
    writeFileSync(
      join(dir, 'team-collab-state.json'),
      JSON.stringify({
        version: 1,
        projectSettings: [
          {
            projectId: 'proj_legacy',
            defaultExecutionMode: 'confirm',
            costProfile: 'balanced',
            enableDeterministicGate: true,
            tokenBudgetSoftLimit: null,
            maxReviewRounds: 3,
            verifyCommandAllowPrefixes: [],
            verifyCommandTimeoutSec: 300,
            leadPostEditInstruction: null,
            finalGateCommands: [],
            mergeSameCapabilityInEco: true,
            singleImplementer: true,
            planStorageMode: 'repo_and_db',
            guidedPlannerRole: 'implementer',
            updatedAt: 1000
          }
        ],
        roleConfigs: [],
        runs: [
          {
            id: 'run_legacy',
            projectId: 'proj_legacy',
            sourceThreadId: 'thr_1',
            coordinatorThreadId: null,
            coordinatorProvider: 'claude',
            coordinatorModelId: null,
            coordinatorEffort: null,
            userPrompt: 'legacy prompt',
            title: 'Legacy Run',
            summary: '',
            kind: 'feature',
            priority: 'p2',
            status: 'completed',
            steps: [],
            boardMessages: [],
            pendingApproval: null,
            planId: null,
            workItemId: null,
            baseCommit: null,
            finalCommit: null,
            changedFiles: [],
            error: null,
            createdAt: 1000,
            startedAt: 1000,
            completedAt: 2000,
            updatedAt: 2000
          }
        ],
        changeLogs: []
      }),
      'utf8'
    )

    const store = new TeamCollabStore(dir)
    const settings = store.getProjectSettings('proj_legacy')
    expect(settings.guidedExecutionMode).toBe('auto')
    expect(settings.guidedLeadForkSource).toBe(true)
    expect(settings.guidedSmallChangeSkipTester).toBe(true)

    const legacyRun = store.getRun('run_legacy')
    expect(legacyRun?.id).toBe('run_legacy')
    expect(legacyRun?.guidedFlow).toBeUndefined()
    expect(legacyRun?.coldReadReport).toBeUndefined()
  })

  it('exposes forkThread and mock plan import/step-state helpers on harness', async () => {
    const dir = makeDir()
    const harness = createMockEngine(dir)
    const src = harness.engine.createThread({
      projectId: 'proj_1',
      title: 'Main Chat',
      provider: 'claude',
      modelId: 'claude-opus-4-6'
    })
    const forked = await harness.engine.forkThread!(src.id)
    expect(forked.id).not.toBe(src.id)
    expect(forked.provider).toBe('claude')
    expect(harness.forkedThreads).toHaveLength(1)

    const implPath = '.coding/plans/demo-impl.md'
    const absDir = join(dir, '.coding', 'plans')
    const { mkdirSync } = await import('node:fs')
    mkdirSync(absDir, { recursive: true })
    writeFileSync(
      join(dir, implPath),
      ['# Demo Impl', '', '- [ ] T1 [P1] First task', '  - [ ] T1.1 Sub step'].join('\n'),
      'utf8'
    )
    const res = await harness.importPlanFile('proj_1', implPath, {
      activate: true,
      parentWorkItemId: 'wi_req'
    })
    expect(res.addedTasks).toBe(1)
    expect(res.addedSteps).toBe(1)
    expect(harness.importPlanFileCalls).toHaveLength(1)
    expect(harness.importPlanFileCalls[0].tasks[0].code).toBe('T1')
  })
})
