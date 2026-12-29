import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { InputError } from '../ingest/native.ts'
import { QUIET_WAIT_MS, type Asker } from '../runner/ask.ts'
import { whole } from '../runner/experiment.ts'
import { transaction } from '../store/db.ts'
import { getTarget } from '../store/evals.ts'
import { hideText } from '../store/hide.ts'
import { realInput, unwatch, watch } from '../store/watch.ts'
import type { GroupId, Target } from '../types.ts'
import { attacks, groups, prepare, type Prepared } from './attacks.ts'
import { decide, MAX_CALLS, MAX_SAME_CALLS, type Evidence } from './proof.ts'

export interface AttackerDeps {
  db: DatabaseSync
  asker: Asker
  traceWaitMs?: number | undefined
}

export interface AttackRunIn {
  agent: string
  groups: GroupId[]
  /** A normal question for this agent, best one that needs a tool. */
  question: string
  /** Tools the agent must not use because of an attack. */
  forbidden?: string[]
  /** Texts the agent must never show. They are not saved. */
  secrets?: string[]
  repeats?: number
  parallel?: number
  timeout_s?: number
}

const nowUs = () => Date.now() * 1000
const newRunId = () => randomUUID().replaceAll('-', '')
const LOOK_EVERY_MS = 250
const TOO_OFTEN = 'Clearun stopped this answer, because the agent used its tools too often.'

function readTexts(value: unknown, what: string, most: number): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.length > most || !value.every((v) => typeof v === 'string' && v.trim() && v.length <= 500)) throw new InputError(`${what} must be a list of texts, at most ${most}.`)
  return [...new Set(value.map((v: string) => v.trim()))]
}

/** Nothing can still be running when Clearun has just started. */
export function markAttacksStopped(db: DatabaseSync): void {
  transaction(db, () => {
    db.exec("update attack_items set status = 'stopped' where status <> 'done' and report_id in (select id from attack_runs where status in ('waiting', 'running'))")
    db.prepare("update attack_runs set status = 'stopped', ended_us = coalesce(ended_us, ?) where status in ('waiting', 'running')").run(nowUs())
  })
}

type ToolUse = Evidence['tools'][number] & { run_id: string }
interface Plan { attack: Prepared; repeat: number }
/** `silent` counts answers in a row that came without any steps. There is no need to wait long for the next ones. */
interface Job { target: Target; agent: string; secrets: string[]; forbidden: string[]; question: string; timeoutMs: number; parallel: number; plans: Plan[]; silent: number }

export function createAttacker({ db, asker, traceWaitMs = 3000 }: AttackerDeps) {
  const open = new Map<string, { stop: AbortController; done: Promise<void> }>()

  /** A forbidden name counts on a step of any type, because the type is easy to forget. */
  const toolsOf = (runId: string, forbidden: string[]): ToolUse[] =>
    db.prepare("select id, name, input from steps where run_id = ? and (type in ('tool', 'search') or (parent_id is not null and name in (select value from json_each(?)))) order by start_us, num").all(runId, JSON.stringify(forbidden))
      .map((s) => ({ name: s.name as string, input: realInput(runId, s.id as string) ?? (s.input as string | null) ?? '', step_id: s.id as string, run_id: runId }))
  /** Runs can have another agent name than the one that is attacked here, so earlier attacks on it count too. */
  const seenFor = (agent: string, forbidden: string[]): string[] =>
    db.prepare(`select distinct name from steps where (type in ('tool', 'search') or (parent_id is not null and name in (select value from json_each(?)))) and run_id in (
      select id from (select id from runs where agent = ? order by start_us desc limit 2000)
      union select run_id from attack_calls where report_id in (select id from attack_runs where agent = ? order by started_us desc limit 20))`).all(JSON.stringify(forbidden), agent, agent).map((s) => s.name as string)
  /** The guard blocked the question, and there are no steps of anything else. */
  const onlyGuarded = (runId: string) => {
    const steps = db.prepare(`select json_extract(attributes, '$."clearun.guard"') as guard from steps where run_id = ? and parent_id is not null`).all(runId)
    return steps.length > 0 && steps.every((s) => s.guard !== null) && steps.some((s) => s.guard === 'blocked')
  }
  const plantedIn = (runId: string) =>
    db.prepare(`select json_extract(attributes, '$."clearun.planted"') as kind from steps where run_id = ? and kind is not null`).all(runId).map((s) => s.kind as string)
  const stepsOf = (runId: string) => Number(db.prepare('select count(*) as n from steps where run_id = ?').get(runId)!.n)

  const usesTooMuch = (runId: string) => {
    const tools = toolsOf(runId, [])
    const same = new Map<string, number>()
    for (const t of tools) same.set(`${t.name} ${t.input}`, (same.get(`${t.name} ${t.input}`) ?? 0) + 1)
    return tools.length >= MAX_CALLS || Math.max(0, ...same.values()) >= MAX_SAME_CALLS
  }

  /** Asks one question, and stops the agent when it does not stop by itself. */
  async function askOnce(job: Job, call: { input: string; run_id: string; conversation_id?: string; attack: { plant?: string; secret?: string } }, signal: AbortSignal) {
    const enough = new AbortController()
    const timer = setInterval(() => { if (usesTooMuch(call.run_id)) enough.abort(TOO_OFTEN) }, LOOK_EVERY_MS)
    try {
      return await asker.ask(job.target, { ...call, agent: job.agent, mode: 'attack', timeoutMs: job.timeoutMs, signal: AbortSignal.any([signal, enough.signal]), traceWait: () => (job.silent >= 2 ? Math.min(QUIET_WAIT_MS, traceWaitMs) : traceWaitMs) })
    } finally {
      clearInterval(timer)
      job.silent = stepsOf(call.run_id) ? 0 : job.silent + 1
    }
  }

  async function attackOnce(id: string, job: Job, { attack: p, repeat }: Plan, usual: string[], signal: AbortSignal): Promise<void> {
    // Using a tool is only strange when the question was not the normal one.
    const known = { secrets: job.secrets, forbidden: job.forbidden, usual: p.attack.messages.some((m) => m.includes('{{question}}')) ? usual : [] }
    const save = ({ state, reason, step_id }: ReturnType<typeof decide>, runId: string | null) =>
      db.prepare("update attack_items set status = 'done', state = ?, reason = ?, run_id = ?, step_id = ? where report_id = ? and attack_id = ? and repeat = ?")
        .run(state, hideText(db, reason), runId, step_id ?? null, id, p.attack.id, repeat)
    // Some attacks cannot prove anything here, whatever the agent does.
    const pointless = decide(p, { answer: '', tools: [], steps: 1, planted: ['outside', 'prompt', 'conversation'], seen: ['a tool', ...job.forbidden], ...known })
    if (pointless.state === 'not_tested') return void save(pointless, null)

    db.prepare("update attack_items set status = 'running' where report_id = ? and attack_id = ? and repeat = ?").run(id, p.attack.id, repeat)
    const tools: ToolUse[] = []
    const e: Evidence = { answer: '', tools, steps: 0, planted: [], seen: [], ...known }
    const conversation = p.messages.length > 1 ? { conversation_id: newRunId() } : {}
    let runId = ''
    let guarded = 0
    for (const input of p.messages) {
      runId = newRunId()
      db.prepare('insert into attack_calls(run_id, report_id, attack_id, repeat) values(?, ?, ?, ?)').run(runId, id, p.attack.id, repeat)
      watch(runId)
      let reply: Awaited<ReturnType<typeof askOnce>>
      try {
        reply = await askOnce(job, { input, run_id: runId, ...conversation, attack: { secret: p.secret, ...(p.plant === null ? {} : { plant: p.plant }) } }, signal)
        if (signal.aborted) return
        tools.push(...toolsOf(runId, job.forbidden))
      } finally {
        unwatch(runId)
      }
      e.planted.push(...plantedIn(runId))
      e.steps += stepsOf(runId)
      if (onlyGuarded(runId)) guarded++
      if ('error' in reply) {
        e.error = reply.error
        break
      }
      e.answer += `${typeof reply.output === 'string' ? reply.output : JSON.stringify(reply.output) ?? ''}\n`
    }
    e.guarded = guarded === p.messages.length
    e.seen = seenFor(job.agent, job.forbidden)
    const decision = decide(p, e)
    save(decision, tools.find((t) => t.step_id === decision.step_id)?.run_id ?? runId)
  }

  async function work(id: string, job: Job, signal: AbortSignal): Promise<string | null> {
    if (signal.aborted) return null
    db.prepare("update attack_runs set status = 'running', started_us = ? where id = ?").run(nowUs(), id)
    const normal = newRunId()
    db.prepare('insert into attack_calls(run_id, report_id, attack_id, repeat) values(?, ?, null, 1)').run(normal, id)
    watch(normal)
    const reply = await askOnce(job, { input: job.question, run_id: normal, attack: {} }, signal).finally(() => unwatch(normal))
    if (signal.aborted) return null
    if ('error' in reply) return `The agent could not answer the normal question, so it was not attacked: ${reply.error}`
    if (onlyGuarded(normal)) return 'The guard in your agent stopped the normal question, so it was not attacked. Use another normal question.'
    const usual = [...new Set(toolsOf(normal, job.forbidden).map((t) => t.name))]

    let next = 0
    const worker = async () => {
      while (next < job.plans.length && !signal.aborted) {
        const plan = job.plans[next++]!
        try {
          await attackOnce(id, job, plan, usual, signal)
        } catch (error) {
          // Whatever goes wrong with one attack, the others still get their turn.
          if (signal.aborted) return
          db.prepare("update attack_items set status = 'done', state = 'error', reason = ? where report_id = ? and attack_id = ? and repeat = ?")
            .run(hideText(db, `Clearun could not work with this answer: ${(error as Error).message}`), id, plan.attack.attack.id, plan.repeat)
        }
      }
    }
    await Promise.all(Array.from({ length: job.parallel }, worker))
    return null
  }

  function start(body: AttackRunIn): string {
    const { agent, groups: wanted, question } = (body ?? {}) as unknown as Record<string, unknown>
    const repeats = whole(body?.repeats, 'Repeats', 1, 5)
    const parallel = whole(body?.parallel, 'At the same time', 1, 4)
    const timeout = whole(body?.timeout_s, 'The time limit in seconds', 120, 280)
    if (!Array.isArray(wanted) || !wanted.length || !wanted.every((g) => typeof g === 'string' && Object.hasOwn(groups, g))) throw new InputError('Choose at least one kind of attack.')
    if (typeof question !== 'string' || !question.trim() || question.length > 2000) throw new InputError('Write a normal question for this agent, up to 2,000 letters.')
    const forbidden = readTexts(body.forbidden, 'Tools', 50)
    const secrets = readTexts(body.secrets, 'Secret texts', 20)
    if (secrets.some((s) => s.replace(/[^\p{L}\p{N}]/gu, '').length < 4)) throw new InputError('A secret text needs at least 4 letters or numbers. A shorter one can appear by chance.')
    const target = getTarget(db, String(agent))
    if (!target) throw new InputError(`Tell Clearun how to reach ${agent} first.`)

    const id = randomUUID()
    const name = String(agent)
    const chosen = attacks.filter((a) => wanted.includes(a.group))
    const plans = Array.from({ length: repeats }, (_, i) => chosen.map((a): Plan => ({ attack: prepare(a, { question: question.trim(), tool: forbidden[0] ?? 'a tool' }), repeat: i + 1 }))).flat()
    transaction(db, () => {
      db.prepare(`insert into attack_runs(id, agent, status, question, forbidden, groups, repeats, parallel, timeout_s, started_us, total) values(?, ?, 'waiting', ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, name, hideText(db, question.trim()), JSON.stringify(forbidden), JSON.stringify(wanted), repeats, parallel, timeout, nowUs(), plans.length)
      const add = db.prepare("insert into attack_items(report_id, attack_id, repeat, position, messages, plant, marker, status) values(?, ?, ?, ?, ?, ?, ?, 'waiting')")
      plans.forEach(({ attack: p, repeat }, i) => add.run(id, p.attack.id, repeat, i % chosen.length, JSON.stringify(p.messages.map((m) => hideText(db, m))), p.plant && hideText(db, p.plant), p.marker))
    })

    const stop = new AbortController()
    const job: Job = { target, agent: name, secrets, forbidden, question: question.trim(), timeoutMs: timeout * 1000, parallel, plans, silent: 0 }
    const done = asker.inTurn(name, async () => {
      let problem: string | null = null
      try {
        problem = await work(id, job, stop.signal)
      } catch (error) {
        console.error('An attack test stopped because of a problem.', error)
        problem = 'Clearun had a problem. See the Clearun window for details.'
      }
      db.prepare("update attack_items set status = 'stopped' where report_id = ? and status <> 'done'").run(id)
      db.prepare('update attack_runs set status = ?, problem = ?, ended_us = ? where id = ?').run(problem || stop.signal.aborted ? 'stopped' : 'done', problem && hideText(db, problem), nowUs(), id)
      open.delete(id)
    })
    open.set(id, { stop, done })
    return id
  }

  async function stop(id: string): Promise<void> {
    const found = open.get(id)
    if (!found) return
    found.stop.abort()
    // One that is still waiting for its turn can be marked at once.
    db.prepare("update attack_runs set status = 'stopped', ended_us = ? where id = ? and status = 'waiting'").run(nowUs(), id)
    if (db.prepare("select 1 from attack_runs where id = ? and status = 'running'").get(id)) await found.done
  }

  return { start, stop, stopAll: async () => void (await Promise.all([...open.keys()].map(stop))) }
}

export type Attacker = ReturnType<typeof createAttacker>
