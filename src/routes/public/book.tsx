import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router'
import { CalendarDays, Clock, CreditCard, Hotel, RotateCcw, ShieldCheck, Users } from 'lucide-react'
import { Button, Card, ErrorNote, Field, Input, Modal, Textarea } from '../../components/ui'
import { Breadcrumb, LoadingSpinner } from '../../components/shared'
import { ExtrasPicker, PriceSummary, type ChosenExtras } from '../../components/public/PriceSummary'
import { useAuth } from '../../lib/auth'
import { bookedReference, clearDraft, loadDraft, rememberBooking, saveDraft } from '../../lib/checkout'
import { announceReleased, holdApi, holdOrigin } from '../../lib/hold'
import { ApiRequestError } from '../../lib/http'
import { openPaystack } from '../../lib/paystack'
import { holdQuery, paymentModeQuery, roomTypeQuery } from '../../lib/public-queries'
import { nightsLabel, staySearch, type StaySearch } from '../../lib/search'
import { toast } from '../../lib/toast'
import type { BookingConfirmation, CheckoutGuest, CheckoutRequest, Hold, PaymentMethod, PaymentOutcome, PaymentStart } from '../../lib/types'
import { privateViewOf } from '../../lib/private-view'
import { cn, fmtDate, moneyExact, nightsBetween, PAY_LATER } from '../../lib/utils'

const routeApi = getRouteApi('/_public/book')

/** Where "choose again" goes: the same room and stay the hold was for. */
function selectionFor(hold: Hold | undefined, group: string): { roomTypeId: string; search: StaySearch } | null {
  if (hold) {
    return {
      roomTypeId: hold.roomType.id,
      search: staySearch({ checkIn: hold.checkIn, checkOut: hold.checkOut, rooms: hold.rooms, adults: hold.adults, children: hold.children, childAges: hold.childAges }),
    }
  }
  return holdOrigin(group)
}

/** Seconds left, ticking locally from the server's own count (so a wrong browser clock doesn't matter). */
function useSecondsLeft(hold: Hold | undefined, fetchedAt: number) {
  const deadline = hold ? fetchedAt + hold.secondsLeft * 1000 : 0
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!hold) return
    const t = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [hold])
  return hold ? Math.max(0, Math.ceil((deadline - now) / 1000)) : 0
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

/** Same checks and wording as complete_checkout, so most mistakes are caught before the request. */
function guestProblem(g: CheckoutGuest): string | null {
  if (!g.fullName.trim()) return "Enter the guest's full name"
  if (g.fullName.trim().length > 120) return 'The name can be at most 120 characters'
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(g.email.trim())) return 'Enter a valid email address for the confirmation'
  if (g.phone.replace(/\D/g, '').length < 7) return 'Enter a phone number with at least 7 digits so the property can reach you'
  return null
}

/** What went wrong at checkout, in the guest's terms: never just "dates unavailable". */
type Failure = { kind: 'ended' | 'missing' | 'conflict' | 'input' | 'session' | 'network' | 'declined' | 'closed' | 'other'; message: string }
function describe(err: unknown): Failure {
  if (!(err instanceof ApiRequestError)) return { kind: 'other', message: err instanceof Error ? err.message : 'Something went wrong' }
  switch (err.status) {
    case 0: return { kind: 'network', message: "We couldn't reach the booking service, so nothing was booked. Your rooms are still held: check your connection and try again." }
    case 400: return { kind: 'input', message: err.message }
    case 402: return { kind: 'declined', message: err.message } // the card was declined: nothing charged, rooms still held
    case 401: return { kind: 'session', message: 'Your sign-in session has expired. Sign in again to book with your account, or sign out to book as a guest.' }
    case 404: return { kind: 'missing', message: 'This hold no longer belongs to this browser or account, so it cannot be booked here.' }
    case 409: return { kind: 'conflict', message: err.message } // hotel inactive, room taken, option not offered, paid but rooms gone
    case 410: return { kind: 'ended', message: err.message } // hold expired or released
    default: return { kind: 'other', message: err.message }
  }
}

export function BookPage() {
  const { hold: group } = routeApi.useSearch()
  if (!group) {
    return <Gone title="No rooms are held" message="Pick a room and your dates, then press Reserve to hold them while you book." target={null} />
  }
  return <HeldBooking group={group} />
}

function HeldBooking({ group }: { group: string }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const { data: hold, error, isPending, dataUpdatedAt, refetch } = useQuery(holdQuery(group))
  const secondsLeft = useSecondsLeft(hold, dataUpdatedAt)
  const [ended, setEnded] = useState<string | null>(null)
  // While the guest is in the payment window the page stays: a payment made as the hold runs out
  // is still checked (the server re-takes the rooms if they are free, or flags a refund).
  const [paying, setPaying] = useState(false)
  const expired = !!hold && secondsLeft === 0 && !paying
  const target = selectionFor(hold, group)

  // When the hold runs out its rooms are open again: refresh availability everywhere.
  useEffect(() => {
    if (expired) void qc.invalidateQueries({ queryKey: ['public', 'room-type'] })
  }, [expired, qc])

  if (isPending) return <div className="grid min-h-[50vh] place-items-center"><LoadingSpinner label="Loading your held rooms" /></div>

  if (error) {
    const status = error instanceof ApiRequestError ? error.status : 0
    const booked = bookedReference(group)
    if (booked && (status === 410 || status === 404)) return <AlreadyBooked reference={booked} />
    if (status === 410) return <Gone title="This hold has ended" message={error.message} target={target} />
    if (status === 404) {
      return <Gone title="We can't find this hold" message="It may have been made in another browser. Holds belong to the browser (or signed-in account) that made them." target={target} />
    }
    return (
      <Shell>
        <Card className="space-y-4 p-6">
          <p role="alert" className="font-medium text-danger">{describe(error).message}</p>
          <Button variant="outline" onClick={() => void refetch()}><RotateCcw className="size-4" /> Try again</Button>
        </Card>
      </Shell>
    )
  }

  if (ended) return <Gone title="This hold has ended" message={ended} target={target} />
  if (expired) {
    return <Gone title="Your hold has expired" message={`The rooms were held for ${hold.holdMinutes} minute${hold.holdMinutes === 1 ? '' : 's'} and are open for booking again.`} target={target} />
  }

  const low = secondsLeft <= 60
  return (
    <Shell hold={hold}>
      <div className={cn('flex flex-wrap items-center gap-3 rounded-2xl border px-4 py-3', low ? 'border-warning bg-warning-soft' : 'border-primary bg-primary-soft')} role="timer" aria-live="off">
        <Clock className={cn('size-5', low ? 'text-warning' : 'text-primary')} />
        <p className="text-sm text-text">
          {hold.rooms === 1 ? 'Your room is' : `Your ${hold.rooms} rooms are`} held for{' '}
          <span className="font-mono text-base font-bold text-strong" aria-label={`${Math.floor(secondsLeft / 60)} minutes ${secondsLeft % 60} seconds`}>{clock(secondsLeft)}</span>
          {low ? '. Finish soon or the rooms open up for other guests.' : `. Nobody else can book ${hold.rooms === 1 ? 'it' : 'them'} in that time.`}
        </p>
      </div>
      <Checkout hold={hold} group={group} target={target} onEnded={setEnded} onPaying={setPaying}
        onBooked={(reference) => void navigate({ to: '/booking/$reference', params: { reference } })} />
    </Shell>
  )
}

function Checkout({ hold, group, target, onEnded, onPaying, onBooked }: {
  hold: Hold; group: string; target: { roomTypeId: string; search: StaySearch } | null
  onEnded: (message: string) => void; onPaying: (paying: boolean) => void; onBooked: (reference: string) => void
}) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const { user } = useAuth()
  const profile = user?.role === 'user' ? user.profile : null
  const { data: room } = useQuery(roomTypeQuery(hold.roomType.id))
  const { data: payMode, isPending: modePending } = useQuery(paymentModeQuery())
  const onlineWorks = hold.paymentOptions.online && !!payMode
  // In naira Paystack's window also offers a one-time account number to transfer to (confirmed automatically).
  const paystackTransfer = onlineWorks && payMode === 'paystack' && hold.currency === 'NGN'
  // Nothing is paid, so a reservation to pay at the property stays small (Postgres refuses more).
  const nights = nightsBetween(hold.checkIn, hold.checkOut)
  const tooMuch = hold.rooms > PAY_LATER.rooms ? `up to ${PAY_LATER.rooms} rooms` : nights > PAY_LATER.nights ? `stays of up to ${PAY_LATER.nights} nights` : null
  const payLater = hold.paymentOptions.payAtHotel && !tooMuch
  const [method, setMethod] = useState<PaymentMethod | null>(null)
  // A hotel seen through its private link: both choices are shown, switched off, so the booking can't be finished.
  const notLive = !!privateViewOf(hold.hotel.slug)
  // Pay at the property: the rooms are reserved, and the hotel calls the guest to confirm.
  const chosen: PaymentMethod | null = method ?? (onlineWorks ? 'online' : payLater ? 'pay_at_hotel' : null)
  const [simulated, setSimulated] = useState<PaymentStart | null>(null)

  // The form survives a reload (sessionStorage); a signed-in guest starts from their profile.
  const saved = useMemo(() => loadDraft(group), [group])
  const [guest, setGuest] = useState<CheckoutGuest>(() => saved?.guest ?? {
    fullName: profile?.fullName ?? '', email: user && profile ? user.email : '', phone: profile?.phone ?? '',
  })
  const [extras, setExtras] = useState<ChosenExtras>(() => saved?.extras ?? {})
  const [requests, setRequests] = useState(() => saved?.specialRequests ?? '')
  const [failure, setFailure] = useState<Failure | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [releasing, setReleasing] = useState(false)

  useEffect(() => { saveDraft(group, { guest, extras, specialRequests: requests }) }, [group, guest, extras, requests])

  const stay = { checkIn: hold.checkIn, checkOut: hold.checkOut, rooms: hold.rooms, adults: hold.adults, children: hold.children, childAges: hold.childAges }
  const set = (k: keyof CheckoutGuest) => (e: { target: { value: string } }) => { setGuest((g) => ({ ...g, [k]: e.target.value })); setFailure(null) }

  function finish(booking: BookingConfirmation, alreadyConfirmed: boolean) {
    clearDraft(group)
    rememberBooking(group, booking.reference, booking.guest.email)
    const pending = booking.status === 'pending'
    if (alreadyConfirmed) toast.info(`${booking.reference} was already ${pending ? 'reserved' : 'confirmed'} (this was a repeat attempt), so nothing was booked twice`)
    else if (pending) toast.success(`Reserved: ${booking.reference} at ${booking.hotel.name}. The property will call you to confirm`)
    else toast.success(booking.paymentStatus === 'paid' ? `Paid and booked: ${booking.reference} at ${booking.hotel.name}` : `Booked: ${booking.reference} at ${booking.hotel.name}`)
    void qc.invalidateQueries({ queryKey: ['public'] })
    onBooked(booking.reference)
  }

  function fail(err: unknown) {
    const f = describe(err)
    onPaying(false)
    setSimulated(null)
    if (f.kind === 'ended') return onEnded(f.message)
    setFailure(f)
    setSubmitting(false)
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    const problem = guestProblem(guest)
    if (problem) return setFailure({ kind: 'input', message: problem })
    if (requests.length > 1000) return setFailure({ kind: 'input', message: 'Special requests can be at most 1000 characters' })
    if (!chosen) return setFailure({ kind: 'other', message: tooMuch && hold.paymentOptions.payAtHotel
      ? `Paying at the property is for ${tooMuch}. Choose fewer, or call ${hold.hotel.name}.`
      : 'This property only takes online payment, and online payment is not available on this site right now.' })
    setSubmitting(true)
    setFailure(null)
    const req: CheckoutRequest = {
      guest: { fullName: guest.fullName.trim(), email: guest.email.trim(), phone: guest.phone.trim() },
      services: Object.entries(extras).map(([serviceId, quantity]) => ({ serviceId, quantity })),
      specialRequests: requests.trim() || undefined,
    }
    try {
      if (chosen === 'pay_at_hotel') {
        const booking = await holdApi.checkout(group, req)
        return finish(booking, !!booking.alreadyConfirmed)
      }
      const started = await holdApi.startPayment(group, req)
      if ('alreadyConfirmed' in started) return finish(started.booking, true) // hold.ts drops the flag from a fresh start
      onPaying(true)
      if (started.provider === 'simulated') return setSimulated(started) // the modal below reports what the guest chose
      await settle(started.reference, await openPaystack(started.accessCode ?? ''))
    } catch (err) {
      fail(err)
    }
  }

  /** After the popup: the server decides whether it was paid. */
  async function settle(reference: string, outcome: PaymentOutcome) {
    setSimulated(null)
    try {
      const result = await holdApi.verifyPayment(reference, outcome)
      if (result.status === 'paid') return finish(result.booking, result.alreadyConfirmed)
      onPaying(false)
      setSubmitting(false)
      setFailure({ kind: 'closed', message: outcome === 'closed'
        ? `The payment window was closed before paying. Nothing was charged and your rooms are still held: try again${payLater ? ' or choose Pay at the property' : ''}.`
        : 'Paystack has not confirmed this payment yet. If you were charged, the booking confirms itself within a few minutes; otherwise try again.' })
    } catch (err) {
      fail(err)
    }
  }

  async function chooseOtherDates() {
    setReleasing(true)
    try {
      const released = await holdApi.release(group)
      announceReleased(released)
      clearDraft(group)
      await qc.invalidateQueries({ queryKey: ['public'] })
      if (target) await navigate({ to: '/rooms/$roomTypeId', params: { roomTypeId: target.roomTypeId }, search: target.search })
    } catch (err) {
      toast.fromError(err, 'We could not release the hold')
      setReleasing(false)
    }
  }

  const policy = room?.hotel.settings?.cancellationPolicy?.trim()

  return (
    <form onSubmit={submit} noValidate className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
      <div className="min-w-0 space-y-6">
        <Card className="space-y-4 p-6">
          <div>
            <p className="text-sm font-medium text-muted">{hold.hotel.name}, {hold.hotel.city}</p>
            <h1 className="text-2xl font-extrabold tracking-tight text-strong">{hold.rooms > 1 ? `${hold.rooms} × ` : ''}{hold.roomType.name}</h1>
          </div>
          <ul className="grid gap-3 text-sm text-text sm:grid-cols-2">
            <li className="flex items-center gap-2"><CalendarDays className="size-4 text-primary" /> {fmtDate(hold.checkIn, { weekday: 'short', month: 'short', day: 'numeric' })} – {fmtDate(hold.checkOut, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })} · {nightsLabel(nights)}</li>
            <li className="flex items-center gap-2"><Users className="size-4 text-primary" /> {hold.adults} adult{hold.adults === 1 ? '' : 's'}{hold.children ? `, ${hold.children} child${hold.children === 1 ? '' : 'ren'} (age${hold.childAges.length === 1 ? '' : 's'} ${hold.childAges.join(', ')})` : ''}</li>
            <li className="flex items-center gap-2 sm:col-span-2"><Hotel className="size-4 text-primary" /> Hold {hold.references.length === 1 ? 'reference' : 'references'}: <span className="font-mono font-semibold text-strong">{hold.references.join(', ')}</span></li>
          </ul>
        </Card>

        <Card className="space-y-4 p-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-lg font-semibold text-strong">Who is staying</h2>
            {user && profile
              ? <p className="text-sm text-muted">Booking as {user.email}</p>
              : !user && <p className="text-sm text-muted">Booking as a guest. <Link to="/login" search={{ redirect: `/book?hold=${group}` }} className="font-medium text-primary">Sign in</Link> to keep it in your account.</p>}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Full name"><Input value={guest.fullName} onChange={set('fullName')} autoComplete="name" required maxLength={120} /></Field>
            <Field label="Phone" hint={chosen === 'pay_at_hotel' ? 'The property calls this number to confirm your booking.' : 'The property calls this number if your plans change.'}><Input type="tel" value={guest.phone} onChange={set('phone')} autoComplete="tel" required maxLength={40} /></Field>
            <div className="sm:col-span-2">
              <Field label="Email" hint="Your confirmation goes here. Use it with your reference to open the booking again.">
                <Input type="email" value={guest.email} onChange={set('email')} autoComplete="email" required maxLength={254} />
              </Field>
            </div>
            <div className="sm:col-span-2">
              <Field label="Special requests (optional)" hint={`${requests.length}/1000 · The property will do its best; requests are not guaranteed.`}>
                <Textarea value={requests} onChange={(e) => { setRequests(e.target.value); setFailure(null) }} maxLength={1000} placeholder="Arrival time, cot, quiet room…" />
              </Field>
            </div>
          </div>
        </Card>

        {room?.services && room.services.length > 0 && (
          <Card className="p-6"><ExtrasPicker services={room.services} currency={room.hotel.currency} value={extras} onChange={setExtras} /></Card>
        )}

        <Card className="space-y-3 p-6">
          <h2 className="text-lg font-semibold text-strong">Payment</h2>
          <div role="radiogroup" aria-label="How you pay" className="grid gap-3">
            {notLive && (
              <>
                <PayOption icon={CreditCard} title="Pay now" selected={false} disabled onSelect={() => {}} text="Off until the property goes live." />
                <PayOption icon={Hotel} title="Reserve now, pay at the property" selected={false} disabled onSelect={() => {}} text="Off until the property goes live." />
              </>
            )}
            {hold.paymentOptions.online && (
              <PayOption icon={CreditCard} title={paystackTransfer ? 'Pay now: card or bank transfer' : 'Pay now by card'} selected={chosen === 'online'} disabled={!onlineWorks || submitting}
                onSelect={() => { setMethod('online'); setFailure(null) }}
                text={modePending ? 'Checking online payment…'
                  : !payMode ? 'Online payment is not available on this site right now, so this option is off.'
                  : paystackTransfer
                    ? `Paid securely with Paystack in ${hold.currency}: use a card, or choose Bank Transfer to get an account number just for this payment and send it from your bank app. Your booking is confirmed as soon as the money arrives.`
                    : `Paid securely with Paystack in ${hold.currency}${payMode === 'simulated' ? ' (test mode: a simulated payment window, no real card is charged)' : ''}. Your booking is confirmed once the payment clears.`} />
            )}
            {hold.paymentOptions.payAtHotel && (
              <PayOption icon={Hotel} title="Reserve now, pay at the property" selected={chosen === 'pay_at_hotel'} disabled={!payLater || submitting}
                onSelect={() => { setMethod('pay_at_hotel'); setFailure(null) }}
                text={tooMuch
                  ? `Only for ${tooMuch}. For more, ${onlineWorks ? 'pay now or ' : ''}call ${hold.hotel.name}.`
                  : `Nothing to pay today. ${hold.hotel.name} will call you to confirm, and you pay in ${hold.currency} when you arrive.`} />
            )}
          </div>
          {!notLive && !hold.paymentOptions.online && <p className="text-xs text-subtle">{hold.hotel.name} doesn't take online payment{(['NGN', 'GHS', 'ZAR', 'KES', 'USD'].includes(hold.currency)) ? '' : ` (Paystack can't charge ${hold.currency})`}.</p>}
          {policy && <p className="text-sm text-muted"><span className="font-medium text-text">Cancellation: </span>{policy}</p>}
        </Card>

        {failure && (
          <div role="alert" className="space-y-2">
            <ErrorNote>{failure.message}</ErrorNote>
            {failure.kind === 'session' && <Link to="/login" search={{ redirect: `/book?hold=${group}` }} className="text-sm font-medium text-primary">Sign in again</Link>}
          </div>
        )}
        <div className="flex flex-wrap gap-3">
          <Button type="submit" size="lg" loading={submitting} disabled={releasing || !chosen}>{chosen === 'online' ? 'Pay now' : chosen === 'pay_at_hotel' ? `Reserve room${hold.rooms > 1 ? 's' : ''}` : 'Confirm booking'}</Button>
          <Button type="button" size="lg" variant="outline" loading={releasing} disabled={submitting} onClick={() => void chooseOtherDates()}>Choose other dates</Button>
        </div>
      </div>

      <aside>
        <Card className="sticky top-24 space-y-3 p-5">
          <h2 className="font-semibold text-strong">Price</h2>
          {room
            ? <PriceSummary roomTypeId={room.id} nightlyRate={Number(room.basePrice)} currency={room.hotel.currency} settings={room.hotel.settings} services={room.services ?? []} stay={stay} extras={extras} />
            : (
              <dl className="space-y-2 text-sm">
                <Line label={`${hold.rooms > 1 ? `${hold.rooms} rooms × ` : ''}${nightsLabel(nights)} at ${moneyExact(hold.roomType.basePrice, hold.currency)}`} value={hold.roomTotal} currency={hold.currency} />
                {hold.childFees > 0 && <Line label="Child fees" value={hold.childFees} currency={hold.currency} />}
                <Line label="Taxes" value={hold.taxTotal} currency={hold.currency} />
                <div className="flex items-baseline justify-between border-t border-border pt-3">
                  <dt className="font-semibold text-strong">Total</dt>
                  <dd className="text-xl font-bold text-strong">{moneyExact(hold.total, hold.currency)}</dd>
                </div>
              </dl>
            )}
          <p className="flex items-center gap-1.5 text-xs text-subtle"><ShieldCheck className="size-3.5 text-success" /> The property's own rates, fees and taxes. Your booking is priced again on our server.</p>
        </Card>
      </aside>
      <SimulatedPaystack payment={simulated} onDone={(outcome) => simulated && void settle(simulated.reference, outcome)} />
    </form>
  )
}

function PayOption({ icon: Icon, title, text, selected, disabled, onSelect }: {
  icon: typeof CreditCard; title: string; text: string; selected: boolean; disabled?: boolean; onSelect: () => void
}) {
  return (
    <button type="button" role="radio" aria-checked={selected} disabled={disabled} onClick={onSelect}
      className={cn('flex items-start gap-3 rounded-2xl border p-4 text-left transition disabled:cursor-not-allowed disabled:opacity-60',
        selected ? 'border-primary bg-primary-soft' : 'border-border hover:border-border-strong')}>
      <Icon className={cn('mt-0.5 size-5 shrink-0', selected ? 'text-primary' : 'text-muted')} />
      <span className="text-sm">
        <span className="block font-semibold text-strong">{title}</span>
        <span className="block text-muted">{text}</span>
      </span>
    </button>
  )
}

/**
 * Demo mode and local development without a Paystack key: a stand-in for Paystack's window.
 * The choice goes to the server (or demo backend), which records the outcome like a real one.
 */
function SimulatedPaystack({ payment, onDone }: { payment: PaymentStart | null; onDone: (outcome: PaymentOutcome) => void }) {
  return (
    <Modal open={!!payment} onClose={() => onDone('closed')} title="Paystack · test payment">
      {payment && (
        <div className="space-y-4 text-sm">
          <p className="rounded-2xl bg-warning-soft px-4 py-3 text-warning">Simulated: no real card is charged. Pick how the payment should end.</p>
          <dl className="space-y-1.5">
            <div className="flex justify-between gap-3"><dt className="text-muted">Amount</dt><dd className="text-lg font-bold text-strong">{moneyExact(payment.amount, payment.currency)}</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-muted">Email</dt><dd className="text-text">{payment.email}</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-muted">Reference</dt><dd className="font-mono text-text">{payment.reference}</dd></div>
          </dl>
          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => onDone('closed')}>Close window</Button>
            <Button type="button" variant="outline" onClick={() => onDone('failed')}>Decline card</Button>
            <Button type="button" variant="success" onClick={() => onDone('success')}>Pay {moneyExact(payment.amount, payment.currency)}</Button>
          </div>
        </div>
      )}
    </Modal>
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

function Shell({ hold, children }: { hold?: Hold; children: React.ReactNode }) {
  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 pt-6 sm:px-8">
      <Breadcrumb items={[
        { label: 'Hotels', to: '/hotels' },
        ...(hold ? [{ label: hold.hotel.name, to: `/hotels/${hold.hotel.slug}` }] : []),
        { label: 'Booking' },
      ]} />
      {children}
    </div>
  )
}

/** The hold was booked in this tab already (back button, reload): point to the confirmation. */
function AlreadyBooked({ reference }: { reference: string }) {
  const navigate = useNavigate()
  return (
    <Shell>
      <Card className="mx-auto max-w-xl space-y-4 p-8 text-center">
        <ShieldCheck className="mx-auto size-10 text-success" />
        <h1 className="text-2xl font-extrabold tracking-tight text-strong">These rooms are booked</h1>
        <p className="text-muted">This hold became booking <span className="font-mono font-semibold text-strong">{reference}</span>.</p>
        <Button size="lg" onClick={() => void navigate({ to: '/booking/$reference', params: { reference } })}>View confirmation</Button>
      </Card>
    </Shell>
  )
}

/** The hold is over (expired, released or not this browser's): send the guest back to choose again. */
function Gone({ title, message, target }: { title: string; message: string; target: { roomTypeId: string; search: StaySearch } | null }) {
  const navigate = useNavigate()
  return (
    <Shell>
      <Card className="mx-auto max-w-xl space-y-4 p-8 text-center">
        <Clock className="mx-auto size-10 text-muted" />
        <h1 className="text-2xl font-extrabold tracking-tight text-strong">{title}</h1>
        <p className="text-muted">{message}</p>
        <Button size="lg" variant="success" className="mt-2" onClick={() => void (target
          ? navigate({ to: '/rooms/$roomTypeId', params: { roomTypeId: target.roomTypeId }, search: target.search })
          : navigate({ to: '/hotels' }))}>
          Select Room &amp; Dates Again
        </Button>
      </Card>
    </Shell>
  )
}
