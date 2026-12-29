import { useState } from 'react'
import { privateKinds, type PrivateKind } from '../../../server/checks/types.ts'
import type { AgentInfo, HideSetting, Price } from '../../../server/types.ts'
import { change, get, useData } from '../api.ts'
import { aiProblem, TargetForm, useAi } from '../evals/shared.tsx'
import { count, plural } from '../format.ts'
import { Link } from '../router.tsx'
import { Connect } from '../ui/Connect.tsx'
import { FileButton, Section, TextField, useAction } from '../ui/form.tsx'
import { Code, CopyButton, Notice, Select, usePageTitle } from '../ui/parts.tsx'
import { setTheme, themes, useTheme, type Theme } from '../ui/theme.tsx'

interface Saved { url: string; key: string; version: string; data_dir: string | null; prices: Price[]; keep_days: number | null; judge_model: string; hide: HideSetting }

function Connection({ saved, reload }: { saved: Saved; reload: () => void }) {
  const [shown, setShown] = useState(false)
  const [asking, setAsking] = useState(false)
  const { busy, run, result } = useAction()
  const renew = async () => {
    await run(async () => {
      await change('POST', '/api/settings/key', {})
      return 'The new key works now. Update CLEARUN_KEY for each agent.'
    })
    setAsking(false)
    reload()
  }
  return (
    <Section title="Connection" about="Agents use this address and key to send their runs. Keep the key private.">
      <dl className="facts wide">
        <div><dt>Address</dt><dd className="row"><code>{saved.url}</code><CopyButton text={saved.url} label="Copy address" /></dd></div>
        <div>
          <dt>Key</dt>
          <dd className="row">
            <code>{shown ? saved.key : '•'.repeat(16)}</code>
            <button type="button" className="button small" aria-pressed={shown} onClick={() => setShown(!shown)}>{shown ? 'Hide key' : 'Show key'}</button>
            <CopyButton text={saved.key} label="Copy key" />
          </dd>
        </div>
      </dl>
      {asking ? (
        <div className="selection">
          <b>Create a new key? Agents that use the old key cannot send runs until you update them.</b>
          <button type="button" className="button danger" disabled={busy} onClick={renew}>Create new key</button>
          <button type="button" className="button" onClick={() => setAsking(false)}>Keep the old key</button>
        </div>
      ) : <button type="button" className="button" onClick={() => setAsking(true)}>Create a new key</button>}
      {result}
      <SetupSteps key={saved.key} />
    </Section>
  )
}

function SetupSteps() {
  const [open, setOpen] = useState(false)
  return <details className="more-filters" onToggle={(event) => setOpen(event.currentTarget.open)}><summary>How to connect an agent (shows your key)</summary>{open && <Connect />}</details>
}

interface PriceText { id: number; model: string; input: string; output: string }
let nextId = 0
const toText = (p?: Price): PriceText => ({ id: nextId++, model: p?.model ?? '', input: String(p?.input_per_million ?? ''), output: String(p?.output_per_million ?? '') })

function Prices({ saved, reload }: { saved: Saved; reload: () => void }) {
  const [rows, setRows] = useState(() => saved.prices.map(toText))
  const { busy, run, result } = useAction()
  const edit = (id: number, field: 'model' | 'input' | 'output', value: string) => setRows((old) => old.map((row) => (row.id === id ? { ...row, [field]: value } : row)))
  const save = () => run(async () => {
    const used = rows.filter((row) => row.model.trim() || row.input || row.output)
    const names = used.map((row) => row.model.trim())
    const twice = names.find((name, i) => names.indexOf(name) !== i)
    if (twice) throw new Error(`${twice} is in the list twice.`)
    if (used.some((row) => row.input === '' || row.output === '')) throw new Error('Fill in both prices for each model. Use 0 for a free model.')
    const { filled } = await change<{ filled: number }>('PUT', '/api/settings', { prices: used.map((row) => ({ model: row.model.trim(), input_per_million: Number(row.input), output_per_million: Number(row.output) })) })
    setRows(used)
    reload()
    return `Prices saved.${filled ? ` ${plural(filled, 'earlier run')} had a blank cost that is now filled in.` : ''}`
  })
  return (
    <Section title="Model prices" about="In dollars for one million tokens, used to work out the cost of a run. Changing a price does not change costs that are already known. A model that is not listed shows no cost, unless the agent sends one.">
      <form onSubmit={(event) => { event.preventDefault(); void save() }}>
        {rows.length > 0 && (
          <table className="table compact prices">
            <thead><tr><th>Model name</th><th>Input ($)</th><th>Output ($)</th><th><span className="hidden">Remove</span></th></tr></thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={row.id}>
                  <td className="field"><input aria-label={`Model ${i + 1} name`} value={row.model} onChange={(e) => edit(row.id, 'model', e.target.value)} /></td>
                  {(['input', 'output'] as const).map((side) => (
                    <td key={side}><span className="field"><input aria-label={`Model ${i + 1} ${side} price`} type="number" min="0" step="any" value={row[side]} onChange={(e) => edit(row.id, side, e.target.value)} /></span></td>
                  ))}
                  <td><button type="button" className="button small" aria-label={`Remove ${row.model || `model ${i + 1}`}`} onClick={() => setRows(rows.filter((r) => r.id !== row.id))}>Remove</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="row">
          <button type="button" className="button" onClick={() => setRows([...rows, toText()])}>Add a model</button>
          <button type="submit" className="button primary" disabled={busy}>Save prices</button>
        </div>
      </form>
      {result}
    </Section>
  )
}

function Cleanup({ saved, reload }: { saved: Saved; reload: () => void }) {
  const [days, setDays] = useState(String(saved.keep_days ?? 30))
  const [on, setOn] = useState(saved.keep_days !== null)
  const [asking, setAsking] = useState<number | null>(null)
  const { busy, run, result, clear } = useAction()
  const store = async (keep_days: number | null) => {
    await run(async () => {
      const { deleted } = await change<{ deleted: number }>('PUT', '/api/settings', { keep_days })
      return keep_days === null ? 'Automatic deletion is off. Every run is kept.' : `Saved. ${plural(deleted, 'run')} deleted.`
    })
    setAsking(null)
    reload()
  }
  const save = () => {
    if (!on) return store(null)
    return run(async () => {
      const old = await get<{ count: number }>(`/api/settings/old-runs?days=${encodeURIComponent(days)}`)
      setAsking(old.count)
      return `${plural(old.count, 'run')} started more than ${days} days ago.`
    })
  }
  return (
    <Section title="Automatic deletion" about="Off unless you turn it on. Old runs are deleted when Clearun starts, and then once a day.">
      <form className="row" onSubmit={(event) => { event.preventDefault(); void save() }}>
        <label className="tick"><input type="checkbox" checked={on} onChange={(event) => { setOn(event.target.checked); setAsking(null); clear() }} />Delete runs older than</label>
        <span className="field days"><input aria-label="Days" type="number" min="1" max="3650" required disabled={!on} value={days} onChange={(event) => { setDays(event.target.value); setAsking(null); clear() }} /></span>
        <span>days</span>
        <button type="submit" className="button" disabled={busy || (!on && saved.keep_days === null)}>Save</button>
      </form>
      {result}
      {asking !== null && (
        <div className="selection">
          <b>{asking ? `Delete ${plural(asking, 'run')} for good now, and` : 'Turn this on and'} delete later runs when they are {plural(Number(days), 'day')} old?</b>
          <button type="button" className="button danger" disabled={busy} onClick={() => store(Number(days))}>{asking ? 'Delete and turn on' : 'Turn on'}</button>
          <button type="button" className="button" onClick={() => { setAsking(null); clear() }}>Cancel</button>
        </div>
      )}
    </Section>
  )
}

function Data({ saved }: { saved: Saved }) {
  const { busy, run, result } = useAction()
  const [path, setPath] = useState('')
  const backup = () => run(async () => {
    const made = await change<{ path: string; bytes: number }>('POST', '/api/backup', {})
    setPath(made.path)
    return `Backup saved (${(made.bytes / 1e6).toFixed(1)} MB). To keep it safe, copy it to another disk.`
  })
  const load = (file: File) => run(async () => {
    const { runs, rejected } = await change<{ runs: number; rejected: { reason: string }[] }>('POST', '/api/import', await file.text())
    return `${plural(runs, 'run')} imported.${rejected.length ? ` ${count(rejected.length)} skipped: ${rejected[0]!.reason}` : ''}`
  })
  return (
    <Section title="Your data" about={`Everything stays on this computer${saved.data_dir ? `, in ${saved.data_dir}` : ''}.`}>
      <div className="row">
        <button type="button" className="button" disabled={busy} onClick={backup}>Back up everything</button>
        <FileButton label="Import runs" disabled={busy} onFile={load} />
      </div>
      {result}
      {path && <Code text={path} />}
      <p className="muted">To export, select runs on the <Link to="/runs">Runs page</Link>. To restore a backup, stop Clearun and replace clearun.db in the data folder with the backup file. Delete clearun.db-wal and clearun.db-shm if they are there.</p>
    </Section>
  )
}

const kindNames: Record<PrivateKind, string> = { email: 'Email addresses', phone: 'Phone numbers', mykad: 'MyKad numbers', card: 'Card numbers', key: 'Secret keys' }

function Hiding({ saved, reload }: { saved: Saved; reload: () => void }) {
  const [kinds, setKinds] = useState(saved.hide.kinds)
  const [allow, setAllow] = useState(saved.hide.allow.join(', '))
  const [asking, setAsking] = useState(false)
  const { busy, run, result, clear } = useAction()
  const more = kinds.some((kind) => !saved.hide.kinds.includes(kind))
  const store = () => run(async () => {
    await change('PUT', '/api/settings', { hide: { kinds, allow: allow.split(',').map((word) => word.trim()).filter(Boolean) } })
    setAsking(false)
    reload()
    return kinds.length ? 'Saved. This works for runs that arrive from now on.' : 'Saved. Nothing is hidden.'
  })
  return (
    <Section title="Hide private data" about="Replaces private data in new runs before they are saved, for example by [hidden: email]. Runs that are already here do not change. It finds data by its shape, so it can miss some, and it does not look for names or addresses of people.">
      <form className="form" onSubmit={(event) => { event.preventDefault(); if (more) setAsking(true); else void store() }}>
        {privateKinds.map((kind) => (
          <label key={kind} className="tick"><input type="checkbox" checked={kinds.includes(kind)} onChange={(event) => { setKinds(event.target.checked ? [...kinds, kind] : kinds.filter((k) => k !== kind)); setAsking(false); clear() }} />{kindNames[kind]}</label>
        ))}
        <TextField label="Text that may stay (optional)" value={allow} onChange={(text) => { setAllow(text); clear() }} placeholder="help@kedai.my, 03-1234 5678" hint="Separate with commas. For example the email address of your shop." />
        <div className="row"><button type="submit" className="button" disabled={busy || asking}>Save</button></div>
      </form>
      {asking && (
        <div className="selection">
          <b>Hide this in new runs? Hidden data cannot be brought back.</b>
          <button type="button" className="button danger" disabled={busy} onClick={store}>Hide from now on</button>
          <button type="button" className="button" onClick={() => setAsking(false)}>Cancel</button>
        </div>
      )}
      {result}
    </Section>
  )
}

function Reaching({ agents }: { agents: AgentInfo[] }) {
  const [typed, setTyped] = useState(agents[0]?.agent ?? '')
  const [agent, setAgent] = useState(typed)
  return (
    <Section title="How Clearun reaches your agent" about="Needed to run tests. Clearun asks your agent each question and looks at the answer.">
      <form className="form" onSubmit={(event) => { event.preventDefault(); setAgent(typed.trim()) }}>
        <TextField label="Agent" value={typed} onChange={(name) => { setTyped(name); if (agents.some((a) => a.agent === name)) setAgent(name) }} suggestions={agents.map((a) => a.agent)} onBlur={() => setAgent(typed.trim())} hint="The name your agent uses in its runs" />
      </form>
      {agent && <TargetForm agent={agent} />}
    </Section>
  )
}

function Judge({ saved, reload }: { saved: Saved; reload: () => void }) {
  const [model, setModel] = useState(saved.judge_model)
  const ai = useAi()
  const problem = aiProblem(ai.data)
  const { busy, run, result } = useAction()
  const save = () => run(async () => {
    await change('PUT', '/api/settings', { judge_model: model.trim() })
    reload()
    ai.reload()
    return 'Saved. Rate some results again, because another model judges differently.'
  })
  return (
    <Section title="AI judge" about="A model in Ollama on this computer. It judges meaning, facts and tone. Nothing is sent to the internet.">
      <form className="form" onSubmit={(event) => { event.preventDefault(); void save() }}>
        <TextField label="Model" value={model} onChange={setModel} required />
        <p role="status" className={problem ? 'verdict-unstable' : 'muted'}>{!ai.data ? '' : problem ?? `Ready. ${ai.data.loaded ? 'The model is loaded.' : 'The first answer takes longer, because the model has to load.'}`}</p>
        <div className="row"><button type="submit" className="button" disabled={busy || model.trim() === saved.judge_model}>Save</button></div>
      </form>
      {result}
    </Section>
  )
}

function Appearance() {
  const theme = useTheme()
  return (
    <Section title="Appearance" about="Saved in this browser. You can also switch at the bottom of the side bar.">
      <Select label="Theme" value={theme} options={themes.map(([id, name]) => [id, name] as const)} onChange={(value) => setTheme(value as Theme)} />
    </Section>
  )
}

export function Settings({ agents }: { agents: AgentInfo[] | undefined }) {
  usePageTitle('Settings')
  const { data, error, reload } = useData<Saved>('settings', () => '/api/settings', 0)
  return (
    <div className="settings">
      <header className="page-head"><h1>Settings</h1>{data && <span className="muted">Clearun {data.version}</span>}</header>
      {error && error.status !== 0 && <Notice kind="error">{error.message}</Notice>}
      {data && (
        <>
          <Connection saved={data} reload={reload} />
          {agents && <Reaching agents={agents} />}
          <Judge saved={data} reload={reload} />
          <Hiding saved={data} reload={reload} />
          <Prices saved={data} reload={reload} />
          <Cleanup saved={data} reload={reload} />
          <Data saved={data} />
        </>
      )}
      <Appearance />
    </div>
  )
}
