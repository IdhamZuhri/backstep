import assert from 'node:assert/strict'
import { test } from 'node:test'
import { adviceFor } from '../server/insights/advice.ts'
import { kinds, type CheckKind } from '../server/checks/types.ts'

test('every kind of problem has short advice with the real name in it', () => {
  const said = new Set<string>()
  const look = (advice: { what: string; steps: string[] }, name: string) => {
    assert.ok(advice.what.includes(name), advice.what)
    assert.ok(advice.steps.length >= 2 && advice.steps.length <= 4, JSON.stringify(advice))
    assert.equal(new Set(advice.steps).size, advice.steps.length)
    for (const text of [advice.what, ...advice.steps]) assert.match(text, /^[^a-z].{10,220}\.$/s)
    said.add(advice.steps.join())
  }
  look(adviceFor({ kind: 'tool_error', signature: 'tool_error|find_order|x', detail: 'boom' }), 'find_order')
  look(adviceFor({ kind: 'model_error', signature: 'model_error|qwen3.5:4b|x', detail: 'boom' }), 'qwen3.5:4b')
  look(adviceFor({ kind: 'run_error', signature: 'run_error||x', detail: 'KeyError' }), 'KeyError')
  look(adviceFor({ kind: 'run_error', signature: 'run_error||', detail: '' }), 'without a message')
  look(adviceFor({ kind: 'repeat', signature: 'repeat|find_order', detail: '' }), 'find_order')
  look(adviceFor({ kind: 'interrupted', signature: 'interrupted|chat', detail: '' }), 'chat')
  look(adviceFor({ kind: 'interrupted', signature: 'interrupted|', detail: '' }), 'never')
  look(adviceFor({ kind: 'rating', signature: 'rating', detail: '' }), 'You')
  for (const kind of Object.keys(kinds) as CheckKind[]) look(adviceFor({ kind: 'check', signature: 'check|c', detail: '' }, { id: 'c', version: 1, name: `The ${kind} one`, kind, config: { tool: 'issue_refund' } }), `The ${kind} one`)
  look(adviceFor({ kind: 'check', signature: 'check|gone', detail: '' }, null), 'check')
  assert.ok(said.size > 20)
})

test('known messages have their own advice, in English and Malay', () => {
  const first = (detail: string, kind: 'tool_error' | 'model_error' = 'tool_error') => adviceFor({ kind, signature: `${kind}|x|`, detail }).steps[0]!
  for (const [detail, about] of [
    ['timeout after 30 seconds', /time/i], ['Permintaan tamat masa', /time/i], ['connect ECONNREFUSED 127.0.0.1:80', /running|reach/i], ['HTTP 429 Too Many Requests', /often|wait/i],
    ['401 Unauthorized', /key|allowed/i], ["KeyError: 'id'", /field/i], ['Unexpected token < in JSON', /JSON/],
  ] as const) assert.match(first(detail), about, detail)
  assert.match(first('This model\'s maximum context length is 8192 tokens', 'model_error'), /shorter|long/i)
  assert.match(first('model "x" not found, try pulling it first', 'model_error'), /install|name/i)
})
