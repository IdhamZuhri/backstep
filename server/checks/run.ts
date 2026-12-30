import type { DatabaseSync } from 'node:sqlite'
import type { LocalAi } from '../local-ai/ollama.ts'
import { listResults, saveResults } from '../store/evals.ts'
import { runAgain } from '../insights/again.ts'
import { getRun } from '../store/read.ts'
import type { ResultRow } from '../types.ts'
import { runJudge } from './judge.ts'
import { runRule } from './rules.ts'
import { kinds, type Check, type Outcome } from './types.ts'

/** Judges one stored run without saving. Returns null if the run no longer exists. */
export async function judgeRun(db: DatabaseSync, ai: LocalAi, runId: string, checks: Check[], expected: unknown, signal?: AbortSignal): Promise<{ check: Check; outcome: Outcome }[] | null> {
  const found = getRun(db, runId)
  if (!found) return null
  const { run, tree } = found
  const results = []
  for (const check of checks) {
    const outcome = check.kind === 'not_again' ? runAgain(check, run, tree, expected) : kinds[check.kind].by === 'rule' ? runRule(check, run, tree, expected) : await runJudge(check, run, tree, expected, ai, signal)
    results.push({ check, outcome })
  }
  return results
}

export async function checkRun(db: DatabaseSync, ai: LocalAi, runId: string, checks: Check[], expected: unknown, signal?: AbortSignal): Promise<ResultRow[]> {
  const results = await judgeRun(db, ai, runId, checks, expected, signal)
  if (!results) return []
  saveResults(db, runId, results)
  return listResults(db, runId)
}
