import { useSyncExternalStore } from 'react'
import type { Theme } from './theme'

/**
 * Runtime overrides for the four brand colours (see src/styles/theme.css).
 * Overrides are cached in localStorage and applied by injecting a <style> tag, so they
 * survive reloads and every derived token (hover, soft, border…) follows automatically.
 * Stage 15 (Brand & Content CMS) will load these from the server instead.
 */

export const BRAND_KEYS = ['primary', 'bg', 'surface', 'text'] as const
export type BrandKey = (typeof BRAND_KEYS)[number]
export type BrandTokens = Record<BrandKey, string>
export type BrandOverrides = Partial<Record<Theme, Partial<BrandTokens>>>

export const DEFAULT_BRAND: Record<Theme, BrandTokens> = {
  light: { primary: '#3b82f6', bg: '#eceef2', surface: '#ffffff', text: '#1e293b' },
  dark: { primary: '#4f8ff7', bg: '#0b0f17', surface: '#141a26', text: '#e1e6ee' },
}

const KEY = 'roomsville:brand-tokens'
const STYLE_ID = 'roomsville-brand-tokens'
const HEX = /^#[0-9a-f]{6}$/i
const listeners = new Set<() => void>()

let cached: BrandOverrides = read()

function read(): BrandOverrides {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as BrandOverrides
    // Drop anything that isn't a plain #rrggbb value, so a bad cache can't inject CSS.
    const clean: BrandOverrides = {}
    for (const mode of ['light', 'dark'] as const) {
      for (const k of BRAND_KEYS) {
        const v = raw?.[mode]?.[k]
        if (typeof v === 'string' && HEX.test(v)) (clean[mode] ??= {})[k] = v
      }
    }
    return clean
  } catch {
    return {}
  }
}

function css(o: BrandOverrides) {
  const block = (sel: string, t?: Partial<BrandTokens>) =>
    t && Object.keys(t).length ? `${sel}{${Object.entries(t).map(([k, v]) => `--${k}:${v}`).join(';')}}` : ''
  return block(':root:not(.dark)', o.light) + block(':root.dark', o.dark)
}

function apply() {
  let el = document.getElementById(STYLE_ID)
  if (!el) {
    el = document.createElement('style')
    el.id = STYLE_ID
    document.head.appendChild(el)
  }
  el.textContent = css(cached)
  listeners.forEach((l) => l())
}

function persist() {
  try { localStorage.setItem(KEY, JSON.stringify(cached)) } catch { /* storage full or blocked: keep in memory */ }
  apply()
}

apply()

export const brandTokens = {
  get: () => cached,
  /** Effective value for one token (override or default). */
  value: (mode: Theme, key: BrandKey) => cached[mode]?.[key] ?? DEFAULT_BRAND[mode][key],
  set(mode: Theme, key: BrandKey, value: string) {
    if (!HEX.test(value)) throw new Error(`"${value}" is not a #rrggbb colour`)
    cached = { ...cached, [mode]: { ...cached[mode], [key]: value.toLowerCase() } }
    persist()
  },
  reset(mode?: Theme) {
    cached = mode ? { ...cached, [mode]: {} } : {}
    persist()
  },
}

export function useBrandTokens() {
  return useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb) }, () => cached)
}

/** WCAG contrast ratio between two #rrggbb colours (1–21). Used to warn about unreadable brand choices. */
export function contrastRatio(a: string, b: string) {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!
  }
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m)
  return (x! + 0.05) / (y! + 0.05)
}
