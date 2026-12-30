import type { ReactNode } from 'react'
import type { ProblemDetail, ProblemState } from '../../../server/types.ts'
import { change, useData, withQuery } from '../api.ts'
import { ago, count, fullTime, percent, plural } from '../format.ts'
import { Link } from '../router.tsx'
import { useAction } from '../ui/form.tsx'
import { ColumnChart } from '../ui/LineChart.tsx'
import { Notice, usePageTitle } from '../ui/parts.tsx'

const words: Record<ProblemState, string> = { open: 'Open', fixed: 'Fixed', ignored: 'Ignored' }
const asText = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value, null, 2))
const runPath = (id: string, step: string | null) => withQuery(`/runs/${encodeURIComponent(id)}`, { step: step ?? undefined })

export function Problem({ id, missing }: { id: string; missing: ReactNode }) {
  const { data: problem, error, reload } = useData<ProblemDetail>(id, () => `/api/problems/${encodeURIComponent(id)}`)
  usePageTitle(problem?.title ?? 'Problem')
  const { busy, run, result } = useAction()
  if (error?.status === 404) return missing
  if (!problem) return error && error.status !== 0 ? <Notice kind="error">{error.message}</Notice> : null

  const { step, advice } = problem
  const mark = (state: ProblemState) => run(async () => {
    await change('PUT', `/api/problems/${encodeURIComponent(id)}`, { state })
    reload()
  })
  return (
    <>
      <header className="run-head">
        <p className="crumbs"><Link to="/problems">Problems</Link></p>
        <h1>{problem.title}</h1>
        <div className="run-facts">
          <b>{words[problem.state]}</b>
          {problem.back_us && <span className="status-error">Came back {ago(problem.back_us)}</span>}
          <span>{problem.agent}</span>
          <span>{plural(problem.runs, 'run')}, {percent(problem.runs, problem.agent_runs)} of all in this time</span>
          <span>First in {problem.first_version ? `version ${problem.first_version}` : 'a run without a version'}, {fullTime(problem.first_us)}</span>
        </div>
      </header>
      <div className="row actions">
        {problem.state === 'open' ? (
          <>
            <button type="button" className="button" disabled={busy} onClick={() => mark('fixed')}>Mark as fixed</button>
            <button type="button" className="button" disabled={busy} onClick={() => mark('ignored')}>Ignore</button>
          </>
        ) : <button type="button" className="button" disabled={busy} onClick={() => mark('open')}>Open again</button>}
      </div>
      {result}

      <div className="two-columns">
        <section className="card">
          <h2>What happened</h2>
          <p>{advice.what}</p>
          {step ? (
            <>
              <h3>Where it began</h3>
              <p><Link to={runPath(step.run_id, step.id)}>{step.name}</Link> <span className="muted">in the newest example</span></p>
              {step.input !== null && <><h4>Input</h4><pre className="content short">{asText(step.input)}</pre></>}
              {step.error && <><h4>Error</h4><pre className="content short">{step.error}</pre></>}
            </>
          ) : <p className="muted">No single step can be blamed. Start with the answer in an example.</p>}
        </section>
        <section className="card">
          <h2>What usually helps</h2>
          <ol className="steps-list">{advice.steps.map((text) => <li key={text}>{text}</li>)}</ol>
        </section>
      </div>

      <section className="card">
        <h2>Examples</h2>
        <ul className="list">
          {problem.examples.map((e) => (
            <li key={e.run_id}>
              <Link to={runPath(e.run_id, e.step_id)}>
                <span className="clip"><b>{e.preview || 'No input'}</b><span className="muted">{e.detail}</span></span>
                <span className="muted nowrap">{e.version && `${e.version}, `}{ago(e.start_us)}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
      <section className="card"><ColumnChart title="Runs with this problem" name="Runs" least={2} buckets={problem.over_time} format={count} value={(b) => b.runs} /></section>
    </>
  )
}
