import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router'
import { CalendarDays, CheckCircle2, Clock, Hourglass, Link2Off, MapPin, Phone, Printer, ReceiptText, RotateCcw, Search, Users, XCircle } from 'lucide-react'
import { Button, Card, ErrorNote, Field, Input, Modal } from '../../components/ui'
import { Breadcrumb, LoadingSpinner } from '../../components/shared'
import { BankDetails } from '../../components/public/BankTransfer'
import { useAuth } from '../../lib/auth'
import { bookingEmail, rememberBookingEmail } from '../../lib/checkout'
import { holdApi } from '../../lib/hold'
import { ApiRequestError } from '../../lib/http'
import { bookingQuery } from '../../lib/public-queries'
import { nightsLabel } from '../../lib/search'
import { SERVICE_PRICING_LABEL, type BookingConfirmation, type ServicePricing } from '../../lib/types'
import { toast } from '../../lib/toast'
import { useDocumentTitle, useSite } from '../../lib/site'
import { cn, fmtDate, fmtTime, moneyExact, nightsBetween, telHref } from '../../lib/utils'

const confirmationRoute = getRouteApi('/_public/booking/$reference')
const findRoute = getRouteApi('/_public/booking')

const REF = /^RV-[0-9A-F]{8}$/

/** Find a booking by reference + the email it was made with. */
export function FindBookingPage() {
  const { reference } = findRoute.useSearch()
  const heading = useSite().page('find-booking', {
    title: 'Find your booking', subtitle: 'Enter the reference from your confirmation and the email you booked with.',
  })
  useDocumentTitle(heading.title)
  return (
    <Page crumb="Find a booking">
      <Card className="mx-auto max-w-lg space-y-4 p-8">
        <div className="space-y-1 text-center">
          <Search className="mx-auto size-9 text-primary" />
          <h1 className="text-2xl font-extrabold tracking-tight text-strong">{heading.title}</h1>
          {heading.subtitle && <p className="text-muted">{heading.subtitle}</p>}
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
        ? "We couldn't reach the booking service. Check your connection and try again."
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
  const { data, error, isPending } = useQuery({ ...bookingQuery(reference, email), enabled: ready && canAsk, refetchInterval: whileWaiting })

  if (!ready || (canAsk && isPending)) return <div className="grid min-h-[50vh] place-items-center"><LoadingSpinner label="Loading your booking" /></div>
  if (!canAsk || error) {
    const notice = error ? (error instanceof ApiRequestError && error.status === 0 ? "We couldn't reach the booking service. Check your connection and try again." : error.message) : undefined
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
  return <Confirmation booking={data!} email={email} />
}

/**
 * Stage 18.7: "manage my booking" from the link in a booking email ({site}/manage#k=<token>). The token arrives in
 * the URL fragment (never sent to a server), moves into this tab's storage and out of the address bar, and goes to
 * the API in a request body. It opens that booking only: view, print and cancel. No email, no account needed.
 */
const MANAGE_KEY = 'roomsville:manage-token'
/** The link's token; '' for a link that was cut off (a #k= that isn't 64 hex characters); null for none. */
let lastTaken: string | null | undefined // the same answer again once the fragment is gone (StrictMode runs initializers twice)
function takeManageToken(): string | null {
  if (!window.location.hash && lastTaken !== undefined) return lastTaken
  return (lastTaken = readManageToken())
}
function readManageToken(): string | null {
  const raw = /(?:^#|&)k=([^&]*)/.exec(window.location.hash)?.[1]
  if (raw !== undefined && !/^[0-9a-fA-F]{64}$/.test(raw)) {
    try { sessionStorage.removeItem(MANAGE_KEY) } catch { /* ignore */ }
    window.history.replaceState(window.history.state, '', window.location.pathname)
    return ''
  }
  const fromHash = raw?.toLowerCase()
  if (fromHash) {
    try { sessionStorage.setItem(MANAGE_KEY, fromHash) } catch { /* private mode: keep it in memory only */ }
    window.history.replaceState(window.history.state, '', window.location.pathname)
    return fromHash
  }
  try { return sessionStorage.getItem(MANAGE_KEY) } catch { return null }
}
export const manageQuery = (token: string) => ({
  queryKey: ['manage-booking', token] as const,
  queryFn: () => holdApi.openBookingLink(token),
  retry: (n: number, e: unknown) => !(e instanceof ApiRequestError && e.status >= 400 && e.status < 500) && n < 2,
})

export function ManageBookingPage() {
  const [token, setToken] = useState(takeManageToken)
  // Another link opened in this same tab changes only the #fragment: take that one instead.
  useEffect(() => {
    const onHash = () => { if (window.location.hash) setToken(takeManageToken()) }
    onHash()
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])
  const { data, error, isPending, refetch } = useQuery({ ...manageQuery(token ?? ''), enabled: !!token, refetchInterval: whileWaiting })

  if (token && isPending) return <div className="grid min-h-[50vh] place-items-center"><LoadingSpinner label="Opening your booking" /></div>
  if (!token || error) {
    const status = error instanceof ApiRequestError ? error.status : null
    const title = token === '' ? "This link isn't complete" : status === 410 ? 'This link has expired' : status === 0 ? "We couldn't open your booking" : "This link doesn't open a booking"
    const text = token === '' ? 'Part of the link is missing. Copy the whole link from your booking email, or find your booking with its reference and email.'
      : !token ? 'Open the link from your booking email again, or find your booking with its reference and email.'
      : status === 0 ? "We couldn't reach the booking service. Check your connection and try again." : (error as Error).message
    return (
      <Page crumb="Manage booking">
        <Card className="mx-auto max-w-lg space-y-4 p-8">
          <div className="space-y-2 text-center">
            <span className="mx-auto grid size-12 place-items-center rounded-2xl bg-surface-2 text-muted"><Link2Off className="size-6" /></span>
            <h1 className="text-2xl font-extrabold tracking-tight text-strong">{title}</h1>
            <p className="text-muted">{text}</p>
            {status === 0 && <Button variant="outline" onClick={() => refetch()}>Try again</Button>}
          </div>
          {status !== 0 && <LookupForm initialReference="" />}
        </Card>
      </Page>
    )
  }
  return <Confirmation booking={data!} email={null} manageToken={token} />
}

/**
 * Waiting (pending) for the hotel: to call a guest who pays there, or to see an older booking's bank transfer arrive.
 * The page looks again by itself until then.
 */
const awaitingHotel = (b: BookingConfirmation | undefined) => b?.status === 'pending'
const whileWaiting = (q: { state: { data?: BookingConfirmation } }) => (awaitingHotel(q.state.data) ? (q.state.data?.confirmBy ? 15_000 : 5000) : false)

function Confirmation({ booking: b, email, manageToken }: { booking: BookingConfirmation; email: string | null; manageToken?: string }) {
  const nights = nightsBetween(b.checkIn, b.checkOut)
  const cancelled = b.status === 'cancelled'
  const waiting = awaitingHotel(b)
  const transfer = waiting && b.paymentMethod === 'bank_transfer'
  // Released before the hotel ever confirmed it (not cancelled by the guest).
  const unconfirmed = cancelled && !b.confirmedAt && !!b.cancelledBy && b.cancelledBy !== 'guest'
  // The hotel confirmed it while this page was open.
  const wasWaiting = useRef(waiting)
  useEffect(() => {
    if (wasWaiting.current && b.status === 'confirmed') toast.success(`Your booking ${b.reference} is confirmed`)
    wasWaiting.current = awaitingHotel(b)
  }, [b])
  const phone = b.hotel.phone?.trim()
  return (
    <Page crumb={b.reference}>
      {waiting ? (
        <Card className="space-y-4 p-6 text-center sm:p-8">
          <span className="mx-auto grid size-14 place-items-center rounded-full bg-warning-soft text-warning"><Hourglass className="size-7 animate-pulse" /></span>
          <h1 className="text-3xl font-extrabold tracking-tight text-strong">{transfer ? 'Your booking is being processed' : b.rooms > 1 ? 'Your rooms are reserved' : 'Your room is reserved'}</h1>
          <p className="mx-auto max-w-xl text-muted">
            {transfer
              ? <>Your room{b.rooms > 1 ? 's are' : ' is'} reserved. {b.hotel.name} confirms the booking within 5 minutes of your transfer arriving,
                  and this page updates by itself.</>
              : <>{b.hotel.name} will call you{b.guest.phone && <> on <span className="font-semibold text-text">{b.guest.phone}</span></>} to confirm. Please keep your phone close.</>}
          </p>
          {b.confirmBy && <p className="text-sm text-muted">If the property can't confirm by <span className="font-semibold text-text">{fmtLocal(b.confirmBy)}</span>, the room{b.rooms > 1 ? 's are' : ' is'} released.</p>}
          <p className="text-sm text-muted">
            {b.references.length > 1 ? 'References' : 'Reference'}{' '}
            <span className="font-mono text-base font-bold text-strong">{b.references.join(', ')}</span>
            {!manageToken && <> · Keep it: with <span className="font-medium text-text">{b.guest.email}</span> it opens this booking again</>}
          </p>
          {(transfer || phone) && <div className="mx-auto max-w-md space-y-3 border-t border-border pt-4">
            <p className="text-sm text-text">Can't wait? {transfer ? `Feel free to call ${b.hotel.name} to confirm your transfer.` : `You can call ${b.hotel.name} first.`}</p>
            {phone
              ? <a href={telHref(phone)} className="inline-flex h-12 items-center gap-2 rounded-full bg-primary px-6 text-sm font-semibold text-white hover:bg-primary-hover">
                  <Phone className="size-4" /> Call to confirm · {phone}
                </a>
              : <p className="text-sm text-muted">The property's phone number is in your booking email.</p>}
          </div>}
        </Card>
      ) : (
      <Card className="space-y-2 p-6 text-center sm:p-8">
        <CheckCircle2 className={cancelled ? 'mx-auto size-11 text-muted' : 'mx-auto size-11 text-success'} />
        <h1 className="text-3xl font-extrabold tracking-tight text-strong">{unconfirmed ? "This booking wasn't confirmed" : cancelled ? 'This booking was cancelled' : b.status === 'completed' ? 'Thanks for staying' : 'Your booking is confirmed'}</h1>
        {unconfirmed && <p className="mx-auto max-w-xl text-muted">{b.hotel.name} couldn't confirm it{b.cancelledBy === 'system' ? ' in time' : ''}, so the room was released. Nothing was charged.{phone && <> You can call them on <a href={telHref(phone)} className="font-semibold text-primary">{phone}</a>.</>}</p>}
        <p className="text-muted">
          {b.references.length > 1 ? 'References' : 'Reference'}{' '}
          <span className="font-mono text-base font-bold text-strong">{b.references.join(', ')}</span>
          {!cancelled && (manageToken
            ? <> · Opened from your private booking link: keep that email to come back</>
            : <> · Keep it: with <span className="font-medium text-text">{b.guest.email}</span> it opens this booking again</>)}
        </p>
      </Card>
      )}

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

          <CancelCard booking={b} email={email} manageToken={manageToken} />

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
                  ? b.paymentMethod === 'bank_transfer'
                    ? <><span className="font-semibold text-success">Paid by bank transfer</span>: {moneyExact(b.total, b.currency)} received by {b.hotel.name}. Your receipt is in your email.</>
                    : b.paymentMethod === 'pay_at_hotel'
                      ? <><span className="font-semibold text-success">Paid at the property</span>: {moneyExact(b.total, b.currency)}. Nothing more to pay for the room.</>
                      : <><span className="font-semibold text-success">Paid online</span>: {moneyExact(b.total, b.currency)} charged by card. Nothing more to pay for the room.</>
                  : b.paymentStatus === 'refunded' ? <><span className="font-semibold text-text">Refunded</span>: the payment was returned to your card.</>
                  : b.paymentStatus === 'partially_refunded' ? <><span className="font-semibold text-text">Partly refunded</span>: see the refund below.</>
                  : cancelled ? 'Nothing was charged.'
                  : b.paymentMethod === 'bank_transfer'
                    ? waiting
                      ? <><span className="font-semibold text-text">Bank transfer</span>: send {moneyExact(b.total, b.currency)} to the account below, with your reference.</>
                      : <><span className="font-semibold text-text">Bank transfer</span>: {moneyExact(b.total, b.currency)} to {b.hotel.name}.</>
                  : b.paymentMethod === 'pay_at_hotel'
                    ? <><span className="font-semibold text-text">Pay at the property</span>: nothing has been charged. You pay {b.hotel.name} in {b.currency} during your stay.</>
                    : 'Not paid yet.'}
              </p>
            </div>
            {transfer && <BankDetails hotelName={b.hotel.name} amount={b.total} currency={b.currency} reference={b.reference} />}
            {(b.refunds ?? []).length > 0 && <Refunds booking={b} />}
          </Card>
        </aside>
      </div>
    </Page>
  )
}

/** In the guest's own time: when the hotel's call is due. */
const fmtLocal = (iso: string) => new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const fmtMoment = (iso: string) => new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short' })

/**
 * What cancelling would mean now, and the button. Gone once cancelled, checked in or past check-in time.
 * `inline` drops the card frame (the account's booking list); `onCancelled` lets that list refresh.
 */
export function CancelCard({ booking: b, email, manageToken, inline, onCancelled }: {
  booking: BookingConfirmation; email: string | null; manageToken?: string; inline?: boolean; onCancelled?: (after: BookingConfirmation) => void
}) {
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const t = b.cancellation
  if (!t || (b.status !== 'confirmed' && b.status !== 'pending')) return null
  const paid = b.paymentMethod === 'online' && b.paymentStatus === 'paid'
  const free = t.refundPercentNow === 100
  const outcome = !paid
    ? 'Nothing has been charged, so cancelling costs nothing.'
    : t.refundPercentNow === null ? ''
    : t.refundPercentNow === 0 ? `You paid ${moneyExact(b.total, b.currency)}; cancelling now refunds nothing.`
    : `You get ${moneyExact(t.refundAmountNow, b.currency)} back${free ? ' (everything you paid)' : ` (${t.refundPercentNow}% of ${moneyExact(b.total, b.currency)})`}, to the card you paid with.`
  const windowText = t.freeCancellationHours === 0 ? 'Free cancellation until check-in time.'
    : free ? `Free cancellation until ${fmtMoment(t.freeUntil)}.`
    : `The free cancellation window closed ${fmtMoment(t.freeUntil)}. Until check-in, cancelling refunds ${t.lateRefundPercent}% of a payment.`

  async function cancel() {
    setBusy(true)
    setProblem(null)
    try {
      const after = manageToken ? await holdApi.cancelBookingByLink(manageToken) : await holdApi.cancelBooking(b.reference, email)
      if (manageToken) qc.setQueryData(manageQuery(manageToken).queryKey, after)
      else qc.setQueryData(bookingQuery(b.reference, email).queryKey, after)
      onCancelled?.(after)
      setOpen(false)
      const back = (after.refunds ?? []).reduce((s, r) => s + r.amount, 0)
      if (after.alreadyCancelled) toast.info(`${b.reference} was already cancelled`)
      else toast.success(back > 0 ? `Cancelled ${b.reference}: ${moneyExact(back, b.currency)} is being refunded` : `Cancelled ${b.reference}`)
    } catch (err) {
      setProblem(err instanceof ApiRequestError && err.status === 0
        ? "We couldn't reach the booking service, so nothing was cancelled. Check your connection and try again."
        : err instanceof Error ? err.message : 'Something went wrong')
    } finally {
      setBusy(false)
    }
  }

  // A plain function, not a component: the modal inside must not remount on every render.
  const frame = (children: React.ReactNode) => inline
    ? <div className="space-y-3 print:hidden">{children}</div>
    : <Card className="space-y-3 p-6 print:hidden">{children}</Card>
  if (!t.canCancel) {
    return (
      frame(<>
        {!inline && <h2 className="text-lg font-semibold text-strong">Need to cancel?</h2>}
        <p className="text-sm text-muted">Check-in time has passed, so this booking can't be cancelled online. Contact {b.hotel.name}.</p>
      </>)
    )
  }
  return frame(
    <>
      {!inline && <h2 className="text-lg font-semibold text-strong">Need to cancel?</h2>}
      <p className="text-sm text-muted">{b.status === 'pending' ? 'Plans changed? Cancel so the property can offer the room to someone else.' : windowText} {outcome}</p>
      {problem && !open && <div role="alert"><ErrorNote>{problem}</ErrorNote></div>}
      <Button variant="outline" size={inline ? 'sm' : 'md'} onClick={() => { setProblem(null); setOpen(true) }}><XCircle className="size-4" /> Cancel booking</Button>
      <Modal open={open} onClose={() => !busy && setOpen(false)} title={`Cancel ${b.references.length > 1 ? `all ${b.references.length} rooms of ` : ''}${b.reference}?`}>
        <div className="space-y-2 text-sm leading-relaxed text-muted">
          <p>Your stay at <span className="font-medium text-text">{b.hotel.name}</span>, {fmtDate(b.checkIn, { day: 'numeric', month: 'short' })} – {fmtDate(b.checkOut, { day: 'numeric', month: 'short', year: 'numeric' })}, will be cancelled and the rooms released. This can't be undone.</p>
          {outcome && <p className="font-medium text-text">{outcome}</p>}
          {problem && <div role="alert"><ErrorNote>{problem}</ErrorNote></div>}
        </div>
        <div className="mt-6 flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => setOpen(false)} disabled={busy}>Keep my booking</Button>
          <Button type="button" variant="danger" loading={busy} onClick={cancel}>Cancel booking</Button>
        </div>
      </Modal>
    </>,
  )
}

const REFUND_STATUS = { pending: 'queued', processing: 'on its way', processed: 'refunded', failed: 'delayed: the property will retry' } as const

function Refunds({ booking: b }: { booking: BookingConfirmation }) {
  return (
    <div className="space-y-2 rounded-2xl bg-surface-2 p-3 text-sm">
      <p className="flex items-center gap-1.5 font-semibold text-strong"><RotateCcw className="size-4 text-primary" /> Refunds</p>
      <ul className="space-y-1">
        {b.refunds!.map((r) => (
          <li key={r.reference} className="flex items-baseline justify-between gap-3">
            <span className="text-muted">{r.bookingReference} · <span className={r.status === 'failed' ? 'text-danger' : r.status === 'processed' ? 'text-success' : 'text-text'}>{REFUND_STATUS[r.status]}</span></span>
            <span className="font-medium text-text">{moneyExact(r.amount, r.currency)}</span>
          </li>
        ))}
      </ul>
      <p className="text-xs text-subtle">Card refunds can take a few working days to show on your statement.</p>
    </div>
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
