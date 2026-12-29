import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, test } from 'node:test'
import { fill, readRef, variablesOf } from '../server/prompts/text.ts'
import { migrations, openDb } from '../server/store/db.ts'
import { fetchPrompt, getPrompt, hidePrompt, listPrompts, savePrompt, setLive, undoLive } from '../server/store/prompts.ts'

const root = mkdtempSync(join(tmpdir(), 'clearun prompts '))
after(() => rmSync(root, { recursive: true, force: true }))

test('variables are found and filled in once, and other braces stay', () => {
  assert.deepEqual(variablesOf('Hi {{ shop }}, {{x_1}} {{shop}} {"a":{"b":1}} {{ 1a }}'), ['shop', 'x_1'])
  assert.equal(fill('{{a}} {{b}} {"c":{}}', { a: '{{b}}' }), '{{b}} {{b}} {"c":{}}')
  assert.equal(fill('{{ a }}!', { a: '$& $1' }), '$& $1!')
  assert.equal(fill('{{toString}} {{constructor}}', {}), '{{toString}} {{constructor}}')
  assert.deepEqual(readRef('support@3'), { name: 'support', version: 3 })
  for (const bad of ['support', 'support@', 'support@0', 'support@1.5', 'Support@1', '../x@1', 'support@3 ', 'support@03']) assert.equal(readRef(bad), null, bad)
})

test('names are checked', () => {
  const db = openDb(':memory:')
  for (const name of ['support', 'shop-2', 'a'.repeat(64)]) assert.equal(savePrompt(db, { name, text: 'x' }).newest, 1)
  for (const name of ['Support', '../x', 'a b', '', '-a', 'a'.repeat(65), 5, undefined]) assert.throws(() => savePrompt(db, { name, text: 'x' }), /small letters, numbers, - and _/)
})

test('every change is a new version, and old ones stay', () => {
  const db = openDb(':memory:')
  savePrompt(db, { name: 'support', text: 'Jawab dengan sopan. {{shop}}', note: 'first' })
  assert.equal(savePrompt(db, { name: 'support', text: 'Jawab dengan sopan. {{shop}}' }).newest, 1)
  const found = savePrompt(db, { name: 'support', text: 'Jawab pendek.', note: 'shorter' })
  assert.deepEqual(found.versions.map((v) => [v.version, v.text, v.note, v.variables]), [[2, 'Jawab pendek.', 'shorter', []], [1, 'Jawab dengan sopan. {{shop}}', 'first', ['shop']]])
  assert.deepEqual([found.live, found.newest, found.hidden], [null, 2, false])
  for (const text of ['', '  \n', 'a'.repeat(100_001), 5]) assert.throws(() => savePrompt(db, { name: 'support', text }), /text/i)
  assert.throws(() => savePrompt(db, { name: 'support', text: 'x', note: 'a'.repeat(501) }), /note/i)
  assert.equal(getPrompt(db, 'support')!.newest, 2)
  assert.equal(getPrompt(db, 'other'), null)
})

test('one version is live, and undo goes back', () => {
  const db = openDb(':memory:')
  savePrompt(db, { name: 'p', text: 'one' })
  savePrompt(db, { name: 'p', text: 'two' })
  assert.equal(fetchPrompt(db, 'p'), null)
  setLive(db, 'p', 1)
  assert.throws(() => undoLive(db, 'p'), /nothing to undo/i)
  setLive(db, 'p', 2)
  assert.equal(setLive(db, 'p', 2).history.length, 2)
  assert.deepEqual(fetchPrompt(db, 'p'), { name: 'p', version: 2, text: 'two' })
  assert.deepEqual(fetchPrompt(db, 'p', 1), { name: 'p', version: 1, text: 'one' })
  assert.equal(fetchPrompt(db, 'p', 9), null)
  assert.equal(undoLive(db, 'p').live, 1)
  assert.equal(undoLive(db, 'p').live, 2)
  assert.equal(setLive(db, 'p', null).live, null)
  assert.deepEqual([undoLive(db, 'p').live, getPrompt(db, 'p')!.history[0]!.version], [2, 2])
  assert.throws(() => setLive(db, 'p', 3), /version 3/i)
  assert.throws(() => setLive(db, 'missing', 1), /no prompt/i)
})

test('a hidden prompt keeps its versions and numbers', () => {
  const db = openDb(':memory:')
  savePrompt(db, { name: 'p', text: 'one' })
  setLive(db, 'p', 1)
  hidePrompt(db, 'p', true)
  assert.deepEqual([listPrompts(db).length, listPrompts(db, true).length], [0, 1])
  assert.equal(fetchPrompt(db, 'p')?.text, 'one')
  assert.deepEqual([savePrompt(db, { name: 'p', text: 'two' }).newest, listPrompts(db).length], [2, 1])
})

test('a version 5 database is upgraded with its data', () => {
  const path = join(root, 'five.db')
  const old = new DatabaseSync(path)
  for (const step of migrations.slice(0, 5)) old.exec(step)
  old.exec(`pragma user_version = 5; insert into experiments(id, set_id, set_name, agent, status, repeats, parallel, timeout_s, started_us, total) values('e', 's', 'S', 'a', 'done', 1, 1, 9, 1, 1);
    insert into runs(id, agent, name, status, start_us, updated_us, prompt_version) values('r1', 'a', 'n', 'ok', 1, 1, 'p@2')`)
  old.close()
  const db = openDb(path)
  assert.deepEqual([db.prepare('select id, prompt from experiments').get()], [Object.assign(Object.create(null), { id: 'e', prompt: null })])
  assert.ok(existsSync(`${path}.backup-5`))
  db.close()
})
