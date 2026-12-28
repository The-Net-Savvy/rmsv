import { useState } from 'react'
import { useSuspenseQuery } from '@tanstack/react-query'
import { useNavigate, useParams, useSearch } from '@tanstack/react-router'
import { Baby, Ban, Check, Cigarette, Clock, Dog, MapPin, Receipt, Search, Star } from 'lucide-react'
import { Card } from '../../components/ui'
import { Breadcrumb, ImageSlider } from '../../components/shared'
import { WishlistButton } from '../../components/public/HotelCard'
import { MapLocation } from '../../components/public/MapLocation'
import { RatingSummary } from '../../components/public/RatingSummary'
import { RoomDetailModal, RoomTypeCard } from '../../components/public/RoomType'
import { DateRangeField, GuestPicker, type Party } from '../../components/public/SearchFields'
import { publicHotelQuery } from '../../lib/public-queries'
import { privateViewOf } from '../../lib/private-view'
import { BookingOff, PrivateNotice } from '../../components/public/PrivateNotice'
import { site as tenant } from '../../lib/tenant'
import { IMG } from '../../lib/seed'
import { DEFAULT_PARTY, guestsLabel, nightsLabel, stayFromSearch, staySearch, stayProblem, type StaySearch } from '../../lib/search'
import { SERVICE_PRICING_LABEL, type PublicRoomType } from '../../lib/types'
import { cn, fmtDate, fmtRange, fmtTime, money, nightsBetween } from '../../lib/utils'
import type { publicApi } from '../../lib/public-api'
import { PropertyHome } from './property-home'

export type HotelDetail = Awaited<ReturnType<typeof publicApi.getHotel>>

/**
 * A hotel's page: /hotels/$slug in the catalogue, or (`home`, Stage 18.6) the home page of the property's own
 * site, {slug}.<root>. Either way the stay is in the URL's search. On a property's own site every hotel page
 * (its home and its sister hotels') uses the property design (`PropertyHome`).
 */
export function HotelPage({ slug: home }: { slug?: string } = {}) {
  const params = useParams({ strict: false }) as { slug?: string }
  const slug = home ?? params.slug ?? ''
  const search = useSearch({ strict: false }) as StaySearch
  const stay = stayFromSearch(search)
  const { data: hotel } = useSuspenseQuery(publicHotelQuery(slug, stay))
  if (tenant.kind === 'property') return <PropertyHome hotel={hotel} search={search} home={!!home} />
  return <CatalogueHotel hotel={hotel} search={search} />
}

function CatalogueHotel({ hotel, search }: { hotel: HotelDetail; search: StaySearch }) {
  const [quick, setQuick] = useState<PublicRoomType | null>(null)
  const stay = stayFromSearch(search)
  const s = staySearch(stay)
  const own = [hotel.coverImage, ...hotel.roomTypes.flatMap((t) => t.images.slice(0, 2))].filter((x): x is string => !!x)
  // A hotel that hasn't added photos yet still gets a welcoming banner.
  const gallery = own.length ? own : [IMG.exterior, IMG.room1, IMG.pool]

  return (
    <div className="mx-auto max-w-7xl space-y-8 px-4 pt-6 sm:px-8">
      <PrivateNotice slug={hotel.slug} name={hotel.name} className="rounded-2xl" />
      <Breadcrumb items={[{ label: 'Home', to: '/' }, { label: 'Hotels', to: '/hotels' }, { label: hotel.name }]} />
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight text-strong sm:text-4xl">{hotel.name}</h1>
          <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
            {hotel.starRating && <span className="text-warning" aria-label={`${hotel.starRating} star hotel`}>{'★'.repeat(hotel.starRating)}</span>}
            <span className="inline-flex items-center gap-1"><MapPin className="size-4" /> {hotel.city}, {hotel.country}</span>
            {hotel.rating != null
              ? <span className="inline-flex items-center gap-1"><Star className="size-4 fill-warning text-warning" /> {Number(hotel.rating).toFixed(1)} ({hotel.reviewCount} review{hotel.reviewCount === 1 ? '' : 's'})</span>
              : <span>No reviews yet</span>}
          </p>
        </div>
        <WishlistButton hotelId={hotel.id} hotelName={hotel.name} className="size-12 bg-surface text-text shadow-card hover:bg-surface-2" />
      </header>

      <ImageSlider images={gallery} alt={hotel.name} aspect="aspect-[16/9] sm:aspect-[21/9]" className="rounded-[32px]" />

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-8">
          <section id="rooms" className="scroll-mt-24 space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <h2 className="text-2xl font-bold tracking-tight text-strong">Rooms</h2>
              {stay && <p className="text-sm text-muted">{fmtRange(stay.checkIn, stay.checkOut)} · {nightsLabel(nightsBetween(stay.checkIn, stay.checkOut))} · {guestsLabel(stay)}</p>}
            </div>
            <StayPicker key={JSON.stringify(s)} slug={hotel.slug} search={search} />
            {hotel.roomTypes.length === 0
              ? <p className="rounded-[24px] bg-surface p-6 text-center text-muted">This hotel has no rooms listed yet.</p>
              : hotel.roomTypes.map((t) => <RoomTypeCard key={t.id} type={t} currency={hotel.currency} city={hotel.city} stay={stay} search={s} onQuickLook={() => setQuick(t)} />)}
          </section>

          {hotel.description && (
            <section className="space-y-3">
              <h2 className="text-2xl font-bold tracking-tight text-strong">About</h2>
              <p className="leading-relaxed text-muted">{hotel.description}</p>
            </section>
          )}

          {hotel.amenities.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-2xl font-bold tracking-tight text-strong">Amenities</h2>
              <Amenities hotel={hotel} />
            </section>
          )}

          <section className="space-y-4">
            <h2 className="text-2xl font-bold tracking-tight text-strong">Guest reviews</h2>
            <Reviews hotel={hotel} />
          </section>
        </div>

        <aside className="space-y-6">
          <GoodToKnow hotel={hotel} />
          <Extras hotel={hotel} />
          <Card className="space-y-3 p-6">
            <h2 className="text-lg font-semibold text-strong">Location</h2>
            <HotelMap hotel={hotel} />
          </Card>
        </aside>
      </div>

      <RoomDetailModal type={quick} currency={hotel.currency} stay={stay} search={s} onClose={() => setQuick(null)} />
    </div>
  )
}

export function Amenities({ hotel, className }: { hotel: HotelDetail; className?: string }) {
  return (
    <ul className={cn('grid grid-cols-2 gap-2 sm:grid-cols-3', className)}>
      {hotel.amenities.map((a) => <li key={a.code} className="flex items-center gap-2 rounded-2xl bg-surface-2 px-4 py-3 text-sm text-text"><Check className="size-4 text-success" /> {a.name}</li>)}
    </ul>
  )
}

export function Reviews({ hotel }: { hotel: HotelDetail }) {
  return (
    <div className="space-y-4">
      <RatingSummary rating={hotel.rating} reviewCount={hotel.reviewCount} ratingCounts={hotel.ratingCounts} />
      {hotel.reviews.length === 0 ? (
        <p className="rounded-[24px] bg-surface p-6 text-muted">No reviews yet. Guests can review a stay after they check out.</p>
      ) : (
        <ul className="grid gap-4 md:grid-cols-2">
          {hotel.reviews.map((r) => (
            <li key={r.id} className="rounded-[24px] bg-surface p-5 shadow-card">
              <div className="flex items-center justify-between gap-2">
                <p className="font-semibold text-strong">{r.title || 'Review'}</p>
                <span className="text-sm text-warning" aria-label={`${r.rating} out of 5`}>{'★'.repeat(r.rating)}<span className="text-border-strong">{'★'.repeat(5 - r.rating)}</span></span>
              </div>
              {r.body && <p className="mt-2 text-sm leading-relaxed text-muted">{r.body}</p>}
              <p className="mt-3 text-xs text-subtle">{r.author}{r.roomType ? ` · ${r.roomType.name}` : ''} · {fmtDate(r.createdAt.slice(0, 10), { month: 'long', year: 'numeric' })}</p>
            </li>
          ))}
        </ul>
      )}
      {hotel.reviewCount > hotel.reviews.length && (
        <p className="text-sm text-subtle">Showing the latest {hotel.reviews.length} of {hotel.reviewCount} reviews.</p>
      )}
    </div>
  )
}

export function GoodToKnow({ hotel, className }: { hotel: HotelDetail; className?: string }) {
  const settings = hotel.settings
  return (
    <Card className={cn('space-y-4 p-6', className)}>
      <h2 className="text-lg font-semibold text-strong">Good to know</h2>
      {settings ? (
        <ul className="space-y-3 text-sm text-text">
          <li className="flex gap-3"><Clock className="size-4 shrink-0 text-primary" /> Check-in from {fmtTime(settings.checkInTime)}, check-out by {fmtTime(settings.checkOutTime)}</li>
          <li className="flex gap-3"><Baby className="size-4 shrink-0 text-primary" /> Infants up to {settings.infantMaxAge}, children up to {settings.childMaxAge}. The lead guest must be {settings.minCheckInAge}+.</li>
          <li className="flex gap-3"><Receipt className="size-4 shrink-0 text-primary" />
            <span>
              Per child per night: {[['infants', settings.infantFee], ['children', settings.childFee], ['teens', settings.teenFee]]
                .map(([who, fee]) => `${who} ${Number(fee) > 0 ? money(Number(fee), hotel.currency) : 'free'}`).join(', ')}.
              {Number(settings.taxRate) > 0 ? ` ${settings.taxLabel} of ${Number(settings.taxRate)}% is added to the total.` : ' No tax is added.'}
            </span>
          </li>
          <li className="flex gap-3">{settings.petsAllowed ? <Dog className="size-4 shrink-0 text-primary" /> : <Ban className="size-4 shrink-0 text-muted" />} {settings.petsAllowed ? 'Pets welcome' : 'No pets'}</li>
          <li className="flex gap-3">{settings.smokingAllowed ? <Cigarette className="size-4 shrink-0 text-primary" /> : <Ban className="size-4 shrink-0 text-muted" />} {settings.smokingAllowed ? 'Smoking allowed in set areas' : 'Non-smoking'}</li>
          {settings.cancellationPolicy && <li className="rounded-2xl bg-surface-2 p-3"><span className="font-semibold">Cancellation:</span> {settings.cancellationPolicy}</li>}
          {settings.houseRules && <li className="text-muted">{settings.houseRules}</li>}
        </ul>
      ) : <p className="text-sm text-muted">House rules have not been published yet.</p>}
    </Card>
  )
}

export function Extras({ hotel, className }: { hotel: HotelDetail; className?: string }) {
  if (hotel.services.length === 0) return null
  return (
    <Card className={cn('space-y-3 p-6', className)}>
      <h2 className="text-lg font-semibold text-strong">Extras you can add</h2>
      <ul className="space-y-2 text-sm">
        {hotel.services.map((sv) => (
          <li key={sv.id} className="flex items-start justify-between gap-3">
            <span className="text-text">{sv.name}</span>
            <span className="shrink-0 text-muted">{money(Number(sv.price), hotel.currency)} {SERVICE_PRICING_LABEL[sv.pricing]}</span>
          </li>
        ))}
      </ul>
    </Card>
  )
}

export function HotelMap({ hotel }: { hotel: HotelDetail }) {
  return (
    <MapLocation name={hotel.name} latitude={hotel.latitude} longitude={hotel.longitude}
      address={hotel.formattedAddress ?? [hotel.address, hotel.city, hotel.country].filter(Boolean).join(', ')} />
  )
}

/** Dates and guests for this hotel; applying them puts the stay in the URL. */
/** Dates and guests for a hotel's rooms; a note instead while the hotel is only open through its private link. */
export function StayPicker({ slug, search }: { slug: string; search: StaySearch }) {
  return privateViewOf(slug) ? <BookingOff /> : <StayFields search={search} />
}

function StayFields({ search }: { search: StaySearch }) {
  const navigate = useNavigate()
  const ages = search.ages ? search.ages.split(',').map(Number) : []
  const [dates, setDates] = useState({ checkIn: search.checkIn, checkOut: search.checkOut })
  const [party, setParty] = useState<Party>({
    rooms: search.rooms ?? DEFAULT_PARTY.rooms, adults: search.adults ?? DEFAULT_PARTY.adults,
    children: search.children ?? ages.length, childAges: ages,
  })
  const [problem, setProblem] = useState<string | null>(null)

  function apply() {
    const stay = { ...dates, rooms: party.rooms, adults: party.adults, children: party.children, childAges: party.childAges.filter((a) => a >= 0) }
    const issue = stayProblem(stay) ?? (!dates.checkIn || !dates.checkOut ? 'Choose your check-in and check-out dates.' : null)
    if (issue) return setProblem(issue)
    setProblem(null)
    navigate({ to: '.', search: staySearch({ ...stay, checkIn: dates.checkIn!, checkOut: dates.checkOut! }) as never, resetScroll: false })
  }

  return (
    <div className="rounded-[24px] bg-surface p-2 shadow-card">
      <div className="grid gap-2 md:grid-cols-[1.4fr_1fr_auto]">
        <DateRangeField checkIn={dates.checkIn} checkOut={dates.checkOut} onChange={(d) => { setProblem(null); setDates(d) }} />
        <GuestPicker party={party} onChange={(p) => { setProblem(null); setParty(p) }} align="right" />
        <button type="button" onClick={apply}
          className="inline-flex h-14 items-center justify-center gap-2 rounded-2xl bg-primary px-5 font-semibold text-white hover:bg-primary-hover">
          <Search className="size-4" /> Check availability
        </button>
      </div>
      {problem && <p role="alert" className="px-3 pb-1 pt-2 text-sm font-medium text-danger">{problem}</p>}
    </div>
  )
}

