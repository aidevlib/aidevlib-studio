import { afterEach, describe, expect, it } from 'vitest'
import { compileTriadBundleToSteps, normalizeTriadAutopilotPolicy } from '../services/team-orchestrator-service'
import { parsePlanBundle } from '../services/plan-importer'
import {
  cleanupTempDirs,
  createMockEngine,
  createTriadService,
  makeTriadRepoFixture,
  replyOnThread,
  settle,
  LEGACY_TRIAD_POLICY
} from './helpers/team-orchestrator-harness'

const LEAD_TASK_LINES = [
  '- [ ] **T0** 共享契约层（主控端）',
  '  - 修改：`packages/api/contract.ts`',
  '- [ ] **T1** Core Auth',
  '  - 依赖：T0',
  '  - 修改：`apps/server/src/auth.ts`',
  '- [ ] **T4** UI Settings',
  '  - 依赖：T0',
  '  - 修改：`apps/web/src/settings.tsx`'
]

describe('Triad lead-owned task routing (AC-01, AC-02)', () => {
  const tempDirs: string[] = []
  afterEach(() => cleanupTempDirs(tempDirs))

  it('compiles lead-owned tasks to the coordinator slot with lead-<code> handle', async () => {
    const repo = makeTriadRepoFixture(tempDirs, { taskLines: LEAD_TASK_LINES })
    const parsed = await parsePlanBundle(repo.root, repo.implRelPath)
    const steps = compileTriadBundleToSteps({
      parsed,
      roster: [
        {
          roleKey: 'lead',
          name: '主控规划',
          teamSlot: 'coordinator',
          provider: 'claude',
          modelId: 'claude-opus',
          effort: 'high',
          writeScope: '',
          approvalPolicy: 'gate_high_risk',
          responsibilitiesMd: '',
          enabledForTeam: true
        },
        {
          roleKey: 'impl',
          name: '全栈实施',
          teamSlot: 'implementer',
          provider: 'antigravity',
          modelId: 'gemini-4-neon',
          effort: 'medium',
          writeScope: '',
          approvalPolicy: 'gate_high_risk',
          responsibilitiesMd: '',
          enabledForTeam: true
        }
      ],
      policy: normalizeTriadAutopilotPolicy({ ...LEGACY_TRIAD_POLICY, runPreflight: false }),
      fallbackDefault: { provider: 'claude', modelId: null, effort: 'high' }
    })
    const t0 = steps.find((s) => s.id === 'step-t0')!
    expect(t0).toMatchObject({
      owner: 'lead',
      teamSlot: 'coordinator',
      provider: 'claude',
      modelId: 'claude-opus',
      stepKind: 'implement',
      executionMode: 'default'
    })
    expect(t0.workerHandle).toMatch(/^lead-/)
    expect(t0.title).not.toMatch(/主控/)
    const t1 = steps.find((s) => s.id === 'step-t1')!
    expect(t1).toMatchObject({ owner: 'implementer', teamSlot: 'implementer', provider: 'antigravity' })
    expect(t1.dependsOn).toContain('step-t0')
  })

  it('dispatches T0 first on the lead provider and unlocks T1/T4 automatically after [done]', async () => {
    const repo = makeTriadRepoFixture(tempDirs, { taskLines: LEAD_TASK_LINES })
    const harness = createMockEngine(repo.root)
    const fx = createTriadService(harness, repo)
    const run = await fx.service.startTriadAutopilot({
      projectId: 'proj_1',
      planId: fx.planId,
      executionMode: 'auto',
      policy: { ...LEGACY_TRIAD_POLICY, runPreflight: false }
    })
    await settle()
    let live = fx.service.getTeamRun(run.id)!
    const t0 = live.steps.find((s) => s.id === 'step-t0')!
    expect(t0.status).toBe('running')
    expect(live.steps.find((s) => s.id === 'step-t1')!.status).toBe('pending')
    expect(live.steps.find((s) => s.id === 'step-t4')!.status).toBe('pending')
    const t0Turn = harness.sentTurns.find((t) => t.threadId === t0.threadId)!
    expect(t0Turn.text).toContain('主控端协议')

    await replyOnThread(harness, t0.threadId!, '[done] 共享层已就绪')
    live = fx.service.getTeamRun(run.id)!
    expect(live.steps.find((s) => s.id === 'step-t0')!.status).toBe('completed')
    expect(live.steps.find((s) => s.id === 'step-t1')!.status).toBe('running')
    expect(live.steps.find((s) => s.id === 'step-t4')!.status).toBe('running')
    expect(live.pendingApproval).toBeNull()
    fx.service.dispose()
  })
})
