import { privateKinds, type PrivateKind } from './types.ts'

/** The usual sum that every real card number passes. */
function isCard(text: string): boolean {
  const digits = text.replace(/\D/g, '')
  if (digits.length < 13 || digits.length > 19 || /^(\d)\1+$/.test(digits)) return false
  const sum = [...digits].reverse().reduce((total, d, i) => {
    const n = Number(d) * (i % 2 ? 2 : 1)
    return total + (n > 9 ? n - 9 : n)
  }, 0)
  return sum % 10 === 0
}

/** A MyKad number starts with a date of birth: year, month, day. */
function isMyKad(text: string): boolean {
  const [, year, month, day] = /^(\d\d)(\d\d)(\d\d)/.exec(text)!.map(Number) as [number, number, number, number]
  const date = new Date(Date.UTC(2000 + year, month - 1, day)) // 2000 is a leap year, as is every fourth year from it
  return month >= 1 && month <= 12 && date.getUTCDate() === day
}

const start = '(?<![\\p{L}\\p{N}])'
const end = '(?![\\p{L}\\p{N}])'
// The order matters: text found by one rule is not looked at again.
const rules: [PrivateKind, RegExp, ((text: string) => boolean)?][] = [
  ['key', new RegExp(`${start}(?:sk-[\\w-]{16,}|gh[pousr]_\\w{20,}|github_pat_\\w{20,}|AKIA[0-9A-Z]{16}|AIza[\\w-]{30,}|xox[baprs]-[\\w-]{10,}|eyJ[\\w-]{10,}\\.[\\w-]{10,}\\.[\\w-]+)|-----BEGIN [A-Z ]*PRIVATE KEY-----`, 'gu')],
  ['email', /[\p{L}\p{N}._%+-]{1,64}@[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63}){1,5}/gu],
  ['card', new RegExp(`${start}\\d(?:[ -]?\\d){12,18}${end}`, 'gu'), isCard],
  ['mykad', new RegExp(`${start}\\d{6}(?:-\\d{2}-|\\d{2})\\d{4}${end}`, 'gu'), isMyKad],
  ['phone', new RegExp(`${start}(?:\\+?60[ -]?|0)(?:1\\d[ -]?\\d{3,4}[ -]?\\d{4}|[3-9]\\d?[ -]?\\d{3,4}[ -]?\\d{4})${end}`, 'gu')],
  ['phone', new RegExp(`(?<![\\p{L}\\p{N}])\\+[1-9](?:[ -]?\\d){7,14}${end}`, 'gu')],
]

const mask = (text: string) => `${text.slice(0, 2)}${'*'.repeat(Math.min(text.length - 4, 8))}${text.slice(-2)}`

export function findPrivate(text: string, wanted: readonly PrivateKind[] = privateKinds, allow: readonly string[] = []): { kind: PrivateKind; shown: string }[] {
  let rest = allow.reduce((left, word) => left.replaceAll(word, '\n'), text)
  const found: { kind: PrivateKind; shown: string }[] = []
  for (const [kind, pattern, isReal] of rules) {
    rest = rest.replace(pattern, (match) => {
      if (isReal && !isReal(match)) return match
      if (wanted.includes(kind)) found.push({ kind, shown: mask(match) })
      return '\n'
    })
  }
  return found
}
