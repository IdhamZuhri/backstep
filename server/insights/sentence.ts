import type { AlertRule, Metric } from '../types.ts'

export const periods = [[15, 'the last 15 minutes'], [60, 'the last hour'], [1440, 'the last 24 hours'], [10080, 'the last 7 days']] as const

/** The unit of the limit, and whether a high or a low number is bad. */
export const metrics: Record<Metric, { label: string; unit: '%' | 'seconds' | '$' | null; bad: 'low' | 'high' }> = {
  success: { label: 'Success is below', unit: '%', bad: 'low' },
  failed_check: { label: 'Failed checks are above', unit: '%', bad: 'high' },
  slow: { label: 'The slowest 5% take more than', unit: 'seconds', bad: 'high' },
  cost: { label: 'Cost is above', unit: '$', bad: 'high' },
  tool_errors: { label: 'Tool errors are above', unit: '%', bad: 'high' },
  new_problem: { label: 'A problem is new or came back', unit: null, bad: 'high' },
}

type Rule = Pick<AlertRule, 'agent' | 'metric' | 'check_id' | 'bound' | 'minutes'>

/** The rule in plain words. It never has text from a run in it, because notifications show it. */
export function sentenceOf({ agent, metric, check_id, bound, minutes }: Rule, checkName: string | null = null): string {
  const who = agent ?? 'all agents'
  const when = `in ${periods.find(([m]) => m === minutes)?.[1] ?? `the last ${minutes} minutes`}`
  switch (metric) {
    case 'success': return `Success of ${who} is below ${bound}% ${when}`
    case 'failed_check': return check_id ? `The check "${checkName ?? 'removed'}" fails in more than ${bound}% of the runs of ${who} ${when}` : `Failed checks of ${who} are above ${bound}% ${when}`
    case 'slow': return `The slowest 5% of the runs of ${who} take more than ${bound} seconds ${when}`
    case 'cost': return `The runs of ${who} cost more than $${bound.toFixed(2)} ${when}`
    case 'tool_errors': return `Tool errors of ${who} are above ${bound}% ${when}`
    case 'new_problem': return `A problem of ${who} is new or came back`
  }
}

const runs = (n: number) => `${n} run${n === 1 ? '' : 's'}`
const round = (value: number) => Math.round(value * 10) / 10
export function numberOf(metric: Metric, value: number, count: number, unknown = 0): string {
  if (metric === 'cost') return `$${value.toFixed(2)} in ${runs(count)}${unknown ? `. ${runs(unknown)} ${unknown === 1 ? 'has' : 'have'} no known price` : ''}`
  if (metric === 'slow') return `${round(value)} seconds, in ${runs(count)}`
  return `${metric === 'tool_errors' ? round(value) : Math.round(value)}% of ${metric === 'tool_errors' ? 'the calls in ' : ''}${runs(count)}`
}
