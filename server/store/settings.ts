import type { DatabaseSync } from 'node:sqlite'
import { InputError } from '../ingest/native.ts'
import type { Price } from '../types.ts'
import { transaction } from './db.ts'

export const readPrices = (db: DatabaseSync): Price[] =>
  db.prepare('select model, input_per_million, output_per_million from prices order by model').all().map((row) => ({ ...row })) as unknown as Price[]

const isPrice = (value: unknown): value is Price => {
  const { model, input_per_million: input, output_per_million: output } = (value ?? {}) as Record<string, unknown>
  return typeof model === 'string' && model.trim() !== '' && [input, output].every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0)
}

/** Replaces the whole price list. Steps that are already saved keep their cost. */
export function savePrices(db: DatabaseSync, body: unknown): void {
  const { prices } = (body ?? {}) as { prices?: unknown }
  if (!Array.isArray(prices) || !prices.every(isPrice)) throw new InputError('Each price needs a model name and two numbers, 0 or more.')
  transaction(db, () => {
    db.exec('delete from prices')
    const insert = db.prepare('insert or replace into prices(model, input_per_million, output_per_million) values(?, ?, ?)')
    for (const p of prices) insert.run(p.model.trim(), p.input_per_million, p.output_per_million)
  })
}
