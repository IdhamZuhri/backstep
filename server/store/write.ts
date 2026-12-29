import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'
import { readRefs } from '../prompts/text.ts'
import type { RunBatch, RunIn, StepIn } from '../types.ts'
import { transaction } from './db.ts'
import { hideBatch } from './hide.ts'
import { remember } from './watch.ts'

export const MAX_BYTES = 1_000_000
export const UNKNOWN_AGENT = 'unknown-agent'

type Row = Record<string, SQLInputValue>

const runColumns = ['id', 'agent', 'version', 'conversation_id', 'name', 'status', 'start_us', 'end_us', 'input', 'output', 'error',
  'source', 'prompt_version', 'tags', 'updated_us', 'placeholder']
const stepColumns = ['id', 'run_id', 'parent_id', 'name', 'type', 'status', 'start_us', 'end_us', 'input', 'output', 'error', 'model',
  'provider', 'tokens_in', 'tokens_out', 'cost', 'attributes', 'truncated']

/** Cuts text to a number of UTF-8 bytes without splitting a character. */
function cut(text: string, bytes: number): string {
  const buffer = Buffer.from(text)
  if (buffer.length <= bytes) return text
  let end = bytes
  while (end > 0 && (buffer[end]! & 0xc0) === 0x80) end--
  return buffer.toString('utf8', 0, end)
}

/** Converts a value to JSON of at most MAX_BYTES. Anything larger is kept as the start of its text. */
function pack(value: unknown): { json: string | null; truncated: boolean } {
  if (value === undefined || value === null) return { json: null, truncated: false }
  const json = JSON.stringify(value)
  if (Buffer.byteLength(json) <= MAX_BYTES) return { json, truncated: false }
  const text = typeof value === 'string' ? value : json
  let room = MAX_BYTES - 2
  for (;;) {
    const short = JSON.stringify(cut(text, room))
    const size = Buffer.byteLength(short)
    if (size <= MAX_BYTES) return { json: short, truncated: true }
    room = Math.floor(room * (MAX_BYTES / size)) - 1 // escaping made it grow, so keep proportionally less
  }
}

function runRow(run: RunIn, nowUs: number): Row {
  return {
    id: run.id, agent: run.agent, version: run.version ?? null, conversation_id: run.conversation_id ?? null,
    name: run.name === undefined ? null : cut(run.name, 1000), status: run.status, start_us: run.start_us, end_us: run.end_us ?? null,
    input: pack(run.input).json, output: pack(run.output).json, error: run.error == null ? null : cut(run.error, MAX_BYTES),
    source: run.source ?? null, prompt_version: run.prompt_version ?? null, tags: run.tags ? JSON.stringify(run.tags) : null,
    updated_us: nowUs, placeholder: Number(run.guess ?? false),
  }
}

function stepRow(step: StepIn): Row {
  const input = pack(step.input)
  const output = pack(step.output)
  const attributes = pack(step.attributes)
  return {
    id: step.id, run_id: step.run_id, parent_id: step.parent_id ?? null, name: cut(step.name, 1000), type: step.type, status: step.status,
    start_us: step.start_us, end_us: step.end_us ?? null, input: input.json, output: output.json,
    error: step.error == null ? null : cut(step.error, MAX_BYTES), model: step.model ?? null, provider: step.provider ?? null,
    tokens_in: step.tokens_in ?? null, tokens_out: step.tokens_out ?? null, cost: step.cost ?? null,
    attributes: attributes.truncated ? '{"clearun.note":"Not kept: larger than 1 MB"}' : attributes.json,
    truncated: Number(step.truncated || input.truncated || output.truncated || attributes.truncated),
  }
}

/** Newer values win, except that a late "running" message never replaces a finished one. */
function merge(old: Row | undefined, next: Row): Row {
  if (!old) return next
  const late = next.status === 'running' && old.status !== 'running'
  const [first, second] = late ? [old, next] : [next, old]
  const result: Row = {}
  for (const key of Object.keys(next)) result[key] = first[key] ?? second[key] ?? null
  if ('truncated' in next) result.truncated = Number(Boolean(old.truncated) || Boolean(next.truncated))
  if ('updated_us' in next) result.updated_us = Math.max(old.updated_us as number, next.updated_us as number)
  return result
}

const upsert = (table: string, columns: string[], key: string) => `
  insert into ${table}(${columns.join(', ')}) values(${columns.map((c) => `:${c}`).join(', ')})
  on conflict(${key}) do update set ${columns.map((c) => `${c} = excluded.${c}`).join(', ')}`

const totals = `
  update runs set
    step_count = t.steps, error_count = t.errors,
    tokens_in = coalesce(t.tokens_in, t.agent_in), tokens_out = coalesce(t.tokens_out, t.agent_out),
    cost = case when t.unknown > 0 then null else coalesce(t.cost, t.agent_cost) end
  from (
    select count(*) as steps, coalesce(sum(status = 'error'), 0) as errors,
      sum(tokens_in) filter (where type <> 'agent') as tokens_in, max(tokens_in) filter (where type = 'agent') as agent_in,
      sum(tokens_out) filter (where type <> 'agent') as tokens_out, max(tokens_out) filter (where type = 'agent') as agent_out,
      sum(cost) filter (where type <> 'agent') as cost, max(cost) filter (where type = 'agent') as agent_cost,
      count(*) filter (where type <> 'agent' and cost is null and (tokens_in > 0 or tokens_out > 0)) as unknown
    from steps where run_id = :id
  ) as t
  where runs.id = :id`

export function saveBatch(db: DatabaseSync, given: RunBatch, nowUs = Date.now() * 1000): void {
  remember(given)
  const batch = hideBatch(db, given)
  const cache = new Map<string, StatementSync>()
  const sql = (text: string) => {
    let statement = cache.get(text)
    if (!statement) cache.set(text, (statement = db.prepare(text)))
    return statement
  }
  const findRun = (id: string) => sql('select * from runs where id = ?').get(id) as Row | undefined
  const putRun = (row: Row) =>
    sql(upsert('runs', runColumns, 'id')).run({ ...row, name: row.name ?? row.agent!, source: row.source ?? 'live', tags: row.tags ?? '[]' })

  transaction(db, () => {
    const touched = new Set<string>()

    for (const run of batch.runs) {
      touched.add(run.id)
      const old = findRun(run.id)
      // The top step starts first, so an earlier start is the better guess. A guess never replaces the real run.
      if (run.guess && old && (!old.placeholder || (old.agent !== UNKNOWN_AGENT && (old.start_us as number) < run.start_us))) {
        sql('update runs set updated_us = max(updated_us, ?) where id = ?').run(nowUs, run.id)
        continue
      }
      // A placeholder holds only guesses, so the real run replaces it.
      putRun(merge(old?.placeholder ? { updated_us: old.updated_us! } : old, runRow(run, nowUs)))
      for (const { name, version } of readRefs(run.prompt_version ?? '')) sql('insert or ignore into run_prompts(run_id, name, version) values(?, ?, ?)').run(run.id, name, version)
    }

    for (const step of batch.steps) {
      if (!touched.has(step.run_id)) {
        touched.add(step.run_id)
        const old = findRun(step.run_id)
        if (old) sql('update runs set updated_us = max(updated_us, ?) where id = ?').run(nowUs, step.run_id)
        else {
          const guess: RunIn = { id: step.run_id, agent: UNKNOWN_AGENT, status: 'running', start_us: step.start_us, guess: true }
          putRun(runRow(guess, nowUs))
        }
      }
      sql('update runs set start_us = min(start_us, ?) where id = ? and placeholder = 1').run(step.start_us, step.run_id)

      const old = sql(`select ${stepColumns.join(', ')} from steps where run_id = ? and id = ?`).get(step.run_id, step.id) as Row | undefined
      const row = merge(old, stepRow(step))
      row.attributes ??= '{}'
      row.cost ??= estimateCost(row, sql('select * from prices where model = ? collate nocase'))
      const { num } = sql(`${upsert('steps', stepColumns, 'run_id, id')} returning num`).get(row) as { num: number }
      if (old) sql('delete from step_search where rowid = ?').run(num)
      const text = [searchable(row.input), searchable(row.output), row.error].filter(Boolean).join('\n')
      if (text) sql('insert into step_search(rowid, body) values(?, ?)').run(num, text)
    }

    for (const id of touched) {
      sql(totals).run({ id })
      indexRun(id, sql)
    }
  })
}

function estimateCost(step: Row, findPrice: StatementSync): number | null {
  if (step.tokens_in === null && step.tokens_out === null) return null
  if (String(step.provider ?? '').toLowerCase() === 'ollama') return 0
  const price = step.model === null ? undefined : findPrice.get(step.model!)
  if (!price) return null
  const spent = Number(step.tokens_in ?? 0) * Number(price.input_per_million) + Number(step.tokens_out ?? 0) * Number(price.output_per_million)
  return spent / 1_000_000
}

/** JSON escapes would hide words that follow a line break, so search the plain text. */
function searchable(json: SQLInputValue | undefined): string {
  if (typeof json !== 'string') return ''
  const value: unknown = JSON.parse(json)
  return typeof value === 'string' ? value : json.replaceAll(/\\[nrt]/g, ' ')
}

/** Works out blank costs for models that have a price now. Known costs never change. Returns how many runs were updated. */
export function fillCosts(db: DatabaseSync): number {
  const changed = db.prepare(`
    update steps set cost = (
      select (coalesce(tokens_in, 0) * input_per_million + coalesce(tokens_out, 0) * output_per_million) / 1000000
      from prices where prices.model = steps.model collate nocase)
    where cost is null and (tokens_in is not null or tokens_out is not null)
      and exists(select 1 from prices where prices.model = steps.model collate nocase)
    returning run_id`).all()
  const ids = new Set(changed.map((row) => row.run_id as string))
  const update = db.prepare(totals)
  for (const id of ids) update.run({ id })
  return ids.size
}

function indexRun(id: string, sql: (text: string) => StatementSync): void {
  const run = sql('select num, name, input, output, error from runs where id = ?').get(id) as Row
  const names = sql('select distinct name from steps where run_id = ?').all(id).map((row) => row.name)
  const body = [run.name, searchable(run.input), searchable(run.output), run.error, ...names].filter(Boolean).join('\n')
  sql('delete from search where rowid = ?').run(run.num!)
  sql('insert into search(rowid, run_id, body) values(?, ?, ?)').run(run.num!, id, body)
}
