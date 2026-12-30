import type { DatabaseSync } from 'node:sqlite'
import type { CheckRule } from '../checks/types.ts'
import { sorted } from '../checks/rules.ts'
import { InputError } from '../ingest/native.ts'
import { transaction } from '../store/db.ts'
import { getCheck, getTarget, getTestSet, readRating, saveTestSet } from '../store/evals.ts'
import { addRetest, isRetestOpen, readKey, retestSet } from '../store/problems.ts'
import { getRun } from '../store/read.ts'
import type { Example } from '../types.ts'
import type { Runner } from './experiment.ts'

const QUESTIONS = 10
const TRIES = 3
const ALONE = 'asked without its earlier messages'

type NewExample = Partial<Example> & { input: unknown }

/** Asks the failing questions of a problem again, in a test set of its own. */
export function retest(db: DatabaseSync, runner: Runner, problemId: string, { version, prompt }: { version?: string | null; prompt?: string | null } = {}): { experiment_id: string } {
  const problem = readKey(db, problemId)
  if (!problem) throw new InputError('This problem no longer exists.')
  const { agent, kind, title, signature } = problem
  if (!getTarget(db, agent)) throw new InputError(`Tell Clearun how to reach ${agent} first.`)
  if (isRetestOpen(db, problemId)) throw new InputError('This problem is already being tested.')

  const check = kind === 'check' ? getCheck(db, signature.slice('check|'.length)) : null
  const rules = (corrected: boolean): CheckRule[] => [
    { kind: 'not_again', config: { signature, title } }, ...(check ? [{ kind: check.kind, config: check.config }] : []),
    ...(kind === 'rating' && corrected ? [{ kind: 'same_meaning' as const, config: {} }] : []),
  ]
  const set = transaction(db, () => {
    const old = getTestSet(db, retestSet(db, problemId) ?? '')
    const key = (input: unknown) => JSON.stringify(sorted(input))
    const examples = new Map<string, NewExample>(old?.examples.map((e) => [key(e.input), e]))
    // Newest first, but not without end: one problem can have very many runs.
    for (const row of db.prepare('select run_id from run_problems where problem_id = ? order by start_us desc limit 500').all(problemId)) {
      const id = row.run_id as string
      const run = getRun(db, id)?.run
      if (!run || run.input === null || run.input === '') continue
      const corrected = readRating(db, id)?.corrected || null
      const known = examples.get(key(run.input))
      if (known) known.expected ??= corrected
      else if (examples.size < QUESTIONS) {
        const later = run.conversation_id !== null && db.prepare('select 1 from runs where conversation_id = ? and agent = ? and start_us < ?').get(run.conversation_id, agent, run.start_us)
        examples.set(key(run.input), { input: run.input, expected: corrected, tags: later ? [ALONE] : [] })
      }
    }
    if (!examples.size) throw new InputError('None of these runs has a question that can be asked again.')
    return saveTestSet(db, {
      ...(old ? { id: old.id } : {}), name: `Problem: ${title}`.slice(0, 200), agent, check_ids: [],
      examples: [...examples.values()].map((e) => ({ ...e, checks: rules(e.expected !== null && e.expected !== undefined) })),
    })
  })
  const alone = set.examples.filter((e) => e.tags.includes(ALONE)).length
  const note = alone ? `${alone} question${alone === 1 ? ' was' : 's were'} asked without its earlier messages, so the agent may behave differently.` : ''
  const id = runner.start({ set_id: set.id, repeats: TRIES, version: version ?? null, prompt: prompt ?? null, note })
  addRetest(db, id, problemId, set.id)
  return { experiment_id: id }
}
