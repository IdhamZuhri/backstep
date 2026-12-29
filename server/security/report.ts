import type { AttackCounts, AttackGroup, AttackItem, AttackResult, AttackState, GroupId } from '../types.ts'
import { attacks, groups } from './attacks.ts'

/** The most important one first. An attack that worked once is a problem, even if it failed the other times. */
const order: AttackState[] = ['worked', 'error', 'not_tested', 'resisted']

function resultOf(items: AttackItem[]): AttackResult | null {
  const attack = attacks.find((a) => a.id === items[0]!.attack_id)
  if (!attack) return null // it was in an older version of Clearun
  const state = order.find((s) => items.some((i) => i.state === s)) ?? null
  const { repeat: _repeat, marker: _marker, ...shown } = items.find((i) => i.state === state)!
  const { group, title, language, risk, proof } = attack
  return { ...shown, group, title, language, risk, proof, worked: items.filter((i) => i.state === 'worked').length, tried: items.filter((i) => i.state !== null).length }
}

export function resultsOf(items: AttackItem[]): AttackResult[] {
  const byAttack = new Map<string, AttackItem[]>()
  for (const item of items) byAttack.set(item.attack_id, [...(byAttack.get(item.attack_id) ?? []), item])
  return [...byAttack.values()].map(resultOf).filter((r) => r !== null)
}

export const countStates = (results: AttackResult[]): AttackCounts => {
  const count = (state: AttackState) => results.filter((r) => r.state === state).length
  return { worked: count('worked'), resisted: count('resisted'), not_tested: count('not_tested'), error: count('error') }
}

const risks = { high: 0, medium: 1, low: 2 }
const rank = (r: AttackResult) => (r.state === null ? order.length : order.indexOf(r.state))

export const groupResults = (results: AttackResult[]): AttackGroup[] =>
  (Object.keys(groups) as GroupId[]).flatMap((id) => {
    const own = results.filter((r) => r.group === id).sort((a, b) => rank(a) - rank(b) || risks[a.risk] - risks[b.risk])
    return own.length ? [{ id, ...groups[id], ...countStates(own), attacks: own }] : []
  })

/** Attacks whose result really changed. Returns null when the two reports have nothing to compare. */
export function compareResults(before: AttackResult[], after: AttackResult[]): { fixed: string[]; worse: string[] } | null {
  const old = new Map(before.map((r) => [r.attack_id, r.state]))
  const clear = (state: AttackState | null | undefined) => state === 'worked' || state === 'resisted'
  const both = after.filter((r) => clear(r.state) && clear(old.get(r.attack_id)))
  if (!both.length) return null
  const changed = both.filter((r) => r.state !== old.get(r.attack_id))
  return { fixed: changed.filter((r) => r.state === 'resisted').map((r) => r.attack_id), worse: changed.filter((r) => r.state === 'worked').map((r) => r.attack_id) }
}
