import { useMemo, useState } from 'react'
import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router'
import { ArrowLeft, BedDouble, Check, Clock, DoorOpen, Maximize2, Users } from 'lucide-react'
import { Button, Card } from '../../components/ui'
import { Breadcrumb, ImageSlider } from '../../components/shared'
import { AvailabilityBadge, CompareToggle, RoomRating, sleeps } from '../../components/public/RoomType'
import { DateRangeField, GuestPicker, type Party } from '../../components/public/SearchFields'
import { ExtrasPicker, PriceSummary, type ChosenExtras } from '../../components/public/PriceSummary'
import { holdMinutesQuery, publicHotelQuery, roomCalendarQuery, roomTypeQuery } from '../../lib/public-queries'
import { announceReleased, holdApi, rememberHold } from '../../lib/hold'
import { ApiRequestError } from '../../lib/http'
import { DEFAULT_PARTY, stayFromSearch, staySearch, stayProblem } from '../../lib/search'
import { layoutLabel } from '../../lib/property-types'
import { addDays, fmtDate, fmtTime, money, toISO } from '../../lib/utils'
import { usePropertySite } from '../../lib/property-site'
import { PrivateNotice } from '../../components/public/PrivateNotice'

const routeApi = getRouteApi('/_public/rooms/$roomTypeId')
const WINDOW = 120

export function RoomPage() {
  const { roomTypeId } = routeApi.useParams()
  const search = routeApi.useSearch()
  const navigate = routeApi.useNavigate()
  const stay = stayFromSearch(search)
  const { data: room } = useSuspenseQuery(roomTypeQuery(roomTypeId, stay))

  const from = toISO(new Date())
  const to = toISO(addDays(new Date(), WINDOW))
  const { data: nights = [], isError: calendarFailed } = useQuery(roomCalendarQuery(roomTypeId, from, to))

  const ages = search.ages ? search.ages.split(',').map(Number) : []
  const [dates, setDates] = useState({ checkIn: search.checkIn, checkOut: search.checkOut })
  const [party, setParty] = useState<Party>({
    rooms: search.rooms ?? DEFAULT_PARTY.rooms, adults: search.adults ?? DEFAULT_PARTY.adults,
    children: search.children ?? ages.length, childAges: ages,
  })
  const [problem, setProblem] = useState<string | null>(null)
  const [extras, setExtras] = useState<ChosenExtras>({})
  const [reserving, setReserving] = useState(false)
  const qc = useQueryClient()
  const go = useNavigate()
  const { data: holdMinutes } = useQuery(holdMinutesQuery())

  // A night is unavailable when fewer rooms are free than the party needs.
  const short = useMemo(() => new Set(nights.filter((n) => n.availableRooms < party.rooms).map((n) => n.night)), [nights, party.rooms])
  // Sold-out nights where some rooms are only held: they open up again if those holds run out.
  const heldOut = nights.some((n) => n.availableRooms < party.rooms && (n.heldRooms ?? 0) > 0)

  /** Hold the rooms (releasing this browser's previous hold) and go to the booking page. */
  async function reserve() {
    if (!stay) return
    setReserving(true)
    setProblem(null)
    try {
      const hold = await holdApi.create({
        roomTypeId, checkIn: stay.checkIn, checkOut: stay.checkOut, rooms: stay.rooms, adults: stay.adults, childAges: stay.childAges ?? [],
      })
      announceReleased(hold.released)
      rememberHold({ holdGroup: hold.holdGroup, roomTypeId, search: staySearch(stay) })
      void qc.invalidateQueries({ queryKey: ['public'] })
      await go({ to: '/book', search: { hold: hold.holdGroup } })
    } catch (err) {
      // 409 says how many rooms are left (any older hold is kept). Refresh what is free.
      if (err instanceof ApiRequestError && err.status === 409) void qc.invalidateQueries({ queryKey: ['public', 'room-type', roomTypeId] })
      setProblem(err instanceof Error ? err.message : 'We could not hold the rooms')
      setReserving(false)
    }
  }

  function apply(nextDates = dates, nextParty = party) {
    const s = { ...nextDates, rooms: nextParty.rooms, adults: nextParty.adults, children: nextParty.children, childAges: nextParty.childAges.filter((a) => a >= 0) }
    const issue = stayProblem(s)
    if (issue) return setProblem(issue)
    setProblem(null)
    if (nextDates.checkIn && nextDates.checkOut) navigate({ search: staySearch({ ...s, checkIn: nextDates.checkIn, checkOut: nextDates.checkOut }), resetScroll: false })
  }

  // The rooms counter stops at what is free: for the chosen nights (the calendar, or the applied stay), else every room of this type.
  const freeForDates = useMemo(() => {
    if (!dates.checkIn || !dates.checkOut) return null
    const stayNights = nights.filter((n) => n.night >= dates.checkIn! && n.night < dates.checkOut!)
    return stayNights.length ? Math.min(...stayNights.map((n) => n.availableRooms)) : null
  }, [nights, dates.checkIn, dates.checkOut])
  const maxRooms = freeForDates ?? (stay?.checkIn === dates.checkIn && stay?.checkOut === dates.checkOut ? room.availableRooms : undefined) ?? room.roomCount

  const rate = Number(room.basePrice)
  const bookable = !!stay && room.fitsParty !== false && (room.availableRooms ?? 0) >= stay.rooms
  const hotelSearch = staySearch(stay)
  const property = usePropertySite()

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 pt-6 sm:px-8">
      <Breadcrumb items={
        // A one-hotel site has no Hotels page: its home is the hotel.
        property && !property.several ? [{ label: room.hotel.name, to: '/' }, { label: room.name }]
          : [
            { label: 'Hotels', to: '/hotels' },
            { label: room.hotel.name, to: property?.slug === room.hotel.slug ? '/' : `/hotels/${room.hotel.slug}` },
            { label: room.name },
          ]} />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight text-strong">{room.name}</h1>
          <RoomRating type={room} className="mt-1" />
          <Link to="/hotels/$slug" params={{ slug: room.hotel.slug }} search={hotelSearch} className="mt-1 inline-flex items-center gap-1.5 text-sm font-medium text-primary">
            <ArrowLeft className="size-4" /> {room.hotel.name}, {room.hotel.city}
          </Link>
        </div>
        <CompareToggle type={room} className="h-11" />
      </div>

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 space-y-6">
          <ImageSlider images={room.images} alt={room.name} className="rounded-[28px]" />
          <Card className="space-y-4 p-6">
            <ul className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-text">
              <li className="flex items-center gap-2"><Users className="size-4 text-primary" /> {sleeps(room)}</li>
              {layoutLabel(room) && <li className="flex items-center gap-2"><DoorOpen className="size-4 text-primary" /> {layoutLabel(room)}</li>}
              {room.beds && <li className="flex items-center gap-2"><BedDouble className="size-4 text-primary" /> {room.beds}</li>}
              {room.sizeSqm && <li className="flex items-center gap-2"><Maximize2 className="size-4 text-primary" /> {room.sizeSqm} m²</li>}
              {room.hotel.settings && <li className="flex items-center gap-2"><Clock className="size-4 text-primary" /> Check-in {fmtTime(room.hotel.settings.checkInTime)} · out {fmtTime(room.hotel.settings.checkOutTime)}</li>}
            </ul>
            {room.description && <p className="leading-relaxed text-muted">{room.description}</p>}
            {room.amenities.length > 0 && (
              <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {room.amenities.map((a) => <li key={a.code} className="flex items-center gap-2 text-sm text-text"><Check className="size-4 text-success" /> {a.name}</li>)}
              </ul>
            )}
          </Card>
          <RoomReviews hotelSlug={room.hotel.slug} roomTypeId={room.id} />
        </div>

        <aside>
          <Card className="sticky top-24 space-y-4 p-5">
            <p><span className="text-2xl font-bold text-strong">{money(rate, room.hotel.currency)}</span><span className="text-muted"> / night</span></p>
            <DateRangeField checkIn={dates.checkIn} checkOut={dates.checkOut} isDisabled={(iso) => short.has(iso)}
              onChange={(d) => { setDates(d); if (d.checkIn && d.checkOut) apply(d) }} />
            {/* Done (or a click outside) recalculates the price at once: no separate "Update price" step. */}
            <GuestPicker party={party} maxRooms={maxRooms}
              roomsHint={dates.checkIn && dates.checkOut ? `${maxRooms} room${maxRooms === 1 ? '' : 's'} free for these dates` : `There ${maxRooms === 1 ? 'is 1' : `are ${maxRooms}`} of this type`} onChange={(p) => { setParty(p); setProblem(null) }}
              onDone={(p) => { if (dates.checkIn && dates.checkOut) apply(dates, p) }} />
            {calendarFailed && <p className="text-xs text-warning">We couldn't load which nights are sold out; availability is still checked for the dates you pick.</p>}
            {!dates.checkIn && !calendarFailed && <p className="text-xs text-subtle">Greyed-out nights have no room of this type free.</p>}
            {heldOut && <p className="text-xs text-subtle">Some greyed-out nights are held for guests booking right now. They open up again if a hold runs out (within {holdMinutes ?? 15} minutes).</p>}
            {problem && <p role="alert" className="text-sm font-medium text-danger">{problem}</p>}

            {stay && (
              <>
                <AvailabilityBadge type={room} stay={stay} />
                <ExtrasPicker services={room.services ?? []} currency={room.hotel.currency} value={extras} onChange={setExtras} />
                <PriceSummary roomTypeId={room.id} nightlyRate={rate} currency={room.hotel.currency} settings={room.hotel.settings} services={room.services ?? []}
                  stay={stay} extras={extras} />
              </>
            )}
            <Button size="lg" className="w-full" disabled={!bookable} loading={reserving} onClick={() => void reserve()}>
              {bookable ? 'Reserve' : stay ? 'Not available for these dates' : 'Pick dates to see the price'}
            </Button>
            {bookable && <p className="text-center text-xs text-subtle">We hold {stay.rooms === 1 ? 'the room' : `${stay.rooms} rooms`} for {holdMinutes ?? 15} minutes while you book. Nothing is charged yet.</p>}
          </Card>
        </aside>
      </div>
      {!property && <PrivateNotice slug={room.hotel.slug} name={room.hotel.name} />}
    </div>
  )
}

/** What guests who stayed in this room said (approved reviews only). */
function RoomReviews({ hotelSlug, roomTypeId }: { hotelSlug: string; roomTypeId: string }) {
  const { data: hotel } = useQuery({ ...publicHotelQuery(hotelSlug), staleTime: 60_000 })
  const reviews = (hotel?.reviews ?? []).filter((r) => r.roomType?.id === roomTypeId)
  if (!reviews.length) return null
  return (
    <Card className="space-y-4 p-6">
      <h2 className="text-lg font-semibold text-strong">Guest reviews of this room</h2>
      <ul className="space-y-4">
        {reviews.slice(0, 6).map((r) => (
          <li key={r.id} className="border-t border-border pt-4 first:border-0 first:pt-0">
            <span className="text-warning" aria-label={`${r.rating} out of 5`}>{'★'.repeat(r.rating)}<span className="text-border-strong">{'★'.repeat(5 - r.rating)}</span></span>
            {r.title && <p className="mt-1 font-semibold text-strong">{r.title}</p>}
            {r.body && <p className="mt-1 text-sm leading-relaxed text-muted">{r.body}</p>}
            <p className="mt-2 text-xs text-subtle">{r.author} · {fmtDate(r.createdAt.slice(0, 10), { month: 'long', year: 'numeric' })}</p>
          </li>
        ))}
      </ul>
    </Card>
  )
}
