import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  appendContextPackEntry,
  buildContextPackHandoffInstruction,
  buildInitialTaskContextPack,
  extractHandoffContext,
  extractRuntimeContextNotes,
  redactPotentialSecrets
} from '../services/task-context-pack'
import { allocateTempPlanPaths, writeTempPlanFile } from '../services/temp-plan-manager'
import { TeamCollabStore } from '../services/team-collab-store'
import { TeamOrchestratorService } from '../services/team-orchestrator-service'
import {
  createMockEngine,
  replyOnThread
} from './helpers/team-orchestrator-harness'
import { vi } from 'vitest'

const dirsToClean: string[] = []

afterEach(async () => {
  while (dirsToClean.length > 0) {
    const dir = dirsToClean.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('task-context-pack', () => {
  it('redacts inline secrets while preserving env var names and config paths', () => {
    const raw =
      'API_KEY=sk-1234567890abcdefghijklmnop 使用 process.env.OPENAI_API_KEY，口令：supersecret99，路径 ~/.env'
    const redacted = redactPotentialSecrets(raw)
    expect(redacted).not.toContain('sk-1234567890abcdefghijklmnop')
    expect(redacted).not.toContain('supersecret99')
    expect(redacted).toContain('process.env.OPENAI_API_KEY')
    expect(redacted).toContain('~/.env')
  })

  it('builds a 5-section context pack and appends runtime notes safely', async () => {
    const root = await mkdtemp(join(tmpdir(), 'studio-ctx-pack-'))
    dirsToClean.push(root)
    const paths = await allocateTempPlanPaths(root, 'ctx-demo')

    const pack = buildInitialTaskContextPack({
      title: '重构支付回调',
      existingPlanPath: paths.implPath,
      conversationDigest: [
        '本地测试端口 9608，使用 Node 24',
        '凭证引用：process.env.STRIPE_WEBHOOK_SECRET（见 ~/.env.local）',
        '已拍板：统一走 /team 自动闭环',
        '禁止修改公共网关超时配置'
      ].join('\n'),
      extraDecisions: ['用户确认需新增测试用例']
    })

    expect(pack).toContain('## 环境与配置')
    expect(pack).toContain('## 口令与凭证引用（仅引用，禁明文）')
    expect(pack).toContain('## 已拍板决策')
    expect(pack).toContain('## 硬性约束与边界')
    expect(pack).toContain('## 运行中追加记录')
    expect(pack).toContain('9608')
    expect(pack).toContain('process.env.STRIPE_WEBHOOK_SECRET')
    expect(pack).toContain('禁止修改公共网关超时配置')
    expect(pack).toContain('用户确认需新增测试用例')

    await writeTempPlanFile(root, paths.contextPath, pack)
    const notes = extractRuntimeContextNotes(
      '已完成修复\n- [context-note] 测试需先启动 mock-server 端口 9700\n[context-note] API_KEY=sk-abcdefghijklmnopqrstuvwx'
    )
    expect(notes).toHaveLength(2)
    expect(notes[1]).not.toContain('sk-abcdefghijklmnopqrstuvwx')

    const appended = await appendContextPackEntry(root, paths.contextPath, {
      source: 'implementer',
      bullets: notes,
      timestamp: Date.UTC(2026, 11, 22, 9, 30, 0)
    })
    expect(appended).toBe(true)

    const updated = await readFile(join(root, paths.contextPath), 'utf8')
    expect(updated).toContain('09:30:00 · implementer')
    expect(updated).toContain('mock-server 端口 9700')
    expect(buildContextPackHandoffInstruction(paths.contextPath)).toContain(paths.contextPath)
  })

  it('extracts ## 交接上下文 from plan Markdown into initial context pack, ignores 无, keeps identical output when absent, and redacts inline secrets (T11)', () => {
    const planWithHandoff = [
      '# 导出功能升级',
      '',
      '## 任务清单',
      '- [ ] T1 增加异步导出 `src/export.ts`',
      '',
      '## 交接上下文',
      '### 环境与配置',
      '- 使用 Node 24 与 SQLite WAL 模式',
      '### 凭证引用',
      '- API_KEY=sk-1234567890abcdefghijklmnop 改为读取 process.env.EXPORT_SIGN_KEY',
      '### 已拍板决策',
      '- 仅在计划中拍板：单次导出上限 5000 条，不做分片下载',
      '### 硬性约束',
      '- 无'
    ].join('\n')

    const extracted = extractHandoffContext(planWithHandoff)
    expect(extracted.envLines).toEqual(['使用 Node 24 与 SQLite WAL 模式'])
    expect(extracted.decisions).toEqual(['仅在计划中拍板：单次导出上限 5000 条，不做分片下载'])
    expect(extracted.constraints).toEqual([])
    expect(extracted.secretRefs[0]).not.toContain('sk-1234567890abcdefghijklmnop')
    expect(extracted.secretRefs[0]).toContain('process.env.EXPORT_SIGN_KEY')

    const pack = buildInitialTaskContextPack({
      title: '导出功能升级',
      conversationDigest: '我们讨论了导出优化需求。',
      planMarkdown: planWithHandoff
    })
    expect(pack).toContain('仅在计划中拍板：单次导出上限 5000 条，不做分片下载')
    expect(pack).toContain('使用 Node 24 与 SQLite WAL 模式')
    expect(pack).toContain('process.env.EXPORT_SIGN_KEY')
    expect(pack).not.toContain('sk-1234567890abcdefghijklmnop')

    // Plan without ## 交接上下文 yields identical result to omitting planMarkdown
    const planWithoutHandoff = '# 导出功能\n\n## 任务清单\n- [ ] T1 做点事 `src/a.ts`'
    expect(extractHandoffContext(planWithoutHandoff)).toEqual({
      envLines: [],
      secretRefs: [],
      decisions: [],
      constraints: []
    })
    const baseline = buildInitialTaskContextPack({
      title: '导出功能',
      conversationDigest: '本地端口 8080\n禁止修改旧路由'
    })
    const withNoHandoffPlan = buildInitialTaskContextPack({
      title: '导出功能',
      conversationDigest: '本地端口 8080\n禁止修改旧路由',
      planMarkdown: planWithoutHandoff
    })
    expect(withNoHandoffPlan).toBe(baseline)
  })

  it('appends newly added plan handoff decisions after freeze without overwriting runtime context entries (T11.3)', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'studio-ctx-t11-data-'))
    const repoDir = await mkdtemp(join(tmpdir(), 'studio-ctx-t11-repo-'))
    dirsToClean.push(dataDir, repoDir)
    await mkdir(join(repoDir, '.coding', 'plans'), { recursive: true })

    const v1Plan = [
      '# 缓存重构',
      '',
      '## 任务清单',
      '- [ ] T1 修改缓存层 `src/cache.ts`',
      '  - 做法：按 key 前缀隔离',
      '',
      '## 交接上下文',
      '### 环境与配置',
      '- 无',
      '### 凭证引用',
      '- 无',
      '### 已拍板决策',
      '- 初版决策：默认 TTL 为 300 秒',
      '### 硬性约束',
      '- 无'
    ].join('\n')
    await writeFile(join(repoDir, '.coding', 'plans', 'cache.md'), v1Plan, 'utf8')

    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    harness.engine.getEffectiveProjectPreference = () => ({
      provider: 'antigravity',
      modelId: 'gemini-helium',
      effort: 'high'
    })
    const chatThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: '缓存重构讨论',
      provider: 'antigravity',
      modelId: 'gemini-helium',
      effort: 'high'
    })
    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: { getHeadCommit: async () => 'abc123', getWorkingDiffStats: async () => [] },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const run = await service.startWorkflowRun({
      projectId: 'proj_1',
      sourceThreadId: chatThread.id,
      workflowMode: 'team',
      testPolicy: 'smoke_only',
      prompt: '按 .coding/plans/cache.md 执行'
    })
    const ctxPath = run.tempPlanPaths!.contextPath!
    const ctxAfterFreeze = await readFile(join(repoDir, ctxPath), 'utf8')
    expect(ctxAfterFreeze).toContain('初版决策：默认 TTL 为 300 秒')

    // Cold-read adds a runtime [context-note] and asks for revision
    const implThreadId = run.roleThreads!['implementer']!
    await replyOnThread(
      harness,
      implThreadId,
      '## 疑问与风险\n缺少最大条目限制\n## 结论\n需修正计划\n[context-note] 发现生产 Redis 版本为 7.2'
    )
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_cold_read_verdict')
    })

    // Coordinator revises plan after freeze with a new decision -> appended without losing runtime note!
    const v2Plan = [
      '# 缓存重构',
      '',
      '## 任务清单',
      '- [ ] T1 修改缓存层 `src/cache.ts`',
      '  - 做法：按 key 前缀隔离并限制上限 10000 条',
      '',
      '## 交接上下文',
      '### 环境与配置',
      '- 无',
      '### 凭证引用',
      '- 无',
      '### 已拍板决策',
      '- 初版决策：默认 TTL 为 300 秒',
      '- 修订新增决策：内存缓存上限 10000 条，采用 LRU 淘汰',
      '### 硬性约束',
      '- 无',
      '',
      '结论：修正计划'
    ].join('\n')
    await replyOnThread(harness, chatThread.id, v2Plan)
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_cold_read')
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.retryCount).toBe(1)
    })

    const ctxAfterRevise = await readFile(join(repoDir, ctxPath), 'utf8')
    expect(ctxAfterRevise).toContain('初版决策：默认 TTL 为 300 秒')
    expect(ctxAfterRevise).toContain('发现生产 Redis 版本为 7.2')
    expect(ctxAfterRevise).toContain('修订新增决策：内存缓存上限 10000 条，采用 LRU 淘汰')

    service.dispose()
  })
})
