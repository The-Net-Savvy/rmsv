import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Banknote, Receipt } from 'lucide-react'
import { EarningsChart } from '../../components/admin/EarningsChart'
import { BannerBar, BannerStats, PageBanner } from '../../components/PageBanner'
import { ListPagination, ToneBadge } from '../../components/shared'
import { Card, ErrorNote, Input, Select, Skeleton } from '../../components/ui'
import { PAYMENT_METHOD_LABEL } from '../../lib/admin-api'
import { hotelsQuery } from '../../lib/content-queries'
import { IMG } from '../../lib/seed'
import { PROVIDER_LABEL } from '../../lib/team-api'
import { earningsQuery, transactionsQuery } from '../../lib/team-queries'
import type { LedgerProvider } from '../../lib/types'
import { addDays, cn, money, toISO, todayISO } from '../../lib/utils'
import { useStaffPermissions } from '../../lib/permissions'
import { UnitPerformanceCard } from '../../components/admin/UnitPerformanceCard'
import { UpgradeCard } from '../../components/admin/UpgradeCard'
import { ViewOnlyNote } from '../../components/admin/ViewOnlyNote'

const PRESETS = [{ id: 7, label: '7 days' }, { id: 30, label: '30 days' }, { id: 90, label: '90 days' }] as const

/** Stage 18.3: earnings are for owners and managers; front desk gets the reason instead of a failing report. */
export function EarningsPage() {
  const can = useStaffPermissions()
  if (!can.canSeeEarnings) {
    return <div className="space-y-4 pt-2"><ViewOnlyNote>Earnings are for owners and managers. Bookings and payments taken at the desk are on the Bookings page.</ViewOnlyNote></div>
  }
  if (!can.has('analytics')) {
    return <div className="space-y-4 pt-2"><UpgradeCard title="Earnings and analytics" text="What you booked and collected by day, and how each unit is doing." /></div>
  }
  return <EarningsReport />
}

function EarningsReport() {
  const [to, setTo] = useState(todayISO())
  const [from, setFrom] = useState(toISO(addDays(new Date(), -29)))
  const [hotelId, setHotelId] = useState<string | null>(null)
  const { data: hotels = [] } = useQuery(hotelsQuery())
  const { shortlet } = useStaffPermissions()
  const q = { from, to, hotelId }
  const { data, error, isPending, isFetching } = useQuery(earningsQuery(q))

  const currencies = data?.totals.map((t) => t.currency) ?? []
  const [currency, setCurrency] = useState<string | null>(null)
  const cur = currency && currencies.includes(currency) ? currency : currencies[0] ?? null
  const totals = data?.totals.find((t) => t.currency === cur)
  const preset = (days: number) => { setTo(todayISO()); setFrom(toISO(addDays(new Date(), -(days - 1)))) }
  const rangeOk = from <= to

  return (
    <div>
      <PageBanner
        image={IMG.resort}
        chip={isFetching ? 'Updating…' : 'Live · refreshes as bookings and payments come in'}
        eyebrow="Earnings"
        title="What you booked,"
        accent="and what came in."
        subtitle="Booked value counts each stay on the day it was confirmed. Collected is the money taken for those bookings (online or at the desk), minus refunds."
        aside={<BannerStats items={[
          { label: `Booked${cur ? ` · ${cur}` : ''}`, value: totals ? compactMoney(totals.booked, cur!) : '–' },
          { label: 'Collected', value: totals ? compactMoney(totals.net, cur!) : '–' },
          { label: 'To collect', value: totals ? compactMoney(totals.toCollect, cur!) : '–' },
        ]} />}
        overlap
      />

      <BannerBar className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap gap-1">
          {PRESETS.map((p) => {
            const active = to === todayISO() && from === toISO(addDays(new Date(), -(p.id - 1)))
            return (
              <button key={p.id} type="button" onClick={() => preset(p.id)} aria-pressed={active}
                className={cn('rounded-2xl px-4 py-2.5 text-sm font-semibold transition', active ? 'bg-primary text-white' : 'text-muted hover:bg-surface-2')}>
                {p.label}
              </button>
            )
          })}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input type="date" aria-label="From" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} className="h-10 w-40 border-transparent bg-surface-2" />
          <span className="text-sm text-subtle">to</span>
          <Input type="date" aria-label="To" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} className="h-10 w-40 border-transparent bg-surface-2" />
          {hotels.length > 1 && (
            <Select aria-label="Property" value={hotelId ?? ''} onChange={(e) => setHotelId(e.target.value || null)} wrapperClassName="w-56" className="h-10 border-transparent bg-surface-2">
              <option value="">All my properties</option>
              {hotels.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
            </Select>
          )}
        </div>
      </BannerBar>

      <div className="mt-6 space-y-6">
        {!rangeOk ? <ErrorNote>"To" can't be before "from".</ErrorNote>
          : error ? <ErrorNote>{error.message}</ErrorNote>
          : isPending ? <Skeleton className="h-80 rounded-3xl" />
          : !totals ? (
            <Card className="p-10 text-center">
              <Banknote className="mx-auto size-9 text-primary" />
              <p className="mt-3 font-semibold text-strong">No bookings confirmed in this period</p>
              <p className="mt-1 text-sm text-muted">Try a longer range or another property.</p>
            </Card>
          ) : (
            <>
              {currencies.length > 1 && (
                <div role="tablist" aria-label="Currency" className="flex flex-wrap gap-1">
                  {currencies.map((c) => (
                    <button key={c} type="button" role="tab" aria-selected={c === cur} onClick={() => setCurrency(c)}
                      className={cn('rounded-xl px-3 py-1.5 text-sm font-semibold transition', c === cur ? 'bg-primary-soft text-primary' : 'text-muted hover:bg-surface-2')}>{c}</button>
                  ))}
                  <span className="self-center pl-2 text-xs text-subtle">Amounts in different currencies are never added together.</span>
                </div>
              )}
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <Tile label="Booked" value={money(totals.booked, cur!)} hint={`${totals.bookings} booking${totals.bookings === 1 ? '' : 's'}`} />
                <Tile label="Collected" value={money(totals.net, cur!)} hint={totals.refunded ? `${money(totals.collected, cur!)} in, ${money(totals.refunded, cur!)} refunded` : 'online and at the desk'} />
                <Tile label="Still to collect" value={money(totals.toCollect, cur!)} hint="mostly pay at the property" />
                <Tile label="Cancelled" value={money(totals.cancelledValue, cur!)} hint={`${totals.cancelled} booking${totals.cancelled === 1 ? '' : 's'}, not counted as booked`} />
              </div>
              <Card className="p-5 sm:p-6">
                <h2 className="font-semibold text-strong">Per day · {cur}</h2>
                <div className="mt-4"><EarningsChart daily={data.daily} currency={cur!} from={from} to={to} /></div>
              </Card>
              <Card className="overflow-hidden">
                <h2 className="px-5 pt-5 font-semibold text-strong sm:px-6">By property</h2>
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full min-w-[560px] text-left text-sm">
                    <thead className="bg-surface-2 text-xs uppercase tracking-wide text-muted">
                      <tr><th className="px-5 py-2.5 sm:px-6">Property</th><th className="px-3 py-2.5 text-right">Bookings</th><th className="px-3 py-2.5 text-right">Booked</th>
                        <th className="px-3 py-2.5 text-right">Collected</th><th className="px-5 py-2.5 text-right sm:px-6">To collect</th></tr>
                    </thead>
                    <tbody>
                      {data.byHotel.filter((h) => h.bookings > 0 || h.net !== 0 || h.toCollect > 0).map((h) => (
                        <tr key={`${h.hotelId}-${h.currency}`} className="border-t border-border">
                          <td className="px-5 py-3 font-medium text-strong sm:px-6">{h.hotelName}</td>
                          <td className="px-3 py-3 text-right">{h.bookings}</td>
                          <td className="px-3 py-3 text-right">{money(h.booked, h.currency)}</td>
                          <td className="px-3 py-3 text-right">{money(h.net, h.currency)}</td>
                          <td className="px-5 py-3 text-right sm:px-6">{money(h.toCollect, h.currency)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            </>
          )}
        {rangeOk && shortlet && <UnitPerformanceCard from={from} to={to} hotelId={hotelId} />}
        {rangeOk && <Transactions from={from} to={to} hotelId={hotelId} />}
      </div>
    </div>
  )
}

function Tile({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <Card className="p-4 sm:p-5">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</p>
      <p className="mt-1.5 truncate text-xl font-extrabold tracking-tight text-strong sm:text-2xl">{value}</p>
      <p className="mt-1 text-xs text-subtle">{hint}</p>
    </Card>
  )
}

function Transactions({ from, to, hotelId }: { from: string; to: string; hotelId: string | null }) {
  const [kind, setKind] = useState<'' | 'payment' | 'refund'>('')
  const [provider, setProvider] = useState<'' | LedgerProvider>('')
  const [page, setPage] = useState(1)
  const filters = useMemo(() => ({ from, to, hotelId, kind, provider }), [from, to, hotelId, kind, provider])
  useEffect(() => setPage(1), [filters])
  const pageSize = 20
  const { data, error, isPending } = useQuery(transactionsQuery({ ...filters, page, pageSize }))

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-col gap-3 px-5 pt-5 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <div>
          <h2 className="font-semibold text-strong">Transactions</h2>
          <p className="text-xs text-muted">Every payment and refund recorded in this period, newest first.</p>
        </div>
        <div className="flex gap-2">
          <Select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} wrapperClassName="w-36" className="h-10">
            <option value="">All kinds</option><option value="payment">Payments</option><option value="refund">Refunds</option>
          </Select>
          <Select aria-label="How" value={provider} onChange={(e) => setProvider(e.target.value as typeof provider)} wrapperClassName="w-44" className="h-10">
            <option value="">Online and desk</option>
            {(Object.keys(PROVIDER_LABEL) as LedgerProvider[]).map((p) => <option key={p} value={p}>{PROVIDER_LABEL[p]}</option>)}
          </Select>
        </div>
      </div>
      {data && data.totals.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1 px-5 text-sm sm:px-6">
          {data.totals.map((t) => (
            <p key={t.currency} className="text-muted">
              <span className="font-semibold text-strong">{money(t.net, t.currency)}</span> net · {money(t.payments, t.currency)} in
              {t.refunds ? `, ${money(t.refunds, t.currency)} refunded` : ''} ({t.count})
            </p>
          ))}
        </div>
      )}
      <div className="mt-3">
        {error ? <div className="p-5"><ErrorNote>{error.message}</ErrorNote></div>
          : isPending ? <div className="space-y-2 p-5">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10 rounded-xl" />)}</div>
          : data.items.length === 0 ? (
            <div className="p-10 text-center">
              <Receipt className="mx-auto size-8 text-primary" />
              <p className="mt-2 text-sm text-muted">No payments or refunds match.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-left text-sm">
                <thead className="bg-surface-2 text-xs uppercase tracking-wide text-muted">
                  <tr><th className="px-5 py-2.5 sm:px-6">When</th><th className="px-3 py-2.5">Booking</th><th className="px-3 py-2.5">Property</th>
                    <th className="px-3 py-2.5">How</th><th className="px-5 py-2.5 text-right sm:px-6">Amount</th></tr>
                </thead>
                <tbody>
                  {data.items.map((t) => (
                    <tr key={t.id} className="border-t border-border">
                      <td className="whitespace-nowrap px-5 py-3 text-muted sm:px-6">{new Date(t.createdAt).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</td>
                      <td className="px-3 py-3"><p className="font-medium text-strong">{t.bookingReference}</p><p className="text-xs text-muted">{t.guestName ?? '—'}</p></td>
                      <td className="px-3 py-3 text-muted">{t.hotel?.name ?? '—'}</td>
                      <td className="px-3 py-3">
                        <p className="text-text">{t.provider === 'desk' && t.method ? PAYMENT_METHOD_LABEL[t.method] : PROVIDER_LABEL[t.provider]}</p>
                        {t.recordedByName && <p className="text-xs text-muted">by {t.recordedByName}</p>}
                      </td>
                      <td className="px-5 py-3 text-right sm:px-6">
                        {t.kind === 'refund' && <ToneBadge tone="warning" className="mr-2">Refund</ToneBadge>}
                        <span className={cn('font-semibold', t.kind === 'refund' ? 'text-danger' : 'text-strong')}>{money(t.amount, t.currency)}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        {data && <ListPagination page={page} pageSize={pageSize} total={data.total} onPageChange={setPage} noun="transactions" className="px-5 py-4 sm:px-6" />}
      </div>
    </Card>
  )
}

function compactMoney(v: number, currency: string) {
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency, notation: 'compact', maximumSignificantDigits: 3 }).format(v) } catch { return money(v, currency) }
}
