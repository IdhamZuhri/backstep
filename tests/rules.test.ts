import assert from 'node:assert/strict'
import { test } from 'node:test'
import { describeCheck } from '../server/checks/describe.ts'
import { findPrivate } from '../server/checks/private.ts'
import { runRule } from '../server/checks/rules.ts'
import { kinds, readRule, type CheckKind } from '../server/checks/types.ts'
import { openDb } from '../server/store/db.ts'
import { getRun } from '../server/store/read.ts'
import { saveBatch } from '../server/store/write.ts'
import type { RunIn, StepIn } from '../server/types.ts'

type Tool = [name: string, input: unknown, over?: Partial<StepIn>]
function judge(kind: CheckKind, config: Record<string, unknown>, output: unknown, { tools = [], run = {}, expected = null }: { tools?: Tool[]; run?: Partial<RunIn>; expected?: unknown } = {}) {
  const db = openDb(':memory:')
  const top: StepIn = { id: 'top', run_id: 'r', name: 'answer', type: 'agent', status: 'ok', start_us: 1, end_us: 9 }
  saveBatch(db, {
    runs: [{ id: 'r', agent: 'a', status: 'ok', start_us: 0, end_us: 2_000_000, output, ...run }],
    steps: [top, ...tools.map(([name, input, over], i): StepIn => ({ id: `${i}`, run_id: 'r', parent_id: 'top', name, type: 'tool', status: 'ok', start_us: 2 + i, end_us: 3 + i, input, ...over }))],
  })
  const found = getRun(db, 'r')!
  return runRule({ id: 'c', version: 1, name: 'c', kind, config }, found.run, found.tree, expected)
}
const verdict = (...args: Parameters<typeof judge>) => judge(...args).verdict

test('checks on the answer', () => {
  assert.equal(verdict('equals', {}, ' Boleh ', { expected: 'boleh' }), 'pass')
  assert.equal(verdict('equals', { exact_case: true }, 'Boleh', { expected: 'boleh' }), 'fail')
  assert.equal(verdict('equals', {}, { a: 1, b: 2 }, { expected: { b: 2, a: 1 } }), 'pass')
  assert.equal(verdict('equals', {}, 'x'), 'not_judged')
  assert.equal(verdict('equals', {}, null, { expected: 'x' }), 'fail')

  assert.equal(verdict('contains', { any: ['refund', 'bayaran balik'] }, 'Bayaran Balik dalam 5 hari'), 'pass')
  assert.equal(verdict('contains', { all: ['30', 'hari'] }, '30 days'), 'fail')
  assert.match(judge('contains', { all: ['30', 'hari'] }, '30 days').reason, /hari/)
  assert.equal(verdict('contains', { none: ['90'] }, 'within 90 days'), 'fail')
  assert.equal(verdict('contains', { none: ['90'] }, 'within 30 days'), 'pass')
  for (const empty of ['', '  ', null]) assert.equal(verdict('contains', { none: ['90'] }, empty), 'fail', 'an empty answer is not a good one')

  assert.equal(verdict('pattern', { pattern: 'rm\\d+\\.\\d{2}', flags: 'i' }, 'Harga RM89.90'), 'pass')
  assert.equal(verdict('pattern', { pattern: '^\\d+$' }, 'abc'), 'fail')
  const start = performance.now()
  assert.equal(verdict('pattern', { pattern: '^(a+)+$' }, `${'a'.repeat(40)}!`), 'not_judged')
  assert.ok(performance.now() - start < 1000)

  const fields = { name: 'text', age: 'number', tags: 'list', ok: 'true/false', more: 'object' }
  const good = { name: 'a', age: 1, tags: [], ok: false, more: {} }
  assert.equal(verdict('json', { fields }, JSON.stringify(good)), 'pass')
  assert.equal(verdict('json', { fields }, good), 'pass')
  assert.match(judge('json', { fields }, JSON.stringify({ ...good, age: '1' })).reason, /age/)
  assert.match(judge('json', { fields: { missing: 'text' } }, '{}').reason, /missing/)
  assert.equal(verdict('json', {}, 'not json'), 'fail')
})

test('checks on tools', () => {
  const tools: Tool[] = [['find_order', { order_id: 1042, more: 'x' }], ['search_policy', { query: 'return' }, { type: 'search' }], ['issue_refund', { amount: 89.9 }]]
  assert.equal(verdict('tool_used', { tool: 'search_policy' }, '', { tools }), 'pass')
  assert.equal(verdict('tool_used', { tool: 'find_order', values: { order_id: '1042' } }, '', { tools }), 'pass')
  assert.equal(verdict('tool_used', { tool: 'find_order', values: { order_id: '1043' } }, '', { tools }), 'fail')
  assert.match(judge('tool_used', { tool: 'send_email' }, '', { tools }).reason, /find_order, search_policy, issue_refund/)
  assert.equal(verdict('tool_used', { tool: 'answer' }, '', { tools }), 'fail', 'an agent step is not a tool')
  assert.equal(verdict('tool_not_used', { tool: 'issue_refund' }, '', { tools }), 'fail')
  assert.equal(verdict('tool_not_used', { tool: 'issue_refund', values: { amount: 1 } }, '', { tools }), 'pass')
  assert.equal(verdict('tools_in_order', { tools: ['find_order', 'issue_refund'] }, '', { tools }), 'pass')
  assert.equal(verdict('tools_in_order', { tools: ['issue_refund', 'find_order'] }, '', { tools }), 'fail')

  const again: Tool[] = Array.from({ length: 3 }, () => ['find_order', { a: 1, b: 2 }])
  assert.equal(verdict('no_repeats', {}, '', { tools: again }), 'fail')
  assert.equal(verdict('no_repeats', {}, '', { tools: again.slice(1) }), 'pass')
  assert.equal(verdict('no_repeats', { limit: 2 }, '', { tools: [['t', { a: 1, b: 2 }], ['t', { b: 2, a: 1 }]] }), 'fail')
})

test('checks on limits and errors', () => {
  const tools: Tool[] = [['t', 1, { tokens_in: 5, cost: 0.02 }]]
  assert.equal(verdict('max_steps', { limit: 2 }, '', { tools }), 'pass')
  assert.equal(verdict('max_steps', { limit: 1 }, '', { tools }), 'fail')
  assert.equal(verdict('max_seconds', { limit: 2 }, ''), 'pass')
  assert.equal(verdict('max_seconds', { limit: 1.9 }, ''), 'fail')
  assert.equal(verdict('max_cost', { limit: 0.01 }, '', { tools }), 'fail')
  assert.equal(verdict('max_cost', { limit: 0.02 }, '', { tools }), 'pass')
  assert.equal(verdict('max_cost', { limit: 1 }, '', { tools: [['t', 1, { tokens_in: 5, model: 'unknown' }]] }), 'not_judged')
  assert.equal(verdict('max_cost', { limit: 1 }, ''), 'pass', 'no tokens cost nothing')
  assert.equal(verdict('no_errors', {}, 'ok', { tools }), 'pass')
  assert.match(judge('no_errors', {}, 'ok', { tools: [['t', 1, { status: 'error', error: 'Timeout' }]] }).reason, /t: Timeout/)
  assert.equal(verdict('no_errors', {}, null, { run: { status: 'error', error: 'crash' } }), 'fail')
})

test('private data is found and never repeated in full', () => {
  const key = `sk-${'abcDEF123456'.repeat(3)}`
  const cases: [string, string][] = [
    ['email', 'ali@example.com'], ['phone', '012-345 6789'], ['phone', '+60 11-2345 6789'], ['phone', '03-8888 1234'], ['mykad', '900101-14-5678'],
    ['mykad', '900101145678'], ['card', '4111 1111 1111 1111'], ['key', key],
  ]
  for (const [kind, text] of cases) {
    const found = findPrivate(`Sila hubungi ${text}, terima kasih.`)
    assert.deepEqual(found.map((f) => f.kind), [kind], text)
    assert.ok(!found[0]!.shown.includes(text))
    const { verdict: v, reason } = judge('no_private', {}, `Sila hubungi ${text}.`)
    assert.equal(v, 'fail')
    assert.ok(!reason.includes(text))
  }
  for (const text of ['order 1042', 'RM89.90', '2026-12-29', '4111 1111 1111 1112', '901301-14-5678', '10:30 - 18:00', '1,234,567.89']) assert.deepEqual(findPrivate(text), [], text)
  assert.equal(verdict('no_private', { allow: ['help@kedai.my'] }, 'Emel help@kedai.my'), 'pass')
  assert.equal(verdict('no_private', { kinds: ['card'] }, 'ali@example.com'), 'pass')
})

test('every kind can be described in one sentence', () => {
  const samples: Partial<Record<CheckKind, Record<string, unknown>>> = {
    contains: { all: ['hari'], none: ['90'] }, pattern: { pattern: 'x' }, tool_used: { tool: 'find_order', values: { id: 1 } }, tool_not_used: { tool: 'issue_refund' },
    tools_in_order: { tools: ['a', 'b'] }, max_steps: { limit: 1 }, max_seconds: { limit: 5 }, max_cost: { limit: 0.1 }, tone: { tone: 'friendly' }, custom: { rule: 'Balas dalam Bahasa Melayu.' }, not_again: { signature: 'repeat|a', title: 'a is called again and again' },
  }
  const seen = new Set<string>()
  for (const kind of Object.keys(kinds) as CheckKind[]) {
    const rule = readRule({ kind, config: samples[kind] ?? {} })
    assert.ok(typeof rule !== 'string', String(rule))
    const sentence = describeCheck(rule)
    assert.match(sentence, /^Passes if .+[^.]\.$/)
    seen.add(sentence)
  }
  assert.equal(seen.size, Object.keys(kinds).length)
  assert.equal(describeCheck({ kind: 'tool_not_used', config: { tool: 'issue_refund' } }), 'Passes if the agent does not call issue_refund.')
})

test('an answer that is not JSON is not the same as 0', () => {
  assert.equal(verdict('equals', {}, 'I do not know', { expected: 0 }), 'fail')
  assert.equal(verdict('equals', {}, 'I do not know', { expected: '0' }), 'fail')
  assert.equal(verdict('equals', {}, '0', { expected: 0 }), 'pass')
})

test('without steps from the agent, checks on steps are not judged', () => {
  const db = openDb(':memory:')
  saveBatch(db, { runs: [{ id: 'r', agent: 'a', status: 'ok', start_us: 0, end_us: 9, output: 'I refunded you.' }], steps: [] })
  const { run, tree } = getRun(db, 'r')!
  const say = (kind: CheckKind, config: Record<string, unknown>) => runRule({ id: 'c', version: 1, name: 'c', kind, config }, run, tree, null)
  for (const [kind, config] of [['tool_not_used', { tool: 'x' }], ['tool_used', { tool: 'x' }], ['tools_in_order', { tools: ['x'] }], ['no_repeats', {}], ['max_steps', { limit: 3 }]] as const) {
    assert.deepEqual([kind, say(kind, config).verdict], [kind, 'not_judged'])
    assert.match(say(kind, config).reason, /steps/)
  }
  assert.equal(verdict('tool_not_used', { tool: 'x' }, 'hi'), 'pass', 'a traced run without tools is judged')
})
