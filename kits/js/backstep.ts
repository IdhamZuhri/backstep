/**
 * Backstep kit for JavaScript and TypeScript. One file, no packages.
 *
 *   import { trace, step } from './backstep.ts'
 *
 *   const answer = trace({ agent: 'my-agent' }, async (question: string) => {
 *     const found = await step('search', { type: 'tool', input: question }, () => search(question))
 *     return write(found)
 *   })
 *
 * Set BACKSTEP_KEY (and BACKSTEP_URL if you changed the port) before starting your agent.
 * If Backstep is closed, your agent works as normal.
 * If your agent crashes or calls process.exit(), the last steps are still sent.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'

export type StepType = 'agent' | 'model' | 'tool' | 'search' | 'other'

export interface Settings {
  url?: string
  key?: string
  agent?: string
  version?: string
}

export interface TraceOptions {
  agent?: string
  version?: string
  name?: string
  conversationId?: string
  tags?: string[]
}

export interface StepOptions {
  type?: StepType
  input?: unknown
  model?: string
  provider?: string
}

export interface StepHandle {
  /** Recorded instead of the function's result when set. */
  output: unknown
  tokensIn?: number
  tokensOut?: number
  cost?: number
  /** Adds any extra detail to the step. */
  set(key: string, value: unknown): void
}

const settings: Settings = {}
/** A step that is working. `shown` means Backstep has heard of it. */
interface Working {
  base: { id: string; run_id: string }
  parent?: Working
  shown: boolean
}
const active = new AsyncLocalStorage<Working>()

export function configure(options: Settings): void {
  Object.assign(settings, options)
  retryAt = 0
}

export function trace<A extends unknown[], R>(options: TraceOptions, fn: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  const name = text(options.name) ?? (fn.name || 'run')
  return function (this: unknown, ...args: A): Promise<R> {
    const input = args.length > 1 ? args : args[0]
    const work = () => fn.apply(this, args)
    if (active.getStore()) return record(name, { type: 'agent', input }, work)

    const run = {
      id: randomUUID(), name, agent: text(options.agent ?? settings.agent) ?? 'my-agent', version: text(options.version ?? settings.version),
      conversation_id: text(options.conversationId), tags: Array.isArray(options.tags) ? options.tags.map(text) : undefined, status: 'running', start_us: now(), input: snapshot(input),
    }
    add('runs', run)
    void send()
    return record(name, { type: 'agent', input }, work, run.id, (end) => add('runs', { ...run, ...end }))
  }
}

export function step<R>(name: string, options: StepOptions, fn: (handle: StepHandle) => Promise<R>): Promise<R> {
  return record(name, options, fn)
}

type End = { status: 'ok' | 'error'; end_us: number; output?: unknown; error?: string }

async function record<R>(
  name: string, options: StepOptions, fn: (handle: StepHandle) => Promise<R>, newRunId?: string, onEnd?: (end: End) => void,
): Promise<R> {
  const extra: Record<string, unknown> = {}
  const handle: StepHandle = { output: undefined, set: (key, value) => void (extra[key] = value) }
  const parent = newRunId ? undefined : active.getStore()
  const runId = newRunId ?? parent?.base.run_id
  if (!runId) return fn(handle)

  const base = {
    id: randomUUID(), run_id: runId, parent_id: parent?.base.id ?? null, name: text(name) ?? 'step', type: options.type ?? 'other', start_us: now(),
    input: snapshot(options.input), model: text(options.model), provider: text(options.provider),
  }
  const working: Working = { base, shown: false, ...(parent ? { parent } : {}) }
  const finish = (end: End) => {
    // Steps are sent when they end, so tell Backstep about the ones above that are still working.
    for (let above = parent; above && !above.shown; above = above.parent) {
      above.shown = true
      add('steps', { ...above.base, input: undefined, status: 'running' })
    }
    working.shown = true
    add('steps', { ...base, ...end, tokens_in: count(handle.tokensIn), tokens_out: count(handle.tokensOut), cost: number(handle.cost), attributes: snapshot(extra) })
    onEnd?.(end)
  }
  try {
    const result = await active.run(working, () => fn(handle))
    finish({ status: 'ok', end_us: now(), output: snapshot(handle.output === undefined ? result : handle.output) })
    return result
  } catch (error) {
    finish({ status: 'error', end_us: now(), output: snapshot(handle.output), error: describe(error) })
    throw error
  }
}

let lastTime = 0
/** Microseconds since 1970. Always increases, so steps keep their order. */
function now(): number {
  lastTime = Math.max(lastTime + 1, Math.round((performance.timeOrigin + performance.now()) * 1000))
  return lastTime
}

function text(value: unknown): string | undefined {
  try {
    return value === undefined || value === null ? undefined : String(value)
  } catch {
    return undefined
  }
}

/** The value as a number the server accepts, or nothing. */
function number(value: unknown): number | undefined {
  const result = typeof value === 'bigint' ? Number(value) : value
  return typeof result === 'number' && Number.isFinite(result) && result >= 0 ? result : undefined
}

const count = (value: unknown) => {
  const result = number(value)
  return result === undefined ? undefined : Math.round(result)
}

function describe(error: unknown): string {
  try {
    return error instanceof Error ? `${error.name}: ${error.message}` : String(error)
  } catch {
    return 'Unknown error'
  }
}

const MAX_TEXT = 1_000_100 // slightly above the server's limit, so the server marks the step as cut

/** Copies a value into something that can always be written as JSON. Never throws. */
function snapshot(value: unknown): unknown {
  try {
    const copy = plain(value, [], { room: MAX_TEXT })
    if (typeof copy !== 'object' || copy === null) return copy
    const text = JSON.stringify(copy)
    return text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : copy
  } catch {
    return '[could not be recorded]'
  }
}

const FULL = '[not recorded: too much data]'

/** `left.room` is the number of characters left. Without it, objects that link to each other would grow without end. */
function plain(value: unknown, parents: object[], left: { room: number }): unknown {
  if (left.room <= 0) return FULL
  left.room -= typeof value === 'string' ? value.length + 4 : 4
  if (typeof value === 'string') return value.length > MAX_TEXT ? value.slice(0, MAX_TEXT) : value
  if (typeof value === 'bigint' || typeof value === 'symbol') return String(value)
  if (typeof value === 'function') return `[function ${value.name || 'unnamed'}]`
  if (typeof value !== 'object' || value === null) return value
  if (parents.includes(value)) return '[circular]'
  if (parents.length > 50) return '[nested too deeply]'
  if (value instanceof Error) return { name: value.name, message: value.message }
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return `[${value.byteLength} bytes]`

  const inside = [...parents, value]
  if (Array.isArray(value) || value instanceof Set) {
    const items: unknown[] = []
    for (const item of value) {
      items.push(plain(item, inside, left))
      if (left.room <= 0) break
    }
    return items
  }
  const entries = value instanceof Map ? [...value].map(([k, v]) => [String(k), v] as const) : null
  if (!entries && 'toJSON' in value && typeof value.toJSON === 'function') return plain(value.toJSON(), inside, left)
  const result: [string, unknown][] = []
  for (const [key, known] of entries ?? Object.keys(value).map((name) => [name, undefined] as const)) {
    let item: unknown = known
    try {
      if (!entries) item = (value as Record<string, unknown>)[key]
    } catch {
      item = '[could not be read]'
    }
    left.room -= key.length + 4
    result.push([key, plain(item, inside, left)])
    if (left.room <= 0) break
  }
  return Object.fromEntries(result)
}

// --- Sending ---

interface Item {
  list: 'runs' | 'steps'
  json: string
  bytes: number
}

const MAX_ITEMS = 1000
const MAX_QUEUE_BYTES = 50_000_000
const MAX_BATCH_BYTES = 10_000_000
const BATCH_ITEMS = 50

const queue: Item[] = []
let queuedBytes = 0
let inFlight: Item[] = []
let timer: NodeJS.Timeout | undefined
let sending: Promise<boolean> | undefined
let retryAt = 0
let warned = false

function warn(message: string): void {
  if (warned) return
  warned = true
  console.warn(`Backstep: ${message} Your agent is not affected.`)
}

function add(list: Item['list'], item: object): void {
  let json: string
  try {
    json = JSON.stringify(item)
  } catch (error) {
    return warn(`a step was not recorded (${describe(error)}).`)
  }
  const bytes = Buffer.byteLength(json)
  queue.push({ list, json, bytes })
  queuedBytes += bytes
  trim()
  if (queue.length >= BATCH_ITEMS) void send()
  else schedule(500)
}

function trim(): void {
  while (queue.length > MAX_ITEMS || (queuedBytes > MAX_QUEUE_BYTES && queue.length > 1)) queuedBytes -= queue.shift()!.bytes
}

function schedule(delay: number): void {
  if (timer) return
  timer = setTimeout(() => {
    timer = undefined
    void send()
  }, delay)
  timer.unref() // never keeps the agent running
}

function takeBatch(items: Item[]): { batch: Item[]; bytes: number } {
  const batch: Item[] = []
  let bytes = 0
  while (items.length && batch.length < BATCH_ITEMS && (!batch.length || bytes + items[0]!.bytes <= MAX_BATCH_BYTES)) {
    const item = items.shift()!
    bytes += item.bytes
    batch.push(item)
  }
  return { batch, bytes }
}

/** Sends everything waiting, one request at a time. Returns false if Backstep could not be reached. */
function send(evenIfWaiting = false): Promise<boolean> {
  if (sending) return sending
  if (!evenIfWaiting && Date.now() < retryAt) {
    schedule(retryAt - Date.now())
    return Promise.resolve(false)
  }
  sending = sendAll().finally(() => (sending = undefined))
  return sending
}

async function sendAll(): Promise<boolean> {
  while (queue.length) {
    const { batch, bytes } = takeBatch(queue)
    queuedBytes -= bytes
    inFlight = batch
    const sent = await post(batch)
    inFlight = []
    if (!sent) {
      queue.unshift(...batch)
      queuedBytes += bytes
      trim()
      retryAt = Date.now() + 5000
      schedule(5000)
      return false
    }
  }
  return true
}

const target = () => ({
  url: `${String(settings.url ?? process.env.BACKSTEP_URL ?? 'http://127.0.0.1:4747').replace(/\/+$/, '')}/api/ingest`,
  key: settings.key ?? process.env.BACKSTEP_KEY,
})

function toBody(batch: Item[]): string {
  const list = (name: Item['list']) => batch.filter((item) => item.list === name).map((item) => item.json).join(',')
  return `{"runs":[${list('runs')}],"steps":[${list('steps')}]}`
}

/** Returns false only when trying again later could work. */
async function post(batch: Item[]): Promise<boolean> {
  const { url, key } = target()
  if (!key) {
    warn('BACKSTEP_KEY is not set, so nothing is recorded.')
    return true
  }
  try {
    const reply = await fetch(url, {
      method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: toBody(batch), signal: AbortSignal.timeout(2000),
    })
    const { error, rejected } = (await reply.json().catch(() => ({}))) as { error?: string; rejected?: { reason: string }[] }
    if (reply.status >= 500) return false
    if (!reply.ok) warn(`some steps were not recorded (${error ?? reply.status}).`)
    else if (rejected?.length) warn(`some steps were not recorded (${rejected[0]!.reason}).`)
    return true
  } catch {
    warn(`could not reach ${url}. Steps are kept for a while and sent when it is back.`)
    return false
  }
}

/** Waits until everything recorded so far is sent, or the time is up. */
export async function flush(timeoutMs = 2000): Promise<void> {
  let stop: NodeJS.Timeout | undefined
  const timeUp = new Promise<boolean>((done) => (stop = setTimeout(() => done(false), timeoutMs)))
  const work = async () => {
    await sending
    return queue.length ? send(true) : true
  }
  await Promise.race([work(), timeUp])
  clearTimeout(stop)
}

let triedAtExit = false
process.on('beforeExit', () => {
  if (triedAtExit || !queue.length) return
  triedAtExit = true
  void flush()
})

/** Reads the address, the key and the requests from its input, one per line. */
const LAST_SEND = `
  let text = ''
  for await (const part of process.stdin.setEncoding('utf8')) text += part
  const [first, ...bodies] = text.split('\\n')
  const { url, key } = JSON.parse(first)
  for (const body of bodies) await fetch(url, { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body })
`

// After a crash or process.exit() this process can no longer wait for a request, so a short second one sends what is left.
// Steps that were already on their way are sent again; Backstep keeps one copy.
process.on('exit', () => {
  try {
    const left = [...inFlight, ...queue]
    const { url, key } = target()
    if (!left.length || !key || Date.now() < retryAt) return
    // In an agent packed as its own program, this would start the agent again.
    if (!/^node/i.test(basename(process.execPath)) || process.env.BACKSTEP_LAST_SEND) return
    const bodies: string[] = []
    while (left.length) bodies.push(toBody(takeBatch(left).batch))
    spawnSync(process.execPath, ['--input-type=module', '-e', LAST_SEND], {
      input: [JSON.stringify({ url, key }), ...bodies].join('\n'), timeout: 2500, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'],
      env: { ...process.env, NODE_OPTIONS: '', BACKSTEP_LAST_SEND: '1' },
    })
  } catch {
    // Never change how the agent ends.
  }
})
