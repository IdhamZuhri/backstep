import type { Overview } from '../../../server/types.ts'
import { count } from '../format.ts'
import { niceMax, TimeFrame } from './LineChart.tsx'

export function RunsChart({ buckets }: { buckets: Overview['buckets'] }) {
  const top = Math.max(4, niceMax(Math.max(...buckets.map((b) => b.ok + b.error), 0)))
  return (
    <TimeFrame
      title="Runs over time" buckets={buckets} top={top} format={count} names={[{ key: 'key-ok', name: 'Success' }, { key: 'key-error', name: 'Failed' }]}
      values={(b) => [count(b.ok), count(b.error)]} show={(b) => b.ok + b.error > 0}
      legend={<ul className="legend"><li className="key-ok">Success</li><li className="key-error">Failed</li></ul>}
    >
      <div className="columns" aria-hidden="true">
        {buckets.map((b) => (
          <div key={b.start_us} className="column">
            {b.error > 0 && <i className="mark-error" style={{ height: `${(b.error / top) * 100}%` }} />}
            {b.ok > 0 && <i className="mark-ok" style={{ height: `${(b.ok / top) * 100}%` }} />}
          </div>
        ))}
      </div>
    </TimeFrame>
  )
}
