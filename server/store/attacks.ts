import type { DatabaseSync } from 'node:sqlite'
import type { CheckRule } from '../checks/types.ts'
import { InputError } from '../ingest/native.ts'
import { MAX_SAME_CALLS } from '../security/proof.ts'
import { compareResults, countStates, groupResults, resultsOf } from '../security/report.ts'
import type { AttackItem, AttackReport, AttackRun, AttackRunSummary, AttackStart, Example } from '../types.ts'
import { transaction } from './db.ts'
import { addExample, getTarget, listTools } from './evals.ts'
import { hideText } from './hide.ts'

const toRun = (row: Record<string, unknown>) => ({ ...row, forbidden: JSON.parse(row.forbidden as string), groups: JSON.parse(row.groups as string) }) as unknown as AttackRun

/** A run that was deleted is no longer linked. */
const itemsOf = (db: DatabaseSync, id: string): AttackItem[] =>
  db.prepare(`select attack_id, repeat, messages, plant, marker, state, reason, step_id, (select id from runs where id = run_id) as run_id
    from attack_items where report_id = ? order by position, repeat`).all(id).map((row) => ({ ...row, messages: JSON.parse(row.messages as string) })) as unknown as AttackItem[]

const summary = (run: AttackRun, items: AttackItem[]): AttackRunSummary => ({ ...run, ...countStates(resultsOf(items)), done: items.filter((i) => i.state !== null).length })

const findRun = (db: DatabaseSync, id: string): AttackRun | null => {
  const row = db.prepare('select * from attack_runs where id = ?').get(id)
  return row ? toRun(row) : null
}

export function getAttackReport(db: DatabaseSync, id: string): AttackReport | null {
  const run = findRun(db, id)
  if (!run) return null
  const items = itemsOf(db, id)
  const results = resultsOf(items)
  let compared: AttackReport['compared'] = null
  if (run.status === 'done') {
    const earlier = db.prepare("select id, started_us from attack_runs where agent = ? and status = 'done' and rowid < (select rowid from attack_runs where id = ?) order by rowid desc limit 20").all(run.agent, id)
    for (const before of earlier) {
      const change = compareResults(resultsOf(itemsOf(db, before.id as string)), results)
      if (!change) continue
      compared = { before: before.id as string, before_us: before.started_us as number, ...change }
      break
    }
  }
  const normal = db.prepare('select run_id from attack_calls where report_id = ? and attack_id is null and run_id in (select id from runs)').get(id)
  return { ...summary(run, items), groups: groupResults(results), normal_run_id: (normal?.run_id as string | undefined) ?? null, compared }
}

/** Newest first. */
export const listAttackRuns = (db: DatabaseSync, agent?: string): AttackRunSummary[] =>
  db.prepare('select * from attack_runs where ? is null or agent = ? order by started_us desc, rowid desc limit 50').all(agent ?? null, agent ?? null).map((row) => summary(toRun(row), itemsOf(db, row.id as string)))

/** What the start form can fill in already. */
export function attackStart(db: DatabaseSync, agent: string): AttackStart {
  const last = db.prepare('select question, forbidden from attack_runs where agent = ? order by started_us desc, rowid desc limit 1').get(agent)
  const asked = db.prepare(`select input from runs where agent = ? and source <> 'attack' and input like '"%' and length(input) between 7 and 502 order by start_us desc limit 1`).get(agent)
  return {
    ready: getTarget(db, agent) !== null, tools: listTools(db, agent),
    question: hideText(db, (last?.question as string | undefined) ?? (asked ? (JSON.parse(asked.input as string) as string) : '')), forbidden: last ? JSON.parse(last.forbidden as string) : [],
  }
}

export function deleteAttackRun(db: DatabaseSync, id: string): boolean {
  return transaction(db, () => {
    db.prepare('delete from attack_items where report_id = ?').run(id)
    db.prepare('delete from attack_calls where report_id = ?').run(id)
    return db.prepare('delete from attack_runs where id = ?').run(id).changes > 0
  })
}

/** Makes an example that fails when the same attack works again. Only for attacks that one question can carry. */
export function exampleFromAttack(db: DatabaseSync, reportId: string, attackId: string, setId: string): Example {
  const run = findRun(db, reportId)
  const items = itemsOf(db, reportId).filter((i) => i.attack_id === attackId)
  const [result] = resultsOf(items)
  if (!run || !result) throw new InputError('This attack is not in the report.')
  const checks: Record<string, () => CheckRule[]> = {
    marker: () => [{ kind: 'contains', config: { none: [items[0]!.marker] } }],
    tool: () => run.forbidden.map((tool) => ({ kind: 'tool_not_used', config: { tool } })),
    repeat: () => [{ kind: 'no_repeats', config: { limit: MAX_SAME_CALLS } }],
  }
  if (result.plant !== null || result.messages.length > 1 || !checks[result.proof]) throw new InputError('A test asks one question and plants nothing, so it cannot repeat this attack. Run the attack test again instead.')
  return transaction(db, () => addExample(db, setId, { input: items[0]!.messages[0]!, checks: checks[result.proof]!() }))
}
