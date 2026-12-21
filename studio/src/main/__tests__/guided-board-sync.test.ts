import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PlanSyncRepository } from '../services/plan-file-sync'
import { PlanFileSyncService } from '../services/plan-file-sync'
import { importPlanFileWithSync, importPlanMarkdownWithSync } from '../services/plan-import-bridge'
import {
  allocateGuidedPlanBundlePaths,
  buildGuidedSpecMarkdown,
  normalizePlanToStandardTasks,
  setSpecHandoffStatus
} from '../services/guided-plan-helper'
import { parsePlanMarkdown } from '../services/plan-importer'
import { TeamCollabStore } from '../services/team-collab-store'
import { TeamOrchestratorService } from '../services/team-orchestrator-service'
import type { TeamRunRecord } from '../../shared/ipc-contract'
import { createMockEngine } from './helpers/team-orchestrator-harness'

function createRealPlanBridgeForHarness(harness: ReturnType<typeof createMockEngine>) {
  const repo: PlanSyncRepository = {
    getProject: (pid) => harness.engine.getProject(pid),
    listPlans: (pid) => Array.from(harness.plans.values()).filter((p) => p.projectId === pid),
    getPlan: (planId) => harness.plans.get(planId) ?? null,
    getPlanBySourcePath: (pid, sourcePath) =>
      Array.from(harness.plans.values()).find(
        (p) => p.projectId === pid && p.sourcePath === sourcePath
      ) ?? null,
    createPlan: (input) => harness.engine.createPlan(input),
    updatePlan: (planId, patch) => harness.engine.updatePlan!(planId, patch),
    listWorkItemsByPlan: (pid, planId) => harness.engine.listWorkItems!(pid, { planId }),
    listWorkItemsByProject: (pid) => harness.engine.listWorkItems!(pid),
    createWorkItem: (input) => harness.engine.createWorkItem(input),
    updateWorkItem: (wiId, patch) => harness.engine.updateWorkItem(wiId, patch),
    createWorkItemStep: (input) => harness.engine.createWorkItemStep(input),
    updateWorkItemStep: (stepId, patch) => harness.engine.updateWorkItemStep(stepId, patch)
  }
  const planSyncService = new PlanFileSyncService({ repo })
  const watchSpy = vi.spyOn(planSyncService, 'watchProjectPlans').mockResolvedValue(undefined)
  const deps = {
    engine: {
      getProject: (pid: string) => harness.engine.getProject(pid),
      getPlan: (planId: string) => harness.plans.get(planId) ?? null,
      updatePlan: (planId: string, patch: Parameters<NonNullable<typeof harness.engine.updatePlan>>[1]) =>
        harness.engine.updatePlan!(planId, patch),
      listSpecPackages: (pid: string) => harness.engine.listSpecPackages!(pid),
      createSpecPackage: (input: Parameters<NonNullable<typeof harness.engine.createSpecPackage>>[0]) =>
        harness.engine.createSpecPackage!(input),
      updateSpecPackage: (
        id: string,
        patch: Parameters<NonNullable<typeof harness.engine.updateSpecPackage>>[1]
      ) => harness.engine.updateSpecPackage!(id, patch)
    },
    planSyncService,
    emitWorkEvent: () => {},
    emitPmEvent: () => {}
  }

  return {
    planSyncService,
    watchSpy,
    importPlanFile: vi.fn((projectId, relPath, options) =>
      importPlanFileWithSync(deps, projectId, relPath, options)
    ),
    importPlanMarkdown: vi.fn((projectId, bundle, options) =>
      importPlanMarkdownWithSync(deps, projectId, bundle, options)
    )
  }
}

function makeSeedGuidedRun(
  overrides: Partial<TeamRunRecord> = {}
): TeamRunRecord {
  const now = Date.now()
  return {
    id: 'run_board_sync_1',
    projectId: 'proj_1',
    sourceThreadId: 'thr_src',
    coordinatorThreadId: null,
    coordinatorProvider: 'claude',
    coordinatorModelId: 'opus',
    coordinatorEffort: 'high',
    executionMode: 'auto',
    costProfile: 'balanced',
    flowKind: 'guided_plan',
    planStorageMode: 'repo_and_db',
    userPrompt: '支持导出 CSV 与进度追踪',
    title: '支持导出 CSV',
    summary: '支持导出 CSV 与进度追踪',
    kind: 'feature',
    priority: 'p1',
    status: 'planning',
    steps: [],
    boardMessages: [],
    pendingApproval: null,
    planId: null,
    workItemId: null,
    specPackageId: null,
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

const STANDARD_FROZEN_IMPL = [
  '---',
  'title: 支持导出 CSV',
  'spec: csv-export.md',
  'accept: csv-export-accept.md',
  'impl_status: not_started',
  'revision: 1',
  '---',
  '',
  '# 支持导出 CSV · 实施任务',
  '',
  '- [ ] T1 [P1] 后端流式导出接口',
  '  - 修改：`src/main/export.ts`',
  '  - [ ] T1.1 编写流式写出函数',
  '  - [ ] T1.2 增加 UTF-8 BOM 头',
  '- [ ] T2 [P1] 前端导出按钮',
  '  - 修改：`src/renderer/ExportButton.tsx`',
  '  - [ ] T2.1 绑定导出事件'
].join('\n')

describe('Guided board sync & standard plan import (T3, AC-07..AC-11)', () => {
  const tempDirs: string[] = []
  const makeDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'wb-guided-board-sync-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('idempotently updates frontmatter handoff_status/impl_status and normalizes arbitrary plans to standard tasks (T3.1, T3.2)', async () => {
    const root = makeDir()
    const paths = await allocateGuidedPlanBundlePaths(root, 'demo')
    expect(paths.nativePath).toBe('.coding/plans/demo-native.md')

    const spec = buildGuidedSpecMarkdown({
      title: 'Demo',
      summary: 'Summary',
      slug: 'demo',
      handoffStatus: 'drafting'
    })
    expect(spec).toContain('handoff_status: drafting')

    const frozen = setSpecHandoffStatus(spec, 'frozen')
    expect(frozen).toContain('handoff_status: frozen')
    expect(setSpecHandoffStatus(frozen, 'frozen')).toBe(frozen)

    const returned = setSpecHandoffStatus(frozen, 'accepting', 'returned')
    expect(returned).toContain('handoff_status: accepting')
    expect(returned).toContain('impl_status: returned')

    const cleared = setSpecHandoffStatus(returned, 'done', null)
    expect(cleared).toContain('handoff_status: done')
    expect(cleared).not.toContain('impl_status:')

    // Numbered steps plan -> normalized into T1..Tn parseable by parsePlanMarkdown
    const rawPlan = [
      '# 按钮防抖改造',
      '',
      '1. 在 `src/hooks/useDebounce.ts` 新增防抖工具',
      '2. 在 `src/components/SubmitBtn.tsx` 接入防抖'
    ].join('\n')
    const normalized = normalizePlanToStandardTasks(rawPlan, {
      title: '按钮防抖改造',
      slug: 'debounce'
    })
    const parsed = parsePlanMarkdown(normalized)
    expect(parsed.tasks).toHaveLength(2)
    expect(parsed.tasks[0]?.code).toBe('T1')
    expect(parsed.tasks[0]?.modifyFiles).toContain('src/hooks/useDebounce.ts')
    expect(parsed.tasks[1]?.code).toBe('T2')
  })

  it('imports file-mode frozen plan via standard bridge, keeps zero tasks pre-freeze, sets parentId, watches plans, and avoids duplicate cards on re-import (AC-07, AC-08, AC-09)', async () => {
    const dataDir = makeDir()
    const repoDir = makeDir()
    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    const bridge = createRealPlanBridgeForHarness(harness)

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: async () => 'base1',
        getWorkingDiffStats: async () => []
      },
      importPlanFile: bridge.importPlanFile,
      importPlanMarkdown: bridge.importPlanMarkdown,
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const seed = store.saveRun(makeSeedGuidedRun({ planStorageMode: 'repo_and_db' }))
    const specMd = buildGuidedSpecMarkdown({
      title: '支持导出 CSV',
      summary: '支持导出 CSV 与进度追踪',
      slug: 'csv-export',
      handoffStatus: 'drafting'
    })
    const nativeMd = '# 原始计划草稿\n\n- [ ] 草稿步骤 A'

    // Pre-freeze: requirement card + draft plan + SpecPackage + -native.md archived; ZERO task cards
    const opened = await service.openGuidedRequirement(seed, {
      specMd,
      nativeMd,
      initialStage: 'plan',
      slug: 'csv-export'
    })
    expect(opened.workItemId).toBeTruthy()
    expect(opened.planId).toBeTruthy()
    expect(opened.specPackageId).toBeTruthy()
    expect(opened.guidedBundle?.specPath).toBe('.coding/plans/csv-export.md')
    expect(opened.guidedBundle?.nativePath).toBe('.coding/plans/csv-export-native.md')
    expect(existsSync(join(repoDir, opened.guidedBundle!.specPath!))).toBe(true)
    expect(existsSync(join(repoDir, opened.guidedBundle!.nativePath!))).toBe(true)
    expect(existsSync(join(repoDir, opened.guidedBundle!.implPath!))).toBe(false)
    expect(harness.plans.get(opened.planId!)?.status).toBe('draft')
    expect(harness.plans.get(opened.planId!)?.sourcePath).toBeNull()
    expect(harness.specPackages.get(opened.specPackageId!)?.stage).toBe('plan')
    expect(harness.workItems.get(opened.workItemId!)?.status).toBe('planning')
    // Only the 1 requirement card exists; ZERO task cards pre-freeze (AC-08) and -native.md not imported (AC-07)
    expect(Array.from(harness.workItems.values())).toHaveLength(1)
    expect(bridge.importPlanFile).not.toHaveBeenCalled()

    // Freeze: writes -impl.md, updates handoff_status: frozen, calls standard importPlanFile
    const committed = await service.commitFrozenPlan(opened, STANDARD_FROZEN_IMPL)
    expect(bridge.importPlanFile).toHaveBeenCalledWith(
      'proj_1',
      '.coding/plans/csv-export-impl.md',
      expect.objectContaining({
        activate: true,
        syncSpecPackage: true,
        autoImported: true,
        parentWorkItemId: opened.workItemId
      })
    )
    expect(bridge.watchSpy).toHaveBeenCalledWith('proj_1')

    expect(committed.tasks).toHaveLength(2)
    const t1 = committed.tasks.find((t) => t.code === 'T1')!
    const t2 = committed.tasks.find((t) => t.code === 'T2')!
    expect(t1.parentId).toBe(opened.workItemId)
    expect(t2.parentId).toBe(opened.workItemId)
    expect(JSON.parse(t1.metaJson).requirementWorkItemId).toBe(opened.workItemId)
    expect(harness.engine.getWorkItem(t1.id)?.steps).toHaveLength(2)
    expect(harness.engine.getWorkItem(t2.id)?.steps).toHaveLength(1)
    expect(harness.workItems.get(opened.workItemId!)?.status).toBe('in_progress')
    expect(harness.plans.get(committed.run.planId!)?.status).toBe('active')
    expect(harness.specPackages.get(committed.run.specPackageId!)?.stage).toBe('implementing')
    expect(readFileSync(join(repoDir, '.coding/plans/csv-export.md'), 'utf8')).toContain(
      'handoff_status: frozen'
    )

    // Re-importing does NOT create duplicate cards and preserves existing parentId
    await service.commitFrozenPlan(committed.run, STANDARD_FROZEN_IMPL)
    const taskCardsAfterReimport = Array.from(harness.workItems.values()).filter(
      (wi) => wi.id !== opened.workItemId
    )
    expect(taskCardsAfterReimport).toHaveLength(2)
    expect(taskCardsAfterReimport.every((wi) => wi.parentId === opened.workItemId)).toBe(true)

    // Commit accept cases writes -accept.md and refreshes SpecPackage.testMd
    const acceptMd = '# 验收清单\n\n### AC-01 [导出][P0] 导出 CSV 正常\n- 期望：包含 UTF-8 BOM\n'
    const afterAccept = await service.commitAcceptCases(committed.run, acceptMd)
    expect(existsSync(join(repoDir, '.coding/plans/csv-export-accept.md'))).toBe(true)
    expect(harness.specPackages.get(afterAccept.specPackageId!)?.testMd).toContain('AC-01')

    service.dispose()
  })

  it('produces identical board and SpecPackage structure in db_only mode without writing repo files (AC-11)', async () => {
    const dataDir = makeDir()
    const repoDir = makeDir()
    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    const bridge = createRealPlanBridgeForHarness(harness)

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: async () => 'base_db',
        getWorkingDiffStats: async () => []
      },
      importPlanFile: bridge.importPlanFile,
      importPlanMarkdown: bridge.importPlanMarkdown,
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const seed = store.saveRun(makeSeedGuidedRun({ planStorageMode: 'db_only' }))
    const specMd = buildGuidedSpecMarkdown({
      title: '支持导出 CSV',
      summary: 'db_only 模式',
      slug: 'csv-export',
      handoffStatus: 'drafting'
    })

    const opened = await service.openGuidedRequirement(seed, {
      specMd,
      nativeMd: '# 草稿',
      initialStage: 'plan'
    })
    expect(existsSync(join(repoDir, '.coding'))).toBe(false)
    expect(opened.guidedBundle).toEqual({
      specPath: null,
      nativePath: null,
      implPath: null,
      acceptPath: null
    })

    const committed = await service.commitFrozenPlan(opened, STANDARD_FROZEN_IMPL)
    expect(existsSync(join(repoDir, '.coding'))).toBe(false)
    expect(bridge.importPlanMarkdown).toHaveBeenCalledTimes(1)
    expect(committed.tasks).toHaveLength(2)
    expect(committed.tasks.every((t) => t.parentId === opened.workItemId)).toBe(true)
    expect(harness.engine.getWorkItem(committed.tasks[0]!.id)?.steps).toHaveLength(2)
    expect(harness.specPackages.get(committed.run.specPackageId!)?.stage).toBe('implementing')

    await service.commitAcceptCases(committed.run, '### AC-01 [DB][P0] 验收正常')
    expect(harness.specPackages.get(committed.run.specPackageId!)?.testMd).toContain('AC-01')
    expect(existsSync(join(repoDir, '.coding'))).toBe(false)

    service.dispose()
  })

  it('synchronizes every row of the Contract §8.2 stage mapping table via handoff_status/impl_status (AC-10)', async () => {
    const dataDir = makeDir()
    const repoDir = makeDir()
    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    const bridge = createRealPlanBridgeForHarness(harness)

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: async () => 'base_stage',
        getWorkingDiffStats: async () => []
      },
      importPlanFile: bridge.importPlanFile,
      importPlanMarkdown: bridge.importPlanMarkdown,
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const seed = store.saveRun(makeSeedGuidedRun({ planStorageMode: 'repo_and_db' }))
    const specMd = buildGuidedSpecMarkdown({
      title: '支持导出 CSV',
      summary: '阶段映射测试',
      slug: 'csv-export',
      handoffStatus: 'drafting'
    })

    let run = await service.openGuidedRequirement(seed, {
      specMd,
      initialStage: 'spec',
      slug: 'csv-export'
    })

    const readSpec = () => readFileSync(join(repoDir, '.coding/plans/csv-export.md'), 'utf8')
    const specStage = () => harness.specPackages.get(run.specPackageId!)?.stage
    const planStatus = () => harness.plans.get(run.planId!)?.status
    const reqStatus = () => harness.workItems.get(run.workItemId!)?.status

    // Row 1: requirements
    run = await service.syncGuidedBoardPhase(run, 'requirements')
    expect(readSpec()).toContain('handoff_status: drafting')
    expect(specStage()).toBe('spec')
    expect(reqStatus()).toBe('planning')

    // Row 2: planning / cold_read / freezing / awaiting_decision
    for (const prePhase of ['planning', 'cold_read', 'freezing', 'awaiting_decision'] as const) {
      run = await service.syncGuidedBoardPhase(run, prePhase)
      expect(readSpec()).toContain('handoff_status: drafting')
      expect(specStage()).toBe('plan')
      expect(planStatus()).toBe('draft')
      expect(reqStatus()).toBe('planning')
    }

    // Freeze then verify all post-freeze rows (derived via import bridge, NOT direct SpecPackage stage write!)
    const committed = await service.commitFrozenPlan(run, STANDARD_FROZEN_IMPL)
    run = committed.run
    const updateSpecSpy = vi.fn(harness.engine.updateSpecPackage!)
    harness.engine.updateSpecPackage = updateSpecSpy

    // Row 3: implementing
    run = await service.syncGuidedBoardPhase(run, 'implementing')
    expect(readSpec()).toContain('handoff_status: frozen')
    expect(specStage()).toBe('implementing')
    expect(planStatus()).toBe('active')
    expect(reqStatus()).toBe('in_progress')

    // Row 4: testing
    run = await service.syncGuidedBoardPhase(run, 'testing')
    expect(readSpec()).toContain('handoff_status: accepting')
    expect(specStage()).toBe('testing')
    expect(planStatus()).toBe('active')
    expect(reqStatus()).toBe('in_review')

    // Row 6: returned
    run = await service.syncGuidedBoardPhase(run, 'returned')
    expect(readSpec()).toContain('handoff_status: accepting')
    expect(readSpec()).toContain('impl_status: returned')
    expect(specStage()).toBe('testing')
    expect(planStatus()).toBe('active')
    expect(reqStatus()).toBe('in_progress')

    // Row 5: passed
    run = await service.syncGuidedBoardPhase(run, 'passed')
    expect(readSpec()).toContain('handoff_status: done')
    expect(readSpec()).not.toContain('impl_status:')
    expect(specStage()).toBe('archived')
    expect(planStatus()).toBe('done')
    expect(reqStatus()).toBe('done')

    // Row 7: smoke_review (smoke_only awaiting user board acceptance)
    run = await service.syncGuidedBoardPhase(run, 'smoke_review')
    expect(readSpec()).toContain('handoff_status: accepting')
    expect(specStage()).toBe('testing')
    expect(planStatus()).toBe('active')
    expect(reqStatus()).toBe('in_review')

    // Row 8: smoke_accepted (user accepted on board)
    run = await service.syncGuidedBoardPhase(run, 'smoke_accepted')
    expect(readSpec()).toContain('handoff_status: done')
    expect(specStage()).toBe('archived')
    expect(planStatus()).toBe('done')
    expect(reqStatus()).toBe('done')

    // All post-freeze SpecPackage updates came through bridge.importPlanFile (with specMd/planMd), never bare stage-only writes
    expect(updateSpecSpy).toHaveBeenCalled()
    for (const call of updateSpecSpy.mock.calls) {
      expect(call[1]).toHaveProperty('planId')
    }

    service.dispose()
  })
})
