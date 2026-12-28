import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import type { StepNode } from '../../../server/types.ts'
import { Icon } from '../ui/Icon.tsx'
import { Tabs } from '../ui/parts.tsx'
import { buildGraph, type GraphNode } from './graph.ts'

interface View { x: number; y: number; scale: number }

const PADDING = 20
const clampScale = (scale: number) => Math.min(2, Math.max(0.1, scale))

/** Shows the whole graph if it stays readable. Otherwise starts at the top left. */
function fit(nodes: GraphNode[], width: number, height: number): View {
  const right = Math.max(...nodes.map((n) => n.x + n.w), 1)
  const bottom = Math.max(...nodes.map((n) => n.y + n.h), 1)
  const scale = Math.min(1, Math.max(0.45, Math.min((width - PADDING * 2) / right, (height - PADDING * 2) / bottom)))
  return { x: Math.max(PADDING, (width - right * scale) / 2), y: Math.max(PADDING, (height - bottom * scale) / 2), scale }
}

function edgePath(from: GraphNode, to: GraphNode): string {
  if (to.x > from.x) {
    const [x1, y1, x2, y2] = [from.x + from.w, from.y + from.h / 2, to.x, to.y + to.h / 2]
    const middle = (x1 + x2) / 2
    return `M${x1} ${y1}C${middle} ${y1} ${middle} ${y2} ${x2 - 5} ${y2}`
  }
  const next = to.y > from.y && to.y - from.y <= from.h + 30
  if (next) return `M${from.x + 24} ${from.y + from.h}V${to.y - 5}`
  // Goes around the boxes between the two steps.
  const x = from.x + from.w
  const bend = x + 28 + Math.min(20, Math.abs(to.y - from.y) / 40)
  const [y1, y2] = to.y > from.y ? [from.y + from.h - 10, to.y + 10] : [from.y + 10, to.y + to.h - 10]
  return `M${x} ${y1}C${bend} ${y1} ${bend} ${y2} ${x + 5} ${y2}`
}

export function Graph({ tree, selected, onSelect }: { tree: StepNode[]; selected: string | undefined; onSelect: (id: string) => void }) {
  const [mode, setMode] = useState<'merged' | 'every'>('merged')
  const graph = useMemo(() => buildGraph(tree, mode), [tree, mode])
  const byId = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph])
  const box = useRef<SVGSVGElement>(null)
  const [size, setSize] = useState({ width: 800, height: 420 })
  const [moved, setMoved] = useState<View | null>(null) // until the reader moves it, the graph always fits
  const view = moved ?? fit(graph.nodes, size.width, size.height)
  const latest = useRef(view)
  latest.current = view

  const zoom = (factor: number, x = size.width / 2, y = size.height / 2) => {
    const old = latest.current
    const scale = clampScale(old.scale * factor)
    const share = scale / old.scale
    setMoved({ scale, x: x - (x - old.x) * share, y: y - (y - old.y) * share })
  }

  useEffect(() => {
    const element = box.current!
    const observer = new ResizeObserver(() => setSize({ width: element.clientWidth, height: element.clientHeight }))
    observer.observe(element)
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const area = element.getBoundingClientRect()
      zoom(Math.exp(-event.deltaY / 500), event.clientX - area.left, event.clientY - area.top)
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      observer.disconnect()
      element.removeEventListener('wheel', onWheel)
    }
  }, [])

  // Brings the chosen step into view, for example after "Go to error".
  useEffect(() => {
    const node = graph.nodes.find((n) => n.step_ids.includes(selected ?? ''))
    const element = box.current!
    if (!node) return
    const { x, y, scale } = latest.current
    const [width, height] = [element.clientWidth, element.clientHeight]
    const [left, top] = [x + node.x * scale, y + node.y * scale]
    if (left >= 0 && top >= 0 && left + node.w * scale <= width && top + node.h * scale <= height) return
    const near = Math.max(scale, 0.8)
    setMoved({ scale: near, x: width / 2 - (node.x + node.w / 2) * near, y: height / 2 - (node.y + node.h / 2) * near })
  }, [selected, mode]) // not on new steps, so a running run does not move the view

  const drag = useRef<{ x: number; y: number; view: View; active: boolean } | null>(null)
  const onPointerDown = (event: PointerEvent) => {
    if (event.button === 0) drag.current = { x: event.clientX, y: event.clientY, view: latest.current, active: false }
  }
  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const from = drag.current
    if (!from) return
    const [dx, dy] = [event.clientX - from.x, event.clientY - from.y]
    if (!from.active && Math.hypot(dx, dy) < 4) return
    if (!from.active) {
      from.active = true
      event.currentTarget.setPointerCapture(event.pointerId) // a click must not follow a drag
    }
    setMoved({ ...from.view, x: from.view.x + dx, y: from.view.y + dy })
  }
  const stopDrag = () => void (drag.current = null)

  const choose = (node: GraphNode) => {
    const at = node.step_ids.indexOf(selected ?? '')
    onSelect(node.step_ids[(at + 1) % node.step_ids.length]!)
  }

  // Draw only what can be seen, so a run with thousands of steps stays smooth.
  const [left, top] = [-view.x / view.scale - 60, -view.y / view.scale - 60]
  const [right, bottom] = [left + size.width / view.scale + 120, top + size.height / view.scale + 120]
  const nodes = graph.nodes.filter((n) => n.x + n.w > left && n.x < right && n.y + n.h > top && n.y < bottom)
  const edges = graph.edges.flatMap((edge) => {
    const [from, to] = [byId.get(edge.from)!, byId.get(edge.to)!]
    const hidden = Math.max(from.y, to.y) + from.h < top || Math.min(from.y, to.y) > bottom || Math.max(from.x, to.x) + from.w < left || Math.min(from.x, to.x) > right
    return hidden ? [] : [{ ...edge, path: edgePath(from, to) }]
  })

  return (
    <div className="graph">
      <div className="graph-bar">
        <Tabs label="Graph detail" tabs={[['merged', 'Join repeated steps'], ['every', 'Show every step']]} value={mode} onChange={(next) => { setMode(next); setMoved(null) }} />
        <span className="row">
          <button type="button" className="button small" aria-label="Zoom out" onClick={() => zoom(1 / 1.3)}>-</button>
          <button type="button" className="button small" aria-label="Zoom in" onClick={() => zoom(1.3)}>+</button>
          <button type="button" className="button small" disabled={!moved} onClick={() => setMoved(null)}>Fit</button>
        </span>
      </div>
      <svg
        ref={box} role="group" aria-label={`Graph of ${graph.nodes.length} boxes. The Tree view shows the same steps as a list.`}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={stopDrag} onPointerCancel={stopDrag}
      >
        <defs>
          <marker id="arrow" viewBox="0 0 8 8" refX="4" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 8 4 0 8z" /></marker>
        </defs>
        <g transform={`translate(${view.x} ${view.y}) scale(${view.scale})`}>
          {edges.map((edge) => <path key={`${edge.from} ${edge.to}`} className="edge" d={edge.path} markerEnd="url(#arrow)" />)}
          {nodes.map((node) => (
            <g
              key={node.id} role="button" tabIndex={0} transform={`translate(${node.x} ${node.y})`}
              className={`box ${node.errors ? 'box-error' : ''} ${node.step_ids.includes(selected ?? '') ? 'box-chosen' : ''}`}
              aria-label={`${node.label}, ${node.type}${node.count > 1 ? `, ${node.count} times` : ''}${node.errors ? `, ${node.errors} failed` : ''}`}
              onClick={() => choose(node)}
              onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); choose(node) } }}
            >
              <rect width={node.w} height={node.h} rx="7" />
              <foreignObject width={node.w} height={node.h}>
                <div className="box-text">
                  <Icon name={node.type} size={16} /><span className="step-label" title={node.label}>{node.label}</span>
                  {node.errors > 0 && <span className="status-error"><Icon name="error" size={15} /></span>}
                  {node.count > 1 && <b>x{node.count}</b>}
                </div>
              </foreignObject>
            </g>
          ))}
        </g>
      </svg>
      <p className="muted">Drag to move, scroll to zoom. Click a box to see its step. Click again for the next repeat.</p>
    </div>
  )
}
