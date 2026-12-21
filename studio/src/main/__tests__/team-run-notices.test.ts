import { afterEach, describe, expect, it } from 'vitest'
import { TeamCollabStore } from '../services/team-collab-store'
import {
  MAX_STORED_RUN_NOTICES,
  reconcileRunNotices
} from '../services/team-run-notices'
import { TeamOrchestratorService } from '../services/team-orchestrator-service'
import type { TeamRunNotice, TeamRunRecord } from '../../shared/ipc-contract'
import {
  cleanupTempDirs,
  createMockEngine,
  createTriadService,
  lastTurnOn,
  makeTriadRepoFixture,
  replyOnThread,
  settle,
  LEGACY_TRIAD_POLICY
} from './helpers/team-orchestrator-harness'

function makeSampleRun(overrides: Partial<TeamRunRecord> = {}): TeamRunRecord {
  const now = 1_000_000
  return {
    id: 'team_sample',
    projectId: 'proj_1',
    sourceThreadId: null,
    coordinatorThreadId: null,
    coordinatorProvider: 'claude',
    coordinatorModelId: 'claude-opus-4-6',
    coordinatorEffort: 'high',
    executionMode: 'confirm',
    costProfile: 'balanced',
    userPrompt: 'test prompt',
    title: 'Sample Run',
    summary: 'sample summary',
    kind: 'bug',
    priority: 'p1',
    status: 'awaiting_run',
    steps: [
      {
        id: 'step-1',
        order: 1,
        title: '实施修复',
        description: '修复核心缺陷',
        roleKey: 'impl',
        roleName: '一体实施',
        teamSlot: 'implementer',
        workerHandle: 'impl',
        provider: 'claude',
        modelId: 'claude-opus-4-6',
        effort: 'high',
        targetFiles: [],
        acceptanceCriteria: '',
        dependsOn: [],
        enabled: true,
        status: 'pending',
        workItemStepId: null,
        threadId: null,
        summary: '',
        changedFiles: [],
        error: null,
        startedAt: null,
        completedAt: null,
        durationMs: null
      }
    ],
    boardMessages: [],
    pendingApproval: null,
    planId: null,
    workItemId: null,
    baseCommit: null,
    finalCommit: null,
    changedFiles: [],
    error: null,
    createdAt: now,
    startedAt: null,
    completedAt: null,
    updatedAt: now,
    ...overrides
  }
}

describe('Team run notice ledger & persistent deduplication (AC-01, AC-02, AC-03)', () => {
  const tempDirs: string[] = []
  afterEach(() => cleanupTempDirs(tempDirs))

  it('deduplicates repeated items and skips legacy terminal runs before bootAt (D3)', () => {
    const legacy = makeSampleRun({
      status: 'completed',
      completedAt: 900,
      updatedAt: 900,
      notices: undefined
    })
    const legacyRes = reconcileRunNotices(
      legacy,
      [{ key: 'end:team_sample:completed', title: 't', body: 'done', stepId: null }],
      { now: 1000, bootAt: 1000 }
    )
    expect(legacyRes.changed).toBe(true)
    expect(legacyRes.notices).toEqual([])
    expect(legacyRes.posted).toEqual([])

    // Started before bootAt, completed AFTER bootAt -> should emit normally
    const straddling = makeSampleRun({
      status: 'completed',
      createdAt: 500,
      startedAt: 600,
      completedAt: 1050,
      updatedAt: 1050,
      notices: undefined
    })
    const straddleRes = reconcileRunNotices(
      straddling,
      [{ key: 'end:team_sample:completed', title: 't', body: 'done', stepId: null }],
      { now: 1050, bootAt: 1000 }
    )
    expect(straddleRes.posted).toHaveLength(1)
    expect(straddleRes.notices[0]?.kind).toBe('completion')

    // Re-running with the same key does not add a duplicate
    const again = reconcileRunNotices(
      { ...straddling, notices: straddleRes.notices },
      [{ key: 'end:team_sample:completed', title: 't', body: 'done', stepId: null }],
      { now: 1060, bootAt: 1000 }
    )
    expect(again.changed).toBe(false)
    expect(again.posted).toEqual([])
    expect(again.notices).toHaveLength(1)
  })

  it('evicts oldest resolved/dismissed notices over 60 while preserving open and final items', () => {
    const existing: TeamRunNotice[] = []
    // 50 resolved + 5 open + 6 final = 61 total
    for (let i = 0; i < 50; i++) {
      existing.push({
        id: `ntc_res_${i}`,
        key: `manual:s:${i}`,
        kind: 'blocking',
        status: i % 2 === 0 ? 'resolved' : 'dismissed',
        title: `old ${i}`,
        bodyMd: 'old',
        stepId: 's',
        roleLabel: null,
        createdAt: i,
        resolvedAt: i + 1
      })
    }
    for (let i = 0; i < 5; i++) {
      existing.push({
        id: `ntc_open_${i}`,
        key: `approval:open_${i}`,
        kind: 'blocking',
        status: 'open',
        title: `open ${i}`,
        bodyMd: 'open',
        stepId: 's',
        roleLabel: null,
        createdAt: 100 + i
      })
    }
    for (let i = 0; i < 6; i++) {
      existing.push({
        id: `ntc_fin_${i}`,
        key: `end:fin_${i}:completed`,
        kind: 'completion',
        status: 'final',
        title: `final ${i}`,
        bodyMd: 'final',
        stepId: null,
        roleLabel: null,
        createdAt: 200 + i
      })
    }
    const items = [0, 1, 2, 3, 4].map((i) => ({
      key: `approval:open_${i}`,
      title: 't',
      body: 'open',
      stepId: 's'
    }))
    const res = reconcileRunNotices(makeSampleRun({ notices: existing }), items, {
      now: 500,
      bootAt: 100
    })
    expect(res.notices).toHaveLength(MAX_STORED_RUN_NOTICES)
    expect(res.notices.some((n) => n.id === 'ntc_res_0')).toBe(false)
    expect(res.notices.filter((n) => n.status === 'open')).toHaveLength(5)
    expect(res.notices.filter((n) => n.status === 'final')).toHaveLength(6)
  })

  it('persists notices even with sourceThreadId=null and does not re-notify after simulated restart', async () => {
    const repo = makeTriadRepoFixture(tempDirs, {
      taskLines: ['- [ ] **T1** Core', '  - 修改：`apps/server/src/core.ts`']
    })
    const harness = createMockEngine(repo.root)
    const fx = createTriadService(harness, repo)

    const run = await fx.service.startTriadAutopilot({
      projectId: 'proj_1',
      planId: fx.planId,
      executionMode: 'auto',
      policy: { ...LEGACY_TRIAD_POLICY, runPreflight: false }
    })
    await settle()
    const t1Thread = fx.service.getTeamRun(run.id)!.steps.find((s) => s.id === 'step-t1')!.threadId!
    harness.emitEvent({
      type: 'approval.requested',
      threadId: t1Thread,
      turnId: lastTurnOn(harness, t1Thread)!.turnId,
      item: {
        id: 'item_a1',
        turnId: lastTurnOn(harness, t1Thread)!.turnId,
        seq: 1,
        kind: 'approval',
        text: 'npm test',
        status: 'pending',
        meta: { requestId: 'req_persist_1' },
        updatedAt: Date.now()
      },
      approval: {
        requestId: 'req_persist_1',
        title: 'Run tests',
        options: [{ id: 'allow', label: '允许', kind: 'allow_once' }]
      }
    } as never)
    await settle()

    const beforeRestart = fx.service.getTeamRun(run.id)!
    expect(beforeRestart.sourceThreadId).toBeNull()
    expect(beforeRestart.notices?.filter((n) => n.key === 'approval:req_persist_1')).toHaveLength(1)
    fx.service.dispose()

    // Simulate app restart with a fresh store + service reading the same persisted JSON
    const attentionAfterRestart: string[] = []
    const store2 = new TeamCollabStore(repo.root)
    const service2 = new TeamOrchestratorService({
      engine: harness.engine,
      store: store2,
      gitService: {
        getHeadCommit: async () => 'base-1',
        getWorkingDiffStats: async () => []
      },
      onTeamEvent: () => {},
      onWorkEvent: () => {},
      onAttention: (n) => attentionAfterRestart.push(n.key)
    })

    // Triggering another save/emit on the same pending approval should NOT duplicate notice or callback
    const live2 = service2.getTeamRun(run.id)!
    expect(live2.notices?.filter((n) => n.key === 'approval:req_persist_1')).toHaveLength(1)
    await service2.updateTeamPlanStep(run.id, 'step-t1', { enabled: true })
    await settle()
    expect(attentionAfterRestart).not.toContain('approval:req_persist_1')
    expect(
      service2.getTeamRun(run.id)!.notices?.filter((n) => n.key === 'approval:req_persist_1')
    ).toHaveLength(1)

    // Complete cleanly to ensure no dangling listeners
    await replyOnThread(harness, t1Thread, '[done] ok')
    service2.dispose()
  })
})
