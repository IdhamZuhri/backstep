import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createWorker } from '../server/insights/worker.ts'
import { LocalAiError, type LocalAi } from '../server/local-ai/ollama.ts'
import type { Asker } from '../server/runner/ask.ts'
import { createRunner } from '../server/runner/experiment.ts'
import { retest } from '../server/runner/retest.ts'
import { openDb } from '../server/store/db.ts'
import { getExperiment, getTestSet, saveCheck, saveRating, saveResults, saveTarget } from '../server/store/evals.ts'
import { getProblem, listProblems } from '../server/store/problems.ts'
import { savePrompt, setLive } from '../server/store/prompts.ts'
import { saveBatch } from '../server/store/write.ts'
import type { RunIn, StepIn } from '../server/types.ts'
import { KEY, send, startApp } from './helpers.ts'

const START = Date.now() * 1000 - 3_600_000_000
interface Asked { run_id: string; input: unknown; signal: AbortSignal; source?: string }
type Agent = (asked: Asked) => { output: unknown } | { error: string } | Promise<{ output: unknown } | { error: string }>

function setup() {
  const db = openDb(':memory:')
  const now = () => Date.now() * 1000
  const save = (id: string, input: unknown, over: Partial<RunIn> = {}, steps: Partial<StepIn>[] = [{}]) => saveBatch(db, {
    runs: [{ id, agent: 'shop', status: 'ok', start_us: now(), end_us: now() + 5, input, output: 'Boleh', ...over }],
    steps: steps.map((more, i) => ({ id: `${i}`, run_id: id, name: 'find_order', type: 'tool', status: 'ok', start_us: now(), end_us: now() + 1, input: { i }, ...more })),
  })
  /** What the agent does when it is asked again. */
  const box: { agent: Agent; ai: () => unknown } = { agent: () => ({ output: '' }), ai: () => { throw new LocalAiError('Ollama is not running.') } }
  const asker = { ask: async (_: unknown, asked: Asked) => box.agent(asked), inTurn: (_: string, work: () => Promise<void>) => work() } as unknown as Asker
  const ai = { ask: async () => box.ai() } as unknown as LocalAi
  const runner = createRunner({ db, ai, asker, traceWaitMs: 0 })
  const worker = createWorker({ db, ai, now: () => now() + 60_000_000 })
  saveTarget(db, 'shop', { kind: 'address', url: 'http://127.0.0.1:4799/' })

  const broken = { status: 'error', error: 'No connection to orders' } as const
  const good: Agent = ({ run_id, input }) => { save(run_id, input, { source: 'test' }); return { output: 'Boleh' } }
  const bad: Agent = ({ run_id, input }) => { save(run_id, input, { source: 'test', output: null, ...broken }, [broken]); return { error: broken.error } }
  const fails = async (inputs: unknown[], over: Partial<RunIn> = {}) => {
    inputs.forEach((input, i) => save(crypto.randomUUID(), input, { output: null, start_us: START + i, ...broken, ...over }, [broken]))
    await worker.round()
    return listProblems(db, {})[0]!.id
  }
  const again = async (id: string, agent: Agent, body = {}) => {
    box.agent = agent
    const { experiment_id } = retest(db, runner, id, body)
    for (let i = 0; i < 400; i++) {
      const e = getExperiment(db, experiment_id)!
      if (e.status === 'done' || e.status === 'stopped') return e
      await sleep(5)
    }
    throw new Error('not finished')
  }
  const state = (id: string) => getProblem(db, id)!.state
  return { db, box, runner, worker, save, good, bad, fails, again, state }
}

test('a problem stays open until every try passes, then it is fixed, and comes back with a later failure', async () => {
  const s = setup()
  const id = await s.fails(['Where is 1?', 'Mana 2?', 'Where is 1?'])
  const first = await s.again(id, s.bad)
  assert.deepEqual([first.total, first.set_name, first.items.every((i) => i.verdict === 'fail')], [6, 'Problem: find_order fails: No connection to orders', true])
  assert.equal(s.state(id), 'open')
  let tries = 0
  await s.again(id, (asked) => (++tries === 6 ? s.bad(asked) : s.good(asked)))
  assert.equal(s.state(id), 'open', '5 of 6 is not enough')

  await s.again(id, s.good)
  const { state, fixed_us, retests } = getProblem(s.db, id)!
  assert.equal(state, 'fixed')
  assert.deepEqual(retests.map((r) => [r.questions, r.total, r.passed, r.failed, r.proven]), [[2, 6, 6, 0, true], [2, 6, 5, 1, false], [2, 6, 0, 6, false]], 'the newest first')
  assert.equal(fixed_us, retests[0]!.started_us)

  // Failures of a test never count.
  s.save('t', 'x', { source: 'test', status: 'error', error: 'No connection to orders' })
  await s.fails(['old one'])
  assert.equal(s.state(id), 'fixed', 'from before the fix')
  await s.fails(['Where is 9?'], { start_us: Date.now() * 1000 + 1000 })
  const back = getProblem(s.db, id)!
  assert.deepEqual([back.state, back.back_us !== null], ['open', true])
})

test('nothing but a real answer proves a fix', async () => {
  const s = setup()
  const id = await s.fails(['Mana 2?'])
  const cases: Record<string, Agent> = {
    'an empty answer': ({ run_id, input }) => { s.save(run_id, input, { source: 'test', output: ' ' }); return { output: ' ' } },
    'another error': ({ run_id, input }) => { s.save(run_id, input, { source: 'test', status: 'error', error: 'out of memory' }); return { error: 'out of memory' } },
    'an agent that is not reached': ({ run_id, input }) => { s.save(run_id, input, { source: 'test', status: 'error', error: 'refused' }, []); return { error: 'Could not reach the agent' } },
    'no steps': ({ run_id, input }) => { s.save(run_id, input, { source: 'test' }, []); return { output: 'Boleh' } },
    'nothing stored': () => ({ output: 'Boleh' }),
    'a new problem instead': ({ run_id, input }) => { s.save(run_id, input, { source: 'test' }, Array.from({ length: 6 }, () => ({ input: { same: 1 } }))); return { output: 'Boleh' } },
  }
  for (const [name, agent] of Object.entries(cases)) {
    await s.again(id, agent)
    assert.equal(s.state(id), 'open', name)
  }
})

test('a loop is only fixed when it is gone', async () => {
  const s = setup()
  const loop = Array.from({ length: 6 }, () => ({ input: { same: 1 } }))
  s.save('a', 'Mana 1?', { start_us: START }, loop)
  await s.worker.round()
  const { id } = listProblems(s.db, {})[0]!
  await s.again(id, ({ run_id, input }) => { s.save(run_id, input, { source: 'test' }, loop); return { output: 'Boleh' } })
  assert.equal(s.state(id), 'open')
  await s.again(id, s.good)
  assert.equal(s.state(id), 'fixed')
})

test('a stopped retest proves nothing', async () => {
  const s = setup()
  const id = await s.fails(['Mana 1?', 'Mana 2?'])
  let count = 0
  s.box.agent = async (asked) => {
    if (++count < 3) return s.good(asked)
    await new Promise((done) => asked.signal.addEventListener('abort', done))
    return { error: 'stopped' }
  }
  const { experiment_id } = retest(s.db, s.runner, id, {})
  assert.throws(() => retest(s.db, s.runner, id, {}), /already/)
  while (count < 3) await sleep(5)
  await s.runner.stop(experiment_id)
  assert.equal(getExperiment(s.db, experiment_id)!.status, 'stopped')
  assert.equal(s.state(id), 'open')
})

test('a failure while the retest runs keeps the problem open', async () => {
  const s = setup()
  const id = await s.fails(['Mana 1?'])
  let live = false
  await s.again(id, async (asked) => {
    if (!live) { live = true; await s.fails(['Mana 7?'], { start_us: Date.now() * 1000 + 1000 }) }
    return s.good(asked)
  })
  assert.equal(s.state(id), 'open')
})

test('the test set is reused and filled up, without the same question twice', async () => {
  const s = setup()
  const id = await s.fails([{ a: 1, b: 2 }, { b: 2, a: 1 }, 'Mana 1?', null])
  const first = await s.again(id, s.bad)
  assert.equal(getTestSet(s.db, first.set_id)!.examples.length, 2)
  await s.fails(Array.from({ length: 12 }, (_, i) => `Mana ${i}?`))
  const second = await s.again(id, s.bad)
  assert.equal(second.set_id, first.set_id)
  const set = getTestSet(s.db, first.set_id)!
  assert.equal(set.examples.length, 10)
  assert.equal(new Set(set.examples.map((e) => JSON.stringify(e.input))).size, 10)
})

test('a failed check is judged again with that check', async () => {
  const s = setup()
  const check = saveCheck(s.db, { name: 'Sopan', kind: 'custom', config: { rule: 'polite' } })
  s.save('a', 'Mana 1?', { start_us: START })
  saveResults(s.db, 'a', [{ check, outcome: { verdict: 'fail', reason: 'kasar', judged_by: 'ai' } }])
  await s.worker.round()
  const { id } = listProblems(s.db, {})[0]!
  const off = await s.again(id, s.good)
  assert.deepEqual([s.state(id), off.items[0]!.verdict], ['open', 'unsure'], 'without the local AI nobody can tell')
  s.box.ai = () => ({ verdict: 'fail', reason: 'kasar' })
  await s.again(id, s.good)
  assert.equal(s.state(id), 'open')
  s.box.ai = () => ({ verdict: 'pass', reason: 'sopan' })
  await s.again(id, s.good)
  assert.equal(s.state(id), 'fixed')
})

test('an answer that you marked as wrong needs your right answer', async () => {
  const s = setup()
  s.box.ai = () => ({ verdict: 'pass', reason: 'same' })
  s.save('a', 'Mana 1?', { start_us: START })
  saveRating(s.db, { run_id: 'a', thumb: 'down', note: '', corrected: '' })
  await s.worker.round()
  const { id } = listProblems(s.db, {})[0]!
  const e = await s.again(id, s.good)
  assert.match(e.items[0]!.outcomes[0]!.reason, /right answer/)
  assert.equal(s.state(id), 'open')
  saveRating(s.db, { run_id: 'a', thumb: 'down', note: '', corrected: 'Esok' })
  assert.equal((await s.again(id, s.good)).items[0]!.expected, 'Esok')
  assert.equal(s.state(id), 'fixed')
})

test('a prompt version that is not live does not close the problem', async () => {
  const s = setup()
  const id = await s.fails(['Mana 1?'])
  for (const text of ['lama', 'baru']) savePrompt(s.db, { name: 'support', text })
  setLive(s.db, 'support', 1)
  await s.again(id, s.good, { prompt: 'support@2' })
  assert.deepEqual([s.state(id), getProblem(s.db, id)!.retests[0]!.passed], ['open', 3])
})

test('a question from a longer conversation is marked', async () => {
  const s = setup()
  s.save('first', 'Hai', { conversation_id: 'c', start_us: START - 1000 })
  const id = await s.fails(['Dan yang itu?'], { conversation_id: 'c' })
  const e = await s.again(id, s.good)
  assert.match(e.note, /1 question.*without its earlier messages/)
  assert.deepEqual(getTestSet(s.db, e.set_id)!.examples[0]!.tags, ['asked without its earlier messages'])
})

test('only a retest makes this check', () => {
  const { db } = setup()
  assert.throws(() => saveCheck(db, { name: 'x', kind: 'not_again', config: { signature: 'a', title: 'b' } }), /retest/)
})

test('it says what is missing', async () => {
  const s = setup()
  const id = await s.fails([null])
  assert.throws(() => retest(s.db, s.runner, id, {}), /question/)
  s.db.exec('delete from targets')
  assert.throws(() => retest(s.db, s.runner, id, {}), /how to reach shop/)
  assert.equal(s.db.prepare('select count(*) as n from test_sets').get()!.n, 0)
})

test('addresses', async (t) => {
  const s = setup()
  const id = await s.fails(['Mana 1?'])
  const app = await startApp({ db: s.db, ai: {} as LocalAi, traceWaitMs: 10 })
  t.after(async () => { await app.stopTests(); await app.close() })
  const post = (path: string, headers: Record<string, string>) => send(app.port, 'POST', path, { host: `127.0.0.1:${app.port}`, 'content-type': 'application/json', ...headers }, '{"version":"2"}')
  assert.equal((await post(`/api/problems/${id}/retest`, { authorization: `Bearer ${KEY}` })).status, 403)
  assert.equal((await post('/api/problems/none/retest', { origin: app.url })).status, 404)
  const reply = await post(`/api/problems/${id}/retest`, { origin: app.url })
  assert.equal(reply.status, 200, reply.text)
  assert.equal(getExperiment(s.db, JSON.parse(reply.text).experiment_id)!.version, '2')
})

test('an agent that never reports its end proves nothing, although it answers', async (t) => {
  const s = setup()
  // Its last messages are lost: a step has begun, and nobody hears how it or the run ended.
  const lose = (id: string, input: unknown, over: Partial<RunIn>) => s.save(id, input, { status: 'running', end_us: null, output: null, ...over }, [{ name: 'chat', type: 'model' }])
  lose('live', 'Mana 1?', { start_us: START })
  s.db.exec('update runs set updated_us = 1')
  await s.worker.round()
  const { id, title } = listProblems(s.db, {})[0]!
  assert.equal(title, 'Stops during chat')

  const agent = createServer(async (req, res) => {
    let text = ''
    for await (const part of req) text += part
    const { run_id, input } = JSON.parse(text)
    lose(run_id, input, { source: 'test' })
    res.setHeader('content-type', 'application/json').end('{"output":"Esok"}')
  }).listen(0, '127.0.0.1')
  await once(agent, 'listening')
  const app = await startApp({ db: s.db, ai: {} as LocalAi, traceWaitMs: 10 })
  t.after(async () => { await app.stopTests(); await app.close(); agent.close() })
  saveTarget(s.db, 'shop', { kind: 'address', url: `http://127.0.0.1:${(agent.address() as AddressInfo).port}/` })
  await send(app.port, 'POST', `/api/problems/${id}/retest`, { origin: app.url, 'content-type': 'application/json' }, '{}')
  for (let i = 0; i < 400 && getProblem(s.db, id)!.retests[0]!.status !== 'done'; i++) await sleep(10)
  const { state, retests } = getProblem(s.db, id)!
  assert.deepEqual([state, retests[0]!.done, retests[0]!.passed], ['open', 3, 0])
})

test('questions that are not the same as in real use do not close a problem, and the page says why', async () => {
  const alone = setup()
  alone.save('first', 'Hai', { conversation_id: 'c', start_us: START - 1000 })
  const one = await alone.fails(['Dan yang itu?'], { conversation_id: 'c' })
  await alone.again(one, alone.good)
  assert.deepEqual([alone.state(one), getProblem(alone.db, one)!.retests[0]!.passed], ['open', 3])
  assert.match(getProblem(alone.db, one)!.retests[0]!.caveat!, /without/)

  const hidden = setup()
  const two = await hidden.fails(['My phone is [hidden: phone], where is my order?'])
  await hidden.again(two, hidden.good)
  assert.equal(hidden.state(two), 'open')
  assert.match(getProblem(hidden.db, two)!.retests[0]!.caveat!, /hidden/)
})

test('a new right answer replaces the old one, and a question that is right after all is dropped', async () => {
  const s = setup()
  s.box.ai = () => ({ verdict: 'pass', reason: 'same' })
  const rate = async (run_id: string, thumb: 'up' | 'down', corrected: string) => { saveRating(s.db, { run_id, thumb, note: '', corrected }); await s.worker.round() }
  s.save('a', 'Mana 1?', { start_us: START })
  s.save('b', 'Mana 2?', { start_us: START + 1 })
  await rate('a', 'down', '60 hari')
  await rate('b', 'down', '')
  const { id } = listProblems(s.db, {})[0]!
  await s.again(id, s.good)
  assert.equal(s.state(id), 'open')
  await rate('a', 'down', '30 hari')
  await rate('b', 'up', '')
  const e = await s.again(id, s.good)
  assert.deepEqual([...new Set(e.items.map((i) => `${i.input} ${i.expected}`))], ['Mana 1? 30 hari'])
  assert.equal(s.state(id), 'fixed')
})
