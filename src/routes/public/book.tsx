import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { getRouteApi, useNavigate } from '@tanstack/react-router'
import { CalendarDays, Clock, Hotel, RotateCcw, ShieldCheck, Users } from 'lucide-react'
import { Button, Card } from '../../components/ui'
import { Breadcrumb, LoadingSpinner } from '../../components/shared'
import { announceReleased, holdApi, holdOrigin } from '../../lib/hold'
import { ApiRequestError } from '../../lib/http'
import { holdQuery } from '../../lib/public-queries'
import { nightsLabel, staySearch, type StaySearch } from '../../lib/search'
import { toast } from '../../lib/toast'
import type { Hold } from '../../lib/types'
import { cn, fmtDate, moneyExact, nightsBetween } from '../../lib/utils'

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

export function BookPage() {
  const { hold: group } = routeApi.useSearch()
  if (!group) {
    return (
      <Gone title="No rooms are held" message="Pick a room and your dates, then press Reserve to hold them while you book." target={null} />
    )
  }
  return <HeldBooking group={group} />
}

function HeldBooking({ group }: { group: string }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const { data: hold, error, isPending, dataUpdatedAt, refetch } = useQuery(holdQuery(group))
  const secondsLeft = useSecondsLeft(hold, dataUpdatedAt)
  const [releasing, setReleasing] = useState(false)
  const expired = !!hold && secondsLeft === 0
  const target = selectionFor(hold, group)

  // When the hold runs out its rooms are open again: refresh availability everywhere.
  useEffect(() => {
    if (expired) void qc.invalidateQueries({ queryKey: ['public', 'room-type'] })
  }, [expired, qc])

  if (isPending) return <div className="grid min-h-[50vh] place-items-center"><LoadingSpinner label="Loading your held rooms" /></div>

  if (error) {
    const status = error instanceof ApiRequestError ? error.status : 0
    if (status === 410) return <Gone title="This hold has ended" message={error.message} target={target} />
    if (status === 404) {
      return <Gone title="We can't find this hold" message="It may have been made in another browser. Holds belong to the browser (or signed-in account) that made them." target={target} />
    }
    return (
      <Shell>
        <Card className="space-y-4 p-6">
          <p role="alert" className="font-medium text-danger">{error.message}</p>
          <Button variant="outline" onClick={() => void refetch()}><RotateCcw className="size-4" /> Try again</Button>
        </Card>
      </Shell>
    )
  }

  if (expired) {
    return <Gone title="Your hold has expired" message={`The rooms were held for ${hold.holdMinutes} minute${hold.holdMinutes === 1 ? '' : 's'} and are open for booking again.`} target={target} />
  }

  async function chooseOtherDates() {
    setReleasing(true)
    try {
      const released = await holdApi.release(group)
      announceReleased(released)
      await qc.invalidateQueries({ queryKey: ['public'] })
      if (target) await navigate({ to: '/rooms/$roomTypeId', params: { roomTypeId: target.roomTypeId }, search: target.search })
    } catch (err) {
      toast.fromError(err, 'We could not release the hold')
      setReleasing(false)
    }
  }

  const nights = nightsBetween(hold.checkIn, hold.checkOut)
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

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
        <Card className="space-y-5 p-6">
          <div>
            <p className="text-sm font-medium text-muted">{hold.hotel.name}, {hold.hotel.city}</p>
            <h1 className="text-2xl font-extrabold tracking-tight text-strong">{hold.rooms > 1 ? `${hold.rooms} × ` : ''}{hold.roomType.name}</h1>
          </div>
          <ul className="grid gap-3 text-sm text-text sm:grid-cols-2">
            <li className="flex items-center gap-2"><CalendarDays className="size-4 text-primary" /> {fmtDate(hold.checkIn, { weekday: 'short', month: 'short', day: 'numeric' })} – {fmtDate(hold.checkOut, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })} · {nightsLabel(nights)}</li>
            <li className="flex items-center gap-2"><Users className="size-4 text-primary" /> {hold.adults} adult{hold.adults === 1 ? '' : 's'}{hold.children ? `, ${hold.children} child${hold.children === 1 ? '' : 'ren'} (age${hold.childAges.length === 1 ? '' : 's'} ${hold.childAges.join(', ')})` : ''}</li>
            <li className="flex items-center gap-2 sm:col-span-2"><Hotel className="size-4 text-primary" /> Hold {hold.references.length === 1 ? 'reference' : 'references'}: <span className="font-mono font-semibold text-strong">{hold.references.join(', ')}</span></li>
          </ul>
          <div className="rounded-2xl border border-dashed border-border-strong p-4 text-sm text-muted">
            Guest details and payment open in the next release. Your hold stays until the timer runs out, or until you choose other dates.
          </div>
          <div className="flex flex-wrap gap-3">
            <Button size="lg" disabled title="Guest details and payment open in the next release">Continue to guest details</Button>
            <Button size="lg" variant="outline" loading={releasing} onClick={() => void chooseOtherDates()}>Choose other dates</Button>
          </div>
        </Card>

        <Card className="h-fit space-y-3 p-5">
          <h2 className="font-semibold text-strong">Price</h2>
          <dl className="space-y-2 text-sm">
            <Line label={`${hold.rooms > 1 ? `${hold.rooms} rooms × ` : ''}${nightsLabel(nights)} at ${moneyExact(hold.roomType.basePrice)}`} value={hold.roomTotal} />
            {hold.childFees > 0 && <Line label="Child fees" value={hold.childFees} />}
            {hold.servicesTotal > 0 && <Line label="Extras" value={hold.servicesTotal} />}
            <Line label="Taxes" value={hold.taxTotal} />
            <div className="flex items-baseline justify-between border-t border-border pt-3">
              <dt className="font-semibold text-strong">Total</dt>
              <dd className="text-xl font-bold text-strong">{moneyExact(hold.total)}</dd>
            </div>
          </dl>
          <p className="flex items-center gap-1.5 text-xs text-subtle"><ShieldCheck className="size-3.5 text-success" /> Priced by the hotel's own rates, fees and taxes.</p>
        </Card>
      </div>
    </Shell>
  )
}

function Line({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-muted">{label}</dt>
      <dd className="font-medium text-text">{moneyExact(value)}</dd>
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
