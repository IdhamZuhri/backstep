import type { RunBatch, RunIn, StepIn } from '../types.ts'

export interface Rejected {
  index: number
  kind: 'run' | 'step'
  reason: string
}

/** The request as a whole cannot be used. The message is safe to show. */
export class InputError extends Error {}

type Fields = Record<string, unknown>
type Check = (value: unknown) => string | null

const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)

const text: Check = (v) => (typeof v === 'string' ? null : 'must be text')
/** One run can use many prompts, so this needs more room than an id. */
const promptList: Check = (v) => (typeof v !== 'string' ? 'must be text' : v.length > 2000 ? 'must be 2000 characters or fewer' : null)
const id: Check = (v) => (typeof v !== 'string' ? 'must be text' : v.length > 200 ? 'must be 200 characters or fewer' : null)
const time: Check = (v) => (Number.isSafeInteger(v) && (v as number) >= 0 ? null : 'must be a whole number of microseconds')
const count: Check = (v) => (Number.isSafeInteger(v) && (v as number) >= 0 ? null : 'must be a whole number, 0 or more')
const amount: Check = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? null : 'must be a number, 0 or more')
const object: Check = (v) => (isObject(v) ? null : 'must be an object')
const texts: Check = (v) => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? null : 'must be a list of text')
const oneOf = (...allowed: string[]): Check => (v) => (allowed.includes(v as string) ? null : `must be one of: ${allowed.join(', ')}`)
const flag: Check = (v) => (typeof v === 'boolean' ? null : 'must be true or false')
const any: Check = () => null

const status = oneOf('running', 'ok', 'error')

const runFields: Record<string, Check> = {
  id, agent: id, version: id, conversation_id: id, name: text, status, start_us: time, end_us: time, input: any, output: any,
  error: text, source: oneOf('live', 'test', 'attack'), prompt_version: promptList, tags: texts, guess: flag,
}
const stepFields: Record<string, Check> = {
  id, run_id: id, parent_id: id, name: text, type: oneOf('agent', 'model', 'tool', 'search', 'other'), status, start_us: time,
  end_us: time, input: any, output: any, error: text, model: text, provider: text, tokens_in: count, tokens_out: count, cost: amount,
  attributes: object, truncated: flag,
}

/** Returns the known fields, or the reason the item cannot be used. */
function pick(item: unknown, fields: Record<string, Check>, required: string[]): Fields | string {
  if (!isObject(item)) return 'must be an object'
  for (const name of required) if (item[name] === undefined || item[name] === null || item[name] === '') return `${name} is required`
  const result: Fields = {}
  for (const [name, check] of Object.entries(fields)) {
    const value = item[name]
    if (value === undefined || value === null) continue
    const problem = check(value)
    if (problem) return `${name} ${problem}`
    result[name] = value
  }
  return result
}

export function parseNative(body: unknown): { batch: RunBatch; rejected: Rejected[] } {
  const { runs = [], steps = [] } = isObject(body) ? body : { runs: null }
  if (!Array.isArray(runs) || !Array.isArray(steps)) throw new InputError('Send an object with lists named runs and steps.')

  const batch: RunBatch = { runs: [], steps: [] }
  const rejected: Rejected[] = []
  runs.forEach((item, index) => {
    const found = pick(item, runFields, ['id', 'agent', 'status', 'start_us'])
    if (typeof found === 'string') rejected.push({ index, kind: 'run', reason: found })
    else batch.runs.push(found as unknown as RunIn)
  })
  steps.forEach((item, index) => {
    const found = pick(item, stepFields, ['id', 'run_id', 'name', 'status', 'start_us'])
    if (typeof found === 'string') rejected.push({ index, kind: 'step', reason: found })
    else batch.steps.push({ type: 'other', ...found } as unknown as StepIn)
  })
  return { batch, rejected }
}
