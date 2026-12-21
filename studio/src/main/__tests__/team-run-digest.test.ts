import { describe, expect, it } from 'vitest'
import { buildRunDigest, MAX_RUN_DIGEST_CHARS } from '../services/team-run-notices'
import type { TeamRunRecord } from '../../shared/ipc-contract'
import type { ParsedAcceptanceCase } from '../services/plan-importer'

function makeCompletedRun(overrides: Partial<TeamRunRecord> = {}): TeamRunRecord {
  const start = 1_700_000_000_000
  return {
    id: 'team_wf_pro_4b',
    projectId: 'proj_1',
    sourceThreadId: 'thr_src',
    coordinatorThreadId: 'thr_lead',
    coordinatorProvider: 'claude',
    coordinatorModelId: 'claude-opus-4-6',
    coordinatorEffort: 'high',
    executionMode: 'auto',
    costProfile: 'eco',
    userPrompt: 'WF-PRO-4b 调用活动缺陷修复与二轮复验',
    title: 'WF-PRO-4b 调用活动缺陷修复与二轮复验',
    summary: '修复活动列表筛选与二轮复验',
    kind: 'bug',
    priority: 'p1',
    status: 'completed',
    verifyOutcome: 'verified',
    totalUsage: {
      inputTokens: 12000,
      outputTokens: 3400,
      cachedInputTokens: 0,
      totalTokens: 15400,
      turns: 4
    },
    steps: [
      {
        id: 'step-impl',
        order: 1,
        title: '一体实施修复',
        description: '修复筛选条件与分页参数',
        roleKey: 'impl',
        roleName: '一体实施',
        teamSlot: 'implementer',
        workerHandle: 'impl',
        provider: 'codex',
        modelId: 'gpt-5',
        effort: 'medium',
        targetFiles: ['src/api/activity.ts'],
        acceptanceCriteria: '',
        dependsOn: [],
        enabled: true,
        status: 'completed',
        roundCount: 2,
        workItemStepId: null,
        threadId: 'thr_impl',
        summary: '已修复调用活动状态筛选与分页偏移量，单测全部通过。',
        changedFiles: [],
        error: null,
        startedAt: start,
        completedAt: start + 120_000,
        durationMs: 120_000
      },
      {
        id: 'step-verify',
        order: 2,
        title: '测试验收',
        description: '逐条核验 AC',
        roleKey: 'tester',
        roleName: '测试验收',
        teamSlot: 'tester',
        workerHandle: 'tester',
        provider: 'claude',
        modelId: 'claude-sonnet-4-6',
        effort: 'medium',
        targetFiles: [],
        acceptanceCriteria: '',
        dependsOn: ['step-impl'],
        enabled: true,
        status: 'completed',
        roundCount: 2,
        workItemStepId: null,
        threadId: 'thr_tester',
        summary: '二轮复验核心回归通过，AC-02/AC-04/AC-22 因测试环境缺少第三方回调而保持受限。',
        changedFiles: [],
        error: null,
        startedAt: start + 120_000,
        completedAt: start + 210_000,
        durationMs: 90_000
      }
    ],
    acceptanceOutcomes: [
      { code: 'AC-01', status: 'passed', evidence: '接口筛选返回正确' },
      { code: 'AC-02', status: 'limited', evidence: '测试环境无外部回调凭证' },
      { code: 'AC-04', status: 'limited', evidence: '沙箱禁用了短信通道' },
      { code: 'AC-22', status: 'limited', evidence: '缺少历史归档样本数据' }
    ],
    changedFiles: [
      { path: 'src/api/activity.ts', additions: 42, deletions: 12 },
      { path: 'src/components/ActivityTable.tsx', additions: 18, deletions: 5 }
    ],
    boardMessages: [],
    pendingApproval: null,
    planId: null,
    workItemId: null,
    baseCommit: 'abc123',
    finalCommit: 'def456',
    error: null,
    createdAt: start,
    startedAt: start,
    completedAt: start + 210_000,
    updatedAt: start + 210_000,
    ...overrides
  }
}

describe('buildRunDigest (AC-07, AC-08)', () => {
  it('lists every limited and unverified AC verbatim on WF-PRO-4b shaped run', () => {
    const acceptCases: ParsedAcceptanceCase[] = [
      { code: 'AC-01', title: '筛选列表', priority: 'p0', stepsMd: '', expectedMd: '', status: 'pending', sourceLine: 1 },
      { code: 'AC-02', title: '外部回调', priority: 'p1', stepsMd: '', expectedMd: '', status: 'pending', sourceLine: 2 },
      { code: 'AC-04', title: '短信通知', priority: 'p1', stepsMd: '', expectedMd: '', status: 'pending', sourceLine: 3 },
      { code: 'AC-22', title: '历史归档', priority: 'p2', stepsMd: '', expectedMd: '', status: 'pending', sourceLine: 4 },
      { code: 'AC-99', title: '弱网重连回退', priority: 'p2', stepsMd: '', expectedMd: '', status: 'pending', sourceLine: 5 }
    ]

    const digest = buildRunDigest(makeCompletedRun(), { acceptCases })
    expect(digest.length).toBeLessThanOrEqual(MAX_RUN_DIGEST_CHARS)
    expect(digest).toContain('Bug 修复')
    expect(digest).toContain('已完成并归档')
    expect(digest).toContain('@impl（第 2 轮）')
    expect(digest).toContain('@tester（第 2 轮）')
    expect(digest).toContain('通过 1 条')
    expect(digest).toContain('受限 3 条')
    expect(digest).toContain('未验证 1 条')
    expect(digest).toContain('AC-02（受限）：测试环境无外部回调凭证')
    expect(digest).toContain('AC-04（受限）：沙箱禁用了短信通道')
    expect(digest).toContain('AC-22（受限）：缺少历史归档样本数据')
    expect(digest).toContain('AC-99（未验证）：弱网重连回退')
    expect(digest).toContain('2 个文件（+60 / -17）')
    expect(digest).toContain('**遗留项**')
  })

  it('includes failed step and full error (>80 chars) for failed runs', () => {
    const longErr =
      'TypeScript compilation failed across multiple packages because shared contract types changed unexpectedly in apps/server/src/index.ts with missing export FooBarBazQux.'
    const run = makeCompletedRun({
      status: 'failed',
      error: longErr,
      steps: [
        {
          ...makeCompletedRun().steps[0]!,
          status: 'failed',
          error: '编译失败'
        }
      ]
    })
    const digest = buildRunDigest(run)
    expect(digest).toContain('执行失败')
    expect(digest).toContain('**失败原因**')
    expect(digest).toContain('#1 一体实施修复')
    expect(digest).toContain(longErr)
    expect(digest.length).toBeLessThanOrEqual(MAX_RUN_DIGEST_CHARS)
  })

  it('compresses overly long runs to <= 1500 chars while preserving leftovers and acceptance', () => {
    const manySteps = Array.from({ length: 20 }, (_, i) => ({
      ...makeCompletedRun().steps[0]!,
      id: `step-${i}`,
      order: i + 1,
      title: `非常长的步骤名称 ${i + 1}`,
      summary: `这一步完成了大量重构与边界修复工作，涉及多个模块和接口适配，并且全部局部检查已经顺利通过。`.repeat(2)
    }))
    const manyFiles = Array.from({ length: 25 }, (_, i) => ({
      path: `apps/server/src/modules/very-long-module-name-${i}/service.ts`,
      additions: 10,
      deletions: 2
    }))
    const digest = buildRunDigest(
      makeCompletedRun({
        steps: manySteps,
        changedFiles: manyFiles
      })
    )
    expect(digest.length).toBeLessThanOrEqual(MAX_RUN_DIGEST_CHARS)
    expect(digest).toContain('**结论**')
    expect(digest).toContain('**遗留项**')
    expect(digest).toContain('AC-02')
  })
})
