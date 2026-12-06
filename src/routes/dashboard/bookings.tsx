import { useState } from 'react'
import { useSuspenseQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Plus } from 'lucide-react'
import { Avatar, Card, Img, Select, StatusBadge } from '../../components/ui'
import { BannerBar, BannerButtonInner, BannerStats, PageBanner, bannerButtonClass } from '../../components/PageBanner'
import { IMG } from '../../lib/seed'
import { bookingsQuery, useUpdateBookingStatus } from '../../lib/queries'
import { STATUS_LABEL, type BookingStatus, type BookingWithRelations } from '../../lib/types'
import { cn, fmtRange, money, moneyTotals, nightsBetween, todayISO } from '../../lib/utils'
import { toast } from '../../lib/toast'
import { ListPagination, usePagination } from '../../components/shared'

const PAGE_SIZE = 8

type Filter = 'upcoming' | 'in_house' | 'past' | 'cancelled' | 'all'
const FILTERS: { value: Filter; label: string }[] = [
  { value: 'upcoming', label: 'Upcoming' },
  { value: 'in_house', label: 'In house' },
  { value: 'past', label: 'Past' },
  { value: 'cancelled', label: 'Cancelled' },
  { value: 'all', label: 'All' },
]

const matches = (b: BookingWithRelations, f: Filter, today: string) => {
  switch (f) {
    case 'upcoming': return (b.status === 'pending' || b.status === 'confirmed') && b.checkOut >= today
    case 'in_house': return b.status === 'checked_in'
    case 'past': return b.status === 'checked_out'
    case 'cancelled': return b.status === 'cancelled'
    default: return true
  }
}

export function BookingsPage() {
  const { data: bookings } = useSuspenseQuery(bookingsQuery())
  const [filter, setFilter] = useState<Filter>('upcoming')
  const today = todayISO()
  const count = (f: Filter) => bookings.filter((b) => matches(b, f, today)).length
  const bookedValue = moneyTotals(bookings
    .filter((b) => matches(b, 'upcoming', today) || b.status === 'checked_in')
    .map((b) => ({ amount: Number(b.total), currency: b.currency })))
  const rows = bookings
    .filter((b) => matches(b, filter, today))
    .sort((a, b) => (filter === 'upcoming' ? a.checkIn.localeCompare(b.checkIn) : b.checkIn.localeCompare(a.checkIn)))
  const pager = usePagination(rows, PAGE_SIZE, filter)

  return (
    <div>
      <PageBanner
        image={IMG.pool}
        chip={`${count('upcoming')} upcoming · ${count('in_house')} in house`}
        eyebrow="Reservations"
        title="Every booking,"
        accent="in one place."
        subtitle="Confirm, check in, check out or cancel. Changes update availability across the dashboard instantly."
        action={
          <Link to="/dashboard/rooms" className={bannerButtonClass}>
            <BannerButtonInner><Plus className="size-4" /> New booking</BannerButtonInner>
          </Link>
        }
        aside={<BannerStats items={[
          { label: 'Bookings', value: bookings.length },
          { label: 'Upcoming', value: count('upcoming') },
          { label: 'Booked value', value: bookedValue },
        ]} />}
        overlap
      />

      <BannerBar className="no-scrollbar flex gap-2 overflow-x-auto">
        {FILTERS.map((f) => (
          <button key={f.value} onClick={() => setFilter(f.value)}
            className={cn('inline-flex shrink-0 items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium transition',
              filter === f.value ? 'bg-primary text-white shadow-[0_10px_20px_-10px_var(--color-primary)]' : 'bg-surface-2 text-muted hover:text-text')}>
            {f.label}
            <span className={cn('rounded-md px-1.5 text-xs', filter === f.value ? 'bg-white/20' : 'bg-surface-3')}>{count(f.value)}</span>
          </button>
        ))}
      </BannerBar>

      <Card className="mt-6 overflow-hidden">
        {rows.length === 0 ? (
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
                {pager.pageItems.map((b) => (
                  <tr key={b.id} className="transition hover:bg-surface-2/60">
                    <td className="px-6 py-3.5">
                      <div className="flex items-center gap-3">
                        <Avatar name={b.guest.fullName} className="size-10 rounded-xl" />
                        <div className="min-w-0">
                          <p className="truncate font-medium text-text">{b.guest.fullName}</p>
                          <p className="truncate text-xs text-subtle">{b.guest.email}</p>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3.5">
                      <Link to="/dashboard/rooms/$roomId" params={{ roomId: b.roomId }} className="flex items-center gap-3 hover:text-primary">
                        <Img src={b.room.image.replace('w=1200', 'w=120')} alt="" className="size-10 rounded-xl" />
                        <span className="font-medium">{b.room.name}</span>
                      </Link>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-muted">
                      {fmtRange(b.checkIn, b.checkOut)}
                      <span className="block text-xs text-subtle">{nightsBetween(b.checkIn, b.checkOut)} nights</span>
                    </td>
                    <td className="px-4 py-3.5 text-right font-semibold text-text">{money(Number(b.total), b.currency ?? 'USD')}</td>
                    <td className="px-4 py-3.5"><StatusBadge status={b.status} /></td>
                    <td className="px-6 py-3.5"><StatusSelect id={b.id} status={b.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>

            <ul className="divide-y divide-border md:hidden">
              {pager.pageItems.map((b) => (
                <li key={b.id} className="space-y-3 p-4">
                  <div className="flex items-center gap-3">
                    <Avatar name={b.guest.fullName} className="size-10 rounded-xl" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-text">{b.guest.fullName}</p>
                      <p className="truncate text-xs text-subtle">{b.room.name} · {fmtRange(b.checkIn, b.checkOut)}</p>
                    </div>
                    <p className="font-semibold text-text">{money(Number(b.total), b.currency ?? 'USD')}</p>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <StatusBadge status={b.status} />
                    <StatusSelect id={b.id} status={b.status} />
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
        <ListPagination page={pager.page} pageSize={pager.pageSize} total={pager.total} onPageChange={pager.setPage} noun="bookings" className="border-t border-border px-6 py-4" />
      </Card>
    </div>
  )
}

function StatusSelect({ id, status }: { id: string; status: BookingStatus }) {
  const update = useUpdateBookingStatus()
  return (
    <Select
      aria-label="Change status"
      value={status}
      disabled={update.isPending}
      onChange={(e) => {
        const next = e.target.value as BookingStatus
        update.mutate({ id, status: next }, {
          onSuccess: () => toast.success(`Booking marked ${STATUS_LABEL[next].toLowerCase()}`),
          onError: (err) => toast.fromError(err, 'Could not change the booking status'),
        })
      }}
      wrapperClassName="w-40" className="h-9 rounded-xl text-xs"
    >
      {(Object.keys(STATUS_LABEL) as BookingStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
    </Select>
  )
}
