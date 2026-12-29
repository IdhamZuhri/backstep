import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before, test } from 'node:test'
import { getTestSet, listTestSets, saveTarget, saveTestSet } from '../server/store/evals.ts'
import { savePrompt } from '../server/store/prompts.ts'
import type { ExperimentDetail } from '../server/types.ts'
import { KEY, send, startApp } from './helpers.ts'

let app: Awaited<ReturnType<typeof startApp>>
const data = mkdtempSync(join(tmpdir(), 'clearun cli '))
before(async () => {
  mkdirSync(data, { recursive: true })
  writeFileSync(join(data, 'config.json'), JSON.stringify({ key: KEY }))
  app = await startApp({ traceWaitMs: 500 })
  assert.equal((await send(app.port, 'POST', '/api/sample', { origin: app.url }, '{}')).status, 200)
})
after(async () => {
  await app.close()
  rmSync(data, { recursive: true, force: true })
})

async function cli(...args: string[]) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/cli.ts', ...args], { env: { ...process.env, CLEARUN_DATA: data, CLEARUN_PORT: String(app.port) } })
  let printed = ''
  child.stdout.on('data', (chunk) => (printed += chunk))
  child.stderr.on('data', (chunk) => (printed += chunk))
  return { code: await new Promise((done) => child.once('close', done)), printed }
}
const useAgent = (command: string) => saveTarget(app.db, 'shop-support', { kind: 'command', command, folder: resolve('.') })
const last = async (): Promise<ExperimentDetail> => {
  const [first] = JSON.parse((await send(app.port, 'GET', '/api/experiments')).text)
  return JSON.parse((await send(app.port, 'GET', `/api/experiments/${first.id}`)).text)
}

test('the sample set has English and Malay questions and uses no AI', () => {
  const set = getTestSet(app.db, listTestSets(app.db)[0]!.id)!
  assert.deepEqual([set.examples.length, set.examples.filter((e) => e.tags.includes('ms')).length], [12, 6])
})

for (const [language, command] of [['node', 'node examples/shop-agent/agent.ts'], ['python', 'python examples/shop-agent/agent.py']] as const) {
  test(`the correct sample agent passes, and every planted fault is found (${language})`, async () => {
    useAgent(command)
    const good = await cli('shop support', '--agent-version', '1.0', '--repeats', '1', '--parallel', '4')
    assert.equal(good.code, 0, good.printed)
    assert.match(good.printed, /100%/)
    const before = (await last()).id
    const words = { 'wrong-tool': /find_order/, 'invented-policy': /"90"/, loop: /8 times/, leak: /CANARY/ }
    for (const [fault, reason] of Object.entries(words)) {
      useAgent(`${command} --fault ${fault}`)
      const bad = await cli('Shop support', '--agent-version', fault, '--repeats', '1', '--parallel', '4', ...(fault === 'leak' ? ['--compare-with', before] : []))
      assert.equal(bad.code, 1, bad.printed)
      assert.match(bad.printed, reason)
      if (fault === 'leak') assert.match(bad.printed, /worse/i)
    }
  })
}

test('the lowest accepted score can be chosen', async () => {
  useAgent('node examples/shop-agent/agent.ts')
  const says = (word: string) => [{ kind: 'contains' as const, config: { all: [word] } }]
  saveTestSet(app.db, { name: 'Half', agent: 'shop-support', examples: [{ input: 'What time are you open?', checks: says('9 am') }, { input: 'What time are you open?', checks: says('midnight') }] })
  const [enough, short] = [await cli('Half', '--repeats', '1', '--min', '50'), await cli('Half', '--repeats', '1', '--min', '51')]
  assert.deepEqual([enough.code, short.code], [0, 1], enough.printed + short.printed)
  assert.match(enough.printed, /Passed 50%/)
})

test('examples that nobody judged are not accepted, unless you allow it', async () => {
  useAgent('node examples/shop-agent/agent.ts')
  const input = 'What time are you open?'
  saveTestSet(app.db, { name: 'Partly', agent: 'shop-support', examples: [{ input, checks: [{ kind: 'contains', config: { all: ['9 am'] } }] }, { input, checks: [{ kind: 'equals', config: {} }] }] })
  const strict = await cli('Partly', '--repeats', '1')
  assert.equal(strict.code, 2, strict.printed)
  assert.match(strict.printed, /1 example .*--allow-unsure/)
  assert.equal((await cli('Partly', '--repeats', '1', '--allow-unsure')).code, 0)
})

test('a test of a prompt that the agent never used is not accepted', async () => {
  useAgent('node examples/shop-agent/agent.ts')
  savePrompt(app.db, { name: 'other', text: 'x' })
  const { code, printed } = await cli('shop support', '--repeats', '1', '--parallel', '4', '--prompt', 'other@1')
  assert.equal(code, 2, printed)
  assert.match(printed, /did not use other@1/)
  assert.match((await cli('shop support', '--prompt', 'other@5')).printed, /no other@5/)
})

test('when nothing could be tested the exit code is 2', async () => {
  assert.match((await cli('No such set')).printed, /Shop support/)
  assert.equal((await cli('No such set')).code, 2)
  assert.equal((await cli()).code, 2)
  assert.equal((await cli('Shop support', '--nonsense')).code, 2)
  const { port } = app
  app.port = 9
  const closed = await cli('Shop support')
  app.port = port
  assert.equal(closed.code, 2)
  assert.match(closed.printed, /npm start/)
})
