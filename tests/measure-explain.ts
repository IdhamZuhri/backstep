/** Measures how often the local AI finds a known cause. The cases were written before the first try. Do not change the prompt to fit them: then the number means nothing. */
import { explain } from '../server/insights/explain.ts'
import { createWorker } from '../server/insights/worker.ts'
import { createLocalAi } from '../server/local-ai/ollama.ts'
import { openDb } from '../server/store/db.ts'
import { saveCheck, saveResults } from '../server/store/evals.ts'
import { listProblems } from '../server/store/problems.ts'
import { readJudgeModel } from '../server/store/settings.ts'
import { saveBatch } from '../server/store/write.ts'
import type { StepIn } from '../server/types.ts'
import cases from './explain-cases.json' with { type: 'json' }

type Call = [name: string, input: unknown, output: unknown]
type Told = [question: string, answer: string | null, steps: (Call | number)[]]
const model = process.argv[2] ?? readJudgeModel(openDb(':memory:'))
const ai = createLocalAi({ url: process.env.OLLAMA_URL ?? 'http://127.0.0.1:11434', model: () => model })
const now = Date.now() * 1000 - 60_000_000
let right = 0
for (const c of cases) {
  const db = openDb(':memory:')
  const add = (id: string, [question, answer, told]: Told) => {
    const times = told.find((t) => typeof t === 'number') ?? 1
    const calls = Array.from({ length: times }, () => told.filter((t) => Array.isArray(t))).flat()
    const error = answer === null ? c.error! : null
    const step = (n: number, more: Partial<StepIn>): StepIn => ({ id: `${n}`, run_id: id, parent_id: n ? '0' : null, name: 'answer', type: 'agent', status: 'ok', start_us: now + n, end_us: now + n + 1, ...more })
    saveBatch(db, {
      runs: [{ id, agent: 'agent', status: error ? 'error' : 'ok', start_us: now, end_us: now + 99, input: question, output: answer, error }],
      steps: [
        step(0, { status: error ? 'error' : 'ok', error }),
        step(1, { name: 'chat', type: 'model', model: 'some-model', input: [{ role: 'system', content: c.instructions }, { role: 'user', content: question }], output: calls[0]![0] === 'MODEL' ? '' : `call ${calls[0]![0]}` }),
        ...calls.map(([name, input, output], i) => step(i + 2, { name: name === 'MODEL' ? 'chat' : name, type: name === 'MODEL' ? 'model' : 'tool', input, ...(output === 'ERROR' ? { status: 'error' as const, error } : { output }) })),
      ],
    }, now)
  }
  c.failing.forEach((told, i) => add(`bad${i}`, told as Told))
  add('good', c.good as Told)
  if (c.check) {
    const check = saveCheck(db, { name: 'My rule', kind: 'custom', config: { rule: c.check } })
    for (const i of c.failing.keys()) saveResults(db, `bad${i}`, [{ check, outcome: { verdict: 'fail', reason: c.reason!, judged_by: 'ai' } }])
  }
  await createWorker({ db, ai }).round()
  const [problem] = listProblems(db, {})
  const started = performance.now()
  const idea = await explain(db, ai, problem!.id, model)
  const found = new RegExp(c.words, 'i').test(`${idea.cause} ${idea.change}`)
  right += Number(found)
  console.log(`\n${c.language}. Known cause: ${c.cause}\n  Found: ${found ? 'the words fit' : 'NO'}, ${((performance.now() - started) / 1000).toFixed(1)} s, ${idea.where}\n  Cause: ${idea.cause}\n  Change: ${idea.change}`)
}
console.log(`\nThe expected words were in ${right} of ${cases.length} ideas. Read them too: the right words can stand in a wrong idea.`)
