import type { DatabaseSync } from 'node:sqlite'
import { countWaiting, deleteLiveCheck, listLiveChecks, saveLiveCheck } from '../store/live.ts'
import { readJson } from './body.ts'
import { found, type Route } from './route.ts'

/** Watching new runs. An agent has the key too, so only the pages can change what is watched. */
export function insightRoutes({ db }: { db: DatabaseSync }): Route[] {
  const live = () => ({ checks: listLiveChecks(db), waiting: countWaiting(db) })
  return [
    { method: 'GET', path: /^\/api\/live-checks$/, handle: live },
    {
      method: 'PUT', path: /^\/api\/live-checks$/, pageOnly: true,
      handle: async ({ req }) => {
        saveLiveCheck(db, (await readJson(req)) as never)
        return live()
      },
    },
    {
      method: 'DELETE', path: /^\/api\/live-checks$/, pageOnly: true,
      handle: async ({ req }) => {
        const { agent, check_id: id } = ((await readJson(req)) ?? {}) as Record<string, unknown>
        found(deleteLiveCheck(db, String(agent), String(id)) || null, 'This automatic check')
        return live()
      },
    },
  ]
}
