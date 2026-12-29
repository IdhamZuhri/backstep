/** A problem with the local AI, written so it can be shown to the user. */
export class LocalAiError extends Error {}

export interface AiRequest {
  system: string
  user: string
  /** The JSON shape the answer must have. */
  schema: object
  maxTokens?: number
}

export interface AiState {
  running: boolean
  model: string
  hasModel: boolean
  /** Already in memory, so the next answer comes quickly. */
  loaded: boolean
  waiting: number
}

export interface LocalAi {
  ask<T>(request: AiRequest, signal?: AbortSignal): Promise<T>
  state(): Promise<AiState>
}

interface Options {
  url: string
  model: () => string
  /** How long the first answer may take, because the model may have to load. */
  firstMs?: number
  laterMs?: number
}

const CONTEXT = 8192
const MAX_LETTERS = 20_000
const KEEP_MS = 9 * 60_000
const TOO_LONG = 'This run is too long for the local AI to read.'

export function createLocalAi({ url, model, firstMs = 120_000, laterMs = 60_000 }: Options): LocalAi {
  let last: Promise<unknown> = Promise.resolve()
  let waiting = 0
  let warmUntil = 0

  async function send<T>({ system, user, schema, maxTokens = 300 }: AiRequest, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) throw new LocalAiError('Stopped.')
    const name = model()
    const time = AbortSignal.timeout(Date.now() < warmUntil ? laterMs : firstMs)
    let reply: Response
    let body: { error?: string; message?: { content?: string }; prompt_eval_count?: number }
    try {
      reply = await fetch(`${url}/api/chat`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: signal ? AbortSignal.any([time, signal]) : time,
        body: JSON.stringify({
          model: name, stream: false, think: false, keep_alive: '10m', format: schema, options: { temperature: 0, num_ctx: CONTEXT, num_predict: maxTokens },
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        }),
      })
      body = (await reply.json()) as typeof body
    } catch {
      if (signal?.aborted) throw new LocalAiError('Stopped.')
      if (time.aborted) throw new LocalAiError('The local AI took too long to answer.')
      throw new LocalAiError('Ollama is not running.')
    }
    if (reply.status === 404) throw new LocalAiError(`The model ${name} is not installed. Get it with: ollama pull ${name}`)
    if (!reply.ok) throw new LocalAiError(`Ollama could not answer: ${String(body.error ?? reply.status).slice(0, 300)}`)
    warmUntil = Date.now() + KEEP_MS
    // Ollama leaves out the start of a long text without saying so.
    if ((body.prompt_eval_count ?? 0) + maxTokens > CONTEXT) throw new LocalAiError(TOO_LONG)
    try {
      return JSON.parse(body.message?.content ?? '') as T
    } catch {
      throw new LocalAiError('The answer of the local AI could not be read.')
    }
  }

  return {
    async ask<T>(request: AiRequest, signal?: AbortSignal): Promise<T> {
      if (request.system.length + request.user.length > MAX_LETTERS) throw new LocalAiError(TOO_LONG)
      waiting++
      // One at a time, because the graphics card has room for one job.
      const mine = last.then(() => send<T>(request, signal))
      last = mine.catch(() => {})
      try {
        return await mine
      } finally {
        waiting--
      }
    },
    async state() {
      const name = model()
      const names = async (path: string) => {
        const reply = await fetch(url + path, { signal: AbortSignal.timeout(2000) })
        return ((await reply.json()) as { models: { name: string }[] }).models.map((m) => m.name)
      }
      const has = (list: string[]) => list.includes(name) || list.includes(`${name}:latest`)
      try {
        const [installed, loaded] = await Promise.all([names('/api/tags'), names('/api/ps')])
        return { running: true, model: name, hasModel: has(installed), loaded: has(loaded), waiting }
      } catch {
        return { running: false, model: name, hasModel: false, loaded: false, waiting }
      }
    },
  }
}
