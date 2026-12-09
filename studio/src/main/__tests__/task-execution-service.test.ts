import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  ChangedFileStat,
  CreateEntityLinkInput,
  EngineStreamEvent,
  EntityLinkRecord,
  PlanRecord,
  ProjectRecord,
  SendTurnInput,
  ThreadKind,
  ThreadRecord,
  UpdateWorkItemPatch,
  WorkItemFilter,
  WorkItemRecord,
  WorkItemStatus
} from '@aidevlib/agent-chat-engine'
import type { WorkSyncEvent } from '../../shared/ipc-contract'
import {
  commitProjectChanges,
  getHeadCommit,
  getWorkingDiffStats
} from '../services/git-lite-service'
import {
  compileWorkItemContextPacket,
  TaskExecutionService,
  type TaskExecutionEngine,
  type TaskExecutionGitService,
  type TaskExecutionPlanSyncService
} from '../services/task-execution-service'

class FakeExecutionEngine implements TaskExecutionEngine {
  projects = new Map<string, ProjectRecord>()
  plans = new Map<string, PlanRecord>()
  workItems = new Map<string, WorkItemRecord>()
  threads = new Map<string, ThreadRecord>()
  entityLinks: EntityLinkRecord[] = []
  runningThreads = new Set<string>()
  sentTurns: SendTurnInput[] = []
  sendTurnError: Error | null = null

  private readonly listeners = new Set<(event: EngineStreamEvent) => void>()
  private seq = 0

  onEvent(listener: (event: EngineStreamEvent) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  emitEvent(event: EngineStreamEvent): void {
    for (const listener of this.listeners) {
      listener(event)
    }
  }

  get listenerCount(): number {
    return this.listeners.size
  }

  getProject(projectId: string): ProjectRecord | null {
    return this.projects.get(projectId) ?? null
  }

  getPlan(planId: string): PlanRecord | null {
    return this.plans.get(planId) ?? null
  }

  getWorkItem(workItemId: string): WorkItemRecord | null {
    const item = this.workItems.get(workItemId)
    return item ? { ...item, steps: item.steps ? item.steps.map((s) => ({ ...s })) : [] } : null
  }

  listWorkItems(projectId: string, filter?: WorkItemFilter): WorkItemRecord[] {
    return Array.from(this.workItems.values())
      .filter((item) => {
        if (item.projectId !== projectId) return false
        if (filter?.kind && item.kind !== filter.kind) return false
        if (filter?.status && item.status !== filter.status) return false
        if (filter?.planId !== undefined && item.planId !== filter.planId) return false
        if (filter?.moduleTag && item.moduleTag !== filter.moduleTag) return false
        return true
      })
      .map((item) => ({ ...item }))
  }

  updateWorkItem(workItemId: string, patch: UpdateWorkItemPatch): WorkItemRecord | null {
    const current = this.workItems.get(workItemId)
    if (!current) return null
    const next: WorkItemRecord = {
      ...current,
      ...(patch.planId !== undefined ? { planId: patch.planId } : {}),
      ...(patch.parentId !== undefined ? { parentId: patch.parentId } : {}),
      ...(patch.code !== undefined ? { code: patch.code } : {}),
      ...(patch.kind !== undefined ? { kind: patch.kind } : {}),
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.descriptionMd !== undefined ? { descriptionMd: patch.descriptionMd } : {}),
      ...(patch.acceptanceMd !== undefined ? { acceptanceMd: patch.acceptanceMd } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
      ...(patch.moduleTag !== undefined ? { moduleTag: patch.moduleTag } : {}),
      ...(patch.labelsJson !== undefined ? { labelsJson: patch.labelsJson } : {}),
      ...(patch.metaJson !== undefined ? { metaJson: patch.metaJson } : {}),
      ...(patch.activeThreadId !== undefined ? { activeThreadId: patch.activeThreadId } : {}),
      ...(patch.baseCommit !== undefined ? { baseCommit: patch.baseCommit } : {}),
      ...(patch.headCommit !== undefined ? { headCommit: patch.headCommit } : {}),
      ...(patch.changedFilesJson !== undefined ? { changedFilesJson: patch.changedFilesJson } : {}),
      ...(patch.sortOrder !== undefined ? { sortOrder: patch.sortOrder } : {}),
      ...(patch.completedAt !== undefined ? { completedAt: patch.completedAt } : {}),
      updatedAt: Date.now()
    }
    this.workItems.set(workItemId, next)
    return { ...next }
  }

  getThread(threadId: string): ThreadRecord | null {
    const thread = this.threads.get(threadId)
    return thread ? { ...thread } : null
  }

  createThread(input?: {
    projectId?: string | null
    title?: string
    provider?: ThreadRecord['provider']
    modelId?: string | null
    effort?: ThreadRecord['effort']
    workItemId?: string | null
    threadKind?: ThreadKind
  }): ThreadRecord {
    this.seq += 1
    const now = Date.now()
    const thread: ThreadRecord = {
      id: `thread-${this.seq}`,
      projectId: input?.projectId ?? null,
      title: input?.title ?? '新对话',
      titleSource: 'auto',
      provider: input?.provider ?? 'claude',
      modelId: input?.modelId ?? null,
      effort: input?.effort ?? null,
      nativeSessionId: null,
      pinned: false,
      archived: false,
      workItemId: input?.workItemId ?? null,
      threadKind: input?.threadKind ?? 'chat',
      createdAt: now,
      updatedAt: now
    }
    this.threads.set(thread.id, thread)
    return { ...thread }
  }

  linkThreadToWorkItem(
    threadId: string,
    workItemId: string | null,
    threadKind?: ThreadKind
  ): ThreadRecord | null {
    const current = this.threads.get(threadId)
    if (!current) return null
    const updated: ThreadRecord = {
      ...current,
      workItemId,
      ...(threadKind !== undefined ? { threadKind } : {}),
      updatedAt: Date.now()
    }
    this.threads.set(threadId, updated)
    return { ...updated }
  }

  isThreadRunning(threadId: string): boolean {
    return this.runningThreads.has(threadId)
  }

  async sendTurn(input: SendTurnInput): Promise<{ userTurnId: string; assistantTurnId: string }> {
    if (this.sendTurnError) {
      throw this.sendTurnError
    }
    this.seq += 1
    this.sentTurns.push(input)
    this.runningThreads.add(input.threadId)
    return {
      userTurnId: `user-turn-${this.seq}`,
      assistantTurnId: `asst-turn-${this.seq}`
    }
  }

  createEntityLink(input: CreateEntityLinkInput): EntityLinkRecord {
    this.seq += 1
    const existing = this.entityLinks.find(
      (link) =>
        link.projectId === input.projectId &&
        link.srcType === input.srcType &&
        link.srcId === input.srcId &&
        link.dstType === input.dstType &&
        link.dstId === input.dstId &&
        link.relation === input.relation
    )
    if (existing) return existing
    const record: EntityLinkRecord = {
      id: `link-${this.seq}`,
      ...input,
      createdAt: Date.now()
    }
    this.entityLinks.push(record)
    return record
  }
}

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function seedBaseFixtures(engine: FakeExecutionEngine, rootPath: string): {
  project: ProjectRecord
  plan: PlanRecord
  taskItem: WorkItemRecord
  bugItem: WorkItemRecord
} {
  const now = Date.now()
  const project: ProjectRecord = {
    id: 'proj-1',
    name: 'DemoRepo',
    rootPath,
    isGitRepo: true,
    sortOrder: 0,
    createdAt: now,
    lastOpenedAt: now,
    settingsJson: '{}'
  }
  const plan: PlanRecord = {
    id: 'plan-1',
    projectId: project.id,
    code: 'P-001',
    title: 'Phase 2 Board Plan',
    goal: 'Deliver board loop',
    status: 'active',
    sourcePath: 'docs/plans/phase2.md',
    contentHash: 'abc',
    lastSyncedAt: now,
    sortOrder: 0,
    createdAt: now,
    updatedAt: now
  }
  const taskItem: WorkItemRecord = {
    id: 'wi-task-1',
    projectId: project.id,
    planId: plan.id,
    parentId: null,
    code: 'T-001',
    kind: 'task',
    title: 'Implement IPC execution bridge',
    descriptionMd: 'Wire launch, accept, and reject actions cleanly.',
    acceptanceMd: 'All unit tests pass with zero lint warnings.',
    status: 'todo',
    priority: 'p1',
    moduleTag: 'ipc',
    labelsJson: '[]',
    metaJson: JSON.stringify({ sourceLine: 12 }),
    activeThreadId: null,
    baseCommit: null,
    headCommit: null,
    changedFilesJson: '[]',
    sortOrder: 0,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    steps: [
      {
        id: 'step-1',
        workItemId: 'wi-task-1',
        title: 'Add git diff helpers',
        isDone: true,
        sourceMarker: 'file_sync',
        sourceLine: 14,
        sortOrder: 0,
        updatedAt: now
      },
      {
        id: 'step-2',
        workItemId: 'wi-task-1',
        title: 'Build TaskExecutionService',
        isDone: false,
        sourceMarker: 'file_sync',
        sourceLine: 15,
        sortOrder: 1,
        updatedAt: now
      }
    ]
  }
  const bugItem: WorkItemRecord = {
    id: 'wi-bug-1',
    projectId: project.id,
    planId: null,
    parentId: null,
    code: 'B-007',
    kind: 'bug',
    title: 'Fix focus ring clipping on toolbar scroll',
    descriptionMd: 'Ring is cut off on the left edge.',
    acceptanceMd: 'Focus ring renders intact across all breakpoints.',
    status: 'todo',
    priority: 'p0',
    moduleTag: 'ui',
    labelsJson: '["regression"]',
    metaJson: JSON.stringify({
      severity: 'major',
      reproSteps: '1. Open board\n2. Focus filter input',
      errorLog: 'Visual overflow detected in toolbar'
    }),
    activeThreadId: null,
    baseCommit: null,
    headCommit: null,
    changedFilesJson: '[]',
    sortOrder: 1,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    steps: []
  }

  engine.projects.set(project.id, project)
  engine.plans.set(plan.id, plan)
  engine.workItems.set(taskItem.id, taskItem)
  engine.workItems.set(bugItem.id, bugItem)

  return { project, plan, taskItem, bugItem }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('compileWorkItemContextPacket', () => {
  it('compiles AGENTS.md (truncated cleanly), work item fields, checklist, plan path, bug meta, and extra instruction', async () => {
    const root = makeTempDir('wb-ctx-')
    const hugeAgentsContent = `# Repo Rules\n${'A'.repeat(5500)}`
    writeFileSync(join(root, 'AGENTS.md'), hugeAgentsContent, 'utf8')

    const engine = new FakeExecutionEngine()
    const { project, plan, taskItem, bugItem } = seedBaseFixtures(engine, root)

    const taskPrompt = await compileWorkItemContextPacket({
      projectRoot: project.rootPath,
      projectName: project.name,
      workItem: taskItem,
      plan,
      extraInstruction: 'Keep IPC strictly renderer-safe.'
    })

    expect(taskPrompt).toContain('[T-001] Implement IPC execution bridge')
    expect(taskPrompt).toContain('Mode: `implement`')
    expect(taskPrompt).toContain('`docs/plans/phase2.md`')
    expect(taskPrompt).toContain('- [x] Add git diff helpers')
    expect(taskPrompt).toContain('- [ ] Build TaskExecutionService')
    expect(taskPrompt).toContain('## Project Guidelines (AGENTS.md)')
    expect(taskPrompt).toContain('... [truncated to stay within context budget]')
    expect(taskPrompt).toContain('Keep IPC strictly renderer-safe.')
    expect(taskPrompt.length).toBeLessThan(6500)

    const bugPrompt = await compileWorkItemContextPacket({
      projectRoot: project.rootPath,
      projectName: project.name,
      workItem: bugItem
    })

    expect(bugPrompt).toContain('[B-007] Fix focus ring clipping on toolbar scroll')
    expect(bugPrompt).toContain('Mode: `fix_bug`')
    expect(bugPrompt).toContain('Severity: `major`')
    expect(bugPrompt).toContain('1. Open board')
    expect(bugPrompt).toContain('Visual overflow detected in toolbar')
  })
})

describe('TaskExecutionService lifecycle', () => {
  it('launches execution, captures baseCommit, links thread, moves to in_progress, and syncs plan file', async () => {
    const root = makeTempDir('wb-launch-')
    const engine = new FakeExecutionEngine()
    const { taskItem } = seedBaseFixtures(engine, root)

    const events: WorkSyncEvent[] = []
    const planSyncCalls: Array<{ planId: string; workItemId: string; status: WorkItemStatus }> = []
    const gitService: TaskExecutionGitService = {
      getHeadCommit: vi.fn(async () => 'base-sha-1111'),
      getWorkingDiffStats: vi.fn(async () => []),
      commitProjectChanges: vi.fn(async () => ({ ok: true, commitHash: 'commit-2222' }))
    }
    const planSyncService: TaskExecutionPlanSyncService = {
      writeWorkItemStatusToFile: vi.fn(async (input) => {
        planSyncCalls.push({
          planId: input.planId,
          workItemId: input.workItemId,
          status: input.status
        })
      })
    }

    const service = new TaskExecutionService({
      engine,
      gitService,
      planSyncService,
      onWorkEvent: (ev) => events.push(ev)
    })

    const res = await service.launchWorkItemExecution({
      workItemId: taskItem.id,
      extraInstruction: 'Focus on tests.'
    })

    expect(res.workItem.status).toBe('in_progress')
    expect(res.workItem.baseCommit).toBe('base-sha-1111')
    expect(res.workItem.activeThreadId).toBe(res.thread.id)
    expect(res.thread.workItemId).toBe(taskItem.id)
    expect(res.thread.threadKind).toBe('task_exec')
    expect(res.thread.title).toBe('[T-001] Implement IPC execution bridge')
    expect(res.turn.userTurnId).toBeTruthy()
    expect(res.turn.assistantTurnId).toBeTruthy()

    expect(engine.sentTurns).toHaveLength(1)
    expect(engine.sentTurns[0]?.threadId).toBe(res.thread.id)
    expect(engine.sentTurns[0]?.text).toContain('Focus on tests.')
    expect(planSyncCalls).toEqual([
      { planId: 'plan-1', workItemId: taskItem.id, status: 'in_progress' }
    ])
    expect(events).toHaveLength(1)
    expect(events[0]?.type).toBe('workItem.updated')

    // Concurrent execution check detects the running work item for another item, but excludes itself
    expect(service.checkConcurrentExecution('proj-1', 'wi-bug-1')?.id).toBe(taskItem.id)
    expect(service.checkConcurrentExecution('proj-1', taskItem.id)).toBeNull()

    service.dispose()
    expect(engine.listenerCount).toBe(0)
  })

  it('auto-collects git diff stats on turn.completed and moves in_progress -> in_review', async () => {
    const root = makeTempDir('wb-complete-')
    const engine = new FakeExecutionEngine()
    const { taskItem } = seedBaseFixtures(engine, root)

    const events: WorkSyncEvent[] = []
    const diffStats: ChangedFileStat[] = [
      { path: 'src/main/services/task-execution-service.ts', additions: 120, deletions: 0 },
      { path: 'src/shared/ipc-contract.ts', additions: 42, deletions: 3 }
    ]
    const gitService: TaskExecutionGitService = {
      getHeadCommit: vi.fn(async () => 'head-sha-2222'),
      getWorkingDiffStats: vi.fn(async () => diffStats),
      commitProjectChanges: vi.fn(async () => ({ ok: true, commitHash: 'commit-3333' }))
    }
    const planSyncCalls: WorkItemStatus[] = []
    const planSyncService: TaskExecutionPlanSyncService = {
      writeWorkItemStatusToFile: vi.fn(async (input) => {
        planSyncCalls.push(input.status)
      })
    }

    const service = new TaskExecutionService({
      engine,
      gitService,
      planSyncService,
      onWorkEvent: (ev) => events.push(ev)
    })

    const launched = await service.launchWorkItemExecution({ workItemId: taskItem.id })
    engine.runningThreads.delete(launched.thread.id)

    engine.emitEvent({
      type: 'turn.completed',
      threadId: launched.thread.id,
      turnId: launched.turn.assistantTurnId,
      status: 'completed',
      durationMs: 1200,
      usage: null
    })

    await service.flushPendingEvents()

    const after = engine.getWorkItem(taskItem.id)!
    expect(after.status).toBe('in_review')
    expect(after.headCommit).toBe('head-sha-2222')
    expect(JSON.parse(after.changedFilesJson)).toEqual(diffStats)
    expect(gitService.getWorkingDiffStats).toHaveBeenCalledWith(root, 'head-sha-2222')
    expect(planSyncCalls).toEqual(['in_progress', 'in_review'])
    expect(events.map((e) => e.type)).toEqual(['workItem.updated', 'workItem.updated'])

    service.dispose()
  })

  it('preserves partial diff stats on turn.failed and transitions to blocked only on hard failure', async () => {
    const root = makeTempDir('wb-fail-')
    const engine = new FakeExecutionEngine()
    const { taskItem } = seedBaseFixtures(engine, root)

    const partialDiff: ChangedFileStat[] = [{ path: 'src/a.ts', additions: 10, deletions: 2 }]
    const gitService: TaskExecutionGitService = {
      getHeadCommit: vi.fn(async () => 'base-sha'),
      getWorkingDiffStats: vi.fn(async () => partialDiff),
      commitProjectChanges: vi.fn(async () => ({ ok: true }))
    }
    const planSyncService: TaskExecutionPlanSyncService = {
      writeWorkItemStatusToFile: vi.fn(async () => {})
    }
    const events: WorkSyncEvent[] = []
    const service = new TaskExecutionService({
      engine,
      gitService,
      planSyncService,
      onWorkEvent: (ev) => events.push(ev)
    })

    const launched = await service.launchWorkItemExecution({ workItemId: taskItem.id })

    // Soft/recoverable failure keeps in_progress + stores partial diff & lastError
    engine.emitEvent({
      type: 'turn.failed',
      threadId: launched.thread.id,
      turnId: launched.turn.assistantTurnId,
      message: 'Transient network timeout',
      recoverable: true
    })
    await service.flushPendingEvents()

    const afterSoft = engine.getWorkItem(taskItem.id)!
    expect(afterSoft.status).toBe('in_progress')
    expect(JSON.parse(afterSoft.changedFilesJson)).toEqual(partialDiff)
    expect(JSON.parse(afterSoft.metaJson)).toMatchObject({ lastError: 'Transient network timeout' })

    // Hard failure transitions in_progress -> blocked with blockedReason
    engine.emitEvent({
      type: 'turn.failed',
      threadId: launched.thread.id,
      turnId: launched.turn.assistantTurnId,
      message: 'CLI binary not installed',
      recoverable: false
    })
    await service.flushPendingEvents()

    const afterHard = engine.getWorkItem(taskItem.id)!
    expect(afterHard.status).toBe('blocked')
    expect(JSON.parse(afterHard.metaJson)).toMatchObject({
      blockedReason: 'CLI binary not installed'
    })

    service.dispose()
  })

  it('accepts a reviewed work item with optional commit, records entity link, syncs [x], and moves to done', async () => {
    const root = makeTempDir('wb-accept-')
    const engine = new FakeExecutionEngine()
    const { taskItem, bugItem } = seedBaseFixtures(engine, root)

    engine.updateWorkItem(taskItem.id, { status: 'in_review', baseCommit: 'base-111' })
    engine.updateWorkItem(bugItem.id, { status: 'in_review', baseCommit: 'base-111' })

    const events: WorkSyncEvent[] = []
    const planSyncCalls: Array<{ workItemId: string; status: WorkItemStatus }> = []
    const gitService: TaskExecutionGitService = {
      getHeadCommit: vi.fn(async () => 'head-after-commit'),
      getWorkingDiffStats: vi.fn(async () => []),
      commitProjectChanges: vi.fn(async () => ({ ok: true, commitHash: 'commit-9999' }))
    }
    const planSyncService: TaskExecutionPlanSyncService = {
      writeWorkItemStatusToFile: vi.fn(async (input) => {
        planSyncCalls.push({ workItemId: input.workItemId, status: input.status })
      })
    }

    const service = new TaskExecutionService({
      engine,
      gitService,
      planSyncService,
      onWorkEvent: (ev) => events.push(ev)
    })

    const acceptTask = await service.acceptWorkItem({
      workItemId: taskItem.id,
      commitChanges: true,
      commitMessage: 'feat(T-001): complete execution bridge'
    })

    expect(acceptTask.commitHash).toBe('commit-9999')
    expect(acceptTask.workItem.status).toBe('done')
    expect(acceptTask.workItem.headCommit).toBe('commit-9999')
    expect(planSyncCalls).toEqual([{ workItemId: taskItem.id, status: 'done' }])
    expect(engine.entityLinks).toHaveLength(1)
    expect(engine.entityLinks[0]).toMatchObject({
      srcType: 'work_item',
      srcId: taskItem.id,
      dstType: 'commit',
      dstId: 'commit-9999',
      relation: 'implements'
    })

    const acceptBug = await service.acceptWorkItem({
      workItemId: bugItem.id,
      commitChanges: true
    })
    expect(acceptBug.workItem.status).toBe('done')
    expect(engine.entityLinks[1]).toMatchObject({
      srcType: 'work_item',
      srcId: bugItem.id,
      dstType: 'commit',
      dstId: 'commit-9999',
      relation: 'fixes'
    })
    expect(events.filter((e) => e.type === 'workItem.updated')).toHaveLength(2)

    service.dispose()
  })

  it('rejects a reviewed work item, moves in_review -> in_progress, reuses activeThreadId, and sends structured feedback', async () => {
    const root = makeTempDir('wb-reject-')
    const engine = new FakeExecutionEngine()
    const { taskItem } = seedBaseFixtures(engine, root)

    const gitService: TaskExecutionGitService = {
      getHeadCommit: vi.fn(async () => 'base-sha-1'),
      getWorkingDiffStats: vi.fn(async () => [{ path: 'src/foo.ts', additions: 5, deletions: 1 }]),
      commitProjectChanges: vi.fn(async () => ({ ok: true }))
    }
    const planSyncCalls: WorkItemStatus[] = []
    const planSyncService: TaskExecutionPlanSyncService = {
      writeWorkItemStatusToFile: vi.fn(async (input) => {
        planSyncCalls.push(input.status)
      })
    }
    const events: WorkSyncEvent[] = []
    const service = new TaskExecutionService({
      engine,
      gitService,
      planSyncService,
      onWorkEvent: (ev) => events.push(ev)
    })

    const launched = await service.launchWorkItemExecution({ workItemId: taskItem.id })
    engine.runningThreads.delete(launched.thread.id)

    // Complete first turn -> in_review
    engine.emitEvent({
      type: 'turn.completed',
      threadId: launched.thread.id,
      turnId: launched.turn.assistantTurnId,
      status: 'completed',
      durationMs: 500,
      usage: null
    })
    await service.flushPendingEvents()
    expect(engine.getWorkItem(taskItem.id)?.status).toBe('in_review')

    // Reject with blank feedback throws
    await expect(
      service.rejectWorkItem({ workItemId: taskItem.id, feedback: '   ' })
    ).rejects.toThrow()

    // Reject with real feedback reuses the same thread & sends follow-up prompt
    const rejected = await service.rejectWorkItem({
      workItemId: taskItem.id,
      feedback: 'Please also cover non-git folders with unit tests.'
    })

    expect(rejected.workItem.status).toBe('in_progress')
    expect(rejected.thread.id).toBe(launched.thread.id)
    expect(engine.sentTurns).toHaveLength(2)
    expect(engine.sentTurns[1]?.threadId).toBe(launched.thread.id)
    expect(engine.sentTurns[1]?.text).toContain('Please also cover non-git folders with unit tests.')
    expect(engine.sentTurns[1]?.text).toContain('src/foo.ts')
    expect(planSyncCalls).toEqual(['in_progress', 'in_review', 'in_progress'])

    service.dispose()
  })

  it('runs plan_preflight in read-only plan executionMode, injects triad metadata, and preserves work item status', async () => {
    const root = makeTempDir('wb-preflight-')
    const engine = new FakeExecutionEngine()
    const { project, plan, taskItem } = seedBaseFixtures(engine, root)

    const updated = engine.updateWorkItem(taskItem.id, {
      metaJson: JSON.stringify({
        sourceLine: 12,
        dependsOn: ['T1'],
        modifyFiles: ['src/app.ts'],
        outOfScope: 'Do not touch auth',
        smokeAcs: ['AC-01']
      })
    })!
    expect(updated.status).toBe('todo')

    const gitService: TaskExecutionGitService = {
      getHeadCommit: vi.fn(async () => 'base-sha-preflight'),
      getWorkingDiffStats: vi.fn(async () => []),
      commitProjectChanges: vi.fn(async () => ({ ok: true }))
    }
    const planSyncCalls: WorkItemStatus[] = []
    const planSyncService: TaskExecutionPlanSyncService = {
      writeWorkItemStatusToFile: vi.fn(async (input) => {
        planSyncCalls.push(input.status)
      })
    }
    const service = new TaskExecutionService({
      engine,
      gitService,
      planSyncService,
      onWorkEvent: () => {}
    })

    const launched = await service.launchWorkItemExecution({
      workItemId: taskItem.id,
      mode: 'plan_preflight'
    })

    // Status MUST stay 'todo' and turn MUST be sent with executionMode: 'plan'
    expect(launched.workItem.status).toBe('todo')
    expect((JSON.parse(launched.workItem.metaJson) as Record<string, unknown>).lastExecutionMode).toBe(
      'plan_preflight'
    )
    expect(engine.sentTurns).toHaveLength(1)
    expect(engine.sentTurns[0]?.executionMode).toBe('plan')
    expect(engine.sentTurns[0]?.text).toContain('STRICTLY READ-ONLY PLAN PREFLIGHT')
    expect(engine.sentTurns[0]?.text).toContain('plan_preflight')
    expect(engine.sentTurns[0]?.text).toContain('T1')
    expect(engine.sentTurns[0]?.text).toContain('src/app.ts')
    expect(engine.sentTurns[0]?.text).toContain('Do not touch auth')
    expect(engine.sentTurns[0]?.text).toContain('AC-01')

    engine.runningThreads.delete(launched.thread.id)
    engine.emitEvent({
      type: 'turn.completed',
      threadId: launched.thread.id,
      turnId: launched.turn.assistantTurnId,
      status: 'completed',
      durationMs: 320,
      usage: null
    })
    await service.flushPendingEvents()

    // Completion of preflight preserves original status, stamps planPreflightAt, and clears transient lastExecutionMode
    const afterPreflight = engine.getWorkItem(taskItem.id)!
    expect(afterPreflight.status).toBe('todo')
    expect(planSyncCalls).toEqual([])
    const meta = JSON.parse(afterPreflight.metaJson) as Record<string, unknown>
    expect(typeof meta.planPreflightAt).toBe('number')
    expect(meta.planPreflightAt as number).toBeGreaterThan(0)
    expect(meta.lastExecutionMode).toBeUndefined()
    expect(plan.projectId).toBe(project.id)

    service.dispose()
  })
})

describe('git-lite-service execution helpers', () => {
  it('returns safe empty results without throwing on non-git folders', async () => {
    const nonGitDir = makeTempDir('wb-nongit-')
    await expect(getHeadCommit(nonGitDir)).resolves.toBeNull()
    await expect(getWorkingDiffStats(nonGitDir)).resolves.toEqual([])
    const commitRes = await commitProjectChanges(nonGitDir, 'test commit')
    expect(commitRes.ok).toBe(false)
    expect(commitRes.error).toBeTruthy()
  })

  it('captures HEAD, collects tracked + untracked file diff stats, and commits changes cleanly', async () => {
    const repoDir = makeTempDir('wb-gitrepo-')
    execFileSync('git', ['init'], { cwd: repoDir })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir })
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repoDir })

    writeFileSync(join(repoDir, 'README.md'), 'line 1\nline 2\n', 'utf8')
    execFileSync('git', ['add', '-A'], { cwd: repoDir })
    execFileSync('git', ['commit', '-m', 'chore: init'], { cwd: repoDir })

    const baseHead = await getHeadCommit(repoDir)
    expect(baseHead).toMatch(/^[0-9a-f]{40}$/)

    // Modify tracked file & add new untracked nested file
    writeFileSync(join(repoDir, 'README.md'), 'line 1\nline 2 updated\nline 3\n', 'utf8')
    mkdirSync(join(repoDir, 'src'), { recursive: true })
    writeFileSync(join(repoDir, 'src/new-file.ts'), 'export const a = 1\nexport const b = 2\n', 'utf8')

    const stats = await getWorkingDiffStats(repoDir, baseHead)
    expect(stats).toEqual([
      { path: 'README.md', additions: 2, deletions: 1 },
      { path: 'src/new-file.ts', additions: 2, deletions: 0 }
    ])

    // Empty message is rejected safely
    const emptyMsg = await commitProjectChanges(repoDir, '   ')
    expect(emptyMsg.ok).toBe(false)

    // Valid commit succeeds and advances HEAD
    const commitRes = await commitProjectChanges(repoDir, 'feat: add new file')
    expect(commitRes.ok).toBe(true)
    expect(commitRes.commitHash).toMatch(/^[0-9a-f]{40}$/)
    expect(commitRes.commitHash).not.toBe(baseHead)

    // Diff against baseCommit still captures changes made since baseCommit!
    const statsSinceBase = await getWorkingDiffStats(repoDir, baseHead)
    expect(statsSinceBase).toEqual([
      { path: 'README.md', additions: 2, deletions: 1 },
      { path: 'src/new-file.ts', additions: 2, deletions: 0 }
    ])
  })
})
