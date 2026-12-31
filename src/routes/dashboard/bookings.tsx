import { useEffect, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { getRouteApi, Link } from '@tanstack/react-router'
import { Plus, Search } from 'lucide-react'
import { Avatar, Button, Card, ErrorNote, Img, Input, Modal, Select, StatusBadge } from '../../components/ui'
import { BannerBar, BannerButton, BannerStats, PageBanner } from '../../components/PageBanner'
import { BookingDetailSheet } from '../../components/admin/BookingDetailSheet'
import { confirmByLabel, needsCall } from '../../components/admin/CallGuest'
import { DeskBookingForm } from '../../components/admin/DeskBookingForm'
import { IMG } from '../../lib/seed'
import { BOOKINGS_START, bookingSearchQuery } from '../../lib/queries'
import { StatusChangeSelect } from '../../components/admin/StatusChange'
import { useDebounced } from '../../lib/useDebounced'
import { type BookingFilter, type BookingPage, type BookingWithRelations } from '../../lib/types'
import { cn, fmtRange, money, moneyTotals, nightsBetween } from '../../lib/utils'
import { ListPagination } from '../../components/shared'

const routeApi = getRouteApi('/dashboard/bookings')

const FILTERS: { value: BookingFilter; label: string; count: keyof BookingPage['counts'] }[] = [
  { value: 'to_confirm', label: 'To confirm', count: 'toConfirm' },
  { value: 'upcoming', label: 'Upcoming', count: 'upcoming' },
  { value: 'in_house', label: 'In house', count: 'inHouse' },
  { value: 'past', label: 'Past', count: 'past' },
  { value: 'cancelled', label: 'Cancelled', count: 'cancelled' },
  { value: 'all', label: 'All', count: 'all' },
]

export function BookingsPage() {
  const { show } = routeApi.useSearch()
  const [narrowed, setNarrowed] = useState({ filter: show ?? BOOKINGS_START.filter as BookingFilter, hotelId: '', from: '', to: '' })
  const { filter, hotelId, from, to } = narrowed
  const [search, setSearch] = useState('')
  const q = useDebounced(search.trim())
  const [page, setPage] = useState(1)
  const [detail, setDetail] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  /** Any change of filter starts again at the first page. */
  const narrow = (patch: Partial<typeof narrowed>) => { setNarrowed((s) => ({ ...s, ...patch })); setPage(1) }
  // A "call the guest" notification clicked while this page is already open.
  useEffect(() => { if (show) { setNarrowed((s) => ({ ...s, filter: show })); setPage(1) } }, [show])
  // Hotel, text (reference, guest, email, room) and dates (stays that touch the range) narrow every tab.
  const { data, error, isFetching, isPlaceholderData, refetch } = useQuery({
    ...bookingSearchQuery({
      filter, q, page, pageSize: BOOKINGS_START.pageSize,
      ...(hotelId && { hotelId }), ...(from && { from }), ...(to && { to }),
    }),
    placeholderData: keepPreviousData,
  })
  const counts = data?.counts ?? { all: 0, toConfirm: 0, upcoming: 0, inHouse: 0, past: 0, cancelled: 0 }

  return (
    <div>
      <PageBanner
        image={IMG.pool}
        chip={`${counts.upcoming} upcoming · ${counts.inHouse} in house`}
        eyebrow="Reservations"
        title="Every booking,"
        accent="in one place."
        subtitle="Confirm, check in, check out or cancel. Changes update availability across the dashboard instantly."
        action={<BannerButton onClick={() => setCreating(true)}><Plus className="size-4" /> New booking</BannerButton>}
        aside={<BannerStats items={[
          { label: 'Bookings', value: counts.all },
          { label: 'Upcoming', value: counts.upcoming },
          { label: 'Booked value', value: moneyTotals(data?.booked ?? []) },
        ]} />}
        overlap
      />

      <BannerBar className="no-scrollbar flex gap-2 overflow-x-auto">
        {FILTERS.map((f) => (
          <button key={f.value} type="button" aria-pressed={filter === f.value} onClick={() => narrow({ filter: f.value })}
            className={cn('inline-flex shrink-0 items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium transition',
              filter === f.value ? 'bg-primary text-white shadow-[0_10px_20px_-10px_var(--color-primary)]' : 'bg-surface-2 text-muted hover:text-text')}>
            {f.label}
            <span className={cn('rounded-md px-1.5 text-xs', filter === f.value ? 'bg-white/20' : f.value === 'to_confirm' && counts.toConfirm > 0 ? 'bg-warning-soft font-semibold text-warning' : 'bg-surface-3')}>{counts[f.count]}</span>
          </button>
        ))}
      </BannerBar>

      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto_auto]">
        <label className="relative block">
          <span className="sr-only">Search bookings</span>
          <Search aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-subtle" />
          <Input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1) }} placeholder="Reference, guest, email or room" className="pl-10" />
        </label>
        <Select aria-label="Hotel" value={hotelId} onChange={(e) => narrow({ hotelId: e.target.value })}>
          <option value="">All properties</option>
          {data?.hotels.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
        </Select>
        <label className="flex items-center gap-2 text-sm text-muted">From <Input type="date" value={from} onChange={(e) => narrow({ from: e.target.value })} aria-label="Stays from" className="w-auto" /></label>
        <label className="flex items-center gap-2 text-sm text-muted">to <Input type="date" value={to} min={from || undefined} onChange={(e) => narrow({ to: e.target.value })} aria-label="Stays to" className="w-auto" /></label>
      </div>

      {error && (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <ErrorNote>Couldn't load the bookings: {error.message}</ErrorNote>
          <Button type="button" size="sm" variant="outline" onClick={() => void refetch()}>Try again</Button>
        </div>
      )}
      <Card className={cn('mt-4 overflow-hidden transition-opacity', isPlaceholderData && 'opacity-60')} aria-busy={isFetching}>
        {!data ? (
          <p className="p-10 text-center text-muted">{error ? 'The list is unavailable right now.' : 'Loading bookings…'}</p>
        ) : data.items.length === 0 ? (
          <p className="p-10 text-center text-muted">No bookings here.</p>
        ) : (
          <>
            <table className="hidden w-full text-left text-sm md:table">
              <thead className="border-b border-border text-xs text-subtle">
                <tr>
                  <th className="px-6 py-4 font-medium">Guest</th>
                  <th className="px-4 py-4 font-medium">Room</th>
                  <th className="px-4 py-4 font-medium">Dates</th>
                  <th className="px-4 py-4 text-right font-medium">Total</th>
                  <th className="px-4 py-4 font-medium">Status</th>
                  <th className="px-6 py-4 font-medium"><span className="sr-only">Change status</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {data.items.map((b) => (
                  <tr key={b.id} onClick={() => setDetail(b.id)} className="cursor-pointer transition hover:bg-surface-2/60">
                    <td className="px-6 py-3.5">
                      <div className="flex items-center gap-3">
                        <Avatar name={b.guest.fullName} className="size-10 rounded-xl" />
                        <div className="min-w-0">
                          <p className="truncate font-medium text-text">{b.guest.fullName}</p>
                          <p className="truncate text-xs text-subtle">{b.reference ? `${b.reference} · ` : ''}{b.guest.email}</p>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3.5">
                      <Link to="/dashboard/rooms/$roomId" params={{ roomId: b.roomId }} onClick={(e) => e.stopPropagation()} className="flex items-center gap-3 hover:text-primary">
                        <Img src={b.room.image.replace('w=1200', 'w=120')} alt="" className="size-10 rounded-xl" />
                        <span className="font-medium">{b.room.name}</span>
                      </Link>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-muted">
                      {fmtRange(b.checkIn, b.checkOut)}
                      <span className="block text-xs text-subtle">{nightsBetween(b.checkIn, b.checkOut)} nights</span>
                    </td>
                    <td className="px-4 py-3.5 text-right font-semibold text-text">{money(Number(b.total), b.currency ?? 'USD')}</td>
                    <td className="px-4 py-3.5"><StatusBadge status={b.status} /><CallBy b={b} /></td>
                    <td className="px-6 py-3.5" onClick={(e) => e.stopPropagation()}><StatusChangeSelect booking={b} status={b.status} {...SELECT} /></td>
                  </tr>
                ))}
              </tbody>
            </table>

            <ul className="divide-y divide-border md:hidden">
              {data.items.map((b) => (
                <li key={b.id} className="space-y-3 p-4">
                  <button type="button" onClick={() => setDetail(b.id)} className="flex w-full items-center gap-3 text-left">
                    <Avatar name={b.guest.fullName} className="size-10 rounded-xl" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-text">{b.guest.fullName}</p>
                      <p className="truncate text-xs text-subtle">{b.room.name} · {fmtRange(b.checkIn, b.checkOut)}</p>
                    </div>
                    <p className="font-semibold text-text">{money(Number(b.total), b.currency ?? 'USD')}</p>
                  </button>
                  <div className="flex items-center justify-between gap-3">
                    <div><StatusBadge status={b.status} /><CallBy b={b} /></div>
                    <StatusChangeSelect booking={b} status={b.status} {...SELECT} />
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
        <ListPagination page={data?.page ?? 1} pageSize={BOOKINGS_START.pageSize} total={data?.total ?? 0} onPageChange={setPage} noun="bookings" className="border-t border-border px-6 py-4" />
      </Card>

      <BookingDetailSheet bookingId={detail} onClose={() => setDetail(null)} />
      <Modal open={creating} onClose={() => setCreating(false)} title="New booking at the desk">
        <DeskBookingForm onDone={(b) => { setCreating(false); setDetail(b.id) }} />
      </Modal>
    </div>
  )
}

const SELECT = { wrapperClassName: 'w-40', className: 'h-9 rounded-xl text-xs' }

/** Under a waiting booking's status: how long there is to call the guest. */
function CallBy({ b }: { b: BookingWithRelations }) {
  return needsCall(b) ? <span className="mt-1 block text-xs font-medium text-warning">Call {confirmByLabel(b.confirmBy!)}</span> : null
}
