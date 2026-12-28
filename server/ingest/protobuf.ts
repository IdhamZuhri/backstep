import { InputError } from './native.ts'
import { isRemote, nanosToMicros, type OtlpEvent, type OtlpSpan } from './otlp.ts'

export class ProtobufError extends InputError {
  constructor(problem: string) {
    super(`This is not valid OpenTelemetry protobuf data: ${problem}.`)
  }
}

const MAX_DEPTH = 32
const decoder = new TextDecoder()

type Fields = Record<string, unknown>

/** Reads one message. Each value getter must be called once for the field it belongs to. */
class Reader {
  private at = 0
  private readonly bytes: Uint8Array
  private readonly view: DataView

  constructor(bytes: Uint8Array) {
    this.bytes = bytes
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }

  /** Calls `visit` for each field. A field that `visit` does not read is skipped. */
  each(visit: (field: number, wire: number) => void): void {
    while (this.at < this.bytes.length) {
      const tag = Number(this.varint())
      const wire = tag & 7
      const before = this.at
      visit(Math.floor(tag / 8), wire)
      if (this.at === before) this.skip(wire)
    }
  }

  varint(): bigint {
    let result = 0n
    for (let shift = 0n; shift < 70n; shift += 7n) {
      const byte = this.bytes[this.at++]
      if (byte === undefined) throw new ProtobufError('it ends too early')
      result |= BigInt(byte & 127) << shift
      if (byte < 128) return BigInt.asUintN(64, result)
    }
    throw new ProtobufError('a number is too long')
  }

  fixed64(): bigint {
    return this.view.getBigUint64(this.advance(8), true)
  }

  fixed32(): number {
    return this.view.getUint32(this.advance(4), true)
  }

  double(): number {
    return this.view.getFloat64(this.advance(8), true)
  }

  data(): Uint8Array {
    const size = Number(this.varint())
    const start = this.advance(size)
    return this.bytes.subarray(start, start + size)
  }

  text(): string {
    return decoder.decode(this.data())
  }

  private advance(size: number): number {
    const start = this.at
    if (size > this.bytes.length - start) throw new ProtobufError('it ends too early')
    this.at += size
    return start
  }

  private skip(wire: number): void {
    if (wire === 0) this.varint()
    else if (wire === 1) this.advance(8)
    else if (wire === 2) this.data()
    else if (wire === 5) this.advance(4)
    else throw new ProtobufError('a field has an unknown type')
  }
}

/** Reads a message using one function per field number. A field with an unexpected wire type is skipped. */
function read(bytes: Uint8Array, fields: Record<number, [wire: number, take: (reader: Reader) => void]>): void {
  const reader = new Reader(bytes)
  reader.each((field, wire) => {
    const known = fields[field]
    if (known && known[0] === wire) known[1](reader)
  })
}

function readValue(bytes: Uint8Array, depth: number): unknown {
  if (depth > MAX_DEPTH) throw new ProtobufError('it is nested too deeply')
  let value: unknown = null
  read(bytes, {
    1: [2, (r) => (value = r.text())],
    2: [0, (r) => (value = r.varint() !== 0n)],
    3: [0, (r) => {
      const number = BigInt.asIntN(64, r.varint())
      value = Number.isSafeInteger(Number(number)) ? Number(number) : String(number)
    }],
    4: [1, (r) => (value = r.double())],
    5: [2, (r) => {
      const items: unknown[] = []
      read(r.data(), { 1: [2, (inner) => items.push(readValue(inner.data(), depth + 1))] })
      value = items
    }],
    6: [2, (r) => {
      const map: Fields = {}
      read(r.data(), { 1: [2, (inner) => readAttribute(inner.data(), map, depth + 1)] })
      value = map
    }],
    7: [2, (r) => (value = Buffer.from(r.data()).toString('base64'))],
  })
  return value
}

function readAttribute(bytes: Uint8Array, into: Fields, depth = 0): void {
  let key = ''
  let value: unknown = null
  read(bytes, { 1: [2, (r) => (key = r.text())], 2: [2, (r) => (value = readValue(r.data(), depth))] })
  Object.defineProperty(into, key, { value, enumerable: true, configurable: true, writable: true })
}

function readEvent(bytes: Uint8Array): OtlpEvent {
  const event: OtlpEvent = { name: '', attributes: {} }
  read(bytes, { 2: [2, (r) => (event.name = r.text())], 3: [2, (r) => readAttribute(r.data(), event.attributes)] })
  return event
}

function readStatus(bytes: Uint8Array): OtlpSpan['status'] {
  const status: OtlpSpan['status'] = { code: 0 }
  read(bytes, {
    2: [2, (r) => {
      const message = r.text()
      if (message) status.message = message
    }],
    3: [0, (r) => {
      const code = Number(r.varint())
      status.code = code === 1 || code === 2 ? code : 0
    }],
  })
  return status
}

function readSpan(bytes: Uint8Array, resource: Fields, scope: string): OtlpSpan {
  const span: OtlpSpan = { traceId: '', spanId: '', name: '', startUs: 0, endUs: 0, attributes: {}, events: [], status: { code: 0 }, resource, scope }
  let kind = 0
  let flags = 0
  const hex = (r: Reader) => Buffer.from(r.data()).toString('hex')
  read(bytes, {
    1: [2, (r) => (span.traceId = hex(r))],
    2: [2, (r) => (span.spanId = hex(r))],
    4: [2, (r) => {
      const parent = hex(r)
      if (parent) span.parentSpanId = parent
    }],
    5: [2, (r) => (span.name = r.text())],
    6: [0, (r) => (kind = Number(r.varint()))],
    7: [1, (r) => (span.startUs = nanosToMicros(r.fixed64()))],
    8: [1, (r) => (span.endUs = nanosToMicros(r.fixed64()))],
    9: [2, (r) => readAttribute(r.data(), span.attributes)],
    11: [2, (r) => span.events.push(readEvent(r.data()))],
    15: [2, (r) => (span.status = readStatus(r.data()))],
    16: [5, (r) => (flags = r.fixed32())],
  })
  if (span.parentSpanId && isRemote(flags, kind)) span.remoteParent = true
  return span
}

export function readOtlpProtobuf(bytes: Uint8Array): OtlpSpan[] {
  const spans: OtlpSpan[] = []
  read(bytes, { 1: [2, (r) => readResourceSpans(r.data(), spans)] })
  return spans
}

function readResourceSpans(bytes: Uint8Array, spans: OtlpSpan[]): void {
  const resource: Fields = {} // shared by the spans below, so it may be filled in after them
  read(bytes, {
    1: [2, (r) => read(r.data(), { 1: [2, (inner) => readAttribute(inner.data(), resource)] })],
    2: [2, (r) => {
      const found: OtlpSpan[] = []
      let scope = ''
      read(r.data(), {
        1: [2, (inner) => read(inner.data(), { 1: [2, (name) => (scope = name.text())] })],
        2: [2, (inner) => found.push(readSpan(inner.data(), resource, scope))],
      })
      for (const span of found) spans.push({ ...span, scope })
    }],
  })
}
