import { readRef } from '../prompts/text.ts'
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { InputError } from '../ingest/native.ts'
import type { AgentInfo, CompareRow, Overview, RunRow, RunSummary, Source, StepNode, StepRow } from '../types.ts'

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

export function toStep({ num: _num, ...raw }: Raw): StepRow {
  return {
    ...raw, input: parse(raw.input), output: parse(raw.output), attributes: parse(raw.attributes), truncated: raw.truncated === 1,
  } as StepRow
}

/** Expects steps in display order. Every step appears exactly once, even if its parent is missing or its links form a loop. */
export function buildTree(steps: StepRow[], working = false): StepNode[] {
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
      // While the run is working, the parent may still be on its way.
      if (node.parent_id !== null && node.note !== 'loop' && !working) node.note = 'missing parent'
      roots.push(node)
    }
  }
  return roots
}

export function getRun(db: DatabaseSync, id: string, nowUs = Date.now() * 1000): { run: RunRow; tree: StepNode[] } | null {
  const run = db.prepare('select * from runs where id = ?').get(id)
  if (!run) return null
  const steps = db.prepare('select * from steps where run_id = ? order by start_us, id').all(id)
  const row = toRun(run, nowUs)
  const rows = steps.map(toStep)
  if (row.status === 'interrupted') for (const step of rows) if (step.status === 'running') step.status = 'interrupted'
  return { run: row, tree: buildTree(rows, row.status === 'running') }
}

export interface RunFilter {
  agent?: string
  version?: string
  status?: RunRow['status']
  tag?: string
  conversation?: string
  /** Every word must appear somewhere in the run. */
  q?: string
  from_us?: number
  to_us?: number
  min_ms?: number
  min_cost?: number
  source?: Source
  /** A prompt version, such as support@3. */
  prompt?: string
  /** The id of a check, or "any". */
  failed_check?: string
  review?: 'unrated' | 'unsure' | 'failed'
  sort?: 'newest' | 'slowest' | 'costliest'
  cursor?: string
  limit?: number
}

const sortKeys = { newest: 'start_us', slowest: 'coalesce(end_us - start_us, -1)', costliest: 'coalesce(cost, -1)' }

/** These scripts do not put spaces between words, so the word index cannot find words inside them. */
const unspaced = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u

/** Collects SQL conditions together with their values. */
class Where {
  readonly parts: string[] = []
  readonly values: SQLInputValue[] = []

  add(sql: string, ...values: (SQLInputValue | undefined)[]): this {
    if (values.some((value) => value === undefined)) return this
    this.parts.push(sql)
    this.values.push(...(values as SQLInputValue[]))
    return this
  }

  search(text: string): void {
    for (const word of text.replaceAll('\0', ' ').split(/\s+/).filter(Boolean)) {
      if (/[\p{L}\p{N}]/u.test(word) && !unspaced.test(word)) {
        const term = `"${word.replaceAll('"', '""')}"*`
        this.add(`(num in (select rowid from search where search match ?)
          or id in (select run_id from steps where num in (select rowid from step_search where step_search match ?)))`, term, term)
      } else {
        this.add('num in (select rowid from search where instr(lower(body), lower(?)))', word)
      }
    }
  }

  toString(): string {
    return this.parts.length ? `where ${this.parts.join(' and ')}` : ''
  }
}

const summaryColumns = `num, id, agent, version, conversation_id, name, status, start_us, end_us, error, source, prompt_version, tags,
  tokens_in, tokens_out, cost, step_count, error_count, updated_us, substr(input, 1, 300) as preview,
  (select count(*) from results where run_id = runs.id and verdict = 'fail') as failed_checks`

/** Turns the start of some JSON into one short line. */
function previewText(json: unknown): string {
  if (typeof json !== 'string') return ''
  let text = json
  if (json.startsWith('"')) {
    // The text may have been cut anywhere, including inside an escape such as \u0041.
    for (const candidate of [json, `${json}"`, `${json.replace(/\\(u[0-9a-f]{0,3})?$/i, '')}"`]) {
      try {
        text = JSON.parse(candidate) as string
        break
      } catch {
        // Try the next one.
      }
    }
  }
  return text.replaceAll(/\s+/g, ' ').trim()
}

function readCursor(cursor: string): [number, number] {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString())
    if (Array.isArray(value) && value.length === 2 && value.every((x) => typeof x === 'number')) return value as [number, number]
  } catch {
    // Reported below.
  }
  throw new InputError('This page link is not valid. Start again from the first page.')
}

export function listRuns(db: DatabaseSync, filter: RunFilter, nowUs = Date.now() * 1000): { runs: RunSummary[]; next: string | null } {
  const where = new Where()
    .add('agent = ?', filter.agent)
    .add('version = ?', filter.version)
    .add('conversation_id = ?', filter.conversation)
    .add('exists(select 1 from json_each(tags) where value = ?)', filter.tag)
    .add('start_us >= ?', filter.from_us)
    .add('start_us < ?', filter.to_us)
    .add('source = ?', filter.source)
    .add('end_us - start_us >= ? * 1000', filter.min_ms)
    .add('cost >= ?', filter.min_cost)
  const staleBefore = nowUs - INTERRUPTED_AFTER_US
  if (filter.status === 'running') where.add("status = 'running' and updated_us >= ?", staleBefore)
  else if (filter.status === 'interrupted') where.add("status = 'running' and updated_us < ?", staleBefore)
  else where.add('status = ?', filter.status)
  const judged = (rest: string) => `id in (select run_id from results where ${rest})`
  if (filter.failed_check === 'any' || filter.review === 'failed') where.add(judged("verdict = 'fail'"))
  else where.add(judged("verdict = 'fail' and check_id = ?"), filter.failed_check)
  if (filter.review === 'unsure') where.add(judged("verdict = 'unsure' and agree is null"))
  if (filter.review === 'unrated') where.add("status in ('ok', 'error') and id not in (select run_id from ratings where thumb is not null)")
  if (filter.prompt !== undefined) {
    const ref = readRef(filter.prompt)
    if (!ref) throw new InputError('Write a prompt version like support@3.')
    where.add('id in (select run_id from run_prompts where name = ? and version = ?)', ref.name, ref.version)
  }
  if (filter.q) where.search(filter.q)

  const key = sortKeys[filter.sort ?? 'newest']
  if (filter.cursor) where.add(`(${key}, num) < (?, ?)`, ...readCursor(filter.cursor))
  const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200)
  const rows = db
    .prepare(`select ${summaryColumns}, ${key} as sort_key from runs ${where} order by sort_key desc, num desc limit ?`)
    .all(...where.values, limit + 1)

  const page = rows.slice(0, limit)
  const last = page.at(-1)
  const next = rows.length > limit && last ? Buffer.from(JSON.stringify([last.sort_key, last.num])).toString('base64url') : null
  const runs = page.map(({ sort_key: _key, preview, failed_checks, ...row }) => {
    const { input: _input, output: _output, ...run } = toRun(row, nowUs)
    return { ...run, preview: previewText(preview), failed_checks: failed_checks as number }
  })
  return { runs, next }
}

export function listAgents(db: DatabaseSync): AgentInfo[] {
  const versions = db.prepare('select agent, version from runs where version is not null group by agent, version order by max(start_us) desc').all()
  return db.prepare('select agent, count(*) as runs, max(start_us) as last_us from runs group by agent order by last_us desc').all().map((row) => ({
    ...(row as unknown as AgentInfo), versions: versions.filter((v) => v.agent === row.agent).map((v) => v.version as string),
  }))
}

export function getConversation(db: DatabaseSync, id: string, agent?: string, nowUs = Date.now() * 1000): { id: string; runs: RunRow[] } | null {
  const where = new Where().add('conversation_id = ?', id).add('agent = ?', agent)
  const runs = db.prepare(`select * from runs ${where} order by start_us, num limit 500`).all(...where.values)
  return runs.length ? { id, runs: runs.map((run) => toRun(run, nowUs)) } : null
}

const MINUTE_US = 60_000_000
const DAY_US = 1440 * MINUTE_US
const bucketSizes = [1, 5, 15, 60, 180, 720].map((minutes) => minutes * MINUTE_US)
const MAX_BUCKETS = 60

/** `share` is between 0 and 1. The list must be sorted. */
function percentile(sorted: number[], share: number): number | null {
  if (!sorted.length) return null
  if (share === 0.5 && sorted.length % 2 === 0) return (sorted[sorted.length / 2 - 1]! + sorted[sorted.length / 2]!) / 2
  return sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)]!
}

/** Counts real use only, because test runs would hide how the agent really does. */
export function overview(db: DatabaseSync, filter: { agent?: string; from_us: number; to_us: number }): Overview {
  const where = new Where().add("source = 'live'").add('start_us >= ?', filter.from_us).add('start_us < ?', filter.to_us).add('agent = ?', filter.agent)
  const query = (columns: string, rest = '') => db.prepare(`select ${columns} from runs ${where} ${rest}`)

  const sums = query(`count(*) as total, coalesce(sum(status = 'ok'), 0) as ok, coalesce(sum(status = 'error'), 0) as error,
    coalesce(sum(coalesce(tokens_in, 0) + coalesce(tokens_out, 0)), 0) as tokens, sum(cost) as cost, min(start_us) as first_us,
    coalesce(sum(cost is null and (tokens_in > 0 or tokens_out > 0)), 0) as unknown_cost`).get(...where.values) as Record<string, number | null>
  const { first_us, ...totals } = sums

  const times = query("(end_us - start_us) / 1000.0 as ms", "and end_us is not null and status in ('ok', 'error') order by ms")
    .all(...where.values).map((row) => Math.max(0, row.ms as number))

  // "All time" starts at the first run instead of 1970.
  const from = filter.from_us || (first_us ?? filter.to_us)
  const span = Math.max(filter.to_us - from, 1)
  const size = bucketSizes.find((s) => span / s <= MAX_BUCKETS) ?? Math.ceil(span / MAX_BUCKETS / DAY_US) * DAY_US
  const buckets = Array.from({ length: Math.ceil(span / size) }, (_, i) => ({ start_us: from + i * size, ok: 0, error: 0 }))
  const counts = query("cast((start_us - ?) / ? as integer) as bucket, sum(status = 'ok') as ok, sum(status = 'error') as error", 'group by bucket')
    .all(from, size, ...where.values)
  for (const row of counts) Object.assign(buckets[row.bucket as number]!, { ok: row.ok, error: row.error })

  const versions = query("version, count(*) as total, sum(status = 'ok') as ok", 'group by version order by max(start_us) desc limit 20')
    .all(...where.values).map((row) => ({ ...row })) as unknown as Overview['versions']
  return { ...(totals as unknown as Overview), median_ms: percentile(times, 0.5), p95_ms: percentile(times, 0.95), buckets, versions }
}

/** Steps match when they have the same name and are the same repeat of it under matching parents. */
export function compareRuns(db: DatabaseSync, a: string, b: string): { a: RunRow; b: RunRow; rows: CompareRow[] } | null {
  const [left, right] = [getRun(db, a), getRun(db, b)]
  if (!left || !right) return null
  const rows: CompareRow[] = []

  const plain = ({ children: _children, note: _note, ...step }: StepNode): StepRow => step
  const content = (s: StepNode) => JSON.stringify([s.type, s.status, s.input, s.output, s.error])
  const numbered = (nodes: StepNode[]) => {
    const seen = new Map<string, number>()
    return nodes.map((node) => {
      const repeat = (seen.get(node.name) ?? 0) + 1
      seen.set(node.name, repeat)
      return { node, key: `${repeat} ${node.name}` }
    })
  }

  function walk(leftNodes: StepNode[], rightNodes: StepNode[], depth: number): void {
    const lefts = numbered(leftNodes)
    const rights = numbered(rightNodes)
    // The top step is the whole run, so it matches even if the function was renamed.
    if (depth === 0 && lefts.length === 1 && rights.length === 1) rights[0]!.key = lefts[0]!.key
    const rightKeys = new Set(rights.map((r) => r.key))
    let next = 0
    const removeUntil = (end: number) => {
      for (; next < end; next++) {
        const { node, key } = lefts[next]!
        if (rightKeys.has(key)) continue
        rows.push({ depth, left: plain(node), right: null, change: 'removed' })
        walk(node.children, [], depth + 1)
      }
    }
    for (const { node, key } of rights) {
      const at = lefts.findIndex((l) => l.key === key)
      if (at < 0) {
        rows.push({ depth, left: null, right: plain(node), change: 'added' })
        walk([], node.children, depth + 1)
        continue
      }
      removeUntil(at)
      const match = lefts[at]!.node
      rows.push({ depth, left: plain(match), right: plain(node), change: content(match) === content(node) ? 'same' : 'changed' })
      walk(match.children, node.children, depth + 1)
    }
    removeUntil(lefts.length)
  }

  walk(left.tree, right.tree, 0)
  return { a: left.run, b: right.run, rows }
}
