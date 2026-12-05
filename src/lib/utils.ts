export const cn = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ')

/** "$1,421", or "$780.84" when there are cents (never silently rounds a price). */
export const money = (n: number) =>
  '$' + n.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })
/** Always to the cent, for price breakdowns: "$4,338.00". */
export const moneyExact = (n: number) =>
  '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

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

export const uid = () =>
  globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36)

/** "15:00" or "15:00:00" → "3:00 pm" */
export const fmtTime = (t: string) => {
  const [h = 0, m = 0] = t.split(':').map(Number)
  const hour = h % 12 || 12
  return `${hour}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`
}
