import { toText } from '../checks/rules.ts'
import type { Check, Outcome } from '../checks/types.ts'
import type { RunRow, StepNode } from '../types.ts'
import { findProblems } from './find.ts'

/** Whether a problem is gone in this run. Everything that is not clear proof counts against it. */
export function runAgain({ config }: Check, run: RunRow, tree: StepNode[], expected: unknown): Outcome {
  const say = (verdict: Outcome['verdict'], reason: string): Outcome => ({ verdict, reason, judged_by: 'rule' })
  const { signature } = config
  const found = findProblems(run, tree, [])
  const same = found.find((p) => p.signature === signature)
  if (same) return say('fail', `It happened again: ${same.detail || same.title}`)
  if (run.status !== 'ok') return say('fail', `The run did not end well: ${found[0]?.title ?? run.error ?? run.status}`)
  if (found[0]) return say('fail', `Another problem instead: ${found[0].title}`)
  if (!toText(run.output).trim()) return say('fail', 'The answer is empty')
  if (run.step_count === 0) return say('not_judged', 'No steps arrived from the agent, so nobody can see what it did.')
  if (signature === 'rating' && (expected === null || expected === undefined)) return say('not_judged', 'Clearun cannot know what is wrong with this answer. Write the right answer beside the run that you marked, then test again.')
  return say('pass', 'It did not happen again')
}
