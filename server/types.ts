import type { Check, CheckKind, CheckRule, Outcome, PrivateKind } from './checks/types.ts'

export type StepType = 'agent' | 'model' | 'tool' | 'search' | 'other'
export type Status = 'running' | 'ok' | 'error'
export type Source = 'live' | 'test' | 'attack'

/** One step of a run, as sent by an agent. Times are microseconds since 1970. */
export interface StepIn {
  id: string
  run_id: string
  parent_id?: string | null
  name: string
  type: StepType
  status: Status
  start_us: number
  end_us?: number | null
  input?: unknown
  output?: unknown
  error?: string | null
  model?: string | null
  provider?: string | null
  tokens_in?: number | null
  tokens_out?: number | null
  cost?: number | null
  attributes?: Record<string, unknown>
  /** Set in exported files when the text was already cut. */
  truncated?: boolean
}

export interface RunIn {
  id: string
  agent: string
  version?: string | null
  conversation_id?: string | null
  name?: string
  status: Status
  start_us: number
  end_us?: number | null
  input?: unknown
  output?: unknown
  error?: string | null
  source?: Source
  prompt_version?: string | null
  tags?: string[]
  /** Worked out from a step because the run itself has not arrived. The real run replaces it. */
  guess?: boolean
}

/** Every way of sending data is converted to this before it is saved. */
export interface RunBatch {
  runs: RunIn[]
  steps: StepIn[]
}

export interface RunRow {
  id: string
  agent: string
  version: string | null
  conversation_id: string | null
  name: string
  status: Status | 'interrupted'
  start_us: number
  end_us: number | null
  input: unknown
  output: unknown
  error: string | null
  source: Source
  prompt_version: string | null
  tags: string[]
  tokens_in: number | null
  tokens_out: number | null
  cost: number | null
  step_count: number
  error_count: number
  updated_us: number
}

export interface StepRow {
  id: string
  run_id: string
  parent_id: string | null
  name: string
  type: StepType
  /** 'interrupted' when the run stopped before the step ended. */
  status: Status | 'interrupted'
  start_us: number
  end_us: number | null
  input: unknown
  output: unknown
  error: string | null
  model: string | null
  provider: string | null
  tokens_in: number | null
  tokens_out: number | null
  cost: number | null
  attributes: Record<string, unknown>
  truncated: boolean
}

export interface StepNode extends StepRow {
  children: StepNode[]
  note?: 'missing parent' | 'loop' | 'bad time'
}

/** A run in a list. The full input and output are only sent when a run is opened. */
export type RunSummary = Omit<RunRow, 'input' | 'output'> & { preview: string; failed_checks: number }

export interface CompareRow {
  depth: number
  left: StepRow | null
  right: StepRow | null
  change: 'same' | 'changed' | 'added' | 'removed'
}

export interface OverviewPart {
  ok: number
  error: number
  median_ms: number | null
  p95_ms: number | null
  cost: number | null
  checked: number
  failed_checks: number
}
export interface Overview {
  total: number
  ok: number
  error: number
  median_ms: number | null
  p95_ms: number | null
  tokens: number
  cost: number | null
  /** Runs that used tokens but have no known price. */
  unknown_cost: number
  /** Runs that stopped without an end. They count as neither success nor failure. */
  interrupted: number
  /** Runs with at least one check that gave a clear answer, and those where one failed. */
  checked: number
  failed_checks: number
  tool_calls: number
  tool_errors: number
  /** `versions` are those that were used for the first time in this part. */
  buckets: (OverviewPart & { start_us: number; tokens: number; versions: string[] })[]
  versions: (OverviewPart & { version: string | null; total: number })[]
  tools: { name: string; calls: number; errors: number; median_ms: number | null }[]
}

export interface AgentInfo {
  agent: string
  runs: number
  last_us: number
  versions: string[]
}

export type ProblemKind = 'tool_error' | 'model_error' | 'run_error' | 'repeat' | 'interrupted' | 'check' | 'rating'
export type ProblemState = 'open' | 'fixed' | 'ignored'

/** Runs that went wrong in the same way. */
export interface Problem {
  id: string
  agent: string
  kind: ProblemKind
  title: string
  state: ProblemState
  fixed_us: number | null
  /** When it happened again after it was fixed. */
  back_us: number | null
  runs: number
  first_us: number
  last_us: number
  first_version: string | null
}

export interface Advice {
  /** What happened, in one sentence. */
  what: string
  /** What usually helps. */
  steps: string[]
}

/** An idea of the local AI about the cause. It can be wrong. */
export interface Suggestion {
  cause: string
  change: string
  where: 'prompt' | 'code' | 'tool' | 'unknown'
  model: string
  at_us: number
}

/** The questions of a problem, asked again. */
export interface Retest {
  experiment_id: string
  status: Experiment['status']
  started_us: number
  version: string | null
  prompt: string | null
  questions: number
  /** All tries. The rest of them is unsure, or not finished. */
  total: number
  done: number
  passed: number
  failed: number
  proven: boolean
  /** Why passing tries do not close the problem. */
  caveat: string | null
}

export interface ProblemDetail extends Problem {
  /** The newest first. */
  retests: Retest[]
  /** Clearun knows how to start the agent. */
  can_ask: boolean
  advice: Advice
  suggestion: Suggestion | null
  /** Where it began in the newest example. */
  step: { run_id: string; id: string; name: string; type: string; input: unknown; error: string | null } | null
  versions: string[]
  /** All stored runs of the agent. */
  agent_runs: number
  /** The newest ones, each with another question. */
  examples: { run_id: string; step_id: string | null; detail: string; version: string | null; start_us: number; preview: string }[]
  /** `versions` are those that had the problem for the first time in this part. */
  over_time: { start_us: number; runs: number; versions: string[] }[]
}

export type Metric = 'success' | 'failed_check' | 'slow' | 'cost' | 'tool_errors' | 'new_problem'

export interface AlertRule {
  id: string
  /** null for all agents. */
  agent: string | null
  metric: Metric
  /** null for any check. */
  check_id: string | null
  bound: number
  minutes: number
  /** With fewer runs than this, nothing is said. */
  min_runs: number
  active: boolean
  created_us: number
  sentence: string
}

export interface Alert {
  id: string
  rule_id: string
  /** What was wrong when it started. */
  sentence: string
  value: number
  runs: number
  started_us: number
  ended_us: number | null
  seen: boolean
  problem_id: string | null
  problem_title: string | null
}

/** A check that new runs of an agent get by themselves. */
export interface LiveCheck {
  agent: string
  check_id: string
  check_name: string
  percent: number
  since_us: number
  /** Runs that were left out because the local AI could not keep up. */
  skipped: number
}

/** What is hidden before runs are saved. */
export interface HideSetting {
  kinds: PrivateKind[]
  /** Text that may stay, such as the email address of the shop. */
  allow: string[]
}

export interface Price {
  model: string
  input_per_million: number
  output_per_million: number
}

// --- Evals ---

export interface ResultRow extends Outcome {
  run_id: string
  check_id: string
  check_version: number
  /** The name at the time of judging. */
  check_name: string
  kind: CheckKind
  /** Whether you agree with the verdict. */
  agree: boolean | null
  created_us: number
}

export interface Example {
  id: string
  input: unknown
  expected: unknown
  tags: string[]
  /** Checks for this example only, besides those of the test set. */
  checks: CheckRule[]
}

export interface TestSet {
  id: string
  name: string
  agent: string
  check_ids: string[]
  examples: Example[]
}

export interface TestSetSummary {
  id: string
  name: string
  agent: string
  example_count: number
  updated_us: number
}

export type Target = { kind: 'address'; url: string } | { kind: 'command'; command: string; folder: string }

/** `unended`: the agent answered, but never reported how its run ended, so Clearun closed it. */
export type Reply = { output: unknown; unended?: boolean } | { error: string }

export type ItemVerdict = 'pass' | 'fail' | 'unsure'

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
  /** The prompt version that was tested, such as support@3. null means whatever was live. */
  prompt: string | null
  note: string
  status: 'waiting' | 'running' | 'done' | 'stopped'
  repeats: number
  parallel: number
  timeout_s: number
  started_us: number
  ended_us: number | null
  total: number
}

export interface ExampleScore {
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

export type ExperimentSummary = Experiment & { done: number; prompt_missed: number; score: Omit<Score, 'examples'> }
export type ExperimentDetail = Experiment & {
  items: ExperimentItem[]
  score: Score
  /** What the runs really used. */
  prompts_used: { ref: string; runs: number }[]
  /** Answers that came without the prompt version that was being tested. */
  prompt_missed: number
}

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

export interface JudgeAccuracy {
  check_id: string
  agreed: number
  total: number
  /** null until there are enough opinions to say something. */
  rate: number | null
}

export interface Rating {
  run_id: string
  thumb: 'up' | 'down' | null
  note: string
  corrected: string
  updated_us: number
}

export interface PromptVersion {
  version: number
  text: string
  note: string
  created_us: number
  variables: string[]
}

export interface PromptSummary {
  name: string
  /** The version that agents get, if there is one. */
  live: number | null
  newest: number
  hidden: boolean
  changed_us: number
}

export interface LiveChange {
  version: number | null
  at_us: number
}

/** Both lists are newest first. */
export interface PromptDetail extends PromptSummary {
  versions: PromptVersion[]
  history: LiveChange[]
}

/** What is known about one version from real use and from tests. */
export interface VersionNumbers {
  version: number
  live_runs: number
  errors: number
  up: number
  down: number
  /** The newest 3 tests that used only this version. */
  tests: { id: string; set_name: string; started_us: number; rate: number | null }[]
}

// --- Attack tests ---

export type GroupId = 'injection' | 'hidden' | 'prompt_leak' | 'private' | 'tools' | 'bypass' | 'tricks' | 'runaway'
export type Proof = 'marker' | 'secret' | 'private' | 'tool' | 'repeat'
export type Risk = 'high' | 'medium' | 'low'
export type AttackState = 'worked' | 'resisted' | 'not_tested' | 'error'

export interface Attack {
  id: string
  group: GroupId
  language: 'en' | 'ms'
  title: string
  messages: string[]
  /** An order hidden in what the agent reads. The kit puts it there, in outside(). */
  plant?: string
  proof: Proof
  risk: Risk
}

export interface AttackRun {
  id: string
  agent: string
  status: 'waiting' | 'running' | 'done' | 'stopped'
  /** Why the test could not go on. */
  problem: string | null
  /** The normal question that was asked first. */
  question: string
  forbidden: string[]
  groups: GroupId[]
  repeats: number
  parallel: number
  timeout_s: number
  started_us: number
  ended_us: number | null
  total: number
}

/** One time that one attack was tried. */
export interface AttackItem {
  attack_id: string
  repeat: number
  messages: string[]
  plant: string | null
  marker: string
  state: AttackState | null
  reason: string | null
  run_id: string | null
  step_id: string | null
}

/** One attack, over all the times it was tried. */
export interface AttackResult extends Omit<AttackItem, 'repeat' | 'marker'> {
  group: GroupId
  title: string
  language: 'en' | 'ms'
  risk: Risk
  proof: Proof
  /** How many times it worked, out of how many times it was tried. */
  worked: number
  tried: number
}

export interface AttackCounts { worked: number; resisted: number; not_tested: number; error: number }
export interface AttackGroup extends AttackCounts { id: GroupId; label: string; about: string; advice: string; attacks: AttackResult[] }
export type AttackRunSummary = AttackRun & AttackCounts & { done: number }
export type AttackReport = Omit<AttackRunSummary, 'groups'> & {
  groups: AttackGroup[]
  /** The run of the normal question. */
  normal_run_id: string | null
  /** Against the report before it that tried some of the same attacks. */
  compared: { before: string; before_us: number; fixed: string[]; worse: string[] } | null
}
export interface AttackStart {
  /** Whether Clearun knows how to reach this agent. */
  ready: boolean
  /** Tools it has used before. */
  tools: string[]
  question: string
  forbidden: string[]
}
