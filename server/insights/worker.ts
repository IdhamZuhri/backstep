import { setImmediate, setTimeout as sleep } from 'node:timers/promises'
import type { DatabaseSync } from 'node:sqlite'
import { judgeRun } from '../checks/run.ts'
import { runRule } from '../checks/rules.ts'
import { kinds } from '../checks/types.ts'
import type { LocalAi } from '../local-ai/ollama.ts'
import { transaction } from '../store/db.ts'
import { getCheck, listResults, lookAgain, readRating, saveResults } from '../store/evals.ts'
import { addWaiting, checksFor, dropWaiting, isJudged, markSeen, nextWaiting, readyRuns, trimWaiting } from '../store/live.ts'
import { recordProblems } from '../store/problems.ts'
import { getRun } from '../store/read.ts'
import { checkAlerts } from './alerts.ts'
import { findProblems } from './find.ts'

/** Pages must stay quick, so the worker gives way after this time. */
const TURN_MS = 60
const REST_MS = 15
const BATCH = 50
const ALERTS_EVERY_MS = 30_000

export interface Worker {
  start(): void
  /** Waits until nothing is being written any more. */
  stop(): Promise<void>
  /** Does everything that can be done now. */
  round(): Promise<void>
}

export interface WorkerDeps {
  db: DatabaseSync
  ai: LocalAi
  everyMs?: number
  /** A finished run is left alone until nothing arrived for this long, because steps can come late. */
  quietMs?: number
  now?: () => number
}

/** Looks at each new run once, in the background. What is left to do is in the database, so nothing is lost when Clearun stops. */
export function createWorker({ db, ai, everyMs = 2000, quietMs = 3000, now = () => Date.now() * 1000 }: WorkerDeps): Worker {
  const stopper = new AbortController()
  const { signal } = stopper
  const patient: LocalAi = { ...ai, ask: (request, stop) => ai.ask({ ...request, background: true }, stop) }
  let timer: NodeJS.Timeout | undefined
  let looking: Promise<void> | null = null
  let judging: Promise<void> | null = null

  function lookAt(id: string): void {
    const found = getRun(db, id, now())
    if (!found) return
    const { run, tree } = found
    // A failed run is already a failure, so checking its missing answer would only say it twice.
    if (run.status === 'ok') {
      const due = checksFor(db, run).filter((check) => !isJudged(db, id, check.id, run.updated_us))
      saveResults(db, id, due.filter((check) => kinds[check.kind].by === 'rule').map((check) => ({ check, outcome: runRule(check, run, tree, null) })))
      for (const check of due) if (kinds[check.kind].by === 'ai') addWaiting(db, id, check.id)
    }
    recordProblems(db, run, findProblems(run, tree, listResults(db, id), readRating(db, id)?.thumb ?? null))
  }

  async function lookAtAll(): Promise<void> {
    for (;;) {
      const ids = readyRuns(db, now(), quietMs * 1000, BATCH)
      if (!ids.length) return
      let turn = performance.now()
      for (const id of ids) {
        if (signal.aborted) return
        try {
          transaction(db, () => lookAt(id))
        } catch (error) {
          console.error(`Could not look at the run ${id}.`, error)
        }
        // Also after a problem, because it would only fail again.
        markSeen(db, id)
        if (performance.now() - turn > TURN_MS) {
          await sleep(REST_MS)
          turn = performance.now()
        }
      }
      trimWaiting(db)
      await setImmediate()
    }
  }

  async function judgeAll(): Promise<void> {
    for (;;) {
      const next = nextWaiting(db)
      if (!next || signal.aborted) return
      const check = getCheck(db, next.check_id)
      try {
        const results = check && next.updated_us !== null ? await judgeRun(db, patient, next.run_id, [check], null, signal) : null
        if (signal.aborted) return
        // A run that changed meanwhile is looked at again, so this result would be about an old answer.
        const same = db.prepare('select 1 from runs where id = ? and updated_us = ?').get(next.run_id, next.updated_us)
        if (results && same) saveResults(db, next.run_id, results)
        else if (results) lookAgain(db, next.run_id)
      } catch (error) {
        if (signal.aborted) return
        console.error(`Could not check the run ${next.run_id}.`, error)
      }
      dropWaiting(db, next.run_id, next.check_id)
      // Lets other work in, also when an answer comes at once.
      await setImmediate()
    }
  }

  const look = () => (looking ??= lookAtAll().finally(() => (looking = null)))
  const judge = () => (judging ??= judgeAll().finally(() => (judging = null)))
  const report = (error: unknown) => signal.aborted || console.error('The worker had a problem. It will try again.', error)

  return {
    start() {
      let measured = 0
      const measure = () => {
        if (measured && performance.now() - measured < ALERTS_EVERY_MS) return
        measured = performance.now()
        checkAlerts(db, now())
      }
      const tick = () => {
        look().then(() => {
          void judge().catch(report)
          measure()
        }).catch(report).finally(() => {
          if (!signal.aborted) (timer = setTimeout(tick, everyMs)).unref()
        })
      }
      tick()
    },
    async stop() {
      stopper.abort()
      clearTimeout(timer)
      await Promise.allSettled([looking, judging])
    },
    async round() {
      await look()
      await judge()
      await look()
      checkAlerts(db, now())
    },
  }
}
