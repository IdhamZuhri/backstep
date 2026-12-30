import { useState, type FormEvent } from 'react'
import { kinds, type Check } from '../../../server/checks/types.ts'
import type { AgentInfo, LiveCheck } from '../../../server/types.ts'
import { change, useData } from '../api.ts'
import { count, plural } from '../format.ts'
import { Link } from '../router.tsx'
import { TextField, useAction } from '../ui/form.tsx'
import { Select } from '../ui/parts.tsx'

/** Checks that new runs get by themselves. */
export function LiveChecks({ checks }: { checks: Check[] }) {
  const { data: agents } = useData<AgentInfo[]>('agents', () => '/api/agents')
  const { data, reload } = useData<{ checks: LiveCheck[]; waiting: number }>('live-checks', () => '/api/live-checks')
  const [chosen, setChosen] = useState({ agent: '', check: '', percent: '100' })
  const { busy, run, result } = useAction()
  const usable = checks.filter((c) => c.kind !== 'equals' && c.kind !== 'same_meaning')
  if (!data || !agents?.length || !usable.length) return null
  const agent = chosen.agent || agents[0]!.agent
  const check = usable.find((c) => c.id === chosen.check) ?? usable[0]!
  const add = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => {
      await change('PUT', '/api/live-checks', { agent, check_id: check.id, percent: Number(chosen.percent) })
      reload()
    })
  }
  const remove = (live: LiveCheck) => run(async () => {
    await change('DELETE', '/api/live-checks', { agent: live.agent, check_id: live.check_id })
    reload()
  })
  return (
    <section className="card">
      <h2>Check new runs automatically</h2>
      <p className="muted">Off until you add a check here. Only real runs that ended well are checked, from now on. Tests and attacks are left out.</p>
      {data.checks.length > 0 && (
        <table className="table compact">
          <thead><tr><th>Agent</th><th>Check</th><th className="number">New runs</th><th>Left out</th><th><span className="hidden">Remove</span></th></tr></thead>
          <tbody>
            {data.checks.map((live) => (
              <tr key={`${live.agent} ${live.check_id}`}>
                <td>{live.agent}</td><td>{live.check_name}</td><td className="number">{live.percent}%</td>
                <td>{live.skipped ? `${count(live.skipped)}, the local AI was too busy` : <span className="muted">none</span>}</td>
                <td className="number"><button type="button" className="button small" disabled={busy} onClick={() => remove(live)} aria-label={`Stop checking ${live.agent} with ${live.check_name}`}>Stop</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <form className="row live-form" onSubmit={add}>
        <Select label="Agent" value={agent} onChange={(value) => setChosen({ ...chosen, agent: value })} options={agents.map((a) => [a.agent, a.agent] as const)} />
        <Select label="Check" value={check.id} onChange={(value) => setChosen({ ...chosen, check: value })} options={usable.map((c) => [c.id, c.name] as const)} />
        <TextField label="Percentage of new runs" type="number" min={1} max={100} required value={chosen.percent} onChange={(value) => setChosen({ ...chosen, percent: value })} />
        <button type="submit" className="button" disabled={busy}>{data.checks.some((l) => l.agent === agent && l.check_id === check.id) ? 'Change' : 'Add'}</button>
      </form>
      {kinds[check.kind].by === 'ai' && <p className="muted">This check is judged by the local AI, one run at a time, when nothing else needs it. Choose a small percentage for a busy agent.</p>}
      {data.waiting > 0 && <p className="muted" role="status">{plural(data.waiting, 'run')} waiting for the local AI.</p>}
      {result}
      {data.checks.length > 0 && <p><Link to="/runs?checks=failed">See runs that failed a check</Link></p>}
    </section>
  )
}
