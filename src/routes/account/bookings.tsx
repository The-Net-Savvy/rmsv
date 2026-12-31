import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { BedDouble, CalendarDays, ChevronRight, Users } from 'lucide-react'
import { ToneBadge, type StatusTone } from '../../components/shared/StatusBadge'
import { Card, ErrorNote, Img, Skeleton } from '../../components/ui'
import { accountKey, myBookingsQuery } from '../../lib/account-api'
import { useAuth } from '../../lib/auth'
import { myReviewsQuery } from '../../lib/reviews-api'
import type { BookingConfirmation, MyReview } from '../../lib/types'
import { cn, fmtDate, moneyExact, nightsBetween, todayISO } from '../../lib/utils'
import { CancelCard } from '../public/booking'
import { AccountHeading } from './layout'
import { StayReview } from './StayReview'

const STATUS: Record<BookingConfirmation['status'], { label: string; tone: StatusTone }> = {
  pending: { label: 'Pending', tone: 'warning' }, confirmed: { label: 'Confirmed', tone: 'success' }, completed: { label: 'Completed', tone: 'neutral' },
  cancelled: { label: 'Cancelled', tone: 'danger' }, failed: { label: 'Failed', tone: 'danger' }, expired: { label: 'Expired', tone: 'neutral' },
}
/** How the stay is paid, in the guest's words: "Not paid yet" only while nothing is settled. */
export function paymentLabel(b: Pick<BookingConfirmation, 'paymentStatus' | 'paymentMethod' | 'status'>): string {
  if (b.paymentStatus === 'refunded') return 'Refunded'
  if (b.paymentStatus === 'partially_refunded') return 'Partly refunded'
  if (b.paymentStatus === 'paid') {
    return b.paymentMethod === 'bank_transfer' ? 'Paid by bank transfer' : b.paymentMethod === 'online' ? 'Paid online' : 'Paid at the property'
  }
  if (b.status === 'cancelled') return 'Nothing paid'
  if (b.paymentMethod === 'pay_at_hotel') return 'Pay at the property'
  return 'Not paid yet'
}

/**
 * A stay that is still on (confirmed, or waiting for the hotel to confirm it) and whose check-out day has
 * not passed. From the day after check-out it is past (the server also checks it out and thanks the guest).
 */
export const isUpcoming = (b: BookingConfirmation) => (b.status === 'confirmed' || b.status === 'pending') && b.checkOut >= todayISO()

/** Account → My bookings: upcoming and past stays, each with what cancelling now would refund. */
export function MyBookingsPage() {
  const { user } = useAuth()
  const qc = useQueryClient()
  const { data, error, isPending } = useQuery(myBookingsQuery(user?.id))
  const { data: reviews } = useQuery(myReviewsQuery(user?.id))
  // Notifications about a finished stay open the Past tab (?tab=past).
  const [tab, setTab] = useState<'upcoming' | 'past'>(() =>
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('tab') === 'past' ? 'past' : 'upcoming')
  const upcoming = (data ?? []).filter(isUpcoming).sort((a, b) => a.checkIn.localeCompare(b.checkIn))
  const past = (data ?? []).filter((b) => !isUpcoming(b))
  const list = tab === 'upcoming' ? upcoming : past

  return (
    <>
      <AccountHeading page="account-bookings" title="My bookings" subtitle="Stays booked while signed in to this account." />
      <div role="tablist" aria-label="Bookings" className="mb-5 inline-flex rounded-2xl bg-surface-2 p-1">
        {(['upcoming', 'past'] as const).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
            className={cn('rounded-xl px-4 py-2 text-sm font-semibold transition', tab === t ? 'bg-surface text-strong shadow-sm' : 'text-muted hover:text-text')}>
            {t === 'upcoming' ? 'Upcoming' : 'Past'} {data && <span className="ml-1 text-subtle">{(t === 'upcoming' ? upcoming : past).length}</span>}
          </button>
        ))}
      </div>

      {error ? <ErrorNote>{error.message}</ErrorNote>
        : isPending ? <div className="space-y-4">{[0, 1].map((i) => <Skeleton key={i} className="h-44 rounded-3xl" />)}</div>
        : list.length === 0 ? (
          <Card className="p-10 text-center">
            <CalendarDays className="mx-auto size-9 text-primary" />
            <p className="mt-3 font-semibold text-strong">{tab === 'upcoming' ? 'No upcoming stays' : 'No past stays yet'}</p>
            <p className="mt-1 text-sm text-muted">
              {tab === 'upcoming' ? 'Bookings you make while signed in appear here.' : 'Finished and cancelled stays appear here.'}
              {' '}Booked without signing in? <Link to="/booking" className="font-semibold text-primary">Find it by reference</Link>.
            </p>
            {tab === 'upcoming' && <Link to="/hotels" className="mt-5 inline-block rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-white hover:bg-primary-hover">Browse hotels</Link>}
          </Card>
        ) : (
          <ul className="space-y-4">
            {list.map((b) => (
              <li key={b.reference}>
                <BookingRow booking={b} review={reviews?.find((r) => r.stayReference === b.reference || b.references.includes(r.bookingReference))}
                  onChanged={() => qc.invalidateQueries({ queryKey: accountKey(user?.id) })} />
              </li>
            ))}
          </ul>
        )}
    </>
  )
}

function BookingRow({ booking: b, review, onChanged }: { booking: BookingConfirmation; review: MyReview | undefined; onChanged: () => void }) {
  const s = STATUS[b.status]
  const nights = nightsBetween(b.checkIn, b.checkOut)
  const refunded = (b.refunds ?? []).filter((r) => r.status === 'processed').reduce((sum, r) => sum + r.amount, 0)
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-col sm:flex-row">
        <div className="h-36 shrink-0 sm:h-auto sm:w-48">
          {b.hotel.coverImage ? <Img src={b.hotel.coverImage} alt={b.hotel.name} className="size-full object-cover" /> : <div className="size-full bg-surface-3" />}
        </div>
        <div className="min-w-0 flex-1 space-y-3 p-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate text-lg font-semibold text-strong">{b.hotel.name}</p>
              <p className="text-sm text-muted">{b.hotel.city}{b.hotel.country ? `, ${b.hotel.country}` : ''} · <span className="font-mono text-xs">{b.reference}</span></p>
            </div>
            <ToneBadge tone={s.tone}>{s.label}</ToneBadge>
          </div>
          <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-sm text-text">
            <span className="inline-flex items-center gap-1.5"><CalendarDays className="size-4 text-subtle" />
              {fmtDate(b.checkIn, { weekday: 'short', day: 'numeric', month: 'short' })} – {fmtDate(b.checkOut, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })} · {nights} night{nights === 1 ? '' : 's'}</span>
            <span className="inline-flex items-center gap-1.5"><BedDouble className="size-4 text-subtle" />{b.rooms} × {b.roomType.name}</span>
            <span className="inline-flex items-center gap-1.5"><Users className="size-4 text-subtle" />{b.adults} adult{b.adults === 1 ? '' : 's'}{b.children ? `, ${b.children} child${b.children === 1 ? '' : 'ren'}` : ''}</span>
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-t border-border pt-3">
            <p className="text-sm text-muted">
              <span className="text-base font-semibold text-strong">{moneyExact(b.total, b.currency)}</span> · {paymentLabel(b)}
              {refunded > 0 && <> · <span className="text-success">{moneyExact(refunded, b.currency)} refunded</span></>}
            </p>
            <Link to="/booking/$reference" params={{ reference: b.reference }} className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline">
              Details <ChevronRight className="size-4" />
            </Link>
          </div>
          {b.status === 'pending' && b.confirmBy && <p className="text-sm text-muted">The property will call you to confirm{b.guest.phone ? ` on ${b.guest.phone}` : ''}.</p>}
          {(b.status === 'confirmed' || b.status === 'pending') && b.cancellation && (
            <div className="rounded-2xl bg-surface-2 p-4">
              <CancelCard booking={b} email={null} inline onCancelled={onChanged} />
            </div>
          )}
          <StayReview booking={b} review={review} onChanged={onChanged} />
        </div>
      </div>
    </Card>
  )
}
