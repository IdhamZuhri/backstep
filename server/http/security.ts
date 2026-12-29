import type { DatabaseSync } from 'node:sqlite'
import { attacks, groups } from '../security/attacks.ts'
import type { Attacker, AttackRunIn } from '../security/runner.ts'
import { attackStart, deleteAttackRun, exampleFromAttack, getAttackReport, listAttackRuns } from '../store/attacks.ts'
import { readJson } from './body.ts'
import { found, text, type Route } from './route.ts'

/** Attacks can only be started on the pages of Clearun. The key is not enough, because every agent has it. */
export function securityRoutes({ db, attacker }: { db: DatabaseSync; attacker: Attacker }): Route[] {
  return [
    { method: 'GET', path: /^\/api\/attacks$/, handle: () => ({ groups, attacks }) },
    { method: 'GET', path: /^\/api\/attacks\/start$/, handle: ({ query }) => attackStart(db, text(query, 'agent') ?? '') },
    { method: 'GET', path: /^\/api\/attack-runs$/, handle: ({ query }) => listAttackRuns(db, text(query, 'agent')) },
    { method: 'POST', path: /^\/api\/attack-runs$/, pageOnly: true, handle: async ({ req }) => ({ id: attacker.start((await readJson(req)) as AttackRunIn) }) },
    { method: 'GET', path: /^\/api\/attack-runs\/([^/]+)$/, handle: ({ params }) => found(getAttackReport(db, params[0]!), 'Report') },
    {
      method: 'DELETE', path: /^\/api\/attack-runs\/([^/]+)$/, pageOnly: true,
      handle: async ({ params }) => {
        await attacker.stop(params[0]!)
        return { deleted: found(deleteAttackRun(db, params[0]!) || null, 'Report') }
      },
    },
    {
      method: 'POST', path: /^\/api\/attack-runs\/([^/]+)\/stop$/, pageOnly: true,
      handle: async ({ params }) => {
        await attacker.stop(params[0]!)
        return { stopped: true }
      },
    },
    {
      method: 'POST', path: /^\/api\/attack-runs\/([^/]+)\/example$/, pageOnly: true,
      handle: async ({ req, params }) => {
        const body = ((await readJson(req)) ?? {}) as Record<string, unknown>
        return exampleFromAttack(db, params[0]!, String(body.attack_id), String(body.set_id))
      },
    },
  ]
}
