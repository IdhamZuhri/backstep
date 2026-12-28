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
const active = new AsyncLocalStorage<{ runId: string; stepId: string }>()

export function configure(options: Settings): void {
  Object.assign(settings, options)
  retryAt = 0
}

export function trace<A extends unknown[], R>(options: TraceOptions, fn: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  const name = options.name ?? (fn.name || 'run')
  return function (this: unknown, ...args: A): Promise<R> {
    const input = args.length > 1 ? args : args[0]
    const work = () => fn.apply(this, args)
    if (active.getStore()) return record(name, { type: 'agent', input }, work)

    const run = {
      id: randomUUID(), name, agent: options.agent ?? settings.agent ?? 'my-agent', version: options.version ?? settings.version,
      conversation_id: options.conversationId, tags: options.tags, status: 'running', start_us: now(), input: snapshot(input),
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
  const parent = active.getStore()
  const runId = newRunId ?? parent?.runId
  if (!runId) return fn(handle)

  const id = randomUUID()
  const base = {
    id, run_id: runId, parent_id: newRunId ? null : parent?.stepId, name, type: options.type ?? 'other', start_us: now(),
    input: snapshot(options.input), model: options.model, provider: options.provider,
  }
  const finish = (end: End) => {
    add('steps', { ...base, ...end, tokens_in: handle.tokensIn, tokens_out: handle.tokensOut, cost: handle.cost, attributes: snapshot(extra) })
    onEnd?.(end)
  }
  try {
    const result = await active.run({ runId, stepId: id }, () => fn(handle))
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
    const copy = plain(value, [])
    if (typeof copy !== 'object' || copy === null) return copy
    const text = JSON.stringify(copy)
    return text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : copy
  } catch {
    return '[could not be recorded]'
  }
}

function plain(value: unknown, parents: object[]): unknown {
  if (typeof value === 'string') return value.length > MAX_TEXT ? value.slice(0, MAX_TEXT) : value
  if (typeof value === 'bigint' || typeof value === 'symbol') return String(value)
  if (typeof value === 'function') return `[function ${value.name || 'unnamed'}]`
  if (typeof value !== 'object' || value === null) return value
  if (parents.includes(value)) return '[circular]'
  if (parents.length > 50) return '[nested too deeply]'
  if (value instanceof Error) return { name: value.name, message: value.message }
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return `[${value.byteLength} bytes]`

  const inside = [...parents, value]
  if (Array.isArray(value)) return value.map((item) => plain(item, inside))
  if (value instanceof Set) return [...value].map((item) => plain(item, inside))
  const entries = value instanceof Map ? [...value].map(([k, v]) => [String(k), v] as const) : null
  if (!entries && 'toJSON' in value && typeof value.toJSON === 'function') return plain(value.toJSON(), inside)
  const read = entries ?? Object.keys(value).map((key) => {
    try {
      return [key, (value as Record<string, unknown>)[key]] as const
    } catch {
      return [key, '[could not be read]'] as const
    }
  })
  return Object.fromEntries(read.map(([key, item]) => [key, plain(item, inside)]))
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
  const json = JSON.stringify(item)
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
    const batch: Item[] = []
    let bytes = 0
    while (queue.length && batch.length < BATCH_ITEMS && (!batch.length || bytes + queue[0]!.bytes <= MAX_BATCH_BYTES)) {
      const item = queue.shift()!
      bytes += item.bytes
      batch.push(item)
    }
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
  url: `${(settings.url ?? process.env.BACKSTEP_URL ?? 'http://127.0.0.1:4747').replace(/\/+$/, '')}/api/ingest`,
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
  const left = [...inFlight, ...queue]
  const { url, key } = target()
  if (!left.length || !key || Date.now() < retryAt) return
  try {
    const bodies: string[] = []
    for (let i = 0; i < left.length; i += BATCH_ITEMS) bodies.push(toBody(left.slice(i, i + BATCH_ITEMS)))
    spawnSync(process.execPath, ['--input-type=module', '-e', LAST_SEND], {
      input: [JSON.stringify({ url, key }), ...bodies].join('\n'), timeout: 2500, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'],
      env: { ...process.env, NODE_OPTIONS: '', ELECTRON_RUN_AS_NODE: '1' },
    })
  } catch {
    // Never change how the agent ends.
  }
})
