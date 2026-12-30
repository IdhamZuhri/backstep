import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Alert, Problem, ProblemDetail } from '../server/types.ts'
import { KEY, send, startApp } from './helpers.ts'

const correct = ['Where is order 1042?', 'Boleh saya pulangkan pesanan 1042?', 'Can I return order 1042?', 'Di mana pesanan 1044?']
const failing = ['Where is order 1044?', 'Mana pesanan 1042?']

const programs = { node: ['node', 'examples/shop-agent/agent.ts'], python: ['python', 'examples/shop-agent/agent.py'] } as const
for (const [language, [program, file]] of Object.entries(programs)) {
  test(`a fault is grouped, reported, repaired and proven (${language})`, { concurrency: true }, async (t) => {
    const app = await startApp()
    t.after(async () => { await app.stopTests(); await app.close() })
    const ok = async (method: string, path: string, body?: unknown) => {
      const reply = await send(app.port, method, path, { origin: app.url }, body === undefined ? undefined : JSON.stringify(body))
      assert.equal(reply.status, 200, reply.text)
      return JSON.parse(reply.text)
    }
    const reach = (more = '') => ok('PUT', '/api/targets/shop-support', { kind: 'command', command: `${program} ${file}${more}`, folder: process.cwd() })
    /** Real use of the agent: a program that sends its run by itself. */
    const use = (question: string, more: string[] = []) => new Promise<void>((done) => {
      execFile(program, [file, question, ...more], { env: { ...process.env, CLEARUN_URL: app.url, CLEARUN_KEY: KEY } }, () => done())
    })
    const work = [...Array.from({ length: 20 }, (_, i) => () => use(correct[i % correct.length]!)), ...Array.from({ length: 6 }, (_, i) => () => use(failing[i % failing.length]!, ['--fault', 'loop']))]
    await Promise.all(Array.from({ length: 4 }, async () => { for (let next; (next = work.shift()); ) await next() }))

    await ok('PUT', '/api/alert-rules', { agent: 'shop-support', metric: 'success', bound: 90, minutes: 60 })
    let problems: Problem[] = []
    for (let i = 0; i < 50 && problems[0]?.runs !== 6; i++) {
      await sleep(200)
      await app.worker.round()
      problems = await ok('GET', '/api/problems')
    }
    assert.deepEqual(problems.map((p) => [p.title, p.runs, p.state]), [['find_order is called again and again', 6, 'open']])
    const { alerts } = (await ok('GET', '/api/alerts')) as { alerts: Alert[] }
    assert.deepEqual(alerts.map((a) => a.sentence), ['Success of shop-support is below 90% in the last hour: 77% of 26 runs'])

    const path = `/api/problems/${problems[0]!.id}`
    const read = (): Promise<ProblemDetail> => ok('GET', path)
    assert.equal((await read()).step?.name, 'find_order')
    const retest = async () => {
      await ok('POST', `${path}/retest`, {})
      for (let i = 0; i < 600; i++) {
        const found = await read()
        if (found.retests[0]!.status === 'done') return found
        await sleep(50)
      }
      throw new Error('the retest did not finish')
    }
    await reach(' --fault loop')
    const still = await retest()
    assert.deepEqual([still.state, still.retests[0]!.failed, still.retests[0]!.total], ['open', 6, 6])
    await reach()
    const fixed = await retest()
    assert.deepEqual([fixed.state, fixed.retests[0]!.passed, fixed.retests[0]!.proven], ['fixed', 6, true])
    assert.equal(fixed.runs, 6, 'tests are not counted as real runs')
  })
}
