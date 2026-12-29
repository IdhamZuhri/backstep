import { useRef, useState, type FormEvent, type ReactNode } from 'react'
import { describeCheck } from '../../../server/checks/describe.ts'
import { kinds, type Check, type CheckRule } from '../../../server/checks/types.ts'
import type { AgentInfo, Example, ExperimentSummary, PromptSummary, Target, TestSet as TestSetData } from '../../../server/types.ts'
import { change, get, useData, withQuery } from '../api.ts'
import { draftOf, RuleFields, ruleOf, useTools } from '../evals/CheckForm.tsx'
import { fromText, toText } from '../evals/fields.ts'
import { aiProblem, ChooseChecks, TargetForm, useAi } from '../evals/shared.tsx'
import { ago, plural, rate } from '../format.ts'
import { go, Link, setQuery, useAddress } from '../router.tsx'
import { brief } from '../run/layout.ts'
import { Confirm, LongField, TextField, useAction } from '../ui/form.tsx'
import { Notice, Select, usePageTitle } from '../ui/parts.tsx'
import { promptOptions } from '../prompts/parts.tsx'
import { versionName } from './Tests.tsx'

type Draft = Omit<Example, 'id'> & { id?: string }
type Update = Omit<Partial<TestSetData>, 'examples'> & { examples?: Draft[] }

function ExampleForm({ example, tools, onSave, onCancel, onDelete }: {
  example?: Example; tools: string[]; onSave: (example: Draft) => Promise<unknown>; onCancel: () => void; onDelete?: () => void
}) {
  const [input, setInput] = useState(toText(example?.input))
  const [expected, setExpected] = useState(toText(example?.expected))
  const [tags, setTags] = useState(example?.tags.join(', ') ?? '')
  const [drafts, setDrafts] = useState(() => (example?.checks ?? []).map((rule, id) => ({ id, ...draftOf(rule) })))
  const { busy, run, result } = useAction()
  const save = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => {
      const checks = drafts.map((draft): CheckRule => {
        const rule = ruleOf(draft)
        if (typeof rule === 'string') throw new Error(rule)
        return rule
      })
      await onSave({
        ...(example ? { id: example.id } : {}), checks, input: fromText(input, example?.input) ?? '', expected: fromText(expected, example?.expected),
        tags: tags.split(',').map((tag) => tag.trim()).filter(Boolean),
      })
    })
  }
  return (
    <form className="form" aria-label={example ? 'Change example' : 'New example'} onSubmit={save}>
      <LongField label="Question" value={input} onChange={setInput} required />
      <LongField label="Expected answer (optional)" value={expected} onChange={setExpected} hint="Used by checks that compare the answer with it. It can say what a good answer contains." />
      <TextField label="Tags (optional)" value={tags} onChange={setTags} hint="Separate them with commas" />
      <fieldset>
        <legend>Checks for this example only</legend>
        {drafts.map((draft) => (
          <div key={draft.id} className="own-check">
            <RuleFields value={draft} tools={tools} onChange={(next) => setDrafts(drafts.map((d) => (d.id === draft.id ? { ...next, id: d.id } : d)))} />
            <button type="button" className="button small" onClick={() => setDrafts(drafts.filter((d) => d.id !== draft.id))}>Remove this check</button>
          </div>
        ))}
        <button type="button" className="button small" onClick={() => setDrafts([...drafts, { id: Math.max(-1, ...drafts.map((d) => d.id)) + 1, ...draftOf() }])}>Add a check</button>
      </fieldset>
      <div className="row">
        <button type="submit" className="button primary" disabled={busy}>Save example</button>
        <button type="button" className="button" onClick={onCancel}>Cancel</button>
        {onDelete && <Confirm label="Delete" question="Delete this example for good?" onYes={onDelete} />}
      </div>
      {result}
    </form>
  )
}

function RunTests({ set, checks, versions, onCancel }: { set: TestSetData; checks: Check[]; versions: string[]; onCancel: () => void }) {
  const target = useData<Target | null>(`target ${set.agent}`, () => `/api/targets/${encodeURIComponent(set.agent)}`, 0)
  const problem = aiProblem(useAi().data)
  const [changing, setChanging] = useState(false)
  const [version, setVersion] = useState('')
  const { query } = useAddress()
  const [prompt, setPrompt] = useState(query.get('prompt') ?? '')
  const { data: prompts } = useData<PromptSummary[]>('prompts', () => '/api/prompts', 0)
  const [note, setNote] = useState('')
  const [repeats, setRepeats] = useState('3')
  const [parallel, setParallel] = useState('1')
  const [timeout, setTimeLimit] = useState('120')
  const { busy, run, result } = useAction()
  const usesAi = [...checks.filter((c) => set.check_ids.includes(c.id)), ...set.examples.flatMap((e) => e.checks)].some((c) => kinds[c.kind].by === 'ai')
  if (target.data === undefined) return null
  if (target.data === null || changing) {
    return (
      <section className="card">
        <h2>How should Clearun reach {set.agent}?</h2>
        <TargetForm agent={set.agent} onSaved={() => { setChanging(false); target.reload() }} />
        <button type="button" className="button" onClick={changing ? () => setChanging(false) : onCancel}>Cancel</button>
      </section>
    )
  }
  const start = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => {
      const body = { set_id: set.id, version, prompt: prompt || null, note, repeats: Number(repeats), parallel: Number(parallel), timeout_s: Number(timeout) }
      go(`/experiments/${(await change<{ id: string }>('POST', '/api/experiments', body)).id}`)
    })
  }
  const numbers = (most: number) => Array.from({ length: most }, (_, i) => [String(i + 1), String(i + 1)] as const)
  return (
    <form className="card form" onSubmit={start}>
      <h2>Run tests</h2>
      <p className="muted">Asks {set.agent} with <code>{target.data.kind === 'address' ? target.data.url : target.data.command}</code> <button type="button" className="button small" onClick={() => setChanging(true)}>Change</button></p>
      <div className="fields-row">
        <TextField label="Version of your agent" value={version} onChange={setVersion} suggestions={versions} placeholder="1.1" />
        {(prompt || (prompts && prompts.length > 0)) && <Select label="Prompt version" value={prompt} onChange={setPrompt} options={[['', 'Whatever is live'], ...promptOptions(prompts ?? [], [prompt])]} />}
        <TextField label="What did you change? (optional)" value={note} onChange={setNote} />
      </div>
      <div className="fields-row">
        <Select label="Ask each question" value={repeats} onChange={setRepeats} options={numbers(10).map(([n]) => [n, plural(Number(n), 'time')] as const)} />
        <Select label="Questions at the same time" value={parallel} onChange={setParallel} options={numbers(4)} />
        <TextField label="Time limit (seconds)" type="number" min={1} max={280} value={timeout} onChange={setTimeLimit} required />
      </div>
      <p className="muted">{plural(set.examples.length * Number(repeats), 'answer')} in total. Asking more than once shows answers that are only right sometimes.</p>
      {usesAi && problem && <Notice>{problem} Until then those checks say Not judged.</Notice>}
      <div className="row">
        <button type="submit" className="button primary" disabled={busy}>Start</button>
        <button type="button" className="button" onClick={onCancel}>Cancel</button>
      </div>
      {result}
    </form>
  )
}

export function TestSet({ id, agents, missing }: { id: string; agents: AgentInfo[] | undefined; missing: ReactNode }) {
  const { data: set, error, reload } = useData<TestSetData>(id, () => `/api/test-sets/${encodeURIComponent(id)}`)
  const { data: checks } = useData<Check[]>('checks', () => '/api/checks')
  const { data: experiments } = useData<ExperimentSummary[]>(`experiments ${id}`, () => withQuery('/api/experiments', { set_id: id }))
  const tools = useTools(set?.agent)
  const { query } = useAddress()
  const [open, setOpen] = useState<string | null>(query.has('prompt') ? 'run' : null) // an example id, 'new', 'run' or 'name'
  const [name, setName] = useState('')
  const [ticked, setTicked] = useState<string[] | null>(null)
  const saving = useRef<Promise<unknown>>(Promise.resolve())
  const { busy, run, result } = useAction()
  usePageTitle(set?.name ?? 'Test set')
  if (error?.status === 404) return missing
  if (!set || !checks) return error && error.status !== 0 ? <Notice kind="error">{error.message}</Notice> : null

  /** One save after another, each on top of the newest data, so no save can undo another. */
  const store = (update: (now: TestSetData) => Update) => {
    const next = saving.current.then(async () => {
      const now = await get<TestSetData>(`/api/test-sets/${encodeURIComponent(id)}`)
      await change('PUT', '/api/test-sets', { ...now, ...update(now) })
      reload()
    })
    saving.current = next.catch(() => undefined)
    return next
  }
  const save = async (update: (now: TestSetData) => Update) => {
    await store(update)
    setOpen(null)
  }
  /** Leaves an open form alone. */
  const choose = (check_ids: string[]) => {
    setTicked(check_ids)
    void run(() => store(() => ({ check_ids }))).then((saved) => void (saved || setTicked(null)))
  }
  const remove = () => run(async () => {
    await change('DELETE', `/api/test-sets/${encodeURIComponent(id)}`, {})
    go('/tests')
  })
  const versions = agents?.find((a) => a.agent === set.agent)?.versions ?? []
  return (
    <>
      <nav className="crumbs" aria-label="Breadcrumb"><Link to="/tests">Tests</Link><span aria-hidden="true">/</span><span>{set.agent}</span></nav>
      <header className="page-head">
        {open === 'name' ? (
          <form className="fields-row" onSubmit={(event) => { event.preventDefault(); void run(() => save(() => ({ name }))) }}>
            <TextField label="Name" value={name} onChange={setName} required />
            <button type="submit" className="button primary" disabled={busy}>Save</button>
            <button type="button" className="button" onClick={() => setOpen(null)}>Cancel</button>
          </form>
        ) : <h1>{set.name}</h1>}
        <div className="row">
          <button type="button" className="button primary" disabled={open === 'run' || !set.examples.length} onClick={() => setOpen('run')}>Run tests</button>
          <button type="button" className="button" onClick={() => { setName(set.name); setOpen('name') }}>Rename</button>
          <a className="button" href={`/api/test-sets/${encodeURIComponent(id)}/export`} download>Export</a>
          <Confirm label="Delete" question="Delete this test set for good? Its results stay on the Tests page." disabled={busy} onYes={remove} />
        </div>
      </header>
      {result}
      {open === 'run' && <RunTests set={set} checks={checks} versions={versions} onCancel={() => { setOpen(null); setQuery({ prompt: undefined }) }} />}

      {experiments && experiments.length > 0 && (
        <section className="card">
          <h2>Results</h2>
          <table className="table compact">
            <thead><tr><th>Version</th><th>Passed</th><th className="wide-only">What changed</th><th className="number">Started</th></tr></thead>
            <tbody>
              {experiments.map((e, i) => {
                const before = experiments.slice(i + 1).find((x) => x.status === 'done')
                return (
                  <tr key={e.id}>
                    <td><Link to={withQuery(`/experiments/${e.id}`, { before: before?.id })}>{versionName(e)}</Link></td>
                    <td>{e.status === 'running' || e.status === 'waiting' ? `Running, ${e.done} of ${e.total}` : <span className="meter"><i><b style={{ width: `${(e.score.rate ?? 0) * 100}%` }} /></i>{rate(e.score.rate)}</span>}{e.status === 'stopped' && <span className="muted">Stopped after {e.done} of {e.total}</span>}</td>
                    <td className="wide-only">{e.note || <span className="muted">-</span>}</td>
                    <td className="number">{ago(e.started_us)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </section>
      )}

      <section className="card">
        <h2>Checks for every example</h2>
        <ChooseChecks checks={checks} chosen={ticked ?? set.check_ids} onChange={choose} />
      </section>

      <section className="card">
        <div className="page-head">
          <h2>{plural(set.examples.length, 'example')}</h2>
          <button type="button" className="button" disabled={open === 'new'} onClick={() => setOpen('new')}>Add example</button>
        </div>
        {open === 'new' && <ExampleForm tools={tools} onCancel={() => setOpen(null)} onSave={(example) => save((now) => ({ examples: [...now.examples, example] }))} />}
        {!set.examples.length && open !== 'new' && <p className="muted">Add a question here, or select runs on the <Link to={withQuery('/runs', { agent: set.agent })}>Runs page</Link> and choose Add to test set.</p>}
        <ul className="rows">
          {set.examples.map((example) => (open === example.id ? (
            <li key={example.id}>
              <ExampleForm example={example} tools={tools} onCancel={() => setOpen(null)} onSave={(next) => save((now) => ({ examples: now.examples.map((e) => (e.id === example.id ? next : e)) }))}
                onDelete={() => void run(() => save((now) => ({ examples: now.examples.filter((e) => e.id !== example.id) })))} />
            </li>
          ) : (
            <li key={example.id} className="split">
              <div>
                <b>{brief(example.input) || '(empty question)'}</b>{example.tags.map((tag) => <i key={tag} className="tag">{tag}</i>)}
                {example.expected !== null && <p>Expected: {brief(example.expected)}</p>}
                {example.checks.length > 0 && <ul className="muted sentences">{example.checks.map((rule, i) => <li key={i}>{describeCheck(rule)}</li>)}</ul>}
              </div>
              <button type="button" className="button small" onClick={() => setOpen(example.id)} aria-label={`Change ${brief(example.input)}`}>Change</button>
            </li>
          )))}
        </ul>
      </section>
    </>
  )
}
