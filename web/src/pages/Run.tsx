import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { Rating, ResultRow, RunRow, StepNode, ProblemState } from '../../../server/types.ts'
import { useData, withQuery } from '../api.ts'
import { PromptLink } from '../prompts/parts.tsx'
import { ChecksPanel } from '../evals/ChecksPanel.tsx'
import { RatingForm } from '../evals/Rating.tsx'
import { between, cost, count, duration, fullTime } from '../format.ts'
import { problemPath } from './Problems.tsx'
import { Link, setQuery, useAddress } from '../router.tsx'
import { Graph } from '../run/Graph.tsx'
import { brief, flattenTree } from '../run/layout.ts'
import { StepDetail } from '../run/StepDetail.tsx'
import { StepTree } from '../run/StepTree.tsx'
import { Timeline } from '../run/Timeline.tsx'
import { CopyButton, Crumbs, Notice, Status, Tabs, usePageTitle } from '../ui/parts.tsx'

const views = [['tree', 'Tree'], ['timeline', 'Timeline'], ['graph', 'Graph']] as const
const none: StepNode[] = []

const Fact = ({ name, children }: { name: string; children: ReactNode }) => <div><dt>{name}</dt><dd>{children}</dd></div>
const tokens = (row: { tokens_in: number | null; tokens_out: number | null }) =>
  row.tokens_in === null && row.tokens_out === null ? '-' : `${count(row.tokens_in)} in, ${count(row.tokens_out)} out`

export const titleOf = (run: RunRow): string => brief(run.input) || run.name

/** The step that failed first, not the ones above it that failed because of it. */
function firstError(steps: StepNode[]): StepNode | undefined {
  return steps.find((s) => s.status === 'error' && !s.children.some((c) => c.status === 'error'))
}

export function Run({ id, missing }: { id: string; missing: ReactNode }) {
  const { query } = useAddress()
  const [every, setEvery] = useState(3000)
  const { data, error, reload } = useData<{ run: RunRow; tree: StepNode[]; results: ResultRow[]; rating: Rating | null; problems: { id: string; title: string; state: ProblemState }[] }>(id, () => `/api/runs/${encodeURIComponent(id)}`, every)
  const run = data?.run
  const tree = data?.tree ?? none
  usePageTitle(run ? titleOf(run) : 'Run')
  useEffect(() => setEvery(run && run.status !== 'running' ? 5000 : 2000), [run?.status])

  const steps = useMemo(() => flattenTree(tree, new Set()).map((row) => row.step), [tree])
  const problem = useMemo(() => firstError(steps), [steps])
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const step = steps.find((s) => s.id === query.get('step')) ?? problem ?? steps[0]
  const view = views.find(([name]) => name === query.get('view'))?.[0] ?? 'tree'

  const select = useCallback((to: string) => {
    setQuery({ step: to })
    // Open every step above it, so the chosen step can be seen.
    const parents = new Map(steps.map((s) => [s.id, s.parent_id]))
    setCollapsed((old) => {
      const next = new Set(old)
      const seen = new Set<string>()
      for (let up = parents.get(to); up && !seen.has(up); up = parents.get(up)) {
        seen.add(up)
        next.delete(up)
      }
      return next.size === old.size ? old : next
    })
  }, [steps])
  const collapse = (target: string, close: boolean) => setCollapsed((old) => {
    const next = new Set(old)
    if (close) next.add(target)
    else next.delete(target)
    return next
  })

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const typing = event.target instanceof HTMLElement && event.target.closest('input, select, textarea')
      if (event.key === 'e' && !typing && !event.ctrlKey && !event.metaKey && !event.altKey && problem) select(problem.id)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [problem, select])

  if (error?.status === 404) return missing
  if (!run) return error && error.status !== 0 ? <Notice kind="error">{error.message}</Notice> : null

  const shared = { run, tree, selected: step?.id, onSelect: select, collapsed, onCollapse: collapse }
  return (
    <>
      <header className="run-head">
        <Crumbs agent={run.agent} />
        <h1>{titleOf(run)}</h1>
        <div className="run-facts">
          <Status value={run.status} />
          <span>{duration(between(run.start_us, run.end_us))}</span>
          <span>{count(run.step_count)} steps</span>
          <span>{fullTime(run.start_us)}</span>
          {problem && <button type="button" className="button small" onClick={() => select(problem.id)}>Go to error <kbd>E</kbd></button>}
        </div>
      </header>

      {run.status === 'interrupted' && <Notice>This run stopped sending steps before it finished. The agent may have crashed or been closed.</Notice>}
      {data.problems.length > 0 && (
        <p className="run-problems"><span className="muted">{data.problems.length > 1 ? 'Problems:' : 'Problem:'}</span> {data.problems.map((p, i) => <span key={p.id}>{i > 0 && ', '}<Link to={problemPath(p.id)}>{p.title}</Link>{p.state !== 'open' && ` (${p.state})`}</span>)}</p>
      )}
      {run.error && !problem && <Notice kind="error">{run.error}</Notice>}

      <div className={`run-layout view-${view}`}>
        <section className="card steps-panel" aria-label="Steps">
          <Tabs label="View" tabs={views} value={view} onChange={(name) => setQuery({ view: name === 'tree' ? undefined : name })} />
          {steps.length === 0 ? <p className="muted">No steps have arrived yet.</p> : view === 'timeline' ? <Timeline {...shared} />
            : view === 'graph' ? <Graph tree={tree} selected={step?.id} onSelect={select} /> : <StepTree {...shared} />}
        </section>
        {step && <StepDetail step={step} />}
        <aside className="card info">
          {step && (
            <>
              <h2>This step</h2>
              <dl className="facts">
                <Fact name="Type">{step.type}</Fact>
                {step.model && <Fact name="Model">{step.model}</Fact>}
                {step.provider && <Fact name="Provider">{step.provider}</Fact>}
                {(step.type === 'model' || step.tokens_in !== null) && <Fact name="Tokens">{tokens(step)}</Fact>}
                {(step.type === 'model' || step.cost !== null) && <Fact name="Cost">{cost(step.cost)}</Fact>}
                <Fact name="Started">{duration((step.start_us - run.start_us) / 1000)} into the run</Fact>
              </dl>
              {Object.keys(step.attributes).length > 0 && (
                <details><summary>More details</summary><pre className="content">{JSON.stringify(step.attributes, null, 2)}</pre></details>
              )}
            </>
          )}
          <h2>Whole run</h2>
          <dl className="facts">
            <Fact name="Agent">{run.agent}</Fact>
            <Fact name="Version">{run.version ?? '-'}</Fact>
            {run.prompt_version && <Fact name="Prompt">{run.prompt_version.split(', ').map((part, i) => <span key={part}>{i > 0 && ', '}<PromptLink of={part} /></span>)}</Fact>}
            {run.conversation_id && <Fact name="Conversation"><Link to={withQuery(`/conversations/${encodeURIComponent(run.conversation_id)}`, { agent: run.agent })}>See all messages</Link></Fact>}
            <Fact name="Tokens">{tokens(run)}</Fact>
            <Fact name="Cost">{cost(run.cost)}</Fact>
            {run.tags.length > 0 && <Fact name="Tags">{run.tags.join(', ')}</Fact>}
          </dl>
          <div className="row">
            <CopyButton text={run.id} label="Copy run ID" />
            <a className="button small" href={withQuery('/api/export', { ids: run.id })} download>Export</a>
          </div>
        </aside>
      </div>
      <div className="two-columns after-run">
        <ChecksPanel run={run} results={data.results} reload={reload} />
        <RatingForm runId={run.id} rating={data.rating} onSaved={reload} />
      </div>
    </>
  )
}
