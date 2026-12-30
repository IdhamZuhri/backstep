import { useEffect, useState, type ReactNode } from 'react'
import type { RunRow } from '../../../server/types.ts'
import { withQuery } from '../api.ts'
import { Link } from '../router.tsx'
import { Icon } from './Icon.tsx'

export const statusWords: Record<RunRow['status'], string> = { ok: 'Success', error: 'Failed', running: 'Running', interrupted: 'Interrupted' }

export const Status = ({ value }: { value: RunRow['status'] }) => (
  <span className={`status status-${value}`}><Icon name={value} size={14} />{statusWords[value]}</span>
)

export function CopyButton({ text, label = 'Copy' }: { text: string | (() => string | Promise<string>); label?: string }) {
  const [result, setResult] = useState('')
  useEffect(() => {
    if (!result) return
    const timer = setTimeout(() => setResult(''), 1500)
    return () => clearTimeout(timer)
  }, [result])
  const copy = () => Promise.resolve(typeof text === 'string' ? text : text()).then((value) => navigator.clipboard.writeText(value)).then(() => setResult('Copied'), () => setResult('Could not copy'))
  return <button type="button" className="button small" onClick={copy}><Icon name="copy" size={14} /><span aria-live="polite">{result || label}</span></button>
}

export const Code = ({ text }: { text: string }) => (
  <div className="code"><pre tabIndex={0}>{text}</pre><CopyButton text={text} /></div>
)

export function Tabs<T extends string>({ label, tabs, value, onChange }: { label: string; tabs: readonly (readonly [T, string])[]; value: T; onChange: (value: T) => void }) {
  return (
    <div className="tabs" role="group" aria-label={label}>
      {tabs.map(([id, name]) => (
        <button key={id} type="button" aria-pressed={id === value} onClick={() => onChange(id)}>{name}</button>
      ))}
    </div>
  )
}

export const Notice = ({ kind = 'info', children }: { kind?: 'info' | 'error'; children: ReactNode }) => (
  <div className={`notice notice-${kind}`} role={kind === 'error' ? 'alert' : undefined}>{kind === 'error' && <Icon name="error" />}<div>{children}</div></div>
)

export function Select({ label, value, onChange, options, hideLabel }: {
  label: string; value: string; onChange: (value: string) => void; options: readonly (readonly [string, string])[]; hideLabel?: boolean
}) {
  return (
    <label className="field">
      <span className={hideLabel ? 'hidden' : undefined}>{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
    </label>
  )
}

export function usePageTitle(title: string): void {
  useEffect(() => void (document.title = `${title} - Clearun`), [title])
}

/** Where this page sits, as plain links: Runs / agent. */
export const Crumbs = ({ agent }: { agent: string }) => (
  <nav className="crumbs" aria-label="Breadcrumb">
    <Link to="/runs">Runs</Link><span aria-hidden="true">/</span><Link to={withQuery('/runs', { agent })}>{agent}</Link>
  </nav>
)
