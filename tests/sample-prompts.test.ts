import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { listTestSets, saveTarget } from '../server/store/evals.ts'
import { getPrompt, savePrompt } from '../server/store/prompts.ts'
import type { ExperimentDetail } from '../server/types.ts'
import { KEY, send, startApp } from './helpers.ts'

let app: Awaited<ReturnType<typeof startApp>>
const folder = mkdtempSync(join(tmpdir(), 'clearun sample '))
before(async () => {
  process.env.CLEARUN_CACHE = folder
  app = await startApp()
})
after(async () => {
  await app.close()
  rmSync(folder, { recursive: true, force: true })
})

const page = async (method: string, path: string, body: unknown = {}) => {
  const reply = await send(app.port, method, path, { origin: app.url }, method === 'GET' ? undefined : JSON.stringify(body))
  assert.equal(reply.status, 200, reply.text)
  return JSON.parse(reply.text)
}
const commands = { python: 'python examples/shop-agent/agent.py', node: 'node examples/shop-agent/agent.ts' }
async function ask(command: string) {
  const child = spawn(`${command} "Can I return order 1042?"`, { shell: true, env: { ...process.env, CLEARUN_URL: app.url, CLEARUN_KEY: KEY } })
  let printed = ''
  child.stdout.on('data', (chunk) => (printed += chunk))
  await new Promise((done) => child.once('close', done))
  return printed.replaceAll('\r', '').trim()
}
const both = () => Promise.all(Object.values(commands).map(ask))

test('changing the live prompt changes the sample agent, and undo brings the old answer back', async () => {
  const [plain, other] = await both()
  assert.match(plain!, /30 days/)
  assert.equal(other, plain)

  assert.equal((await page('POST', '/api/sample/prompts')).added, 2)
  assert.deepEqual(await both(), [plain, plain])
  await page('PUT', '/api/prompts/shop-support-reply/live', { version: 2 })
  const friendly = `${plain}\n\nAnything else? / Ada apa-apa lagi?`
  assert.deepEqual(await both(), [friendly, friendly])
  await page('POST', '/api/prompts/shop-support-reply/undo')
  assert.deepEqual(await both(), [plain, plain])

  savePrompt(app.db, { name: 'shop-support', text: 'my own' })
  assert.equal((await page('POST', '/api/sample/prompts')).added, 0)
  assert.equal(getPrompt(app.db, 'shop-support')!.newest, 3, 'your own versions stay')
})

test('a worse draft is found by a test while the good version stays live', async () => {
  await page('POST', '/api/sample')
  const [set] = listTestSets(app.db)
  const results: ExperimentDetail[] = []
  for (const [language, prompt] of [['node', 'shop-support-reply@1'], ['python', 'shop-support-reply@3']] as const) {
    saveTarget(app.db, 'shop-support', { kind: 'command', command: commands[language], folder: resolve('.') })
    const { id } = await page('POST', '/api/experiments', { set_id: set!.id, prompt, repeats: 1, parallel: 4 })
    let found: ExperimentDetail
    do {
      await sleep(100)
      found = await page('GET', `/api/experiments/${id}`)
    } while (found.status !== 'done')
    assert.deepEqual([found.prompts_used, found.prompt_missed], [[{ ref: prompt, runs: 12 }], 0])
    results.push(found)
  }
  assert.equal(results[0]!.score.rate, 1)
  assert.equal((await page('GET', `/api/experiments/${results[1]!.id}/compare?before=${results[0]!.id}`)).result, 'worse')
  assert.equal(getPrompt(app.db, 'shop-support-reply')!.live, 1)
})
