import { useState } from 'react'
import type { ResultRow, RunRow } from '../../../server/types.ts'
import { change } from '../api.ts'
import { plural } from '../format.ts'
import { useAction } from '../ui/form.tsx'
import { AddToSet, CheckRuns } from './shared.tsx'
import { VerdictMark } from './Verdict.tsx'

const order = { fail: 0, unsure: 1, not_judged: 2, pass: 3 }

/** What each check said about a run. You can say whether the AI judged well. */
export function ChecksPanel({ run, results, reload }: { run: RunRow; results: ResultRow[]; reload: () => void }) {
  const [open, setOpen] = useState<'check' | 'add' | null>(null)
  const action = useAction()
  const agree = (row: ResultRow, value: boolean) => action.run(async () => {
    await change('PUT', `/api/runs/${encodeURIComponent(run.id)}/results/${encodeURIComponent(row.check_id)}`, { agree: row.agree === value ? null : value })
    reload()
  })
  const toggle = (name: 'check' | 'add') => setOpen(open === name ? null : name)
  const failed = results.filter((r) => r.verdict === 'fail').length
  return (
    <section className="card" aria-label="Checks">
      <div className="page-head">
        <h2>Checks {results.length > 0 && <span className="muted">{failed ? `${failed} of ${plural(results.length, 'check')} failed` : `${plural(results.length, 'check')}, none failed`}</span>}</h2>
        <div className="row">
          <button type="button" className="button small" aria-expanded={open === 'check'} onClick={() => toggle('check')}>Check this run</button>
          <button type="button" className="button small" aria-expanded={open === 'add'} onClick={() => toggle('add')}>Add to test set</button>
        </div>
      </div>
      {open === 'check' && <CheckRuns runIds={[run.id]} onStarted={reload} />}
      {open === 'add' && <AddToSet runIds={[run.id]} agent={run.agent} />}
      {results.length === 0 ? <p className="muted">This run has not been checked.</p> : (
        <ul className="rows">
          {[...results].sort((a, b) => order[a.verdict] - order[b.verdict]).map((row) => (
            <li key={row.check_id} className="split">
              <div className="result">
                <VerdictMark value={row.verdict} />
                <div><b>{row.check_name}</b><p>{row.reason}</p></div>
              </div>
              {row.judged_by === 'ai' && (row.verdict === 'pass' || row.verdict === 'fail') && (
                <div className="row" role="group" aria-label={`Did the AI judge "${row.check_name}" well?`}>
                  <button type="button" className="button small" aria-pressed={row.agree === true} disabled={action.busy} onClick={() => agree(row, true)}>Agree</button>
                  <button type="button" className="button small" aria-pressed={row.agree === false} disabled={action.busy} onClick={() => agree(row, false)}>Disagree</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {action.result}
    </section>
  )
}
