import { diffWords, type DiffPart } from '../run/graph.ts'

export interface DiffLine {
  kind: 'same' | 'added' | 'removed'
  parts: DiffPart[]
}

const MAX_CELLS = 4_000_000
const plain = (kind: DiffLine['kind'], text: string): DiffLine => ({ kind, parts: [{ text, changed: false }] })

/** Which lines stay, as pairs of positions. Longest common sequence. */
function keptLines(a: string[], b: string[]): [number, number][] {
  if (a.length * b.length > MAX_CELLS) return []
  const width = b.length + 1
  const best = new Uint16Array((a.length + 1) * width)
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      best[i * width + j] = a[i] === b[j] ? best[(i + 1) * width + j + 1]! + 1 : Math.max(best[(i + 1) * width + j]!, best[i * width + j + 1]!)
    }
  }
  const kept: [number, number][] = []
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) kept.push([i++, j++])
    else if (best[(i + 1) * width + j]! >= best[i * width + j + 1]!) i++
    else j++
  }
  return kept
}

/** Lines that replace each other show which words changed, unless they have too little in common. */
function replaced(before: string[], after: string[]): DiffLine[] {
  const removed = before.map((text) => plain('removed', text))
  const added = after.map((text) => plain('added', text))
  for (let i = 0; i < Math.min(before.length, after.length); i++) {
    const { left, right } = diffWords(before[i]!, after[i]!)
    const same = left.filter((p) => !p.changed).reduce((sum, p) => sum + p.text.trim().length, 0)
    if (same < 0.3 * Math.min(before[i]!.length, after[i]!.length) || !left.length || !right.length) continue
    removed[i]!.parts = left
    added[i]!.parts = right
  }
  return [...removed, ...added]
}

/** The differences line by line. Without the added lines it is exactly `before`, and without the removed ones `after`. */
export function diffText(before: string, after: string): DiffLine[] {
  const a = before.split('\n')
  const b = after.split('\n')
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let end = 0
  while (end < a.length - start && end < b.length - start && a.at(-1 - end) === b.at(-1 - end)) end++

  const result = a.slice(0, start).map((text) => plain('same', text))
  let [i, j] = [start, start]
  const kept = keptLines(a.slice(start, a.length - end), b.slice(start, b.length - end)).map(([x, y]) => [x + start, y + start] as const)
  for (const [x, y] of [...kept, [a.length - end, b.length - end] as const]) {
    result.push(...replaced(a.slice(i, x), b.slice(j, y)))
    if (x < a.length - end) result.push(plain('same', a[x]!))
    ;[i, j] = [x + 1, y + 1]
  }
  return [...result, ...a.slice(a.length - end).map((text) => plain('same', text))]
}
