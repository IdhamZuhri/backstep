import assert from 'node:assert/strict'
import { test } from 'node:test'
import { kinds, readRule, type CheckKind, type CheckRule } from '../server/checks/types.ts'
import { fromForm, fromText, toForm, toText } from '../web/src/evals/fields.ts'

const rules: CheckRule[] = [
  { kind: 'equals', config: { exact_case: true } },
  { kind: 'contains', config: { any: ['9 am, sharp', 'boleh'], none: ['90'] } },
  { kind: 'pattern', config: { pattern: ' a+ ', flags: 'i' } },
  { kind: 'json', config: { fields: { total: 'number', items: 'list' } } },
  { kind: 'tool_used', config: { tool: 'find_order', values: { order_id: '1042', note: 'a = b' } } },
  { kind: 'tools_in_order', config: { tools: ['a', 'b'] } },
  { kind: 'max_cost', config: { limit: 0.05 } },
  { kind: 'no_repeats', config: {} },
  { kind: 'no_private', config: { kinds: ['email'], allow: ['kedai@contoh.my'] } },
  { kind: 'custom', config: { rule: 'Jawapan mesti sopan.' } },
]

test('a check does not change when it is opened in a form and saved', () => {
  for (const rule of rules) assert.deepEqual(fromForm(rule.kind, toForm(rule)), rule)
})

test('empty forms and wrong entries are explained in words', () => {
  for (const kind of Object.keys(kinds) as CheckKind[]) {
    const rule = fromForm(kind, {})
    assert.deepEqual(typeof rule, typeof readRule({ kind, config: {} }), kind)
  }
  assert.match(fromForm('max_steps', { limit: 'abc' }) as string, /number/)
  assert.match(fromForm('tool_used', { tool: 'a', values: 'order_id' }) as string, /name = value/)
  assert.match(fromForm('json', { fields: 'total = money' }) as string, /number/)
})

test('questions that are not plain text stay what they are', () => {
  const input = { messages: [{ role: 'user', content: 'Hai' }] }
  assert.deepEqual(fromText(toText(input), input), input)
  assert.equal(fromText('1042', 'Order'), '1042', 'text stays text')
  assert.equal(fromText('', null), null)
  assert.equal(fromText('ya', null), 'ya')
  assert.throws(() => fromText('{"messages": [', input), /JSON/)
})
