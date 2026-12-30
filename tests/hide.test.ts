import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { hideBatch, readHide, saveHide } from '../server/store/hide.ts'
import { openDb } from '../server/store/db.ts'
import { KEY, send, startApp } from './helpers.ts'

let app: Awaited<ReturnType<typeof startApp>>
before(async () => void (app = await startApp()))
after(() => app.close())
const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = { origin: app.url }) => {
  const reply = await send(app.port, method, path, headers, body === undefined ? undefined : JSON.stringify(body))
  return { status: reply.status, body: JSON.parse(reply.text || 'null') }
}
const withKey = { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' }
const all = ['email', 'phone', 'mykad', 'card', 'key']
const secrets = ['ali@example.com', '012-345 6789', '900101-14-5678', '4111 1111 1111 1111', '4111111111111111', '60123456789', `sk-${'abcDEF123456'.repeat(3)}`]
const now = Date.now() * 1000
const batch = (id: string) => ({
  runs: [{
    id, agent: 'shop', name: `Soalan ${secrets[0]}`, status: 'error', start_us: now, end_us: now + 5, conversation_id: '+60123456789', tags: ['vip', secrets[1]],
    input: `Saya ${secrets[0]}, ${secrets[1]}`, output: { [secrets[0]!]: [secrets[2], { deep: secrets[3] }] }, error: `Failed for ${secrets[0]}`,
  }],
  steps: [{
    id: 's1', run_id: id, name: `find ${secrets[0]}`, type: 'tool', status: 'error', start_us: now, end_us: now + 5, tokens_in: 1234567890, input: { phone: 60123456789, card: 4111111111111111 }, output: secrets[6],
    error: secrets[2], attributes: { contact: secrets[1] },
  }],
})
/** Everything that is stored, as one text. */
const stored = (id: string) => {
  const rows = [app.db.prepare('select * from runs where id = ?').get(id), ...app.db.prepare('select * from steps where run_id = ?').all(id), ...app.db.prepare('select * from search where run_id = ?').all(id),
    ...app.db.prepare('select body from step_search where rowid in (select num from steps where run_id = ?)').all(id)]
  return JSON.stringify(rows)
}

test('off until it is turned on, and old runs do not change', async () => {
  assert.deepEqual((await call('GET', '/api/settings')).body.hide, { kinds: [], allow: [] })
  assert.equal((await call('POST', '/api/ingest', batch('old'), withKey)).status, 200)
  for (const hide of [{ kinds: ['name'] }, { kinds: 'email' }, 5, { kinds: ['email'], allow: [''] }]) assert.equal((await call('PUT', '/api/settings', { hide })).status, 400, JSON.stringify(hide))
  assert.equal((await call('PUT', '/api/settings', { hide: { kinds: all } }, withKey)).status, 403, 'an agent cannot change this with its key')
  assert.equal((await call('PUT', '/api/settings', { hide: { kinds: all, allow: ['help@kedai.my'] } })).status, 200)
  assert.deepEqual((await call('GET', '/api/settings')).body.hide, { kinds: all, allow: ['help@kedai.my'] })
  assert.ok(stored('old').includes(secrets[0]!))
})

test('nothing private is left after any way of saving', async () => {
  const file = { format: 'clearun/1', ...batch('imported') }
  assert.equal((await call('POST', '/api/ingest', batch('kit'), withKey)).body.rejected.length, 0)
  assert.equal((await call('POST', '/api/import', file)).body.runs, 1)
  const attribute = (key: string, value: string) => ({ key, value: { stringValue: value } })
  const span = { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), name: `chat ${secrets[0]}`, startTimeUnixNano: String(now * 1000), endTimeUnixNano: String(now * 1000 + 5000), attributes: [attribute('input.value', secrets[0]!), attribute('output.value', secrets[1]!), attribute('x', secrets[2]!)], status: { code: 2, message: secrets[3] } }
  assert.equal((await call('POST', '/v1/traces', { resourceSpans: [{ scopeSpans: [{ spans: [span] }] }] }, withKey)).status, 200)
  // A later message about the same run.
  await call('POST', '/api/ingest', { runs: [{ ...batch('kit').runs[0], output: `Telefon ${secrets[1]}, emel help@kedai.my` }], steps: [] }, withKey)
  for (const id of ['kit', 'imported', 'a'.repeat(32)]) {
    const text = stored(id)
    assert.ok(text.includes('[hidden: email]'), id)
    for (const secret of [...secrets, '+60123456789']) assert.ok(!text.includes(secret), `${id}: ${secret}`)
  }
  const { run, tree } = (await call('GET', '/api/runs/kit')).body
  assert.deepEqual([run.output, run.start_us, run.tokens_in, tree[0].input], ['Telefon [hidden: phone], emel help@kedai.my', now, 1234567890, { phone: '[hidden: phone]', card: '[hidden: card]' }])
  assert.equal((await call('GET', '/api/runs?q=ali%40example.com&source=live')).body.runs.map((r: { id: string }) => r.id).join(), 'old')
})

test('hidden data still fails the check, and conversations stay apart', async () => {
  const { body } = await call('POST', '/api/checks/try', { run_id: 'imported', kind: 'no_private', config: {} })
  assert.equal(body.verdict, 'fail')
  assert.match(body.reason, /hidden/)
  const chat = async (id: string, conversation_id: string) => {
    await call('POST', '/api/ingest', { runs: [{ ...batch(id).runs[0], conversation_id }], steps: [] }, withKey)
    return (await call('GET', `/api/runs/${id}`)).body.run.conversation_id as string
  }
  const [a, b, c, d] = [await chat('c1', '+60123456789'), await chat('c2', '+60123456789'), await chat('c3', '+60123456780'), await chat('c4', 'chat-42')]
  assert.match(a, /^hidden-[0-9a-f]{12}$/)
  assert.deepEqual([a === b, a === c, d], [true, false, 'chat-42'])
})

test('names of values that become equal are all kept', () => {
  const db = openDb(':memory:')
  saveHide(db, { kinds: ['email'], allow: [] })
  assert.deepEqual(readHide(db).kinds, ['email'])
  const run = { id: 'r', agent: 'a', status: 'ok' as const, start_us: 1, output: { 'a@x.com': 1, 'b@x.com': 2, __proto__x: 3 } }
  assert.deepEqual(hideBatch(db, { runs: [run], steps: [] }).runs[0]!.output, { '[hidden: email]': 1, '[hidden: email] 2': 2, __proto__x: 3 })
})
