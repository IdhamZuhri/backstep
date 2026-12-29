import { useMemo, useState } from 'react'
import { readRef } from '../../../server/prompts/text.ts'
import type { PromptSummary } from '../../../server/types.ts'
import { plural } from '../format.ts'
import { Link } from '../router.tsx'
import { diffText, type DiffLine } from './diff.ts'

export const promptPath = (name: string, version?: number) => `/prompts/${name}${version === undefined ? '' : `?v=${version}`}`

/** Leads to the prompt version. Any other text is shown as it is. */
export function PromptLink({ of }: { of: string }) {
  const ref = readRef(of)
  return ref ? <Link to={promptPath(ref.name, ref.version)}>{of}</Link> : <>{of}</>
}

const MOST = 30
/** Every version to choose from, newest first. `also` is offered even when it is older or hidden. */
export function promptOptions(prompts: PromptSummary[], also: string[] = []): [string, string][] {
  const all = prompts.flatMap((p) => Array.from({ length: Math.min(p.newest, MOST) }, (_, i): [string, string] => {
    const version = p.newest - i
    return [`${p.name}@${version}`, `${p.name}@${version}${version === p.live ? ' (live)' : ''}`]
  }))
  const live = prompts.filter((p) => p.live).map((p) => `${p.name}@${p.live}`)
  for (const ref of new Set([...also, ...live])) if (ref && !all.some(([id]) => id === ref)) all.push([ref, live.includes(ref) ? `${ref} (live)` : ref])
  return all
}

/** Shows the text with its variables marked. */
export const PromptText = ({ text }: { text: string }) => (
  <div className="content prose">{text.split(/(\{\{\s*[A-Za-z_][A-Za-z0-9_]*\s*\}\})/).map((part, i) => (i % 2 ? <span key={i} className="variable">{part}</span> : part))}</div>
)

const NEAR = 3
const words = { same: '', added: 'Added: ', removed: 'Removed: ' }

export function DiffView({ before, after }: { before: string; after: string }) {
  const [all, setAll] = useState(false)
  const lines = useMemo(() => diffText(before, after), [before, after])
  const rows = useMemo(() => {
    const near = new Set<number>()
    lines.forEach((line, i) => { if (line.kind !== 'same') for (let n = i - NEAR; n <= i + NEAR; n++) near.add(n) })
    const result: (DiffLine | number)[] = [] // a number stands for that many equal lines
    lines.forEach((line, i) => {
      if (all || near.has(i)) return void result.push(line)
      if (typeof result.at(-1) === 'number') result[result.length - 1] = (result.at(-1) as number) + 1
      else result.push(1)
    })
    return result
  }, [lines, all])
  if (before === after) return <p className="muted">The texts are the same.</p>
  return (
    <>
      <div className="diff" tabIndex={0} role="region" aria-label="Changes">
        {rows.map((row, i) => (typeof row === 'number' ? <div key={i} className="diff-skip">{plural(row, 'equal line')}</div> : (
          <div key={i} className={`diff-line diff-${row.kind}`}>
            <span>{row.kind !== 'same' && <span className="hidden">{words[row.kind]}</span>}{row.parts.map((p, n) => (p.changed ? <mark key={n}>{p.text}</mark> : p.text))}</span>
          </div>
        )))}
      </div>
      {(all || rows.some((row) => typeof row === 'number')) && <label className="tick"><input type="checkbox" checked={all} onChange={(event) => setAll(event.target.checked)} />Show equal lines</label>}
    </>
  )
}
