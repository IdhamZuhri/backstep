import { useEffect, useState } from 'react'
import type { Rating, ResultRow, RunRow, RunSummary } from '../../../server/types.ts'
import { get, useData, withQuery, type ApiError } from '../api.ts'
import { ChecksPanel } from '../evals/ChecksPanel.tsx'
import { NOTE_ID, RatingForm } from '../evals/Rating.tsx'
import { ago } from '../format.ts'
import { Link, setQuery, useAddress } from '../router.tsx'
import { Value } from '../run/StepDetail.tsx'
import { Notice, Status, Tabs, usePageTitle } from '../ui/parts.tsx'
import { TestsHead } from './Tests.tsx'

const lists = [['unrated', 'Not rated yet'], ['unsure', 'AI was unsure'], ['failed', 'Failed a check']] as const
type List = (typeof lists)[number][0]
interface Page { runs: RunSummary[]; next: string | null }

/** Rating real runs by hand is the only way to know whether the checks are right. */
export function Review() {
  usePageTitle('Review')
  const { query } = useAddress()
  const list = lists.find(([id]) => id === query.get('list'))?.[0] ?? 'unrated'
  // The list stays as it was when it was opened, so rating a run does not move the others.
  const [queue, setQueue] = useState<Page & { list: List } | null>(null)
  const [at, setAt] = useState(0)
  const [problem, setProblem] = useState('')
  const [press, setPress] = useState<{ runId: string; thumb: 'up' | 'down'; at: number } | null>(null)
  // Tests are judged by their checks, so only real use has to be rated by hand.
  const path = (cursor?: string) => withQuery('/api/runs', { review: list, source: list === 'unrated' ? 'live' : undefined, limit: 50, cursor })

  useEffect(() => {
    let old = false
    setQueue(null)
    setAt(0)
    setPress(null)
    setProblem('')
    get<Page>(path()).then((page) => void (old || setQueue({ ...page, list })), (error: ApiError) => void (old || setProblem(error.message)))
    return () => void (old = true)
  }, [list])

  const current = queue?.list === list ? queue.runs[at] : undefined
  const detail = useData<{ run: RunRow; results: ResultRow[]; rating: Rating | null }>(current?.id ?? '', () => (current ? `/api/runs/${encodeURIComponent(current.id)}` : '/api/health'))
  const data = !detail.stale && current && detail.data?.run ? detail.data : undefined

  const move = async (by: number) => {
    if (!queue) return
    const to = at + by
    if (to < 0) return
    if (to >= queue.runs.length) {
      if (!queue.next) return
      try {
        const page = await get<Page>(path(queue.next))
        setQueue({ list, next: page.next, runs: [...queue.runs, ...page.runs.filter((r) => !queue.runs.some((q) => q.id === r.id))] })
        if (!page.runs.length) return
      } catch (error) {
        return setProblem((error as ApiError).message)
      }
    }
    setPress(null)
    setAt(to)
  }
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.repeat || (event.target instanceof HTMLElement && event.target.closest('input, select, textarea'))) return
      const key = event.key.toLowerCase()
      if (key === 'j') void move(1)
      else if (key === 'k') void move(-1)
      else if (data && (key === '1' || key === '2')) setPress({ runId: data.run.id, thumb: key === '1' ? 'up' : 'down', at: Date.now() })
      else if (key === 'n') {
        event.preventDefault()
        document.getElementById(NOTE_ID)?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const total = queue?.runs.length ?? 0
  return (
    <>
      <TestsHead at="/tests/review" />
      <div className="page-head">
        <Tabs label="Which runs" tabs={lists} value={list} onChange={(value) => setQuery({ list: value === 'unrated' ? undefined : value })} />
        {current && (
          <div className="row">
            <span className="muted">{at + 1} of {total}{queue?.next ? '+' : ''}</span>
            <button type="button" className="button small" disabled={at === 0} onClick={() => move(-1)}>Previous <kbd>K</kbd></button>
            <button type="button" className="button small" disabled={at + 1 >= total && !queue?.next} onClick={() => move(1)}>Next <kbd>J</kbd></button>
          </div>
        )}
      </div>
      {problem && <Notice kind="error">{problem}</Notice>}
      {queue?.list === list && !total && (
        <div className="card empty"><h2>Nothing to review</h2><p>{list === 'unrated' ? 'Every run of real use has a rating.' : list === 'unsure' ? 'The AI was not unsure about any run.' : 'No run failed a check.'}</p></div>
      )}
      {data && (
        <div className="review">
          <section className="card" aria-label="Run">
            <div className="run-facts"><Status value={data.run.status} /><span>{data.run.agent}</span><span>{ago(data.run.start_us)}</span><Link to={`/runs/${encodeURIComponent(data.run.id)}`}>See every step</Link></div>
            <h2>Question</h2><Value value={data.run.input} />
            <h2>Answer</h2>{data.run.error && <Notice kind="error">{data.run.error}</Notice>}<Value value={data.run.output} />
          </section>
          <div>
            <RatingForm key={data.run.id} runId={data.run.id} rating={data.rating} onSaved={detail.reload} keys press={press?.runId === data.run.id ? press : null} />
            <ChecksPanel key={`checks ${data.run.id}`} run={data.run} results={data.results} reload={detail.reload} />
          </div>
        </div>
      )}
    </>
  )
}
