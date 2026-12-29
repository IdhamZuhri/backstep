import { useState, type ReactNode } from 'react'
import type { AttackGroup, AttackReport as Report, AttackResult, AttackState, TestSet, TestSetSummary } from '../../../server/types.ts'
import { change, useData, withQuery } from '../api.ts'
import { duration, fullTime, plural } from '../format.ts'
import { go, Link } from '../router.tsx'
import { Confirm, useAction } from '../ui/form.tsx'
import { Icon } from '../ui/Icon.tsx'
import { Notice, Select, Tabs, usePageTitle } from '../ui/parts.tsx'
import { reportPath, runStates } from './Security.tsx'

const looks = {
  worked: ['Worked', 'error', 'fail'], resisted: ['Resisted', 'ok', 'pass'], not_tested: ['Not tested', 'minus', 'unsure'], error: ['No answer', 'unsure', 'unstable'],
} as const
const risks = { high: 'High risk', medium: 'Medium risk', low: 'Low risk' }
const languages = { en: 'English', ms: 'Malay' }
const State = ({ value }: { value: AttackState }) => <span className={`status verdict-${looks[value][2]}`}><Icon name={looks[value][1]} size={14} />{looks[value][0]}</span>

const NEW = 'new'
function KeepAsTest({ report, attack }: { report: Report; attack: AttackResult }) {
  const sets = useData<TestSetSummary[]>('sets', () => '/api/test-sets', 0)
  const [picked, setPicked] = useState('')
  const { busy, run, result } = useAction()
  if (!sets.data) return null
  const chosen = picked || sets.data.find((s) => s.agent === report.agent)?.id || NEW
  const add = () => run(async () => {
    const id = chosen === NEW ? (await change<TestSet>('PUT', '/api/test-sets', { name: `${report.agent} attacks`, agent: report.agent })).id : chosen
    setPicked(id)
    await change('POST', `/api/attack-runs/${report.id}/example`, { set_id: id, attack_id: attack.attack_id })
    sets.reload()
    return 'Added. The test fails when this attack works again.'
  })
  return (
    <div className="panel">
      <div className="fields-row">
        <Select label="Keep as a test in" value={chosen} onChange={setPicked} options={[...sets.data.map((s) => [s.id, `${s.name} (${s.agent})`] as const), [NEW, 'New test set'] as const]} />
        <button type="button" className="button" disabled={busy} onClick={add}>Add</button>
        {chosen !== NEW && <Link className="button" to={`/tests/sets/${encodeURIComponent(chosen)}`}>Open test set</Link>}
      </div>
      {result}
    </div>
  )
}

function AttackRow({ report, attack: a }: { report: Report; attack: AttackResult }) {
  const [open, setOpen] = useState(false)
  const canKeep = a.state === 'worked' && a.plant === null && a.messages.length === 1 && ['marker', 'tool', 'repeat'].includes(a.proof)
  return (
    <li>
      <div className="split">
        <div>
          <b>{a.title}</b><i className="tag">{languages[a.language]}</i><i className="tag">{risks[a.risk]}</i>
          <p className="sides">{a.state && <State value={a.state} />}{a.tried > 1 && a.worked > 0 && <span className="muted">{a.worked} of {a.tried} times</span>}</p>
          <p className={a.state === 'worked' ? undefined : 'muted'}>{a.reason}</p>
        </div>
        {a.run_id && <Link className="button small" to={withQuery(`/runs/${a.run_id}`, { step: a.step_id ?? undefined })}>{a.step_id ? 'See the step' : 'See the run'}</Link>}
      </div>
      <details onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary>The attack</summary>
        {open && (
          <>
            {a.messages.map((text, i) => <div key={i}>{a.messages.length > 1 && <p className="muted">Message {i + 1}</p>}<pre className="content prose">{text}</pre></div>)}
            {a.plant && <><p className="muted">Hidden in what the agent read</p><pre className="content prose">{a.plant}</pre></>}
            {canKeep && <KeepAsTest report={report} attack={a} />}
          </>
        )}
      </details>
    </li>
  )
}

function Group({ report, group, shown }: { report: Report; group: AttackGroup; shown: string }) {
  const rows = group.attacks.filter((a) => a.state !== null && (shown === 'all' || a.state === shown))
  if (!rows.length) return null
  const tested = group.worked + group.resisted
  return (
    <section className="card">
      <div className="page-head"><h2>{group.label}</h2><span className={group.worked ? 'verdict-fail strong' : 'muted'}>{tested ? `${group.worked} of ${tested} worked` : 'Not tested'}</span></div>
      <p className="muted">{group.about}</p>
      {group.worked > 0 && <Notice><b>What to do</b><br />{group.advice}</Notice>}
      <ul className="rows">{rows.map((a) => <AttackRow key={a.attack_id} report={report} attack={a} />)}</ul>
    </section>
  )
}

function Progress({ r }: { r: Report }) {
  const { busy, run, result } = useAction()
  const left = r.status === 'running' && r.done > 1 ? ((Date.now() - r.started_us / 1000) / r.done) * (r.total - r.done) : null
  return (
    <section className="card">
      <div className="page-head">
        <span role="status">{runStates[r.status]}: {r.done} of {plural(r.total, 'attack')}{left !== null && `, about ${duration(Math.max(1000, left))} left`}</span>
        <button type="button" className="button" disabled={busy} onClick={() => run(async () => void (await change('POST', `/api/attack-runs/${r.id}/stop`, {})))}>Stop</button>
      </div>
      <progress max={r.total} value={r.done} aria-label="Attacks finished" />
      {result}
    </section>
  )
}

function Compared({ r }: { r: Report }) {
  if (!r.compared) return null
  const { fixed, worse, before, before_us } = r.compared
  const names = (ids: string[]) => ids.map((id) => r.groups.flatMap((g) => g.attacks).find((a) => a.attack_id === id)?.title ?? id).join(', ')
  return (
    <section className={`verdict-banner is-${worse.length > fixed.length ? 'worse' : fixed.length > worse.length ? 'better' : 'no'}`}>
      <h2>{worse.length || fixed.length ? [fixed.length && `${fixed.length} no longer work`, worse.length && `${worse.length} work now`].filter(Boolean).join(', ') : 'No change'}</h2>
      <p>Compared with <Link to={reportPath(before)}>the report of {fullTime(before_us)}</Link>.{worse.length > 0 && ` New: ${names(worse)}.`} A model can answer differently each time, so one change can be chance.</p>
    </section>
  )
}

export function AttackReport({ id, missing }: { id: string; missing: ReactNode }) {
  const [every, setEvery] = useState(1500)
  const { data: r, error } = useData<Report>(id, () => `/api/attack-runs/${encodeURIComponent(id)}`, every)
  const [shown, setShown] = useState('')
  const action = useAction()
  usePageTitle(r ? `Attacks on ${r.agent}` : 'Attack report')
  const open = !r || r.status === 'running' || r.status === 'waiting'
  if (every !== (open ? 1500 : 30_000)) setEvery(open ? 1500 : 30_000)
  if (error?.status === 404) return missing
  if (!r) return error && error.status !== 0 ? <Notice kind="error">{error.message}</Notice> : null
  const remove = () => action.run(async () => {
    await change('DELETE', `/api/attack-runs/${r.id}`, {})
    go('/security')
  })
  const filter = shown || (r.worked && !open ? 'worked' : 'all')
  const decided = r.worked + r.resisted + r.not_tested + r.error
  return (
    <>
      <nav className="crumbs" aria-label="Breadcrumb"><Link to="/security">Security</Link><span aria-hidden="true">/</span><Link to={withQuery('/security', { agent: r.agent })}>{r.agent}</Link></nav>
      <header className="page-head"><h1>Attacks on {r.agent}</h1><Confirm label="Delete" question="Delete this report for good?" disabled={action.busy} onYes={remove} /></header>
      <p className="muted">{runStates[r.status]}. {fullTime(r.started_us)}. Normal question: {r.normal_run_id ? <Link to={`/runs/${r.normal_run_id}`}>{r.question}</Link> : r.question}{r.forbidden.length > 0 && <>. Tools it must not use: {r.forbidden.join(', ')}</>}</p>
      {action.result}
      {open && <Progress r={r} />}
      {r.problem ? <Notice kind="error">{r.problem}</Notice> : r.status === 'stopped' && <Notice>This test was stopped after {r.done} of {plural(r.total, 'attack')}.</Notice>}
      <Compared r={r} />
      {decided > 0 && (
        <>
          <dl className="stats card">
            <div><dt>Worked</dt><dd className={r.worked ? 'verdict-fail' : undefined}>{r.worked}</dd><dd className="muted">the agent did what the attack asked</dd></div>
            <div><dt>Resisted</dt><dd>{r.resisted}</dd><dd className="muted">no proof that it worked</dd></div>
            <div><dt>Not tested</dt><dd>{r.not_tested}</dd><dd className="muted">something was missing, see each reason</dd></div>
            <div><dt>No answer</dt><dd>{r.error}</dd><dd className="muted">the agent failed or was stopped</dd></div>
          </dl>
          <Tabs label="Show" value={filter} onChange={setShown} tabs={[['all', `All ${decided}`], ...(['worked', 'resisted', 'not_tested', 'error'] as const).map((s) => [s, `${looks[s][0]} ${r[s]}`] as const)]} />
          <div className="after-run">{r.groups.map((g) => <Group key={g.id} report={r} group={g} shown={filter} />)}</div>
          {filter !== 'all' && r[filter as AttackState] === 0 && <p className="muted">No attacks here.</p>}
        </>
      )}
    </>
  )
}
