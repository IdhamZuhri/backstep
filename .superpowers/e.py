import re
def edit(p, pairs):
    s=open(p,encoding='utf8').read()
    for a,b in pairs:
        assert s.count(a)==1,(p,a,s.count(a)); s=s.replace(a,b)
    open(p,'w',encoding='utf8',newline='\n').write(s)
edit('web/src/format.ts',[("export const fullTime","/** A score from 0 to 1. Only a perfect score is shown as 100%. */\nexport const rate = (value: number | null) => (value === null ? UNKNOWN : percent(value, 1))\n\nexport const fullTime")])
edit('web/src/run/layout.ts',[("/** Chooses the clearest way","""/** One line for lists. */
export function brief(value: unknown): string {
  const view = readable(value)
  const text = view.kind === 'text' || view.kind === 'raw' ? view.text : view.kind === 'chat' ? view.messages.findLast((m) => m.role === 'user')?.text : view.kind === 'empty' ? '' : JSON.stringify(value)
  return (text ?? '').replaceAll(/\\s+/g, ' ').slice(0, 200)
}

/** Chooses the clearest way""")])
edit('web/src/ui/Icon.tsx',[("  copy: '","  tests: 'M9 4h6v3H9zM9 5.500H5.500v15h13v-15H15M8.500 14l2.500 2.500 4.500-5',\n  unsure: 'M8.500 9a3.500 3.500 0 1 1 5 3.200c-1 .5-1.500 1.100-1.500 2.300M12 18.500h.01',\n  unstable: 'M3 13c3-7 6-7 9 0s6 7 9 0',\n  copy: '")])
edit('web/src/App.tsx',[
("['/settings', 'Settings', 'settings']]","['/tests', 'Tests', 'tests'], ['/settings', 'Settings', 'settings']]"),
("  if (path === '/settings') return","""  if (path === '/tests') return <Tests agents={agents} />
  if (path === '/tests/checks') return <Checks />
  if (path === '/tests/review') return <Review />
  if (section === 'tests' && id === 'sets' && rest.length === 1) return <TestSet key={rest[0]} id={rest[0]!} agents={agents} missing={<NotFound />} />
  if (section === 'experiments' && id && !rest.length) return <Experiment key={id} id={id} missing={<NotFound />} />
  if (path === '/settings') return"""),
("import { Compare }","import { Checks } from './pages/Checks.tsx'\nimport { Compare }"),
("import { Overview }","import { Experiment } from './pages/Experiment.tsx'\nimport { Overview }"),
("import { Run } from","import { Review } from './pages/Review.tsx'\nimport { Run } from"),
("import { Link, setQuery","import { Tests } from './pages/Tests.tsx'\nimport { TestSet } from './pages/TestSet.tsx'\nimport { Link, setQuery"),
("listPage && to !== '/settings' ? keep : {}","listPage && (to === '/' || to === '/runs') ? keep : {}"),
("(to === '/runs' && /^\\/(compare|conversations)/.test(path))","(to === '/runs' && /^\\/(compare|conversations)/.test(path)) || (to === '/tests' && path.startsWith('/experiments'))"),
("or the run was deleted.","or what it showed was deleted."),
])
edit('web/src/pages/Run.tsx',[
("import type { RunRow, StepNode }","import type { Rating, ResultRow, RunRow, StepNode }"),
("useData<{ run: RunRow; tree: StepNode[] }>","useData<{ run: RunRow; tree: StepNode[]; results: ResultRow[]; rating: Rating | null }>"),
("  const { data, error } =","  const { data, error, reload } ="),
("import { between, cost,","import { ChecksPanel } from '../evals/ChecksPanel.tsx'\nimport { RatingForm } from '../evals/Rating.tsx'\nimport { between, cost,"),
("        </aside>\n      </div>\n    </>","""        </aside>
      </div>
      <div className="two-columns after-run">
        <ChecksPanel run={run} results={data.results} reload={reload} />
        <RatingForm runId={run.id} rating={data.rating} onSaved={reload} />
      </div>
    </>"""),
("run.status !== 'running' ? 15_000 : 2000","run.status !== 'running' ? 5000 : 2000"),
("import { flattenTree, readable }","import { brief, flattenTree }"),
])
s=open('web/src/pages/Run.tsx',encoding='utf8').read()
a=s.index("export function titleOf"); b=s.index("/** The step that failed first")
s=s[:a]+"export const titleOf = (run: RunRow): string => brief(run.input) || run.name\n\n"+s[b:]
open('web/src/pages/Run.tsx','w',encoding='utf8',newline='\n').write(s)
edit('web/src/pages/Runs.tsx',[
("const filterNames = ['q', 'status', ","const filterNames = ['q', 'status', 'source', 'checks', "),
("const sorts =","const sources = [['live', 'Real use'], ['test', 'Tests'], ['all', 'Real use and tests']] as const\nconst sorts ="),
("sort, cursor, from_us","sort, cursor, from_us: rangeStart(range),\n    source: value('source') === 'all' ? undefined : value('source') ?? 'live', failed_check: value('checks') && 'any',\n    from__"),
("  const [confirming, setConfirming] = useState(false)","  const [confirming, setConfirming] = useState(false)\n  const [panel, setPanel] = useState<'check' | 'add' | null>(null)"),
("    setConfirming(false)\n    setProblem('')","    setConfirming(false)\n    setPanel(null)\n    setProblem('')"),
("              options={[['', 'Any result'], ...Object.entries(statusWords)]} />","""              options={[['', 'Any result'], ...Object.entries(statusWords)]} />
            <Select label="Checks" hideLabel value={value('checks') ?? ''} onChange={(v) => setQuery({ checks: v })} options={[['', 'Any checks'], ['failed', 'Failed a check']]} />
            <Select label="Kind of run" hideLabel value={value('source') ?? 'live'} options={sources} onChange={(v) => setQuery({ source: v === 'live' ? undefined : v })} />"""),
("name !== 'q' && name !== 'status')","!['q', 'status', 'source', 'checks'].includes(name))"),
("<button type=\"button\" className=\"button\" onClick={saveFile}>Export</button>","""<button type="button" className="button" aria-expanded={panel === 'check'} onClick={() => setPanel(panel === 'check' ? null : 'check')}>Check these runs</button>
                  <button type="button" className="button" aria-expanded={panel === 'add'} onClick={() => setPanel(panel === 'add' ? null : 'add')}>Add to test set</button>
                  <button type="button" className="button" onClick={saveFile}>Export</button>"""),
("onClick={() => setSelected(new Set())}>Clear selection</button>\n                </>\n              )}","onClick={() => setSelected(new Set())}>Clear selection</button>\n                </>\n              )}\n              {panel === 'check' && <CheckRuns runIds={[...selected]} />}\n              {panel === 'add' && <AddToSet runIds={[...selected]} agent={shown.rows.find((run) => selected.has(run.id))?.agent ?? ''} />}"),
("{run.tags.map((tag) => <i key={tag} className=\"tag\">{tag}</i>)}</span>","{run.tags.map((tag) => <i key={tag} className=\"tag\">{tag}</i>)}{run.failed_checks > 0 && <i className=\"tag tag-failed\">{plural(run.failed_checks, 'check')} failed</i>}</span>"),
("'Choose a longer period above, or start your agent.'}","'Choose a longer period above, or start your agent. Runs from tests are hidden: choose Tests above to see them.'}"),
("import { ago,","import { AddToSet, CheckRuns } from '../evals/shared.tsx'\nimport { ago,"),
])
s=open('web/src/pages/Runs.tsx',encoding='utf8').read(); s=s.replace(",\n    from__: rangeStart(range),\n",",\n"); assert 'from__' not in s; open('web/src/pages/Runs.tsx','w',encoding='utf8',newline='\n').write(s)
p='web/src/pages/Settings.tsx'; s=open(p,encoding='utf8').read()
a=s.index("interface Message"); b=s.index("function Connection("); s=s[:a]+s[b:]
s=re.sub(r"        <label className=\"button file\">Import runs.*?</label>\n","        <FileButton label=\"Import runs\" disabled={busy} onFile={load} />\n",s,flags=re.S)
open(p,'w',encoding='utf8',newline='\n').write(s)
edit(p,[
("keep_days: number | null }","keep_days: number | null; judge_model: string }\n"),
("import { useState, type ReactNode } from 'react'","import { useState } from 'react'"),
("import type { Price }","import type { AgentInfo, Price }"),
("import { change, get, useData, type ApiError } from '../api.ts'","import { change, get, useData } from '../api.ts'\nimport { aiProblem, TargetForm, useAi } from '../evals/shared.tsx'"),
("import { Code, CopyButton,","import { FileButton, Section, TextField, useAction } from '../ui/form.tsx'\nimport { Code, CopyButton,"),
("function Appearance()","""function Reaching({ agents }: { agents: AgentInfo[] }) {
  const [typed, setTyped] = useState(agents[0]?.agent ?? '')
  const [agent, setAgent] = useState(typed)
  return (
    <Section title="How Clearun reaches your agent" about="Needed to run tests. Clearun asks your agent each question and looks at the answer.">
      <form className="form" onSubmit={(event) => { event.preventDefault(); setAgent(typed.trim()) }}>
        <TextField label="Agent" value={typed} onChange={(name) => { setTyped(name); if (agents.some((a) => a.agent === name)) setAgent(name) }} suggestions={agents.map((a) => a.agent)} onBlur={() => setAgent(typed.trim())} hint="The name your agent uses in its runs" />
      </form>
      {agent && <TargetForm agent={agent} />}
    </Section>
  )
}

function Judge({ saved, reload }: { saved: Saved; reload: () => void }) {
  const [model, setModel] = useState(saved.judge_model)
  const ai = useAi()
  const problem = aiProblem(ai.data)
  const { busy, run, result } = useAction()
  const save = () => run(async () => {
    await change('PUT', '/api/settings', { judge_model: model.trim() })
    reload()
    ai.reload()
    return 'Saved. Rate some results again, because another model judges differently.'
  })
  return (
    <Section title="AI judge" about="A model in Ollama on this computer. It judges meaning, facts and tone. Nothing is sent to the internet.">
      <form className="form" onSubmit={(event) => { event.preventDefault(); void save() }}>
        <TextField label="Model" value={model} onChange={setModel} required />
        <p role="status" className={problem ? 'verdict-unstable' : 'muted'}>{!ai.data ? '' : problem ?? `Ready. ${ai.data.loaded ? 'The model is loaded.' : 'The first answer takes longer, because the model has to load.'}`}</p>
        <div className="row"><button type="submit" className="button" disabled={busy || model.trim() === saved.judge_model}>Save</button></div>
      </form>
      {result}
    </Section>
  )
}

function Appearance()"""),
("export function Settings() {","export function Settings({ agents }: { agents: AgentInfo[] | undefined }) {"),
("          <Prices saved","          {agents && <Reaching agents={agents} />}\n          <Judge saved={data} reload={reload} />\n          <Prices saved"),
])
edit('web/src/App.tsx',[("<Settings />","<Settings agents={agents} />")])
s=open('web/src/theme.css',encoding='utf8').read()
s=s.replace(".field select { cursor: pointer; }",""".field textarea { width: 100%; padding: 8px 10px; background: var(--surface); border: 1px solid var(--line-strong); border-radius: 4px; color: var(--text); font-size: 14px; resize: vertical; }
.field small { font-size: 12px; }
.field select { cursor: pointer; }""")
s=s.replace(".tabs [aria-pressed='true'] {",""".tabs a { display: flex; align-items: center; min-height: 36px; margin-bottom: -1px; padding: 0 12px; border-bottom: 2px solid transparent; color: var(--muted); text-decoration: none; }
.tabs a:hover { color: var(--text); }
.tabs [aria-current], .tabs [aria-pressed='true'] {""")
s+="""
/* Tests */
.section-tabs { display: flex; margin-bottom: 16px; }
.strong { font-weight: 600; }
.centre { justify-content: center; margin-bottom: 12px; }
.empty > p { max-width: 60ch; margin-inline: auto; }
.button[aria-pressed='true'], .button[aria-expanded='true'] { background: var(--accent-soft); border-color: var(--accent); font-weight: 600; }
.verdict-pass { color: var(--ok); }
.verdict-fail { color: var(--error); }
.verdict-unstable { color: var(--warn); }
.verdict-unsure, .verdict-not_judged { color: var(--muted); }
.tag-failed { color: var(--error); }
.form { display: grid; gap: 12px; }
.form > *, .rule-fields { max-width: 720px; }
.form p, .form h2, .form .notice { margin: 0; }
.rule-fields { display: grid; gap: 12px; }
.sentence { padding: 8px 12px; background: var(--raised); border-radius: 4px; overflow-wrap: anywhere; }
fieldset { display: grid; gap: 12px; justify-items: start; margin: 0; padding: 12px 0 0; border: 0; border-top: 1px solid var(--line); min-width: 0; }
legend { padding: 0 8px 0 0; font-weight: 600; }
.own-check { display: grid; gap: 8px; justify-items: start; width: 100%; padding-bottom: 12px; border-bottom: 1px solid var(--line); }
.own-check .rule-fields { width: 100%; }
.fields-row, .try { display: flex; flex-wrap: wrap; align-items: end; gap: 8px; }
.fields-row > .field, .try > .field { flex: 1 1 180px; min-width: 0; }
.panel { flex: 1 1 100%; display: grid; gap: 10px; justify-items: start; margin-bottom: 12px; }
.panel .fields-row { width: 100%; }
.panel .notice { margin: 0; }
.selection .panel { margin: 0; padding-top: 8px; border-top: 1px solid var(--line); max-height: 50vh; overflow-y: auto; }
.confirm { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.choices, .rows, .sentences { margin: 0; padding: 0; list-style: none; }
.choices .tick { align-items: baseline; padding: 6px 0; }
.choices .tick input { flex: none; position: relative; top: 2px; }
.rows > li { padding: 12px 0; border-top: 1px solid var(--line); }
.rows > li:first-child { border-top: 0; }
.card.rows { padding-block: 4px; }
.rows .card { margin: 0; border: 0; padding: 0; }
.tabs + .rows { margin-top: 8px; }
.split { display: flex; justify-content: space-between; align-items: start; gap: 16px; }
.split > :first-child { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.split > :last-child:not(:first-child) { flex: none; max-width: 45%; justify-content: end; }
.split p { margin: 2px 0 0; }
.result { display: grid; grid-template-columns: 104px minmax(0, 1fr); gap: 12px; }
.state { display: inline-flex; align-items: center; gap: 8px; }
.sides { display: flex; flex-wrap: wrap; gap: 4px 24px; }
progress { width: 100%; height: 8px; accent-color: var(--accent); }
.verdict-banner { margin-bottom: 16px; padding: 12px 16px; background: var(--surface); border: 1px solid var(--line); border-left: 4px solid var(--line-strong); border-radius: 0 4px 4px 0; }
.verdict-banner h2 { margin: 0 0 2px; font-size: 19px; }
.verdict-banner p { margin: 0; }
.is-better { border-left-color: var(--ok); }
.is-better h2 { color: var(--ok); }
.is-worse { border-left-color: var(--error); }
.is-worse h2 { color: var(--error); }
.after-run { margin-top: 12px; }
.review { display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); gap: 16px; align-items: start; }
.review h2 { margin: 16px 0 8px; }
.review .form h2, .review .page-head h2 { margin: 0; }
@media (max-width: 820px) {
  .review { grid-template-columns: minmax(0, 1fr); }
  .split { flex-wrap: wrap; }
  .split > :first-child { flex-basis: 100%; }
  .split > :last-child:not(:first-child) { max-width: 100%; }
  .page-head { flex-wrap: wrap; }
  .wide-only { display: none; }
}
"""
open('web/src/theme.css','w',encoding='utf8',newline='\n').write(s)
