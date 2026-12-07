import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentChatEngine } from '@aidevlib/agent-chat-engine'
import type { PmSyncEvent, WorkSyncEvent } from '../../shared/ipc-contract'
import { PmWorkflowService } from '../services/pm-workflow-service'
import { parsePlanMarkdown } from '../services/plan-importer'

const tempDirs: string[] = []
const engines: AgentChatEngine[] = []

function createTempHarness(): {
  rootDir: string
  projectDir: string
  engine: AgentChatEngine
  pmEvents: PmSyncEvent[]
  workEvents: WorkSyncEvent[]
  service: PmWorkflowService
} {
  const rootDir = mkdtempSync(join(tmpdir(), 'workbench-pm-workflow-'))
  tempDirs.push(rootDir)

  const projectDir = join(rootDir, 'demo-project')
  mkdirSync(projectDir, { recursive: true })

  const engine = new AgentChatEngine({ dbPath: join(rootDir, 'workbench.db') })
  engines.push(engine)

  const pmEvents: PmSyncEvent[] = []
  const workEvents: WorkSyncEvent[] = []

  const service = new PmWorkflowService({
    engine,
    onPmEvent: (event) => pmEvents.push(event),
    onWorkEvent: (event) => workEvents.push(event)
  })

  return { rootDir, projectDir, engine, pmEvents, workEvents, service }
}

afterEach(async () => {
  while (engines.length > 0) {
    const engine = engines.pop()
    if (engine) {
      await engine.dispose()
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('PmWorkflowService', () => {
  it('generates Spec/Plan/Test docs embedding project AGENTS.md red lines and advances stage', async () => {
    const { projectDir, engine, pmEvents, service } = createTempHarness()
    writeFileSync(
      join(projectDir, 'AGENTS.md'),
      '# 团队红线\n- 反嵌套容器规范：禁止卡片套卡片\n- 选中态无边框浅色填充\n- 聚焦环防裁切 p-1 -m-1\n',
      'utf8'
    )

    const project = engine.addProject(projectDir, 'Demo App')
    engine.ensureDefaultProjectRoles(project.id)
    const milestone = engine.createMilestone({
      projectId: project.id,
      title: 'v1.0 MVP',
      status: 'active'
    })
    const spec = engine.createSpecPackage({
      projectId: project.id,
      milestoneId: milestone.id,
      title: '用户权限中心',
      summary: '支持 RBAC 角色管理与审批流闭环'
    })

    const result = await service.generateSpecPackageDocs({
      specPackageId: spec.id,
      extraInstruction: '确保移动端响应式兼容'
    })

    expect(result.mode).toBe('template')
    expect(result.specPackage.stage).toBe('spec')
    expect(result.specPackage.specMd).toContain('反嵌套容器规范')
    expect(result.specPackage.specMd).toContain('确保移动端响应式兼容')
    expect(result.specPackage.specMd).toContain(milestone.code)
    expect(result.specPackage.testMd).toContain('反嵌套容器')
    expect(result.specPackage.testMd).toContain('聚焦环防裁切')

    // Generated planMd must be cleanly parseable by plan-importer.ts
    const parsedPlan = parsePlanMarkdown(result.specPackage.planMd)
    expect(parsedPlan.tasks.length).toBeGreaterThanOrEqual(3)
    expect(parsedPlan.tasks.every((t) => t.steps.length > 0)).toBe(true)

    expect(pmEvents.some((e) => e.type === 'spec.updated' && e.specPackage.id === spec.id)).toBe(
      true
    )
  })

  it('supports selective targets and falls back cleanly when useAgent fails', async () => {
    const { projectDir, engine, service } = createTempHarness()
    const project = engine.addProject(projectDir, 'Demo App')
    const spec = engine.createSpecPackage({
      projectId: project.id,
      title: '导出中心',
      planMd: '# Custom Plan\n- [ ] Keep this intact'
    })

    vi.spyOn(engine, 'sendTurn').mockRejectedValueOnce(new Error('Provider offline'))

    const result = await service.generateSpecPackageDocs({
      specPackageId: spec.id,
      targets: ['spec'],
      useAgent: true
    })

    expect(result.mode).toBe('template')
    expect(result.specPackage.specMd).toContain('导出中心')
    expect(result.specPackage.planMd).toBe('# Custom Plan\n- [ ] Keep this intact')
  })

  it('decomposes plan_md into linked work_items with deduplication, role inference, and replaceExisting', async () => {
    const { projectDir, engine, pmEvents, workEvents, service } = createTempHarness()
    const project = engine.addProject(projectDir, 'Demo App')
    const roles = engine.ensureDefaultProjectRoles(project.id)
    const backendRole = roles.find((r) => r.roleKey === 'backend')
    const frontendRole = roles.find((r) => r.roleKey === 'frontend')

    const milestone = engine.createMilestone({
      projectId: project.id,
      title: 'Sprint 1',
      status: 'active'
    })
    const spec = engine.createSpecPackage({
      projectId: project.id,
      milestoneId: milestone.id,
      title: '支付模块',
      stage: 'plan',
      planMd: [
        '# 支付模块实施计划',
        '## 实施计划',
        '### T-01 [P0] [backend] 实现订单回调验签接口',
        '- [ ] 校验签名与防重放',
        '- [ ] 持久化支付流水',
        '### T-02 [P1] [frontend] 构建收银台支付状态页',
        '- [ ] 轮询订单状态并展示结果'
      ].join('\n')
    })

    const first = await service.decomposeSpecPackage({ specPackageId: spec.id })
    expect(first.createdWorkItems).toHaveLength(2)
    expect(first.skippedCount).toBe(0)
    expect(first.specPackage.stage).toBe('implementing')

    const backendTask = first.createdWorkItems.find((w) => w.title.includes('验签'))
    const frontendTask = first.createdWorkItems.find((w) => w.title.includes('收银台'))
    expect(backendTask?.milestoneId).toBe(milestone.id)
    expect(backendTask?.specPackageId).toBe(spec.id)
    expect(backendTask?.assigneeRoleId).toBe(backendRole?.id)
    expect(backendTask?.steps?.length).toBe(2)
    expect(frontendTask?.assigneeRoleId).toBe(frontendRole?.id)

    expect(workEvents.filter((e) => e.type === 'workItem.updated')).toHaveLength(2)
    expect(pmEvents.some((e) => e.type === 'spec.updated')).toBe(true)

    // Second call skips duplicates
    const second = await service.decomposeSpecPackage({ specPackageId: spec.id })
    expect(second.createdWorkItems).toHaveLength(0)
    expect(second.skippedCount).toBe(2)

    // replaceExisting deletes previous items and recreates cleanly
    const replaced = await service.decomposeSpecPackage({
      specPackageId: spec.id,
      replaceExisting: true
    })
    expect(replaced.createdWorkItems).toHaveLength(2)
    expect(workEvents.filter((e) => e.type === 'workItem.deleted')).toHaveLength(2)
    expect(engine.listWorkItems(project.id, { specPackageId: spec.id })).toHaveLength(2)
  })

  it('records and updates role sign-offs per role and stage', () => {
    const { projectDir, engine, pmEvents, service } = createTempHarness()
    const project = engine.addProject(projectDir, 'Demo App')
    const roles = engine.ensureDefaultProjectRoles(project.id)
    const reviewerRole = roles.find((r) => r.roleKey === 'reviewer')!
    const qaRole = roles.find((r) => r.roleKey === 'qa')!

    const spec = engine.createSpecPackage({
      projectId: project.id,
      title: '搜索索引升级',
      stage: 'spec'
    })

    const first = service.signoffSpecPackage({
      specPackageId: spec.id,
      roleId: reviewerRole.id,
      status: 'changes_requested',
      reviewerName: '阿风',
      comment: '补充降级策略'
    })
    expect(first).not.toBeNull()

    const second = service.signoffSpecPackage({
      specPackageId: spec.id,
      roleId: reviewerRole.id,
      status: 'approved',
      reviewerName: '阿风',
      comment: '修改后确认通过'
    })
    const third = service.signoffSpecPackage({
      specPackageId: spec.id,
      roleId: qaRole.id,
      stage: 'testing',
      status: 'approved',
      comment: '测试通过'
    })

    const parsed = JSON.parse(third!.roleSignoffsJson) as Array<{
      roleId: string
      stage: string
      status: string
      comment: string
    }>
    expect(parsed).toHaveLength(2)
    expect(parsed.find((s) => s.roleId === reviewerRole.id)?.status).toBe('approved')
    expect(parsed.find((s) => s.roleId === reviewerRole.id)?.comment).toBe('修改后确认通过')
    expect(parsed.find((s) => s.roleId === qaRole.id)?.stage).toBe('testing')
    expect(second?.id).toBe(spec.id)
    expect(pmEvents.filter((e) => e.type === 'spec.updated').length).toBeGreaterThanOrEqual(3)
  })

  it('archives spec package with stats, sign-offs, and writes safe file inside project root', async () => {
    const { projectDir, engine, service } = createTempHarness()
    const project = engine.addProject(projectDir, 'Demo App')
    const roles = engine.ensureDefaultProjectRoles(project.id)
    const reviewer = roles.find((r) => r.roleKey === 'reviewer')!
    const milestone = engine.createMilestone({
      projectId: project.id,
      title: 'Release 1.2',
      status: 'active'
    })

    const spec = engine.createSpecPackage({
      projectId: project.id,
      milestoneId: milestone.id,
      title: 'Auth Token Refresh',
      summary: '安全刷新与吊销机制',
      specMd: '# Spec\n核心双 Token 刷新链路'
    })

    engine.createWorkItem({
      projectId: project.id,
      milestoneId: milestone.id,
      specPackageId: spec.id,
      kind: 'task',
      title: '实现 Refresh API',
      status: 'done'
    })
    engine.createWorkItem({
      projectId: project.id,
      milestoneId: milestone.id,
      specPackageId: spec.id,
      kind: 'task',
      title: '补充前端无感续期',
      status: 'in_progress'
    })

    service.signoffSpecPackage({
      specPackageId: spec.id,
      roleId: reviewer.id,
      status: 'approved',
      reviewerName: '指挥官',
      comment: '准予归档'
    })

    const archived = await service.archiveSpecPackage({ specPackageId: spec.id })
    expect(archived.specPackage.stage).toBe('archived')
    expect(archived.specPackage.archivedAt).toBeTypeOf('number')
    expect(archived.archivePath).toMatch(/^docs\/archives\/s-\d+-auth-token-refresh\.md$/)

    const diskPath = join(projectDir, archived.archivePath!)
    expect(existsSync(diskPath)).toBe(true)
    const diskContent = readFileSync(diskPath, 'utf8')
    expect(diskContent).toContain('Auth Token Refresh')
    expect(diskContent).toContain('1/2（50%）')
    expect(diskContent).toContain('实现 Refresh API')
    expect(diskContent).toContain('准予归档')
  })
})
