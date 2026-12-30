import type { IncomingMessage, ServerResponse } from 'node:http'
import { LocalAiError } from '../local-ai/ollama.ts'
import { HttpError } from './body.ts'

export interface Call {
  req: IncomingMessage
  res: ServerResponse
  params: string[]
  query: URLSearchParams
}

export interface Route {
  method: string
  path: RegExp
  needsKey?: boolean
  /** Changes data. Allowed from Clearun's own pages, or with the key. */
  changes?: boolean
  /** Only from Clearun's own pages. The key is not enough, because every agent has it. */
  pageOnly?: boolean
  /** The result is sent as JSON. Return undefined after answering directly. */
  handle: (call: Call) => unknown
}

export const found = <T>(value: T | null, what: string): T => {
  if (value === null) throw new HttpError(404, `${what} not found.`)
  return value
}

export const text = (query: URLSearchParams, name: string) => query.get(name) || undefined

export function number(query: URLSearchParams, name: string): number | undefined {
  const value = text(query, name)
  if (value === undefined) return undefined
  if (!Number.isFinite(Number(value))) throw new HttpError(400, `${name} must be a number.`)
  return Number(value)
}

export function choice<T extends string>(query: URLSearchParams, name: string, allowed: readonly T[]): T | undefined {
  const value = text(query, name)
  if (value !== undefined && !allowed.includes(value as T)) throw new HttpError(400, `${name} must be one of: ${allowed.join(', ')}.`)
  return value as T | undefined
}

/** The local date and time, safe to use in a file name. */
export function fileTime(): string {
  const now = new Date()
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 23).replace(/[:.]/g, '-')
}

/** A problem with the local AI is not a mistake in the request, and its message is meant for the user. */
export const fromAi = <T>(work: Promise<T>): Promise<T> => work.catch((error: unknown) => {
  throw error instanceof LocalAiError ? new HttpError(503, error.message) : error
})
