import type { RunBatch } from '../types.ts'

/**
 * What tools were really given, for runs that are being attacked right now. Only in memory:
 * with hiding on, different phone numbers are saved as the same text, and a leaked secret is not saved at all.
 */
const watched = new Map<string, Map<string, string>>()
const MOST = 100_000

export const watch = (runId: string) => void watched.set(runId, new Map())
export const unwatch = (runId: string) => void watched.delete(runId)
export const realInput = (runId: string, stepId: string): string | undefined => watched.get(runId)?.get(stepId)

/** Called with everything that arrives, before anything is hidden. */
export function remember(batch: RunBatch): void {
  if (!watched.size) return
  for (const step of batch.steps) if (step.input !== undefined && step.input !== null) watched.get(step.run_id)?.set(step.id, JSON.stringify(step.input).slice(0, MOST))
}
