import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkbenchDb } from '../workbench-db.js'
import { AgentChatEngine } from '../../engine.js'

describe('WorkbenchDb Schema v4 (PM + Multi-BOT Command Center)', () => {
  it('upgrades an existing Schema v3 DB (user_version = 3) to Schema v4 idempotently without data loss', () => {
    const dir = mkdtempSync(join(tmpdir(), 'workbench-db-v4-upgrade-'))
    const dbPath = join(dir, 'workbench.db')

    try {
      // Seed a realistic Schema v3 database (user_version = 3, no v4 tables or work_items v4 columns)
      const v3 = new DatabaseSync(dbPath)
      v3.exec('PRAGMA journal_mode = WAL;')
      v3.exec('PRAGMA foreign_keys = ON;')
      v3.exec(`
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
        CREATE TABLE prototypes (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          work_item_id TEXT REFERENCES work_items(id) ON DELETE SET NULL,
          thread_id TEXT REFERENCES threads(id) ON DELETE SET NULL,
          title TEXT NOT NULL,
          spec_json TEXT NOT NULL DEFAULT '{}',
          active_rev_id TEXT,
          converted_commit TEXT,
          linked_files_json TEXT NOT NULL DEFAULT '[]',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE prototype_revisions (
          id TEXT PRIMARY KEY,
          prototype_id TEXT NOT NULL REFERENCES prototypes(id) ON DELETE CASCADE,
          rev_no INTEGER NOT NULL,
          prompt_summary TEXT NOT NULL DEFAULT '',
          spec_json TEXT NOT NULL DEFAULT '{}',
          created_at INTEGER NOT NULL,
          UNIQUE(prototype_id, rev_no)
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
        PRAGMA user_version = 3;
      `)

      const now = Date.now()
      v3.prepare(
        `INSERT INTO projects (id, name, root_path, is_git_repo, sort_order, created_at, last_opened_at)
         VALUES ('proj-v3', 'LegacyV3', '/tmp/legacy-v3', 1, 0, ?, ?)`
      ).run(now, now)
      v3.prepare(
        `INSERT INTO work_items (id, project_id, code, kind, title, status, priority, sort_order, created_at, updated_at)
         VALUES ('wi-v3', 'proj-v3', 'T-001', 'task', 'Pre-existing v3 item', 'todo', 'p1', 0, ?, ?)`
      ).run(now, now)
      v3.prepare(
        `INSERT INTO prototypes (id, project_id, work_item_id, title, created_at, updated_at)
         VALUES ('proto-v3', 'proj-v3', 'wi-v3', 'Existing Proto', ?, ?)`
      ).run(now, now)
      v3.close()

      // First open upgrades v3 -> v4 cleanly
      const db1 = new WorkbenchDb(dbPath)
      const existingWi = db1.getWorkItem('wi-v3')
      expect(existingWi).not.toBeNull()
      expect(existingWi?.title).toBe('Pre-existing v3 item')
      expect(existingWi?.milestoneId).toBeNull()
      expect(existingWi?.specPackageId).toBeNull()
      expect(existingWi?.assigneeRoleId).toBeNull()
      expect(db1.getPrototype('proto-v3')?.title).toBe('Existing Proto')

      const milestone = db1.createMilestone({
        projectId: 'proj-v3',
        title: 'v1.0 MVP',
        status: 'active'
      })
      expect(milestone.code).toBe('M-001')

      const spec = db1.createSpecPackage({
        projectId: 'proj-v3',
        milestoneId: milestone.id,
        prototypeId: 'proto-v3',
        title: '用户权限中心'
      })
      expect(spec.code).toBe('S-001')

      const linkedWi = db1.updateWorkItem('wi-v3', {
        milestoneId: milestone.id,
        specPackageId: spec.id
      })
      expect(linkedWi?.milestoneId).toBe(milestone.id)
      expect(linkedWi?.specPackageId).toBe(spec.id)
      db1.close()

      // Second open is 100% idempotent
      const db2 = new WorkbenchDb(dbPath)
      expect(db2.getWorkItem('wi-v3')?.milestoneId).toBe(milestone.id)
      expect(db2.getSpecPackage(spec.id)?.prototypeId).toBe('proto-v3')
      db2.close()

      // Inspect SQLite schema, version, indexes, columns, and FK integrity
      const inspect = new DatabaseSync(dbPath)
      const version = inspect.prepare('PRAGMA user_version;').get() as { user_version: number }
      expect(version.user_version).toBe(5)

      const tables = (
        inspect
          .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
          .all() as Array<{ name: string }>
      ).map((t) => t.name)
      expect(tables).toEqual(
        expect.arrayContaining([
          'bots',
          'bot_messages',
          'bot_escalations',
          'project_milestones',
          'project_roles',
          'spec_packages'
        ])
      )

      const wiCols = (
        inspect.prepare('PRAGMA table_info(work_items)').all() as Array<{ name: string }>
      ).map((c) => c.name)
      expect(wiCols).toEqual(
        expect.arrayContaining(['milestone_id', 'spec_package_id', 'assignee_role_id'])
      )

      expect(inspect.prepare('PRAGMA foreign_key_check;').all()).toEqual([])
      inspect.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('supports Bots, BotMessages, and BotEscalations CRUD, monotonic ordering, counters, and FK cascades', () => {
    const db = new WorkbenchDb(':memory:')
    try {
      const projA = db.upsertProject({ name: 'Alpha', rootPath: '/tmp/alpha-bot', isGitRepo: true })
      const projB = db.upsertProject({ name: 'Beta', rootPath: '/tmp/beta-bot', isGitRepo: false })
      const botThread = db.createThread({
        projectId: projA.id,
        title: 'Alpha BOT Home',
        provider: 'antigravity',
        modelId: null,
        effort: 'high',
        threadKind: 'bot'
      })
      expect(botThread.threadKind).toBe('bot')

      const workItem = db.createWorkItem({
        projectId: projA.id,
        kind: 'bug',
        title: '线上支付超时',
        status: 'blocked'
      })

      // Create project-bound bot & cross-project global bot
      const botA = db.createBot({
        projectId: projA.id,
        name: 'Alpha 研发大管家',
        roleTemplate: 'pm_coordinator',
        avatarEmoji: '🦊',
        personaMd: '# SOUL\n负责 Alpha 项目日常巡检与进度汇报',
        channelType: 'feishu',
        channelConfigJson: '{"webhookUrl":"https://open.feishu.cn/hook/xxx"}',
        autoReplyPolicy: 'confirm_sensitive',
        patrolIntervalMin: 30,
        homeThreadId: botThread.id
      })
      const botGlobal = db.createBot({
        projectId: null,
        name: '全局组合指挥官',
        roleTemplate: 'support_triage',
        channelType: 'local_simulator',
        status: 'paused'
      })

      expect(botA.handledCount).toBe(0)
      expect(botA.webhookSecret.length).toBeGreaterThan(0)
      expect(botGlobal.projectId).toBeNull()

      // Monotonic updated_at DESC ordering: botGlobal created after botA
      expect(db.listBots().map((b) => b.id)).toEqual([botGlobal.id, botA.id])
      expect(db.listBots({ projectId: projA.id }).map((b) => b.id)).toEqual([botA.id])
      expect(db.listBots({ projectId: null }).map((b) => b.id)).toEqual([botGlobal.id])
      expect(db.listBots({ status: 'paused' }).map((b) => b.id)).toEqual([botGlobal.id])
      expect(db.listBots({ channelType: 'feishu' }).map((b) => b.id)).toEqual([botA.id])

      // Increment handled count & update bot -> moves botA to top of updated_at DESC
      const incremented = db.incrementBotHandledCount(botA.id, 3)
      expect(incremented?.handledCount).toBe(3)
      expect(db.listBots().map((b) => b.id)).toEqual([botA.id, botGlobal.id])

      const updatedBot = db.updateBot(botA.id, {
        memoryMd: '- 2026-12-06: 发布前必须经由真人确认',
        lastPatrolAt: 1700000000000,
        lastError: null
      })
      expect(updatedBot?.memoryMd).toContain('真人确认')
      expect(updatedBot?.lastPatrolAt).toBe(1700000000000)

      // Bot Messages CRUD & created_at DESC ordering
      const m1 = db.createBotMessage({
        botId: botA.id,
        direction: 'inbound',
        externalSender: '张三',
        externalChatId: 'chat-1',
        content: 'Alpha 今天进度怎么样？',
        intent: 'inquiry'
      })
      const m2 = db.createBotMessage({
        botId: botA.id,
        direction: 'outbound',
        externalSender: botA.name,
        externalChatId: 'chat-1',
        content: '当前 1 个阻塞缺陷 B-001 待处理。',
        intent: 'status_report',
        linkedWorkItemId: workItem.id
      })
      const m3 = db.createBotMessage({
        botId: botA.id,
        direction: 'patrol',
        content: '定时巡检：发现阻塞任务 B-001',
        intent: 'patrol',
        linkedWorkItemId: workItem.id
      })

      expect(m1.projectId).toBe(projA.id)
      expect(m1.channelType).toBe('feishu')
      expect(db.listBotMessages({ botId: botA.id }).map((m) => m.id)).toEqual([m3.id, m2.id, m1.id])
      expect(db.listBotMessages({ botId: botA.id, limit: 2 }).map((m) => m.id)).toEqual([m3.id, m2.id])
      expect(db.listBotMessages({ direction: 'patrol' }).map((m) => m.id)).toEqual([m3.id])
      expect(() =>
        db.createBotMessage({ botId: 'missing-bot', direction: 'inbound', content: 'hi' })
      ).toThrow()

      // Bot Escalations CRUD, pending counts, resolvedAt transitions
      const esc1 = db.createBotEscalation({
        botId: botA.id,
        messageId: m1.id,
        workItemId: workItem.id,
        title: '是否允许今晚热修发布？',
        contextMd: 'B-001 已修复，等待生产发布确认。',
        question: '请确认发布策略',
        optionsJson: JSON.stringify([
          { label: '立即灰度发布', recommended: true },
          { label: '推迟到明天上午' }
        ]),
        severity: 'urgent'
      })
      const esc2 = db.createBotEscalation({
        botId: botGlobal.id,
        projectId: null,
        title: '跨项目资源冲突',
        question: '优先保障哪个项目？',
        severity: 'normal'
      })

      expect(esc1.status).toBe('pending')
      expect(esc1.resolvedAt).toBeNull()
      expect(db.countPendingEscalations()).toBe(2)
      expect(db.countPendingEscalations(projA.id)).toBe(1)
      expect(db.countPendingEscalations(projB.id)).toBe(0)
      expect(db.countPendingEscalations(null)).toBe(1)
      expect(db.listBotEscalations().map((e) => e.id)).toEqual([esc2.id, esc1.id])
      expect(db.listBotEscalations({ severity: 'urgent' }).map((e) => e.id)).toEqual([esc1.id])

      // Resolve esc1 -> sets resolvedAt and updates monotonic updatedAt (moves esc1 above esc2)
      const resolved = db.updateBotEscalation(esc1.id, {
        status: 'approved',
        humanDecision: '立即灰度发布',
        humanNote: '监控错误率 15 分钟'
      })
      expect(resolved?.status).toBe('approved')
      expect(resolved?.resolvedAt).not.toBeNull()
      expect(resolved?.humanDecision).toBe('立即灰度发布')
      expect(db.countPendingEscalations()).toBe(1)
      expect(db.countPendingEscalations(projA.id)).toBe(0)
      expect(db.listBotEscalations().map((e) => e.id)).toEqual([esc1.id, esc2.id])

      // Reopen esc1 -> clears resolvedAt
      const reopened = db.updateBotEscalation(esc1.id, { status: 'pending' })
      expect(reopened?.resolvedAt).toBeNull()
      expect(db.countPendingEscalations(projA.id)).toBe(1)

      // Deleting workItem/thread sets FK columns to NULL without deleting bot/messages/escalations
      db.deleteWorkItem(workItem.id)
      expect(db.getBotEscalation(esc1.id)?.workItemId).toBeNull()
      expect(db.listBotMessages({ botId: botA.id }).find((m) => m.id === m2.id)?.linkedWorkItemId).toBeNull()

      db.deleteThread(botThread.id)
      expect(db.getBot(botA.id)?.homeThreadId).toBeNull()

      // Deleting project sets bot/message/escalation project_id to NULL (ON DELETE SET NULL)
      db.removeProject(projA.id)
      expect(db.getBot(botA.id)?.projectId).toBeNull()
      expect(db.getBotEscalation(esc1.id)?.projectId).toBeNull()

      // Deleting bot cascades its messages & escalations (ON DELETE CASCADE)
      db.deleteBot(botA.id)
      expect(db.getBot(botA.id)).toBeNull()
      expect(db.listBotMessages({ botId: botA.id })).toHaveLength(0)
      expect(db.getBotEscalation(esc1.id)).toBeNull()
      expect(db.countPendingEscalations()).toBe(1) // esc2 on botGlobal remains
    } finally {
      db.close()
    }
  })

  it('supports Milestones, ProjectRoles (with lazy defaults), SpecPackages, code generation, and PortfolioSummary', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'workbench-engine-v4-pm-'))
    const dbPath = join(dir, 'workbench.db')
    const engine = new AgentChatEngine({ dbPath })

    try {
      const projA = engine.addProject('/tmp/pm-alpha', 'AlphaApp')
      const projB = engine.addProject('/tmp/pm-beta', 'BetaApp')

      // 1. Lazy default project roles seeding (idempotent)
      expect(engine.listProjectRoles(projA.id)).toHaveLength(0)
      const seeded = engine.ensureDefaultProjectRoles(projA.id)
      expect(seeded).toHaveLength(3)
      expect(seeded.map((r) => r.roleKey)).toEqual(['lead', 'implementer', 'tester'])
      expect(seeded.map((r) => r.name)).toEqual(['主控', '实施', '测试'])
      expect(seeded.every((r) => r.assigneeType === 'bot')).toBe(true)

      // Calling ensureDefaultProjectRoles again does NOT duplicate or reset custom edits
      const reviewer = seeded.find((r) => r.roleKey === 'lead')!
      engine.updateProjectRole(reviewer.id, { assigneeName: 'Afeng (Owner)' })
      const seededAgain = engine.ensureDefaultProjectRoles(projA.id)
      expect(seededAgain).toHaveLength(3)
      expect(seededAgain.find((r) => r.roleKey === 'lead')?.assigneeName).toBe('Afeng (Owner)')

      // Upsert existing role by roleKey + insert new custom role
      const botA = engine.createBot({ projectId: projA.id, name: '前端 BOT', status: 'active' })
      const upsertedFrontend = engine.upsertProjectRole({
        projectId: projA.id,
        roleKey: 'frontend',
        name: '前端主程',
        assigneeType: 'bot',
        assigneeName: '前端 BOT',
        botId: botA.id,
        provider: 'claude',
        modelId: 'claude-sonnet-4'
      })
      expect(upsertedFrontend.name).toBe('前端主程')
      expect(upsertedFrontend.botId).toBe(botA.id)

      const securityRole = engine.upsertProjectRole({
        projectId: projA.id,
        roleKey: 'security',
        name: '安全审计',
        assigneeType: 'human',
        assigneeName: 'SecLead'
      })
      expect(engine.listProjectRoles(projA.id)).toHaveLength(5)

      // 2. Milestones CRUD & M-001 auto-code generation
      const m1 = engine.createMilestone({
        projectId: projA.id,
        title: 'M1 核心架构',
        goal: '打通 Schema v4 与基础流程',
        status: 'active',
        targetDate: Date.now() + 7 * 86400_000,
        ownerRoleId: reviewer.id
      })
      const m2 = engine.createMilestone({
        projectId: projA.id,
        title: 'M2 上线验收',
        status: 'at_risk',
        targetDate: Date.now() + 14 * 86400_000
      })
      expect(m1.code).toBe('M-001')
      expect(m2.code).toBe('M-002')
      expect(m1.completedAt).toBeNull()

      const m1Completed = engine.updateMilestone(m1.id, { status: 'completed', progressOverride: 100 })
      expect(m1Completed?.completedAt).not.toBeNull()
      expect(m1Completed?.progressOverride).toBe(100)

      // 3. SpecPackages CRUD, S-001 auto-code, stage transitions & archivedAt
      const specThread = engine.createThread({
        projectId: projA.id,
        title: 'Spec 讨论',
        threadKind: 'spec'
      })
      expect(specThread.threadKind).toBe('spec')

      const s1 = engine.createSpecPackage({
        projectId: projA.id,
        milestoneId: m2.id,
        activeThreadId: specThread.id,
        title: '项目管理与 BOT 指挥台',
        summary: '规范驱动三件套 + 1 真人 × 多 BOT',
        stage: 'spec',
        specMd: '# Spec\n核心需求',
        planMd: '# Plan\n- [ ] 实现 DB\n- [ ] 实现 UI',
        testMd: '# Test\n- [ ] 单测覆盖'
      })
      const s2 = engine.createSpecPackage({
        projectId: projA.id,
        milestoneId: m1.id,
        title: '基础设施迁移',
        stage: 'archived',
        archiveMd: '# Archive\n已归档交付'
      })
      expect(s1.code).toBe('S-001')
      expect(s2.code).toBe('S-002')
      expect(s1.archivedAt).toBeNull()
      expect(s2.archivedAt).not.toBeNull()

      // Filtering & monotonic updated_at DESC
      expect(engine.listSpecPackages(projA.id).map((s) => s.id)).toEqual([s2.id, s1.id])
      expect(engine.listSpecPackages(projA.id, { milestoneId: m2.id }).map((s) => s.id)).toEqual([
        s1.id
      ])
      expect(engine.listSpecPackages(projA.id, { stage: 'archived' }).map((s) => s.id)).toEqual([
        s2.id
      ])

      const updatedS1 = engine.updateSpecPackage(s1.id, {
        stage: 'implementing',
        roleSignoffsJson: JSON.stringify([
          {
            roleId: reviewer.id,
            roleKey: 'reviewer',
            roleName: '审核人',
            stage: 'spec',
            status: 'approved',
            reviewerName: 'Afeng',
            reviewerType: 'human',
            comment: 'LGTM',
            updatedAt: Date.now()
          }
        ])
      })
      expect(updatedS1?.stage).toBe('implementing')
      expect(engine.listSpecPackages(projA.id).map((s) => s.id)).toEqual([s1.id, s2.id])

      // 4. WorkItems linked to milestone, specPackage, assigneeRole
      const wi1 = engine.createWorkItem({
        projectId: projA.id,
        milestoneId: m2.id,
        specPackageId: s1.id,
        assigneeRoleId: upsertedFrontend.id,
        kind: 'task',
        title: '实现总览页',
        status: 'done'
      })
      const wi2 = engine.createWorkItem({
        projectId: projA.id,
        milestoneId: m2.id,
        specPackageId: s1.id,
        assigneeRoleId: upsertedFrontend.id,
        kind: 'bug',
        title: '修复列表抖动',
        status: 'blocked'
      })
      expect(
        engine.listWorkItems(projA.id, { milestoneId: m2.id }).map((w) => w.id)
      ).toEqual([wi1.id, wi2.id])
      expect(
        engine.listWorkItems(projA.id, { specPackageId: s1.id }).map((w) => w.id)
      ).toEqual([wi1.id, wi2.id])
      expect(
        engine.listWorkItems(projA.id, { assigneeRoleId: upsertedFrontend.id }).map((w) => w.id)
      ).toEqual([wi1.id, wi2.id])

      // Create an escalation on projA and a global bot + escalation
      engine.createBotEscalation({
        botId: botA.id,
        specPackageId: s1.id,
        title: '确认归档范围',
        question: '是否合并导出？'
      })
      const globalBot = engine.createBot({ projectId: null, name: 'Global BOT', status: 'active' })
      engine.createBotEscalation({
        botId: globalBot.id,
        projectId: null,
        title: '全局巡检告警',
        question: '需要处理吗？'
      })

      // 5. Portfolio Summary (single-project & cross-project)
      const singlePortfolio = engine.getProjectPortfolioSummary(projA.id)
      expect(singlePortfolio.projects).toHaveLength(1)
      const entryA = singlePortfolio.projects[0]!
      expect(entryA.projectId).toBe(projA.id)
      expect(entryA.milestoneCount).toBe(2)
      expect(entryA.completedMilestoneCount).toBe(1)
      expect(entryA.atRiskMilestoneCount).toBe(1)
      expect(entryA.nextMilestone?.id).toBe(m2.id)
      expect(entryA.specTotal).toBe(2)
      expect(entryA.specArchived).toBe(1)
      expect(entryA.specActive).toBe(1)
      expect(entryA.workItemTotal).toBe(2)
      expect(entryA.workItemDone).toBe(1)
      expect(entryA.workItemBlocked).toBe(1)
      expect(entryA.progressPercent).toBe(50)
      expect(entryA.roleCount).toBe(5)
      expect(entryA.humanRoleCount).toBe(1)
      expect(entryA.botRoleCount).toBe(4)
      expect(entryA.activeBotCount).toBe(1)
      expect(entryA.pendingEscalationCount).toBe(1)
      expect(singlePortfolio.totals.activeBotCount).toBe(1)
      expect(singlePortfolio.totals.pendingEscalationCount).toBe(1)

      const allPortfolio = engine.getProjectPortfolioSummary()
      expect(allPortfolio.totals.projectCount).toBe(2)
      expect(allPortfolio.projects.map((p) => p.projectId)).toEqual(
        expect.arrayContaining([projA.id, projB.id])
      )
      // Cross-project totals include global active bots & global pending escalations
      expect(allPortfolio.totals.activeBotCount).toBe(2)
      expect(allPortfolio.totals.pendingEscalationCount).toBe(2)

      // 6. FK ON DELETE SET NULL checks
      engine.deleteBot(botA.id)
      expect(engine.getProjectRole(upsertedFrontend.id)?.botId).toBeNull()

      engine.deleteProjectRole(securityRole.id)
      expect(engine.listProjectRoles(projA.id)).toHaveLength(4)

      // Deleting a role clears milestone owner references (plain column, no FK)
      expect(engine.listMilestones(projA.id).find((m) => m.id === m1.id)?.ownerRoleId).toBe(reviewer.id)
      engine.deleteProjectRole(reviewer.id)
      expect(engine.listMilestones(projA.id).find((m) => m.id === m1.id)?.ownerRoleId).toBeNull()

      engine.deleteMilestone(m2.id)
      expect(engine.getSpecPackage(s1.id)?.milestoneId).toBeNull()
      expect(engine.getWorkItem(wi1.id)?.milestoneId).toBeNull()

      engine.deleteSpecPackage(s1.id)
      expect(engine.getWorkItem(wi1.id)?.specPackageId).toBeNull()

      // Deleting project cascades milestones, roles, specs
      await engine.removeProject(projA.id)
      expect(engine.listMilestones(projA.id)).toHaveLength(0)
      expect(engine.listProjectRoles(projA.id)).toHaveLength(0)
      expect(engine.listSpecPackages(projA.id)).toHaveLength(0)
    } finally {
      await engine.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
