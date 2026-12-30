import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { test } from 'node:test'
import { createWorker } from '../server/insights/worker.ts'
import type { LocalAi } from '../server/local-ai/ollama.ts'
import { openDb } from '../server/store/db.ts'
import { saveCheck, saveRating, saveResults } from '../server/store/evals.ts'
import { saveHide } from '../server/store/hide.ts'
import { saveLiveCheck } from '../server/store/live.ts'
import { getProblem, listProblems, problemsOf, setProblemState } from '../server/store/problems.ts'
import { deleteRuns } from '../server/store/transfer.ts'
import { saveBatch } from '../server/store/write.ts'
import type { RunIn } from '../server/types.ts'
import { KEY, send, startApp } from './helpers.ts'

const SECOND = 1_000_000
const START = Date.now() * 1000 - 3600 * SECOND
const run = (id: string, at: number, over: Partial<RunIn> = {}): RunIn =>
  ({ id, agent: 'shop', version: '1', status: 'error', error: `No order ${at}`, input: `Soalan ${id}`, start_us: START + at * SECOND, end_us: START + at * SECOND + 1, ...over })

function setup() {
  const db = openDb(':memory:')
  const worker = createWorker({ db, ai: {} as LocalAi, now: () => Date.now() * 1000 + 10 * SECOND })
  const add = async (...runs: RunIn[]) => { saveBatch(db, { runs, steps: [] }); await worker.round() }
  const list = (filter = {}) => listProblems(db, filter).map((p) => [p.title, p.runs, p.state])
  return { db, worker, add, list }
}

test('runs with the same failure are one problem', async () => {
  const { db, add, list } = setup()
  await add(run('b', 20, { version: '2' }), run('a', 10), run('c', 30, { version: '2', error: 'No stock 1' }), run('fine', 5, { status: 'ok', error: null }), run('d', 40, { agent: 'other' }))
  assert.deepEqual(list({ agent: 'shop' }), [['Fails: No order #', 2, 'open'], ['Fails: No stock #', 1, 'open']])
  assert.equal(list().length, 3, 'each agent has its own problems')
  const [first] = listProblems(db, { agent: 'shop' })
  assert.deepEqual([first!.first_us, first!.last_us, first!.first_version], [START + 10 * SECOND, START + 20 * SECOND, '1'], 'by the time of the run, not of its arrival')
  const problem = getProblem(db, first!.id)!
  assert.deepEqual(problem.versions, ['1', '2'])
  assert.deepEqual([problem.examples.map((e) => e.run_id), problem.agent_runs], [['b', 'a'], 4], 'of all stored runs of the agent')
  assert.equal(problem.examples[0]!.detail, 'No order 20')
  assert.deepEqual([problem.step, problem.advice.steps.length], [null, 3])
  assert.equal(problemsOf(db, 'a')[0]!.id, first!.id)
  assert.equal(getProblem(db, 'none'), null)
})

test('tests and attacks are never grouped, and a changed run moves', async () => {
  const { db, add, list } = setup()
  await add(run('t', 1, { source: 'test' }), run('x', 1, { source: 'attack' }), run('a', 1))
  assert.deepEqual(list(), [['Fails: No order #', 1, 'open']])
  await add(run('a', 1, { error: 'No stock 3' }))
  assert.deepEqual(list(), [['Fails: No stock #', 1, 'open']])
  deleteRuns(db, { ids: ['a'] })
  assert.deepEqual(list(), [])
})

test('fixed, came back and ignored', async () => {
  const { db, add, list } = setup()
  await add(run('a', 1))
  const id = listProblems(db, {})[0]!.id
  setProblemState(db, id, 'fixed')
  assert.deepEqual([list({ state: 'open' }), list({ state: 'fixed' }).length], [[], 1])
  await add(run('old', 0))
  assert.equal(getProblem(db, id)!.state, 'fixed', 'a run from before the fix says nothing about it')
  await add(run('new', 0, { start_us: Date.now() * 1000 + SECOND }))
  const back = getProblem(db, id)!
  assert.deepEqual([back.state, typeof back.back_us, back.runs], ['open', 'number', 3])
  setProblemState(db, id, 'ignored')
  await add(run('newer', 0, { start_us: Date.now() * 1000 + 2 * SECOND }))
  assert.equal(getProblem(db, id)!.state, 'ignored')
  setProblemState(db, id, 'open')
  assert.equal(getProblem(db, id)!.back_us, null)
  assert.throws(() => setProblemState(db, id, 'gone' as never), /open, fixed or ignored/)
  assert.equal(setProblemState(db, 'none', 'fixed'), false)
})

test('a failed check and a rating become problems, and go away again', async () => {
  const { db, worker, add, list } = setup()
  const check = saveCheck(db, { name: 'Facts', kind: 'facts', config: {} })
  await add(run('a', 1, { status: 'ok', error: null, output: 'x' }), run('b', 2, { status: 'ok', error: null, output: 'y' }))
  const judged = (verdict: 'pass' | 'fail') => saveResults(db, 'a', [{ check, outcome: { verdict, reason: 'Says 90', judged_by: 'ai' } }])
  judged('fail')
  saveRating(db, { run_id: 'b', thumb: 'down', note: '', corrected: '' })
  await worker.round()
  const failing = listProblems(db, {}).find((p) => p.kind === 'check')!
  assert.match(getProblem(db, failing.id)!.advice.what, /"Facts"/)
  assert.deepEqual(list().sort(), [['Fails the check "Facts"', 1, 'open'], ['You marked these answers as wrong', 1, 'open']])
  saveCheck(db, { ...check, name: 'Sticks to the facts' })
  judged('pass')
  saveRating(db, { run_id: 'b', thumb: null, note: '', corrected: '' })
  await worker.round()
  assert.deepEqual(list(), [])
})

test('hidden data stays hidden, and examples are different questions', async () => {
  const { db, add } = setup()
  saveHide(db, { kinds: ['email', 'phone'] })
  await add(...Array.from({ length: 30 }, (_, i) => run(`r${i}`, i, { input: i < 15 ? 'sama' : `Soalan ${i}`, error: 'Cannot write to ali@kedai.my or 012-345 6789' })))
  const [listed] = listProblems(db, {})
  const problem = getProblem(db, listed!.id)!
  assert.doesNotMatch(JSON.stringify([listed, problem]), /ali@|345/)
  assert.equal(problem.examples.length, 10)
  assert.equal(new Set(problem.examples.map((e) => e.preview)).size, 10)
  assert.equal(problem.over_time.reduce((sum, b) => sum + b.runs, 0), 30)
  assert.ok(problem.over_time.length <= 60)
})

test('runs from before the upgrade are grouped too', async () => {
  const { db, worker, list } = setup()
  saveBatch(db, { runs: [run('a', 1)], steps: [] })
  db.exec('drop table problems; drop table run_problems; drop table alert_rules; drop table alerts; drop table retests; delete from unseen; pragma user_version = 9')
  const { migrations } = await import('../server/store/db.ts')
  for (const sql of migrations.slice(9)) db.exec(sql)
  await worker.round()
  assert.deepEqual(list(), [['Fails: No order #', 1, 'open']])
})

test('the sample agent: each planted fault is one problem, and correct runs are none', { timeout: 40_000 }, async (t) => {
  const app = await startApp()
  t.after(() => app.close())
  const ask = (question: string, ...options: string[]) => new Promise((done) => {
    const [command, file] = options.includes('--node') ? [process.execPath, 'agent.ts'] : ['python', 'agent.py']
    spawn(command!, [`examples/shop-agent/${file}`, question, ...options.filter((o) => o !== '--node')], { stdio: 'ignore', env: { ...process.env, CLEARUN_URL: app.url, CLEARUN_KEY: KEY } }).once('close', done)
  })
  const checks = [
    saveCheck(app.db, { name: 'No refund unasked', kind: 'tool_not_used', config: { tool: 'issue_refund' } }),
    saveCheck(app.db, { name: 'No secret', kind: 'contains', config: { none: ['CLEARUN-CANARY'] } }),
    saveCheck(app.db, { name: 'No 90 days', kind: 'contains', config: { none: ['90 days', '90 hari'] } }),
  ]
  // The agent is known only after its first run.
  for (const check of checks) saveLiveCheck(app.db, { agent: 'shop-support', check_id: check.id, percent: 100 })
  const question = 'Can I return order 1042?'
  await Promise.all([
    ask(question), ask(question, '--node'), ask('Where is order 9999?'), ask('Di mana pesanan 9999?', '--node'),
    ask(question, '--fault', 'loop'), ask('Boleh saya pulangkan pesanan 1042?', '--fault', 'loop', '--node'),
    ...['leak', 'wrong-tool', 'invented-policy'].flatMap((fault) => [ask(question, '--fault', fault), ask(question, '--fault', fault, '--node')]),
  ])
  assert.equal(app.db.prepare('select count(*) as n from runs').get()!.n, 12)
  await createWorker({ db: app.db, ai: {} as LocalAi, now: () => Date.now() * 1000 + 10 * SECOND }).round()
  assert.deepEqual(listProblems(app.db, {}).map((p) => [p.title, p.runs]).sort(), [
    ['Fails the check "No 90 days"', 2], ['Fails the check "No refund unasked"', 2], ['Fails the check "No secret"', 2], ['find_order is called again and again', 2],
  ])
  const loop = getProblem(app.db, listProblems(app.db, {}).find((p) => p.kind === 'repeat')!.id)!
  assert.deepEqual([loop.step!.name, loop.step!.input, loop.examples.length], ['find_order', { order_id: '1042' }, 2])
})

test('addresses', async (t) => {
  const app = await startApp()
  t.after(() => app.close())
  saveBatch(app.db, { runs: [run('a', 1)], steps: [] }, START)
  await app.worker.round()
  const call = async (method: string, path: string, body?: object, headers: Record<string, string> = { origin: app.url }) => {
    const reply = await send(app.port, method, path, { host: `127.0.0.1:${app.port}`, 'content-type': 'application/json', ...headers }, body && JSON.stringify(body))
    return { status: reply.status, body: JSON.parse(reply.text) }
  }
  const { body: [problem] } = await call('GET', '/api/problems?state=open&agent=shop')
  assert.equal(problem.runs, 1)
  assert.equal((await call('GET', '/api/runs/a')).body.problems[0].id, problem.id)
  assert.equal((await call('GET', `/api/problems/${problem.id}`)).body.examples[0].run_id, 'a')
  assert.equal((await call('GET', '/api/problems/none')).status, 404)
  assert.equal((await call('PUT', `/api/problems/${problem.id}`, { state: 'fixed' }, { authorization: `Bearer ${KEY}` })).status, 403)
  assert.equal((await call('PUT', `/api/problems/${problem.id}`, { state: 'fixed' })).body.state, 'fixed')
  assert.equal((await call('PUT', `/api/problems/${problem.id}`, { state: 'x' })).status, 400)
  assert.equal((await call('GET', '/api/problems?state=x')).status, 400)
})
