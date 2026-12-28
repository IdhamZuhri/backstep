import type { IncomingMessage } from 'node:http'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'

export const MAX_BODY = 20_000_000

/** An error whose message is safe to send to the caller. */
export class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const unzip = promisify(gunzip)
const tooLarge = (max: number) => new HttpError(413, `The request is larger than ${max / 1_000_000} MB.`)

export async function readBody(req: IncomingMessage, max = MAX_BODY): Promise<Buffer> {
  const encoding = req.headers['content-encoding'] ?? 'identity'
  const chunks: Buffer[] = []
  let size = 0
  // Read to the end even when it is too large, otherwise the caller sees a broken connection instead of the reason.
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size <= max) chunks.push(chunk)
    else chunks.length = 0
    if (size > max * 5) break
  }
  if (size > max) throw tooLarge(max)
  const body = Buffer.concat(chunks)

  if (encoding === 'identity') return body
  if (encoding !== 'gzip') throw new HttpError(415, 'Only gzip compression is supported.')
  try {
    return await unzip(body, { maxOutputLength: max })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw tooLarge(max)
    throw new HttpError(400, 'The gzip data is damaged.')
  }
}

export async function readJson(req: IncomingMessage, max = MAX_BODY): Promise<unknown> {
  const body = await readBody(req, max)
  try {
    return JSON.parse(body.toString('utf8'))
  } catch {
    throw new HttpError(400, 'The request is not valid JSON.')
  }
}
