import { useSyncExternalStore } from 'react'

/** '' follows the computer. The choice is saved in this browser; web/public/theme.js applies it before the page is drawn. */
export type Theme = '' | 'light' | 'dark'

const key = 'clearun-theme'
const listeners = new Set<() => void>()

function read(): Theme {
  try {
    const saved = localStorage.getItem(key)
    return saved === 'light' || saved === 'dark' ? saved : ''
  } catch {
    return ''
  }
}

function apply(theme: Theme): void {
  if (theme) document.documentElement.dataset.theme = theme
  else delete document.documentElement.dataset.theme
}

export function setTheme(theme: Theme): void {
  try {
    if (theme) localStorage.setItem(key, theme)
    else localStorage.removeItem(key)
  } catch {}
  apply(theme)
  listeners.forEach((listener) => listener())
}

// Another open tab changed the theme.
window.addEventListener('storage', (event) => {
  if (event.key !== key && event.key !== null) return
  apply(read())
  listeners.forEach((listener) => listener())
})

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export const useTheme = () => useSyncExternalStore(subscribe, read)

export const themes = [['', 'Same as this computer', 'Auto'], ['light', 'Light', 'Light'], ['dark', 'Dark', 'Dark']] as const

/** Always in the side bar, so the theme is one click away on every page. */
export function ThemeSwitch() {
  const theme = useTheme()
  return (
    <div className="theme-switch" role="group" aria-label="Theme">
      {themes.map(([id, name, short]) => (
        <button key={short} type="button" aria-pressed={id === theme} title={name} onClick={() => setTheme(id)}>{short}</button>
      ))}
    </div>
  )
}
