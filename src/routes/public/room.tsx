import { useMemo, useState } from 'react'
import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { getRouteApi, Link } from '@tanstack/react-router'
import { ArrowLeft, BedDouble, Check, Clock, Info, Maximize2, Users } from 'lucide-react'
import { Button, Card } from '../../components/ui'
import { Breadcrumb, ImageSlider } from '../../components/shared'
import { AvailabilityBadge, CompareToggle, sleeps } from '../../components/public/RoomType'
import { DateRangeField, GuestPicker, type Party } from '../../components/public/SearchFields'
import { roomCalendarQuery, roomTypeQuery } from '../../lib/public-queries'
import { DEFAULT_PARTY, guestsLabel, nightsLabel, stayFromSearch, staySearch, stayProblem } from '../../lib/search'
import { addDays, fmtTime, money, nightsBetween, toISO } from '../../lib/utils'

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

  // A night is unavailable when fewer rooms are free than the party needs.
  const short = useMemo(() => new Set(nights.filter((n) => n.availableRooms < party.rooms).map((n) => n.night)), [nights, party.rooms])

  function apply(nextDates = dates, nextParty = party) {
    const s = { ...nextDates, rooms: nextParty.rooms, adults: nextParty.adults, children: nextParty.children, childAges: nextParty.childAges.filter((a) => a >= 0) }
    const issue = stayProblem(s)
    if (issue) return setProblem(issue)
    setProblem(null)
    if (nextDates.checkIn && nextDates.checkOut) navigate({ search: staySearch({ ...s, checkIn: nextDates.checkIn, checkOut: nextDates.checkOut }), resetScroll: false })
  }

  const n = stay ? nightsBetween(stay.checkIn, stay.checkOut) : 0
  const rate = Number(room.basePrice)
  const subtotal = rate * n * (stay?.rooms ?? 1)
  const bookable = !!stay && room.fitsParty !== false && (room.availableRooms ?? 0) >= stay.rooms
  const hotelSearch = staySearch(stay)

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 pt-6 sm:px-8">
      <Breadcrumb items={[
        { label: 'Hotels', to: '/hotels' },
        { label: room.hotel.name, to: `/hotels/${room.hotel.slug}` },
        { label: room.name },
      ]} />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight text-strong">{room.name}</h1>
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
        </div>

        <aside>
          <Card className="sticky top-24 space-y-4 p-5">
            <p><span className="text-2xl font-bold text-strong">{money(rate)}</span><span className="text-muted"> / night</span></p>
            <DateRangeField checkIn={dates.checkIn} checkOut={dates.checkOut} isDisabled={(iso) => short.has(iso)}
              onChange={(d) => { setDates(d); if (d.checkIn && d.checkOut) apply(d) }} />
            <GuestPicker party={party} onChange={(p) => { setParty(p); setProblem(null) }} />
            {calendarFailed && <p className="text-xs text-warning">We couldn't load which nights are sold out; availability is still checked for the dates you pick.</p>}
            {!dates.checkIn && !calendarFailed && <p className="text-xs text-subtle">Greyed-out nights have no room of this type free.</p>}
            {(dates.checkIn && dates.checkOut) && (
              <Button variant="outline" className="w-full" onClick={() => apply()}>Update price</Button>
            )}
            {problem && <p role="alert" className="text-sm font-medium text-danger">{problem}</p>}

            {stay && (
              <>
                <AvailabilityBadge type={room} stay={stay} />
                <dl className="space-y-2 border-t border-border pt-4 text-sm">
                  <div className="flex justify-between gap-3 text-muted">
                    <dt>{money(rate)} × {nightsLabel(n)}{stay.rooms > 1 ? ` × ${stay.rooms} rooms` : ''}</dt>
                    <dd className="text-text">{money(subtotal)}</dd>
                  </div>
                  <div className="flex justify-between gap-3 text-muted"><dt>Guests</dt><dd className="text-text">{guestsLabel(stay)}</dd></div>
                  <div className="flex justify-between gap-3 border-t border-border pt-2 text-base font-semibold text-strong">
                    <dt>Room total</dt><dd>{money(subtotal)}</dd>
                  </div>
                </dl>
                <p className="flex gap-2 text-xs text-subtle"><Info className="size-4 shrink-0" /> Taxes, child fees and extras are added at checkout.</p>
              </>
            )}
            <Button size="lg" className="w-full" disabled title="Online booking opens soon">
              {bookable ? 'Reserve (opening soon)' : stay ? 'Not available for these dates' : 'Pick dates to see the price'}
            </Button>
            <p className="text-center text-xs text-subtle">Online booking opens soon. Until then, save the hotel to your wishlist.</p>
          </Card>
        </aside>
      </div>
    </div>
  )
}
