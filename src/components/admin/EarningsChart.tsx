import { useMemo, useState } from 'react'
import type { EarningsDay } from '../../lib/types'
import { addDays, money, parseISO, toISO } from '../../lib/utils'

/**
 * Booked value per day (bars, chart-1) and money collected for those bookings (line, chart-3), one
 * currency, one money axis. Hover a day for its numbers; "Show as table" lists every day.
 */
export function EarningsChart({ daily, currency, from, to }: { daily: EarningsDay[]; currency: string; from: string; to: string }) {
  const days = useMemo(() => {
    const out: { day: string; booked: number; collected: number; bookings: number }[] = []
    for (let d = parseISO(from); toISO(d) <= to; d = addDays(d, 1)) {
      const iso = toISO(d)
      const hit = daily.find((x) => x.day === iso && x.currency === currency)
      out.push({ day: iso, booked: hit?.booked ?? 0, collected: hit?.collected ?? 0, bookings: hit?.bookings ?? 0 })
    }
    return out
  }, [daily, currency, from, to])
  const [hover, setHover] = useState<number | null>(null)

  const W = 720, H = 220, padL = 56, padR = 12, padT = 12, padB = 26
  const max = niceMax(Math.max(1, ...days.map((d) => Math.max(d.booked, d.collected))))
  const plotW = W - padL - padR, plotH = H - padT - padB
  const step = plotW / Math.max(1, days.length)
  const barW = Math.max(2, Math.min(18, step - 2))
  const x = (i: number) => padL + i * step + step / 2
  const y = (v: number) => padT + plotH - (v / max) * plotH
  const ticks = [0, max / 4, max / 2, (3 * max) / 4, max]
  const labelEvery = Math.max(1, Math.ceil(days.length / 6))
  const line = days.map((d, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(d.collected).toFixed(1)}`).join(' ')
  const h = hover != null ? days[hover] : null
  const short = (iso: string) => parseISO(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-4 text-xs text-muted">
        <span className="inline-flex items-center gap-2"><span className="size-3 rounded-sm bg-chart-1" /> Booked (by confirmation date)</span>
        <span className="inline-flex items-center gap-2"><span className="h-0.5 w-4 rounded bg-chart-3" /><span className="-ml-3 size-2 rounded-full bg-chart-3" /> Collected for those bookings</span>
      </div>
      <div className="relative">
        <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`Booked and collected per day, ${currency}`}
          onMouseLeave={() => setHover(null)}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={padL} x2={W - padR} y1={y(t)} y2={y(t)} className="stroke-border" strokeWidth={1} />
              <text x={padL - 8} y={y(t) + 4} textAnchor="end" className="fill-subtle text-[11px]">{compact(t, currency)}</text>
            </g>
          ))}
          {days.map((d, i) => (
            <g key={d.day}>
              {d.booked > 0 && (
                <rect x={x(i) - barW / 2} y={y(d.booked)} width={barW} height={Math.max(1, padT + plotH - y(d.booked))} rx={Math.min(4, barW / 2)}
                  className={hover === i ? 'fill-primary' : 'fill-chart-1'} />
              )}
              {i % labelEvery === 0 && (
                <text x={x(i)} y={H - 8} textAnchor="middle" className="fill-subtle text-[11px]">{short(d.day)}</text>
              )}
            </g>
          ))}
          <path d={line} fill="none" className="stroke-chart-3" strokeWidth={2} strokeLinejoin="round" />
          {days.map((d, i) => d.collected > 0 && (
            <circle key={d.day} cx={x(i)} cy={y(d.collected)} r={hover === i ? 5 : 4} className="fill-chart-3 stroke-surface" strokeWidth={2} />
          ))}
          {h && <line x1={x(hover!)} x2={x(hover!)} y1={padT} y2={padT + plotH} className="stroke-border-strong" strokeDasharray="3 3" />}
          {days.map((d, i) => (
            <rect key={d.day} x={padL + i * step} y={padT} width={step} height={plotH} fill="transparent"
              onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} tabIndex={-1} />
          ))}
        </svg>
        {h && (
          <div className="pointer-events-none absolute top-2 z-10 min-w-44 rounded-xl border border-border bg-surface px-3 py-2 text-xs shadow-card"
            style={hover! / days.length > 0.6 ? { right: `${100 - (x(hover!) / W) * 100 + 2}%` } : { left: `${(x(hover!) / W) * 100 + 2}%` }}>
            <p className="font-semibold text-strong">{parseISO(h.day).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}</p>
            <p className="mt-1 flex justify-between gap-4 text-muted"><span>Booked ({h.bookings})</span><span className="font-medium text-text">{money(h.booked, currency)}</span></p>
            <p className="flex justify-between gap-4 text-muted"><span>Collected</span><span className="font-medium text-text">{money(h.collected, currency)}</span></p>
          </div>
        )}
      </div>
      <details className="text-sm">
        <summary className="cursor-pointer text-xs font-semibold text-primary">Show as table</summary>
        <div className="mt-2 max-h-64 overflow-auto rounded-xl border border-border">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-surface-2 text-muted"><tr><th className="px-3 py-2">Day</th><th className="px-3 py-2">Bookings</th><th className="px-3 py-2 text-right">Booked</th><th className="px-3 py-2 text-right">Collected</th></tr></thead>
            <tbody>
              {days.filter((d) => d.booked || d.collected).map((d) => (
                <tr key={d.day} className="border-t border-border">
                  <td className="px-3 py-1.5">{short(d.day)}</td><td className="px-3 py-1.5">{d.bookings}</td>
                  <td className="px-3 py-1.5 text-right">{money(d.booked, currency)}</td><td className="px-3 py-1.5 text-right">{money(d.collected, currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  )
}

function niceMax(v: number) {
  const p = 10 ** Math.floor(Math.log10(v))
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p
  return 10 * p
}
function compact(v: number, currency: string) {
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1 }).format(v) } catch { return String(Math.round(v)) }
}
