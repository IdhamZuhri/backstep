import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

test('the launcher starts Clearun once, and a second start only points to it', async () => {
  const data = mkdtempSync(join(tmpdir(), 'clearun launch '))
  const free = createServer().listen(0, '127.0.0.1')
  await new Promise((done) => free.once('listening', done))
  const { port } = free.address() as AddressInfo
  await new Promise((done) => free.close(done))

  const launch = () => spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/launch.ts', '--no-open', '--no-build'],
    { env: { ...process.env, CLEARUN_DATA: data, CLEARUN_PORT: String(port) } })
  const first = launch()
  const ended = new Promise((done) => first.once('close', done))
  try {
    let ok = false
    for (let i = 0; i < 100 && !ok; i++) {
      ok = await fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.ok, () => false)
      if (!ok) await sleep(100)
    }
    assert.ok(ok)
    const second = launch()
    let printed = ''
    second.stdout.on('data', (chunk) => (printed += chunk))
    assert.equal(await new Promise((done) => second.once('close', done)), 0)
    assert.match(printed, /already running/)
    assert.equal(first.exitCode, null)
  } finally {
    first.kill()
    await ended
    rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
