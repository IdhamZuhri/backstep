import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import packageInfo from '../../package.json' with { type: 'json' }
import { newKey, saveKey } from '../config.ts'
import { createLocalAi, type LocalAi } from '../local-ai/ollama.ts'
import { InputError, parseNative } from '../ingest/native.ts'
import { readOtlpJson, spansToBatch, type OtlpSpan } from '../ingest/otlp.ts'
import { readOtlpProtobuf } from '../ingest/protobuf.ts'
import { compareRuns, getConversation, getRun, listAgents, listRuns, type RunFilter } from '../store/read.ts'
import { overview } from '../store/dashboard.ts'
import { listResults, readRating } from '../store/evals.ts'
import { backupTo } from '../store/db.ts'
import { checkDays, countOldRuns, deleteOldRuns, readJudgeModel, readKeepDays, readPrices, saveJudgeModel, saveKeepDays, savePrices } from '../store/settings.ts'
import { readHide, saveHide } from '../store/hide.ts'
import { deleteRuns, exportRuns, importRuns } from '../store/transfer.ts'
import { saveBatch } from '../store/write.ts'
import { createAsker } from '../runner/ask.ts'
import { createRunner, type Runner } from '../runner/experiment.ts'
import { createAttacker, type Attacker } from '../security/runner.ts'
import { HttpError, readBody, readJson } from './body.ts'
import { evalRoutes } from './evals.ts'
import { promptRoutes } from './prompts.ts'
import { problemsOf } from '../store/problems.ts'
import { createWorker, type Worker } from '../insights/worker.ts'
import { insightRoutes } from './insights.ts'
import { securityRoutes } from './security.ts'
import { choice, fileTime, found, number, text, type Route } from './route.ts'
import { serveFile } from './static.ts'

export interface AppDeps {
  db: DatabaseSync
  /** Read on every request, so changing it takes effect at once. */
  key: string
  port: number
  /** Where the key and backups are saved. */
  dataDir?: string
  webDir?: string
  ai?: LocalAi
  traceWaitMs?: number
}

/** `stopTests` ends every agent that was started for a test. `worker` looks at new runs once it is started. */
export type App = Server & { stopTests: () => Promise<void>; worker: Worker }

const localNames = new Set(['127.0.0.1', 'localhost', '[::1]'])

const hash = (text: string) => createHash('sha256').update(text).digest()

function hasKey(req: IncomingMessage, key: string): boolean {
  const given = /^Bearer (.+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? ''
  return timingSafeEqual(hash(given), hash(key))
}

/** Stops other websites from reaching this server through the user's browser. */
function checkCaller(req: IncomingMessage, isApi: boolean): void {
  const host = req.headers.host ?? ''
  if (!localNames.has(host.replace(/:\d+$/, ''))) throw new HttpError(403, 'Open Clearun using 127.0.0.1 or localhost.')
  const { origin } = req.headers
  if (origin !== undefined && origin !== `http://${host}`) throw new HttpError(403, 'Requests from other websites are not allowed.')
  const site = req.headers['sec-fetch-site']
  if (isApi && site !== undefined && site !== 'same-origin' && site !== 'none') {
    throw new HttpError(403, 'Requests from other websites are not allowed.')
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(text)
}

/** Leaves out missing values, so optional fields stay absent. */
const present = <T extends object>(values: T) =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> }

const readFilter = (q: URLSearchParams): RunFilter => present({
  agent: text(q, 'agent'), version: text(q, 'version'), tag: text(q, 'tag'), conversation: text(q, 'conversation'), q: text(q, 'q'),
  prompt: text(q, 'prompt'), source: choice(q, 'source', ['live', 'test', 'attack'] as const),
  failed_check: text(q, 'failed_check'), review: choice(q, 'review', ['unrated', 'unsure', 'failed'] as const),
  status: choice(q, 'status', ['running', 'ok', 'error', 'interrupted'] as const), sort: choice(q, 'sort', ['newest', 'slowest', 'costliest'] as const),
  from_us: number(q, 'from_us'), to_us: number(q, 'to_us'), min_ms: number(q, 'min_ms'), min_cost: number(q, 'min_cost'),
  cursor: text(q, 'cursor'), limit: number(q, 'limit'),
})

const MAX_IMPORT = 200_000_000

function routes(deps: AppDeps, ai: LocalAi, runner: Runner, attacker: Attacker): Route[] {
  const { db } = deps
  const dataDir = () => {
    if (deps.dataDir === undefined) throw new HttpError(400, 'Clearun was started without a data folder.')
    return deps.dataDir
  }
  const settings = () => ({ prices: readPrices(db), keep_days: readKeepDays(db), judge_model: readJudgeModel(db), hide: readHide(db) })


  function saveSpans(spans: OtlpSpan[]) {
    const { batch, rejected } = parseNative(spansToBatch(spans))
    saveBatch(db, batch)
    const steps = rejected.filter((r) => r.kind === 'step')
    return steps.length ? { partialSuccess: { rejectedSpans: String(steps.length), errorMessage: steps[0]!.reason } } : {}
  }

  return [
    ...evalRoutes({ db, ai, runner }),
    ...promptRoutes({ db, ai }),
    ...securityRoutes({ db, attacker }),
    ...insightRoutes({ db, ai, runner }),
    { method: 'GET', path: /^\/api\/health$/, handle: () => ({ ok: true, version: packageInfo.version }) },
    {
      method: 'POST', path: /^\/api\/ingest$/, needsKey: true,
      handle: async ({ req }) => {
        const { batch, rejected } = parseNative(await readJson(req))
        saveBatch(db, batch)
        return { accepted: batch.runs.length + batch.steps.length, rejected }
      },
    },
    {
      method: 'POST', path: /^\/v1\/traces$/, needsKey: true,
      handle: async ({ req, res }) => {
        const type = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase()
        if (type === 'application/x-protobuf') {
          saveSpans(readOtlpProtobuf(await readBody(req)))
          res.writeHead(200, { 'content-type': type }).end() // an empty message means success
          return undefined
        }
        if (type !== 'application/json') throw new HttpError(415, 'Send application/json or application/x-protobuf.')
        return saveSpans(readOtlpJson(await readJson(req)))
      },
    },
    {
      method: 'GET', path: /^\/api\/runs\/([^/]+)$/,
      handle: ({ params }) => ({ ...found(getRun(db, params[0]!), 'Run'), results: listResults(db, params[0]!), rating: readRating(db, params[0]!), problems: problemsOf(db, params[0]!) }),
    },
    { method: 'GET', path: /^\/api\/runs$/, handle: ({ query }) => listRuns(db, readFilter(query)) },
    { method: 'DELETE', path: /^\/api\/runs$/, changes: true, handle: async ({ req }) => ({ deleted: deleteRuns(db, await readJson(req)) }) },
    { method: 'GET', path: /^\/api\/agents$/, handle: () => listAgents(db) },
    {
      method: 'GET', path: /^\/api\/overview$/,
      handle: ({ query }) => {
        const range = { from_us: number(query, 'from_us') ?? 0, to_us: number(query, 'to_us') ?? Date.now() * 1000 }
        return overview(db, { ...range, ...present({ agent: text(query, 'agent'), version: text(query, 'version') }) })
      },
    },
    {
      method: 'GET', path: /^\/api\/conversations\/([^/]+)$/,
      handle: ({ params, query }) => found(getConversation(db, params[0]!, text(query, 'agent')), 'Conversation'),
    },
    {
      method: 'GET', path: /^\/api\/compare$/,
      handle: ({ query }) => found(compareRuns(db, text(query, 'a') ?? '', text(query, 'b') ?? ''), 'Run'),
    },
    {
      method: 'GET', path: /^\/api\/export$/,
      handle: ({ res, query }) => {
        const name = `clearun-${fileTime()}.json`
        res.setHeader('content-disposition', `attachment; filename="${name}"`)
        return exportRuns(db, (text(query, 'ids') ?? '').split(','))
      },
    },
    {
      // The same as above for any number of runs, because an address can hold only a few hundred ids.
      method: 'POST', path: /^\/api\/export$/,
      handle: async ({ req }) => {
        const { ids } = ((await readJson(req)) ?? {}) as { ids?: unknown }
        if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) throw new HttpError(400, 'Send a list named ids.')
        return exportRuns(db, ids)
      },
    },
    { method: 'POST', path: /^\/api\/import$/, changes: true, handle: async ({ req }) => importRuns(db, await readJson(req, MAX_IMPORT)) },
    {
      method: 'GET', path: /^\/api\/settings$/,
      handle: ({ req }) => ({ url: `http://${req.headers.host!.replace(/^localhost/, '127.0.0.1')}`, key: deps.key, version: packageInfo.version, data_dir: deps.dataDir ?? null, ...settings() }),
    },
    {
      method: 'PUT', path: /^\/api\/settings$/, changes: true,
      handle: async ({ req }) => {
        const body = (await readJson(req) ?? {}) as { prices?: unknown; keep_days?: unknown; judge_model?: unknown; hide?: unknown }
        if ([body.prices, body.keep_days, body.judge_model, body.hide].every((value) => value === undefined)) throw new HttpError(400, 'Send prices, keep_days, judge_model or hide.')
        if (body.keep_days !== undefined && body.keep_days !== null) checkDays(body.keep_days)
        if (body.hide !== undefined) {
          // An agent has the key too, and must not be able to turn hiding off.
          if (req.headers.origin === undefined) throw new HttpError(403, 'Change this on the pages of Clearun.')
          saveHide(db, body.hide)
        }
        if (body.judge_model !== undefined) saveJudgeModel(db, body.judge_model)
        const filled = body.prices === undefined ? 0 : savePrices(db, body)
        if (body.keep_days === undefined) return { ...settings(), filled, deleted: 0 }
        saveKeepDays(db, body.keep_days)
        return { ...settings(), filled, deleted: deleteOldRuns(db) }
      },
    },
    {
      method: 'GET', path: /^\/api\/settings\/old-runs$/,
      handle: ({ query }) => ({ count: countOldRuns(db, checkDays(number(query, 'days'))) }),
    },
    {
      method: 'POST', path: /^\/api\/settings\/key$/, changes: true,
      handle: () => {
        const key = newKey()
        saveKey(dataDir(), key) // saved first, so a failure leaves the old key working
        deps.key = key
        return { key }
      },
    },
    {
      method: 'POST', path: /^\/api\/backup$/, changes: true,
      handle: () => {
        const folder = join(dataDir(), 'backups')
        mkdirSync(folder, { recursive: true })
        const path = join(folder, `clearun-${fileTime()}.db`)
        backupTo(db, path)
        return { path, bytes: statSync(path).size }
      },
    },
  ]
}

export function createApp(deps: AppDeps): App {
  const { db } = deps
  const ai = deps.ai ?? createLocalAi({ url: process.env.OLLAMA_URL ?? 'http://127.0.0.1:11434', model: () => readJudgeModel(db) })
  const asker = createAsker({ db, key: () => deps.key, url: () => `http://127.0.0.1:${(server.address() as AddressInfo).port}` })
  const runner = createRunner({ db, ai, asker, traceWaitMs: deps.traceWaitMs })
  const attacker = createAttacker({ db, asker, traceWaitMs: deps.traceWaitMs })
  const table = routes(deps, ai, runner, attacker)
  const webDir = deps.webDir ?? join(resolve(import.meta.dirname, '../..'), 'web', 'dist')

  async function answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const [pathname = '/', search = ''] = (req.url ?? '/').split('?', 2)
    const isApi = pathname.startsWith('/api/') || pathname.startsWith('/v1/')
    checkCaller(req, isApi)

    if (!isApi) {
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'This address only supports GET.')
      return serveFile(res, webDir, pathname)
    }

    const matches = table.filter((route) => route.path.test(pathname))
    if (!matches.length) throw new HttpError(404, 'This address does not exist.')
    const route = matches.find((r) => r.method === req.method)
    if (!route) throw new HttpError(405, `This address only supports ${matches.map((r) => r.method).join(', ')}.`)
    if (route.needsKey && !hasKey(req, deps.key)) throw new HttpError(401, 'The Clearun key is missing or wrong.')
    if (route.pageOnly && req.headers.origin === undefined) throw new HttpError(403, 'Change this on the pages of Clearun.')
    // Browsers always say which page sends a change, and checkCaller has already refused other pages.
    if (route.changes && req.headers.origin === undefined && !hasKey(req, deps.key)) throw new HttpError(403, 'Changes need the Clearun key.')

    let params: string[]
    try {
      params = route.path.exec(pathname)!.slice(1).map(decodeURIComponent)
    } catch {
      throw new HttpError(400, 'The address is not valid.')
    }
    const result = await route.handle({ req, res, params, query: new URLSearchParams(search) })
    if (result !== undefined) sendJson(res, 200, result)
  }

  const server = createServer((req, res) => {
    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('referrer-policy', 'no-referrer')
    answer(req, res).catch((error: unknown) => {
      const known = error instanceof HttpError ? error : error instanceof InputError ? new HttpError(400, error.message) : null
      if (!known) console.error(error)
      if (res.headersSent) return void res.destroy()
      if (!req.complete) {
        // The rest of the request is not wanted. Read and drop it so the answer still arrives.
        res.setHeader('connection', 'close')
        req.resume()
      }
      sendJson(res, known?.status ?? 500, { error: known?.message ?? 'Something went wrong. See the Clearun window for details.' })
    })
  })
  return Object.assign(server, { worker: createWorker({ db, ai }), stopTests: async () => void (await Promise.all([runner.stopAll(), attacker.stopAll()])) })
}
