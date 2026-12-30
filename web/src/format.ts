const number = new Intl.NumberFormat('en')
const short = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' })
const dayTime = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

/** Shown when a value is not known. Never shown as 0. */
export const UNKNOWN = '-'

export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return UNKNOWN
  if (ms < 1) return '<1 ms'
  if (ms < 1000) return `${Math.round(ms)} ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`
  const seconds = Math.round(ms / 1000)
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`
}

export const between = (start: number, end: number | null): number | null => (end === null ? null : Math.max(0, end - start) / 1000)

export const count = (n: number | null | undefined) => (n === null || n === undefined ? UNKNOWN : n < 10_000 ? number.format(n) : short.format(n))

export function cost(n: number | null | undefined): string {
  if (n === null || n === undefined) return UNKNOWN
  if (n === 0) return '$0'
  return n < 0.0001 ? '<$0.0001' : `$${n.toFixed(n < 0.1 ? 4 : 2)}`
}

export const percent = (part: number, whole: number) => {
  if (!whole) return UNKNOWN
  const value = (part / whole) * 100
  // Never round to a perfect or an empty score that did not happen.
  return `${part < whole && value > 99 ? 99 : part > 0 && value < 1 ? 1 : Math.round(value)}%`
}

/** A score from 0 to 1. Only a perfect score is shown as 100%. */
export const rate = (value: number | null) => (value === null ? UNKNOWN : percent(value, 1))

export const fullTime = (us: number) => dateTime.format(us / 1000)
const shortDate = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' })
export const shortDay = (us: number) => shortDate.format(us / 1000)
export const shortTime = (us: number) => dayTime.format(us / 1000)

export function ago(us: number, now = Date.now()): string {
  const seconds = Math.round((now - us / 1000) / 1000)
  if (seconds < 5) return 'just now'
  if (seconds < 60) return `${seconds}s ago`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`
  if (seconds < 30 * 86_400) return `${Math.floor(seconds / 86_400)}d ago`
  return day.format(us / 1000)
}

export const plural = (n: number, word: string) => `${number.format(n)} ${word}${n === 1 ? '' : 's'}`
