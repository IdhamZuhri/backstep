import type { DatabaseSync } from 'node:sqlite'
import { InputError } from '../ingest/native.ts'
import { NAME, NAME_RULE, readRef, variablesOf } from '../prompts/text.ts'
import { score } from '../runner/score.ts'
import type { ExperimentItem, LiveChange, PromptDetail, PromptSummary, PromptVersion, VersionNumbers } from '../types.ts'
import { transaction } from './db.ts'
import { promptMissed } from './evals.ts'

const MAX_LETTERS = 100_000
const now = () => Date.now() * 1000

const summary = `select name, live, hidden, changed_us, (select max(version) from prompt_versions where name = prompts.name) as newest from prompts`
const toSummary = (row: Record<string, unknown>) => ({ ...row, hidden: Boolean(row.hidden) }) as unknown as PromptSummary

/** Hidden ones only when `hidden` is true. The one changed last comes first. */
export const listPrompts = (db: DatabaseSync, hidden = false): PromptSummary[] =>
  db.prepare(`${summary} where hidden = ? order by changed_us desc, name`).all(Number(hidden)).map(toSummary)

export function getPrompt(db: DatabaseSync, name: string): PromptDetail | null {
  const row = db.prepare(`${summary} where name = ?`).get(name)
  if (!row) return null
  const versions = db.prepare('select version, text, note, created_us from prompt_versions where name = ? order by version desc').all(name)
    .map((v) => ({ ...v, variables: variablesOf(v.text as string) }) as unknown as PromptVersion)
  const history = db.prepare('select version, at_us from prompt_live where name = ? order by num desc').all(name).map((h) => ({ ...h })) as unknown as LiveChange[]
  return { ...toSummary(row), versions, history }
}

const mustExist = (db: DatabaseSync, name: string): PromptDetail => {
  const found = getPrompt(db, name)
  if (!found) throw new InputError(`There is no prompt called ${name}.`)
  return found
}

/** Adds a version when the text is new. A saved version never changes, because old runs refer to it. */
export function savePrompt(db: DatabaseSync, body: unknown): PromptDetail {
  const { name, text, note = '' } = (body ?? {}) as Record<string, unknown>
  if (typeof name !== 'string' || !NAME.test(name)) throw new InputError(NAME_RULE)
  if (typeof text !== 'string' || !text.trim() || text.length > MAX_LETTERS) throw new InputError('Write the text of the prompt, up to 100,000 letters.')
  if (typeof note !== 'string' || note.length > 500) throw new InputError('A note can have up to 500 letters.')
  return transaction(db, () => {
    const newest = db.prepare('select version, text from prompt_versions where name = ? order by version desc limit 1').get(name) as { version: number; text: string } | undefined
    db.prepare('insert into prompts(name, changed_us) values(?, ?) on conflict(name) do update set hidden = 0').run(name, now())
    if (newest?.text !== text) {
      db.prepare('insert into prompt_versions(name, version, text, note, created_us) values(?, ?, ?, ?, ?)').run(name, (newest?.version ?? 0) + 1, text, note.trim(), now())
      db.prepare('update prompts set changed_us = ? where name = ?').run(now(), name)
    }
    return getPrompt(db, name)!
  })
}

function moveLive(db: DatabaseSync, name: string, version: number | null): PromptDetail {
  db.prepare('insert into prompt_live(name, version, at_us) values(?, ?, ?)').run(name, version, now())
  db.prepare('update prompts set live = ?, changed_us = ? where name = ?').run(version, now(), name)
  return getPrompt(db, name)!
}

/** null takes the prompt off live, so agents use the text in their own code. */
export function setLive(db: DatabaseSync, name: string, version: number | null): PromptDetail {
  return transaction(db, () => {
    const found = mustExist(db, name)
    if (version !== null && !found.versions.some((v) => v.version === version)) throw new InputError(`${name} has no version ${String(version)}.`)
    return found.live === version ? found : moveLive(db, name, version)
  })
}

/** Makes the version live that was live before. Doing it twice brings the first one back. */
export function undoLive(db: DatabaseSync, name: string, live?: number | null): PromptDetail {
  return transaction(db, () => {
    const found = mustExist(db, name)
    if (live !== undefined && live !== found.live) throw new InputError('The live version has already changed. Look at the page again.')
    const before = found.history[1]
    if (!before) throw new InputError('There is nothing to undo: no other version was live before.')
    return moveLive(db, name, before.version)
  })
}

/** Prompts are never deleted, so an old run always leads to the text it used. A hidden prompt still works for agents. */
export function hidePrompt(db: DatabaseSync, name: string, hidden: boolean): PromptDetail {
  mustExist(db, name)
  db.prepare('update prompts set hidden = ? where name = ?').run(Number(hidden), name)
  return getPrompt(db, name)!
}

/** The live version, or the one that is asked for. */
export function fetchPrompt(db: DatabaseSync, name: string, version?: number): { name: string; version: number; text: string } | null {
  const row = db.prepare('select name, version, text from prompt_versions where name = ? and version = coalesce(?, (select live from prompts where name = ?))').get(name, version ?? null, name)
  return row ? ({ ...row } as { name: string; version: number; text: string }) : null
}

/** Newest version first. */
export function promptNumbers(db: DatabaseSync, name: string): VersionNumbers[] {
  const used = db.prepare(`select p.version as version, count(*) as live_runs, sum(status = 'error') as errors, coalesce(sum(thumb = 'up'), 0) as up, coalesce(sum(thumb = 'down'), 0) as down
    from run_prompts p join runs r on r.id = p.run_id left join ratings t on t.run_id = p.run_id
    where p.name = ? and source = 'live' group by p.version`).all(name) as unknown as Omit<VersionNumbers, 'tests'>[]
  // A test that used two versions, or not always the one it asked for, says nothing about them.
  const tested = ( db.prepare(`select experiment_id as id, set_name, started_us, e.prompt as prompt, min(p.version) as version
    from run_prompts p join experiment_items i on i.run_id = p.run_id join experiments e on e.id = i.experiment_id
    where p.name = ? and e.status = 'done' group by experiment_id having min(p.version) = max(p.version) order by started_us desc, e.rowid desc`).all(name) as unknown as { id: string; set_name: string; started_us: number; prompt: string | null; version: number }[])
    .filter((t) => readRef(t.prompt ?? '')?.name !== name || !promptMissed(db, t.id, t.prompt))
  const items = db.prepare('select example_id, verdict, ms, tokens, cost from experiment_items where experiment_id = ?')
  return db.prepare('select version from prompt_versions where name = ? order by version desc').all(name).map((row) => {
    const version = row.version as number
    const { live_runs, errors, up, down } = used.find((u) => u.version === version) ?? { live_runs: 0, errors: 0, up: 0, down: 0 }
    const tests = tested.filter((t) => t.version === version).slice(0, 3)
      .map(({ id, set_name, started_us }) => ({ id, set_name, started_us, rate: score(items.all(id) as unknown as ExperimentItem[]).rate }))
    return { version, live_runs, errors, up, down, tests }
  })
}
