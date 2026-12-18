import { afterEach, describe, expect, it } from 'vitest'
import { parseLeadDecisionBlock } from '../services/team-orchestrator-service'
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

const decisionBlock = (recommended = 'A', trailingComma = false) =>
  [
    '分析如下。',
    '```lead-decision',
    '{',
    '  "rootCause": "transport 未导出类型",',
    '  "needsHumanDecision": true,',
    '  "options": [',
    '    { "id": "A", "label": "补导出", "summary": "在 transport.ts 增加导出", "affectedFiles": ["packages/api/transport.ts"], "risk": "low", "effort": "S" },',
    `    { "id": "B", "label": "新建适配层", "summary": "新增 adapter 保留旧字段", "affectedFiles": ["packages/api/adapter.ts", "./packages/api/index.ts"], "risk": "medium", "effort": "M" }${trailingComma ? ',' : ''}`,
    '  ],',
    `  "recommendedOptionId": "${recommended}",`,
    '  "rationale": "改动最小"',
    '}',
    '```'
  ].join('\n')

describe('parseLeadDecisionBlock (D7)', () => {
  it('parses the last block, strips trailing commas and normalizes paths', () => {
    const parsed = parseLeadDecisionBlock(`旧方案\n${decisionBlock('A')}\n再给一次\n${decisionBlock('B', true)}`)
    expect(parsed?.recommendedOptionId).toBe('B')
    expect(parsed?.options.map((o) => o.id)).toEqual(['A', 'B'])
    expect(parsed?.options[1]!.affectedFiles).toEqual(['packages/api/adapter.ts', 'packages/api/index.ts'])
  })

  it('rejects invalid blocks without throwing', () => {
    expect(parseLeadDecisionBlock('no block')).toBeNull()
    expect(parseLeadDecisionBlock('```lead-decision\n{ not json\n```')).toBeNull()
    expect(parseLeadDecisionBlock(decisionBlock('Z'))).toBeNull()
    expect(
      parseLeadDecisionBlock('```lead-decision\n{"options":[],"recommendedOptionId":"A"}\n```')
    ).toBeNull()
  })
})

describe('Structured lead proposals (AC-12, AC-13)', () => {
  const tempDirs: string[] = []
  afterEach(() => cleanupTempDirs(tempDirs))

  const start = async (policy: Record<string, unknown> = {}) => {
    const repo = makeTriadRepoFixture(tempDirs, {
      taskLines: [
        '- [ ] **T1** Core',
        '  - 修改：`apps/server/src/core.ts`',
        '- [ ] **T2** UI',
        '  - 修改：`apps/web/src/ui.tsx`'
      ]
    })
    const harness = createMockEngine(repo.root)
    const fx = createTriadService(harness, repo)
    const run = await fx.service.startTriadAutopilot({
      projectId: 'proj_1',
      planId: fx.planId,
      executionMode: 'auto',
      policy: { ...LEGACY_TRIAD_POLICY, runPreflight: false, ...policy }
    })
    await settle()
    const live = fx.service.getTeamRun(run.id)!
    return {
      harness,
      fx,
      runId: run.id,
      t1Thread: live.steps.find((s) => s.id === 'step-t1')!.threadId!,
      t2Thread: live.steps.find((s) => s.id === 'step-t2')!.threadId!
    }
  }

  it('Tier B: structured options, recommended first, patch prompt carries only the chosen option', async () => {
    const { harness, fx, runId, t1Thread } = await start()
    await replyOnThread(harness, t1Thread, '@lead [blocked:tier_b] 需要放宽 packages/api/transport.ts 导出')
    const planTurn = harness.sentTurns.at(-1)!
    expect(planTurn.text).toContain('```lead-decision')
    await replyOnThread(harness, planTurn.threadId, decisionBlock('A'))

    let live = fx.service.getTeamRun(runId)!
    expect(live.activeBlocker?.suggestedOptions?.map((o) => o.id)).toEqual(['A', 'B'])
    expect(live.activeBlocker?.recommendedOptionId).toBe('A')
    expect(live.activeBlocker?.affectedFiles).toEqual([
      'packages/api/transport.ts',
      'packages/api/adapter.ts',
      'packages/api/index.ts'
    ])
    const opts = live.pendingApproval!.options
    expect(opts[0]).toMatchObject({ id: 'approve_patch:A', recommended: true })
    expect(opts.map((o) => o.id)).toEqual(['approve_patch:A', 'approve_patch:B', 'manual_takeover', 'skip_step'])

    await fx.service.resolveTeamApproval({
      runId,
      requestId: live.pendingApproval!.requestId,
      optionId: 'approve_patch:B',
      note: '保留旧字段'
    })
    const patch = harness.sentTurns.at(-1)!
    expect(patch.text).toContain('新增 adapter 保留旧字段')
    expect(patch.text).toContain('packages/api/adapter.ts')
    expect(patch.text).toContain('保留旧字段')
    expect(patch.text).not.toContain('在 transport.ts 增加导出')
    live = fx.service.getTeamRun(runId)!
    expect(live.steps.find((s) => s.id === 'step-t1')!.scopeAllowExtra).toEqual([
      'packages/api/adapter.ts',
      'packages/api/index.ts'
    ])
    fx.service.dispose()
  })

  it('Tier B fallback: invalid block keeps the single-option flow with a warning', async () => {
    const { harness, fx, runId, t1Thread } = await start()
    await replyOnThread(harness, t1Thread, '@lead [blocked:tier_b] 需要改 packages/api/x.ts')
    const planTurn = harness.sentTurns.at(-1)!
    await replyOnThread(harness, planTurn.threadId, '方案：修改 packages/api/x.ts\n```lead-decision\n{ broken\n```')
    const live = fx.service.getTeamRun(runId)!
    expect(live.pendingApproval?.options.map((o) => o.id)).toEqual(['approve_patch', 'manual_takeover', 'skip_step'])
    expect(live.boardMessages.some((m) => m.content.includes('未包含可解析的 lead-decision'))).toBe(true)
    expect(live.status).not.toBe('failed')
    fx.service.dispose()
  })

  it('Tier C: lead drafts options read-only, user picks B, revision unblocks the step (AC-13)', async () => {
    const { harness, fx, runId, t1Thread, t2Thread } = await start()
    await replyOnThread(harness, t1Thread, '@lead [blocked:tier_c] 契约矛盾：字段命名冲突')
    let live = fx.service.getTeamRun(runId)!
    expect(live.steps.find((s) => s.id === 'step-t1')!.status).toBe('awaiting_manual')
    expect(live.steps.find((s) => s.id === 'step-t2')!.status).toBe('running')
    expect(live.activeBlocker?.leadBriefing).toBe(true)
    const brief = harness.sentTurns.at(-1)!
    expect(brief.executionMode).toBe('plan')

    await replyOnThread(harness, brief.threadId, decisionBlock('A'))
    live = fx.service.getTeamRun(runId)!
    expect(live.activeBlocker?.leadBriefing).toBe(false)
    expect(live.activeBlocker?.suggestedOptions).toHaveLength(2)
    expect(live.activeBlocker?.recommendedOptionId).toBe('A')

    await fx.service.resolveTriadBlocker({
      runId,
      blockerId: live.activeBlocker!.id,
      action: 'apply_decision',
      selectedOptionId: 'B',
      decisionText: '补充说明'
    })
    const revise = harness.sentTurns.at(-1)!
    expect(revise.text).toContain('新增 adapter 保留旧字段')
    expect(revise.text).toContain('补充说明')
    expect(revise.threadId).toBe(brief.threadId)
    await replyOnThread(harness, revise.threadId, '[done] 契约已修订')
    live = fx.service.getTeamRun(runId)!
    expect(live.steps.find((s) => s.id === 'step-t1')!.status).toBe('running')
    expect(lastTurnOn(harness, t1Thread)).toBeDefined()
    void t2Thread
    fx.service.dispose()
  })

  it('leadBriefTierC:false keeps the legacy Tier C flow', async () => {
    const { harness, fx, runId, t1Thread } = await start({ leadBriefTierC: false })
    const before = harness.sentTurns.length
    await replyOnThread(harness, t1Thread, '@lead [blocked:tier_c] 契约矛盾')
    const live = fx.service.getTeamRun(runId)!
    expect(live.activeBlocker?.leadBriefing).toBeUndefined()
    expect(harness.sentTurns.slice(before).some((t) => t.text.includes('Tier C 出方案'))).toBe(false)
    fx.service.dispose()
  })
})
