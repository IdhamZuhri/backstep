import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { DatabaseSync } from 'node:sqlite'
import { readRule, type Check, type CheckRule, type Outcome } from '../checks/types.ts'
import { InputError } from '../ingest/native.ts'
import { readRef } from '../prompts/text.ts'
import { score } from '../runner/score.ts'
import type { Example, Experiment, ExperimentDetail, ExperimentItem, ExperimentSummary, JudgeAccuracy, Rating, ResultRow, Target, TestSet, TestSetSummary } from '../types.ts'
import { transaction } from './db.ts'
import { getRun } from './read.ts'

const MAX_EXAMPLES = 2000
const MAX_TEXT = 1_000_000
type Fields = Record<string, unknown>
const now = () => Date.now() * 1000
const parse = (json: unknown) => (typeof json === 'string' ? (JSON.parse(json) as unknown) : null)
const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)

function rule(value: unknown): CheckRule {
  const found = readRule(value)
  if (typeof found === 'string') throw new InputError(found)
  return found
}

function readName(value: unknown, what: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 200) throw new InputError(`Give the ${what} a name of up to 200 letters.`)
  return value.trim()
}

function readTexts(value: unknown, what: string): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || !value.every((x) => typeof x === 'string')) throw new InputError(`${what} must be a list of text.`)
  return [...new Set(value)]
}

// --- Checks ---

const checkColumns = 'c.id, c.version, c.name, v.kind, v.config from checks c join check_versions v on v.check_id = c.id and v.version = c.version'
const toCheck = (row: Fields) => ({ ...row, config: parse(row.config) }) as unknown as Check

export const listChecks = (db: DatabaseSync): Check[] =>
  db.prepare(`select ${checkColumns} where c.archived = 0 order by c.name collate nocase, c.id`).all().map(toCheck)

export function getCheck(db: DatabaseSync, id: string): Check | null {
  const row = db.prepare(`select ${checkColumns} where c.id = ?`).get(id)
  return row ? toCheck(row) : null
}

/** A changed rule becomes a new version, so earlier results still say what they were judged with. */
export function saveCheck(db: DatabaseSync, body: { id?: string; name: string } & CheckRule): Check {
  const given: Fields = isObject(body) ? body : {}
  const { id } = given
  const name = readName(given.name, 'check')
  const next = rule(body)
  if (next.kind === 'not_again') throw new InputError('Only a retest of a problem can make this check.')
  return transaction(db, () => {
    const old = id === undefined ? null : getCheck(db, String(id))
    if (id !== undefined && !old) throw new InputError('This check no longer exists.')
    const same = old !== null && old.kind === next.kind && isDeepStrictEqual(old.config, next.config)
    const check: Check = { id: old?.id ?? randomUUID(), version: old ? old.version + (same ? 0 : 1) : 1, name, ...next }
    db.prepare(`insert into checks(id, version, name, created_us) values(?, ?, ?, ?)
      on conflict(id) do update set version = excluded.version, name = excluded.name, archived = 0`).run(check.id, check.version, name, now())
    if (!same) db.prepare('insert into check_versions(check_id, version, kind, config) values(?, ?, ?, ?)').run(check.id, check.version, next.kind, JSON.stringify(next.config))
    return check
  })
}

/** Hides the check and takes it out of every test set. Earlier results stay. */
export function archiveCheck(db: DatabaseSync, id: string): boolean {
  return transaction(db, () => {
    db.prepare(`update test_sets set check_ids = (select json_group_array(value) from json_each(check_ids) where value <> :id)
      where exists(select 1 from json_each(check_ids) where value = :id)`).run({ id })
    for (const table of ['live_checks', 'live_waiting']) db.prepare(`delete from ${table} where check_id = ?`).run(id)
    return db.prepare('update checks set archived = 1 where id = ? and archived = 0').run(id).changes > 0
  })
}

// --- Test sets ---

const toExample = (row: Fields) =>
  ({ id: row.id, input: parse(row.input), expected: parse(row.expected), tags: parse(row.tags), checks: parse(row.checks) }) as Example

function readExample(value: unknown): Omit<Example, 'id'> {
  if (!isObject(value) || value.input === undefined || value.input === null || value.input === '') throw new InputError('Every example needs an input.')
  const { input, expected } = value
  const clean = { input, expected: expected === undefined || expected === '' ? null : expected, tags: readTexts(value.tags, 'Tags') }
  if (JSON.stringify([clean.input, clean.expected]).length > MAX_TEXT) throw new InputError('An example is larger than 1 MB.')
  const own = value.checks ?? []
  if (!Array.isArray(own)) throw new InputError('The checks of an example must be a list.')
  return { ...clean, checks: own.map(rule) }
}

function insertExample(db: DatabaseSync, setId: string, id: string, position: number, e: Omit<Example, 'id'>): Example {
  db.prepare('insert into examples(id, set_id, position, input, expected, tags, checks) values(?, ?, ?, ?, ?, ?, ?)')
    .run(id, setId, position, JSON.stringify(e.input), e.expected === null ? null : JSON.stringify(e.expected), JSON.stringify(e.tags), JSON.stringify(e.checks))
  return { id, ...e }
}

export function getTestSet(db: DatabaseSync, id: string): TestSet | null {
  const row = db.prepare('select id, name, agent, check_ids from test_sets where id = ?').get(id)
  if (!row) return null
  const examples = db.prepare('select * from examples where set_id = ? order by position').all(id).map(toExample)
  return { ...row, check_ids: parse(row.check_ids), examples } as unknown as TestSet
}

export const listTestSets = (db: DatabaseSync): TestSetSummary[] =>
  db.prepare(`select id, name, agent, updated_us, (select count(*) from examples where set_id = test_sets.id) as example_count
    from test_sets order by updated_us desc, rowid desc`).all().map((row) => ({ ...row })) as unknown as TestSetSummary[]

export interface TestSetIn {
  id?: string
  name: string
  agent: string
  check_ids?: string[]
  examples?: (Partial<Example> & { input: unknown })[]
}

/** Saves the whole set. Examples that are not in the list are removed. */
export function saveTestSet(db: DatabaseSync, body: TestSetIn): TestSet {
  const given: Fields = isObject(body) ? body : {}
  const name = readName(given.name, 'test set')
  const agent = readName(given.agent, 'agent')
  const checkIds = readTexts(given.check_ids, 'Checks')
  const list = given.examples ?? []
  if (!Array.isArray(list)) throw new InputError('Examples must be a list.')
  if (list.length > MAX_EXAMPLES) throw new InputError(`A test set can have at most ${MAX_EXAMPLES} examples.`)
  const examples = list.map((value: unknown) => ({ id: (value as Fields | null)?.id, ...readExample(value) }))
  const known = new Set(listChecks(db).map((c) => c.id))
  if (!checkIds.every((id) => known.has(id))) throw new InputError('One of the checks no longer exists.')

  return transaction(db, () => {
    const id = given.id === undefined ? randomUUID() : String(given.id)
    if (given.id !== undefined && !db.prepare('select 1 from test_sets where id = ?').get(id)) throw new InputError('This test set no longer exists.')
    db.prepare(`insert into test_sets(id, name, agent, check_ids, updated_us) values(?, ?, ?, ?, ?)
      on conflict(id) do update set name = excluded.name, agent = excluded.agent, check_ids = excluded.check_ids, updated_us = excluded.updated_us`)
      .run(id, name, agent, JSON.stringify(checkIds), now())
    const mine = new Set(db.prepare('select id from examples where set_id = ?').all(id).map((row) => row.id))
    db.prepare('delete from examples where set_id = ?').run(id)
    examples.forEach(({ id: old, ...example }, position) => insertExample(db, id, mine.delete(old as string) ? (old as string) : randomUUID(), position, example))
    return getTestSet(db, id)!
  })
}

export function deleteTestSet(db: DatabaseSync, id: string): boolean {
  return transaction(db, () => {
    db.prepare('delete from examples where set_id = ?').run(id)
    return db.prepare('delete from test_sets where id = ?').run(id).changes > 0
  })
}

/** Your corrected answer becomes the expected one. Without it, the answer the agent gave is used. Call it inside a transaction when adding several. */
export function addExampleFromRun(db: DatabaseSync, setId: string, runId: string): Example {
  const run = getRun(db, runId)?.run
  if (!run) throw new InputError('This run no longer exists.')
  if (run.input === null) throw new InputError('This run has no input, so it cannot be tested again.')
  return addExample(db, setId, { input: run.input, expected: readRating(db, runId)?.corrected || (run.status === 'ok' ? run.output : null) })
}

export function addExample(db: DatabaseSync, setId: string, value: Partial<Example> & { input: unknown }): Example {
  const example = readExample(value)
  const { n } = db.prepare('select count(*) as n from examples where set_id = ?').get(setId) as { n: number }
  if (n >= MAX_EXAMPLES) throw new InputError(`A test set can have at most ${MAX_EXAMPLES} examples.`)
  if (!db.prepare('update test_sets set updated_us = ? where id = ?').run(now(), setId).changes) throw new InputError('This test set no longer exists.')
  const { last } = db.prepare('select coalesce(max(position), -1) as last from examples where set_id = ?').get(setId) as { last: number }
  return insertExample(db, setId, randomUUID(), last + 1, example)
}

const FORMAT = 'clearun-tests/1'

export function exportTestSet(db: DatabaseSync, id: string) {
  const set = getTestSet(db, id)
  if (!set) return null
  const checks = set.check_ids.map((check) => getCheck(db, check)!).map(({ name, kind, config }) => ({ name, kind, config }))
  return { format: FORMAT, set: { name: set.name, agent: set.agent, examples: set.examples.map(({ id: _id, ...example }) => example) }, checks }
}

/** Only questions, answers and checks are read. A file can never say how to start an agent. */
export function importTestSet(db: DatabaseSync, body: unknown): TestSet {
  if (!isObject(body) || body.format !== FORMAT) throw new InputError('This is not a Clearun test set file.')
  const set: Fields = isObject(body.set) ? body.set : {}
  readName(set.name, 'test set')
  const checks = body.checks ?? []
  if (!Array.isArray(checks)) throw new InputError('The checks in the file must be a list.')
  const wanted = checks.map((c: unknown) => ({ name: readName((c as Fields | null)?.name, 'check'), ...rule(c) }))
  if (Array.isArray(set.examples)) set.examples.forEach(readExample) // nothing is saved if one is wrong
  const existing = listChecks(db)
  const ids = wanted.map((check) =>
    (existing.find((c) => c.name === check.name && c.kind === check.kind && isDeepStrictEqual(c.config, check.config)) ?? saveCheck(db, check)).id)
  return saveTestSet(db, { name: set.name as string, agent: set.agent as string, examples: set.examples as TestSetIn['examples'] & {}, check_ids: ids })
}

// --- Results and your own judgement ---

/** A new result or rating can show a problem. */
export const lookAgain = (db: DatabaseSync, runId: string) => void db.prepare("insert or ignore into unseen(run_id) select id from runs where id = ? and source = 'live'").run(runId)

export function saveResults(db: DatabaseSync, runId: string, results: { check: Check; outcome: Outcome }[]): void {
  const save = db.prepare(`
    insert into results(run_id, check_id, check_version, check_name, kind, verdict, reason, score, judged_by, created_us)
    values(:run_id, :check_id, :check_version, :check_name, :kind, :verdict, :reason, :score, :judged_by, :created_us)
    on conflict(run_id, check_id) do update set
      agree = case when results.verdict = excluded.verdict and results.check_version = excluded.check_version then results.agree end,
      check_version = excluded.check_version, check_name = excluded.check_name, kind = excluded.kind, verdict = excluded.verdict,
      reason = excluded.reason, score = excluded.score, judged_by = excluded.judged_by, created_us = excluded.created_us`)
  transaction(db, () => {
    if (!db.prepare('select 1 from runs where id = ?').get(runId)) return
    for (const { check, outcome } of results) {
      save.run({
        run_id: runId, check_id: check.id, check_version: check.version, check_name: check.name, kind: check.kind, verdict: outcome.verdict,
        reason: outcome.reason, score: outcome.score ?? null, judged_by: outcome.judged_by, created_us: now(),
      })
    }
    if (results.length) lookAgain(db, runId)
  })
}

export const listResults = (db: DatabaseSync, runId: string): ResultRow[] =>
  db.prepare('select * from results where run_id = ? order by rowid').all(runId)
    .map((row) => ({ ...row, agree: row.agree === null ? null : row.agree === 1 })) as unknown as ResultRow[]

/** null takes your opinion back. */
export function setAgreement(db: DatabaseSync, runId: string, checkId: string, agree: unknown): void {
  if (agree !== null && typeof agree !== 'boolean') throw new InputError('agree must be true, false or null.')
  const done = db.prepare('update results set agree = ? where run_id = ? and check_id = ?').run(agree === null ? null : Number(agree), runId, checkId)
  if (!done.changes) throw new InputError('This result no longer exists.')
}

const ENOUGH_OPINIONS = 20

/** How often you agreed with each AI check that gave a verdict. */
export const judgeAccuracy = (db: DatabaseSync): JudgeAccuracy[] =>
  db.prepare(`select check_id, sum(agree) as agreed, count(*) as total from results
    where judged_by = 'ai' and agree is not null and verdict in ('pass', 'fail') and check_id in (select id from checks where archived = 0) group by check_id`)
    .all().map((row) => ({ ...row, rate: (row.total as number) >= ENOUGH_OPINIONS ? (row.agreed as number) / (row.total as number) : null })) as unknown as JudgeAccuracy[]

/** Tools and searches seen in the last 200 runs. */
export const listTools = (db: DatabaseSync, agent?: string): string[] =>
  db.prepare(`select distinct name from steps where type in ('tool', 'search') and run_id in (
    select id from runs where ? is null or agent = ? order by start_us desc limit 200) order by name collate nocase`).all(agent ?? null, agent ?? null).map((row) => row.name as string)

/** What a stored run should have said: your corrected answer, or else the expected answer of its test. */
export function expectedFor(db: DatabaseSync, runId: string): unknown {
  return readRating(db, runId)?.corrected || parse(db.prepare('select expected from experiment_items where run_id = ?').get(runId)?.expected ?? null)
}

export function readRating(db: DatabaseSync, runId: string): Rating | null {
  const row = db.prepare('select * from ratings where run_id = ?').get(runId)
  return row ? ({ ...row } as unknown as Rating) : null
}

export function saveRating(db: DatabaseSync, body: Omit<Rating, 'updated_us'>): Rating {
  const { run_id: runId, thumb = null, note = '', corrected = '' } = (body ?? {}) as unknown as Fields
  if (thumb !== null && thumb !== 'up' && thumb !== 'down') throw new InputError('thumb must be up, down or null.')
  if (typeof note !== 'string' || typeof corrected !== 'string' || note.length + corrected.length > MAX_TEXT) throw new InputError('The note and corrected answer must be text, up to 1 MB.')
  if (!db.prepare('select 1 from runs where id = ?').get(String(runId))) throw new InputError('This run no longer exists.')
  db.prepare('insert or replace into ratings(run_id, thumb, note, corrected, updated_us) values(?, ?, ?, ?, ?)').run(String(runId), thumb, note, corrected, now())
  lookAgain(db, String(runId))
  return readRating(db, String(runId))!
}

// --- How to reach an agent ---

export function getTarget(db: DatabaseSync, agent: string): Target | null {
  const row = db.prepare('select kind, value, folder from targets where agent = ?').get(agent) as { kind: string; value: string; folder: string } | undefined
  if (!row) return null
  return row.kind === 'address' ? { kind: 'address', url: row.value } : { kind: 'command', command: row.value, folder: row.folder }
}

/** The only place where a command is saved. Clearun runs it exactly as it is written here. */
export function saveTarget(db: DatabaseSync, agent: string, body: unknown): Target {
  const { kind, url, command, folder = '' } = isObject(body) ? body : {}
  const name = readName(agent, 'agent')
  let value: string
  if (kind === 'address') {
    const parsed = typeof url === 'string' && URL.canParse(url) ? new URL(url) : null
    if (!parsed || !/^https?:$/.test(parsed.protocol) || parsed.username) throw new InputError('Give the full address of your agent, such as http://127.0.0.1:4750')
    value = parsed.href
  } else if (kind === 'command') {
    if (typeof command !== 'string' || !command.trim() || /[\r\n\0]/.test(command) || command.length > 2000) throw new InputError('Give the command that starts your agent, on one line.')
    if (typeof folder !== 'string' || /[\r\n\0]/.test(folder)) throw new InputError('The folder is not valid.')
    value = command.trim()
  } else throw new InputError('Choose how to reach the agent: address or command.')
  db.prepare('insert or replace into targets(agent, kind, value, folder) values(?, ?, ?, ?)').run(name, kind, value, kind === 'command' ? (folder as string).trim() : '')
  return getTarget(db, name)!
}

export const deleteTarget = (db: DatabaseSync, agent: string): boolean => db.prepare('delete from targets where agent = ?').run(agent).changes > 0

// --- Experiments ---

const toItem = ({ experiment_id: _e, position: _p, ...row }: Fields) =>
  ({ ...row, input: parse(row.input), expected: parse(row.expected), checks: parse(row.checks), outcomes: parse(row.outcomes) }) as unknown as ExperimentItem

/** Answers that came without the prompt version that the test asked for. */
export function promptMissed(db: DatabaseSync, id: string, prompt: string | null): number {
  const asked = readRef(prompt ?? '')
  if (!asked) return 0
  // An agent that failed may not have come far enough to ask for its prompt. A deleted run cannot tell.
  return Number(db.prepare(`select count(*) as n from experiment_items where experiment_id = ? and status = 'done' and error is null
    and run_id in (select id from runs) and run_id not in (select run_id from run_prompts where name = ? and version = ?)`).get(id, asked.name, asked.version)!.n)
}

export function getExperiment(db: DatabaseSync, id: string): ExperimentDetail | null {
  const row = db.prepare('select * from experiments where id = ?').get(id)
  if (!row) return null
  const items = db.prepare('select * from experiment_items where experiment_id = ? order by position, repeat').all(id).map(toItem)
  const prompts_used = db.prepare(`select name || '@' || version as ref, count(*) as runs from run_prompts where run_id in (select run_id from experiment_items where experiment_id = ?)
    group by name, version order by name, version`).all(id).map((used) => ({ ...used })) as { ref: string; runs: number }[]
  return { ...(row as unknown as Experiment), items, score: score(items), prompts_used, prompt_missed: promptMissed(db, id, row.prompt as string | null) }
}

/** Newest first. */
export function listExperiments(db: DatabaseSync, setId?: string, ofDeletedSets = false): ExperimentSummary[] {
  const rows = db.prepare('select * from experiments where (? is null or set_id = ?) and (? = 0 or set_id not in (select id from test_sets)) order by started_us desc, rowid desc limit 50').all(setId ?? null, setId ?? null, Number(ofDeletedSets)) as unknown as Experiment[]
  const find = db.prepare('select example_id, verdict, ms, tokens, cost from experiment_items where experiment_id = ?')
  return rows.map((row) => {
    const items = find.all(row.id) as unknown as ExperimentItem[]
    const { examples: _examples, ...shown } = score(items)
    return { ...row, prompt_missed: promptMissed(db, row.id, row.prompt), done: items.filter((i) => i.verdict !== null).length, score: shown }
  })
}

export function deleteExperiment(db: DatabaseSync, id: string): boolean {
  return transaction(db, () => {
    db.prepare('delete from experiment_items where experiment_id = ?').run(id)
    return db.prepare('delete from experiments where id = ?').run(id).changes > 0
  })
}
