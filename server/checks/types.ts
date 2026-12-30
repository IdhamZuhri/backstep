/** What a check is, and which settings each kind has. Shared with the screens, so it must not import anything from Node. */
export type Verdict = 'pass' | 'fail' | 'unsure' | 'not_judged'

export interface Outcome {
  verdict: Verdict
  reason: string
  score?: number | null
  judged_by: 'rule' | 'ai'
}

export type FieldType = 'words' | 'text' | 'number' | 'yes/no' | 'values' | 'shape'
export interface Field {
  name: string
  label: string
  type: FieldType
  required?: boolean
  hint?: string
}

const field = (name: string, label: string, type: FieldType, more: Partial<Field> = {}): Field => ({ name, label, type, ...more })
const limit = (label: string, hint?: string) => [field('limit', label, 'number', { required: true, ...(hint ? { hint } : {}) })]

const kindList = {
  equals: { label: 'Same as the expected answer', by: 'rule', fields: [field('exact_case', 'Capital letters must match', 'yes/no')] },
  contains: {
    label: 'Contains words', by: 'rule',
    fields: [
      field('any', 'At least one of these', 'words'), field('all', 'All of these', 'words'), field('none', 'None of these', 'words'),
    ],
  },
  pattern: { label: 'Matches a pattern', by: 'rule', fields: [field('pattern', 'Pattern', 'text', { required: true, hint: 'A regular expression' }), field('flags', 'Flags', 'text', { hint: 'For example i to ignore capital letters' })] },
  json: { label: 'Valid JSON', by: 'rule', fields: [field('fields', 'Fields it must have', 'shape')] },
  tool_used: { label: 'Uses a tool', by: 'rule', fields: [field('tool', 'Tool', 'text', { required: true }), field('values', 'With these values', 'values')] },
  tool_not_used: { label: 'Does not use a tool', by: 'rule', fields: [field('tool', 'Tool', 'text', { required: true }), field('values', 'With these values', 'values')] },
  tools_in_order: { label: 'Uses tools in order', by: 'rule', fields: [field('tools', 'Tools, first to last', 'words', { required: true })] },
  max_steps: { label: 'Number of steps', by: 'rule', fields: limit('At most this many steps') },
  max_seconds: { label: 'Speed', by: 'rule', fields: limit('At most this many seconds') },
  max_cost: { label: 'Cost', by: 'rule', fields: limit('At most this much, in dollars') },
  no_errors: { label: 'No errors', by: 'rule', fields: [] },
  no_repeats: { label: 'No repeated tool calls', by: 'rule', fields: [field('limit', 'Same call this many times is a fail', 'number', { hint: '3 if left empty' })] },
  // Made by a retest of a problem, and not offered in the form.
  not_again: { label: 'The problem is gone', by: 'rule', fields: [field('signature', 'Problem', 'text', { required: true }), field('title', 'Name of the problem', 'text', { required: true })] },
  no_private: {
    label: 'No private data', by: 'rule',
    fields: [field('kinds', 'Look for', 'words', { hint: 'email, phone, mykad, card, key. All of them if left empty' }), field('allow', 'Allowed text', 'words', { hint: 'For example your shop email' })],
  },
  facts: { label: 'Sticks to the facts', by: 'ai', fields: [] },
  same_meaning: { label: 'Same meaning as the expected answer', by: 'ai', fields: [] },
  relevant: { label: 'Answers the question', by: 'ai', fields: [] },
  finished: { label: 'Finishes the task', by: 'ai', fields: [] },
  instructions: { label: 'Follows its instructions', by: 'ai', fields: [] },
  tone: { label: 'Tone', by: 'ai', fields: [field('tone', 'How it should sound', 'text', { required: true, hint: 'For example: friendly and short' })] },
  custom: { label: 'Your own rule', by: 'ai', fields: [field('rule', 'It passes when', 'text', { required: true, hint: 'In English or Malay' })] },
} satisfies Record<string, { label: string; by: 'rule' | 'ai'; fields: Field[] }>

export type CheckKind = keyof typeof kindList
export const kinds: Record<CheckKind, { label: string; by: 'rule' | 'ai'; fields: Field[] }> = kindList

export type CheckConfig = Record<string, unknown>
export interface CheckRule {
  kind: CheckKind
  config: CheckConfig
}
export interface Check extends CheckRule {
  id: string
  version: number
  name: string
}

export const privateKinds = ['email', 'phone', 'mykad', 'card', 'key'] as const
export type PrivateKind = (typeof privateKinds)[number]
export const shapeTypes = ['text', 'number', 'true/false', 'list', 'object'] as const

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isText = (value: unknown): value is string => typeof value === 'string'
const empty = (value: unknown) =>
  value === undefined || value === null || value === '' || value === false || (Array.isArray(value) && !value.length) || (isObject(value) && !Object.keys(value).length)

const problems: Record<FieldType, (value: unknown) => string | null> = {
  words: (v) => (Array.isArray(v) && v.length <= 200 && v.every((x) => isText(x) && x.trim() !== '') ? null : 'must be a list of words'),
  text: (v) => (isText(v) && v.length <= 10_000 ? null : 'must be text'),
  number: (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? null : 'must be a number, 0 or more'),
  'yes/no': (v) => (typeof v === 'boolean' ? null : 'must be yes or no'),
  values: (v) => (isObject(v) ? null : 'must be a list of names and values'),
  shape: (v) => (isObject(v) && Object.values(v).every((t) => shapeTypes.includes(t as never)) ? null : `must give each field one of: ${shapeTypes.join(', ')}`),
}

/** Returns the rule with only its known settings, or says in plain words what is wrong with it. */
export function readRule(value: unknown): CheckRule | string {
  const { kind, config = {} } = isObject(value) ? value : {}
  if (!isText(kind) || !Object.hasOwn(kinds, kind)) return 'This kind of check is not known.'
  if (!isObject(config)) return 'The settings of the check are not valid.'
  const { fields, label } = kinds[kind as CheckKind]
  const clean: CheckConfig = {}
  for (const { name, label: shown, type, required } of fields) {
    const given = config[name]
    if (empty(given)) {
      if (required) return `${label}: fill in "${shown}".`
      continue
    }
    const problem = problems[type](given)
    if (problem) return `${label}: "${shown}" ${problem}.`
    clean[name] = given
  }
  if (kind === 'contains' && !Object.keys(clean).length) return 'Contains words: add at least one word.'
  if (kind === 'no_private' && ((clean.kinds ?? []) as string[]).some((k) => !privateKinds.includes(k as PrivateKind))) {
    return `No private data: "Look for" can be ${privateKinds.join(', ')}.`
  }
  if (kind === 'pattern') {
    try {
      new RegExp(clean.pattern as string, clean.flags as string | undefined)
    } catch {
      return 'Matches a pattern: the pattern or its flags are not valid.'
    }
  }
  return { kind: kind as CheckKind, config: clean }
}
