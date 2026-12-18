import { useSyncExternalStore } from 'react'
import type { Theme } from './theme'
import type { Brand } from './types'

/**
 * The four brand colours per mode (see src/styles/theme.css), applied at runtime by injecting a <style>
 * tag, so every derived token (hover, soft, border…) follows automatically.
 *
 * Since Stage 15 they come from the server (GET /site → `BrandWebsiteProvider`, saved by the main admin
 * on Brand & content). The last brand seen is cached in localStorage so the first paint already has it.
 * The Brand & content editor shows unsaved colours through `preview`, which is never stored.
 */

export const BRAND_KEYS = ['primary', 'bg', 'surface', 'text'] as const
export type BrandKey = (typeof BRAND_KEYS)[number]
export type BrandTokens = Record<BrandKey, string>

export const DEFAULT_BRAND: Record<Theme, BrandTokens> = {
  light: { primary: '#3b82f6', bg: '#eceef2', surface: '#ffffff', text: '#1e293b' },
  dark: { primary: '#4f8ff7', bg: '#0b0f17', surface: '#141a26', text: '#e1e6ee' },
}

const KEY = 'roomsville:brand-tokens'
const STYLE_ID = 'roomsville-brand-tokens'
const HEX = /^#[0-9a-f]{6}$/i
const listeners = new Set<() => void>()

/** Only complete, plain #rrggbb sets are accepted, so a bad cache or response can't inject CSS. */
export function cleanBrand(raw: unknown): Brand | null {
  const r = raw as Partial<Record<Theme, Partial<BrandTokens>>> | null
  const out = {} as Brand
  for (const mode of ['light', 'dark'] as const) {
    const set = {} as BrandTokens
    for (const k of BRAND_KEYS) {
      const v = r?.[mode]?.[k]
      if (typeof v !== 'string' || !HEX.test(v)) return null
      set[k] = v.toLowerCase()
    }
    out[mode] = set
  }
  return out
}

function readCache(): Brand {
  try { return cleanBrand(JSON.parse(localStorage.getItem(KEY) ?? 'null')) ?? DEFAULT_BRAND } catch { return DEFAULT_BRAND }
}

let site: Brand = readCache()
let preview: Brand | null = null
/** A hotel's own site: its main colour over the Roomsville brand (per mode; null keeps Roomsville's). Never cached. */
let hotel: Record<Theme, string | null> = { light: null, dark: null }
const withHotel = (b: Brand): Brand => ({
  light: hotel.light ? { ...b.light, primary: hotel.light } : b.light,
  dark: hotel.dark ? { ...b.dark, primary: hotel.dark } : b.dark,
})
/** The colours on screen now, kept as one object so useSyncExternalStore sees a stable snapshot. */
let shown: Brand = site

const sameBrand = (a: Brand, b: Brand) => BRAND_KEYS.every((k) => a.light[k] === b.light[k] && a.dark[k] === b.dark[k])

function css(b: Brand) {
  const block = (sel: string, t: BrandTokens, d: BrandTokens) => {
    const changed = BRAND_KEYS.filter((k) => t[k] !== d[k])
    return changed.length ? `${sel}{${changed.map((k) => `--${k}:${t[k]}`).join(';')}}` : ''
  }
  return block(':root:not(.dark)', b.light, DEFAULT_BRAND.light) + block(':root.dark', b.dark, DEFAULT_BRAND.dark)
}

function apply() {
  let el = document.getElementById(STYLE_ID)
  if (!el) {
    el = document.createElement('style')
    el.id = STYLE_ID
    document.head.appendChild(el)
  }
  shown = preview ?? withHotel(site)
  el.textContent = css(shown)
  listeners.forEach((l) => l())
}

apply()

export const brandTokens = {
  /** The colours on screen now (the editor's preview, else the site's). */
  get: (): Brand => shown,
  value: (mode: Theme, key: BrandKey) => shown[mode][key],
  /** The site's saved brand (from GET /site): applied and cached for the next first paint. */
  setSite(brand: Brand) {
    const clean = cleanBrand(brand)
    if (!clean || sameBrand(clean, site)) return
    site = clean
    try { localStorage.setItem(KEY, JSON.stringify(site)) } catch { /* storage full or blocked: keep in memory */ }
    apply()
  },
  /** On a hotel's own site: its main colour for light and dark mode (#rrggbb, or null for Roomsville's). */
  setHotel(light: string | null, dark: string | null) {
    const ok = (v: string | null) => (v && HEX.test(v) ? v.toLowerCase() : null)
    const next = { light: ok(light), dark: ok(dark) }
    if (next.light === hotel.light && next.dark === hotel.dark) return
    hotel = next
    apply()
  },
  /** Unsaved colours from the editor; null goes back to the saved brand. Never stored. */
  preview(brand: Brand | null) {
    preview = brand ? cleanBrand(brand) : null
    apply()
  },
}

export function useBrandTokens() {
  return useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb) }, () => shown)
}

/** WCAG contrast ratio between two #rrggbb colours (1–21). Mirrors `app.contrast_ratio` in Postgres. */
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

/** The readability rules Postgres enforces (`app.check_site_settings`, RVW01), checked here for instant feedback. */
export const CONTRAST_RULES = [
  { fg: 'text', bg: 'bg', min: 4.5, label: 'Text on the background' },
  { fg: 'text', bg: 'surface', min: 4.5, label: 'Text on cards' },
  { fg: '#ffffff', bg: 'primary', min: 3, label: 'White button text on primary' },
  { fg: 'primary', bg: 'surface', min: 3, label: 'Primary on cards' },
] as const

export function contrastChecks(set: BrandTokens) {
  const pick = (k: string) => (k.startsWith('#') ? k : set[k as BrandKey])
  return CONTRAST_RULES.map((r) => {
    const ratio = HEX.test(pick(r.fg)) && HEX.test(pick(r.bg)) ? contrastRatio(pick(r.fg), pick(r.bg)) : 0
    return { ...r, ratio, ok: ratio >= r.min }
  })
}
