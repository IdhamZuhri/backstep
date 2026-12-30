import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkAlerts } from '../server/insights/alerts.ts'
import { saveRule } from '../server/store/alerts.ts'
import { openDb } from '../server/store/db.ts'

test('100,000 runs with 300,000 steps: one look at 10 alert rules is quick', (t) => {
  const db = openDb(':memory:')
  const now = Date.now() * 1000
  db.exec(`begin;
    with recursive n(i) as (select 0 union all select i + 1 from n where i < 99999)
    insert into runs(id, agent, name, status, source, start_us, end_us, cost, updated_us)
      select 'r' || i, 'shop' || (i % 3), 'answer', iif(i % 5, 'ok', 'error'), 'live', ${now} - i * 6000000, ${now} - i * 6000000 + 2000000, 0.01, 0 from n;
    insert into steps(id, run_id, name, type, status, start_us, end_us) select s.id, runs.id, 'find', s.type, 'ok', start_us, end_us from runs, (select 'a' as id, 'tool' as type union select 'b', 'model' union select 'c', 'search') s;
    commit`)
  const week = { agent: null, bound: 1, minutes: 10_080 }
  for (const metric of ['success', 'failed_check', 'slow', 'cost', 'tool_errors'] as const) {
    saveRule(db, { ...week, metric })
    saveRule(db, { ...week, metric, agent: 'shop1' })
  }
  const started = performance.now()
  checkAlerts(db, now)
  const ms = Math.round(performance.now() - started)
  t.diagnostic(`${ms} ms`)
  assert.ok(ms < 1000, `${ms} ms`)
})
