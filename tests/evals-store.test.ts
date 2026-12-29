import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { migrations, openDb } from '../server/store/db.ts'
import {
  addExampleFromRun, deleteExperiment, exportTestSet, getTestSet, importTestSet, listChecks, listResults, listTestSets, readRating, saveCheck,
  saveRating, saveResults, saveTestSet, setAgreement,
} from '../server/store/evals.ts'
import { getRun } from '../server/store/read.ts'
import { countOldRuns, deleteOldRuns, saveKeepDays } from '../server/store/settings.ts'
import { deleteRuns } from '../server/store/transfer.ts'
import { saveBatch } from '../server/store/write.ts'
import type { RunIn } from '../server/types.ts'

const run = (id: string, over: Partial<RunIn> = {}): RunIn => ({ id, agent: 'shop', status: 'ok', start_us: 1, end_us: 2, input: 'soalan', output: 'jawapan', ...over })
const fresh = (...runs: RunIn[]) => {
  const db = openDb(':memory:')
  saveBatch(db, { runs, steps: [] })
  return db
}
const words = (...any: string[]) => ({ kind: 'contains' as const, config: { any } })

test('old results keep the check they were judged with', () => {
  const db = fresh(run('r'))
  const first = saveCheck(db, { name: 'Greets', ...words('hai') })
  assert.equal(first.version, 1)
  saveResults(db, 'r', [{ check: first, outcome: { verdict: 'fail', reason: 'no greeting', judged_by: 'rule' } }])
  assert.equal(saveCheck(db, { id: first.id, name: 'Says hello', ...words('hai') }).version, 1)
  const second = saveCheck(db, { id: first.id, name: 'Says hello', ...words('hai', 'helo') })
  assert.equal(second.version, 2)
  const [old] = listResults(db, 'r')
  assert.deepEqual([old!.check_name, old!.check_version, old!.verdict, old!.reason, old!.agree], ['Greets', 1, 'fail', 'no greeting', null])
  assert.deepEqual(listChecks(db), [second])
  assert.throws(() => saveCheck(db, { name: 'x', kind: 'contains', config: {} }), /word/)
  assert.throws(() => saveCheck(db, { name: 'x', kind: 'rubbish' as never, config: {} }), /kind/)
  assert.throws(() => saveCheck(db, { name: ' ', ...words('a') }), /name/)
})

test('judging again replaces the result, and keeps your opinion only if the verdict is the same', () => {
  const db = fresh(run('r'))
  const check = saveCheck(db, { name: 'Facts', kind: 'facts', config: {} })
  const judge = (verdict: 'pass' | 'fail') => saveResults(db, 'r', [{ check, outcome: { verdict, reason: '', judged_by: 'ai' } }])
  judge('pass')
  setAgreement(db, 'r', check.id, false)
  judge('pass')
  assert.equal(listResults(db, 'r')[0]!.agree, false)
  judge('fail')
  assert.equal(listResults(db, 'r')[0]!.agree, null)
  assert.equal(listResults(db, 'r').length, 1)
})

test('a test set keeps its examples, and survives export and import', () => {
  const db = fresh(run('r'), run('s'))
  const check = saveCheck(db, { name: 'No errors', kind: 'no_errors', config: {} })
  const own = [{ kind: 'tool_used' as const, config: { tool: 'find_order' } }]
  const set = saveTestSet(db, { name: 'Kedai', agent: 'shop', check_ids: [check.id], examples: [{ input: 'Boleh pulangkan?', expected: 'Boleh', tags: ['ms'], checks: own }, { input: { q: 1 } }] })
  assert.deepEqual(set.examples.map((e) => [e.input, e.expected, e.tags, e.checks]), [['Boleh pulangkan?', 'Boleh', ['ms'], own], [{ q: 1 }, null, [], []]])
  assert.equal(addExampleFromRun(db, set.id, 'r').expected, 'jawapan')
  saveRating(db, { run_id: 's', thumb: 'down', note: '', corrected: 'betul' })
  assert.equal(addExampleFromRun(db, set.id, 's').expected, 'betul')

  const again = getTestSet(db, set.id)!
  assert.equal(again.examples.length, 4)
  const kept = saveTestSet(db, { ...again, examples: again.examples.slice(1) })
  assert.deepEqual(kept.examples.map((e) => e.id), again.examples.slice(1).map((e) => e.id))
  assert.deepEqual(listTestSets(db).map((s) => [s.name, s.agent, s.example_count]), [['Kedai', 'shop', 3]])

  const file = JSON.parse(JSON.stringify(exportTestSet(db, set.id)))
  const other = openDb(':memory:')
  const copy = importTestSet(other, { ...file, targets: [{ agent: 'shop', command: 'calc' }], command: 'calc', set: { ...file.set, command: 'calc' } })
  assert.deepEqual(copy.examples.map(({ id: _id, ...e }) => e), kept.examples.map(({ id: _id, ...e }) => e))
  assert.deepEqual(listChecks(other).map((c) => [c.name, c.kind]), [['No errors', 'no_errors']])
  assert.equal(other.prepare('select count(*) as n from targets').get()!.n, 0)
  importTestSet(other, file)
  assert.equal(listChecks(other).length, 1, 'the same check is not added twice')
  assert.throws(() => importTestSet(other, { format: 'clearun/1' }), /test set/)
  assert.throws(() => importTestSet(other, { ...file, checks: [{ name: 'x', kind: 'nope', config: {} }] }), /kind/)
  assert.throws(() => importTestSet(other, { ...file, set: null }), /name/)
})

test('deleting a run deletes your judgement of it', () => {
  const db = fresh(run('r'))
  const check = saveCheck(db, { name: 'No errors', kind: 'no_errors', config: {} })
  saveResults(db, 'r', [{ check, outcome: { verdict: 'pass', reason: '', judged_by: 'rule' } }])
  saveRating(db, { run_id: 'r', thumb: 'up', note: 'ok', corrected: '' })
  assert.equal(readRating(db, 'r')!.thumb, 'up')
  deleteRuns(db, { ids: ['r'] })
  assert.deepEqual([listResults(db, 'r'), readRating(db, 'r')], [[], null])
  assert.throws(() => saveRating(db, { run_id: 'r', thumb: 'up', note: '', corrected: '' }), /run/i)
})

test('automatic deletion keeps the runs of an experiment until it is deleted', () => {
  const db = fresh(run('old'), run('used', { source: 'test' }))
  db.exec(`insert into experiments(id, set_id, set_name, agent, status, repeats, parallel, timeout_s, started_us, total) values('e', 's', 'S', 'shop', 'done', 1, 1, 120, 1, 1);
    insert into experiment_items(experiment_id, example_id, repeat, position, input, checks, run_id, status) values('e', 'x', 1, 0, '1', '[]', 'used', 'done')`)
  assert.equal(countOldRuns(db, 1), 1)
  saveKeepDays(db, 1)
  assert.equal(deleteOldRuns(db), 1)
  assert.ok(getRun(db, 'used'))
  assert.equal(deleteExperiment(db, 'e'), true)
  assert.equal(deleteOldRuns(db), 1)
  assert.equal(db.prepare('select count(*) as n from experiment_items').get()!.n, 0)
})

test('data from stage 1 opens after the upgrade', () => {
  const root = mkdtempSync(join(tmpdir(), 'clearun evals '))
  const path = join(root, 'v3.db')
  const old = new DatabaseSync(path)
  for (const sql of migrations.slice(0, 3)) old.exec(sql)
  old.exec("pragma user_version = 3; insert into runs(id, agent, name, status, start_us, updated_us) values('r', 'a', 'n', 'ok', 1, 1)")
  old.close()
  const db = openDb(path)
  assert.equal(getRun(db, 'r')!.run.agent, 'a')
  assert.deepEqual(listTestSets(db), [])
  db.close()
  rmSync(root, { recursive: true })
})
