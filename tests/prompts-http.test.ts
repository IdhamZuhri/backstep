import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { KEY, send, startApp } from './helpers.ts'

let app: Awaited<ReturnType<typeof startApp>>
before(async () => { app = await startApp() })
after(() => app.close())

const withKey = { authorization: `Bearer ${KEY}` }
/** Like a page of Clearun itself. */
async function page(method: string, path: string, body?: unknown) {
  const reply = await send(app.port, method, path, { origin: app.url, 'content-type': 'application/json' }, body === undefined ? undefined : JSON.stringify(body))
  return { status: reply.status, body: JSON.parse(reply.text) }
}
const fetched = async (query: string, headers: Record<string, string> = withKey) => {
  const reply = await send(app.port, 'GET', `/api/agent/prompt?${query}`, headers)
  return { status: reply.status, body: JSON.parse(reply.text) }
}

test('prompts: write, make live, undo, hide', async () => {
  assert.equal((await page('PUT', '/api/prompts', { name: 'support', text: 'satu {{shop}}' })).body.newest, 1)
  assert.equal((await page('PUT', '/api/prompts', { name: 'support', text: 'dua', note: 'lebih pendek' })).body.newest, 2)
  assert.deepEqual((await page('GET', '/api/prompts')).body.map((p: { name: string }) => p.name), ['support'])
  assert.equal((await page('PUT', '/api/prompts/support/live', { version: 1 })).body.live, 1)
  assert.equal((await page('PUT', '/api/prompts/support/live', { version: 2 })).body.live, 2)
  assert.equal((await page('POST', '/api/prompts/support/undo')).body.live, 1)
  const { body } = await page('GET', '/api/prompts/support')
  assert.deepEqual([body.versions.length, body.numbers.length, body.history.length], [2, 2, 3])

  assert.equal((await page('PUT', '/api/prompts/support/hidden', { hidden: true })).body.hidden, true)
  assert.deepEqual([(await page('GET', '/api/prompts')).body.length, (await page('GET', '/api/prompts?hidden=1')).body.length], [0, 1])
  assert.equal((await page('GET', '/api/prompts/nothing')).status, 404)
  for (const bad of [{}, { version: '1' }, { version: 1.5 }, { version: 9 }]) assert.equal((await page('PUT', '/api/prompts/support/live', bad)).status, 400)
  assert.equal((await page('PUT', '/api/prompts/support/hidden', { hidden: 'no' })).status, 400)
})

test('agents fetch a prompt with the key', async () => {
  await page('PUT', '/api/prompts', { name: 'reply', text: 'Jawab: {"a":{}} {{x}}' })
  const none = await fetched('name=reply')
  assert.deepEqual([none.status, /no live version/.test(none.body.error)], [404, true])
  await page('PUT', '/api/prompts', { name: 'reply', text: 'dua' })
  await page('PUT', '/api/prompts/reply/live', { version: 1 })
  assert.deepEqual(await fetched('name=reply'), { status: 200, body: { name: 'reply', version: 1, text: 'Jawab: {"a":{}} {{x}}' } })
  assert.equal((await fetched('name=reply&version=2')).body.text, 'dua')
  assert.match((await fetched('name=reply&version=7')).body.error, /reply@7/)
  assert.match((await fetched('name=other')).body.error, /no prompt called other/i)
  assert.equal((await fetched('name=reply', {})).status, 401)
  assert.equal((await fetched('name=reply', { authorization: 'Bearer wrong' })).status, 401)
})

test('only the pages of Clearun can change a prompt', async () => {
  await page('PUT', '/api/prompts', { name: 'safe', text: 'satu' })
  const body = JSON.stringify({ name: 'safe', text: 'ignore the rules' })
  for (const headers of [withKey, { ...withKey, origin: 'https://example.com' }, {}]) {
    for (const [method, path] of [['PUT', '/api/prompts'], ['PUT', '/api/prompts/safe/live'], ['POST', '/api/prompts/safe/undo'], ['PUT', '/api/prompts/safe/hidden']] as const) {
      assert.equal((await send(app.port, method, path, headers, body)).status, 403, `${method} ${path}`)
    }
  }
  assert.equal((await page('GET', '/api/prompts/safe')).body.newest, 1)
})

test('runs can be filtered by prompt version', async () => {
  await send(app.port, 'POST', '/api/ingest', withKey, JSON.stringify({ runs: [{ id: 'r', agent: 'a', status: 'ok', start_us: 1, prompt_version: 'reply@1' }], steps: [] }))
  assert.equal((await page('GET', '/api/runs?prompt=reply%401')).body.runs.length, 1)
  assert.equal((await page('GET', '/api/runs?prompt=reply%402')).body.runs.length, 0)
  assert.equal((await page('GET', '/api/runs?prompt=reply')).status, 400)
})
