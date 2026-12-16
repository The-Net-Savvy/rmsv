import { useEffect, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import {
  ArrowDown, ArrowRight, Ban, BedDouble, CalendarDays, ChevronLeft, ChevronRight, Clock, CreditCard, Dog, MapPin, Star, Users,
} from 'lucide-react'
import { Card, Img } from '../../components/ui'
import { WishlistButton } from '../../components/public/HotelCard'
import { AvailabilityBadge, sleeps } from '../../components/public/RoomType'
import { usePropertySite } from '../../lib/property-site'
import { IMG } from '../../lib/seed'
import { guestsLabel, nightsLabel, stayFromSearch, staySearch, type StaySearch } from '../../lib/search'
import type { PublicRoomType, Stay } from '../../lib/types'
import { cn, fmtRange, fmtTime, money, nightsBetween } from '../../lib/utils'
import { Amenities, Extras, GoodToKnow, HotelMap, Reviews, StayPicker, type HotelDetail } from './hotel'

const wrap = 'mx-auto max-w-7xl px-4 sm:px-8'
const heading = 'text-3xl font-bold tracking-tight text-strong sm:text-4xl'
const small = (src: string) => src.replace('w=1200', 'w=600')

/**
 * A hotel's page on its own booking site ({slug}.<root>, Stage 18.6): a photo hero, the rooms as a carousel with
 * the stay picker, how booking works, the hotel's story, then what to know, reviews and where it is. `home` is
 * this address's own hotel; a sister hotel's page (several properties) uses the same design.
 */
export function PropertyHome({ hotel, search, home }: { hotel: HotelDetail; search: StaySearch; home: boolean }) {
  const stay = stayFromSearch(search)
  const s = staySearch(stay)
  const roomPhotos = hotel.roomTypes.flatMap((t) => t.images.slice(0, 1))
  const own = [hotel.coverImage, ...hotel.roomTypes.flatMap((t) => t.images.slice(0, 2))].filter((x): x is string => !!x)
  // A hotel that hasn't added photos yet still gets a welcoming hero.
  const photos = own.length ? own : [IMG.exterior, IMG.room1, IMG.pool]
  const from = hotel.minPrice ?? (hotel.roomTypes.length ? Math.min(...hotel.roomTypes.map((t) => Number(t.basePrice))) : null)
  const property = usePropertySite()
  const sisters = property?.several ? property.properties.filter((p) => p.slug !== hotel.slug) : []

  return (
    <div className="pb-4">
      <Hero hotel={hotel} photos={photos.slice(0, 3)} roomPhotos={roomPhotos.length ? roomPhotos : photos} from={from} home={home} />
      <Highlights hotel={hotel} />
      <Rooms hotel={hotel} stay={stay} search={search} />
      <HowItWorks photo={roomPhotos[1] ?? roomPhotos[0] ?? photos[0]} />
      <Story hotel={hotel} photo={photos[1] ?? photos[0]} from={from} />

      <section id="about" className={cn(wrap, 'scroll-mt-24 pt-20')}>
        <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_380px]">
          <div className="min-w-0 space-y-6">
            <h2 className={heading}>About {hotel.name}</h2>
            {hotel.description && <p className="max-w-3xl text-lg leading-relaxed text-muted">{hotel.description}</p>}
            {hotel.amenities.length > 0 && (
              <div className="space-y-3">
                <h3 className="text-lg font-semibold text-strong">What we offer</h3>
                <Amenities hotel={hotel} className="[&>li]:rounded-full" />
              </div>
            )}
          </div>
          <div className="space-y-6">
            <GoodToKnow hotel={hotel} className="rounded-[28px]" />
            <Extras hotel={hotel} className="rounded-[28px]" />
          </div>
        </div>
      </section>

      <section id="reviews" className={cn(wrap, 'scroll-mt-24 space-y-6 pt-20')}>
        <div>
          <h2 className={heading}>What our guests say</h2>
          <p className="mt-2 text-sm text-muted">Reviews from guests who stayed with us.</p>
        </div>
        <Reviews hotel={hotel} />
      </section>

      <section id="location" className={cn(wrap, 'scroll-mt-24 space-y-6 pt-20')}>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className={heading}>Where to find us</h2>
            <p className="mt-2 inline-flex items-center gap-1.5 text-sm text-muted"><MapPin className="size-4" />{hotel.formattedAddress ?? [hotel.address, hotel.city, hotel.country].filter(Boolean).join(', ')}</p>
          </div>
          <WishlistButton hotelId={hotel.id} hotelName={hotel.name} className="size-12 bg-surface text-text shadow-card hover:bg-surface-2" />
        </div>
        <Card className="overflow-hidden rounded-[28px] p-3"><HotelMap hotel={hotel} /></Card>
      </section>

      {sisters.length > 0 && (
        <section className={cn(wrap, 'space-y-4 pt-20')} aria-label="Our other hotels">
          <h2 className={heading}>Our other hotels</h2>
          <div className="flex flex-wrap gap-3">
            {sisters.map((p) => (
              <Link key={p.slug} to="/hotels/$slug" params={{ slug: p.slug }} search={s}
                className="inline-flex items-center gap-2 rounded-full border border-border bg-surface px-5 py-3 font-semibold text-text hover:border-border-strong hover:text-strong">
                {p.name} <ArrowRight className="size-4" />
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}

/** Full-width photo panel: the photos change on their own (or by the numbered steps), with a "Know more" card cut into the corner. */
function Hero({ hotel, photos, roomPhotos, from, home }: { hotel: HotelDetail; photos: string[]; roomPhotos: string[]; from: number | null; home: boolean }) {
  const [at, setAt] = useState(0)
  useEffect(() => {
    if (photos.length < 2 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const t = window.setInterval(() => setAt((i) => (i + 1) % photos.length), 6000)
    return () => window.clearInterval(t)
  }, [photos.length, at])
  // The concave corners either side of the cut-out card, painted in the page colour.
  const corner = 'pointer-events-none absolute size-8 bg-[radial-gradient(circle_at_0_0,transparent_32px,var(--color-bg)_32.5px)]'

  return (
    <section className="mx-auto max-w-[88rem] px-2 pt-3 sm:px-4">
      <div className="relative isolate min-h-[560px] overflow-hidden rounded-[32px] sm:min-h-[620px] sm:rounded-[40px]">
        {photos.map((src, i) => (
          <Img key={src + i} src={src} alt={i === 0 ? hotel.name : ''} eager={i === 0}
            className={cn('absolute inset-0 -z-10 size-full transition-opacity duration-1000', i === at ? 'opacity-100' : 'opacity-0')} />
        ))}
        <div className="absolute inset-0 -z-10 bg-gradient-to-r from-black/70 via-black/35 to-black/5" />
        <div className="absolute inset-x-0 bottom-0 -z-10 h-1/3 bg-gradient-to-t from-black/40 to-transparent sm:hidden" />

        <div className="flex min-h-[560px] items-center gap-8 px-6 py-16 sm:min-h-[620px] sm:px-12 lg:px-16">
          {photos.length > 1 && (
            <ol className="relative hidden flex-col items-center gap-16 self-center sm:flex" aria-label="Photos">
              <span className="absolute inset-y-4 left-1/2 -z-10 w-px -translate-x-1/2 bg-white/40" />
              {photos.map((_, i) => (
                <li key={i}>
                  <button type="button" onClick={() => setAt(i)} aria-label={`Show photo ${i + 1}`} aria-current={i === at}
                    className={cn('grid size-9 place-items-center rounded-full border text-xs font-semibold transition',
                      i === at ? 'border-white bg-white text-black' : 'border-white/60 bg-black/20 text-white backdrop-blur hover:bg-white/20')}>
                    {i + 1}
                  </button>
                </li>
              ))}
            </ol>
          )}
          <div className="max-w-2xl text-white">
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-semibold uppercase tracking-[0.2em] text-white/85">
              <span>{home ? 'Welcome to' : 'Stay with us at'}</span>
              {hotel.starRating && <span className="tracking-normal text-warning" aria-label={`${hotel.starRating} star hotel`}>{'★'.repeat(hotel.starRating)}</span>}
            </p>
            <h1 className="mt-4 text-5xl font-bold leading-[1.05] tracking-tight sm:text-6xl lg:text-7xl">{hotel.name}</h1>
            <p className="mt-5 inline-flex items-center gap-2 text-base text-white/90 sm:text-lg"><MapPin className="size-5" />{[hotel.city, hotel.country].filter(Boolean).join(', ')}</p>
            <div className="mt-9 flex flex-wrap items-center gap-3">
              <a href="#rooms" className="inline-flex h-12 items-center gap-2 rounded-full bg-primary px-7 text-sm font-semibold text-white shadow-lg hover:bg-primary-hover">
                Book a room <ArrowRight className="size-4" />
              </a>
              <a href="#about" aria-label="About the hotel"
                className="grid size-12 place-items-center rounded-full border border-white/50 bg-white/15 text-white backdrop-blur hover:bg-white/25">
                <ArrowDown className="size-5" />
              </a>
            </div>
          </div>
        </div>

        <div className="absolute bottom-0 right-0 hidden rounded-tl-[32px] bg-bg pl-4 pt-4 md:block">
          <span className={cn(corner, '-top-8 right-0')} />
          <span className={cn(corner, '-left-8 bottom-0')} />
          <a href="#rooms" className="group block w-[22rem] rounded-[26px] bg-surface p-5 shadow-card transition hover:shadow-lg">
            <span className="flex items-center justify-between text-lg font-semibold text-strong">
              Know more <ArrowRight className="size-5 transition group-hover:translate-x-1" />
            </span>
            <span className="mt-4 flex items-center gap-4">
              <span className="flex -space-x-3">
                {roomPhotos.slice(0, 3).map((src, i) => (
                  <Img key={i} src={small(src)} alt="" className="size-12 rounded-full ring-2 ring-surface" />
                ))}
              </span>
              <span className="min-w-0 text-xs text-muted">
                <span className="block text-sm font-semibold text-strong">Our rooms</span>
                {hotel.roomTypes.length} room type{hotel.roomTypes.length === 1 ? '' : 's'}{from != null && <>, from {money(from, hotel.currency)} a night</>}
              </span>
            </span>
          </a>
        </div>
      </div>
    </section>
  )
}

/** One line of facts under the hero: rating, check-in, pets, rooms. */
function Highlights({ hotel }: { hotel: HotelDetail }) {
  const settings = hotel.settings
  const facts = [
    { icon: MapPin, text: hotel.city },
    settings && { icon: Clock, text: `Check-in from ${fmtTime(settings.checkInTime)}` },
    settings && { icon: settings.petsAllowed ? Dog : Ban, text: settings.petsAllowed ? 'Pets welcome' : 'No pets' },
    { icon: BedDouble, text: `${hotel.roomTypes.length} room type${hotel.roomTypes.length === 1 ? '' : 's'}` },
  ].filter((f): f is { icon: typeof MapPin; text: string } => !!f && !!f.text)
  return (
    <div className={cn(wrap, 'flex flex-wrap items-center justify-between gap-x-10 gap-y-5 py-10')}>
      <a href="#reviews" className="inline-flex items-center gap-3 rounded-full border border-border bg-surface px-5 py-3 text-sm shadow-card hover:border-border-strong">
        {hotel.rating != null ? (
          <>
            <span className="inline-flex items-center gap-1 rounded-full bg-primary px-2.5 py-1 text-xs font-semibold text-white"><Star className="size-3.5 fill-current" />{Number(hotel.rating).toFixed(1)}</span>
            <span className="text-muted">{hotel.reviewCount} guest review{hotel.reviewCount === 1 ? '' : 's'}</span>
          </>
        ) : <span className="text-muted">New, be our first reviewer</span>}
      </a>
      <ul className="flex flex-wrap items-center gap-x-10 gap-y-3 text-base font-semibold text-subtle">
        {facts.map((f) => <li key={f.text} className="inline-flex items-center gap-2"><f.icon className="size-5" />{f.text}</li>)}
      </ul>
    </div>
  )
}

/** The rooms as a carousel, with dates and guests above it. Anchor of the nav's Rooms link. */
function Rooms({ hotel, stay, search }: { hotel: HotelDetail; stay: Stay | null; search: StaySearch }) {
  const row = useRef<HTMLDivElement>(null)
  const s = staySearch(stay)
  const scroll = (dir: number) => row.current?.scrollBy({ left: dir * row.current.clientWidth * 0.8, behavior: 'smooth' })
  const arrow = 'grid size-12 place-items-center rounded-full transition'
  return (
    <section id="rooms" className={cn(wrap, 'scroll-mt-24 space-y-6 pt-6')}>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className={heading}>Our rooms</h2>
          <p className="mt-2 text-sm text-muted">
            {stay ? <>{fmtRange(stay.checkIn, stay.checkOut)} · {nightsLabel(nightsBetween(stay.checkIn, stay.checkOut))} · {guestsLabel(stay)}</> : 'Pick your dates to see what is free.'}
          </p>
        </div>
        {hotel.roomTypes.length > 1 && (
          <div className="flex gap-3">
            <button type="button" onClick={() => scroll(-1)} aria-label="Previous rooms" className={cn(arrow, 'bg-surface-2 text-text hover:bg-surface-3')}><ChevronLeft className="size-5" /></button>
            <button type="button" onClick={() => scroll(1)} aria-label="More rooms" className={cn(arrow, 'bg-strong text-bg hover:opacity-90')}><ChevronRight className="size-5" /></button>
          </div>
        )}
      </div>
      <StayPicker key={JSON.stringify(s)} search={search} />
      {hotel.roomTypes.length === 0
        ? <p className="rounded-[24px] bg-surface p-6 text-center text-muted">No rooms are listed yet.</p>
        : (
          <div ref={row} className="-mx-4 flex snap-x snap-mandatory gap-6 overflow-x-auto scroll-smooth px-4 pb-4 [scrollbar-width:none] sm:-mx-8 sm:px-8">
            {hotel.roomTypes.map((t) => <RoomSlide key={t.id} type={t} currency={hotel.currency} stay={stay} search={s} />)}
          </div>
        )}
    </section>
  )
}

function RoomSlide({ type, currency, stay, search }: { type: PublicRoomType; currency: string; stay: Stay | null; search: StaySearch }) {
  return (
    <Link to="/rooms/$roomTypeId" params={{ roomTypeId: type.id }} search={search}
      className="group w-[82%] shrink-0 snap-start sm:w-[calc(50%-12px)] lg:w-[calc((100%-48px)/3)]">
      <div className="overflow-hidden rounded-[26px]">
        <Img src={small(type.images[0] ?? IMG.room1)} alt={type.name} className="aspect-[16/10] w-full transition duration-500 group-hover:scale-105" />
      </div>
      <div className="flex items-start justify-between gap-3 px-2 pt-4">
        <div className="min-w-0">
          <h3 className="truncate text-lg font-semibold text-strong group-hover:text-primary">{type.name}</h3>
          <p className="mt-1 inline-flex items-center gap-1.5 text-xs text-muted"><Users className="size-3.5" />{sleeps(type)}</p>
        </div>
        <span className="shrink-0 rounded-full bg-primary px-3 py-1.5 text-xs font-semibold text-white">{money(Number(type.basePrice), currency)}<span className="font-normal opacity-80"> /night</span></span>
      </div>
      {stay && <AvailabilityBadge type={type} stay={stay} className="mx-2 mt-3" />}
    </Link>
  )
}

/** Three steps; the middle one stands out with a photo in its corner. */
function HowItWorks({ photo }: { photo: string }) {
  const side = 'flex flex-col justify-end gap-6 rounded-[28px] bg-surface p-8 lg:min-h-64'
  const icon = 'grid size-12 place-items-center rounded-full bg-bg text-primary shadow-card'
  return (
    <section className={cn(wrap, 'pt-24')}>
      <div className="mx-auto max-w-xl text-center">
        <h2 className={heading}>Booking with us is simple</h2>
        <p className="mt-3 text-sm text-muted">Book directly with the hotel: no middlemen, and your room is held while you pay.</p>
      </div>
      <div className="mt-14 grid gap-4 lg:grid-cols-3 lg:items-center lg:gap-0">
        <div className={cn(side, 'lg:rounded-r-none')}>
          <span className={icon}><CalendarDays className="size-5" /></span>
          <p className="text-lg font-semibold leading-snug text-strong">Pick your<br />dates</p>
        </div>
        <div className="relative overflow-hidden rounded-[28px] bg-primary p-8 text-white lg:min-h-80 lg:rounded-b-none">
          <Img src={small(photo)} alt="" className="absolute -right-12 -top-12 size-44 rounded-full" />
          <span className="grid size-12 place-items-center rounded-full border border-white/40"><BedDouble className="size-5" /></span>
          <p className="mt-8 text-lg font-semibold leading-snug">Choose<br />your room</p>
          <p className="mt-4 max-w-xs text-sm leading-relaxed text-white/85">See which rooms are free for your stay, compare them and add extras like breakfast.</p>
          <a href="#rooms" className="mt-6 inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider hover:underline">See rooms <ChevronRight className="size-4" /></a>
        </div>
        <div className={cn(side, 'lg:rounded-l-none')}>
          <span className={icon}><CreditCard className="size-5" /></span>
          <p className="text-lg font-semibold leading-snug text-strong">Pay &amp;<br />check in</p>
        </div>
      </div>
    </section>
  )
}

/** The hotel in big type beside a tall photo, ending in the price and a book button. */
function Story({ hotel, photo, from }: { hotel: HotelDetail; photo: string; from: number | null }) {
  const place = hotel.city || hotel.name
  return (
    <section className={cn(wrap, 'pt-28')}>
      <div className="grid gap-6 lg:grid-cols-[320px_minmax(0,1fr)] lg:gap-10">
        <Img src={photo} alt={hotel.name} className="aspect-[4/3] w-full rounded-[28px] sm:aspect-[16/9] lg:aspect-auto lg:h-full" />
        <div className="flex flex-col justify-center gap-6 py-2">
          <p className="text-4xl font-bold uppercase leading-[1.1] tracking-tight text-strong sm:text-6xl">Stay a little</p>
          <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
            <p className="text-4xl font-bold uppercase leading-[1.1] tracking-tight text-strong sm:text-6xl">longer in</p>
            <p className="max-w-xs text-sm leading-relaxed text-muted">Rooms made for slow mornings, and a team that knows {place} inside out.</p>
          </div>
          <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
            {hotel.description && <p className="line-clamp-3 max-w-xs text-sm leading-relaxed text-muted max-sm:order-2">{hotel.description}</p>}
            <p className="text-4xl font-bold uppercase leading-[1.1] tracking-tight text-primary sm:text-6xl">{place}</p>
          </div>
        </div>
      </div>
      <div className="mt-6 grid gap-4 lg:grid-cols-[320px_minmax(0,1fr)] lg:gap-10">
        <div className="flex items-center gap-3 rounded-[24px] bg-surface px-6 py-5">
          {from != null ? (
            <>
              <span className="text-3xl font-bold text-primary">{money(from, hotel.currency)}</span>
              <span className="text-xs leading-tight text-muted">a night,<br />booked direct</span>
            </>
          ) : <span className="text-sm text-muted">Prices coming soon</span>}
        </div>
        <a href="#rooms" className="group inline-flex items-center justify-center gap-3 rounded-[24px] bg-primary-soft px-6 py-5 text-xl font-semibold text-primary hover:bg-primary-tint">
          Book your stay now <ArrowRight className="size-5 transition group-hover:translate-x-1" />
        </a>
      </div>
    </section>
  )
}
