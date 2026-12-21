import { describe, expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkbenchDb } from '../storage/workbench-db.js'
import { AgentChatEngine } from '../engine.js'
import { ProviderRegistry } from '../adapters/provider-registry.js'
import type { EngineStreamEvent } from '../types.js'
import type { StructuredAgentAdapter } from '../adapters/adapter-contract.js'

describe('WorkbenchDb (node:sqlite WAL)', () => {
  it('persists projects, per-project preferences, threads, turns, and items across reopen', () => {
    const dir = mkdtempSync(join(tmpdir(), 'workbench-db-test-'))
    const dbPath = join(dir, 'workbench.db')

    try {
      const db1 = new WorkbenchDb(dbPath)
      const project = db1.upsertProject({
        name: 'CodeKanban',
        rootPath: '/tmp/fake-codekanban',
        isGitRepo: true
      })
      const pref = db1.setProjectPreference({
        projectId: project.id,
        provider: 'antigravity',
        modelId: 'gemini-4-neon',
        effort: 'xhigh'
      })
      expect(pref.provider).toBe('antigravity')
      expect(pref.modelId).toBe('gemini-4-neon')
      expect(pref.effort).toBe('xhigh')

      const thread = db1.createThread({
        projectId: project.id,
        title: '重构侧栏样式',
        provider: 'antigravity',
        modelId: 'gemini-4-neon',
        effort: 'xhigh'
      })
      const userTurn = db1.createTurn({
        threadId: thread.id,
        role: 'user',
        provider: null,
        modelId: null,
        effort: null,
        status: 'completed',
        userText: '帮我检查样式'
      })
      const assistantTurn = db1.createTurn({
        threadId: thread.id,
        role: 'assistant',
        provider: 'antigravity',
        modelId: 'gemini-4-neon',
        effort: 'xhigh',
        status: 'streaming'
      })
      db1.upsertTurnItem({
        turnId: assistantTurn.id,
        kind: 'thinking',
        status: 'completed',
        text: '分析样式结构…',
        meta: { durationMs: 1200 }
      })
      db1.upsertTurnItem({
        turnId: assistantTurn.id,
        kind: 'text',
        status: 'completed',
        text: '已检查完毕，一切正常。'
      })
      db1.completeTurn(assistantTurn.id, {
        status: 'completed',
        durationMs: 2400,
        usage: { inputTokens: 120, outputTokens: 45 }
      })
      db1.close()

      // Reopen from disk to prove WAL persistence
      const db2 = new WorkbenchDb(dbPath)
      expect(db2.listProjects()).toHaveLength(1)
      const loadedPref = db2.getProjectPreference(project.id)
      expect(loadedPref?.provider).toBe('antigravity')
      expect(loadedPref?.modelId).toBe('gemini-4-neon')
      expect(loadedPref?.effort).toBe('xhigh')

      const transcript = db2.getThreadTranscript(thread.id)
      expect(transcript).not.toBeNull()
      expect(transcript?.turns).toHaveLength(2)
      expect(transcript?.turns[0]?.id).toBe(userTurn.id)
      expect(transcript?.turns[1]?.items).toHaveLength(2)
      expect(transcript?.turns[1]?.items[0]?.kind).toBe('thinking')
      expect(transcript?.turns[1]?.items[1]?.text).toBe('已检查完毕，一切正常。')
      expect(transcript?.turns[1]?.usage?.outputTokens).toBe(45)

      // Cascade delete project wipes threads/turns/items
      db2.removeProject(project.id)
      expect(db2.listProjects()).toHaveLength(0)
      expect(db2.listThreads()).toHaveLength(0)
      db2.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('migrates legacy DB with NOT NULL threads.project_id cleanly without losing threads or turns', () => {
    const dir = mkdtempSync(join(tmpdir(), 'workbench-db-migrate-'))
    const dbPath = join(dir, 'workbench.db')

    try {
      // Seed a legacy database with NOT NULL on threads.project_id
      const legacy = new DatabaseSync(dbPath)
      legacy.exec('PRAGMA journal_mode = WAL;')
      legacy.exec('PRAGMA foreign_keys = ON;')
      legacy.exec(`
        CREATE TABLE projects (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          root_path TEXT NOT NULL UNIQUE,
          is_git_repo INTEGER NOT NULL DEFAULT 0,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          last_opened_at INTEGER NOT NULL
        );
        CREATE TABLE project_preferences (
          project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
          provider TEXT NOT NULL,
          model_id TEXT,
          effort TEXT,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE threads (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          title_source TEXT NOT NULL DEFAULT 'auto',
          provider TEXT NOT NULL,
          model_id TEXT,
          effort TEXT,
          native_session_id TEXT,
          pinned INTEGER NOT NULL DEFAULT 0,
          archived INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE turns (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          seq INTEGER NOT NULL,
          role TEXT NOT NULL,
          provider TEXT,
          model_id TEXT,
          effort TEXT,
          status TEXT NOT NULL,
          user_text TEXT,
          attachments_json TEXT,
          duration_ms INTEGER,
          usage_json TEXT,
          created_at INTEGER NOT NULL,
          completed_at INTEGER
        );
        CREATE TABLE turn_items (
          id TEXT PRIMARY KEY,
          turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
          seq INTEGER NOT NULL,
          kind TEXT NOT NULL,
          status TEXT NOT NULL,
          text TEXT NOT NULL DEFAULT '',
          meta_json TEXT,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE app_settings (
          key TEXT PRIMARY KEY,
          value_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX idx_threads_project_updated
          ON threads(project_id, archived, pinned DESC, updated_at DESC);
      `)
      const now = Date.now()
      legacy
        .prepare(
          `INSERT INTO projects (id, name, root_path, is_git_repo, sort_order, created_at, last_opened_at)
           VALUES (?, ?, ?, 1, 0, ?, ?)`
        )
        .run('proj-legacy', 'Outhup', '/tmp/outhup', now, now)
      legacy
        .prepare(
          `INSERT INTO threads (id, project_id, title, title_source, provider, model_id, effort, native_session_id, pinned, archived, created_at, updated_at)
           VALUES (?, ?, ?, 'user', 'antigravity', 'gemini-4-neon', 'high', 'sess-123', 1, 0, ?, ?)`
        )
        .run('thread-legacy', 'proj-legacy', '已有工程对话', now, now)
      legacy
        .prepare(
          `INSERT INTO turns (id, thread_id, seq, role, provider, model_id, effort, status, user_text, created_at, completed_at)
           VALUES (?, ?, 1, 'user', NULL, NULL, NULL, 'completed', '你好', ?, ?)`
        )
        .run('turn-u1', 'thread-legacy', now, now)
      legacy
        .prepare(
          `INSERT INTO turns (id, thread_id, seq, role, provider, model_id, effort, status, user_text, created_at, completed_at)
           VALUES (?, ?, 2, 'assistant', 'antigravity', 'gemini-4-neon', 'high', 'completed', NULL, ?, ?)`
        )
        .run('turn-a1', 'thread-legacy', now, now)
      legacy
        .prepare(
          `INSERT INTO turn_items (id, turn_id, seq, kind, status, text, meta_json, updated_at)
           VALUES (?, ?, 1, 'text', 'completed', '你好！我是助手。', NULL, ?)`
        )
        .run('item-1', 'turn-a1', now)
      legacy.close()

      // Open via WorkbenchDb -> triggers safe idempotent migration
      const migrated = new WorkbenchDb(dbPath)
      const transcript = migrated.getThreadTranscript('thread-legacy')
      expect(transcript).not.toBeNull()
      expect(transcript?.thread.projectId).toBe('proj-legacy')
      expect(transcript?.thread.title).toBe('已有工程对话')
      expect(transcript?.thread.titleSource).toBe('user')
      expect(transcript?.thread.pinned).toBe(true)
      expect(transcript?.thread.nativeSessionId).toBe('sess-123')
      expect(transcript?.turns).toHaveLength(2)
      expect(transcript?.turns[0]?.userText).toBe('你好')
      expect(transcript?.turns[1]?.items).toHaveLength(1)
      expect(transcript?.turns[1]?.items[0]?.text).toBe('你好！我是助手。')

      // Creating a general thread (projectId: null) succeeds post-migration
      const generalThread = migrated.createThread({
        projectId: null,
        title: '通用对话',
        provider: 'antigravity',
        modelId: null,
        effort: 'high'
      })
      expect(generalThread.projectId).toBeNull()
      migrated.createTurn({
        threadId: generalThread.id,
        role: 'user',
        provider: null,
        modelId: null,
        effort: null,
        status: 'completed',
        userText: '聊聊架构'
      })
      migrated.close()

      // Reopen a second time to verify idempotency and schema/index/FK integrity
      const rawCheck = new DatabaseSync(dbPath)
      const cols = rawCheck.prepare('PRAGMA table_info(threads)').all() as Array<
        Record<string, unknown>
      >
      const projectIdCol = cols.find((c) => c.name === 'project_id')
      expect(Number(projectIdCol?.notnull)).toBe(0)
      const indexes = rawCheck.prepare('PRAGMA index_list(threads)').all() as Array<
        Record<string, unknown>
      >
      expect(indexes.some((idx) => idx.name === 'idx_threads_project_updated')).toBe(true)
      rawCheck.close()

      const reopened = new WorkbenchDb(dbPath)
      expect(reopened.listThreads()).toHaveLength(2)
      expect(reopened.listThreads('proj-legacy').map((t) => t.id)).toEqual(['thread-legacy'])
      expect(reopened.listThreads(null).map((t) => t.id)).toEqual([generalThread.id])

      // Removing the project cascades to project threads/turns, leaving general thread intact
      reopened.removeProject('proj-legacy')
      expect(reopened.getThread('thread-legacy')).toBeNull()
      expect(reopened.getThreadTranscript(generalThread.id)?.turns).toHaveLength(1)
      reopened.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('supports general threads (projectId: null), sending turns with homedir cwd, and moving threads between projects', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'workbench-engine-general-'))
    const dbPath = join(dir, 'workbench.db')

    const observedCwds: string[] = []
    const fakeAdapter: StructuredAgentAdapter = {
      providerId: 'claude',
      probe: async () => ({
        id: 'claude',
        name: 'Claude Code',
        command: 'claude',
        installed: true,
        executablePath: '/usr/local/bin/claude',
        version: '1.0.0',
        installHint: '',
        supportsImages: true,
        probedAt: Date.now()
      }),
      listModels: async () => [],
      runTurn: async (req) => {
        observedCwds.push(req.cwd)
        req.callbacks.onSessionId?.('native-sess-general')
        req.callbacks.onTextDelta('通用回复 OK')
        return { stopped: false, nativeSessionId: 'native-sess-general' }
      },
      disposeAll: async () => {}
    }

    const spy = vi.spyOn(ProviderRegistry.prototype, 'get').mockReturnValue(fakeAdapter)
    const engine = new AgentChatEngine({ dbPath })

    try {
      engine.updateAppSettings({
        defaultProvider: 'claude',
        defaultModelId: 'claude-sonnet-4',
        defaultEffort: 'medium'
      })

      const projectA = engine.addProject('/tmp/project-a', 'ProjectA')
      const projectB = engine.addProject('/tmp/project-b', 'ProjectB')
      engine.setProjectPreference({
        projectId: projectA.id,
        provider: 'codex',
        modelId: 'gpt-5-codex',
        effort: 'xhigh'
      })
      engine.setProjectPreference({
        projectId: projectB.id,
        provider: 'antigravity',
        modelId: 'gemini-4-neon',
        effort: 'low'
      })

      const events: EngineStreamEvent[] = []
      engine.onEvent((event) => events.push(event))

      // 1. Create empty general thread -> inherits global app_settings defaults
      const emptyGeneral = engine.createThread()
      expect(emptyGeneral.projectId).toBeNull()
      expect(emptyGeneral.provider).toBe('claude')
      expect(emptyGeneral.modelId).toBe('claude-sonnet-4')
      expect(emptyGeneral.effort).toBe('medium')
      expect(engine.listThreads(null).map((t) => t.id)).toEqual([emptyGeneral.id])
      expect(engine.listThreads(projectA.id)).toHaveLength(0)

      // 2. Move 0-turn general thread to ProjectA -> adopts ProjectA's preference
      const movedEmpty = engine.moveThreadToProject(emptyGeneral.id, projectA.id)
      expect(movedEmpty).not.toBeNull()
      expect(movedEmpty?.projectId).toBe(projectA.id)
      expect(movedEmpty?.provider).toBe('codex')
      expect(movedEmpty?.modelId).toBe('gpt-5-codex')
      expect(movedEmpty?.effort).toBe('xhigh')
      expect(engine.listThreads(null)).toHaveLength(0)
      expect(engine.listThreads(projectA.id).map((t) => t.id)).toEqual([emptyGeneral.id])

      // 3. Create another general thread, update its selection, and send a real turn
      const generalWithTurns = engine.createThread({ projectId: null })
      const updatedSelection = engine.updateThreadSelection(generalWithTurns.id, {
        provider: 'claude',
        modelId: 'claude-opus-4',
        effort: 'high'
      })
      expect(updatedSelection?.projectId).toBeNull()
      expect(engine.getAppSettings().defaultModelId).toBe('claude-opus-4')
      expect(engine.getAppSettings().defaultEffort).toBe('high')

      const turnDone = new Promise<void>((resolve, reject) => {
        const off = engine.onEvent((ev) => {
          if (ev.type === 'turn.completed' && ev.threadId === generalWithTurns.id) {
            off()
            resolve()
          } else if (ev.type === 'turn.failed' && ev.threadId === generalWithTurns.id) {
            off()
            reject(new Error(ev.message))
          }
        })
      })

      await engine.sendTurn({
        threadId: generalWithTurns.id,
        text: '请帮我总结一下今天的想法'
      })
      await turnDone

      expect(observedCwds).toEqual([homedir()])
      const transcriptBeforeMove = engine.getThreadTranscript(generalWithTurns.id)
      expect(transcriptBeforeMove?.thread.projectId).toBeNull()
      expect(transcriptBeforeMove?.thread.title).toBe('请帮我总结一下今天的想法')
      expect(transcriptBeforeMove?.thread.nativeSessionId).toBe('native-sess-general')
      expect(transcriptBeforeMove?.turns).toHaveLength(2)
      expect(transcriptBeforeMove?.turns[1]?.items[0]?.text).toBe('通用回复 OK')

      // 4. Move general thread WITH existing turns to ProjectB:
      //    preserves turns & existing model selection, clears nativeSessionId (cwd changed), emits thread.updated
      const movedWithTurns = engine.moveThreadToProject(generalWithTurns.id, projectB.id)
      expect(movedWithTurns?.projectId).toBe(projectB.id)
      expect(movedWithTurns?.nativeSessionId).toBeNull()
      expect(movedWithTurns?.provider).toBe('claude')
      expect(movedWithTurns?.modelId).toBe('claude-opus-4')
      expect(movedWithTurns?.effort).toBe('high')
      expect(engine.getThreadTranscript(generalWithTurns.id)?.turns).toHaveLength(2)
      expect(engine.listThreads(projectB.id).map((t) => t.id)).toEqual([generalWithTurns.id])
      expect(engine.listThreads(null)).toHaveLength(0)

      // 5. Move back to General Chat (projectId: null)
      const movedBackToGeneral = engine.moveThreadToProject(generalWithTurns.id, null)
      expect(movedBackToGeneral?.projectId).toBeNull()
      expect(engine.listThreads(null).map((t) => t.id)).toEqual([generalWithTurns.id])
      expect(engine.listThreads(projectB.id)).toHaveLength(0)

      // Confirm thread.updated events were emitted for moves
      const moveEvents = events.filter(
        (e) => e.type === 'thread.updated' && e.thread.id === generalWithTurns.id
      )
      expect(moveEvents.length).toBeGreaterThanOrEqual(4)
    } finally {
      spy.mockRestore()
      await engine.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('upgrades a Phase 1 DB (nullable threads.project_id) to Schema v2 idempotently without data loss', () => {
    const dir = mkdtempSync(join(tmpdir(), 'workbench-db-v2-upgrade-'))
    const dbPath = join(dir, 'workbench.db')

    try {
      // Seed an older Phase 1 database (nullable project_id, no v2 columns or tables)
      const oldDb = new DatabaseSync(dbPath)
      oldDb.exec('PRAGMA journal_mode = WAL;')
      oldDb.exec('PRAGMA foreign_keys = ON;')
      oldDb.exec(`
        CREATE TABLE projects (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          root_path TEXT NOT NULL UNIQUE,
          is_git_repo INTEGER NOT NULL DEFAULT 0,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          last_opened_at INTEGER NOT NULL
        );
        CREATE TABLE project_preferences (
          project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
          provider TEXT NOT NULL,
          model_id TEXT,
          effort TEXT,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE threads (
          id TEXT PRIMARY KEY,
          project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          title_source TEXT NOT NULL DEFAULT 'auto',
          provider TEXT NOT NULL,
          model_id TEXT,
          effort TEXT,
          native_session_id TEXT,
          pinned INTEGER NOT NULL DEFAULT 0,
          archived INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE turns (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          seq INTEGER NOT NULL,
          role TEXT NOT NULL,
          provider TEXT,
          model_id TEXT,
          effort TEXT,
          status TEXT NOT NULL,
          user_text TEXT,
          attachments_json TEXT,
          duration_ms INTEGER,
          usage_json TEXT,
          created_at INTEGER NOT NULL,
          completed_at INTEGER
        );
        CREATE TABLE turn_items (
          id TEXT PRIMARY KEY,
          turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
          seq INTEGER NOT NULL,
          kind TEXT NOT NULL,
          status TEXT NOT NULL,
          text TEXT NOT NULL DEFAULT '',
          meta_json TEXT,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE app_settings (
          key TEXT PRIMARY KEY,
          value_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `)
      const now = Date.now()
      oldDb
        .prepare(
          `INSERT INTO projects (id, name, root_path, is_git_repo, sort_order, created_at, last_opened_at)
           VALUES ('proj-1', 'Outhup', '/tmp/outhup', 1, 0, ?, ?)`
        )
        .run(now, now)
      oldDb
        .prepare(
          `INSERT INTO project_preferences (project_id, provider, model_id, effort, updated_at)
           VALUES ('proj-1', 'claude', 'claude-sonnet-4', 'high', ?)`
        )
        .run(now)
      oldDb
        .prepare(
          `INSERT INTO threads (id, project_id, title, title_source, provider, model_id, effort, native_session_id, pinned, archived, created_at, updated_at)
           VALUES ('t-proj', 'proj-1', '项目对话', 'user', 'claude', 'claude-sonnet-4', 'high', NULL, 0, 0, ?, ?)`
        )
        .run(now, now)
      oldDb
        .prepare(
          `INSERT INTO threads (id, project_id, title, title_source, provider, model_id, effort, native_session_id, pinned, archived, created_at, updated_at)
           VALUES ('t-gen', NULL, '通用对话', 'auto', 'antigravity', NULL, 'medium', NULL, 1, 0, ?, ?)`
        )
        .run(now, now)
      oldDb
        .prepare(
          `INSERT INTO turns (id, thread_id, seq, role, provider, model_id, effort, status, user_text, created_at, completed_at)
           VALUES ('turn-1', 't-gen', 1, 'user', NULL, NULL, NULL, 'completed', '通用问题', ?, ?)`
        )
        .run(now, now)
      oldDb
        .prepare(
          `INSERT INTO app_settings (key, value_json, updated_at)
           VALUES ('app_settings', '{"theme":"light"}', ?)`
        )
        .run(now)
      oldDb.close()

      // First open -> upgrades cleanly to v2
      const db1 = new WorkbenchDb(dbPath)
      const project = db1.getProject('proj-1')
      expect(project).not.toBeNull()
      expect(project?.settingsJson).toBe('{}')
      expect(db1.getProjectPreference('proj-1')?.provider).toBe('claude')
      expect(db1.getAppSettings().theme).toBe('light')

      const projThread = db1.getThread('t-proj')
      expect(projThread?.projectId).toBe('proj-1')
      expect(projThread?.workItemId).toBeNull()
      expect(projThread?.threadKind).toBe('chat')

      const genThread = db1.getThread('t-gen')
      expect(genThread?.projectId).toBeNull()
      expect(genThread?.workItemId).toBeNull()
      expect(genThread?.threadKind).toBe('chat')
      expect(db1.getThreadTranscript('t-gen')?.turns[0]?.userText).toBe('通用问题')
      db1.close()

      // Second open -> 100% idempotent, schema/indexes/user_version/FK check intact
      const db2 = new WorkbenchDb(dbPath)
      expect(db2.listProjects()).toHaveLength(1)
      expect(db2.listThreads()).toHaveLength(2)
      db2.close()

      const inspect = new DatabaseSync(dbPath)
      const version = inspect.prepare('PRAGMA user_version;').get() as { user_version: number }
      expect(version.user_version).toBe(7)

      const tables = (
        inspect
          .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
          .all() as Array<{ name: string }>
      ).map((t) => t.name)
      expect(tables).toEqual(
        expect.arrayContaining([
          'plans',
          'work_items',
          'work_item_steps',
          'entity_links',
          'prototypes',
          'prototype_revisions'
        ])
      )

      const indexes = (
        inspect
          .prepare(`SELECT name FROM sqlite_master WHERE type = 'index'`)
          .all() as Array<{ name: string }>
      ).map((i) => i.name)
      expect(indexes).toEqual(
        expect.arrayContaining([
          'idx_plans_project_order',
          'idx_work_items_proj_kind_status',
          'idx_steps_work_item_order',
          'idx_entity_links_src',
          'idx_entity_links_dst',
          'idx_prototypes_project_updated',
          'idx_prototype_revisions_proto_rev'
        ])
      )

      expect(inspect.prepare('PRAGMA foreign_key_check;').all()).toEqual([])
      inspect.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('auto-generates P-/T-/F-/B- codes per project and kind without collisions after deletes', () => {
    const db = new WorkbenchDb(':memory:')
    try {
      const projA = db.upsertProject({ name: 'Alpha', rootPath: '/tmp/alpha', isGitRepo: true })
      const projB = db.upsertProject({ name: 'Beta', rootPath: '/tmp/beta', isGitRepo: false })

      // Plans
      const p1 = db.createPlan({ projectId: projA.id, title: 'Phase 2 Core' })
      const p2 = db.createPlan({ projectId: projA.id, title: 'Phase 3 RAG' })
      expect(p1.code).toBe('P-001')
      expect(p2.code).toBe('P-002')
      db.deletePlan(p1.id)
      const p3 = db.createPlan({ projectId: projA.id, title: 'Phase 4 Proto' })
      expect(p3.code).toBe('P-003')

      const p10 = db.createPlan({ projectId: projA.id, code: 'P-010', title: 'Custom' })
      expect(p10.code).toBe('P-010')
      const p11 = db.createPlan({ projectId: projA.id, title: 'After Custom' })
      expect(p11.code).toBe('P-011')

      // Separate project resets sequence
      const pb1 = db.createPlan({ projectId: projB.id, title: 'Beta Plan' })
      expect(pb1.code).toBe('P-001')

      // Work items: task (T-), feature (F-), bug (B-)
      const t1 = db.createWorkItem({ projectId: projA.id, kind: 'task', title: 'Task 1' })
      const t2 = db.createWorkItem({ projectId: projA.id, kind: 'task', title: 'Task 2' })
      const f1 = db.createWorkItem({ projectId: projA.id, kind: 'feature', title: 'Feature 1' })
      const b1 = db.createWorkItem({ projectId: projA.id, kind: 'bug', title: 'Bug 1' })
      const b5 = db.createWorkItem({
        projectId: projA.id,
        kind: 'bug',
        code: 'B-005',
        title: 'Bug 5'
      })
      const b6 = db.createWorkItem({ projectId: projA.id, kind: 'bug', title: 'Bug 6' })
      const tb1 = db.createWorkItem({ projectId: projB.id, kind: 'task', title: 'Beta Task 1' })

      expect(t1.code).toBe('T-001')
      expect(t2.code).toBe('T-002')
      expect(f1.code).toBe('F-001')
      expect(b1.code).toBe('B-001')
      expect(b5.code).toBe('B-005')
      expect(b6.code).toBe('B-006')
      expect(tb1.code).toBe('T-001')

      // Duplicate (project_id, code) rejected by UNIQUE constraint
      expect(() =>
        db.createWorkItem({ projectId: projA.id, kind: 'task', code: 'T-001', title: 'Dup' })
      ).toThrow()
    } finally {
      db.close()
    }
  })

  it('supports full CRUD for plans, work items, steps, filtering, completed_at transitions, and cascades', () => {
    const db = new WorkbenchDb(':memory:')
    try {
      const project = db.upsertProject({
        name: 'Workbench',
        rootPath: '/tmp/workbench',
        isGitRepo: true
      })

      // Plans CRUD
      const plan = db.createPlan({
        projectId: project.id,
        title: 'Phase 2 计划',
        goal: '实现看板与同步',
        status: 'active',
        sourcePath: 'docs/plans/phase2.md',
        contentHash: 'abc123'
      })
      expect(db.getPlan(plan.id)?.title).toBe('Phase 2 计划')
      expect(db.getPlanBySourcePath(project.id, 'docs/plans/phase2.md')?.id).toBe(plan.id)
      const updatedPlan = db.updatePlan(plan.id, { status: 'done', contentHash: 'def456', lastSyncedAt: 123456 })
      expect(updatedPlan?.status).toBe('done')
      expect(updatedPlan?.contentHash).toBe('def456')
      expect(updatedPlan?.lastSyncedAt).toBe(123456)
      expect(db.listPlans(project.id)).toHaveLength(1)

      // WorkItem with initial steps in a single transaction
      const task = db.createWorkItem({
        projectId: project.id,
        planId: plan.id,
        kind: 'task',
        title: '实现 SQLite v2 迁移',
        descriptionMd: '补充表与索引',
        acceptanceMd: '单测全绿',
        status: 'todo',
        priority: 'p1',
        moduleTag: 'storage',
        metaJson: JSON.stringify({ layer: 'engine', sourceLine: 42 }),
        steps: [
          { title: '写 DDL', sourceMarker: 'file_sync', sourceLine: 10 },
          { title: '补 CRUD', isDone: true, sourceMarker: 'file_sync', sourceLine: 11 }
        ]
      })
      expect(task.code).toBe('T-001')
      expect(task.completedAt).toBeNull()
      expect(task.steps).toHaveLength(2)
      expect(task.steps?.[0]?.title).toBe('写 DDL')
      expect(task.steps?.[0]?.isDone).toBe(false)
      expect(task.steps?.[1]?.isDone).toBe(true)

      const bug = db.createWorkItem({
        projectId: project.id,
        planId: null,
        kind: 'bug',
        title: '拖拽后顺序未保存',
        status: 'blocked',
        priority: 'p0',
        moduleTag: 'board'
      })
      const feature = db.createWorkItem({
        projectId: project.id,
        planId: plan.id,
        parentId: task.id,
        kind: 'feature',
        title: '双向 Markdown 同步',
        status: 'in_progress',
        moduleTag: 'storage'
      })

      // Filtering & steps attachment
      expect(db.listWorkItems(project.id)).toHaveLength(3)
      expect(db.listWorkItems(project.id, { kind: 'bug' }).map((i) => i.id)).toEqual([bug.id])
      expect(db.listWorkItems(project.id, { planId: plan.id }).map((i) => i.id)).toEqual([
        task.id,
        feature.id
      ])
      expect(db.listWorkItems(project.id, { planId: null }).map((i) => i.id)).toEqual([bug.id])
      expect(db.listWorkItems(project.id, { status: 'in_progress' }).map((i) => i.id)).toEqual([
        feature.id
      ])
      expect(db.listWorkItems(project.id, { moduleTag: 'storage' }).map((i) => i.id)).toEqual([
        task.id,
        feature.id
      ])
      const fetchedByCode = db.getWorkItemByCode(project.id, 'T-001')
      expect(fetchedByCode?.id).toBe(task.id)
      expect(fetchedByCode?.steps).toHaveLength(2)

      // completed_at auto-set & auto-clear
      const inReview = db.updateWorkItem(task.id, { status: 'in_review' })
      expect(inReview?.completedAt).toBeNull()

      const doneItem = db.updateWorkItem(task.id, { status: 'done' })
      expect(doneItem?.status).toBe('done')
      expect(doneItem?.completedAt).not.toBeNull()
      const firstCompletedAt = doneItem!.completedAt

      // Editing title while staying done preserves completedAt
      const editedDone = db.updateWorkItem(task.id, { status: 'done', title: '实现 SQLite v2 迁移 (完成)' })
      expect(editedDone?.completedAt).toBe(firstCompletedAt)

      // Moving out of done clears completedAt
      const reopened = db.updateWorkItem(task.id, { status: 'in_progress' })
      expect(reopened?.status).toBe('in_progress')
      expect(reopened?.completedAt).toBeNull()

      // Steps CRUD & replaceWorkItemSteps
      const addedStep = db.createWorkItemStep({
        workItemId: task.id,
        title: '跑单测',
        sourceMarker: 'agent_mcp'
      })
      expect(addedStep.sortOrder).toBe(2)
      const toggledStep = db.updateWorkItemStep(addedStep.id, { isDone: true, sourceLine: 15 })
      expect(toggledStep?.isDone).toBe(true)
      expect(toggledStep?.sourceLine).toBe(15)
      db.deleteWorkItemStep(addedStep.id)
      expect(db.listWorkItemSteps(task.id)).toHaveLength(2)

      const replaced = db.replaceWorkItemSteps(task.id, [
        { title: '新步骤 1', isDone: true, sourceMarker: 'manual' },
        { title: '新步骤 2', isDone: false, sourceMarker: 'file_sync', sourceLine: 99 }
      ])
      expect(replaced).toHaveLength(2)
      expect(db.getWorkItem(task.id)?.steps?.map((s) => s.title)).toEqual(['新步骤 1', '新步骤 2'])
      expect(() => db.replaceWorkItemSteps('nonexistent-id', [])).toThrow()

      // Deleting plan unlinks work_items (ON DELETE SET NULL) without deleting them
      db.deletePlan(plan.id)
      expect(db.getPlan(plan.id)).toBeNull()
      expect(db.getWorkItem(task.id)?.planId).toBeNull()

      // Deleting parent work item cascades steps and unlinks child parent_id
      db.deleteWorkItem(task.id)
      expect(db.getWorkItem(task.id)).toBeNull()
      expect(db.listWorkItemSteps(task.id)).toHaveLength(0)
      expect(db.getWorkItem(feature.id)?.parentId).toBeNull()
    } finally {
      db.close()
    }
  })

  it('reorders work items across lanes transactionally and enforces project scoping', () => {
    const db = new WorkbenchDb(':memory:')
    try {
      const projA = db.upsertProject({ name: 'A', rootPath: '/tmp/a', isGitRepo: true })
      const projB = db.upsertProject({ name: 'B', rootPath: '/tmp/b', isGitRepo: false })

      const w1 = db.createWorkItem({ projectId: projA.id, kind: 'task', title: 'W1', status: 'todo' })
      const w2 = db.createWorkItem({ projectId: projA.id, kind: 'task', title: 'W2', status: 'todo' })
      const w3 = db.createWorkItem({ projectId: projA.id, kind: 'task', title: 'W3', status: 'done' })
      const other = db.createWorkItem({ projectId: projB.id, kind: 'task', title: 'Other', status: 'todo' })

      expect(w3.completedAt).not.toBeNull()

      const updated = db.reorderWorkItems(projA.id, [
        { id: w2.id, status: 'in_progress', sortOrder: 0 },
        { id: w1.id, status: 'done', sortOrder: 0 },
        { id: w3.id, status: 'todo', sortOrder: 0 },
        // Attempting to reorder another project's work item must be ignored
        { id: other.id, status: 'done', sortOrder: 99 }
      ])

      expect(updated.map((u) => u.id)).toEqual([w2.id, w1.id, w3.id])
      expect(db.getWorkItem(w2.id)?.status).toBe('in_progress')
      expect(db.getWorkItem(w2.id)?.sortOrder).toBe(0)
      expect(db.getWorkItem(w1.id)?.status).toBe('done')
      expect(db.getWorkItem(w1.id)?.completedAt).not.toBeNull()
      expect(db.getWorkItem(w3.id)?.status).toBe('todo')
      expect(db.getWorkItem(w3.id)?.completedAt).toBeNull()
      // Project B item untouched
      expect(db.getWorkItem(other.id)?.status).toBe('todo')
      expect(db.getWorkItem(other.id)?.sortOrder).toBe(0)
    } finally {
      db.close()
    }
  })

  it('handles entity_links CRUD with idempotent duplicate creation and filtering', () => {
    const db = new WorkbenchDb(':memory:')
    try {
      const project = db.upsertProject({ name: 'Repo', rootPath: '/tmp/repo', isGitRepo: true })

      const link1 = db.createEntityLink({
        projectId: project.id,
        srcType: 'work_item',
        srcId: 'wi-1',
        dstType: 'commit',
        dstId: 'deadbeef1234',
        relation: 'implements'
      })

      // Duplicate link is idempotent and returns original record unchanged
      const dup = db.createEntityLink({
        projectId: project.id,
        srcType: 'work_item',
        srcId: 'wi-1',
        dstType: 'commit',
        dstId: 'deadbeef1234',
        relation: 'implements'
      })
      expect(dup.id).toBe(link1.id)
      expect(dup.createdAt).toBe(link1.createdAt)
      expect(db.listEntityLinks(project.id)).toHaveLength(1)

      // Different relation creates a second link
      const link2 = db.createEntityLink({
        projectId: project.id,
        srcType: 'work_item',
        srcId: 'wi-1',
        dstType: 'doc',
        dstId: 'doc-arch',
        relation: 'references'
      })
      expect(link2.id).not.toBe(link1.id)
      expect(db.listEntityLinks(project.id)).toHaveLength(2)

      // Filtering
      expect(
        db.listEntityLinks(project.id, { srcType: 'work_item', srcId: 'wi-1' })
      ).toHaveLength(2)
      expect(
        db.listEntityLinks(project.id, { dstType: 'commit', dstId: 'deadbeef1234' }).map((l) => l.id)
      ).toEqual([link1.id])
      expect(
        db.listEntityLinks(project.id, { dstType: 'doc', dstId: 'doc-arch' }).map((l) => l.id)
      ).toEqual([link2.id])

      // Delete
      db.deleteEntityLink(link1.id)
      expect(db.listEntityLinks(project.id).map((l) => l.id)).toEqual([link2.id])
    } finally {
      db.close()
    }
  })

  it('links threads and work_items bidirectionally via AgentChatEngine and handles cascades safely', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'workbench-engine-v2-'))
    const dbPath = join(dir, 'workbench.db')
    const engine = new AgentChatEngine({ dbPath })

    try {
      const project = engine.addProject('/tmp/phase2-repo', 'Phase2Repo')
      expect(project.settingsJson).toBe('{}')

      const updatedProject = engine.updateProjectSettings(
        project.id,
        JSON.stringify({ enabledModules: ['board', 'tracker'] })
      )
      expect(updatedProject?.settingsJson).toContain('board')
      expect(engine.getProject(project.id)?.settingsJson).toContain('tracker')

      const plan = engine.createPlan({
        projectId: project.id,
        title: 'Phase 2 Plan',
        sourcePath: 'docs/plans/p2.md'
      })
      expect(engine.getPlanBySourcePath(project.id, 'docs/plans/p2.md')?.id).toBe(plan.id)

      const item = engine.createWorkItem({
        projectId: project.id,
        planId: plan.id,
        kind: 'task',
        title: '实现看板拖拽',
        steps: [{ title: '接入 dnd-kit' }]
      })
      expect(engine.getWorkItem(item.id)?.steps).toHaveLength(1)

      const events: EngineStreamEvent[] = []
      engine.onEvent((ev) => events.push(ev))

      // Create dedicated task_exec thread linked to work item
      const execThread = engine.createThread({
        projectId: project.id,
        title: `[${item.code}] ${item.title}`,
        workItemId: item.id,
        threadKind: 'task_exec'
      })
      expect(execThread.workItemId).toBe(item.id)
      expect(execThread.threadKind).toBe('task_exec')
      expect(engine.getThread(execThread.id)?.workItemId).toBe(item.id)
      expect(engine.listThreadsByWorkItem(item.id).map((t) => t.id)).toEqual([execThread.id])

      // Also attach activeThreadId on work item (mutual FK)
      const linkedItem = engine.updateWorkItem(item.id, {
        activeThreadId: execThread.id,
        status: 'in_progress'
      })
      expect(linkedItem?.activeThreadId).toBe(execThread.id)

      // Link a second thread via linkThreadToWorkItem
      const followUpThread = engine.createThread({ projectId: project.id, title: '排查细节' })
      expect(followUpThread.threadKind).toBe('chat')
      const relinked = engine.linkThreadToWorkItem(followUpThread.id, item.id, 'bug_fix')
      expect(relinked?.workItemId).toBe(item.id)
      expect(relinked?.threadKind).toBe('bug_fix')
      expect(engine.listThreadsByWorkItem(item.id)).toHaveLength(2)

      // Deleting the active thread sets work_items.active_thread_id to NULL
      await engine.deleteThread(execThread.id)
      expect(engine.getWorkItem(item.id)?.activeThreadId).toBeNull()

      // Deleting the work item sets remaining thread.work_item_id to NULL without deleting thread
      engine.deleteWorkItem(item.id)
      const survivingThread = engine.getThread(followUpThread.id)
      expect(survivingThread).not.toBeNull()
      expect(survivingThread?.workItemId).toBeNull()
      expect(survivingThread?.threadKind).toBe('bug_fix')

      // Mutual FK project cascade test: project with mutually-linked work_item <-> thread + entity_links
      const item2 = engine.createWorkItem({
        projectId: project.id,
        kind: 'bug',
        title: '互相引用测试'
      })
      const t2 = engine.createThread({
        projectId: project.id,
        workItemId: item2.id,
        threadKind: 'bug_fix'
      })
      engine.updateWorkItem(item2.id, { activeThreadId: t2.id })
      engine.createEntityLink({
        projectId: project.id,
        srcType: 'work_item',
        srcId: item2.id,
        dstType: 'thread',
        dstId: t2.id,
        relation: 'fixes'
      })

      await engine.removeProject(project.id)
      expect(engine.getProject(project.id)).toBeNull()
      expect(engine.listPlans(project.id)).toHaveLength(0)
      expect(engine.listWorkItems(project.id)).toHaveLength(0)
      expect(engine.listEntityLinks(project.id)).toHaveLength(0)
      expect(engine.listThreads(project.id)).toHaveLength(0)

      // Verify getDb() exposes underlying WorkbenchDb
      expect(engine.getDb()).toBeInstanceOf(WorkbenchDb)
      expect(events.some((e) => e.type === 'thread.updated' && e.thread.id === execThread.id)).toBe(
        true
      )
    } finally {
      await engine.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('upgrades an existing Schema v2 DB (user_version = 2) to Schema v3 idempotently without data loss', () => {
    const dir = mkdtempSync(join(tmpdir(), 'workbench-db-v3-upgrade-'))
    const dbPath = join(dir, 'workbench.db')

    try {
      // Seed a realistic Schema v2 database (user_version = 2, no prototypes tables)
      const v2 = new DatabaseSync(dbPath)
      v2.exec('PRAGMA journal_mode = WAL;')
      v2.exec('PRAGMA foreign_keys = ON;')
      v2.exec(`
        CREATE TABLE projects (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          root_path TEXT NOT NULL UNIQUE,
          is_git_repo INTEGER NOT NULL DEFAULT 0,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          last_opened_at INTEGER NOT NULL,
          settings_json TEXT NOT NULL DEFAULT '{}'
        );
        CREATE TABLE project_preferences (
          project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
          provider TEXT NOT NULL,
          model_id TEXT,
          effort TEXT,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE plans (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          code TEXT NOT NULL,
          title TEXT NOT NULL,
          goal TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'draft',
          source_path TEXT,
          content_hash TEXT NOT NULL DEFAULT '',
          last_synced_at INTEGER,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE(project_id, code)
        );
        CREATE TABLE threads (
          id TEXT PRIMARY KEY,
          project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          title_source TEXT NOT NULL DEFAULT 'auto',
          provider TEXT NOT NULL,
          model_id TEXT,
          effort TEXT,
          native_session_id TEXT,
          pinned INTEGER NOT NULL DEFAULT 0,
          archived INTEGER NOT NULL DEFAULT 0,
          work_item_id TEXT,
          thread_kind TEXT NOT NULL DEFAULT 'chat',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE work_items (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          plan_id TEXT REFERENCES plans(id) ON DELETE SET NULL,
          parent_id TEXT REFERENCES work_items(id) ON DELETE SET NULL,
          code TEXT NOT NULL,
          kind TEXT NOT NULL,
          title TEXT NOT NULL,
          description_md TEXT NOT NULL DEFAULT '',
          acceptance_md TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'todo',
          priority TEXT NOT NULL DEFAULT 'p2',
          module_tag TEXT NOT NULL DEFAULT '',
          labels_json TEXT NOT NULL DEFAULT '[]',
          meta_json TEXT NOT NULL DEFAULT '{}',
          active_thread_id TEXT REFERENCES threads(id) ON DELETE SET NULL,
          base_commit TEXT,
          head_commit TEXT,
          changed_files_json TEXT NOT NULL DEFAULT '[]',
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          completed_at INTEGER,
          UNIQUE(project_id, code)
        );
        CREATE TABLE work_item_steps (
          id TEXT PRIMARY KEY,
          work_item_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          is_done INTEGER NOT NULL DEFAULT 0,
          source_marker TEXT NOT NULL DEFAULT 'manual',
          source_line INTEGER,
          sort_order INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE entity_links (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          src_type TEXT NOT NULL,
          src_id TEXT NOT NULL,
          dst_type TEXT NOT NULL,
          dst_id TEXT NOT NULL,
          relation TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          UNIQUE(project_id, src_type, src_id, dst_type, dst_id, relation)
        );
        CREATE TABLE turns (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          seq INTEGER NOT NULL,
          role TEXT NOT NULL,
          provider TEXT,
          model_id TEXT,
          effort TEXT,
          status TEXT NOT NULL,
          user_text TEXT,
          attachments_json TEXT,
          duration_ms INTEGER,
          usage_json TEXT,
          created_at INTEGER NOT NULL,
          completed_at INTEGER
        );
        CREATE TABLE turn_items (
          id TEXT PRIMARY KEY,
          turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
          seq INTEGER NOT NULL,
          kind TEXT NOT NULL,
          status TEXT NOT NULL,
          text TEXT NOT NULL DEFAULT '',
          meta_json TEXT,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE app_settings (
          key TEXT PRIMARY KEY,
          value_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        PRAGMA user_version = 2;
      `)
      const now = Date.now()
      v2.prepare(
        `INSERT INTO projects (id, name, root_path, is_git_repo, sort_order, created_at, last_opened_at, settings_json)
         VALUES ('proj-v2', 'CodeKanban', '/tmp/ck-v2', 1, 0, ?, ?, '{"enabledModules":["board"]}')`
      ).run(now, now)
      v2.prepare(
        `INSERT INTO plans (id, project_id, code, title, goal, status, sort_order, created_at, updated_at)
         VALUES ('plan-v2', 'proj-v2', 'P-001', 'Phase 2', 'Keep all data', 'active', 0, ?, ?)`
      ).run(now, now)
      v2.prepare(
        `INSERT INTO threads (id, project_id, title, title_source, provider, model_id, effort, pinned, archived, work_item_id, thread_kind, created_at, updated_at)
         VALUES ('thread-v2', 'proj-v2', 'Existing thread', 'user', 'claude', 'claude-sonnet-4', 'high', 0, 0, NULL, 'chat', ?, ?)`
      ).run(now, now)
      v2.prepare(
        `INSERT INTO turns (id, thread_id, seq, role, status, user_text, created_at, completed_at)
         VALUES ('turn-v2', 'thread-v2', 1, 'user', 'completed', 'preserve me', ?, ?)`
      ).run(now, now)
      v2.prepare(
        `INSERT INTO work_items (id, project_id, plan_id, code, kind, title, status, priority, active_thread_id, sort_order, created_at, updated_at)
         VALUES ('wi-v2', 'proj-v2', 'plan-v2', 'T-001', 'task', 'Preserve work item', 'in_progress', 'p1', 'thread-v2', 0, ?, ?)`
      ).run(now, now)
      v2.prepare(
        `INSERT INTO work_item_steps (id, work_item_id, title, is_done, source_marker, sort_order, updated_at)
         VALUES ('step-v2', 'wi-v2', 'Preserve step', 1, 'manual', 0, ?)`
      ).run(now)
      v2.prepare(
        `INSERT INTO entity_links (id, project_id, src_type, src_id, dst_type, dst_id, relation, created_at)
         VALUES ('link-v2', 'proj-v2', 'work_item', 'wi-v2', 'thread', 'thread-v2', 'implements', ?)`
      ).run(now)
      v2.close()

      // First open migrates v2 -> v3
      const db1 = new WorkbenchDb(dbPath)
      expect(db1.getProject('proj-v2')?.settingsJson).toBe('{"enabledModules":["board"]}')
      expect(db1.getPlan('plan-v2')?.title).toBe('Phase 2')
      expect(db1.getThreadTranscript('thread-v2')?.turns[0]?.userText).toBe('preserve me')
      expect(db1.getWorkItem('wi-v2')?.steps?.[0]?.title).toBe('Preserve step')
      expect(db1.listEntityLinks('proj-v2')).toHaveLength(1)

      const proto = db1.createPrototype({
        projectId: 'proj-v2',
        workItemId: 'wi-v2',
        threadId: 'thread-v2',
        title: '登录页原型',
        specJson: JSON.stringify({ version: 1, screens: [{ id: 's1', name: 'Login' }] })
      })
      expect(proto.title).toBe('登录页原型')
      expect(proto.workItemId).toBe('wi-v2')
      expect(proto.threadId).toBe('thread-v2')
      db1.close()

      // Second open is 100% idempotent
      const db2 = new WorkbenchDb(dbPath)
      expect(db2.listPrototypes('proj-v2').map((p) => p.id)).toEqual([proto.id])
      expect(db2.getWorkItem('wi-v2')?.title).toBe('Preserve work item')
      db2.close()

      const inspect = new DatabaseSync(dbPath)
      const version = inspect.prepare('PRAGMA user_version;').get() as { user_version: number }
      expect(version.user_version).toBe(7)
      const tables = (
        inspect
          .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
          .all() as Array<{ name: string }>
      ).map((t) => t.name)
      expect(tables).toEqual(expect.arrayContaining(['prototypes', 'prototype_revisions']))
      const indexes = (
        inspect
          .prepare(`SELECT name FROM sqlite_master WHERE type = 'index'`)
          .all() as Array<{ name: string }>
      ).map((i) => i.name)
      expect(indexes).toEqual(
        expect.arrayContaining([
          'idx_prototypes_project_updated',
          'idx_prototype_revisions_proto_rev'
        ])
      )
      expect(inspect.prepare('PRAGMA foreign_key_check;').all()).toEqual([])
      inspect.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('supports full Prototype & Revision CRUD, atomic revision updates, ordering, and FK cascades via AgentChatEngine', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'workbench-engine-v3-proto-'))
    const dbPath = join(dir, 'workbench.db')
    const engine = new AgentChatEngine({ dbPath })

    try {
      const project = engine.addProject('/tmp/proto-studio-repo', 'ProtoStudio')
      const workItem = engine.createWorkItem({
        projectId: project.id,
        kind: 'feature',
        title: '仪表盘重设计'
      })
      const protoThread = engine.createThread({
        projectId: project.id,
        title: '原型对话',
        threadKind: 'prototype'
      })

      // Create two prototypes
      const protoA = engine.createPrototype({
        projectId: project.id,
        workItemId: workItem.id,
        threadId: protoThread.id,
        title: '仪表盘 v1',
        specJson: '{"screens":[]}',
        linkedFilesJson: '["src/pages/Dashboard.tsx"]'
      })
      expect(protoA.activeRevId).toBeNull()
      expect(protoA.convertedCommit).toBeNull()
      expect(protoA.linkedFilesJson).toBe('["src/pages/Dashboard.tsx"]')

      const protoB = engine.createPrototype({
        projectId: project.id,
        title: '设置页原型'
      })
      expect(protoB.specJson).toBe('{}')
      expect(protoB.linkedFilesJson).toBe('[]')

      // Creating revisions auto-increments rev_no and atomically updates parent prototype
      const rev1 = engine.createPrototypeRevision({
        prototypeId: protoA.id,
        promptSummary: '初始生成双栏布局',
        specJson: '{"screens":[{"id":"main","title":"Dashboard"}]}'
      })
      expect(rev1.revNo).toBe(1)
      expect(rev1.promptSummary).toBe('初始生成双栏布局')

      const afterRev1 = engine.getPrototype(protoA.id)
      expect(afterRev1?.activeRevId).toBe(rev1.id)
      expect(afterRev1?.specJson).toBe(rev1.specJson)
      expect(afterRev1!.updatedAt).toBeGreaterThanOrEqual(protoA.updatedAt)

      const rev2 = engine.createPrototypeRevision({
        prototypeId: protoA.id,
        promptSummary: '增加筛选栏与指标卡片',
        specJson: '{"screens":[{"id":"main","title":"Dashboard v2"}]}'
      })
      expect(rev2.revNo).toBe(2)

      const afterRev2 = engine.getPrototype(protoA.id)
      expect(afterRev2?.activeRevId).toBe(rev2.id)
      expect(afterRev2?.specJson).toBe(rev2.specJson)

      // Revisions listed in rev_no DESC order
      const revisions = engine.listPrototypeRevisions(protoA.id)
      expect(revisions.map((r) => r.revNo)).toEqual([2, 1])
      expect(revisions.map((r) => r.id)).toEqual([rev2.id, rev1.id])

      // Nonexistent prototype throws on createPrototypeRevision
      expect(() =>
        engine.createPrototypeRevision({
          prototypeId: 'missing-proto',
          specJson: '{}'
        })
      ).toThrow()

      // Update prototype metadata (convertedCommit, linkedFilesJson, rollback activeRevId)
      const updatedA = engine.updatePrototype(protoA.id, {
        title: '仪表盘终版',
        activeRevId: rev1.id,
        convertedCommit: 'abc123def',
        linkedFilesJson: '["src/pages/Dashboard.tsx","src/components/MetricsBar.tsx"]'
      })
      expect(updatedA?.title).toBe('仪表盘终版')
      expect(updatedA?.activeRevId).toBe(rev1.id)
      expect(updatedA?.convertedCommit).toBe('abc123def')
      expect(engine.updatePrototype('nonexistent', { title: 'x' })).toBeNull()

      // List ordered by updated_at DESC (protoA was updated most recently)
      expect(engine.listPrototypes(project.id).map((p) => p.id)).toEqual([protoA.id, protoB.id])

      // Deleting workItem or thread sets FK to NULL without deleting prototype
      engine.deleteWorkItem(workItem.id)
      expect(engine.getPrototype(protoA.id)?.workItemId).toBeNull()
      await engine.deleteThread(protoThread.id)
      expect(engine.getPrototype(protoA.id)?.threadId).toBeNull()

      // Deleting prototype cascades its revisions
      engine.deletePrototype(protoA.id)
      expect(engine.getPrototype(protoA.id)).toBeNull()
      expect(engine.listPrototypeRevisions(protoA.id)).toHaveLength(0)

      // Deleting project cascades remaining prototypes & revisions
      engine.createPrototypeRevision({
        prototypeId: protoB.id,
        promptSummary: 'v1',
        specJson: '{"screens":[{"id":"settings"}]}'
      })
      await engine.removeProject(project.id)
      expect(engine.listPrototypes(project.id)).toHaveLength(0)
      expect(engine.listPrototypeRevisions(protoB.id)).toHaveLength(0)
    } finally {
      await engine.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('persists chatWidth/showContextUsage settings and clears thread context with system divider', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'workbench-clear-ctx-'))
    const dbPath = join(dir, 'workbench.db')

    try {
      const engine = new AgentChatEngine({ dbPath })
      expect(engine.getAppSettings().chatWidth).toBe('wide')
      expect(engine.getAppSettings().showContextUsage).toBe(true)

      const updatedSettings = engine.updateAppSettings({
        chatWidth: 'full',
        showContextUsage: false
      })
      expect(updatedSettings.chatWidth).toBe('full')
      expect(updatedSettings.showContextUsage).toBe(false)

      const disposeSpy = vi.fn(async () => {})
      const fakeClaudeAdapter: StructuredAgentAdapter = {
        providerId: 'claude',
        probe: async () => ({
          id: 'claude',
          name: 'Claude Code',
          command: 'claude',
          installed: true,
          executablePath: '/usr/local/bin/claude',
          version: '1.0.0',
          installHint: '',
          supportsImages: true,
          probedAt: Date.now()
        }),
        listModels: async () => [],
        runTurn: async (req) => {
          req.callbacks.onSessionId?.('native-session-123')
          req.callbacks.onUsage?.({
            inputTokens: 1200,
            cachedInputTokens: 4000,
            contextTokens: 5200,
            contextWindow: 200_000
          })
          req.callbacks.onTextDelta('OK')
          return {
            nativeSessionId: 'native-session-123',
            usage: {
              inputTokens: 1200,
              outputTokens: 320,
              cachedInputTokens: 4000,
              contextTokens: 5200,
              contextWindow: 200_000
            },
            stopped: false
          }
        },
        disposeThread: disposeSpy,
        disposeAll: async () => {}
      }

      vi.spyOn(ProviderRegistry.prototype, 'get').mockReturnValue(fakeClaudeAdapter)
      vi.spyOn(ProviderRegistry.prototype, 'disposeThread').mockImplementation(disposeSpy)

      const thread = engine.createThread({ projectId: null, provider: 'claude' })
      // Empty thread cannot be cleared
      const emptyClear = await engine.clearThreadContext(thread.id)
      expect(emptyClear).toEqual({ cleared: false, dividerTurn: null, reason: 'empty' })

      const events: EngineStreamEvent[] = []
      const donePromise = new Promise<void>((resolve, reject) => {
        const off = engine.onEvent((ev) => {
          events.push(ev)
          if (ev.type === 'turn.completed' && ev.threadId === thread.id) {
            off()
            resolve()
          } else if (ev.type === 'turn.failed' && ev.threadId === thread.id) {
            off()
            reject(new Error(ev.message))
          }
        })
      })

      await engine.sendTurn({ threadId: thread.id, text: 'hello context' })
      await donePromise

      expect(events.some((ev) => ev.type === 'turn.usage' && ev.usage.contextTokens === 5200)).toBe(
        true
      )
      expect(engine.getThread(thread.id)?.nativeSessionId).toBe('native-session-123')

      const clearResult = await engine.clearThreadContext(thread.id)
      expect(clearResult.cleared).toBe(true)
      expect(clearResult.dividerTurn?.role).toBe('system')
      expect(clearResult.dividerTurn?.userText).toBe('context_cleared')
      expect(clearResult.dividerTurn?.usage?.contextTokens).toBe(5200)
      expect(disposeSpy).toHaveBeenCalledWith(thread.id)
      expect(engine.getThread(thread.id)?.nativeSessionId).toBeNull()

      // Consecutive clear with no new turns is ignored
      const duplicateClear = await engine.clearThreadContext(thread.id)
      expect(duplicateClear).toEqual({ cleared: false, dividerTurn: null, reason: 'empty' })

      await engine.dispose()

      // Reopen DB from disk and verify system role & settings survive reload
      const reloaded = new AgentChatEngine({ dbPath })
      expect(reloaded.getAppSettings().chatWidth).toBe('full')
      expect(reloaded.getAppSettings().showContextUsage).toBe(false)
      const transcript = reloaded.getThreadTranscript(thread.id)
      expect(transcript?.turns.map((t) => t.role)).toEqual(['user', 'assistant', 'system'])
      expect(transcript?.turns[2]?.userText).toBe('context_cleared')
      expect(transcript?.turns[2]?.usage?.contextTokens).toBe(5200)
      await reloaded.dispose()
    } finally {
      vi.restoreAllMocks()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not leak cleared history via conversation_handoff on the next turn or later provider switch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'workbench-clear-no-leak-'))
    const dbPath = join(dir, 'workbench.db')
    const seenRequests: Array<{ provider: string; text: string; nativeSessionId: string | null }> =
      []
    const makeFakeAdapter = (
      providerId: 'antigravity' | 'claude',
      sessionId: string,
      replyForCall: (callIndex: number) => string
    ): StructuredAgentAdapter => {
      let callCount = 0
      return {
        providerId,
        probe: async () => ({
          id: providerId,
          name: providerId,
          command: providerId,
          installed: true,
          executablePath: `/usr/local/bin/${providerId}`,
          version: '1.0.0',
          transport: 'acp',
          installHint: ''
        }),
        listModels: async () => [],
        runTurn: async (req) => {
          callCount += 1
          seenRequests.push({
            provider: providerId,
            text: req.text,
            nativeSessionId: req.nativeSessionId
          })
          const resolvedSessionId = `${sessionId}-${callCount}`
          req.callbacks.onSessionId?.(resolvedSessionId)
          req.callbacks.onTextDelta(replyForCall(callCount))
          return { nativeSessionId: resolvedSessionId, usage: null, stopped: false }
        },
        disposeThread: async () => {},
        disposeAll: async () => {}
      }
    }

    const agyAdapter = makeFakeAdapter('antigravity', 'agy-sess', (n) =>
      n === 1 ? 'old-secret-assistant-reply' : 'post-clear-agy-reply'
    )
    const claudeAdapter = makeFakeAdapter('claude', 'claude-sess', () => 'fresh-claude-reply')

    vi.spyOn(ProviderRegistry.prototype, 'get').mockImplementation((id) =>
      id === 'claude' ? claudeAdapter : agyAdapter
    )

    try {
      const engine = new AgentChatEngine({ dbPath })
      const thread = engine.createThread({ projectId: null, provider: 'antigravity' })

      const sendAndWait = async (
        text: string,
        provider?: 'antigravity' | 'claude'
      ): Promise<void> => {
        const done = new Promise<void>((resolve, reject) => {
          const off = engine.onEvent((ev) => {
            if (ev.type === 'turn.completed' && ev.threadId === thread.id) {
              off()
              resolve()
            } else if (ev.type === 'turn.failed' && ev.threadId === thread.id) {
              off()
              reject(new Error(ev.message))
            }
          })
        })
        await engine.sendTurn({ threadId: thread.id, text, ...(provider ? { provider } : {}) })
        await done
      }

      // 1. Initial conversation before clearing context
      await sendAndWait('old-secret-user-message')
      expect(seenRequests[0]).toEqual({
        provider: 'antigravity',
        text: 'old-secret-user-message',
        nativeSessionId: null
      })

      // 2. Clear context
      const cleared = await engine.clearThreadContext(thread.id)
      expect(cleared.cleared).toBe(true)

      // 3. First turn after clearing context MUST receive exact raw user text (no handoff!)
      await sendAndWait('接下来做什么？wf-3b')
      expect(seenRequests[1]).toEqual({
        provider: 'antigravity',
        text: '接下来做什么？wf-3b',
        nativeSessionId: null
      })
      expect(seenRequests[1]?.text).not.toContain('<conversation_handoff>')
      expect(seenRequests[1]?.text).not.toContain('old-secret-user-message')
      expect(seenRequests[1]?.text).not.toContain('old-secret-assistant-reply')

      // 4. Subsequent cross-agent handoff after clearing MUST only include post-clear turns
      await sendAndWait('继续推进 wf-3b', 'claude')
      expect(seenRequests[2]?.provider).toBe('claude')
      expect(seenRequests[2]?.nativeSessionId).toBeNull()
      expect(seenRequests[2]?.text).toContain('<conversation_handoff>')
      expect(seenRequests[2]?.text).toContain('接下来做什么？wf-3b')
      expect(seenRequests[2]?.text).toContain('post-clear-agy-reply')
      expect(seenRequests[2]?.text).toContain('继续推进 wf-3b')
      expect(seenRequests[2]?.text).not.toContain('old-secret-user-message')
      expect(seenRequests[2]?.text).not.toContain('old-secret-assistant-reply')

      await engine.dispose()
    } finally {
      vi.restoreAllMocks()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('persists 3-tier permissionMode across threads, preferences, and plan overrides without leaking full_access', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'workbench-permission-mode-'))
    const dbPath = join(dir, 'workbench.db')
    const seenPermissions: Array<string | undefined> = []

    const fakeAdapter: StructuredAgentAdapter = {
      providerId: 'claude',
      probe: async () => ({
        id: 'claude',
        name: 'Claude Code',
        command: 'claude',
        installed: true,
        executablePath: '/usr/local/bin/claude',
        version: '1.0.0',
        installHint: '',
        supportsImages: true,
        probedAt: Date.now()
      }),
      listModels: async () => [],
      runTurn: async (req) => {
        seenPermissions.push(req.permissionMode)
        req.callbacks.onTextDelta('ok')
        return { stopped: false, nativeSessionId: 'sess-perm-1', usage: null }
      },
      disposeAll: async () => {}
    }

    try {
      const spy = vi.spyOn(ProviderRegistry.prototype, 'get').mockReturnValue(fakeAdapter)
      const engine = new AgentChatEngine({ dbPath })

      const project = engine.addProject('/tmp/perm-proj', 'PermProj')
      engine.updateAppSettings({ defaultPermissionMode: 'read_only' })
      expect(engine.getAppSettings().defaultPermissionMode).toBe('read_only')

      // New thread in project inherits app default when project preference has not been set
      const thread1 = engine.createThread({ projectId: project.id })
      expect(thread1.permissionMode).toBe('read_only')

      // Switching to auto updates both thread and project preference
      const updatedAuto = engine.updateThreadSelection(thread1.id, {
        provider: 'claude',
        modelId: 'sonnet',
        effort: 'high',
        permissionMode: 'auto'
      })
      expect(updatedAuto?.permissionMode).toBe('auto')
      expect(engine.getEffectiveProjectPreference(project.id).permissionMode).toBe('auto')

      // Switching to full_access updates ONLY the thread, NOT project preference or app settings
      const updatedFull = engine.updateThreadSelection(thread1.id, {
        provider: 'claude',
        modelId: 'sonnet',
        effort: 'high',
        permissionMode: 'full_access'
      })
      expect(updatedFull?.permissionMode).toBe('full_access')
      expect(engine.getEffectiveProjectPreference(project.id).permissionMode).toBe('auto')
      expect(engine.getAppSettings().defaultPermissionMode).toBe('read_only')

      // Sending a turn with executionMode: 'plan' enforces read_only for that turn
      // without downgrading thread1.permissionMode from full_access
      const waitTurn = (): Promise<void> =>
        new Promise((resolve, reject) => {
          const off = engine.onEvent((ev) => {
            if (ev.type === 'turn.completed' && ev.threadId === thread1.id) {
              off()
              resolve()
            } else if (ev.type === 'turn.failed' && ev.threadId === thread1.id) {
              off()
              reject(new Error(ev.message))
            }
          })
        })

      const p1 = waitTurn()
      await engine.sendTurn({ threadId: thread1.id, text: 'plan check', executionMode: 'plan' })
      await p1
      expect(seenPermissions[0]).toBe('read_only')
      expect(engine.getThread(thread1.id)?.permissionMode).toBe('full_access')

      const p2 = waitTurn()
      await engine.sendTurn({ threadId: thread1.id, text: 'normal run' })
      await p2
      expect(seenPermissions[1]).toBe('full_access')

      await engine.dispose()
      spy.mockRestore()

      // Reopen DB and verify thread & preference persistence survived reload
      const reopened = new AgentChatEngine({ dbPath })
      expect(reopened.getThread(thread1.id)?.permissionMode).toBe('full_access')
      expect(reopened.getEffectiveProjectPreference(project.id).permissionMode).toBe('auto')
      expect(reopened.getAppSettings().defaultPermissionMode).toBe('read_only')
      await reopened.dispose()
    } finally {
      vi.restoreAllMocks()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('upgrades an existing Schema v5 DB to v6 idempotently and stores displayText vs promptText separately in sendTurn', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'workbench-db-v6-'))
    const dbPath = join(dir, 'workbench.db')

    const legacy = new DatabaseSync(dbPath)
    legacy.exec(`
      CREATE TABLE projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        root_path TEXT NOT NULL UNIQUE,
        is_git_repo INTEGER NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        last_opened_at INTEGER NOT NULL,
        settings_json TEXT NOT NULL DEFAULT '{}'
      );
      CREATE TABLE project_preferences (
        project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        provider TEXT NOT NULL,
        model_id TEXT,
        effort TEXT,
        permission_mode TEXT NOT NULL DEFAULT 'auto',
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE threads (
        id TEXT PRIMARY KEY,
        project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        title_source TEXT NOT NULL DEFAULT 'auto',
        provider TEXT NOT NULL,
        model_id TEXT,
        effort TEXT,
        permission_mode TEXT NOT NULL DEFAULT 'auto',
        native_session_id TEXT,
        pinned INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0,
        work_item_id TEXT,
        thread_kind TEXT NOT NULL DEFAULT 'chat',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE turns (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        role TEXT NOT NULL,
        provider TEXT,
        model_id TEXT,
        effort TEXT,
        status TEXT NOT NULL,
        user_text TEXT,
        attachments_json TEXT,
        duration_ms INTEGER,
        usage_json TEXT,
        created_at INTEGER NOT NULL,
        completed_at INTEGER
      );
      CREATE TABLE turn_items (
        id TEXT PRIMARY KEY,
        turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        text TEXT NOT NULL DEFAULT '',
        meta_json TEXT,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE app_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      INSERT INTO projects (id, name, root_path, is_git_repo, sort_order, created_at, last_opened_at)
      VALUES ('p-v5', 'LegacyV5', '/tmp/legacy-v5', 1, 0, 100, 100);
      INSERT INTO threads (id, project_id, title, title_source, provider, created_at, updated_at)
      VALUES ('t-v5', 'p-v5', 'Legacy Thread', 'user', 'claude', 100, 100);
      INSERT INTO turns (id, thread_id, seq, role, status, user_text, created_at, completed_at)
      VALUES ('turn-v5', 't-v5', 1, 'user', 'completed', 'old prompt', 100, 101);
      PRAGMA user_version = 5;
    `)
    legacy.close()

    const sentPrompts: string[] = []
    const fakeAdapter: ProviderAdapter = {
      id: 'claude',
      displayName: 'Claude',
      probe: async () => ({
        id: 'claude',
        displayName: 'Claude',
        installed: true,
        authenticated: true,
        version: '1.0.0',
        installHint: '',
        supportsImages: true,
        probedAt: Date.now()
      }),
      listModels: async () => [],
      runTurn: async (req) => {
        sentPrompts.push(req.text)
        req.callbacks.onTextDelta('done')
        return { stopped: false, nativeSessionId: 'sess-v6', usage: null }
      },
      disposeAll: async () => {}
    }

    try {
      const db1 = new WorkbenchDb(dbPath)
      expect(db1.getThreadTranscript('t-v5')?.turns[0]?.promptText).toBeNull()
      const explicitTurn = db1.createTurn({
        threadId: 't-v5',
        role: 'user',
        provider: null,
        modelId: null,
        effort: null,
        status: 'completed',
        userText: '/spec 登录重构',
        promptText: 'FULL SYSTEM PROMPT FOR SPEC'
      })
      expect(explicitTurn.promptText).toBe('FULL SYSTEM PROMPT FOR SPEC')
      db1.close()

      const inspect = new DatabaseSync(dbPath)
      const version = inspect.prepare('PRAGMA user_version;').get() as { user_version: number }
      expect(version.user_version).toBe(7)
      const cols = (
        inspect.prepare('PRAGMA table_info(turns);').all() as Array<{ name: string }>
      ).map((c) => c.name)
      expect(cols).toContain('prompt_text')
      inspect.close()

      vi.spyOn(ProviderRegistry.prototype, 'get').mockReturnValue(fakeAdapter)
      const engine = new AgentChatEngine({ dbPath })
      const autoThread = engine.createThread({ projectId: 'p-v5' })
      const donePromise = new Promise<void>((resolve, reject) => {
        const off = engine.onEvent((ev) => {
          if (ev.type === 'turn.completed' && ev.threadId === autoThread.id) {
            off()
            resolve()
          } else if (ev.type === 'turn.failed' && ev.threadId === autoThread.id) {
            off()
            reject(new Error(ev.message))
          }
        })
      })

      await engine.sendTurn({
        threadId: autoThread.id,
        text: '# Full Compiled Context Packet\nDetailed specification requirements...',
        displayText: '/spec 开放平台认证重构'
      })
      await donePromise

      const transcript = engine.getThreadTranscript(autoThread.id)
      const userTurn = transcript?.turns.find((t) => t.role === 'user')
      expect(userTurn?.userText).toBe('/spec 开放平台认证重构')
      expect(userTurn?.promptText).toBe(
        '# Full Compiled Context Packet\nDetailed specification requirements...'
      )
      expect(transcript?.thread.title).toBe('/spec 开放平台认证重构')
      expect(sentPrompts[0]).toBe(
        '# Full Compiled Context Packet\nDetailed specification requirements...'
      )

      await engine.dispose()
    } finally {
      vi.restoreAllMocks()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('isolates non-chat threads and persistPreference=false from overwriting project/global preferences', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'workbench-pref-isolation-'))
    const dbPath = join(dir, 'workbench.db')
    const fakeAdapter: StructuredAgentAdapter = {
      providerId: 'claude',
      probe: async () => ({
        id: 'claude',
        name: 'Claude',
        command: 'claude',
        installed: true,
        executablePath: '/usr/bin/claude',
        installHint: '',
        supportsImages: true,
        probedAt: Date.now()
      }),
      listModels: async () => [],
      runTurn: async (req) => {
        req.callbacks.onTextDelta('ok')
        return { stopped: false, nativeSessionId: null, usage: null }
      },
      disposeAll: async () => {}
    }

    try {
      vi.spyOn(ProviderRegistry.prototype, 'get').mockReturnValue(fakeAdapter)
      const engine = new AgentChatEngine({ dbPath })
      const project = engine.addProject('/tmp/project-pref-iso', 'PrefIso')
      engine.setProjectPreference({
        projectId: project.id,
        provider: 'antigravity',
        modelId: 'gemini-4-neon',
        effort: 'high'
      })

      const awaitTurnEnd = (threadId: string) =>
        new Promise<void>((resolve, reject) => {
          const off = engine.onEvent((ev) => {
            if (ev.type === 'turn.completed' && ev.threadId === threadId) {
              off()
              resolve()
            } else if (ev.type === 'turn.failed' && ev.threadId === threadId) {
              off()
              reject(new Error(ev.message))
            }
          })
        })

      // 1. Background task_exec thread: updateThreadSelection + sendTurn must NOT overwrite project preference
      const taskThread = engine.createThread({
        projectId: project.id,
        provider: 'codex',
        modelId: 'gpt-5-codex',
        effort: 'medium',
        threadKind: 'task_exec'
      })
      engine.updateThreadSelection(taskThread.id, {
        provider: 'claude',
        modelId: 'opus',
        effort: 'low'
      })
      expect(engine.getEffectiveProjectPreference(project.id)).toMatchObject({
        provider: 'antigravity',
        modelId: 'gemini-4-neon',
        effort: 'high'
      })

      const taskDone = awaitTurnEnd(taskThread.id)
      await engine.sendTurn({
        threadId: taskThread.id,
        text: 'Run background team step',
        provider: 'claude',
        modelId: 'opus',
        effort: 'low'
      })
      await taskDone
      expect(engine.getEffectiveProjectPreference(project.id)).toMatchObject({
        provider: 'antigravity',
        modelId: 'gemini-4-neon',
        effort: 'high'
      })

      // 2. Chat thread with persistPreference: false does NOT overwrite project preference
      const chatThread = engine.createThread({ projectId: project.id, threadKind: 'chat' })
      const silentDone = awaitTurnEnd(chatThread.id)
      await engine.sendTurn({
        threadId: chatThread.id,
        text: 'Temporary override',
        provider: 'codex',
        modelId: 'gpt-5',
        effort: 'low',
        persistPreference: false
      })
      await silentDone
      expect(engine.getEffectiveProjectPreference(project.id)).toMatchObject({
        provider: 'antigravity',
        modelId: 'gemini-4-neon',
        effort: 'high'
      })

      // 3. Normal chat thread sendTurn DOES persist project preference
      const normalDone = awaitTurnEnd(chatThread.id)
      await engine.sendTurn({
        threadId: chatThread.id,
        text: 'User explicit chat selection',
        provider: 'claude',
        modelId: 'sonnet',
        effort: 'medium'
      })
      await normalDone
      expect(engine.getEffectiveProjectPreference(project.id)).toMatchObject({
        provider: 'claude',
        modelId: 'sonnet',
        effort: 'medium'
      })

      await engine.dispose()
    } finally {
      vi.restoreAllMocks()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('persists team_worker threads and supports internal forkThread options without affecting default user forks', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wb-team-worker-db-'))
    try {
      const db = new WorkbenchDb(join(dir, 'workbench.sqlite'))
      const project = db.upsertProject({ name: 'Demo', rootPath: dir, isGitRepo: false })
      const source = db.createThread({
        projectId: project.id,
        title: '需求讨论',
        provider: 'claude',
        modelId: 'claude-opus-4-6',
        effort: 'high',
        threadKind: 'chat'
      })
      db.createTurn({
        threadId: source.id,
        role: 'user',
        provider: 'claude',
        modelId: 'claude-opus-4-6',
        effort: 'high',
        status: 'completed',
        userText: '规划导出功能'
      })
      const assistant = db.createTurn({
        threadId: source.id,
        role: 'assistant',
        provider: 'claude',
        modelId: 'claude-opus-4-6',
        effort: 'high',
        status: 'completed'
      })
      db.upsertTurnItem({
        turnId: assistant.id,
        seq: 1,
        kind: 'text',
        status: 'completed',
        text: '计划如下...'
      })

      // 1. Direct team_worker thread persists and reloads cleanly
      const worker = db.createThread({
        projectId: project.id,
        title: '/dev 冷读 · 导出功能',
        provider: 'claude',
        modelId: 'claude-opus-4-6',
        effort: 'medium',
        threadKind: 'team_worker'
      })
      expect(db.getThread(worker.id)?.threadKind).toBe('team_worker')

      // 2. Default user fork preserves chat kind and original title
      const userFork = db.forkThread(source, assistant.id, null, null)
      expect(userFork.threadKind).toBe('chat')
      expect(userFork.title).toBe('需求讨论')

      // 3. Internal multi-role fork marks child as team_worker with custom title
      const internalFork = db.forkThread(source, assistant.id, null, null, {
        threadKind: 'team_worker',
        title: '/dev 主控冻结 · 导出功能'
      })
      expect(internalFork.threadKind).toBe('team_worker')
      expect(internalFork.title).toBe('/dev 主控冻结 · 导出功能')
      expect(db.getThread(internalFork.id)?.threadKind).toBe('team_worker')

      db.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
