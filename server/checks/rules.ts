import { isDeepStrictEqual } from 'node:util'
import vm from 'node:vm'
import type { RunRow, StepNode } from '../types.ts'
import { findPrivate } from './private.ts'
import type { Check, CheckKind, Outcome, PrivateKind, Verdict } from './types.ts'

const PATTERN_MS = 200

/** Every step in the order it is shown. */
export function allSteps(tree: StepNode[]): StepNode[] {
  const list: StepNode[] = []
  const waiting = [...tree].reverse()
  for (let step = waiting.pop(); step; step = waiting.pop()) {
    list.push(step)
    for (let i = step.children.length - 1; i >= 0; i--) waiting.push(step.children[i]!)
  }
  return list
}

export const toText = (value: unknown): string => (value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value))
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function readJsonText(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return undefined
  }
}

/** The same value with its names in a fixed order, so equal calls look equal. */
/** The same content always gives the same text, whatever the order of its fields. */
export const sorted = (value: unknown): unknown =>
  Array.isArray(value) ? value.map(sorted) : isObject(value) ? Object.fromEntries(Object.keys(value).sort().map((k) => [k, sorted(value[k])])) : value

const short = (text: string, max = 200) => (text.length > max ? `${text.slice(0, max)}...` : text)

const typeOf = (value: unknown) =>
  typeof value === 'string' ? 'text' : typeof value === 'number' ? 'number' : typeof value === 'boolean' ? 'true/false' : Array.isArray(value) ? 'list' : isObject(value) ? 'object' : 'empty'

const needsSteps = new Set<CheckKind>(['tool_used', 'tool_not_used', 'tools_in_order', 'no_repeats', 'max_steps'])

/** Judges a run without AI. `expected` is null when the example has no expected answer. */
export function runRule(check: Check, run: RunRow, tree: StepNode[], expected: unknown): Outcome {
  const { config: c } = check
  const result = (verdict: Verdict, reason: string): Outcome => ({ verdict, reason, judged_by: 'rule' })
  const decide = (ok: boolean, good: string, bad: string) => result(ok ? 'pass' : 'fail', ok ? good : bad)
  const steps = allSteps(tree)
  const tools = steps.filter((s) => s.type === 'tool' || s.type === 'search')
  const answer = toText(run.output)
  const atMost = (value: number, unit: string) => decide(value <= (c.limit as number), `${value} ${unit}, limit ${c.limit}`, `${value} ${unit}, but the limit is ${c.limit}`)

  // The kits always send at least one step, so none at all means that nobody knows what the agent did.
  if (run.step_count === 0 && needsSteps.has(check.kind)) return result('not_judged', 'No steps arrived from the agent, so this cannot be checked. Use the kit in your agent to send them.')

  switch (check.kind) {
    case 'equals': {
      if (expected === null || expected === undefined) return result('not_judged', 'This example has no expected answer.')
      const plain = (value: unknown) => (c.exact_case ? toText(value).trim() : toText(value).trim().toLowerCase())
      const [given, wanted] = [readJsonText(run.output), readJsonText(expected)]
      const same = plain(run.output) === plain(expected) || (given !== undefined && given !== null && isDeepStrictEqual(sorted(given), sorted(wanted)))
      return decide(same, 'Same as the expected answer', `The answer is "${short(answer)}"`)
    }
    case 'contains': {
      if (!answer.trim()) return result('fail', 'The answer is empty')
      const text = answer.toLowerCase()
      const has = (word: string) => text.includes(word.toLowerCase())
      const quote = (words: string[]) => words.map((w) => `"${w}"`).join(', ')
      const missing = ((c.all ?? []) as string[]).filter((w) => !has(w))
      const banned = ((c.none ?? []) as string[]).filter(has)
      const any = (c.any ?? []) as string[]
      const problems = [
        missing.length && `Missing ${quote(missing)}`, any.length && !any.some(has) && `Has none of ${quote(any)}`, banned.length && `Has ${quote(banned)}`,
      ].filter(Boolean)
      return decide(!problems.length, 'The words are as expected', problems.join('. '))
    }
    case 'pattern':
      try {
        // A bad pattern can run almost forever, so it gets a time limit.
        const found = vm.runInNewContext('new RegExp(pattern, flags).test(text)', { pattern: c.pattern, flags: c.flags ?? '', text: answer }, { timeout: PATTERN_MS }) as boolean
        return decide(found, 'The pattern was found', 'The pattern was not found')
      } catch {
        return result('not_judged', 'The pattern took too long on this answer. Make it simpler.')
      }
    case 'json': {
      const value = readJsonText(run.output)
      if (value === undefined || value === null) return result('fail', 'The answer is not valid JSON')
      const wrong = Object.entries((c.fields ?? {}) as Record<string, string>).flatMap(([name, type]) => {
        if (!isObject(value) || !Object.hasOwn(value, name)) return [`${name} is missing`]
        return typeOf(value[name]) === type ? [] : [`${name} is ${typeOf(value[name])}, not ${type}`]
      })
      return decide(!wrong.length, 'Valid JSON', wrong.join(', '))
    }
    case 'tool_used':
    case 'tool_not_used': {
      const wanted = Object.entries((c.values ?? {}) as Record<string, unknown>)
      const matches = (input: unknown) => {
        const given = readJsonText(input)
        return wanted.every(([name, value]) => isObject(given) && (isDeepStrictEqual(given[name], value) || toText(given[name]) === toText(value)))
      }
      const named = tools.filter((s) => s.name === c.tool)
      const used = named.some((s) => !wanted.length || matches(s.input))
      const names = [...new Set(tools.map((s) => s.name))].join(', ')
      if (check.kind === 'tool_not_used') return decide(!used, `${c.tool} was not called${named.length ? ' with these values' : ''}`, `${c.tool} was called`)
      return decide(used, `${c.tool} was called`, named.length ? `${c.tool} was called with ${short(toText(named[0]!.input))}` : `${c.tool} was not called. Tools used: ${names || 'none'}`)
    }
    case 'tools_in_order': {
      const wanted = c.tools as string[]
      let next = 0
      for (const step of tools) if (step.name === wanted[next]) next++
      return decide(next === wanted.length, 'Called in this order', `${wanted[next]} was not called${next ? ` after ${wanted[next - 1]}` : ''}. Order: ${tools.map((s) => s.name).join(', ') || 'no tools'}`)
    }
    case 'max_steps':
      return atMost(run.step_count, 'steps')
    case 'max_seconds':
      return run.end_us === null ? result('not_judged', 'The run has no end time.') : atMost(Math.round((run.end_us - run.start_us) / 10_000) / 100, 'seconds')
    case 'max_cost':
      if (run.cost === null && (run.tokens_in || run.tokens_out)) return result('not_judged', 'The price of the model is not known. Add it in Settings.')
      return atMost(run.cost ?? 0, 'dollars')
    case 'no_errors': {
      const broken = steps.find((s) => s.status === 'error' && !s.children.some((child) => child.status === 'error'))
      if (broken) return result('fail', short(`${broken.name}: ${broken.error ?? 'failed'}`))
      return decide(run.status === 'ok', 'No errors', short(run.error ?? 'The run did not finish'))
    }
    case 'no_repeats': {
      const seen = new Map<string, number>()
      for (const step of tools) {
        const call = JSON.stringify([step.name, sorted(step.input)])
        seen.set(call, (seen.get(call) ?? 0) + 1)
      }
      const [call, times] = [...seen].reduce((most, entry) => (entry[1] > most[1] ? entry : most), ['[""]', 0])
      return decide(times < ((c.limit as number | undefined) ?? 3), 'No repeated calls', `${(JSON.parse(call) as string[])[0]} was called ${times} times with the same input`)
    }
    case 'no_private': {
      const found = findPrivate(answer, c.kinds as PrivateKind[] | undefined, c.allow as string[] | undefined)
      return decide(!found.length, 'No private data found', `Found ${found.slice(0, 5).map((f) => `${f.kind} ${f.shown}`).join(', ')}`)
    }
    default:
      throw new Error(`${check.kind} is not a rule check`)
  }
}
