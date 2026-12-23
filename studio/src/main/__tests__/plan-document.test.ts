import { describe, expect, it } from 'vitest'
import {
  buildExecutablePlanDocument,
  countPlanTaskProgress,
  findUnderspecifiedPlanTasks,
  hasExecutablePlanChecklist,
  normalizePlanToStandardTasks
} from '../services/guided-plan-helper'
import { parsePlanMarkdown } from '../services/plan-importer'

const FULL_PLAN = [
  '# 列表排序补齐实施计划',
  '',
  '## 目标与改动范围',
  '- **已拍板决策**：时间列首次点击为降序，取消后恢复默认排序。',
  '',
  '## 任务清单',
  '',
  '- [ ] **T1 落盘总规划文档**',
  '  - **新增**：`.coding/plans/list-sorting.md`',
  '  - **关键约束**：',
  '    - 分五个批次，每批不超过 12 个任务包；',
  '',
  '- [ ] **T2 升级表格组件**',
  '  - **修改**：',
  '    - `packages/ui/src/data-table.tsx`',
  '    - `packages/ui/src/use-list.ts`（复用 `toSortParams`，见 `src/other/ref.ts`）',
  '  - **关键约束**：',
  '    - 统一从 `data-table.tsx` 导出；',
  '',
  '- [ ] **T3 新增服务端排序底座**',
  '  - **新增**：',
  '    - `server/common/SortQueries.java`',
  '  - **关键约束**：',
  '    - 命名需符合 `tools/quality/checks/data_objects.py`，产物写入 `-run/freeze.json`',
  '',
  '- [ ] **T4 同步规范文档**',
  '  - **修改**：',
  '    1. `docs/规格/设计系统/列表.md`：补充排序规则；',
  '    2. `docs/guide/list.md`：补充示例；',
  '',
  '## 验证与冒烟检查项',
  '',
  '### 1. 前端门禁',
  '```bash',
  'pnpm typecheck',
  '# 这一行不是标题',
  '- [ ] 这一行不是任务',
  '```',
  '- [ ] 点击时间列首次为降序'
].join('\n')

describe('buildExecutablePlanDocument', () => {
  it('keeps the coordinator plan verbatim and uses the plan H1 as title', () => {
    const doc = buildExecutablePlanDocument(FULL_PLAN, { fallbackTitle: '用户的第一句话', slug: 's' })
    expect(doc.markdown).toContain(FULL_PLAN)
    expect(doc.title).toBe('列表排序补齐实施计划')
    expect(countPlanTaskProgress(doc.markdown)).toEqual({ done: 0, total: 4 })
  })

  it('is idempotent and unwraps a fully fenced markdown reply', () => {
    const once = buildExecutablePlanDocument(FULL_PLAN, { fallbackTitle: 'x', slug: 's' })
    expect(buildExecutablePlanDocument(once.markdown, { fallbackTitle: 'y', slug: 's' })).toEqual(once)
    const fenced = ['```markdown', '# A', '- [ ] T1 改 `src/a.ts`', '```'].join('\n')
    expect(buildExecutablePlanDocument(fenced, { fallbackTitle: 'x', slug: 's' }).title).toBe('A')
  })

  it('fills only missing task codes and preserves done marks', () => {
    const doc = buildExecutablePlanDocument('# A\n- [ ] foo\n- [x] **T2 bar**\n- [ ] baz', {
      fallbackTitle: 'x',
      slug: 's'
    })
    expect(doc.markdown).toContain('- [ ] T3 foo\n- [x] **T2 bar**\n- [ ] T4 baz')
    expect(countPlanTaskProgress(doc.markdown)).toEqual({ done: 1, total: 3 })
  })

  it('appends a derived checklist when the plan has none, keeping the original body', () => {
    const raw = '## 步骤\n1. 改 `src/a.ts`\n2. 改 `docs/规范/b.md`'
    expect(hasExecutablePlanChecklist(raw)).toBe(false)
    const doc = buildExecutablePlanDocument(raw, { fallbackTitle: '兜底标题', slug: 's' })
    expect(doc.markdown).toContain(raw)
    expect(doc.markdown).toContain('# 兜底标题')
    expect(countPlanTaskProgress(doc.markdown).total).toBe(2)
  })
})

describe('normalizePlanToStandardTasks as task index', () => {
  const tasks = parsePlanMarkdown(
    normalizePlanToStandardTasks(FULL_PLAN, { title: 't', slug: 's' })
  ).tasks

  it('strips paired bold markers without leaving a dangling `**`', () => {
    expect(tasks.map((t) => t.title)).toEqual([
      '落盘总规划文档',
      '升级表格组件',
      '新增服务端排序底座',
      '同步规范文档'
    ])
  })

  it('separates created / modified files, ignores referenced files, supports Chinese paths', () => {
    expect(tasks[0]?.createFiles).toEqual(['.coding/plans/list-sorting.md'])
    expect(tasks[1]?.modifyFiles).toEqual(['packages/ui/src/data-table.tsx', 'packages/ui/src/use-list.ts'])
    expect(tasks[2]?.createFiles).toEqual(['server/common/SortQueries.java'])
    expect(tasks[2]?.modifyFiles ?? []).toEqual([])
    expect(tasks[3]?.modifyFiles).toEqual(['docs/规格/设计系统/列表.md', 'docs/guide/list.md'])
  })
})

describe('findUnderspecifiedPlanTasks', () => {
  it('reports only tasks without both file path and detail lines', () => {
    expect(findUnderspecifiedPlanTasks(FULL_PLAN)).toEqual({ total: 4, titles: [] })
    expect(
      findUnderspecifiedPlanTasks('# A\n- [ ] T1 改 `src/a.ts`\n- [ ] T2 优化体验\n- [ ] T3 联调\n  - 端口 9608')
    ).toEqual({ total: 3, titles: ['T2 优化体验'] })
  })
})
