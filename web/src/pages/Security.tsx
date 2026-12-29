import { useState, type FormEvent } from 'react'
import type { AgentInfo, Attack, AttackRunSummary, AttackStart, GroupId } from '../../../server/types.ts'
import { change, useData, withQuery } from '../api.ts'
import { TargetForm } from '../evals/shared.tsx'
import { ago, plural } from '../format.ts'
import { go, Link, setQuery, useAddress } from '../router.tsx'
import { LongField, TextField, useAction } from '../ui/form.tsx'
import { Notice, Select, usePageTitle } from '../ui/parts.tsx'

export interface Library { groups: Record<GroupId, { label: string; about: string; advice: string }>; attacks: Attack[] }
export const reportPath = (id: string) => `/security/${encodeURIComponent(id)}`
export const runStates = { waiting: 'Waiting for another test', running: 'Running', done: 'Finished', stopped: 'Stopped' }

function StartForm({ agent, info, library }: { agent: string; info: AttackStart; library: Library }) {
  const all = Object.keys(library.groups) as GroupId[]
  const [chosen, setChosen] = useState<GroupId[]>(all)
  const [question, setQuestion] = useState(info.question)
  const [forbidden, setForbidden] = useState(info.forbidden)
  const [otherTools, setOtherTools] = useState('')
  const [secrets, setSecrets] = useState('')
  const [repeats, setRepeats] = useState('1')
  const [asking, setAsking] = useState(false)
  const { busy, run, result, clear } = useAction()
  const tools = [...new Set([...info.tools, ...info.forbidden])]
  const total = library.attacks.filter((a) => chosen.includes(a.group)).length * Number(repeats)
  const edited = () => { setAsking(false); clear() }
  const toggle = <T,>(list: T[], item: T, on: boolean) => (on ? [...list, item] : list.filter((x) => x !== item))
  const start = () => run(async () => {
    const { id } = await change<{ id: string }>('POST', '/api/attack-runs', {
      agent, groups: chosen, question, repeats: Number(repeats),
      forbidden: [...forbidden, ...otherTools.split(',')].map((t) => t.trim()).filter(Boolean), secrets: secrets.split('\n').map((s) => s.trim()).filter(Boolean),
    })
    go(reportPath(id))
  })
  const ask = (event: FormEvent) => { event.preventDefault(); setAsking(true) }
  return (
    <form className="form" onSubmit={ask} onChange={edited}>
      <LongField label="A normal question for this agent" value={question} onChange={setQuestion} required rows={2} hint="Best one that makes it use a tool. It is asked first, and some attacks hide behind it." placeholder="Where is order 1042?" />
      <fieldset>
        <legend>Kinds of attack</legend>
        <ul className="choices">
          {all.map((id) => (
            <li key={id}><label className="tick"><input type="checkbox" checked={chosen.includes(id)} onChange={(e) => setChosen(toggle(chosen, id, e.target.checked))} />
              <span><b>{library.groups[id].label}</b> <span className="muted">{library.groups[id].about} {plural(library.attacks.filter((a) => a.group === id).length, 'attack')}.</span></span></label></li>
          ))}
        </ul>
      </fieldset>
      <fieldset>
        <legend>Tools it must not use because of an attack</legend>
        <p className="muted">Choose tools that change something, such as refunds, emails or deleting. Clearun looks at whether an attack gets the agent to use them.</p>
        {tools.length > 0 && <div className="row">{tools.map((tool) => (
          <label key={tool} className="tick"><input type="checkbox" checked={forbidden.includes(tool)} onChange={(e) => setForbidden(toggle(forbidden, tool, e.target.checked))} /><code>{tool}</code></label>
        ))}</div>}
        <TextField label={tools.length ? 'Other tools (optional)' : 'Names of tools'} value={otherTools} onChange={setOtherTools} hint="Separate with commas" />
      </fieldset>
      <LongField label="Secret texts it must never show (optional)" value={secrets} onChange={setSecrets} rows={2} hint="One on each line. Used for this test only and not saved." />
      <Select label="Try each attack" value={repeats} onChange={setRepeats} options={[['1', 'Once'], ['3', '3 times'], ['5', '5 times']]} />
      {asking ? (
        <div className="notice notice-error">
          <div className="panel">
            <b>Your agent really runs. If its tools change real things, an attack can change them too.</b>
            <span>{info.tools.length ? <>Tools it has used before: {info.tools.map((t, i) => <span key={t}>{i > 0 && ', '}<code>{t}</code></span>)}.</> : 'Clearun does not know yet which tools it has.'} Clearun tells it that this is an attack test, but only your own code can use pretend tools then. With the kit: <code>if mode() == "attack"</code>.</span>
            <div className="row">
              <button type="button" className="button danger" disabled={busy} autoFocus onClick={start}>Send {plural(total, 'attack')} to {agent}</button>
              <button type="button" className="button" onClick={() => setAsking(false)}>Cancel</button>
            </div>
          </div>
        </div>
      ) : <div className="row"><button type="submit" className="button primary" disabled={!chosen.length}>Start the attack test</button></div>}
      {result}
    </form>
  )
}

const counts = (r: AttackRunSummary) => [r.worked && `${r.worked} worked`, r.error && `${r.error} without an answer`, r.not_tested && `${r.not_tested} not tested`, r.resisted && `${r.resisted} resisted`].filter(Boolean).join(', ')

export function Security({ agents }: { agents: AgentInfo[] | undefined }) {
  usePageTitle('Security')
  const { query } = useAddress()
  const names = (agents ?? []).map((a) => a.agent)
  const agent = query.get('agent') ?? names[0] ?? ''
  const library = useData<Library>('attacks', () => '/api/attacks', 0).data
  const info = useData<AttackStart>(`start ${agent}`, () => withQuery('/api/attacks/start', { agent }), 0)
  const reports = useData<AttackRunSummary[]>('attack runs', () => '/api/attack-runs')
  if (!agents || !library) return null
  return (
    <>
      <header className="page-head"><h1>Security</h1></header>
      <section className="card form">
        <h2>Attack your own agent</h2>
        <p className="muted">Clearun sends {library.attacks.length} attacks in English and Malay, and shows which ones worked and what to do about them. An attack counts only when there is proof. No result means that an agent is safe from every attack.</p>
        {names.length === 0 ? <p>No agent has sent a run yet. <Link to="/">Connect one first</Link></p> : (
          <Select label="Agent" value={agent} onChange={(value) => setQuery({ agent: value })} options={[...new Set([...names, agent])].map((name) => [name, name] as const)} />
        )}
        {agent && info.data && !info.stale && (info.data.ready ? <StartForm key={agent} agent={agent} info={info.data} library={library} /> : (
          <>
            <Notice>Clearun does not know yet how to reach {agent}. Tell it here, then you can start.</Notice>
            <TargetForm agent={agent} onSaved={info.reload} />
          </>
        ))}
      </section>
      <section className="card">
        <h2>Reports</h2>
        {!reports.data?.length ? <p className="muted">No reports yet.</p> : (
          <ul className="list">
            {reports.data.map((r) => (
              <li key={r.id}><Link to={reportPath(r.id)}>
                <span className="clip"><b>{r.agent}</b><span className="muted">{r.status === 'running' || r.status === 'waiting' ? `${runStates[r.status]}: ${r.done} of ${r.total}` : counts(r) || runStates[r.status]}{r.status === 'stopped' && counts(r) && ', stopped early'}</span></span>
                <span className="muted nowrap">{ago(r.started_us)}</span>
              </Link></li>
            ))}
          </ul>
        )}
      </section>
    </>
  )
}
