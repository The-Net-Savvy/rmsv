import { useEffect, useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Info, Minus, Plus, ShieldCheck } from 'lucide-react'
import { priceStay, type PriceBreakdown } from '../../lib/pricing'
import { quoteQuery } from '../../lib/public-queries'
import { nightsLabel } from '../../lib/search'
import { SERVICE_PRICING_LABEL, type HotelSettings, type PublicService, type Stay } from '../../lib/types'
import { cn, money, moneyExact, nightsBetween } from '../../lib/utils'

export type ChosenExtras = Record<string, number> // serviceId → quantity

/** Extras the guest can add, each with a quantity (1–20). */
export function ExtrasPicker({ services, currency, value, onChange }: { services: PublicService[]; currency: string; value: ChosenExtras; onChange: (v: ChosenExtras) => void }) {
  if (services.length === 0) return null
  const set = (id: string, qty: number | null) => {
    const next = { ...value }
    if (qty === null) delete next[id]
    else next[id] = Math.min(20, Math.max(1, qty))
    onChange(next)
  }
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1 text-sm font-semibold text-strong">Add extras</legend>
      {services.map((s) => {
        const qty = value[s.id]
        const on = qty !== undefined
        return (
          <div key={s.id} className={cn('flex items-center gap-3 rounded-2xl border px-3 py-2.5 text-sm transition', on ? 'border-primary bg-primary-soft' : 'border-border')}>
            <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5">
              <input type="checkbox" checked={on} onChange={(e) => set(s.id, e.target.checked ? 1 : null)} className="size-4 accent-[var(--color-primary)]" />
              <span className="min-w-0">
                <span className="block font-medium text-text">{s.name}</span>
                <span className="block text-xs text-muted">{money(Number(s.price), currency)} {SERVICE_PRICING_LABEL[s.pricing]}</span>
              </span>
            </label>
            {on && (
              <span className="flex items-center gap-1" role="group" aria-label={`${s.name} quantity`}>
                <button type="button" aria-label={`One fewer ${s.name}`} disabled={qty <= 1} onClick={() => set(s.id, qty - 1)}
                  className="grid size-7 place-items-center rounded-lg border border-border text-text hover:bg-hover disabled:opacity-40"><Minus className="size-3.5" /></button>
                <span className="w-6 text-center font-semibold text-strong" aria-live="polite">{qty}</span>
                <button type="button" aria-label={`One more ${s.name}`} disabled={qty >= 20} onClick={() => set(s.id, qty + 1)}
                  className="grid size-7 place-items-center rounded-lg border border-border text-text hover:bg-hover disabled:opacity-40"><Plus className="size-3.5" /></button>
              </span>
            )}
          </div>
        )
      })}
    </fieldset>
  )
}

const BAND_LABEL = { infant: ['infant', 'infants'], child: ['child', 'children'], teen: ['teen', 'teens'] } as const

/**
 * The price of a stay. Shown at once from the shared rules (src/lib/pricing.ts), then confirmed by
 * the server's quote, which wins if the two ever disagree.
 */
export function PriceSummary({ roomTypeId, nightlyRate, currency, settings, services, stay, extras }: {
  roomTypeId: string; nightlyRate: number; currency: string; settings: HotelSettings | null; services: PublicService[]; stay: Stay; extras: ChosenExtras
}) {
  const nights = nightsBetween(stay.checkIn, stay.checkOut)
  const childAges = stay.childAges ?? []
  const chosen = services.filter((s) => extras[s.id] !== undefined)

  const local = useMemo<PriceBreakdown | null>(() => settings && priceStay({
    nightlyRate, nights, rooms: stay.rooms, adults: stay.adults, childAges, rules: settings,
    services: chosen.map((s) => ({ id: s.id, name: s.name, price: Number(s.price), pricing: s.pricing, quantity: extras[s.id]! })),
  }), [settings, nightlyRate, nights, stay.rooms, stay.adults, childAges, chosen, extras])

  const { data: quote, error, isFetching, isPlaceholderData } = useQuery(quoteQuery({
    roomTypeId, checkIn: stay.checkIn, checkOut: stay.checkOut, rooms: stay.rooms, adults: stay.adults, childAges,
    services: chosen.map((s) => ({ serviceId: s.id, quantity: extras[s.id]! })),
  }))
  const confirmed = quote && !isPlaceholderData ? quote : null

  useEffect(() => {
    if (confirmed && local && confirmed.total !== local.total) {
      console.warn('[pricing] client and server disagree; showing the server total', { client: local, server: confirmed })
    }
  }, [confirmed, local])

  const p: PriceBreakdown | null = confirmed ?? local
  if (!p) return <p className="text-sm text-muted">This property hasn't published its prices yet.</p>
  const taxLabel = confirmed?.taxLabel ?? settings?.taxLabel ?? 'Taxes'

  return (
    <div className="space-y-3 border-t border-border pt-4">
      <dl className="space-y-2 text-sm">
        <Row label={`${moneyExact(p.nightlyRate, currency)} × ${nightsLabel(nights)}${p.rooms > 1 ? ` × ${p.rooms} rooms` : ''}`} value={moneyExact(p.roomTotal, currency)} />
        {p.childBands.filter((b) => b.count > 0).map((b) => (
          <Row key={b.band}
            label={`${b.count} ${BAND_LABEL[b.band][b.count === 1 ? 0 : 1]}${b.feePerNight > 0 ? ` × ${moneyExact(b.feePerNight, currency)} × ${nightsLabel(nights)}` : ''}`}
            value={b.feePerNight > 0 ? moneyExact(b.total, currency) : 'Free'} />
        ))}
        {p.services.map((s) => (
          <Row key={s.id ?? s.name} label={`${s.name}${s.quantity > 1 ? ` × ${s.quantity}` : ''}`} value={moneyExact(s.total, currency)} />
        ))}
        {(p.childFees > 0 || p.servicesTotal > 0 || p.taxTotal > 0) && <Row label="Subtotal" value={moneyExact(p.subtotal, currency)} />}
        {p.taxRate > 0 && <Row label={`${taxLabel} (${p.taxRate}%)`} value={moneyExact(p.taxTotal, currency)} />}
        <div className="flex justify-between gap-3 border-t border-border pt-2 text-base font-semibold text-strong">
          <dt>Total</dt><dd>{moneyExact(p.total, currency)}</dd>
        </div>
      </dl>
      {error ? (
        <p role="alert" className="text-xs font-medium text-danger">{error.message}</p>
      ) : (
        <p className="flex items-center gap-1.5 text-xs text-subtle">
          {confirmed && !isFetching
            ? <><ShieldCheck className="size-3.5 text-success" /> Price checked with the property's rates</>
            : <><Info className="size-3.5" /> Checking the price…</>}
        </p>
      )}
    </div>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3 text-muted">
      <dt>{label}</dt><dd className="shrink-0 text-text">{value}</dd>
    </div>
  )
}
