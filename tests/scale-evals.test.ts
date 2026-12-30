import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Check } from '../server/checks/types.ts'
import { compareExperiments } from '../server/runner/score.ts'
import { openDb, transaction } from '../server/store/db.ts'
import { getExperiment, getTestSet, judgeAccuracy, listExperiments, listTestSets, saveTestSet } from '../server/store/evals.ts'
import { listRuns } from '../server/store/read.ts'
import { overview } from '../server/store/dashboard.ts'

const EXPERIMENTS = 100
const EXAMPLES = 100
const REPEATS = 3
const CHECKS = 5

test('100 experiments with 150,000 results: every page loads in under a second', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'clearun-scale-'))
  const db = openDb(join(dir, 'clearun.db'))
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const set = saveTestSet(db, { name: 'Big', agent: 'a', examples: Array.from({ length: EXAMPLES }, (_, i) => ({ input: `Soalan ${i}`, expected: 'Boleh' })) })
  const checks: Check[] = Array.from({ length: CHECKS }, (_, i) => ({ id: `c${i}`, version: 1, name: `Check ${i}`, kind: 'contains', config: { any: ['boleh'] } }))
  const checksText = JSON.stringify(checks)
  const now = Date.now() * 1000
  transaction(db, () => {
    const addExperiment = db.prepare("insert into experiments(id, set_id, set_name, agent, version, status, repeats, parallel, timeout_s, started_us, ended_us, total) values(?, ?, 'Big', 'a', ?, 'done', ?, 1, 60, ?, ?, ?)")
    const addItem = db.prepare("insert into experiment_items(experiment_id, example_id, repeat, position, input, expected, checks, run_id, status, verdict, outcomes, ms) values(?, ?, ?, ?, ?, '\"Boleh\"', ?, ?, 'done', ?, ?, 900)")
    const addRun = db.prepare("insert into runs(id, agent, name, status, source, start_us, end_us, updated_us, input, output) values(?, 'a', 'test', 'ok', 'test', ?, ?, 0, ?, '\"Boleh\"')")
    const addResult = db.prepare("insert into results(run_id, check_id, check_version, check_name, kind, verdict, reason, judged_by, created_us) values(?, ?, 1, ?, 'contains', ?, 'Missing \"boleh\"', 'rule', ?)")
    for (let e = 0; e < EXPERIMENTS; e++) {
      addExperiment.run(`e${e}`, set.id, `1.${e}`, REPEATS, now + e, now + e, EXAMPLES * REPEATS)
      set.examples.forEach((example, position) => {
        for (let repeat = 1; repeat <= REPEATS; repeat++) {
          const run = `${e}-${position}-${repeat}`
          const verdict = (position + e) % 7 ? 'pass' : 'fail'
          const input = JSON.stringify(example.input)
          addRun.run(run, now, now, input)
          addItem.run(`e${e}`, example.id, repeat, position, input, checksText, run, verdict, JSON.stringify(checks.map((c) => ({ check_id: c.id, check_name: c.name, kind: c.kind, verdict, reason: 'Missing "boleh"', judged_by: 'rule' }))))
          for (const check of checks) addResult.run(run, check.id, check.name, verdict, now)
        }
      })
    }
  })
  const quick = <T>(name: string, work: () => T): T => {
    const started = performance.now()
    const result = work()
    const ms = Math.round(performance.now() - started)
    t.diagnostic(`${name}: ${ms} ms`)
    assert.ok(ms < 1000, `${name} took ${ms} ms`)
    return result
  }
  quick('test sets page', () => [listTestSets(db), listExperiments(db)])
  assert.equal(quick('one test set', () => [getTestSet(db, set.id), listExperiments(db, set.id)] as const)[0]!.examples.length, EXAMPLES)
  assert.equal(quick('one experiment', () => getExperiment(db, 'e1'))!.items.length, EXAMPLES * REPEATS)
  assert.equal(quick('one comparison', () => compareExperiments(getExperiment(db, 'e1')!.items, getExperiment(db, 'e2')!.items)).rows.length, EXAMPLES)
  assert.equal(quick('runs that failed a check', () => listRuns(db, { failed_check: 'any' })).runs.length, 50)
  assert.equal(quick('runs with no rating', () => listRuns(db, { review: 'unrated' })).runs.length, 50)
  quick('checks page', () => judgeAccuracy(db))
  assert.equal(quick('overview', () => overview(db, { from_us: 0, to_us: now + 1 })).total, 0)
})
