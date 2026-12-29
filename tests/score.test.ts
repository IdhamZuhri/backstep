import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareExperiments, score } from '../server/runner/score.ts'
import type { ExperimentItem, ItemVerdict } from '../server/types.ts'

const letters = { p: 'pass', f: 'fail', u: 'unsure', '-': null } as const
/** Each word is one example, and each letter one repeat: p, f, u, or - for not finished. */
function items(text: string, over: (index: number) => Partial<ExperimentItem> = () => ({})): ExperimentItem[] {
  return text.split(' ').flatMap((word, index) => [...word].map((letter, repeat): ExperimentItem => {
    const verdict: ItemVerdict | null = letters[letter as keyof typeof letters]
    return {
      example_id: `e${index}`, repeat: repeat + 1, input: `q${index}`, expected: null, checks: [], run_id: `${index}-${repeat}`, status: verdict ? 'done' : 'stopped', verdict,
      error: null, outcomes: verdict === 'fail' ? [{ check_id: 'c', check_name: 'Policy', kind: 'contains', verdict: 'fail', reason: 'says 90', judged_by: 'rule' }] : [], ms: 1000, tokens: 5, cost: 0.1, ...over(index),
    }
  }))
}
const result = (before: string, after: string) => compareExperiments(items(before), items(after))
const times = (n: number, word: string) => Array.from({ length: n }, () => word).join(' ')

test('every example counts the same, and unsure answers do not count', () => {
  const s = score(items('ppp fff ppf uup uuu'))
  assert.deepEqual(s.examples.map((e) => [e.state, e.passes, e.decided]), [['pass', 3, 3], ['fail', 0, 3], ['unstable', 2, 3], ['pass', 1, 1], ['unsure', 0, 0]])
  assert.deepEqual([s.passed, s.failed, s.unstable, s.unsure], [2, 1, 1, 1])
  assert.ok(Math.abs(s.rate! - (1 + 0 + 2 / 3 + 1) / 4) < 1e-9)
  const all = score(items(times(12, 'ppp')))
  assert.deepEqual([all.rate, Math.round(all.low! * 100), Math.round(all.high! * 100)], [1, 76, 100])
  assert.deepEqual([all.ms, all.tokens, Math.round(all.cost! * 10)], [1000, 5, 36])
})

test('nothing decided is not the same as 0%', () => {
  const s = score(items('uuu -'))
  assert.deepEqual([s.rate, s.low, s.high, s.unsure], [null, null, null, 1])
  assert.equal(score([]).rate, null)
  assert.equal(compareExperiments([], items('p')).result, 'no clear difference')
})

test('a difference must be larger than chance', () => {
  const change = (better: number, worse: number) => result(`${times(better, 'f')} ${times(worse, 'p')} p`.trim().replace(/  +/g, ' '), `${times(better, 'p')} ${times(worse, 'f')} p`.trim().replace(/  +/g, ' '))
  assert.equal(change(5, 0).result, 'no clear difference')
  assert.equal(change(6, 0).result, 'better')
  assert.equal(change(0, 6).result, 'worse')
  assert.equal(change(8, 1).result, 'better')
  assert.equal(change(7, 2).result, 'no clear difference')
  assert.match(change(0, 7).reason, /7 examples got worse and none improved/)
  assert.match(change(5, 0).reason, /5 examples improved and none got worse/)
  assert.match(result('p p', 'p p').reason, /[Nn]o example changed/)
})

test('changes between always and sometimes are called unstable', () => {
  const { rows, result: verdict } = result('ppf ppp ppp fff ppp uuu ppf', 'ppp ppf fff ppp ppp ppp fpp')
  const by = Object.fromEntries(rows.map((r) => [r.input, r.change]))
  assert.deepEqual(by, { q0: 'unstable', q1: 'unstable', q2: 'worse', q3: 'improved', q4: 'same', q5: 'unsure', q6: 'unstable' })
  assert.equal(rows[0]!.change, 'worse', 'the worst news comes first')
  assert.deepEqual([rows[0]!.after!.run_id, rows[0]!.after!.failed], ['2-0', ['Policy: says 90']])
  assert.equal(verdict, 'no clear difference')
})

test('only the same example with the same checks is compared', () => {
  const before = items('p p p p')
  const after = items('p p p p', (i) => (i === 1 ? { input: 'other' } : i === 2 ? { checks: [{ id: 'c', version: 2, name: 'c', kind: 'no_errors', config: {} }] } : { example_id: `new${i}` }))
  const c = compareExperiments(before, after)
  assert.deepEqual([c.rows.length, c.not_compared], [2, 2])
  assert.equal(compareExperiments(items('p f', () => ({ input: 'same' })), items('p p', () => ({ input: 'same' }))).rows.length, 2, 'a question that is in the set twice')
})
