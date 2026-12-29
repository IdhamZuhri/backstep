def edit(p, pairs):
    s=open(p,encoding='utf8').read()
    for a,b in pairs:
        assert s.count(a)==1,(p,a,s.count(a)); s=s.replace(a,b)
    open(p,'w',encoding='utf8',newline='\n').write(s)
edit('server/types.ts',[("export type ExperimentDetail = Experiment & { items: ExperimentItem[] }\n","""export interface ExampleScore {
  id: string
  passes: number
  /** Repeats that clearly passed or failed. */
  decided: number
  /** 'unstable' passes only sometimes. */
  state: 'pass' | 'fail' | 'unstable' | 'unsure'
}

export interface Score {
  passed: number
  failed: number
  unstable: number
  unsure: number
  /** From 0 to 1. null when nothing was decided. */
  rate: number | null
  low: number | null
  high: number | null
  examples: ExampleScore[]
  ms: number | null
  tokens: number | null
  cost: number | null
}

export type ExperimentSummary = Experiment & { done: number; score: Omit<Score, 'examples'> }
export type ExperimentDetail = Experiment & { items: ExperimentItem[]; score: Score }

interface ComparedSide {
  passes: number
  decided: number
  state: ExampleScore['state']
  /** A run that failed, if there is one. */
  run_id: string
  failed: string[]
}
export interface ComparedExample {
  input: unknown
  expected: unknown
  before: ComparedSide
  after: ComparedSide
  change: 'improved' | 'worse' | 'unstable' | 'unsure' | 'same'
}
export interface Comparison {
  rows: ComparedExample[]
  result: 'better' | 'worse' | 'no clear difference'
  reason: string
  /** Examples that were added, removed or changed in between. */
  not_compared: number
}
""")])
edit('server/store/evals.ts',[
("  return { ...(row as unknown as Experiment), items }\n}\n","""  return { ...(row as unknown as Experiment), items, score: score(items) }
}

/** Newest first. */
export function listExperiments(db: DatabaseSync, setId?: string): ExperimentSummary[] {
  const rows = db.prepare('select * from experiments where ? is null or set_id = ? order by started_us desc, rowid desc limit 50').all(setId ?? null, setId ?? null) as unknown as Experiment[]
  const find = db.prepare('select example_id, verdict, ms, tokens, cost from experiment_items where experiment_id = ?')
  return rows.map((row) => {
    const items = find.all(row.id) as unknown as ExperimentItem[]
    const { examples: _examples, ...shown } = score(items)
    return { ...row, done: items.filter((i) => i.verdict !== null).length, score: shown }
  })
}
"""),
("import type { Target } from '../runner/target.ts'\n","import { score } from '../runner/score.ts'\nimport type { Target } from '../runner/target.ts'\n"),
("ExperimentDetail, ExperimentItem,","ExperimentDetail, ExperimentItem, ExperimentSummary,"),
])
edit('server/http/evals.ts',[
("    { method: 'GET', path: /^\\/api\\/experiments\\/([^/]+)$/,","""    { method: 'GET', path: /^\\/api\\/experiments$/, handle: ({ query }) => listExperiments(db, text(query, 'set_id')) },
    {
      method: 'GET', path: /^\\/api\\/experiments\\/([^/]+)\\/compare$/,
      handle: ({ params, query }) => {
        const { items: after, ...second } = found(getExperiment(db, params[0]!), 'Experiment')
        const { items: before, ...first } = found(getExperiment(db, text(query, 'before') ?? ''), 'Experiment')
        return { ...compareExperiments(before, after), before: first, after: second }
      },
    },
    { method: 'GET', path: /^\\/api\\/experiments\\/([^/]+)$/,"""),
("listChecks, listTestSets,","listChecks, listExperiments, listTestSets,"),
("import { HttpError, readJson }","import { compareExperiments } from '../runner/score.ts'\nimport { HttpError, readJson }"),
])
