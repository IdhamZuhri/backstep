const paths = {
  back: 'M19 18v-5a3.500 3.500 0 0 0-3.500-3.500H5M9.500 5 5 9.500 9.500 14',
  overview: 'M4 20V10M10 20V4M16 20v-8M21 20H3',
  runs: 'M8 6h13M8 12h13M8 18h13M3.500 6h.01M3.500 12h.01M3.500 18h.01',
  settings: 'M4 7h9M19 7h1M4 17h1M11 17h9M16 4.500v5M8 14.500v5',
  ok: 'M5 12.500 10 17.500 19.500 7',
  error: 'M12 7v6M12 17h.01M12 3l9.500 17h-19z',
  running: 'M12 3a9 9 0 1 0 9 9',
  interrupted: 'M9 8v8M15 8v8',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM20.500 20.500 16 16',
  agent: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4.500 20.500a7.500 7.500 0 0 1 15 0',
  model: 'M4 5h16v11H9l-5 4z',
  tool: 'M14.500 6.500a4 4 0 0 1 5-1l-2.500 2.500 1.500 1.500L21 7a4 4 0 0 1-5.500 5L8 19.500 4.500 16 12 8.500a4 4 0 0 1 2.500-2Z',
  other: 'M12 8.500a3.500 3.500 0 1 0 0 7 3.500 3.500 0 0 0 0-7Z',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  down: 'm6 9 6 6 6-6',
  right: 'm9 6 6 6-6 6',
  close: 'M6 6l12 12M18 6 6 18',
} as const

export type IconName = keyof typeof paths

/** Decorative. The meaning is always written beside it or given as a label on the control. */
export const Icon = ({ name, size = 16 }: { name: IconName; size?: number }) => (
  <svg className={`icon icon-${name}`} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path d={paths[name]} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)
