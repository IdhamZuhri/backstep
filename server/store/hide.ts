import { createHmac, randomBytes } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { hidePrivate } from '../checks/private.ts'
import { privateKinds } from '../checks/types.ts'
import { InputError } from '../ingest/native.ts'
import type { HideSetting, RunBatch } from '../types.ts'

const read = (db: DatabaseSync, name: string) => db.prepare('select value from settings where name = ?').get(name)?.value as string | undefined

export const readHide = (db: DatabaseSync): HideSetting => JSON.parse(read(db, 'hide') ?? '{"kinds":[],"allow":[]}')

/** Changes what is hidden from now on. Runs that are already stored stay as they are. */
export function saveHide(db: DatabaseSync, value: unknown): void {
  const { kinds, allow = [] } = (value ?? {}) as Record<string, unknown>
  if (!Array.isArray(kinds) || !kinds.every((k) => privateKinds.includes(k as never))) throw new InputError(`What to hide can be ${privateKinds.join(', ')}.`)
  if (!Array.isArray(allow) || allow.length > 200 || !allow.every((word) => typeof word === 'string' && word.trim() && word.length <= 200)) throw new InputError('Text that may stay must be a list of words.')
  const put = db.prepare('insert or ignore into settings(name, value) values(?, ?)')
  put.run('hide_salt', randomBytes(32).toString('hex'))
  db.prepare("insert or replace into settings(name, value) values('hide', ?)").run(JSON.stringify({ kinds: privateKinds.filter((k) => kinds.includes(k)), allow }))
}

/** Hides private data in everything a value holds, including the names inside objects. */
function hideIn(value: unknown, hide: (text: string) => string): unknown {
  if (typeof value === 'string') return hide(value)
  if (typeof value === 'number') {
    // A phone or card number can also arrive as a plain number.
    if (!Number.isSafeInteger(value) || value < 1e9) return value
    const text = hide(String(value))
    return text === String(value) ? value : text
  }
  if (Array.isArray(value)) return value.map((item) => hideIn(item, hide))
  if (typeof value !== 'object' || value === null) return value
  const used = new Set<string>()
  return Object.fromEntries(Object.entries(value).map(([key, item]) => {
    const name = hide(key)
    let free = name
    for (let n = 2; used.has(free); n++) free = `${name} ${n}`
    used.add(free)
    return [free, hideIn(item, hide)]
  }))
}

/** Hides private data in one text, for example an error that is shown with a test result. */
export function hideText(db: DatabaseSync, text: string): string {
  const { kinds, allow } = readHide(db)
  return hidePrivate(text, kinds, allow)
}

/** Everything that is saved goes through here first. Ids, times and numbers of tokens are left alone. */
export function hideBatch(db: DatabaseSync, batch: RunBatch): RunBatch {
  const { kinds, allow } = readHide(db)
  if (!kinds.length) return batch
  const hide = (text: string) => hidePrivate(text, kinds, allow)
  const texts = <T extends object>(row: T, names: (keyof T)[]): T => {
    const result = { ...row }
    for (const name of names) if (result[name] !== undefined && result[name] !== null) result[name] = hideIn(result[name], hide) as never
    return result
  }
  /** Different people must stay different, so a hidden conversation id gets a code of its own. */
  const conversation = (id: string) => (hide(id) === id ? id : `hidden-${createHmac('sha256', read(db, 'hide_salt')!).update(id).digest('hex').slice(0, 12)}`)
  return {
    runs: batch.runs.map((run) => ({ ...texts(run, ['name', 'input', 'output', 'error', 'tags']), ...(run.conversation_id ? { conversation_id: conversation(run.conversation_id) } : {}) })),
    steps: batch.steps.map((step) => texts(step, ['name', 'input', 'output', 'error', 'attributes'])),
  }
}
