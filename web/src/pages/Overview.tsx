import type { AgentInfo, ExperimentSummary, Overview as OverviewData, Problem, RunSummary } from '../../../server/types.ts'
import { useData, withQuery } from '../api.ts'
import { ago, cost, count, duration, percent, plural, rate, UNKNOWN } from '../format.ts'
import { OverviewTabs } from './Alerts.tsx'
import { problemPath } from './Problems.tsx'
import { versionName } from './Tests.tsx'
import { Link, setQuery, useAddress } from '../router.tsx'
import { Connect } from '../ui/Connect.tsx'
import { Icon } from '../ui/Icon.tsx'
import { Notice, Select, usePageTitle } from '../ui/parts.tsx'
import { ColumnChart, LineChart } from '../ui/LineChart.tsx'
import { DEFAULT_RANGE, ranges, rangeStart } from '../ui/range.ts'
import { RunsChart } from '../ui/RunsChart.tsx'

export function Overview({ agents }: { agents: AgentInfo[] | undefined }) {
  usePageTitle('Overview')
  const { query } = useAddress()
  const agent = query.get('agent') ?? undefined
  const range = query.get('range') ?? DEFAULT_RANGE
  const version = query.get('version') ?? undefined
  const versions = [...new Set((agents ?? []).filter((a) => !agent || a.agent === agent).flatMap((a) => a.versions))]
  const key = `${agent} ${version} ${range}`
  const { data, error, stale } = useData<OverviewData>(key, () => withQuery('/api/overview', { agent, version, from_us: rangeStart(range) }), 10_000)
  const failures = useData<{ runs: RunSummary[] }>(key, () =>
    withQuery('/api/runs', { agent, version, source: 'live', from_us: rangeStart(range), status: 'error', limit: 5 }))
  const problems = useData<Problem[]>(`problems ${agent}`, () => withQuery('/api/problems', { agent, state: 'open' })).data
  const tests = useData<ExperimentSummary[]>('experiments', () => '/api/experiments').data?.filter((e) => e.status === 'done' && e.score.rate !== null && (!agent || e.agent === agent))
  const latest = tests?.[0]
  const before = tests?.find((e) => e !== latest && e.set_id === latest?.set_id)
  const linkTo = (extra: Record<string, string | undefined>) => withQuery('/runs', { agent, version, range: query.get('range') ?? undefined, ...extra })

  return (
    <>
      <header className="page-head">
        <h1>Overview</h1>
        <div className="row">
        {(versions.length > 1 || version) && (
          <Select
            label="Version" hideLabel value={version ?? ''} onChange={(value) => setQuery({ version: value || undefined })}
            options={[['', 'All versions'], ...[...new Set([...versions, ...(version ? [version] : [])])].map((v) => [v, v] as const)]}
          />
        )}
        <Select label="Period" hideLabel value={range} options={ranges} onChange={(value) => setQuery({ range: value })} />
        </div>
      </header>
      <OverviewTabs at="/" />
      {error && error.status !== 0 && <Notice kind="error">{error.message}</Notice>}
      {agents?.length === 0 ? <Connect /> : data && (
        <div className={stale ? 'stale' : undefined}>
          <dl className="stats card">
            <div>
              <dt>Success</dt><dd>{percent(data.ok, data.ok + data.error)}</dd>
              <dd className="muted">of {plural(data.ok + data.error, 'finished run')}. {data.error > 0 && <Link to={linkTo({ status: 'error' })}>{count(data.error)} failed</Link>}</dd>
              {data.interrupted > 0 && <dd><Link to={linkTo({ status: 'interrupted' })}>{count(data.interrupted)} never finished</Link></dd>}
            </div>
            <div>
              <dt>Failed checks</dt><dd>{percent(data.failed_checks, data.checked)}</dd>
              <dd className="muted">of {plural(data.checked, 'checked run')}. {data.failed_checks > 0 && <Link to={linkTo({ checks: 'failed' })}>{count(data.failed_checks)} failed</Link>}</dd>
            </div>
            <div><dt>Typical time</dt><dd>{duration(data.median_ms)}</dd><dd className="muted">half of the runs are faster</dd></div>
            <div><dt>Slowest 5%</dt><dd>{duration(data.p95_ms)}</dd><dd className="muted">or longer. {data.p95_ms !== null && <Link to={linkTo({ sort: 'slowest' })}>Slowest runs</Link>}</dd></div>
            <div>
              <dt>Cost</dt><dd>{cost(data.cost)}</dd>
              <dd className="muted">{data.unknown_cost > 0 ? `${plural(data.unknown_cost, 'run')} with no known price` : data.cost === null ? 'no priced models used' : <Link to={linkTo({ sort: 'costliest' })}>Most expensive runs</Link>}</dd>
              <dd className="muted">{count(data.tokens)} tokens</dd>
            </div>
          </dl>

          {data.total === 0 ? (
            <div className="card empty"><h2>No runs in this period</h2><p>Choose a longer period above, or start your agent.</p></div>
          ) : (
            <>
              <section className="card"><RunsChart buckets={data.buckets} /></section>
              <div className="charts">
                <section className="card">
                  <LineChart
                    title="Time" buckets={data.buckets} format={duration}
                    lines={[{ name: 'Typical', key: 'key-ok', value: (b) => b.median_ms }, { name: 'Slowest 5%', key: 'key-second', value: (b) => b.p95_ms }]}
                  />
                </section>
                {data.cost !== null && <section className="card"><ColumnChart title="Cost" name="Cost" buckets={data.buckets} format={cost} value={(b) => b.cost} /></section>}
                {data.checked > 0 && (
                  <section className="card">
                    <LineChart title="Failed checks" buckets={data.buckets} format={rate} lines={[{ name: 'Failed', key: 'key-ok', value: (b) => (b.checked ? b.failed_checks / b.checked : null) }]} />
                  </section>
                )}
              </div>
              <div className="two-columns">
                <section className="card">
                  <h2>Top problems</h2>
                  {problems?.length ? (
                    <ul className="list">
                      {problems.slice(0, 5).map((p) => (
                        <li key={p.id}>
                          <Link to={problemPath(p.id)}>
                            <span className="clip"><b>{p.title}</b><span className="muted">{p.first_version ? `Since version ${p.first_version}, last ` : 'Last '}{ago(p.last_us)}</span></span>
                            <span className="nowrap">{plural(p.runs, 'run')}</span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  ) : <p className="muted">No open problems.</p>}
                  {problems && problems.length > 5 && <p><Link to={withQuery('/problems', { agent })}>See all {count(problems.length)}</Link></p>}
                </section>
                <section className="card">
                  <h2>Latest test</h2>
                  {latest ? (
                    <dl className="stats single">
                      <div>
                        <dt>{latest.set_name}, {versionName(latest)}</dt><dd>{rate(latest.score.rate)}</dd>
                        <dd className="muted">{before ? `Before: ${rate(before.score.rate)}, ${versionName(before)}` : 'First test of this set'}</dd>
                        <dd><Link to={`/experiments/${latest.id}`}>See the test of {ago(latest.started_us)}</Link></dd>
                      </div>
                    </dl>
                  ) : <p className="muted">No tests yet. <Link to="/tests">Make a test set</Link> to compare versions before you use them.</p>}
                </section>
              </div>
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
                  <h2>Tools</h2>
                  {data.tools.length ? (
                    <table className="table compact">
                      <thead><tr><th>Tool</th><th className="number">Calls</th><th className="number">Errors</th><th className="number">Typical time</th></tr></thead>
                      <tbody>
                        {data.tools.map((tool) => (
                          <tr key={tool.name}>
                            <td><Link to={linkTo({ q: tool.name })}>{tool.name}</Link></td>
                            <td className="number">{count(tool.calls)}</td>
                            <td className="number">{tool.errors > 0 ? `${count(tool.errors)} (${percent(tool.errors, tool.calls)})` : <span className="muted">none</span>}</td>
                            <td className="number">{duration(tool.median_ms)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : <p className="muted">No tools were used in this period.</p>}
                </section>
              </div>
              <section className="card">
                <h2>Versions</h2>
                <div className="table-scroll">
                  <table className="table compact">
                    <thead>
                      <tr><th>Version</th><th className="number">Runs</th><th>Success</th><th className="number">Failed checks</th><th className="number">Typical time</th><th className="number">Slowest 5%</th><th className="number">Cost</th></tr>
                    </thead>
                    <tbody>
                      {data.versions.map((v) => (
                        <tr key={v.version ?? ''}>
                          <td>{v.version ? <Link to={linkTo({ version: v.version })}>{v.version}</Link> : <span className="muted">not set</span>}</td>
                          <td className="number">{count(v.total)}</td>
                          <td>{v.ok + v.error ? <span className="meter"><i><b style={{ width: `${(v.ok / (v.ok + v.error)) * 100}%` }} /></i>{percent(v.ok, v.ok + v.error)}</span> : UNKNOWN}</td>
                          <td className="number">{percent(v.failed_checks, v.checked)}</td>
                          <td className="number">{duration(v.median_ms)}</td>
                          <td className="number">{duration(v.p95_ms)}</td>
                          <td className="number">{cost(v.cost)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}
        </div>
      )}
    </>
  )
}
