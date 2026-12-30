import { useState } from 'react'
import { describeCheck } from '../../../server/checks/describe.ts'
import { kinds, type Check } from '../../../server/checks/types.ts'
import type { JudgeAccuracy } from '../../../server/types.ts'
import { change, useData } from '../api.ts'
import { CheckForm } from '../evals/CheckForm.tsx'
import { LiveChecks } from '../evals/LiveChecks.tsx'
import { aiProblem, useAi } from '../evals/shared.tsx'
import { Confirm, useAction } from '../ui/form.tsx'
import { Link } from '../router.tsx'
import { Notice, usePageTitle } from '../ui/parts.tsx'
import { TestsHead } from './Tests.tsx'

const ENOUGH = 20

export function Checks() {
  usePageTitle('Checks')
  const { data: checks, error, reload } = useData<Check[]>('checks', () => '/api/checks')
  const { data: accuracy } = useData<JudgeAccuracy[]>('accuracy', () => '/api/checks/accuracy')
  const problem = aiProblem(useAi().data)
  const [open, setOpen] = useState<string | null>(null)
  const { busy, run, result } = useAction()
  const close = () => setOpen(null)
  const done = () => { close(); reload() }
  const remove = (id: string) => run(async () => {
    await change('DELETE', `/api/checks/${encodeURIComponent(id)}`, {})
    reload()
  })
  return (
    <>
      <TestsHead at="/tests/checks"><button type="button" className="button primary" disabled={open === ''} onClick={() => setOpen('')}>New check</button></TestsHead>
      {error && error.status !== 0 && <Notice kind="error">{error.message}</Notice>}
      {problem && checks?.some((c) => kinds[c.kind].by === 'ai') && <Notice>{problem}</Notice>}
      {result}
      {open === '' && <CheckForm onDone={done} onCancel={close} />}
      {checks?.length === 0 && open === null && (
        <div className="card empty">
          <h2>No checks yet</h2>
          <p>A check decides whether an answer is good. Exact rules look at words, tools, time and cost. The local AI can judge meaning, facts and tone, in English and Malay.</p>
          <button type="button" className="button primary" onClick={() => setOpen('')}>New check</button>
        </div>
      )}
      {checks && checks.length > 0 && (
        <ul className="card rows">
          {checks.map((check) => {
            const known = accuracy?.find((a) => a.check_id === check.id)
            if (open === check.id) return <li key={check.id}><CheckForm check={check} onDone={done} onCancel={close} /></li>
            return (
              <li key={check.id} className="split">
                <div>
                  <b>{check.name}</b>
                  <p>{describeCheck(check)}</p>
                  <p className="muted">{kinds[check.kind].by === 'rule' ? 'Exact rule' : known?.rate != null ? `Judged by the AI. It agreed with you ${known.agreed} of ${known.total} times.`
                    : <>Judged by the AI. <Link to="/tests/review">Rate {ENOUGH} results</Link> to see how often it agrees with you ({known?.total ?? 0} so far).</>}</p>
                </div>
                <div className="row">
                  <button type="button" className="button small" onClick={() => setOpen(check.id)} aria-label={`Change ${check.name}`}>Change</button>
                  <Confirm label="Remove" question="Remove this check? Earlier results stay." yes="Remove" disabled={busy} onYes={() => remove(check.id)} />
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {checks && checks.length > 0 && <LiveChecks checks={checks} />}
    </>
  )
}
