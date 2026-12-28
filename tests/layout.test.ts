import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { StepNode } from '../server/types.ts'
import { flattenTree, readable, timelineBars } from '../web/src/run/layout.ts'

const node = (id: string, start: number, end: number | null, children: StepNode[] = []): StepNode =>
  ({ id, name: id, type: 'other', status: 'ok', start_us: start, end_us: end, children }) as unknown as StepNode
const tree = [node('a', 0, 1000, [node('b', 0, 400, [node('c', 100, 101)]), node('d', 500, 1000)])]
const time = (start_us: number, end_us: number | null, status = 'ok') => ({ start_us, end_us, status }) as Parameters<typeof timelineBars>[0]

test('flattening respects collapsed steps', () => {
  const list = (collapsed: string[]) => flattenTree(tree, new Set(collapsed)).map((r) => `${r.step.id}${r.depth}`)
  assert.deepEqual(list([]), ['a0', 'b1', 'c2', 'd1'])
  assert.deepEqual(list(['b']), ['a0', 'b1', 'd1'])
  assert.deepEqual(list(['a']), ['a0'])
})

test('a very deep tree does not overflow', () => {
  let deep = node('0', 0, 1)
  for (let i = 1; i < 20_000; i++) deep = node(String(i), 0, 1, [deep])
  assert.equal(flattenTree([deep], new Set()).length, 20_000)
})

test('bars stay inside the timeline and can always be seen', () => {
  const bars = timelineBars(time(0, 1000), tree)
  assert.deepEqual(bars.find((b) => b.id === 'd'), { id: 'd', left: 50, width: 50 })
  assert.deepEqual(bars.find((b) => b.id === 'c'), { id: 'c', left: 10, width: 0.3 })
  const odd = timelineBars(time(100, 200), [node('early', 0, 50), node('late', 150, 900), node('edge', 200, 200), node('open', 150, null)])
  for (const bar of [...bars, ...odd]) {
    assert.ok(bar.left >= 0 && bar.width >= 0.3 && bar.left + bar.width <= 100.0001, JSON.stringify(bar))
  }
})

test('steps outside the run widen the timeline', () => {
  const bars = timelineBars(time(100, 200), [node('late', 200, 300)])
  assert.deepEqual(bars, [{ id: 'late', left: 50, width: 50 }])
})

test('a run with no duration', () => {
  assert.deepEqual(timelineBars(time(5, 5), [node('a', 5, 5)]), [{ id: 'a', left: 0, width: 100 }])
  assert.deepEqual(timelineBars(time(5, null), []), [])
})

test('readable', () => {
  assert.deepEqual(readable('hello'), { kind: 'text', text: 'hello' })
  assert.deepEqual(readable(5), { kind: 'text', text: '5' })
  assert.deepEqual(readable(null), { kind: 'empty' })
  assert.deepEqual(readable(''), { kind: 'empty' })
  assert.deepEqual(readable([{ role: 'user', content: 'hi' }]), { kind: 'chat', messages: [{ role: 'user', text: 'hi' }] })
  assert.deepEqual(readable({ role: 'assistant', content: '', tool_calls: [{ function: { name: 'find', arguments: { id: 1 } } }] }), {
    kind: 'chat', messages: [{ role: 'assistant', text: 'Calls find({"id":1})' }],
  })
  // The standard OpenTelemetry shape, and content given as a list of parts.
  assert.deepEqual(readable([{ role: 'user', parts: [{ type: 'text', content: 'hi' }, { type: 'tool_call', name: 'find', arguments: '{"id":1}' }] }]), {
    kind: 'chat', messages: [{ role: 'user', text: 'hi\nCalls find({"id":1})' }],
  })
  assert.deepEqual(readable([{ role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'image', url: 'x' }] }]), {
    kind: 'chat', messages: [{ role: 'user', text: 'a\n[image]' }],
  })
  assert.deepEqual(readable({ id: 7, item: 'shoes', gone: null }), { kind: 'fields', fields: [['id', '7'], ['item', 'shoes'], ['gone', '-']] })
  assert.deepEqual(readable(['a', 2]), { kind: 'list', items: ['a', '2'] })
  assert.deepEqual(readable({ a: { b: 1 } }), { kind: 'raw', text: '{\n  "a": {\n    "b": 1\n  }\n}' })
  assert.deepEqual(readable([]), { kind: 'raw', text: '[]' })
})
