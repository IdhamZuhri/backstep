import { useEffect, useRef, useState } from 'react'
import type { Rating } from '../../../server/types.ts'
import { change, type ApiError } from '../api.ts'
import { LongField } from '../ui/form.tsx'

type Values = Pick<Rating, 'thumb' | 'note' | 'corrected'>
export const NOTE_ID = 'rating-note'

/** Your own opinion of a run. It is saved by itself: buttons at once, text when you leave the box. Give it the run id as key. */
export function RatingForm({ runId, rating, onSaved, keys, press }: { runId: string; rating: Rating | null; onSaved: () => void; keys?: boolean; press?: { thumb: 'up' | 'down'; at: number } | null }) {
  const [values, setValues] = useState<Values>({ thumb: rating?.thumb ?? null, note: rating?.note ?? '', corrected: rating?.corrected ?? '' })
  const [state, setState] = useState('')
  // The newest values. Keys can come faster than the screen is drawn, so `values` may be a step behind.
  const newest = useRef(values)
  const saved = useRef(values)
  const last = useRef(Promise.resolve())

  const edit = (part: Partial<Values>) => setValues((newest.current = { ...newest.current, ...part }))
  const save = () => {
    const next = newest.current
    if (JSON.stringify(next) === JSON.stringify(saved.current)) return
    const before = saved.current
    saved.current = next
    // One after another, so an earlier answer can never overwrite a later one.
    last.current = last.current.then(async () => {
      try {
        await change('PUT', `/api/runs/${encodeURIComponent(runId)}/rating`, next)
        setState('Saved')
        onSaved()
      } catch (error) {
        saved.current = before
        setState(`Not saved: ${(error as ApiError).message}`)
      }
    })
  }
  const choose = (thumb: Values['thumb']) => {
    edit({ thumb })
    save()
  }
  const toggle = (thumb: 'up' | 'down') => choose(newest.current.thumb === thumb ? null : thumb)
  const pressedAt = press?.at
  useEffect(() => {
    if (press) choose(press.thumb)
  }, [pressedAt])

  return (
    <section className="card form" aria-label="Your opinion">
      <h2>Your opinion</h2>
      <div className="row">
        <button type="button" className="button choice-up" aria-pressed={values.thumb === 'up'} onClick={() => toggle('up')}>Good {keys && <kbd>1</kbd>}</button>
        <button type="button" className="button choice-down" aria-pressed={values.thumb === 'down'} onClick={() => toggle('down')}>Bad {keys && <kbd>2</kbd>}</button>
        <span className={state.startsWith('Not') ? 'status-error' : 'muted'} role="status">{state}</span>
      </div>
      <LongField id={NOTE_ID} label={keys ? 'Note (N)' : 'Note'} rows={2} value={values.note} onChange={(note) => edit({ note })} onBlur={save} />
      <LongField label="Corrected answer" rows={3} value={values.corrected} onChange={(corrected) => edit({ corrected })} onBlur={save} hint="What it should have said. It becomes the expected answer when you add this run to a test set." />
    </section>
  )
}
