import { useState } from 'react'
import type { Overview } from '../../../server/types.ts'
import { count, shortTime } from '../format.ts'

const HEIGHT = 160

/** The smallest round number that fits, so the axis has clean labels. */
function niceMax(value: number): number {
  const base = 10 ** Math.floor(Math.log10(Math.max(value, 1)))
  return [1, 2, 4, 5, 10].map((n) => n * base).find((n) => n >= value) ?? value
}

export function RunsChart({ buckets }: { buckets: Overview['buckets'] }) {
  const [active, setActive] = useState<number | null>(null)
  const top = Math.max(4, niceMax(Math.max(...buckets.map((b) => b.ok + b.error), 0)))
  const shown = active === null ? undefined : buckets[active]
  const labels = [0, 1, 2, 3].map((i) => Math.round((i * (buckets.length - 1)) / 3)).filter((n, i, all) => all.indexOf(n) === i)

  return (
    <figure className="chart">
      <figcaption>
        <h2>Runs over time</h2>
        <ul className="legend"><li className="key-ok">Success</li><li className="key-error">Failed</li></ul>
      </figcaption>
      <div className="plot" style={{ height: HEIGHT }} onMouseLeave={() => setActive(null)}>
        {[1, 0.5, 0].map((share) => <div key={share} className="grid" style={{ bottom: `${share * 100}%` }}><span>{count(top * share)}</span></div>)}
        <div className="columns">
          {buckets.map((b, i) => (
            <div
              key={b.start_us} className="column" tabIndex={b.ok + b.error ? 0 : undefined} role="img"
              aria-label={`${shortTime(b.start_us)}: ${b.ok} success, ${b.error} failed`}
              onMouseEnter={() => setActive(i)} onFocus={() => setActive(i)} onBlur={() => setActive(null)}
            >
              {b.error > 0 && <i className="mark-error" style={{ height: `${(b.error / top) * 100}%` }} />}
              {b.ok > 0 && <i className="mark-ok" style={{ height: `${(b.ok / top) * 100}%` }} />}
            </div>
          ))}
        </div>
        {shown && (
          <div className="tooltip" style={{ left: `clamp(4.5rem, ${((active! + 0.5) / buckets.length) * 100}%, calc(100% - 4.5rem))` }}>
            <span className="muted">{shortTime(shown.start_us)}</span>
            <span className="key-ok"><b>{shown.ok}</b> success</span>
            <span className="key-error"><b>{shown.error}</b> failed</span>
          </div>
        )}
      </div>
      <div className="axis">{labels.map((i) => <span key={i}>{shortTime(buckets[i]!.start_us)}</span>)}</div>
      <details>
        <summary>Show as a table</summary>
        <table className="table compact">
          <thead><tr><th>From</th><th className="number">Success</th><th className="number">Failed</th></tr></thead>
          <tbody>
            {buckets.filter((b) => b.ok + b.error).map((b) => (
              <tr key={b.start_us}><td>{shortTime(b.start_us)}</td><td className="number">{b.ok}</td><td className="number">{b.error}</td></tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  )
}
