import { useState, type FormEvent } from 'react'
import { NAME, NAME_RULE } from '../../../server/prompts/text.ts'
import type { PromptDetail, PromptSummary } from '../../../server/types.ts'
import { change, useData } from '../api.ts'
import { ago, plural } from '../format.ts'
import { promptPath } from '../prompts/parts.tsx'
import { go, Link } from '../router.tsx'
import { LongField, TextField, useAction } from '../ui/form.tsx'
import { Notice, usePageTitle } from '../ui/parts.tsx'

export function Prompts() {
  usePageTitle('Prompts')
  const { data: prompts, error, reload } = useData<PromptSummary[]>('prompts', () => '/api/prompts')
  const { data: hidden } = useData<PromptSummary[]>('hidden prompts', () => '/api/prompts?hidden=1')
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [text, setText] = useState('')
  const { busy, run, result } = useAction()

  const create = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => {
      if (!NAME.test(name)) throw new Error(NAME_RULE)
      if ([...(prompts ?? []), ...(hidden ?? [])].some((p) => p.name === name)) throw new Error(`There is already a prompt called ${name}. Open it to add a version.`)
      go(promptPath((await change<PromptDetail>('PUT', '/api/prompts', { name, text })).name))
    })
  }
  const sample = () => run(async () => {
    await change('POST', '/api/sample/prompts', {})
    reload()
  })
  return (
    <>
      <header className="page-head">
        <h1>Prompts</h1>
        <div className="row">
          <Link className="button" to="/playground">Playground</Link>
          {prompts && prompts.length > 0 && <button type="button" className="button primary" disabled={adding} onClick={() => setAdding(true)}>New prompt</button>}
        </div>
      </header>
      {error && error.status !== 0 && <Notice kind="error">{error.message}</Notice>}
      {result}
      {adding && (
        <form className="card form" onSubmit={create}>
          <h2>New prompt</h2>
          <TextField label="Name" value={name} onChange={setName} required placeholder="support" hint="Your code uses this name, so it cannot be changed later. Small letters, numbers, - and _." />
          <div className="prompt-text"><LongField label="Text" value={text} onChange={setText} required rows={8} hint="Write {{shop}} for a value that your code gives, such as the name of the shop." /></div>
          <div className="row">
            <button type="submit" className="button primary" disabled={busy}>Save version 1</button>
            <button type="button" className="button" onClick={() => setAdding(false)}>Cancel</button>
          </div>
        </form>
      )}
      {prompts?.length === 0 && !adding && (
        <div className="card empty">
          <h2>No prompts yet</h2>
          <p>Write what your agent is told here instead of in its code. Then you can change it, test it and take a change back without touching the code.</p>
          <div className="row centre">
            <button type="button" className="button primary" onClick={() => setAdding(true)}>New prompt</button>
            <button type="button" className="button" disabled={busy} onClick={sample}>Load the sample prompts</button>
          </div>
        </div>
      )}
      {prompts && prompts.length > 0 && (
        <div className="card table-card">
          <table className="table">
            <thead><tr><th>Prompt</th><th>Live</th><th>Drafts</th><th className="number">Last change</th></tr></thead>
            <tbody>
              {prompts.map((p) => (
                <tr key={p.name}>
                  <td><Link className="strong" to={promptPath(p.name)}>{p.name}</Link></td>
                  <td>{p.live === null ? <span className="muted">Not live</span> : `Version ${p.live}`}</td>
                  <td>{p.newest > (p.live ?? 0) ? `${p.newest - (p.live ?? 0)} newer` : <span className="muted">-</span>}</td>
                  <td className="number">{ago(p.changed_us)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {hidden && hidden.length > 0 && (
        <details><summary>{plural(hidden.length, 'hidden prompt')}</summary><ul className="rows">{hidden.map((p) => <li key={p.name}><Link to={promptPath(p.name)}>{p.name}</Link></li>)}</ul></details>
      )}
    </>
  )
}
