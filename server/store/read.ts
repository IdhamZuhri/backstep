import type { DatabaseSync } from 'node:sqlite'
import type { RunRow, StepNode, StepRow } from '../types.ts'

const INTERRUPTED_AFTER_US = 10 * 60 * 1_000_000

type Raw = Record<string, unknown>

const parse = (json: unknown) => (typeof json === 'string' ? (JSON.parse(json) as unknown) : null)

export function toRun(raw: Raw, nowUs: number): RunRow {
  const { num: _num, placeholder: _placeholder, ...row } = raw
  const stale = row.status === 'running' && nowUs - (row.updated_us as number) > INTERRUPTED_AFTER_US
  return {
    ...row, status: stale ? 'interrupted' : row.status, input: parse(row.input), output: parse(row.output), tags: parse(row.tags),
  } as RunRow
}

export function toStep(raw: Raw): StepRow {
  return {
    ...raw, input: parse(raw.input), output: parse(raw.output), attributes: parse(raw.attributes), truncated: raw.truncated === 1,
  } as StepRow
}

/** Expects steps in display order. Every step appears exactly once, even if its parent is missing or its links form a loop. */
export function buildTree(steps: StepRow[]): StepNode[] {
  const nodes = new Map<string, StepNode>()
  for (const step of steps) {
    const node: StepNode = { ...step, children: [] }
    if (node.end_us !== null && node.end_us < node.start_us) {
      node.end_us = node.start_us
      node.note = 'bad time'
    }
    nodes.set(node.id, node)
  }

  const order = new Map([...nodes.keys()].map((id, index) => [id, index]))
  const checked = new Set<string>()
  for (const start of nodes.values()) {
    const path = new Set<string>()
    let node: StepNode | undefined = start
    while (node && !checked.has(node.id) && !path.has(node.id)) {
      path.add(node.id)
      node = node.parent_id === null ? undefined : nodes.get(node.parent_id)
    }
    if (node && path.has(node.id)) {
      const ids = [...path]
      const loop = ids.slice(ids.indexOf(node.id))
      const first = loop.reduce((a, b) => (order.get(a)! < order.get(b)! ? a : b))
      nodes.get(first)!.note = 'loop'
    }
    for (const id of path) checked.add(id)
  }

  const roots: StepNode[] = []
  for (const node of nodes.values()) {
    const parent = node.parent_id === null || node.note === 'loop' ? undefined : nodes.get(node.parent_id)
    if (parent) parent.children.push(node)
    else {
      if (node.parent_id !== null && node.note !== 'loop') node.note = 'missing parent'
      roots.push(node)
    }
  }
  return roots
}

export function getRun(db: DatabaseSync, id: string, nowUs = Date.now() * 1000): { run: RunRow; tree: StepNode[] } | null {
  const run = db.prepare('select * from runs where id = ?').get(id)
  if (!run) return null
  const steps = db.prepare('select * from steps where run_id = ? order by start_us, id').all(id)
  return { run: toRun(run, nowUs), tree: buildTree(steps.map(toStep)) }
}
