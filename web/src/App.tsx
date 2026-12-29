import { useEffect } from 'react'
import type { AgentInfo } from '../../server/types.ts'
import { useData, useOffline, withQuery } from './api.ts'
import { Compare } from './pages/Compare.tsx'
import { Conversation } from './pages/Conversation.tsx'
import { Overview } from './pages/Overview.tsx'
import { Run } from './pages/Run.tsx'
import { Runs } from './pages/Runs.tsx'
import { Settings } from './pages/Settings.tsx'
import { Link, setQuery, useAddress } from './router.tsx'
import { Icon } from './ui/Icon.tsx'
import { Notice, Select, usePageTitle } from './ui/parts.tsx'
import { ThemeSwitch } from './ui/theme.tsx'

function NotFound() {
  usePageTitle('Page not found')
  return <div className="card empty"><h1>Page not found</h1><p>The address may be wrong, or the run was deleted.</p><Link className="button" to="/runs">See all runs</Link></div>
}

function decode(part: string): string {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}

function Page({ path, agents }: { path: string; agents: AgentInfo[] | undefined }) {
  if (path === '/') return <Overview agents={agents} />
  if (path === '/runs') return <Runs agents={agents} />
  const [, section, id, ...rest] = path.split('/').map(decode)
  if (section === 'runs' && id && !rest.length) return <Run key={id} id={id} missing={<NotFound />} />
  if (section === 'conversations' && id && !rest.length) return <Conversation key={id} id={id} missing={<NotFound />} />
  if (path === '/settings') return <Settings />
  if (path === '/compare') return <Compare missing={<NotFound />} />
  return <NotFound />
}

const menu = [['/', 'Overview', 'overview'], ['/runs', 'Runs', 'runs'], ['/settings', 'Settings', 'settings']] as const

export function App() {
  const { path, query } = useAddress()
  const offline = useOffline()
  const { data: agents } = useData<AgentInfo[]>('agents', () => '/api/agents')
  const agent = query.get('agent') ?? ''
  const keep = { agent, range: query.get('range') ?? undefined }

  // Keyboard and screen-reader users continue from the new page, not from the old link.
  useEffect(() => document.getElementById('main')?.focus({ preventScroll: true }), [path])

  const names = (agents ?? []).map((a) => a.agent)
  if (agent && !names.includes(agent)) names.push(agent)
  const listPage = path === '/' || path === '/runs'

  return (
    <div className="shell">
      <a className="skip" href="#main">Skip to content</a>
      <nav className="side" aria-label="Main">
        <Link to="/" className="brand"><img src="/icon.svg" alt="" width="24" height="24" />Clearun</Link>
        {listPage && names.length > 0 && (
          <Select label="Agent" value={agent} onChange={(value) => setQuery({ agent: value, version: undefined })}
            options={[['', 'All agents'], ...names.map((name) => [name, name] as const)]} />
        )}
        <ul>
          {menu.map(([to, name, icon]) => (
            <li key={to}>
              <Link to={withQuery(to, listPage && to !== '/settings' ? keep : {})} aria-current={(to === '/' ? path === '/' : path.startsWith(to) || (to === '/runs' && /^\/(compare|conversations)/.test(path))) ? 'page' : undefined}><Icon name={icon} size={18} />{name}</Link>
            </li>
          ))}
        </ul>
        <ThemeSwitch />
      </nav>
      <main id="main" tabIndex={-1}>
        {offline && <Notice kind="error">Clearun is not running. Start it with <code>npm start</code>. This page will continue by itself.</Notice>}
        <Page path={path} agents={agents} />
      </main>
    </div>
  )
}
