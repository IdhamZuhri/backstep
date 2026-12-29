import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before, beforeEach, test, type TestContext } from 'node:test'
import { configure, flush, prompt, runAs, trace } from '../kits/js/clearun.ts'
import { savePrompt, setLive } from '../server/store/prompts.ts'
import { KEY, startApp } from './helpers.ts'

const root = mkdtempSync(join(tmpdir(), 'clearun prompt '))
let app: Awaited<ReturnType<typeof startApp>>
let later = 0 // moves the clock
const realNow = Date.now
let folder = ''
let asked = 0
const realFetch = globalThis.fetch
before(async () => {
  app = await startApp()
  Date.now = () => realNow() + later
  globalThis.fetch = (...args) => {
    if (String(args[0]).includes('/api/agent/prompt')) asked++
    return realFetch(...args)
  }
})
after(async () => {
  globalThis.fetch = realFetch
  Date.now = realNow
  await app.close()
  rmSync(root, { recursive: true, force: true })
})
beforeEach(() => {
  folder = mkdtempSync(join(root, 'copy '))
  process.env.CLEARUN_CACHE = folder
  startAgain()
})
/** Like a program that has just started. */
function startAgain(url = app.url) {
  configure({ url, key: KEY, agent: 'shop', version: '1' })
  asked = 0
}
const closed = 'http://127.0.0.1:9'
const publish = (name: string, text: string) => setLive(app.db, name, savePrompt(app.db, { name, text }).newest)
const recorded = async (name: string) => {
  await flush()
  return app.db.prepare('select prompt_version from runs where name = ? order by start_us desc').get(name)?.prompt_version
}
const quiet = (t: TestContext) => t.mock.method(console, 'warn', () => {})

test('the live text is filled in and recorded', async (t) => {
  quiet(t)
  publish('support', 'Anda pembantu {{ shop }}. {"a": {"b": 1}} {{stock}}')
  publish('greeting', 'hai')
  const answer = trace({ name: 'filled' }, async (_q: string) => {
    await prompt('greeting')
    await prompt('support')
    return prompt('support', { variables: { shop: 'Kedai {{stock}} $&', stock: [1, 'é'] } })
  })
  assert.equal(await answer('hai'), 'Anda pembantu Kedai {{stock}} $&. {"a": {"b": 1}} [1,"é"]')
  assert.equal(await recorded('filled'), 'greeting@1, support@1')
  await trace({ name: 'default only' }, () => prompt('unknown', { default: 'x' }))()
  assert.equal(await recorded('default only'), null)
})

test('a new live version arrives after 5 seconds', async () => {
  publish('late', 'lama')
  assert.deepEqual([await prompt('late'), await prompt('late'), asked], ['lama', 'lama', 1])
  publish('late', 'baru')
  later += 4000
  assert.equal(await prompt('late'), 'lama')
  later += 2000
  assert.equal(await prompt('late'), 'baru')
})

test('the last copy is used while Clearun is closed, also one from the Python kit', async (t) => {
  const warn = quiet(t)
  publish('copy', 'teks ✓')
  await prompt('copy')
  startAgain(closed)
  assert.equal(await prompt('copy', { default: 'asal' }), 'asal', 'a copy belongs to one address')
  assert.equal(warn.mock.callCount(), 1)

  const [file] = readdirSync(folder)
  rmSync(join(folder, file!))
  startAgain()
  const python = "from clearun import prompt; prompt('copy')"
  // Not spawnSync: this process also has to answer.
  const child = spawn('python', ['-c', python], { env: { ...process.env, PYTHONPATH: resolve('kits/python'), CLEARUN_URL: app.url, CLEARUN_KEY: KEY }, stdio: 'inherit' })
  await new Promise((done) => child.once('exit', done))
  assert.deepEqual(readdirSync(folder), [file])
  const port = app.port
  await app.close()
  try {
    startAgain()
    assert.deepEqual(new Set(await Promise.all(Array.from({ length: 20 }, () => prompt('copy', { default: 'x' })))), new Set(['teks ✓']))
    const code = `import { prompt } from ${JSON.stringify(new URL('../kits/js/clearun.ts', import.meta.url).href)}; console.log(await prompt('copy'))`
    const other = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: { ...process.env, CLEARUN_URL: `${app.url}/`, CLEARUN_KEY: KEY } })
    assert.equal(other.stdout.trim(), 'teks ✓', other.stderr)
    for (const damage of ['{', '[]', '{"name":"copy","version":"1","text":5}', '']) {
      writeFileSync(join(folder, file!), damage)
      startAgain()
      assert.equal(await prompt('copy', { default: 'asal' }), 'asal', damage)
    }
    startAgain()
    await assert.rejects(prompt('copy'), /copy.*default/)
  } finally {
    app = await startApp({ db: app.db, port })
  }
})

test('a silent server does not hold the agent', async (t) => {
  quiet(t)
  const { createServer } = await import('node:http')
  const silent = createServer(() => {}).listen(0, '127.0.0.1')
  await new Promise((done) => silent.once('listening', done))
  startAgain(`http://127.0.0.1:${(silent.address() as { port: number }).port}`)
  const start = performance.now()
  assert.deepEqual([await prompt('a', { default: '1' }), await prompt('b', { default: '2' })], ['1', '2'])
  assert.ok(performance.now() - start < 1500)
  silent.closeAllConnections()
  silent.close()
})

test('taken off live, the default wins over the copy', async (t) => {
  quiet(t)
  publish('off', 'lama')
  await prompt('off')
  setLive(app.db, 'off', null)
  later += 6000
  assert.deepEqual([await prompt('off', { default: 'asal' }), await prompt('off')], ['asal', 'lama'])
})

test('taken off live, it does not come back when the agent starts again while Clearun is closed', async (t) => {
  quiet(t)
  publish('gone', 'lama')
  await prompt('gone')
  setLive(app.db, 'gone', null)
  startAgain()
  await prompt('gone', { default: 'asal' })
  const port = app.port
  await app.close()
  try {
    startAgain()
    assert.deepEqual([await prompt('gone'), await prompt('gone', { default: 'asal' })], ['lama', 'asal'])
    const code = "from clearun import prompt; print(prompt('gone', default='asal'))"
    const other = spawnSync('python', ['-c', code], { encoding: 'utf8', env: { ...process.env, PYTHONPATH: resolve('kits/python'), CLEARUN_URL: app.url, CLEARUN_KEY: KEY } })
    assert.equal(other.stdout.trim(), 'asal', other.stderr)
  } finally {
    app = await startApp({ db: app.db, port })
  }
  publish('gone', 'baru')
  startAgain()
  await prompt('gone')
  startAgain(`http://localhost:${app.port}`)
  assert.equal(await prompt('gone'), 'baru')
  assert.equal(readdirSync(folder).length, 1, 'localhost is the same Clearun, so it shares the copy')
})

test('a test gets exactly the version it asked for', async (t) => {
  quiet(t)
  publish('asked', 'satu')
  savePrompt(app.db, { name: 'asked', text: 'dua' })
  publish('hello', 'hai')
  const answer = trace({ name: 'asked' }, async () => (await prompt('asked')) + (await prompt('hello')))
  assert.equal(await runAs({ runId: 'a1', promptVersion: 'asked@2' }, answer), 'duahai')
  assert.equal(await recorded('asked'), 'asked@2, hello@1')
  assert.equal(await prompt('asked'), 'satu')
  await assert.rejects(runAs({ promptVersion: 'asked@9' }, () => prompt('asked', { default: 'x' })), /asked@9/)
  startAgain(closed)
  await assert.rejects(runAs({ promptVersion: 'asked@2' }, () => prompt('asked', { default: 'x' })), /asked@2/)
})

test('missing values stay visible, names are checked, and requests are shared', async (t) => {
  const warn = quiet(t)
  publish('gaps', '{{shop}} {{day}}')
  for (let i = 0; i < 3; i++) assert.equal(await prompt('gaps', { variables: { day: null } }), '{{shop}} {{day}}')
  assert.equal(warn.mock.callCount(), 1)
  assert.match(String(warn.mock.calls[0]!.arguments[0]), /gaps.*shop, day/)

  startAgain()
  for (const name of ['../x', 'Support', '', 'a\n']) await assert.rejects(prompt(name, { default: 'x' }), /small letters/)
  assert.equal(asked, 0)
  await Promise.all(Array.from({ length: 50 }, () => prompt('gaps', { variables: { shop: 1, day: 2 } })))
  assert.equal(asked, 1)

  writeFileSync(join(folder, 'file'), 'x')
  process.env.CLEARUN_CACHE = join(folder, 'file')
  startAgain()
  assert.equal(await prompt('gaps', { variables: { shop: 1, day: 2 } }), '1 2')
})
