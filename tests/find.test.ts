import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cleanMessage, findProblems } from '../server/insights/find.ts'
import { openDb } from '../server/store/db.ts'
import { getRun } from '../server/store/read.ts'
import { saveBatch } from '../server/store/write.ts'
import type { ResultRow, RunIn, StepIn } from '../server/types.ts'

type Step = [id: string, over: Partial<StepIn>]
function find(run: Partial<RunIn>, steps: Step[] = [], { results = [], thumb = null, nowUs }: { results?: Partial<ResultRow>[]; thumb?: 'up' | 'down' | null; nowUs?: number } = {}) {
  const db = openDb(':memory:')
  saveBatch(db, {
    runs: [{ id: 'r', agent: 'shop', status: 'ok', start_us: 0, end_us: 9000, output: 'Boleh', ...run }],
    steps: steps.map(([id, over], i) => ({ id, run_id: 'r', name: 'answer', type: 'agent', status: 'ok', start_us: i + 1, end_us: i + 2, ...over })),
  }, 0)
  const found = getRun(db, 'r', nowUs ?? 1)!
  return findProblems(found.run, found.tree, results.map((r) => ({ check_id: 'c1', check_name: 'Facts', kind: 'facts', verdict: 'fail', reason: 'Says 90 days', ...r })) as ResultRow[], thumb)
}
const top = (over: Partial<StepIn> = {}): Step => ['top', over]
const tool = (id: string, over: Partial<StepIn> = {}): Step => [id, { parent_id: 'top', name: 'find_order', type: 'tool', input: { id }, ...over }]

test('messages about the same thing become the same text', () => {
  for (const [a, b, clean] of [
    ['No order 1042', 'No order 77', 'No order #'],
    ["KeyError: 'ali@kedai.my'", 'KeyError: "x y"', 'KeyError: #'],
    ['Pesanan 1042 tidak dijumpai pada 2026-12-30 10:22:31', 'Pesanan 9 tidak dijumpai pada 2027-01-02 08:00:00', 'Pesanan # tidak dijumpai pada #'],
    ['connect ECONNREFUSED 127.0.0.1:8080', 'connect ECONNREFUSED 10.0.0.7:99', 'connect ECONNREFUSED #'],
    ['File "D:\\shop\\a.py" is missing', 'File "/home/ali/b.py" is missing', 'File # is missing'],
    ['Cannot open D:\\shop\\data\\a.db now', 'Cannot open /srv/shop/b.db now', 'Cannot open # now'],
    ['GET https://api.kedai.my/v1/x?id=2 failed', 'GET http://localhost:99/y failed', 'GET # failed'],
    ['id 3f2b8c1e-9d1a-4b6e-8f00-1c2d3e4f5a6b gone', 'id deadbeef01 gone', 'id # gone'],
  ] as const) assert.deepEqual([cleanMessage(a), cleanMessage(b)], [clean, clean])
  assert.notEqual(cleanMessage('No order 1042'), cleanMessage('No stock 1042'))
  assert.equal(cleanMessage("can't connect, isn't ready"), "can't connect, isn't ready", 'an apostrophe is not a quote')
  assert.equal(cleanMessage('x '.repeat(5000)).length, 200)
  const started = performance.now()
  for (const nasty of ['"'.repeat(200_000), "'a".repeat(100_000), 'a.'.repeat(100_000), '/a'.repeat(100_000), 'a:'.repeat(100_000), '1-'.repeat(100_000)]) cleanMessage(nasty)
  assert.ok(performance.now() - started < 500)
})

test('a tool that breaks the run', () => {
  const [found, ...more] = find({ status: 'error', error: 'No connection to 10.0.0.7' }, [top({ status: 'error', error: 'No connection to 10.0.0.7' }), tool('a'), tool('b', { status: 'error', error: 'No connection to 10.0.0.7' })])
  assert.deepEqual(more, [])
  assert.deepEqual(found, { kind: 'tool_error', signature: 'tool_error|find_order|no connection to #', title: 'find_order fails: No connection to #', step_id: 'b', detail: 'No connection to 10.0.0.7' })
})

test('the step that broke the run is blamed, not one that was handled before', () => {
  const handled = tool('a', { name: 'read_cache', status: 'error', error: 'cache empty' })
  const broke = tool('b', { status: 'error', error: 'timeout' })
  assert.equal(find({ status: 'error', error: 'TimeoutError: timeout' }, [top({ status: 'error', error: 'timeout' }), handled, broke])[0]!.step_id, 'b')
  assert.equal(find({ status: 'error', error: 'gave up' }, [top({ status: 'error', error: 'gave up' }), handled, broke])[0]!.step_id, 'top')
  // The same failure three times: it began with the first.
  const again = ['x', 'y', 'z'].map((id) => tool(id, { status: 'error', error: 'timeout' }))
  assert.equal(find({ status: 'error', error: 'timeout' }, [top({ status: 'error', error: 'timeout' }), ...again])[0]!.step_id, 'x')
})

test('models, plain failures and runs that never end', () => {
  const model = (error: string): Step => ['m', { parent_id: 'top', name: 'chat', type: 'model', model: 'qwen3.5:4b', status: 'error', error }]
  assert.equal(find({ status: 'error', error: 'Error: timeout after 60 seconds' }, [top({ status: 'error' }), model('timeout after 60 seconds')])[0]!.title, 'qwen3.5:4b fails: timeout after # seconds')
  const [plain] = find({ status: 'error', error: "KeyError: 'nama'" }, [top({ status: 'error', error: "KeyError: 'nama'" }), tool('a')])
  assert.deepEqual([plain!.kind, plain!.title, plain!.step_id], ['run_error', 'Fails: KeyError: #', 'top'])
  assert.deepEqual(find({ status: 'error' }).map((f) => [f.title, f.step_id]), [['Fails without a message', null]])
  const later = { nowUs: 11 * 60_000_000 }
  const [stuck] = find({ status: 'running', end_us: null }, [top({ status: 'running', end_us: null }), tool('a'), ['m', { parent_id: 'top', name: 'chat', type: 'model', status: 'running', end_us: null }]], later)
  assert.deepEqual([stuck!.kind, stuck!.title, stuck!.step_id], ['interrupted', 'Stops during chat', 'm'])
  assert.equal(find({ status: 'running', end_us: null }, [], later)[0]!.title, 'Never finishes')
  assert.deepEqual(find({ status: 'running', end_us: null }), [], 'still working')
})

test('the same call again and again', () => {
  const calls = (n: number, over: Partial<StepIn> = {}) => Array.from({ length: n }, (_, i) => tool(`${i}`, { input: i % 2 ? { a: 1, b: 2 } : { b: 2, a: 1 }, ...over }))
  const loop = { kind: 'repeat', signature: 'repeat|find_order', title: 'find_order is called again and again', step_id: '0', detail: 'Called 8 times with the same input' }
  assert.deepEqual(find({ status: 'error', error: 'Stopped after 8 repeated tool calls' }, [top({ status: 'error' }), ...calls(8)]), [loop], 'only the loop, not also the message that ended it')
  assert.deepEqual(find({}, [top(), ...calls(8)]), [loop])
  assert.deepEqual(find({}, [top(), ...calls(4)]), [])
  assert.deepEqual(find({}, [top(), ...Array.from({ length: 9 }, (_, i) => tool(`${i}`))]), [], 'different input is work, not a loop')
  assert.deepEqual(find({}, [top(), ...calls(9, { input: null })]), [], 'without the input nobody knows')
})

test('a failure that the agent handled is not a problem', () => {
  assert.deepEqual(find({ output: 'Maaf, pesanan itu tidak dijumpai.' }, [top(), tool('a', { status: 'error', error: 'No order 9999' })]), [])
})

test('failed checks and your own judgement', () => {
  assert.deepEqual(find({}, [top()], { results: [{}, { check_id: 'c2', check_name: 'Tone', verdict: 'unsure' }, { check_id: 'own:x:0' }] }),
    [{ kind: 'check', signature: 'check|c1', title: 'Fails the check "Facts"', step_id: null, detail: 'Says 90 days' }], 'unsure is not a failure, and a check of one example says nothing about other runs')
  assert.deepEqual(find({}, [top()], { thumb: 'down' }).map((f) => [f.kind, f.title]), [['rating', 'You marked these answers as wrong']])
  assert.deepEqual(find({}, [top()], { thumb: 'down', results: [{}] }).map((f) => f.kind), ['check'])
  assert.deepEqual(find({}, [top()], { thumb: 'up' }), [])
  assert.deepEqual(find({ status: 'error', error: 'x' }, [], { results: [{}] }).map((f) => f.kind), ['run_error'], 'the failure explains the missing answer')
  assert.equal(find({}, [top()], { results: Array.from({ length: 9 }, (_, i) => ({ check_id: `c${i}` })) }).length, 5)
  const looped = Array.from({ length: 5 }, (_, i) => tool(`${i}`, { input: 1 }))
  assert.deepEqual(find({}, [top(), ...looped], { results: [{ kind: 'no_repeats' }, { check_id: 'c2' }] }).map((f) => f.kind), ['repeat', 'check'])
  assert.equal(find({}, [top(), tool('bad', { status: 'error' })], { results: [{ kind: 'no_errors' }] })[0]!.step_id, 'bad')
})

test('a tool error that was handled is not blamed for a crash with another message', () => {
  const handled = tool('a', { status: 'error', error: 'No order 9999' })
  const crash = (error: string) => find({ status: 'error', error }, [top({ status: 'error', error }), handled])[0]!
  const [one, two] = [crash("KeyError: 'price'"), crash('ZeroDivisionError')]
  assert.deepEqual([one.kind, one.title, one.step_id], ['run_error', 'Fails: KeyError: #', 'top'])
  assert.notEqual(one.signature, two.signature)
  assert.match(one.detail, /KeyError: 'price'.*find_order.*No order 9999/s)
})
