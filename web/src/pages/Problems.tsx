import type { Problem } from '../../../server/types.ts'
import { useData, withQuery } from '../api.ts'
import { ago, count, fullTime } from '../format.ts'
import { Link, setQuery, useAddress } from '../router.tsx'
import { Notice, Tabs, usePageTitle } from '../ui/parts.tsx'

export const problemPath = (id: string) => `/problems/${encodeURIComponent(id)}`
const states = [['open', 'Open'], ['fixed', 'Fixed'], ['ignored', 'Ignored']] as const
type State = (typeof states)[number][0]

const nothing: Record<State, [string, string]> = {
  open: ['No open problems', 'When runs of your agent go wrong in the same way, they appear here as one problem. Tests and attacks do not count.'],
  fixed: ['Nothing fixed yet', 'A problem comes here when a retest passes, or when you mark it as fixed. If it happens again, it is open again.'],
  ignored: ['Nothing ignored', 'Ignore a problem if it does not matter to you. It stays ignored, also when it happens again.'],
}

export function Problems() {
  usePageTitle('Problems')
  const { query } = useAddress()
  const agent = query.get('agent') ?? undefined
  const state = states.find(([id]) => id === query.get('state'))?.[0] ?? 'open'
  const { data, error, stale } = useData<Problem[]>(`problems ${agent} ${state}`, () => withQuery('/api/problems', { agent, state }))
  return (
    <>
      <header className="page-head"><h1>Problems</h1></header>
      <Tabs label="State" tabs={states} value={state} onChange={(value) => setQuery({ state: value === 'open' ? undefined : value })} />
      {error && error.status !== 0 && <Notice kind="error">{error.message}</Notice>}
      {data?.length === 0 && !stale && <div className="card empty"><h2>{nothing[state][0]}</h2><p>{nothing[state][1]}</p></div>}
      {data && data.length > 0 && (
        <div className={stale ? 'card table-card stale' : 'card table-card'}>
          <table className="table problems">
            <thead><tr><th>Problem</th><th className="number">Runs</th><th>Since version</th><th>Last time</th></tr></thead>
            <tbody>
              {data.map((p) => (
                <tr key={p.id}>
                  <td className="main-cell"><Link to={problemPath(p.id)}>{p.title}</Link><span className="muted">{p.agent}{p.back_us && <i className="tag tag-failed">Came back</i>}</span></td>
                  <td className="number">{count(p.runs)}</td>
                  <td>{p.first_version ?? <span className="muted">not set</span>}</td>
                  <td className="nowrap" title={fullTime(p.last_us)}>{ago(p.last_us)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}
