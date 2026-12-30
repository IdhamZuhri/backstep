import { useEffect, useState, useSyncExternalStore } from 'react'
import type { Alert } from '../../../server/types.ts'
import { change, get, useData } from '../api.ts'
import { go, Link } from '../router.tsx'

const EVERY_MS = 15_000
const WANTED = 'clearun.notify'
const SHOWN = 'clearun.notified'
type News = Omit<Alert, 'problem_title'>

const listeners = new Set<() => void>()
const read = (): 'missing' | 'blocked' | 'on' | 'off' => (!('Notification' in window) ? 'missing' : Notification.permission === 'denied' ? 'blocked' : Notification.permission === 'granted' && localStorage.getItem(WANTED) === 'on' ? 'on' : 'off')
const tell = () => listeners.forEach((listener) => listener())
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** The browser asks only after a press on the button. */
export function NotifySwitch() {
  const state = useSyncExternalStore(subscribe, read)
  const turn = async (on: boolean) => {
    if (on && (await Notification.requestPermission()) !== 'granted') return tell()
    localStorage.setItem(WANTED, on ? 'on' : 'off')
    tell()
  }
  if (state === 'missing') return <p className="muted">This browser cannot show notifications.</p>
  if (state === 'blocked') return <p className="muted">Notifications are blocked for this page. You can allow them in the settings of your browser, beside the address.</p>
  return (
    <div className="row notify">
      <button type="button" className="button" onClick={() => turn(state === 'off')}>{state === 'on' ? 'Turn notifications off' : 'Show notifications in this browser'}</button>
      <span className="muted">They work while a page of Clearun is open, also in the background. They have no text of your runs in them.</span>
    </div>
  )
}

/** Only one of several open pages shows each alert. */
async function show(alerts: News[]): Promise<void> {
  if (read() !== 'on' || !alerts.length) return
  await navigator.locks.request(SHOWN, async () => {
    const shown = new Set(JSON.parse(localStorage.getItem(SHOWN) ?? '[]') as string[])
    const fresh = alerts.filter((a) => !shown.has(a.id))
    if (!fresh.length) return
    localStorage.setItem(SHOWN, JSON.stringify([...shown, ...fresh.map((a) => a.id)].slice(-200)))
    const text = fresh.length === 1 ? fresh[0]!.sentence : `${fresh.length} new alerts. ${fresh[0]!.sentence}`
    const note = new Notification('Clearun', { body: text, tag: fresh[0]!.id })
    note.onclick = () => {
      window.focus()
      go('/alerts')
      note.close()
    }
  })
}

/** Alerts that you have not seen. Unlike other data, they are also loaded while the page is in the background. */
export function useNews(): { alerts: News[]; clear: () => Promise<void> } {
  const { data, reload } = useData<News[]>('news', () => '/api/alerts/news', EVERY_MS)
  const [cleared, setCleared] = useState(false)
  useEffect(() => {
    const look = async () => {
      try {
        await show(await get<News[]>('/api/alerts/news'))
      } catch {
        // Clearun is not running. The page says so already.
      }
    }
    void look()
    const timer = setInterval(look, EVERY_MS)
    return () => clearInterval(timer)
  }, [])
  useEffect(() => setCleared(false), [data])
  const clear = async () => {
    setCleared(true)
    await change('POST', '/api/alerts/seen', { ids: (data ?? []).map((a) => a.id) })
    reload()
  }
  return { alerts: cleared ? [] : (data ?? []), clear }
}

/** One line on every page. */
export function NewsLine({ alerts, clear }: ReturnType<typeof useNews>) {
  const [first, ...more] = alerts
  if (!first) return null
  return (
    <div className="notice notice-error news" role="status">
      <p><b>{first.ended_us ? 'Alert, over now' : 'Alert'}:</b> {first.sentence}.{more.length > 0 && ` And ${more.length} more.`}</p>
      <div className="row"><Link className="button small" to="/alerts">See alerts</Link><button type="button" className="button small" onClick={clear}>Mark as seen</button></div>
    </div>
  )
}
