import { useState, type FormEvent } from 'react'
import { metrics, numberOf, periods } from '../../../server/insights/sentence.ts'
import type { AgentInfo, Alert, AlertRule, Metric } from '../../../server/types.ts'
import type { Check } from '../../../server/checks/types.ts'
import { change, useData } from '../api.ts'
import { fullTime } from '../format.ts'
import { Link } from '../router.tsx'
import { Confirm, TextField, useAction } from '../ui/form.tsx'
import { NotifySwitch } from '../ui/notify.tsx'
import { Notice, Select, usePageTitle } from '../ui/parts.tsx'
import { problemPath } from './Problems.tsx'

export const OverviewTabs = ({ at }: { at: '/' | '/alerts' }) => (
  <nav className="tabs section-tabs" aria-label="Overview">
    {([['/', 'Numbers'], ['/alerts', 'Alerts']] as const).map(([to, name]) => <Link key={to} to={to} aria-current={to === at ? 'page' : undefined}>{name}</Link>)}
  </nav>
)

type Draft = { id?: string; agent: string; metric: Metric; check_id: string; bound: string; minutes: string; min_runs: string }
const empty: Draft = { agent: '', metric: 'success', check_id: '', bound: '90', minutes: '60', min_runs: '5' }
const usual: Record<Metric, string> = { success: '90', failed_check: '10', slow: '30', cost: '5', tool_errors: '10', new_problem: '0' }
const ready = [
  { agent: null, metric: 'success', bound: 90, minutes: 60 }, { agent: null, metric: 'new_problem' }, { agent: null, metric: 'tool_errors', bound: 10, minutes: 1440 },
] as const
const readyNames = ['Success below 90% in the last hour', 'A problem is new or came back', 'Tool errors above 10% in the last 24 hours']

function RuleForm({ draft, agents, checks, onDone, onCancel }: { draft: Draft; agents: AgentInfo[]; checks: Check[]; onDone: () => void; onCancel: () => void }) {
  const [value, setValue] = useState(draft)
  const set = (more: Partial<Draft>) => setValue({ ...value, ...more })
  const { busy, run, result } = useAction()
  const { unit } = metrics[value.metric]
  const save = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => {
      await change('PUT', '/api/alert-rules', {
        ...(value.id ? { id: value.id } : {}), agent: value.agent || null, metric: value.metric, check_id: value.check_id || null,
        ...(unit ? { bound: Number(value.bound), minutes: Number(value.minutes), min_runs: Number(value.min_runs) } : {}),
      })
      onDone()
    })
  }
  const names = [...new Set([...agents.map((a) => a.agent), ...(value.agent ? [value.agent] : [])])]
  return (
    <form className="card form" onSubmit={save}>
      <h2>{value.id ? 'Change rule' : 'New rule'}</h2>
      <div className="rule-fields">
        <Select label="Warn me when" value={value.metric} onChange={(v) => set({ metric: v as Metric, bound: usual[v as Metric], min_runs: v === 'cost' ? '1' : '5' })} options={Object.entries(metrics).map(([id, { label }]) => [id, label] as const)} />
        {unit && <TextField label={unit === '$' ? 'Dollars' : unit === '%' ? 'Percent' : 'Seconds'} type="number" min={0} step="any" required value={value.bound} onChange={(bound) => set({ bound })} />}
        {unit && <Select label="In" value={value.minutes} onChange={(minutes) => set({ minutes })} options={periods.map(([m, name]) => [String(m), name] as const)} />}
        <Select label="Agent" value={value.agent} onChange={(agent) => set({ agent })} options={[['', 'All agents'], ...names.map((name) => [name, name] as const)]} />
        {value.metric === 'failed_check' && <Select label="Check" value={value.check_id} onChange={(check_id) => set({ check_id })} options={[['', 'Any check'], ...checks.map((c) => [c.id, c.name] as const)]} />}
        {unit && <TextField label="Only with at least this many runs" type="number" min={1} max={10000} required value={value.min_runs} onChange={(min_runs) => set({ min_runs })} />}
      </div>
      <div className="row"><button type="submit" className="button primary" disabled={busy}>Save</button><button type="button" className="button" onClick={onCancel}>Cancel</button></div>
      {result}
    </form>
  )
}

function AlertList({ alerts, rules }: { alerts: Alert[]; rules: AlertRule[] }) {
  return (
    <ul className="card rows">
      {alerts.map((a) => {
        const rule = rules.find((r) => r.id === a.rule_id)
        return (
          <li key={a.id}>
            <p><b>{a.sentence}</b>{a.problem_id && a.problem_title && <>: <Link to={problemPath(a.problem_id)}>{a.problem_title}</Link></>}</p>
            <p className="muted">Began {fullTime(a.started_us)}. {a.ended_us ? `Over since ${fullTime(a.ended_us)}.` : <b className="status-error">Still so{rule && !a.problem_id ? `, now ${numberOf(rule.metric, a.value, a.runs)}` : ''}.</b>}</p>
          </li>
        )
      })}
    </ul>
  )
}

export function Alerts({ agents }: { agents: AgentInfo[] | undefined }) {
  usePageTitle('Alerts')
  const { data, error, reload } = useData<{ rules: AlertRule[]; alerts: Alert[] }>('alerts', () => '/api/alerts', 5000)
  const checks = useData<Check[]>('checks', () => '/api/checks', 0).data ?? []
  const [open, setOpen] = useState<Draft | null>(null)
  const { busy, run, result } = useAction()
  const act = (work: () => Promise<unknown>) => run(async () => { await work(); reload() })
  const have = new Set(data?.rules.map((r) => r.metric))
  return (
    <>
      <header className="page-head"><h1>Overview</h1><button type="button" className="button primary" disabled={open !== null} onClick={() => setOpen(empty)}>New rule</button></header>
      <OverviewTabs at="/alerts" />
      {error && error.status !== 0 && <Notice kind="error">{error.message}</Notice>}
      {result}
      {open && <RuleForm draft={open} agents={agents ?? []} checks={checks} onCancel={() => setOpen(null)} onDone={() => { setOpen(null); reload() }} />}
      {data && (
        <>
          <h2>Rules</h2>
          {data.rules.length === 0 && <p className="muted">No rules yet, so Clearun does not warn you about anything. Add one of these, or make your own.</p>}
          {ready.some((r) => !have.has(r.metric)) && (
            <div className="row ready">{ready.map((r, i) => !have.has(r.metric) && <button key={r.metric} type="button" className="button" disabled={busy} onClick={() => act(() => change('PUT', '/api/alert-rules', r))}><b aria-hidden="true">+</b> {readyNames[i]}</button>)}</div>
          )}
          {data.rules.length > 0 && (
            <ul className="card rows">
              {data.rules.map((r) => (
                <li key={r.id} className="split">
                  <div><b>{r.sentence}</b>{r.metric !== 'new_problem' && r.min_runs > 1 && <p className="muted">Only with at least {r.min_runs} runs. With fewer, nothing is said.</p>}{!r.active && <p className="muted">Off</p>}</div>
                  <div className="row">
                    <button type="button" className="button small" disabled={busy} onClick={() => act(() => change('PUT', '/api/alert-rules', { ...r, active: !r.active }))}>{r.active ? 'Turn off' : 'Turn on'}</button>
                    <button type="button" className="button small" onClick={() => setOpen({ id: r.id, agent: r.agent ?? '', metric: r.metric, check_id: r.check_id ?? '', bound: String(r.bound), minutes: String(r.minutes), min_runs: String(r.min_runs) })}>Change</button>
                    <Confirm label="Remove" question="Remove this rule? Earlier alerts stay." yes="Remove" disabled={busy} onYes={() => act(() => change('DELETE', `/api/alert-rules/${r.id}`, {}))} />
                  </div>
                </li>
              ))}
            </ul>
          )}
          <NotifySwitch />
          <h2>Alerts</h2>
          {data.alerts.length ? <AlertList alerts={data.alerts} rules={data.rules} /> : <p className="muted">No alerts so far. Rules are measured every 30 seconds while Clearun is running.</p>}
        </>
      )}
    </>
  )
}
