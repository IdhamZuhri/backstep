import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, test } from 'node:test'
import { loadConfig } from '../server/config.ts'
import { migrations, openDb } from '../server/store/db.ts'
import { getRun, listRuns } from '../server/store/read.ts'

const root = mkdtempSync(join(tmpdir(), 'backstep db '))
after(() => rmSync(root, { recursive: true, force: true }))

const pragma = (db: DatabaseSync, name: string) =>
  Object.values(db.prepare(`pragma ${name}`).get() as Record<string, unknown>)[0]

test('creates the newest schema version', () => {
  const db = openDb(join(root, 'new.db'))
  assert.equal(pragma(db, 'user_version'), 3)
  assert.equal(pragma(db, 'journal_mode'), 'wal')
  db.close()
})

test('opening twice keeps data', () => {
  const path = join(root, 'keep.db')
  let db = openDb(path)
  db.exec(`insert into runs(id, agent, name, status, start_us, updated_us) values('r1', 'a', 'n', 'ok', 1, 1)`)
  db.close()
  db = openDb(path)
  assert.equal((db.prepare('select id from runs').get() as { id: string }).id, 'r1')
  db.close()
})

test('refuses a newer database', () => {
  const path = join(root, 'newer.db')
  const db = new DatabaseSync(path)
  db.exec('pragma user_version = 999')
  db.close()
  assert.throws(() => openDb(path), /newer version of Backstep/)
})

test('backs up before upgrade', () => {
  const path = join(root, 'old.db')
  const db = new DatabaseSync(path)
  db.exec('create table old_data(x)')
  db.close()
  openDb(path).close()
  assert.ok(existsSync(`${path}.backup-0`))
})

test('a brand new database needs no backup', () => {
  const path = join(root, 'fresh.db')
  openDb(path).close()
  assert.equal(existsSync(`${path}.backup-0`), false)
})

test('key is created once', () => {
  delete process.env.BACKSTEP_PORT
  const dir = join(root, 'config')
  const first = loadConfig(dir)
  assert.match(first.key, /^[A-Za-z0-9_-]{43}$/)
  assert.equal(loadConfig(dir).key, first.key)
  assert.equal(first.port, 4747)
})

test('restoring an upgrade backup works, and never overwrites it', () => {
  const path = join(root, 'restore.db')
  const db = new DatabaseSync(path)
  db.exec('create table old_data(x)')
  db.close()
  openDb(path).close()
  copyFileSync(`${path}.backup-0`, path)
  openDb(path).close()
  assert.ok(existsSync(`${path}.backup-0`) && existsSync(`${path}.backup-0-2`))
})

test('text in steps saved by an older version can be searched after the upgrade', () => {
  const path = join(root, 'version 2.db')
  const old = new DatabaseSync(path)
  for (const sql of migrations.slice(0, 2)) old.exec(sql)
  old.exec(`pragma user_version = 2;
    insert into runs(id, agent, name, status, start_us, updated_us) values('r', 'a', 'n', 'ok', 1, 1);
    insert into steps(id, run_id, name, type, status, start_us, output, truncated) values('s', 'r', 'find', 'tool', 'ok', 1, '"satu\\nkedai"', 1)`)
  old.close()
  const db = openDb(path)
  assert.deepEqual(listRuns(db, { q: 'kedai' }).runs.map((r) => r.id), ['r'])
  const [step] = getRun(db, 'r')!.tree
  assert.deepEqual([step!.output, step!.truncated, 'num' in step!], ['satu\nkedai', true, false])
  db.close()
})
