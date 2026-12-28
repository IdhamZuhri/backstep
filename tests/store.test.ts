import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseNative } from '../server/ingest/native.ts'
import { openDb } from '../server/store/db.ts'
import { getRun } from '../server/store/read.ts'
import { saveBatch } from '../server/store/write.ts'
import type { RunBatch, RunIn, StepIn, StepNode } from '../server/types.ts'

const NOW = 1_800_000_000_000_000
const MINUTE = 60_000_000

const run = (over: Partial<RunIn> = {}): RunIn =>
  ({ id: 'r', agent: 'shop', name: 'answer', status: 'ok', start_us: NOW, end_us: NOW + 100, ...over })
const step = (id: string, parent_id: string | null, start: number, over: Partial<StepIn> = {}): StepIn =>
  ({ id, run_id: 'r', parent_id, name: id, type: 'other', status: 'ok', start_us: NOW + start, end_us: NOW + start + 5, ...over })
const fresh = (...batches: RunBatch[]) => {
  const db = openDb(':memory:')
  for (const batch of batches) saveBatch(db, batch, NOW)
  return db
}
const shape = (nodes: StepNode[]): unknown[] => nodes.map((n) => (n.children.length ? [n.id, shape(n.children)] : n.id))
const open = (db: ReturnType<typeof openDb>, now = NOW) => getRun(db, 'r', now)!

test('builds nested tree in time order', () => {
  const db = fresh({ runs: [run()], steps: [step('model', 'root', 20), step('search', 'root', 10), step('root', null, 0)] })
  assert.deepEqual(shape(open(db).tree), [['root', ['search', 'model']]])
})

test('an unknown run is null', () => assert.equal(getRun(fresh(), 'nope', NOW), null))

test('any arrival order gives the same tree', () => {
  const items: RunBatch[] = [
    { runs: [run({ input: 'hi', tags: ['a'] })], steps: [] },
    { runs: [], steps: [step('root', null, 0)] },
    { runs: [], steps: [step('a', 'root', 10, { tokens_in: 5, tokens_out: 1, provider: 'ollama' })] },
    { runs: [], steps: [step('b', 'a', 11, { status: 'error', error: 'no' })] },
  ]
  const orders = (list: RunBatch[]): RunBatch[][] =>
    list.length < 2 ? [list] : list.flatMap((x, i) => orders(list.toSpliced(i, 1)).map((rest) => [x, ...rest]))
  const expected = open(fresh(...items))
  assert.equal(expected.run.error_count, 1)
  assert.equal(expected.run.agent, 'shop')
  const all = orders(items)
  assert.equal(all.length, 24)
  for (const order of all) assert.deepEqual(open(fresh(...order)), expected)
})

test('saving twice changes nothing', () => {
  const batch = { runs: [run()], steps: [step('a', null, 0, { tokens_in: 10, tokens_out: 5, cost: 0.5 })] }
  const { run: saved } = open(fresh(batch, batch))
  assert.deepEqual([saved.step_count, saved.tokens_in, saved.tokens_out, saved.cost], [1, 10, 5, 0.5])
})

test('late start does not undo a finish', () => {
  const start = { runs: [run({ status: 'running', end_us: null })], steps: [step('a', null, 0, { status: 'running', end_us: null })] }
  const finish = { runs: [run({ output: 'done' })], steps: [step('a', null, 0, { output: 'done' })] }
  const result = open(fresh(finish, start))
  assert.equal(result.run.status, 'ok')
  assert.equal(result.run.output, 'done')
  assert.equal(result.tree[0]!.status, 'ok')
  assert.deepEqual(result, open(fresh(start, finish)))
})

test('missing parent becomes a root', () => {
  const { tree } = open(fresh({ runs: [run()], steps: [step('a', 'ghost', 0)] }))
  assert.equal(tree[0]!.id, 'a')
  assert.equal(tree[0]!.note, 'missing parent')
})

test('loop is broken', () => {
  const { tree } = open(fresh({ runs: [run()], steps: [step('a', 'b', 0), step('b', 'a', 1), step('c', 'b', 2), step('self', 'self', 3)] }))
  assert.deepEqual(shape(tree), [['a', [['b', ['c']]]], 'self'])
  assert.deepEqual(tree.map((n) => n.note), ['loop', 'loop'])
})

test('end before start', () => {
  const { tree } = open(fresh({ runs: [run()], steps: [step('a', null, 50, { end_us: NOW })] }))
  assert.equal(tree[0]!.end_us, tree[0]!.start_us)
  assert.equal(tree[0]!.note, 'bad time')
})

test('cuts long text safely', () => {
  const text = '😀سلام文'.repeat(80_000)
  const db = fresh({ runs: [run()], steps: [step('a', null, 0, { input: text, output: { text } }), step('q', null, 1, { input: '"\n'.repeat(900_000) })] })
  const [a, q] = open(db).tree
  assert.equal(a!.truncated, true)
  assert.equal(q!.truncated, true)
  for (const value of [a!.input, a!.output, q!.input]) {
    assert.equal(typeof value, 'string')
    assert.ok((value as string).length > 100_000)
    assert.ok((value as string).isWellFormed())
    assert.ok(!(value as string).includes('\uFFFD'))
  }
  assert.ok(text.startsWith(a!.input as string))
  const sizes = db.prepare('select max(length(cast(input as blob)), coalesce(length(cast(output as blob)), 0)) as n from steps').all()
  for (const row of sizes) assert.ok((row.n as number) <= 1_000_000)
})

test('running for 10 minutes without updates shows interrupted', () => {
  const db = fresh({ runs: [run({ status: 'running', end_us: null })], steps: [] })
  assert.equal(open(db, NOW + 9 * MINUTE).run.status, 'running')
  assert.equal(open(db, NOW + 11 * MINUTE).run.status, 'interrupted')
})

test('one bad step does not block others', () => {
  const { id: _, ...noId } = step('x', null, 0)
  const { batch, rejected } = parseNative({ runs: [run()], steps: [noId, step('good', null, 1), 7, { ...step('t', null, 1), start_us: 'soon' }] })
  assert.deepEqual(rejected, [
    { index: 0, kind: 'step', reason: 'id is required' },
    { index: 2, kind: 'step', reason: 'must be an object' },
    { index: 3, kind: 'step', reason: 'start_us must be a whole number of microseconds' },
  ])
  assert.deepEqual(shape(open(fresh(batch)).tree), ['good'])
})

test('a body that is not a batch is refused', () => {
  for (const body of [null, [], 'x', { runs: {} }]) assert.throws(() => parseNative(body), /runs and steps/)
})

test('cost from price table', () => {
  const db = fresh()
  db.exec("insert into prices values('m1', 3, 15)")
  const tokens = { type: 'model', tokens_in: 1_000_000, tokens_out: 500_000 } as const
  const cost = (over: Partial<StepIn>) => {
    db.exec('delete from steps')
    saveBatch(db, { runs: [run()], steps: [step('a', null, 0, { ...tokens, ...over })] }, NOW)
    return open(db).run.cost
  }
  assert.equal(cost({ model: 'm1' }), 10.5)
  assert.equal(cost({ model: 'anything', provider: 'ollama' }), 0)
  assert.equal(cost({ model: 'unknown' }), null)
})

test('one unknown cost makes the total unknown', () => {
  const steps = [step('a', null, 0, { tokens_in: 1, cost: 2 }), step('b', null, 1, { tokens_in: 1, model: 'unknown' })]
  assert.equal(open(fresh({ runs: [run()], steps })).run.cost, null)
})

test('totals repeated on a parent agent step are not counted twice', () => {
  const steps = [step('p', null, 0, { type: 'agent', tokens_in: 10, cost: 1 }), step('m', 'p', 1, { type: 'model', tokens_in: 10, cost: 1 })]
  const both = open(fresh({ runs: [run()], steps })).run
  assert.deepEqual([both.tokens_in, both.cost], [10, 1])
  const only = open(fresh({ runs: [run()], steps: steps.slice(0, 1) })).run
  assert.deepEqual([only.tokens_in, only.cost], [10, 1])
})

test('while a run is working, a step whose parent has not arrived has no warning', () => {
  const batch = { runs: [run({ status: 'running', end_us: null })], steps: [step('a', 'later', 0), step('b', null, 1, { status: 'running', end_us: null })] }
  assert.deepEqual(open(fresh(batch)).tree.map((n) => [n.note, n.status]), [[undefined, 'ok'], [undefined, 'running']])
  // Once the run has stopped, the parent really is missing and the open step was cut off.
  assert.deepEqual(open(fresh(batch), NOW + 11 * MINUTE).tree.map((n) => [n.note, n.status]), [['missing parent', 'ok'], [undefined, 'interrupted']])
})
