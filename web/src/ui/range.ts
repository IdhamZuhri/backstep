export const ranges = [['1h', 'Last hour'], ['24h', 'Last 24 hours'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['all', 'All time']] as const
export const DEFAULT_RANGE = '7d'

/** Start of the range in microseconds. Ranges of days start at local midnight. */
export function rangeStart(range: string, now = new Date()): number | undefined {
  if (range === 'all') return undefined
  if (range === '1h') return (now.getTime() - 3_600_000) * 1000
  if (range === '24h') return (now.getTime() - 86_400_000) * 1000
  const days = range === '30d' ? 30 : 7
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1).getTime() * 1000
}
