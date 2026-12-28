import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { StepNode } from '../server/types.ts'
import { buildGraph, diffWords, type Graph } from '../web/src/run/graph.ts'

let clock = 0
/** Steps run one after another unless a time is given. */
const node = (name: string, children: StepNode[] = [], start = clock++, end = start, id = `${name}#${clock++}`): StepNode =>
  ({ id, name, type: 'tool', status: 'ok', start_us: start, end_us: end, children }) as unknown as StepNode

const labels = (graph: Graph) => graph.nodes.map((n) => (n.count > 1 ? `${n.label} x${n.count}` : n.label))
const links = (graph: Graph) => {
  const name = new Map(graph.nodes.map((n) => [n.id, n.label]))
  return graph.edges.map((e) => `${name.get(e.from)}>${name.get(e.to)}${e.count > 1 ? ` x${e.count}` : ''}`)
}
const noOverlap = ({ nodes }: Graph) => {
  const cells = new Map<string, string>()
  const sorted = [...nodes].sort((a, b) => a.x - b.x || a.y - b.y)
  sorted.forEach((n, i) => {
    const next = sorted[i + 1]
    if (next && next.x === n.x) assert.ok(next.y >= n.y + n.h, `${n.label} and ${next.label}`)
    assert.equal(cells.get(`${n.x},${n.y}`), undefined)
    cells.set(`${n.x},${n.y}`, n.id)
  })
  const columns = [...new Set(nodes.map((n) => n.x))].sort((a, b) => a - b)
  columns.forEach((x, i) => assert.ok(i === 0 || x >= columns[i - 1]! + nodes[0]!.w))
}

test('steps in sequence are linked one after another', () => {
  const graph = buildGraph([node('answer', [node('find'), node('policy'), node('reply')])], 'every')
  assert.deepEqual(links(graph).sort(), ['answer>find', 'find>policy', 'policy>reply'])
})

test('overlapping steps branch from the same parent', () => {
  const graph = buildGraph([node('answer', [node('a', [], 10, 20), node('b', [], 12, 18), node('c', [], 30, 31)], 0, 40)], 'every')
  assert.deepEqual(links(graph).sort(), ['a>c', 'answer>a', 'answer>b', 'b>c'])
})

test('merged joins repeated steps and shows a count', () => {
  const tree = [node('answer', [node('find', [node('db')]), node('think'), node('find', [node('db')]), node('find'), node('reply')])]
  const merged = buildGraph(tree, 'merged')
  assert.deepEqual(labels(merged).sort(), ['answer', 'db x2', 'find x3', 'reply', 'think'])
  assert.deepEqual(links(merged).sort(), ['answer>find', 'find>db x2', 'find>reply', 'find>think', 'think>find'])
  assert.equal(merged.nodes.find((n) => n.label === 'find')!.step_ids.length, 3)
  assert.equal(buildGraph(tree, 'every').nodes.length, 8)
})

test('the same name under different parents stays separate', () => {
  assert.equal(buildGraph([node('answer', [node('x', [node('db')]), node('y', [node('db')])])], 'merged').nodes.length, 5)
})

const sample = (size: number) => {
  let left = size - 1
  const grow = (depth: number): StepNode[] => {
    const list: StepNode[] = []
    while (left > 0 && list.length < 5) {
      left--
      list.push(node(`n${left}`, depth < 4 && left % 3 ? grow(depth + 1) : []))
    }
    return list
  }
  const children: StepNode[] = []
  while (left > 0) children.push(...grow(1))
  return [node('root', children)]
}

test('boxes never overlap, and the layout is always the same', () => {
  for (const size of [1, 10, 200]) {
    const tree = sample(size)
    for (const mode of ['merged', 'every'] as const) {
      const graph = buildGraph(tree, mode)
      if (mode === 'every') assert.equal(graph.nodes.length, size)
      noOverlap(graph)
      assert.deepEqual(buildGraph(tree, mode), graph)
    }
  }
})

test('large and deep runs are quick', () => {
  const wide = [node('root', Array.from({ length: 2000 }, (_, i) => node(`s${i}`, [], 5, 10)))]
  let deep = node('end')
  for (let i = 0; i < 2000; i++) deep = node(`d${i}`, [deep])
  for (const tree of [sample(2000), wide, [deep]]) {
    const started = performance.now()
    const graph = buildGraph(tree, 'every')
    assert.ok(performance.now() - started < 200)
    assert.ok(graph.edges.length < 5000)
  }
})

test('no steps', () => assert.deepEqual(buildGraph([], 'merged'), { nodes: [], edges: [] }))

test('changed words are marked on both sides', () => {
  assert.deepEqual(diffWords('within 30 days of delivery', 'within 90 days of delivery'), {
    left: [{ text: 'within ', changed: false }, { text: '30', changed: true }, { text: ' days of delivery', changed: false }],
    right: [{ text: 'within ', changed: false }, { text: '90', changed: true }, { text: ' days of delivery', changed: false }],
  })
  assert.deepEqual(diffWords('same', 'same'), { left: [{ text: 'same', changed: false }], right: [{ text: 'same', changed: false }] })
  assert.deepEqual(diffWords('', 'new'), { left: [], right: [{ text: 'new', changed: true }] })
})

test('comparing very long texts stays quick and keeps every character', () => {
  const a = Array.from({ length: 60_000 }, (_, i) => `a${i}`).join(' ')
  const b = Array.from({ length: 60_000 }, (_, i) => `b${i}`).join(' ')
  const started = performance.now()
  const { left, right } = diffWords(a, b)
  assert.ok(performance.now() - started < 500)
  assert.equal(left.map((p) => p.text).join(''), a)
  assert.equal(right.map((p) => p.text).join(''), b)
})
