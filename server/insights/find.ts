import { allSteps, sorted } from '../checks/rules.ts'
import type { ProblemKind, ResultRow, RunRow, StepNode } from '../types.ts'

export interface Found {
  kind: ProblemKind
  /** The same for every run with this problem. */
  signature: string
  title: string
  /** Where it began, if that is known. */
  step_id: string | null
  detail: string
}

const MOST = 5
const LOOP = 5

// Everything that differs from run to run. Each pattern has a limit, so it stays quick on any text.
const changing = [
  /"[^"\n]{0,300}"|`[^`\n]{0,300}`|“[^”\n]{0,300}”|(?<![\p{L}\p{N}])'[^'\n]{0,300}'(?![\p{L}\p{N}])/gu,
  /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s"'<>)]{1,500}/gi,
  /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]{1,64}@[\p{L}\p{N}.-]{1,100}/gu,
  /(?<![\p{L}\p{N}])(?:[A-Za-z]:|~|\.{1,2})?(?:[\\/][\p{L}\p{N}_.@ -]{0,60}(?=[\\/])){1,30}[\\/][\p{L}\p{N}_.@-]{1,100}/gu,
  /(?<![\p{L}\p{N}])(?=[\p{L}_]{0,40}\d)[\p{L}\p{N}_]{1,100}(?:[-:.,/][\p{L}\p{N}_]{1,100}){0,20}/gu,
]

/** Two messages about the same thing become the same text: "No order 1042" and "No order 77" are both "No order #". */
export function cleanMessage(message: string): string {
  let text = message.slice(0, 2000)
  for (const pattern of changing) text = text.replace(pattern, '#')
  return text.replace(/\s+/g, ' ').replace(/#(?:[ ,:/-]{0,3}#)+/g, '#').trim().slice(0, 200)
}

const short = (text: string, most: number) => (text.length > most ? `${text.slice(0, most - 3)}...` : text)

/** What went wrong in one run, from facts only. A failure that the agent dealt with itself is not a problem. */
export function findProblems(run: RunRow, tree: StepNode[], results: ResultRow[], thumb: 'up' | 'down' | null = null): Found[] {
  if (run.status === 'running') return []
  const steps = allSteps(tree)
  const loop = findLoop(steps)
  if (run.status === 'error') return [loop ?? findFailure(run, steps)]
  if (run.status === 'interrupted') return [loop ?? findStop(steps)]

  const found = loop ? [loop] : []
  for (const result of results) {
    if (result.verdict !== 'fail' || result.check_id.startsWith('own:') || (loop && result.kind === 'no_repeats')) continue
    found.push({
      kind: 'check', signature: `check|${result.check_id}`, title: `Fails the check "${result.check_name}"`, detail: short(result.reason, 300),
      step_id: result.kind === 'no_errors' ? (steps.find((s) => s.status === 'error')?.id ?? null) : null,
    })
  }
  if (!found.length && thumb === 'down') found.push({ kind: 'rating', signature: 'rating', title: 'You marked these answers as wrong', step_id: null, detail: '' })
  return found.slice(0, MOST)
}

const isTool = (step: StepNode) => step.type === 'tool' || step.type === 'search'

function findLoop(steps: StepNode[]): Found | null {
  const calls = new Map<string, StepNode[]>()
  // Without the input, different calls would look the same.
  for (const step of steps) if (isTool(step) && step.input !== null && !step.truncated) {
    const key = JSON.stringify([step.name, sorted(step.input)])
    calls.set(key, [...(calls.get(key) ?? []), step])
  }
  const most = [...calls.values()].reduce<StepNode[]>((a, b) => (b.length > a.length ? b : a), [])
  if (most.length < LOOP) return null
  const { name, id } = most[0]!
  return { kind: 'repeat', signature: `repeat|${name}`, title: `${name} is called again and again`, step_id: id, detail: `Called ${most.length} times with the same input` }
}

function findFailure(run: RunRow, steps: StepNode[]): Found {
  // The deepest steps, because an error travels up from where it began.
  const failed = steps.filter((s) => s.status === 'error' && !s.children.some((c) => c.status === 'error'))
  const isSame = (step: StepNode) => Boolean(step.error && run.error && (run.error.includes(step.error) || step.error.includes(run.error)))
  // An earlier error with another message was handled.
  const cause = failed.find(isSame)
  const last = failed.at(-1)
  // The run ended with a message of its own, so the program broke and not the last tool that failed before.
  if (!cause && run.error) {
    const place = steps.filter(isSame).at(-1)
    const clean = cleanMessage(run.error)
    const before = last ? ` (before that, ${last.name} failed: ${last.error ?? 'no message'})` : ''
    return { kind: 'run_error', signature: `run_error||${clean.toLowerCase()}`, title: short(clean ? `Fails: ${clean}` : 'Fails without a message', 160), step_id: place?.id ?? last?.id ?? null, detail: short(short(run.error, 200) + before, 300) }
  }
  const step = cause ?? last
  const message = step?.error ?? run.error ?? ''
  const clean = cleanMessage(message)
  const make = (kind: ProblemKind, name: string, start: string): Found => ({
    kind, signature: `${kind}|${name}|${clean.toLowerCase()}`, title: short(clean ? `${start}: ${clean}` : `${start} without a message`, 160), step_id: step?.id ?? null, detail: short(message, 300),
  })
  if (step && isTool(step)) return make('tool_error', step.name, `${step.name} fails`)
  if (step?.type === 'model') return make('model_error', step.model ?? step.name, `${step.model ?? step.name} fails`)
  return make('run_error', '', 'Fails')
}

function findStop(steps: StepNode[]): Found {
  const open = steps.filter((s) => s.status === 'interrupted' && !s.children.some((c) => c.status === 'interrupted'))
  const last = (open.length ? open : steps).reduce<StepNode | null>((a, b) => (a && a.start_us > b.start_us ? a : b), null)
  return {
    kind: 'interrupted', signature: `interrupted|${last?.name ?? ''}`, title: last ? `Stops during ${last.name}` : 'Never finishes', step_id: last?.id ?? null,
    detail: 'The run started, but Clearun never heard how it ended.',
  }
}
