import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { createLocalAi, type LocalAi } from '../server/local-ai/ollama.ts'
import { markStopped } from '../server/runner/experiment.ts'
import type { ExperimentDetail } from '../server/types.ts'
import { KEY, send, startApp } from './helpers.ts'

let app: Awaited<ReturnType<typeof startApp>>
const folder = mkdtempSync(join(tmpdir(), 'clearun experiment '))
const ai: LocalAi = { chat: async () => assert.fail('not used'), models: async () => [], ask: async () => ({ reason: 'ok', verdict: 'pass' }) as never, state: async () => ({ running: true, model: 'm', hasModel: true, loaded: true, waiting: 0 }) }
before(async () => {
  app = await startApp({ ai, traceWaitMs: 500 })
  // Without the kit.
  writeFileSync(join(folder, 'plain.mjs'), `
import { appendFileSync } from 'node:fs'
let text = ''; for await (const part of process.stdin) text += part
const { input, version } = JSON.parse(text)
appendFileSync('log', input + ' start\\n')
if (input === 'crash') throw new Error('stok habis')
if (input === 'hang') await new Promise((done) => setTimeout(done, 60000))
if (input === 'slow') await new Promise((done) => setTimeout(done, 400))
appendFileSync('log', input + ' end\\n')
console.log(JSON.stringify({ output: 'jawapan ' + input + ' ' + version }))`)
  writeFileSync(join(folder, 'kit.ts'), `
import { trace, step, serve } from ${JSON.stringify(pathToFileURL(resolve('kits/js/clearun.ts')).href)}
await serve(trace({ agent: 'code name' }, async (q: string) => { await step('find', { type: 'tool' }, async () => 1); return 'Boleh ' + q }))`)
})
after(async () => {
  await app.close()
  rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = { origin: app.url }) {
  const reply = await send(app.port, method, path, headers, body === undefined ? undefined : JSON.stringify(body))
  return { status: reply.status, body: JSON.parse(reply.text) }
}
const ok = async (...args: Parameters<typeof call>) => {
  const reply = await call(...args)
  assert.equal(reply.status, 200, JSON.stringify(reply.body))
  return reply.body
}
const answers = { kind: 'contains', config: { any: ['jawapan', 'boleh'] } }
async function makeSet(agent: string, inputs: string[], file = 'plain.mjs') {
  await ok('PUT', `/api/targets/${agent}`, { kind: 'command', command: `node ${file}`, folder })
  return ok('PUT', '/api/test-sets', { name: agent, agent, examples: inputs.map((input) => ({ input, checks: [answers] })) })
}
const start = async (set_id: string, over = {}) => (await ok('POST', '/api/experiments', { set_id, version: '2', repeats: 1, ...over })).id as string
const read = (id: string): Promise<ExperimentDetail> => ok('GET', `/api/experiments/${id}`)
async function finished(id: string) {
  for (let i = 0; i < 400; i++) {
    const found = await read(id)
    if (found.status === 'done' || found.status === 'stopped') return found
    await sleep(50)
  }
  throw new Error('the experiment did not finish')
}
const log = () => (existsSync(join(folder, 'log')) ? readFileSync(join(folder, 'log'), 'utf8').trim().split('\n') : [])

test('every example is repeated, and a crash or timeout does not affect the others', async () => {
  const set = await makeSet('plain', ['satu', 'crash', 'hang'])
  const e = await finished(await start(set.id, { repeats: 2, parallel: 4, timeout_s: 4 }))
  assert.deepEqual([e.status, e.total, e.items.length, e.version, e.set_name], ['done', 6, 6, '2', 'plain'])
  const of = (input: string) => e.items.filter((i) => i.input === input)
  assert.deepEqual(of('satu').map((i) => [i.repeat, i.status, i.verdict, i.outcomes.map((o) => o.verdict)]), [[1, 'done', 'pass', ['pass']], [2, 'done', 'pass', ['pass']]])
  assert.ok(of('crash').every((i) => i.verdict === 'fail' && /stok habis/.test(i.error!)))
  assert.ok(of('hang').every((i) => i.verdict === 'fail' && /4 seconds/.test(i.error!)))
  // An agent without the kit still gets a run to look at.
  const { run, results } = await ok('GET', `/api/runs/${of('satu')[0]!.run_id}`)
  assert.deepEqual([run.agent, run.source, run.status, run.input, run.output, results.length], ['plain', 'test', 'ok', 'satu', 'jawapan satu 2', 1])
  assert.equal((await ok('GET', `/api/runs/${of('crash')[0]!.run_id}`)).run.status, 'error')
})

test('an agent with the kit shows its steps in the same run', async () => {
  const set = await makeSet('kit', ['satu'], 'kit.ts')
  const [item] = (await finished(await start(set.id))).items
  const { run, tree } = await ok('GET', `/api/runs/${item!.run_id}`)
  assert.deepEqual([run.version, run.source, run.step_count, tree[0].children[0].name], ['2', 'test', 2, 'find'])
  assert.equal(item!.verdict, 'pass')
  assert.ok(item!.ms! < 3000)
})

test('later changes to the set do not change what was tested', async () => {
  const set = await makeSet('frozen', ['satu'])
  const id = await start(set.id)
  await ok('PUT', '/api/test-sets', { ...set, examples: [{ ...set.examples[0], input: 'lain', checks: [] }] })
  const e = await finished(id)
  assert.deepEqual([e.items[0]!.input, e.items[0]!.outcomes.length], ['satu', 1])
  await ok('DELETE', `/api/test-sets/${set.id}`)
  assert.equal((await read(id)).set_name, 'frozen')
})

test('stopping ends the running program and keeps what is finished', async () => {
  const set = await makeSet('stop', ['satu', 'hang', 'dua'])
  const id = await start(set.id)
  for (let i = 0; i < 200 && !(await read(id)).items.some((item) => item.input === 'satu' && item.status === 'done' ); i++) await sleep(50)
  await sleep(300)
  const before = performance.now()
  await ok('POST', `/api/experiments/${id}/stop`, {})
  const e = await finished(id)
  assert.ok(performance.now() - before < 2000)
  assert.deepEqual([e.status, ...e.items.map((i) => [i.input, i.status, i.verdict])], ['stopped', ['satu', 'done', 'pass'], ['hang', 'stopped', null], ['dua', 'stopped', null]])
})

test('stopping takes no time while the local AI is busy with something else', async (t) => {
  const model = createServer((req, res) => void (req.url === '/api/chat' || res.end('{"models":[]}'))).listen(0, '127.0.0.1') // never writes an answer
  await new Promise((done) => model.once('listening', done))
  const busy = createLocalAi({ url: `http://127.0.0.1:${(model.address() as AddressInfo).port}`, model: () => 'm' })
  const other = await startApp({ ai: busy, traceWaitMs: 100 })
  const leave = new AbortController()
  const someone = busy.ask({ system: 's', user: 'u', schema: {} }, leave.signal).catch(() => {})
  t.after(async () => {
    leave.abort()
    await someone
    await other.close()
    model.closeAllConnections()
    model.close()
  })
  const page = async (method: string, path: string, body?: unknown) => {
    const reply = await send(other.port, method, path, { origin: other.url }, body === undefined ? undefined : JSON.stringify(body))
    assert.equal(reply.status, 200, reply.text)
    return JSON.parse(reply.text)
  }
  await page('PUT', '/api/targets/busy', { kind: 'command', command: 'node plain.mjs', folder })
  const set = await page('PUT', '/api/test-sets', { name: 'busy', agent: 'busy', examples: [{ input: 'satu', checks: [{ kind: 'relevant', config: {} }] }] })
  const { id } = await page('POST', '/api/experiments', { set_id: set.id, version: '1', repeats: 1 })
  for (let i = 0; i < 200 && (await busy.state()).waiting < 2; i++) await sleep(25)
  assert.equal((await busy.state()).waiting, 2, 'the judge waits for its turn')
  const before = performance.now()
  await page('POST', `/api/experiments/${id}/stop`, {})
  for (let i = 0; i < 100 && (await page('GET', `/api/experiments/${id}`)).status !== 'stopped'; i++) await sleep(25)
  assert.equal((await page('GET', `/api/experiments/${id}`)).status, 'stopped')
  assert.ok(performance.now() - before < 1500)
})

test('experiments of the same agent wait for each other', async () => {
  const set = await makeSet('queue', ['slow'])
  const length = log().length
  const ids = [await start(set.id), await start(set.id)]
  assert.equal((await read(ids[1]!)).status, 'waiting')
  await Promise.all(ids.map(finished))
  assert.deepEqual(log().slice(length), ['slow start', 'slow end', 'slow start', 'slow end'])
})

test('after a restart an unfinished experiment is stopped', async () => {
  app.db.exec(`insert into experiments(id, set_id, set_name, agent, status, repeats, parallel, timeout_s, started_us, total) values('lost', 's', 'S', 'a', 'running', 1, 1, 9, 1, 2);
    insert into experiment_items(experiment_id, example_id, repeat, position, input, checks, run_id, status, verdict) values('lost', 'x', 1, 0, '1', '[]', 'r1', 'done', 'pass'), ('lost', 'y', 1, 1, '1', '[]', 'r2', 'running', null)`)
  markStopped(app.db)
  const e = await read('lost')
  assert.deepEqual([e.status, ...e.items.map((i) => i.status)], ['stopped', 'done', 'stopped'])
  await ok('DELETE', '/api/experiments/lost')
  assert.equal((await call('GET', '/api/experiments/lost')).status, 404)
})

test('what is needed is explained before anything starts', async () => {
  const set = await ok('PUT', '/api/test-sets', { name: 'x', agent: 'unknown', examples: [{ input: 'a', checks: [answers] }] })
  assert.match((await call('POST', '/api/experiments', { set_id: set.id })).body.error, /how to reach/)
  const bare = await makeSet('bare', ['a'])
  await ok('PUT', '/api/test-sets', { ...bare, examples: [{ input: 'a' }] })
  assert.match((await call('POST', '/api/experiments', { set_id: bare.id })).body.error, /check/)
  await ok('PUT', '/api/test-sets', { ...bare, examples: [] })
  assert.match((await call('POST', '/api/experiments', { set_id: bare.id })).body.error, /example/)
  assert.match((await call('POST', '/api/experiments', { set_id: set.id, repeats: 11 })).body.error, /1 to 10/)
})

test('only a target you save can say how to start an agent', async () => {
  for (const body of [{ kind: 'command', command: ' ' }, { kind: 'command', command: 'a\nb' }, { kind: 'address', url: 'file:///c:/x' }, { kind: 'address', url: 'nonsense' }, { kind: 'x' }]) {
    assert.equal((await call('PUT', '/api/targets/a', body)).status, 400, JSON.stringify(body))
  }
  for (const [method, path] of [['PUT', '/api/targets/a'], ['DELETE', '/api/targets/a'], ['POST', '/api/targets/a/try'], ['POST', '/api/experiments'], ['POST', '/api/experiments/x/stop'], ['DELETE', '/api/experiments/x']] as const) {
    assert.equal((await call(method, path, {}, { origin: 'http://evil.example' })).status, 403)
    assert.equal((await call(method, path, {}, {})).status, 403)
    assert.notEqual((await call(method, path, {}, { authorization: `Bearer ${KEY}` })).status, 403)
  }
  await makeSet('tried', ['x'], 'kit.ts')
  const tried = await ok('POST', '/api/targets/tried/try', { input: 'hai' })
  assert.deepEqual([tried.output, tried.steps], ['Boleh hai', 2])
  assert.deepEqual(await ok('GET', '/api/targets/tried'), { kind: 'command', command: 'node kit.ts', folder })
  await ok('DELETE', '/api/targets/tried')
  assert.equal(await ok('GET', '/api/targets/tried'), null)
})

test('experiments are listed with their score and compared', async () => {
  const set = await makeSet('scored', ['satu', 'crash'])
  const first = await finished(await start(set.id, { version: '1', note: 'lama' }))
  const second = await finished(await start(set.id, { version: '2' }))
  const list = await ok('GET', `/api/experiments?set_id=${set.id}`)
  assert.deepEqual(list.map((e: { version: string; score: { rate: number } }) => [e.version, e.score.rate]), [['2', 0.5], ['1', 0.5]])
  assert.deepEqual([second.score.passed, second.score.failed], [1, 1])
  const c = await ok('GET', `/api/experiments/${second.id}/compare?before=${first.id}`)
  assert.deepEqual([c.result, c.rows.length, c.not_compared, c.before.version, c.after.version], ['no clear difference', 2, 0, '1', '2'])
  assert.equal((await call('GET', `/api/experiments/${second.id}/compare?before=nope`)).status, 404)
})

test('an answer that cannot be saved fails only its own example', async () => {
  writeFileSync(join(folder, 'deep.mjs'), `
let text = ''; for await (const part of process.stdin) text += part
const { input } = JSON.parse(text)
console.log(input === 'deep' ? '{"output":' + '['.repeat(20000) + ']'.repeat(20000) + '}' : JSON.stringify({ output: 'jawapan' }))`)
  const set = await makeSet('deep', ['satu', 'deep', 'dua'], 'deep.mjs')
  const e = await finished(await start(set.id))
  assert.deepEqual([e.status, ...e.items.map((i) => i.verdict)], ['done', 'pass', 'fail', 'pass'])
  assert.match(e.items[1]!.error!, /answer/)
  assert.equal((await ok('GET', `/api/runs/${e.items[1]!.run_id}`)).run.status, 'error')
})

test('a stored test run is checked again with its own expected answer', async () => {
  const set = await makeSet('again', ['satu'])
  await ok('PUT', '/api/test-sets', { ...set, examples: [{ input: 'satu', expected: 'lain', checks: [answers] }] })
  const [item] = (await finished(await start(set.id))).items
  const check = await ok('PUT', '/api/checks', { name: 'Same', kind: 'equals' })
  assert.equal((await ok('POST', '/api/checks/try', { kind: 'equals', run_id: item!.run_id })).verdict, 'fail')
  await ok('POST', '/api/runs/check', { run_ids: [item!.run_id], check_ids: [check.id] })
  while ((await ok('GET', '/api/ai')).checking) await sleep(10)
  assert.equal((await ok('GET', `/api/runs/${item!.run_id}`)).results.find((r: { check_id: string }) => r.check_id === check.id).verdict, 'fail')
})

test('results of a deleted test set can still be found', async () => {
  const set = await makeSet('gone', ['satu'])
  const { id } = await finished(await start(set.id))
  const lost = async () => (await ok('GET', '/api/experiments?deleted_sets=1')).map((e: { id: string }) => e.id)
  assert.equal((await lost()).includes(id), false)
  await ok('DELETE', `/api/test-sets/${set.id}`)
  assert.equal((await lost()).includes(id), true)
})

test('closing Clearun also ends an agent that is only being tried', async () => {
  const other = await startApp({ ai, traceWaitMs: 100 })
  const headers = { authorization: `Bearer ${KEY}` }
  writeFileSync(join(folder, 'wait.mjs'), "import { writeFileSync } from 'node:fs'; writeFileSync('pid', String(process.pid)); setInterval(() => {}, 1000)")
  await send(other.port, 'PUT', '/api/targets/w', headers, JSON.stringify({ kind: 'command', command: 'node wait.mjs', folder }))
  const trying = send(other.port, 'POST', '/api/targets/w/try', headers, '{}')
  while (!existsSync(join(folder, 'pid')) || !readFileSync(join(folder, 'pid'), 'utf8')) await sleep(20)
  const pid = Number(readFileSync(join(folder, 'pid'), 'utf8'))
  await other.stopTests()
  for (let i = 0; i < 40; i++) {
    try { process.kill(pid, 0) } catch { break }
    await sleep(50)
  }
  const alive = () => process.kill(pid, 0)
  try { assert.throws(alive) } finally {
    try { process.kill(pid) } catch { /* already gone */ }
    await trying
    await other.close()
  }
})

test('a version is tested while another one stays live', async () => {
  writeFileSync(join(folder, 'prompted.ts'), `
import { prompt, serve, trace } from ${JSON.stringify(pathToFileURL(resolve('kits/js/clearun.ts')).href)}
const port = Number(process.argv[2])
await serve(trace({ agent: 'x' }, async (q: string) => {
  if (q === 'crash') throw new Error('stok habis')
  if (q === 'ignores') return 'jawapan'
  if (q === 'slow') await new Promise((done) => setTimeout(done, 700))
  return prompt('reply', { default: 'asal {{q}}', variables: { q } })
}), port ? { port } : {})`)
  process.env.CLEARUN_CACHE = join(folder, 'copies')
  for (const text of ['jawapan satu {{q}}', 'jawapan dua {{q}}']) await ok('PUT', '/api/prompts', { name: 'reply', text })
  await ok('PUT', '/api/prompts/reply/live', { version: 1 })

  const set = await makeSet('prompted', ['hai', 'crash', 'ignores'], 'prompted.ts')
  const e = await finished(await start(set.id, { prompt: 'reply@2', parallel: 3 }))
  const answer = async (i: number) => (await ok('GET', `/api/runs/${e.items[i]!.run_id}`)).run
  assert.deepEqual([(await answer(0)).output, (await answer(0)).prompt_version], ['jawapan dua hai', 'reply@2'])
  assert.deepEqual([e.prompt, e.prompts_used, e.prompt_missed], ['reply@2', [{ ref: 'reply@2', runs: 1 }], 1])
  const { live, numbers } = await ok('GET', '/api/prompts/reply')
  assert.deepEqual([live, numbers[0].tests, numbers[1].tests], [1, [], []], 'an answer without the version makes the score say little about it')
  const listed = async () => (await ok('GET', `/api/experiments?set_id=${set.id}`)).find((x: { id: string }) => x.id === e.id).prompt_missed
  assert.equal(await listed(), 1)
  await ok('DELETE', '/api/runs', { ids: [e.items[0]!.run_id] })
  assert.equal(await listed(), 1, 'a deleted run did not miss the version')

  // By web address, with an agent that stays running.
  const agent = spawn(process.execPath, ['prompted.ts', '4791'], { cwd: folder, env: { ...process.env, CLEARUN_URL: app.url, CLEARUN_KEY: KEY } })
  try {
    await new Promise((done) => agent.stderr.once('data', done))
    const other = await ok('PUT', '/api/test-sets', { name: 'address', agent: 'address', examples: [{ input: 'hai', checks: [answers] }] })
    await ok('PUT', '/api/targets/address', { kind: 'address', url: 'http://127.0.0.1:4791' })
    const f = await finished(await start(other.id, { prompt: 'reply@2' }))
    assert.deepEqual([f.prompts_used, f.prompt_missed], [[{ ref: 'reply@2', runs: 1 }], 0])
    assert.deepEqual((await ok('GET', '/api/prompts/reply')).numbers[0].tests.map((t: { id: string }) => t.id), [f.id])
  } finally {
    agent.kill()
  }

  for (const prompt of ['reply@9', 'nothing@1', 'reply', 5]) assert.equal((await call('POST', '/api/experiments', { set_id: set.id, prompt })).status, 400)

  // The live version changes in the middle.
  const both = await ok('PUT', '/api/test-sets', { ...set, examples: ['hai', 'slow'].map((input) => ({ input, checks: [answers] })) })
  const id = await start(both.id)
  while ((await read(id)).items[0]!.status !== 'done') await sleep(20)
  await ok('PUT', '/api/prompts/reply/live', { version: 2 })
  assert.deepEqual((await finished(id)).prompts_used, [{ ref: 'reply@1', runs: 1 }, { ref: 'reply@2', runs: 1 }])
  assert.deepEqual((await ok('GET', '/api/prompts/reply')).numbers[1].tests, [], 'a mixed test says nothing about one version')
})
