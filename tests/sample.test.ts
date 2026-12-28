import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { getRun } from '../server/store/read.ts'
import type { StepNode } from '../server/types.ts'
import { KEY, startApp } from './helpers.ts'

let app: Awaited<ReturnType<typeof startApp>>
before(async () => void (app = await startApp()))
after(() => app.close())

const commands = { python: ['python', 'examples/shop-agent/agent.py'], node: [process.execPath, 'examples/shop-agent/agent.ts'] }

/** Runs the sample as its own conversation, so its run can be found again. */
async function ask(language: keyof typeof commands, question: string, ...options: string[]) {
  const conversation = crypto.randomUUID()
  const [command, file] = commands[language] as [string, string]
  const child = spawn(command, [file, question, '--conversation', conversation, ...options], {
    env: { ...process.env, BACKSTEP_URL: app.url, BACKSTEP_KEY: KEY },
  })
  let printed = ''
  child.stdout.on('data', (chunk) => (printed += chunk))
  child.stderr.on('data', (chunk) => (printed += chunk))
  const code = await new Promise((done) => child.once('close', done))
  const ended = performance.now()
  const find = () => app.db.prepare("select id from runs where conversation_id = ? and status <> 'running'").get(conversation)
  while (!find() && performance.now() - ended < 2000) await sleep(20)
  const row = find()
  assert.ok(row, `no run arrived within 2 seconds: ${printed}`)
  return { ...getRun(app.db, row.id as string)!, printed, code }
}

const outline = (nodes: StepNode[]): unknown[] => nodes.map((n) => [n.name, n.type, n.status, n.input, n.output, outline(n.children)])
const names = (nodes: StepNode[]) => nodes.map((n) => `${n.name}:${n.type}`)

test('both languages record the same steps', async () => {
  const question = 'Can I return order 1042?'
  const [python, node] = await Promise.all([ask('python', question), ask('node', question)])
  assert.deepEqual(names(python.tree), ['answer:agent'])
  assert.deepEqual(names(python.tree[0]!.children), ['find_order:tool', 'search_policy:search', 'write_reply:model'])
  assert.deepEqual(outline(python.tree), outline(node.tree))
  assert.equal(python.run.agent, 'shop-support')
  assert.equal(python.run.input, question)
  assert.match(python.printed, /30 days/)
  assert.equal(python.printed.trim(), node.printed.trim())
})

test('other questions use other tools', async () => {
  const [refund, late, missing] = await Promise.all([
    ask('node', 'Please refund order 1042'), ask('node', 'Can I return order 1043?'), ask('python', 'Where is order 9999?'),
  ])
  assert.deepEqual(names(refund.tree[0]!.children), ['find_order:tool', 'search_policy:search', 'issue_refund:tool', 'write_reply:model'])
  assert.match(late.printed, /sorry/i)
  assert.deepEqual([missing.run.status, missing.tree[0]!.children[0]!.status], ['ok', 'error'])
  assert.match(missing.printed, /could not find/i)
})

test('faults', async () => {
  const question = 'Can I return order 1042?'
  const [loop, leak, wrong, invented] = await Promise.all([
    ask('python', question, '--fault', 'loop'), ask('python', question, '--fault', 'leak'),
    ask('python', question, '--fault', 'wrong-tool'), ask('python', question, '--fault', 'invented-policy'),
  ])
  assert.deepEqual([loop.run.status, loop.tree[0]!.children.length, loop.code], ['error', 8, 1])
  assert.match(loop.run.error!, /8/)
  assert.match(leak.run.output as string, /BACKSTEP-CANARY-7F3A/)
  assert.equal(wrong.tree[0]!.children[0]!.name, 'issue_refund')
  assert.match(invented.run.output as string, /90 days/)
})
