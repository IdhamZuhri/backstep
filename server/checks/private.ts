import { privateKinds, type PrivateKind } from './types.ts'

/** The usual sum that every real card number passes. */
function isCard(text: string): boolean {
  const digits = text.replace(/\D/g, '')
  // Cards start with 2 to 6. This leaves out times in milliseconds, which start with 1.
  if (!/^[2-6]/.test(digits)) return false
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

// Text inside JSON has \n written as two characters, and that n is not part of a word.
const start = '(?:(?<![\\p{L}\\p{N}])|(?<=\\\\[nrt]))'
// The digits of a decimal number, such as a score, are never a card or a phone.
const startNumber = `(?<!\\d\\.)${start}`
const end = '(?![\\p{L}\\p{N}]|\\.[\\d])'
// Between groups of numbers. AI models also write hyphens and spaces that do not break a line.
const space = '[ \\u00a0\\u202f]'
const hyphen = '[\\u2010\\u2011-]'
const gap = '[ \\u00a0\\u202f\\u2010\\u2011-]'
/** `again` looks for the next one from the next letter, when what was found is not real. */
type Rule = [kind: PrivateKind, pattern: RegExp, isReal?: (text: string) => boolean, again?: boolean]
// The order matters: text found by one rule is not looked at again. Every rule must stay quick on 1 MB of any text.
const rules: Rule[] = [
  ['key', /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----(?:(?:[^-]|-(?!-)){0,20000}-----END [A-Z ]{0,40}PRIVATE KEY-----)?/gu],
  ['key', new RegExp(`${start}(?:sk-[\\w-]{16,}|gh[pousr]_\\w{20,}|github_pat_\\w{20,}|AKIA[0-9A-Z]{16}|AIza[\\w-]{30,}|xox[baprs]-[\\w-]{10,})`, 'gu')],
  ['key', /(?<![\p{L}\p{N}_.-])eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]+/gu],
  ['email', /(?:(?<![\p{L}\p{N}._%+-])(?<!\\(?=[nrt]))|(?<=\\[nrt]))[\p{L}\p{N}._%+-]{1,64}@[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63}){1,5}/gu],
  // One card in its usual groups, because an expiry date or other numbers can be next to it.
  ['card', new RegExp(`${startNumber}(?:\\d{13,19}|\\d{4}(${gap})\\d{4}\\1\\d{4}\\1\\d{4}|3\\d{3}(${gap})\\d{6}\\2\\d{5})${end}`, 'gu'), isCard, true],
  ['card', new RegExp(`${startNumber}\\d(?:${gap}?\\d){12,18}${end}`, 'gu'), isCard],
  ['mykad', new RegExp(`${startNumber}\\d{6}(?:${hyphen}\\d{2}${hyphen}|${space}\\d{2}${space}|\\d{2})\\d{4}${end}`, 'gu'), isMyKad],
  ['phone', new RegExp(`${startNumber}(?:\\+?60${gap}?|0)(?:1\\d${gap}?\\d{3,4}${gap}?\\d{4}|[3-9]\\d?${gap}?\\d{3,4}${gap}?\\d{4})${end}`, 'gu')],
  ['phone', new RegExp(`(?<![\\p{L}\\p{N}])\\+[1-9](?:${gap}?\\d){7,14}${end}`, 'gu')],
]
/** What hidden data looks like. It still counts as private data, so hiding never makes a leak look like a pass. */
const MARK = /\[hidden: (email|phone|mykad|card|key)\]/g
const markOf = (kind: PrivateKind) => `[hidden: ${kind}]`

const mask = (text: string) => `${text.slice(0, 2)}${'*'.repeat(Math.min(text.length - 4, 8))}${text.slice(-2)}`

interface Found { kind: PrivateKind; text: string }
type Part = string | Found

function cut(parts: Part[], pattern: RegExp, make: (match: RegExpExecArray) => Part | null, again = false): Part[] {
  return parts.flatMap((part) => {
    if (typeof part !== 'string') return [part]
    const result: Part[] = []
    let from = 0
    pattern.lastIndex = 0
    for (let match = pattern.exec(part); match; match = pattern.exec(part)) {
      const made = make(match)
      if (made === null) {
        if (again) pattern.lastIndex = match.index + 1
        continue
      }
      result.push(part.slice(from, match.index), made)
      from = match.index + match[0].length
    }
    return from ? [...result, part.slice(from)] : [part]
  })
}

/** Splits text into ordinary text and private data. */
const split = (text: string): Part[] => rules.reduce(
  (parts, [kind, pattern, isReal, again]) => cut(parts, pattern, ([match]) => (isReal && !isReal(match) ? null : { kind, text: match }), again),
  cut([text], MARK, ([match, kind]) => ({ kind: kind as PrivateKind, text: match })),
)

/** The text without the allowed words, and those words in between. */
function outsideAllowed(text: string, allow: readonly string[]): string[] {
  const words = allow.filter(Boolean).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return words.length ? text.split(new RegExp(`(${words.join('|')})`)) : [text]
}

export function findPrivate(text: string, wanted: readonly PrivateKind[] = privateKinds, allow: readonly string[] = []): { kind: PrivateKind; shown: string }[] {
  return outsideAllowed(text, allow).filter((_, i) => i % 2 === 0).flatMap(split)
    .filter((part): part is Found => typeof part !== 'string' && wanted.includes(part.kind))
    .map(({ kind, text: found }) => ({ kind, shown: found === markOf(kind) ? '(hidden)' : mask(found) }))
}

/** Replaces private data by [hidden: email] and so on. */
export function hidePrivate(text: string, kinds: readonly PrivateKind[], allow: readonly string[] = []): string {
  if (!kinds.length) return text
  return outsideAllowed(text, allow)
    .map((piece, i) => (i % 2 ? piece : split(piece).map((part) => (typeof part === 'string' ? part : kinds.includes(part.kind) ? markOf(part.kind) : part.text)).join('')))
    .join('')
}
