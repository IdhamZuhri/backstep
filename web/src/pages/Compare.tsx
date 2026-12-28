import { useMemo, useState, type ReactNode } from 'react'
import type { CompareRow, RunRow, StepRow } from '../../../server/types.ts'
import { useData, withQuery } from '../api.ts'
import { between, cost, count, duration, fullTime, plural } from '../format.ts'
import { Link, useAddress } from '../router.tsx'
import { diffWords, type DiffPart } from '../run/graph.ts'
import { Icon } from '../ui/Icon.tsx'
import { Notice, Status, usePageTitle } from '../ui/parts.tsx'
import { titleOf } from './Run.tsx'

interface Comparison { a: RunRow; b: RunRow; rows: CompareRow[] }

const words = { same: 'Same', changed: 'Changed', added: 'Only in B', removed: 'Only in A' }
const asText = (value: unknown) => (value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value, null, 2))
const allTokens = (row: { tokens_in: number | null; tokens_out: number | null }) =>
  row.tokens_in === null && row.tokens_out === null ? null : (row.tokens_in ?? 0) + (row.tokens_out ?? 0)
const time = (row: { start_us: number; end_us: number | null }) => between(row.start_us, row.end_us)

function difference(a: number | null, b: number | null, format: (n: number) => string): string {
  if (a === null || b === null) return '-'
  if (a === b) return 'same'
  return `${b > a ? '+' : '-'}${format(Math.abs(b - a))}`
}

const Parts = ({ parts }: { parts: DiffPart[] }) =>
  parts.length ? <pre className="content prose">{parts.map((p, i) => (p.changed ? <mark key={i}>{p.text}</mark> : p.text))}</pre> : <p className="muted">Nothing recorded.</p>

function Texts({ name, left, right }: { name: string; left: unknown; right: unknown }) {
  const parts = useMemo(() => diffWords(asText(left), asText(right)), [left, right])
  if (!parts.left.length && !parts.right.length) return null
  return (
    <div className="pair">
      <div><b className="muted">{name}</b><Parts parts={parts.left} /></div>
      <div><b className="muted">{name}</b><Parts parts={parts.right} /></div>
    </div>
  )
}

const Cell = ({ step, depth }: { step: StepRow | null; depth: number }) => step ? (
  <span className="step-name" style={{ paddingLeft: Math.min(depth, 12) * 14 }}>
    <Icon name={step.type} size={15} /><span className="step-label">{step.name}</span>
    {step.status === 'error' && <span className="status-error"><Icon name="error" size={14} /></span>}
    <span className="step-time">{duration(time(step))}</span>
  </span>
) : <span className="step-name muted">-</span>

export function Compare({ missing }: { missing: ReactNode }) {
  usePageTitle('Compare')
  const { query } = useAddress()
  const [idA, idB] = [query.get('a') ?? '', query.get('b') ?? '']
  const [onlyChanges, setOnlyChanges] = useState(false)
  const { data, error } = useData<Comparison>(`${idA} ${idB}`, () => withQuery('/api/compare', { a: idA, b: idB }), 15_000)
  if (error?.status === 404) return missing
  if (!data) return error && error.status !== 0 ? <Notice kind="error">{error.message}</Notice> : null

  const { a, b } = data
  const different = data.rows.filter((row) => row.change !== 'same').length
  const rows = onlyChanges ? data.rows.filter((row) => row.change !== 'same') : data.rows
  const facts: [string, ReactNode, ReactNode, string][] = [
    ['Result', <Status value={a.status} />, <Status value={b.status} />, a.status === b.status ? 'same' : 'changed'],
    ['Version', a.version ?? '-', b.version ?? '-', a.version === b.version ? 'same' : 'changed'],
    ['Steps', count(a.step_count), count(b.step_count), difference(a.step_count, b.step_count, count)],
    ['Time', duration(time(a)), duration(time(b)), difference(time(a), time(b), duration)],
    ['Tokens', count(allTokens(a)), count(allTokens(b)), difference(allTokens(a), allTokens(b), count)],
    ['Cost', cost(a.cost), cost(b.cost), difference(a.cost, b.cost, cost)],
  ]
  return (
    <>
      <header className="page-head"><h1>Compare two runs</h1><Link className="button" to={withQuery('/compare', { a: idB, b: idA })}>Swap A and B</Link></header>
      <section className="card">
        <table className="table compact compare-facts">
          <thead>
            <tr>
              <th />{([['A', a], ['B', b]] as const).map(([name, run]) => (
                <th key={name}><b>{name}</b> <Link to={`/runs/${encodeURIComponent(run.id)}`}>{titleOf(run)}</Link><br />{fullTime(run.start_us)}</th>
              ))}<th>B compared with A</th>
            </tr>
          </thead>
          <tbody>{facts.map(([name, left, right, change]) => <tr key={name}><td className="muted">{name}</td><td>{left}</td><td>{right}</td><td>{change}</td></tr>)}</tbody>
        </table>
      </section>
      <section className="card">
        <h2>Final answer</h2>
        <Texts name="Output" left={a.output ?? a.error} right={b.output ?? b.error} />
      </section>
      <section className="card">
        <div className="page-head">
          <h2>Steps <span className="muted">{different ? `${plural(different, 'difference')}` : 'no differences'}</span></h2>
          <label className="row"><input type="checkbox" checked={onlyChanges} onChange={(event) => setOnlyChanges(event.target.checked)} />Only show differences</label>
        </div>
        <ul className="compare-rows">
          {rows.map(({ left, right, change, depth }) => (
            <li key={`${left?.id} ${right?.id}`}>
              <details>
                <summary className={`change-${change}`}><Cell step={left} depth={depth} /><Cell step={right} depth={depth} /><span className="change">{words[change]}</span></summary>
                <Texts name="Input" left={left?.input} right={right?.input} />
                <Texts name="Output" left={left?.output} right={right?.output} />
                <Texts name="Error" left={left?.error} right={right?.error} />
              </details>
            </li>
          ))}
        </ul>
      </section>
    </>
  )
}
