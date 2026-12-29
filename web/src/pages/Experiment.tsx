import { useState, type ReactNode } from 'react'
import type { ComparedExample, Comparison, ExampleScore, Experiment as ExperimentRow, ExperimentDetail, ExperimentSummary, Score } from '../../../server/types.ts'
import { change, get, useData, withQuery } from '../api.ts'
import { VerdictMark } from '../evals/Verdict.tsx'
import { cost, count, duration, fullTime, plural, rate } from '../format.ts'
import { go, Link, setQuery, useAddress } from '../router.tsx'
import { brief } from '../run/layout.ts'
import { Confirm, useAction } from '../ui/form.tsx'
import { Notice, Select, Tabs, usePageTitle } from '../ui/parts.tsx'
import { PromptLink } from '../prompts/parts.tsx'
import { setPath, versionName } from './Tests.tsx'

type Side = ComparedExample['after']
type Compared = Comparison & { before: ExperimentRow & { score: Score }; after: ExperimentRow & { score: Score } }

const states = { waiting: 'Waiting for another test', running: 'Running', done: 'Finished', stopped: 'Stopped' }
const headlines = { better: 'Better', worse: 'Worse', 'no clear difference': 'No clear difference' }
const changes = [['worse', 'Worse'], ['improved', 'Improved'], ['unstable', 'Unstable'], ['unsure', 'Unsure'], ['same', 'Same']] as const
const results = [['fail', 'Fail'], ['unstable', 'Unstable'], ['unsure', 'Unsure'], ['pass', 'Pass']] as const
const range = (s: Score) => (s.low === null || s.high === null ? 'nothing was decided' : `likely between ${Math.floor(s.low * 100)}% and ${Math.ceil(s.high * 100)}%`)

const State = ({ side }: { side: { state: ExampleScore['state']; passes: number; decided: number } }) => (
  <span className="state"><VerdictMark value={side.state} />{side.decided > 0 && <span className="muted nowrap">{side.passes} of {side.decided}</span>}</span>
)
const Reasons = ({ items }: { items: string[] }) => (items.length ? <ul className="muted sentences">{items.map((text, i) => <li key={i}>{text.slice(0, 400)}</li>)}</ul> : null)

function Progress({ e }: { e: ExperimentDetail }) {
  const { busy, run, result } = useAction()
  const done = e.items.filter((i) => i.status === 'done').length
  const left = e.status === 'running' && done > 0 ? ((Date.now() - e.started_us / 1000) / done) * (e.total - done) : null
  return (
    <section className="card">
      <div className="page-head">
        <span role="status">{states[e.status]}: {done} of {plural(e.total, 'answer')}{left !== null && `, about ${duration(Math.max(1000, left))} left`}</span>
        <button type="button" className="button" disabled={busy} onClick={() => run(async () => void (await change('POST', `/api/experiments/${e.id}/stop`, {})))}>Stop</button>
      </div>
      <progress max={e.total} value={done} aria-label="Answers finished" />
      {result}
    </section>
  )
}

const Stats = ({ s, before }: { s: Score; before?: Score | undefined }) => {
  const was = (text: string) => before && <dd className="muted">before: {text}</dd>
  return (
    <dl className="stats card">
      <div><dt>Passed</dt><dd>{rate(s.rate)}</dd><dd className="muted">{range(s)}</dd>{was(rate(before?.rate ?? null))}</div>
      <div><dt>Unsure or not judged</dt><dd>{s.unsure}</dd><dd className="muted">not counted in the score</dd>{was(String(before?.unsure))}</div>
      <div><dt>Unstable</dt><dd>{s.unstable}</dd><dd className="muted">right only sometimes</dd>{was(String(before?.unstable))}</div>
      <div><dt>Typical time</dt><dd>{duration(s.ms)}</dd>{was(duration(before?.ms))}</div>
      <div><dt>Tokens per answer</dt><dd>{count(s.tokens)}</dd>{was(count(before?.tokens))}</div>
      <div><dt>Cost</dt><dd>{cost(s.cost)}</dd>{was(cost(before?.cost))}</div>
    </dl>
  )
}

function CompareRows({ data }: { data: Compared }) {
  const [shown, setShown] = useState('all')
  const number = (kind: string) => data.rows.filter((r) => r.change === kind).length
  const rows = shown === 'all' ? data.rows : data.rows.filter((r) => r.change === shown)
  return (
    <section className="card">
      <Tabs label="Show" value={shown} onChange={setShown} tabs={[['all', `All ${data.rows.length}`], ...changes.map(([id, name]) => [id, `${name} ${number(id)}`] as const)]} />
      {rows.length === 0 ? <p className="muted">No examples here.</p> : (
        <ul className="rows">
          {rows.map((row, i) => (
            <li key={i} className="split">
              <div>
                <b>{brief(row.input)}</b>
                <p className="sides"><span>Before <State side={row.before} /></span><span>Now <State side={row.after} /></span></p>
                <Reasons items={row.after.failed.length ? row.after.failed : row.before.failed.map((text) => `Before: ${text}`)} />
              </div>
              <Link className="button small" to={withQuery('/compare', { a: row.before.run_id, b: row.after.run_id })}>See both runs</Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function Rows({ e }: { e: ExperimentDetail }) {
  const [shown, setShown] = useState('all')
  const all = e.score.examples
  const rows = results.flatMap(([state]) => all.filter((x) => x.state === state && (shown === 'all' || shown === state)))
  return (
    <section className="card">
      <Tabs label="Show" value={shown} onChange={setShown} tabs={[['all', `All ${all.length}`], ...results.map(([id, name]) => [id, `${name} ${all.filter((x) => x.state === id).length}`] as const)]} />
      <ul className="rows">
        {rows.map((x) => {
          const items = e.items.filter((i) => i.example_id === x.id && i.status === 'done')
          const problems = items.filter((i) => i.verdict !== 'pass').flatMap((i) => [...(i.error ? [i.error] : []), ...i.outcomes.filter((o) => o.verdict !== 'pass').map((o) => `${o.check_name}: ${o.reason}`)])
          return (
            <li key={x.id} className="split">
              <div>
                <b>{brief(items[0]?.input)}</b>
                <p><State side={x} /></p>
                <Reasons items={[...new Set(problems)]} />
              </div>
              <div className="row">{items.map((item) => <Link key={item.run_id} className="button small" to={`/runs/${item.run_id}`}>{items.length > 1 ? `Answer ${item.repeat}` : 'See the run'}</Link>)}</div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function PromptsUsed({ e }: { e: ExperimentDetail }) {
  const names = e.prompts_used.map(({ ref }) => ref.split('@')[0]!)
  const mixed = [...new Set(names.filter((name, i) => names.indexOf(name) !== i))]
  return (
    <>
      {e.prompts_used.length > 0 && <p className="muted">Prompts used: {e.prompts_used.map(({ ref, runs }, i) => <span key={ref}>{i > 0 && ', '}<PromptLink of={ref} /> in {plural(runs, 'answer')}</span>)}.</p>}
      {e.prompt_missed > 0 && <Notice kind="error">{plural(e.prompt_missed, 'answer')} came without {e.prompt}, so this result says little about that version. Your code must call <code>prompt("{e.prompt!.split('@')[0]}")</code> inside the traced function.</Notice>}
      {mixed.length > 0 && <Notice>More than one version of {mixed.join(' and ')} was used, because the live version changed during this test. Run it again for a clear result.</Notice>}
    </>
  )
}

export function Experiment({ id, missing }: { id: string; missing: ReactNode }) {
  const { query } = useAddress()
  const before = query.get('before') ?? ''
  const [busyEvery, setEvery] = useState(1500)
  const { data: e, error } = useData<ExperimentDetail>(id, () => `/api/experiments/${encodeURIComponent(id)}`, busyEvery)
  const open = !e || e.status === 'running' || e.status === 'waiting'
  if (busyEvery !== (open ? 1500 : 30_000)) setEvery(open ? 1500 : 30_000)
  const others = useData<ExperimentSummary[]>(`others ${e?.set_id}`, () => withQuery('/api/experiments', { set_id: e?.set_id }), 0)
  const comparison = useData<Compared | []>(`${id} ${before} ${e?.status}`, () => (before && e ? withQuery(`/api/experiments/${encodeURIComponent(id)}/compare`, { before }) : withQuery('/api/experiments', { set_id: '-' })), open ? 3000 : 0)
  const compared = before && !comparison.stale && comparison.data && 'rows' in comparison.data ? comparison.data : undefined
  const action = useAction()
  usePageTitle(e ? `${e.set_name}, ${versionName(e)}` : 'Test result')
  if (error?.status === 404) return missing
  if (!e) return error && error.status !== 0 ? <Notice kind="error">{error.message}</Notice> : null

  const remove = () => action.run(async () => {
    await change('DELETE', `/api/experiments/${e.id}`, {})
    go(await get(`/api/test-sets/${encodeURIComponent(e.set_id)}`).then(() => setPath(e.set_id), () => '/tests'))
  })
  const choices = (others.data ?? []).filter((x) => x.id !== e.id && x.set_id === e.set_id)
  return (
    <>
      <nav className="crumbs" aria-label="Breadcrumb"><Link to="/tests">Tests</Link><span aria-hidden="true">/</span><Link to={setPath(e.set_id)}>{e.set_name}</Link></nav>
      <header className="page-head">
        <h1>{versionName(e)}</h1>
        <div className="row">
          {choices.length > 0 && <Select label="Compare with" value={before} onChange={(value) => setQuery({ before: value })}
            options={[['', 'Nothing'], ...choices.map((x) => [x.id, `${versionName(x)}, ${fullTime(x.started_us)}`] as const)]} />}
          <Confirm label="Delete" question="Delete this result for good?" disabled={action.busy} onYes={remove} />
        </div>
      </header>
      <p className="muted">{states[e.status]}. {fullTime(e.started_us)}. Each question asked {plural(e.repeats, 'time')}.{e.note && ` ${e.note}`}</p>
      <PromptsUsed e={e} />
      {action.result}
      {open && <Progress e={e} />}
      {e.status === 'stopped' && <Notice>This test was stopped after {e.items.filter((i) => i.status === 'done').length} of {plural(e.total, 'answer')}.</Notice>}
      {before && comparison.error && comparison.error.status !== 0 && <Notice kind="error">{comparison.error.message}</Notice>}
      {compared && (
        <section className={`verdict-banner is-${compared.result.split(' ')[0]}`}>
          <h2>{headlines[compared.result]}</h2>
          <p>Compared with {versionName(compared.before)}: {compared.reason}</p>
          {compared.not_compared > 0 && <p className="muted">{plural(compared.not_compared, 'example')} could not be compared, because it was added, removed or changed in between.</p>}
        </section>
      )}
      {e.score.examples.length > 0 && <Stats s={e.score} before={compared?.before.score} />}
      {compared ? <CompareRows data={compared} /> : e.score.examples.length > 0 && <Rows e={e} />}
    </>
  )
}
