import { useState } from 'react'
import type { StepNode } from '../../../server/types.ts'
import { between, duration } from '../format.ts'
import { Icon } from '../ui/Icon.tsx'
import { CopyButton, Notice, Status, Tabs } from '../ui/parts.tsx'
import { readable } from './layout.ts'

const LONG = 20_000

/** Text from an agent. Always shown as plain text, never as a web page. */
function LongText({ text, code }: { text: string; code?: boolean }) {
  const [all, setAll] = useState(false)
  return (
    <>
      <pre className={code ? 'content' : 'content prose'}>{all ? text : text.slice(0, LONG)}</pre>
      {text.length > LONG && !all && <button type="button" className="button small" onClick={() => setAll(true)}>Show all {text.length.toLocaleString('en')} characters</button>}
    </>
  )
}

export function Value({ value, raw }: { value: unknown; raw?: boolean }) {
  if (raw) return <LongText code text={JSON.stringify(value ?? null, null, 2)} />
  const view = readable(value)
  switch (view.kind) {
    case 'empty':
      return <p className="muted">Nothing recorded.</p>
    case 'text':
      return <LongText text={view.text} />
    case 'raw':
      return <LongText code text={view.text} />
    case 'list':
      return <ul className="plain-list">{view.items.map((item, i) => <li key={i}><LongText text={item} /></li>)}</ul>
    case 'fields':
      return <dl className="facts wide">{view.fields.map(([name, text]) => <div key={name}><dt>{name}</dt><dd><LongText text={text} /></dd></div>)}</dl>
    case 'chat':
      return <ol className="chat">{view.messages.map((m, i) => <li key={i} className={`from-${m.role === 'user' ? 'user' : 'other'}`}><b>{m.role}</b><LongText text={m.text} /></li>)}</ol>
  }
}

const notes = {
  'missing parent': 'The step above this one never arrived, so it is shown at the top level.',
  loop: 'The links between these steps formed a loop. Backstep broke the loop here.',
  'bad time': 'This step says it ended before it started, so its time is shown as 0.',
}

const viewKey = 'backstep-view'

export function StepDetail({ step }: { step: StepNode }) {
  const [view, setView] = useState<'readable' | 'raw'>(() => (localStorage.getItem(viewKey) === 'raw' ? 'raw' : 'readable'))
  const choose = (next: 'readable' | 'raw') => {
    localStorage.setItem(viewKey, next)
    setView(next)
  }
  return (
    <section className="card detail" aria-label="Step details">
      <header>
        <h2><Icon name={step.type} size={18} />{step.name}</h2>
        <Status value={step.status} />
        <span className="muted">{duration(between(step.start_us, step.end_us))}</span>
        <Tabs label="How to show text" tabs={[['readable', 'Readable'], ['raw', 'Raw']]} value={view} onChange={choose} />
      </header>
      {step.error && <Notice kind="error"><LongText key={step.id} text={step.error} /></Notice>}
      {step.note && <Notice>{notes[step.note]}</Notice>}
      {step.truncated && <Notice>Some of this step was longer than 1 MB. Only the start was kept.</Notice>}
      {(['input', 'output'] as const).map((name) => (
        <section key={`${step.id} ${name}`}>
          <h3>{name === 'input' ? 'Input' : 'Output'}
            {step[name] !== null && <CopyButton text={() => (typeof step[name] === 'string' ? step[name] : JSON.stringify(step[name], null, 2))} />}
          </h3>
          <Value value={step[name]} raw={view === 'raw'} />
        </section>
      ))}
    </section>
  )
}
