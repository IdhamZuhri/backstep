import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { RunRow, StepNode } from '../../../server/types.ts'
import { between, duration } from '../format.ts'
import { Icon } from '../ui/Icon.tsx'
import { statusWords } from '../ui/parts.tsx'
import { flattenTree, timelineBars, type TreeRow } from './layout.ts'

const ROW = 32
const EXTRA = 10

export interface StepTreeProps {
  run: RunRow
  tree: StepNode[]
  selected: string | undefined
  onSelect: (id: string) => void
  collapsed: ReadonlySet<string>
  onCollapse: (id: string, collapsed: boolean) => void
  /** Adds a time bar to each step. */
  timeline?: boolean
}

/** Draws only the rows that can be seen, so runs with thousands of steps stay fast. */
export function StepTree({ run, tree, selected, onSelect, collapsed, onCollapse, timeline }: StepTreeProps) {
  const box = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ top: 0, height: 600 })
  const rows = useMemo(() => flattenTree(tree, collapsed), [tree, collapsed])
  const bars = useMemo(() => new Map(timeline ? timelineBars(run, tree).map((bar) => [bar.id, bar]) : []), [run, tree, timeline])
  const at = rows.findIndex((row) => row.step.id === selected)

  useEffect(() => {
    const element = box.current!
    const measure = () => setView((old) => (old.height === element.clientHeight ? old : { ...old, height: element.clientHeight }))
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const element = box.current!
    if (at < 0) return
    if (at * ROW < element.scrollTop) element.scrollTop = at * ROW
    else if ((at + 1) * ROW > element.scrollTop + element.clientHeight) element.scrollTop = (at + 1) * ROW - element.clientHeight
  }, [at])

  const parentOf = (index: number) => {
    const depth = rows[index]!.depth
    for (let i = index - 1; i >= 0; i--) if (rows[i]!.depth < depth) return i
    return index
  }
  const onKeyDown = (event: KeyboardEvent) => {
    const row = rows[at]
    let to = at
    if (event.key === 'ArrowDown') to = at + 1
    else if (event.key === 'ArrowUp') to = Math.max(0, at - 1)
    else if (event.key === 'Home') to = 0
    else if (event.key === 'End') to = rows.length - 1
    else if (event.key === 'ArrowRight' && row?.step.children.length) {
      if (collapsed.has(row.step.id)) onCollapse(row.step.id, false)
      else to = at + 1
    } else if (event.key === 'ArrowLeft' && row) {
      if (row.step.children.length && !collapsed.has(row.step.id)) onCollapse(row.step.id, true)
      else to = parentOf(at)
    } else return
    event.preventDefault()
    const next = rows[Math.min(to, rows.length - 1)]
    if (next) onSelect(next.step.id)
  }

  const first = Math.max(0, Math.floor(view.top / ROW) - EXTRA)
  const last = Math.min(rows.length, Math.ceil((view.top + view.height) / ROW) + EXTRA)
  return (
    <div
      ref={box} className={`steps ${timeline ? 'steps-timeline' : ''}`} role="tree" aria-label="Steps" tabIndex={0} onKeyDown={onKeyDown}
      aria-activedescendant={at >= 0 ? `step-${at}` : undefined}
      onScroll={(event) => setView({ top: event.currentTarget.scrollTop, height: event.currentTarget.clientHeight })}
    >
      <div style={{ height: rows.length * ROW, position: 'relative' }}>
        {rows.slice(first, last).map((row, i) => (
          <Row key={row.step.id} row={row} index={first + i} chosen={first + i === at} open={!collapsed.has(row.step.id)} onSelect={onSelect} onCollapse={onCollapse}>
            {timeline && <Bar step={row.step} bar={bars.get(row.step.id)} />}
          </Row>
        ))}
      </div>
    </div>
  )
}

const Bar = ({ step, bar }: { step: StepNode; bar: { left: number; width: number } | undefined }) =>
  bar ? <span className="lane"><i className={step.status === 'error' ? 'mark-error' : step.type === 'model' ? 'mark-model' : ''} style={{ left: `${bar.left}%`, width: `${bar.width}%` }} /></span> : null

function Row({ row: { step, depth }, index, chosen, open, onSelect, onCollapse, children }: {
  row: TreeRow; index: number; chosen: boolean; open: boolean; onSelect: (id: string) => void; onCollapse: (id: string, collapsed: boolean) => void; children: ReactNode
}) {
  const parent = step.children.length > 0
  const time = duration(between(step.start_us, step.end_us))
  return (
    <div
      id={`step-${index}`} role="treeitem" aria-level={depth + 1} aria-selected={chosen} aria-expanded={parent ? open : undefined}
      aria-label={`${step.name}, ${step.type}, ${statusWords[step.status]}, ${time}`}
      className="step-row" style={{ top: index * ROW, height: ROW }} onClick={() => onSelect(step.id)}
    >
      <span className="step-name" style={{ paddingLeft: 4 + Math.min(depth, 12) * 14 }}>
        <span className="twist" onClick={(event) => { if (parent) { event.stopPropagation(); onCollapse(step.id, open) } }}>{parent && <Icon name={open ? 'down' : 'right'} size={14} />}</span>
        <Icon name={step.type} size={15} />
        <span className="step-label" title={step.name}>{step.name}</span>
        {(step.status === 'error' || step.note) && <span className={step.status === 'error' ? 'status-error' : 'status-interrupted'}><Icon name="error" size={14} /></span>}
      </span>
      {children}
      <span className="step-time">{time}</span>
    </div>
  )
}
