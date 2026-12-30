import { useState, type ReactNode } from 'react'
import type { Overview } from '../../../server/types.ts'
import { shortDay, shortTime, UNKNOWN } from '../format.ts'

export const CHART_HEIGHT = 160
type Bucket = Overview['buckets'][number]
/** What every chart over time needs. */
interface Part { start_us: number; versions: string[] }

/** The smallest round number that fits, so the axis has clean labels. */
export function niceMax(value: number): number {
  if (value <= 0) return 1
  const base = 10 ** Math.floor(Math.log10(value))
  return [1, 2, 4, 5, 10].map((n) => n * base).find((n) => n >= value) ?? value
}

/** Where a new version was used for the first time. Names that would touch each other are left to the box and the table. */
export function VersionMarks({ buckets }: { buckets: Part[] }) {
  let last = -1
  return buckets.map((b, i) => {
    if (!b.versions.length) return null
    const at = (i + 0.5) / buckets.length
    const named = last < 0 || at - last > 0.14
    if (named) last = at
    return <div key={b.start_us} className={at > 0.85 ? 'version-mark left' : 'version-mark'} style={{ left: `${at * 100}%` }} aria-hidden="true">{named && <span>{b.versions.join(', ')}</span>}</div>
  })
}

/** Everything the charts share: lines, the box with the numbers, the time below and the table. */
export function TimeFrame<B extends Part>({ title, buckets, top, format, legend, names, values, show, children }: {
  title: string; buckets: B[]; top: number; format: (value: number) => string; legend: ReactNode
  /** The columns of the table, and the text for each part of the time. */
  names: { key: string; name: string }[]; values: (b: B) => string[]; show: (b: B) => boolean; children: ReactNode
}) {
  const [active, setActive] = useState<number | null>(null)
  const shown = active === null ? undefined : buckets[active]
  const labels = [0, 1, 2, 3].map((i) => Math.round((i * (buckets.length - 1)) / 3)).filter((n, i, all) => all.indexOf(n) === i)
  const onAxis = buckets.length && buckets.at(-1)!.start_us - buckets[0]!.start_us > 3 * 86_400e6 ? shortDay : shortTime
  const versions = (b: Part) => (b.versions.length ? `First use of ${b.versions.join(', ')}` : '')
  return (
    <figure className="chart">
      <figcaption><h2>{title}</h2>{legend}</figcaption>
      <div className="plot" style={{ height: CHART_HEIGHT }} onMouseLeave={() => setActive(null)}>
        {[1, 0.5, 0].map((share) => <div key={share} className="grid" style={{ bottom: `${share * 100}%` }}><span>{share ? format(top * share) : 0}</span></div>)}
        <VersionMarks buckets={buckets} />
        {children}
        <div className="columns">
          {buckets.map((b, i) => (
            <div
              key={b.start_us} className="column" tabIndex={show(b) ? 0 : undefined} role="img"
              aria-label={`${shortTime(b.start_us)}: ${names.map(({ name }, n) => `${name} ${values(b)[n]}`).join(', ')}. ${versions(b)}`}
              onMouseEnter={() => setActive(i)} onFocus={() => setActive(i)} onBlur={() => setActive(null)}
            />
          ))}
        </div>
        {shown && (
          <div className="tooltip" style={{ left: `clamp(5rem, ${((active! + 0.5) / buckets.length) * 100}%, calc(100% - 5rem))` }}>
            <span className="muted">{shortTime(shown.start_us)}</span>
            {names.map(({ key, name }, n) => <span key={name} className={key}><b>{values(shown)[n]}</b> {name.toLowerCase()}</span>)}
            {versions(shown) && <span className="muted">{versions(shown)}</span>}
          </div>
        )}
      </div>
      <div className="axis">{labels.map((i) => <span key={i}>{onAxis(buckets[i]!.start_us)}</span>)}</div>
      <details>
        <summary>Show as a table</summary>
        <table className="table compact">
          <thead><tr><th>From</th>{names.map(({ name }) => <th key={name} className="number">{name}</th>)}<th>New version</th></tr></thead>
          <tbody>
            {buckets.filter(show).map((b) => (
              <tr key={b.start_us}><td>{shortTime(b.start_us)}</td>{values(b).map((text, n) => <td key={n} className="number">{text}</td>)}<td>{b.versions.join(', ')}</td></tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  )
}

export interface Line {
  name: string
  /** The class with its colour: key-ok or key-second. */
  key: 'key-ok' | 'key-second'
  value: (b: Bucket) => number | null
}

/** Lines stop where nothing was measured, so a gap never looks like a zero. */
export function LineChart({ title, buckets, lines, format }: { title: string; buckets: Bucket[]; lines: Line[]; format: (value: number) => string }) {
  const top = niceMax(Math.max(0, ...buckets.flatMap((b) => lines.map((line) => line.value(b) ?? 0))))
  const x = (i: number) => ((i + 0.5) / buckets.length) * 100
  const y = (value: number) => 100 - (value / top) * 100
  return (
    <TimeFrame
      title={title} buckets={buckets} top={top} format={format} names={lines} show={(b) => lines.some((line) => line.value(b) !== null)}
      values={(b) => lines.map((line) => { const value = line.value(b); return value === null ? UNKNOWN : format(value) })}
      legend={lines.length > 1 && <ul className="legend">{lines.map((line) => <li key={line.name} className={line.key}>{line.name}</li>)}</ul>}
    >
      <svg className="lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        {lines.map((line) => {
          let path = ''
          buckets.forEach((b, i) => {
            const value = line.value(b)
            if (value !== null) path += `${i > 0 && line.value(buckets[i - 1]!) !== null ? 'L' : 'M'}${x(i)} ${y(value)}`
          })
          return <path key={line.name} className={line.key} d={path} />
        })}
      </svg>
      {lines.map((line) => buckets.map((b, i) => {
        const value = line.value(b)
        const alone = value !== null && (buckets[i - 1] === undefined || line.value(buckets[i - 1]!) === null) && (buckets[i + 1] === undefined || line.value(buckets[i + 1]!) === null)
        return alone && <i key={`${line.name}${b.start_us}`} className={`dot ${line.key}`} style={{ left: `${x(i)}%`, top: `${y(value)}%` }} />
      }))}
    </TimeFrame>
  )
}

/** For amounts that add up, such as cost. */
export function ColumnChart<B extends Part>({ title, buckets, name, value, format, least = 0 }: { /** The top of the axis is never below this. */ least?: number; title: string; buckets: B[]; name: string; value: (b: B) => number | null; format: (value: number) => string }) {
  const top = niceMax(Math.max(least, ...buckets.map((b) => value(b) ?? 0)))
  return (
    <TimeFrame
      title={title} buckets={buckets} top={top} format={format} names={[{ key: 'key-ok', name }]} legend={null} show={(b) => value(b) !== null}
      values={(b) => { const amount = value(b); return [amount === null ? UNKNOWN : format(amount)] }}
    >
      <div className="columns" aria-hidden="true">
        {buckets.map((b) => <div key={b.start_us} className="column">{(value(b) ?? 0) > 0 && <i className="mark-ok" style={{ height: `${(value(b)! / top) * 100}%` }} />}</div>)}
      </div>
    </TimeFrame>
  )
}
