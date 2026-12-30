import type { DatabaseSync } from 'node:sqlite'
import { checkAlerts } from '../insights/alerts.ts'
import { assistantText, explain, gatherEvidence } from '../insights/explain.ts'
import type { LocalAi } from '../local-ai/ollama.ts'
import type { Runner } from '../runner/experiment.ts'
import { retest } from '../runner/retest.ts'
import { deleteRule, listAlerts, listRules, markAlertsSeen, news, saveRule } from '../store/alerts.ts'
import { countWaiting, deleteLiveCheck, listLiveChecks, saveLiveCheck } from '../store/live.ts'
import { getProblem, listProblems, setProblemState } from '../store/problems.ts'
import { readJudgeModel } from '../store/settings.ts'
import type { ProblemState } from '../types.ts'
import { readJson } from './body.ts'
import { choice, found, fromAi, text, type Route } from './route.ts'

/** Watching new runs. An agent has the key too, so only the pages can change what is watched. */
export function insightRoutes({ db, ai, runner }: { db: DatabaseSync; ai: LocalAi; runner: Runner }): Route[] {
  const live = () => ({ checks: listLiveChecks(db), waiting: countWaiting(db) })
  return [
    {
      method: 'GET', path: /^\/api\/problems$/,
      handle: ({ query }) => {
        const agent = text(query, 'agent')
        const state = choice(query, 'state', ['open', 'fixed', 'ignored'])
        return listProblems(db, { ...(agent ? { agent } : {}), ...(state ? { state } : {}) })
      },
    },
    { method: 'GET', path: /^\/api\/problems\/([^/]+)$/, handle: ({ params }) => found(getProblem(db, params[0]!), 'Problem') },
    {
      method: 'PUT', path: /^\/api\/problems\/([^/]+)$/, pageOnly: true,
      handle: async ({ req, params }) => {
        const { state } = ((await readJson(req)) ?? {}) as { state?: ProblemState }
        found(setProblemState(db, params[0]!, state as ProblemState) || null, 'Problem')
        return found(getProblem(db, params[0]!), 'Problem')
      },
    },
    {
      method: 'POST', path: /^\/api\/problems\/([^/]+)\/retest$/, pageOnly: true,
      handle: async ({ req, params }) => {
        found(getProblem(db, params[0]!), 'Problem')
        return retest(db, runner, params[0]!, ((await readJson(req)) ?? {}) as object)
      },
    },
    {
      method: 'POST', path: /^\/api\/problems\/([^/]+)\/explain$/, pageOnly: true,
      handle: ({ res, params }) => {
        found(getProblem(db, params[0]!), 'Problem')
        const stop = new AbortController()
        res.once('close', () => stop.abort())
        return fromAi(explain(db, ai, params[0]!, readJudgeModel(db), stop.signal))
      },
    },
    { method: 'GET', path: /^\/api\/problems\/([^/]+)\/copy$/, handle: ({ params, query }) => ({ text: assistantText(found(gatherEvidence(db, params[0]!, { hide: text(query, 'private') !== 'show' }), 'Problem')) }) },
    { method: 'GET', path: /^\/api\/alerts$/, handle: () => ({ rules: listRules(db), alerts: listAlerts(db) }) },
    { method: 'GET', path: /^\/api\/alerts\/news$/, handle: () => news(db) },
    { method: 'POST', path: /^\/api\/alerts\/seen$/, pageOnly: true, handle: async ({ req }) => { markAlertsSeen(db, ((await readJson(req)) as { ids?: unknown } | null)?.ids); return news(db) } },
    {
      method: 'PUT', path: /^\/api\/alert-rules$/, pageOnly: true,
      handle: async ({ req }) => {
        const rule = saveRule(db, (await readJson(req)) as never)
        checkAlerts(db, Date.now() * 1000)
        return rule
      },
    },
    { method: 'DELETE', path: /^\/api\/alert-rules\/([^/]+)$/, pageOnly: true, handle: ({ params }) => ({ deleted: found(deleteRule(db, params[0]!) || null, 'Rule') }) },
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
