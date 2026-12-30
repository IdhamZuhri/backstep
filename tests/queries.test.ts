import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { openDb } from '../server/store/db.ts'
import { compareRuns, getRun, listAgents, listRuns, type RunFilter } from '../server/store/read.ts'
import { overview } from '../server/store/dashboard.ts'
import { deleteRuns, exportRuns, importRuns } from '../server/store/transfer.ts'
import { saveBatch } from '../server/store/write.ts'
import type { RunIn, StepIn } from '../server/types.ts'
import { KEY, send, startApp } from './helpers.ts'

const NOW = 1_800_000_000_000_000
const SECOND = 1_000_000
const MINUTE = 60 * SECOND

let app: Awaited<ReturnType<typeof startApp>>
before(async () => void (app = await startApp()))
after(() => app.close())

const run = (id: string, over: Partial<RunIn> = {}): RunIn =>
  ({ id, agent: 'shop', name: 'answer', status: 'ok', start_us: NOW, end_us: NOW + SECOND, ...over })
const step = (run_id: string, id: string, start: number, over: Partial<StepIn> = {}): StepIn =>
  ({ id, run_id, parent_id: null, name: id, type: 'other', status: 'ok', start_us: NOW + start, end_us: NOW + start + 1, ...over })
const load = (runs: RunIn[], steps: StepIn[] = []) => {
  const db = openDb(':memory:')
  saveBatch(db, { runs, steps }, NOW)
  return db
}

test('each filter', () => {
  const db = load([
    run('a', { version: '1', tags: ['vip', 'x'], conversation_id: 'c', input: 'blue shoes' }),
    run('b', { agent: 'other', start_us: NOW + 5 * SECOND, end_us: NOW + 15 * SECOND, output: 'line one\nshoes' }),
    run('c', { status: 'error', start_us: NOW + 9 * SECOND, end_us: NOW + 9.5 * SECOND, error: 'no stock' }),
    run('d', { status: 'running', start_us: NOW - SECOND, end_us: null }),
  ], [step('b', 's', 0, { tokens_in: 1, cost: 2 }), step('c', 'find_order', 0, { tokens_in: 1, cost: 1 })])
  const ids = (filter: RunFilter, now = NOW) => listRuns(db, filter, now).runs.map((r) => r.id).join('')
  assert.equal(ids({}), 'cbad')
  assert.equal(ids({ agent: 'other' }), 'b')
  assert.equal(ids({ version: '1' }), 'a')
  assert.equal(ids({ status: 'error' }), 'c')
  assert.equal(ids({ status: 'running' }), 'd')
  assert.equal(ids({ status: 'interrupted' }), '')
  assert.equal(ids({ status: 'interrupted' }, NOW + 11 * MINUTE), 'd')
  assert.equal(ids({ status: 'running' }, NOW + 11 * MINUTE), '')
  assert.equal(ids({ tag: 'vip' }), 'a')
  assert.equal(ids({ conversation: 'c' }), 'a')
  assert.equal(ids({ from_us: NOW + SECOND, to_us: NOW + 9 * SECOND }), 'b')
  assert.equal(ids({ min_ms: 1000 }), 'ba')
  assert.equal(ids({ min_cost: 1.5 }), 'b')
  assert.equal(ids({ q: 'shoes' }), 'ba')
  assert.equal(ids({ q: 'SHOE blue' }), 'a')
  assert.equal(ids({ q: 'find_order' }), 'c')
  assert.equal(ids({ q: 'stock', agent: 'other' }), '')
  assert.equal(ids({ sort: 'slowest' }), 'bacd')
  assert.equal(ids({ sort: 'costliest' }).slice(0, 2), 'bc')
  assert.equal(listRuns(db, { q: 'blue' }, NOW).runs[0]!.preview, 'blue shoes')
})

test('paging shows each run once, even with equal times', () => {
  const db = load(Array.from({ length: 250 }, (_, i) => run(`r${i}`, { status: i % 3 ? 'ok' : 'error' })))
  for (const sort of ['newest', 'slowest', 'costliest'] as const) {
    const seen: string[] = []
    let cursor: string | undefined
    let pages = 0
    do {
      const page = listRuns(db, { sort, limit: 40, ...(cursor ? { cursor } : {}) }, NOW)
      seen.push(...page.runs.map((r) => r.id))
      cursor = page.next ?? undefined
      pages++
    } while (cursor)
    assert.equal(pages, 7)
    assert.equal(seen.length, 250)
    assert.equal(new Set(seen).size, 250)
  }
  assert.throws(() => listRuns(db, { cursor: 'rubbish' }), /page/)
})

test('search finds text inside steps', () => {
  const db = load([run('a'), run('b'), run('c', { input: 'tapak kaki' })], [
    step('a', 's', 0, { output: { note: 'Kedai tutup\nesok pagi' } }), step('a', 't', 1, { error: 'TimeoutError: gateway' }),
    step('b', 's', 0, { input: 'Saya nak beli buku-buku lama' }),
  ])
  const ids = (q: string) => listRuns(db, { q }, NOW).runs.map((r) => r.id).join('')
  assert.deepEqual(['esok', 'gateway', 'buku-buku', 'buku', 'kedai timeouterror', 'kedai buku', 'kaki'].map(ids), ['a', 'a', 'b', 'b', 'a', '', 'c'])
  // A step that is sent again replaces its text, and a deleted run leaves nothing behind.
  saveBatch(db, { runs: [], steps: [step('b', 's', 0, { input: 'Saya nak beli kasut' })] }, NOW)
  assert.deepEqual([ids('buku'), ids('kasut')], ['', 'b'])
  deleteRuns(db, { ids: ['a'] })
  assert.equal(ids('esok'), '')
  saveBatch(db, { runs: [run('d')], steps: [step('d', 's', 0, { output: 'baru' })] }, NOW)
  assert.deepEqual([ids('esok'), ids('baru')], ['', 'd'])
})

test('unusual searches do not fail', () => {
  const db = load([run('a', { input: '請退款中文 100% "quoted" a*b' }), run('b', { input: 'plain' })])
  const ids = (q: string) => listRuns(db, { q }, NOW).runs.map((r) => r.id).join('')
  for (const q of ['"', '*', 'AND', 'NOT', 'a"b', '(', 'NEAR(', '-', ':', '\\', 'body:x', '\0']) assert.doesNotThrow(() => ids(q), q)
  assert.equal(ids('文'), 'a')
  assert.equal(ids('100%'), 'a')
  assert.equal(ids('%'), 'a')
  assert.equal(ids('"quoted"'), 'a')
  assert.equal(ids('   '), 'ba')
})

test('overview', () => {
  const runs = Array.from({ length: 20 }, (_, i) =>
    run(`r${i}`, { start_us: NOW + i * MINUTE, end_us: NOW + i * MINUTE + (i + 1) * SECOND, status: i < 5 ? 'error' : 'ok', version: i < 10 ? '1' : '2' }))
  const db = load(runs, [step('r1', 's', 0, { tokens_in: 10, tokens_out: 5, cost: 1.5 }), step('r2', 't', 0, { tokens_in: 1, model: 'unknown' })])
  const all = overview(db, { from_us: NOW, to_us: NOW + 60 * MINUTE })
  assert.deepEqual([all.total, all.ok, all.error, all.tokens, all.cost, all.unknown_cost], [20, 15, 5, 16, 1.5, 1])
  assert.deepEqual([all.median_ms, all.p95_ms], [10_500, 19_000])
  assert.ok(all.buckets.length > 5 && all.buckets.length <= 60)
  assert.equal(all.buckets.reduce((sum, b) => sum + b.ok, 0), 15)
  assert.equal(all.buckets.reduce((sum, b) => sum + b.error, 0), 5)
  assert.deepEqual(all.versions.map(({ version, total, ok }) => ({ version, total, ok })), [{ version: '2', total: 10, ok: 10 }, { version: '1', total: 10, ok: 5 }])

  assert.equal(overview(db, { agent: 'none', from_us: NOW, to_us: NOW + MINUTE }).total, 0)
  assert.equal(overview(db, { agent: 'none', from_us: NOW, to_us: NOW + MINUTE }).cost, null)
  const ever = overview(db, { from_us: 0, to_us: NOW + 60 * MINUTE })
  assert.equal(ever.total, 20)
  assert.ok(ever.buckets.length <= 60)
  assert.deepEqual(listAgents(db), [{ agent: 'shop', runs: 20, last_us: NOW + 19 * MINUTE, versions: ['2', '1'] }])
})

test('compare lines up steps', () => {
  const steps = (id: string, list: [string, string | null, string, unknown][]) =>
    list.map(([key, parent, name, output], i) => step(id, `${id}${key}`, i, { parent_id: parent && `${id}${parent}`, name, output }))
  const db = load([run('L'), run('R')], [
    ...steps('L', [['0', null, 'answer', 1], ['1', '0', 'find', 'x'], ['2', '0', 'policy', 'p'], ['3', '0', 'reply', 'yes'], ['4', '1', 'inner', 1]]),
    ...steps('R', [['0', null, 'answer', 1], ['1', '0', 'find', 'x'], ['2', '0', 'find', 'x'], ['3', '0', 'reply', 'no'], ['4', '1', 'inner', 1]]),
  ])
  const { rows, a, b } = compareRuns(db, 'L', 'R')!
  assert.deepEqual([a.id, b.id], ['L', 'R'])
  assert.deepEqual(rows.map((r) => [r.depth, r.left?.name ?? null, r.right?.name ?? null, r.change]), [
    [0, 'answer', 'answer', 'same'], [1, 'find', 'find', 'same'], [2, 'inner', 'inner', 'same'], [1, null, 'find', 'added'],
    [1, 'policy', null, 'removed'], [1, 'reply', 'reply', 'changed'],
  ])
  assert.equal(compareRuns(db, 'L', 'none'), null)
})

test('export, delete, import gives the same run', () => {
  const db = load(
    [run('a', { input: { q: 1 }, tags: ['t'], version: '1', prompt_version: 'p' }), run('b'), run('live', { status: 'running', end_us: null })],
    [step('a', 's', 0, { attributes: { k: 1 }, cost: 1, input: 'x'.repeat(1_100_000) }), step('a', 'u', 1, { parent_id: 's' })],
  )
  const strip = (id: string) => {
    const found = getRun(db, id, NOW)!
    return { ...found, run: { ...found.run, updated_us: 0 } }
  }
  const original = strip('a')
  const file: unknown = JSON.parse(JSON.stringify(exportRuns(db, ['a', 'live', 'none'])))
  assert.equal(original.tree[0]!.truncated, true)

  assert.equal(deleteRuns(db, { ids: ['a', 'live', 'none'] }), 2)
  assert.equal(getRun(db, 'a'), null)
  assert.equal(db.prepare('select count(*) as n from steps').get()!.n, 0)
  assert.equal(db.prepare('select count(*) as n from search').get()!.n, 1)

  assert.deepEqual(importRuns(db, file), { runs: 2, rejected: [] })
  assert.deepEqual(strip('a'), original)
  assert.equal(getRun(db, 'live', NOW)!.run.status, 'interrupted')
  importRuns(db, file)
  assert.deepEqual(strip('a'), original)
  assert.equal(listRuns(db, {}, NOW).runs.length, 3)

  assert.throws(() => importRuns(db, { format: 'other/1', runs: [], steps: [] }), /Clearun export/)
  assert.equal(deleteRuns(db, { before_us: NOW }), 0)
  assert.equal(deleteRuns(db, { before_us: NOW + 1 }), 3)
})

test('addresses', async () => {
  const origin = { origin: app.url }
  const get = async (path: string) => {
    const reply = await send(app.port, 'GET', path)
    return [reply.status, JSON.parse(reply.text)] as const
  }
  saveBatch(app.db, { runs: [run('a', { conversation_id: 'c 1' }), run('b', { conversation_id: 'c 1', start_us: NOW + 1 })], steps: [step('a', 's', 0)] })

  assert.equal((await get('/api/runs?agent=shop&limit=1'))[1].runs.length, 1)
  assert.equal((await get('/api/runs?min_ms=abc'))[0], 400)
  assert.equal((await get('/api/runs?sort=random'))[0], 400)
  assert.equal((await get(`/api/overview?from_us=0&to_us=${NOW + MINUTE}`))[1].total, 2)
  assert.equal((await get('/api/agents'))[1].length, 1)
  assert.deepEqual((await get('/api/conversations/c%201'))[1].runs.map((r: RunIn) => r.id), ['a', 'b'])
  assert.equal((await get('/api/conversations/none'))[0], 404)
  assert.equal((await get('/api/compare?a=a&b=b'))[1].rows.length, 1)
  assert.equal((await get('/api/compare?a=a&b=none'))[0], 404)
  const file = await send(app.port, 'GET', '/api/export?ids=a,b')
  const many = JSON.stringify({ ids: ['a', 'b', ...Array.from({ length: 2000 }, () => crypto.randomUUID())] })
  assert.equal((await send(app.port, 'POST', '/api/export', origin, many)).text, file.text)
  assert.equal((await send(app.port, 'POST', '/api/export', origin, '{"ids":5}')).status, 400)
  assert.equal((await send(app.port, 'POST', '/api/export', { origin: 'https://evil.example' }, many)).status, 403)
  assert.match(String(file.headers['content-disposition']), /attachment; filename="clearun-.*\.json"/)

  const change = (method: string, path: string, body: unknown, headers: Record<string, string> = origin) =>
    send(app.port, method, path, headers, typeof body === 'string' ? body : JSON.stringify(body))
  assert.equal((await change('POST', '/api/import', file.text, {})).status, 403)
  assert.equal((await change('DELETE', '/api/runs', { ids: ['a'] }, {})).status, 403)
  assert.equal((await change('DELETE', '/api/runs', {})).status, 400)
  assert.equal((await change('DELETE', '/api/runs', { ids: ['a'], before_us: 5 })).status, 400)
  assert.deepEqual(JSON.parse((await change('DELETE', '/api/runs', { ids: ['a'] })).text), { deleted: 1 })
  assert.deepEqual(JSON.parse((await change('POST', '/api/import', file.text, { authorization: `Bearer ${KEY}` })).text), { runs: 2, rejected: [] })
  assert.equal((await change('POST', '/api/import', { format: 'x' })).status, 400)

  const prices = [{ model: 'm', input_per_million: 1, output_per_million: 2 }]
  assert.equal((await change('PUT', '/api/settings', { prices })).status, 200)
  assert.equal((await change('PUT', '/api/settings', { prices: [{ model: 'm', input_per_million: -1, output_per_million: 2 }] })).status, 400)
  const settings = (await get('/api/settings'))[1]
  assert.deepEqual([settings.prices, settings.key, settings.url], [prices, KEY, app.url])
  // Python on Windows needs a second to find out that localhost is 127.0.0.1.
  const local = await send(app.port, 'GET', '/api/settings', { host: `localhost:${app.port}` })
  assert.equal(JSON.parse(local.text).url, app.url)
})
