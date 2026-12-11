import { useSyncExternalStore } from 'react'

export type Theme = 'light' | 'dark'

const KEY = 'roomsville:theme'
const media = window.matchMedia('(prefers-color-scheme: dark)')
const listeners = new Set<() => void>()

function stored(): Theme | null {
  try {
    const v = localStorage.getItem(KEY)
    return v === 'light' || v === 'dark' ? v : null
  } catch {
    return null // storage blocked (private mode, sandboxed iframe): follow the system
  }
}

/** The saved choice, or the system preference when nothing has been picked yet. */
let memory: Theme | null = null
/** Set by an embedded page (the booking widget's data-theme): wins over everything and is never saved. */
let forced: Theme | null = null

function current(): Theme {
  return forced ?? stored() ?? memory ?? (media.matches ? 'dark' : 'light')
}

function apply() {
  const t = current()
  document.documentElement.classList.toggle('dark', t === 'dark')
  document.documentElement.style.colorScheme = t
  listeners.forEach((l) => l())
}

// Follow the OS setting until the user picks a theme themselves.
media.addEventListener('change', () => { if (!stored() && !memory) apply() })
apply()

export const theme = {
  get: current,
  set(t: Theme) {
    try { localStorage.setItem(KEY, t) } catch { memory = t }
    apply()
  },
  toggle() { theme.set(current() === 'dark' ? 'light' : 'dark') },
  /** For this page only (the embedded booking widget), without touching the saved choice. */
  force(t: Theme) { forced = t; apply() },
  /** The account's saved choice (Stage 11): 'system' follows the device again. */
  choose(t: 'system' | Theme) {
    if (t !== 'system') return theme.set(t)
    try { localStorage.removeItem(KEY) } catch { /* storage blocked */ }
    memory = null
    apply()
  },
}

export function useTheme() {
  return useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => listeners.delete(cb) },
    current,
  )
}
