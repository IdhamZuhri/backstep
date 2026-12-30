import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openDb } from '../server/store/db.ts'
import { getRun, listAgents, listRuns } from '../server/store/read.ts'
import { overview } from '../server/store/dashboard.ts'
import { saveBatch } from '../server/store/write.ts'
import type { RunIn, StepIn } from '../server/types.ts'

const RUNS = 5000
const STEPS = 20

test('5,000 runs with 100,000 steps: every page loads in under a second', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'clearun-scale-'))
  const db = openDb(join(dir, 'clearun.db'))
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const now = Date.now() * 1000
  for (let at = 0; at < RUNS; at += 500) {
    const runs: RunIn[] = []
    const steps: StepIn[] = []
    for (let r = at; r < at + 500; r++) {
      const id = `run-${r}`
      const start_us = now - r * 100_000_000
      runs.push({ id, agent: `agent-${r % 4}`, version: `1.${r % 3}`, name: 'answer', status: r % 9 ? 'ok' : 'error', start_us, end_us: start_us + 2_000_000, input: `Where is order ${r}?`, output: 'It is on the way.' } as RunIn)
      for (let s = 0; s < STEPS; s++) {
        steps.push({
          id: `s${s}`, run_id: id, parent_id: s ? `s${Math.floor((s - 1) / 3)}` : null, name: s % 2 ? 'chat' : 'find_order', type: s % 2 ? 'model' : 'tool', status: 'ok',
          start_us: start_us + s * 1000, end_us: start_us + s * 1000 + 900, input: `Question ${s} about order ${r}`, output: 'The parcel left the warehouse this morning. '.repeat(5),
          tokens_in: 100, tokens_out: 20,
        } as StepIn)
      }
    }
    saveBatch(db, { runs, steps })
  }
  assert.equal((db.prepare('select count(*) as n from steps').get() as { n: number }).n, RUNS * STEPS)

  const quick = <T>(name: string, work: () => T): T => {
    const started = performance.now()
    const result = work()
    const ms = Math.round(performance.now() - started)
    t.diagnostic(`${name}: ${ms} ms`)
    assert.ok(ms < 1000, `${name} took ${ms} ms`)
    return result
  }
  assert.equal(quick('run list', () => listRuns(db, {})).runs.length, 50)
  assert.equal(quick('slowest runs of one agent', () => listRuns(db, { agent: 'agent-1', sort: 'slowest' })).runs.length, 50)
  assert.equal(quick('search for one run', () => listRuns(db, { q: 'order 4321' })).runs.length, 1)
  assert.equal(quick('search that matches everything', () => listRuns(db, { q: 'way' })).runs.length, 50)
  assert.equal(quick('search inside steps, in every run', () => listRuns(db, { q: 'warehouse morning' })).runs.length, 50)
  assert.equal(quick('search inside steps, in one run', () => listRuns(db, { q: 'about 4321' })).runs.length, 1)
  assert.equal(quick('search with Chinese text', () => listRuns(db, { q: '订单' })).runs.length, 0)
  assert.equal(quick('overview', () => overview(db, { from_us: 0, to_us: now + 1 })).total, RUNS)
  assert.equal(quick('agents', () => listAgents(db)).length, 4)
  assert.equal(quick('one run', () => getRun(db, 'run-4321'))!.run.step_count, STEPS)
})
