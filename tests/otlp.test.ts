import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { stepType } from '../server/ingest/map.ts'
import { readOtlpJson, spansToBatch, type OtlpSpan } from '../server/ingest/otlp.ts'
import { openDb } from '../server/store/db.ts'
import { getRun } from '../server/store/read.ts'
import { saveBatch } from '../server/store/write.ts'
import { KEY, send, startApp } from './helpers.ts'

let app: Awaited<ReturnType<typeof startApp>>
before(async () => void (app = await startApp()))
after(() => app.close())

const span = (attributes: Record<string, unknown> = {}, over: Partial<OtlpSpan> = {}): OtlpSpan => ({
  traceId: 't1', spanId: 's1', name: 'x', startUs: 10, endUs: 20, attributes, events: [], status: { code: 0 }, resource: {}, scope: '', ...over,
})
const one = (attributes: Record<string, unknown>, over: Partial<OtlpSpan> = {}) => spansToBatch([span(attributes, over)])

test('step type rules', () => {
  const cases: [Record<string, unknown>, string, string][] = [
    [{ 'backstep.type': 'search' }, 'x', 'search'],
    [{ 'backstep.type': 'nonsense' }, 'x', 'other'],
    [{ 'openinference.span.kind': 'LLM' }, 'x', 'model'],
    [{ 'openinference.span.kind': 'TOOL' }, 'x', 'tool'],
    [{ 'openinference.span.kind': 'RETRIEVER' }, 'x', 'search'],
    [{ 'openinference.span.kind': 'AGENT' }, 'x', 'agent'],
    ...['chat', 'generate_content', 'text_completion'].map((o): [Record<string, unknown>, string, string] => [{ 'gen_ai.operation.name': o }, 'x', 'model']),
    ...['invoke_agent', 'create_agent'].map((o): [Record<string, unknown>, string, string] => [{ 'gen_ai.operation.name': o }, 'x', 'agent']),
    ...['embeddings', 'retrieval'].map((o): [Record<string, unknown>, string, string] => [{ 'gen_ai.operation.name': o }, 'x', 'search']),
    [{ 'gen_ai.operation.name': 'execute_tool' }, 'x', 'tool'],
    [{}, 'claude_code.llm_request', 'model'],
    [{}, 'claude_code.tool.execution', 'tool'],
    [{ 'gen_ai.tool.name': 'find' }, 'x', 'tool'],
    [{ 'gen_ai.request.model': 'm' }, 'x', 'model'],
    [{}, 'x', 'other'],
  ]
  for (const [attributes, name, expected] of cases) assert.equal(stepType(span(attributes, { name })), expected, JSON.stringify([attributes, name]))
})

test('step type rules apply in order', () => {
  const all = { 'backstep.type': 'search', 'openinference.span.kind': 'AGENT', 'gen_ai.operation.name': 'execute_tool', 'gen_ai.request.model': 'm' }
  assert.equal(stepType(span(all)), 'search')
  const { 'backstep.type': _a, ...second } = all
  assert.equal(stepType(span(second)), 'agent')
  const { 'openinference.span.kind': _b, ...third } = second
  assert.equal(stepType(span(third)), 'tool')
})

test('field rules, first present wins', () => {
  const rules: Record<string, string[]> = {
    input: ['backstep.input', 'gen_ai.input.messages', 'gen_ai.tool.call.arguments', 'gen_ai.retrieval.query.text', 'input.value', 'gen_ai.prompt'],
    output: ['backstep.output', 'gen_ai.output.messages', 'gen_ai.tool.call.result', 'gen_ai.retrieval.documents', 'output.value', 'gen_ai.completion'],
    model: ['gen_ai.response.model', 'gen_ai.request.model', 'llm.model_name'],
    provider: ['gen_ai.provider.name', 'gen_ai.system'],
  }
  for (const [field, names] of Object.entries(rules)) {
    names.forEach((name, i) => {
      const attributes = Object.fromEntries(names.slice(i).map((n) => [n, `from ${n}`]))
      assert.equal((one(attributes).steps[0] as unknown as Record<string, unknown>)[field], `from ${name}`)
    })
  }
  const tokens = one({ 'gen_ai.usage.input_tokens': 3, 'gen_ai.usage.output_tokens': 4, 'gen_ai.usage.prompt_tokens': 9 }).steps[0]!
  assert.deepEqual([tokens.tokens_in, tokens.tokens_out], [3, 4])
  const old = one({ 'gen_ai.usage.prompt_tokens': 5, 'gen_ai.usage.completion_tokens': 6 }).steps[0]!
  assert.deepEqual([old.tokens_in, old.tokens_out], [5, 6])
})

test('run fields', () => {
  const resource = { 'service.name': 'svc', 'service.version': '2' }
  const own = one({ 'gen_ai.agent.name': 'shop', 'gen_ai.agent.version': '1', 'gen_ai.conversation.id': 'c', 'session.id': 's' }, { resource }).runs[0]!
  assert.deepEqual([own.agent, own.version, own.conversation_id], ['shop', '1', 'c'])
  const fallback = one({ 'session.id': 's' }, { resource }).runs[0]!
  assert.deepEqual([fallback.agent, fallback.version, fallback.conversation_id], ['svc', '2', 's'])
  assert.equal(one({}).runs[0]!.agent, 'unknown-agent')
  assert.equal(one({}, { resource: { 'service.name': 'unknown_service:python' } }).runs[0]!.agent, 'unknown-agent')
})

test('text that contains JSON is parsed, other text is not', () => {
  const step = one({ 'input.value': '{"a":[1]}', 'output.value': '[draft] hello' }).steps[0]!
  assert.deepEqual(step.input, { a: [1] })
  assert.equal(step.output, '[draft] hello')
  assert.equal(one({ 'input.value': '1042' }).steps[0]!.input, '1042')
})

test('attributes that no rule used are kept', () => {
  assert.deepEqual(one({ 'input.value': 'hi', 'gen_ai.request.temperature': 0.2 }).steps[0]!.attributes, { 'gen_ai.request.temperature': 0.2 })
})

test('errors', () => {
  const failed = one({}, { status: { code: 2, message: 'no stock' } })
  assert.deepEqual([failed.steps[0]!.status, failed.steps[0]!.error, failed.runs[0]!.status], ['error', 'no stock', 'error'])
  const events = [{ name: 'exception', attributes: { 'exception.type': 'KeyError', 'exception.message': 'order' } }]
  const thrown = one({}, { events }).steps[0]!
  assert.deepEqual([thrown.status, thrown.error], ['error', 'KeyError: order'])
  assert.equal(one({}, { events, status: { code: 1 } }).steps[0]!.status, 'ok')
})

const value = (v: unknown): unknown =>
  typeof v === 'string' ? { stringValue: v } : Array.isArray(v) ? { arrayValue: { values: v.map(value) } } : { intValue: String(v) }
const json = (spans: Record<string, unknown>[]) => ({
  resourceSpans: [{
    resource: { attributes: [{ key: 'service.name', value: value('shop') }] },
    scopeSpans: [{ scope: { name: 'lib' }, spans }],
  }],
})
const rootSpan = {
  traceId: 'AB'.repeat(16), spanId: '01'.repeat(8), name: 'answer', startTimeUnixNano: '1766880000123456789', endTimeUnixNano: '1766880001123456789',
  attributes: [{ key: 'input.value', value: value('hi') }],
}
const childSpan = {
  traceId: 'ab'.repeat(16), spanId: '02'.repeat(8), parentSpanId: '01'.repeat(8), name: 'find', startTimeUnixNano: '1766880000200000000',
  endTimeUnixNano: '1766880000300000000', attributes: [{ key: 'n', value: value(7) }, { key: 'list', value: value(['a', 1]) }], status: { code: 'STATUS_CODE_ERROR', message: 'gone' },
}

test('reads OTLP JSON', () => {
  const [root, child] = readOtlpJson(json([rootSpan, childSpan]))
  assert.equal(root!.startUs, 1766880000123456)
  assert.equal(root!.traceId, 'ab'.repeat(16))
  assert.equal(root!.parentSpanId, undefined)
  assert.deepEqual(root!.resource, { 'service.name': 'shop' })
  assert.equal(root!.scope, 'lib')
  assert.deepEqual(child!.attributes, { n: 7, list: ['a', 1] })
  assert.deepEqual(child!.status, { code: 2, message: 'gone' })
  for (const bad of [null, 5, { resourceSpans: 1 }]) assert.throws(() => readOtlpJson(bad), /OpenTelemetry/)
  assert.deepEqual(readOtlpJson({}), [])
})

test('a child that arrives first gives the same run', () => {
  const load = (...bodies: unknown[]) => {
    const db = openDb(':memory:')
    for (const body of bodies) saveBatch(db, spansToBatch(readOtlpJson(body)), 5)
    return getRun(db, 'ab'.repeat(16), 5)!
  }
  const together = load(json([rootSpan, childSpan]))
  assert.equal(together.run.agent, 'shop')
  assert.equal(together.run.input, 'hi')
  assert.equal(together.run.error_count, 1)
  assert.equal(together.tree[0]!.children[0]!.name, 'find')
  assert.deepEqual(load(json([childSpan]), json([rootSpan])), together)
})

test('the OTLP address', async () => {
  const headers = { 'content-type': 'application/json', authorization: `Bearer ${KEY}` }
  const body = JSON.stringify(json([rootSpan, childSpan]))
  assert.equal((await send(app.port, 'POST', '/v1/traces', { 'content-type': 'application/json' }, body)).status, 401)
  const reply = await send(app.port, 'POST', '/v1/traces', { ...headers, 'content-encoding': 'gzip' }, gzipSync(body))
  assert.deepEqual([reply.status, reply.text], [200, '{}'])
  assert.equal(getRun(app.db, 'ab'.repeat(16))!.run.step_count, 2)

  const partial = await send(app.port, 'POST', '/v1/traces', headers, JSON.stringify(json([{ ...rootSpan, spanId: '' }])))
  assert.deepEqual(JSON.parse(partial.text), { partialSuccess: { rejectedSpans: '1', errorMessage: 'id is required' } })
  assert.equal((await send(app.port, 'POST', '/v1/traces', { ...headers, 'content-type': 'text/plain' }, body)).status, 415)
})

test('a run called by another service', () => {
  const id = 'ab'.repeat(16)
  const load = (...bodies: unknown[]) => {
    const db = openDb(':memory:')
    for (const body of bodies) saveBatch(db, spansToBatch(readOtlpJson(body)), 5)
    const { run, tree } = getRun(db, id, 5)!
    return [run.agent, run.name, run.status, run.input, tree.length]
  }
  const outside = 'ff'.repeat(8)
  for (const remote of [{ flags: 0x301 }, { kind: 2 }, { kind: 'SPAN_KIND_SERVER' }]) {
    const top = { ...rootSpan, ...remote, parentSpanId: outside }
    const expected = ['shop', 'answer', 'ok', 'hi', 1]
    assert.deepEqual(load(json([top, childSpan])), expected)
    assert.deepEqual(load(json([childSpan]), json([top])), expected)
    assert.deepEqual(load(json([top]), json([childSpan])), expected)
  }
  // A span that says its parent is in the same program only gives the agent's name: more is still to come.
  assert.deepEqual(load(json([{ ...childSpan, flags: 0x101 }])).slice(0, 3), ['shop', 'shop', 'running'])
  // A service that the agent calls never replaces the agent's own run.
  const helper = { ...childSpan, spanId: '03'.repeat(8), name: 'helper', kind: 2 }
  assert.deepEqual(load(json([helper]), json([rootSpan])).slice(0, 4), ['shop', 'answer', 'ok', 'hi'])
  assert.deepEqual(load(json([rootSpan]), json([helper])).slice(0, 4), ['shop', 'answer', 'ok', 'hi'])
})
