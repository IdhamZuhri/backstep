import { useState, type ReactNode } from 'react'
import type { ApiError } from '../api.ts'
import { Notice } from './parts.tsx'

/** Runs one action at a time and says how it went, next to the button that started it. */
export function useAction() {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'info' | 'error'; text: string } | null>(null)
  const run = async (work: () => Promise<string | void>) => {
    setBusy(true)
    setMessage(null)
    try {
      const text = await work()
      if (text) setMessage({ kind: 'info', text })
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

export const Section = ({ title, about, children }: { title: string; about: string; children: ReactNode }) => (
  <section className="card setting"><h2>{title}</h2><p className="muted">{about}</p>{children}</section>
)

export function FileButton({ label, disabled, onFile }: { label: string; disabled?: boolean; onFile: (file: File) => void }) {
  return (
    <label className="button file">{label}
      <input type="file" accept=".json,application/json" disabled={disabled} onChange={(event) => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (file) onFile(file)
      }} />
    </label>
  )
}

interface TextProps { label: string; value: string; onChange: (value: string) => void; hint?: string | undefined; required?: boolean | undefined; placeholder?: string; suggestions?: string[]; id?: string; onBlur?: () => void }

let nextList = 0
export function TextField({ label, value, onChange, hint, suggestions, type = 'text', min, max, step, ...rest }: TextProps & { type?: 'text' | 'number' | 'url'; min?: number; max?: number; step?: number | 'any' }) {
  const [list] = useState(() => `suggestions-${nextList++}`)
  return (
    <label className="field">
      <span>{label}</span>
      <input type={type} value={value} min={min} max={max} step={step} maxLength={type === 'text' ? 2000 : undefined} list={suggestions?.length ? list : undefined} onChange={(event) => onChange(event.target.value)} {...rest} />
      {suggestions && suggestions.length > 0 && <datalist id={list}>{suggestions.map((name) => <option key={name} value={name} />)}</datalist>}
      {hint && <small>{hint}</small>}
    </label>
  )
}

export function LongField({ label, value, onChange, hint, rows = 3, suggestions: _none, ...rest }: TextProps & { rows?: number }) {
  return (
    <label className="field">
      <span>{label}</span>
      <textarea rows={rows} value={value} onChange={(event) => onChange(event.target.value)} {...rest} />
      {hint && <small>{hint}</small>}
    </label>
  )
}

/** Asks once more before something is deleted for good. */
export function Confirm({ label, question, yes = 'Delete', disabled, onYes }: { label: string; question: string; yes?: string; disabled?: boolean; onYes: () => void }) {
  const [asking, setAsking] = useState(false)
  if (!asking) return <button type="button" className="button" disabled={disabled} onClick={() => setAsking(true)}>{label}</button>
  return (
    <span className="confirm" role="group" aria-label={question}>
      <b>{question}</b>
      <button type="button" className="button danger" autoFocus disabled={disabled} onClick={() => { setAsking(false); onYes() }}>{yes}</button>
      <button type="button" className="button" onClick={() => setAsking(false)}>Keep</button>
    </span>
  )
}
