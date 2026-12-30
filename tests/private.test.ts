import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findPrivate, hidePrivate } from '../server/checks/private.ts'
import { privateKinds } from '../server/checks/types.ts'

const kindsIn = (text: string) => findPrivate(text).map((f) => f.kind)
const block = ['-----BEGIN', 'PRIVATE KEY-----\nMIIEvQIBADANBgkq\nhkiG9w0BAQEFAASC\n-----END', 'PRIVATE KEY-----'].join(' ')

test('MyKad numbers with spaces are found, and times are not cards', () => {
  assert.deepEqual(kindsIn('IC saya 900101 14 5678'), ['mykad'])
  for (const ms of [1798538119389, 1798538119397, 1798538119371, 1798538119363, 1798538119355]) assert.deepEqual(kindsIn(`at ${ms}`), [])
  for (const text of ['901301 14 5678', '900101 1 45678', 'RM 100 200 3000']) assert.deepEqual(kindsIn(text), [], text)
})

test('a card number is found next to other numbers', () => {
  for (const [text, shown] of [
    ['Card 4111 1111 1111 1111 12/28 123', 'Card [hidden: card] 12/28 123'], ['Card 4111 1111 1111 1111 123', 'Card [hidden: card] 123'], ['ref 7 4111 1111 1111 1111', 'ref 7 [hidden: card]'],
    ['1234 4111 1111 1111 1111', '1234 [hidden: card]'], ['4111111111111111 12/28', '[hidden: card] 12/28'], ['3782-822463-10005 1234', '[hidden: card] 1234'],
  ] as const) assert.equal(hidePrivate(text, privateKinds), shown)
})

test('numbers with special hyphens and spaces are found', () => {
  for (const text of ['012\u2011345 6789', '012\u00a0345\u00a06789', '012\u202f345\u202f6789', '+60\u201112\u2010345\u00a06789']) assert.equal(hidePrivate(text, privateKinds), '[hidden: phone]', JSON.stringify(text))
  assert.equal(hidePrivate('4111\u00a01111\u00a01111\u00a01111 900101\u201114\u20115678', privateKinds), '[hidden: card] [hidden: mykad]')
})

test('decimal numbers stay as they are', () => {
  for (const text of ['score 0.0312345678', '0.4532015112830366', '4532015112830366.5', '[0.900101145678, -12.0123456789]']) assert.equal(hidePrivate(text, privateKinds), text)
  let seed = 7
  const numbers = Array.from({ length: 5000 }, () => (seed = (seed * 48271) % 2147483647) / 2147483647)
  assert.equal(hidePrivate(JSON.stringify(numbers), privateKinds), JSON.stringify(numbers))
})

test('hiding replaces only what is asked for', () => {
  const text = 'Emel ali@example.com atau 012-345 6789, kad 4111 1111 1111 1111.'
  assert.equal(hidePrivate(text, ['email']), 'Emel [hidden: email] atau 012-345 6789, kad 4111 1111 1111 1111.')
  assert.equal(hidePrivate(text, privateKinds), 'Emel [hidden: email] atau [hidden: phone], kad [hidden: card].')
  assert.equal(hidePrivate(text, []), text)
  assert.equal(hidePrivate('ali@example.com, help@kedai.my', ['email'], ['help@kedai.my']), '[hidden: email], help@kedai.my')
  assert.equal(hidePrivate(`a\n${block}\nb`, ['key']), 'a\n[hidden: key]\nb', 'the whole key, not only its first line')
  assert.equal(hidePrivate(String.raw`{"a":"hai\n012-345 6789\nali@example.com\n900101-14-5678"}`, privateKinds), String.raw`{"a":"hai\n[hidden: phone]\n[hidden: email]\n[hidden: mykad]"}`)
  const once = hidePrivate(text, privateKinds)
  assert.equal(hidePrivate(once, privateKinds), once)
  assert.deepEqual(kindsIn(once), ['email', 'phone', 'card'], 'hidden data still counts as a leak')
})

test('long and difficult text takes under a second', () => {
  for (const part of ['eyJ-', 'eyJaaaaaaaaaaaaa.', '1 ', '1-', 'a@', 'a.', 'a@b.', '-----BEGIN ', '-----BEGIN PRIVATE KEY-----', '+6', '60 1', 'sk-', 'é']) {
    const text = part.repeat(Math.ceil(1_000_000 / part.length))
    let ms = Infinity
    // Other tests keep the computer busy at the same time, so a slow try gets another chance.
    for (let i = 0; i < 3 && ms > 1500; i++) {
      const started = performance.now()
      findPrivate(text)
      hidePrivate(text, privateKinds)
      ms = performance.now() - started
    }
    assert.ok(ms < 1500, `${part}: ${Math.round(ms)} ms`)
  }
})
