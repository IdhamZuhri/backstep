import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { InputError } from '../ingest/native.ts'
import { metrics, periods, sentenceOf } from '../insights/sentence.ts'
import type { Alert, AlertRule, Metric } from '../types.ts'
import { transaction } from './db.ts'

const now = () => Date.now() * 1000

export const listRules = (db: DatabaseSync): AlertRule[] =>
  db.prepare('select a.*, c.name as check_name from alert_rules a left join checks c on c.id = a.check_id order by a.rowid').all().map((row) => {
    const { check_name: name, ...rule } = row as unknown as AlertRule & { check_name: string | null }
    return { ...rule, active: Boolean(rule.active), sentence: sentenceOf(rule, name) }
  })

export function saveRule(db: DatabaseSync, body: Partial<AlertRule>): AlertRule {
  const given = (body ?? {}) as Record<string, unknown>
  const { id, agent = null, metric, active = true } = given
  if (typeof metric !== 'string' || !Object.hasOwn(metrics, metric)) throw new InputError(`metric must be one of: ${Object.keys(metrics).join(', ')}.`)
  if (agent !== null && (typeof agent !== 'string' || !agent || agent.length > 200)) throw new InputError('The agent must be a name, or null for all agents.')
  if (typeof active !== 'boolean') throw new InputError('active must be true or false.')
  const { unit } = metrics[metric as Metric]
  // A new problem needs no limit, no period and no number of runs.
  const { bound, minutes, min_runs: minRuns = metric === 'cost' ? 1 : 5 } = unit ? given : { bound: 0, minutes: 60, min_runs: 1 }
  if (unit && (typeof bound !== 'number' || !Number.isFinite(bound) || bound <= 0 || bound > (unit === '%' ? 100 : 1_000_000))) throw new InputError(`The limit must be a number above 0${unit === '%' ? ', up to 100' : ''}.`)
  if (!periods.some(([m]) => m === minutes)) throw new InputError(`The period must be one of these numbers of minutes: ${periods.map(([m]) => m).join(', ')}.`)
  if (typeof minRuns !== 'number' || !Number.isInteger(minRuns) || minRuns < 1 || minRuns > 10_000) throw new InputError('The least number of runs must be a whole number from 1 to 10000.')
  const checkId = metric === 'failed_check' && given.check_id ? String(given.check_id) : null
  if (checkId && !db.prepare('select 1 from checks where id = ? and archived = 0').get(checkId)) throw new InputError('This check no longer exists.')
  const row = { id: id === undefined ? randomUUID() : String(id), agent, metric, check_id: checkId, bound, minutes, min_runs: minRuns, active: Number(active), created_us: now() } as Record<string, string | number | null>
  return transaction(db, () => {
    if (id !== undefined) {
      if (!db.prepare('select 1 from alert_rules where id = ?').get(String(id))) throw new InputError('This rule no longer exists.')
      endAll(db, String(id))
    }
    db.prepare(`insert into alert_rules(id, agent, metric, check_id, bound, minutes, min_runs, active, created_us) values(:id, :agent, :metric, :check_id, :bound, :minutes, :min_runs, :active, :created_us)
      on conflict(id) do update set agent = excluded.agent, metric = excluded.metric, check_id = excluded.check_id, bound = excluded.bound, minutes = excluded.minutes,
        min_runs = excluded.min_runs, active = excluded.active, created_us = excluded.created_us`).run(row)
    return listRules(db).find((rule) => rule.id === row.id)!
  })
}

const endAll = (db: DatabaseSync, ruleId: string) => void db.prepare('update alerts set ended_us = ? where rule_id = ? and ended_us is null').run(now(), ruleId)

/** Its earlier alerts stay in the list. */
export const deleteRule = (db: DatabaseSync, id: string): boolean =>
  transaction(db, () => {
    endAll(db, id)
    return db.prepare('delete from alert_rules where id = ?').run(id).changes > 0
  })

// --- Alerts ---

const columns = 'a.id, a.rule_id, a.sentence, a.value, a.runs, a.started_us, a.ended_us, a.seen, a.problem_id'
const toAlert = (row: object) => { const alert = { ...row } as unknown as Alert; return { ...alert, seen: Boolean(alert.seen) } }

export const listAlerts = (db: DatabaseSync): Alert[] =>
  db.prepare(`select ${columns}, p.title as problem_title from alerts a left join problems p on p.id = a.problem_id order by a.started_us desc, a.rowid desc limit 100`).all().map(toAlert)

/** What you have not seen yet. Also shown in notifications, so without any text of a run. */
export const news = (db: DatabaseSync): Omit<Alert, 'problem_title'>[] =>
  db.prepare(`select ${columns} from alerts a where a.seen = 0 order by a.started_us desc, a.rowid desc limit 20`).all().map(toAlert)

export const markAlertsSeen = (db: DatabaseSync) => void db.prepare('update alerts set seen = 1 where seen = 0').run()

export const openAlert = (db: DatabaseSync, ruleId: string): string | null => (db.prepare('select id from alerts where rule_id = ? and ended_us is null').get(ruleId)?.id as string | undefined) ?? null

export const startAlert = (db: DatabaseSync, rule: AlertRule, sentence: string, { value, runs }: { value: number; runs: number }, nowUs: number, problemId: string | null = null) =>
  void db.prepare('insert into alerts(id, rule_id, sentence, value, runs, started_us, problem_id) values(?, ?, ?, ?, ?, ?, ?)').run(randomUUID(), rule.id, sentence, value, runs, nowUs, problemId)
export const updateAlert = (db: DatabaseSync, id: string, { value, runs }: { value: number; runs: number }) => void db.prepare('update alerts set value = ?, runs = ? where id = ?').run(value, runs, id)
export const endAlert = (db: DatabaseSync, id: string, nowUs: number) => void db.prepare('update alerts set ended_us = ? where id = ?').run(nowUs, id)

/** One alert for each problem that began, or came back, after the rule was made. It ends when the problem is no longer open. */
export function findNewProblems(db: DatabaseSync, rule: AlertRule, nowUs: number): void {
  transaction(db, () => {
    db.prepare("update alerts set ended_us = ? where rule_id = ? and ended_us is null and problem_id not in (select id from problems where state = 'open' and exists(select 1 from run_problems where problem_id = problems.id))").run(nowUs, rule.id)
    const fresh = db.prepare(`select id from (
        select id, max(coalesce(back_us, 0), coalesce(began_us, 0)) as at_us from problems where state = 'open' and exists(select 1 from run_problems where problem_id = problems.id) and agent = coalesce(:agent, agent)) p
      where at_us >= :since and not exists(select 1 from alerts where rule_id = :rule and problem_id = p.id and (ended_us is null or started_us >= p.at_us))`).all({ agent: rule.agent, since: rule.created_us, rule: rule.id })
    for (const { id } of fresh) startAlert(db, rule, rule.sentence, { value: 1, runs: 1 }, nowUs, id as string)
  })
}
