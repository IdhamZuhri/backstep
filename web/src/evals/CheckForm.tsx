import { useMemo, useState, type FormEvent } from 'react'
import { describeCheck } from '../../../server/checks/describe.ts'
import { kinds, shapeTypes, type Check, type CheckKind, type CheckRule, type Outcome } from '../../../server/checks/types.ts'
import type { RunSummary } from '../../../server/types.ts'
import { change, useData, withQuery } from '../api.ts'
import { ago } from '../format.ts'
import { LongField, TextField, useAction } from '../ui/form.tsx'
import { Notice, Select } from '../ui/parts.tsx'
import { fromForm, toForm, type FormValues } from './fields.ts'
import { VerdictMark } from './Verdict.tsx'

export interface RuleDraft { kind: CheckKind; form: FormValues }
export const draftOf = (rule?: CheckRule): RuleDraft => (rule ? { kind: rule.kind, form: toForm(rule) } : { kind: 'contains', form: {} })
export const ruleOf = (draft: RuleDraft) => fromForm(draft.kind, draft.form)

const names = (Object.keys(kinds) as CheckKind[]).filter((kind) => kind !== 'not_again')

/** The kind of a check with its settings, and one sentence that says what it does. */
export function RuleFields({ value, onChange, tools }: { value: RuleDraft; onChange: (value: RuleDraft) => void; tools: string[] }) {
  const { kind, form } = value
  const rule = ruleOf(value)
  const set = (name: string, given: string | boolean) => onChange({ kind, form: { ...form, [name]: given } })
  return (
    <div className="rule-fields">
      <label className="field">
        <span>Kind of check</span>
        <select value={kind} onChange={(event) => onChange({ kind: event.target.value as CheckKind, form })}>
          {([['rule', 'Exact rules'], ['ai', 'Judged by the local AI']] as const).map(([by, title]) => (
            <optgroup key={by} label={title}>{names.filter((name) => kinds[name].by === by).map((name) => <option key={name} value={name}>{kinds[name].label}</option>)}</optgroup>
          ))}
        </select>
      </label>
      {kinds[kind].fields.map(({ name, label, type, required, hint }) => {
        if (type === 'yes/no') return <label key={name} className="tick"><input type="checkbox" checked={form[name] === true} onChange={(event) => set(name, event.target.checked)} />{label}</label>
        const shared = { key: name, label: required ? label : `${label} (optional)`, value: String(form[name] ?? ''), onChange: (text: string) => set(name, text) }
        const { key, ...rest } = shared
        if (type === 'text') return kind === 'custom' ? <LongField key={key} {...rest} hint={hint} /> : <TextField key={key} {...rest} hint={hint} suggestions={name === 'tool' ? tools : []} />
        if (type === 'number') return <TextField key={key} {...rest} hint={hint} type="number" min={0} step="any" />
        const seen = name === 'tools' && tools.length ? ` Seen in earlier runs: ${tools.slice(0, 12).join(', ')}` : ''
        const format = type === 'words' ? `One per line.${seen}` : type === 'values' ? 'One per line, such as order_id = 1042' : `One per line, such as total = number. Types: ${shapeTypes.join(', ')}`
        return <LongField key={key} {...rest} rows={2} hint={hint ? `${format} ${hint}` : format} />
      })}
      <p className={typeof rule === 'string' ? 'muted' : 'sentence'} aria-live="polite">{typeof rule === 'string' ? rule : describeCheck(rule)}</p>
    </div>
  )
}

export const useTools = (agent?: string) => useData<string[]>(`tools ${agent}`, () => withQuery('/api/tools', { agent }), 0).data ?? []

export function CheckForm({ check, onDone, onCancel }: { check?: Check | undefined; onDone: () => void; onCancel: () => void }) {
  const [draft, setDraft] = useState(() => draftOf(check))
  const [name, setName] = useState(check?.name ?? '')
  const [runId, setRunId] = useState('')
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const { busy, run, result, clear } = useAction()
  const tools = useTools()
  const runs = useData<{ runs: RunSummary[] }>('try', () => '/api/runs?limit=30', 0).data?.runs
  const rule = useMemo(() => ruleOf(draft), [draft])
  const chosen = runId || runs?.[0]?.id

  const read = () => {
    if (typeof rule === 'string') throw new Error(rule)
    return rule
  }
  const save = async (event: FormEvent) => {
    event.preventDefault()
    const saved = await run(async () => void (await change('PUT', '/api/checks', { ...(check ? { id: check.id } : {}), name: name.trim() || kinds[draft.kind].label, ...read() })))
    if (saved) onDone()
  }
  const tryIt = () => run(async () => {
    setOutcome(null)
    setOutcome(await change<Outcome>('POST', '/api/checks/try', { ...read(), run_id: chosen }))
  })
  return (
    <form className="card form" aria-label={check ? `Change ${check.name}` : 'New check'} onSubmit={save}>
      <h2>{check ? 'Change check' : 'New check'}</h2>
      <TextField label="Name" value={name} onChange={setName} placeholder={kinds[draft.kind].label} />
      <RuleFields value={draft} tools={tools} onChange={(next) => { setDraft(next); setOutcome(null); clear() }} />
      {runs && runs.length > 0 && (
        <div className="try">
          <Select label="Try it on a run before saving" value={chosen ?? ''} onChange={(id) => { setRunId(id); setOutcome(null) }}
            options={runs.map((r) => [r.id, `${(r.preview || r.name).slice(0, 80)} (${ago(r.start_us)})`] as const)} />
          <button type="button" className="button" disabled={busy || typeof rule === 'string'} onClick={tryIt}>{busy ? 'Checking…' : 'Try'}</button>
        </div>
      )}
      <div aria-live="polite">{outcome && <Notice><VerdictMark value={outcome.verdict} /> {outcome.reason}</Notice>}</div>
      {check && <p className="muted">Earlier results keep the old version of this check.</p>}
      <div className="row">
        <button type="submit" className="button primary" disabled={busy || typeof rule === 'string'}>Save check</button>
        <button type="button" className="button" onClick={onCancel}>Cancel</button>
      </div>
      {result}
    </form>
  )
}
