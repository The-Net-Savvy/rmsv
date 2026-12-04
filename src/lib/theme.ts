import { useSyncExternalStore } from 'react'

export type Theme = 'light' | 'dark'

const KEY = 'roomsville:theme'
const media = window.matchMedia('(prefers-color-scheme: dark)')
const listeners = new Set<() => void>()

function stored(): Theme | null {
  const v = localStorage.getItem(KEY)
  return v === 'light' || v === 'dark' ? v : null
}

/** The saved choice, or the system preference when nothing has been picked yet. */
function current(): Theme {
  return stored() ?? (media.matches ? 'dark' : 'light')
}

function apply() {
  const t = current()
  document.documentElement.classList.toggle('dark', t === 'dark')
  document.documentElement.style.colorScheme = t
  listeners.forEach((l) => l())
}

// Follow the OS setting until the user picks a theme themselves.
media.addEventListener('change', () => { if (!stored()) apply() })
apply()

export const theme = {
  get: current,
  set(t: Theme) { localStorage.setItem(KEY, t); apply() },
  toggle() { theme.set(current() === 'dark' ? 'light' : 'dark') },
}

export function useTheme() {
  return useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => listeners.delete(cb) },
    current,
  )
}
