import { setTimeout as sleep } from 'node:timers/promises'
import type { DatabaseSync } from 'node:sqlite'
import { saveBatch } from '../store/write.ts'
import type { Reply, Target } from '../types.ts'
import { callAgent, type AgentCall } from './target.ts'

export interface AskerDeps {
  db: DatabaseSync
  /** Read each time, because both can change while Clearun is open. */
  key: () => string
  url: () => string
}

export interface Question extends AgentCall {
  agent: string
  timeoutMs: number
  /** Stopped with a text as its reason, that text becomes the error of the run. */
  signal: AbortSignal
  /** How long to wait for the steps of an agent after its answer. */
  traceWait: () => number
}

export const QUIET_WAIT_MS = 300
const nowUs = () => Date.now() * 1000

/** Asks agents questions, for tests and for attacks. */
export function createAsker({ db, key, url }: AskerDeps) {
  /** Work on one agent waits for each other, so it does not disturb each other's speed or data. */
  const queues = new Map<string, Promise<void>>()

  return {
    inTurn(agent: string, work: () => Promise<void>): Promise<void> {
      const done = (queues.get(agent) ?? Promise.resolve()).then(work)
      queues.set(agent, done.catch(() => undefined))
      return done
    },

    /** Asks the agent and makes sure there is a finished run to look at, also when the agent does not use the kit. */
    async ask(target: Target, { agent, timeoutMs, signal, traceWait, ...call }: Question): Promise<Reply> {
      const { run_id: runId } = call
      const base = { id: runId, agent, name: call.mode, source: call.mode, version: call.version ?? null, input: call.input, conversation_id: call.conversation_id ?? null, start_us: nowUs() }
      saveBatch(db, { runs: [{ ...base, status: 'running' }], steps: [] })
      let reply = await callAgent(target, call, { timeoutMs, key: key(), clearunUrl: url(), signal })
      if (signal.aborted && typeof signal.reason === 'string') reply = { error: signal.reason }
      const ended = nowUs()
      const isOpen = () => db.prepare("select 1 from runs where id = ? and status = 'running'").get(runId) !== undefined
      // The last steps may still be on their way.
      for (const until = Date.now() + ('error' in reply ? QUIET_WAIT_MS : traceWait()); isOpen() && Date.now() < until && !signal.aborted; ) await sleep(25)
      const failed = 'error' in reply
      const run = db.prepare('select status, output from runs where id = ?').get(runId)
      if (run?.status === 'running' || (run && !failed && run.output === null)) {
        const result = 'error' in reply ? { status: 'error' as const, error: reply.error } : { status: run.status === 'running' ? 'ok' as const : (run.status as 'ok'), output: reply.output }
        const { start_us } = db.prepare('select start_us from runs where id = ?').get(runId) as { start_us: number }
        saveBatch(db, { runs: [{ ...base, start_us, ...(run.status === 'running' ? { end_us: ended } : {}), ...result }], steps: [] })
        if (run.status === 'running' && 'output' in reply) return { ...reply, unended: true }
      }
      return reply
    },
  }
}

export type Asker = ReturnType<typeof createAsker>
