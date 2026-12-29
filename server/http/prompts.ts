import type { DatabaseSync } from 'node:sqlite'
import { NAME, NAME_RULE } from '../prompts/text.ts'
import { fetchPrompt, getPrompt, hidePrompt, listPrompts, promptNumbers, savePrompt, setLive, undoLive } from '../store/prompts.ts'
import { HttpError, readJson } from './body.ts'
import { found, number, text, type Route } from './route.ts'

export interface PromptDeps {
  db: DatabaseSync
}

export function promptRoutes({ db }: PromptDeps): Route[] {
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
    { method: 'POST', path: /^\/api\/prompts\/([^/]+)\/undo$/, pageOnly: true, handle: ({ params }) => undoLive(db, existing(params[0]!)) },
    {
      method: 'PUT', path: /^\/api\/prompts\/([^/]+)\/hidden$/, pageOnly: true,
      handle: async ({ req, params }) => {
        const { hidden } = ((await readJson(req)) ?? {}) as { hidden?: unknown }
        if (typeof hidden !== 'boolean') throw new HttpError(400, 'Send hidden: true or false.')
        return hidePrompt(db, existing(params[0]!), hidden)
      },
    },
  ]
}
