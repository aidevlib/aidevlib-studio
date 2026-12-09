import { z } from 'zod'
import type {
  QuestionAnswer,
  QuestionAnswerSummaryEntry,
  QuestionField,
  QuestionOption
} from '../../types.js'

const OTHER_SUFFIXES = ['__other', '_custom', '_other'] as const
const OTHER_CHOICE = 'other'
const GENERIC_QUESTION_FORM_MESSAGE = /^The agent has (?:a question|\d+ questions)\.$/
const RECOMMENDED_SUFFIX_RE = /\s*(?:\(Recommended\)|（推荐）)\s*$/i

const choiceSchema = z
  .object({
    const: z.string(),
    title: z.string().optional(),
    description: z.string().optional()
  })
  .passthrough()

const propertySchema = z
  .object({
    type: z.enum(['string', 'boolean', 'array']),
    title: z.string().optional(),
    description: z.string().optional(),
    format: z.string().optional(),
    default: z.unknown().optional(),
    minLength: z.number().optional(),
    enum: z.array(z.string()).optional(),
    oneOf: z.array(choiceSchema).optional(),
    items: z
      .object({
        enum: z.array(z.string()).optional(),
        anyOf: z.array(choiceSchema).optional()
      })
      .passthrough()
      .optional()
  })
  .passthrough()

const formSchema = z.object({
  mode: z.literal('form'),
  message: z.string(),
  requestedSchema: z
    .object({
      properties: z.record(z.string(), propertySchema),
      required: z.array(z.string()).optional()
    })
    .passthrough()
})

type Property = z.infer<typeof propertySchema>
type Choice = { value: string; label: string; description?: string }

interface ParsedFieldMeta {
  key: string
  property: Property
  otherKey?: string
  hasOtherChoice: boolean
  choices?: Choice[]
  question: QuestionField
}

export interface ParsedAcpFormElicitation {
  title?: string
  questions: QuestionField[]
  formatReply: (answers: QuestionAnswer[] | null) => Record<string, unknown>
}

function choiceList(property: Property): Array<z.infer<typeof choiceSchema>> | undefined {
  if (property.type === 'boolean') return undefined
  return property.type === 'array' ? property.items?.anyOf : property.oneOf
}

function extractChoices(
  property: Property,
  hasOther: boolean,
  hasOtherChoice: boolean
): Choice[] | undefined | null {
  if (property.type === 'boolean') {
    return [
      { value: 'true', label: '是 (Yes)' },
      { value: 'false', label: '否 (No)' }
    ]
  }
  const listed = choiceList(property)
  const oneOf = hasOtherChoice
    ? listed?.filter((choice) => choice.const !== OTHER_CHOICE)
    : listed
  const values = property.type === 'array' ? property.items?.enum : property.enum
  const choices =
    oneOf?.map((choice) => ({
      value: choice.const,
      label: choice.title || choice.const,
      ...(choice.description ? { description: choice.description } : {})
    })) ?? values?.map((value) => ({ value, label: value }))

  if ((choices && choices.length === 0 && !hasOther) || (property.type === 'array' && !choices)) {
    return null
  }
  return choices
}

function cleanOptionLabel(rawLabel: string, isDefault: boolean): { label: string; recommended: boolean } {
  const hasSuffix = RECOMMENDED_SUFFIX_RE.test(rawLabel)
  const label = hasSuffix ? rawLabel.replace(RECOMMENDED_SUFFIX_RE, '').trim() || rawLabel : rawLabel
  return {
    label,
    recommended: isDefault || hasSuffix
  }
}

export function parseAcpFormElicitation(
  params: unknown,
  options?: { stripGenericMessage?: boolean }
): ParsedAcpFormElicitation | null {
  const parsed = formSchema.safeParse(params)
  if (!parsed.success) {
    return null
  }

  const rawMessage = parsed.data.message.trim()
  const message =
    options?.stripGenericMessage && GENERIC_QUESTION_FORM_MESSAGE.test(rawMessage)
      ? ''
      : rawMessage

  const properties = parsed.data.requestedSchema.properties
  const required = new Set(parsed.data.requestedSchema.required ?? [])

  const isTextCompanion = (candidate: string): boolean => {
    const other = properties[candidate]
    return (
      other?.type === 'string' &&
      !other.enum &&
      !other.oneOf &&
      other.format === undefined &&
      !required.has(candidate)
    )
  }

  const otherKeys = new Map<string, string>()
  const otherChoiceKeys = new Set<string>()

  for (const [key, property] of Object.entries(properties)) {
    if (
      choiceList(property)?.some((choice) => choice.const === OTHER_CHOICE) &&
      isTextCompanion(`${key}_other`)
    ) {
      otherKeys.set(key, `${key}_other`)
      otherChoiceKeys.add(key)
      continue
    }
    if (
      required.has(key) ||
      (property.type !== 'string' && property.type !== 'array') ||
      !(property.enum || property.oneOf || property.type === 'array')
    ) {
      continue
    }
    const companion = OTHER_SUFFIXES.map((suffix) => `${key}${suffix}`).find(isTextCompanion)
    if (companion) {
      otherKeys.set(key, companion)
    }
  }

  const companions = new Set(otherKeys.values())
  const keys = Object.keys(properties).filter((key) => !companions.has(key))
  if (keys.length === 0) {
    return null
  }

  const fields: ParsedFieldMeta[] = []

  for (let index = 0; index < keys.length; index++) {
    const key = keys[index]!
    const property = properties[key]!
    const otherKey = otherKeys.get(key)
    const hasOtherChoice = otherChoiceKeys.has(key)
    const choices = extractChoices(property, otherKey !== undefined, hasOtherChoice)
    if (choices === null) {
      return null
    }

    const id = `q${index + 1}`
    const ownText = [property.title?.trim(), property.description?.trim()].filter(
      (v): v is string => Boolean(v)
    )
    const shared = message && (index === 0 || ownText.length === 0) ? [message] : []
    const prompt = [...new Set([...shared, ...ownText])].join('\n\n') || key
    const isRequired = required.has(key)

    const questionOptions: QuestionOption[] = (choices ?? []).map((choice, choiceIndex) => {
      const cleaned = cleanOptionLabel(choice.label, choice.value === property.default)
      return {
        id: `o${choiceIndex + 1}`,
        label: cleaned.label,
        ...(choice.description ? { description: choice.description } : {}),
        ...(cleaned.recommended ? { recommended: true } : {})
      }
    })

    const isPureText = !choices
    const allowEmpty = isPureText
      ? !(isRequired && (property.minLength ?? 0) >= 1)
      : undefined

    const question: QuestionField = {
      id,
      ...(property.title?.trim() ? { header: property.title.trim() } : {}),
      prompt,
      multiSelect: property.type === 'array',
      options: questionOptions,
      ...(isPureText || otherKey !== undefined ? { allowOther: true } : {}),
      ...(isRequired ? { required: true } : { required: false }),
      ...(isPureText && property.description?.trim()
        ? { placeholder: property.description.trim() }
        : {}),
      ...(allowEmpty !== undefined ? { allowEmpty } : {}),
      ...(isPureText && typeof property.default === 'string'
        ? { defaultValue: property.default }
        : {})
    }

    fields.push({
      key,
      property,
      otherKey,
      hasOtherChoice,
      choices,
      question
    })
  }

  const questions = fields.map((f) => f.question)

  const formatReply = (answers: QuestionAnswer[] | null): Record<string, unknown> => {
    if (answers === null) {
      return { action: 'cancel' }
    }

    const content: Record<string, string | boolean | string[]> = {}
    for (const field of fields) {
      const answer = answers.find((entry) => entry.questionId === field.question.id)
      if (!answer) {
        continue
      }
      const trimmedOther = answer.otherText?.trim() ?? ''
      const hasSelections = answer.optionIds.length > 0
      const hasText = field.question.allowEmpty === true ? answer.otherText !== undefined : trimmedOther.length > 0

      if (!hasSelections && !hasText) {
        continue
      }

      if (!field.choices) {
        content[field.key] = answer.otherText ?? ''
        continue
      }

      const values = answer.optionIds
        .map((optionId) => {
          const idx = field.question.options.findIndex((opt) => opt.id === optionId)
          return idx >= 0 ? field.choices![idx]?.value : undefined
        })
        .filter((v): v is string => v !== undefined)

      if (field.hasOtherChoice && trimmedOther.length > 0) {
        values.push(OTHER_CHOICE)
      }

      if (field.question.multiSelect) {
        content[field.key] = values
      } else if (values[0] !== undefined) {
        content[field.key] =
          field.property.type === 'boolean' ? values[0] === 'true' : values[0]
      }

      if (field.otherKey && trimmedOther.length > 0) {
        content[field.otherKey] = trimmedOther
      }
    }

    return { action: 'accept', content }
  }

  return {
    ...(message ? { title: message } : {}),
    questions,
    formatReply
  }
}

export function summarizeQuestionAnswers(
  questions: readonly QuestionField[],
  answers: readonly QuestionAnswer[]
): QuestionAnswerSummaryEntry[] {
  const byId = new Map(answers.map((a) => [a.questionId, a]))
  return questions.map((question) => {
    const answer = byId.get(question.id)
    if (!answer) {
      return { prompt: question.header || question.prompt, answerText: '已跳过' }
    }
    const selectedLabels = answer.optionIds
      .map((id) => question.options.find((opt) => opt.id === id)?.label)
      .filter((label): label is string => Boolean(label))
    const other = answer.otherText?.trim()
    const parts = [...selectedLabels, ...(other ? [other] : [])]
    return {
      prompt: question.header || question.prompt,
      answerText: parts.length > 0 ? parts.join('、') : '已跳过'
    }
  })
}
