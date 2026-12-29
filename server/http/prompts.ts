import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { LocalAiError, type LocalAi } from '../local-ai/ollama.ts'
import { fill, NAME, NAME_RULE, variablesOf } from '../prompts/text.ts'
import { fetchPrompt, getPrompt, hidePrompt, listPrompts, promptNumbers, savePrompt, setLive, undoLive } from '../store/prompts.ts'
import { HttpError, readJson } from './body.ts'
import { found, number, text, type Route } from './route.ts'

const SAMPLE = resolve(import.meta.dirname, '../../examples/shop-agent/prompts.json')

export interface PromptDeps {
  db: DatabaseSync
  ai: LocalAi
}

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''

/** A problem with the local AI is not a mistake in the request, and its message is meant for the user. */
const fromAi = <T>(work: Promise<T>): Promise<T> => work.catch((error: unknown) => {
  throw error instanceof LocalAiError ? new HttpError(503, error.message) : error
})

export function promptRoutes({ db, ai }: PromptDeps): Route[] {
  const existing = (name: string) => found(getPrompt(db, name), 'Prompt').name

  return [
    {
      // For agents. Outside /api/prompts/, so it can never clash with the name of a prompt.
      method: 'GET', path: /^\/api\/agent\/prompt$/, needsKey: true,
      handle: ({ query }) => {
        const name = text(query, 'name') ?? ''
        if (!NAME.test(name)) throw new HttpError(400, NAME_RULE)
        const version = number(query, 'version')
        const prompt = fetchPrompt(db, name, version)
        if (prompt) return prompt
        if (!getPrompt(db, name)) throw new HttpError(404, `There is no prompt called ${name}.`)
        throw new HttpError(404, version === undefined ? `${name} has no live version yet.` : `There is no ${name}@${version}.`)
      },
    },
    { method: 'GET', path: /^\/api\/prompts$/, handle: ({ query }) => listPrompts(db, query.has('hidden')) },
    { method: 'PUT', path: /^\/api\/prompts$/, pageOnly: true, handle: async ({ req }) => savePrompt(db, await readJson(req)) },
    { method: 'GET', path: /^\/api\/prompts\/([^/]+)$/, handle: ({ params }) => ({ ...found(getPrompt(db, params[0]!), 'Prompt'), numbers: promptNumbers(db, params[0]!) }) },
    {
      method: 'PUT', path: /^\/api\/prompts\/([^/]+)\/live$/, pageOnly: true,
      handle: async ({ req, params }) => {
        const { version } = ((await readJson(req)) ?? {}) as { version?: unknown }
        if (version !== null && (typeof version !== 'number' || !Number.isInteger(version))) throw new HttpError(400, 'Send the number of a version, or null.')
        return setLive(db, existing(params[0]!), version)
      },
    },
    {
      method: 'POST', path: /^\/api\/prompts\/([^/]+)\/undo$/, pageOnly: true,
      handle: async ({ req, params }) => {
        const { live } = ((await readJson(req)) ?? {}) as { live?: unknown }
        if (live !== undefined && live !== null && typeof live !== 'number') throw new HttpError(400, 'Send the version that is live now.')
        return undoLive(db, existing(params[0]!), live)
      },
    },
    {
      method: 'PUT', path: /^\/api\/prompts\/([^/]+)\/hidden$/, pageOnly: true,
      handle: async ({ req, params }) => {
        const { hidden } = ((await readJson(req)) ?? {}) as { hidden?: unknown }
        if (typeof hidden !== 'boolean') throw new HttpError(400, 'Send hidden: true or false.')
        return hidePrompt(db, existing(params[0]!), hidden)
      },
    },
    {
      method: 'POST', path: /^\/api\/sample\/prompts$/, pageOnly: true,
      handle: () => {
        const { prompts } = JSON.parse(readFileSync(SAMPLE, 'utf8')) as { prompts: { name: string; live: number; versions: { text: string; note: string }[] }[] }
        const missing = prompts.filter((p) => !getPrompt(db, p.name))
        for (const { name, live, versions } of missing) {
          for (const version of versions) savePrompt(db, { name, ...version })
          setLive(db, name, live)
        }
        return { added: missing.length }
      },
    },
    { method: 'GET', path: /^\/api\/models$/, handle: () => fromAi(ai.models()) },
    {
      method: 'POST', path: /^\/api\/playground$/, changes: true,
      handle: async ({ req, res }) => {
        const { model, text, variables, message, temperature = 0, max_tokens: most = 500 } = ((await readJson(req)) ?? {}) as Record<string, unknown>
        if (!isText(model)) throw new HttpError(400, 'Choose a model.')
        if (!isText(text)) throw new HttpError(400, 'Write the text of the prompt.')
        if (!isText(message)) throw new HttpError(400, 'Write a question.')
        if (typeof variables !== 'object' || variables === null || !Object.values(variables).every((v) => typeof v === 'string')) throw new HttpError(400, 'Each variable needs a text.')
        if (typeof temperature !== 'number' || !(temperature >= 0 && temperature <= 2)) throw new HttpError(400, 'The temperature must be from 0 to 2.')
        if (typeof most !== 'number' || !Number.isInteger(most) || most < 1 || most > 2000) throw new HttpError(400, 'The longest answer must be from 1 to 2000 tokens.')
        const missing = variablesOf(text).filter((name) => !Object.hasOwn(variables, name))
        if (missing.length) throw new HttpError(400, `Give a value for ${missing.join(', ')}.`)

        const stop = new AbortController()
        res.once('close', () => stop.abort()) // the page was left, or Stop was pressed
        return fromAi(ai.chat({ model, system: fill(text, variables as Record<string, string>), user: message, temperature, maxTokens: most }, stop.signal))
      },
    },
  ]
}
