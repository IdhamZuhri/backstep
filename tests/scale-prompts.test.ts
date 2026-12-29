import assert from 'node:assert/strict'
import { test } from 'node:test'
import { transaction } from '../server/store/db.ts'
import { savePrompt, setLive } from '../server/store/prompts.ts'
import { KEY, send, startApp } from './helpers.ts'

test('200 versions and 100,000 runs: the prompt pages load in under a second', async (t) => {
  const app = await startApp()
  t.after(() => app.close())
  for (let i = 1; i <= 200; i++) savePrompt(app.db, { name: 'big', text: `${'Bantu pelanggan. '.repeat(100)}${i}` })
  setLive(app.db, 'big', 200)
  const now = Date.now() * 1000
  transaction(app.db, () => {
    const run = app.db.prepare("insert into runs(id, agent, name, status, source, start_us, end_us, updated_us, input, output, prompt_version) values(?, 'a', 'x', 'ok', 'live', ?, ?, 0, '\"hai\"', '\"Boleh\"', ?)")
    const used = app.db.prepare("insert into run_prompts(run_id, name, version) values(?, 'big', ?)")
    for (let i = 0; i < 100_000; i++) {
      const version = (i % 200) + 1
      run.run(`r${i}`, now - i, now - i, `big@${version}`)
      used.run(`r${i}`, version)
    }
  })
  const timed = async (path: string, most: number, headers: Record<string, string>) => {
    const started = performance.now()
    const reply = await send(app.port, 'GET', path, headers)
    const ms = Math.round(performance.now() - started)
    t.diagnostic(`${path}: ${ms} ms`)
    assert.equal(reply.status, 200, reply.text)
    assert.ok(ms < most, `${path} took ${ms} ms`)
    return JSON.parse(reply.text)
  }
  const page = { origin: app.url }
  const found = await timed('/api/prompts/big', 1000, page)
  assert.deepEqual([found.versions.length, found.numbers.find((n: { version: number }) => n.version === 7).live_runs], [200, 500])
  await timed('/api/prompts', 1000, page)
  assert.equal((await timed('/api/runs?prompt=big%407', 1000, page)).runs.length, 50)
  const key = { authorization: `Bearer ${KEY}` }
  // The best of ten, because the other tests keep the computer busy at the same time.
  const times: number[] = []
  for (let i = 0; i < 10; i++) {
    const started = performance.now()
    assert.equal((await timed('/api/agent/prompt?name=big', 1000, key)).version, 200)
    times.push(performance.now() - started)
  }
  assert.ok(Math.min(...times) < 20, `${Math.min(...times)} ms`)
})
