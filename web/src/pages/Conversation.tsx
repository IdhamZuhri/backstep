import type { ReactNode } from 'react'
import type { RunRow } from '../../../server/types.ts'
import { useData, withQuery } from '../api.ts'
import { between, cost, duration, fullTime, plural } from '../format.ts'
import { Link, useAddress } from '../router.tsx'
import { Value } from '../run/StepDetail.tsx'
import { Icon } from '../ui/Icon.tsx'
import { Notice, Status, usePageTitle } from '../ui/parts.tsx'

export function Conversation({ id, missing }: { id: string; missing: ReactNode }) {
  usePageTitle('Conversation')
  const { query } = useAddress()
  const agent = query.get('agent') ?? undefined
  const { data, error } = useData<{ id: string; runs: RunRow[] }>(`${id} ${agent}`, () => withQuery(`/api/conversations/${encodeURIComponent(id)}`, { agent }))
  if (error?.status === 404) return missing
  if (!data) return error && error.status !== 0 ? <Notice kind="error">{error.message}</Notice> : null

  const first = data.runs[0]!
  const failed = data.runs.filter((run) => run.status === 'error').length
  return (
    <div className="conversation">
      <header className="run-head">
        <Link to={withQuery('/runs', { agent: first.agent })} className="back"><Icon name="back" size={15} />Runs of {first.agent}</Link>
        <h1>Conversation</h1>
        <div className="run-facts">
          <span>{plural(data.runs.length, 'turn')}</span><span>{failed} failed</span><span>Started {fullTime(first.start_us)}</span><span className="clip-id" title={id}>{id}</span>
        </div>
      </header>
      {data.runs.length === 500 && <Notice>Only the first 500 turns are shown.</Notice>}
      <ol className="turns">
        {data.runs.map((run) => (
          <li key={run.id} className="card">
            <div className="turn-user"><b className="muted">User</b><Value value={run.input} /></div>
            <div><b className="muted">{run.agent}</b>{run.error ? <Notice kind="error">{run.error}</Notice> : <Value value={run.output} />}</div>
            <footer>
              <Status value={run.status} /><span>{duration(between(run.start_us, run.end_us))}</span><span>{cost(run.cost)}</span>
              <Link to={`/runs/${encodeURIComponent(run.id)}`}>See the steps</Link>
            </footer>
          </li>
        ))}
      </ol>
    </div>
  )
}
