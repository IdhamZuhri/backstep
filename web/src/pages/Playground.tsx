import { useEffect, useRef, useState } from 'react'
import { NAME, NAME_RULE, readRef, variablesOf } from '../../../server/prompts/text.ts'
import type { ChatReply } from '../../../server/local-ai/ollama.ts'
import type { Example, PromptDetail, PromptSummary, TestSet, TestSetSummary } from '../../../server/types.ts'
import { change, get, useData, type ApiError } from '../api.ts'
import { toText } from '../evals/fields.ts'
import { duration, plural } from '../format.ts'
import { promptOptions, promptPath } from '../prompts/parts.tsx'
import { Link, useAddress } from '../router.tsx'
import { brief } from '../run/layout.ts'
import { LongField, TextField, useAction } from '../ui/form.tsx'
import { CopyButton, Notice, Select, usePageTitle } from '../ui/parts.tsx'

interface Try {
  id: number
  /** The version the text came from, such as support@3. Empty for your own text. */
  from: string
  original: string
  text: string
  model: string
  temperature: string
  state?: 'waiting' | 'running' | undefined
  reply?: ChatReply | undefined
  /** What the answer was made with, to notice a later change. */
  made?: string | undefined
  /** Your own changes, replaced by choosing another version. */
  before?: { from: string; original: string; text: string } | undefined
  problem?: string | undefined
}

let nextId = 0
const empty = (over: Partial<Try> = {}): Try => ({ id: nextId++, from: '', original: '', text: '', model: '', temperature: '0', ...over })

async function textOf(ref: string): Promise<string> {
  const { name, version } = readRef(ref)!
  const found = (await get<PromptDetail>(`/api/prompts/${name}`)).versions.find((v) => v.version === version)
  if (!found) throw new Error(`There is no ${ref}.`)
  return found.text
}

/** Takes a question from one of the test sets. */
function FromTestSet({ onPick }: { onPick: (question: string) => void }) {
  const { data: sets } = useData<TestSetSummary[]>('sets', () => '/api/test-sets', 0)
  const [examples, setExamples] = useState<Example[]>([])
  const [set, setSet] = useState('')
  const { run, result } = useAction()
  if (!sets?.length) return null
  const open = (id: string) => {
    setSet(id)
    setExamples([])
    if (id) void run(async () => setExamples((await get<TestSet>(`/api/test-sets/${encodeURIComponent(id)}`)).examples))
  }
  return (
    <div className="fields-row">
      <Select label="Take a question from" value={set} onChange={open} options={[['', 'Choose a test set'], ...sets.map((s) => [s.id, s.name] as const)]} />
      {examples.length > 0 && <Select label="Question" value="" onChange={(i) => i && onPick(toText(examples[Number(i)]!.input))} options={[['', 'Choose a question'], ...examples.map((e, i) => [String(i), brief(e.input)] as const)]} />}
      {result}
    </div>
  )
}

function Column({ of, number, options, models, busy, old, onChange, onLoad, onRemove }: {
  old: boolean; of: Try; number: number; options: [string, string][]; models: string[]; busy: boolean
  onChange: (over: Partial<Try>) => void; onLoad: (ref: string) => void; onRemove: (() => void) | undefined
}) {
  const [name, setName] = useState('')
  const { busy: saving, run, result } = useAction()
  const changed = of.text !== of.original
  const target = of.from.split('@')[0]!
  const save = () => run(async () => {
    const to = target || name
    if (!NAME.test(to)) throw new Error(NAME_RULE)
    const saved = await change<PromptDetail>('PUT', '/api/prompts', { name: to, text: of.text, note: 'From the playground' })
    onChange({ from: `${to}@${saved.newest}`, original: of.text })
    return `Saved as ${to}@${saved.newest}. It is a draft until you make it live.`
  })
  return (
    <section className="card form" aria-label={`Try ${number}`}>
      <fieldset className="plain" disabled={busy}>
      <div className="fields-row">
        <Select label="Prompt" value={of.from} onChange={onLoad} options={[['', 'Your own text'], ...options]} />
        {onRemove && <button type="button" className="button" disabled={busy} onClick={onRemove}>Remove</button>}
      </div>
      <div className="prompt-text"><LongField label={changed && of.from ? `Text (changed from ${of.from})` : 'Text'} value={of.text} onChange={(text) => onChange({ text })} rows={8} /></div>
      {of.before && <button type="button" className="button small" onClick={() => onChange({ ...of.before, before: undefined })}>Bring back your changed text</button>}
      {changed && of.text.trim() && (
        <div className="fields-row">
          {!target && <TextField label="Save it as a prompt called" value={name} onChange={setName} placeholder="support" />}
          <button type="button" className="button" disabled={saving} onClick={save}>{target ? `Save as a new version of ${target}` : 'Save'}</button>
        </div>
      )}
      {result}
      <div className="fields-row">
        <Select label="Model" value={of.model} onChange={(model) => onChange({ model })} options={models.map((m) => [m, m] as const)} />
        <TextField label="Temperature (0 to 2)" type="number" min={0} max={2} step={0.1} value={of.temperature} onChange={(temperature) => onChange({ temperature })} />
      </div>
      </fieldset>
      <div className="answer" aria-live="polite">
        {old && <Notice>You changed something after this answer. Run again for a new one.</Notice>}
        {of.state === 'waiting' && <p className="muted">Waiting for its turn</p>}
        {of.state === 'running' && <p className="muted">The model is writing. The first answer takes longer.</p>}
        {of.problem && <Notice kind="error">{of.problem}</Notice>}
        {of.reply && (
          <>
            <div className="content prose">{of.reply.text || '(empty answer)'}</div>
            <p className="muted">{duration(of.reply.ms)}{of.reply.tokens_out !== null && `, ${plural(of.reply.tokens_out, 'token')}`}{of.reply.cut && '. Cut off at the limit'}</p>
            <CopyButton text={of.reply.text} />
          </>
        )}
        {!of.state && !of.problem && !of.reply && <p className="muted">The answer appears here.</p>}
      </div>
    </section>
  )
}

export function Playground() {
  usePageTitle('Playground')
  const { query } = useAddress()
  const { data: prompts } = useData<PromptSummary[]>('prompts', () => '/api/prompts')
  const { data: models, error: noModels } = useData<string[]>('models', () => '/api/models', 10_000)
  const [tries, setTries] = useState<Try[]>(() => {
    const refs = ['a', 'b', 'c'].map((name) => query.get(name) ?? '').filter((ref) => readRef(ref))
    return refs.length ? refs.map((from) => empty({ from })) : [empty()]
  })
  const [question, setQuestion] = useState('')
  const [values, setValues] = useState<Record<string, string>>({})
  const [most, setMost] = useState('500')
  const [busy, setBusy] = useState(false)
  const stop = useRef<AbortController | null>(null)
  useEffect(() => () => stop.current?.abort(), [])

  const update = (id: number, over: Partial<Try>) => setTries((old) => old.map((t) => (t.id === id ? { ...t, ...over } : t)))
  const load = async (id: number, ref: string) => {
    const old = tries.find((t) => t.id === id)!
    const own = old.text !== old.original && old.text.trim() !== ''
    update(id, { from: ref, problem: undefined })
    if (!ref) return update(id, { original: '' })
    try {
      const text = await textOf(ref)
      // Another version may have been chosen while this one was on its way.
      setTries((all) => all.map((t) => (t.id === id && t.from === ref ? { ...t, text, original: text, before: own ? { from: old.from, original: old.original, text: old.text } : undefined, reply: undefined } : t)))
    } catch (error) {
      update(id, { problem: (error as ApiError).message })
    }
  }
  useEffect(() => { for (const t of tries) if (t.from) void load(t.id, t.from) }, [])

  const names = [...new Set(tries.flatMap((t) => variablesOf(t.text)))]
  const model = (t: Try) => t.model || models?.[0] || ''
  const madeWith = (t: Try) => JSON.stringify([t.text, model(t), t.temperature, question, most, variablesOf(t.text).map((name) => values[name] ?? '')])
  const start = async () => {
    const control = (stop.current = new AbortController())
    setBusy(true)
    const wanted = tries
    setTries((old) => old.map((t) => ({ ...t, state: 'waiting', reply: undefined, problem: undefined })))
    for (const t of wanted) {
      if (control.signal.aborted) break
      update(t.id, { state: 'running' })
      try {
        const variables = Object.fromEntries(variablesOf(t.text).map((name) => [name, values[name] ?? '']))
        const reply = await change<ChatReply>('POST', '/api/playground', { model: model(t), text: t.text, variables, message: question, temperature: Number(t.temperature), max_tokens: Number(most) }, control.signal)
        update(t.id, { state: undefined, reply, made: madeWith(t) })
      } catch (error) {
        update(t.id, { state: undefined, problem: (error as ApiError).message })
      }
    }
    setTries((old) => old.map((t) => ({ ...t, state: undefined })))
    setBusy(false)
  }
  const refs = tries.map((t) => t.from).filter(Boolean)
  return (
    <>
      <nav className="crumbs" aria-label="Breadcrumb"><Link to="/prompts">Prompts</Link><span aria-hidden="true">/</span><span>Playground</span></nav>
      <header className="page-head"><h1>Playground</h1></header>
      <p className="muted">Asks a model on this computer, with your prompt and one question. Your agent and its tools are not used. To check those, test a version with a test set{refs[0] && <> from <Link to={promptPath(readRef(refs[0])!.name, readRef(refs[0])!.version)}>its page</Link></>}.</p>
      {noModels && noModels.status !== 0 && <Notice kind="error">{noModels.message} The playground needs it.</Notice>}
      {models?.length === 0 && <Notice>Ollama has no model that can write. Get one with <code>ollama pull qwen3.5:4b</code></Notice>}
      <form className="card form" onSubmit={(event) => { event.preventDefault(); void start() }}>
        <LongField label="Question" value={question} onChange={setQuestion} required rows={2} placeholder="Boleh saya pulangkan barang selepas 20 hari?" />
        <FromTestSet onPick={setQuestion} />
        {names.length > 0 && (
          <fieldset><legend>Values for the variables</legend>
            <div className="fields-row">{names.map((name) => <TextField key={name} label={name} value={values[name] ?? ''} onChange={(value) => setValues({ ...values, [name]: value })} />)}</div>
          </fieldset>
        )}
        <div className="fields-row">
          <TextField label="Longest answer (tokens)" type="number" min={1} max={2000} value={most} onChange={setMost} required />
          {busy ? <button type="button" className="button" onClick={() => stop.current?.abort()}>Stop</button>
            : <button type="submit" className="button primary" disabled={!models?.length || tries.some((t) => !t.text.trim())}>Run</button>}
          <button type="button" className="button" disabled={busy || tries.length > 2} onClick={() => setTries([...tries, empty({ ...tries.at(-1)!, id: nextId++, reply: undefined, problem: undefined })])}>Add a column</button>
        </div>
      </form>
      <div className="tries">
        {tries.map((t, i) => (
          <Column key={t.id} of={{ ...t, model: model(t) }} number={i + 1} models={models ?? []} busy={busy} old={t.reply !== undefined && t.made !== madeWith(t)} options={promptOptions(prompts ?? [], refs)}
            onChange={(over) => update(t.id, over)} onLoad={(ref) => void load(t.id, ref)} onRemove={tries.length > 1 ? () => setTries(tries.filter((x) => x.id !== t.id)) : undefined} />
        ))}
      </div>
    </>
  )
}
