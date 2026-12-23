import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ThreadTranscript } from '@aidevlib/agent-chat-engine'
import { beforeEach, describe, expect, it } from 'vitest'
import { extractGuidedPlanMetadata, resolveGuidedFlow } from '../services/guided-plan-helper'
import {
  extractPlanFileRefs,
  locateExistingPlan,
  normalizePlanFileRef
} from '../services/plan-file-locator'

type Turn = ThreadTranscript['turns'][number]

let root = ''
let seq = 0

function turn(role: 'user' | 'assistant' | 'system', text: string): Turn {
  seq += 1
  return {
    id: `turn_${seq}`,
    role,
    status: 'completed',
    userText: role === 'user' ? text : undefined,
    items: role === 'assistant' ? [{ id: `item_${seq}`, kind: 'text', status: 'completed', text }] : []
  } as unknown as Turn
}

async function write(rel: string, content: string): Promise<void> {
  await mkdir(join(root, rel, '..'), { recursive: true })
  await writeFile(join(root, rel), content, 'utf8')
}

const IMPL = '# 套打规则：任务与回执\n\n## 任务包\n- [ ] T1 渲染底座 `a/A.java`\n  - 做法：拆分\n- [ ] T2 接口 `a/B.java`\n'

async function writeBundle(stem = '.coding/plans/word-rules', impl = IMPL): Promise<void> {
  await write(`${stem}.md`, '# 套打规则（设计与契约，不入库）\n\n## 目标\n补齐条件与公式。\n')
  await write(`${stem}-impl.md`, impl)
  await write(`${stem}-accept.md`, '# 套打规则：用例与验收\n\n### AC-01 函数校验\n- 期望：200\n')
}

/** Same shape as the real reply that `/team` failed to recognise on 2026-12-23. */
const announce = (stem = '.coding/plans/word-rules'): string =>
  [
    '已完成三文件交接计划起草、校验并冻结：',
    `- **设计与契约**：[word-rules.md](file://${root}/${stem}.md)`,
    `- **任务包与回执**：[word-rules-impl.md](file://${root}/${stem}-impl.md)（\`T1\`～\`T2\`）`,
    `- **用例与验收**：[word-rules-accept.md](file://${root}/${stem}-accept.md)`,
    `- **冻结摘要**：[freeze.json](file://${root}/${stem}-run/freeze.json)`
  ].join('\n')

const locate = (
  turns: Turn[],
  promptText = '',
  sourceTurnId?: string
): ReturnType<typeof locateExistingPlan> =>
  locateExistingPlan({ projectRoot: root, turns, promptText, sourceTurnId })

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'plan-locator-'))
})

describe('normalizePlanFileRef', () => {
  it.each([
    ['file:///repo/.coding/plans/a-impl.md', '/repo', '.coding/plans/a-impl.md'],
    ['file:///repo/.coding/plans/a.md#L10-L20', '/repo', '.coding/plans/a.md'],
    ['file:///My%20Repo/.coding/plans/%E8%AE%A1%E5%88%92.md', '/My Repo', '.coding/plans/计划.md'],
    ['file:///C:/repo/.coding/plans/a.md', 'c:\\repo', '.coding/plans/a.md'],
    ['/repo/.coding/plans/a.md:12', '/repo', '.coding/plans/a.md'],
    ['@.coding/plans/a.md', '/repo', '.coding/plans/a.md'],
    ['./docs/plans/a.md', '/repo', 'docs/plans/a.md'],
    ['sub/.coding/plans/a.md', '/repo', 'sub/.coding/plans/a.md'],
    ['/other/.coding/plans/a.md', '/repo', null],
    ['/repo-2/.coding/plans/a.md', '/repo', null],
    ['https://x.com/plans/a.md', '/repo', null],
    ['.coding/plans/../../etc/a.md', '/repo', null],
    ['.coding/plans/archive/a.md', '/repo', null],
    ['.coding/temp/impl-plan/a.context.md', '/repo', null],
    ['docs/规格/form/表单.md', '/repo', null]
  ])('%s in %s -> %s', (token, projectRoot, expected) => {
    expect(normalizePlanFileRef(token, projectRoot)).toBe(expected)
  })

  it('keeps reading order and de-duplicates link, backtick and bare forms', () => {
    expect(
      extractPlanFileRefs(
        '见 [a](file:///r/.coding/plans/a.md)、`.coding/plans/b.md` 和 .coding/plans/a.md。',
        '/r'
      )
    ).toEqual(['.coding/plans/a.md', '.coding/plans/b.md'])
  })
})

describe('locateExistingPlan', () => {
  it('adopts the frozen bundle announced with file:// links and prefers -impl.md', async () => {
    await writeBundle()
    const res = await locate([
      turn('assistant', '## 实施方案\n1. 甲\n2. 乙\n3. 丙'),
      turn('user', '能图形化配置吗？'),
      turn('assistant', '可以。'),
      turn('user', '确认'),
      turn('assistant', announce())
    ])
    expect(res).toMatchObject({
      kind: 'bundle',
      title: '套打规则',
      progress: { done: 0, total: 2 },
      discussedAfter: false,
      bundle: {
        designPath: '.coding/plans/word-rules.md',
        implPath: '.coding/plans/word-rules-impl.md',
        acceptPath: '.coding/plans/word-rules-accept.md'
      }
    })
  })

  it('flags later discussion but ignores confirmations and Studio prompts', async () => {
    await writeBundle()
    const base = [turn('assistant', announce())]
    expect(await locate([...base, turn('user', '好的'), turn('user', '[/team 冷读] x')])).toMatchObject({
      kind: 'bundle',
      discussedAfter: false
    })
    expect(await locate([...base, turn('user', '再加一个导出'), turn('assistant', '可以加')])).toMatchObject({
      kind: 'bundle',
      discussedAfter: true
    })
  })

  it('resolves any member of the bundle named in the command, including @mentions', async () => {
    await writeBundle()
    for (const p of ['word-rules.md', 'word-rules-impl.md', 'word-rules-accept.md']) {
      expect(await locate([], `@.coding/plans/${p} 按这份做`)).toMatchObject({
        kind: 'bundle',
        bundle: { implPath: '.coding/plans/word-rules-impl.md' }
      })
    }
  })

  it('reports missing, ambiguous and completed plans named in the command', async () => {
    await writeBundle()
    await writeBundle('.coding/plans/other')
    await writeBundle('.coding/plans/finished', IMPL.replaceAll('[ ]', '[x]'))
    expect(await locate([], '.coding/plans/nope.md')).toEqual({
      kind: 'missing',
      paths: ['.coding/plans/nope.md']
    })
    expect(await locate([], '.coding/plans/other.md 和 .coding/plans/word-rules.md')).toMatchObject({
      kind: 'ambiguous'
    })
    expect(await locate([], '.coding/plans/finished-impl.md')).toEqual({
      kind: 'completed',
      path: '.coding/plans/finished-impl.md'
    })
  })

  it('skips finished plans, non-plan documents and anything before a context clear', async () => {
    await writeBundle('.coding/plans/finished', IMPL.replaceAll('[ ]', '[x]'))
    await write('.coding/plans/roadmap.md', '# 路线图\n\n今年先做表单，再做审批，最后做报表。\n')
    await writeBundle()
    expect(await locate([turn('assistant', announce('.coding/plans/finished'))])).toEqual({ kind: 'none' })
    expect(await locate([turn('assistant', '参考 `.coding/plans/roadmap.md`')])).toEqual({ kind: 'none' })
    expect(await locate([turn('assistant', announce()), turn('system', ''), turn('user', '新需求')])).toEqual({
      kind: 'none'
    })
  })

  it('lets a newer plan written in the chat win over an older plan file', async () => {
    await writeBundle()
    const inline = turn(
      'assistant',
      '# 登录改造实施计划\n\n参考 `.coding/plans/word-rules.md`\n\n## 任务清单\n- [ ] T1 改 `src/a.ts`\n- [ ] T2 改 `src/b.ts`'
    )
    expect(await locate([turn('assistant', announce()), inline])).toEqual({ kind: 'inline' })
    expect(await locate([turn('assistant', announce()), inline], '', inline.id)).toEqual({ kind: 'inline' })
  })

  it('keeps single plan files as `single`', async () => {
    await write('.coding/plans/migrate.md', '# 迁移方案\n\n## 任务清单\n- [ ] T1 新增 `src/m.ts`\n')
    expect(await locate([], '按 .coding/plans/migrate.md 执行')).toMatchObject({
      kind: 'single',
      path: '.coding/plans/migrate.md'
    })
  })
})

describe('resolveGuidedFlow with Studio prompts', () => {
  it('does not treat /team stage prompts as new requirements', () => {
    const plan = turn('assistant', '# 实施计划\n## 任务清单\n- [ ] T1 改 `src/a.ts`\n- [ ] T2 改 `src/b.ts`')
    const res = resolveGuidedFlow([plan, turn('user', '[主控裁决实施端冷读回报 · 只读]\n…'), turn('assistant', '结论：批准实施')])
    expect(res).toMatchObject({ flow: 'from_plan', planTurnId: plan.id })
  })
})

describe('work item kind', () => {
  it('ignores bug-like words buried in the conversation', () => {
    const digest = '### 用户\nWord 套打支持条件判断\n### 用户\n顺便把第四个问题的文案改一下，刚才加载失败了'
    expect(extractGuidedPlanMetadata('# Word 套打进阶与图形化打印规则', digest).kind).toBe('feature')
    expect(extractGuidedPlanMetadata('# 修复登录白屏', digest).kind).toBe('bug')
    expect(extractGuidedPlanMetadata('# 登录态持久化', '### 用户\n登录后白屏').kind).toBe('bug')
  })
})
