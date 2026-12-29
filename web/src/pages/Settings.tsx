import { useEffect, useState, type ReactNode } from 'react'
import type { Price } from '../../../server/types.ts'
import { change, get, useData, type ApiError } from '../api.ts'
import { count, plural } from '../format.ts'
import { Link } from '../router.tsx'
import { Connect } from '../ui/Connect.tsx'
import { Code, CopyButton, Notice, Select, usePageTitle } from '../ui/parts.tsx'

interface Saved { url: string; key: string; version: string; data_dir: string | null; prices: Price[]; keep_days: number | null }
interface Message { kind: 'info' | 'error'; text: string }

/** Runs one action at a time and says how it went, next to the button that started it. */
function useAction() {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<Message | null>(null)
  const run = async (work: () => Promise<string>) => {
    setBusy(true)
    setMessage(null)
    try {
      setMessage({ kind: 'info', text: await work() })
      return true
    } catch (error) {
      setMessage({ kind: 'error', text: (error as ApiError).message })
      return false
    } finally {
      setBusy(false)
    }
  }
  const result = <div aria-live="polite">{message && <Notice kind={message.kind}>{message.text}</Notice>}</div>
  return { busy, run, result, clear: () => setMessage(null) }
}

const Section = ({ title, about, children }: { title: string; about: string; children: ReactNode }) => (
  <section className="card setting"><h2>{title}</h2><p className="muted">{about}</p>{children}</section>
)

function Connection({ saved, reload }: { saved: Saved; reload: () => void }) {
  const [shown, setShown] = useState(false)
  const [asking, setAsking] = useState(false)
  const { busy, run, result } = useAction()
  const renew = async () => {
    await run(async () => {
      await change('POST', '/api/settings/key', {})
      return 'The new key works now. Update BACKSTEP_KEY for each agent.'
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
    <Section title="Automatic deletion" about="Off unless you turn it on. Old runs are deleted when Backstep starts, and then once a day.">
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
        <label className="button file">Import runs
          <input type="file" accept=".json,application/json" disabled={busy} onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) void load(file)
          }} />
        </label>
      </div>
      {result}
      {path && <Code text={path} />}
      <p className="muted">To export, select runs on the <Link to="/runs">Runs page</Link>. To restore a backup, stop Backstep and replace backstep.db in the data folder with the backup file. Delete backstep.db-wal and backstep.db-shm if they are there.</p>
    </Section>
  )
}

const themes = [['', 'Same as this computer'], ['light', 'Light'], ['dark', 'Dark']] as const

function Appearance() {
  const [theme, setTheme] = useState(() => localStorage.getItem('backstep-theme') ?? '')
  useEffect(() => {
    if (theme) {
      localStorage.setItem('backstep-theme', theme)
      document.documentElement.dataset.theme = theme
    } else {
      localStorage.removeItem('backstep-theme')
      delete document.documentElement.dataset.theme
    }
  }, [theme])
  return <Section title="Appearance" about="Saved in this browser."><Select label="Theme" value={theme} options={themes} onChange={setTheme} /></Section>
}

export function Settings() {
  usePageTitle('Settings')
  const { data, error, reload } = useData<Saved>('settings', () => '/api/settings', 0)
  return (
    <div className="settings">
      <header className="page-head"><h1>Settings</h1>{data && <span className="muted">Backstep {data.version}</span>}</header>
      {error && error.status !== 0 && <Notice kind="error">{error.message}</Notice>}
      {data && (
        <>
          <Connection saved={data} reload={reload} />
          <Prices saved={data} reload={reload} />
          <Cleanup saved={data} reload={reload} />
          <Data saved={data} />
        </>
      )}
      <Appearance />
    </div>
  )
}
