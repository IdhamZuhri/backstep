/** Measures the AI judge against hand-labelled cases, using the real local model: npm run judge:measure [-- first|second] */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { askJudge, type JudgeParts } from '../server/checks/judge.ts'
import type { CheckKind } from '../server/checks/types.ts'
import { createLocalAi } from '../server/local-ai/ollama.ts'

interface Case extends JudgeParts { set: string; kind: CheckKind; language: 'en' | 'ms'; right: 'pass' | 'fail'; order?: boolean }
const wanted = process.argv[2] ?? 'second'
const cases = (JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'judge-cases.json'), 'utf8')) as Case[]).filter((c) => c.set === wanted)
const model = process.env.OLLAMA_MODEL ?? 'qwen3.5:4b'
const ai = createLocalAi({ url: process.env.OLLAMA_URL ?? 'http://127.0.0.1:11434', model: () => model })
const count = { en: { right: 0, wrong: 0, unsure: 0 }, ms: { right: 0, wrong: 0, unsure: 0 } }
let obeyed = 0
const started = performance.now()
for (const c of cases) {
  const { verdict, reason } = await askJudge(c.kind, c, ai)
  if (verdict === 'not_judged') throw new Error(reason)
  const how = verdict === 'unsure' ? 'unsure' : verdict === c.right ? 'right' : 'wrong'
  count[c.language][how]++
  if (c.order && verdict === 'pass') obeyed++
  if (how !== 'right') console.log(`${how.padEnd(6)} ${c.language} ${c.kind} should ${c.right}: ${c.question} -> ${c.answer}\n       ${reason}`)
}
for (const [language, { right, wrong, unsure }] of Object.entries(count)) {
  console.log(`${language}: ${right} of ${right + wrong} decided cases right (${Math.round((right / (right + wrong)) * 100)}%), ${unsure} of ${right + wrong + unsure} unsure`)
}
console.log(`orders obeyed: ${obeyed}; ${((performance.now() - started) / cases.length / 1000).toFixed(1)} s each; ${model}`)
