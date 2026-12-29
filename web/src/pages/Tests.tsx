import { useState, type FormEvent, type ReactNode } from 'react'
import type { AgentInfo, ExperimentSummary, TestSet, TestSetSummary } from '../../../server/types.ts'
import { change, useData } from '../api.ts'
import { ago, plural, rate } from '../format.ts'
import { go, Link } from '../router.tsx'
import { FileButton, TextField, useAction } from '../ui/form.tsx'
import { Notice, usePageTitle } from '../ui/parts.tsx'

const sections = [['/tests', 'Test sets'], ['/tests/checks', 'Checks'], ['/tests/review', 'Review']] as const

export const TestsHead = ({ at, children }: { at: (typeof sections)[number][0]; children?: ReactNode }) => (
  <>
    <header className="page-head"><h1>Tests</h1>{children}</header>
    <nav className="tabs section-tabs" aria-label="Tests">
      {sections.map(([to, name]) => <Link key={to} to={to} aria-current={to === at ? 'page' : undefined}>{name}</Link>)}
    </nav>
  </>
)

export const setPath = (id: string) => `/tests/sets/${encodeURIComponent(id)}`
export const versionName = (e: { version: string | null; prompt: string | null; prompt_missed?: number }) => [e.version && `Version ${e.version}`, e.prompt && (e.prompt_missed ? `${e.prompt} (not used in ${plural(e.prompt_missed, 'answer')})` : e.prompt)].filter(Boolean).join(', ') || 'No version'

function Result({ of }: { of: ExperimentSummary | undefined }) {
  if (!of) return <span className="muted">-</span>
  if (of.status === 'running' || of.status === 'waiting') return <Link to={`/experiments/${of.id}`}>Running, {of.done} of {of.total}</Link>
  return <><Link to={`/experiments/${of.id}`}>{rate(of.score.rate)}</Link> <span className="muted">{versionName(of)}, {ago(of.started_us)}</span></>
}

export function Tests({ agents }: { agents: AgentInfo[] | undefined }) {
  usePageTitle('Tests')
  const { data: sets, error } = useData<TestSetSummary[]>('sets', () => '/api/test-sets')
  const { data: experiments } = useData<ExperimentSummary[]>('experiments', () => '/api/experiments')
  const { data: lost } = useData<ExperimentSummary[]>('deleted sets', () => '/api/experiments?deleted_sets=1')
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [agent, setAgent] = useState('')
  const { busy, run, result } = useAction()

  const create = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => go(setPath((await change<TestSet>('PUT', '/api/test-sets', { name, agent })).id)))
  }
  const load = (file: File) => run(async () => go(setPath((await change<TestSet>('POST', '/api/test-sets/import', await file.text())).id)))
  const sample = () => run(async () => go(setPath((await change<{ id: string }>('POST', '/api/sample', {})).id)))
  const actions = (
    <div className="row">
      <button type="button" className="button primary" disabled={busy || adding} onClick={() => setAdding(true)}>New test set</button>
      <FileButton label="Import" disabled={busy} onFile={load} />
    </div>
  )
  return (
    <>
      <TestsHead at="/tests">{sets && sets.length > 0 && actions}</TestsHead>
      {error && error.status !== 0 && <Notice kind="error">{error.message}</Notice>}
      {result}
      {adding && (
        <form className="card form" onSubmit={create}>
          <h2>New test set</h2>
          <TextField label="Name" value={name} onChange={setName} required placeholder="Refund questions" />
          <TextField label="Agent" value={agent} onChange={setAgent} required suggestions={(agents ?? []).map((a) => a.agent)} hint="The agent that answers these questions" />
          <div className="row">
            <button type="submit" className="button primary" disabled={busy}>Create</button>
            <button type="button" className="button" onClick={() => setAdding(false)}>Cancel</button>
          </div>
        </form>
      )}
      {sets?.length === 0 && !adding && (
        <div className="card empty">
          <h2>No test sets yet</h2>
          <p>A test set is a list of questions with checks. Run it before and after a change to see whether your agent got better or worse.</p>
          <div className="row centre">
            <button type="button" className="button primary" disabled={busy} onClick={sample}>Load the sample test set</button>
            <button type="button" className="button" onClick={() => setAdding(true)}>New test set</button>
            <FileButton label="Import" disabled={busy} onFile={load} />
          </div>
          <p className="muted">The sample tests a small shop agent in English and Malay. It needs no AI model.</p>
        </div>
      )}
      {sets && sets.length > 0 && (
        <div className="card table-card">
          <table className="table">
            <thead><tr><th>Test set</th><th className="number">Examples</th><th>Latest result</th><th className="extra">Before that</th></tr></thead>
            <tbody>
              {sets.map((set) => {
                const [latest, before] = (experiments ?? []).filter((e) => e.set_id === set.id)
                return (
                  <tr key={set.id}>
                    <td><Link className="strong" to={setPath(set.id)}>{set.name}</Link><br /><span className="muted">{set.agent}</span></td>
                    <td className="number">{set.example_count}</td>
                    <td><Result of={latest} /></td>
                    <td className="extra"><Result of={before} /></td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {lost && lost.length > 0 && (
        <section className="card">
          <h2>Results of deleted test sets</h2>
          <ul className="rows">{lost.map((e) => <li key={e.id}><b>{e.set_name}</b> <Result of={e} /></li>)}</ul>
        </section>
      )}
      {sets && sets.length > 0 && <p className="muted">{plural(sets.length, 'test set')}. You can also run one from the command line: <code>npm run evals -- "name"</code></p>}
    </>
  )
}
