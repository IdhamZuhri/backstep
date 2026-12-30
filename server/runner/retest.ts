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
const MOST_LETTERS = 900_000
const ALONE = 'asked without its earlier messages'
const HIDDEN = 'private data is hidden in it'
const hiddenMark = /\[hidden: (?:email|phone|mykad|card|key)\]/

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
    const examples = new Map<string, NewExample>()
    for (const e of old?.examples ?? []) {
      // Its run is still there, but no longer has this problem: for example, you marked the answer as right after all.
      const { other, same } = db.prepare(`select count(*) as other, count(p.run_id) as same from runs r left join run_problems p on p.run_id = r.id and p.problem_id = ?
        where r.agent = ? and r.source = 'live' and r.input = ?`).get(problemId, agent, JSON.stringify(e.input)) as { other: number; same: number }
      if (!other || same) examples.set(key(e.input), e)
    }
    const corrections = new Set<string>()
    // Newest first, but not without end: one problem can have very many runs.
    for (const row of db.prepare('select run_id from run_problems where problem_id = ? order by start_us desc limit 500').all(problemId)) {
      const id = row.run_id as string
      const run = getRun(db, id)?.run
      if (!run || run.input === null || run.input === '' || JSON.stringify(run.input).length > MOST_LETTERS) continue
      const corrected = readRating(db, id)?.corrected || null
      const known = examples.get(key(run.input))
      if (known) {
        // The newest run comes first, so its correction counts.
        if (corrected && !corrections.has(key(run.input))) known.expected = corrected
      }
      else if (examples.size < QUESTIONS) {
        const later = run.conversation_id !== null && db.prepare('select 1 from runs where conversation_id = ? and agent = ? and start_us < ?').get(run.conversation_id, agent, run.start_us)
        examples.set(key(run.input), { input: run.input, expected: corrected, tags: [...(later ? [ALONE] : []), ...(hiddenMark.test(JSON.stringify(run.input)) ? [HIDDEN] : [])] })
      }
      if (corrected) corrections.add(key(run.input))
    }
    if (!examples.size) throw new InputError('None of these runs has a question that can be asked again.')
    return saveTestSet(db, {
      ...(old ? { id: old.id } : {}), name: `Problem: ${title}`.slice(0, 200), agent, check_ids: [],
      examples: [...examples.values()].map((e) => ({ ...e, checks: rules(e.expected !== null && e.expected !== undefined) })),
    })
  })
  const count = (tag: string) => set.examples.filter((e) => e.tags.includes(tag)).length
  const say = (n: number, one: string, more: string) => (n ? [`${n} question${n === 1 ? ` ${one}` : `s ${more}`}`] : [])
  const reasons = [...say(count(ALONE), 'was asked without its earlier messages', 'were asked without their earlier messages'), ...say(count(HIDDEN), 'has private data hidden in it', 'have private data hidden in them')]
  const note = reasons.length ? `${reasons.join(', and ')}, so the agent may behave differently than in real use.` : ''
  const id = runner.start({ set_id: set.id, repeats: TRIES, version: version ?? null, prompt: prompt ?? null, note })
  addRetest(db, id, problemId, set.id, note || null)
  return { experiment_id: id }
}
