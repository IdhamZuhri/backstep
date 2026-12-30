import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkAlerts, measure } from '../server/insights/alerts.ts'
import { createWorker } from '../server/insights/worker.ts'
import { sentenceOf } from '../server/insights/sentence.ts'
import type { LocalAi } from '../server/local-ai/ollama.ts'
import { deleteRule, listAlerts, listRules, markAlertsSeen, news, saveRule } from '../server/store/alerts.ts'
import { openDb } from '../server/store/db.ts'
import { archiveCheck, saveCheck, saveResults } from '../server/store/evals.ts'
import { listProblems, setProblemState } from '../server/store/problems.ts'
import { deleteRuns } from '../server/store/transfer.ts'
import { saveBatch } from '../server/store/write.ts'
import type { AlertRule, RunIn, StepIn } from '../server/types.ts'
import { KEY, send, startApp } from './helpers.ts'

const SECOND = 1_000_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const START = Date.now() * 1000

function setup() {
  const db = openDb(':memory:')
  const clock = { now: START }
  let next = 0
  /** Saves runs that began a minute ago. */
  const add = (ok: number, failed: number, over: Partial<RunIn> = {}, step: Partial<StepIn> | null = null) => {
    const runs = Array.from({ length: ok + failed }, (_, i): RunIn => ({
      id: `r${next++}`, agent: 'shop', status: i < ok ? 'ok' : 'error', error: i < ok ? null : 'boom', start_us: clock.now - MINUTE, end_us: clock.now - MINUTE + SECOND, output: 'x', ...over,
    }))
    saveBatch(db, { runs, steps: step ? runs.map((r) => ({ id: 's', run_id: r.id, name: 'find_order', type: 'tool', status: 'ok', start_us: r.start_us!, end_us: r.end_us!, ...step })) : [] }, clock.now)
    return runs.map((r) => r.id)
  }
  const rule = (over: Partial<AlertRule> = {}) => saveRule(db, { agent: 'shop', metric: 'success', bound: 90, minutes: 60, min_runs: 5, ...over } as never)
  const look = () => { checkAlerts(db, clock.now); return listAlerts(db).map((a) => [a.sentence, a.ended_us !== null]) }
  return { db, clock, add, rule, look }
}

test('an alert starts once, stays, and ends when it is good again', () => {
  const { db, clock, add, rule, look } = setup()
  rule()
  assert.deepEqual(look(), [])
  add(9, 1)
  assert.deepEqual(look(), [], 'exactly 90% is not below 90%')
  add(0, 1)
  assert.deepEqual(look(), [['Success of shop is below 90% in the last hour: 82% of 11 runs', false]])
  add(0, 9)
  assert.deepEqual(look(), [['Success of shop is below 90% in the last hour: 82% of 11 runs', false]], 'no second alert while one is open')
  assert.equal(listAlerts(db)[0]!.value, 45, 'the number now')
  clock.now += 2 * HOUR
  look()
  assert.equal(listAlerts(db)[0]!.ended_us, null, 'silence proves nothing')
  add(5, 0)
  look()
  assert.equal(listAlerts(db)[0]!.ended_us, clock.now)
  clock.now += 2 * HOUR
  add(0, 5)
  assert.equal(look().length, 2)
})

test('too few runs say nothing, and other runs do not count', () => {
  const { add, rule, look } = setup()
  rule()
  add(0, 4)
  add(0, 9, { source: 'test' })
  add(0, 9, { source: 'attack' })
  add(0, 9, { agent: 'other' })
  add(0, 9, { status: 'running', end_us: null })
  add(0, 9, { start_us: START - 2 * HOUR })
  assert.deepEqual(look(), [])
  add(0, 1)
  assert.equal(look().length, 1)
})

test('each number is measured and said in words', () => {
  const { db, clock, add } = setup()
  const check = saveCheck(db, { name: 'Facts', kind: 'facts', config: {} })
  const base = { agent: 'shop', check_id: null, minutes: 1440, min_runs: 5, bound: 10 }
  const of = (metric: AlertRule['metric'], over = {}) => measure(db, { ...base, metric, ...over }, clock.now)
  assert.equal(of('slow'), null)
  add(9, 0, {}, {})
  const [slow] = add(1, 0, { end_us: clock.now - MINUTE + 40 * SECOND }, { status: 'error' })
  assert.deepEqual(of('slow'), { value: 40, runs: 10 })
  assert.deepEqual(of('tool_errors'), { value: 10, runs: 10 })
  assert.equal(of('failed_check'), null)
  const judge = (id: string, verdict: 'pass' | 'fail' | 'unsure') => saveResults(db, id, [{ check, outcome: { verdict, reason: '', judged_by: 'ai' } }])
  for (const id of ['r0', 'r1', 'r2', 'r3']) judge(id, 'pass')
  judge(slow!, 'fail')
  judge('r5', 'unsure')
  assert.deepEqual(of('failed_check'), { value: 20, runs: 5 })
  assert.deepEqual(of('failed_check', { check_id: check.id }), { value: 20, runs: 5 })
  assert.equal(of('failed_check', { check_id: 'other' }), null)
  assert.equal(of('cost', { min_runs: 1 }), null, 'nothing with a price')
  add(2, 0, {}, { type: 'model', cost: 1.5, tokens_in: 1 })
  add(1, 0, {}, { type: 'model', model: 'unknown', tokens_in: 1 })
  assert.deepEqual(of('cost', { min_runs: 1 }), { value: 3, runs: 13, unknown: 1 })
  assert.equal(of('success', { agent: null })!.runs, 13, 'all agents')

  const say = (metric: AlertRule['metric'], over = {}) => sentenceOf({ ...base, metric, ...over }, 'Facts')
  assert.equal(say('success', { minutes: 15 }), 'Success of shop is below 10% in the last 15 minutes')
  assert.equal(say('failed_check'), 'Failed checks of shop are above 10% in the last 24 hours')
  assert.equal(say('failed_check', { check_id: 'x', agent: null }), 'The check "Facts" fails in more than 10% of the runs of all agents in the last 24 hours')
  assert.equal(say('slow', { bound: 30, minutes: 10080 }), 'The slowest 5% of the runs of shop take more than 30 seconds in the last 7 days')
  assert.equal(say('cost', { bound: 2.5 }), 'The runs of shop cost more than $2.50 in the last 24 hours')
  assert.equal(say('tool_errors', { minutes: 60 }), 'Tool errors of shop are above 10% in the last hour')
  assert.equal(say('new_problem'), 'A problem of shop is new or came back')
})

test('a cost with unknown prices says so', () => {
  const { add, rule, look } = setup()
  rule({ metric: 'cost', bound: 1, min_runs: 1 })
  add(1, 0, {}, { type: 'model', cost: 2, tokens_in: 1 })
  add(1, 0, {}, { type: 'model', model: 'unknown', tokens_in: 1 })
  assert.deepEqual(look(), [['The runs of shop cost more than $1.00 in the last hour: $2.00 in 2 runs. 1 run has no known price', false]])
})

test('new problems: each one once, not the old ones, and again when it comes back', async () => {
  const { db, clock, look } = setup()
  const worker = createWorker({ db, ai: {} as LocalAi, now: () => clock.now + 10 * SECOND })
  const fail = async (error: string, start_us = clock.now, over = {}) => {
    saveBatch(db, { runs: [{ id: crypto.randomUUID(), agent: 'shop', status: 'error', error, start_us, end_us: start_us + 1, ...over }], steps: [] }, clock.now)
    await worker.round()
  }
  await fail('old secret ali')
  const rule = saveRule(db, { agent: 'shop', metric: 'new_problem' } as never)
  db.prepare('update alert_rules set created_us = ?').run(clock.now + 1)
  clock.now += MINUTE
  await fail('old secret ali')
  await fail('from an import', clock.now - HOUR)
  assert.deepEqual(look(), [])
  await fail('new secret ali')
  await fail('new secret ali')
  await fail('new secret ali', clock.now, { agent: 'other' })
  assert.deepEqual(look(), [['A problem of shop is new or came back', false]])
  assert.match(listAlerts(db)[0]!.problem_title!, /new secret/, 'on the page')
  assert.doesNotMatch(JSON.stringify(news(db).map((n) => n.sentence)), /secret/, 'not in a notification')
  const { id } = listProblems(db, { agent: 'shop' }).find((p) => p.title.includes('new'))!
  setProblemState(db, id, 'fixed')
  look()
  assert.notEqual(listAlerts(db)[0]!.ended_us, null)
  clock.now = Date.now() * 1000 + 5 * MINUTE
  await fail('new secret ali')
  assert.equal(look().length, 2)
  assert.equal(look().length, 2)
  deleteRule(db, rule.id)
})

test('a changed or removed rule ends its alert', () => {
  const { db, add, rule, look } = setup()
  const first = rule()
  const second = rule({ metric: 'tool_errors', bound: 1 })
  add(0, 5, {}, { status: 'error' })
  assert.equal(look().length, 2)
  saveRule(db, { ...first, bound: 0.5 } as never)
  assert.deepEqual(listAlerts(db).map((a) => a.ended_us !== null).sort(), [false, true])
  assert.equal(deleteRule(db, second.id), true)
  assert.equal(deleteRule(db, second.id), false)
  assert.ok(listAlerts(db).every((a) => a.ended_us !== null))
  assert.deepEqual(listRules(db).map((r) => [r.bound, r.sentence]), [[0.5, 'Success of shop is below 0.5% in the last hour']])
  saveRule(db, { ...listRules(db)[0]!, bound: 90, active: false } as never)
  assert.equal(look().filter(([, over]) => !over).length, 0)
})

test('seen alerts leave the news, and an ended one stays until it is seen', () => {
  const { db, add, rule, look } = setup()
  rule()
  add(0, 5)
  look()
  add(95, 0)
  look()
  const [one] = news(db)
  assert.equal(one!.ended_us !== null, true)
  markAlertsSeen(db, [one!.id])
  assert.deepEqual(news(db), [])
  assert.equal(listAlerts(db).length, 1)
})

test('the worker measures by itself', async () => {
  const { db, add, rule } = setup()
  rule()
  add(0, 5)
  await createWorker({ db, ai: {} as LocalAi, now: () => START }).round()
  assert.equal(news(db).length, 1)
})

test('rules that make no sense are refused', () => {
  const { rule } = setup()
  for (const [over, message] of [
    [{ metric: 'mood' }, /metric/], [{ bound: 0 }, /limit/], [{ bound: 101 }, /limit/], [{ bound: '5' }, /limit/], [{ metric: 'cost', bound: -1 }, /limit/], [{ minutes: 7 }, /period/],
    [{ min_runs: 0 }, /runs/], [{ agent: 5 }, /agent/], [{ metric: 'failed_check', check_id: 'none' }, /check/], [{ id: 'none' }, /no longer/],
  ] as const) assert.throws(() => rule(over as never), message, JSON.stringify(over))
  assert.equal(rule({ metric: 'cost', bound: 500, min_runs: undefined } as never).min_runs, 1)
  assert.equal(rule({ min_runs: undefined } as never).min_runs, 5)
})

test('addresses', async (t) => {
  const app = await startApp()
  t.after(() => app.close())
  const call = async (method: string, path: string, body?: object, headers: Record<string, string> = { origin: app.url }) => {
    const reply = await send(app.port, method, path, { host: `127.0.0.1:${app.port}`, 'content-type': 'application/json', ...headers }, body && JSON.stringify(body))
    return { status: reply.status, body: JSON.parse(reply.text) }
  }
  const body = { agent: null, metric: 'success', bound: 90, minutes: 60 }
  const key = { authorization: `Bearer ${KEY}` }
  assert.equal((await call('PUT', '/api/alert-rules', body, key)).status, 403)
  const { id } = (await call('PUT', '/api/alert-rules', body)).body
  assert.deepEqual((await call('GET', '/api/alerts')).body.rules.map((r: AlertRule) => r.id), [id])
  assert.deepEqual((await call('GET', '/api/alerts/news')).body, [])
  saveBatch(app.db, { runs: Array.from({ length: 5 }, (_, i): RunIn => ({ id: `${i}`, agent: 'shop', status: 'error', start_us: Date.now() * 1000 - MINUTE, end_us: Date.now() * 1000 })), steps: [] })
  await call('PUT', '/api/alert-rules', body)
  assert.equal((await call('GET', '/api/alerts/news')).body.length, 2, 'both rules, and a new one is measured at once')
  await call('DELETE', `/api/alert-rules/${(await call('GET', '/api/alerts')).body.rules[1].id}`, {})
  assert.equal((await call('POST', '/api/alerts/seen', {}, key)).status, 403)
  assert.equal((await call('POST', '/api/alerts/seen', { ids: [] })).status, 200)
  assert.equal((await call('DELETE', `/api/alert-rules/${id}`, {}, key)).status, 403)
  assert.equal((await call('DELETE', `/api/alert-rules/${id}`, {})).status, 200)
  assert.equal((await call('DELETE', `/api/alert-rules/${id}`, {})).status, 404)
})

test('a problem that goes on for weeks is new only once, also when old runs are deleted', async () => {
  const { db, clock } = setup()
  const worker = createWorker({ db, ai: {} as LocalAi, now: () => clock.now + 10 * SECOND })
  saveRule(db, { agent: 'shop', metric: 'new_problem' } as never)
  db.prepare('update alert_rules set created_us = ?').run(clock.now - 1)
  const first = clock.now
  for (let half = 0; half < 40; half++) {
    saveBatch(db, { runs: [{ id: `h${half}`, agent: 'shop', version: `1.${half}`, status: 'error', error: 'boom', start_us: clock.now, end_us: clock.now + 1 }], steps: [] }, clock.now)
    await worker.round()
    clock.now += 12 * HOUR
    deleteRuns(db, { before_us: clock.now - 7 * 24 * HOUR })
  }
  assert.equal(listAlerts(db).length, 1)
  const [problem] = listProblems(db, {})
  assert.deepEqual([problem!.first_us, problem!.first_version], [first, '1.0'], 'it began when it began')
})

test('an alert ends when its problem has no runs any more', async () => {
  const { db, clock, look } = setup()
  const worker = createWorker({ db, ai: {} as LocalAi, now: () => clock.now + 10 * SECOND })
  saveRule(db, { agent: 'shop', metric: 'new_problem' } as never)
  db.prepare('update alert_rules set created_us = ?').run(clock.now - 1)
  const save = async (id: string) => { saveBatch(db, { runs: [{ id, agent: 'shop', status: 'error', error: 'boom', start_us: clock.now, end_us: clock.now + 1 }], steps: [] }, clock.now); await worker.round() }
  await save('a')
  deleteRuns(db, { ids: ['a'] })
  assert.deepEqual(look().map(([, over]) => over), [true])
  clock.now += HOUR
  await save('b')
  assert.deepEqual(look().map(([, over]) => over), [false, true], 'and starts again with a later run')
})

test('importing old failures is not news', async () => {
  const { db, clock, look } = setup()
  const worker = createWorker({ db, ai: {} as LocalAi, now: () => clock.now + 10 * SECOND })
  saveRule(db, { agent: 'shop', metric: 'new_problem' } as never)
  db.prepare('update alert_rules set created_us = ?').run(clock.now - 30 * 24 * HOUR)
  const save = async (error: string, ago: number) => { saveBatch(db, { runs: [{ id: error, agent: 'shop', status: 'error', error, start_us: clock.now - ago, end_us: clock.now - ago + 1 }], steps: [] }, clock.now); await worker.round() }
  for (const error of ['one', 'two', 'three']) await save(error, 20 * 24 * HOUR)
  assert.deepEqual(look(), [])
  await save('today', HOUR)
  assert.equal(look().length, 1)
})

test('a rule whose check was removed can still be turned off', () => {
  const { db, rule } = setup()
  const check = saveCheck(db, { name: 'Facts', kind: 'facts', config: {} })
  const made = rule({ metric: 'failed_check', check_id: check.id })
  archiveCheck(db, check.id)
  assert.equal(saveRule(db, { ...made, active: false }).active, false)
  assert.throws(() => rule({ metric: 'failed_check', check_id: check.id }), /no longer/)
})

test('only the alerts that were shown are marked as seen', () => {
  const { db, add, rule, look } = setup()
  rule()
  add(0, 5, {}, { status: 'error' })
  look()
  const shown = news(db).map((a) => a.id)
  rule({ metric: 'tool_errors', bound: 1 })
  look()
  markAlertsSeen(db, shown)
  assert.deepEqual(news(db).map((a) => a.sentence.slice(0, 11)), ['Tool errors'])
  assert.throws(() => markAlertsSeen(db, 'all' as never), /ids/)
})
