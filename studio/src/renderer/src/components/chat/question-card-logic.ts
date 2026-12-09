import type {
  QuestionAnswer,
  QuestionAnswerSummaryEntry,
  QuestionField,
  QuestionOption,
  QuestionRequestMeta
} from '@aidevlib/agent-chat-engine'

export interface QuestionDraftStep {
  optionIds: string[]
  otherText: string
}

const RECOMMENDED_LABEL_RE = /\s*(?:\(Recommended\)|（推荐）)\s*$/i

export function parseOptionDisplay(option: Pick<QuestionOption, 'label' | 'recommended'>): {
  label: string
  recommended: boolean
} {
  const hasSuffix = RECOMMENDED_LABEL_RE.test(option.label)
  const label = hasSuffix
    ? option.label.replace(RECOMMENDED_LABEL_RE, '').trim() || option.label
    : option.label
  return {
    label,
    recommended: option.recommended === true || hasSuffix
  }
}

export function createInitialQuestionDrafts(
  questions: readonly QuestionField[]
): QuestionDraftStep[] {
  return questions.map((q) => ({
    optionIds: [],
    otherText: q.defaultValue ?? ''
  }))
}

export function isQuestionStepAnswered(
  field: QuestionField,
  draft: QuestionDraftStep | undefined
): boolean {
  if (!draft) return false
  const hasText = draft.otherText.trim().length > 0
  if (field.options.length === 0) {
    return field.allowEmpty === true || hasText
  }
  return draft.optionIds.length > 0 || (field.allowOther === true && hasText)
}

export function canSubmitQuestionForm(
  questions: readonly QuestionField[],
  drafts: readonly QuestionDraftStep[]
): boolean {
  if (questions.length === 0) return false
  for (let i = 0; i < questions.length; i++) {
    const q = questions[i]!
    if (q.required === true && !isQuestionStepAnswered(q, drafts[i])) {
      return false
    }
  }
  return questions.some((q, i) => isQuestionStepAnswered(q, drafts[i]))
}

export function buildQuestionAnswers(
  questions: readonly QuestionField[],
  drafts: readonly QuestionDraftStep[]
): QuestionAnswer[] {
  return questions.map((q, i) => {
    const draft = drafts[i] ?? { optionIds: [], otherText: '' }
    const otherText = draft.otherText.trim()
    return {
      questionId: q.id,
      optionIds: [...draft.optionIds],
      ...(otherText.length > 0 ? { otherText } : {})
    }
  })
}

export function formatQuestionReceiptLines(
  meta: Partial<QuestionRequestMeta>
): QuestionAnswerSummaryEntry[] {
  if (Array.isArray(meta.answerSummary) && meta.answerSummary.length > 0) {
    return meta.answerSummary
  }
  const questions = Array.isArray(meta.questions) ? meta.questions : []
  const answers = Array.isArray(meta.answers) ? meta.answers : []
  const byId = new Map(answers.map((a) => [a.questionId, a]))
  return questions.map((q) => {
    const ans = byId.get(q.id)
    if (!ans) {
      return { prompt: q.header || q.prompt, answerText: '已跳过' }
    }
    const labels = ans.optionIds
      .map((id) => q.options.find((opt) => opt.id === id))
      .filter((opt): opt is QuestionOption => Boolean(opt))
      .map((opt) => parseOptionDisplay(opt).label)
    const other = ans.otherText?.trim()
    const parts = [...labels, ...(other ? [other] : [])]
    return {
      prompt: q.header || q.prompt,
      answerText: parts.length > 0 ? parts.join('、') : '已跳过'
    }
  })
}
