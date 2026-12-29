import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { loadConfig } from '../server/config.ts'
import { openDb } from '../server/store/db.ts'
import { keepClean, readKeepDays, saveKeepDays } from '../server/store/settings.ts'
import { saveBatch } from '../server/store/write.ts'
import { KEY, send, startApp } from './helpers.ts'

const DAY = 86_400_000
const run = (id: string, daysOld = 0) => {
  const start_us = (Date.now() - daysOld * DAY) * 1000
  return { id, agent: 'a', name: 'answer', status: 'ok' as const, start_us, end_us: start_us + 1000 }
}
const folder = (t: TestContext) => {
  const dir = mkdtempSync(join(tmpdir(), 'backstep settings '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function open(t: TestContext) {
  const dataDir = folder(t)
  const app = await startApp({ dataDir })
  t.after(async () => {
    await app.close()
    app.db.close()
  })
  const call = async (method: string, path: string, body?: unknown, key = KEY) => {
    const reply = await send(app.port, method, path, { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body === undefined ? undefined : JSON.stringify(body))
    return { status: reply.status, body: JSON.parse(reply.text) }
  }
  const ids = () => app.db.prepare('select id from runs order by id').all().map((row) => row.id)
  return { ...app, dataDir, call, ids }
}

test('a changed price affects new runs only', async (t) => {
  const { call } = await open(t)
  const send1 = (id: string) => call('POST', '/api/ingest', {
    runs: [run(id)], steps: [{ id: 's', run_id: id, name: 'chat', type: 'model', status: 'ok', model: 'm', tokens_in: 1_000_000, tokens_out: 0, start_us: 1, end_us: 2 }],
  })
  const cost = async (id: string) => (await call('GET', `/api/runs/${id}`)).body.run.cost
  await call('PUT', '/api/settings', { prices: [{ model: 'm', input_per_million: 2, output_per_million: 0 }] })
  await send1('before')
  await call('PUT', '/api/settings', { prices: [{ model: 'm', input_per_million: 5, output_per_million: 0 }] })
  await send1('after')
  assert.deepEqual([await cost('before'), await cost('after')], [2, 5])
})

test('a new price fills in blank costs and changes no other cost', async (t) => {
  const { call, db } = await open(t)
  const chat = { name: 'chat', type: 'model' as const, status: 'ok' as const, tokens_in: 1_000_000, tokens_out: 1_000_000, start_us: 1, end_us: 2 }
  saveBatch(db, { runs: [run('blank'), run('known'), run('other'), run('none')], steps: [
    { ...chat, id: '1', run_id: 'blank', model: 'M1' }, { ...chat, id: '2', run_id: 'blank', model: 'm1' },
    { ...chat, id: '1', run_id: 'known', model: 'm1', cost: 9 }, { ...chat, id: '1', run_id: 'other', model: 'm2' },
    { ...chat, id: '1', run_id: 'none', model: 'm1', tokens_in: null, tokens_out: null },
  ] })
  const saved = await call('PUT', '/api/settings', { prices: [{ model: 'm1', input_per_million: 1, output_per_million: 2 }] })
  assert.equal(saved.body.filled, 1)
  const cost = async (id: string) => (await call('GET', `/api/runs/${id}`)).body.run.cost
  assert.deepEqual([await cost('blank'), await cost('known'), await cost('other'), await cost('none')], [6, 9, null, null])
})

test('old runs are kept unless automatic deletion is on', async (t) => {
  const { call, db, ids } = await open(t)
  saveBatch(db, { runs: [run('new'), run('week', 8), run('year', 400)], steps: [] })
  assert.equal((await call('GET', '/api/settings')).body.keep_days, null)
  keepClean(db)()
  assert.equal(ids().length, 3)

  assert.deepEqual((await call('GET', '/api/settings/old-runs?days=30')).body, { count: 1 })
  const saved = await call('PUT', '/api/settings', { keep_days: 30 })
  assert.deepEqual([saved.body.keep_days, saved.body.deleted], [30, 1])
  assert.deepEqual(ids(), ['new', 'week'])

  // Saving prices leaves the choice alone, and it can be turned off again.
  assert.equal((await call('PUT', '/api/settings', { prices: [] })).body.keep_days, 30)
  assert.equal((await call('PUT', '/api/settings', { keep_days: null })).body.keep_days, null)
})

test('a wrong number of days changes nothing', async (t) => {
  const { call, db, ids } = await open(t)
  saveBatch(db, { runs: [run('year', 400)], steps: [] })
  for (const keep_days of [0, -1, 1.5, '30', 1e9, {}]) assert.equal((await call('PUT', '/api/settings', { keep_days })).status, 400, String(keep_days))
  assert.equal((await call('PUT', '/api/settings', {})).status, 400)
  assert.equal((await call('PUT', '/api/settings', { prices: [{ model: '' }], keep_days: 1 })).status, 400)
  assert.equal((await call('GET', '/api/settings/old-runs?days=0')).status, 400)
  assert.equal((await call('GET', '/api/settings/old-runs')).status, 400)
  assert.deepEqual([readKeepDays(db), ids()], [null, ['year']])
})

test('automatic deletion runs at the start and once a day', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() })
  const db = openDb(':memory:')
  t.after(() => db.close())
  const count = () => (db.prepare('select count(*) as n from runs').get() as { n: number }).n
  saveBatch(db, { runs: [run('old', 31), run('almost', 29.5), run('new')], steps: [] })
  saveKeepDays(db, 30)
  const stop = keepClean(db)
  assert.equal(count(), 2)
  t.mock.timers.tick(DAY)
  assert.equal(count(), 1)
  stop()
  t.mock.timers.tick(DAY * 40)
  assert.equal(count(), 1)
})

test('a new key replaces the old one at once and after a restart', async (t) => {
  const { call, dataDir } = await open(t)
  const { body } = await call('POST', '/api/settings/key')
  assert.match(body.key, /^[\w-]{43}$/)
  assert.notEqual(body.key, KEY)
  assert.equal((await call('POST', '/api/ingest', { runs: [run('r')], steps: [] })).status, 401)
  assert.equal((await call('POST', '/api/ingest', { runs: [run('r')], steps: [] }, body.key)).status, 200)
  assert.equal(loadConfig(dataDir).key, body.key)
})

test('a backup can be opened and has the same runs', async (t) => {
  const { call, db } = await open(t)
  saveBatch(db, { runs: [run('r')], steps: [] })
  const first = await call('POST', '/api/backup')
  const second = await call('POST', '/api/backup')
  assert.notEqual(first.body.path, second.body.path)
  assert.ok(existsSync(first.body.path))
  assert.equal(readFileSync(first.body.path).length, first.body.bytes)
  const copy = openDb(first.body.path)
  assert.deepEqual(copy.prepare('select id from runs').all().map((row) => row.id), ['r'])
  copy.close()
})

test('settings changes need the key when they do not come from a Backstep page', async (t) => {
  const { port } = await open(t)
  for (const [method, path] of [['PUT', '/api/settings'], ['POST', '/api/settings/key'], ['POST', '/api/backup']] as const) {
    assert.equal((await send(port, method, path, {}, '{}')).status, 403, path)
  }
})
