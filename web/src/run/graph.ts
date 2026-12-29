import type { StepNode, StepType } from '../../../server/types.ts'

export interface GraphNode {
  id: string
  label: string
  type: StepType
  /** How many steps this box stands for. */
  count: number
  errors: number
  step_ids: string[]
  x: number
  y: number
  w: number
  h: number
}

export interface GraphEdge {
  from: string
  to: string
  count: number
}

export interface Graph {
  nodes: GraphNode[]
  edges: GraphEdge[]
}

const WIDTH = 190
const HEIGHT = 44
const COLUMN = WIDTH + 64
const ROW = HEIGHT + 26

/** Splits steps into groups. Steps in one group overlap in time; groups follow each other. */
function groupByTime(steps: StepNode[]): StepNode[][] {
  const groups: StepNode[][] = []
  let end = -Infinity
  for (const step of steps) {
    if (!groups.length || step.start_us >= end) groups.push([step])
    else groups.at(-1)!.push(step)
    end = Math.max(end, step.end_us ?? step.start_us)
  }
  return groups
}

const finish = (step: StepNode) => step.end_us ?? step.start_us

/**
 * `every` has one box per step. `merged` joins steps with the same name and type under the same parent.
 * Children sit one column to the right of their parent, from top to bottom in time order.
 */
export function buildGraph(tree: StepNode[], mode: 'merged' | 'every'): Graph {
  const nodes = new Map<string, GraphNode>()
  const childrenOf = new Map<string, string[]>()
  const edges = new Map<string, GraphEdge>()
  const roots: string[] = []

  const link = (from: string, to: string) => {
    if (from === to) return // the count on the box already shows this
    const key = JSON.stringify([from, to])
    const edge = edges.get(key)
    if (edge) edge.count++
    else edges.set(key, { from, to, count: 1 })
  }

  const waiting: { steps: StepNode[]; parent: string | null }[] = [{ steps: tree, parent: null }]
  while (waiting.length) {
    const { steps, parent } = waiting.pop()!
    const idOf = (step: StepNode) => (mode === 'every' ? step.id : JSON.stringify([parent, step.type, step.name]))
    for (const step of steps) {
      const id = idOf(step)
      let node = nodes.get(id)
      if (!node) {
        node = { id, label: step.name, type: step.type, count: 0, errors: 0, step_ids: [], x: 0, y: 0, w: WIDTH, h: HEIGHT }
        nodes.set(id, node)
        childrenOf.set(id, [])
        ;(parent === null ? roots : childrenOf.get(parent)!).push(id)
      }
      node.count++
      node.step_ids.push(step.id)
      if (step.status === 'error') node.errors++
    }

    let before: StepNode[] = []
    for (const group of groupByTime(steps)) {
      if (!before.length) {
        if (parent !== null) for (const step of group) link(parent, idOf(step))
      } else {
        // Between two large groups, draw only from the step that finished last. All pairs would hide the picture.
        const last = before.reduce((a, b) => (finish(b) > finish(a) ? b : a))
        for (const from of before.length === 1 || group.length === 1 ? before : [last]) for (const to of group) link(idOf(from), idOf(to))
      }
      before = group
    }
    for (let i = steps.length - 1; i >= 0; i--) if (steps[i]!.children.length) waiting.push({ steps: steps[i]!.children, parent: idOf(steps[i]!) })
  }

  // A box shares its row with its first child. Every other child starts below everything placed so far.
  let row = -1
  const toPlace = roots.map((id) => ({ id, column: 0, first: false })).reverse()
  while (toPlace.length) {
    const { id, column, first } = toPlace.pop()!
    if (!first) row++
    const node = nodes.get(id)!
    node.x = column * COLUMN
    node.y = row * ROW
    const children = childrenOf.get(id)!
    for (let i = children.length - 1; i >= 0; i--) toPlace.push({ id: children[i]!, column: column + 1, first: i === 0 })
  }
  return { nodes: [...nodes.values()], edges: [...edges.values()] }
}

export interface DiffPart {
  text: string
  changed: boolean
}

const MAX_WORDS = 1500

/** Marks the words that differ. For very long texts, the whole differing part is marked. */
export function diffWords(a: string, b: string): { left: DiffPart[]; right: DiffPart[] } {
  const split = (text: string) => text.match(/\s+|[\p{L}\p{N}_]+(?:['’-][\p{L}\p{N}_]+)*|[^\s\p{L}\p{N}_]/gu) ?? []
  const left = split(a)
  const right = split(b)
  let start = 0
  while (start < left.length && start < right.length && left[start] === right[start]) start++
  let end = 0
  while (end < left.length - start && end < right.length - start && left.at(-1 - end) === right.at(-1 - end)) end++

  const midLeft = left.slice(start, left.length - end)
  const midRight = right.slice(start, right.length - end)
  const keptLeft = new Set<number>()
  const keptRight = new Set<number>()
  if (midLeft.length && midRight.length && midLeft.length <= MAX_WORDS && midRight.length <= MAX_WORDS) {
    // Longest common sequence of words.
    const width = midRight.length + 1
    const best = new Uint16Array((midLeft.length + 1) * width)
    for (let i = midLeft.length - 1; i >= 0; i--) {
      for (let j = midRight.length - 1; j >= 0; j--) {
        best[i * width + j] = midLeft[i] === midRight[j]
          ? best[(i + 1) * width + j + 1]! + 1
          : Math.max(best[(i + 1) * width + j]!, best[i * width + j + 1]!)
      }
    }
    for (let i = 0, j = 0; i < midLeft.length && j < midRight.length; ) {
      if (midLeft[i] === midRight[j]) {
        keptLeft.add(i++)
        keptRight.add(j++)
      } else if (best[(i + 1) * width + j]! >= best[i * width + j + 1]!) i++
      else j++
    }
  }

  const parts = (words: string[], middle: number, kept: Set<number>) => {
    const result: DiffPart[] = []
    words.forEach((text, index) => {
      const changed = index >= start && index < start + middle && !kept.has(index - start)
      const last = result.at(-1)
      if (last?.changed === changed) last.text += text
      else result.push({ text, changed })
    })
    return result
  }
  return { left: parts(left, midLeft.length, keptLeft), right: parts(right, midRight.length, keptRight) }
}
