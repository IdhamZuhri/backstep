import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { readOtlpJson } from '../server/ingest/otlp.ts'
import { ProtobufError, readOtlpProtobuf } from '../server/ingest/protobuf.ts'
import { getRun } from '../server/store/read.ts'
import { KEY, send, startApp } from './helpers.ts'

let app: Awaited<ReturnType<typeof startApp>>
before(async () => void (app = await startApp()))
after(() => app.close())

const folder = join(import.meta.dirname, 'fixtures')
const binary = readFileSync(join(folder, 'otlp.bin'))
const json: unknown = JSON.parse(readFileSync(join(folder, 'otlp.json'), 'utf8'))
const headers = { 'content-type': 'application/x-protobuf', authorization: `Bearer ${KEY}` }

test('protobuf and JSON give the same spans', () => {
  const spans = readOtlpProtobuf(binary)
  assert.equal(spans.length, 2)
  assert.deepEqual(spans, readOtlpJson(json))
})

test('values are exact', () => {
  const { attributes } = readOtlpProtobuf(binary)[1]!
  assert.deepEqual(attributes, { minus: -42, half: -0.5, yes: true, no: false, raw: 'AP8=', list: ['a', 1, [2.25]], map: { k: { deep: 'v' } }, empty: '' })
})

test('a file cut at any point is read or refused', () => {
  let refused = 0
  for (let end = 0; end < binary.length; end++) {
    try {
      readOtlpProtobuf(binary.subarray(0, end))
    } catch (error) {
      assert.ok(error instanceof ProtobufError, `cut at ${end}: ${String(error)}`)
      refused++
    }
  }
  assert.ok(refused > binary.length * 0.9)
})

test('damaged bytes are read or refused', () => {
  for (let at = 0; at < binary.length; at++) {
    for (const byte of [0x00, 0x7f, 0xff]) {
      const copy = Uint8Array.from(binary)
      copy[at] = byte
      try {
        readOtlpProtobuf(copy)
      } catch (error) {
        assert.ok(error instanceof ProtobufError, `byte ${at}: ${String(error)}`)
      }
    }
  }
})

const field = (number: number, content: Uint8Array) => {
  const size: number[] = []
  let n = content.length
  for (; n > 127; n >>= 7) size.push((n & 127) | 128)
  return Buffer.concat([Buffer.from([(number << 3) | 2, ...size, n]), content])
}
const nested = (levels: number) => {
  let value: Uint8Array = Buffer.alloc(0)
  for (let i = 0; i < levels; i++) value = field(5, field(1, value))
  const attribute = field(9, Buffer.concat([field(1, Buffer.from('k')), field(2, value)]))
  return field(1, field(2, field(2, attribute)))
}

test('very deep nesting is refused', () => {
  assert.equal(readOtlpProtobuf(nested(20)).length, 1)
  assert.throws(() => readOtlpProtobuf(nested(40)), ProtobufError)
  assert.throws(() => readOtlpProtobuf(nested(50_000)), ProtobufError)
})

test('the OTLP address accepts protobuf', async () => {
  const id = '000102030405060708090a0b0c0d0e0f'
  const reply = await send(app.port, 'POST', '/v1/traces', { ...headers, 'content-encoding': 'gzip' }, gzipSync(binary))
  assert.deepEqual([reply.status, reply.text, reply.headers['content-type']], [200, '', 'application/x-protobuf'])
  const { run, tree } = getRun(app.db, id)!
  assert.deepEqual([run.agent, run.input], ['shop', 'Bolehkah saya pulangkan? 😀 文'])
  assert.equal(tree[0]!.children[0]!.error, 'no such order')
  assert.equal((await send(app.port, 'POST', '/v1/traces', headers, binary.subarray(0, 50))).status, 400)
})

test('kind and flags say when the parent is in another program', () => {
  const span = (...more: Uint8Array[]) => readOtlpProtobuf(field(1, field(2, field(2, Buffer.concat([field(4, Buffer.alloc(8, 1)), ...more])))))[0]!.remoteParent
  const kind = (n: number) => Uint8Array.of(6 << 3, n)
  const flags = (n: number) => { const b = Buffer.alloc(6); b[0] = 0x85; b[1] = 1; b.writeUInt32LE(n, 2); return b }
  assert.deepEqual([span(), span(kind(2)), span(kind(1)), span(flags(0x300)), span(flags(0x100), kind(2))], [undefined, true, undefined, true, undefined])
})
