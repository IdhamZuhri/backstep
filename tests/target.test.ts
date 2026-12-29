import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { callAgent, type AgentCall } from '../server/runner/target.ts'
import type { Target } from '../server/types.ts'
import { getRun } from '../server/store/read.ts'
import { KEY, send, startApp } from './helpers.ts'

let app: Awaited<ReturnType<typeof startApp>>
const folder = join(mkdtempSync(join(tmpdir(), 'clearun target ')), 'my agent')
const children: ChildProcess[] = []
before(async () => {
  mkdirSync(folder)
  app = await startApp()
  writeFileSync(join(folder, 'agent.py'), `
import sys, threading, time
sys.path.insert(0, ${JSON.stringify(resolve('kits/python'))})
from clearun import trace, step, serve, mode
@trace(agent="py", version="code")
def answer(question):
    print("a message that is not the answer")
    if question == "crash": raise RuntimeError("stok habis")
    if question == "slow": time.sleep(0.3)
    with step("find", type="tool", input=question) as s:
        s.output = mode()
    return "Jawapan: " + question
serve(answer, port=int(sys.argv[1]) if len(sys.argv) > 1 else 4750)
`)
  writeFileSync(join(folder, 'agent.ts'), `
import { trace, step, serve, mode } from ${JSON.stringify(pathToFileURL(resolve('kits/js/clearun.ts')).href)}
const answer = trace({ agent: 'js', version: 'code', name: 'answer' }, async (question: string) => {
  console.log('a message that is not the answer')
  if (question === 'crash') throw new Error('stok habis')
  if (question === 'slow') await new Promise((done) => setTimeout(done, 300))
  await step('find', { type: 'tool', input: question }, async () => mode())
  return 'Jawapan: ' + question
})
await serve(answer, { port: Number(process.argv[2] ?? 4750) })
`)
})
after(async () => {
  for (const child of children) child.kill()
  await Promise.all(children.map((child) => child.exitCode ?? child.signalCode ?? new Promise((done) => child.once('close', done))))
  await app.close()
  rmSync(resolve(folder, '..'), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const id = () => crypto.randomUUID().replaceAll('-', '')
const call = (target: Target, input: unknown, over: Partial<AgentCall> = {}, timeoutMs = 20_000, signal = new AbortController().signal) =>
  callAgent(target, { input, run_id: id(), mode: 'test', ...over }, { timeoutMs, key: KEY, clearunUrl: app.url, signal })
const command = (text: string): Target => ({ kind: 'command', command: text, folder })
const node = (code: string) => command(`node -e "${code}"`)
const commands = { py: 'python agent.py', js: 'node agent.ts' }

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1')
  await new Promise((done) => server.once('listening', done))
  const { port } = server.address() as AddressInfo
  await new Promise((done) => server.close(done))
  return port
}

for (const language of ['py', 'js'] as const) {
  test(`a command joins its steps to the given run (${language})`, async () => {
    const run_id = id()
    const hard = 'Boleh "pulang" 😀; rm -rf x $(whoami) %PATH% & echo hi\nbaris dua'
    assert.deepEqual(await call(command(commands[language]), hard, { run_id, version: '9.9' }), { output: `Jawapan: ${hard}` })
    const { run, tree } = getRun(app.db, run_id)!
    assert.deepEqual([run.agent, run.source, run.version, run.status, run.input, run.output], [language, 'test', '9.9', 'ok', hard, `Jawapan: ${hard}`])
    assert.deepEqual(tree.map((s) => [s.name, s.children.map((c) => [c.name, c.output])]), [['answer', [['find', 'test']]]])
    const failed = await call(command(commands[language]), 'crash')
    assert.ok('error' in failed && /stok habis/.test(failed.error), JSON.stringify(failed))
  })

  test(`an address answers several requests at once without mixing them (${language})`, async () => {
    const port = await freePort()
    children.push(spawn(language === 'py' ? 'python' : 'node', [`agent.${language === 'py' ? 'py' : 'ts'}`, String(port)],
      { cwd: folder, env: { ...process.env, CLEARUN_URL: app.url, CLEARUN_KEY: KEY }, stdio: 'ignore' }))
    const target: Target = { kind: 'address', url: `http://127.0.0.1:${port}/` }
    for (let i = 0; i < 100; i++) if (await fetch(target.url).then(() => true, () => false)) break; else await sleep(100)

    const ids = Array.from({ length: 6 }, id)
    const replies = await Promise.all(ids.map((run_id, i) => call(target, i === 0 ? 'slow' : `soalan ${i}`, { run_id })))
    assert.deepEqual(replies, ids.map((_, i) => ({ output: `Jawapan: ${i === 0 ? 'slow' : `soalan ${i}`}` })))
    for (const [i, run_id] of ids.entries()) {
      const { run, tree } = getRun(app.db, run_id)!
      assert.deepEqual([run.source, run.status, run.input, tree[0]!.children.length], ['test', 'ok', i === 0 ? 'slow' : `soalan ${i}`, 1])
    }
    const failed = await call(target, 'crash')
    assert.ok('error' in failed && /stok habis/.test(failed.error))

    const body = JSON.stringify({ input: 'x', run_id: id() })
    assert.equal((await send(port, 'POST', '/', { 'content-type': 'application/json', authorization: 'Bearer wrong' }, body)).status, 401)
    assert.equal((await send(port, 'POST', '/', { 'content-type': 'application/json' }, body)).status, 401)
    assert.equal((await send(port, 'POST', '/', { host: 'evil.example', authorization: `Bearer ${KEY}` }, body)).status, 403)
    assert.equal((await send(port, 'POST', '/', { authorization: `Bearer ${KEY}` }, 'rubbish')).status, 400)
  })
}

test('a program without the kit can answer with plain text or JSON', async () => {
  assert.deepEqual(await call(node("console.log('satu'); console.log('dua')"), 'x'), { output: 'satu\ndua' })
  assert.deepEqual(await call(node("console.log('log'); console.log(JSON.stringify({ output: { a: 1 } }))"), 'x'), { output: { a: 1 } })
  assert.deepEqual(await call(node("console.log(JSON.stringify({ error: 'no stock' }))"), 'x'), { error: 'no stock' })
  const empty = await call(node(''), 'x')
  assert.ok('error' in empty && /printed nothing/.test(empty.error))
  const missing = await call(command('no-such-program-here'), 'x')
  assert.ok('error' in missing)
  const nowhere = await call({ kind: 'command', command: 'node -v', folder: join(folder, 'nope') }, 'x')
  assert.ok('error' in nowhere && /folder/.test(nowhere.error))
})

test('a program that hangs is stopped together with everything it started', async () => {
  writeFileSync(join(folder, 'child.mjs'), "import { writeFileSync } from 'node:fs'; let n = 0; setInterval(() => writeFileSync('beat', String(++n)), 50)")
  writeFileSync(join(folder, 'hang.mjs'), "import { spawn } from 'node:child_process'; spawn(process.execPath, ['child.mjs'], { stdio: 'inherit' }); setInterval(() => {}, 1000)")
  const beat = () => readFileSync(join(folder, 'beat'), 'utf8')
  const start = performance.now()
  const slow = await call(command('node hang.mjs'), 'x', {}, 1500)
  assert.ok('error' in slow && /1.5 seconds/.test(slow.error), JSON.stringify(slow))
  assert.ok(performance.now() - start < 6000)
  assert.ok(existsSync(join(folder, 'beat')))
  await sleep(200)
  const last = beat()
  await sleep(300)
  assert.equal(beat(), last)

  const stop = new AbortController()
  setTimeout(() => stop.abort(), 300)
  const stopped = await call(command('node hang.mjs'), 'x', {}, 20_000, stop.signal)
  assert.ok('error' in stopped && /[Ss]topped/.test(stopped.error))
})

test('an answer that is too large is refused', async () => {
  const large = await call(node("process.stdout.write('x'.repeat(3000000))"), 'x')
  assert.ok('error' in large && /1 MB/.test(large.error))
})

test('address: errors are explained, and the key stays on this computer', async () => {
  const seen: Record<string, unknown>[] = []
  const server: Server = createServer((req, res) => {
    seen.push(req.headers)
    if (req.url === '/hang') return
    if (req.url === '/move') return void res.writeHead(302, { location: 'http://example.test/' }).end()
    if (req.url === '/large') return void res.end('x'.repeat(3_000_000))
    if (req.url === '/bad') return void res.writeHead(500).end('{"error":"stok habis"}')
    res.end(req.url === '/text' ? 'hello' : '{"output":0}')
  }).listen(0, '127.0.0.1')
  await new Promise((done) => server.once('listening', done))
  const { port } = server.address() as AddressInfo
  const at = (path: string, timeout?: number) => call({ kind: 'address', url: `http://127.0.0.1:${port}${path}` }, 'x', {}, timeout)
  assert.deepEqual(await at('/'), { output: 0 })
  assert.equal(seen[0]!.authorization, `Bearer ${KEY}`)
  assert.match(String(seen[0]!.traceparent), /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/)
  assert.deepEqual(await at('/text'), { output: 'hello' })
  assert.deepEqual(await at('/bad'), { error: 'stok habis' })
  for (const [path, words] of [['/move', /another address/], ['/large', /1 MB/], ['/hang', /0.3 seconds/]] as const) {
    const reply = await at(path, path === '/hang' ? 300 : undefined)
    assert.ok('error' in reply && words.test(reply.error), `${path} ${JSON.stringify(reply)}`)
  }
  server.closeAllConnections()
  await new Promise((done) => server.close(done))
  const off = await at('/')
  assert.ok('error' in off && /Could not reach/.test(off.error))

  const { fetch: real } = globalThis
  let headers: Headers | undefined
  globalThis.fetch = async (_url, options) => {
    headers = new Headers(options!.headers)
    return new Response('{"output":1}')
  }
  try {
    await call({ kind: 'address', url: 'http://example.test/agent' }, 'x')
  } finally {
    globalThis.fetch = real
  }
  assert.equal(headers!.get('authorization'), null)
})

test('a reported error always wins over an empty answer, and an empty error is no error', async () => {
  const say = (body: unknown) => {
    const command = `node -e "console.log(Buffer.from('${Buffer.from(JSON.stringify(body)).toString('base64')}','base64').toString())"`
    return callAgent({ kind: 'command', command, folder: '' }, { input: 'a', run_id: 'r', mode: 'test' }, { timeoutMs: 10_000, key: 'k', clearunUrl: 'http://127.0.0.1:1', signal: new AbortController().signal })
  }
  const [failed, fine] = await Promise.all([say({ output: null, error: 'boom' }), say({ output: 'fine', error: null })])
  assert.match((failed as { error: string }).error, /boom/)
  assert.deepEqual(fine, { output: 'fine' })
})
