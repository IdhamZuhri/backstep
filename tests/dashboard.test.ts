import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openDb } from '../server/store/db.ts'
import { overview } from '../server/store/dashboard.ts'
import { saveResults } from '../server/store/evals.ts'
import { saveBatch } from '../server/store/write.ts'
import type { Verdict } from '../server/checks/types.ts'
import type { RunIn, StepIn } from '../server/types.ts'

const NOW = 1_800_000_000_000_000
const SECOND = 1_000_000
const MINUTE = 60 * SECOND

const run = (id: string, minute: number, seconds: number | null, over: Partial<RunIn> = {}): RunIn =>
  ({ id, agent: 'shop', version: '1', status: 'ok', start_us: NOW + minute * MINUTE, end_us: seconds === null ? null : NOW + minute * MINUTE + seconds * SECOND, ...over })
const step = (run_id: string, id: string, over: Partial<StepIn> = {}): StepIn =>
  ({ id, run_id, name: 'find_order', type: 'tool', status: 'ok', start_us: NOW, end_us: NOW + SECOND, ...over })
const judge = (db: ReturnType<typeof openDb>, runId: string, ...verdicts: Verdict[]) => saveResults(db, runId, verdicts.map((verdict, i) => ({
  check: { id: `c${i}`, version: 1, name: `Check ${i}`, kind: 'contains' as const, config: {} }, outcome: { verdict, reason: '', judged_by: 'rule' },
})))

function sample() {
  const db = openDb(':memory:')
  saveBatch(db, {
    runs: [
      run('a', 0, 1), run('b', 0, 3, { status: 'error' }), run('c', 2, 5, { version: '2' }), run('d', 2, 7, { version: '2' }),
      run('stuck', 0, null, { status: 'running' }), run('test', 0, 99, { source: 'test', status: 'error', version: 'x' }), run('attack', 0, 99, { source: 'attack', status: 'error' }),
    ],
    steps: [
      step('a', '1', { type: 'model', name: 'chat', tokens_in: 10, tokens_out: 5, cost: 0.5 }), step('a', '2'), step('b', '1', { status: 'error', end_us: NOW + 3 * SECOND }),
      step('c', '1', { type: 'search', name: 'policy' }), step('c', '2', { type: 'model', name: 'chat', tokens_in: 7, model: 'unknown' }), step('test', '1', { status: 'error' }),
    ],
  }, NOW)
  judge(db, 'a', 'pass', 'pass')
  judge(db, 'b', 'pass', 'fail', 'fail')
  judge(db, 'c', 'not_judged', 'unsure')
  judge(db, 'test', 'fail')
  return db
}
const range = { from_us: NOW, to_us: NOW + 5 * MINUTE }

test('the numbers at the top', () => {
  const all = overview(sample(), range, NOW + 60 * MINUTE)
  assert.deepEqual([all.total, all.ok, all.error, all.interrupted], [5, 3, 1, 1], 'test runs and attacks are left out, and a run that never ended is neither')
  assert.deepEqual([all.checked, all.failed_checks], [2, 1], 'a run without a clear answer was not checked')
  assert.deepEqual([all.tool_calls, all.tool_errors], [3, 1])
  assert.deepEqual([all.median_ms, all.p95_ms], [4000, 7000], 'only of finished runs')
  assert.deepEqual([all.cost, all.unknown_cost, all.tokens], [0.5, 1, 22])
})

test('a run that is still working is not interrupted', () => {
  const db = openDb(':memory:')
  saveBatch(db, { runs: [run('a', 0, null, { status: 'running' })], steps: [] })
  assert.equal(overview(db, range).interrupted, 0)
})

test('over time', () => {
  const { buckets } = overview(sample(), range)
  assert.equal(buckets.length, 5)
  assert.deepEqual(buckets[0], { start_us: NOW, ok: 1, error: 1, median_ms: 2000, p95_ms: 3000, cost: 0.5, tokens: 15, checked: 2, failed_checks: 1, versions: ['1'] })
  assert.deepEqual(buckets[1], { start_us: NOW + MINUTE, ok: 0, error: 0, median_ms: null, p95_ms: null, cost: null, tokens: 0, checked: 0, failed_checks: 0, versions: [] })
  assert.deepEqual([buckets[2]!.versions, buckets[2]!.cost, buckets[2]!.median_ms], [['2'], null, 6000], 'an unknown price is not 0')
})

test('a version is new only the first time', () => {
  const db = sample()
  const later = overview(db, { from_us: NOW + 2 * MINUTE, to_us: NOW + 5 * MINUTE })
  assert.deepEqual(later.buckets.flatMap((b) => b.versions), ['2'])
  saveBatch(db, { runs: [run('e', 3, 1), run('f', 4, 1, { version: '3' })], steps: [] }, NOW)
  assert.deepEqual(overview(db, { from_us: NOW + 3 * MINUTE, to_us: NOW + 5 * MINUTE }).buckets.flatMap((b) => b.versions), ['3'])
  saveBatch(db, { runs: [run('g', 4, 1, { agent: 'other', version: '1' })], steps: [] }, NOW)
  assert.deepEqual(overview(db, range).buckets.flatMap((b) => b.versions), ['shop 1', 'shop 2', 'other 1', 'shop 3'], 'with several agents, each has its own versions')
})

test('versions and tools', () => {
  const db = sample()
  const all = overview(db, range)
  assert.deepEqual(all.versions, [
    { version: '2', total: 2, ok: 2, error: 0, median_ms: 6000, p95_ms: 7000, cost: null, checked: 0, failed_checks: 0 },
    { version: '1', total: 3, ok: 1, error: 1, median_ms: 2000, p95_ms: 3000, cost: 0.5, checked: 2, failed_checks: 1 },
  ])
  assert.deepEqual(all.tools, [{ name: 'find_order', calls: 2, errors: 1, median_ms: 2000 }, { name: 'policy', calls: 1, errors: 0, median_ms: 1000 }])
  const one = overview(db, { ...range, version: '1' })
  assert.deepEqual([one.total, one.ok, one.error, one.tool_calls, one.median_ms, one.tools.length], [3, 1, 1, 2, 2000, 1])
  const none = overview(db, { ...range, agent: 'nobody' })
  assert.deepEqual([none.total, none.interrupted, none.checked, none.cost, none.median_ms, none.tools, none.versions], [0, 0, 0, null, null, [], []])
})

test('100,000 runs with 300,000 steps in under a second', (t) => {
  const db = openDb(':memory:')
  // Written directly, because this test is about reading.
  db.exec(`begin;
    with recursive n(i) as (select 0 union all select i + 1 from n where i < 99999)
    insert into runs(id, agent, name, version, status, source, start_us, end_us, input, output, tokens_in, tokens_out, cost, step_count, updated_us)
      select 'r' || i, 'agent-' || (i % 4), 'answer', '1.' || (i / 10000), iif(i % 9, 'ok', 'error'), 'live', ${NOW} + i * 20000000, ${NOW} + i * 20000000 + (i % 5000) * 1000, '"Where is my order?"', '"On the way."', 100, 20, 0.001, 3, ${NOW} from n;
    insert into steps(id, run_id, name, type, status, start_us, end_us, input, output)
      select 's' || k, id, iif(k, 'tool-' || (runs.num % 7), 'chat'), iif(k, 'tool', 'model'), iif(runs.num % 11, 'ok', 'error'), start_us, end_us, '"x"', '"y"' from runs, (select 0 as k union all select 1 union all select 2);
    insert into results(run_id, check_id, check_version, check_name, kind, verdict, reason, judged_by, created_us)
      select id, 'c', 1, 'C', 'contains', iif(num % 20, 'pass', 'fail'), '', 'rule', 1 from runs where num % 3 = 0;
    commit`)
  for (const filter of [{ from_us: 0 }, { from_us: NOW, agent: 'agent-1' }, { from_us: NOW + 99_000 * 20 * SECOND }]) {
    const started = performance.now()
    const all = overview(db, { to_us: NOW + 100_000 * 20 * SECOND, ...filter })
    const ms = Math.round(performance.now() - started)
    t.diagnostic(`${JSON.stringify(filter)}: ${all.total} runs, ${ms} ms`)
    assert.ok(all.total >= 1000 && all.tools.length === 7)
    assert.ok(ms < 1000, `${ms} ms`)
  }
})
