import type { ExampleScore } from '../../../server/types.ts'
import type { Verdict } from '../../../server/checks/types.ts'
import { Icon } from '../ui/Icon.tsx'

const looks = {
  pass: ['Pass', 'ok'], fail: ['Fail', 'error'], unstable: ['Unstable', 'unstable'], unsure: ['Unsure', 'unsure'], not_judged: ['Not judged', 'minus'],
} as const

/** Always a word and an icon, so colour is never the only sign. */
export const VerdictMark = ({ value }: { value: Verdict | ExampleScore['state'] }) => (
  <span className={`status verdict-${value}`}><Icon name={looks[value][1]} size={14} />{looks[value][0]}</span>
)
