import { useEffect } from 'react'
import type { AgentInfo } from '../../server/types.ts'
import { useData, useOffline, withQuery } from './api.ts'
import { Alerts } from './pages/Alerts.tsx'
import { AttackReport } from './pages/AttackReport.tsx'
import { Checks } from './pages/Checks.tsx'
import { Compare } from './pages/Compare.tsx'
import { Conversation } from './pages/Conversation.tsx'
import { Experiment } from './pages/Experiment.tsx'
import { Overview } from './pages/Overview.tsx'
import { Playground } from './pages/Playground.tsx'
import { Problem } from './pages/Problem.tsx'
import { Problems } from './pages/Problems.tsx'
import { Prompt } from './pages/Prompt.tsx'
import { Prompts } from './pages/Prompts.tsx'
import { Review } from './pages/Review.tsx'
import { Run } from './pages/Run.tsx'
import { Runs } from './pages/Runs.tsx'
import { Security } from './pages/Security.tsx'
import { Settings } from './pages/Settings.tsx'
import { Tests } from './pages/Tests.tsx'
import { TestSet } from './pages/TestSet.tsx'
import { Link, setQuery, useAddress } from './router.tsx'
import { Icon } from './ui/Icon.tsx'
import { NewsLine, useNews } from './ui/notify.tsx'
import { Notice, Select, usePageTitle } from './ui/parts.tsx'
import { ThemeSwitch } from './ui/theme.tsx'

function NotFound() {
  usePageTitle('Page not found')
  return <div className="card empty"><h1>Page not found</h1><p>The address may be wrong, or what it showed was deleted.</p><Link className="button" to="/runs">See all runs</Link></div>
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
  if (path === '/alerts') return <Alerts agents={agents} />
  if (path === '/runs') return <Runs agents={agents} />
  const [, section, id, ...rest] = path.split('/').map(decode)
  if (section === 'runs' && id && !rest.length) return <Run key={id} id={id} missing={<NotFound />} />
  if (section === 'conversations' && id && !rest.length) return <Conversation key={id} id={id} missing={<NotFound />} />
  if (path === '/problems') return <Problems />
  if (section === 'problems' && id && !rest.length) return <Problem key={id} id={id} missing={<NotFound />} />
  if (path === '/tests') return <Tests agents={agents} />
  if (path === '/tests/checks') return <Checks />
  if (path === '/tests/review') return <Review />
  if (section === 'tests' && id === 'sets' && rest.length === 1) return <TestSet key={rest[0]} id={rest[0]!} agents={agents} missing={<NotFound />} />
  if (section === 'experiments' && id && !rest.length) return <Experiment key={id} id={id} missing={<NotFound />} />
  if (path === '/prompts') return <Prompts />
  if (path === '/playground') return <Playground />
  if (section === 'prompts' && id && !rest.length) return <Prompt key={id} name={id} missing={<NotFound />} />
  if (path === '/security') return <Security agents={agents} />
  if (section === 'security' && id && !rest.length) return <AttackReport key={id} id={id} missing={<NotFound />} />
  if (path === '/settings') return <Settings agents={agents} />
  if (path === '/compare') return <Compare missing={<NotFound />} />
  return <NotFound />
}

const menu = [['/', 'Overview', 'overview'], ['/runs', 'Runs', 'runs'], ['/problems', 'Problems', 'problems'], ['/tests', 'Tests', 'tests'], ['/prompts', 'Prompts', 'prompts'], ['/security', 'Security', 'security'], ['/settings', 'Settings', 'settings']] as const

export function App() {
  const { path, query } = useAddress()
  const offline = useOffline()
  const { data: agents } = useData<AgentInfo[]>('agents', () => '/api/agents')
  const news = useNews()
  const agent = query.get('agent') ?? ''
  const keep = { agent, range: query.get('range') ?? undefined }

  // Keyboard and screen-reader users continue from the new page, not from the old link.
  useEffect(() => document.getElementById('main')?.focus({ preventScroll: true }), [path])

  const names = (agents ?? []).map((a) => a.agent)
  if (agent && !names.includes(agent)) names.push(agent)
  const listPage = path === '/' || path === '/runs' || path === '/problems'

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
              <Link to={withQuery(to, listPage && (to === '/' || to === '/runs' || to === '/problems') ? keep : {})} aria-current={(to === '/' ? path === '/' || path === '/alerts' : path.startsWith(to) || (to === '/runs' && /^\/(compare|conversations)/.test(path)) || (to === '/tests' && path.startsWith('/experiments')) || (to === '/prompts' && path === '/playground')) ? 'page' : undefined}><Icon name={icon} size={18} />{name}{to === '/' && news.alerts.length > 0 && <b className="count"><span className="hidden">, new alerts: </span>{news.alerts.length}</b>}</Link>
            </li>
          ))}
        </ul>
        <ThemeSwitch />
      </nav>
      <main id="main" tabIndex={-1}>
        {offline && <Notice kind="error">Clearun is not running. Start it with <code>npm start</code>. This page will continue by itself.</Notice>}
        <NewsLine {...news} />
        <Page path={path} agents={agents} />
      </main>
    </div>
  )
}
