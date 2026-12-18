import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ThreadTranscript } from '@aidevlib/agent-chat-engine'
import {
  allocateGuidedPlanBundlePaths,
  buildGuidedCoordinatorTestCasesPrompt,
  buildGuidedDevPlanPrompt,
  buildGuidedImplMarkdown,
  buildGuidedPlanRevisionPrompt,
  buildGuidedSpecMarkdown,
  extractConversationRequirementsDigest,
  extractGuidedPlanMetadata,
  formatGuidedAcceptMarkdown,
  writeGuidedPlanFile
} from '../services/guided-plan-helper'

describe('guided-plan-helper', () => {
  const tempDirs: string[] = []
  const makeRoot = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'wb-guided-helper-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('extracts title, steps, target files, smoke checks, and verify commands while skipping fenced code comments', () => {
    const planMd = [
      '## 目标与范围',
      '支持在报表中心导出 CSV 与 Excel，并修复大文件导出报错。',
      '',
      '### OAuth 与报表导出重构计划',
      '',
      '```bash',
      '# 这里是脚本注释不应该被当成标题',
      'pnpm test',
      '```',
      '',
      '## 实施步骤',
      '- [ ] 在 `src/main/services/export-service.ts` 新增流式 CSV 导出方法',
      '- [ ] 更新 `src/renderer/src/modules/reports/ExportButton.tsx` 状态反馈',
      '',
      '## 冒烟测试清单',
      '- [ ] AC-01 运行 `pnpm typecheck` 与 `pnpm test` 通过',
      '- [ ] 导出 500 行样本数据文件大小 > 0'
    ].join('\n')

    const meta = extractGuidedPlanMetadata(planMd, '修复导出报错并支持 CSV')
    expect(meta.title).toBe('OAuth 与报表导出重构计划')
    expect(meta.kind).toBe('bug')
    expect(meta.checklistItems).toEqual([
      '在 src/main/services/export-service.ts 新增流式 CSV 导出方法',
      '更新 src/renderer/src/modules/reports/ExportButton.tsx 状态反馈'
    ])
    expect(meta.targetFiles).toEqual([
      'src/main/services/export-service.ts',
      'src/renderer/src/modules/reports/ExportButton.tsx'
    ])
    expect(meta.verifyCommands).toEqual(['pnpm test', 'pnpm typecheck'])
    expect(meta.smokeChecks).toHaveLength(2)
    expect(meta.smokeAcs).toEqual(['AC-01'])
  })

  it('allocates non-colliding .coding/plans bundle paths and writes spec/impl/accept files cleanly', async () => {
    const root = makeRoot()
    mkdirSync(join(root, '.coding', 'plans'), { recursive: true })
    writeFileSync(join(root, '.coding', 'plans', 'export-csv.md'), 'existing', 'utf8')

    const paths = await allocateGuidedPlanBundlePaths(root, 'export-csv')
    expect(paths.slug).toBe('export-csv-2')
    expect(paths.specPath).toBe('.coding/plans/export-csv-2.md')
    expect(paths.implPath).toBe('.coding/plans/export-csv-2-impl.md')
    expect(paths.acceptPath).toBe('.coding/plans/export-csv-2-accept.md')

    const spec = buildGuidedSpecMarkdown({
      title: '导出 CSV',
      summary: '支持 CSV 流式导出',
      requirementsMd: '用户可在报表页点击导出 CSV',
      slug: paths.slug
    })
    const impl = buildGuidedImplMarkdown({
      title: '导出 CSV',
      summary: '支持 CSV 流式导出',
      planMarkdown: '1. 添加服务端流式导出\n2. 补充前端按钮',
      checklistItems: ['添加服务端流式导出', '补充前端按钮'],
      smokeChecks: ['pnpm test 通过'],
      slug: paths.slug
    })

    await writeGuidedPlanFile(root, paths.specPath, spec)
    await writeGuidedPlanFile(root, paths.implPath, impl)

    expect(existsSync(join(root, paths.specPath))).toBe(true)
    expect(existsSync(join(root, paths.implPath))).toBe(true)
    expect(readFileSync(join(root, paths.specPath), 'utf8')).toContain('plan_format: 3')
    expect(readFileSync(join(root, paths.implPath), 'utf8')).toContain('- [ ] 添加服务端流式导出')

    const formattedAccept = formatGuidedAcceptMarkdown({
      title: '导出 CSV',
      slug: paths.slug,
      rawTestCasesMd: [
        '### AC-01 [报表][P0] 小数据量导出成功',
        '- 预期结果：正常下载',
        '### AC-02 [报表][P1] 空列表提示',
        '- 预期结果：弹出提示'
      ].join('\n')
    })
    expect(formattedAccept.caseCount).toBe(2)
    expect(formattedAccept.summary).toBe('已生成 2 条测试用例')
  })

  it('extracts conversation digest after latest context divider, ignoring tool/thinking items, and builds /dev prompts', () => {
    const turns: ThreadTranscript['turns'] = [
      {
        id: 't0',
        threadId: 'thr_1',
        seq: 1,
        role: 'user',
        status: 'completed',
        provider: 'claude',
        modelId: 'opus',
        effort: 'high',
        userText: '旧话题：请帮我改按钮颜色',
        attachments: [],
        usage: null,
        createdAt: 100,
        completedAt: 110,
        durationMs: 10,
        items: []
      },
      {
        id: 't1',
        threadId: 'thr_1',
        seq: 2,
        role: 'system',
        status: 'completed',
        provider: null,
        modelId: null,
        effort: null,
        userText: '',
        attachments: [],
        usage: null,
        createdAt: 200,
        completedAt: 200,
        durationMs: null,
        items: []
      },
      {
        id: 't2',
        threadId: 'thr_1',
        seq: 3,
        role: 'user',
        status: 'completed',
        provider: 'claude',
        modelId: 'opus',
        effort: 'high',
        userText: '我想新增订单导出 CSV 功能，带 UTF-8 BOM',
        attachments: [],
        usage: null,
        createdAt: 300,
        completedAt: 310,
        durationMs: 10,
        items: []
      },
      {
        id: 't3',
        threadId: 'thr_1',
        seq: 4,
        role: 'assistant',
        status: 'completed',
        provider: 'claude',
        modelId: 'opus',
        effort: 'high',
        userText: '',
        attachments: [],
        usage: null,
        createdAt: 320,
        completedAt: 350,
        durationMs: 30,
        items: [
          {
            id: 'i1',
            turnId: 't3',
            seq: 1,
            kind: 'thinking',
            text: '内部推理过程不应混入',
            status: 'completed',
            meta: null,
            updatedAt: 325
          },
          {
            id: 'i2',
            turnId: 't3',
            seq: 2,
            kind: 'tool_call',
            text: 'readFile output noise',
            status: 'completed',
            meta: null,
            updatedAt: 330
          },
          {
            id: 'i3',
            turnId: 't3',
            seq: 3,
            kind: 'text',
            text: '已确认范围：仅支持单次最多 5 万行流式 CSV 导出，暂不加 Excel。',
            status: 'completed',
            meta: null,
            updatedAt: 350
          }
        ]
      }
    ]

    const digest = extractConversationRequirementsDigest(turns)
    expect(digest).not.toContain('旧话题')
    expect(digest).not.toContain('内部推理过程')
    expect(digest).not.toContain('readFile output noise')
    expect(digest).toContain('新增订单导出 CSV 功能，带 UTF-8 BOM')
    expect(digest).toContain('暂不加 Excel')

    const devPrompt = buildGuidedDevPlanPrompt({
      conversationDigest: digest,
      supplement: '注意 Windows Excel 打开不乱码',
      plannerRole: 'implementer'
    })
    expect(devPrompt).toContain('研发实施')
    expect(devPrompt).toContain('只读 Agent Plan 模式')
    expect(devPrompt).toContain('直接在你当前会话中解除只读限制并由你动手编码实现')
    expect(devPrompt).toContain('Windows Excel 打开不乱码')

    const revisionPrompt = buildGuidedPlanRevisionPrompt({
      feedback: '步骤 2 请拆分出接口单测'
    })
    expect(revisionPrompt).toContain('步骤 2 请拆分出接口单测')
    expect(revisionPrompt).toContain('只读 Plan 模式')

    const testCasesPrompt = buildGuidedCoordinatorTestCasesPrompt({
      title: '导出 CSV',
      requirementsMd: '需要包含 UTF-8 BOM',
      planMarkdown: '- [ ] 增加导出接口',
      userNote: '重点测中文表头',
      acceptPath: '.coding/plans/export-accept.md'
    })
    expect(testCasesPrompt).toContain('只读计划模式')
    expect(testCasesPrompt).toContain('重点测中文表头')
    expect(testCasesPrompt).toContain('.coding/plans/export-accept.md')
  })

  it('prefers H1 over H2/H3, avoids sub-layer headings when requirements exist, and extracts standalone source filenames', () => {
    const h1Plan = [
      '## 局部细节',
      '### 子模块',
      '# 统一类别字母解析方案',
      '- [ ] 修改 `ProjectServiceImpl.java`'
    ].join('\n')
    const h1Meta = extractGuidedPlanMetadata(h1Plan, '修复类别字母解析')
    expect(h1Meta.title).toBe('统一类别字母解析方案')
    expect(h1Meta.targetFiles).toContain('ProjectServiceImpl.java')

    const subLayerPlan = [
      '### 代码层：统一类别字母解析（必须）',
      '- [ ] 调整 `ProjectServiceImpl.java` 与 `tools/sql/fix_prod.sql`'
    ].join('\n')
    const subLayerMeta = extractGuidedPlanMetadata(
      subLayerPlan,
      '修复 ProjectServiceImpl 中类别字母解析不一致问题'
    )
    expect(subLayerMeta.title).toBe('修复 ProjectServiceImpl 中类别字母解析不一致问题')
    expect(subLayerMeta.targetFiles).toEqual(['ProjectServiceImpl.java', 'tools/sql/fix_prod.sql'])
  })
})
