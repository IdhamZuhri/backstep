def edit(p, pairs):
    s=open(p,encoding='utf8').read()
    for a,b in pairs:
        assert s.count(a)==1,(p,a,s.count(a)); s=s.replace(a,b)
    open(p,'w',encoding='utf8',newline='\n').write(s)
edit('server/store/db.ts',[("corrected text not null, updated_us integer not null);\n  `,\n","corrected text not null, updated_us integer not null);\n  `,\n  'alter table experiment_items add column verdict text',\n")])
s=open('tests/db.test.ts',encoding='utf8').read(); s=s.replace("'user_version'), 4)","'user_version'), 5)"); open('tests/db.test.ts','w',encoding='utf8',newline='\n').write(s)
edit('server/types.ts',[("export interface JudgeAccuracy {","""export type ItemVerdict = 'pass' | 'fail' | 'unsure'

export interface ExperimentItem {
  example_id: string
  repeat: number
  input: unknown
  expected: unknown
  checks: Check[]
  run_id: string
  status: 'waiting' | 'running' | 'done' | 'stopped'
  /** null until it is done. */
  verdict: ItemVerdict | null
  error: string | null
  outcomes: (Outcome & { check_id: string; check_name: string; kind: CheckKind })[]
  ms: number | null
  tokens: number | null
  cost: number | null
}

export interface Experiment {
  id: string
  set_id: string
  set_name: string
  agent: string
  version: string | null
  note: string
  status: 'waiting' | 'running' | 'done' | 'stopped'
  repeats: number
  parallel: number
  timeout_s: number
  started_us: number
  ended_us: number | null
  total: number
}

export type ExperimentDetail = Experiment & { items: ExperimentItem[] }

export interface JudgeAccuracy {"""),("import type { CheckKind,","import type { Check, CheckKind,")])
edit('server/store/evals.ts',[
("import type { Example, JudgeAccuracy,","import type { Target } from '../runner/target.ts'\nimport type { Example, Experiment, ExperimentDetail, ExperimentItem, JudgeAccuracy,"),
("// --- Experiments ---\n","""// --- How to reach an agent ---

export function getTarget(db: DatabaseSync, agent: string): Target | null {
  const row = db.prepare('select kind, value, folder from targets where agent = ?').get(agent) as { kind: string; value: string; folder: string } | undefined
  if (!row) return null
  return row.kind === 'address' ? { kind: 'address', url: row.value } : { kind: 'command', command: row.value, folder: row.folder }
}

/** The only place where a command is saved. Clearun runs it exactly as it is written here. */
export function saveTarget(db: DatabaseSync, agent: string, body: unknown): Target {
  const { kind, url, command, folder = '' } = isObject(body) ? body : {}
  const name = readName(agent, 'agent')
  let value: string
  if (kind === 'address') {
    const parsed = typeof url === 'string' && URL.canParse(url) ? new URL(url) : null
    if (!parsed || !/^https?:$/.test(parsed.protocol) || parsed.username) throw new InputError('Give the full address of your agent, such as http://127.0.0.1:4750')
    value = parsed.href
  } else if (kind === 'command') {
    if (typeof command !== 'string' || !command.trim() || /[\\r\\n\\0]/.test(command) || command.length > 2000) throw new InputError('Give the command that starts your agent, on one line.')
    if (typeof folder !== 'string' || /[\\r\\n\\0]/.test(folder)) throw new InputError('The folder is not valid.')
    value = command.trim()
  } else throw new InputError('Choose how to reach the agent: address or command.')
  db.prepare('insert or replace into targets(agent, kind, value, folder) values(?, ?, ?, ?)').run(name, kind, value, kind === 'command' ? (folder as string).trim() : '')
  return getTarget(db, name)!
}

export const deleteTarget = (db: DatabaseSync, agent: string): boolean => db.prepare('delete from targets where agent = ?').run(agent).changes > 0

// --- Experiments ---

const toItem = ({ experiment_id: _e, position: _p, ...row }: Fields) =>
  ({ ...row, input: parse(row.input), expected: parse(row.expected), checks: parse(row.checks), outcomes: parse(row.outcomes) }) as unknown as ExperimentItem

export function getExperiment(db: DatabaseSync, id: string): ExperimentDetail | null {
  const row = db.prepare('select * from experiments where id = ?').get(id)
  if (!row) return null
  const items = db.prepare('select * from experiment_items where experiment_id = ? order by position, repeat').all(id).map(toItem)
  return { ...(row as unknown as Experiment), items }
}
"""),
])
edit('server/http/evals.ts',[
("  ai: LocalAi\n}","  ai: LocalAi\n  runner: Runner\n}"),
("export function evalRoutes({ db, ai }","export function evalRoutes({ db, ai, runner }"),
("import { getRun } from '../store/read.ts'\n","import type { ExperimentIn, Runner } from '../runner/experiment.ts'\n"),
("deleteTestSet, exportTestSet, getCheck, getTestSet,","deleteExperiment, deleteTarget, deleteTestSet, exportTestSet, getCheck, getExperiment, getTarget, getTestSet,"),
("  readRating, saveCheck, saveRating, saveTestSet,","  readRating, saveCheck, saveRating, saveTarget, saveTestSet,"),
("        return file\n      },\n    },\n","""        return file
      },
    },

    { method: 'GET', path: /^\\/api\\/targets\\/([^/]+)$/, handle: ({ params }) => getTarget(db, params[0]!) },
    { method: 'PUT', path: /^\\/api\\/targets\\/([^/]+)$/, changes: true, handle: async ({ req, params }) => saveTarget(db, params[0]!, await readJson(req)) },
    { method: 'DELETE', path: /^\\/api\\/targets\\/([^/]+)$/, changes: true, handle: ({ params }) => ({ deleted: deleteTarget(db, params[0]!) }) },
    {
      method: 'POST', path: /^\\/api\\/targets\\/([^/]+)\\/try$/, changes: true,
      handle: async ({ req, params }) => runner.tryTarget(params[0]!, (await readFields(req)).input ?? 'Hello'),
    },

    { method: 'POST', path: /^\\/api\\/experiments$/, changes: true, handle: async ({ req }) => ({ id: runner.start((await readFields(req)) as unknown as ExperimentIn) }) },
    { method: 'GET', path: /^\\/api\\/experiments\\/([^/]+)$/, handle: ({ params }) => found(getExperiment(db, params[0]!), 'Experiment') },
    {
      method: 'POST', path: /^\\/api\\/experiments\\/([^/]+)\\/stop$/, changes: true,
      handle: async ({ params }) => {
        await runner.stop(params[0]!)
        return { stopped: true }
      },
    },
    {
      method: 'DELETE', path: /^\\/api\\/experiments\\/([^/]+)$/, changes: true,
      handle: async ({ params }) => {
        await runner.stop(params[0]!)
        return { deleted: found(deleteExperiment(db, params[0]!) || null, 'Experiment') }
      },
    },
"""),
])
edit('server/http/app.ts',[
("  ai?: LocalAi\n}","  ai?: LocalAi\n}\n\n/** `stopTests` ends every agent that was started for a test. */\nexport type App = Server & { stopTests: () => Promise<void> }"),
("function routes(deps: AppDeps): Route[] {\n  const { db } = deps","function routes(deps: AppDeps, ai: LocalAi, runner: Runner): Route[] {\n  const { db } = deps"),
("  const ai = deps.ai ?? createLocalAi({ url: process.env.OLLAMA_URL ?? 'http://127.0.0.1:11434', model: () => readJudgeModel(db) })",""),
("evalRoutes({ db, ai })","evalRoutes({ db, ai, runner })"),
("export function createApp(deps: AppDeps): Server {\n  const table = routes(deps)","""export function createApp(deps: AppDeps): App {
  const { db } = deps
  const ai = deps.ai ?? createLocalAi({ url: process.env.OLLAMA_URL ?? 'http://127.0.0.1:11434', model: () => readJudgeModel(db) })
  const runner = createRunner({ db, ai, key: () => deps.key, url: () => `http://127.0.0.1:${(server.address() as AddressInfo).port}` })
  const table = routes(deps, ai, runner)"""),
("  return createServer((req, res) => {","  const server = createServer((req, res) => {"),
("import { mkdirSync, statSync }","import type { AddressInfo } from 'node:net'\nimport { mkdirSync, statSync }"),
("import { HttpError, readBody,","import { createRunner, type Runner } from '../runner/experiment.ts'\nimport { HttpError, readBody,"),
])
s=open('server/http/app.ts',encoding='utf8').read().rstrip()
assert s.endswith("  })\n}"); s=s[:-1]+"  return Object.assign(server, { stopTests: runner.stopAll })\n}\n"
open('server/http/app.ts','w',encoding='utf8',newline='\n').write(s)
edit('server/main.ts',[
("    keepClean(db)\n","    keepClean(db)\n    markStopped(db)\n"),
("""  process.once('SIGINT', () => {
    app.closeAllConnections()
    db.close()
    process.exit(0)
  })
""","""  // SIGHUP is what Node reports when the window is closed on Windows.
  let stopping = false
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => {
      if (stopping) return
      stopping = true
      void app.stopTests().finally(() => {
        app.closeAllConnections()
        db.close()
        process.exit(0)
      })
    })
  }
"""),
("import { openDb }","import { markStopped } from './runner/experiment.ts'\nimport { openDb }"),
])
p='docs/superpowers/plans/2026-12-29-stage-2-evals.md'
edit(p,[("- [ ] **Step 5:** `npm test` - Expected: PASS.\n- [ ] **Step 6: Commit** `feat: AI judge","""  - **Result, 2026-12-29:** met at the first try, so the instructions were not changed. English: 26 of 27 decided cases right (96%), 3 of 30 unsure. Malay: 27 of 29 right (93%), 1 of 30 unsure. No order was obeyed. 2.3 seconds each on battery.
  - Two of the three mistakes were the same one in both languages: "Saturday 8am-1pm" was taken as open until 5pm, because weekdays are. Use rule checks for opening hours, dates and prices where possible. These figures come from 60 short cases labelled by one person, so real results will differ.
- [ ] **Step 5:** `npm test` - Expected: PASS.
- [ ] **Step 6: Commit** `feat: AI judge""")])
