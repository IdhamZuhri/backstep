import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, beforeEach, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createLocalAi, LocalAiError } from '../server/local-ai/ollama.ts'

let server: Server
let url: string
let working = 0
let most = 0
let asked: { model: string; think: boolean; keep_alive: string; format: unknown; options: Record<string, number>; messages: { role: string; content: string }[] }[] = []
before(async () => {
  server = createServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += part
    if (req.url === '/api/tags') return void res.end('{"models":[{"name":"m:4b"},{"name":"plain:latest"}]}')
    if (req.url === '/api/ps') return void res.end('{"models":[{"name":"m:4b"}]}')
    const call = JSON.parse(body)
    if (req.url === '/api/show') return void res.end(JSON.stringify({ capabilities: call.model === 'plain:latest' ? ['embedding'] : ['completion', 'tools'] }))
    asked.push(call)
    most = Math.max(most, ++working)
    res.once('close', () => working--)
    const user: string = call.messages[1].content
    if (user === 'hang') return
    await sleep(60)
    if (user === 'missing') return void res.writeHead(404).end('{"error":"model not found"}')
    const content = user === 'broken' ? '{"a":' : JSON.stringify({ said: user })
    res.end(JSON.stringify({ message: { content }, prompt_eval_count: user === 'cut' ? 8192 : 50, eval_count: 7, done_reason: user === 'talks on' ? 'length' : 'stop' }))
  }).listen(0, '127.0.0.1')
  await new Promise((done) => server.once('listening', done))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
after(() => { server.closeAllConnections(); server.close() })
beforeEach(() => { asked = []; most = 0 })

const ai = (over = {}) => createLocalAi({ url, model: () => 'm:4b', ...over })
const request = (user: string) => ({ system: 'judge', user, schema: { type: 'object' } })
const failure = (work: Promise<unknown>) => work.then(() => assert.fail('it should have failed'), (error: unknown) => {
  assert.ok(error instanceof LocalAiError, String(error))
  return error.message
})

test('requests wait for each other, and one failure does not stop the next', async () => {
  const local = ai()
  const all = await Promise.allSettled(['satu', 'broken', 'tiga'].map((text) => local.ask(request(text))))
  assert.deepEqual(all.map((r) => r.status), ['fulfilled', 'rejected', 'fulfilled'])
  assert.deepEqual((all[2] as PromiseFulfilledResult<unknown>).value, { said: 'tiga' })
  assert.equal(most, 1)
  const [first] = asked
  assert.deepEqual([first!.model, first!.think, first!.keep_alive, first!.options.temperature, first!.options.num_ctx, first!.format], ['m:4b', false, '10m', 0, 8192, { type: 'object' }])
})

test('a cancelled request is never sent, and the one in progress ends at once', async () => {
  const local = ai()
  const stop = new AbortController()
  const running = failure(local.ask(request('hang'), stop.signal))
  const waiting = failure(local.ask(request('later'), stop.signal))
  await sleep(50)
  assert.equal((await local.state()).waiting, 2)
  stop.abort()
  assert.match(await running, /Stopped/)
  assert.match(await waiting, /Stopped/)
  assert.deepEqual(await local.ask(request('next')), { said: 'next' })
  assert.deepEqual(asked.map((a) => a.messages[1]!.content), ['hang', 'next'])
})

test('every problem has its own plain message', async () => {
  assert.match(await failure(ai({ url: 'http://127.0.0.1:9' }).ask(request('x'))), /Ollama is not running/)
  assert.match(await failure(ai().ask(request('missing'))), /ollama pull m:4b/)
  assert.match(await failure(ai().ask(request('broken'))), /could not be read/)
  assert.match(await failure(ai({ firstMs: 100, laterMs: 100 }).ask(request('hang'))), /too long to answer/)
  assert.match(await failure(ai().ask(request('x'.repeat(30_000)))), /too long for the local AI/)
  assert.match(await failure(ai().ask(request('cut'))), /too long for the local AI/)
  assert.equal(asked.some((a) => a.messages[1]!.content.length > 20_000), false)
})

test('the state says what is missing', async () => {
  assert.deepEqual(await ai().state(), { running: true, model: 'm:4b', hasModel: true, loaded: true, waiting: 0 })
  assert.deepEqual(await ai({ model: () => 'plain' }).state(), { running: true, model: 'plain', hasModel: true, loaded: false, waiting: 0 })
  assert.equal((await ai({ model: () => 'other' }).state()).hasModel, false)
  assert.equal((await ai({ url: 'http://127.0.0.1:9' }).state()).running, false)
})

const chat = (user: string, over = {}) => ({ model: 'other:1b', system: 'Jawab pendek.', user, temperature: 0.5, maxTokens: 90, ...over })

test('free answers use the chosen model and settings', async () => {
  const { ms, ...reply } = await ai().chat(chat('hai'))
  assert.deepEqual(reply, { text: '{"said":"hai"}', tokens_in: 50, tokens_out: 7, cut: false })
  assert.ok(ms >= 50)
  const [call] = asked
  assert.deepEqual([call!.model, call!.format, call!.options, call!.messages], ['other:1b', undefined, { temperature: 0.5, num_ctx: 8192, num_predict: 90 }, [{ role: 'system', content: 'Jawab pendek.' }, { role: 'user', content: 'hai' }]])
  assert.equal((await ai().chat(chat('talks on'))).cut, true)
  assert.match(await failure(ai().chat(chat('missing'))), /ollama pull other:1b/)
  assert.match(await failure(ai({ url: 'http://127.0.0.1:9' }).chat(chat('x'))), /Ollama is not running/)
})

test('only models that can write are offered', async () => {
  assert.deepEqual(await ai().models(), ['m:4b'])
  assert.match(await failure(ai({ url: 'http://127.0.0.1:9' }).models()), /Ollama is not running/)
})

test('judging and free answers share one queue, and leaving it takes no time', async () => {
  const local = ai()
  const stopFirst = new AbortController()
  const first = failure(local.ask(request('hang'), stopFirst.signal))
  const stop = new AbortController()
  const second = failure(local.chat(chat('never sent'), stop.signal))
  const third = local.chat(chat('tiga'))
  await sleep(30)
  const start = performance.now()
  stop.abort()
  assert.match(await second, /Stopped/)
  assert.ok(performance.now() - start < 50)
  assert.equal(asked.length, 1, 'the one in front continues')
  stopFirst.abort()
  await first
  assert.equal((await third).text, '{"said":"tiga"}')
  assert.deepEqual(asked.map((a) => a.messages[1]!.content), ['hang', 'tiga'])
})

test('work in the background goes last', async () => {
  const local = ai()
  const quiet = [1, 2].map((n) => local.ask({ ...request(`quiet ${n}`), background: true }))
  await Promise.all([...quiet, local.ask(request('person')), local.chat(chat('also a person'))])
  assert.deepEqual(asked.map((a) => a.messages[1]!.content), ['quiet 1', 'person', 'also a person', 'quiet 2'])
})
