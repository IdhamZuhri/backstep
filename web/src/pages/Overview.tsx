import type { AgentInfo, Overview as OverviewData, RunSummary } from '../../../server/types.ts'
import { useData, withQuery } from '../api.ts'
import { ago, cost, count, duration, percent, plural } from '../format.ts'
import { Link, setQuery, useAddress } from '../router.tsx'
import { Connect } from '../ui/Connect.tsx'
import { Icon } from '../ui/Icon.tsx'
import { Notice, Select, usePageTitle } from '../ui/parts.tsx'
import { DEFAULT_RANGE, ranges, rangeStart } from '../ui/range.ts'
import { RunsChart } from '../ui/RunsChart.tsx'

export function Overview({ agents }: { agents: AgentInfo[] | undefined }) {
  usePageTitle('Overview')
  const { query } = useAddress()
  const agent = query.get('agent') ?? undefined
  const range = query.get('range') ?? DEFAULT_RANGE
  const { data, error, stale } = useData<OverviewData>(`${agent} ${range}`, () => withQuery('/api/overview', { agent, from_us: rangeStart(range) }))
  const failures = useData<{ runs: RunSummary[] }>(`${agent} ${range}`, () =>
    withQuery('/api/runs', { agent, from_us: rangeStart(range), status: 'error', limit: 5 }))
  const linkTo = (extra: Record<string, string | undefined>) => withQuery('/runs', { agent, range: query.get('range') ?? undefined, ...extra })

  return (
    <>
      <header className="page-head">
        <h1>Overview</h1>
        <Select label="Period" hideLabel value={range} options={ranges} onChange={(value) => setQuery({ range: value })} />
      </header>
      {error && error.status !== 0 && <Notice kind="error">{error.message}</Notice>}
      {agents?.length === 0 ? <Connect /> : data && (
        <div className={stale ? 'stale' : undefined}>
          <dl className="stats card">
            <div><dt>Success rate</dt><dd>{percent(data.ok, data.ok + data.error)}</dd><dd className="muted">of {plural(data.ok + data.error, 'finished run')}</dd></div>
            <div><dt>Failed runs</dt><dd>{count(data.error)}</dd><dd>{data.error > 0 ? <Link to={linkTo({ status: 'error' })}>See failed runs</Link> : <span className="muted">none</span>}</dd></div>
            <div><dt>Typical time</dt><dd>{duration(data.median_ms)}</dd><dd className="muted">95% finish within {duration(data.p95_ms)}</dd></div>
            <div><dt>Tokens</dt><dd>{count(data.tokens)}</dd><dd className="muted">in and out</dd></div>
            <div>
              <dt>Cost</dt><dd>{cost(data.cost)}</dd>
              <dd className="muted">{data.unknown_cost > 0 ? `${plural(data.unknown_cost, 'run')} with no known price` : data.cost === null ? 'no priced models used' : 'all prices known'}</dd>
            </div>
          </dl>

          {data.total === 0 ? (
            <div className="card empty"><h2>No runs in this period</h2><p>Choose a longer period above, or start your agent.</p></div>
          ) : (
            <>
              <section className="card"><RunsChart buckets={data.buckets} /></section>
              <div className="two-columns">
                <section className="card">
                  <h2>Latest failures</h2>
                  {failures.data?.runs.length ? (
                    <ul className="list">
                      {failures.data.runs.map((run) => (
                        <li key={run.id}>
                          <Link to={`/runs/${encodeURIComponent(run.id)}`}>
                            <span className="status-error"><Icon name="error" /></span>
                            <span className="clip"><b>{run.error ?? 'Failed without a message'}</b><span className="muted">{run.preview || run.name}</span></span>
                            <span className="muted nowrap">{ago(run.start_us)}</span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  ) : <p className="muted">No failed runs in this period.</p>}
                </section>
                <section className="card">
                  <h2>Versions</h2>
                  <table className="table compact">
                    <thead><tr><th>Version</th><th className="number">Runs</th><th>Success</th></tr></thead>
                    <tbody>
                      {data.versions.map((v) => (
                        <tr key={v.version ?? ''}>
                          <td>{v.version ? <Link to={linkTo({ version: v.version })}>{v.version}</Link> : <span className="muted">not set</span>}</td>
                          <td className="number">{count(v.total)}</td>
                          <td><span className="meter"><i><b style={{ width: `${(v.ok / v.total) * 100}%` }} /></i>{percent(v.ok, v.total)}</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>
              </div>
            </>
          )}
        </div>
      )}
    </>
  )
}
