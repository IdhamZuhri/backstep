import { useEffect, useRef, useState } from 'react'
import type { AgentInfo, RunSummary } from '../../../server/types.ts'
import { change, download, get, useData, withQuery, type ApiError } from '../api.ts'
import { AddToSet, CheckRuns } from '../evals/shared.tsx'
import { ago, between, cost, count, duration, fullTime, plural } from '../format.ts'
import { go, Link, setQuery, useAddress } from '../router.tsx'
import { Connect } from '../ui/Connect.tsx'
import { Icon } from '../ui/Icon.tsx'
import { Notice, Select, Status, statusWords, usePageTitle } from '../ui/parts.tsx'
import { DEFAULT_RANGE, ranges, rangeStart } from '../ui/range.ts'

interface Page { runs: RunSummary[]; next: string | null }

const filterNames = ['q', 'status', 'source', 'checks', 'version', 'prompt', 'tag', 'conversation', 'min_s', 'min_cost'] as const
const sources = [['live', 'Real use'], ['test', 'Tests'], ['attack', 'Attack tests'], ['all', 'Everything']] as const
const sorts = [['newest', 'Newest first'], ['slowest', 'Slowest first'], ['costliest', 'Most expensive first']] as const

/** A text box that updates the address shortly after typing stops. */
function FilterBox({ name, label, type = 'text', placeholder }: { name: string; label: string; type?: string; placeholder?: string }) {
  const { query } = useAddress()
  const current = query.get(name) ?? ''
  const [text, setText] = useState(current)
  const sent = useRef(current)
  useEffect(() => {
    if (current !== sent.current) setText((sent.current = current)) // changed elsewhere, such as Back or Clear
  }, [current])
  useEffect(() => {
    if (text === sent.current) return
    const timer = setTimeout(() => setQuery({ [name]: (sent.current = text) }), 250)
    return () => clearTimeout(timer)
  }, [name, text])
  return (
    <label className={`field ${name === 'q' ? 'field-search' : ''}`}>
      <span className={name === 'q' ? 'hidden' : undefined}>{label}</span>
      {name === 'q' && <Icon name="search" />}
      <input type={type} min={0} step="any" value={text} placeholder={placeholder} onChange={(event) => setText(event.target.value)} />
    </label>
  )
}

export function Runs({ agents }: { agents: AgentInfo[] | undefined }) {
  usePageTitle('Runs')
  const { query } = useAddress()
  const value = (name: string) => query.get(name) ?? undefined
  const range = value('range') ?? DEFAULT_RANGE
  const sort = value('sort') ?? 'newest'
  const active = filterNames.filter((name) => value(name))
  const key = JSON.stringify([value('agent'), range, sort, ...filterNames.map(value)])

  const path = (cursor?: string) => withQuery('/api/runs', {
    agent: value('agent'), q: value('q'), status: value('status'), version: value('version'), prompt: value('prompt'), tag: value('tag'), conversation: value('conversation'),
    min_ms: value('min_s') && Number(value('min_s')) * 1000, min_cost: value('min_cost'), sort, cursor, from_us: rangeStart(range),
    source: value('source') === 'all' ? undefined : value('source') ?? 'live', failed_check: value('checks') && 'any',
  })
  const first = useData<Page>(key, () => path())

  // `rows` is what is on screen. Fresh data updates it without moving what the reader is looking at.
  const [shown, setShown] = useState<{ key: string; rows: RunSummary[]; next: string | null; more: boolean }>({ key: '', rows: [], next: null, more: false })
  const [waiting, setWaiting] = useState(0)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [problem, setProblem] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [panel, setPanel] = useState<'check' | 'add' | null>(null)

  const showLatest = () => {
    if (!first.data || first.stale) return
    setWaiting(0)
    const fresh = first.data
    setShown((old) => {
      if (old.key !== key || !old.more) return { key, rows: fresh.runs, next: fresh.next, more: false }
      const ids = new Set(fresh.runs.map((run) => run.id))
      return { ...old, rows: [...fresh.runs, ...old.rows.filter((run) => !ids.has(run.id))] }
    })
  }
  useEffect(() => {
    if (!first.data || first.stale) return
    const known = new Set(shown.rows.map((run) => run.id))
    const added = first.data.runs.filter((run) => !known.has(run.id)).length
    if (shown.key !== key || window.scrollY < 80 || added === 0) return showLatest()
    // The reader has scrolled down: refresh the rows in place and offer the new ones.
    const updates = new Map(first.data.runs.map((run) => [run.id, run]))
    setShown((old) => ({ ...old, rows: old.rows.map((run) => updates.get(run.id) ?? run) }))
    setWaiting(added)
  }, [first.data, first.stale, key])
  useEffect(() => {
    setSelected(new Set())
    setConfirming(false)
    setPanel(null)
    setProblem('')
  }, [key])

  const attempt = async (work: () => Promise<void>) => {
    try {
      setProblem('')
      await work()
    } catch (error) {
      setProblem((error as ApiError).message)
    }
  }
  const loadMore = () => attempt(async () => {
    const page = await get<Page>(path(shown.next!))
    setShown((old) => {
      const ids = new Set(old.rows.map((run) => run.id))
      return old.key === key ? { key, rows: [...old.rows, ...page.runs.filter((run) => !ids.has(run.id))], next: page.next, more: true } : old
    })
  })
  const remove = () => attempt(async () => {
    await change('DELETE', '/api/runs', { ids: [...selected] })
    setShown((old) => ({ ...old, rows: old.rows.filter((run) => !selected.has(run.id)) }))
    setSelected(new Set())
    setConfirming(false)
    first.reload()
  })
  const saveFile = () => attempt(() => download('/api/export', { ids: [...selected] }, `clearun-${plural(selected.size, 'run').replace(' ', '-')}.json`))
  const toggle = (id: string) => setSelected((old) => {
    const next = new Set(old)
    if (!next.delete(id)) next.add(id)
    setConfirming(false)
    return next
  })
  const compare = () => {
    const [a, b] = shown.rows.filter((run) => selected.has(run.id)).sort((x, y) => x.start_us - y.start_us)
    go(withQuery('/compare', { a: a!.id, b: b!.id }))
  }

  const clear = () => setQuery(Object.fromEntries(filterNames.map((name) => [name, undefined])))
  const allAgents = !value('agent')
  const ready = shown.key === key

  return (
    <>
      <header className="page-head">
        <h1>Runs</h1>
        <Select label="Period" hideLabel value={range} options={ranges} onChange={(v) => setQuery({ range: v })} />
      </header>
      {first.error && first.error.status !== 0 && <Notice kind="error">{first.error.message}</Notice>}
      {problem && <Notice kind="error">{problem}</Notice>}
      {agents?.length === 0 ? <Connect /> : (
        <>
          <div className="toolbar">
            <FilterBox name="q" label="Search runs" type="search" placeholder="Search questions, answers, errors and all step text" />
            <Select label="Result" hideLabel value={value('status') ?? ''} onChange={(v) => setQuery({ status: v })}
              options={[['', 'Any result'], ...Object.entries(statusWords)]} />
            <Select label="Checks" hideLabel value={value('checks') ?? ''} onChange={(v) => setQuery({ checks: v })} options={[['', 'Any checks'], ['failed', 'Failed a check']]} />
            <Select label="Kind of run" hideLabel value={value('source') ?? 'live'} options={sources} onChange={(v) => setQuery({ source: v === 'live' ? undefined : v })} />
            <Select label="Order" hideLabel value={sort} options={sorts} onChange={(v) => setQuery({ sort: v === 'newest' ? undefined : v })} />
          </div>
          <details className="more-filters" open={active.some((name) => !['q', 'status', 'source', 'checks'].includes(name)) || undefined}>
            <summary>More filters</summary>
            <div className="toolbar">
              <FilterBox name="version" label="Version" />
              <FilterBox name="prompt" label="Prompt version" placeholder="support@3" />
              <FilterBox name="tag" label="Tag" />
              <FilterBox name="conversation" label="Conversation" />
              <FilterBox name="min_s" label="At least (seconds)" type="number" />
              <FilterBox name="min_cost" label="Cost at least ($)" type="number" />
            </div>
          </details>

          {selected.size > 0 && (
            <div className="selection" role="region" aria-label="Selected runs">
              {confirming ? (
                <>
                  <b>Delete {plural(selected.size, 'run')} for good?</b>
                  <button type="button" className="button danger" onClick={remove}>Delete</button>
                  <button type="button" className="button" onClick={() => setConfirming(false)}>Keep</button>
                </>
              ) : (
                <>
                  <b>{selected.size} selected</b>
                  <button type="button" className="button primary" disabled={selected.size !== 2} onClick={compare}>Compare</button>
                  {selected.size !== 2 && <span className="muted">Select two runs to compare them</span>}
                  <button type="button" className="button" aria-expanded={panel === 'check'} onClick={() => setPanel(panel === 'check' ? null : 'check')}>Check these runs</button>
                  <button type="button" className="button" aria-expanded={panel === 'add'} onClick={() => setPanel(panel === 'add' ? null : 'add')}>Add to test set</button>
                  <button type="button" className="button" onClick={saveFile}>Export</button>
                  <button type="button" className="button" onClick={() => setConfirming(true)}>Delete</button>
                  <button type="button" className="button plain" onClick={() => setSelected(new Set())}>Clear selection</button>
                </>
              )}
              {panel === 'check' && <CheckRuns runIds={[...selected]} />}
              {panel === 'add' && <AddToSet runIds={[...selected]} agent={shown.rows.find((run) => selected.has(run.id))?.agent ?? ''} />}
            </div>
          )}
          {waiting > 0 && <button type="button" className="button primary new-runs" onClick={() => { window.scrollTo(0, 0); showLatest() }}>Show {plural(waiting, 'new run')}</button>}

          {ready && shown.rows.length === 0 ? (
            <div className="card empty">
              <h2>No runs match</h2>
              <p>{active.length ? 'Try fewer filters or a longer period.' : 'Choose a longer period above, or start your agent. Runs from tests are hidden: choose Tests above to see them.'}</p>
              {active.length > 0 && <button type="button" className="button" onClick={clear}>Clear filters</button>}
            </div>
          ) : (
            <div className={`card table-card ${ready ? '' : 'stale'}`}>
              <table className="table">
                <thead>
                  <tr>
                    <th><span className="hidden">Select</span></th><th>Result</th><th>Run</th><th>{allAgents ? 'Agent' : 'Version'}</th>
                    <th className="number extra">Steps</th><th className="number">Time</th><th className="number extra">Tokens</th><th className="number">Cost</th><th className="number">Started</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.rows.map((run) => (
                    <tr key={run.id} className={selected.has(run.id) ? 'chosen' : undefined}>
                      <td><label className="check"><input type="checkbox" checked={selected.has(run.id)} onChange={() => toggle(run.id)} aria-label={`Select ${run.name}, ${fullTime(run.start_us)}`} /></label></td>
                      <td><Status value={run.status} /></td>
                      <td className="main-cell">
                        <Link to={`/runs/${encodeURIComponent(run.id)}`}>{run.preview || run.name}</Link>
                        <span className={run.error ? 'status-error' : 'muted'}>{run.error ?? run.name}{run.tags.map((tag) => <i key={tag} className="tag">{tag}</i>)}{run.failed_checks > 0 && <i className="tag tag-failed">{plural(run.failed_checks, 'check')} failed</i>}</span>
                      </td>
                      <td className="short-cell">
                        {allAgents && <span title={run.agent}>{run.agent}</span>}
                        <span className={allAgents ? 'muted' : undefined}>{run.version ? `Version ${run.version}` : 'No version'}</span>
                      </td>
                      <td className="number extra">{count(run.step_count)}</td>
                      <td className="number">{duration(between(run.start_us, run.end_us))}</td>
                      <td className="number extra">{count(run.tokens_in === null && run.tokens_out === null ? null : (run.tokens_in ?? 0) + (run.tokens_out ?? 0))}</td>
                      <td className="number">{cost(run.cost)}</td>
                      <td className="number nowrap" title={fullTime(run.start_us)}>{ago(run.start_us)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {ready && shown.next && <button type="button" className="button load-more" onClick={loadMore}>Load more</button>}
        </>
      )}
    </>
  )
}
