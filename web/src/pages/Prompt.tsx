import { useEffect, useState, type ReactNode } from 'react'
import type { PromptDetail, PromptVersion, TestSetSummary, VersionNumbers } from '../../../server/types.ts'
import { change, useData, withQuery } from '../api.ts'
import { ago, fullTime, plural, rate } from '../format.ts'
import { DiffView, PromptText } from '../prompts/parts.tsx'
import { Link, setQuery, useAddress } from '../router.tsx'
import { Confirm, LongField, TextField, useAction } from '../ui/form.tsx'
import { Code, CopyButton, Notice, Select, Tabs, usePageTitle } from '../ui/parts.tsx'
import { setPath } from './Tests.tsx'

type Data = PromptDetail & { numbers: VersionNumbers[] }
const tabs = [['text', 'Text'], ['changes', 'Changes'], ['use', 'Use in your agent']] as const

/** What the writer has typed and not saved. Kept while the browser tab is open, so nothing is lost by looking at another page. */
function useDraft(name: string) {
  const key = `clearun prompt ${name}`
  const [draft, setDraft] = useState<{ text: string; note: string } | null>(() => JSON.parse(sessionStorage.getItem(key) ?? 'null'))
  useEffect(() => {
    if (draft) sessionStorage.setItem(key, JSON.stringify(draft))
    else sessionStorage.removeItem(key)
  }, [draft])
  return [draft, setDraft] as const
}

function Numbers({ of }: { of: VersionNumbers | undefined }) {
  if (!of) return null
  const [test] = of.tests
  const parts = [
    test && `${rate(test.rate)} in the last test`, of.live_runs > 0 && plural(of.live_runs, 'run'), of.errors > 0 && `${of.errors} failed`,
    of.up + of.down > 0 && `${of.up} rated good, ${of.down} bad`,
  ].filter(Boolean)
  return <span className="muted">{parts.join(', ') || 'Not used yet'}</span>
}

/** Things worth knowing before a version goes live. They never block it. */
function warnings(next: PromptVersion, live: PromptVersion | undefined, numbers: VersionNumbers[]): string[] {
  const fresh = next.variables.filter((name) => !live?.variables.includes(name))
  const last = (version: number | undefined) => numbers.find((n) => n.version === version)?.tests[0]
  const [mine, theirs] = [last(next.version), last(live?.version)]
  return [
    fresh.length ? `Your code must give a value for ${fresh.map((name) => `{{${name}}}`).join(', ')}.${live ? ' The live version does not need this.' : ''}` : '',
    !mine ? 'This version has not been tested.' : theirs && mine.set_name === theirs.set_name && (mine.rate ?? 0) < (theirs.rate ?? 0) ? `It scored ${rate(mine.rate)} in its last test. The live version scored ${rate(theirs.rate)}.` : '',
  ].filter(Boolean)
}

function Use({ name, version }: { name: string; version: PromptVersion }) {
  const python = version.variables.length ? `, variables={${version.variables.map((v) => `"${v}": ${v}`).join(', ')}}` : ''
  const script = version.variables.length ? `, variables: { ${version.variables.join(', ')} }` : ''
  return (
    <>
      <p>Call this inside your traced function, each time you need the text. A new live version arrives within about 5 seconds.</p>
      <p><b>Python</b></p>
      <Code text={`from clearun import prompt\n\ntext = prompt("${name}", default="Your own text"${python})`} />
      <p className="after-run"><b>JavaScript</b></p>
      <Code text={`import { prompt } from './clearun.ts'\n\nconst text = await prompt('${name}', { default: 'Your own text'${script} })`} />
      <p className="muted after-run">The default is used only when Clearun has no live version, or is closed before any text arrived. You need the newest kit file from the <code>kits</code> folder.</p>
    </>
  )
}

function TestIt({ of, onClose }: { of: string; onClose: () => void }) {
  const { data: sets } = useData<TestSetSummary[]>('sets', () => '/api/test-sets', 0)
  return (
    <section className="card">
      <div className="page-head"><h2>Test {of} with</h2><button type="button" className="button small" onClick={onClose}>Close</button></div>
      <p className="muted">The live version stays as it is. Only the test gets this version.</p>
      {sets?.length === 0 && <p>You have no test sets yet. Make one on the <Link to="/tests">Tests page</Link>.</p>}
      <ul className="rows">{sets?.map((s) => <li key={s.id}><Link to={withQuery(setPath(s.id), { prompt: of })}>{s.name}</Link> <span className="muted">{s.agent}, {plural(s.example_count, 'example')}</span></li>)}</ul>
    </section>
  )
}

export function Prompt({ name, missing }: { name: string; missing: ReactNode }) {
  usePageTitle(name)
  const { query } = useAddress()
  const path = `/api/prompts/${encodeURIComponent(name)}`
  const { data, error, reload } = useData<Data>(name, () => path)
  const [draft, setDraft] = useDraft(name)
  const [panel, setPanel] = useState<'live' | 'test' | null>(null)
  const { busy, run, result } = useAction()
  const chosen = Number(query.get('v')) || data?.newest
  useEffect(() => setPanel(null), [chosen])
  if (error?.status === 404) return missing
  if (!data) return error && error.status !== 0 ? <Notice kind="error">{error.message}</Notice> : null

  const byNumber = (n: number | null | undefined) => data.versions.find((v) => v.version === n)
  const shown = byNumber(chosen) ?? data.versions[0]!
  const live = byNumber(data.live)
  const tab = tabs.find(([id]) => id === query.get('tab'))?.[0] ?? 'text'
  const from = byNumber(Number(query.get('from'))) ?? (live && live !== shown ? live : byNumber(shown.version - 1) ?? data.versions.find((v) => v !== shown))
  const before = data.history[1]
  const isLive = shown.version === data.live
  const ref = `${name}@${shown.version}`

  const post = (method: 'PUT' | 'POST', to: string, body: unknown) => run(async () => {
    await change(method, path + to, body)
    setPanel(null)
    reload()
  })
  const save = () => run(async () => {
    const saved = await change<PromptDetail>('PUT', '/api/prompts', { name, ...draft })
    setDraft(null)
    reload()
    setQuery({ v: undefined, from: undefined })
    return saved.newest === data.newest ? 'The text is the same as the newest version, so no new one was made.' : `Saved as version ${saved.newest}. It is a draft until you make it live.`
  })
  return (
    <>
      <nav className="crumbs" aria-label="Breadcrumb"><Link to="/prompts">Prompts</Link><span aria-hidden="true">/</span><span>{name}</span></nav>
      <header className="page-head">
        <h1>{name}</h1>
        <div className="row">
          {before && (
            <button type="button" className="button" disabled={busy} onClick={() => post('POST', '/undo', { live: data.live })}>
              {before.version === null ? 'Undo: take off live' : `Undo: go back to version ${before.version}`}
            </button>
          )}
          {data.live !== null && <Confirm label="Take off live" question="Take it off live? Agents then use the text in their own code." yes="Take off live" disabled={busy} onYes={() => void post('PUT', '/live', { version: null })} />}
          <button type="button" className="button" disabled={busy} onClick={() => post('PUT', '/hidden', { hidden: !data.hidden })}>{data.hidden ? 'Show in the list' : 'Hide'}</button>
        </div>
      </header>
      {result}
      {data.hidden && <Notice>This prompt is hidden from the list. Agents can still use it.</Notice>}
      <div className="prompt">
        <div className="card versions-card">
          <ul className="versions" aria-label="Versions">
            {data.versions.map((v) => (
              <li key={v.version}>
                <button type="button" aria-pressed={v === shown} onClick={() => setQuery({ v: String(v.version), from: undefined })}>
                  <span><b>Version {v.version}</b>{v.version === data.live ? <i className="tag tag-live">Live</i> : v.version > (data.live ?? 0) && <i className="tag">Draft</i>}</span>
                  {v.note && <span>{v.note}</span>}
                  <span className="muted">{ago(v.created_us)}</span>
                  <Numbers of={data.numbers.find((n) => n.version === v.version)} />
                </button>
              </li>
            ))}
          </ul>
        </div>
        <div>
          {draft && (
            <form className="card form" onSubmit={(event) => { event.preventDefault(); void save() }}>
              <h2>New version</h2>
              <div className="prompt-text"><LongField label="Text" value={draft.text} onChange={(text) => setDraft({ ...draft, text })} required rows={12} hint="Write {{name}} for a value that your code gives. All other braces stay as they are." /></div>
              <TextField label="What did you change? (optional)" value={draft.note} onChange={(note) => setDraft({ ...draft, note })} />
              <div className="row">
                <button type="submit" className="button primary" disabled={busy}>Save version {data.newest + 1}</button>
                <button type="button" className="button" onClick={() => setDraft(null)}>Cancel</button>
              </div>
            </form>
          )}
          {panel === 'test' && <TestIt of={ref} onClose={() => setPanel(null)} />}
          {panel === 'live' && (
            <section className="card" aria-label="Make live">
              <h2>Make version {shown.version} live?</h2>
              <p className="muted">Agents get it within about 5 seconds. You can undo this with one click.</p>
              {warnings(shown, live, data.numbers).map((text) => <Notice key={text}>{text}</Notice>)}
              {live && <DiffView before={live.text} after={shown.text} />}
              <div className="row after-run">
                <button type="button" className="button primary" autoFocus disabled={busy} onClick={() => post('PUT', '/live', { version: shown.version })}>Make live</button>
                <button type="button" className="button" onClick={() => setPanel(null)}>Cancel</button>
              </div>
            </section>
          )}
          <section className="card">
            <div className="prompt-tools">
              <h2>Version {shown.version}{isLive && ', live now'}</h2>
              <div className="row">
                {!isLive && <button type="button" className="button primary" disabled={panel === 'live'} onClick={() => setPanel('live')}>Make live</button>}
                <button type="button" className="button" disabled={draft !== null} onClick={() => setDraft({ text: shown.text, note: '' })}>Edit</button>
                <Link className="button" to={withQuery('/playground', { a: ref, b: live && !isLive ? `${name}@${data.live}` : undefined })}>Try</Link>
                <button type="button" className="button" onClick={() => setPanel('test')}>Test</button>
              </div>
            </div>
            <Tabs label="Show" tabs={tabs} value={tab} onChange={(id) => setQuery({ tab: id === 'text' ? undefined : id })} />
            <div className="after-run">
              {tab === 'text' && <><PromptText text={shown.text} /><CopyButton text={shown.text} /></>}
              {tab === 'use' && <Use name={name} version={shown} />}
              {tab === 'changes' && (from ? (
                <>
                  <div className="prompt-tools"><Select label="Compare with" value={String(from.version)} onChange={(v) => setQuery({ from: v })}
                    options={data.versions.filter((v) => v !== shown).map((v) => [String(v.version), `Version ${v.version}${v.version === data.live ? ' (live)' : ''}`] as const)} /></div>
                  <DiffView before={from.text} after={shown.text} />
                </>
              ) : <p className="muted">There is no other version to compare with.</p>)}
            </div>
            <p className="muted after-run">
              Saved {fullTime(shown.created_us)}. <Link to={withQuery('/runs', { prompt: ref, source: 'all', range: 'all' })}>See its runs</Link>
              {data.numbers.find((n) => n.version === shown.version)?.tests.map((t) => <span key={t.id}>. <Link to={`/experiments/${t.id}`}>{t.set_name}: {rate(t.rate)}</Link></span>)}
            </p>
          </section>
          {data.history.length > 0 && (
            <details><summary>What was live when</summary><ul className="rows">{data.history.map((h) => <li key={h.at_us}>{h.version === null ? 'Taken off live' : `Version ${h.version}`} <span className="muted">{fullTime(h.at_us)}</span></li>)}</ul></details>
          )}
        </div>
      </div>
    </>
  )
}
