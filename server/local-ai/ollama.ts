/** A problem with the local AI, written so it can be shown to the user. */
export class LocalAiError extends Error {}

export interface AiRequest {
  /** Waits until nobody else needs the local AI. */
  background?: boolean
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

export interface ChatRequest {
  model: string
  system: string
  user: string
  temperature: number
  maxTokens: number
}

export interface ChatReply {
  text: string
  ms: number
  tokens_in: number | null
  tokens_out: number | null
  /** The model was not finished when it reached maxTokens. */
  cut: boolean
}

export interface LocalAi {
  ask<T>(request: AiRequest, signal?: AbortSignal): Promise<T>
  /** An answer in the model's own words. */
  chat(request: ChatRequest, signal?: AbortSignal): Promise<ChatReply>
  /** The installed models that can write an answer. */
  models(): Promise<string[]>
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
const TOO_LONG = 'This text is too long for the local AI to read.'
const STOPPED = 'Stopped.'
const OFF = 'Ollama is not running.'

interface Answer {
  error?: string
  message?: { content?: string }
  prompt_eval_count?: number
  eval_count?: number
  done_reason?: string
}

export function createLocalAi({ url, model, firstMs = 120_000, laterMs = 60_000 }: Options): LocalAi {
  const soon: (() => Promise<void>)[] = []
  const later: (() => Promise<void>)[] = []
  let busy = false
  let waiting = 0
  let warm = { model: '', until: 0 }

  async function send(name: string, system: string, user: string, more: { format?: object; options: { temperature: number; num_predict: number } }, signal?: AbortSignal): Promise<Answer> {
    const time = AbortSignal.timeout(warm.model === name && Date.now() < warm.until ? laterMs : firstMs)
    let reply: Response
    let body: Answer
    try {
      reply = await fetch(`${url}/api/chat`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: signal ? AbortSignal.any([time, signal]) : time,
        body: JSON.stringify({
          model: name, stream: false, think: false, keep_alive: '10m', format: more.format, options: { temperature: more.options.temperature, num_ctx: CONTEXT, num_predict: more.options.num_predict },
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        }),
      })
      body = (await reply.json()) as Answer
    } catch {
      if (signal?.aborted) throw new LocalAiError(STOPPED)
      if (time.aborted) throw new LocalAiError('The local AI took too long to answer.')
      throw new LocalAiError(OFF)
    }
    if (reply.status === 404) throw new LocalAiError(`The model ${name} is not installed. Get it with: ollama pull ${name}`)
    if (!reply.ok) throw new LocalAiError(`Ollama could not answer: ${String(body.error ?? reply.status).slice(0, 300)}`)
    warm = { model: name, until: Date.now() + KEEP_MS }
    // Ollama leaves out the start of a long text without saying so.
    if ((body.prompt_eval_count ?? 0) + more.options.num_predict > CONTEXT) throw new LocalAiError(TOO_LONG)
    return body
  }

  async function next(): Promise<void> {
    if (busy) return
    busy = true
    for (let job; (job = soon.shift() ?? later.shift()); ) await job()
    busy = false
  }

  /** One at a time, because the graphics card has room for one job. Someone who stops waiting is free at once. */
  async function inTurn<T>(letters: number, work: () => Promise<T>, signal?: AbortSignal, background = false): Promise<T> {
    if (letters > MAX_LETTERS) throw new LocalAiError(TOO_LONG)
    waiting++
    const mine = new Promise<T>((done, fail) => (background ? later : soon).push(async () => {
      if (signal?.aborted) return fail(new LocalAiError(STOPPED))
      await work().then(done, fail)
    }))
    void next()
    let leave = () => {}
    const stopped = new Promise<never>((_, reject) => (leave = () => reject(new LocalAiError(STOPPED))))
    signal?.addEventListener('abort', leave)
    try {
      return await Promise.race([mine, stopped])
    } finally {
      signal?.removeEventListener('abort', leave)
      waiting--
    }
  }

  return {
    ask: <T>({ system, user, schema, maxTokens = 300, background }: AiRequest, signal?: AbortSignal) => inTurn(system.length + user.length, async () => {
      const body = await send(model(), system, user, { format: schema, options: { temperature: 0, num_predict: maxTokens } }, signal)
      try {
        return JSON.parse(body.message?.content ?? '') as T
      } catch {
        throw new LocalAiError('The answer of the local AI could not be read.')
      }
    }, signal, background),
    chat: ({ model: name, system, user, temperature, maxTokens }, signal) => inTurn(system.length + user.length, async () => {
      const start = performance.now()
      const body = await send(name, system, user, { options: { temperature, num_predict: maxTokens } }, signal)
      return {
        text: body.message?.content ?? '', ms: Math.round(performance.now() - start), tokens_in: body.prompt_eval_count ?? null, tokens_out: body.eval_count ?? null,
        cut: body.done_reason === 'length',
      }
    }, signal),
    async models() {
      const ask = async <T>(path: string, body?: object) => {
        const reply = await fetch(url + path, { signal: AbortSignal.timeout(5000), ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) })
        return (await reply.json()) as T
      }
      try {
        const { models } = await ask<{ models: { name: string }[] }>('/api/tags')
        const abilities = await Promise.all(models.map(({ name }) => ask<{ capabilities?: string[] }>('/api/show', { model: name })))
        return models.map((m) => m.name).filter((_, i) => abilities[i]!.capabilities?.includes('completion') ?? true)
      } catch {
        throw new LocalAiError(OFF)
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
