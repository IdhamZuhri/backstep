import { useEffect } from 'react'
import type { AgentInfo } from '../../server/types.ts'
import { useData, useOffline, withQuery } from './api.ts'
import { Overview } from './pages/Overview.tsx'
import { Runs } from './pages/Runs.tsx'
import { Link, setQuery, useAddress } from './router.tsx'
import { Icon } from './ui/Icon.tsx'
import { Notice, Select, usePageTitle } from './ui/parts.tsx'

function NotFound() {
  usePageTitle('Page not found')
  return <div className="card empty"><h1>Page not found</h1><p>The address may be wrong, or the run was deleted.</p><Link className="button" to="/runs">See all runs</Link></div>
}

const menu = [['/', 'Overview', 'overview'], ['/runs', 'Runs', 'runs']] as const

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
        <Link to="/" className="brand"><img src="/icon.svg" alt="" width="24" height="24" />Backstep</Link>
        {listPage && names.length > 0 && (
          <Select label="Agent" value={agent} onChange={(value) => setQuery({ agent: value, version: undefined })}
            options={[['', 'All agents'], ...names.map((name) => [name, name] as const)]} />
        )}
        <ul>
          {menu.map(([to, name, icon]) => (
            <li key={to}>
              <Link to={withQuery(to, listPage ? keep : {})} aria-current={(to === '/' ? path === '/' : path.startsWith(to)) ? 'page' : undefined}><Icon name={icon} size={18} />{name}</Link>
            </li>
          ))}
        </ul>
      </nav>
      <main id="main" tabIndex={-1}>
        {offline && <Notice kind="error">Backstep is not running. Start it with <code>npm start</code>. This page will continue by itself.</Notice>}
        {path === '/' ? <Overview agents={agents} /> : path === '/runs' ? <Runs agents={agents} /> : <NotFound />}
      </main>
    </div>
  )
}
