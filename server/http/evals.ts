import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { checkRun, judgeRun } from '../checks/run.ts'
import { readRule } from '../checks/types.ts'
import type { LocalAi } from '../local-ai/ollama.ts'
import {
  addExampleFromRun, archiveCheck, deleteExperiment, deleteTarget, deleteTestSet, exportTestSet, getCheck, getExperiment, getTarget, getTestSet, importTestSet, judgeAccuracy, listChecks, listExperiments, listTestSets, listTools,
  readRating, saveCheck, saveRating, saveTarget, saveTestSet, setAgreement, type TestSetIn,
} from '../store/evals.ts'
import type { ExperimentIn, Runner } from '../runner/experiment.ts'
import { transaction } from '../store/db.ts'
import { compareExperiments } from '../runner/score.ts'
import { HttpError, readJson } from './body.ts'
import { fileTime, found, text, type Route } from './route.ts'

export interface EvalDeps {
  db: DatabaseSync
  ai: LocalAi
  runner: Runner
}

const ROOT = resolve(import.meta.dirname, '../..')
type Fields = Record<string, unknown>
const readFields = async (req: Parameters<typeof readJson>[0]): Promise<Fields> => {
  const body = await readJson(req)
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new HttpError(400, 'Send an object.')
  return body as Fields
}
function ids(body: Fields, name: string): string[] {
  const list = body[name]
  if (!Array.isArray(list) || !list.length || !list.every((id) => typeof id === 'string')) throw new HttpError(400, `Send a list named ${name}.`)
  return [...new Set(list as string[])]
}

export function evalRoutes({ db, ai, runner }: EvalDeps): Route[] {
  let checking: { done: number; total: number } | null = null
  let jobs: Promise<void> = Promise.resolve()

  /** Judges runs one after another in the background. */
  function startChecks(runIds: string[], checkIds: string[]): number {
    const checks = checkIds.map((id) => found(getCheck(db, id), 'Check'))
    const runs = runIds.filter((id) => getRunExists(id))
    if (!runs.length) return 0
    checking ??= { done: 0, total: 0 }
    checking.total += runs.length
    jobs = jobs.then(async () => {
      for (const id of runs) {
        try {
          // Your corrected answer is the best expected answer there is.
          await checkRun(db, ai, id, checks, readRating(db, id)?.corrected || null)
        } catch (error) {
          console.error(`Could not check run ${id}.`, error)
        }
        checking!.done++
      }
      if (checking!.done === checking!.total) checking = null
    })
    return runs.length
  }
  const getRunExists = (id: string) => db.prepare('select 1 from runs where id = ?').get(id) !== undefined

  return [
    { method: 'GET', path: /^\/api\/ai$/, handle: async () => ({ ...(await ai.state()), checking }) },
    { method: 'GET', path: /^\/api\/tools$/, handle: ({ query }) => listTools(db, text(query, 'agent')) },

    { method: 'GET', path: /^\/api\/checks$/, handle: () => listChecks(db) },
    { method: 'GET', path: /^\/api\/checks\/accuracy$/, handle: () => judgeAccuracy(db) },
    { method: 'PUT', path: /^\/api\/checks$/, changes: true, handle: async ({ req }) => saveCheck(db, (await readFields(req)) as never) },
    { method: 'DELETE', path: /^\/api\/checks\/([^/]+)$/, changes: true, handle: ({ params }) => ({ deleted: found(archiveCheck(db, params[0]!) || null, 'Check') }) },
    {
      method: 'POST', path: /^\/api\/checks\/try$/, changes: true,
      handle: async ({ req }) => {
        const body = await readFields(req)
        const rule = readRule(body)
        if (typeof rule === 'string') throw new HttpError(400, rule)
        const runId = String(body.run_id)
        const results = await judgeRun(db, ai, runId, [{ id: 'try', version: 1, name: 'try', ...rule }], readRating(db, runId)?.corrected || null)
        return found(results, 'Run')[0]!.outcome
      },
    },
    {
      method: 'POST', path: /^\/api\/runs\/check$/, changes: true,
      handle: async ({ req }) => {
        const body = await readFields(req)
        return { started: startChecks(ids(body, 'run_ids'), ids(body, 'check_ids')) }
      },
    },
    {
      method: 'PUT', path: /^\/api\/runs\/([^/]+)\/rating$/, changes: true,
      handle: async ({ req, params }) => saveRating(db, { ...(await readFields(req)), run_id: params[0]! } as never),
    },
    {
      method: 'PUT', path: /^\/api\/runs\/([^/]+)\/results\/([^/]+)$/, changes: true,
      handle: async ({ req, params }) => {
        setAgreement(db, params[0]!, params[1]!, (await readFields(req)).agree)
        return { saved: true }
      },
    },

    { method: 'GET', path: /^\/api\/test-sets$/, handle: () => listTestSets(db) },
    { method: 'PUT', path: /^\/api\/test-sets$/, changes: true, handle: async ({ req }) => saveTestSet(db, (await readFields(req)) as unknown as TestSetIn) },
    { method: 'POST', path: /^\/api\/test-sets\/import$/, changes: true, handle: async ({ req }) => importTestSet(db, await readJson(req)) },
    { method: 'GET', path: /^\/api\/test-sets\/([^/]+)$/, handle: ({ params }) => found(getTestSet(db, params[0]!), 'Test set') },
    { method: 'DELETE', path: /^\/api\/test-sets\/([^/]+)$/, changes: true, handle: ({ params }) => ({ deleted: found(deleteTestSet(db, params[0]!) || null, 'Test set') }) },
    {
      method: 'POST', path: /^\/api\/test-sets\/([^/]+)\/examples$/, changes: true,
      handle: async ({ req, params }) => {
        const runs = ids(await readFields(req), 'run_ids')
        transaction(db, () => runs.forEach((id) => addExampleFromRun(db, params[0]!, id)))
        return { added: runs.length }
      },
    },
    {
      method: 'GET', path: /^\/api\/test-sets\/([^/]+)\/export$/,
      handle: ({ params, res }) => {
        const file = found(exportTestSet(db, params[0]!), 'Test set')
        res.setHeader('content-disposition', `attachment; filename="clearun-tests-${fileTime()}.json"`)
        return file
      },
    },

    {
      // The sample agent that comes with Clearun, so its command is known and safe.
      method: 'POST', path: /^\/api\/sample$/, changes: true,
      handle: () => {
        const set = importTestSet(db, JSON.parse(readFileSync(join(ROOT, 'examples', 'shop-agent', 'tests.json'), 'utf8')))
        if (!getTarget(db, set.agent)) saveTarget(db, set.agent, { kind: 'command', command: 'node examples/shop-agent/agent.ts', folder: ROOT })
        return { id: set.id }
      },
    },

    { method: 'GET', path: /^\/api\/targets\/([^/]+)$/, handle: ({ params }) => getTarget(db, params[0]!) },
    { method: 'PUT', path: /^\/api\/targets\/([^/]+)$/, changes: true, handle: async ({ req, params }) => saveTarget(db, params[0]!, await readJson(req)) },
    { method: 'DELETE', path: /^\/api\/targets\/([^/]+)$/, changes: true, handle: ({ params }) => ({ deleted: deleteTarget(db, params[0]!) }) },
    {
      method: 'POST', path: /^\/api\/targets\/([^/]+)\/try$/, changes: true,
      handle: async ({ req, params }) => runner.tryTarget(params[0]!, (await readFields(req)).input ?? 'Hello'),
    },

    { method: 'POST', path: /^\/api\/experiments$/, changes: true, handle: async ({ req }) => ({ id: runner.start((await readFields(req)) as unknown as ExperimentIn) }) },
    { method: 'GET', path: /^\/api\/experiments$/, handle: ({ query }) => listExperiments(db, text(query, 'set_id')) },
    {
      method: 'GET', path: /^\/api\/experiments\/([^/]+)\/compare$/,
      handle: ({ params, query }) => {
        const { items: after, ...second } = found(getExperiment(db, params[0]!), 'Experiment')
        const { items: before, ...first } = found(getExperiment(db, text(query, 'before') ?? ''), 'Experiment')
        return { ...compareExperiments(before, after), before: first, after: second }
      },
    },
    { method: 'GET', path: /^\/api\/experiments\/([^/]+)$/, handle: ({ params }) => found(getExperiment(db, params[0]!), 'Experiment') },
    {
      method: 'POST', path: /^\/api\/experiments\/([^/]+)\/stop$/, changes: true,
      handle: async ({ params }) => {
        await runner.stop(params[0]!)
        return { stopped: true }
      },
    },
    {
      method: 'DELETE', path: /^\/api\/experiments\/([^/]+)$/, changes: true,
      handle: async ({ params }) => {
        await runner.stop(params[0]!)
        return { deleted: found(deleteExperiment(db, params[0]!) || null, 'Experiment') }
      },
    },
  ]
}
