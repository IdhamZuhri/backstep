import { duration } from '../format.ts'
import { timeRange } from './layout.ts'
import { StepTree, type StepTreeProps } from './StepTree.tsx'

/** The step tree with a time bar for each step. */
export function Timeline(props: StepTreeProps) {
  const { start, end } = timeRange(props.run, props.tree)
  return (
    <>
      <div className="ruler" aria-hidden="true">
        <span />
        <span className="lane">{[0, 0.25, 0.5, 0.75].map((share) => <i key={share} style={{ left: `${share * 100}%` }}>{share ? duration(((end - start) / 1000) * share) : '0'}</i>)}</span>
        <span />
      </div>
      <StepTree {...props} timeline />
      <ul className="legend"><li className="key-model">AI model</li><li className="key-other">Other step</li><li className="key-error">Failed</li></ul>
    </>
  )
}
