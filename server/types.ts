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
  buckets: { start_us: number; ok: number; error: number }[]
  versions: { version: string | null; total: number; ok: number }[]
}

export interface AgentInfo {
  agent: string
  runs: number
  last_us: number
  versions: string[]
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

export type Reply = { output: unknown } | { error: string }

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
