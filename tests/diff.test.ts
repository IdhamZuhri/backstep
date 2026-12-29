import assert from 'node:assert/strict'
import { test } from 'node:test'
import { diffText, type DiffLine } from '../web/src/prompts/diff.ts'

const show = (lines: DiffLine[]) => lines.map((l) => ({ same: ' ', added: '+', removed: '-' })[l.kind] + l.parts.map((p) => (p.changed ? `[${p.text}]` : p.text)).join(''))
const joined = (lines: DiffLine[], without: DiffLine['kind']) => lines.filter((l) => l.kind !== without).map((l) => l.parts.map((p) => p.text).join('')).join('\n')

test('only what changed is marked', () => {
  assert.deepEqual(show(diffText('a\nb', 'a\nb')), [' a', ' b'])
  assert.deepEqual(show(diffText('Hai.\nJawab dengan sopan dan pendek.\nTamat', 'Hai.\nJawab dengan jelas dan pendek.\nTamat')),
    [' Hai.', '-Jawab dengan [sopan] dan pendek.', '+Jawab dengan [jelas] dan pendek.', ' Tamat'])
  assert.deepEqual(show(diffText("Tutup pada hari Jum'at, semua barang-barang dijual", "Tutup pada hari Jum'aat, semua barang dijual")),
    ["-Tutup pada hari [Jum'at], semua [barang-barang] dijual", "+Tutup pada hari [Jum'aat], semua [barang] dijual"])
  assert.deepEqual(show(diffText('a\nb', 'a')), [' a', '-b'])
  assert.deepEqual(show(diffText('a', 'a\nb')), [' a', '+b'])
  assert.deepEqual(show(diffText('a\r\nb', 'a\nb')).length, 3)
  assert.deepEqual(show(diffText('satu dua', 'red green blue')), ['-satu dua', '+red green blue'], 'nothing in common, so no single words are marked')
})

test('both texts can always be put together again', () => {
  let seed = 7
  const pick = (n: number) => (seed = (seed * 48271) % 2147483647) % n
  const text = () => Array.from({ length: pick(12) }, () => ['', 'a', 'b c', 'b d', 'x{{y}} z', '  ', 'é-é'][pick(7)]).join('\n')
  for (let i = 0; i < 200; i++) {
    const [a, b] = [text(), text()]
    const lines = diffText(a, b)
    assert.deepEqual([joined(lines, 'added'), joined(lines, 'removed')], [a, b])
  }
})

test('long texts are compared quickly', () => {
  const make = (word: string, line: number) => Array.from({ length: 100_000 / line }, (_, i) => `${word}${i % 97} `.repeat(line).slice(0, line - 1)).join('\n')
  for (const line of [10, 50, 5000, 100_000]) {
    const start = performance.now()
    const [a, b] = [make('satu', line), make('dua', line)]
    assert.equal(joined(diffText(a, b), 'removed'), b)
    assert.ok(performance.now() - start < 1000, `${line}: ${performance.now() - start}`)
  }
})
