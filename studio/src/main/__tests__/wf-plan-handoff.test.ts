import { mkdtempSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TeamCollabStore } from '../services/team-collab-store'
import { TeamOrchestratorService } from '../services/team-orchestrator-service'
import {
  cleanupTempDirs,
  createMockEngine,
  lastTurnOn,
  replyOnThread,
  settle
} from './helpers/team-orchestrator-harness'

const tempDirs: string[] = []
afterEach(() => {
  cleanupTempDirs(tempDirs)
})
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'wb-wf-plan-'))
  tempDirs.push(dir)
  return dir
}

describe('Workflow plan handoff verbatim preservation (T2)', () => {
  it('preserves full plan text (decisions, constraints, code blocks, verify commands), uses plan H1 title, excludes smoke items from task count, and warns about underspecified tasks', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    await mkdir(join(repoDir, '.git', 'info'), { recursive: true })
    await writeFile(join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8')

    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    const chatThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: '随便聊一下',
      provider: 'claude',
      modelId: 'claude-sonnet-4-6',
      effort: 'high'
    })

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: async () => 'abc123',
        getWorkingDiffStats: async () => []
      },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const initial = await service.startWorkflowRun({
      projectId: 'proj_1',
      sourceThreadId: chatThread.id,
      workflowMode: 'do',
      prompt: '帮我把登录刷新改成单飞锁，具体你定'
    })

    const richPlan = [
      '# 登录刷新单飞锁重构',
      '',
      '## 目标与改动范围',
      '- 已拍板决策：使用进程内 Map<string, Promise<string>>，不引入 Redis。',
      '- 约束：不能修改公开导出的 `refreshToken(userId: string)` 签名。',
      '',
      '## 任务清单',
      '- [ ] T1 增加单飞锁管理器',
      '  - 修改：`src/auth/refresh.ts`',
      '  - 做法：按 userId 复用进行中的 Promise，finally 中清理',
      '  ```ts',
      '  const inflight = new Map<string, Promise<string>>()',
      '  ```',
      '- [ ] T2 清理遗留日志',
      '',
      '## 验证与冒烟检查项',
      '- [ ] 执行 `pnpm --dir studio test` 全绿',
      '- [ ] 手动验证并发 5 次刷新只发 1 次请求',
      '- [ ] 核对 token 过期时能正常清理 inflight'
    ].join('\n')

    await replyOnThread(harness, chatThread.id, richPlan)
    await vi.waitFor(() => {
      expect(service.getTeamRun(initial.id)?.status).toBe('awaiting_approval')
    })

    const gated = service.getTeamRun(initial.id)!
    const fileContent = await readFile(join(repoDir, gated.tempPlanPaths!.implPath), 'utf8')

    // Full verbatim content preserved in both file and guidedPlanMarkdown
    for (const snippet of [
      '使用进程内 Map<string, Promise<string>>，不引入 Redis',
      '不能修改公开导出的 `refreshToken(userId: string)` 签名',
      'const inflight = new Map<string, Promise<string>>()',
      'pnpm --dir studio test',
      '手动验证并发 5 次刷新只发 1 次请求'
    ]) {
      expect(fileContent).toContain(snippet)
      expect(gated.guidedPlanMarkdown).toContain(snippet)
    }

    // Plan title replaces user prompt title
    expect(gated.title).toBe('登录刷新单飞锁重构')

    // Task count excludes smoke section checkboxes (2 tasks, NOT 5)
    expect(gated.pendingApproval?.detail).toContain('共 2 项任务')
    // Underspecified task warning included in /do gate detail
    expect(gated.pendingApproval?.detail).toContain('以下任务缺少文件或做法：T2 清理遗留日志')

    service.dispose()
  })

  it('extracts full plan from native `plan` turn item even when assistant `text` is only one sentence', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    await mkdir(join(repoDir, '.git', 'info'), { recursive: true })
    await writeFile(join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8')

    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    const chatThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: '原生计划测试',
      provider: 'claude',
      modelId: 'claude-sonnet-4-6',
      effort: 'high'
    })

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: async () => 'abc123',
        getWorkingDiffStats: async () => []
      },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const initial = await service.startWorkflowRun({
      projectId: 'proj_1',
      sourceThreadId: chatThread.id,
      workflowMode: 'do',
      prompt: '优化缓存失效策略'
    })

    const sent = lastTurnOn(harness, chatThread.id)!
    const nativePlanMd = [
      '# 缓存失效策略升级',
      '',
      '## 约束',
      '- 禁止在读路径上同步阻塞写磁盘。',
      '',
      '## 任务清单',
      '- [ ] T1 为缓存条目增加版本号 `src/cache/store.ts`',
      '  - 做法：写入时递增 version，读取不匹配即淘汰',
      '- [ ] T2 补充失效单测 `src/cache/store.test.ts`'
    ].join('\n')

    harness.setThreadTurns(chatThread.id, [
      {
        id: sent.turnId,
        threadId: chatThread.id,
        seq: 1,
        role: 'assistant',
        status: 'completed',
        provider: 'claude',
        modelId: 'claude-sonnet-4-6',
        effort: 'high',
        userText: '',
        attachments: [],
        usage: null,
        createdAt: Date.now(),
        completedAt: Date.now(),
        durationMs: 50,
        items: [
          {
            id: 'item_plan',
            turnId: sent.turnId,
            seq: 1,
            kind: 'plan',
            text: '',
            status: 'completed',
            meta: null,
            plan: {
              source: 'claude_exit_plan',
              markdown: nativePlanMd,
              entries: []
            },
            updatedAt: Date.now()
          },
          {
            id: 'item_text',
            turnId: sent.turnId,
            seq: 2,
            kind: 'text',
            text: '我已生成完整计划，请确认。',
            status: 'completed',
            meta: null,
            updatedAt: Date.now()
          }
        ]
      }
    ])

    harness.emitEvent({
      type: 'turn.completed',
      threadId: chatThread.id,
      turnId: sent.turnId,
      status: 'completed',
      durationMs: 50,
      usage: null
    })
    await harness.flushEvents()
    await settle(10)

    await vi.waitFor(() => {
      expect(service.getTeamRun(initial.id)?.status).toBe('awaiting_approval')
    })

    const gated = service.getTeamRun(initial.id)!
    const fileContent = await readFile(join(repoDir, gated.tempPlanPaths!.implPath), 'utf8')
    expect(gated.title).toBe('缓存失效策略升级')
    expect(fileContent).toContain('禁止在读路径上同步阻塞写磁盘')
    expect(fileContent).toContain('写入时递增 version，读取不匹配即淘汰')
    expect(gated.guidedPlanMarkdown).toContain('禁止在读路径上同步阻塞写磁盘')

    service.dispose()
  })

  it('preserves full verbatim content when adopting an existing `.coding/plans/x.md` file', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    await mkdir(join(repoDir, '.coding', 'plans'), { recursive: true })
    const existingPlan = [
      '# 现有迁移方案',
      '',
      '## 关键决策',
      '- 严禁删除旧列，保留一个版本用于回滚。',
      '',
      '## 任务清单',
      '- [ ] T1 新增迁移脚本 `src/db/migrate.ts`',
      '  - 做法：幂等检查列是否存在',
      '',
      '## 冒烟测试',
      '- [ ] 重复执行迁移脚本 2 次不报错',
      '- [ ] 旧版本服务仍可读取数据'
    ].join('\n')
    await writeFile(join(repoDir, '.coding', 'plans', 'migrate.md'), existingPlan, 'utf8')

    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    const chatThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: '数据库迁移',
      provider: 'claude',
      modelId: 'claude-sonnet-4-6',
      effort: 'high'
    })

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: async () => 'abc123',
        getWorkingDiffStats: async () => []
      },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const run = await service.startWorkflowRun({
      projectId: 'proj_1',
      sourceThreadId: chatThread.id,
      workflowMode: 'do',
      prompt: '按 .coding/plans/migrate.md 执行'
    })

    expect(run.status).toBe('awaiting_approval')
    expect(run.title).toBe('现有迁移方案')
    const fileContent = await readFile(join(repoDir, run.tempPlanPaths!.implPath), 'utf8')
    expect(fileContent).toContain('严禁删除旧列，保留一个版本用于回滚')
    expect(fileContent).toContain('幂等检查列是否存在')
    expect(fileContent).toContain('重复执行迁移脚本 2 次不报错')
    expect(run.guidedPlanMarkdown).toContain('严禁删除旧列，保留一个版本用于回滚')
    // Only 1 executable task (2 smoke items excluded)
    expect(run.pendingApproval?.detail).toContain('共 1 项任务')

    service.dispose()
  })
})
