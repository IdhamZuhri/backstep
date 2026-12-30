import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { LocalAiError, type LocalAi } from '../server/local-ai/ollama.ts'
import { saveResults } from '../server/store/evals.ts'
import { saveBatch } from '../server/store/write.ts'
import type { RunIn } from '../server/types.ts'
import { KEY, send, startApp } from './helpers.ts'

let app: Awaited<ReturnType<typeof startApp>>
let verdicts: (string | Error)[] = []
const ai: LocalAi = {
  chat: async () => assert.fail('not used'), models: async () => [],
  ask: async () => {
    await sleep(5)
    const next = verdicts.shift() ?? 'pass'
    if (next instanceof Error) throw next
    return { reason: 'because', verdict: next } as never
  },
  state: async () => ({ running: true, model: 'm', hasModel: true, loaded: true, waiting: 0 }),
}
before(async () => void (app = await startApp({ ai })))
after(() => app.close())

const run = (id: string, over: Partial<RunIn> = {}): RunIn => ({ id, agent: 'kedai', status: 'ok', start_us: 5, end_us: 6, input: 'soalan', output: 'Boleh pulangkan', ...over })
async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = { origin: app.url }) {
  const reply = await send(app.port, method, path, headers, body === undefined ? undefined : JSON.stringify(body))
  return { status: reply.status, body: JSON.parse(reply.text) }
}
const ok = async (...args: Parameters<typeof call>) => {
  const reply = await call(...args)
  assert.equal(reply.status, 200, JSON.stringify(reply.body))
  return reply.body
}
async function idle() {
  while ((await ok('GET', '/api/ai')).checking) await sleep(10)
}

test('nothing can be changed from another website or without the key', async () => {
  // The rule behind an automatic check: an agent must not loosen it.
  for (const [method, path] of [['PUT', '/api/checks'], ['DELETE', '/api/checks/x']] as const) assert.equal((await call(method, path, {}, { authorization: `Bearer ${KEY}` })).status, 403, path)
  const routes: [string, string][] = [
    ['POST', '/api/checks/try'], ['POST', '/api/runs/check'], ['PUT', '/api/runs/x/rating'], ['PUT', '/api/runs/x/results/y'],
    ['PUT', '/api/test-sets'], ['DELETE', '/api/test-sets/x'], ['POST', '/api/test-sets/x/examples'], ['POST', '/api/test-sets/import'],
  ]
  for (const [method, path] of routes) {
    assert.equal((await call(method, path, {}, { origin: 'http://evil.example' })).status, 403, path)
    assert.equal((await call(method, path, {}, {})).status, 403, path)
    assert.notEqual((await call(method, path, {}, { authorization: `Bearer ${KEY}` })).status, 403, path)
  }
})

test('make checks, judge stored runs, and give your own opinion', async () => {
  saveBatch(app.db, { runs: [run('a'), run('b', { output: 'Tak boleh' })], steps: [] })
  const words = await ok('PUT', '/api/checks', { name: 'Says yes', kind: 'contains', config: { all: ['boleh'], none: ['tak'] } })
  const judge = await ok('PUT', '/api/checks', { name: 'Relevant', kind: 'relevant' })
  assert.match((await call('PUT', '/api/checks', { name: 'x', kind: 'contains' })).body.error, /word/)
  assert.deepEqual((await ok('GET', '/api/checks')).map((c: { name: string }) => c.name), ['Relevant', 'Says yes'])
  assert.equal((await ok('POST', '/api/checks/try', { kind: 'contains', config: { any: ['tak'] }, run_id: 'b' })).verdict, 'pass')

  verdicts = ['pass', 'pass', 'pass', 'fail']
  assert.deepEqual(await ok('POST', '/api/runs/check', { run_ids: ['a', 'b', 'gone'], check_ids: [words.id, judge.id] }), { started: 2 })
  assert.equal((await ok('GET', '/api/ai')).checking.total, 2)
  await idle()
  const results = async (id: string) => (await ok('GET', `/api/runs/${id}`)).results.map((r: { check_name: string; verdict: string; agree: boolean | null }) => [r.check_name, r.verdict, r.agree])
  assert.deepEqual(await results('a'), [['Says yes', 'pass', null], ['Relevant', 'pass', null]])
  assert.deepEqual(await results('b'), [['Says yes', 'fail', null], ['Relevant', 'unsure', null]])

  const ids = async (query: string) => (await ok('GET', `/api/runs?${query}`)).runs.map((r: { id: string }) => r.id).sort().join('')
  assert.equal(await ids('failed_check=any'), 'b')
  assert.equal(await ids(`failed_check=${words.id}`), 'b')
  assert.equal(await ids(`failed_check=${judge.id}`), '')
  assert.equal(await ids('review=unsure'), 'b')
  assert.equal(await ids('review=unrated'), 'ab')
  assert.deepEqual(await ok('PUT', '/api/runs/a/rating', { thumb: 'up', note: 'baik', corrected: '' }).then((r) => [r.run_id, r.thumb, r.note]), ['a', 'up', 'baik'])
  assert.equal(await ids('review=unrated'), 'b')
  assert.equal((await ok('GET', '/api/runs/a')).rating.note, 'baik')
  assert.deepEqual((await ok('GET', '/api/runs?review=failed')).runs.map((r: { id: string; failed_checks: number }) => [r.id, r.failed_checks]), [['b', 1]])

  await ok('PUT', `/api/runs/a/results/${judge.id}`, { agree: false })
  assert.deepEqual((await results('a'))[1], ['Relevant', 'pass', false])
  await ok('DELETE', `/api/checks/${words.id}`)
  assert.equal((await ok('GET', '/api/checks')).length, 1)
  assert.equal((await results('a')).length, 2, 'earlier results stay')
  assert.equal((await call('DELETE', `/api/checks/${words.id}`)).status, 404)
})

test('when the AI is off, rule checks still work', async () => {
  saveBatch(app.db, { runs: [run('off')], steps: [] })
  const [judge] = await ok('GET', '/api/checks')
  const rule = await ok('PUT', '/api/checks', { name: 'No errors', kind: 'no_errors' })
  verdicts = [new LocalAiError('Ollama is not running.')]
  await ok('POST', '/api/runs/check', { run_ids: ['off'], check_ids: [judge.id, rule.id] })
  await idle()
  assert.deepEqual((await ok('GET', '/api/runs/off')).results.map((r: { verdict: string; reason: string }) => [r.verdict, r.reason]), [['not_judged', 'Ollama is not running.'], ['pass', 'No errors']])
})

test('judge accuracy needs 20 opinions', async () => {
  const check = await ok('PUT', '/api/checks', { name: 'Tone', kind: 'tone', config: { tone: 'mesra' } })
  for (let i = 0; i < 20; i++) {
    saveBatch(app.db, { runs: [run(`t${i}`)], steps: [] })
    saveResults(app.db, `t${i}`, [{ check, outcome: { verdict: 'pass', reason: '', judged_by: 'ai' } }])
    if (i < 19) await ok('PUT', `/api/runs/t${i}/results/${check.id}`, { agree: i > 1 })
  }
  const find = async () => (await ok('GET', '/api/checks/accuracy')).find((a: { check_id: string }) => a.check_id === check.id)
  assert.deepEqual(await find(), { check_id: check.id, agreed: 17, total: 19, rate: null })
  await ok('PUT', `/api/runs/t19/results/${check.id}`, { agree: true })
  assert.deepEqual(await find(), { check_id: check.id, agreed: 18, total: 20, rate: 0.9 })
})

test('test sets', async () => {
  const set = await ok('PUT', '/api/test-sets', { name: 'Kedai', agent: 'kedai', examples: [{ input: 'satu' }] })
  assert.deepEqual(await ok('POST', `/api/test-sets/${set.id}/examples`, { run_ids: ['a', 'b'] }), { added: 2 })
  assert.equal((await ok('GET', `/api/test-sets/${set.id}`)).examples.length, 3)
  const file = await ok('GET', `/api/test-sets/${set.id}/export`)
  assert.equal((await ok('POST', '/api/test-sets/import', file)).examples.length, 3)
  assert.equal((await ok('GET', '/api/test-sets')).length, 2)
  await ok('DELETE', `/api/test-sets/${set.id}`)
  assert.equal((await call('GET', `/api/test-sets/${set.id}`)).status, 404)
})

test('test runs do not change the overview of real use', async () => {
  saveBatch(app.db, { runs: [run('live', { agent: 'x', version: '1' }), run('try', { agent: 'x', version: '2', source: 'test', status: 'error' })], steps: [] })
  const view = await ok('GET', '/api/overview?agent=x')
  assert.deepEqual([view.total, view.error, view.versions.map((v: { version: string }) => v.version)], [1, 0, ['1']])
  assert.deepEqual((await ok('GET', '/api/runs?agent=x&source=test')).runs.map((r: { id: string }) => r.id), ['try'])
  assert.equal((await call('GET', '/api/runs?source=bad')).status, 400)
})

test('the tools an agent has used can be listed, and the judge model changed', async () => {
  saveBatch(app.db, { runs: [run('tools', { agent: 'y' })], steps: ['b', 'a', 'b'].map((name, i) => ({ id: `${i}`, run_id: 'tools', name, type: 'tool' as const, status: 'ok' as const, start_us: 5 })) })
  assert.deepEqual(await ok('GET', '/api/tools?agent=y'), ['a', 'b'])
  assert.equal((await ok('GET', '/api/settings')).judge_model, 'qwen3.5:4b')
  assert.equal((await ok('PUT', '/api/settings', { judge_model: 'other:8b' })).judge_model, 'other:8b')
  assert.equal((await call('PUT', '/api/settings', { judge_model: ' ' })).status, 400)
})
