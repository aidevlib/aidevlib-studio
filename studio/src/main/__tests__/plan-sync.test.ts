import { afterEach, describe, expect, it } from 'vitest'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  classifyBlockerTier,
  computeContentHash,
  discoverCandidatePlanFiles,
  extractMarkdownCheckboxes,
  parseMarkdownFrontmatter,
  parsePlanBundle,
  parsePlanMarkdown,
  resolveInRepo
} from '../services/plan-importer'
import {
  PlanFileSyncService,
  type CreatePlanInput,
  type CreateWorkItemInput,
  type CreateWorkItemStepInput,
  type PlanSyncedEvent,
  type PlanSyncPlanRecord,
  type PlanSyncProject,
  type PlanSyncRepository,
  type PlanSyncWorkItemRecord,
  type PlanSyncWorkItemStepRecord,
  type UpdatePlanPatch,
  type UpdateWorkItemPatch,
  type UpdateWorkItemStepPatch
} from '../services/plan-file-sync'

class InMemoryPlanSyncRepo implements PlanSyncRepository {
  projects = new Map<string, PlanSyncProject>()
  plans = new Map<string, PlanSyncPlanRecord>()
  workItems = new Map<string, PlanSyncWorkItemRecord>()
  steps = new Map<string, PlanSyncWorkItemStepRecord>()

  private planSeq = 0
  private itemSeq = 0
  private stepSeq = 0

  addProject(id: string, rootPath: string): PlanSyncProject {
    const project: PlanSyncProject = { id, rootPath }
    this.projects.set(id, project)
    return project
  }

  getProject(projectId: string): PlanSyncProject | null {
    return this.projects.get(projectId) ?? null
  }

  listPlans(projectId: string): PlanSyncPlanRecord[] {
    return Array.from(this.plans.values())
      .filter((p) => p.projectId === projectId)
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
  }

  getPlan(planId: string): PlanSyncPlanRecord | null {
    return this.plans.get(planId) ?? null
  }

  getPlanBySourcePath(projectId: string, sourcePath: string): PlanSyncPlanRecord | null {
    for (const plan of this.plans.values()) {
      if (plan.projectId === projectId && plan.sourcePath === sourcePath) {
        return plan
      }
    }
    return null
  }

  createPlan(input: CreatePlanInput): PlanSyncPlanRecord {
    this.planSeq += 1
    const id = `plan-${this.planSeq}`
    const now = Date.now()
    const record: PlanSyncPlanRecord = {
      id,
      projectId: input.projectId,
      code: input.code ?? `P-${String(this.planSeq).padStart(3, '0')}`,
      title: input.title,
      goal: input.goal ?? '',
      status: input.status ?? 'active',
      sourcePath: input.sourcePath ?? null,
      contentHash: input.contentHash ?? '',
      lastSyncedAt: input.lastSyncedAt ?? null,
      sortOrder: input.sortOrder ?? this.planSeq - 1,
      createdAt: now,
      updatedAt: now
    }
    this.plans.set(id, record)
    return { ...record }
  }

  updatePlan(planId: string, patch: UpdatePlanPatch): PlanSyncPlanRecord | null {
    const existing = this.plans.get(planId)
    if (!existing) return null
    const updated: PlanSyncPlanRecord = {
      ...existing,
      ...patch,
      updatedAt: Date.now()
    }
    this.plans.set(planId, updated)
    return { ...updated }
  }

  listWorkItemsByPlan(projectId: string, planId: string): PlanSyncWorkItemRecord[] {
    return Array.from(this.workItems.values())
      .filter((item) => item.projectId === projectId && item.planId === planId)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((item) => ({
        ...item,
        steps: Array.from(this.steps.values())
          .filter((s) => s.workItemId === item.id)
          .sort((a, b) => a.sortOrder - b.sortOrder)
          .map((s) => ({ ...s }))
      }))
  }

  listWorkItemsByProject(projectId: string): PlanSyncWorkItemRecord[] {
    return Array.from(this.workItems.values())
      .filter((item) => item.projectId === projectId)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((item) => ({
        ...item,
        steps: Array.from(this.steps.values())
          .filter((s) => s.workItemId === item.id)
          .sort((a, b) => a.sortOrder - b.sortOrder)
          .map((s) => ({ ...s }))
      }))
  }

  createWorkItem(input: CreateWorkItemInput): PlanSyncWorkItemRecord {
    const code = input.code ?? `T-${String(this.itemSeq + 1).padStart(3, '0')}`
    const duplicate = Array.from(this.workItems.values()).some(
      (item) => item.projectId === input.projectId && item.code === code
    )
    if (duplicate) {
      throw new Error(`UNIQUE constraint failed: work_items.project_id, work_items.code (${code})`)
    }
    this.itemSeq += 1
    const id = `wi-${this.itemSeq}`
    const record: PlanSyncWorkItemRecord = {
      id,
      projectId: input.projectId,
      planId: input.planId ?? null,
      code,
      kind: input.kind,
      title: input.title,
      descriptionMd: input.descriptionMd ?? '',
      acceptanceMd: input.acceptanceMd ?? '',
      status: input.status ?? 'todo',
      priority: input.priority ?? 'p2',
      moduleTag: input.moduleTag ?? '',
      metaJson: input.metaJson ?? '{}',
      sortOrder: input.sortOrder ?? this.itemSeq - 1
    }
    this.workItems.set(id, record)
    return { ...record, steps: [] }
  }

  updateWorkItem(workItemId: string, patch: UpdateWorkItemPatch): PlanSyncWorkItemRecord | null {
    const existing = this.workItems.get(workItemId)
    if (!existing) return null
    const updated: PlanSyncWorkItemRecord = {
      ...existing,
      ...patch
    }
    this.workItems.set(workItemId, updated)
    return { ...updated }
  }

  createWorkItemStep(input: CreateWorkItemStepInput): PlanSyncWorkItemStepRecord {
    this.stepSeq += 1
    const id = `step-${this.stepSeq}`
    const record: PlanSyncWorkItemStepRecord = {
      id,
      workItemId: input.workItemId,
      title: input.title,
      isDone: Boolean(input.isDone),
      sourceMarker: input.sourceMarker ?? 'manual',
      sourceLine: input.sourceLine ?? null,
      sortOrder: input.sortOrder ?? this.stepSeq - 1,
      updatedAt: Date.now()
    }
    this.steps.set(id, record)
    return { ...record }
  }

  updateWorkItemStep(
    stepId: string,
    patch: UpdateWorkItemStepPatch
  ): PlanSyncWorkItemStepRecord | null {
    const existing = this.steps.get(stepId)
    if (!existing) return null
    const updated: PlanSyncWorkItemStepRecord = {
      ...existing,
      ...patch,
      updatedAt: Date.now()
    }
    this.steps.set(stepId, updated)
    return { ...updated }
  }
}

const tempDirs: string[] = []
const activeServices: PlanFileSyncService[] = []

function makeTempDir(prefix = 'wb-plan-sync-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

afterEach(() => {
  while (activeServices.length > 0) {
    activeServices.pop()?.dispose()
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('plan-importer', () => {
  it('parses Antigravity plans with frontmatter, Proposed Changes, file actions, checklists, and exact sourceLine', () => {
    const md = [
      '---',
      'title: Phase 2 Sync Engine',
      'status: active',
      '---',
      '# Phase 2 Sync Engine',
      '',
      '## Goal Description',
      'Build bidirectional Markdown and SQLite plan synchronization.',
      '',
      '## User Review Required',
      '> [!IMPORTANT]',
      '> Confirm 3s anti-loop TTL.',
      '',
      '## Proposed Changes',
      '',
      '### Main Services',
      'Core parsing and file sync services.',
      '',
      '#### [NEW] [plan-importer.ts](file:///repo/src/main/services/plan-importer.ts)',
      '- [x] Parse YAML frontmatter',
      '- [/] Ignore fenced code blocks',
      '',
      '#### [MODIFY] [register-ipc.ts](file:///repo/src/main/ipc/register-ipc.ts)',
      '- [ ] Wire plan sync channels',
      '',
      '### Renderer Board',
      '#### [NEW] BoardView.tsx',
      '- Render 5 swimlanes',
      '- Support drag and drop',
      '',
      '## Verification Plan',
      '- [ ] Run vitest suite',
      '* [x] Run oxlint with 0 warnings'
    ].join('\n')

    const parsed = parsePlanMarkdown(md, { sourcePath: 'docs/plans/phase2-sync.md' })

    expect(parsed.title).toBe('Phase 2 Sync Engine')
    expect(parsed.frontmatter).toEqual({ title: 'Phase 2 Sync Engine', status: 'active' })
    expect(parsed.goal).toContain('Build bidirectional Markdown and SQLite plan synchronization.')
    expect(parsed.detectedFormat).toBe('antigravity')
    expect(parsed.contentHash).toBe(computeContentHash(md))
    expect(parsed.contentHash).toHaveLength(64)

    expect(parsed.tasks).toHaveLength(3)

    const [mainServices, rendererBoard, verification] = parsed.tasks
    expect(mainServices?.title).toBe('Main Services')
    expect(mainServices?.sourceLine).toBe(16)
    expect(mainServices?.status).toBe('in_progress')
    expect(mainServices?.steps).toHaveLength(3)
    expect(mainServices?.steps[0]).toMatchObject({
      title: 'Parse YAML frontmatter',
      isDone: true,
      sourceLine: 20
    })
    expect(mainServices?.steps[1]).toMatchObject({
      title: 'Ignore fenced code blocks',
      isDone: false,
      isInProgress: true,
      sourceLine: 21
    })
    expect(mainServices?.steps[2]).toMatchObject({
      title: 'Wire plan sync channels',
      isDone: false,
      sourceLine: 24
    })

    expect(rendererBoard?.title).toBe('Renderer Board')
    expect(rendererBoard?.status).toBe('todo')
    expect(rendererBoard?.steps).toHaveLength(2)
    expect(rendererBoard?.steps[0]?.sourceLine).toBe(28)

    expect(verification?.title).toBe('Verification Plan')
    expect(verification?.status).toBe('in_progress')
    expect(verification?.steps).toHaveLength(2)
    expect(verification?.steps[0]).toMatchObject({
      title: 'Run vitest suite',
      isDone: false,
      sourceLine: 32
    })
    expect(verification?.steps[1]).toMatchObject({
      title: 'Run oxlint with 0 warnings',
      isDone: true,
      sourceLine: 33
    })
  })

  it('parses Claude Code structured headings (### T-01, ### 1., ## Phase) with priorities, modules, and acceptance criteria', () => {
    const md = [
      '---',
      'title: Auth Modernization',
      'goal: Replace legacy session cookies with short-lived tokens.',
      '---',
      '# Plan: Auth Modernization',
      '',
      '## Phase 1: Backend Core',
      '',
      '### T-01 [P0] [auth] Schema migration',
      'Add `sessions` table with expiry index.',
      '',
      '**Acceptance:**',
      '- Migration runs idempotently',
      '',
      '- [x] Create migration SQL',
      '- [x] Add repository methods',
      '',
      '### T-02 [P1] [auth] Refresh endpoint',
      '- [x] Add POST /refresh',
      '- [/] Add token rotation',
      '- [ ] Add rate limiter',
      '',
      '## Phase 2: Polish',
      '',
      '### 3. Update onboarding docs (P3)',
      '* [ ] Document token lifetime'
    ].join('\n')

    const parsed = parsePlanMarkdown(md)
    expect(parsed.detectedFormat).toBe('claude')
    expect(parsed.goal).toBe('Replace legacy session cookies with short-lived tokens.')
    expect(parsed.tasks).toHaveLength(3)

    expect(parsed.tasks[0]).toMatchObject({
      code: 'T-01',
      title: 'Schema migration',
      priority: 'p0',
      moduleTag: 'auth',
      status: 'done',
      sourceLine: 9
    })
    expect(parsed.tasks[0]?.acceptanceMd).toContain('Migration runs idempotently')
    expect(parsed.tasks[0]?.descriptionMd).toContain('sessions')

    expect(parsed.tasks[1]).toMatchObject({
      code: 'T-02',
      title: 'Refresh endpoint',
      priority: 'p1',
      moduleTag: 'auth',
      status: 'in_progress',
      sourceLine: 18
    })

    expect(parsed.tasks[2]).toMatchObject({
      title: 'Update onboarding docs',
      priority: 'p3',
      status: 'todo',
      sourceLine: 25
    })
    expect(parsed.tasks[2]?.code).toBeUndefined()
  })

  it('parses generic checklists and phase-level headings while ignoring checkboxes inside ``` and ~~~ code blocks', () => {
    const md = [
      '# Release Checklist',
      '',
      '```markdown',
      '### T-99 Fake heading inside backticks',
      '- [x] Fake done checkbox in backticks',
      '- [ ] Fake todo checkbox in backticks',
      '~~~',
      '- [/] Still inside backticks!',
      '```',
      '',
      '~~~md',
      '- [x] Fake done checkbox in tildes',
      '```',
      '* [ ] Still inside tildes!',
      '~~~',
      '',
      'Inline code ```` ```- [x] inline``` ```` should not start a fence.',
      '',
      '- [x] Prepare release notes',
      '- [/] Run smoke checks',
      '* [ ] Publish artifacts'
    ].join('\n')

    const checkboxes = extractMarkdownCheckboxes(md)
    expect(checkboxes.map((c) => c.title)).toEqual([
      'Prepare release notes',
      'Run smoke checks',
      'Publish artifacts'
    ])
    expect(checkboxes.map((c) => c.sourceLine)).toEqual([19, 20, 21])

    const parsed = parsePlanMarkdown(md)
    expect(parsed.detectedFormat).toBe('checklist')
    expect(parsed.tasks).toHaveLength(1)
    expect(parsed.tasks[0]?.status).toBe('in_progress')
    expect(parsed.tasks[0]?.steps).toHaveLength(3)
    expect(parsed.tasks[0]?.steps.map((s) => s.title)).toEqual([
      'Prepare release notes',
      'Run smoke checks',
      'Publish artifacts'
    ])

    // Also check phase-level headings without ### children
    const phaseMd = [
      '# Roadmap',
      '## Phase 1: Foundation',
      '- [x] Init repository',
      '- [x] Configure linter',
      '## Phase 2: Sync',
      '- [ ] Implement watcher'
    ].join('\n')
    const phaseParsed = parsePlanMarkdown(phaseMd)
    expect(phaseParsed.tasks).toHaveLength(2)
    expect(phaseParsed.tasks[0]).toMatchObject({ title: 'Foundation', status: 'done' })
    expect(phaseParsed.tasks[1]).toMatchObject({ title: 'Sync', status: 'todo' })
  })

  it('computes accurate frontmatter line offsets', () => {
    const raw = '---\ntitle: Demo\nstatus: draft\n---\n# Demo\n- [ ] Step 1\n'
    const fm = parseMarkdownFrontmatter(raw)
    expect(fm.frontmatter).toEqual({ title: 'Demo', status: 'draft' })
    expect(fm.bodyStartLine).toBe(5)
    const boxes = extractMarkdownCheckboxes(raw)
    expect(boxes).toHaveLength(1)
    expect(boxes[0]?.sourceLine).toBe(6)
  })

  it('discovers candidate plan files safely, skips ignored dirs, and blocks escaping symlinks', async () => {
    const repo = makeTempDir('wb-plan-discover-')
    const outside = makeTempDir('wb-plan-outside-')

    mkdirSync(join(repo, 'docs', 'plans'), { recursive: true })
    mkdirSync(join(repo, '.coding', 'plans'), { recursive: true })
    mkdirSync(join(repo, 'plans'), { recursive: true })
    mkdirSync(join(repo, 'node_modules', 'pkg'), { recursive: true })
    mkdirSync(join(repo, 'dist'), { recursive: true })
    mkdirSync(join(repo, 'out'), { recursive: true })

    writeFileSync(join(repo, 'docs', 'plans', 'phase2.md'), '# Phase 2 Plan\n- [ ] A\n', 'utf8')
    writeFileSync(
      join(repo, '.coding', 'plans', 'coding-plan.md'),
      '---\ntitle: Coding Plan\n---\n- [ ] B\n',
      'utf8'
    )
    writeFileSync(join(repo, 'plans', 'v1.md'), '# V1 Plan\n- [ ] C\n', 'utf8')
    writeFileSync(join(repo, 'IMPLEMENTATION_PLAN.md'), '# Root Impl Plan\n- [ ] D\n', 'utf8')
    writeFileSync(join(repo, 'TODO.md'), '# Project TODO\n- [ ] E\n', 'utf8')
    writeFileSync(join(repo, 'README.md'), '# Ignore Readme\n', 'utf8')
    writeFileSync(join(repo, 'node_modules', 'pkg', 'plan.md'), '# Ignored\n', 'utf8')
    writeFileSync(join(repo, 'dist', 'plan.md'), '# Ignored\n', 'utf8')
    writeFileSync(join(repo, 'out', 'plan.md'), '# Ignored\n', 'utf8')

    // Symlink pointing outside the repo MUST NOT be discovered
    const secretFile = join(outside, 'secret-plan.md')
    writeFileSync(secretFile, '# Secret Outside Plan\n', 'utf8')
    symlinkSync(secretFile, join(repo, 'docs', 'plans', 'escaped.md'))

    const candidates = await discoverCandidatePlanFiles(repo)
    const relPaths = candidates.map((c) => c.relPath).sort()

    expect(relPaths).toEqual([
      '.coding/plans/coding-plan.md',
      'IMPLEMENTATION_PLAN.md',
      'TODO.md',
      'docs/plans/phase2.md',
      'plans/v1.md'
    ])
    const codingPlan = candidates.find((c) => c.relPath === '.coding/plans/coding-plan.md')
    expect(codingPlan?.title).toBe('Coding Plan')
    expect(codingPlan?.size).toBeGreaterThan(0)
    expect(codingPlan?.mtimeMs).toBeGreaterThan(0)
  })

  it('enforces resolveInRepo against path traversal, absolute paths, and symlink escapes', () => {
    const repo = makeTempDir('wb-plan-resolve-')
    const outside = makeTempDir('wb-plan-escape-')
    mkdirSync(join(repo, 'docs'), { recursive: true })
    const outsideFile = join(outside, 'secret.md')
    writeFileSync(outsideFile, '# Secret\n', 'utf8')
    symlinkSync(outsideFile, join(repo, 'docs', 'escape-link.md'))
    symlinkSync(join(outside, 'nonexistent.md'), join(repo, 'docs', 'dangling-escape.md'))

    expect(() => resolveInRepo(repo, '../secret.md')).toThrow()
    expect(() => resolveInRepo(repo, 'docs/../../secret.md')).toThrow()
    expect(() => resolveInRepo(repo, '/etc/passwd')).toThrow()
    expect(() => resolveInRepo(repo, 'docs/plan\0.md')).toThrow()
    expect(() => resolveInRepo(repo, 'docs/escape-link.md')).toThrow()
    expect(() => resolveInRepo(repo, 'docs/dangling-escape.md')).toThrow()

    const valid = resolveInRepo(repo, 'docs/valid-plan.md')
    expect(valid).toBe(join(repo, 'docs', 'valid-plan.md'))
  })
})

describe('PlanFileSyncService', () => {
  it('imports a plan and performs incremental file->DB sync: updates states/sourceLine, adds new items, NEVER deletes existing', async () => {
    const repoDir = makeTempDir('wb-sync-inc-')
    mkdirSync(join(repoDir, 'docs', 'plans'), { recursive: true })
    const relPath = 'docs/plans/roadmap.md'
    const absPath = join(repoDir, relPath)

    const initialMd = [
      '# Phase 2 Roadmap',
      '',
      '### T-01 Core parser',
      '- [ ] Parse frontmatter',
      '- [ ] Ignore fenced code blocks',
      '',
      '### T-02 Legacy task to keep',
      '- [x] Already finished step'
    ].join('\n')
    writeFileSync(absPath, initialMd, 'utf8')

    const repo = new InMemoryPlanSyncRepo()
    repo.addProject('proj-1', repoDir)
    const events: PlanSyncedEvent[] = []
    const service = new PlanFileSyncService({
      repo,
      onSynced: (e) => events.push(e)
    })
    activeServices.push(service)

    const imported = await service.importPlanFromFile('proj-1', relPath)
    expect(imported.skipped).toBe(false)
    expect(imported.addedTasks).toBe(2)
    expect(imported.addedSteps).toBe(3)
    expect(events).toEqual([{ projectId: 'proj-1', planId: imported.plan.id, direction: 'file_to_db' }])

    // Unchanged file skips sync
    const unchanged = await service.syncPlanFromFile('proj-1', imported.plan.id)
    expect(unchanged.skipped).toBe(true)
    expect(unchanged.skipReason).toBe('unchanged')

    // Now edit the file:
    // 1. Insert 2 commentary lines at the top (shifting line numbers!)
    // 2. Check off T-01 step 1, mark step 2 in progress, add a 3rd step to T-01
    // 3. Remove T-02 from the markdown file (MUST NOT be deleted from DB!)
    // 4. Add a brand new task T-03
    const updatedMd = [
      '# Phase 2 Roadmap',
      '',
      'Added intro paragraph line 1.',
      'Added intro paragraph line 2.',
      '',
      '### T-01 Core parser',
      '- [x] Parse frontmatter',
      '- [/] Ignore fenced code blocks',
      '- [ ] Discover candidate plan files',
      '',
      '### T-03 Watcher service',
      '- [ ] Debounce fs.watch 400ms'
    ].join('\n')
    writeFileSync(absPath, updatedMd, 'utf8')

    const synced = await service.syncPlanFromFile('proj-1', imported.plan.id)
    expect(synced.skipped).toBe(false)
    expect(synced.addedTasks).toBe(1)
    expect(synced.addedSteps).toBe(2) // 1 added to T-01 + 1 in T-03
    expect(synced.orphanedTaskIds).toHaveLength(1)

    const items = repo.listWorkItemsByPlan('proj-1', imported.plan.id)
    expect(items).toHaveLength(3) // T-01, T-02 (kept!), T-03 (added!)

    const t1 = items.find((i) => i.code === 'T-01')!
    expect(t1.status).toBe('in_progress')
    expect(JSON.parse(t1.metaJson)).toMatchObject({ sourceLine: 6 })
    expect(t1.steps).toHaveLength(3)
    expect(t1.steps?.[0]).toMatchObject({
      title: 'Parse frontmatter',
      isDone: true,
      sourceLine: 7
    })
    expect(t1.steps?.[1]).toMatchObject({
      title: 'Ignore fenced code blocks',
      isDone: false,
      sourceLine: 8
    })
    expect(t1.steps?.[2]).toMatchObject({
      title: 'Discover candidate plan files',
      isDone: false,
      sourceLine: 9
    })

    // T-02 MUST still exist intact, only tagged orphaned: true in metaJson
    const t2 = items.find((i) => i.code === 'T-02')!
    expect(t2).toBeDefined()
    expect(t2.status).toBe('done')
    expect(t2.steps).toHaveLength(1)
    expect(JSON.parse(t2.metaJson)).toMatchObject({ orphaned: true })
    expect(synced.orphanedTaskIds).toEqual([t2.id])

    const t3 = items.find((i) => i.code === 'T-03')!
    expect(t3).toBeDefined()
    expect(t3.title).toBe('Watcher service')
    expect(t3.steps?.[0]).toMatchObject({ title: 'Debounce fs.watch 400ms', sourceLine: 12 })

    // Re-importing the same path must be idempotent (delegates to sync, never duplicates)
    const reimported = await service.importPlanFromFile('proj-1', relPath)
    expect(reimported.plan.id).toBe(imported.plan.id)
    expect(repo.listPlans('proj-1')).toHaveLength(1)
    expect(repo.listWorkItemsByPlan('proj-1', imported.plan.id)).toHaveLength(3)
  })

  it('supports nested task-checkbox format for parsing and surgical status write-back (todo/in_progress/done)', async () => {
    const repoDir = makeTempDir('wb-sync-nested-')
    const relPath = 'TODO.md'
    const absPath = join(repoDir, relPath)
    const md = [
      '# Sprint Tasks',
      '',
      '- [ ] T-01 Backend Core',
      '  - [ ] Build schema',
      '  - [ ] Build sync service',
      '- [ ] T-02 Standalone Task'
    ].join('\n')
    writeFileSync(absPath, md, 'utf8')

    const repo = new InMemoryPlanSyncRepo()
    repo.addProject('proj-1', repoDir)
    const service = new PlanFileSyncService({ repo })
    activeServices.push(service)

    const imported = await service.importPlanFromFile('proj-1', relPath)
    const items = repo.listWorkItemsByPlan('proj-1', imported.plan.id)
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({ code: 'T-01', title: 'Backend Core', status: 'todo' })
    expect(items[0]?.steps).toHaveLength(2)
    expect(items[1]).toMatchObject({ code: 'T-02', title: 'Standalone Task', status: 'todo' })
    expect(items[1]?.steps).toHaveLength(1)

    // Move T-01 to in_progress -> marks task line & first child step `[/]`
    const ipRes = await service.writeWorkItemStatusToFile({
      projectId: 'proj-1',
      planId: imported.plan.id,
      workItemId: items[0]!.id,
      status: 'in_progress'
    })
    expect(ipRes.updated).toBe(true)
    const afterIp = readFileSync(absPath, 'utf8')
    expect(afterIp).toContain('- [/] T-01 Backend Core\n  - [/] Build schema\n  - [ ] Build sync service')
    expect(afterIp).toContain('- [ ] T-02 Standalone Task')

    // Move T-02 to done -> marks its checkbox `[x]` without disturbing T-01
    const doneRes = await service.writeWorkItemStatusToFile({
      projectId: 'proj-1',
      planId: imported.plan.id,
      workItemId: items[1]!.id,
      status: 'done'
    })
    expect(doneRes.updated).toBe(true)
    const afterDone = readFileSync(absPath, 'utf8')
    expect(afterDone).toContain('- [/] T-01 Backend Core')
    expect(afterDone).toContain('- [x] T-02 Standalone Task')
  })

  it('performs surgical DB->file checkbox write-back preserving prose, comments, CRLF/LF, and fenced code blocks', async () => {
    const repoDir = makeTempDir('wb-sync-writeback-')
    mkdirSync(join(repoDir, 'plans'), { recursive: true })
    const relPath = 'plans/surgical.md'
    const absPath = join(repoDir, relPath)

    const originalMd = [
      '---',
      'title: Surgical Test',
      'status: active',
      '---',
      '# Surgical Test',
      '',
      '<!-- Preserve this exact comment & prose -->',
      '```markdown',
      '- [ ] Implement surgical write-back',
      '```',
      '',
      '~~~md',
      '- [ ] Implement surgical write-back',
      '~~~',
      '',
      '### T-01 Sync Engine',
      '- [ ] Implement surgical write-back',
      '* [ ] Verify anti-loop cache',
      '',
      '### T-02 UI Board',
      '- [ ] Verify anti-loop cache'
    ].join('\r\n') + '\r\n'
    writeFileSync(absPath, originalMd, 'utf8')

    const repo = new InMemoryPlanSyncRepo()
    repo.addProject('proj-1', repoDir)
    const events: PlanSyncedEvent[] = []
    const service = new PlanFileSyncService({
      repo,
      onSynced: (e) => events.push(e)
    })
    activeServices.push(service)

    const imported = await service.importPlanFromFile('proj-1', relPath)
    const items = repo.listWorkItemsByPlan('proj-1', imported.plan.id)
    const t1 = items.find((i) => i.code === 'T-01')!
    const step1 = t1.steps![0]!
    const step2 = t1.steps![1]!

    // 1. Mark step1 as done via exact sourceLine
    const writeRes = await service.writeStepStateToFile({
      projectId: 'proj-1',
      planId: imported.plan.id,
      stepId: step1.id,
      isDone: true
    })
    expect(writeRes.updated).toBe(true)
    expect(writeRes.matchedLine).toBe(17)

    const afterStep1 = readFileSync(absPath, 'utf8')
    // Must preserve CRLF line endings everywhere!
    expect(afterStep1.includes('\r\n')).toBe(true)
    const expectedAfterStep1 = originalMd.replace(
      '### T-01 Sync Engine\r\n- [ ] Implement surgical write-back',
      '### T-01 Sync Engine\r\n- [x] Implement surgical write-back'
    )
    expect(afterStep1).toBe(expectedAfterStep1)

    // Fenced code blocks MUST remain untouched (`- [ ] Implement surgical write-back` inside both fences!)
    const lines = afterStep1.split('\r\n')
    expect(lines[8]).toBe('- [ ] Implement surgical write-back')
    expect(lines[12]).toBe('- [ ] Implement surgical write-back')
    expect(lines[6]).toBe('<!-- Preserve this exact comment & prose -->')

    // 2. Simulate line shift (someone inserted 2 lines after the title, stale sourceLine in DB!)
    // Fallback search must STILL locate T-01's `* [ ] Verify anti-loop cache` outside code blocks,
    // preserve `*` bullet style, and update `step.sourceLine` in DB!
    const shiftedContent = afterStep1.replace(
      '# Surgical Test\r\n',
      '# Surgical Test\r\n<!-- shifted 1 -->\r\n<!-- shifted 2 -->\r\n'
    )
    writeFileSync(absPath, shiftedContent, 'utf8')

    const writeRes2 = await service.writeStepStateToFile({
      projectId: 'proj-1',
      planId: imported.plan.id,
      stepId: step2.id,
      state: 'in_progress'
    })
    expect(writeRes2.updated).toBe(true)
    expect(writeRes2.matchedLine).toBe(20) // 18 + 2 shifted lines

    const afterStep2 = readFileSync(absPath, 'utf8')
    const lines2 = afterStep2.split('\r\n')
    expect(lines2[19]).toBe('* [/] Verify anti-loop cache')
    // T-02's duplicate-titled step MUST NOT be touched!
    expect(lines2[22]).toBe('- [ ] Verify anti-loop cache')
    expect(repo.steps.get(step2.id)?.sourceLine).toBe(20)

    // 3. writeWorkItemStatusToFile: mark T-01 done & T-02 done -> checks all steps & updates frontmatter status
    const t2 = items.find((i) => i.code === 'T-02')!
    await service.writeWorkItemStatusToFile({
      projectId: 'proj-1',
      planId: imported.plan.id,
      workItemId: t1.id,
      status: 'done'
    })
    repo.updateWorkItem(t1.id, { status: 'done' })
    const wiRes2 = await service.writeWorkItemStatusToFile({
      projectId: 'proj-1',
      planId: imported.plan.id,
      workItemId: t2.id,
      status: 'done'
    })
    expect(wiRes2.updated).toBe(true)

    const finalText = readFileSync(absPath, 'utf8')
    expect(finalText).toContain('status: done\r\n')
    expect(finalText).toContain('title: Surgical Test\r\n')
    expect(finalText).toContain('* [x] Verify anti-loop cache')
    expect(finalText).toContain('### T-02 UI Board\r\n- [x] Verify anti-loop cache')
    // Both fenced code blocks remain byte-for-byte untouched
    expect(finalText).toContain('```markdown\r\n- [ ] Implement surgical write-back\r\n```')
    expect(finalText).toContain('~~~md\r\n- [ ] Implement surgical write-back\r\n~~~')
    expect(events.some((e) => e.direction === 'db_to_file')).toBe(true)

    // 4. Transitioning T-02 back to todo unchecks its step without disturbing T-01
    const wiRes3 = await service.writeWorkItemStatusToFile({
      projectId: 'proj-1',
      planId: imported.plan.id,
      workItemId: t2.id,
      status: 'todo'
    })
    expect(wiRes3.updated).toBe(true)
    const afterReopen = readFileSync(absPath, 'utf8')
    expect(afterReopen).toContain('### T-02 UI Board\r\n- [ ] Verify anti-loop cache')
    expect(afterReopen).toContain('* [x] Verify anti-loop cache')
  })

  it('prevents fs.watch feedback loops with 3s TTL selfWriteHashes cache', async () => {
    const repoDir = makeTempDir('wb-sync-antiloop-')
    const relPath = 'plan.md'
    const absPath = join(repoDir, relPath)
    writeFileSync(absPath, '# Anti-Loop Plan\n\n### T-01 Task\n- [ ] Step A\n', 'utf8')

    const repo = new InMemoryPlanSyncRepo()
    repo.addProject('proj-1', repoDir)
    const service = new PlanFileSyncService({
      repo,
      selfWriteTtlMs: 120
    })
    activeServices.push(service)

    const imported = await service.importPlanFromFile('proj-1', relPath)
    const stepA = repo.listWorkItemsByPlan('proj-1', imported.plan.id)[0]!.steps![0]!

    const written = await service.writeStepStateToFile({
      projectId: 'proj-1',
      planId: imported.plan.id,
      stepId: stepA.id,
      isDone: true
    })
    expect(written.updated).toBe(true)

    // Wipe DB contentHash to prove selfWriteHashes itself (not contentHash) blocks the re-import!
    repo.updatePlan(imported.plan.id, { contentHash: '' })

    const immediateSync = await service.syncPlanFromFile('proj-1', imported.plan.id)
    expect(immediateSync.skipped).toBe(true)
    expect(immediateSync.skipReason).toBe('self_write')

    // After TTL expires, syncing the file succeeds again
    await wait(160)
    const afterTtlSync = await service.syncPlanFromFile('proj-1', imported.plan.id)
    expect(afterTtlSync.skipped).toBe(false)

    // External modification with a new hash bypasses selfWriteHashes immediately
    await service.writeStepStateToFile({
      projectId: 'proj-1',
      planId: imported.plan.id,
      stepId: stepA.id,
      isDone: false
    })
    writeFileSync(
      absPath,
      '# Anti-Loop Plan\n\n### T-01 Task\n- [x] Step A\n- [ ] External Step B\n',
      'utf8'
    )
    const externalSync = await service.syncPlanFromFile('proj-1', imported.plan.id)
    expect(externalSync.skipped).toBe(false)
    expect(externalSync.addedSteps).toBe(1)
  })

  it('rejects path traversal and symlink escapes in import, sync, and write-back methods', async () => {
    const repoDir = makeTempDir('wb-sync-sec-')
    const outsideDir = makeTempDir('wb-sync-sec-out-')
    const outsidePlan = join(outsideDir, 'outside.md')
    writeFileSync(outsidePlan, '# Outside\n- [ ] Do not touch\n', 'utf8')
    symlinkSync(outsidePlan, join(repoDir, 'linked-outside.md'))

    const repo = new InMemoryPlanSyncRepo()
    repo.addProject('proj-1', repoDir)
    const service = new PlanFileSyncService({ repo })
    activeServices.push(service)

    await expect(service.importPlanFromFile('proj-1', '../outside.md')).rejects.toThrow()
    await expect(service.importPlanFromFile('proj-1', '/etc/hosts')).rejects.toThrow()
    await expect(service.importPlanFromFile('proj-1', 'linked-outside.md')).rejects.toThrow()

    // Malicious sourcePath persisted in DB must also be blocked on sync & write-back
    const badPlan = repo.createPlan({
      projectId: 'proj-1',
      title: 'Malicious',
      sourcePath: '../outside.md'
    })
    await expect(service.syncPlanFromFile('proj-1', badPlan.id)).rejects.toThrow()
    await expect(
      service.writeStepStateToFile({
        projectId: 'proj-1',
        planId: badPlan.id,
        stepTitle: 'Do not touch',
        isDone: true
      })
    ).rejects.toThrow()

    const symlinkPlan = repo.createPlan({
      projectId: 'proj-1',
      title: 'Symlink Escape',
      sourcePath: 'linked-outside.md'
    })
    await expect(service.syncPlanFromFile('proj-1', symlinkPlan.id)).rejects.toThrow()
    await expect(
      service.writeWorkItemStatusToFile({
        projectId: 'proj-1',
        planId: symlinkPlan.id,
        workItemId: 'wi-none',
        status: 'done'
      })
    ).rejects.toThrow()
  })

  it('watches bound plan files with debounce, ignores self-writes, and gracefully handles missing/renamed files', async () => {
    const repoDir = makeTempDir('wb-sync-watch-')
    mkdirSync(join(repoDir, 'docs', 'plans'), { recursive: true })
    const relPath = 'docs/plans/live.md'
    const absPath = join(repoDir, relPath)
    writeFileSync(absPath, '# Live Plan\n\n### T-01 Watch Me\n- [ ] Initial step\n', 'utf8')

    const repo = new InMemoryPlanSyncRepo()
    repo.addProject('proj-1', repoDir)
    const events: PlanSyncedEvent[] = []
    const service = new PlanFileSyncService({
      repo,
      watchDebounceMs: 80,
      selfWriteTtlMs: 3000,
      onSynced: (e) => events.push(e)
    })
    activeServices.push(service)

    const imported = await service.importPlanFromFile('proj-1', relPath)
    // Also add a plan whose directory does not exist to prove watcher doesn't crash
    repo.createPlan({
      projectId: 'proj-1',
      title: 'Missing Dir Plan',
      sourcePath: 'nonexistent-dir/missing.md'
    })

    await service.watchProjectPlans('proj-1')
    events.length = 0

    // 1. Self-write MUST NOT trigger a file_to_db feedback loop event
    const step = repo.listWorkItemsByPlan('proj-1', imported.plan.id)[0]!.steps![0]!
    await service.writeStepStateToFile({
      projectId: 'proj-1',
      planId: imported.plan.id,
      stepId: step.id,
      isDone: true
    })
    await wait(220)
    expect(events.filter((e) => e.direction === 'db_to_file')).toHaveLength(1)
    expect(events.filter((e) => e.direction === 'file_to_db')).toHaveLength(0)

    // 2. External edit triggers debounced file_to_db sync
    writeFileSync(
      absPath,
      '# Live Plan\n\n### T-01 Watch Me\n- [x] Initial step\n- [ ] Newly added external step\n',
      'utf8'
    )
    await wait(300)
    expect(events.filter((e) => e.direction === 'file_to_db').length).toBeGreaterThanOrEqual(1)
    const syncedItems = repo.listWorkItemsByPlan('proj-1', imported.plan.id)
    expect(syncedItems[0]?.steps).toHaveLength(2)

    // 3. Renaming / deleting watched file must not crash
    const renamedPath = join(repoDir, 'docs', 'plans', 'live-renamed.md')
    renameSync(absPath, renamedPath)
    await wait(180)
    const missingSync = await service.syncPlanFromFile('proj-1', imported.plan.id)
    expect(missingSync.skipped).toBe(true)
    expect(missingSync.skipReason).toBe('missing_file')

    unlinkSync(renamedPath)
    await wait(120)

    service.unwatchProject('proj-1')
    service.dispose()
  })

  it('filters archive/ and *-run/ by default, aggregates triad bundles, and parses triad metadata/blockers/ACs', async () => {
    const repoDir = makeTempDir('wb-triad-')
    const plansDir = join(repoDir, '.coding', 'plans')
    const runDir = join(plansDir, 'int1a-auth-run', 'data-design-draft')
    const archiveDir = join(plansDir, 'archive')
    mkdirSync(runDir, { recursive: true })
    mkdirSync(archiveDir, { recursive: true })

    writeFileSync(
      join(plansDir, 'int1a-auth-run', 'freeze.json'),
      JSON.stringify({ frozen_at: '2026-12-08T10:00:00Z' }),
      'utf8'
    )
    writeFileSync(join(runDir, 'draft.md'), '# Draft Artifact\n- [ ] Ignore run artifact\n', 'utf8')
    writeFileSync(join(archiveDir, 'old-plan.md'), '# Archived Plan\n- [ ] Archived task\n', 'utf8')

    writeFileSync(
      join(plansDir, 'int1a-auth.md'),
      [
        '---',
        'plan_format: 3',
        'handoff_status: ready',
        '---',
        '# INT-1a 开放认证能力需求契约',
        '',
        '## 目标',
        '实现安全令牌校验与路由接入。'
      ].join('\n'),
      'utf8'
    )

    writeFileSync(
      join(plansDir, 'int1a-auth-impl.md'),
      [
        '---',
        'status: blocked',
        'plan: .coding/plans/int1a-auth.md',
        '---',
        '# INT-1a 实施计划',
        '',
        '> - `$SEC` = `apps/server/src/security`',
        '> 依赖图：T1 -> T2',
        '',
        '## 1. 任务包',
        '- [ ] **T1** Token 校验核心',
        '  - 修改：`$SEC/token.ts`',
        '  - 冒烟：AC-01',
        '  - 依据：契约 §2.1',
        '  - 不做：不改历史登录 Cookie',
        '- [ ] **T2** 接入认证路由',
        '  - 依赖：T1',
        '  - 新增：`$SEC/routes.ts`',
        '  - 参考：`$SEC/sample.ts`',
        '  - 完成标志：通过 AC-02',
        '',
        '## 2. 自查要点',
        '| 编号 | 核对要点 | 证据/结论 |',
        '| --- | --- | --- |',
        '| S1 | 路由前缀保持一致 | src/routes.ts:12 |',
        '| S2 | 错误码对齐文档 | - |',
        '',
        '## 3. 开工核对',
        '- 需要猜的地方：',
        '  - 多租户 token 过期契约未定：需确认业务语义后拍板',
        '- 与现有代码对不上：',
        '  - starter-auth 工具方法签名变更'
      ].join('\n'),
      'utf8'
    )

    writeFileSync(
      join(plansDir, 'int1a-auth-accept.md'),
      [
        '# INT-1a 验收清单',
        '',
        '### AC-01 [API][P0] 校验有效 Token',
        '- 依据：契约 §2.1',
        '- 前置：已创建测试租户',
        '- 操作：',
        '  1. 携带有效 Token 请求 `/api/auth/verify`',
        '- 期望：返回 200 及租户上下文',
        '- 证据：待验证',
        '',
        '### AC-02 [UI][P1] 无效 Token 返回 401',
        '- 结论：通过',
        '- 操作：携带过期 Token 访问接口',
        '- 期望：返回 401',
        '- 证据：vitest pass'
      ].join('\n'),
      'utf8'
    )

    // 1. Discovery skips archive/ by default & always skips *-run/, aggregates triad to -impl.md
    const activeCandidates = await discoverCandidatePlanFiles(repoDir)
    expect(activeCandidates).toHaveLength(1)
    expect(activeCandidates[0]).toMatchObject({
      relPath: '.coding/plans/int1a-auth-impl.md',
      tier: 'triad',
      isArchived: false,
      bundle: {
        specPath: '.coding/plans/int1a-auth.md',
        implPath: '.coding/plans/int1a-auth-impl.md',
        acceptPath: '.coding/plans/int1a-auth-accept.md',
        freezePath: '.coding/plans/int1a-auth-run/freeze.json',
        handoffStatus: 'ready',
        implStatus: 'blocked',
        frozenAt: '2026-12-08T10:00:00Z'
      }
    })

    // includeArchived: true reveals archive/ but still excludes *-run/
    const withArchive = await discoverCandidatePlanFiles(repoDir, { includeArchived: true })
    expect(withArchive.map((c) => c.relPath)).toEqual([
      '.coding/plans/int1a-auth-impl.md',
      '.coding/plans/archive/old-plan.md'
    ])
    expect(withArchive.find((c) => c.relPath.includes('archive/'))?.isArchived).toBe(true)

    // 2. parsePlanBundle parses aliases, dependencies, selfChecks, blockers (Tier A/B/C), acceptanceCases
    const parsedBundle = await parsePlanBundle(repoDir, '.coding/plans/int1a-auth-impl.md')
    expect(parsedBundle.tier).toBe('triad')
    expect(parsedBundle.detectedFormat).toBe('triad')
    expect(parsedBundle.dependencyOrder).toEqual(['T1', 'T2'])
    expect(parsedBundle.tasks).toHaveLength(2)
    expect(parsedBundle.tasks[0]).toMatchObject({
      code: 'T1',
      modifyFiles: ['apps/server/src/security/token.ts'],
      smokeAcs: ['AC-01'],
      basis: '契约 §2.1',
      outOfScope: '不改历史登录 Cookie'
    })
    expect(parsedBundle.tasks[1]).toMatchObject({
      code: 'T2',
      dependsOn: ['T1'],
      createFiles: ['apps/server/src/security/routes.ts'],
      refFiles: ['apps/server/src/security/sample.ts'],
      smokeAcs: ['AC-02']
    })
    expect(parsedBundle.selfChecks).toHaveLength(2)
    expect(parsedBundle.selfChecks?.[0]).toMatchObject({ code: 'S1', isDone: true })
    expect(parsedBundle.selfChecks?.[1]).toMatchObject({ code: 'S2', isDone: false })

    expect(parsedBundle.blockers).toHaveLength(2)
    expect(parsedBundle.blockers?.[0]?.tier).toBe('tier_c')
    expect(parsedBundle.blockers?.[1]?.tier).toBe('tier_b')
    expect(classifyBlockerTier('文件名重名冲突', '补齐导出列名', 'guess')).toBe('tier_a')

    expect(parsedBundle.acceptanceCases).toHaveLength(2)
    expect(parsedBundle.acceptanceCases?.[0]).toMatchObject({
      code: 'AC-01',
      category: 'API',
      priority: 'p0',
      status: 'pending'
    })
    expect(parsedBundle.acceptanceCases?.[1]).toMatchObject({
      code: 'AC-02',
      category: 'UI',
      priority: 'p1',
      status: 'passed'
    })

    // 3. PlanFileSyncService normalizes triad sourcePath to -impl.md & persists structured metaJson
    const repo = new InMemoryPlanSyncRepo()
    repo.addProject('proj-triad', repoDir)
    const service = new PlanFileSyncService({ repo })
    activeServices.push(service)

    // Pass specPath `.md` — service canonicalizes bound sourcePath to `-impl.md`
    const imported = await service.importPlanFromFile('proj-triad', '.coding/plans/int1a-auth.md')
    expect(imported.plan.sourcePath).toBe('.coding/plans/int1a-auth-impl.md')
    const workItems = repo.listWorkItemsByPlan('proj-triad', imported.plan.id)
    expect(workItems).toHaveLength(2)
    const t2Meta = JSON.parse(workItems[1]!.metaJson) as Record<string, unknown>
    expect(t2Meta.dependsOn).toEqual(['T1'])
    expect(t2Meta.createFiles).toEqual(['apps/server/src/security/routes.ts'])
    expect(t2Meta.smokeAcs).toEqual(['AC-02'])
    service.dispose()
  })

  it('surgically writes Verifier AC conclusions & evidence into -accept.md without triggering watcher loops', async () => {
    const repoDir = makeTempDir('wb-accept-wb-')
    const plansDir = join(repoDir, '.coding', 'plans')
    mkdirSync(plansDir, { recursive: true })

    writeFileSync(
      join(plansDir, 'demo-triad.md'),
      '---\nplan_format: 3\n---\n# Demo Triad\n\n## 目标\n测试验收回写\n',
      'utf8'
    )
    writeFileSync(
      join(plansDir, 'demo-triad-impl.md'),
      '---\nstatus: active\nplan: .coding/plans/demo-triad.md\n---\n# Demo Impl\n\n- [ ] **T1** Core\n',
      'utf8'
    )
    const acceptPath = join(plansDir, 'demo-triad-accept.md')
    writeFileSync(
      acceptPath,
      [
        '# Demo 验收清单',
        '',
        '### AC-01 [UI][P0] 首屏渲染完整',
        '- 依据：契约 §1',
        '- 操作：打开页面',
        '- 期望：显示清单',
        '- 证据：待验证',
        '',
        '### AC-02 [API][P1] 权限拦截',
        '- 结论：待验收',
        '- 证据：暂无',
        ''
      ].join('\n'),
      'utf8'
    )

    const repo = new InMemoryPlanSyncRepo()
    repo.addProject('proj-ac', repoDir)
    const events: PlanSyncedEvent[] = []
    const service = new PlanFileSyncService({
      repo,
      onSynced: (e) => events.push(e)
    })
    activeServices.push(service)

    const imported = await service.importPlanFromFile('proj-ac', '.coding/plans/demo-triad-impl.md')
    events.length = 0

    const writeRes = await service.writeAcceptanceEvidenceToFile('proj-ac', imported.plan.id, [
      { code: 'AC-01', status: 'passed', evidence: 'vitest + e2e green' },
      { code: 'AC-02', status: 'failed', evidence: '403 missing header check' }
    ])

    expect(writeRes.updatedCount).toBe(2)
    expect(writeRes.acceptPath).toBe('.coding/plans/demo-triad-accept.md')
    expect(events.some((e) => e.direction === 'db_to_file')).toBe(true)

    const updatedRaw = readFileSync(acceptPath, 'utf8')
    expect(updatedRaw).toContain('- 依据：契约 §1')
    expect(updatedRaw).toContain('- 操作：打开页面')
    expect(updatedRaw).toContain('- 结论：通过')
    expect(updatedRaw).toContain('- 证据：vitest + e2e green')
    expect(updatedRaw).toContain('- 结论：失败')
    expect(updatedRaw).toContain('- 证据：403 missing header check')

    service.dispose()
  })

  it('deduplicates overlapping task codes across multiple plans in the same project and preserves bidirectional sync', async () => {
    const repoDir = makeTempDir()
    const plansDir = join(repoDir, '.coding', 'plans')
    mkdirSync(plansDir, { recursive: true })

    const planAPath = join(plansDir, 'plan-a-impl.md')
    const planBPath = join(plansDir, 'plan-b-impl.md')
    const planCPath = join(plansDir, 'plan-c-impl.md')

    writeFileSync(
      planAPath,
      [
        '---',
        'status: working',
        '---',
        '# Plan A',
        '- [x] T0 主控基础组件',
        '- [x] T1 开放平台接口',
        '- [x] T99 收尾门禁',
        ''
      ].join('\n'),
      'utf8'
    )

    writeFileSync(
      planBPath,
      [
        '---',
        'status: working',
        '---',
        '# Plan B',
        '- [ ] T0（主控端）扩展页头 help 弹层',
        '  - [ ] T0.1 扩展 DxPageHeader',
        '- [ ] T1 部门负责人迁入统一组织关系表',
        '  - [ ] T1.1 扩展 sql_model.py',
        '- [ ] T99 收尾门禁',
        ''
      ].join('\n'),
      'utf8'
    )

    writeFileSync(
      planCPath,
      ['# Plan C', '- [ ] T0 第三个计划前置任务', '- [ ] T1 第三个计划主任务', ''].join('\n'),
      'utf8'
    )

    const repo = new InMemoryPlanSyncRepo()
    repo.addProject('proj-dup', repoDir)
    const service = new PlanFileSyncService({ repo })
    activeServices.push(service)

    const importedA = await service.importPlanFromFile('proj-dup', '.coding/plans/plan-a-impl.md')
    const importedB = await service.importPlanFromFile('proj-dup', '.coding/plans/plan-b-impl.md')

    expect(importedA.addedTasks).toBe(3)
    expect(importedB.addedTasks).toBe(3)

    const itemsB = repo.listWorkItemsByPlan('proj-dup', importedB.plan.id)
    expect(itemsB.map((i) => i.code)).toEqual(['T0-2', 'T1-2', 'T99-2'])
    expect(JSON.parse(itemsB[0]!.metaJson)).toMatchObject({ sourceCode: 'T0' })
    expect(JSON.parse(itemsB[1]!.metaJson)).toMatchObject({ sourceCode: 'T1' })

    // File -> DB sync updates T0-2 in-place without duplicating
    const rawB = readFileSync(planBPath, 'utf8')
    writeFileSync(
      planBPath,
      rawB
        .replace('- [ ] T0（主控端）扩展页头 help 弹层', '- [x] T0（主控端）扩展页头 help 弹层')
        .replace('  - [ ] T0.1 扩展 DxPageHeader', '  - [x] T0.1 扩展 DxPageHeader'),
      'utf8'
    )
    const syncedB = await service.syncPlanFromFile('proj-dup', importedB.plan.id, { force: true })
    expect(syncedB.addedTasks).toBe(0)
    const afterFileSyncB = repo.listWorkItemsByPlan('proj-dup', importedB.plan.id)
    expect(afterFileSyncB).toHaveLength(3)
    expect(afterFileSyncB[0]!.code).toBe('T0-2')
    expect(afterFileSyncB[0]!.status).toBe('done')

    // DB -> File write-back updates Plan B's `- [ ] T1 ...` line using sourceCode
    const writeRes = await service.writeWorkItemStatusToFile({
      projectId: 'proj-dup',
      planId: importedB.plan.id,
      workItemId: itemsB[1]!.id,
      status: 'done'
    })
    expect(writeRes.updated).toBe(true)
    const updatedRawB = readFileSync(planBPath, 'utf8')
    expect(updatedRawB).toContain('- [x] T1 部门负责人迁入统一组织关系表')
    expect(updatedRawB).toContain('  - [x] T1.1 扩展 sql_model.py')

    // Simulate an orphan empty bound plan left behind by a prior failed import and re-import
    repo.createPlan({
      projectId: 'proj-dup',
      code: 'P-003',
      title: 'Plan C',
      sourcePath: '.coding/plans/plan-c-impl.md',
      contentHash: ''
    })
    const recoveredC = await service.importPlanFromFile('proj-dup', '.coding/plans/plan-c-impl.md')
    expect(recoveredC.addedTasks).toBe(2)
    const itemsC = repo.listWorkItemsByPlan('proj-dup', recoveredC.plan.id)
    expect(itemsC.map((i) => i.code)).toEqual(['T0-3', 'T1-3'])

    service.dispose()
  })
})
