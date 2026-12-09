import { describe, expect, it } from 'vitest'
import {
  parseAcpFormElicitation,
  summarizeQuestionAnswers
} from '../adapters/acp/acp-form-elicitation.js'

describe('parseAcpFormElicitation', () => {
  it('parses Antigravity multi-question form with generic message stripping, recommended default, and *_other companion', () => {
    const parsed = parseAcpFormElicitation(
      {
        mode: 'form',
        message: 'The agent has 2 questions.',
        requestedSchema: {
          type: 'object',
          properties: {
            mode: {
              type: 'string',
              title: '具体希望本会话采用哪种处理方式？',
              default: 'plan_first',
              oneOf: [
                {
                  const: 'plan_first',
                  title: '先切换为主控端 (Recommended)',
                  description: '修订三份计划并重跑 --freeze'
                },
                {
                  const: 'all_in_one',
                  title: '本会话一并完成'
                }
              ]
            },
            mode_other: {
              type: 'string'
            },
            checks: {
              type: 'array',
              title: '选择需要执行的检查项',
              items: {
                enum: ['typecheck', 'lint', 'test']
              }
            }
          }
        }
      },
      { stripGenericMessage: true }
    )

    expect(parsed).not.toBeNull()
    expect(parsed!.title).toBeUndefined()
    expect(parsed!.questions).toHaveLength(2)

    const [q1, q2] = parsed!.questions
    expect(q1).toMatchObject({
      id: 'q1',
      header: '具体希望本会话采用哪种处理方式？',
      prompt: '具体希望本会话采用哪种处理方式？',
      multiSelect: false,
      allowOther: true,
      required: false,
      options: [
        {
          id: 'o1',
          label: '先切换为主控端',
          description: '修订三份计划并重跑 --freeze',
          recommended: true
        },
        {
          id: 'o2',
          label: '本会话一并完成'
        }
      ]
    })

    expect(q2).toMatchObject({
      id: 'q2',
      header: '选择需要执行的检查项',
      multiSelect: true,
      required: false,
      options: [
        { id: 'o1', label: 'typecheck' },
        { id: 'o2', label: 'lint' },
        { id: 'o3', label: 'test' }
      ]
    })

    const reply = parsed!.formatReply([
      { questionId: 'q1', optionIds: ['o2'], otherText: '先只做第一阶段' },
      { questionId: 'q2', optionIds: ['o1', 'o3'] }
    ])
    expect(reply).toEqual({
      action: 'accept',
      content: {
        mode: 'all_in_one',
        mode_other: '先只做第一阶段',
        checks: ['typecheck', 'test']
      }
    })

    expect(parsed!.formatReply(null)).toEqual({ action: 'cancel' })
  })

  it('handles boolean, pure text, const="other" companion, and skipped optional fields', () => {
    const parsed = parseAcpFormElicitation({
      mode: 'form',
      message: '确认补充信息',
      requestedSchema: {
        properties: {
          confirm: {
            type: 'boolean',
            title: '是否继续执行？'
          },
          framework: {
            type: 'string',
            title: '测试框架',
            oneOf: [
              { const: 'vitest', title: 'Vitest' },
              { const: 'other', title: 'Other' }
            ]
          },
          framework_other: {
            type: 'string'
          },
          notes: {
            type: 'string',
            title: '备注说明',
            description: '可选填写'
          }
        },
        required: ['confirm', 'framework']
      }
    })

    expect(parsed).not.toBeNull()
    expect(parsed!.title).toBe('确认补充信息')
    expect(parsed!.questions).toHaveLength(3)
    expect(parsed!.questions[1]!.options).toEqual([{ id: 'o1', label: 'Vitest' }])
    expect(parsed!.questions[1]!.allowOther).toBe(true)
    expect(parsed!.questions[2]!.options).toEqual([])
    expect(parsed!.questions[2]!.allowEmpty).toBe(true)

    const reply = parsed!.formatReply([
      { questionId: 'q1', optionIds: ['o1'] },
      { questionId: 'q2', optionIds: [], otherText: 'node:test' },
      { questionId: 'q3', optionIds: [] }
    ])

    expect(reply).toEqual({
      action: 'accept',
      content: {
        confirm: true,
        framework: 'other',
        framework_other: 'node:test'
      }
    })

    const summary = summarizeQuestionAnswers(parsed!.questions, [
      { questionId: 'q1', optionIds: ['o1'] },
      { questionId: 'q2', optionIds: [], otherText: 'node:test' },
      { questionId: 'q3', optionIds: [] }
    ])
    expect(summary).toEqual([
      { prompt: '是否继续执行？', answerText: '是 (Yes)' },
      { prompt: '测试框架', answerText: 'node:test' },
      { prompt: '备注说明', answerText: '已跳过' }
    ])
  })
})
