import { useState, type FormEvent } from 'react'
import { describeCheck } from '../../../server/checks/describe.ts'
import { kinds, type Check } from '../../../server/checks/types.ts'
import type { Reply, Target, TestSet, TestSetSummary } from '../../../server/types.ts'
import { change, useData } from '../api.ts'
import { plural } from '../format.ts'
import { Link } from '../router.tsx'
import { TextField, useAction } from '../ui/form.tsx'
import { Notice, Select } from '../ui/parts.tsx'

export interface AiInfo { running: boolean; model: string; hasModel: boolean; loaded: boolean; waiting: number; checking: { done: number; total: number } | null }
export const useAi = () => useData<AiInfo>('ai', () => '/api/ai', 5000)

/** Says why AI checks cannot give a verdict now, or null when they can. */
export const aiProblem = (ai: AiInfo | undefined): string | null =>
  !ai ? null : !ai.running ? 'Ollama is not running. Start it to use checks that are judged by the AI.' : !ai.hasModel ? `Ollama does not have the model ${ai.model}. Get it with: ollama pull ${ai.model}` : null

export function ChooseChecks({ checks, chosen, onChange }: { checks: Check[]; chosen: string[]; onChange: (ids: string[]) => void }) {
  const problem = aiProblem(useAi().data)
  if (!checks.length) return <p className="muted">You have no checks yet. <Link to="/tests/checks">Make a check</Link></p>
  const usesAi = checks.some((c) => chosen.includes(c.id) && kinds[c.kind].by === 'ai')
  return (
    <>
      <ul className="choices">
        {checks.map((check) => (
          <li key={check.id}>
            <label className="tick">
              <input type="checkbox" checked={chosen.includes(check.id)} onChange={(event) => onChange(event.target.checked ? [...chosen, check.id] : chosen.filter((id) => id !== check.id))} />
              <span><b>{check.name}</b> <span className="muted">{describeCheck(check)}{kinds[check.kind].by === 'ai' && ' Judged by the AI.'}</span></span>
            </label>
          </li>
        ))}
      </ul>
      {usesAi && problem && <Notice>{problem} Until then these checks say Not judged.</Notice>}
    </>
  )
}

/** Checks stored runs in the background. */
export function CheckRuns({ runIds, onStarted }: { runIds: string[]; onStarted?: () => void }) {
  const checks = useData<Check[]>('checks', () => '/api/checks', 0).data
  const [chosen, setChosen] = useState<string[]>([])
  const { busy, run, result } = useAction()
  if (!checks) return null
  const start = () => run(async () => {
    const { started } = await change<{ started: number }>('POST', '/api/runs/check', { run_ids: runIds, check_ids: chosen })
    onStarted?.()
    return `Checking ${plural(started, 'run')}. The results appear on each run.`
  })
  return (
    <div className="panel">
      <ChooseChecks checks={checks} chosen={chosen} onChange={setChosen} />
      {checks.length > 0 && <button type="button" className="button primary" disabled={busy || !chosen.length} onClick={start}>Check {plural(runIds.length, 'run')}</button>}
      {result}
    </div>
  )
}

const NEW = 'new'
export function AddToSet({ runIds, agent }: { runIds: string[]; agent: string }) {
  const sets = useData<TestSetSummary[]>('sets', () => '/api/test-sets', 0)
  const [picked, setPicked] = useState('')
  const [name, setName] = useState('')
  const { busy, run, result } = useAction()
  if (!sets.data) return null
  const chosen = picked || sets.data.find((s) => s.agent === agent)?.id || NEW
  const add = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => {
      const id = chosen === NEW ? (await change<TestSet>('PUT', '/api/test-sets', { name: name.trim() || agent, agent })).id : chosen
      setPicked(id)
      const { added } = await change<{ added: number }>('POST', `/api/test-sets/${encodeURIComponent(id)}/examples`, { run_ids: runIds })
      sets.reload()
      return `${plural(added, 'example')} added. Check the expected answers, because they come from what the agent said.`
    })
  }
  return (
    <form className="panel" onSubmit={add}>
      <div className="fields-row">
        <Select label="Test set" value={chosen} onChange={setPicked} options={[...sets.data.map((s) => [s.id, `${s.name} (${s.agent})`] as const), [NEW, 'New test set'] as const]} />
        {chosen === NEW && <TextField label="Name" value={name} onChange={setName} placeholder={agent} />}
        <button type="submit" className="button primary" disabled={busy}>Add {plural(runIds.length, 'run')}</button>
        {chosen !== NEW && <Link className="button" to={`/tests/sets/${encodeURIComponent(chosen)}`}>Open test set</Link>}
      </div>
      {result}
    </form>
  )
}

type Tried = Reply & { run_id: string; steps: number }

/** The only place where a command is entered. Clearun runs it exactly as it is written. */
export function TargetForm({ agent, onSaved }: { agent: string; onSaved?: () => void }) {
  const { data, stale } = useData<Target | null>(`target ${agent}`, () => `/api/targets/${encodeURIComponent(agent)}`, 0)
  return data === undefined || stale ? null : <TargetFields key={agent} agent={agent} saved={data} {...(onSaved ? { onSaved } : {})} />
}

function TargetFields({ agent, saved, onSaved }: { agent: string; saved: Target | null; onSaved?: () => void }) {
  const [kind, setKind] = useState<Target['kind']>(saved?.kind ?? 'command')
  const [url, setUrl] = useState(saved?.kind === 'address' ? saved.url : 'http://127.0.0.1:4750')
  const [command, setCommand] = useState(saved?.kind === 'command' ? saved.command : '')
  const [folder, setFolder] = useState(saved?.kind === 'command' ? saved.folder : '')
  const [question, setQuestion] = useState('Hello')
  const [tried, setTried] = useState<Tried | null>(null)
  const { busy, run, result } = useAction()
  const path = `/api/targets/${encodeURIComponent(agent)}`
  const store = () => change('PUT', path, kind === 'address' ? { kind, url } : { kind, command, folder })
  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (await run(async () => { await store(); return 'Saved.' })) onSaved?.()
  }
  const tryIt = () => run(async () => {
    setTried(null)
    await store()
    setTried(await change<Tried>('POST', `${path}/try`, { input: question }))
  })
  return (
    <form className="form" onSubmit={save}>
      <Select label="How to reach it" value={kind} onChange={(value) => setKind(value as Target['kind'])} options={[['command', 'Start a program for each question'], ['address', 'Send questions to an address']]} />
      {kind === 'command' ? (
        <>
          <TextField label="Command" value={command} onChange={setCommand} required placeholder="python agent.py" hint="Clearun runs this on your computer, with your rights. Only enter a command you trust. The question arrives as text input, never in the command." />
          <TextField label="Folder (optional)" value={folder} onChange={setFolder} hint="Where the command runs, such as the folder of your agent" />
        </>
      ) : <TextField label="Address" type="url" value={url} onChange={setUrl} required hint="Your agent must be running. With the kit: serve(your_function)" />}
      <div className="try">
        <TextField label="Question to try" value={question} onChange={setQuestion} />
        <button type="button" className="button" disabled={busy} onClick={tryIt}>{busy ? 'Waiting for an answer…' : 'Save and try'}</button>
      </div>
      <div aria-live="polite">
        {tried && ('error' in tried ? <Notice kind="error">{tried.error}</Notice> : (
          <Notice>It works. Answer: {(typeof tried.output === 'string' ? tried.output : JSON.stringify(tried.output)).slice(0, 500)} <Link to={`/runs/${tried.run_id}`}>See the run</Link>
            {tried.steps === 0 && <><br />No steps arrived, so checks on tools and steps cannot work. Use the kit in your agent to send them.</>}</Notice>
        ))}
      </div>
      <div className="row"><button type="submit" className="button primary" disabled={busy}>Save</button></div>
      {result}
    </form>
  )
}
