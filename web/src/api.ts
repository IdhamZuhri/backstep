import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

let offline = false
const listeners = new Set<() => void>()
function setOffline(value: boolean): void {
  if (offline === value) return
  offline = value
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
export const useOffline = () => useSyncExternalStore(subscribe, () => offline)

async function request(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<string> {
  let reply: Response
  try {
    reply = await fetch(path, {
      method, signal: signal ?? null,
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) }),
    })
  } catch {
    if (signal?.aborted) throw new ApiError(0, 'Stopped.')
    setOffline(true)
    throw new ApiError(0, 'Clearun is not running. Start it with npm start.')
  }
  setOffline(false)
  const text = await reply.text()
  if (reply.ok) return text
  let message = `The request failed (${reply.status}).`
  try {
    message = (JSON.parse(text) as { error: string }).error
  } catch {
    // Keep the general message.
  }
  throw new ApiError(reply.status, message)
}

export const get = async <T>(path: string) => JSON.parse(await request('GET', path)) as T
export const change = async <T>(method: 'POST' | 'PUT' | 'DELETE', path: string, body: unknown, signal?: AbortSignal) => JSON.parse(await request(method, path, body, signal)) as T

/** Saves the reply as a file on the reader's computer. */
export async function download(path: string, body: unknown, name: string): Promise<void> {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([await request('POST', path, body)], { type: 'application/json' }))
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
}

export const withQuery = (path: string, values: Record<string, string | number | undefined>): string => {
  const query = new URLSearchParams()
  for (const [name, value] of Object.entries(values)) if (value !== undefined && value !== '') query.set(name, String(value))
  return query.size ? `${path}?${query}` : path
}

export interface Loaded<T> {
  data: T | undefined
  error: ApiError | undefined
  /** The data on screen belongs to an earlier choice while the new one loads. */
  stale: boolean
  reload: () => void
}

/**
 * Loads data and keeps it fresh while the tab is visible. `key` says what is being shown; `path` is worked out for each
 * request, so "the last hour" moves with time. Earlier data stays until the new data arrives.
 */
export function useData<T>(key: string, path: () => string, every = 3000): Loaded<T> {
  const [state, setState] = useState<{ key: string; text?: string; data?: T; error?: ApiError }>({ key: '' })
  const latest = useRef(path)
  latest.current = path
  const [round, setRound] = useState(0)

  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = async () => {
      clearTimeout(timer)
      if (!document.hidden) {
        try {
          const text = await request('GET', latest.current())
          if (stopped) return
          setState((old) => (old.key === key && old.text === text && !old.error ? old : { key, text, data: JSON.parse(text) as T }))
        } catch (error) {
          if (stopped) return
          // While the server is away, keep showing what we have.
          setState((old) => ({ ...(old.key === key || (error as ApiError).status === 0 ? old : {}), key, error: error as ApiError }))
        }
      }
      clearTimeout(timer)
      if (every) timer = setTimeout(load, every)
    }
    const whenVisible = () => void (document.hidden || load())
    void load()
    document.addEventListener('visibilitychange', whenVisible)
    return () => {
      stopped = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', whenVisible)
    }
  }, [key, every, round])

  const reload = useCallback(() => setRound((n) => n + 1), [])
  return { data: state.data, error: state.error, stale: state.key !== key, reload }
}
