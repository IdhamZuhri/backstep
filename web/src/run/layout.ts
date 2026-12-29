import type { RunRow, StepNode } from '../../../server/types.ts'

export interface TreeRow {
  step: StepNode
  depth: number
}

/** The visible rows from top to bottom. Uses a list instead of recursion, so a very deep tree is fine. */
export function flattenTree(tree: StepNode[], collapsed: ReadonlySet<string>): TreeRow[] {
  const rows: TreeRow[] = []
  const waiting: TreeRow[] = tree.map((step) => ({ step, depth: 0 })).reverse()
  while (waiting.length) {
    const row = waiting.pop()!
    rows.push(row)
    if (collapsed.has(row.step.id)) continue
    for (let i = row.step.children.length - 1; i >= 0; i--) waiting.push({ step: row.step.children[i]!, depth: row.depth + 1 })
  }
  return rows
}

const MIN_WIDTH = 0.3

/** Start and end of the time shown: the run, widened to include any step outside it. */
export function timeRange(run: Pick<RunRow, 'start_us' | 'end_us'>, tree: StepNode[]): { start: number; end: number } {
  let start = run.start_us
  let end = run.end_us ?? run.start_us
  for (const { step } of flattenTree(tree, new Set())) {
    start = Math.min(start, step.start_us)
    end = Math.max(end, step.end_us ?? step.start_us)
  }
  return { start, end }
}

export interface Bar {
  id: string
  /** Percentages of the whole timeline. */
  left: number
  width: number
}

export function timelineBars(run: Pick<RunRow, 'start_us' | 'end_us'>, tree: StepNode[]): Bar[] {
  const { start, end } = timeRange(run, tree)
  const span = end - start
  return flattenTree(tree, new Set()).map(({ step }) => {
    if (span <= 0) return { id: step.id, left: 0, width: 100 }
    const width = Math.max(MIN_WIDTH, (((step.end_us ?? end) - step.start_us) / span) * 100)
    return { id: step.id, left: Math.min(((step.start_us - start) / span) * 100, 100 - width), width }
  })
}

export type Readable =
  | { kind: 'empty' }
  | { kind: 'text'; text: string }
  | { kind: 'chat'; messages: { role: string; text: string }[] }
  | { kind: 'fields'; fields: [string, string][] }
  | { kind: 'list'; items: string[] }
  | { kind: 'raw'; text: string }

type Fields = Record<string, unknown>

const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)
const isSimple = (value: unknown) => typeof value !== 'object' || value === null
const simpleText = (value: unknown) => (value === null || value === undefined ? '-' : String(value))
const compact = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value ?? {}))

function callText(call: unknown): string {
  const outer = isObject(call) ? call : {}
  const inner = isObject(outer.function) ? outer.function : outer
  return `Calls ${simpleText(inner.name)}(${compact(inner.arguments ?? inner.input)})`
}

function partText(part: unknown): string {
  if (!isObject(part)) return simpleText(part)
  if (part.type === 'tool_call' || part.type === 'tool_use') return callText(part)
  const content = part.text ?? part.content ?? part.response ?? part.result
  if (content !== undefined && content !== null) return compact(content)
  return `[${simpleText(part.type ?? 'part')}]`
}

const isMessage = (value: unknown): value is Fields =>
  isObject(value) && typeof value.role === 'string' && ('content' in value || 'parts' in value || 'tool_calls' in value)

function messageText(message: Fields): string {
  const body = message.parts ?? message.content
  const lines = Array.isArray(body) ? body.map(partText) : isObject(body) ? [JSON.stringify(body)] : body ? [String(body)] : []
  if (Array.isArray(message.tool_calls)) lines.push(...message.tool_calls.map(callText))
  return lines.join('\n')
}

/** One line for lists. */
export function brief(value: unknown): string {
  const view = readable(value)
  const text = view.kind === 'text' || view.kind === 'raw' ? view.text : view.kind === 'chat' ? view.messages.findLast((m) => m.role === 'user')?.text : view.kind === 'empty' ? '' : JSON.stringify(value)
  return (text ?? '').replaceAll(/\s+/g, ' ').slice(0, 200)
}

/** Chooses the clearest way to show a value. Nothing is lost: the raw view is always available. */
export function readable(value: unknown): Readable {
  if (value === null || value === undefined || value === '') return { kind: 'empty' }
  if (isSimple(value)) return { kind: 'text', text: String(value) }

  const messages = Array.isArray(value) ? value : isObject(value) && Array.isArray(value.messages) ? value.messages : [value]
  const onlyMessages = !isObject(value) || isMessage(value) || Object.keys(value).length === 1
  if (messages.length && onlyMessages && messages.every(isMessage)) {
    return { kind: 'chat', messages: messages.map((m) => ({ role: String(m.role), text: messageText(m) })) }
  }
  if (Array.isArray(value) && value.length && value.every(isSimple)) return { kind: 'list', items: value.map(simpleText) }
  if (isObject(value) && Object.keys(value).length && Object.values(value).every(isSimple)) {
    return { kind: 'fields', fields: Object.entries(value).map(([key, item]) => [key, simpleText(item)]) }
  }
  return { kind: 'raw', text: JSON.stringify(value, null, 2) }
}
