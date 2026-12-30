import type { DatabaseSync } from 'node:sqlite'
import { endAlert, findNewProblems, listRules, openAlert, startAlert, updateAlert } from '../store/alerts.ts'
import { percentile } from '../store/dashboard.ts'
import { transaction } from '../store/db.ts'
import { Where } from '../store/read.ts'
import type { AlertRule } from '../types.ts'
import { metrics, numberOf } from './sentence.ts'

export interface Measured {
  value: number
  runs: number
  /** Runs without a known price, for cost. */
  unknown?: number
}

type Rule = Pick<AlertRule, 'agent' | 'metric' | 'check_id' | 'minutes' | 'min_runs'>

/** The number that a rule is about, or null when there are too few runs to say anything. */
export function measure(db: DatabaseSync, rule: Rule, nowUs: number): Measured | null {
  const where = new Where().add("source = 'live'").add('start_us > ?', nowUs - rule.minutes * 60_000_000).add('start_us <= ?', nowUs).add('agent = ?', rule.agent ?? undefined)
  const one = (sql: string, ...more: string[]) => db.prepare(sql).get(...more, ...where.values) as Record<string, number | null>
  const share = (part: number | null, whole: number | null, runs: number | null) => (runs! < rule.min_runs || !whole ? null : { value: (part! / whole) * 100, runs: runs! })
  switch (rule.metric) {
    case 'success': {
      const { ok, runs } = one(`select sum(status = 'ok') as ok, count(*) as runs from runs ${where} and status in ('ok', 'error')`)
      return share(ok!, runs!, runs!)
    }
    case 'failed_check': {
      const { failed, runs } = one(`select sum(failed) as failed, count(failed) as runs from (
        select (select max(verdict = 'fail') from results where run_id = runs.id and verdict in ('pass', 'fail') ${rule.check_id ? 'and check_id = ?' : ''}) as failed from runs ${where})`, ...(rule.check_id ? [rule.check_id] : []))
      return share(failed!, runs!, runs!)
    }
    case 'tool_errors': {
      const { errors, calls, runs } = one(`select sum(s.status = 'error') as errors, count(*) as calls, count(distinct s.run_id) as runs
        from (select id from runs ${where}) r cross join steps s on s.run_id = r.id where s.type in ('tool', 'search')`)
      return share(errors!, calls!, runs!)
    }
    case 'slow': {
      const times = db.prepare(`select max(0, end_us - start_us) / 1000000.0 as s from runs ${where} and end_us is not null and status in ('ok', 'error') order by s`).all(...where.values).map((row) => row.s as number)
      return times.length < rule.min_runs ? null : { value: percentile(times, 0.95)!, runs: times.length }
    }
    case 'cost': {
      const { cost, runs, unknown } = one(`select sum(cost) as cost, count(*) as runs, sum(cost is null and (tokens_in > 0 or tokens_out > 0)) as unknown from runs ${where}`)
      return cost === null || runs! < rule.min_runs ? null : { value: cost!, runs: runs!, ...(unknown ? { unknown } : {}) }
    }
    case 'new_problem':
      return null
  }
}

/** Starts and ends alerts. While one is open, only its number changes. */
export function checkAlerts(db: DatabaseSync, nowUs: number): void {
  for (const rule of listRules(db)) {
    if (!rule.active) continue
    if (rule.metric === 'new_problem') {
      findNewProblems(db, rule, nowUs)
      continue
    }
    const found = measure(db, rule, nowUs)
    if (!found) continue
    transaction(db, () => {
      const open = openAlert(db, rule.id)
      const isBad = metrics[rule.metric].bad === 'low' ? found.value < rule.bound : found.value > rule.bound
      if (isBad && open) updateAlert(db, open, found)
      else if (isBad) startAlert(db, rule, `${rule.sentence}: ${numberOf(rule.metric, found.value, found.runs, found.unknown)}`, found, nowUs)
      else if (open) endAlert(db, open, nowUs)
    })
  }
}
