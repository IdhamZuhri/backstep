/**
 * Runs a test set from the command line, for example before you accept a change:
 *   npm run evals -- "Shop support" --agent-version 1.1 --min 90
 * Exit code 0: good enough. 1: below --min, or worse than --compare-with. 2: could not be tested.
 */
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { loadConfig } from './config.ts'
import type { Comparison, ExperimentDetail, ExperimentSummary, TestSetSummary } from './types.ts'

const USAGE = 'Usage: npm run evals -- "<test set>" [--agent-version 1.1] [--min 90] [--repeats 3] [--parallel 1] [--compare-with <experiment id>]'

function fail(message: string): never {
  console.error(message)
  process.exit(2)
}

function readOptions() {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: { 'agent-version': { type: 'string' }, min: { type: 'string' }, repeats: { type: 'string' }, parallel: { type: 'string' }, 'compare-with': { type: 'string' } },
    })
    const number = (name: 'min' | 'repeats' | 'parallel', other: number) => {
      const value = values[name] === undefined ? other : Number(values[name])
      if (!Number.isFinite(value)) throw new Error(`--${name} must be a number.`)
      return value
    }
    if (positionals.length !== 1) throw new Error('Give the name of one test set.')
    return { name: positionals[0]!, version: values['agent-version'], min: number('min', 100), repeats: number('repeats', 3), parallel: number('parallel', 1), before: values['compare-with'] }
  } catch (error) {
    return fail(`${(error as Error).message}\n${USAGE}`)
  }
}

const options = readOptions()
const { port, key } = loadConfig()
const url = `http://127.0.0.1:${port}`

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  let reply: Response
  try {
    reply = await fetch(url + path, { method, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
  } catch {
    return fail(`Clearun is not running at ${url}. Start it with: npm start`)
  }
  const result = (await reply.json()) as T & { error?: string }
  return reply.ok ? result : fail(result.error ?? `Clearun answered with status ${reply.status}.`)
}

/** Rounded like on the pages: only a perfect score is shown as 100%. */
const percent = (rate: number | null) => (rate === null ? '-' : rate === 1 ? '100%' : `${Math.max(rate > 0 ? 1 : 0, Math.min(99, Math.round(rate * 100)))}%`)
const line = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value)).replaceAll(/\s+/g, ' ').slice(0, 100)

const sets = await api<TestSetSummary[]>('GET', '/api/test-sets')
const wanted = sets.filter((s) => s.name.toLowerCase() === options.name.toLowerCase())
if (!wanted.length) fail(`There is no test set called "${options.name}". ${sets.length ? `You have: ${sets.map((s) => s.name).join(', ')}` : 'Make one on the Tests page.'}`)
if (wanted.length > 1) fail(`There are ${wanted.length} test sets called "${options.name}". Rename one of them first.`)

const { id } = await api<{ id: string }>('POST', '/api/experiments', { set_id: wanted[0]!.id, version: options.version, repeats: options.repeats, parallel: options.parallel })
let state: ExperimentSummary | undefined
let shown = -1
do {
  await sleep(300)
  state = (await api<ExperimentSummary[]>('GET', `/api/experiments?set_id=${wanted[0]!.id}`)).find((e) => e.id === id)
  if (!state) fail('The experiment was deleted.')
  if (process.stdout.isTTY && state.done !== shown) process.stdout.write(`\r${(shown = state.done)} of ${state.total} answers`)
} while (state.status === 'waiting' || state.status === 'running')
if (process.stdout.isTTY) console.log()

const { score, items, status } = await api<ExperimentDetail>('GET', `/api/experiments/${id}`)
const printed = new Set<string>()
for (const item of items) {
  if (item.verdict !== 'fail' || printed.has(item.example_id)) continue
  printed.add(item.example_id)
  const reasons = [item.error, ...item.outcomes.filter((o) => o.verdict === 'fail').map((o) => `${o.check_name}: ${o.reason}`)].filter(Boolean)
  console.log(`FAIL  ${line(item.input)}\n${reasons.map((r) => `      ${line(r)}`).join('\n')}`)
}
console.log(`\nPassed ${percent(score.rate)} (${score.passed} always, ${score.unstable} sometimes, ${score.failed} never, ${score.unsure} unsure)\n${url}/experiments/${id}`)

let worse = false
if (options.before) {
  const { result, reason } = await api<Comparison>('GET', `/api/experiments/${id}/compare?before=${encodeURIComponent(options.before)}`)
  console.log(`Compared with before: ${result}. ${reason}`)
  worse = result === 'worse'
}
if (status === 'stopped') fail('The experiment was stopped before it finished.')
if (score.rate === null) fail('Nothing could be judged, so this is not a pass.')
process.exitCode = score.rate * 100 < options.min || worse ? 1 : 0
