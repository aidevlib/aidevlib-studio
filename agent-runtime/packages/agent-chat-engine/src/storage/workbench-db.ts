import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import type {
  AppSettings,
  BotAutoReplyPolicy,
  BotChannelType,
  BotEscalationFilter,
  BotEscalationRecord,
  BotEscalationSeverity,
  BotEscalationStatus,
  BotFilter,
  BotMessageDirection,
  BotMessageFilter,
  BotMessageIntent,
  BotMessageRecord,
  BotRecord,
  BotRoleTemplate,
  BotStatus,
  ChatAttachment,
  CreateBotEscalationInput,
  CreateBotInput,
  CreateBotMessageInput,
  CreateEntityLinkInput,
  CreateMilestoneInput,
  CreatePlanInput,
  CreatePrototypeInput,
  CreatePrototypeRevisionInput,
  CreateSpecPackageInput,
  CreateWorkItemInput,
  CreateWorkItemStepInput,
  EffortLevel,
  EntityLinkFilter,
  EntityLinkRecord,
  InitialWorkItemStepInput,
  MilestoneStatus,
  PermissionMode,
  PlanItemPayload,
  PlanRecord,
  PlanStatus,
  ProjectMilestoneRecord,
  ProjectPortfolioEntry,
  ProjectPortfolioSummary,
  ProjectPreference,
  ProjectRecord,
  ProjectRoleAssigneeType,
  ProjectRoleRecord,
  PrototypeRecord,
  PrototypeRevisionRecord,
  ProviderId,
  QueuedMessage,
  ReorderWorkItemEntry,
  SpecPackageFilter,
  SpecPackageRecord,
  SpecPackageStage,
  ThreadKind,
  ThreadRecord,
  ThreadTranscript,
  TurnItemKind,
  TurnItemRecord,
  TurnItemStatus,
  TurnRecord,
  TurnRole,
  TurnStatus,
  TurnUsage,
  UpdateBotEscalationPatch,
  UpdateBotPatch,
  UpdateMilestonePatch,
  UpdatePlanPatch,
  UpdateProjectRolePatch,
  UpdatePrototypePatch,
  UpdateSpecPackagePatch,
  UpdateWorkItemPatch,
  UpdateWorkItemStepPatch,
  UpsertProjectRoleInput,
  WorkItemFilter,
  WorkItemKind,
  WorkItemPriority,
  WorkItemRecord,
  WorkItemStatus,
  WorkItemStepRecord,
  WorkItemStepSourceMarker
} from '../types.js'

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  root_path TEXT NOT NULL UNIQUE,
  is_git_repo INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_opened_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS project_preferences (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  model_id TEXT,
  effort TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS threads (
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

CREATE TABLE IF NOT EXISTS turns (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL,
  provider TEXT,
  model_id TEXT,
  effort TEXT,
  status TEXT NOT NULL,
  user_text TEXT,
  prompt_text TEXT,
  attachments_json TEXT,
  duration_ms INTEGER,
  usage_json TEXT,
  created_at INTEGER NOT NULL,
  completed_at INTEGER
);

CREATE TABLE IF NOT EXISTS turn_items (
  id TEXT PRIMARY KEY,
  turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  meta_json TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_threads_project_updated
  ON threads(project_id, archived, pinned DESC, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_turns_thread_seq
  ON turns(thread_id, seq ASC);
CREATE INDEX IF NOT EXISTS idx_turn_items_turn_seq
  ON turn_items(turn_id, seq ASC);
`

const SCHEMA_V2_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS plans (
  id              TEXT PRIMARY KEY,
  project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  code            TEXT NOT NULL,
  title           TEXT NOT NULL,
  goal            TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL DEFAULT 'draft',
  source_path     TEXT,
  content_hash    TEXT NOT NULL DEFAULT '',
  last_synced_at  INTEGER,
  sort_order      INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  UNIQUE(project_id, code)
);

CREATE TABLE IF NOT EXISTS work_items (
  id                 TEXT PRIMARY KEY,
  project_id         TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  plan_id            TEXT REFERENCES plans(id) ON DELETE SET NULL,
  parent_id          TEXT REFERENCES work_items(id) ON DELETE SET NULL,
  code               TEXT NOT NULL,
  kind               TEXT NOT NULL,
  title              TEXT NOT NULL,
  description_md     TEXT NOT NULL DEFAULT '',
  acceptance_md      TEXT NOT NULL DEFAULT '',
  status             TEXT NOT NULL DEFAULT 'todo',
  priority           TEXT NOT NULL DEFAULT 'p2',
  module_tag         TEXT NOT NULL DEFAULT '',
  labels_json        TEXT NOT NULL DEFAULT '[]',
  meta_json          TEXT NOT NULL DEFAULT '{}',
  active_thread_id   TEXT REFERENCES threads(id) ON DELETE SET NULL,
  base_commit        TEXT,
  head_commit        TEXT,
  changed_files_json TEXT NOT NULL DEFAULT '[]',
  sort_order         INTEGER NOT NULL DEFAULT 0,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  completed_at       INTEGER,
  UNIQUE(project_id, code)
);

CREATE TABLE IF NOT EXISTS work_item_steps (
  id            TEXT PRIMARY KEY,
  work_item_id  TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
  title         TEXT NOT NULL,
  is_done       INTEGER NOT NULL DEFAULT 0,
  source_marker TEXT NOT NULL DEFAULT 'manual',
  source_line   INTEGER,
  sort_order    INTEGER NOT NULL DEFAULT 0,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS entity_links (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  src_type    TEXT NOT NULL,
  src_id      TEXT NOT NULL,
  dst_type    TEXT NOT NULL,
  dst_id      TEXT NOT NULL,
  relation    TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  UNIQUE(project_id, src_type, src_id, dst_type, dst_id, relation)
);
`

const SCHEMA_V2_INDEXES_SQL = `
CREATE INDEX IF NOT EXISTS idx_plans_project_order
  ON plans(project_id, sort_order ASC, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_work_items_proj_kind_status
  ON work_items(project_id, kind, status, sort_order ASC);
CREATE INDEX IF NOT EXISTS idx_work_items_plan
  ON work_items(plan_id);
CREATE INDEX IF NOT EXISTS idx_steps_work_item_order
  ON work_item_steps(work_item_id, sort_order ASC);
CREATE INDEX IF NOT EXISTS idx_entity_links_src
  ON entity_links(project_id, src_type, src_id);
CREATE INDEX IF NOT EXISTS idx_entity_links_dst
  ON entity_links(project_id, dst_type, dst_id);
CREATE INDEX IF NOT EXISTS idx_threads_work_item
  ON threads(work_item_id);
`

const SCHEMA_V3_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS prototypes (
  id                TEXT PRIMARY KEY,
  project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  work_item_id      TEXT REFERENCES work_items(id) ON DELETE SET NULL,
  thread_id         TEXT REFERENCES threads(id) ON DELETE SET NULL,
  title             TEXT NOT NULL,
  spec_json         TEXT NOT NULL DEFAULT '{}',
  active_rev_id     TEXT,
  converted_commit  TEXT,
  linked_files_json TEXT NOT NULL DEFAULT '[]',
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS prototype_revisions (
  id             TEXT PRIMARY KEY,
  prototype_id   TEXT NOT NULL REFERENCES prototypes(id) ON DELETE CASCADE,
  rev_no         INTEGER NOT NULL,
  prompt_summary TEXT NOT NULL DEFAULT '',
  spec_json      TEXT NOT NULL DEFAULT '{}',
  created_at     INTEGER NOT NULL,
  UNIQUE(prototype_id, rev_no)
);
`

const SCHEMA_V3_INDEXES_SQL = `
CREATE INDEX IF NOT EXISTS idx_prototypes_project_updated
  ON prototypes(project_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_prototype_revisions_proto_rev
  ON prototype_revisions(prototype_id, rev_no DESC);
`

const SCHEMA_V4_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS bots (
  id                    TEXT PRIMARY KEY,
  project_id            TEXT REFERENCES projects(id) ON DELETE SET NULL,
  name                  TEXT NOT NULL,
  role_template         TEXT NOT NULL DEFAULT 'pm_coordinator',
  avatar_emoji          TEXT NOT NULL DEFAULT '🤖',
  persona_md            TEXT NOT NULL DEFAULT '',
  memory_md             TEXT NOT NULL DEFAULT '',
  channel_type          TEXT NOT NULL DEFAULT 'local_simulator',
  channel_config_json   TEXT NOT NULL DEFAULT '{}',
  webhook_secret        TEXT NOT NULL DEFAULT '',
  provider              TEXT NOT NULL DEFAULT 'antigravity',
  model_id              TEXT,
  effort                TEXT,
  auto_reply_policy     TEXT NOT NULL DEFAULT 'confirm_sensitive',
  escalation_rules_json TEXT NOT NULL DEFAULT '{}',
  patrol_interval_min   INTEGER NOT NULL DEFAULT 0,
  last_patrol_at        INTEGER,
  home_thread_id        TEXT REFERENCES threads(id) ON DELETE SET NULL,
  status                TEXT NOT NULL DEFAULT 'active',
  last_error            TEXT,
  handled_count         INTEGER NOT NULL DEFAULT 0,
  created_at            INTEGER NOT NULL,
  updated_at            INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS bot_messages (
  id                   TEXT PRIMARY KEY,
  bot_id               TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  project_id           TEXT REFERENCES projects(id) ON DELETE SET NULL,
  direction            TEXT NOT NULL,
  channel_type         TEXT NOT NULL DEFAULT 'local_simulator',
  external_sender      TEXT NOT NULL DEFAULT '',
  external_chat_id     TEXT NOT NULL DEFAULT '',
  content              TEXT NOT NULL,
  intent               TEXT NOT NULL DEFAULT 'inquiry',
  linked_work_item_id  TEXT REFERENCES work_items(id) ON DELETE SET NULL,
  linked_escalation_id TEXT,
  created_at           INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS bot_escalations (
  id              TEXT PRIMARY KEY,
  bot_id          TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  project_id      TEXT REFERENCES projects(id) ON DELETE SET NULL,
  message_id      TEXT REFERENCES bot_messages(id) ON DELETE SET NULL,
  work_item_id    TEXT REFERENCES work_items(id) ON DELETE SET NULL,
  spec_package_id TEXT,
  title           TEXT NOT NULL,
  context_md      TEXT NOT NULL DEFAULT '',
  question        TEXT NOT NULL,
  options_json    TEXT NOT NULL DEFAULT '[]',
  severity        TEXT NOT NULL DEFAULT 'normal',
  status          TEXT NOT NULL DEFAULT 'pending',
  human_decision  TEXT,
  human_note      TEXT,
  resolved_at     INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS project_milestones (
  id                TEXT PRIMARY KEY,
  project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  code              TEXT NOT NULL,
  title             TEXT NOT NULL,
  goal              TEXT NOT NULL DEFAULT '',
  status            TEXT NOT NULL DEFAULT 'planned',
  start_date        INTEGER,
  target_date       INTEGER,
  completed_at      INTEGER,
  owner_role_id     TEXT,
  progress_override INTEGER,
  sort_order        INTEGER NOT NULL DEFAULT 0,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  UNIQUE(project_id, code)
);

CREATE TABLE IF NOT EXISTS project_roles (
  id                  TEXT PRIMARY KEY,
  project_id          TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  role_key            TEXT NOT NULL,
  name                TEXT NOT NULL,
  assignee_type       TEXT NOT NULL DEFAULT 'bot',
  assignee_name       TEXT NOT NULL DEFAULT '',
  bot_id              TEXT REFERENCES bots(id) ON DELETE SET NULL,
  provider            TEXT,
  model_id            TEXT,
  responsibilities_md TEXT NOT NULL DEFAULT '',
  stage_gates_json    TEXT NOT NULL DEFAULT '[]',
  enabled             INTEGER NOT NULL DEFAULT 1,
  sort_order          INTEGER NOT NULL DEFAULT 0,
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL,
  UNIQUE(project_id, role_key)
);

CREATE TABLE IF NOT EXISTS spec_packages (
  id                 TEXT PRIMARY KEY,
  project_id         TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  milestone_id       TEXT REFERENCES project_milestones(id) ON DELETE SET NULL,
  plan_id            TEXT REFERENCES plans(id) ON DELETE SET NULL,
  prototype_id       TEXT REFERENCES prototypes(id) ON DELETE SET NULL,
  active_thread_id   TEXT REFERENCES threads(id) ON DELETE SET NULL,
  code               TEXT NOT NULL,
  title              TEXT NOT NULL,
  summary            TEXT NOT NULL DEFAULT '',
  stage              TEXT NOT NULL DEFAULT 'proposal',
  spec_md            TEXT NOT NULL DEFAULT '',
  plan_md            TEXT NOT NULL DEFAULT '',
  test_md            TEXT NOT NULL DEFAULT '',
  role_signoffs_json TEXT NOT NULL DEFAULT '[]',
  archive_md         TEXT NOT NULL DEFAULT '',
  archived_at        INTEGER,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  UNIQUE(project_id, code)
);
`

const SCHEMA_V4_INDEXES_SQL = `
CREATE INDEX IF NOT EXISTS idx_bots_project_status
  ON bots(project_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_bot_messages_bot_created
  ON bot_messages(bot_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bot_messages_project_created
  ON bot_messages(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bot_escalations_status_updated
  ON bot_escalations(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_bot_escalations_bot_status
  ON bot_escalations(bot_id, status);
CREATE INDEX IF NOT EXISTS idx_bot_escalations_project_status
  ON bot_escalations(project_id, status);
CREATE INDEX IF NOT EXISTS idx_project_milestones_project_order
  ON project_milestones(project_id, sort_order ASC, target_date ASC);
CREATE INDEX IF NOT EXISTS idx_project_roles_project_order
  ON project_roles(project_id, sort_order ASC);
CREATE INDEX IF NOT EXISTS idx_project_roles_bot
  ON project_roles(bot_id);
CREATE INDEX IF NOT EXISTS idx_spec_packages_project_stage
  ON spec_packages(project_id, stage, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_spec_packages_milestone
  ON spec_packages(milestone_id);
CREATE INDEX IF NOT EXISTS idx_work_items_milestone
  ON work_items(milestone_id);
CREATE INDEX IF NOT EXISTS idx_work_items_spec_package
  ON work_items(spec_package_id);
CREATE INDEX IF NOT EXISTS idx_work_items_assignee_role
  ON work_items(assignee_role_id);
`

const WORK_ITEM_CODE_PREFIX: Record<WorkItemKind, 'T' | 'F' | 'B'> = {
  task: 'T',
  feature: 'F',
  bug: 'B'
}

const VALID_THREAD_KINDS: ReadonlySet<string> = new Set([
  'chat',
  'task_exec',
  'bug_fix',
  'doc_assist',
  'prototype',
  'spec',
  'bot',
  'team_worker'
])

const VALID_BOT_ROLE_TEMPLATES: ReadonlySet<string> = new Set([
  'pm_coordinator',
  'spec_architect',
  'dev_pusher',
  'qa_gatekeeper',
  'support_triage',
  'custom'
])

const VALID_BOT_CHANNEL_TYPES: ReadonlySet<string> = new Set([
  'local_simulator',
  'feishu',
  'dingtalk',
  'wecom',
  'telegram',
  'slack',
  'discord',
  'webhook'
])

const VALID_BOT_AUTO_REPLY_POLICIES: ReadonlySet<string> = new Set([
  'auto',
  'confirm_sensitive',
  'manual_only'
])

const VALID_BOT_STATUSES: ReadonlySet<string> = new Set(['active', 'paused', 'error'])

const VALID_BOT_MESSAGE_DIRECTIONS: ReadonlySet<string> = new Set([
  'inbound',
  'outbound',
  'patrol',
  'system'
])

const VALID_BOT_MESSAGE_INTENTS: ReadonlySet<string> = new Set([
  'inquiry',
  'status_report',
  'task_request',
  'escalation',
  'patrol',
  'command',
  'reply',
  'other'
])

const VALID_BOT_ESCALATION_SEVERITIES: ReadonlySet<string> = new Set(['info', 'normal', 'urgent'])

const VALID_BOT_ESCALATION_STATUSES: ReadonlySet<string> = new Set([
  'pending',
  'approved',
  'rejected',
  'replied',
  'taken_over',
  'dismissed'
])

const VALID_MILESTONE_STATUSES: ReadonlySet<string> = new Set([
  'planned',
  'active',
  'at_risk',
  'completed',
  'archived'
])

const VALID_PROJECT_ROLE_ASSIGNEE_TYPES: ReadonlySet<string> = new Set(['human', 'bot'])

const VALID_SPEC_PACKAGE_STAGES: ReadonlySet<string> = new Set([
  'proposal',
  'spec',
  'plan',
  'implementing',
  'testing',
  'archived'
])

const DEFAULT_PROJECT_ROLE_PRESETS: ReadonlyArray<{
  roleKey: string
  name: string
  assigneeType: ProjectRoleAssigneeType
  assigneeName: string
  stageGatesJson: string
  responsibilitiesMd: string
}> = [
  {
    roleKey: 'lead',
    name: '主控',
    assigneeType: 'bot',
    assigneeName: '主控',
    stageGatesJson: '["proposal","spec","plan"]',
    responsibilitiesMd:
      '负责接收需求或 Bug，阅读仓库架构与规范，拆解文件归属互斥的实施步骤、验收标准与人工确认点；处理阻断、裁决方案并把关最终放行，不直接修改业务代码。'
  },
  {
    roleKey: 'implementer',
    name: '实施',
    assigneeType: 'bot',
    assigneeName: '实施',
    stageGatesJson: '["implementing"]',
    responsibilitiesMd:
      '负责按计划步骤完成代码改动（前端、后端与数据层均可），遵守项目规范与文件边界，完成后自检 typecheck / lint / test。'
  },
  {
    roleKey: 'tester',
    name: '测试',
    assigneeType: 'bot',
    assigneeName: '测试',
    stageGatesJson: '["testing"]',
    responsibilitiesMd:
      '负责独立审查实施改动，补齐并运行自动化测试与验证命令，逐条核对验收标准，给出通过或阻断结论。'
  }
]

const VALID_PLAN_STATUSES: ReadonlySet<string> = new Set(['draft', 'active', 'done', 'archived'])

const VALID_WORK_ITEM_KINDS: ReadonlySet<string> = new Set(['task', 'feature', 'bug'])

const VALID_WORK_ITEM_STATUSES: ReadonlySet<string> = new Set([
  'planning',
  'todo',
  'in_progress',
  'in_review',
  'done',
  'blocked'
])

const VALID_WORK_ITEM_PRIORITIES: ReadonlySet<string> = new Set(['p0', 'p1', 'p2', 'p3'])

const VALID_STEP_MARKERS: ReadonlySet<string> = new Set(['manual', 'file_sync', 'agent_mcp'])

const VALID_PERMISSION_MODES: ReadonlySet<string> = new Set(['read_only', 'auto', 'full_access'])

function normalizePermissionMode(raw: unknown, fallback: PermissionMode = 'auto'): PermissionMode {
  return typeof raw === 'string' && VALID_PERMISSION_MODES.has(raw)
    ? (raw as PermissionMode)
    : fallback
}

const DEFAULT_APP_SETTINGS: AppSettings = {
  theme: 'dark',
  defaultProvider: 'antigravity',
  defaultModelId: null,
  defaultEffort: 'high',
  defaultPermissionMode: 'auto',
  sendKey: 'enter',
  queueFollowUps: true,
  fontSize: 'default',
  chatWidth: 'wide',
  showContextUsage: true,
  showHiddenFiles: false,
  codeWordWrap: false
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || raw.length === 0) {
    return fallback
  }
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export class WorkbenchDb {
  private readonly db: DatabaseSync
  private txDepth = 0

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true })
    }
    this.db = new DatabaseSync(dbPath)
    this.db.exec('PRAGMA journal_mode = WAL;')
    this.db.exec('PRAGMA busy_timeout = 5000;')
    this.db.exec('PRAGMA foreign_keys = ON;')
    this.db.exec(SCHEMA_SQL)
    this.migrateNullableThreadProjectId()
    this.migrateSchemaV2()
    this.migrateSchemaV3()
    this.migrateSchemaV4()
    this.migrateSchemaV5()
    this.migrateSchemaV6()
    this.migrateSchemaV7()
  }

  private withTransaction<T>(fn: () => T): T {
    const isOuter = this.txDepth === 0
    const savepoint = `sp_${this.txDepth}`
    if (isOuter) {
      this.db.exec('BEGIN IMMEDIATE;')
    } else {
      this.db.exec(`SAVEPOINT ${savepoint};`)
    }
    this.txDepth += 1
    try {
      const result = fn()
      this.txDepth -= 1
      if (isOuter) {
        this.db.exec('COMMIT;')
      } else {
        this.db.exec(`RELEASE SAVEPOINT ${savepoint};`)
      }
      return result
    } catch (error) {
      this.txDepth -= 1
      try {
        if (isOuter) {
          this.db.exec('ROLLBACK;')
        } else {
          this.db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint};`)
        }
      } catch {
        // Ignore rollback failure so original error surfaces
      }
      throw error
    }
  }

  private hasColumn(tableName: string, columnName: string): boolean {
    const columns = this.db
      .prepare(`PRAGMA table_info(${tableName})`)
      .all() as Array<Record<string, unknown>>
    return columns.some((col) => col.name === columnName)
  }

  private migrateSchemaV2(): void {
    this.withTransaction(() => {
      this.db.exec(SCHEMA_V2_TABLES_SQL)

      if (!this.hasColumn('projects', 'settings_json')) {
        this.db.exec(`ALTER TABLE projects ADD COLUMN settings_json TEXT NOT NULL DEFAULT '{}';`)
      }
      if (!this.hasColumn('threads', 'work_item_id')) {
        this.db.exec(
          `ALTER TABLE threads ADD COLUMN work_item_id TEXT REFERENCES work_items(id) ON DELETE SET NULL;`
        )
      }
      if (!this.hasColumn('threads', 'thread_kind')) {
        this.db.exec(`ALTER TABLE threads ADD COLUMN thread_kind TEXT NOT NULL DEFAULT 'chat';`)
      }

      this.db.exec(SCHEMA_V2_INDEXES_SQL)

      const versionRow = this.db.prepare('PRAGMA user_version;').get() as
        | { user_version?: number }
        | undefined
      if (Number(versionRow?.user_version ?? 0) < 2) {
        this.db.exec('PRAGMA user_version = 2;')
      }
    })
  }

  private migrateSchemaV3(): void {
    this.withTransaction(() => {
      this.db.exec(SCHEMA_V3_TABLES_SQL)
      this.db.exec(SCHEMA_V3_INDEXES_SQL)

      const versionRow = this.db.prepare('PRAGMA user_version;').get() as
        | { user_version?: number }
        | undefined
      if (Number(versionRow?.user_version ?? 0) < 3) {
        this.db.exec('PRAGMA user_version = 3;')
      }
    })
  }

  private migrateSchemaV4(): void {
    this.withTransaction(() => {
      this.db.exec(SCHEMA_V4_TABLES_SQL)

      if (!this.hasColumn('work_items', 'milestone_id')) {
        this.db.exec(
          `ALTER TABLE work_items ADD COLUMN milestone_id TEXT REFERENCES project_milestones(id) ON DELETE SET NULL;`
        )
      }
      if (!this.hasColumn('work_items', 'spec_package_id')) {
        this.db.exec(
          `ALTER TABLE work_items ADD COLUMN spec_package_id TEXT REFERENCES spec_packages(id) ON DELETE SET NULL;`
        )
      }
      if (!this.hasColumn('work_items', 'assignee_role_id')) {
        this.db.exec(
          `ALTER TABLE work_items ADD COLUMN assignee_role_id TEXT REFERENCES project_roles(id) ON DELETE SET NULL;`
        )
      }

      this.db.exec(SCHEMA_V4_INDEXES_SQL)

      const versionRow = this.db.prepare('PRAGMA user_version;').get() as
        | { user_version?: number }
        | undefined
      if (Number(versionRow?.user_version ?? 0) < 4) {
        this.db.exec('PRAGMA user_version = 4;')
      }
    })
  }

  private migrateSchemaV5(): void {
    this.withTransaction(() => {
      if (!this.hasColumn('project_preferences', 'permission_mode')) {
        this.db.exec(
          `ALTER TABLE project_preferences ADD COLUMN permission_mode TEXT NOT NULL DEFAULT 'auto';`
        )
      }
      if (!this.hasColumn('threads', 'permission_mode')) {
        this.db.exec(
          `ALTER TABLE threads ADD COLUMN permission_mode TEXT NOT NULL DEFAULT 'auto';`
        )
      }

      const versionRow = this.db.prepare('PRAGMA user_version;').get() as
        | { user_version?: number }
        | undefined
      if (Number(versionRow?.user_version ?? 0) < 5) {
        this.db.exec('PRAGMA user_version = 5;')
      }
    })
  }

  private migrateSchemaV6(): void {
    this.withTransaction(() => {
      if (!this.hasColumn('turns', 'prompt_text')) {
        this.db.exec(`ALTER TABLE turns ADD COLUMN prompt_text TEXT;`)
      }

      const versionRow = this.db.prepare('PRAGMA user_version;').get() as
        | { user_version?: number }
        | undefined
      if (Number(versionRow?.user_version ?? 0) < 6) {
        this.db.exec('PRAGMA user_version = 6;')
      }
    })
  }

  private migrateSchemaV7(): void {
    this.withTransaction(() => {
      if (!this.hasColumn('threads', 'fork_json')) {
        this.db.exec('ALTER TABLE threads ADD COLUMN fork_json TEXT')
      }
      if (!this.hasColumn('turns', 'checkpoint_json')) {
        this.db.exec('ALTER TABLE turns ADD COLUMN checkpoint_json TEXT')
      }
      // Consumed rows keep only the unique receipt, never a second copy of the prompt.
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS chat_messages (
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          id TEXT NOT NULL, position INTEGER NOT NULL, payload TEXT,
          PRIMARY KEY (thread_id,id)
        );
        CREATE INDEX IF NOT EXISTS idx_chat_waiting ON chat_messages(thread_id,position)
          WHERE payload IS NOT NULL;
      `)
      const version = this.db.prepare('PRAGMA user_version').get()
      if (Number(version?.user_version) < 7) this.db.exec('PRAGMA user_version = 7')
    })
  }

  private nextMonotonicTimestamp(
    table: 'bots' | 'bot_messages' | 'bot_escalations' | 'spec_packages',
    column: 'updated_at' | 'created_at',
    currentTimestamp?: number
  ): number {
    const maxRow = this.db
      .prepare(`SELECT MAX(${column}) AS max_ts FROM ${table}`)
      .get() as { max_ts: number | null } | undefined
    const maxTableTs = maxRow?.max_ts != null ? Number(maxRow.max_ts) : null
    return Math.max(
      Date.now(),
      currentTimestamp !== undefined ? currentTimestamp + 1 : 0,
      maxTableTs !== null ? maxTableTs + 1 : 0
    )
  }

  private generateNextCode(
    table: 'plans' | 'work_items' | 'project_milestones' | 'spec_packages',
    projectId: string,
    prefix: 'P' | 'T' | 'F' | 'B' | 'M' | 'S'
  ): string {
    const rows = this.db
      .prepare(`SELECT code FROM ${table} WHERE project_id = ? AND code LIKE ?`)
      .all(projectId, `${prefix}-%`) as Array<{ code: string }>
    const pattern = new RegExp(`^${prefix}-(\\d+)$`)
    const existing = new Set<string>()
    let maxNum = 0
    for (const row of rows) {
      existing.add(row.code)
      const match = pattern.exec(row.code)
      if (match) {
        const num = Number.parseInt(match[1], 10)
        if (Number.isFinite(num) && num > maxNum) {
          maxNum = num
        }
      }
    }
    let nextNum = maxNum + 1
    let candidate = `${prefix}-${String(nextNum).padStart(3, '0')}`
    while (existing.has(candidate)) {
      nextNum += 1
      candidate = `${prefix}-${String(nextNum).padStart(3, '0')}`
    }
    return candidate
  }

  private migrateNullableThreadProjectId(): void {
    const columns = this.db
      .prepare(`PRAGMA table_info(threads)`)
      .all() as Array<Record<string, unknown>>
    const projectIdCol = columns.find((col) => col.name === 'project_id')
    if (!projectIdCol || Number(projectIdCol.notnull) === 0) {
      return
    }

    // PRAGMA foreign_keys must be changed outside a transaction so swapping
    // `threads` does not trigger ON DELETE CASCADE on existing `turns`.
    this.db.exec('PRAGMA foreign_keys = OFF;')
    let inTransaction = false
    try {
      this.db.exec('BEGIN IMMEDIATE;')
      inTransaction = true
      this.db.exec(`
        DROP TABLE IF EXISTS threads_migration_new;
        CREATE TABLE threads_migration_new (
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
        INSERT INTO threads_migration_new (
          id, project_id, title, title_source, provider, model_id, effort,
          native_session_id, pinned, archived, created_at, updated_at
        )
        SELECT
          id, project_id, title, title_source, provider, model_id, effort,
          native_session_id, pinned, archived, created_at, updated_at
        FROM threads;
        DROP TABLE threads;
        ALTER TABLE threads_migration_new RENAME TO threads;
        CREATE INDEX IF NOT EXISTS idx_threads_project_updated
          ON threads(project_id, archived, pinned DESC, updated_at DESC);
      `)
      const fkViolations = [
        ...this.db.prepare('PRAGMA foreign_key_check(threads);').all(),
        ...this.db.prepare('PRAGMA foreign_key_check(turns);').all()
      ]
      if (fkViolations.length > 0) {
        throw new Error(
          `Foreign key check failed during threads migration: ${JSON.stringify(fkViolations)}`
        )
      }
      this.db.exec('COMMIT;')
      inTransaction = false
    } catch (error) {
      if (inTransaction) {
        try {
          this.db.exec('ROLLBACK;')
        } catch {
          // Ignore rollback failure so original error surfaces
        }
      }
      throw error
    } finally {
      this.db.exec('PRAGMA foreign_keys = ON;')
    }
  }

  close(): void {
    this.db.close()
  }

  // ---- Projects ----

  listProjects(): ProjectRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, root_path, is_git_repo, sort_order, created_at, last_opened_at, settings_json
         FROM projects
         ORDER BY sort_order ASC, last_opened_at DESC`
      )
      .all() as Array<Record<string, unknown>>
    return rows.map((row) => this.mapProject(row))
  }

  getProject(projectId: string): ProjectRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, name, root_path, is_git_repo, sort_order, created_at, last_opened_at, settings_json
         FROM projects WHERE id = ?`
      )
      .get(projectId) as Record<string, unknown> | undefined
    return row ? this.mapProject(row) : null
  }

  getProjectByPath(rootPath: string): ProjectRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, name, root_path, is_git_repo, sort_order, created_at, last_opened_at, settings_json
         FROM projects WHERE root_path = ?`
      )
      .get(rootPath) as Record<string, unknown> | undefined
    return row ? this.mapProject(row) : null
  }

  upsertProject(input: {
    name: string
    rootPath: string
    isGitRepo: boolean
    settingsJson?: string
  }): ProjectRecord {
    const now = Date.now()
    const existing = this.getProjectByPath(input.rootPath)
    if (existing) {
      const settingsJson = input.settingsJson ?? existing.settingsJson
      this.db
        .prepare(
          `UPDATE projects SET name = ?, is_git_repo = ?, last_opened_at = ?, settings_json = ? WHERE id = ?`
        )
        .run(input.name, input.isGitRepo ? 1 : 0, now, settingsJson, existing.id)
      return {
        ...existing,
        name: input.name,
        isGitRepo: input.isGitRepo,
        lastOpenedAt: now,
        settingsJson
      }
    }
    const id = randomUUID()
    const maxSortRow = this.db
      .prepare(`SELECT COALESCE(MAX(sort_order), -1) AS max_sort FROM projects`)
      .get() as { max_sort: number } | undefined
    const sortOrder = (maxSortRow?.max_sort ?? -1) + 1
    const settingsJson = input.settingsJson ?? '{}'
    this.db
      .prepare(
        `INSERT INTO projects (id, name, root_path, is_git_repo, sort_order, created_at, last_opened_at, settings_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, input.name, input.rootPath, input.isGitRepo ? 1 : 0, sortOrder, now, now, settingsJson)
    return {
      id,
      name: input.name,
      rootPath: input.rootPath,
      isGitRepo: input.isGitRepo,
      sortOrder,
      createdAt: now,
      lastOpenedAt: now,
      settingsJson
    }
  }

  updateProjectSettings(projectId: string, settingsJson: string): ProjectRecord | null {
    const existing = this.getProject(projectId)
    if (!existing) {
      return null
    }
    this.db.prepare(`UPDATE projects SET settings_json = ? WHERE id = ?`).run(settingsJson, projectId)
    return {
      ...existing,
      settingsJson
    }
  }

  removeProject(projectId: string): void {
    this.db.prepare(`DELETE FROM projects WHERE id = ?`).run(projectId)
  }

  // ---- Project Preferences ----

  getProjectPreference(projectId: string): ProjectPreference | null {
    const row = this.db
      .prepare(
        `SELECT project_id, provider, model_id, effort, permission_mode, updated_at
         FROM project_preferences WHERE project_id = ?`
      )
      .get(projectId) as Record<string, unknown> | undefined
    if (!row) {
      return null
    }
    return {
      projectId: String(row.project_id),
      provider: row.provider as ProviderId,
      modelId: typeof row.model_id === 'string' ? row.model_id : null,
      effort: typeof row.effort === 'string' ? (row.effort as EffortLevel) : null,
      permissionMode: normalizePermissionMode(row.permission_mode),
      updatedAt: Number(row.updated_at)
    }
  }

  listProjectPreferences(): ProjectPreference[] {
    const rows = this.db
      .prepare(
        `SELECT project_id, provider, model_id, effort, permission_mode, updated_at FROM project_preferences`
      )
      .all() as Array<Record<string, unknown>>
    return rows.map((row) => ({
      projectId: String(row.project_id),
      provider: row.provider as ProviderId,
      modelId: typeof row.model_id === 'string' ? row.model_id : null,
      effort: typeof row.effort === 'string' ? (row.effort as EffortLevel) : null,
      permissionMode: normalizePermissionMode(row.permission_mode),
      updatedAt: Number(row.updated_at)
    }))
  }

  setProjectPreference(input: {
    projectId: string
    provider: ProviderId
    modelId: string | null
    effort: EffortLevel | null
    permissionMode?: PermissionMode
  }): ProjectPreference {
    const updatedAt = Date.now()
    const existing = input.permissionMode === undefined ? this.getProjectPreference(input.projectId) : null
    const permissionMode = normalizePermissionMode(
      input.permissionMode ?? existing?.permissionMode,
      'auto'
    )
    this.db
      .prepare(
        `INSERT INTO project_preferences (project_id, provider, model_id, effort, permission_mode, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id) DO UPDATE SET
           provider = excluded.provider,
           model_id = excluded.model_id,
           effort = excluded.effort,
           permission_mode = excluded.permission_mode,
           updated_at = excluded.updated_at`
      )
      .run(input.projectId, input.provider, input.modelId, input.effort, permissionMode, updatedAt)
    return {
      projectId: input.projectId,
      provider: input.provider,
      modelId: input.modelId,
      effort: input.effort,
      permissionMode,
      updatedAt
    }
  }

  // ---- Threads ----

  listThreads(projectId?: string | null): ThreadRecord[] {
    let rows: Array<Record<string, unknown>>
    if (projectId === undefined) {
      rows = this.db
        .prepare(
          `SELECT * FROM threads WHERE archived = 0
           ORDER BY pinned DESC, updated_at DESC`
        )
        .all() as Array<Record<string, unknown>>
    } else if (projectId === null) {
      rows = this.db
        .prepare(
          `SELECT * FROM threads WHERE project_id IS NULL AND archived = 0
           ORDER BY pinned DESC, updated_at DESC`
        )
        .all() as Array<Record<string, unknown>>
    } else {
      rows = this.db
        .prepare(
          `SELECT * FROM threads WHERE project_id = ? AND archived = 0
           ORDER BY pinned DESC, updated_at DESC`
        )
        .all(projectId) as Array<Record<string, unknown>>
    }
    return rows.map((row) => this.mapThread(row))
  }

  getThread(threadId: string): ThreadRecord | null {
    const row = this.db.prepare(`SELECT * FROM threads WHERE id = ?`).get(threadId) as
      | Record<string, unknown>
      | undefined
    return row ? this.mapThread(row) : null
  }

  listThreadsByWorkItem(workItemId: string): ThreadRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM threads WHERE work_item_id = ? AND archived = 0
         ORDER BY pinned DESC, updated_at DESC`
      )
      .all(workItemId) as Array<Record<string, unknown>>
    return rows.map((row) => this.mapThread(row))
  }

  createThread(input: {
    projectId: string | null
    title?: string
    provider: ProviderId
    modelId: string | null
    effort: EffortLevel | null
    permissionMode?: PermissionMode
    workItemId?: string | null
    threadKind?: ThreadKind
  }): ThreadRecord {
    const id = randomUUID()
    const now = Date.now()
    const title = input.title?.trim() || '新对话'
    const permissionMode = normalizePermissionMode(input.permissionMode, 'auto')
    const workItemId = input.workItemId ?? null
    const threadKind: ThreadKind = input.threadKind ?? 'chat'
    this.db
      .prepare(
        `INSERT INTO threads (
           id, project_id, title, title_source, provider, model_id, effort, permission_mode,
           native_session_id, pinned, archived, work_item_id, thread_kind, created_at, updated_at
         ) VALUES (?, ?, ?, 'auto', ?, ?, ?, ?, NULL, 0, 0, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.projectId,
        title,
        input.provider,
        input.modelId,
        input.effort,
        permissionMode,
        workItemId,
        threadKind,
        now,
        now
      )
    return {
      id,
      projectId: input.projectId,
      title,
      titleSource: 'auto',
      provider: input.provider,
      modelId: input.modelId,
      effort: input.effort,
      permissionMode,
      nativeSessionId: null,
      pinned: false,
      archived: false,
      workItemId,
      threadKind,
      createdAt: now,
      updatedAt: now
    }
  }

  updateThread(
    threadId: string,
    patch: Partial<{
      projectId: string | null
      title: string
      titleSource: 'auto' | 'user'
      provider: ProviderId
      modelId: string | null
      effort: EffortLevel | null
      permissionMode: PermissionMode
      nativeSessionId: string | null
      pinned: boolean
      archived: boolean
      workItemId: string | null
      threadKind: ThreadKind
      updatedAt: number
    }>
  ): ThreadRecord | null {
    const current = this.getThread(threadId)
    if (!current) {
      return null
    }
    const next: ThreadRecord = {
      ...current,
      ...(patch.projectId !== undefined ? { projectId: patch.projectId } : {}),
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.titleSource !== undefined ? { titleSource: patch.titleSource } : {}),
      ...(patch.provider !== undefined ? { provider: patch.provider } : {}),
      ...(patch.modelId !== undefined ? { modelId: patch.modelId } : {}),
      ...(patch.effort !== undefined ? { effort: patch.effort } : {}),
      ...(patch.permissionMode !== undefined
        ? { permissionMode: normalizePermissionMode(patch.permissionMode, current.permissionMode ?? 'auto') }
        : {}),
      ...(patch.nativeSessionId !== undefined ? { nativeSessionId: patch.nativeSessionId } : {}),
      ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
      ...(patch.archived !== undefined ? { archived: patch.archived } : {}),
      ...(patch.workItemId !== undefined ? { workItemId: patch.workItemId } : {}),
      ...(patch.threadKind !== undefined ? { threadKind: patch.threadKind } : {}),
      updatedAt: patch.updatedAt ?? Date.now()
    }
    this.db
      .prepare(
        `UPDATE threads
         SET project_id = ?, title = ?, title_source = ?, provider = ?, model_id = ?, effort = ?,
             permission_mode = ?, native_session_id = ?, pinned = ?, archived = ?, work_item_id = ?, thread_kind = ?,
             updated_at = ?
         WHERE id = ?`
      )
      .run(
        next.projectId,
        next.title,
        next.titleSource,
        next.provider,
        next.modelId,
        next.effort,
        normalizePermissionMode(next.permissionMode, 'auto'),
        next.nativeSessionId,
        next.pinned ? 1 : 0,
        next.archived ? 1 : 0,
        next.workItemId,
        next.threadKind,
        next.updatedAt,
        threadId
      )
    return next
  }

  countThreadTurns(threadId: string): number {
    const row = this.db
      .prepare(`SELECT COUNT(1) AS cnt FROM turns WHERE thread_id = ?`)
      .get(threadId) as { cnt: number } | undefined
    return Number(row?.cnt ?? 0)
  }

  deleteThread(threadId: string): void {
    this.db.prepare(`DELETE FROM threads WHERE id = ?`).run(threadId)
  }

  // ---- Turns & Turn Items ----

  hasMessage(threadId: string, id: string): boolean {
    return Boolean(
      this.db.prepare('SELECT 1 FROM chat_messages WHERE thread_id=? AND id=?').get(threadId, id)
    )
  }

  listQueuedMessages(threadId?: string): QueuedMessage[] {
    const sql = 'SELECT payload FROM chat_messages WHERE payload IS NOT NULL'
    const rows =
      threadId === undefined
        ? this.db.prepare(sql + ' ORDER BY thread_id,position').all()
        : this.db.prepare(sql + ' AND thread_id=? ORDER BY position').all(threadId)
    return rows.map((row) => JSON.parse(String(row.payload)) as QueuedMessage)
  }

  enqueueMessage(message: QueuedMessage): boolean {
    const result = this.db
      .prepare(
        `
      INSERT INTO chat_messages(thread_id,id,position,payload)
      SELECT ?,?,COALESCE(MAX(position),0)+1,? FROM chat_messages
      WHERE thread_id=? AND payload IS NOT NULL
      ON CONFLICT(thread_id,id) DO NOTHING
    `
      )
      .run(message.threadId, message.id, JSON.stringify(message), message.threadId)
    return result.changes === 1
  }

  updateQueuedMessage(message: QueuedMessage): void {
    this.db
      .prepare(
        'UPDATE chat_messages SET payload=? WHERE thread_id=? AND id=? AND payload IS NOT NULL'
      )
      .run(JSON.stringify(message), message.threadId, message.id)
  }

  reorderMessages(threadId: string, messages: QueuedMessage[]): void {
    this.withTransaction(() => {
      const move = this.db.prepare('UPDATE chat_messages SET position=? WHERE thread_id=? AND id=?')
      messages.forEach((message, i) => move.run(i + 1, threadId, message.id))
    })
  }

  consumeMessage<T>(threadId: string, id: string, write: () => T): T {
    return this.withTransaction(() => {
      // An idle submission only needs its receipt. Queued submissions release the
      // payload atomically with writing the user turn or the confirmed supplement.
      const result = this.db
        .prepare(
          `
        INSERT INTO chat_messages(thread_id,id,position,payload) VALUES(?,?,0,NULL)
        ON CONFLICT(thread_id,id) DO UPDATE SET payload=NULL WHERE payload IS NOT NULL
      `
        )
        .run(threadId, id)
      if (!result.changes) throw new Error('这条消息已经处理')
      return write()
    })
  }

  saveCheckpoint(turnId: string, nativeSessionId: string, checkpoint: string): void {
    this.db
      .prepare('UPDATE turns SET checkpoint_json=? WHERE id=?')
      .run(JSON.stringify({ nativeSessionId, checkpoint }), turnId)
  }

  // Locate the branch point without loading attachments and tool output into JS.
  findForkTarget(
    threadId: string,
    assistantTurnId?: string
  ): { id: string; provider: string } | null {
    const row = this.db
      .prepare(
        `
      SELECT t.id, t.provider FROM turns t
      WHERE t.thread_id=? AND t.role='assistant' AND t.status='completed'
        AND (? IS NULL OR t.id=?) AND t.seq > (
          SELECT COALESCE(MAX(seq),0) FROM turns
          WHERE thread_id=? AND role='system' AND user_text='context_cleared'
        ) AND EXISTS (
          SELECT 1 FROM turn_items WHERE turn_id=t.id AND kind='text'
            AND length(trim(text, char(9,10,13,32))) > 0
        )
      ORDER BY t.seq DESC LIMIT 1
    `
      )
      .get(threadId, assistantTurnId ?? null, assistantTurnId ?? null, threadId)
    return row ? { id: String(row.id), provider: String(row.provider) } : null
  }

  getCheckpoint(turnId: string): { nativeSessionId: string; checkpoint: string } | null {
    const row = this.db.prepare('SELECT checkpoint_json FROM turns WHERE id=?').get(turnId)
    return parseJson(row?.checkpoint_json, null)
  }

  forkThread(
    source: ThreadRecord,
    throughTurnId: string,
    nativeSessionId: string | null,
    forkParentMeta?: { parentNativeSessionId: string; checkpoint: string } | null,
    options?: { threadKind?: ThreadKind; title?: string }
  ): ThreadRecord {
    return this.withTransaction(() => {
      const current = this.getThread(source.id)
      if (!current || current.projectId !== source.projectId || current.threadKind !== 'chat') {
        throw new Error('原对话已移动或不可用')
      }
      if (
        nativeSessionId &&
        this.db
          .prepare('SELECT 1 FROM threads WHERE provider=? AND native_session_id=?')
          .get(source.provider, nativeSessionId)
      )
        throw new Error('分支未取得独立会话')
      const rows = this.db
        .prepare(
          `
        SELECT id, status, role FROM turns WHERE thread_id=? AND seq > (
          SELECT COALESCE(MAX(seq),0) FROM turns WHERE thread_id=? AND role='system' AND user_text='context_cleared'
        ) AND seq <= (SELECT seq FROM turns WHERE thread_id=? AND id=?) ORDER BY seq
      `
        )
        .all(source.id, source.id, source.id, throughTurnId)
      const last = rows.at(-1)
      if (last?.status !== 'completed' || last.role !== 'assistant') {
        throw new Error('请选择当前上下文中已完成的助手回复')
      }
      const child = this.createThread({
        projectId: current.projectId,
        provider: source.provider,
        modelId: source.modelId,
        effort: source.effort,
        permissionMode: current.permissionMode,
        title: options?.title?.trim() || current.title,
        threadKind: options?.threadKind ?? 'chat'
      })
      const forkedFrom = {
        threadId: source.id,
        turnId: throughTurnId,
        mode: nativeSessionId ? 'native' : 'history',
        ...(nativeSessionId && forkParentMeta
          ? {
              forkParentNativeSessionId: forkParentMeta.parentNativeSessionId,
              forkCheckpoint: forkParentMeta.checkpoint
            }
          : {})
      }
      this.db
        .prepare('UPDATE threads SET native_session_id=?, fork_json=? WHERE id=?')
        .run(nativeSessionId, JSON.stringify(forkedFrom), child.id)
      const copyTurn = this.db.prepare(`
        INSERT INTO turns(id,thread_id,seq,role,provider,model_id,effort,status,user_text,prompt_text,
          attachments_json,duration_ms,usage_json,created_at,completed_at)
        SELECT ?,?,?,role,provider,model_id,effort,status,user_text,prompt_text,
          attachments_json,duration_ms,usage_json,created_at,completed_at FROM turns WHERE id=?
      `)
      const copyItems = this.db.prepare(`
        INSERT INTO turn_items(id,turn_id,seq,kind,status,text,meta_json,updated_at)
        SELECT lower(hex(randomblob(16))),?,seq,kind,status,text,meta_json,updated_at
        FROM turn_items WHERE turn_id=? AND status NOT IN ('running','streaming','waiting_approval','waiting_question')
      `)
      let seq = 0
      for (const row of rows) {
        if (row.status === 'streaming') continue
        const id = randomUUID()
        copyTurn.run(id, child.id, ++seq, row.id!)
        copyItems.run(id, row.id!)
      }
      return this.getThread(child.id)!
    })
  }

  createTurn(input: {
    threadId: string
    role: TurnRole
    provider: ProviderId | null
    modelId: string | null
    effort: EffortLevel | null
    status: TurnStatus
    userText?: string | null
    promptText?: string | null
    attachments?: ChatAttachment[]
    usage?: TurnUsage | null
  }): TurnRecord {
    const id = randomUUID()
    const now = Date.now()
    const seqRow = this.db
      .prepare(`SELECT COALESCE(MAX(seq), 0) AS max_seq FROM turns WHERE thread_id = ?`)
      .get(input.threadId) as { max_seq: number } | undefined
    const seq = (seqRow?.max_seq ?? 0) + 1
    const attachments = input.attachments ?? []
    const usage = input.usage ?? null
    const promptText = input.promptText ?? null
    this.db
      .prepare(
        `INSERT INTO turns (
           id, thread_id, seq, role, provider, model_id, effort, status,
           user_text, prompt_text, attachments_json, duration_ms, usage_json, created_at, completed_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`
      )
      .run(
        id,
        input.threadId,
        seq,
        input.role,
        input.provider,
        input.modelId,
        input.effort,
        input.status,
        input.userText ?? null,
        promptText,
        attachments.length > 0 ? JSON.stringify(attachments) : null,
        usage ? JSON.stringify(usage) : null,
        now,
        input.status === 'completed' ? now : null
      )
    this.db.prepare(`UPDATE threads SET updated_at = ? WHERE id = ?`).run(now, input.threadId)
    return {
      id,
      threadId: input.threadId,
      seq,
      role: input.role,
      provider: input.provider,
      modelId: input.modelId,
      effort: input.effort,
      status: input.status,
      userText: input.userText ?? null,
      promptText,
      attachments,
      durationMs: null,
      usage,
      createdAt: now,
      completedAt: input.status === 'completed' ? now : null
    }
  }

  completeTurn(
    turnId: string,
    patch: {
      status: TurnStatus
      durationMs?: number | null
      usage?: TurnUsage | null
    }
  ): void {
    const now = Date.now()
    this.db
      .prepare(
        `UPDATE turns
         SET status = ?, duration_ms = ?, usage_json = ?, completed_at = ?
         WHERE id = ?`
      )
      .run(
        patch.status,
        patch.durationMs ?? null,
        patch.usage ? JSON.stringify(patch.usage) : null,
        now,
        turnId
      )
  }

  upsertTurnItem(input: {
    id?: string
    turnId: string
    seq?: number
    kind: TurnItemKind
    status: TurnItemStatus
    text: string
    meta?: Record<string, unknown> | null
    plan?: PlanItemPayload | null
  }): TurnItemRecord {
    const now = Date.now()
    const id = input.id ?? randomUUID()
    const effectiveMeta =
      input.kind === 'plan' && input.plan
        ? (input.plan as unknown as Record<string, unknown>)
        : (input.meta ?? null)
    const effectivePlan =
      input.kind === 'plan'
        ? (input.plan ?? (effectiveMeta as PlanItemPayload | null))
        : undefined
    const existing = this.db
      .prepare(`SELECT id, seq FROM turn_items WHERE id = ?`)
      .get(id) as { id: string; seq: number } | undefined

    if (existing) {
      this.db
        .prepare(
          `UPDATE turn_items
           SET kind = ?, status = ?, text = ?, meta_json = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          input.kind,
          input.status,
          input.text,
          effectiveMeta ? JSON.stringify(effectiveMeta) : null,
          now,
          id
        )
      return {
        id,
        turnId: input.turnId,
        seq: existing.seq,
        kind: input.kind,
        status: input.status,
        text: input.text,
        meta: effectiveMeta,
        ...(effectivePlan !== undefined ? { plan: effectivePlan } : {}),
        updatedAt: now
      }
    }

    const seq =
      input.seq ??
      ((
        this.db
          .prepare(`SELECT COALESCE(MAX(seq), 0) AS max_seq FROM turn_items WHERE turn_id = ?`)
          .get(input.turnId) as { max_seq: number } | undefined
      )?.max_seq ?? 0) + 1

    this.db
      .prepare(
        `INSERT INTO turn_items (id, turn_id, seq, kind, status, text, meta_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.turnId,
        seq,
        input.kind,
        input.status,
        input.text,
        effectiveMeta ? JSON.stringify(effectiveMeta) : null,
        now
      )

    return {
      id,
      turnId: input.turnId,
      seq,
      kind: input.kind,
      status: input.status,
      text: input.text,
      meta: effectiveMeta,
      ...(effectivePlan !== undefined ? { plan: effectivePlan } : {}),
      updatedAt: now
    }
  }

  deleteTurnItem(itemId: string): boolean {
    const res = this.db.prepare(`DELETE FROM turn_items WHERE id = ?`).run(itemId)
    return Number(res.changes ?? 0) > 0
  }

  getThreadTranscript(threadId: string): ThreadTranscript | null {
    const thread = this.getThread(threadId)
    if (!thread) {
      return null
    }
    const turnRows = this.db
      .prepare(`SELECT * FROM turns WHERE thread_id = ? ORDER BY seq ASC`)
      .all(threadId) as Array<Record<string, unknown>>

    const itemRows = this.db
      .prepare(
        `SELECT ti.*
         FROM turn_items ti
         JOIN turns t ON t.id = ti.turn_id
         WHERE t.thread_id = ?
         ORDER BY ti.seq ASC`
      )
      .all(threadId) as Array<Record<string, unknown>>

    const itemsByTurn = new Map<string, TurnItemRecord[]>()
    for (const row of itemRows) {
      const item = this.mapTurnItem(row)
      const list = itemsByTurn.get(item.turnId) ?? []
      list.push(item)
      itemsByTurn.set(item.turnId, list)
    }

    const turns = turnRows.map((row) => {
      const turn = this.mapTurn(row)
      return {
        ...turn,
        items: itemsByTurn.get(turn.id) ?? []
      }
    })

    return { thread, turns }
  }

  // ---- Plans ----

  listPlans(projectId: string): PlanRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM plans
         WHERE project_id = ?
         ORDER BY sort_order ASC, created_at ASC, rowid ASC`
      )
      .all(projectId) as Array<Record<string, unknown>>
    return rows.map((row) => this.mapPlan(row))
  }

  getPlan(planId: string): PlanRecord | null {
    const row = this.db.prepare(`SELECT * FROM plans WHERE id = ?`).get(planId) as
      | Record<string, unknown>
      | undefined
    return row ? this.mapPlan(row) : null
  }

  getPlanBySourcePath(projectId: string, sourcePath: string): PlanRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM plans WHERE project_id = ? AND source_path = ?`)
      .get(projectId, sourcePath) as Record<string, unknown> | undefined
    return row ? this.mapPlan(row) : null
  }

  createPlan(input: CreatePlanInput): PlanRecord {
    return this.withTransaction(() => {
      const id = randomUUID()
      const now = Date.now()
      const code = input.code?.trim() || this.generateNextCode('plans', input.projectId, 'P')
      const title = input.title.trim() || code
      const goal = input.goal ?? ''
      const status: PlanStatus = input.status ?? 'draft'
      const sourcePath = input.sourcePath ?? null
      const contentHash = input.contentHash ?? ''
      const lastSyncedAt = input.lastSyncedAt ?? null
      const sortOrder =
        input.sortOrder ??
        ((
          this.db
            .prepare(`SELECT COALESCE(MAX(sort_order), -1) AS max_sort FROM plans WHERE project_id = ?`)
            .get(input.projectId) as { max_sort: number } | undefined
        )?.max_sort ?? -1) + 1

      this.db
        .prepare(
          `INSERT INTO plans (
             id, project_id, code, title, goal, status, source_path, content_hash,
             last_synced_at, sort_order, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          input.projectId,
          code,
          title,
          goal,
          status,
          sourcePath,
          contentHash,
          lastSyncedAt,
          sortOrder,
          now,
          now
        )

      return {
        id,
        projectId: input.projectId,
        code,
        title,
        goal,
        status,
        sourcePath,
        contentHash,
        lastSyncedAt,
        sortOrder,
        createdAt: now,
        updatedAt: now
      }
    })
  }

  updatePlan(planId: string, patch: UpdatePlanPatch): PlanRecord | null {
    const current = this.getPlan(planId)
    if (!current) {
      return null
    }
    const now = Date.now()
    const next: PlanRecord = {
      ...current,
      ...(patch.code !== undefined ? { code: patch.code } : {}),
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.goal !== undefined ? { goal: patch.goal } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.sourcePath !== undefined ? { sourcePath: patch.sourcePath } : {}),
      ...(patch.contentHash !== undefined ? { contentHash: patch.contentHash } : {}),
      ...(patch.lastSyncedAt !== undefined ? { lastSyncedAt: patch.lastSyncedAt } : {}),
      ...(patch.sortOrder !== undefined ? { sortOrder: patch.sortOrder } : {}),
      updatedAt: now
    }
    this.db
      .prepare(
        `UPDATE plans
         SET code = ?, title = ?, goal = ?, status = ?, source_path = ?, content_hash = ?,
             last_synced_at = ?, sort_order = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        next.code,
        next.title,
        next.goal,
        next.status,
        next.sourcePath,
        next.contentHash,
        next.lastSyncedAt,
        next.sortOrder,
        next.updatedAt,
        planId
      )
    return next
  }

  deletePlan(planId: string): void {
    this.db.prepare(`DELETE FROM plans WHERE id = ?`).run(planId)
  }

  // ---- Work Items ----

  listWorkItems(projectId: string, filter?: WorkItemFilter): WorkItemRecord[] {
    const clauses: string[] = ['project_id = ?']
    const params: Array<string | number | null> = [projectId]

    if (filter?.kind !== undefined) {
      clauses.push('kind = ?')
      params.push(filter.kind)
    }
    if (filter?.planId !== undefined) {
      if (filter.planId === null) {
        clauses.push('plan_id IS NULL')
      } else {
        clauses.push('plan_id = ?')
        params.push(filter.planId)
      }
    }
    if (filter?.milestoneId !== undefined) {
      if (filter.milestoneId === null) {
        clauses.push('milestone_id IS NULL')
      } else {
        clauses.push('milestone_id = ?')
        params.push(filter.milestoneId)
      }
    }
    if (filter?.specPackageId !== undefined) {
      if (filter.specPackageId === null) {
        clauses.push('spec_package_id IS NULL')
      } else {
        clauses.push('spec_package_id = ?')
        params.push(filter.specPackageId)
      }
    }
    if (filter?.assigneeRoleId !== undefined) {
      if (filter.assigneeRoleId === null) {
        clauses.push('assignee_role_id IS NULL')
      } else {
        clauses.push('assignee_role_id = ?')
        params.push(filter.assigneeRoleId)
      }
    }
    if (filter?.status !== undefined) {
      clauses.push('status = ?')
      params.push(filter.status)
    }
    if (filter?.moduleTag !== undefined) {
      clauses.push('module_tag = ?')
      params.push(filter.moduleTag)
    }

    const rows = this.db
      .prepare(
        `SELECT * FROM work_items
         WHERE ${clauses.join(' AND ')}
         ORDER BY sort_order ASC, created_at ASC, rowid ASC`
      )
      .all(...params) as Array<Record<string, unknown>>

    if (rows.length === 0) {
      return []
    }

    const stepRows = this.db
      .prepare(
        `SELECT s.*
         FROM work_item_steps s
         JOIN work_items wi ON wi.id = s.work_item_id
         WHERE wi.project_id = ?
         ORDER BY s.sort_order ASC, s.rowid ASC`
      )
      .all(projectId) as Array<Record<string, unknown>>

    const stepsByWorkItem = new Map<string, WorkItemStepRecord[]>()
    for (const stepRow of stepRows) {
      const step = this.mapWorkItemStep(stepRow)
      const list = stepsByWorkItem.get(step.workItemId) ?? []
      list.push(step)
      stepsByWorkItem.set(step.workItemId, list)
    }

    return rows.map((row) => {
      const item = this.mapWorkItem(row)
      return {
        ...item,
        steps: stepsByWorkItem.get(item.id) ?? []
      }
    })
  }

  getWorkItem(workItemId: string): WorkItemRecord | null {
    const row = this.db.prepare(`SELECT * FROM work_items WHERE id = ?`).get(workItemId) as
      | Record<string, unknown>
      | undefined
    if (!row) {
      return null
    }
    return {
      ...this.mapWorkItem(row),
      steps: this.listWorkItemSteps(workItemId)
    }
  }

  getWorkItemByCode(projectId: string, code: string): WorkItemRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM work_items WHERE project_id = ? AND code = ?`)
      .get(projectId, code) as Record<string, unknown> | undefined
    if (!row) {
      return null
    }
    const item = this.mapWorkItem(row)
    return {
      ...item,
      steps: this.listWorkItemSteps(item.id)
    }
  }

  createWorkItem(input: CreateWorkItemInput): WorkItemRecord {
    return this.withTransaction(() => {
      const id = randomUUID()
      const now = Date.now()
      const code =
        input.code?.trim() ||
        this.generateNextCode('work_items', input.projectId, WORK_ITEM_CODE_PREFIX[input.kind])
      const planId = input.planId ?? null
      const parentId = input.parentId ?? null
      const milestoneId = input.milestoneId ?? null
      const specPackageId = input.specPackageId ?? null
      const assigneeRoleId = input.assigneeRoleId ?? null
      const title = input.title.trim() || code
      const descriptionMd = input.descriptionMd ?? ''
      const acceptanceMd = input.acceptanceMd ?? ''
      const status: WorkItemStatus = input.status ?? 'todo'
      const priority: WorkItemPriority = input.priority ?? 'p2'
      const moduleTag = input.moduleTag ?? ''
      const labelsJson = input.labelsJson ?? '[]'
      const metaJson = input.metaJson ?? '{}'
      const activeThreadId = input.activeThreadId ?? null
      const baseCommit = input.baseCommit ?? null
      const headCommit = input.headCommit ?? null
      const changedFilesJson = input.changedFilesJson ?? '[]'
      const sortOrder =
        input.sortOrder ??
        ((
          this.db
            .prepare(
              `SELECT COALESCE(MAX(sort_order), -1) AS max_sort
               FROM work_items WHERE project_id = ? AND status = ?`
            )
            .get(input.projectId, status) as { max_sort: number } | undefined
        )?.max_sort ?? -1) + 1
      const completedAt =
        input.completedAt !== undefined ? input.completedAt : status === 'done' ? now : null

      this.db
        .prepare(
          `INSERT INTO work_items (
             id, project_id, plan_id, parent_id, milestone_id, spec_package_id, assignee_role_id,
             code, kind, title,
             description_md, acceptance_md, status, priority, module_tag,
             labels_json, meta_json, active_thread_id, base_commit, head_commit,
             changed_files_json, sort_order, created_at, updated_at, completed_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          input.projectId,
          planId,
          parentId,
          milestoneId,
          specPackageId,
          assigneeRoleId,
          code,
          input.kind,
          title,
          descriptionMd,
          acceptanceMd,
          status,
          priority,
          moduleTag,
          labelsJson,
          metaJson,
          activeThreadId,
          baseCommit,
          headCommit,
          changedFilesJson,
          sortOrder,
          now,
          now,
          completedAt
        )

      const steps: WorkItemStepRecord[] = []
      if (input.steps && input.steps.length > 0) {
        const insertStepStmt = this.db.prepare(
          `INSERT INTO work_item_steps (
             id, work_item_id, title, is_done, source_marker, source_line, sort_order, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        for (let i = 0; i < input.steps.length; i += 1) {
          const stepInput = input.steps[i]
          const stepId = stepInput.id?.trim() || randomUUID()
          const stepIsDone = stepInput.isDone ?? false
          const stepSourceMarker: WorkItemStepSourceMarker = stepInput.sourceMarker ?? 'manual'
          const stepSourceLine = stepInput.sourceLine ?? null
          const stepSortOrder = stepInput.sortOrder ?? i
          insertStepStmt.run(
            stepId,
            id,
            stepInput.title,
            stepIsDone ? 1 : 0,
            stepSourceMarker,
            stepSourceLine,
            stepSortOrder,
            now
          )
          steps.push({
            id: stepId,
            workItemId: id,
            title: stepInput.title,
            isDone: stepIsDone,
            sourceMarker: stepSourceMarker,
            sourceLine: stepSourceLine,
            sortOrder: stepSortOrder,
            updatedAt: now
          })
        }
        steps.sort((a, b) => a.sortOrder - b.sortOrder)
      }

      return {
        id,
        projectId: input.projectId,
        planId,
        parentId,
        milestoneId,
        specPackageId,
        assigneeRoleId,
        code,
        kind: input.kind,
        title,
        descriptionMd,
        acceptanceMd,
        status,
        priority,
        moduleTag,
        labelsJson,
        metaJson,
        activeThreadId,
        baseCommit,
        headCommit,
        changedFilesJson,
        sortOrder,
        createdAt: now,
        updatedAt: now,
        completedAt,
        steps
      }
    })
  }

  updateWorkItem(workItemId: string, patch: UpdateWorkItemPatch): WorkItemRecord | null {
    const current = this.getWorkItem(workItemId)
    if (!current) {
      return null
    }
    const now = Date.now()
    let completedAt = current.completedAt
    if (patch.completedAt !== undefined) {
      completedAt = patch.completedAt
    } else if (patch.status !== undefined) {
      if (patch.status === 'done') {
        completedAt = current.status === 'done' ? (current.completedAt ?? now) : now
      } else if (current.status === 'done') {
        completedAt = null
      }
    }

    const next: WorkItemRecord = {
      ...current,
      ...(patch.planId !== undefined ? { planId: patch.planId } : {}),
      ...(patch.parentId !== undefined ? { parentId: patch.parentId } : {}),
      ...(patch.milestoneId !== undefined ? { milestoneId: patch.milestoneId } : {}),
      ...(patch.specPackageId !== undefined ? { specPackageId: patch.specPackageId } : {}),
      ...(patch.assigneeRoleId !== undefined ? { assigneeRoleId: patch.assigneeRoleId } : {}),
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
      completedAt,
      updatedAt: now
    }

    this.db
      .prepare(
        `UPDATE work_items
         SET plan_id = ?, parent_id = ?, milestone_id = ?, spec_package_id = ?, assignee_role_id = ?,
             code = ?, kind = ?, title = ?,
             description_md = ?, acceptance_md = ?, status = ?, priority = ?, module_tag = ?,
             labels_json = ?, meta_json = ?, active_thread_id = ?, base_commit = ?, head_commit = ?,
             changed_files_json = ?, sort_order = ?, updated_at = ?, completed_at = ?
         WHERE id = ?`
      )
      .run(
        next.planId,
        next.parentId,
        next.milestoneId ?? null,
        next.specPackageId ?? null,
        next.assigneeRoleId ?? null,
        next.code,
        next.kind,
        next.title,
        next.descriptionMd,
        next.acceptanceMd,
        next.status,
        next.priority,
        next.moduleTag,
        next.labelsJson,
        next.metaJson,
        next.activeThreadId,
        next.baseCommit,
        next.headCommit,
        next.changedFilesJson,
        next.sortOrder,
        next.updatedAt,
        next.completedAt,
        workItemId
      )

    return next
  }

  deleteWorkItem(workItemId: string): void {
    this.db.prepare(`DELETE FROM work_items WHERE id = ?`).run(workItemId)
  }

  reorderWorkItems(projectId: string, updates: ReorderWorkItemEntry[]): WorkItemRecord[] {
    if (updates.length === 0) {
      return []
    }
    return this.withTransaction(() => {
      const now = Date.now()
      const selectStmt = this.db.prepare(
        `SELECT status, completed_at FROM work_items WHERE id = ? AND project_id = ?`
      )
      const updateStmt = this.db.prepare(
        `UPDATE work_items
         SET status = ?, sort_order = ?, updated_at = ?, completed_at = ?
         WHERE id = ? AND project_id = ?`
      )
      const updatedIds: string[] = []

      for (const entry of updates) {
        const current = selectStmt.get(entry.id, projectId) as
          | { status: WorkItemStatus; completed_at: number | null }
          | undefined
        if (!current) {
          continue
        }
        let completedAt = typeof current.completed_at === 'number' ? current.completed_at : null
        if (entry.status === 'done') {
          completedAt = current.status === 'done' ? (completedAt ?? now) : now
        } else if (current.status === 'done') {
          completedAt = null
        }

        updateStmt.run(entry.status, entry.sortOrder, now, completedAt, entry.id, projectId)
        updatedIds.push(entry.id)
      }

      const results: WorkItemRecord[] = []
      for (const id of updatedIds) {
        const item = this.getWorkItem(id)
        if (item) {
          results.push(item)
        }
      }
      return results
    })
  }

  // ---- Work Item Steps ----

  listWorkItemSteps(workItemId: string): WorkItemStepRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM work_item_steps
         WHERE work_item_id = ?
         ORDER BY sort_order ASC, rowid ASC`
      )
      .all(workItemId) as Array<Record<string, unknown>>
    return rows.map((row) => this.mapWorkItemStep(row))
  }

  createWorkItemStep(input: CreateWorkItemStepInput): WorkItemStepRecord {
    return this.withTransaction(() => {
      const id = randomUUID()
      const now = Date.now()
      const isDone = input.isDone ?? false
      const sourceMarker: WorkItemStepSourceMarker = input.sourceMarker ?? 'manual'
      const sourceLine = input.sourceLine ?? null
      const sortOrder =
        input.sortOrder ??
        ((
          this.db
            .prepare(
              `SELECT COALESCE(MAX(sort_order), -1) AS max_sort
               FROM work_item_steps WHERE work_item_id = ?`
            )
            .get(input.workItemId) as { max_sort: number } | undefined
        )?.max_sort ?? -1) + 1

      this.db
        .prepare(
          `INSERT INTO work_item_steps (
             id, work_item_id, title, is_done, source_marker, source_line, sort_order, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(id, input.workItemId, input.title, isDone ? 1 : 0, sourceMarker, sourceLine, sortOrder, now)

      this.db.prepare(`UPDATE work_items SET updated_at = ? WHERE id = ?`).run(now, input.workItemId)

      return {
        id,
        workItemId: input.workItemId,
        title: input.title,
        isDone,
        sourceMarker,
        sourceLine,
        sortOrder,
        updatedAt: now
      }
    })
  }

  updateWorkItemStep(stepId: string, patch: UpdateWorkItemStepPatch): WorkItemStepRecord | null {
    const row = this.db.prepare(`SELECT * FROM work_item_steps WHERE id = ?`).get(stepId) as
      | Record<string, unknown>
      | undefined
    if (!row) {
      return null
    }
    const current = this.mapWorkItemStep(row)
    const now = Date.now()
    const next: WorkItemStepRecord = {
      ...current,
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.isDone !== undefined ? { isDone: patch.isDone } : {}),
      ...(patch.sourceMarker !== undefined ? { sourceMarker: patch.sourceMarker } : {}),
      ...(patch.sourceLine !== undefined ? { sourceLine: patch.sourceLine } : {}),
      ...(patch.sortOrder !== undefined ? { sortOrder: patch.sortOrder } : {}),
      updatedAt: now
    }
    this.withTransaction(() => {
      this.db
        .prepare(
          `UPDATE work_item_steps
           SET title = ?, is_done = ?, source_marker = ?, source_line = ?, sort_order = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          next.title,
          next.isDone ? 1 : 0,
          next.sourceMarker,
          next.sourceLine,
          next.sortOrder,
          next.updatedAt,
          stepId
        )
      this.db
        .prepare(`UPDATE work_items SET updated_at = ? WHERE id = ?`)
        .run(now, current.workItemId)
    })
    return next
  }

  deleteWorkItemStep(stepId: string): void {
    this.withTransaction(() => {
      const row = this.db
        .prepare(`SELECT work_item_id FROM work_item_steps WHERE id = ?`)
        .get(stepId) as { work_item_id: string } | undefined
      if (!row) {
        return
      }
      this.db.prepare(`DELETE FROM work_item_steps WHERE id = ?`).run(stepId)
      this.db
        .prepare(`UPDATE work_items SET updated_at = ? WHERE id = ?`)
        .run(Date.now(), row.work_item_id)
    })
  }

  replaceWorkItemSteps(
    workItemId: string,
    steps: InitialWorkItemStepInput[]
  ): WorkItemStepRecord[] {
    return this.withTransaction(() => {
      const exists = this.db
        .prepare(`SELECT id FROM work_items WHERE id = ?`)
        .get(workItemId) as { id: string } | undefined
      if (!exists) {
        throw new Error(`WorkItem not found: ${workItemId}`)
      }
      const now = Date.now()
      this.db.prepare(`DELETE FROM work_item_steps WHERE work_item_id = ?`).run(workItemId)

      const insertStmt = this.db.prepare(
        `INSERT INTO work_item_steps (
           id, work_item_id, title, is_done, source_marker, source_line, sort_order, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      const created: WorkItemStepRecord[] = []
      for (let i = 0; i < steps.length; i += 1) {
        const step = steps[i]
        const id = step.id?.trim() || randomUUID()
        const isDone = step.isDone ?? false
        const sourceMarker: WorkItemStepSourceMarker = step.sourceMarker ?? 'manual'
        const sourceLine = step.sourceLine ?? null
        const sortOrder = step.sortOrder ?? i
        insertStmt.run(id, workItemId, step.title, isDone ? 1 : 0, sourceMarker, sourceLine, sortOrder, now)
        created.push({
          id,
          workItemId,
          title: step.title,
          isDone,
          sourceMarker,
          sourceLine,
          sortOrder,
          updatedAt: now
        })
      }
      this.db.prepare(`UPDATE work_items SET updated_at = ? WHERE id = ?`).run(now, workItemId)
      created.sort((a, b) => a.sortOrder - b.sortOrder)
      return created
    })
  }

  // ---- Entity Links ----

  listEntityLinks(projectId: string, filter?: EntityLinkFilter): EntityLinkRecord[] {
    const clauses: string[] = ['project_id = ?']
    const params: Array<string | number | null> = [projectId]

    if (filter?.srcType !== undefined) {
      clauses.push('src_type = ?')
      params.push(filter.srcType)
    }
    if (filter?.srcId !== undefined) {
      clauses.push('src_id = ?')
      params.push(filter.srcId)
    }
    if (filter?.dstType !== undefined) {
      clauses.push('dst_type = ?')
      params.push(filter.dstType)
    }
    if (filter?.dstId !== undefined) {
      clauses.push('dst_id = ?')
      params.push(filter.dstId)
    }

    const rows = this.db
      .prepare(
        `SELECT * FROM entity_links
         WHERE ${clauses.join(' AND ')}
         ORDER BY created_at ASC, rowid ASC`
      )
      .all(...params) as Array<Record<string, unknown>>
    return rows.map((row) => this.mapEntityLink(row))
  }

  createEntityLink(input: CreateEntityLinkInput): EntityLinkRecord {
    return this.withTransaction(() => {
      const id = randomUUID()
      const now = Date.now()
      this.db
        .prepare(
          `INSERT INTO entity_links (
             id, project_id, src_type, src_id, dst_type, dst_id, relation, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(project_id, src_type, src_id, dst_type, dst_id, relation) DO NOTHING`
        )
        .run(
          id,
          input.projectId,
          input.srcType,
          input.srcId,
          input.dstType,
          input.dstId,
          input.relation,
          now
        )
      const row = this.db
        .prepare(
          `SELECT * FROM entity_links
           WHERE project_id = ? AND src_type = ? AND src_id = ?
             AND dst_type = ? AND dst_id = ? AND relation = ?`
        )
        .get(
          input.projectId,
          input.srcType,
          input.srcId,
          input.dstType,
          input.dstId,
          input.relation
        ) as Record<string, unknown> | undefined
      if (!row) {
        throw new Error(
          `Failed to create entity link for project ${input.projectId}: ${input.srcType}:${input.srcId} -[${input.relation}]-> ${input.dstType}:${input.dstId}`
        )
      }
      return this.mapEntityLink(row)
    })
  }

  deleteEntityLink(id: string): void {
    this.db.prepare(`DELETE FROM entity_links WHERE id = ?`).run(id)
  }

  // ---- Prototypes & Revisions ----

  private nextPrototypeUpdatedAt(projectId: string, currentUpdatedAt?: number): number {
    const maxRow = this.db
      .prepare(`SELECT MAX(updated_at) AS max_updated FROM prototypes WHERE project_id = ?`)
      .get(projectId) as { max_updated: number | null } | undefined
    const maxProjectUpdatedAt =
      maxRow?.max_updated != null ? Number(maxRow.max_updated) : null
    return Math.max(
      Date.now(),
      currentUpdatedAt !== undefined ? currentUpdatedAt + 1 : 0,
      maxProjectUpdatedAt !== null ? maxProjectUpdatedAt + 1 : 0
    )
  }

  listPrototypes(projectId: string): PrototypeRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM prototypes
         WHERE project_id = ?
         ORDER BY updated_at DESC, rowid DESC`
      )
      .all(projectId) as Array<Record<string, unknown>>
    return rows.map((row) => this.mapPrototype(row))
  }

  getPrototype(prototypeId: string): PrototypeRecord | null {
    const row = this.db.prepare(`SELECT * FROM prototypes WHERE id = ?`).get(prototypeId) as
      | Record<string, unknown>
      | undefined
    return row ? this.mapPrototype(row) : null
  }

  createPrototype(input: CreatePrototypeInput): PrototypeRecord {
    return this.withTransaction(() => {
      const id = randomUUID()
      const now = this.nextPrototypeUpdatedAt(input.projectId)
      const workItemId = input.workItemId ?? null
      const threadId = input.threadId ?? null
      const title = input.title.trim() || '未命名原型'
      const specJson = input.specJson ?? '{}'
      const activeRevId = input.activeRevId ?? null
      const convertedCommit = input.convertedCommit ?? null
      const linkedFilesJson = input.linkedFilesJson ?? '[]'

      this.db
        .prepare(
          `INSERT INTO prototypes (
             id, project_id, work_item_id, thread_id, title, spec_json,
             active_rev_id, converted_commit, linked_files_json, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          input.projectId,
          workItemId,
          threadId,
          title,
          specJson,
          activeRevId,
          convertedCommit,
          linkedFilesJson,
          now,
          now
        )

      return {
        id,
        projectId: input.projectId,
        workItemId,
        threadId,
        title,
        specJson,
        activeRevId,
        convertedCommit,
        linkedFilesJson,
        createdAt: now,
        updatedAt: now
      }
    })
  }

  updatePrototype(prototypeId: string, patch: UpdatePrototypePatch): PrototypeRecord | null {
    return this.withTransaction(() => {
      const current = this.getPrototype(prototypeId)
      if (!current) {
        return null
      }
      const now = this.nextPrototypeUpdatedAt(current.projectId, current.updatedAt)
      const next: PrototypeRecord = {
        ...current,
        ...(patch.workItemId !== undefined ? { workItemId: patch.workItemId } : {}),
        ...(patch.threadId !== undefined ? { threadId: patch.threadId } : {}),
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.specJson !== undefined ? { specJson: patch.specJson } : {}),
        ...(patch.activeRevId !== undefined ? { activeRevId: patch.activeRevId } : {}),
        ...(patch.convertedCommit !== undefined ? { convertedCommit: patch.convertedCommit } : {}),
        ...(patch.linkedFilesJson !== undefined ? { linkedFilesJson: patch.linkedFilesJson } : {}),
        updatedAt: now
      }

      this.db
        .prepare(
          `UPDATE prototypes
           SET work_item_id = ?, thread_id = ?, title = ?, spec_json = ?,
               active_rev_id = ?, converted_commit = ?, linked_files_json = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          next.workItemId,
          next.threadId,
          next.title,
          next.specJson,
          next.activeRevId,
          next.convertedCommit,
          next.linkedFilesJson,
          next.updatedAt,
          prototypeId
        )

      return next
    })
  }

  deletePrototype(prototypeId: string): void {
    this.db.prepare(`DELETE FROM prototypes WHERE id = ?`).run(prototypeId)
  }

  listPrototypeRevisions(prototypeId: string): PrototypeRevisionRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM prototype_revisions
         WHERE prototype_id = ?
         ORDER BY rev_no DESC`
      )
      .all(prototypeId) as Array<Record<string, unknown>>
    return rows.map((row) => this.mapPrototypeRevision(row))
  }

  createPrototypeRevision(input: CreatePrototypeRevisionInput): PrototypeRevisionRecord {
    return this.withTransaction(() => {
      const parent = this.db
        .prepare(`SELECT id, project_id, updated_at FROM prototypes WHERE id = ?`)
        .get(input.prototypeId) as
        | { id: string; project_id: string; updated_at: number }
        | undefined
      if (!parent) {
        throw new Error(`Prototype not found: ${input.prototypeId}`)
      }

      const maxRevRow = this.db
        .prepare(`SELECT COALESCE(MAX(rev_no), 0) AS max_rev FROM prototype_revisions WHERE prototype_id = ?`)
        .get(input.prototypeId) as { max_rev: number } | undefined
      const revNo = Number(maxRevRow?.max_rev ?? 0) + 1
      const id = randomUUID()
      const now = this.nextPrototypeUpdatedAt(parent.project_id, Number(parent.updated_at))
      const promptSummary = input.promptSummary ?? ''

      this.db
        .prepare(
          `INSERT INTO prototype_revisions (
             id, prototype_id, rev_no, prompt_summary, spec_json, created_at
           ) VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(id, input.prototypeId, revNo, promptSummary, input.specJson, now)

      this.db
        .prepare(
          `UPDATE prototypes
           SET active_rev_id = ?, spec_json = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(id, input.specJson, now, input.prototypeId)

      return {
        id,
        prototypeId: input.prototypeId,
        revNo,
        promptSummary,
        specJson: input.specJson,
        createdAt: now
      }
    })
  }

  // ---- Bots (Schema v4) ----

  listBots(filter?: BotFilter): BotRecord[] {
    const clauses: string[] = []
    const params: Array<string | number | null> = []

    if (filter?.projectId !== undefined) {
      if (filter.projectId === null) {
        clauses.push('project_id IS NULL')
      } else {
        clauses.push('project_id = ?')
        params.push(filter.projectId)
      }
    }
    if (filter?.status !== undefined) {
      clauses.push('status = ?')
      params.push(filter.status)
    }
    if (filter?.channelType !== undefined) {
      clauses.push('channel_type = ?')
      params.push(filter.channelType)
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.db
      .prepare(`SELECT * FROM bots ${where} ORDER BY updated_at DESC, rowid DESC`)
      .all(...params) as Array<Record<string, unknown>>
    return rows.map((row) => this.mapBot(row))
  }

  getBot(botId: string): BotRecord | null {
    const row = this.db.prepare(`SELECT * FROM bots WHERE id = ?`).get(botId) as
      | Record<string, unknown>
      | undefined
    return row ? this.mapBot(row) : null
  }

  createBot(input: CreateBotInput): BotRecord {
    return this.withTransaction(() => {
      const id = randomUUID()
      const now = this.nextMonotonicTimestamp('bots', 'updated_at')
      const projectId = input.projectId ?? null
      const name = input.name.trim() || '未命名 BOT'
      const roleTemplate: BotRoleTemplate = input.roleTemplate ?? 'pm_coordinator'
      const avatarEmoji = input.avatarEmoji?.trim() || '🤖'
      const personaMd = input.personaMd ?? ''
      const memoryMd = input.memoryMd ?? ''
      const channelType: BotChannelType = input.channelType ?? 'local_simulator'
      const channelConfigJson = input.channelConfigJson ?? '{}'
      const webhookSecret = input.webhookSecret ?? randomUUID().replace(/-/g, '').slice(0, 24)
      const provider: ProviderId = input.provider ?? 'antigravity'
      const modelId = input.modelId ?? null
      const effort = input.effort ?? null
      const autoReplyPolicy: BotAutoReplyPolicy = input.autoReplyPolicy ?? 'confirm_sensitive'
      const escalationRulesJson = input.escalationRulesJson ?? '{}'
      const patrolIntervalMin = Math.max(0, Math.floor(input.patrolIntervalMin ?? 0))
      const lastPatrolAt = input.lastPatrolAt ?? null
      const homeThreadId = input.homeThreadId ?? null
      const status: BotStatus = input.status ?? 'active'
      const lastError = input.lastError ?? null

      this.db
        .prepare(
          `INSERT INTO bots (
             id, project_id, name, role_template, avatar_emoji, persona_md, memory_md,
             channel_type, channel_config_json, webhook_secret, provider, model_id, effort,
             auto_reply_policy, escalation_rules_json, patrol_interval_min, last_patrol_at,
             home_thread_id, status, last_error, handled_count, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
        )
        .run(
          id,
          projectId,
          name,
          roleTemplate,
          avatarEmoji,
          personaMd,
          memoryMd,
          channelType,
          channelConfigJson,
          webhookSecret,
          provider,
          modelId,
          effort,
          autoReplyPolicy,
          escalationRulesJson,
          patrolIntervalMin,
          lastPatrolAt,
          homeThreadId,
          status,
          lastError,
          now,
          now
        )

      return {
        id,
        projectId,
        name,
        roleTemplate,
        avatarEmoji,
        personaMd,
        memoryMd,
        channelType,
        channelConfigJson,
        webhookSecret,
        provider,
        modelId,
        effort,
        autoReplyPolicy,
        escalationRulesJson,
        patrolIntervalMin,
        lastPatrolAt,
        homeThreadId,
        status,
        lastError,
        handledCount: 0,
        createdAt: now,
        updatedAt: now
      }
    })
  }

  updateBot(botId: string, patch: UpdateBotPatch): BotRecord | null {
    return this.withTransaction(() => {
      const current = this.getBot(botId)
      if (!current) {
        return null
      }
      const now = this.nextMonotonicTimestamp('bots', 'updated_at', current.updatedAt)
      const next: BotRecord = {
        ...current,
        ...(patch.projectId !== undefined ? { projectId: patch.projectId } : {}),
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.roleTemplate !== undefined ? { roleTemplate: patch.roleTemplate } : {}),
        ...(patch.avatarEmoji !== undefined ? { avatarEmoji: patch.avatarEmoji } : {}),
        ...(patch.personaMd !== undefined ? { personaMd: patch.personaMd } : {}),
        ...(patch.memoryMd !== undefined ? { memoryMd: patch.memoryMd } : {}),
        ...(patch.channelType !== undefined ? { channelType: patch.channelType } : {}),
        ...(patch.channelConfigJson !== undefined
          ? { channelConfigJson: patch.channelConfigJson }
          : {}),
        ...(patch.webhookSecret !== undefined ? { webhookSecret: patch.webhookSecret } : {}),
        ...(patch.provider !== undefined ? { provider: patch.provider } : {}),
        ...(patch.modelId !== undefined ? { modelId: patch.modelId } : {}),
        ...(patch.effort !== undefined ? { effort: patch.effort } : {}),
        ...(patch.autoReplyPolicy !== undefined ? { autoReplyPolicy: patch.autoReplyPolicy } : {}),
        ...(patch.escalationRulesJson !== undefined
          ? { escalationRulesJson: patch.escalationRulesJson }
          : {}),
        ...(patch.patrolIntervalMin !== undefined
          ? { patrolIntervalMin: Math.max(0, Math.floor(patch.patrolIntervalMin)) }
          : {}),
        ...(patch.lastPatrolAt !== undefined ? { lastPatrolAt: patch.lastPatrolAt } : {}),
        ...(patch.homeThreadId !== undefined ? { homeThreadId: patch.homeThreadId } : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.lastError !== undefined ? { lastError: patch.lastError } : {}),
        ...(patch.handledCount !== undefined
          ? { handledCount: Math.max(0, Math.floor(patch.handledCount)) }
          : {}),
        updatedAt: now
      }

      this.db
        .prepare(
          `UPDATE bots
           SET project_id = ?, name = ?, role_template = ?, avatar_emoji = ?,
               persona_md = ?, memory_md = ?, channel_type = ?, channel_config_json = ?,
               webhook_secret = ?, provider = ?, model_id = ?, effort = ?,
               auto_reply_policy = ?, escalation_rules_json = ?, patrol_interval_min = ?,
               last_patrol_at = ?, home_thread_id = ?, status = ?, last_error = ?,
               handled_count = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          next.projectId,
          next.name,
          next.roleTemplate,
          next.avatarEmoji,
          next.personaMd,
          next.memoryMd,
          next.channelType,
          next.channelConfigJson,
          next.webhookSecret,
          next.provider,
          next.modelId,
          next.effort,
          next.autoReplyPolicy,
          next.escalationRulesJson,
          next.patrolIntervalMin,
          next.lastPatrolAt,
          next.homeThreadId,
          next.status,
          next.lastError,
          next.handledCount,
          next.updatedAt,
          botId
        )

      return next
    })
  }

  deleteBot(botId: string): void {
    this.db.prepare(`DELETE FROM bots WHERE id = ?`).run(botId)
  }

  incrementBotHandledCount(botId: string, delta = 1): BotRecord | null {
    return this.withTransaction(() => {
      const current = this.getBot(botId)
      if (!current) {
        return null
      }
      const nextCount = Math.max(0, current.handledCount + Math.floor(delta))
      const now = this.nextMonotonicTimestamp('bots', 'updated_at', current.updatedAt)
      this.db
        .prepare(`UPDATE bots SET handled_count = ?, updated_at = ? WHERE id = ?`)
        .run(nextCount, now, botId)
      return {
        ...current,
        handledCount: nextCount,
        updatedAt: now
      }
    })
  }

  // ---- Bot Messages (Schema v4) ----

  listBotMessages(filter?: BotMessageFilter): BotMessageRecord[] {
    const clauses: string[] = []
    const params: Array<string | number | null> = []

    if (filter?.botId !== undefined) {
      clauses.push('bot_id = ?')
      params.push(filter.botId)
    }
    if (filter?.projectId !== undefined) {
      if (filter.projectId === null) {
        clauses.push('project_id IS NULL')
      } else {
        clauses.push('project_id = ?')
        params.push(filter.projectId)
      }
    }
    if (filter?.direction !== undefined) {
      clauses.push('direction = ?')
      params.push(filter.direction)
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const limitClause =
      typeof filter?.limit === 'number' && Number.isFinite(filter.limit) && filter.limit > 0
        ? `LIMIT ${Math.floor(filter.limit)}`
        : ''

    const rows = this.db
      .prepare(
        `SELECT * FROM bot_messages ${where} ORDER BY created_at DESC, rowid DESC ${limitClause}`
      )
      .all(...params) as Array<Record<string, unknown>>
    return rows.map((row) => this.mapBotMessage(row))
  }

  createBotMessage(input: CreateBotMessageInput): BotMessageRecord {
    return this.withTransaction(() => {
      const bot = this.getBot(input.botId)
      if (!bot) {
        throw new Error(`Bot not found: ${input.botId}`)
      }
      const id = randomUUID()
      const now = this.nextMonotonicTimestamp('bot_messages', 'created_at')
      const projectId = input.projectId !== undefined ? input.projectId : bot.projectId
      const channelType: BotChannelType = input.channelType ?? bot.channelType
      const externalSender = input.externalSender ?? ''
      const externalChatId = input.externalChatId ?? ''
      const intent: BotMessageIntent = input.intent ?? 'inquiry'
      const linkedWorkItemId = input.linkedWorkItemId ?? null
      const linkedEscalationId = input.linkedEscalationId ?? null

      this.db
        .prepare(
          `INSERT INTO bot_messages (
             id, bot_id, project_id, direction, channel_type, external_sender, external_chat_id,
             content, intent, linked_work_item_id, linked_escalation_id, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          input.botId,
          projectId,
          input.direction,
          channelType,
          externalSender,
          externalChatId,
          input.content,
          intent,
          linkedWorkItemId,
          linkedEscalationId,
          now
        )

      return {
        id,
        botId: input.botId,
        projectId,
        direction: input.direction,
        channelType,
        externalSender,
        externalChatId,
        content: input.content,
        intent,
        linkedWorkItemId,
        linkedEscalationId,
        createdAt: now
      }
    })
  }

  // ---- Bot Escalations (Schema v4) ----

  listBotEscalations(filter?: BotEscalationFilter): BotEscalationRecord[] {
    const clauses: string[] = []
    const params: Array<string | number | null> = []

    if (filter?.botId !== undefined) {
      clauses.push('bot_id = ?')
      params.push(filter.botId)
    }
    if (filter?.projectId !== undefined) {
      if (filter.projectId === null) {
        clauses.push('project_id IS NULL')
      } else {
        clauses.push('project_id = ?')
        params.push(filter.projectId)
      }
    }
    if (filter?.status !== undefined) {
      clauses.push('status = ?')
      params.push(filter.status)
    }
    if (filter?.severity !== undefined) {
      clauses.push('severity = ?')
      params.push(filter.severity)
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const limitClause =
      typeof filter?.limit === 'number' && Number.isFinite(filter.limit) && filter.limit > 0
        ? `LIMIT ${Math.floor(filter.limit)}`
        : ''

    const rows = this.db
      .prepare(
        `SELECT * FROM bot_escalations ${where} ORDER BY updated_at DESC, rowid DESC ${limitClause}`
      )
      .all(...params) as Array<Record<string, unknown>>
    return rows.map((row) => this.mapBotEscalation(row))
  }

  getBotEscalation(escalationId: string): BotEscalationRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM bot_escalations WHERE id = ?`)
      .get(escalationId) as Record<string, unknown> | undefined
    return row ? this.mapBotEscalation(row) : null
  }

  createBotEscalation(input: CreateBotEscalationInput): BotEscalationRecord {
    return this.withTransaction(() => {
      const bot = this.getBot(input.botId)
      if (!bot) {
        throw new Error(`Bot not found: ${input.botId}`)
      }
      const id = randomUUID()
      const now = this.nextMonotonicTimestamp('bot_escalations', 'updated_at')
      const projectId = input.projectId !== undefined ? input.projectId : bot.projectId
      const messageId = input.messageId ?? null
      const workItemId = input.workItemId ?? null
      const specPackageId = input.specPackageId ?? null
      const title = input.title.trim() || '需要人工拍板'
      const contextMd = input.contextMd ?? ''
      const question = input.question
      const optionsJson = input.optionsJson ?? '[]'
      const severity: BotEscalationSeverity = input.severity ?? 'normal'
      const status: BotEscalationStatus = input.status ?? 'pending'
      const resolvedAt = status === 'pending' ? null : now

      this.db
        .prepare(
          `INSERT INTO bot_escalations (
             id, bot_id, project_id, message_id, work_item_id, spec_package_id,
             title, context_md, question, options_json, severity, status,
             human_decision, human_note, resolved_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)`
        )
        .run(
          id,
          input.botId,
          projectId,
          messageId,
          workItemId,
          specPackageId,
          title,
          contextMd,
          question,
          optionsJson,
          severity,
          status,
          resolvedAt,
          now,
          now
        )

      return {
        id,
        botId: input.botId,
        projectId,
        messageId,
        workItemId,
        specPackageId,
        title,
        contextMd,
        question,
        optionsJson,
        severity,
        status,
        humanDecision: null,
        humanNote: null,
        resolvedAt,
        createdAt: now,
        updatedAt: now
      }
    })
  }

  updateBotEscalation(
    escalationId: string,
    patch: UpdateBotEscalationPatch
  ): BotEscalationRecord | null {
    return this.withTransaction(() => {
      const current = this.getBotEscalation(escalationId)
      if (!current) {
        return null
      }
      const now = this.nextMonotonicTimestamp('bot_escalations', 'updated_at', current.updatedAt)
      const nextStatus: BotEscalationStatus = patch.status ?? current.status
      let resolvedAt = current.resolvedAt
      if (patch.resolvedAt !== undefined) {
        resolvedAt = patch.resolvedAt
      } else if (patch.status !== undefined) {
        if (nextStatus === 'pending') {
          resolvedAt = null
        } else if (current.status === 'pending' || current.resolvedAt === null) {
          resolvedAt = now
        }
      }

      const next: BotEscalationRecord = {
        ...current,
        ...(patch.messageId !== undefined ? { messageId: patch.messageId } : {}),
        ...(patch.workItemId !== undefined ? { workItemId: patch.workItemId } : {}),
        ...(patch.specPackageId !== undefined ? { specPackageId: patch.specPackageId } : {}),
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.contextMd !== undefined ? { contextMd: patch.contextMd } : {}),
        ...(patch.question !== undefined ? { question: patch.question } : {}),
        ...(patch.optionsJson !== undefined ? { optionsJson: patch.optionsJson } : {}),
        ...(patch.severity !== undefined ? { severity: patch.severity } : {}),
        status: nextStatus,
        ...(patch.humanDecision !== undefined ? { humanDecision: patch.humanDecision } : {}),
        ...(patch.humanNote !== undefined ? { humanNote: patch.humanNote } : {}),
        resolvedAt,
        updatedAt: now
      }

      this.db
        .prepare(
          `UPDATE bot_escalations
           SET message_id = ?, work_item_id = ?, spec_package_id = ?, title = ?,
               context_md = ?, question = ?, options_json = ?, severity = ?, status = ?,
               human_decision = ?, human_note = ?, resolved_at = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          next.messageId,
          next.workItemId,
          next.specPackageId,
          next.title,
          next.contextMd,
          next.question,
          next.optionsJson,
          next.severity,
          next.status,
          next.humanDecision,
          next.humanNote,
          next.resolvedAt,
          next.updatedAt,
          escalationId
        )

      return next
    })
  }

  countPendingEscalations(projectId?: string | null): number {
    let row: { cnt: number } | undefined
    if (projectId === undefined) {
      row = this.db
        .prepare(`SELECT COUNT(1) AS cnt FROM bot_escalations WHERE status = 'pending'`)
        .get() as { cnt: number } | undefined
    } else if (projectId === null) {
      row = this.db
        .prepare(
          `SELECT COUNT(1) AS cnt FROM bot_escalations WHERE status = 'pending' AND project_id IS NULL`
        )
        .get() as { cnt: number } | undefined
    } else {
      row = this.db
        .prepare(
          `SELECT COUNT(1) AS cnt FROM bot_escalations WHERE status = 'pending' AND project_id = ?`
        )
        .get(projectId) as { cnt: number } | undefined
    }
    return Number(row?.cnt ?? 0)
  }

  // ---- Project Milestones (Schema v4) ----

  listMilestones(projectId: string): ProjectMilestoneRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM project_milestones
         WHERE project_id = ?
         ORDER BY sort_order ASC,
                  CASE WHEN target_date IS NULL THEN 1 ELSE 0 END ASC,
                  target_date ASC,
                  created_at ASC,
                  rowid ASC`
      )
      .all(projectId) as Array<Record<string, unknown>>
    return rows.map((row) => this.mapMilestone(row))
  }

  getMilestone(milestoneId: string): ProjectMilestoneRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM project_milestones WHERE id = ?`)
      .get(milestoneId) as Record<string, unknown> | undefined
    return row ? this.mapMilestone(row) : null
  }

  createMilestone(input: CreateMilestoneInput): ProjectMilestoneRecord {
    return this.withTransaction(() => {
      const id = randomUUID()
      const now = Date.now()
      const code =
        input.code?.trim() || this.generateNextCode('project_milestones', input.projectId, 'M')
      const title = input.title.trim() || code
      const goal = input.goal ?? ''
      const status: MilestoneStatus = input.status ?? 'planned'
      const startDate = input.startDate ?? null
      const targetDate = input.targetDate ?? null
      const completedAt =
        input.completedAt !== undefined ? input.completedAt : status === 'completed' ? now : null
      const ownerRoleId = input.ownerRoleId ?? null
      const progressOverride = input.progressOverride ?? null
      const sortOrder =
        input.sortOrder ??
        ((
          this.db
            .prepare(
              `SELECT COALESCE(MAX(sort_order), -1) AS max_sort
               FROM project_milestones WHERE project_id = ?`
            )
            .get(input.projectId) as { max_sort: number } | undefined
        )?.max_sort ?? -1) + 1

      this.db
        .prepare(
          `INSERT INTO project_milestones (
             id, project_id, code, title, goal, status, start_date, target_date,
             completed_at, owner_role_id, progress_override, sort_order, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          input.projectId,
          code,
          title,
          goal,
          status,
          startDate,
          targetDate,
          completedAt,
          ownerRoleId,
          progressOverride,
          sortOrder,
          now,
          now
        )

      return {
        id,
        projectId: input.projectId,
        code,
        title,
        goal,
        status,
        startDate,
        targetDate,
        completedAt,
        ownerRoleId,
        progressOverride,
        sortOrder,
        createdAt: now,
        updatedAt: now
      }
    })
  }

  updateMilestone(
    milestoneId: string,
    patch: UpdateMilestonePatch
  ): ProjectMilestoneRecord | null {
    return this.withTransaction(() => {
      const current = this.getMilestone(milestoneId)
      if (!current) {
        return null
      }
      const now = Math.max(Date.now(), current.updatedAt + 1)
      const nextStatus: MilestoneStatus = patch.status ?? current.status
      let completedAt = current.completedAt
      if (patch.completedAt !== undefined) {
        completedAt = patch.completedAt
      } else if (patch.status !== undefined) {
        if (nextStatus === 'completed') {
          completedAt = current.status === 'completed' ? (current.completedAt ?? now) : now
        } else if (current.status === 'completed') {
          completedAt = null
        }
      }

      const next: ProjectMilestoneRecord = {
        ...current,
        ...(patch.code !== undefined ? { code: patch.code } : {}),
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.goal !== undefined ? { goal: patch.goal } : {}),
        status: nextStatus,
        ...(patch.startDate !== undefined ? { startDate: patch.startDate } : {}),
        ...(patch.targetDate !== undefined ? { targetDate: patch.targetDate } : {}),
        completedAt,
        ...(patch.ownerRoleId !== undefined ? { ownerRoleId: patch.ownerRoleId } : {}),
        ...(patch.progressOverride !== undefined
          ? { progressOverride: patch.progressOverride }
          : {}),
        ...(patch.sortOrder !== undefined ? { sortOrder: patch.sortOrder } : {}),
        updatedAt: now
      }

      this.db
        .prepare(
          `UPDATE project_milestones
           SET code = ?, title = ?, goal = ?, status = ?, start_date = ?, target_date = ?,
               completed_at = ?, owner_role_id = ?, progress_override = ?, sort_order = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          next.code,
          next.title,
          next.goal,
          next.status,
          next.startDate,
          next.targetDate,
          next.completedAt,
          next.ownerRoleId,
          next.progressOverride,
          next.sortOrder,
          next.updatedAt,
          milestoneId
        )

      return next
    })
  }

  deleteMilestone(milestoneId: string): void {
    this.db.prepare(`DELETE FROM project_milestones WHERE id = ?`).run(milestoneId)
  }

  // ---- Project Roles (Schema v4) ----

  listProjectRoles(projectId: string): ProjectRoleRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM project_roles
         WHERE project_id = ?
         ORDER BY sort_order ASC, created_at ASC, rowid ASC`
      )
      .all(projectId) as Array<Record<string, unknown>>
    return rows.map((row) => this.mapProjectRole(row))
  }

  getProjectRole(roleId: string): ProjectRoleRecord | null {
    const row = this.db.prepare(`SELECT * FROM project_roles WHERE id = ?`).get(roleId) as
      | Record<string, unknown>
      | undefined
    return row ? this.mapProjectRole(row) : null
  }

  ensureDefaultProjectRoles(projectId: string): ProjectRoleRecord[] {
    return this.withTransaction(() => {
      const existing = this.listProjectRoles(projectId)
      if (existing.length > 0) {
        return existing
      }
      const now = Date.now()
      const insertStmt = this.db.prepare(
        `INSERT INTO project_roles (
           id, project_id, role_key, name, assignee_type, assignee_name, bot_id,
           provider, model_id, responsibilities_md, stage_gates_json, enabled,
           sort_order, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, 1, ?, ?, ?)`
      )
      const created: ProjectRoleRecord[] = []
      for (let i = 0; i < DEFAULT_PROJECT_ROLE_PRESETS.length; i += 1) {
        const preset = DEFAULT_PROJECT_ROLE_PRESETS[i]
        const id = randomUUID()
        insertStmt.run(
          id,
          projectId,
          preset.roleKey,
          preset.name,
          preset.assigneeType,
          preset.assigneeName,
          preset.responsibilitiesMd,
          preset.stageGatesJson,
          i,
          now,
          now
        )
        created.push({
          id,
          projectId,
          roleKey: preset.roleKey,
          name: preset.name,
          assigneeType: preset.assigneeType,
          assigneeName: preset.assigneeName,
          botId: null,
          provider: null,
          modelId: null,
          responsibilitiesMd: preset.responsibilitiesMd,
          stageGatesJson: preset.stageGatesJson,
          enabled: true,
          sortOrder: i,
          createdAt: now,
          updatedAt: now
        })
      }
      return created
    })
  }

  upsertProjectRole(input: UpsertProjectRoleInput): ProjectRoleRecord {
    return this.withTransaction(() => {
      const roleKey = input.roleKey.trim()
      if (!roleKey) {
        throw new Error('roleKey must not be empty')
      }
      const existingRow = this.db
        .prepare(`SELECT * FROM project_roles WHERE project_id = ? AND role_key = ?`)
        .get(input.projectId, roleKey) as Record<string, unknown> | undefined

      if (existingRow) {
        const current = this.mapProjectRole(existingRow)
        const updated = this.updateProjectRole(current.id, {
          name: input.name,
          ...(input.assigneeType !== undefined ? { assigneeType: input.assigneeType } : {}),
          ...(input.assigneeName !== undefined ? { assigneeName: input.assigneeName } : {}),
          ...(input.botId !== undefined ? { botId: input.botId } : {}),
          ...(input.provider !== undefined ? { provider: input.provider } : {}),
          ...(input.modelId !== undefined ? { modelId: input.modelId } : {}),
          ...(input.responsibilitiesMd !== undefined
            ? { responsibilitiesMd: input.responsibilitiesMd }
            : {}),
          ...(input.stageGatesJson !== undefined ? { stageGatesJson: input.stageGatesJson } : {}),
          ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
          ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {})
        })
        if (!updated) {
          throw new Error(`Failed to update project role: ${current.id}`)
        }
        return updated
      }

      const id = randomUUID()
      const now = Date.now()
      const name = input.name.trim() || roleKey
      const assigneeType: ProjectRoleAssigneeType = input.assigneeType ?? 'bot'
      const assigneeName = input.assigneeName ?? ''
      const botId = input.botId ?? null
      const provider = input.provider ?? null
      const modelId = input.modelId ?? null
      const responsibilitiesMd = input.responsibilitiesMd ?? ''
      const stageGatesJson = input.stageGatesJson ?? '[]'
      const enabled = input.enabled ?? true
      const sortOrder =
        input.sortOrder ??
        ((
          this.db
            .prepare(
              `SELECT COALESCE(MAX(sort_order), -1) AS max_sort
               FROM project_roles WHERE project_id = ?`
            )
            .get(input.projectId) as { max_sort: number } | undefined
        )?.max_sort ?? -1) + 1

      this.db
        .prepare(
          `INSERT INTO project_roles (
             id, project_id, role_key, name, assignee_type, assignee_name, bot_id,
             provider, model_id, responsibilities_md, stage_gates_json, enabled,
             sort_order, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          input.projectId,
          roleKey,
          name,
          assigneeType,
          assigneeName,
          botId,
          provider,
          modelId,
          responsibilitiesMd,
          stageGatesJson,
          enabled ? 1 : 0,
          sortOrder,
          now,
          now
        )

      return {
        id,
        projectId: input.projectId,
        roleKey,
        name,
        assigneeType,
        assigneeName,
        botId,
        provider,
        modelId,
        responsibilitiesMd,
        stageGatesJson,
        enabled,
        sortOrder,
        createdAt: now,
        updatedAt: now
      }
    })
  }

  updateProjectRole(roleId: string, patch: UpdateProjectRolePatch): ProjectRoleRecord | null {
    return this.withTransaction(() => {
      const current = this.getProjectRole(roleId)
      if (!current) {
        return null
      }
      const now = Math.max(Date.now(), current.updatedAt + 1)
      const next: ProjectRoleRecord = {
        ...current,
        ...(patch.roleKey !== undefined ? { roleKey: patch.roleKey } : {}),
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.assigneeType !== undefined ? { assigneeType: patch.assigneeType } : {}),
        ...(patch.assigneeName !== undefined ? { assigneeName: patch.assigneeName } : {}),
        ...(patch.botId !== undefined ? { botId: patch.botId } : {}),
        ...(patch.provider !== undefined ? { provider: patch.provider } : {}),
        ...(patch.modelId !== undefined ? { modelId: patch.modelId } : {}),
        ...(patch.responsibilitiesMd !== undefined
          ? { responsibilitiesMd: patch.responsibilitiesMd }
          : {}),
        ...(patch.stageGatesJson !== undefined ? { stageGatesJson: patch.stageGatesJson } : {}),
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...(patch.sortOrder !== undefined ? { sortOrder: patch.sortOrder } : {}),
        updatedAt: now
      }

      this.db
        .prepare(
          `UPDATE project_roles
           SET role_key = ?, name = ?, assignee_type = ?, assignee_name = ?, bot_id = ?,
               provider = ?, model_id = ?, responsibilities_md = ?, stage_gates_json = ?,
               enabled = ?, sort_order = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          next.roleKey,
          next.name,
          next.assigneeType,
          next.assigneeName,
          next.botId,
          next.provider,
          next.modelId,
          next.responsibilitiesMd,
          next.stageGatesJson,
          next.enabled ? 1 : 0,
          next.sortOrder,
          next.updatedAt,
          roleId
        )

      return next
    })
  }

  deleteProjectRole(roleId: string): void {
    this.withTransaction(() => {
      // Milestone owners are a plain column (no FK), so clear them to avoid dangling references.
      this.db
        .prepare(`UPDATE project_milestones SET owner_role_id = NULL WHERE owner_role_id = ?`)
        .run(roleId)
      this.db.prepare(`DELETE FROM project_roles WHERE id = ?`).run(roleId)
    })
  }

  // ---- Spec Packages (Schema v4) ----

  listSpecPackages(projectId: string, filter?: SpecPackageFilter): SpecPackageRecord[] {
    const clauses: string[] = ['project_id = ?']
    const params: Array<string | number | null> = [projectId]

    if (filter?.milestoneId !== undefined) {
      if (filter.milestoneId === null) {
        clauses.push('milestone_id IS NULL')
      } else {
        clauses.push('milestone_id = ?')
        params.push(filter.milestoneId)
      }
    }
    if (filter?.stage !== undefined) {
      clauses.push('stage = ?')
      params.push(filter.stage)
    }

    const rows = this.db
      .prepare(
        `SELECT * FROM spec_packages
         WHERE ${clauses.join(' AND ')}
         ORDER BY updated_at DESC, rowid DESC`
      )
      .all(...params) as Array<Record<string, unknown>>
    return rows.map((row) => this.mapSpecPackage(row))
  }

  getSpecPackage(specPackageId: string): SpecPackageRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM spec_packages WHERE id = ?`)
      .get(specPackageId) as Record<string, unknown> | undefined
    return row ? this.mapSpecPackage(row) : null
  }

  createSpecPackage(input: CreateSpecPackageInput): SpecPackageRecord {
    return this.withTransaction(() => {
      const id = randomUUID()
      const now = this.nextMonotonicTimestamp('spec_packages', 'updated_at')
      const code =
        input.code?.trim() || this.generateNextCode('spec_packages', input.projectId, 'S')
      const milestoneId = input.milestoneId ?? null
      const planId = input.planId ?? null
      const prototypeId = input.prototypeId ?? null
      const activeThreadId = input.activeThreadId ?? null
      const title = input.title.trim() || code
      const summary = input.summary ?? ''
      const stage: SpecPackageStage = input.stage ?? 'proposal'
      const specMd = input.specMd ?? ''
      const planMd = input.planMd ?? ''
      const testMd = input.testMd ?? ''
      const roleSignoffsJson = input.roleSignoffsJson ?? '[]'
      const archiveMd = input.archiveMd ?? ''
      const archivedAt =
        input.archivedAt !== undefined ? input.archivedAt : stage === 'archived' ? now : null

      this.db
        .prepare(
          `INSERT INTO spec_packages (
             id, project_id, milestone_id, plan_id, prototype_id, active_thread_id,
             code, title, summary, stage, spec_md, plan_md, test_md,
             role_signoffs_json, archive_md, archived_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          input.projectId,
          milestoneId,
          planId,
          prototypeId,
          activeThreadId,
          code,
          title,
          summary,
          stage,
          specMd,
          planMd,
          testMd,
          roleSignoffsJson,
          archiveMd,
          archivedAt,
          now,
          now
        )

      return {
        id,
        projectId: input.projectId,
        milestoneId,
        planId,
        prototypeId,
        activeThreadId,
        code,
        title,
        summary,
        stage,
        specMd,
        planMd,
        testMd,
        roleSignoffsJson,
        archiveMd,
        archivedAt,
        createdAt: now,
        updatedAt: now
      }
    })
  }

  updateSpecPackage(
    specPackageId: string,
    patch: UpdateSpecPackagePatch
  ): SpecPackageRecord | null {
    return this.withTransaction(() => {
      const current = this.getSpecPackage(specPackageId)
      if (!current) {
        return null
      }
      const now = this.nextMonotonicTimestamp('spec_packages', 'updated_at', current.updatedAt)
      const nextStage: SpecPackageStage = patch.stage ?? current.stage
      let archivedAt = current.archivedAt
      if (patch.archivedAt !== undefined) {
        archivedAt = patch.archivedAt
      } else if (patch.stage !== undefined) {
        if (nextStage === 'archived') {
          archivedAt = current.stage === 'archived' ? (current.archivedAt ?? now) : now
        } else if (current.stage === 'archived') {
          archivedAt = null
        }
      }

      const next: SpecPackageRecord = {
        ...current,
        ...(patch.milestoneId !== undefined ? { milestoneId: patch.milestoneId } : {}),
        ...(patch.planId !== undefined ? { planId: patch.planId } : {}),
        ...(patch.prototypeId !== undefined ? { prototypeId: patch.prototypeId } : {}),
        ...(patch.activeThreadId !== undefined ? { activeThreadId: patch.activeThreadId } : {}),
        ...(patch.code !== undefined ? { code: patch.code } : {}),
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
        stage: nextStage,
        ...(patch.specMd !== undefined ? { specMd: patch.specMd } : {}),
        ...(patch.planMd !== undefined ? { planMd: patch.planMd } : {}),
        ...(patch.testMd !== undefined ? { testMd: patch.testMd } : {}),
        ...(patch.roleSignoffsJson !== undefined
          ? { roleSignoffsJson: patch.roleSignoffsJson }
          : {}),
        ...(patch.archiveMd !== undefined ? { archiveMd: patch.archiveMd } : {}),
        archivedAt,
        updatedAt: now
      }

      this.db
        .prepare(
          `UPDATE spec_packages
           SET milestone_id = ?, plan_id = ?, prototype_id = ?, active_thread_id = ?,
               code = ?, title = ?, summary = ?, stage = ?, spec_md = ?, plan_md = ?,
               test_md = ?, role_signoffs_json = ?, archive_md = ?, archived_at = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          next.milestoneId,
          next.planId,
          next.prototypeId,
          next.activeThreadId,
          next.code,
          next.title,
          next.summary,
          next.stage,
          next.specMd,
          next.planMd,
          next.testMd,
          next.roleSignoffsJson,
          next.archiveMd,
          next.archivedAt,
          next.updatedAt,
          specPackageId
        )

      return next
    })
  }

  deleteSpecPackage(specPackageId: string): void {
    this.db.prepare(`DELETE FROM spec_packages WHERE id = ?`).run(specPackageId)
  }

  // ---- Portfolio Summary (Schema v4) ----

  getProjectPortfolioSummary(projectId?: string): ProjectPortfolioSummary {
    const projects =
      projectId !== undefined
        ? (() => {
            const single = this.getProject(projectId)
            return single ? [single] : []
          })()
        : this.listProjects()

    const entries: ProjectPortfolioEntry[] = projects.map((project) => {
      const milestones = this.listMilestones(project.id)
      let activeMilestoneCount = 0
      let atRiskMilestoneCount = 0
      let completedMilestoneCount = 0
      let nextMilestone: ProjectPortfolioEntry['nextMilestone'] = null

      for (const m of milestones) {
        if (m.status === 'active') activeMilestoneCount += 1
        else if (m.status === 'at_risk') atRiskMilestoneCount += 1
        else if (m.status === 'completed') completedMilestoneCount += 1

        if (!nextMilestone && m.status !== 'completed' && m.status !== 'archived') {
          nextMilestone = {
            id: m.id,
            code: m.code,
            title: m.title,
            status: m.status,
            targetDate: m.targetDate
          }
        }
      }

      const specRows = this.db
        .prepare(`SELECT stage, COUNT(1) AS cnt FROM spec_packages WHERE project_id = ? GROUP BY stage`)
        .all(project.id) as Array<{ stage: string; cnt: number }>
      let specTotal = 0
      let specArchived = 0
      for (const row of specRows) {
        const cnt = Number(row.cnt)
        specTotal += cnt
        if (row.stage === 'archived') {
          specArchived += cnt
        }
      }
      const specActive = specTotal - specArchived

      const wiRows = this.db
        .prepare(`SELECT status, COUNT(1) AS cnt FROM work_items WHERE project_id = ? GROUP BY status`)
        .all(project.id) as Array<{ status: string; cnt: number }>
      let workItemTotal = 0
      let workItemTodo = 0
      let workItemInProgress = 0
      let workItemInReview = 0
      let workItemBlocked = 0
      let workItemDone = 0
      for (const row of wiRows) {
        const cnt = Number(row.cnt)
        workItemTotal += cnt
        if (row.status === 'planning' || row.status === 'todo') workItemTodo += cnt
        else if (row.status === 'in_progress') workItemInProgress += cnt
        else if (row.status === 'in_review') workItemInReview += cnt
        else if (row.status === 'blocked') workItemBlocked += cnt
        else if (row.status === 'done') workItemDone += cnt
      }

      let progressPercent = 0
      if (workItemTotal > 0) {
        progressPercent = Math.round((workItemDone / workItemTotal) * 100)
      } else if (specTotal > 0) {
        progressPercent = Math.round((specArchived / specTotal) * 100)
      } else if (milestones.length > 0) {
        progressPercent = Math.round((completedMilestoneCount / milestones.length) * 100)
      }

      const roleRows = this.db
        .prepare(
          `SELECT assignee_type, COUNT(1) AS cnt
           FROM project_roles
           WHERE project_id = ? AND enabled = 1
           GROUP BY assignee_type`
        )
        .all(project.id) as Array<{ assignee_type: string; cnt: number }>
      let humanRoleCount = 0
      let botRoleCount = 0
      for (const row of roleRows) {
        const cnt = Number(row.cnt)
        if (row.assignee_type === 'human') humanRoleCount += cnt
        else botRoleCount += cnt
      }
      const roleCount = humanRoleCount + botRoleCount

      const activeBotRow = this.db
        .prepare(
          `SELECT COUNT(1) AS cnt FROM bots WHERE project_id = ? AND status = 'active'`
        )
        .get(project.id) as { cnt: number } | undefined
      const activeBotCount = Number(activeBotRow?.cnt ?? 0)
      const pendingEscalationCount = this.countPendingEscalations(project.id)

      return {
        projectId: project.id,
        projectName: project.name,
        rootPath: project.rootPath,
        isGitRepo: project.isGitRepo,
        milestoneCount: milestones.length,
        activeMilestoneCount,
        atRiskMilestoneCount,
        completedMilestoneCount,
        specTotal,
        specActive,
        specArchived,
        workItemTotal,
        workItemTodo,
        workItemInProgress,
        workItemInReview,
        workItemBlocked,
        workItemDone,
        progressPercent,
        roleCount,
        humanRoleCount,
        botRoleCount,
        activeBotCount,
        pendingEscalationCount,
        nextMilestone
      }
    })

    let milestoneCount = 0
    let atRiskMilestoneCount = 0
    let specTotal = 0
    let specArchived = 0
    let workItemTotal = 0
    let workItemDone = 0
    let workItemBlocked = 0
    let activeBotCount = 0
    let pendingEscalationCount = 0

    for (const entry of entries) {
      milestoneCount += entry.milestoneCount
      atRiskMilestoneCount += entry.atRiskMilestoneCount
      specTotal += entry.specTotal
      specArchived += entry.specArchived
      workItemTotal += entry.workItemTotal
      workItemDone += entry.workItemDone
      workItemBlocked += entry.workItemBlocked
      activeBotCount += entry.activeBotCount
      pendingEscalationCount += entry.pendingEscalationCount
    }

    if (projectId === undefined) {
      const globalActiveBots = this.db
        .prepare(`SELECT COUNT(1) AS cnt FROM bots WHERE project_id IS NULL AND status = 'active'`)
        .get() as { cnt: number } | undefined
      activeBotCount += Number(globalActiveBots?.cnt ?? 0)
      pendingEscalationCount += this.countPendingEscalations(null)
    }

    let progressPercent = 0
    if (workItemTotal > 0) {
      progressPercent = Math.round((workItemDone / workItemTotal) * 100)
    } else if (specTotal > 0) {
      progressPercent = Math.round((specArchived / specTotal) * 100)
    }

    return {
      projects: entries,
      totals: {
        projectCount: entries.length,
        milestoneCount,
        atRiskMilestoneCount,
        specTotal,
        specArchived,
        workItemTotal,
        workItemDone,
        workItemBlocked,
        progressPercent,
        activeBotCount,
        pendingEscalationCount
      }
    }
  }

  // ---- App Settings ----

  getAppSettings(): AppSettings {
    const row = this.db
      .prepare(`SELECT value_json FROM app_settings WHERE key = 'app_settings'`)
      .get() as { value_json: string } | undefined
    if (!row) {
      return { ...DEFAULT_APP_SETTINGS }
    }
    const parsed = parseJson<Partial<AppSettings>>(row.value_json, {})
    return {
      ...DEFAULT_APP_SETTINGS,
      ...parsed,
      defaultPermissionMode: normalizePermissionMode(parsed.defaultPermissionMode, 'auto')
    }
  }

  updateAppSettings(patch: Partial<AppSettings>): AppSettings {
    const current = this.getAppSettings()
    const next: AppSettings = {
      ...current,
      ...patch,
      defaultPermissionMode: normalizePermissionMode(
        patch.defaultPermissionMode ?? current.defaultPermissionMode,
        'auto'
      )
    }
    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO app_settings (key, value_json, updated_at)
         VALUES ('app_settings', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      )
      .run(JSON.stringify(next), now)
    return next
  }

  // ---- Row Mappers ----

  private mapProject(row: Record<string, unknown>): ProjectRecord {
    return {
      id: String(row.id),
      name: String(row.name),
      rootPath: String(row.root_path),
      isGitRepo: Number(row.is_git_repo) === 1,
      sortOrder: Number(row.sort_order),
      createdAt: Number(row.created_at),
      lastOpenedAt: Number(row.last_opened_at),
      settingsJson: typeof row.settings_json === 'string' ? row.settings_json : '{}'
    }
  }

  private mapThread(row: Record<string, unknown>): ThreadRecord {
    const rawFork = row.fork_json
      ? parseJson<
          (NonNullable<ThreadRecord['forkedFrom']> & {
            forkParentNativeSessionId?: string | null
            forkCheckpoint?: string | null
          }) | null
        >(row.fork_json, null)
      : null
    return {
      ...(rawFork
        ? {
            forkedFrom: {
              threadId: rawFork.threadId,
              turnId: rawFork.turnId,
              mode: rawFork.mode
            },
            ...(typeof rawFork.forkParentNativeSessionId === 'string'
              ? { forkParentNativeSessionId: rawFork.forkParentNativeSessionId }
              : {}),
            ...(typeof rawFork.forkCheckpoint === 'string'
              ? { forkCheckpoint: rawFork.forkCheckpoint }
              : {})
          }
        : {}),
      id: String(row.id),
      projectId: typeof row.project_id === 'string' ? row.project_id : null,
      title: String(row.title),
      titleSource: row.title_source === 'user' ? 'user' : 'auto',
      provider: row.provider as ProviderId,
      modelId: typeof row.model_id === 'string' ? row.model_id : null,
      effort: typeof row.effort === 'string' ? (row.effort as EffortLevel) : null,
      permissionMode: normalizePermissionMode(row.permission_mode),
      nativeSessionId: typeof row.native_session_id === 'string' ? row.native_session_id : null,
      pinned: Number(row.pinned) === 1,
      archived: Number(row.archived) === 1,
      workItemId: typeof row.work_item_id === 'string' ? row.work_item_id : null,
      threadKind:
        typeof row.thread_kind === 'string' && VALID_THREAD_KINDS.has(row.thread_kind)
          ? (row.thread_kind as ThreadKind)
          : 'chat',
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    }
  }

  private mapPlan(row: Record<string, unknown>): PlanRecord {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      code: String(row.code),
      title: String(row.title),
      goal: typeof row.goal === 'string' ? row.goal : '',
      status:
        typeof row.status === 'string' && VALID_PLAN_STATUSES.has(row.status)
          ? (row.status as PlanStatus)
          : 'draft',
      sourcePath: typeof row.source_path === 'string' ? row.source_path : null,
      contentHash: typeof row.content_hash === 'string' ? row.content_hash : '',
      lastSyncedAt: typeof row.last_synced_at === 'number' ? row.last_synced_at : null,
      sortOrder: Number(row.sort_order ?? 0),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    }
  }

  private mapWorkItem(row: Record<string, unknown>): WorkItemRecord {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      planId: typeof row.plan_id === 'string' ? row.plan_id : null,
      parentId: typeof row.parent_id === 'string' ? row.parent_id : null,
      milestoneId: typeof row.milestone_id === 'string' ? row.milestone_id : null,
      specPackageId: typeof row.spec_package_id === 'string' ? row.spec_package_id : null,
      assigneeRoleId: typeof row.assignee_role_id === 'string' ? row.assignee_role_id : null,
      code: String(row.code),
      kind:
        typeof row.kind === 'string' && VALID_WORK_ITEM_KINDS.has(row.kind)
          ? (row.kind as WorkItemKind)
          : 'task',
      title: String(row.title),
      descriptionMd: typeof row.description_md === 'string' ? row.description_md : '',
      acceptanceMd: typeof row.acceptance_md === 'string' ? row.acceptance_md : '',
      status:
        typeof row.status === 'string' && VALID_WORK_ITEM_STATUSES.has(row.status)
          ? (row.status as WorkItemStatus)
          : 'todo',
      priority:
        typeof row.priority === 'string' && VALID_WORK_ITEM_PRIORITIES.has(row.priority)
          ? (row.priority as WorkItemPriority)
          : 'p2',
      moduleTag: typeof row.module_tag === 'string' ? row.module_tag : '',
      labelsJson: typeof row.labels_json === 'string' ? row.labels_json : '[]',
      metaJson: typeof row.meta_json === 'string' ? row.meta_json : '{}',
      activeThreadId: typeof row.active_thread_id === 'string' ? row.active_thread_id : null,
      baseCommit: typeof row.base_commit === 'string' ? row.base_commit : null,
      headCommit: typeof row.head_commit === 'string' ? row.head_commit : null,
      changedFilesJson: typeof row.changed_files_json === 'string' ? row.changed_files_json : '[]',
      sortOrder: Number(row.sort_order ?? 0),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
      completedAt: typeof row.completed_at === 'number' ? row.completed_at : null
    }
  }

  private mapWorkItemStep(row: Record<string, unknown>): WorkItemStepRecord {
    return {
      id: String(row.id),
      workItemId: String(row.work_item_id),
      title: String(row.title),
      isDone: Number(row.is_done) === 1,
      sourceMarker:
        typeof row.source_marker === 'string' && VALID_STEP_MARKERS.has(row.source_marker)
          ? (row.source_marker as WorkItemStepSourceMarker)
          : 'manual',
      sourceLine: typeof row.source_line === 'number' ? row.source_line : null,
      sortOrder: Number(row.sort_order ?? 0),
      updatedAt: Number(row.updated_at)
    }
  }

  private mapEntityLink(row: Record<string, unknown>): EntityLinkRecord {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      srcType: String(row.src_type),
      srcId: String(row.src_id),
      dstType: String(row.dst_type),
      dstId: String(row.dst_id),
      relation: String(row.relation),
      createdAt: Number(row.created_at)
    }
  }

  private mapPrototype(row: Record<string, unknown>): PrototypeRecord {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      workItemId: typeof row.work_item_id === 'string' ? row.work_item_id : null,
      threadId: typeof row.thread_id === 'string' ? row.thread_id : null,
      title: String(row.title),
      specJson: typeof row.spec_json === 'string' ? row.spec_json : '{}',
      activeRevId: typeof row.active_rev_id === 'string' ? row.active_rev_id : null,
      convertedCommit: typeof row.converted_commit === 'string' ? row.converted_commit : null,
      linkedFilesJson: typeof row.linked_files_json === 'string' ? row.linked_files_json : '[]',
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    }
  }

  private mapPrototypeRevision(row: Record<string, unknown>): PrototypeRevisionRecord {
    return {
      id: String(row.id),
      prototypeId: String(row.prototype_id),
      revNo: Number(row.rev_no),
      promptSummary: typeof row.prompt_summary === 'string' ? row.prompt_summary : '',
      specJson: typeof row.spec_json === 'string' ? row.spec_json : '{}',
      createdAt: Number(row.created_at)
    }
  }

  private mapBot(row: Record<string, unknown>): BotRecord {
    return {
      id: String(row.id),
      projectId: typeof row.project_id === 'string' ? row.project_id : null,
      name: String(row.name),
      roleTemplate:
        typeof row.role_template === 'string' && VALID_BOT_ROLE_TEMPLATES.has(row.role_template)
          ? (row.role_template as BotRoleTemplate)
          : 'pm_coordinator',
      avatarEmoji: typeof row.avatar_emoji === 'string' ? row.avatar_emoji : '🤖',
      personaMd: typeof row.persona_md === 'string' ? row.persona_md : '',
      memoryMd: typeof row.memory_md === 'string' ? row.memory_md : '',
      channelType:
        typeof row.channel_type === 'string' && VALID_BOT_CHANNEL_TYPES.has(row.channel_type)
          ? (row.channel_type as BotChannelType)
          : 'local_simulator',
      channelConfigJson:
        typeof row.channel_config_json === 'string' ? row.channel_config_json : '{}',
      webhookSecret: typeof row.webhook_secret === 'string' ? row.webhook_secret : '',
      provider: (typeof row.provider === 'string' ? row.provider : 'antigravity') as ProviderId,
      modelId: typeof row.model_id === 'string' ? row.model_id : null,
      effort: typeof row.effort === 'string' ? (row.effort as EffortLevel) : null,
      autoReplyPolicy:
        typeof row.auto_reply_policy === 'string' &&
        VALID_BOT_AUTO_REPLY_POLICIES.has(row.auto_reply_policy)
          ? (row.auto_reply_policy as BotAutoReplyPolicy)
          : 'confirm_sensitive',
      escalationRulesJson:
        typeof row.escalation_rules_json === 'string' ? row.escalation_rules_json : '{}',
      patrolIntervalMin: Number(row.patrol_interval_min ?? 0),
      lastPatrolAt: typeof row.last_patrol_at === 'number' ? row.last_patrol_at : null,
      homeThreadId: typeof row.home_thread_id === 'string' ? row.home_thread_id : null,
      status:
        typeof row.status === 'string' && VALID_BOT_STATUSES.has(row.status)
          ? (row.status as BotStatus)
          : 'active',
      lastError: typeof row.last_error === 'string' ? row.last_error : null,
      handledCount: Number(row.handled_count ?? 0),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    }
  }

  private mapBotMessage(row: Record<string, unknown>): BotMessageRecord {
    return {
      id: String(row.id),
      botId: String(row.bot_id),
      projectId: typeof row.project_id === 'string' ? row.project_id : null,
      direction:
        typeof row.direction === 'string' && VALID_BOT_MESSAGE_DIRECTIONS.has(row.direction)
          ? (row.direction as BotMessageDirection)
          : 'inbound',
      channelType:
        typeof row.channel_type === 'string' && VALID_BOT_CHANNEL_TYPES.has(row.channel_type)
          ? (row.channel_type as BotChannelType)
          : 'local_simulator',
      externalSender: typeof row.external_sender === 'string' ? row.external_sender : '',
      externalChatId: typeof row.external_chat_id === 'string' ? row.external_chat_id : '',
      content: String(row.content ?? ''),
      intent:
        typeof row.intent === 'string' && VALID_BOT_MESSAGE_INTENTS.has(row.intent)
          ? (row.intent as BotMessageIntent)
          : 'inquiry',
      linkedWorkItemId:
        typeof row.linked_work_item_id === 'string' ? row.linked_work_item_id : null,
      linkedEscalationId:
        typeof row.linked_escalation_id === 'string' ? row.linked_escalation_id : null,
      createdAt: Number(row.created_at)
    }
  }

  private mapBotEscalation(row: Record<string, unknown>): BotEscalationRecord {
    return {
      id: String(row.id),
      botId: String(row.bot_id),
      projectId: typeof row.project_id === 'string' ? row.project_id : null,
      messageId: typeof row.message_id === 'string' ? row.message_id : null,
      workItemId: typeof row.work_item_id === 'string' ? row.work_item_id : null,
      specPackageId: typeof row.spec_package_id === 'string' ? row.spec_package_id : null,
      title: String(row.title),
      contextMd: typeof row.context_md === 'string' ? row.context_md : '',
      question: String(row.question ?? ''),
      optionsJson: typeof row.options_json === 'string' ? row.options_json : '[]',
      severity:
        typeof row.severity === 'string' && VALID_BOT_ESCALATION_SEVERITIES.has(row.severity)
          ? (row.severity as BotEscalationSeverity)
          : 'normal',
      status:
        typeof row.status === 'string' && VALID_BOT_ESCALATION_STATUSES.has(row.status)
          ? (row.status as BotEscalationStatus)
          : 'pending',
      humanDecision: typeof row.human_decision === 'string' ? row.human_decision : null,
      humanNote: typeof row.human_note === 'string' ? row.human_note : null,
      resolvedAt: typeof row.resolved_at === 'number' ? row.resolved_at : null,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    }
  }

  private mapMilestone(row: Record<string, unknown>): ProjectMilestoneRecord {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      code: String(row.code),
      title: String(row.title),
      goal: typeof row.goal === 'string' ? row.goal : '',
      status:
        typeof row.status === 'string' && VALID_MILESTONE_STATUSES.has(row.status)
          ? (row.status as MilestoneStatus)
          : 'planned',
      startDate: typeof row.start_date === 'number' ? row.start_date : null,
      targetDate: typeof row.target_date === 'number' ? row.target_date : null,
      completedAt: typeof row.completed_at === 'number' ? row.completed_at : null,
      ownerRoleId: typeof row.owner_role_id === 'string' ? row.owner_role_id : null,
      progressOverride:
        typeof row.progress_override === 'number' ? row.progress_override : null,
      sortOrder: Number(row.sort_order ?? 0),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    }
  }

  private mapProjectRole(row: Record<string, unknown>): ProjectRoleRecord {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      roleKey: String(row.role_key),
      name: String(row.name),
      assigneeType:
        typeof row.assignee_type === 'string' &&
        VALID_PROJECT_ROLE_ASSIGNEE_TYPES.has(row.assignee_type)
          ? (row.assignee_type as ProjectRoleAssigneeType)
          : 'bot',
      assigneeName: typeof row.assignee_name === 'string' ? row.assignee_name : '',
      botId: typeof row.bot_id === 'string' ? row.bot_id : null,
      provider: typeof row.provider === 'string' ? (row.provider as ProviderId) : null,
      modelId: typeof row.model_id === 'string' ? row.model_id : null,
      responsibilitiesMd:
        typeof row.responsibilities_md === 'string' ? row.responsibilities_md : '',
      stageGatesJson: typeof row.stage_gates_json === 'string' ? row.stage_gates_json : '[]',
      enabled: Number(row.enabled ?? 1) === 1,
      sortOrder: Number(row.sort_order ?? 0),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    }
  }

  private mapSpecPackage(row: Record<string, unknown>): SpecPackageRecord {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      milestoneId: typeof row.milestone_id === 'string' ? row.milestone_id : null,
      planId: typeof row.plan_id === 'string' ? row.plan_id : null,
      prototypeId: typeof row.prototype_id === 'string' ? row.prototype_id : null,
      activeThreadId: typeof row.active_thread_id === 'string' ? row.active_thread_id : null,
      code: String(row.code),
      title: String(row.title),
      summary: typeof row.summary === 'string' ? row.summary : '',
      stage:
        typeof row.stage === 'string' && VALID_SPEC_PACKAGE_STAGES.has(row.stage)
          ? (row.stage as SpecPackageStage)
          : 'proposal',
      specMd: typeof row.spec_md === 'string' ? row.spec_md : '',
      planMd: typeof row.plan_md === 'string' ? row.plan_md : '',
      testMd: typeof row.test_md === 'string' ? row.test_md : '',
      roleSignoffsJson:
        typeof row.role_signoffs_json === 'string' ? row.role_signoffs_json : '[]',
      archiveMd: typeof row.archive_md === 'string' ? row.archive_md : '',
      archivedAt: typeof row.archived_at === 'number' ? row.archived_at : null,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    }
  }

  private mapTurn(row: Record<string, unknown>): TurnRecord {
    return {
      id: String(row.id),
      threadId: String(row.thread_id),
      seq: Number(row.seq),
      role: row.role === 'user' ? 'user' : row.role === 'system' ? 'system' : 'assistant',
      provider: typeof row.provider === 'string' ? (row.provider as ProviderId) : null,
      modelId: typeof row.model_id === 'string' ? row.model_id : null,
      effort: typeof row.effort === 'string' ? (row.effort as EffortLevel) : null,
      status: row.status as TurnStatus,
      userText: typeof row.user_text === 'string' ? row.user_text : null,
      promptText: typeof row.prompt_text === 'string' ? row.prompt_text : null,
      attachments: parseJson<ChatAttachment[]>(row.attachments_json, []),
      durationMs: typeof row.duration_ms === 'number' ? row.duration_ms : null,
      usage: parseJson<TurnUsage | null>(row.usage_json, null),
      createdAt: Number(row.created_at),
      completedAt: typeof row.completed_at === 'number' ? row.completed_at : null
    }
  }

  private mapTurnItem(row: Record<string, unknown>): TurnItemRecord {
    const kind = row.kind as TurnItemKind
    const meta = parseJson<Record<string, unknown> | null>(row.meta_json, null)
    const plan =
      kind === 'plan' && meta && typeof meta.source === 'string'
        ? (meta as unknown as PlanItemPayload)
        : undefined
    return {
      id: String(row.id),
      turnId: String(row.turn_id),
      seq: Number(row.seq),
      kind,
      status: row.status as TurnItemStatus,
      text: String(row.text ?? ''),
      meta,
      ...(plan !== undefined ? { plan } : {}),
      updatedAt: Number(row.updated_at)
    }
  }
}
