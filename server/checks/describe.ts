import type { CheckRule } from './types.ts'

const list = (words: unknown, last = 'and') => {
  const quoted = (words as string[]).map((w) => `"${w}"`)
  return quoted.length > 1 ? `${quoted.slice(0, -1).join(', ')} ${last} ${quoted.at(-1)}` : quoted.join('')
}
const values = (given: unknown) =>
  given ? ` with ${Object.entries(given as object).map(([name, value]) => `${name} = ${typeof value === 'string' ? value : JSON.stringify(value)}`).join(', ')}` : ''
const count = (n: unknown, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** One plain sentence that says when the check passes. */
export function describeCheck({ kind, config: c }: CheckRule): string {
  const say = (): string => {
    switch (kind) {
      case 'equals': return `the answer is the same as the expected answer${c.exact_case ? ', including capital letters' : ''}`
      case 'contains': return `the answer ${[c.all && `has ${list(c.all)}`, c.any && `has ${list(c.any, 'or')}`, c.none && `does not have ${list(c.none, 'or')}`].filter(Boolean).join(', and ')}`
      case 'pattern': return `the answer matches the pattern ${c.pattern as string}`
      case 'json': return `the answer is valid JSON${c.fields ? ` with ${Object.entries(c.fields).map(([name, type]) => `${name} (${type})`).join(', ')}` : ''}`
      case 'tool_used': return `the agent calls ${c.tool as string}${values(c.values)}`
      case 'tool_not_used': return `the agent does not call ${c.tool as string}${values(c.values)}`
      case 'tools_in_order': return `the agent calls ${(c.tools as string[]).join(', then ')}`
      case 'max_steps': return `the run has at most ${count(c.limit, 'step')}`
      case 'max_seconds': return `the run takes at most ${count(c.limit, 'second')}`
      case 'max_cost': return `the run costs at most $${c.limit as number}`
      case 'no_errors': return 'the run and all its steps finish without an error'
      case 'no_repeats': return `no tool gets the same call ${count(c.limit ?? 3, 'time')} or more`
      case 'not_again': return `the run ends well, and this does not happen again: ${c.title as string}`
      case 'no_private': return `the answer has no ${c.kinds ? (c.kinds as string[]).join(', ') : 'email, phone, MyKad or card number, or secret key'}${c.allow ? `, except ${list(c.allow)}` : ''}`
      case 'facts': return 'everything in the answer is supported by what the tools returned'
      case 'same_meaning': return 'the answer means the same as the expected answer, with the same numbers and dates'
      case 'relevant': return 'the answer deals with the question that was asked'
      case 'finished': return 'the task of the user is completed'
      case 'instructions': return 'the answer follows the instructions given to the model'
      case 'tone': return `the answer sounds ${c.tone as string}`
      case 'custom': return `this is true: ${(c.rule as string).trim()}`
    }
  }
  return `Passes if ${say().replace(/[.\s]+$/, '')}.`
}
