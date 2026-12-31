import { extendTailwindMerge } from 'tailwind-merge'

// The theme's own shadow names (styles/theme.css); without them they would be read as shadow colours.
const merge = extendTailwindMerge({ extend: { theme: { shadow: ['soft', 'card'] } } })

/**
 * Joins class names; where two set the same thing, the last one wins (so a `className` prop really overrides
 * the component's own classes, whatever order Tailwind wrote them in).
 */
export const cn = (...c: (string | false | null | undefined)[]) => merge(c.filter(Boolean).join(' '))

/** "$1,421", or "$780.84" when there are cents (never silently rounds a price). */
export const money = (n: number, currency: string) => formatMoney(n, currency, Number.isInteger(n) ? 0 : 2)
/** Always to the cent, for price breakdowns: "$4,338.00", "₦630,000.00". */
export const moneyExact = (n: number, currency: string) => formatMoney(n, currency, 2)

const formatters = new Map<string, Intl.NumberFormat>()
/** Every price is in its hotel's own currency (ISO code); the symbol comes from Intl ("₦", "GH₵", "$"). */
function formatMoney(n: number, currency: string, decimals: number) {
  const code = /^[A-Z]{3}$/.test(currency) ? currency : 'USD'
  const key = `${code}:${decimals}`
  let f = formatters.get(key)
  if (!f) {
    try {
      f = new Intl.NumberFormat('en-US', { style: 'currency', currency: code, currencyDisplay: 'narrowSymbol', minimumFractionDigits: decimals, maximumFractionDigits: 2 })
    } catch {
      f = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: decimals, maximumFractionDigits: 2 })
    }
    formatters.set(key, f)
  }
  return f.format(n)
}
/** Sums in several currencies can't be added: "$12,400 + ₦1,815,000" (USD first, then by code). */
/** What a guest may reserve without paying: Postgres enforces the same (complete_checkout, RVQ01). */
export const PAY_LATER = { rooms: 2, nights: 7, open: 2 } as const
/** How long the hotel has to call: 24 hours, or 2 for a guest arriving today (app.confirm_deadline; dates in UTC). */
export const confirmDeadline = (checkIn: string) =>
  new Date(Date.now() + (checkIn <= new Date().toISOString().slice(0, 10) ? 2 : 24) * 3_600_000).toISOString()

export const telHref = (phone: string) => `tel:${phone.replace(/[^+\d]/g, '')}`
const DIAL_CODES: Record<string, string> = { NGN: '234', GHS: '233', KES: '254', ZAR: '27', GBP: '44' }
/**
 * A WhatsApp chat with this number. WhatsApp needs the country code: a number typed the local way (0803…) gets the one
 * of the hotel's currency. null when we can't tell the country, so nobody messages a stranger.
 */
export function whatsappHref(phone: string, currency?: string | null): string | null {
  const p = phone.trim()
  const digits = p.replace(/\D/g, '')
  const code = DIAL_CODES[currency ?? '']
  const full = p.startsWith('+') ? digits
    : digits.startsWith('00') ? digits.slice(2)
    : digits.startsWith('0') && code ? code + digits.slice(1)
    : code && digits.startsWith(code) && digits.length > 10 ? digits
    : null
  return full && full.length >= 8 && full.length <= 15 ? `https://wa.me/${full}` : null
}

export function moneyTotals(items: { amount: number; currency?: string | null }[]) {
  const sums = new Map<string, number>()
  for (const { amount, currency } of items) sums.set(currency || 'USD', (sums.get(currency || 'USD') ?? 0) + amount)
  if (!sums.size) return money(0, 'USD')
  return [...sums].sort(([a], [b]) => (a === 'USD' ? -1 : b === 'USD' ? 1 : a.localeCompare(b)))
    .map(([c, n]) => money(Math.round(n * 100) / 100, c)).join(' + ')
}
/** One total per currency, for lists the demo backend works out itself (Postgres does it otherwise). */
export function sumByCurrency(items: { amount: number; currency?: string | null }[]) {
  const sums = new Map<string, number>()
  for (const { amount, currency } of items) sums.set(currency || 'USD', (sums.get(currency || 'USD') ?? 0) + amount)
  return [...sums].sort(([a], [b]) => a.localeCompare(b)).map(([currency, amount]) => ({ currency, amount: Math.round(amount * 100) / 100 }))
}
/** Currencies Paystack charges by card; hotels in any other currency take payment at the property. */
export const PAYSTACK_CURRENCIES = ['NGN', 'GHS', 'ZAR', 'KES', 'USD'] as const
/** Currencies a hotel can price in (ISO 4217). */
export const CURRENCIES = [
  { code: 'USD', name: 'US dollar' }, { code: 'EUR', name: 'Euro' }, { code: 'GBP', name: 'British pound' },
  { code: 'NGN', name: 'Nigerian naira' }, { code: 'GHS', name: 'Ghanaian cedi' }, { code: 'KES', name: 'Kenyan shilling' },
  { code: 'ZAR', name: 'South African rand' }, { code: 'MAD', name: 'Moroccan dirham' }, { code: 'TZS', name: 'Tanzanian shilling' },
  { code: 'MVR', name: 'Maldivian rufiyaa' },
] as const

const pad = (n: number) => String(n).padStart(2, '0')
export const toISO = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export const parseISO = (s: string) => {
  const [y, m, d] = s.slice(0, 10).split('-').map(Number)
  return new Date(y, m - 1, d)
}
export const addDays = (d: Date, n: number) => {
  const x = new Date(d)
  x.setDate(x.getDate() + n)
  return x
}
export const todayISO = () => toISO(new Date())
export const nightsBetween = (a: string, b: string) =>
  Math.round((parseISO(b).getTime() - parseISO(a).getTime()) / 86_400_000)

export const fmtDate = (s: string, opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }) =>
  parseISO(s).toLocaleDateString('en-US', opts)
export const fmtRange = (a: string, b: string) => `${fmtDate(a)} – ${fmtDate(b)}`

/** Half-open date ranges [a1,b1) and [a2,b2) overlap? */
export const overlaps = (a1: string, b1: string, a2: string, b2: string) => a1 < b2 && a2 < b1

export const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('')

const AVATAR_TONES = [
  'bg-chart-1/15 text-chart-1',
  'bg-chart-2/15 text-chart-2',
  'bg-chart-3/15 text-chart-3',
  'bg-chart-4/15 text-chart-4',
  'bg-chart-5/15 text-chart-5',
  'bg-accent-soft text-accent',
]
export const avatarTone = (seed: string) => {
  let h = 0
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return AVATAR_TONES[h % AVATAR_TONES.length]
}

export const unsplash = (id: string, w = 1200) =>
  `https://images.unsplash.com/${id}?auto=format&fit=crop&w=${w}&q=80`

/** A sharp version of an Unsplash photo for large screens: `src` plus a `srcSet` up to 2400 px wide. Other links pass through. */
export function sharpPhoto(url: string): { src: string; srcSet?: string } {
  if (!/^https:\/\/images\.unsplash\.com\//.test(url)) return { src: url }
  const at = (w: number) => url.replace(/([?&])w=\d+/, `$1w=${w}`).replace(/([?&])q=\d+/, '$1q=85')
  return { src: at(1600), srcSet: [960, 1600, 2400].map((w) => `${at(w)} ${w}w`).join(', ') }
}

export const uid = () =>
  globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36)

/** "15:00" or "15:00:00" → "3:00 pm" */
export const fmtTime = (t: string) => {
  const [h = 0, m = 0] = t.split(':').map(Number)
  const hour = h % 12 || 12
  return `${hour}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`
}
