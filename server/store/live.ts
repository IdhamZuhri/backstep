import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { Check, CheckKind } from '../checks/types.ts'
import { InputError } from '../ingest/native.ts'
import type { LiveCheck } from '../types.ts'
import { transaction } from './db.ts'
import { getCheck } from './evals.ts'
import { INTERRUPTED_AFTER_US } from './read.ts'

/** Real runs have no expected answer to compare with. */
const needsExpected: CheckKind[] = ['equals', 'same_meaning']
const MOST_WAITING = 50

export const listLiveChecks = (db: DatabaseSync, agent?: string): LiveCheck[] =>
  db.prepare(`select l.agent, l.check_id, c.name as check_name, l.percent, l.since_us, l.skipped from live_checks l join checks c on c.id = l.check_id
    where l.agent = coalesce(?, l.agent) order by l.agent, l.since_us`).all(agent ?? null).map((row) => ({ ...row })) as unknown as LiveCheck[]

export function saveLiveCheck(db: DatabaseSync, body: { agent: string; check_id: string; percent: number }): void {
  const { agent, check_id: checkId, percent } = (body ?? {}) as Record<string, unknown>
  if (typeof agent !== 'string' || !agent.trim() || agent.length > 200) throw new InputError('Choose an agent.')
  if (typeof percent !== 'number' || !Number.isInteger(percent) || percent < 1 || percent > 100) throw new InputError('The percentage must be a whole number from 1 to 100.')
  const check = getCheck(db, String(checkId))
  if (!check || db.prepare('select archived from checks where id = ?').get(check.id)!.archived) throw new InputError('This check no longer exists.')
  if (needsExpected.includes(check.kind)) throw new InputError('This check needs an expected answer, and real runs do not have one. Use it in a test set.')
  db.prepare(`insert into live_checks(agent, check_id, percent, since_us) values(?, ?, ?, ?)
    on conflict(agent, check_id) do update set percent = excluded.percent`).run(agent, check.id, percent, Date.now() * 1000)
}

export function deleteLiveCheck(db: DatabaseSync, agent: string, checkId: string): boolean {
  return transaction(db, () => {
    db.prepare('delete from live_waiting where check_id = ? and run_id in (select id from runs where agent = ?)').run(checkId, agent)
    return db.prepare('delete from live_checks where agent = ? and check_id = ?').run(agent, checkId).changes > 0
  })
}

/** Worked out from the id, so the answer is the same after a restart. */
export const isPicked = (runId: string, percent: number): boolean => createHash('sha256').update(runId).digest().readUInt32BE(0) % 100 < percent

/** The checks that a run should get by itself. */
export const checksFor = (db: DatabaseSync, run: { id: string; agent: string; start_us: number }): Check[] =>
  listLiveChecks(db, run.agent).filter((live) => live.since_us <= run.start_us && isPicked(run.id, live.percent)).map((live) => getCheck(db, live.check_id)!)

// --- What the worker still has to do ---

/** Runs that are complete: finished and quiet for a moment, or without a sign of life. Newest first. */
export const readyRuns = (db: DatabaseSync, nowUs: number, quietUs: number, most: number): string[] =>
  db.prepare(`select r.id from unseen u join runs r on r.id = u.run_id
    where r.updated_us <= iif(r.status = 'running', ?, ?) order by u.num desc limit ?`).all(nowUs - INTERRUPTED_AFTER_US, nowUs - quietUs, most).map((row) => row.id as string)

export const markSeen = (db: DatabaseSync, runId: string) => void db.prepare('delete from unseen where run_id = ?').run(runId)

export const isJudged = (db: DatabaseSync, runId: string, checkId: string, updatedUs: number): boolean =>
  db.prepare('select 1 from results where run_id = ? and check_id = ? and created_us >= ?').get(runId, checkId, updatedUs) !== undefined

export const addWaiting = (db: DatabaseSync, runId: string, checkId: string) => void db.prepare('insert or ignore into live_waiting(run_id, check_id) values(?, ?)').run(runId, checkId)
export const dropWaiting = (db: DatabaseSync, runId: string, checkId: string) => void db.prepare('delete from live_waiting where run_id = ? and check_id = ?').run(runId, checkId)
export const countWaiting = (db: DatabaseSync) => db.prepare('select count(distinct run_id) as n from live_waiting').get()!.n as number
export const nextWaiting = (db: DatabaseSync) =>
  db.prepare('select w.run_id, w.check_id, r.updated_us from live_waiting w left join runs r on r.id = w.run_id order by r.start_us desc limit 1').get() as { run_id: string; check_id: string; updated_us: number | null } | undefined

/** The local AI is slow. Older runs are left out, instead of falling further and further behind. */
export function trimWaiting(db: DatabaseSync): void {
  if (countWaiting(db) <= MOST_WAITING) return
  transaction(db, () => {
    const old = `run_id not in (select w.run_id from live_waiting w join runs r on r.id = w.run_id group by w.run_id order by r.start_us desc limit ${MOST_WAITING})`
    db.exec(`update live_checks set skipped = skipped + (select count(*) from live_waiting w join runs r on r.id = w.run_id where w.check_id = live_checks.check_id and r.agent = live_checks.agent and w.${old});
      delete from live_waiting where ${old}`)
  })
}
