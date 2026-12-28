import type { RunBatch, RunIn, StepIn } from '../types.ts'
import { UNKNOWN_AGENT } from '../store/write.ts'
import { fieldNames, stepType } from './map.ts'
import { InputError } from './native.ts'

export interface OtlpEvent {
  name: string
  attributes: Record<string, unknown>
}

export interface OtlpSpan {
  /** Hex. Becomes the run id. */
  traceId: string
  spanId: string
  parentSpanId?: string
  /** The parent is in another program, so this is the first step of the agent. */
  remoteParent?: true
  name: string
  startUs: number
  endUs: number
  attributes: Record<string, unknown>
  events: OtlpEvent[]
  status: { code: 0 | 1 | 2; message?: string }
  resource: Record<string, unknown>
  scope: string
}

type Fields = Record<string, unknown>

const list = (value: unknown): Fields[] => {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.some((x) => typeof x !== 'object' || x === null)) throw new InputError('This is not valid OpenTelemetry data.')
  return value as Fields[]
}

export const nanosToMicros = (nanos: bigint): number => Number(nanos / 1000n)

function jsonTime(value: unknown): number {
  try {
    return nanosToMicros(BigInt(value as string))
  } catch {
    return 0
  }
}

function jsonValue(value: unknown): unknown {
  const v = (value ?? {}) as Fields
  if ('stringValue' in v) return v.stringValue
  if ('boolValue' in v) return v.boolValue
  if ('doubleValue' in v) return Number(v.doubleValue)
  if ('intValue' in v) return Number.isSafeInteger(Number(v.intValue)) ? Number(v.intValue) : String(v.intValue)
  if ('arrayValue' in v) return list((v.arrayValue as Fields | null)?.values).map(jsonValue)
  if ('kvlistValue' in v) return jsonAttributes((v.kvlistValue as Fields | null)?.values)
  return v.bytesValue ?? null
}

const jsonAttributes = (value: unknown): Fields => Object.fromEntries(list(value).map((item) => [String(item.key), jsonValue(item.value)]))

/** Newer libraries say it in the flags. For others, a server or queue span was started by another program. */
export const isRemote = (flags: number, kind: number): boolean => (flags & 0x100 ? (flags & 0x200) !== 0 : kind === 2 || kind === 5)

const kinds: Record<string, number> = { SPAN_KIND_SERVER: 2, SPAN_KIND_CONSUMER: 5 }

const statusCodes: Record<string, 0 | 1 | 2> = { 1: 1, 2: 2, STATUS_CODE_OK: 1, STATUS_CODE_ERROR: 2 }

export function readOtlpJson(body: unknown): OtlpSpan[] {
  if (typeof body !== 'object' || body === null) throw new InputError('This is not valid OpenTelemetry data.')
  const spans: OtlpSpan[] = []
  for (const group of list((body as Fields).resourceSpans)) {
    const resource = jsonAttributes((group.resource as Fields | undefined)?.attributes)
    for (const scoped of list(group.scopeSpans)) {
      const scope = String((scoped.scope as Fields | undefined)?.name ?? '')
      for (const raw of list(scoped.spans)) {
        const status = (raw.status ?? {}) as Fields
        spans.push({
          traceId: String(raw.traceId ?? '').toLowerCase(), spanId: String(raw.spanId ?? '').toLowerCase(),
          ...(raw.parentSpanId ? { parentSpanId: String(raw.parentSpanId).toLowerCase() } : {}),
          ...(raw.parentSpanId && isRemote(Number(raw.flags) || 0, kinds[String(raw.kind)] ?? Number(raw.kind)) ? { remoteParent: true as const } : {}),
          name: String(raw.name ?? ''), startUs: jsonTime(raw.startTimeUnixNano), endUs: jsonTime(raw.endTimeUnixNano),
          attributes: jsonAttributes(raw.attributes),
          events: list(raw.events).map((e) => ({ name: String(e.name ?? ''), attributes: jsonAttributes(e.attributes) })),
          status: { code: statusCodes[String(status.code)] ?? 0, ...(status.message ? { message: String(status.message) } : {}) },
          resource, scope,
        })
      }
    }
  }
  return spans
}

/** Many libraries send structured data as JSON inside text. */
function unpack(value: unknown): unknown {
  if (typeof value !== 'string' || !/^\s*[[{]/.test(value)) return value
  try {
    return JSON.parse(value) as unknown
  } catch {
    return value
  }
}

const asText = (value: unknown) => (value === undefined || value === null || value === '' ? null : String(value))
const asCount = (value: unknown) => {
  const number = value === undefined || value === null || value === '' ? NaN : Number(value)
  return Number.isSafeInteger(number) && number >= 0 ? number : null
}

/** Finds each field by its rules, and returns the attributes that were not used. */
function readFields(attributes: Fields) {
  const rest = { ...attributes }
  const take = (names: string[]) => {
    const name = names.find((n) => attributes[n] !== undefined && attributes[n] !== null)
    if (name === undefined) return undefined
    delete rest[name]
    return attributes[name]
  }
  const found = Object.fromEntries(Object.entries(fieldNames).map(([field, names]) => [field, take(names)])) as Record<keyof typeof fieldNames, unknown>
  delete rest['backstep.type']
  return { found, rest }
}

function errorOf(span: OtlpSpan): string | null {
  const exception = span.events.find((e) => e.name === 'exception')
  if (span.status.code !== 2 && (span.status.code === 1 || !exception)) return null
  if (span.status.message) return span.status.message
  const { 'exception.type': type, 'exception.message': message } = exception?.attributes ?? {}
  return [type, message].filter(Boolean).join(': ') || 'The step failed without a message.'
}

const serviceName = (span: OtlpSpan) => {
  const name = asText(span.resource['service.name'])
  return name?.startsWith('unknown_service') ? null : name
}

export function spansToBatch(spans: OtlpSpan[]): RunBatch {
  const batch: RunBatch = { runs: [], steps: [] }
  const here = new Set(spans.map((span) => `${span.traceId} ${span.spanId}`))
  for (const span of spans) {
    const { found, rest } = readFields(span.attributes)
    const error = errorOf(span)
    const otherEvents = span.events.filter((e) => e.name !== 'exception')
    const shared = {
      name: span.name || 'unnamed',
      status: error !== null ? 'error' : span.endUs ? 'ok' : 'running',
      start_us: span.startUs, end_us: span.endUs || null,
      input: unpack(found.input), output: unpack(found.output), error,
    } as const

    const step: StepIn = {
      ...shared, id: span.spanId, run_id: span.traceId, parent_id: span.parentSpanId ?? null, type: stepType(span),
      model: asText(found.model), provider: asText(found.provider), tokens_in: asCount(found.tokens_in), tokens_out: asCount(found.tokens_out),
      attributes: otherEvents.length ? { ...rest, events: otherEvents } : rest,
    }
    batch.steps.push(step)

    if (!here.has(`${span.traceId} ${span.parentSpanId}`)) {
      const run: RunIn = {
        ...shared, id: span.traceId,
        agent: asText(found.agent) ?? serviceName(span) ?? UNKNOWN_AGENT,
        version: asText(found.version) ?? asText(span.resource['service.version']),
        conversation_id: asText(found.conversation),
      }
      if (span.parentSpanId) {
        run.guess = true
        // The parent is in this program and still to come, so only who it is can be known.
        if (!span.remoteParent) Object.assign(run, { status: 'running', end_us: null, name: run.agent, input: null, output: null, error: null })
      }
      batch.runs.push(run)
    }
  }
  return batch
}
