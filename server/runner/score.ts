import type { ComparedExample, Comparison, ExampleScore, ExperimentItem, Score } from '../types.ts'

type Scored = Pick<ExperimentItem, 'example_id' | 'verdict'> & Partial<Pick<ExperimentItem, 'ms' | 'tokens' | 'cost'>>

function group<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const name = key(item)
    const found = groups.get(name)
    if (found) found.push(item)
    else groups.set(name, [item])
  }
  return groups
}

function scoreExample(id: string, items: Scored[]): ExampleScore {
  const passes = items.filter((i) => i.verdict === 'pass').length
  const decided = passes + items.filter((i) => i.verdict === 'fail').length
  return { id, passes, decided, state: !decided ? 'unsure' : passes === decided ? 'pass' : passes === 0 ? 'fail' : 'unstable' }
}

/** The range that holds the real pass rate 95 times out of 100 (Wilson), for this number of examples. */
function range(rate: number, n: number): [number, number] {
  const z = 1.96
  const middle = (rate + (z * z) / (2 * n)) / (1 + (z * z) / n)
  const half = (z * Math.sqrt((rate * (1 - rate)) / n + (z * z) / (4 * n * n))) / (1 + (z * z) / n)
  return [Math.max(0, middle - half), Math.min(1, middle + half)]
}

const known = (values: (number | null | undefined)[]) => values.filter((v): v is number => typeof v === 'number')
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)

/** Items that did not finish are left out. */
export function score(items: Scored[]): Score {
  const done = items.filter((i) => i.verdict !== null)
  const examples = [...group(done, (i) => i.example_id)].map(([id, list]) => scoreExample(id, list))
  const decided = examples.filter((e) => e.decided > 0)
  const rate = decided.length ? sum(decided.map((e) => e.passes / e.decided)) / decided.length : null
  const [low, high] = rate === null ? [null, null] : range(rate, decided.length)
  const count = (state: ExampleScore['state']) => examples.filter((e) => e.state === state).length
  const times = known(done.map((i) => i.ms)).sort((a, b) => a - b)
  const tokens = known(done.map((i) => i.tokens))
  const costs = known(done.map((i) => i.cost))
  return {
    passed: count('pass'), failed: count('fail'), unstable: count('unstable'), unsure: count('unsure'), rate, low, high, examples,
    ms: times.length ? times[Math.floor(times.length / 2)]! : null, tokens: tokens.length ? Math.round(sum(tokens) / tokens.length) : null, cost: costs.length ? sum(costs) : null,
  }
}

/** How likely it is to see a split at least this uneven if nothing really changed (two-sided sign test). */
function chance(a: number, b: number): number {
  const n = a + b
  let term = 0.5 ** n
  let total = 0
  for (let k = 0; k <= Math.min(a, b); k++) {
    total += term
    term *= (n - k) / (k + 1)
  }
  return Math.min(1, 2 * total)
}

const order = { worse: 0, improved: 1, unstable: 2, unsure: 3, same: 4 } as const

function changeOf(before: ExampleScore['state'], after: ExampleScore['state']): ComparedExample['change'] {
  if (before === 'unsure' || after === 'unsure') return 'unsure'
  if (before === 'unstable' || after === 'unstable') return 'unstable'
  return before === after ? 'same' : after === 'pass' ? 'improved' : 'worse'
}

function side(items: ExperimentItem[]) {
  const { passes, decided, state } = scoreExample('', items)
  const shown = items.find((i) => i.verdict === 'fail') ?? items.find((i) => i.verdict === 'unsure') ?? items[0]!
  const failed = [...(shown.error ? [shown.error] : []), ...shown.outcomes.filter((o) => o.verdict === 'fail').map((o) => `${o.check_name}: ${o.reason}`)]
  return { passes, decided, state, run_id: shown.run_id, failed }
}

export function compareExperiments(before: ExperimentItem[], after: ExperimentItem[]): Comparison {
  /** Examples are the same when their question, expected answer and checks are the same, even in a copied test set. */
  const examples = (items: ExperimentItem[]) => {
    const seen = new Map<string, number>()
    return new Map([...group(items.filter((i) => i.verdict !== null), (i) => i.example_id).values()].map((list) => {
      const { input, expected, checks } = list[0]!
      const key = JSON.stringify([input, expected, checks.map((c) => [c.kind, c.config])])
      const nth = (seen.get(key) ?? 0) + 1
      seen.set(key, nth)
      return [`${nth} ${key}`, list] as const
    }))
  }
  const old = examples(before)
  const next = examples(after)
  const rows = [...next].flatMap(([key, items]): ComparedExample[] => {
    const match = old.get(key)
    if (!match) return []
    const [left, right] = [side(match), side(items)]
    return [{ input: items[0]!.input, expected: items[0]!.expected, before: left, after: right, change: changeOf(left.state, right.state) }]
  }).sort((a, b) => order[a.change] - order[b.change])

  const improved = rows.filter((r) => r.change === 'improved').length
  const worse = rows.filter((r) => r.change === 'worse').length
  const clear = improved + worse > 0 && chance(improved, worse) < 0.05
  const say = (n: number) => (n === 0 ? 'none' : n === 1 ? '1 example' : `${n} examples`)
  const counts = improved >= worse ? `${say(improved)} improved and ${worse || 'none'} got worse` : `${say(worse)} got worse and ${improved || 'none'} improved`
  return {
    rows, result: clear ? (improved > worse ? 'better' : 'worse') : 'no clear difference',
    reason: improved + worse === 0 ? 'No example changed between always passing and always failing.' : clear ? `${counts}.` : `${counts}. That can still be chance.`,
    not_compared: Math.max(next.size, old.size) - rows.length,
  }
}
