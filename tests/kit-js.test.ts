import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { configure, flush, step, trace } from '../kits/js/backstep.ts'
import { getRun } from '../server/store/read.ts'
import { KEY, startApp } from './helpers.ts'

let app: Awaited<ReturnType<typeof startApp>>
before(async () => {
  app = await startApp()
  configure({ url: app.url, key: KEY, agent: 'shop', version: '1.2' })
})
after(() => app.close())

const runsNamed = (name: string) =>
  app.db.prepare('select id from runs where name = ? order by start_us').all(name).map((row) => getRun(app.db, row.id as string)!)

test('nested steps give the right tree', async () => {
  const answer = trace({ name: 'nested', conversationId: 'c1', tags: ['t'] }, async (question: string) => {
    const order = await step('find', { type: 'tool', input: { id: 7 } }, async () => ({ id: 7 }))
    return step('write', { type: 'model', model: 'm', provider: 'ollama' }, async (s) => {
      await step('inner', {}, async () => 1)
      s.tokensIn = 10
      s.tokensOut = 5
      s.set('temperature', 0)
      s.output = 'custom'
      return `${question} ${order.id}`
    })
  })
  assert.equal(await answer('hi'), 'hi 7')
  await flush()
  const [{ run, tree }] = runsNamed('nested') as [ReturnType<typeof runsNamed>[0]]
  assert.deepEqual([run.agent, run.version, run.conversation_id, run.tags, run.status], ['shop', '1.2', 'c1', ['t'], 'ok'])
  assert.deepEqual([run.input, run.output, run.tokens_in, run.tokens_out, run.cost], ['hi', 'hi 7', 10, 5, 0])
  const root = tree[0]!
  assert.deepEqual([tree.length, root.name, root.type], [1, 'nested', 'agent'])
  const [find, write] = root.children
  assert.deepEqual([find!.name, find!.type, find!.input, find!.output], ['find', 'tool', { id: 7 }, { id: 7 }])
  assert.deepEqual([write!.output, write!.attributes, write!.children[0]!.name], ['custom', { temperature: 0 }, 'inner'])
  assert.ok(find!.end_us! >= find!.start_us && write!.start_us > find!.start_us)
})

test('the run is visible while it is still working', async () => {
  let finish = () => {}
  const waiting = trace({ name: 'live' }, () => new Promise<void>((done) => (finish = done)))()
  await sleep(300)
  assert.equal(runsNamed('live')[0]?.run.status, 'running')
  finish()
  await waiting
})

test('an error is recorded and thrown unchanged', async () => {
  const problem = new TypeError('no stock')
  const fail = trace({ name: 'fails' }, () => step('buy', {}, async () => { throw problem }))
  await assert.rejects(fail(), (error) => error === problem)
  await flush()
  const { run, tree } = runsNamed('fails')[0]!
  assert.deepEqual([run.status, run.error], ['error', 'TypeError: no stock'])
  assert.deepEqual([tree[0]!.children[0]!.status, tree[0]!.children[0]!.error], ['error', 'TypeError: no stock'])
})

test('20 runs at once never mix', async () => {
  const work = trace({ name: 'many' }, async (n: number) => {
    for (const part of ['a', 'b', 'c']) {
      await step(`${part}${n}`, {}, async () => {
        await sleep(Math.random() * 20)
        await step(`${part}${n}-inner`, {}, () => sleep(Math.random() * 5))
      })
    }
  })
  await Promise.all(Array.from({ length: 20 }, (_, n) => work(n)))
  await flush()
  const all = runsNamed('many')
  assert.equal(all.length, 20)
  for (const { run, tree } of all) {
    const n = run.input
    assert.deepEqual(tree[0]!.children.map((c) => [c.name, c.children.map((i) => i.name)]), ['a', 'b', 'c'].map((p) => [`${p}${n}`, [`${p}${n}-inner`]]))
  }
})

test('a traced function inside another is part of the same run', async () => {
  const inner = trace({ name: 'helper' }, async () => 1)
  await trace({ name: 'outer' }, () => inner())()
  await flush()
  assert.equal(runsNamed('helper').length, 0)
  assert.equal(runsNamed('outer')[0]!.tree[0]!.children[0]!.name, 'helper')
})

test('unusual values do not break the agent', async () => {
  const loop: Record<string, unknown> = { n: 10n, when: new Date(0), error: new Error('bad'), set: new Set([1]), map: new Map([['k', 1]]), bytes: new Uint8Array(3), fn: () => 1 }
  loop.self = loop
  const shared = { x: 1 }
  const hostile = { get boom() { throw new Error('getter') } }
  await trace({ name: 'odd' }, async (_a: unknown, _b: unknown, _c: unknown) => undefined)(loop, [shared, shared], hostile)
  await flush()
  const [value, pair] = runsNamed('odd')[0]!.run.input as [Record<string, unknown>, unknown]
  assert.deepEqual(value, {
    n: '10', when: '1970-01-01T00:00:00.000Z', error: { name: 'Error', message: 'bad' }, set: [1], map: { k: 1 }, bytes: '[3 bytes]', fn: '[function fn]', self: '[circular]',
  })
  assert.deepEqual(pair, [{ x: 1 }, { x: 1 }])
})

test('later changes do not alter what was recorded', async () => {
  const list = [1]
  await trace({ name: 'snapshot' }, async (input: number[]) => void input.push(2))(list)
  await flush()
  assert.deepEqual(runsNamed('snapshot')[0]!.run.input, [1])
})

test('very long text is cut and marked', async () => {
  await trace({ name: 'long' }, async () => '😀'.repeat(1_500_000))()
  await flush()
  const root = runsNamed('long')[0]!.tree[0]!
  assert.equal(root.truncated, true)
  assert.match(root.output as string, /^(😀)+$/u)
})

test('step outside trace just runs', async () => {
  assert.equal(await step('alone', {}, async () => 5), 5)
})

test('the agent works while Backstep is off, and catches up later', async (t) => {
  const warnings = t.mock.method(console, 'warn', () => {})
  const unhandled: unknown[] = []
  const note = (reason: unknown) => void unhandled.push(reason)
  process.on('unhandledRejection', note)

  const spare = await startApp()
  await spare.close()
  configure({ url: spare.url })
  const work = trace({ name: 'offline' }, () => step('inside', {}, async () => 'fine'))
  const started = performance.now()
  assert.equal(await work(), 'fine')
  assert.ok(performance.now() - started < 50)
  await flush()
  assert.equal(await work(), 'fine')
  await flush()
  assert.equal(warnings.mock.callCount(), 1)

  const back = await startApp({ db: app.db, port: spare.port })
  await flush()
  await back.close()
  configure({ url: app.url })
  process.off('unhandledRejection', note)
  assert.deepEqual(unhandled, [])
  assert.deepEqual(runsNamed('offline').map((r) => [r.run.status, r.run.step_count]), [['ok', 2], ['ok', 2]])
})

test('a script that ends right after its run still delivers it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'backstep kit '))
  try {
    const file = join(dir, 'agent.mjs')
    const kit = pathToFileURL(join(import.meta.dirname, '../kits/js/backstep.ts')).href
    writeFileSync(file, `import { trace, step } from ${JSON.stringify(kit)}\nawait trace({ name: 'short' }, () => step('one', {}, async () => 1))()\n`)
    const child = spawn(process.execPath, [file], { env: { ...process.env, BACKSTEP_URL: app.url, BACKSTEP_KEY: KEY }, stdio: 'inherit' })
    assert.equal(await new Promise((done) => child.once('close', done)), 0)
    assert.equal(runsNamed('short')[0]!.run.step_count, 2)
    assert.equal(runsNamed('short')[0]!.run.status, 'ok')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a script that crashes or calls process.exit still delivers its run', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'backstep crash '))
  const file = join(dir, 'agent.ts')
  writeFileSync(file, `
    import { trace, step } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, '../kits/js/backstep.ts')).href)}
    const [name, wait] = process.argv.slice(2)
    const answer = trace({ name }, async () => {
      await step('look', { type: 'tool' }, () => new Promise((done) => setTimeout(() => done(1), Number(wait))))
      throw new Error('broke')
    })
    if (name.startsWith('exit')) await answer().catch(() => process.exit(3))
    else await answer()
  `)
  const start = (url: string, ...args: string[]) => new Promise<number | null>((done) => {
    spawn(process.execPath, [file, ...args], { env: { ...process.env, BACKSTEP_URL: url, BACKSTEP_KEY: KEY }, stdio: 'ignore' }).on('exit', done)
  })
  try {
    const codes = await Promise.all([start(app.url, 'crash-now', '0'), start(app.url, 'crash-later', '300'), start(app.url, 'exit-now', '0'), start(app.url, 'exit-later', '300')])
    assert.deepEqual(codes, [1, 1, 3, 3])
    for (const name of ['crash-now', 'crash-later', 'exit-now', 'exit-later']) {
      const found = runsNamed(name)
      assert.deepEqual([found.length, found[0]?.run.status, found[0]?.run.error, found[0]?.run.step_count], [1, 'error', 'Error: broke', 2], name)
    }
    // With Backstep closed, the script still ends soon and with its own code.
    const started = performance.now()
    assert.equal(await start('http://127.0.0.1:9', 'crash-now', '0'), 1)
    assert.ok(performance.now() - started < 5000)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('linked objects are recorded quickly', async () => {
  const people: Record<string, unknown>[] = Array.from({ length: 10 }, (_, id) => ({ id }))
  for (const person of people) person.friends = people.filter((p) => p !== person)
  const started = performance.now()
  await trace({ name: 'linked' }, async (_: unknown) => 1)(people)
  assert.ok(performance.now() - started < 1000)
  await flush()
  assert.equal(runsNamed('linked')[0]!.run.status, 'ok')
})

test('unusual details do not break the agent or lose the run', async () => {
  const work = trace({ name: 'details', version: 1.2 as never, conversationId: 7 as never }, () => step('chat', { type: 'model', model: 3 as never }, async (s) => {
    s.tokensIn = 5n as never
    s.tokensOut = NaN
    s.cost = Infinity
    s.set('big', 5n)
    return 'fine'
  }))
  assert.equal(await work(), 'fine')
  await flush()
  const { run, tree } = runsNamed('details')[0]!
  assert.deepEqual([run.version, run.conversation_id, run.status, run.tokens_in, run.tokens_out], ['1.2', '7', 'ok', 5, null])
  assert.equal(tree[0]!.children[0]!.name, 'chat')
})

test('a URL object as the address works', async () => {
  configure({ url: new URL(app.url) as never })
  await trace({ name: 'url-object' }, async () => 1)()
  await flush()
  configure({ url: app.url })
  assert.equal(runsNamed('url-object')[0]?.run.status, 'ok')
})

test('steps of a working run are already nested', async () => {
  let finish = () => {}
  const waiting = trace({ name: 'nested-live' }, () => step('outer', {}, async () => {
    await step('inner', {}, async () => 1)
    await new Promise<void>((done) => (finish = done))
  }))()
  await sleep(50)
  await flush()
  const [root] = runsNamed('nested-live')[0]!.tree
  assert.deepEqual([root?.name, root?.children[0]?.name, root?.children[0]?.children[0]?.name], ['nested-live', 'outer', 'inner'])
  finish()
  await waiting
  await flush()
  assert.deepEqual([runsNamed('nested-live')[0]!.run.status, runsNamed('nested-live')[0]!.run.step_count], ['ok', 3])
})

test('many large steps are delivered after process.exit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'backstep exit '))
  const file = join(dir, 'agent.ts')
  writeFileSync(file, `
    import { trace, step } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, '../kits/js/backstep.ts')).href)}
    await trace({ name: 'exit-large' }, async () => {
      for (let i = 0; i < 30; i++) await step('big', {}, async () => 'x'.repeat(900_000))
    })()
    process.exit(0)
  `)
  try {
    const child = spawn(process.execPath, [file], { env: { ...process.env, BACKSTEP_URL: app.url, BACKSTEP_KEY: KEY }, stdio: 'ignore' })
    await new Promise((done) => child.once('exit', done))
    assert.deepEqual([runsNamed('exit-large')[0]?.run.status, runsNamed('exit-large')[0]?.run.step_count], ['ok', 31])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
