import { useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router'
import { CalendarDays, CheckCircle2, Clock, MapPin, Printer, ReceiptText, Search, Users } from 'lucide-react'
import { Button, Card, ErrorNote, Field, Input } from '../../components/ui'
import { Breadcrumb, LoadingSpinner } from '../../components/shared'
import { useAuth } from '../../lib/auth'
import { bookingEmail, rememberBookingEmail } from '../../lib/checkout'
import { holdApi } from '../../lib/hold'
import { ApiRequestError } from '../../lib/http'
import { bookingQuery } from '../../lib/public-queries'
import { nightsLabel } from '../../lib/search'
import { SERVICE_PRICING_LABEL, type BookingConfirmation, type ServicePricing } from '../../lib/types'
import { cn, fmtDate, fmtTime, moneyExact, nightsBetween } from '../../lib/utils'

const confirmationRoute = getRouteApi('/_public/booking/$reference')
const findRoute = getRouteApi('/_public/booking')

const REF = /^RV-[0-9A-F]{8}$/

/** Find a booking by reference + the email it was made with. */
export function FindBookingPage() {
  const { reference } = findRoute.useSearch()
  return (
    <Page crumb="Find a booking">
      <Card className="mx-auto max-w-lg space-y-4 p-8">
        <div className="space-y-1 text-center">
          <Search className="mx-auto size-9 text-primary" />
          <h1 className="text-2xl font-extrabold tracking-tight text-strong">Find your booking</h1>
          <p className="text-muted">Enter the reference from your confirmation and the email you booked with.</p>
        </div>
        <LookupForm initialReference={reference ?? ''} />
      </Card>
    </Page>
  )
}

/** `onFound` is for the confirmation page itself (same URL, so no navigation would re-render it). */
function LookupForm({ initialReference, notice, onFound }: { initialReference: string; notice?: string; onFound?: (email: string) => void }) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [reference, setReference] = useState(initialReference)
  const [email, setEmail] = useState('')
  const [problem, setProblem] = useState<string | null>(notice ?? null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    const ref = reference.trim().toUpperCase()
    if (!REF.test(ref)) return setProblem('Booking references look like RV-1A2B3C4D')
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) return setProblem('Enter the email address the booking was made with')
    setBusy(true)
    setProblem(null)
    try {
      const booking = await holdApi.findBooking(ref, email)
      // Keep the booking's own email (a signed-in owner may have typed another one).
      rememberBookingEmail(ref, booking.guest.email)
      qc.setQueryData(bookingQuery(ref, booking.guest.email.toLowerCase()).queryKey, booking)
      if (onFound && ref === initialReference) return onFound(booking.guest.email.toLowerCase())
      await navigate({ to: '/booking/$reference', params: { reference: ref } })
    } catch (err) {
      setProblem(err instanceof ApiRequestError && err.status === 0
        ? "We couldn't reach Roomsville. Check your connection and try again."
        : err instanceof Error ? err.message : 'Something went wrong')
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      <Field label="Booking reference"><Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="RV-1A2B3C4D" autoCapitalize="characters" className="font-mono" /></Field>
      <Field label="Email"><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" /></Field>
      {problem && <div role="alert"><ErrorNote>{problem}</ErrorNote></div>}
      <Button type="submit" size="lg" className="w-full" loading={busy}>Show my booking</Button>
    </form>
  )
}

/** The confirmation: opens straight away after checkout (email kept in this tab) or for the signed-in guest. */
export function BookingConfirmationPage() {
  const { reference: raw } = confirmationRoute.useParams()
  const reference = raw.toUpperCase()
  const { user, ready } = useAuth()
  const [email, setEmail] = useState(() => bookingEmail(reference))
  const canAsk = !!email || (!!user && user.role === 'user')
  const { data, error, isPending } = useQuery({ ...bookingQuery(reference, email), enabled: ready && canAsk })

  if (!ready || (canAsk && isPending)) return <div className="grid min-h-[50vh] place-items-center"><LoadingSpinner label="Loading your booking" /></div>
  if (!canAsk || error) {
    const notice = error ? (error instanceof ApiRequestError && error.status === 0 ? "We couldn't reach Roomsville. Check your connection and try again." : error.message) : undefined
    return (
      <Page crumb={reference}>
        <Card className="mx-auto max-w-lg space-y-4 p-8">
          <div className="space-y-1 text-center">
            <h1 className="text-2xl font-extrabold tracking-tight text-strong">Open booking {REF.test(reference) ? reference : ''}</h1>
            <p className="text-muted">For your privacy, enter the email address this booking was made with.</p>
          </div>
          <LookupForm initialReference={REF.test(reference) ? reference : ''} notice={notice} onFound={setEmail} />
        </Card>
      </Page>
    )
  }
  return <Confirmation booking={data!} />
}

function Confirmation({ booking: b }: { booking: BookingConfirmation }) {
  const nights = nightsBetween(b.checkIn, b.checkOut)
  const cancelled = b.status === 'cancelled'
  return (
    <Page crumb={b.reference}>
      <Card className="space-y-2 p-6 text-center sm:p-8">
        <CheckCircle2 className={cancelled ? 'mx-auto size-11 text-muted' : 'mx-auto size-11 text-success'} />
        <h1 className="text-3xl font-extrabold tracking-tight text-strong">{cancelled ? 'This booking was cancelled' : b.status === 'completed' ? 'Thanks for staying' : 'Your booking is confirmed'}</h1>
        <p className="text-muted">
          {b.references.length > 1 ? 'References' : 'Reference'}{' '}
          <span className="font-mono text-base font-bold text-strong">{b.references.join(', ')}</span>
          {!cancelled && <> · Keep it: with <span className="font-medium text-text">{b.guest.email}</span> it opens this booking again</>}
        </p>
      </Card>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 space-y-6">
          <Card className="space-y-4 p-6">
            <div>
              <Link to="/hotels/$slug" params={{ slug: b.hotel.slug }} className="text-xl font-bold text-strong hover:text-primary">{b.hotel.name}</Link>
              <p className="mt-1 flex items-center gap-1.5 text-sm text-muted"><MapPin className="size-4" /> {/* A Places address already names the city and country. */}
                {b.hotel.address && b.hotel.address.includes(b.hotel.city) ? b.hotel.address : [b.hotel.address, b.hotel.city, b.hotel.country].filter(Boolean).join(', ')}</p>
            </div>
            <dl className="grid gap-4 text-sm sm:grid-cols-2">
              <Item icon={<CalendarDays className="size-4 text-primary" />} label="Check-in">
                {fmtDate(b.checkIn, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}{b.hotel.checkInTime && <> from {fmtTime(b.hotel.checkInTime)}</>}
              </Item>
              <Item icon={<CalendarDays className="size-4 text-primary" />} label="Check-out">
                {fmtDate(b.checkOut, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}{b.hotel.checkOutTime && <> by {fmtTime(b.hotel.checkOutTime)}</>}
              </Item>
              <Item icon={<Clock className="size-4 text-primary" />} label="Room">
                {b.rooms > 1 ? `${b.rooms} × ` : ''}{b.roomType.name} · {nightsLabel(nights)}
              </Item>
              <Item icon={<Users className="size-4 text-primary" />} label="Guests">
                {b.adults} adult{b.adults === 1 ? '' : 's'}{b.children ? `, ${b.children} child${b.children === 1 ? '' : 'ren'} (age${b.childAges.length === 1 ? '' : 's'} ${b.childAges.join(', ')})` : ''}
              </Item>
            </dl>
          </Card>

          <Card className="space-y-3 p-6">
            <h2 className="text-lg font-semibold text-strong">Booked by</h2>
            <p className="text-sm text-text">{b.guest.name} · {b.guest.email}{b.guest.phone && ` · ${b.guest.phone}`}</p>
            {b.specialRequests && <p className="text-sm text-muted"><span className="font-medium text-text">Your requests: </span>{b.specialRequests}</p>}
            {b.hotel.cancellationPolicy && <p className="text-sm text-muted"><span className="font-medium text-text">Cancellation: </span>{b.hotel.cancellationPolicy}</p>}
          </Card>

          <div className="flex flex-wrap gap-3 print:hidden">
            <Button variant="outline" onClick={() => window.print()}><Printer className="size-4" /> Print</Button>
            <Link to="/booking" search={{}} className="inline-flex h-11 items-center rounded-2xl px-5 text-sm font-semibold text-muted hover:bg-surface-3">Find another booking</Link>
          </div>
        </div>

        <aside>
          <Card className="space-y-3 p-5">
            <h2 className="font-semibold text-strong">Price</h2>
            <dl className="space-y-2 text-sm">
              <Line label={`Room${b.rooms > 1 ? 's' : ''}, ${nightsLabel(nights)}`} value={b.roomTotal} currency={b.currency} />
              {b.childFees > 0 && <Line label="Child fees" value={b.childFees} currency={b.currency} />}
              {b.services.map((s) => (
                <Line key={s.serviceId} label={`${s.name}${s.quantity > 1 ? ` × ${s.quantity}` : ''} (${SERVICE_PRICING_LABEL[s.pricing as ServicePricing] ?? s.pricing})`} value={s.total} currency={b.currency} />
              ))}
              <Line label="Taxes" value={b.taxTotal} currency={b.currency} />
              <div className="flex items-baseline justify-between border-t border-border pt-3">
                <dt className="font-semibold text-strong">Total</dt>
                <dd className="text-xl font-bold text-strong">{moneyExact(b.total, b.currency)}</dd>
              </div>
            </dl>
            <div className={cn('flex items-start gap-2 rounded-2xl p-3 text-sm', b.paymentStatus === 'paid' ? 'bg-success-soft' : 'bg-surface-2')}>
              <ReceiptText className={cn('mt-0.5 size-4 shrink-0', b.paymentStatus === 'paid' ? 'text-success' : 'text-primary')} />
              <p className="text-muted">
                {b.paymentStatus === 'paid'
                  ? <><span className="font-semibold text-success">Paid online</span>: {moneyExact(b.total, b.currency)} charged by card. Nothing more to pay for the room.</>
                  : b.paymentStatus === 'refunded' ? 'Refunded.'
                  : b.paymentMethod === 'pay_at_hotel'
                    ? <><span className="font-semibold text-text">Pay at the hotel</span>: nothing has been charged. You pay {b.hotel.name} in {b.currency} during your stay.</>
                    : 'Not paid yet.'}
              </p>
            </div>
          </Card>
        </aside>
      </div>
    </Page>
  )
}

function Item({ icon, label, children }: { icon: React.ReactNode; label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-2.5">
      <span className="mt-0.5">{icon}</span>
      <div><dt className="text-xs font-medium uppercase tracking-wide text-subtle">{label}</dt><dd className="text-text">{children}</dd></div>
    </div>
  )
}

function Line({ label, value, currency }: { label: string; value: number; currency: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-muted">{label}</dt>
      <dd className="font-medium text-text">{moneyExact(value, currency)}</dd>
    </div>
  )
}

function Page({ crumb, children }: { crumb: string; children: React.ReactNode }) {
  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 pt-6 sm:px-8">
      <Breadcrumb items={[{ label: 'Hotels', to: '/hotels' }, { label: 'Bookings', to: '/booking' }, { label: crumb }]} />
      {children}
    </div>
  )
}
