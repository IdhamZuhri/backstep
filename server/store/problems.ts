import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { adviceFor } from '../insights/advice.ts'
import type { Found } from '../insights/find.ts'
import { InputError } from '../ingest/native.ts'
import type { Problem, ProblemDetail, ProblemState, RunRow, Suggestion } from '../types.ts'
import { getCheck } from './evals.ts'
import { previewText } from './read.ts'

const MOST_LISTED = 200
const EXAMPLES = 10
const DAY_US = 86_400_000_000
const HOUR_US = 3_600_000_000
const MAX_PARTS = 60

/** Replaces what was known about this run. */
export function recordProblems(db: DatabaseSync, run: RunRow, found: Found[]): void {
  db.prepare('delete from run_problems where run_id = ?').run(run.id)
  for (const { kind, signature, title, step_id, detail } of found) {
    // A fixed problem is open again when a run from after the fix has it.
    const { id } = db.prepare(`insert into problems(id, agent, signature, kind, title) values(:id, :agent, :signature, :kind, :title)
      on conflict(agent, signature) do update set title = excluded.title,
        back_us = iif(state = 'fixed' and :start > fixed_us, :start, back_us), state = iif(state = 'fixed' and :start > fixed_us, 'open', state) returning id`)
      .get({ id: randomUUID(), agent: run.agent, signature, kind, title, start: run.start_us }) as { id: string }
    db.prepare('insert or replace into run_problems(problem_id, start_us, run_id, version, step_id, detail) values(?, ?, ?, ?, ?, ?)').run(id, run.start_us, run.id, run.version, step_id, detail)
  }
}

const select = `select p.id, p.agent, p.kind, p.title, p.state, p.fixed_us, p.back_us, c.runs, c.first_us, c.last_us,
  (select version from run_problems where problem_id = p.id order by start_us limit 1) as first_version
  from problems p join (select problem_id, count(*) as runs, min(start_us) as first_us, max(start_us) as last_us from run_problems group by problem_id) c on c.problem_id = p.id`

/** Problems that still have runs, the most common first. */
export const listProblems = (db: DatabaseSync, { agent, state }: { agent?: string; state?: ProblemState }): Problem[] =>
  db.prepare(`${select} where p.agent = coalesce(?, p.agent) and p.state = coalesce(?, p.state) order by c.runs desc, c.last_us desc limit ${MOST_LISTED}`)
    .all(agent ?? null, state ?? null).map((row) => ({ ...row })) as unknown as Problem[]

export const problemsOf = (db: DatabaseSync, runId: string): { id: string; title: string; state: ProblemState; step_id: string | null }[] =>
  db.prepare('select p.id, p.title, p.state, rp.step_id from run_problems rp join problems p on p.id = rp.problem_id where rp.run_id = ? order by p.kind').all(runId).map((row) => ({ ...row })) as never

export function getProblem(db: DatabaseSync, id: string): ProblemDetail | null {
  const problem = db.prepare(`${select} where p.id = ?`).get(id) as unknown as Problem | undefined
  if (!problem) return null
  const versions = db.prepare('select version, min(start_us) as first_us from run_problems where problem_id = ? and version is not null group by version order by first_us').all(id) as { version: string; first_us: number }[]
  const { agent_runs } = db.prepare("select count(*) as agent_runs from runs where agent = ? and source = 'live' and start_us between ? and ?").get(problem.agent, problem.first_us, problem.last_us) as { agent_runs: number }

  const seen = new Set<string>()
  const examples: ProblemDetail['examples'] = []
  const rows = db.prepare(`select rp.run_id, rp.step_id, rp.detail, rp.version, rp.start_us, substr(r.input, 1, 300) as preview from run_problems rp join runs r on r.id = rp.run_id
    where rp.problem_id = ? order by rp.start_us desc limit 500`)
  for (const row of rows.iterate(id) as Iterable<Record<string, unknown>>) {
    const preview = previewText(row.preview)
    if (seen.has(preview)) continue
    seen.add(preview)
    examples.push({ ...row, preview } as ProblemDetail['examples'][number])
    if (examples.length === EXAMPLES) break
  }

  const from = Math.floor(problem.first_us / HOUR_US) * HOUR_US
  const span = problem.last_us + 1 - from
  const size = [HOUR_US, 3 * HOUR_US, 12 * HOUR_US, DAY_US].find((s) => span / s <= MAX_PARTS) ?? Math.ceil(span / MAX_PARTS / DAY_US) * DAY_US
  const parts = Array.from({ length: Math.ceil(span / size) }, (_, i) => ({ start_us: from + i * size, runs: 0, versions: [] as string[] }))
  for (const row of db.prepare('select cast((start_us - ?) / ? as integer) as part, count(*) as runs from run_problems where problem_id = ? group by part').all(from, size, id)) parts[row.part as number]!.runs = row.runs as number
  for (const { version, first_us } of versions) parts[Math.floor((first_us - from) / size)]!.versions.push(version)

  const first = examples[0]
  const row = first?.step_id && db.prepare('select id, run_id, name, type, input, error from steps where run_id = ? and id = ?').get(first.run_id, first.step_id)
  const step = row ? ({ ...row, input: typeof row.input === 'string' ? JSON.parse(row.input) : null } as ProblemDetail['step']) : null
  const { signature, suggestion } = db.prepare('select signature, suggestion from problems where id = ?').get(id) as { signature: string; suggestion: string | null }
  const check = problem.kind === 'check' ? getCheck(db, signature.slice('check|'.length)) : null
  const advice = adviceFor({ kind: problem.kind, signature, detail: first?.detail ?? '' }, check)
  return { ...problem, advice, suggestion: suggestion === null ? null : JSON.parse(suggestion), step, versions: versions.map((v) => v.version), agent_runs, examples, over_time: parts }
}

export const signatureOf = (db: DatabaseSync, id: string) => db.prepare('select signature from problems where id = ?').get(id)!.signature as string

export const saveSuggestion = (db: DatabaseSync, id: string, suggestion: Suggestion) => void db.prepare('update problems set suggestion = ? where id = ?').run(JSON.stringify(suggestion), id)

/** Your own decision. A fixed problem opens again by itself when it comes back; an ignored one does not. */
export function setProblemState(db: DatabaseSync, id: string, state: ProblemState): boolean {
  if (!['open', 'fixed', 'ignored'].includes(state)) throw new InputError('state must be open, fixed or ignored.')
  return db.prepare('update problems set state = ?, fixed_us = ?, back_us = null where id = ?').run(state, state === 'fixed' ? Date.now() * 1000 : null, id).changes > 0
}
