import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { join, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import packageInfo from '../../package.json' with { type: 'json' }
import { InputError, parseNative } from '../ingest/native.ts'
import { readOtlpJson, spansToBatch, type OtlpSpan } from '../ingest/otlp.ts'
import { readOtlpProtobuf } from '../ingest/protobuf.ts'
import { getRun } from '../store/read.ts'
import { saveBatch } from '../store/write.ts'
import { HttpError, readBody, readJson } from './body.ts'
import { serveFile } from './static.ts'

export interface AppDeps {
  db: DatabaseSync
  /** Read on every request, so changing it takes effect at once. */
  key: string
  port: number
  webDir?: string
}

interface Call {
  req: IncomingMessage
  res: ServerResponse
  params: string[]
  query: URLSearchParams
}

interface Route {
  method: string
  path: RegExp
  needsKey?: boolean
  /** The result is sent as JSON. Return undefined after answering directly. */
  handle: (call: Call) => unknown
}

const localNames = new Set(['127.0.0.1', 'localhost', '[::1]'])

const hash = (text: string) => createHash('sha256').update(text).digest()

function hasKey(req: IncomingMessage, key: string): boolean {
  const given = /^Bearer (.+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? ''
  return timingSafeEqual(hash(given), hash(key))
}

/** Stops other websites from reaching this server through the user's browser. */
function checkCaller(req: IncomingMessage, isApi: boolean): void {
  const host = req.headers.host ?? ''
  if (!localNames.has(host.replace(/:\d+$/, ''))) throw new HttpError(403, 'Open Backstep using 127.0.0.1 or localhost.')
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

function routes(deps: AppDeps): Route[] {
  const { db } = deps

  function saveSpans(spans: OtlpSpan[]) {
    const { batch, rejected } = parseNative(spansToBatch(spans))
    saveBatch(db, batch)
    const steps = rejected.filter((r) => r.kind === 'step')
    return steps.length ? { partialSuccess: { rejectedSpans: String(steps.length), errorMessage: steps[0]!.reason } } : {}
  }

  return [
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
      handle: ({ params }) => {
        const found = getRun(db, params[0]!)
        if (!found) throw new HttpError(404, 'Run not found.')
        return found
      },
    },
  ]
}

export function createApp(deps: AppDeps): Server {
  const table = routes(deps)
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
    if (route.needsKey && !hasKey(req, deps.key)) throw new HttpError(401, 'The Backstep key is missing or wrong.')

    let params: string[]
    try {
      params = route.path.exec(pathname)!.slice(1).map(decodeURIComponent)
    } catch {
      throw new HttpError(400, 'The address is not valid.')
    }
    const result = await route.handle({ req, res, params, query: new URLSearchParams(search) })
    if (result !== undefined) sendJson(res, 200, result)
  }

  return createServer((req, res) => {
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
      sendJson(res, known?.status ?? 500, { error: known?.message ?? 'Something went wrong. See the Backstep window for details.' })
    })
  })
}
