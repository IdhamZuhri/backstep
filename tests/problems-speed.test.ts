import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createWorker } from '../server/insights/worker.ts'
import type { LocalAi } from '../server/local-ai/ollama.ts'
import { openDb } from '../server/store/db.ts'
import { getProblem, listProblems } from '../server/store/problems.ts'

test('100,000 runs in 40 problems: the pages are quick, and the first grouping leaves room for them', async (t) => {
  const db = openDb(':memory:')
  db.exec(`begin;
    with recursive n(i) as (select 0 union all select i + 1 from n where i < 99999)
    insert into runs(id, agent, name, version, status, source, start_us, end_us, input, error, updated_us)
      select 'r' || i, 'shop', 'answer', '1.' || (i / 20000), 'error', 'live', i * 1000000, i * 1000000 + 5, '"Soalan ' || (i % 500) || '"', 'Error ' || char(65 + i % 40) || 'x', 0 from n;
    commit`)
  const worker = createWorker({ db, ai: {} as LocalAi })
  let longest = 0
  let last = performance.now()
  const beat = setInterval(() => { longest = Math.max(longest, performance.now() - last); last = performance.now() }, 5)
  worker.start()
  await new Promise((done) => setTimeout(done, 3000))
  await worker.stop()
  clearInterval(beat)
  const done = 100_000 - (db.prepare('select count(*) as n from unseen').get()!.n as number)
  t.diagnostic(`${done} runs grouped in 3 seconds, longest pause ${Math.round(longest)} ms`)
  assert.ok(done > 2000 && longest < 400, `${done} runs, ${longest} ms`)

  db.exec(`delete from run_problems; delete from problems;
    insert into problems(id, agent, signature, kind, title) select distinct 'p' || (num % 40), 'shop', num % 40, 'run_error', 'T' from runs;
    insert into run_problems(problem_id, start_us, run_id, version, detail) select 'p' || (num % 40), start_us, id, version, 'd' from runs`)
  for (const [name, work] of [['list', () => listProblems(db, {})], ['one', () => getProblem(db, 'p1')]] as const) {
    const started = performance.now()
    assert.ok(work())
    const ms = Math.round(performance.now() - started)
    t.diagnostic(`${name}: ${ms} ms`)
    assert.ok(ms < 1000, `${name} ${ms} ms`)
  }
})
