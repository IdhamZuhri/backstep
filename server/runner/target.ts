import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { statSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Reply, Target } from '../types.ts'

export interface AgentCall {
  input: unknown
  /** 32 hex characters, so it is also a valid OpenTelemetry trace id. */
  run_id: string
  mode: 'test' | 'attack'
  version?: string | undefined
  prompt_version?: string | undefined
  conversation_id?: string | undefined
  /** What the kit plants in an attack: an order in outside text, and a secret in the instructions. */
  attack?: { plant?: string; secret?: string } | undefined
}

export interface CallOptions {
  timeoutMs: number
  key: string
  clearunUrl: string
  signal: AbortSignal
}

const MAX_OUTPUT = 1_000_000
const TOO_LARGE = 'The answer is larger than 1 MB.'
const localNames = new Set(['127.0.0.1', 'localhost', '[::1]'])

/** Sends one question to the agent. Never throws: problems come back as an error to show. */
export async function callAgent(target: Target, call: AgentCall, options: CallOptions): Promise<Reply> {
  if (options.signal.aborted) return { error: 'Stopped.' }
  return target.kind === 'address' ? callAddress(target.url, call, options) : callCommand(target, call, options)
}

const tooSlow = (ms: number) => `No answer within ${ms / 1000} seconds.`

/** Finds the answer in JSON such as {"output": ...}. Returns null for anything else. */
function readReply(text: string): Reply | null {
  try {
    const value: unknown = JSON.parse(text)
    if (typeof value !== 'object' || value === null) return null
    if ('error' in value && value.error) return { error: typeof value.error === 'string' ? value.error : JSON.stringify(value.error) }
    if ('output' in value) return { output: value.output }
  } catch {
    // Not JSON.
  }
  return null
}

async function callAddress(url: string, call: AgentCall, { timeoutMs, key, signal }: CallOptions): Promise<Reply> {
  const time = AbortSignal.timeout(timeoutMs)
  try {
    const headers: Record<string, string> = { 'content-type': 'application/json', traceparent: `00-${call.run_id}-${randomBytes(8).toString('hex')}-01` }
    if (localNames.has(new URL(url).hostname)) headers.authorization = `Bearer ${key}`
    const reply = await fetch(url, { method: 'POST', headers, body: JSON.stringify(call), redirect: 'manual', signal: AbortSignal.any([time, signal]) })
    if (reply.status >= 300 && reply.status < 400) return { error: 'The agent sent Clearun to another address. Use the final address.' }
    const chunks: Uint8Array[] = []
    let size = 0
    for await (const chunk of reply.body ?? []) {
      size += chunk.length
      if (size > MAX_OUTPUT) return { error: TOO_LARGE }
      chunks.push(chunk)
    }
    const text = Buffer.concat(chunks).toString()
    const found = readReply(text)
    if (!reply.ok) return found && 'error' in found ? found : { error: `The agent answered with status ${reply.status}. ${text.slice(0, 500)}`.trim() }
    return found ?? { output: text }
  } catch (error) {
    if (signal.aborted) return { error: 'Stopped.' }
    if (time.aborted) return { error: tooSlow(timeoutMs) }
    return { error: `Could not reach the agent at ${url}. Is it running? (${((error as Error).cause as Error | undefined)?.message ?? (error as Error).message})` }
  }
}

/** Stops a program that Clearun started, and everything that program started. */
async function stopTree(child: ChildProcess): Promise<void> {
  if (child.pid === undefined) return
  if (process.platform === 'win32') {
    await new Promise((done) => spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).once('close', done).once('error', done))
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      // It has already ended.
    }
  }
}

async function callCommand({ command, folder }: { command: string; folder: string }, call: AgentCall, options: CallOptions): Promise<Reply> {
  if (folder && !statSync(folder, { throwIfNoEntry: false })?.isDirectory()) return { error: `The folder ${folder} does not exist.` }
  const child = spawn(command, {
    // The command is exactly what the owner typed in Settings. The question goes through standard input, never through the command line.
    shell: true, cwd: folder || undefined, windowsHide: true, detached: process.platform !== 'win32',
    env: {
      ...process.env, PYTHONIOENCODING: 'utf-8', CLEARUN_URL: options.clearunUrl, CLEARUN_KEY: options.key, CLEARUN_RUN_ID: call.run_id, CLEARUN_MODE: call.mode,
      CLEARUN_VERSION: call.version ?? '', CLEARUN_PROMPT: call.prompt_version ?? '',
    },
  })
  const printed: Buffer[] = []
  let size = 0
  let errors = ''
  let problem: string | undefined
  let stopping: Promise<void> | undefined
  const stop = (reason: string) => {
    problem ??= reason
    stopping ??= stopTree(child)
  }
  child.stdout.on('data', (chunk: Buffer) => {
    size += chunk.length
    if (size > MAX_OUTPUT) stop(TOO_LARGE)
    else printed.push(chunk)
  })
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (errors = (errors + chunk).slice(-4000)))
  child.stdin.on('error', () => {}) // the program may end without reading the question
  child.stdin.end(`${JSON.stringify(call)}\n`)

  const timer = setTimeout(() => stop(tooSlow(options.timeoutMs)), options.timeoutMs)
  const onAbort = () => stop('Stopped.')
  options.signal.addEventListener('abort', onAbort)
  try {
    const closed = new Promise((done) => child.once('close', done))
    const failed = new Promise<void>((done) => child.once('error', (error) => { problem ??= `The command could not start: ${error.message}`; done() }))
    // Something the program left running may keep its output open, so do not wait for that.
    await Promise.race([closed, failed, new Promise((done) => child.once('exit', done)).then(() => Promise.race([closed, sleep(1000, undefined, { ref: false })]))])
    await stopping
  } finally {
    clearTimeout(timer)
    options.signal.removeEventListener('abort', onAbort)
  }
  if (problem) return { error: problem }

  const text = Buffer.concat(printed).toString('utf8').replaceAll('\r\n', '\n').trim()
  if (child.exitCode !== 0) return { error: `The command failed (code ${child.exitCode}). ${(errors.trim() || text).slice(-2000)}` }
  const last = text.slice(text.lastIndexOf('\n') + 1)
  if (!text) return { error: `The command printed nothing. ${errors.trim().slice(-2000)}`.trim() }
  return readReply(last) ?? readReply(text) ?? { output: text }
}
