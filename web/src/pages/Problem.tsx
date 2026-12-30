import { useRef, useState, type ReactNode } from 'react'
import type { ProblemDetail, ProblemState, Suggestion } from '../../../server/types.ts'
import { change, get, useData, withQuery } from '../api.ts'
import { ago, count, fullTime, percent, plural } from '../format.ts'
import { Link } from '../router.tsx'
import { useAction } from '../ui/form.tsx'
import { ColumnChart } from '../ui/LineChart.tsx'
import { CopyButton, Notice, usePageTitle } from '../ui/parts.tsx'

const words: Record<ProblemState, string> = { open: 'Open', fixed: 'Fixed', ignored: 'Ignored' }
const asText = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value, null, 2))
const runPath = (id: string, step: string | null) => withQuery(`/runs/${encodeURIComponent(id)}`, { step: step ?? undefined })

const places: Record<Suggestion['where'], string> = { prompt: 'The prompt', code: 'The code', tool: 'The tool', unknown: 'Not clear from the runs' }

/** The local AI is asked only when the button is pressed. */
function Idea({ id, suggestion, reload }: { id: string; suggestion: Suggestion | null; reload: () => void }) {
  const { busy, run, result } = useAction()
  const stop = useRef<AbortController | null>(null)
  const ask = () => run(async () => {
    stop.current = new AbortController()
    try {
      await change('POST', `/api/problems/${encodeURIComponent(id)}/explain`, {}, stop.current.signal)
    } catch (error) {
      if (stop.current.signal.aborted) return 'Stopped.'
      throw error
    }
    reload()
  })
  return (
    <section className="card">
      <h2>Explanation from the local AI</h2>
      {suggestion ? (
        <>
          <dl className="idea"><dt>Likely cause</dt><dd>{suggestion.cause}</dd><dt>What to change</dt><dd>{suggestion.change}</dd><dt>Where</dt><dd>{places[suggestion.where]}</dd></dl>
          <p className="muted">From {suggestion.model}, {ago(suggestion.at_us)}. It is a small model and can be wrong, so check it against an example.</p>
        </>
      ) : <p className="muted">A small model on this computer reads up to three examples and says what the cause could be. Nothing leaves your computer.</p>}
      <div className="row">
        <button type="button" className="button" disabled={busy} onClick={ask}>{busy ? 'Reading the examples...' : suggestion ? 'Explain again' : 'Explain'}</button>
        {busy && <button type="button" className="button" onClick={() => stop.current?.abort()}>Stop</button>}
      </div>
      {result}
    </section>
  )
}

function ForAssistant({ id }: { id: string }) {
  const [show, setShow] = useState(false)
  const text = async () => (await get<{ text: string }>(withQuery(`/api/problems/${encodeURIComponent(id)}/copy`, { private: show ? 'show' : undefined }))).text
  return (
    <section className="card">
      <h2>Fix it with a coding assistant</h2>
      <p>Copies one text with the problem, up to three examples and how to check the fix. Paste it into the assistant that works on your agent.</p>
      <label className="tick"><input type="checkbox" checked={!show} onChange={(event) => setShow(!event.target.checked)} />Hide email addresses, phone, MyKad and card numbers, and keys</label>
      <p className="muted">Names and street addresses are not recognized, so read the text before you share it.</p>
      {show && <Notice kind="error">The text now has everything from the examples in it. Many assistants send it to a company.</Notice>}
      <div className="row"><CopyButton key={String(show)} text={text} label="Copy for a coding assistant" /></div>
    </section>
  )
}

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

      <div className="two-columns">
        <Idea id={id} suggestion={problem.suggestion} reload={reload} />
        <ForAssistant id={id} />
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
