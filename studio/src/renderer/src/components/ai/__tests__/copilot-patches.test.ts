import { describe, expect, it } from 'vitest'
import {
  COPILOT_PATCH_FENCE_TAGS,
  compileCopilotPrompt,
  extractCopilotUserRequest,
  parseBotPatch,
  parseMilestonePatch,
  parseRolePatch,
  parseSpecPatch,
  splitCopilotPatchBlocks,
  summarizeBotPatch,
  summarizeMilestonePatch,
  summarizeRolePatch,
  summarizeSpecPatch
} from '../copilot-patches'

describe('parseMilestonePatch', () => {
  it('parses a complete camelCase payload and normalizes values', () => {
    const patch = parseMilestonePatch({
      title: '  v1.2 AI-Native 工作台  ',
      code: 'M-12',
      goal: '## 目标\n完成全屏详情视图与右侧伴随 AI',
      status: 'active',
      startDate: '2026-12-01',
      targetDate: '2026-12-20T08:00:00Z',
      progressOverride: 74.6,
      suggestedSpecs: [
        { title: '里程碑全页视图', summary: '替换旧抽屉' },
        '规范三件套右侧 Copilot',
        { title: '   ' }
      ],
      summary: '规划核心里程碑范围与候选规范'
    })

    expect(patch).toEqual({
      title: 'v1.2 AI-Native 工作台',
      code: 'M-12',
      goal: '## 目标\n完成全屏详情视图与右侧伴随 AI',
      status: 'active',
      startDate: '2026-12-01',
      targetDate: '2026-12-20',
      progressOverride: 75,
      suggestedSpecs: [
        { title: '里程碑全页视图', summary: '替换旧抽屉' },
        { title: '规范三件套右侧 Copilot' }
      ],
      summary: '规划核心里程碑范围与候选规范'
    })
  })

  it('supports snake_case keys, epoch ms dates, null resets, and clamping', () => {
    const patch = parseMilestonePatch(
      JSON.stringify({
        start_date: Date.UTC(2026, 11, 5),
        target_date: null,
        progress_override: 140,
        suggested_specs: [{ title: '补齐自动化回归' }]
      })
    )

    expect(patch).toEqual({
      startDate: '2026-12-05',
      targetDate: null,
      progressOverride: 100,
      suggestedSpecs: [{ title: '补齐自动化回归' }]
    })
  })

  it('ignores invalid dates/enums and rejects empty or summary-only payloads', () => {
    expect(parseMilestonePatch(null)).toBeNull()
    expect(parseMilestonePatch([])).toBeNull()
    expect(parseMilestonePatch('{bad json')).toBeNull()
    expect(parseMilestonePatch({})).toBeNull()
    expect(parseMilestonePatch({ summary: '只有摘要没有字段' })).toBeNull()
    expect(
      parseMilestonePatch({
        status: 'invalid_status',
        targetDate: '2026-02-31',
        progressOverride: 'not-a-number'
      })
    ).toBeNull()
  })
})

describe('parseSpecPatch', () => {
  it('parses camelCase and snake_case spec three-piece payloads', () => {
    const patch = parseSpecPatch({
      title: '右侧 AI Copilot 规范',
      summary: '统一里程碑/Spec/BOT/角色伴随助手',
      stage: 'plan',
      spec_md: '# Spec\n- 结构化 Patch',
      plan_md: '- [ ] 实现解析器\n- [ ] 实现面板',
      test_md: '# Test\n- 覆盖边界 JSON',
      summary_note: '补齐计划与测试清单'
    })

    expect(patch).toEqual({
      title: '右侧 AI Copilot 规范',
      summary: '统一里程碑/Spec/BOT/角色伴随助手',
      stage: 'plan',
      specMd: '# Spec\n- 结构化 Patch',
      planMd: '- [ ] 实现解析器\n- [ ] 实现面板',
      testMd: '# Test\n- 覆盖边界 JSON',
      summaryNote: '补齐计划与测试清单'
    })
  })

  it('rejects non-actionable payloads and ignores invalid stages', () => {
    expect(parseSpecPatch({ summaryNote: '仅备注' })).toBeNull()
    expect(parseSpecPatch({ stage: 'unknown' })).toBeNull()
    expect(parseSpecPatch({ specMd: '' })).toEqual({ specMd: '' })
  })
})

describe('parseBotPatch', () => {
  it('parses full bot configuration patches and deduplicates escalation keywords', () => {
    const patch = parseBotPatch({
      name: '发布守门员',
      avatarEmoji: '🛡️',
      roleTemplate: 'qa_gatekeeper',
      personaMd: '# SOUL\n严控上线与数据库变更',
      memoryMd: '# MEMORY\n生产发布需人工审批',
      autoReplyPolicy: 'confirm_sensitive',
      escalationKeywords: ['上线', '数据库迁移', '上线', '  '],
      patrolIntervalMin: 30,
      summary: '调教为严苛发布守门员'
    })

    expect(patch).toEqual({
      name: '发布守门员',
      avatarEmoji: '🛡️',
      roleTemplate: 'qa_gatekeeper',
      personaMd: '# SOUL\n严控上线与数据库变更',
      memoryMd: '# MEMORY\n生产发布需人工审批',
      autoReplyPolicy: 'confirm_sensitive',
      escalationKeywords: ['上线', '数据库迁移'],
      patrolIntervalMin: 30,
      summary: '调教为严苛发布守门员'
    })
  })

  it('handles string keyword lists, empty keyword reset, and manual-only patrol (0)', () => {
    expect(
      parseBotPatch({
        escalation_keywords: '删除库，回滚, 权限变更\n删除库',
        patrol_interval_min: 0
      })
    ).toEqual({
      escalationKeywords: ['删除库', '回滚', '权限变更'],
      patrolIntervalMin: 0
    })

    expect(parseBotPatch({ escalationKeywords: [] })).toEqual({
      escalationKeywords: []
    })

    expect(
      parseBotPatch({
        roleTemplate: 'unknown',
        autoReplyPolicy: 'nope',
        patrolIntervalMin: -5
      })
    ).toBeNull()
  })
})

describe('parseRolePatch', () => {
  it('parses role payloads, filters invalid stages, and preserves explicit empty gates', () => {
    expect(
      parseRolePatch({
        name: '质量守门官',
        assigneeType: 'bot',
        responsibilitiesMd: '- 审查测试覆盖\n- 拦截高危回归',
        stageGates: ['spec', 'testing', 'not_a_stage', 'testing'],
        summary: '明确测试门禁职责'
      })
    ).toEqual({
      name: '质量守门官',
      assigneeType: 'bot',
      responsibilitiesMd: '- 审查测试覆盖\n- 拦截高危回归',
      stageGates: ['spec', 'testing'],
      summary: '明确测试门禁职责'
    })

    expect(parseRolePatch({ stageGates: [] })).toEqual({ stageGates: [] })
    expect(parseRolePatch({ stageGates: ['bogus'] })).toBeNull()
    expect(parseRolePatch({ assigneeType: 'alien' })).toBeNull()
  })
})

describe('splitCopilotPatchBlocks', () => {
  it('extracts custom fence tag blocks and strips them cleanly from prose', () => {
    const markdown = [
      '我已结合仓库结构梳理了里程碑目标与排期：',
      '',
      '```milestone-patch',
      '{"title":"Q4 核心交付","targetDate":"2026-12-20","goal":"完成全页重构"}',
      '```',
      '',
      '确认无误后点击下方按钮即可应用。'
    ].join('\n')

    const result = splitCopilotPatchBlocks(
      markdown,
      COPILOT_PATCH_FENCE_TAGS.milestone,
      parseMilestonePatch,
      false
    )

    expect(result.hasUnclosedPatchBlock).toBe(false)
    expect(result.patches).toHaveLength(1)
    expect(result.patches[0]?.patch).toEqual({
      title: 'Q4 核心交付',
      targetDate: '2026-12-20',
      goal: '完成全页重构'
    })
    expect(result.proseMarkdown).toBe(
      '我已结合仓库结构梳理了里程碑目标与排期：\n\n确认无误后点击下方按钮即可应用。'
    )
  })

  it('falls back to ```json only when parsePatch succeeds, preserving unrelated JSON blocks', () => {
    const markdown = [
      '示例接口返回如下：',
      '```json',
      '{"ok":true,"items":[1,2,3]}',
      '```',
      '',
      '建议同步更新 BOT 配置：',
      '```json',
      '{"autoReplyPolicy":"confirm_sensitive","patrolIntervalMin":15}',
      '```'
    ].join('\n')

    const result = splitCopilotPatchBlocks(
      markdown,
      COPILOT_PATCH_FENCE_TAGS.bot,
      parseBotPatch,
      false
    )

    expect(result.patches).toHaveLength(1)
    expect(result.patches[0]?.patch).toEqual({
      autoReplyPolicy: 'confirm_sensitive',
      patrolIntervalMin: 15
    })
    expect(result.proseMarkdown).toContain('{"ok":true,"items":[1,2,3]}')
    expect(result.proseMarkdown).not.toContain('confirm_sensitive')
  })

  it('leaves malformed JSON inside custom fence intact without throwing', () => {
    const markdown = '草稿如下：\n```spec-patch\n{"specMd": "unterminated\n```'
    const result = splitCopilotPatchBlocks(
      markdown,
      COPILOT_PATCH_FENCE_TAGS.spec,
      parseSpecPatch,
      false
    )

    expect(result.patches).toHaveLength(0)
    expect(result.proseMarkdown).toBe(markdown)
  })

  it('hides unclosed streaming patch fence behind hasUnclosedPatchBlock', () => {
    const streamingMd = [
      '正在为你补充实施计划与测试用例：',
      '',
      '```spec-patch',
      '{"planMd":"- [ ] 步骤一'
    ].join('\n')

    const whileStreaming = splitCopilotPatchBlocks(
      streamingMd,
      COPILOT_PATCH_FENCE_TAGS.spec,
      parseSpecPatch,
      true
    )

    expect(whileStreaming.hasUnclosedPatchBlock).toBe(true)
    expect(whileStreaming.patches).toHaveLength(0)
    expect(whileStreaming.proseMarkdown).toBe('正在为你补充实施计划与测试用例：')

    const afterStop = splitCopilotPatchBlocks(
      streamingMd,
      COPILOT_PATCH_FENCE_TAGS.spec,
      parseSpecPatch,
      false
    )
    expect(afterStop.hasUnclosedPatchBlock).toBe(false)
    expect(afterStop.proseMarkdown).toContain('```spec-patch')
  })

  it('extracts multiple patch blocks from a single message', () => {
    const markdown = [
      '第一阶段：',
      '```role-patch',
      '{"name":"架构师","stageGates":["spec","plan"]}',
      '```',
      '第二阶段：',
      '```role-patch',
      '{"assigneeType":"bot","responsibilitiesMd":"自动预审 PR"}',
      '```'
    ].join('\n')

    const result = splitCopilotPatchBlocks(
      markdown,
      COPILOT_PATCH_FENCE_TAGS.role,
      parseRolePatch,
      false
    )

    expect(result.patches).toHaveLength(2)
    expect(result.patches[0]?.patch.name).toBe('架构师')
    expect(result.patches[1]?.patch.assigneeType).toBe('bot')
    expect(result.proseMarkdown).toBe('第一阶段：\n\n第二阶段：')
  })
})

describe('compileCopilotPrompt & extractCopilotUserRequest', () => {
  it('wraps context and cleanly extracts natural user text', () => {
    const compiled = compileCopilotPrompt(
      'Entity: Milestone M-01\nCurrent status: active',
      '帮我拆分 3 个规范需求\n并建议合理排期'
    )

    expect(compiled).toContain('[COPILOT_CONTEXT]')
    expect(compiled).toContain('\nUserRequest:\n')
    expect(extractCopilotUserRequest(compiled)).toBe('帮我拆分 3 个规范需求\n并建议合理排期')
  })

  it('passes through plain non-envelope text and handles empty/CRLF input', () => {
    expect(extractCopilotUserRequest('普通主对话消息')).toBe('普通主对话消息')
    expect(extractCopilotUserRequest(null)).toBe('')
    expect(extractCopilotUserRequest(undefined)).toBe('')
    expect(
      extractCopilotUserRequest('[COPILOT_CONTEXT]\r\nctx\r\nUserRequest:\r\n保留用户输入')
    ).toBe('保留用户输入')
    expect(compileCopilotPrompt('   ', '纯请求')).toBe('纯请求')
  })
})

describe('Chinese patch summarizers', () => {
  it('summarizes milestone patches concisely', () => {
    const bullets = summarizeMilestonePatch({
      title: 'v2.0 发布',
      goal: '核心目标与验收',
      targetDate: '2026-12-20',
      progressOverride: null,
      suggestedSpecs: [{ title: 'A' }, { title: 'B' }, { title: 'C' }]
    })

    expect(bullets).toEqual([
      '更新标题为「v2.0 发布」',
      '更新目标说明与验收标准',
      '建议排期 2026-12-20',
      '恢复进度为自动计算',
      '附带 3 项候选规范需求'
    ])
  })

  it('summarizes spec patches concisely', () => {
    const bullets = summarizeSpecPatch({
      stage: 'testing',
      specMd: '# Spec',
      planMd: '- [ ] Task',
      testMd: '# Test',
      summaryNote: '完善边界用例'
    })

    expect(bullets).toEqual([
      '调整阶段为「测试」',
      '更新规格说明（Spec）',
      '更新实施计划（Plan）',
      '更新测试验收（Test）',
      '变更说明：完善边界用例'
    ])
  })

  it('summarizes bot patches concisely', () => {
    const bullets = summarizeBotPatch({
      name: '值班守门员',
      avatarEmoji: '🛡️',
      roleTemplate: 'qa_gatekeeper',
      personaMd: 'SOUL',
      autoReplyPolicy: 'confirm_sensitive',
      escalationKeywords: ['删表', '上线'],
      patrolIntervalMin: 0
    })

    expect(bullets).toEqual([
      '更新身份为「🛡️ 值班守门员」',
      '切换角色模板为「质量守门」',
      '更新人设规范（SOUL.md）',
      '调整回复策略为「敏感动作人工确认」',
      '配置 2 个敏感升级关键词',
      '巡检频率设为仅手动巡检'
    ])
  })

  it('summarizes role patches concisely', () => {
    const bullets = summarizeRolePatch({
      name: '研发负责人',
      assigneeType: 'human',
      responsibilitiesMd: '负责架构评审',
      stageGates: ['spec', 'plan']
    })

    expect(bullets).toEqual([
      '更新角色名称为「研发负责人」',
      '执行主体设为「真人负责」',
      '更新职责说明与交付规范',
      '配置门禁阶段：规格 / 实施'
    ])
  })
})
