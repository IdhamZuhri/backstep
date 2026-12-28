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
  status: Status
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
