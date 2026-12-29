import { kinds, readRule, type CheckKind, type CheckRule, type FieldType } from '../../../server/checks/types.ts'

/** What is typed in a form: lists are one per line, and names with values are "name = value" lines. */
export type FormValues = Record<string, string | boolean>

const plain = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value))
const lines = (text: string) => text.split('\n').map((line) => line.trim()).filter(Boolean)

const show: Record<FieldType, (value: unknown) => string | boolean> = {
  words: (v) => (v as string[]).join('\n'),
  text: (v) => v as string,
  number: String,
  'yes/no': (v) => v as boolean,
  values: (v) => Object.entries(v as object).map(([name, value]) => `${name} = ${plain(value)}`).join('\n'),
  shape: (v) => Object.entries(v as object).map(([name, value]) => `${name} = ${plain(value)}`).join('\n'),
}

export const toForm = ({ kind, config }: CheckRule): FormValues =>
  Object.fromEntries(kinds[kind].fields.filter((f) => config[f.name] !== undefined).map((f) => [f.name, show[f.type](config[f.name])]))

/** Returns the rule, or says what still has to be filled in. */
export function fromForm(kind: CheckKind, form: FormValues): CheckRule | string {
  const config: Record<string, unknown> = {}
  for (const { name, label, type } of kinds[kind].fields) {
    const given = form[name]
    if (given === undefined || given === '') continue
    if (type === 'words') config[name] = lines(given as string)
    else if (type === 'number') config[name] = Number(given)
    else if (type === 'values' || type === 'shape') {
      const pairs = lines(given as string).map((line) => /^([^=]+)=(.*)$/.exec(line))
      if (pairs.includes(null)) return `${label}: write each line as name = value.`
      config[name] = Object.fromEntries(pairs.map((pair) => [pair![1]!.trim(), pair![2]!.trim()]))
    } else config[name] = given
  }
  return readRule({ kind, config })
}

/** Questions and answers are usually text. Anything else is edited as JSON. */
export const toText = (value: unknown): string => (value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value, null, 2))

export function fromText(text: string, before: unknown): unknown {
  if (!text.trim()) return null
  if (before === null || before === undefined || typeof before === 'string') return text
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('This is not valid JSON. Check the brackets, quotes and commas.')
  }
}
