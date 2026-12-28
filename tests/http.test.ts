import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { KEY, send, startApp } from './helpers.ts'

const root = mkdtempSync(join(tmpdir(), 'backstep http '))
const webDir = join(root, 'web')
let app: Awaited<ReturnType<typeof startApp>>

before(async () => {
  mkdirSync(join(root, 'data'))
  mkdirSync(webDir)
  writeFileSync(join(root, 'data', 'config.json'), JSON.stringify({ key: KEY }))
  writeFileSync(join(webDir, 'index.html'), '<title>Backstep</title>')
  writeFileSync(join(webDir, 'app.js'), 'let a')
  app = await startApp({ webDir })
})
after(async () => {
  await app.close()
  rmSync(root, { recursive: true, force: true })
})

const auth = { authorization: `Bearer ${KEY}` }
const batch = JSON.stringify({
  runs: [{ id: 'r1', agent: 'shop', status: 'ok', start_us: 1 }],
  steps: [{ id: 's1', run_id: 'r1', name: 'find', status: 'ok', start_us: 2 }, {}],
})

test('ingest needs the right key', async () => {
  assert.equal((await send(app.port, 'POST', '/api/ingest', {}, batch)).status, 401)
  assert.equal((await send(app.port, 'POST', '/api/ingest', { authorization: 'Bearer wrong' }, batch)).status, 401)
  const reply = await send(app.port, 'POST', '/api/ingest', auth, batch)
  assert.equal(reply.status, 200)
  assert.deepEqual(JSON.parse(reply.text), { accepted: 2, rejected: [{ index: 1, kind: 'step', reason: 'id is required' }] })

  const run = JSON.parse((await send(app.port, 'GET', '/api/runs/r1')).text)
  assert.equal(run.run.agent, 'shop')
  assert.equal(run.tree[0].name, 'find')
})

test('a missing run is 404', async () => {
  const reply = await send(app.port, 'GET', '/api/runs/none')
  assert.equal(reply.status, 404)
  assert.match(JSON.parse(reply.text).error, /not found/i)
})

test('health', async () => {
  const body = JSON.parse((await send(app.port, 'GET', '/api/health')).text)
  assert.equal(body.ok, true)
  assert.match(body.version, /^\d+\.\d+\.\d+$/)
})

const routes: [string, string][] = [['POST', '/api/ingest'], ['GET', '/api/runs/r1'], ['GET', '/api/health'], ['GET', '/'], ['GET', '/app.js'], ['GET', '/none']]

test('another host name is refused on every route', async () => {
  for (const [method, path] of routes) {
    for (const host of ['evil.example', `evil.example:${app.port}`, '127.0.0.1.evil.example']) {
      assert.equal((await send(app.port, method, path, { ...auth, host }, method === 'POST' ? batch : undefined)).status, 403, `${host} ${path}`)
    }
  }
})

test('another website is refused', async () => {
  const get = (headers: Record<string, string>) => send(app.port, 'GET', '/api/health', headers).then((r) => r.status)
  assert.equal(await get({ origin: 'https://evil.example' }), 403)
  assert.equal(await get({ origin: 'null' }), 403)
  assert.equal(await get({ origin: `http://127.0.0.1:${app.port + 1}` }), 403)
  assert.equal(await get({ 'sec-fetch-site': 'cross-site' }), 403)
  assert.equal(await get({ origin: `http://127.0.0.1:${app.port}` }), 200)
  assert.equal(await get({ host: `localhost:${app.port}`, origin: `http://localhost:${app.port}` }), 200)
})

test('no response opens access to other websites', async () => {
  for (const [method, path] of routes) {
    const reply = await send(app.port, method, path, { ...auth, origin: `http://127.0.0.1:${app.port}` })
    assert.equal(reply.headers['access-control-allow-origin'], undefined)
  }
})

test('large and broken bodies are refused', async () => {
  const post = (body: string | Uint8Array, headers = {}) => send(app.port, 'POST', '/api/ingest', { ...auth, ...headers }, body)
  assert.equal((await post(Buffer.alloc(21_000_000, 32))).status, 413)
  const bomb = gzipSync(Buffer.alloc(30_000_000, 32))
  assert.ok(bomb.length < 100_000)
  assert.equal((await post(bomb, { 'content-encoding': 'gzip' })).status, 413)
  assert.equal((await post('{"runs":')).status, 400)
  assert.equal((await post('7')).status, 400)
  assert.equal((await post('not gzip', { 'content-encoding': 'gzip' })).status, 400)
  assert.equal((await post(batch, { 'content-encoding': 'br' })).status, 415)
  assert.equal((await post(gzipSync(batch), { 'content-encoding': 'gzip' })).status, 200)
})

test('files outside the web folder are never served', async () => {
  for (const path of ['/..%2f..%2fdata/config.json', '/..%2fdata%2fconfig.json', '/../data/config.json', '/..%5cdata%5cconfig.json', '/%2e%2e/data/config.json', '/%', '/%00']) {
    const reply = await send(app.port, 'GET', path)
    assert.ok(!reply.text.includes(KEY), path)
    assert.ok(reply.status < 500, path)
  }
})

test('pages are served with a strict policy', async () => {
  const policy = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'"
  for (const path of ['/', '/runs/abc', '/runs/run.1', '/conversations/user%40example.com']) {
    const reply = await send(app.port, 'GET', path)
    assert.equal(reply.status, 200)
    assert.match(reply.text, /Backstep/)
    assert.equal(reply.headers['content-security-policy'], policy)
  }
  assert.match(String((await send(app.port, 'GET', '/app.js')).headers['content-type']), /javascript/)
  assert.equal((await send(app.port, 'GET', '/missing.js')).status, 404)
  assert.equal((await send(app.port, 'GET', '/api/none')).status, 404)
  assert.equal((await send(app.port, 'DELETE', '/api/health')).status, 405)
})

function runMain(port: number) {
  const child = spawn(process.execPath, ['server/main.ts'], {
    env: { ...process.env, BACKSTEP_DATA: join(root, 'main data'), BACKSTEP_PORT: String(port) },
  })
  let output = ''
  child.stdout.on('data', (chunk) => (output += chunk))
  child.stderr.on('data', (chunk) => (output += chunk))
  return { child, output: () => output }
}

test('main starts and prints how to connect', async () => {
  const { child, output } = runMain(0)
  try {
    while (!output().includes('BACKSTEP_KEY=')) await new Promise((done) => setTimeout(done, 20))
    const url = /http:\/\/127\.0\.0\.1:\d+/.exec(output())![0]
    assert.equal((await fetch(`${url}/api/health`)).status, 200)
  } finally {
    child.kill()
  }
})

test('main explains a busy port', async () => {
  const blocker = createServer().listen(0, '127.0.0.1')
  await new Promise((done) => blocker.once('listening', done))
  const { port } = blocker.address() as AddressInfo
  const { child, output } = runMain(port)
  const code = await new Promise((done) => child.once('close', done))
  blocker.close()
  assert.equal(code, 1)
  assert.ok(output().includes(`Port ${port} is already in use. Set BACKSTEP_PORT to use another.`))
})
