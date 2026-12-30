import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { InputError, parseNative, type Rejected } from '../ingest/native.ts'
import type { RunIn, StepIn } from '../types.ts'
import { transaction } from './db.ts'
import { toRun, toStep } from './read.ts'
import { saveBatch } from './write.ts'

const FORMAT = 'clearun/1'

/** Removes empty values and the ones that are worked out again when the file is imported. */
function trim(row: object, computed: string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).filter(([key, value]) => value !== null && !computed.includes(key)))
}

export function exportRuns(db: DatabaseSync, ids: string[]): { format: typeof FORMAT; runs: RunIn[]; steps: StepIn[] } {
  const findRun = db.prepare('select * from runs where id = ?')
  const findSteps = db.prepare('select * from steps where run_id = ? order by start_us, id')
  const runs: unknown[] = []
  const steps: unknown[] = []
  for (const id of new Set(ids)) {
    const run = findRun.get(id)
    if (!run) continue
    runs.push(trim(toRun(run, 0), ['tokens_in', 'tokens_out', 'cost', 'step_count', 'error_count', 'updated_us']))
    steps.push(...findSteps.all(id).map((step) => trim(toStep(step), [])))
  }
  return { format: FORMAT, runs: runs as RunIn[], steps: steps as StepIn[] }
}

export function importRuns(db: DatabaseSync, body: unknown): { runs: number; rejected: Rejected[] } {
  if ((body as { format?: unknown } | null)?.format !== FORMAT) throw new InputError('This is not a Clearun export file.')
  const { batch, rejected } = parseNative(body)
  // Time 0 means "not updated now", so an unfinished run in the file does not look as if it is still working.
  saveBatch(db, batch, 0)
  return { runs: batch.runs.length, rejected }
}

/** Runs of an experiment or an attack test are kept with it, however old they are. */
export const OLD_RUNS = 'start_us < ? and id not in (select run_id from experiment_items) and id not in (select run_id from attack_calls)'

export function deleteRuns(db: DatabaseSync, body: unknown): number {
  const { ids, before_us: before } = (body ?? {}) as { ids?: unknown; before_us?: unknown }
  const byIds = Array.isArray(ids) && ids.length > 0 && ids.every((id) => typeof id === 'string')
  const byTime = typeof before === 'number' && Number.isFinite(before)
  if (byIds === byTime) throw new InputError('Choose which runs to delete: either ids or before_us.')

  const [condition, value]: [string, SQLInputValue] = byIds
    ? ['id in (select value from json_each(?))', JSON.stringify(ids)]
    : [OLD_RUNS, before as number]
  return transaction(db, () => {
    db.prepare(`delete from step_search where rowid in (select num from steps where run_id in (select id from runs where ${condition}))`).run(value)
    for (const table of ['results', 'ratings', 'run_prompts', 'unseen', 'live_waiting', 'run_problems']) db.prepare(`delete from ${table} where run_id in (select id from runs where ${condition})`).run(value)
    db.prepare(`delete from steps where run_id in (select id from runs where ${condition})`).run(value)
    db.prepare(`delete from search where rowid in (select num from runs where ${condition})`).run(value)
    return Number(db.prepare(`delete from runs where ${condition}`).run(value).changes)
  })
}
