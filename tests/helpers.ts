import { request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createApp, type AppDeps } from '../server/http/app.ts'
import { openDb } from '../server/store/db.ts'

export const KEY = 'test-key-'.padEnd(43, 'x')

export async function startApp(over: Partial<AppDeps> = {}) {
  const db = over.db ?? openDb(':memory:')
  const app = createApp({ db, key: KEY, port: 0, ...over })
  await new Promise<void>((done) => app.listen(over.port ?? 0, '127.0.0.1', done))
  const { port } = app.address() as AddressInfo
  return {
    db, port, stopTests: app.stopTests, worker: app.worker, url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((done) => { app.close(() => done()); app.closeAllConnections() }),
  }
}

export interface Reply { status: number; headers: Record<string, unknown>; text: string }

/** Unlike fetch, this sends the path, Host and Origin exactly as given. */
export function send(port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string | Uint8Array): Promise<Reply> {
  // Node does not add a length to DELETE requests by itself.
  if (body !== undefined) headers = { 'content-length': String(Buffer.byteLength(body)), ...headers }
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers, agent: false }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, text: Buffer.concat(chunks).toString() }))
    })
    req.on('error', reject)
    req.end(body)
  })
}
