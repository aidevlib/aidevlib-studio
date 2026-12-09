import { describe, expect, it } from 'vitest'
import type { QuestionField } from '@aidevlib/agent-chat-engine'
import {
  buildQuestionAnswers,
  canSubmitQuestionForm,
  createInitialQuestionDrafts,
  formatQuestionReceiptLines,
  isQuestionStepAnswered,
  parseOptionDisplay
} from '../question-card-logic'

describe('question-card-logic', () => {
  it('parses recommended suffixes cleanly without duplicating badges', () => {
    expect(parseOptionDisplay({ label: '先切换为主控端 (Recommended)' })).toEqual({
      label: '先切换为主控端',
      recommended: true
    })
    expect(parseOptionDisplay({ label: '全量采用推荐方案', recommended: true })).toEqual({
      label: '全量采用推荐方案',
      recommended: true
    })
    expect(parseOptionDisplay({ label: '其他方案（推荐）' })).toEqual({
      label: '其他方案',
      recommended: true
    })
  })

  it('validates required vs skippable steps and builds structured answers', () => {
    const questions: QuestionField[] = [
      {
        id: 'q1',
        header: '模式',
        prompt: '采用哪种模式？',
        multiSelect: false,
        required: true,
        allowOther: true,
        options: [
          { id: 'o1', label: '主控模式', recommended: true },
          { id: 'o2', label: '全栈模式' }
        ]
      },
      {
        id: 'q2',
        header: '检查项',
        prompt: '附加检查',
        multiSelect: true,
        required: false,
        options: [
          { id: 'o1', label: 'typecheck' },
          { id: 'o2', label: 'lint' }
        ]
      }
    ]

    const drafts = createInitialQuestionDrafts(questions)
    expect(canSubmitQuestionForm(questions, drafts)).toBe(false)

    // Answering only optional q2 is not enough because q1 is required
    drafts[1] = { optionIds: ['o1'], otherText: '' }
    expect(isQuestionStepAnswered(questions[1]!, drafts[1])).toBe(true)
    expect(canSubmitQuestionForm(questions, drafts)).toBe(false)

    // Answering q1 with custom text makes form submittable
    drafts[0] = { optionIds: [], otherText: '  先做阶段一  ' }
    expect(canSubmitQuestionForm(questions, drafts)).toBe(true)

    const built = buildQuestionAnswers(questions, drafts)
    expect(built).toEqual([
      { questionId: 'q1', optionIds: [], otherText: '先做阶段一' },
      { questionId: 'q2', optionIds: ['o1'] }
    ])

    expect(
      formatQuestionReceiptLines({
        questions,
        answers: built
      })
    ).toEqual([
      { prompt: '模式', answerText: '先做阶段一' },
      { prompt: '检查项', answerText: 'typecheck' }
    ])
  })
})
