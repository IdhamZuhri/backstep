import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createWorker } from '../server/insights/worker.ts'
import { LocalAiError, type AiRequest, type LocalAi } from '../server/local-ai/ollama.ts'
import { openDb } from '../server/store/db.ts'
import { archiveCheck, listResults, saveCheck } from '../server/store/evals.ts'
import { deleteLiveCheck, listLiveChecks, saveLiveCheck } from '../server/store/live.ts'
import { deleteRuns } from '../server/store/transfer.ts'
import { saveBatch } from '../server/store/write.ts'
import type { RunIn, StepIn } from '../server/types.ts'
import { KEY, send, startApp } from './helpers.ts'

const START = Date.now() * 1000
const run = (id: string, over: Partial<RunIn> = {}): RunIn => ({ id, agent: 'shop', status: 'ok', start_us: START + 1_000_000, end_us: START + 2_000_000, input: 'Bila sampai?', output: 'Esok', ...over })
const step = (run_id: string, id: string, over: Partial<StepIn> = {}): StepIn => ({ id, run_id, name: 'find_order', type: 'tool', status: 'ok', start_us: START, end_us: START + 1, output: 'esok', ...over })

function setup(answer: (request: AiRequest, signal: AbortSignal) => Promise<object> = async () => ({ reason: 'Fine.', verdict: 'pass' })) {
  const db = openDb(':memory:')
  const asked: AiRequest[] = []
  const ai = { ask: async (request: AiRequest, signal: AbortSignal) => { asked.push(request); return answer(request, signal) } } as unknown as LocalAi
  const clock = { ahead: 10_000_000 }
  const worker = createWorker({ db, ai, now: () => Date.now() * 1000 + clock.ahead })
  const rule = saveCheck(db, { name: 'Short', kind: 'contains', config: { none: ['maaf'] } })
  const facts = saveCheck(db, { name: 'Facts', kind: 'facts', config: {} })
  const watch = (id: string, percent = 100, agent = 'shop') => {
    saveLiveCheck(db, { agent, check_id: id, percent })
    db.prepare('update live_checks set since_us = ?').run(START)
  }
  const verdicts = (id: string) => listResults(db, id).map((r) => `${r.check_name} ${r.verdict}`).sort()
  return { db, asked, clock, worker, rule, facts, watch, verdicts }
}

test('nothing is checked until it is turned on', async () => {
  const { db, worker, verdicts } = setup()
  saveBatch(db, { runs: [run('a')], steps: [step('a', '1')] })
  await worker.round()
  assert.deepEqual([listLiveChecks(db), verdicts('a')], [[], []])
})

test('new runs are checked once, by rules and by the local AI', async () => {
  const { db, asked, worker, rule, facts, watch, verdicts } = setup()
  watch(rule.id)
  watch(facts.id)
  saveBatch(db, { runs: [run('a'), run('b', { output: 'Maaf' })], steps: [step('a', '1'), step('b', '1')] })
  await worker.round()
  assert.deepEqual([verdicts('a'), verdicts('b')], [['Facts pass', 'Short pass'], ['Facts pass', 'Short fail']])
  assert.ok(asked.length > 0 && asked.every((r) => r.background), 'other work goes first')
  const before = asked.length
  await worker.round()
  assert.equal(asked.length, before)
  // The same run is sent again without a change of its answer: it is looked at again, but there is still one result for each check.
  saveBatch(db, { runs: [run('a')], steps: [] }, Date.now() * 1000 + 5_000_000)
  await worker.round()
  assert.deepEqual(verdicts('a'), ['Facts pass', 'Short pass'])
})

test('only real runs that ended well, belong to the agent and began after the check was turned on', async () => {
  const { db, worker, rule, watch, verdicts } = setup()
  watch(rule.id)
  saveBatch(db, { runs: [
    run('test', { source: 'test' }), run('attack', { source: 'attack' }), run('old', { start_us: START - 1 }), run('failed', { status: 'error' }),
    run('working', { status: 'running', end_us: null }), run('other', { agent: 'other' }), run('good'),
  ], steps: [] })
  await worker.round()
  assert.deepEqual(['test', 'attack', 'old', 'failed', 'working', 'other', 'good'].map((id) => verdicts(id).length), [0, 0, 0, 0, 0, 0, 1])
})

test('a run is left alone until it is quiet, and late steps change the result', async () => {
  const { db, clock, worker, watch, verdicts } = setup()
  const tool = saveCheck(db, { name: 'Looks it up', kind: 'tool_used', config: { tool: 'find_order' } })
  watch(tool.id)
  clock.ahead = 0
  saveBatch(db, { runs: [run('a')], steps: [step('a', '0', { type: 'model', name: 'chat' })] })
  await worker.round()
  assert.deepEqual(verdicts('a'), [])
  clock.ahead = 4_000_000
  await worker.round()
  assert.deepEqual(verdicts('a'), ['Looks it up fail'])
  await new Promise((done) => setTimeout(done, 5))
  saveBatch(db, { runs: [], steps: [step('a', '1')] })
  await worker.round()
  assert.deepEqual(verdicts('a'), ['Looks it up pass'])
})

test('a steps-first run that turns out to be a test is never checked', async () => {
  const { db, worker, rule, watch, verdicts } = setup()
  watch(rule.id)
  saveBatch(db, { runs: [], steps: [step('t', '1')] })
  saveBatch(db, { runs: [run('t', { source: 'test' })], steps: [] })
  await worker.round()
  assert.deepEqual(verdicts('t'), [])
})

test('a percentage picks the same runs every time', async () => {
  const picked = async () => {
    const { db, worker, rule, watch, verdicts } = setup()
    watch(rule.id, 20)
    const ids = Array.from({ length: 1000 }, (_, i) => `run-${i}`)
    saveBatch(db, { runs: ids.map((id) => run(id)), steps: [] })
    await worker.round()
    return ids.filter((id) => verdicts(id).length)
  }
  const first = await picked()
  assert.ok(first.length > 150 && first.length < 250, `${first.length}`)
  assert.deepEqual(await picked(), first)
})

test('without Ollama the result is Not judged, and exact rules still work', async () => {
  const { db, worker, rule, facts, watch, verdicts } = setup(async () => { throw new LocalAiError('Ollama is not running.') })
  watch(facts.id)
  watch(rule.id)
  saveBatch(db, { runs: [run('a')], steps: [step('a', '1')] })
  await worker.round()
  assert.deepEqual(verdicts('a'), ['Facts not_judged', 'Short pass'])
})

test('at most 50 runs wait for the local AI, and the page can say how many were left out', async () => {
  const { db, asked, worker, facts, watch, verdicts } = setup()
  watch(facts.id)
  saveBatch(db, { runs: Array.from({ length: 70 }, (_, i) => run(`r${i}`, { start_us: START + 1000 + i })), steps: Array.from({ length: 70 }, (_, i) => step(`r${i}`, '1')) })
  await worker.round()
  assert.equal(listLiveChecks(db)[0]!.skipped, 20)
  assert.deepEqual([verdicts('r69').length, verdicts('r0').length], [1, 0], 'the newest ones matter most')
  assert.ok(asked.length >= 50)
})

test('one broken run does not stop the others', async (t) => {
  t.mock.method(console, 'error', () => {})
  const { db, worker, rule, watch, verdicts } = setup()
  watch(rule.id)
  saveBatch(db, { runs: [run('bad'), run('good')], steps: [] })
  db.prepare("update runs set output = '{broken' where id = 'bad'").run()
  await worker.round()
  await worker.round()
  assert.deepEqual(verdicts('good'), ['Short pass'])
  assert.equal((db.prepare('select count(*) as n from unseen').get() as { n: number }).n, 0)
})

test('stopping during a check saves nothing, and it is done after the next start', async () => {
  const { db, worker, facts, watch, verdicts } = setup((_, signal) => new Promise((_done, fail) => signal.addEventListener('abort', () => fail(new LocalAiError('Stopped.')))))
  watch(facts.id)
  saveBatch(db, { runs: [run('a')], steps: [step('a', '1')] })
  const round = worker.round()
  await new Promise((done) => setTimeout(done, 20))
  await worker.stop()
  await round
  assert.deepEqual(verdicts('a'), [])
  await createWorker({ db, ai: { ask: async () => ({ reason: 'Fine.', verdict: 'pass' }) } as unknown as LocalAi }).round()
  assert.deepEqual(verdicts('a'), ['Facts pass'])
})

test('a run that changes while it is judged is judged again', async () => {
  let first = true
  const holder: { db?: ReturnType<typeof openDb> } = {}
  const { db, asked, worker, facts, watch, verdicts } = setup(async () => {
    if (first) saveBatch(holder.db!, { runs: [], steps: [step('a', '2', { output: 'lusa' })] }, Date.now() * 1000 + 1000)
    first = false
    return { reason: 'Fine.', verdict: 'pass' }
  })
  holder.db = db
  watch(facts.id)
  saveBatch(db, { runs: [run('a')], steps: [step('a', '1')] })
  await worker.round()
  await new Promise((done) => setTimeout(done, 5))
  await worker.round()
  assert.deepEqual(verdicts('a'), ['Facts pass'])
  assert.match(asked.at(-1)!.user, /lusa/)
})

test('removing a check, a rule or a run cleans up', async () => {
  const { db, worker, rule, facts, watch } = setup()
  watch(rule.id)
  watch(facts.id)
  assert.equal(deleteLiveCheck(db, 'shop', facts.id), true)
  assert.equal(deleteLiveCheck(db, 'shop', facts.id), false)
  archiveCheck(db, rule.id)
  assert.deepEqual(listLiveChecks(db), [])
  saveBatch(db, { runs: [run('a')], steps: [] })
  deleteRuns(db, { ids: ['a'] })
  assert.equal((db.prepare('select count(*) as n from unseen').get() as { n: number }).n, 0)
  await worker.round()
})

test('settings that make no sense are refused', () => {
  const { db, rule } = setup()
  for (const percent of [0, 101, 1.5, '20', null]) assert.throws(() => saveLiveCheck(db, { agent: 'shop', check_id: rule.id, percent } as never), /1 to 100/)
  assert.throws(() => saveLiveCheck(db, { agent: '', check_id: rule.id, percent: 5 }), /agent/)
  assert.throws(() => saveLiveCheck(db, { agent: 'shop', check_id: 'none', percent: 5 }), /no longer exists/)
  const same = saveCheck(db, { name: 'Same', kind: 'equals', config: {} })
  assert.throws(() => saveLiveCheck(db, { agent: 'shop', check_id: same.id, percent: 5 }), /expected answer/)
  saveLiveCheck(db, { agent: 'shop', check_id: rule.id, percent: 5 })
  saveLiveCheck(db, { agent: 'shop', check_id: rule.id, percent: 50 })
  assert.deepEqual(listLiveChecks(db).map((c) => [c.agent, c.check_name, c.percent, c.skipped]), [['shop', 'Short', 50, 0]])
})

test('addresses', async (t) => {
  const app = await startApp()
  t.after(() => app.close())
  const check = saveCheck(app.db, { name: 'Short', kind: 'contains', config: { none: ['maaf'] } })
  const call = (method: string, path: string, body?: object, headers: Record<string, string> = { origin: app.url }) =>
    send(app.port, method, path, { host: `127.0.0.1:${app.port}`, 'content-type': 'application/json', ...headers }, body && JSON.stringify(body))
  const body = { agent: 'shop', check_id: check.id, percent: 10 }
  assert.equal((await call('PUT', '/api/live-checks', body, { authorization: `Bearer ${KEY}` })).status, 403)
  assert.equal((await call('PUT', '/api/live-checks', body)).status, 200)
  const { checks, waiting } = JSON.parse((await call('GET', '/api/live-checks')).text)
  assert.deepEqual([checks.length, checks[0].percent, waiting], [1, 10, 0])
  assert.equal((await call('DELETE', '/api/live-checks', { agent: 'shop', check_id: check.id })).status, 200)
  assert.equal((await call('DELETE', '/api/live-checks', { agent: 'shop', check_id: check.id })).status, 404)
})

test('steps that arrive while the AI is judging do not lose the check', async () => {
  let release = () => {}
  let first = true
  const { db, clock, worker, facts, watch, verdicts } = setup(async () => {
    if (first) { first = false; await new Promise<void>((done) => (release = done)) }
    return { reason: 'Fine.', verdict: 'pass' }
  })
  watch(facts.id)
  saveBatch(db, { runs: [run('a')], steps: [step('a', '1')] })
  const busy = worker.round()
  while (first) await new Promise((done) => setTimeout(done, 1))
  clock.ahead += 60_000_000
  await new Promise((done) => setTimeout(done, 5))
  saveBatch(db, { runs: [run('a')], steps: [step('a', '2')] })
  void createWorker({ db, ai: { ask: () => new Promise(() => {}) } as unknown as LocalAi, now: () => Date.now() * 1000 + clock.ahead }).round()
  while (db.prepare('select 1 from unseen').get()) await new Promise((done) => setTimeout(done, 1))
  release()
  await busy
  await worker.round()
  assert.deepEqual(verdicts('a'), ['Facts pass'])
})
