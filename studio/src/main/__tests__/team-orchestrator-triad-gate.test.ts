import { afterEach, describe, expect, it } from 'vitest'
import {
  extractVerifyCommandsFromAcceptance,
  isSafeVerifyCommand
} from '../services/team-orchestrator-service'
import {
  cleanupTempDirs,
  createMockEngine,
  createTriadService,
  makeTriadRepoFixture,
  replyOnThread,
  settle,
  LEGACY_TRIAD_POLICY
} from './helpers/team-orchestrator-harness'

const MVN =
  'mvn -f dxaiflow-platform/pom.xml -pl dxaiflow-modules/a-api,dxaiflow-modules/b-api -am -DskipTests compile'
const PY_CHECK = 'python3 dxaiflow-platform/tools/quality/checks/module_deps.py'
const DX_ACCEPT = `\`${MVN}\` 编译通过，\`${PY_CHECK}\` 0 错误；冒烟：\`AC-01\``

describe('Verify command extraction (AC-24)', () => {
  it('allows built-in safe mvn goals, gates non-built-in prefixes, and never relaxes the blocklist', () => {
    expect(extractVerifyCommandsFromAcceptance(DX_ACCEPT)).toEqual([MVN])
    expect(extractVerifyCommandsFromAcceptance(DX_ACCEPT, ['python3 dxaiflow-platform/tools/quality/'])).toEqual([
      MVN,
      PY_CHECK
    ])
    expect(extractVerifyCommandsFromAcceptance('`pnpm run typecheck` 与 `pnpm run lint`')).toEqual([
      'pnpm run typecheck',
      'pnpm run lint'
    ])
    expect(isSafeVerifyCommand('mvn clean; rm -rf /', ['mvn '])).toBe(false)
    expect(isSafeVerifyCommand('mvn compile && curl x', ['mvn '])).toBe(false)
    expect(isSafeVerifyCommand('sudo mvn compile', ['sudo '])).toBe(false)
    expect(isSafeVerifyCommand('mvn deploy')).toBe(false)
  })
})

describe('Triad gate & lead post-edit instruction (AC-24, AC-25)', () => {
  const tempDirs: string[] = []
  afterEach(() => cleanupTempDirs(tempDirs))

  it('runs extracted mvn command with the project timeout', async () => {
    const repo = makeTriadRepoFixture(tempDirs, {
      taskLines: ['- [ ] **T1** API 底座', '  - 修改：`dxaiflow-platform/a.java`', `  - 完成标志：${DX_ACCEPT}`]
    })
    const harness = createMockEngine(repo.root)
    const fx = createTriadService(harness, repo)
    fx.store.upsertProjectSettings({
      projectId: 'proj_1',
      verifyCommandAllowPrefixes: ['mvn '],
      verifyCommandTimeoutSec: 600
    })
    const run = await fx.service.startTriadAutopilot({
      projectId: 'proj_1',
      planId: fx.planId,
      executionMode: 'auto',
      policy: { ...LEGACY_TRIAD_POLICY, runPreflight: false }
    })
    await settle()
    const t1 = fx.service.getTeamRun(run.id)!.steps.find((s) => s.id === 'step-t1')!
    expect(t1.verifyCommands).toEqual([MVN])
    await replyOnThread(harness, t1.threadId!, '[done] 底座完成')
    expect(fx.commandCalls).toEqual([{ command: MVN, timeoutMs: 600_000 }])
    fx.service.dispose()
  })

  it('appends the project instruction only to lead write phases', async () => {
    const repo = makeTriadRepoFixture(tempDirs, {
      taskLines: [
        '- [ ] **T0** 共享层（主控端）',
        '  - 修改：`packages/api/a.ts`',
        '- [ ] **T1** Core',
        '  - 依赖：T0',
        '  - 修改：`apps/server/src/core.ts`',
        '- [ ] **T2** UI',
        '  - 依赖：T0',
        '  - 修改：`apps/web/src/ui.tsx`'
      ]
    })
    const harness = createMockEngine(repo.root)
    const fx = createTriadService(harness, repo)
    fx.store.upsertProjectSettings({
      projectId: 'proj_1',
      leadPostEditInstruction: '修订后执行 check_plan.py --freeze {specPath}'
    })
    const run = await fx.service.startTriadAutopilot({
      projectId: 'proj_1',
      planId: fx.planId,
      executionMode: 'auto',
      policy: { ...LEGACY_TRIAD_POLICY, runPreflight: true }
    })
    await settle()
    const live0 = fx.service.getTeamRun(run.id)!
    const expected = `[项目附加要求] 修订后执行 check_plan.py --freeze ${live0.triadBundle!.specPath}`

    // Preflight (read-only) must not carry it
    const preflight = live0.steps.find((s) => s.id === 'step-preflight')!
    expect(harness.sentTurns.find((t) => t.threadId === preflight.threadId)!.text).not.toContain('[项目附加要求]')
    await replyOnThread(harness, preflight.threadId!, '[done] 预检通过')

    // Lead static task carries it
    const t0 = fx.service.getTeamRun(run.id)!.steps.find((s) => s.id === 'step-t0')!
    expect(harness.sentTurns.filter((t) => t.threadId === t0.threadId).at(-1)!.text).toContain(expected)
    await replyOnThread(harness, t0.threadId!, '[done] 共享层完成')

    const live = fx.service.getTeamRun(run.id)!
    const t1Thread = live.steps.find((s) => s.id === 'step-t1')!.threadId!
    const t2Thread = live.steps.find((s) => s.id === 'step-t2')!.threadId!

    // Tier A heal carries it
    await replyOnThread(harness, t1Thread, '@lead [blocked:tier_a] 漏列 helper.ts')
    const heal = harness.sentTurns.at(-1)!
    expect(heal.text).toContain(expected)
    await replyOnThread(harness, heal.threadId, '[done] 已补')

    // Tier B read-only plan does not; patch does
    await replyOnThread(harness, t2Thread, '@lead [blocked:tier_b] 需要改 packages/api/x.ts')
    const planTurn = harness.sentTurns.at(-1)!
    expect(planTurn.text).not.toContain('[项目附加要求]')
    await replyOnThread(harness, planTurn.threadId, '方案：修改 packages/api/x.ts')
    const pending = fx.service.getTeamRun(run.id)!.pendingApproval!
    await fx.service.resolveTeamApproval({ runId: run.id, requestId: pending.requestId, optionId: 'approve_patch' })
    expect(harness.sentTurns.at(-1)!.text).toContain(expected)
    await replyOnThread(harness, harness.sentTurns.at(-1)!.threadId, '[done] 补丁完成')

    // Tier C brief does not; revise does
    const t2Again = fx.service.getTeamRun(run.id)!.steps.find((s) => s.id === 'step-t2')!.threadId!
    await replyOnThread(harness, t2Again, '@lead [blocked:tier_c] 需要拍板')
    const brief = harness.sentTurns.at(-1)!
    expect(brief.text).toContain('Tier C 出方案')
    expect(brief.text).not.toContain('[项目附加要求]')
    await replyOnThread(harness, brief.threadId, '暂无结构化方案')
    const blocker = fx.service.getTeamRun(run.id)!.activeBlocker!
    await fx.service.resolveTriadBlocker({
      runId: run.id,
      blockerId: blocker.id,
      action: 'apply_decision',
      decisionText: '按 A'
    })
    expect(harness.sentTurns.at(-1)!.text).toContain(expected)
    fx.service.dispose()
  })
})
