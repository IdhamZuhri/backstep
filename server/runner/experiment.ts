import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import type { DatabaseSync } from 'node:sqlite'
import { describeCheck } from '../checks/describe.ts'
import { judgeRun } from '../checks/run.ts'
import type { Check, Outcome } from '../checks/types.ts'
import { readRef } from '../prompts/text.ts'
import { fetchPrompt } from '../store/prompts.ts'
import { InputError } from '../ingest/native.ts'
import type { LocalAi } from '../local-ai/ollama.ts'
import { getTarget, getTestSet, listChecks, saveResults } from '../store/evals.ts'
import { transaction } from '../store/db.ts'
import { hideText } from '../store/hide.ts'
import { getRun } from '../store/read.ts'
import { saveBatch } from '../store/write.ts'
import type { Example, ItemVerdict, Reply, Target } from '../types.ts'
import { callAgent } from './target.ts'

export interface RunnerDeps {
  db: DatabaseSync
  ai: LocalAi
  /** Read each time, because both can change while Clearun is open. */
  key: () => string
  url: () => string
  /** How long to wait for the steps of an agent after its answer. */
  traceWaitMs?: number | undefined
}

export interface ExperimentIn {
  set_id: string
  version?: string | null
  /** A prompt version to test, such as support@3. Without it the agent uses the live ones. */
  prompt?: string | null
  note?: string
  repeats?: number
  parallel?: number
  timeout_s?: number
}

const QUIET_WAIT_MS = 300
const nowUs = () => Date.now() * 1000

function whole(value: unknown, what: string, other: number, most: number): number {
  if (value === undefined || value === null) return other
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > most) throw new InputError(`${what} must be a whole number from 1 to ${most}.`)
  return value
}

const ownCheck = (example: Example, rule: Example['checks'][number], index: number): Check => {
  const sentence = describeCheck(rule).replace(/^Passes if (the agent )?/, '').replace(/\.$/, '')
  return { id: `own:${example.id}:${index}`, version: 1, name: sentence[0]!.toUpperCase() + sentence.slice(1, 200), ...rule }
}

/** One failed check fails the item. Without a clear pass there is nothing to be sure about. */
export function itemVerdict(outcomes: Pick<Outcome, 'verdict'>[], failed: boolean): ItemVerdict {
  if (failed || outcomes.some((o) => o.verdict === 'fail')) return 'fail'
  return outcomes.length > 0 && outcomes.every((o) => o.verdict === 'pass') ? 'pass' : 'unsure'
}

/** Nothing can still be running when Clearun has just started. */
export function markStopped(db: DatabaseSync): void {
  transaction(db, () => {
    const open = "select id from experiments where status in ('waiting', 'running')"
    db.exec(`update experiment_items set status = 'stopped' where status <> 'done' and experiment_id in (${open})`)
    db.prepare("update experiments set status = 'stopped', ended_us = coalesce(ended_us, ?) where status in ('waiting', 'running')").run(nowUs())
  })
}

export function createRunner({ db, ai, key, url, traceWaitMs = 3000 }: RunnerDeps) {
  /** Experiments of one agent wait for each other, so they do not disturb each other's speed or data. */
  const queues = new Map<string, Promise<void>>()
  const open = new Map<string, { stop: AbortController; done: Promise<void> }>()
  /** Single questions that are being tried now. */
  const tries = new Map<AbortController, Promise<unknown>>()

  /** Asks the agent and makes sure there is a finished run to look at, also when the agent does not use the kit. */
  async function ask(target: Target, agent: string, input: unknown, runId: string, version: string | null, prompt: string | null, timeoutMs: number, signal: AbortSignal, traceWait: () => number): Promise<Reply> {
    const base = { id: runId, agent, name: 'test', source: 'test' as const, version, input, start_us: nowUs() }
    saveBatch(db, { runs: [{ ...base, status: 'running' }], steps: [] })
    const reply = await callAgent(target, { input, run_id: runId, mode: 'test', version: version ?? undefined, prompt_version: prompt ?? undefined }, { timeoutMs, key: key(), clearunUrl: url(), signal })
    const ended = nowUs()
    const isOpen = () => db.prepare("select 1 from runs where id = ? and status = 'running'").get(runId) !== undefined
    // The last steps may still be on their way.
    for (const until = Date.now() + ('error' in reply ? QUIET_WAIT_MS : traceWait()); isOpen() && Date.now() < until && !signal.aborted; ) await sleep(25)
    const failed = 'error' in reply
    const run = db.prepare('select status, output from runs where id = ?').get(runId)
    if (run?.status === 'running' || (run && !failed && run.output === null)) {
      const result = failed ? { status: 'error' as const, error: reply.error } : { status: run.status === 'running' ? 'ok' as const : (run.status as 'ok'), output: reply.output }
      const { start_us } = db.prepare('select start_us from runs where id = ?').get(runId) as { start_us: number }
      saveBatch(db, { runs: [{ ...base, start_us, ...(run.status === 'running' ? { end_us: ended } : {}), ...result }], steps: [] })
    }
    return reply
  }

  async function work(id: string, signal: AbortSignal): Promise<void> {
    const e = db.prepare('select * from experiments where id = ?').get(id) as { agent: string; version: string | null; prompt: string | null; parallel: number; timeout_s: number } | undefined
    if (!e || signal.aborted) return
    const target = getTarget(db, e.agent)
    if (!target) throw new Error(`Clearun no longer knows how to reach ${e.agent}.`)
    db.prepare("update experiments set status = 'running', started_us = ? where id = ?").run(nowUs(), id)
    const items = db.prepare('select example_id, repeat, input, expected, checks, run_id from experiment_items where experiment_id = ? order by repeat, position').all(id)
    let silent = 0 // answers in a row that came without any steps

    const setStatus = (item: (typeof items)[number], status: string) =>
      db.prepare('update experiment_items set status = ? where experiment_id = ? and example_id = ? and repeat = ?').run(status, id, item.example_id!, item.repeat!)
    /** Whatever goes wrong with one answer, the others still get their turn. */
    const one = async (item: (typeof items)[number]) => {
      setStatus(item, 'running')
      try {
        await answer(item)
      } catch (problem) {
        if (signal.aborted) return
        const error = `Clearun could not work with this answer: ${(problem as Error).message}`
        db.prepare("update runs set status = 'error', error = ?, end_us = coalesce(end_us, ?) where id = ?").run(error, nowUs(), item.run_id!)
        db.prepare("update experiment_items set status = 'done', verdict = 'fail', error = ?, outcomes = '[]' where experiment_id = ? and example_id = ? and repeat = ?").run(error, id, item.example_id!, item.repeat!)
      }
    }
    const answer = async (item: (typeof items)[number]) => {
      const runId = item.run_id as string
      const reply = await ask(target, e.agent, JSON.parse(item.input as string), runId, e.version, e.prompt, e.timeout_s * 1000, signal, () => (silent >= 2 ? QUIET_WAIT_MS : traceWaitMs))
      if (signal.aborted) return
      const checks = JSON.parse(item.checks as string) as Check[]
      const results = (await judgeRun(db, ai, runId, checks, item.expected === null ? null : JSON.parse(item.expected as string), signal)) ?? []
      if (signal.aborted) return
      saveResults(db, runId, results)
      const run = getRun(db, runId)?.run
      silent = run && run.step_count > 0 ? 0 : silent + 1
      const outcomes = results.map(({ check, outcome }) => ({ check_id: check.id, check_name: check.name, kind: check.kind, ...outcome }))
      db.prepare(`update experiment_items set status = 'done', verdict = ?, error = ?, outcomes = ?, ms = ?, tokens = ?, cost = ? where experiment_id = ? and example_id = ? and repeat = ?`).run(
        itemVerdict(outcomes, 'error' in reply), 'error' in reply ? hideText(db, reply.error) : null, JSON.stringify(outcomes), run?.end_us ? Math.round((run.end_us - run.start_us) / 1000) : null,
        run && (run.tokens_in !== null || run.tokens_out !== null) ? (run.tokens_in ?? 0) + (run.tokens_out ?? 0) : null, run?.cost ?? null, id, item.example_id!, item.repeat!)
    }
    let next = 0
    const worker = async () => {
      while (next < items.length && !signal.aborted) await one(items[next++]!)
    }
    await Promise.all(Array.from({ length: e.parallel }, worker))
  }

  function start(body: ExperimentIn): string {
    const { set_id, version, note } = (body ?? {}) as unknown as Record<string, unknown>
    const repeats = whole(body?.repeats, 'Repeats', 3, 10)
    const parallel = whole(body?.parallel, 'At the same time', 1, 4)
    const timeout = whole(body?.timeout_s, 'The time limit in seconds', 120, 280)
    if ((version !== undefined && version !== null && (typeof version !== 'string' || version.length > 200)) || (note !== undefined && (typeof note !== 'string' || note.length > 2000))) {
      throw new InputError('Version and note must be text.')
    }
    const set = getTestSet(db, String(set_id))
    if (!set) throw new InputError('This test set no longer exists.')
    if (!set.examples.length) throw new InputError('Add at least one example first.')
    const shared = listChecks(db).filter((c) => set.check_ids.includes(c.id))
    if (!shared.length && set.examples.some((e) => !e.checks.length)) throw new InputError('Choose at least one check first. Without one, nothing can pass or fail.')
    if (!getTarget(db, set.agent)) throw new InputError(`Tell Clearun how to reach ${set.agent} first.`)

    const prompt = body?.prompt ?? null
    if (prompt !== null) {
      const ref = readRef(String(prompt))
      if (!ref) throw new InputError('Write a prompt version like support@3.')
      if (!fetchPrompt(db, ref.name, ref.version)) throw new InputError(`There is no ${prompt}.`)
    }

    const id = randomUUID()
    transaction(db, () => {
      db.prepare(`insert into experiments(id, set_id, set_name, agent, version, prompt, note, status, repeats, parallel, timeout_s, started_us, total)
        values(?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?, ?)`)
        .run(id, set.id, set.name, set.agent, (version as string | undefined)?.trim() || null, prompt, (note as string | undefined) ?? '', repeats, parallel, timeout, nowUs(), set.examples.length * repeats)
      const add = db.prepare(`insert into experiment_items(experiment_id, example_id, repeat, position, input, expected, checks, run_id, status) values(?, ?, ?, ?, ?, ?, ?, ?, 'waiting')`)
      for (let repeat = 1; repeat <= repeats; repeat++) {
        set.examples.forEach((e, position) => add.run(id, e.id, repeat, position, JSON.stringify(e.input), e.expected === null ? null : JSON.stringify(e.expected),
          JSON.stringify([...shared, ...e.checks.map((rule, i) => ownCheck(e, rule, i))]), randomUUID().replaceAll('-', '')))
      }
    })

    const stop = new AbortController()
    const done = (queues.get(set.agent) ?? Promise.resolve()).then(async () => {
      try {
        await work(id, stop.signal)
      } catch (error) {
        console.error('An experiment stopped because of a problem.', error)
        stop.abort()
      }
      db.prepare("update experiment_items set status = 'stopped' where experiment_id = ? and status <> 'done'").run(id)
      db.prepare('update experiments set status = ?, ended_us = ? where id = ?').run(stop.signal.aborted ? 'stopped' : 'done', nowUs(), id)
      open.delete(id)
    })
    queues.set(set.agent, done)
    open.set(id, { stop, done })
    return id
  }

  async function stop(id: string): Promise<void> {
    const found = open.get(id)
    if (!found) return
    found.stop.abort()
    // One that is still waiting for another experiment can be marked at once.
    db.prepare("update experiments set status = 'stopped', ended_us = ? where id = ? and status = 'waiting'").run(nowUs(), id)
    if (db.prepare("select 1 from experiments where id = ? and status = 'running'").get(id)) await found.done
  }

  return {
    start, stop,
    /** Ends every program that was started for a test. */
    stopAll: async () => {
      for (const control of tries.keys()) control.abort()
      await Promise.all([...[...open.keys()].map(stop), ...tries.values()])
    },
    /** One question without checks, to see whether the agent can be reached. */
    async tryTarget(agent: string, input: unknown): Promise<Reply & { run_id: string; steps: number }> {
      const target = getTarget(db, agent)
      if (!target) throw new InputError(`Tell Clearun how to reach ${agent} first.`)
      const runId = randomUUID().replaceAll('-', '')
      const control = new AbortController()
      const asking = ask(target, agent, input, runId, null, null, 120_000, control.signal, () => traceWaitMs)
      tries.set(control, asking.catch(() => undefined))
      const reply = await asking.finally(() => tries.delete(control))
      return { ...reply, run_id: runId, steps: getRun(db, runId)?.run.step_count ?? 0 }
    },
  }
}

export type Runner = ReturnType<typeof createRunner>
