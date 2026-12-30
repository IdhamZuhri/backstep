import type { DatabaseSync } from 'node:sqlite'
import type { Overview } from '../types.ts'
import { INTERRUPTED_AFTER_US, Where } from './read.ts'

const MINUTE_US = 60_000_000
const DAY_US = 1440 * MINUTE_US
const bucketSizes = [1, 5, 15, 60, 180, 720].map((minutes) => minutes * MINUTE_US)
const MAX_BUCKETS = 60
const MAX_VERSIONS = 20
const MAX_TOOLS = 20

/** `share` is between 0 and 1. The list must be sorted. */
export function percentile(sorted: ArrayLike<number>, share: number): number | null {
  if (!sorted.length) return null
  if (share === 0.5 && sorted.length % 2 === 0) return (sorted[sorted.length / 2 - 1]! + sorted[sorted.length / 2]!) / 2
  return sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)]!
}

export interface OverviewFilter {
  agent?: string
  version?: string
  from_us: number
  to_us: number
}

const both = (sorted: number[] | undefined) => ({ median_ms: percentile(sorted ?? [], 0.5), p95_ms: percentile(sorted ?? [], 0.95) })
const push = <K>(lists: Map<K, number[]>, key: K, value: number) => {
  const list = lists.get(key)
  if (list) list.push(value)
  else lists.set(key, [value])
}

/** Counts real use only, because test runs would hide how the agent really does. */
export function overview(db: DatabaseSync, filter: OverviewFilter, nowUs = Date.now() * 1000): Overview {
  const where = new Where().add("source = 'live'").add('start_us >= ?', filter.from_us).add('start_us < ?', filter.to_us).add('agent = ?', filter.agent).add('version = ?', filter.version)
  const query = (columns: string, rest = '') => db.prepare(`select ${columns} from runs ${where} ${rest}`)

  const { first_us, last_us, agents } = query('min(start_us) as first_us, max(start_us) as last_us, count(distinct agent) as agents').get(...where.values) as Record<string, number | null>
  // "All time" starts at the first run instead of 1970.
  const from = filter.from_us || (first_us ?? filter.to_us)
  const span = Math.max(filter.to_us - from, 1)
  const size = bucketSizes.find((s) => span / s <= MAX_BUCKETS) ?? Math.ceil(span / MAX_BUCKETS / DAY_US) * DAY_US

  // One row for each version in each part of the time. Everything else is a sum of these.
  const groups = db.prepare(`
    with chosen as (
      select cast((start_us - ?) / ? as integer) as bucket, version, start_us, status, tokens_in, tokens_out, cost, end_us, updated_us,
        (select max(verdict = 'fail') from results where run_id = runs.id and verdict in ('pass', 'fail')) as failed
      from runs ${where})
    select bucket, version, count(*) as total, sum(status = 'ok') as ok, sum(status = 'error') as error, sum(status = 'running' and updated_us < ?) as interrupted,
      sum(coalesce(tokens_in, 0) + coalesce(tokens_out, 0)) as tokens, sum(cost) as cost, sum(cost is null and (tokens_in > 0 or tokens_out > 0)) as unknown_cost,
      count(failed) as checked, coalesce(sum(failed), 0) as failed_checks, max(start_us) as last_us
    from chosen group by bucket, version`).all(from, size, ...where.values, nowUs - INTERRUPTED_AFTER_US) as unknown as Group[]

  const timed = db.prepare(`select cast((start_us - ?) / ? as integer), version, max(0, end_us - start_us) / 1000.0 as ms from runs ${where} and end_us is not null and status in ('ok', 'error') order by ms`)
  timed.setReturnArrays(true)
  const times: number[] = []
  const bucketTimes = new Map<number, number[]>()
  const versionTimes = new Map<string | null, number[]>()
  for (const [bucket, version, ms] of timed.all(from, size, ...where.values) as unknown as [number, string | null, number][]) {
    times.push(ms)
    push(bucketTimes, bucket, ms)
    push(versionTimes, version, ms)
  }

  const inBucket = Map.groupBy(groups, (g) => g.bucket)
  const buckets: Overview['buckets'] = Array.from({ length: Math.ceil(span / size) }, (_, i) => {
    const { ok, error, cost, tokens, checked, failed_checks } = add(inBucket.get(i) ?? [])
    return { start_us: from + i * size, ok, error, ...both(bucketTimes.get(i)), cost, tokens, checked, failed_checks, versions: [] }
  })
  const seen = query('agent, version, min(start_us) as at_us', 'and version is not null group by agent, version order by at_us').all(...where.values) as { agent: string; version: string; at_us: number }[]
  const earlier = db.prepare("select 1 from runs where agent = ? and start_us < ? and version = ? and source = 'live' limit 1")
  for (const { agent, version, at_us } of seen) {
    if (!earlier.get(agent, from, version)) buckets[Math.floor((at_us - from) / size)]!.versions.push(agents! > 1 ? `${agent} ${version}` : version)
  }

  const versions = [...Map.groupBy(groups, (g) => g.version)].map(([version, list]) => ({ version, last_us: Math.max(...list.map((g) => g.last_us)), ...add(list) }))
    .sort((a, b) => b.last_us - a.last_us).slice(0, MAX_VERSIONS)
    .map(({ version, total, ok, error, cost, checked, failed_checks }) => ({ version, total, ok, error, ...both(versionTimes.get(version)), cost, checked, failed_checks }))
  const tools = last_us === null ? [] : toolsOf(db, where)
  return {
    ...add(groups), ...both(times), buckets, versions, tools: tools.slice(0, MAX_TOOLS),
    tool_calls: tools.reduce((sum, t) => sum + t.calls, 0), tool_errors: tools.reduce((sum, t) => sum + t.errors, 0),
  }
}

interface Sums {
  total: number
  ok: number
  error: number
  interrupted: number
  tokens: number
  cost: number | null
  unknown_cost: number
  checked: number
  failed_checks: number
}
type Group = Sums & { bucket: number; version: string | null; last_us: number }

function add(groups: Sums[]): Sums {
  const sums: Sums = { total: 0, ok: 0, error: 0, interrupted: 0, tokens: 0, cost: null, unknown_cost: 0, checked: 0, failed_checks: 0 }
  for (const group of groups) {
    for (const name of ['total', 'ok', 'error', 'interrupted', 'tokens', 'unknown_cost', 'checked', 'failed_checks'] as const) sums[name] += group[name]
    if (group.cost !== null) sums.cost = (sums.cost ?? 0) + group.cost
  }
  return sums
}

function toolsOf(db: DatabaseSync, where: Where): Overview['tools'] {
  const steps = db.prepare(`select s.name, s.status = 'error', (s.end_us - s.start_us) / 1000.0 from (select id from runs ${where}) r cross join steps s on s.run_id = r.id where s.type in ('tool', 'search')`)
  steps.setReturnArrays(true)
  const tools = new Map<string, { calls: number; errors: number; ms: number[] }>()
  for (const [name, failed, ms] of steps.iterate(...where.values) as unknown as Iterable<[string, number, number | null]>) {
    let tool = tools.get(name)
    if (!tool) tools.set(name, (tool = { calls: 0, errors: 0, ms: [] }))
    tool.calls++
    tool.errors += failed
    if (ms !== null) tool.ms.push(Math.max(0, ms))
  }
  return [...tools].map(([name, { calls, errors, ms }]) => ({ name, calls, errors, median_ms: percentile(Float64Array.from(ms).sort(), 0.5) })).sort((a, b) => b.errors - a.errors || b.calls - a.calls || (a.name < b.name ? -1 : 1))
}
