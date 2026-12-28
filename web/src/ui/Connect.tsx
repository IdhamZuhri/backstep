import { useState } from 'react'
import { useData } from '../api.ts'
import { Code, Tabs } from './parts.tsx'

const kinds = [['python', 'Python'], ['javascript', 'JavaScript'], ['otel', 'OpenTelemetry'], ['sample', 'Sample agent']] as const

const isWindows = navigator.userAgent.includes('Windows')
const setVariable = (name: string, value: string) => (isWindows ? `$env:${name}="${value}"` : `export ${name}="${value}"`)

export function Connect() {
  const { data } = useData<{ url: string; key: string }>('settings', () => '/api/settings', 0)
  const [kind, setKind] = useState<(typeof kinds)[number][0]>('python')
  if (!data) return null

  const variables = [setVariable('BACKSTEP_URL', data.url), setVariable('BACKSTEP_KEY', data.key)].join('\n')
  const steps: Record<typeof kind, [string, string][]> = {
    python: [
      ['Copy kits/python/backstep.py into your agent\'s folder, then add this to your code:', 'from backstep import trace, step\n\n@trace(agent="my-agent", version="1.0")\ndef answer(question):\n    with step("search", type="tool", input=question) as s:\n        s.output = search(question)\n    return reply(s.output)'],
      ['In the terminal where you start your agent, set these first:', variables],
    ],
    javascript: [
      ['Copy kits/js/backstep.ts into your agent\'s folder, then add this to your code:', "import { trace, step } from './backstep.ts'\n\nconst answer = trace({ agent: 'my-agent', version: '1.0' }, async (question) => {\n  const found = await step('search', { type: 'tool', input: question }, () => search(question))\n  return reply(found)\n})"],
      ['In the terminal where you start your agent, set these first:', variables],
    ],
    otel: [
      ['If your framework already supports OpenTelemetry, set these before starting your agent:', [
        setVariable('OTEL_EXPORTER_OTLP_TRACES_ENDPOINT', `${data.url}/v1/traces`),
        setVariable('OTEL_EXPORTER_OTLP_TRACES_HEADERS', `Authorization=Bearer%20${data.key}`),
        setVariable('OTEL_EXPORTER_OTLP_TRACES_PROTOCOL', 'http/protobuf'),
      ].join('\n')],
    ],
    sample: [
      ['Open a terminal in the Backstep folder and run this. It uses fake shop data and needs no AI model:', `${variables}\npython examples/shop-agent/agent.py "Can I return order 1042?"`],
    ],
  }

  return (
    <section className="card connect">
      <h2>Connect your first agent</h2>
      <p className="muted">Runs appear here a moment after your agent works. This page updates by itself.</p>
      <Tabs label="How to connect" tabs={kinds} value={kind} onChange={setKind} />
      <ol>
        {steps[kind].map(([text, code]) => <li key={text}><p>{text}</p><Code text={code} /></li>)}
      </ol>
    </section>
  )
}
