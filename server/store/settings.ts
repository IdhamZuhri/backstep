import type { DatabaseSync } from 'node:sqlite'
import { InputError } from '../ingest/native.ts'
import type { Price } from '../types.ts'
import { transaction } from './db.ts'
import { deleteRuns, OLD_RUNS } from './transfer.ts'
import { fillCosts } from './write.ts'

export const readPrices = (db: DatabaseSync): Price[] =>
  db.prepare('select model, input_per_million, output_per_million from prices order by model').all().map((row) => ({ ...row })) as unknown as Price[]

const isPrice = (value: unknown): value is Price => {
  const { model, input_per_million: input, output_per_million: output } = (value ?? {}) as Record<string, unknown>
  return typeof model === 'string' && model.trim() !== '' && [input, output].every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0)
}

/** Replaces the whole price list. Saved costs do not change, but blank ones are filled in. Returns how many runs got a cost. */
export function savePrices(db: DatabaseSync, body: unknown): number {
  const { prices } = (body ?? {}) as { prices?: unknown }
  if (!Array.isArray(prices) || !prices.every(isPrice)) throw new InputError('Each price needs a model name and two numbers, 0 or more.')
  return transaction(db, () => {
    db.exec('delete from prices')
    const insert = db.prepare('insert or replace into prices(model, input_per_million, output_per_million) values(?, ?, ?)')
    for (const p of prices) insert.run(p.model.trim(), p.input_per_million, p.output_per_million)
    return fillCosts(db)
  })
}

const DAY_MS = 86_400_000

export function readKeepDays(db: DatabaseSync): number | null {
  const row = db.prepare("select value from settings where name = 'keep_days'").get()
  return row ? Number(row.value) : null
}

export function checkDays(days: unknown): number {
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > 3650) throw new InputError('Days must be a whole number from 1 to 3650.')
  return days
}

/** null keeps every run. */
export function saveKeepDays(db: DatabaseSync, days: unknown): void {
  if (days === null) db.exec("delete from settings where name = 'keep_days'")
  else db.prepare("insert or replace into settings(name, value) values('keep_days', ?)").run(String(checkDays(days)))
}

export const readJudgeModel = (db: DatabaseSync): string =>
  (db.prepare("select value from settings where name = 'judge_model'").get()?.value as string | undefined) ?? 'qwen3.5:4b'

export function saveJudgeModel(db: DatabaseSync, model: unknown): void {
  if (typeof model !== 'string' || !/^[\w./:-]{1,200}$/.test(model)) throw new InputError('Give the name of an Ollama model, such as qwen3.5:4b.')
  db.prepare("insert or replace into settings(name, value) values('judge_model', ?)").run(model)
}

const daysAgo = (days: number) => (Date.now() - days * DAY_MS) * 1000

export const countOldRuns = (db: DatabaseSync, days: number) =>
  (db.prepare(`select count(*) as n from runs where ${OLD_RUNS}`).get(daysAgo(days)) as { n: number }).n

/** Deletes runs that are older than the chosen number of days. Does nothing if automatic deletion is off. */
export function deleteOldRuns(db: DatabaseSync): number {
  const days = readKeepDays(db)
  return days === null ? 0 : deleteRuns(db, { before_us: daysAgo(days) })
}

/** Deletes old runs now and once a day. Returns a function that stops it. */
export function keepClean(db: DatabaseSync): () => void {
  const clean = () => {
    try {
      deleteOldRuns(db)
    } catch (error) {
      console.error('Could not delete old runs. Clearun will try again tomorrow.', error)
    }
  }
  clean()
  const timer = setInterval(clean, DAY_MS)
  timer.unref()
  return () => clearInterval(timer)
}
