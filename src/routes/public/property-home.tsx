import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import {
  ArrowDown, ArrowRight, Ban, BedDouble, CalendarDays, ChevronLeft, ChevronRight, Clock, CreditCard, Dog, DoorOpen, MapPin, Star, Users,
} from 'lucide-react'
import { Img } from '../../components/ui'
import { WishlistButton } from '../../components/public/HotelCard'
import { AvailabilityBadge, RoomRating, sleeps } from '../../components/public/RoomType'
import { usePropertySite } from '../../lib/property-site'
import { IMG } from '../../lib/seed'
import { guestsLabel, nightsLabel, stayFromSearch, staySearch, type StaySearch } from '../../lib/search'
import type { PublicRoomType, HotelSiteContent, Stay } from '../../lib/types'
import { layoutLabel, wordsFor } from '../../lib/property-types'
import { cn, fmtDate, fmtRange, fmtTime, money, nightsBetween } from '../../lib/utils'
import { Amenities, Extras, GoodToKnow, Reviews, StayPicker, type HotelDetail } from './hotel'
import { addressOf, heading, hotelPhotos, LocationBlock, wrap } from './property-pages'

const small = (src: string) => src.replace('w=1200', 'w=800')
const section = 'pt-14 sm:pt-16'

/** Where the page's links go: the site's own pages on the home page, sections of this page on a sister hotel's. */
type Links = Record<'rooms' | 'about' | 'reviews' | 'location' | 'photos', string>
const PAGES: Links = { rooms: '/rooms', about: '/about', reviews: '/reviews', location: '/location', photos: '/about#photos' }
const SECTIONS: Links = { rooms: '#rooms', about: '#about', reviews: '#reviews', location: '#location', photos: '#photos' }

function Go({ to, className, children, label }: { to: string; className?: string; children: ReactNode; label?: string }) {
  if (to.startsWith('#')) return <a href={to} className={className} aria-label={label}>{children}</a>
  const [path, hash] = to.split('#')
  return <Link to={path as '/'} hash={hash} className={className} aria-label={label}>{children}</Link>
}

/**
 * A hotel's page on its own booking site ({slug}.<root>, Stage 18.6). On the home page (`home`) it previews the
 * site: hero, highlights, rooms, photos, how booking works, the hotel's story, reviews and where it is, each
 * linking to its own page (property-pages.tsx). A sister hotel's page (several properties) has no pages of its
 * own, so it shows everything here: the stay picker, about, reviews and the map.
 */
export function PropertyHome({ hotel, search, home }: { hotel: HotelDetail; search: StaySearch; home: boolean }) {
  const stay = stayFromSearch(search)
  const s = staySearch(stay)
  const links = home ? PAGES : SECTIONS
  const all = hotelPhotos(hotel)
  // A hotel that hasn't added photos yet still gets a welcoming hero.
  const photos = all.length ? all : [IMG.exterior, IMG.room1, IMG.pool]
  const roomPhotos = hotel.roomTypes.flatMap((t) => t.images.slice(0, 1))
  const from = hotel.minPrice ?? (hotel.roomTypes.length ? Math.min(...hotel.roomTypes.map((t) => Number(t.basePrice))) : null)
  const property = usePropertySite()
  const sisters = property?.several ? property.properties.filter((p) => p.slug !== hotel.slug) : []
  // The owner's own words and photos (dashboard → Website); empty fields keep the defaults below.
  const site: HotelSiteContent = hotel.siteContent ?? {}
  const heroPhotos = site.heroImages?.length ? site.heroImages : photos.slice(0, 3)
  const storyPhotos = site.storyImages?.length ? [site.storyImages[0]!, site.storyImages[1] ?? site.storyImages[0]!] : photos

  return (
    <div className="pb-4">
      <Hero hotel={hotel} site={site} photos={heroPhotos} roomPhotos={roomPhotos.length ? roomPhotos : photos} from={from} home={home} links={links} />
      <Highlights hotel={hotel} links={links} />
      <Rooms hotel={hotel} stay={stay} search={search} links={links} picker={!home} />
      {all.length >= 4 && <Gallery hotel={hotel} photos={all} links={links} />}
      <HowItWorks site={site} photo={roomPhotos[1] ?? roomPhotos[0] ?? photos[0]} links={links} />
      <Story hotel={hotel} site={site} photos={storyPhotos} from={from} links={links} />

      {home ? (
        <>
          {hotel.reviews.length > 0 && <ReviewsPreview hotel={hotel} />}
          <section className={cn(wrap, section, 'space-y-6')}>
            <SectionHead title="Where to find us" text={addressOf(hotel)} to="/location" more="Map and directions" />
            <LocationBlock hotel={hotel} photo={site.locationImage ?? photos[photos.length - 1] ?? photos[0]} />
          </section>
        </>
      ) : (
        <>
          <section id="about" className={cn(wrap, section, 'scroll-mt-24')}>
            <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_380px]">
              <div className="min-w-0 space-y-6">
                <h2 className={heading}>About {hotel.name}</h2>
                {hotel.description && <p className="max-w-3xl text-lg leading-relaxed text-muted">{hotel.description}</p>}
                {hotel.amenities.length > 0 && <Amenities hotel={hotel} className="[&>li]:rounded-full" />}
              </div>
              <div className="space-y-6">
                <GoodToKnow hotel={hotel} className="rounded-[28px]" />
                <Extras hotel={hotel} className="rounded-[28px]" />
              </div>
            </div>
          </section>
          <section id="reviews" className={cn(wrap, section, 'scroll-mt-24 space-y-6')}>
            <h2 className={heading}>What our guests say</h2>
            <Reviews hotel={hotel} />
          </section>
          <section id="location" className={cn(wrap, section, 'scroll-mt-24 space-y-6')}>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className={heading}>Where to find us</h2>
                <p className="mt-2 inline-flex items-center gap-1.5 text-sm text-muted"><MapPin className="size-4" />{addressOf(hotel)}</p>
              </div>
              <WishlistButton hotelId={hotel.id} hotelName={hotel.name} className="size-12 bg-surface text-text shadow-card hover:bg-surface-2" />
            </div>
            <LocationBlock hotel={hotel} photo={site.locationImage ?? photos[photos.length - 1] ?? photos[0]} />
          </section>
        </>
      )}

      {sisters.length > 0 && (
        <section className={cn(wrap, section, 'space-y-4')} aria-label="Our other properties">
          <h2 className={heading}>Our other properties</h2>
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
function Hero({ hotel, site, photos, roomPhotos, from, home, links }: { hotel: HotelDetail; site: HotelSiteContent; photos: string[]; roomPhotos: string[]; from: number | null; home: boolean; links: Links }) {
  const [at, setAt] = useState(0)
  useEffect(() => {
    if (photos.length < 2 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const t = window.setInterval(() => setAt((i) => (i + 1) % photos.length), 6000)
    return () => window.clearInterval(t)
  }, [photos.length, at])
  // The concave corners either side of the cut-out card, painted in the page colour.
  const corner = 'pointer-events-none absolute size-8 bg-[radial-gradient(circle_at_0_0,transparent_32px,var(--color-bg)_32.5px)]'

  return (
    <section className="mx-auto max-w-[88rem] px-2 pt-2 sm:px-4">
      <div className="relative isolate min-h-[540px] overflow-hidden rounded-[32px] sm:min-h-[calc(100vh-6rem)] sm:rounded-[40px] lg:max-h-[760px]">
        {photos.map((src, i) => (
          <Img key={src + i} src={src} alt={i === 0 ? hotel.name : ''} eager={i === 0}
            className={cn('absolute inset-0 -z-10 size-full transition-opacity duration-1000', i === at ? 'opacity-100' : 'opacity-0')} />
        ))}
        <div className="absolute inset-0 -z-10 bg-gradient-to-r from-black/70 via-black/35 to-black/5" />
        <div className="absolute inset-x-0 bottom-0 -z-10 h-1/3 bg-gradient-to-t from-black/40 to-transparent sm:hidden" />

        <div className="flex min-h-[540px] items-center gap-8 px-6 py-14 sm:min-h-[calc(100vh-6rem)] sm:px-12 lg:max-h-[760px] lg:px-16">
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
              <span>{site.heroEyebrow || (home ? 'Welcome to' : 'Stay with us at')}</span>
              {hotel.starRating && <span className="tracking-normal text-warning" aria-label={`${hotel.starRating} star hotel`}>{'★'.repeat(hotel.starRating)}</span>}
            </p>
            <h1 className="mt-4 text-5xl font-bold leading-[1.05] tracking-tight sm:text-6xl lg:text-7xl">{hotel.name}</h1>
            <p className="mt-5 line-clamp-2 max-w-xl text-base leading-relaxed text-white/90 sm:text-lg">{site.heroSubtitle || tagline(hotel)}</p>
            <p className="mt-4 inline-flex items-center gap-2 text-base text-white/90 sm:text-lg"><MapPin className="size-5" />{[hotel.city, hotel.country].filter(Boolean).join(', ')}</p>
            <div className="mt-9 flex flex-wrap items-center gap-3">
              <Go to={links.rooms} className="inline-flex h-12 items-center gap-2 rounded-full bg-primary px-7 text-sm font-semibold text-white shadow-lg hover:bg-primary-hover">
                Book a room <ArrowRight className="size-4" />
              </Go>
              <Go to={links.about} label="About us"
                className="grid size-12 place-items-center rounded-full border border-white/50 bg-white/15 text-white backdrop-blur hover:bg-white/25">
                <ArrowDown className="size-5 -rotate-90" />
              </Go>
            </div>
          </div>
        </div>

        <div className="absolute bottom-0 right-0 hidden rounded-tl-[32px] bg-bg pl-4 pt-4 md:block">
          <span className={cn(corner, '-top-8 right-0')} />
          <span className={cn(corner, '-left-8 bottom-0')} />
          <Go to={links.rooms} className="group block w-[22rem] rounded-[26px] bg-surface p-5 shadow-card transition hover:shadow-lg">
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
                {hotel.roomTypes.length} {hotel.roomTypes.length === 1 ? wordsFor(hotel.propertyType).type : wordsFor(hotel.propertyType).types}{from != null && <>, from {money(from, hotel.currency)} a night</>}
              </span>
            </span>
          </Go>
        </div>
      </div>
    </section>
  )
}

/** Two lines under the hotel's name: its own description, or a welcome built from what we know. */
function tagline(hotel: HotelDetail): string {
  const own = hotel.description?.trim()
  if (own) return own
  const stars = hotel.starRating ? `${hotel.starRating}-star ` : ''
  return `A ${stars}stay in ${hotel.city || 'the city'}, with comfortable rooms and a team that looks after you. Book direct for our best rates.`
}

/** One line of facts under the hero: rating, check-in, pets, rooms. */
function Highlights({ hotel, links }: { hotel: HotelDetail; links: Links }) {
  const settings = hotel.settings
  const facts = [
    { icon: MapPin, text: hotel.city },
    settings && { icon: Clock, text: `Check-in from ${fmtTime(settings.checkInTime)}` },
    settings && { icon: settings.petsAllowed ? Dog : Ban, text: settings.petsAllowed ? 'Pets welcome' : 'No pets' },
    { icon: BedDouble, text: `${hotel.roomTypes.length} room type${hotel.roomTypes.length === 1 ? '' : 's'}` },
  ].filter((f): f is { icon: typeof MapPin; text: string } => !!f && !!f.text)
  return (
    <div className={cn(wrap, 'flex flex-wrap items-center justify-between gap-x-10 gap-y-4 pt-8')}>
      <Go to={links.reviews} className="inline-flex items-center gap-3 rounded-full border border-border bg-surface px-5 py-3 text-sm shadow-card hover:border-border-strong">
        {hotel.rating != null ? (
          <>
            <span className="inline-flex items-center gap-1 rounded-full bg-primary px-2.5 py-1 text-xs font-semibold text-white"><Star className="size-3.5 fill-current" />{Number(hotel.rating).toFixed(1)}</span>
            <span className="text-muted">{hotel.reviewCount} guest review{hotel.reviewCount === 1 ? '' : 's'}</span>
          </>
        ) : <span className="text-muted">New, be our first reviewer</span>}
      </Go>
      <ul className="flex flex-wrap items-center gap-x-8 gap-y-3 text-base font-semibold text-subtle">
        {facts.map((f) => <li key={f.text} className="inline-flex items-center gap-2"><f.icon className="size-5" />{f.text}</li>)}
      </ul>
    </div>
  )
}

function SectionHead({ title, text, to, more }: { title: string; text?: ReactNode; to?: string; more?: string }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h2 className={heading}>{title}</h2>
        {text && <p className="mt-2 text-sm text-muted">{text}</p>}
      </div>
      {to && more && <Go to={to} className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:underline">{more} <ArrowRight className="size-4" /></Go>}
    </div>
  )
}

/** The rooms as a carousel (with the stay picker where this page is the only one for the hotel). */
function Rooms({ hotel, stay, search, links, picker }: { hotel: HotelDetail; stay: Stay | null; search: StaySearch; links: Links; picker: boolean }) {
  const row = useRef<HTMLDivElement>(null)
  const s = staySearch(stay)
  const scroll = (dir: number) => row.current?.scrollBy({ left: dir * row.current.clientWidth * 0.8, behavior: 'smooth' })
  const arrow = 'grid size-11 place-items-center rounded-full transition'
  return (
    <section id="rooms" className={cn(wrap, 'scroll-mt-24 space-y-6 pt-12')}>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className={heading}>Our rooms</h2>
          <p className="mt-2 text-sm text-muted">
            {stay ? <>{fmtRange(stay.checkIn, stay.checkOut)} · {nightsLabel(nightsBetween(stay.checkIn, stay.checkOut))} · {guestsLabel(stay)}</> : 'Comfortable rooms, booked directly with us.'}
          </p>
        </div>
        <div className="flex items-center gap-3">
          {!picker && <Go to={links.rooms} className="mr-2 inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:underline">Check availability <ArrowRight className="size-4" /></Go>}
          {hotel.roomTypes.length > 1 && (
            <>
              <button type="button" onClick={() => scroll(-1)} aria-label="Previous rooms" className={cn(arrow, 'bg-surface-2 text-text hover:bg-surface-3')}><ChevronLeft className="size-5" /></button>
              <button type="button" onClick={() => scroll(1)} aria-label="More rooms" className={cn(arrow, 'bg-strong text-bg hover:opacity-90')}><ChevronRight className="size-5" /></button>
            </>
          )}
        </div>
      </div>
      {picker && <StayPicker key={JSON.stringify(s)} search={search} />}
      {hotel.roomTypes.length === 0
        ? <p className="rounded-[24px] bg-surface p-6 text-center text-muted">No rooms are listed yet.</p>
        : (
          <div ref={row} className="-mx-4 flex snap-x snap-mandatory gap-5 overflow-x-auto scroll-smooth px-4 pb-2 [scrollbar-width:none] sm:-mx-8 sm:px-8">
            {hotel.roomTypes.map((t) => <RoomSlide key={t.id} type={t} currency={hotel.currency} city={hotel.city} stay={stay} search={s} wide={hotel.roomTypes.length <= 2} />)}
          </div>
        )}
    </section>
  )
}

function RoomSlide({ type, currency, city, stay, search, wide }: { type: PublicRoomType; currency: string; city: string | null; stay: Stay | null; search: StaySearch; wide: boolean }) {
  return (
    <Link to="/rooms/$roomTypeId" params={{ roomTypeId: type.id }} search={search}
      className={cn('group w-[85%] shrink-0 snap-start sm:w-[calc(50%-10px)]', !wide && 'lg:w-[calc((100%-40px)/3)]')}>
      <div className="relative overflow-hidden rounded-[26px]">
        <Img src={small(type.images[0] ?? IMG.room1)} alt={type.name} className={cn('w-full transition duration-500 group-hover:scale-105', wide ? 'aspect-[16/10]' : 'aspect-[4/3]')} />
        <span className="absolute right-3 top-3 rounded-full bg-primary px-3 py-1.5 text-xs font-semibold text-white shadow-lg">{money(Number(type.basePrice), currency)}<span className="font-normal opacity-80"> /night</span></span>
      </div>
      <div className="px-2 pt-3">
        <div className="flex items-start justify-between gap-3">
          <h3 className="truncate text-lg font-semibold text-strong group-hover:text-primary">{type.name}</h3>
          <RoomRating type={type} className="shrink-0" />
        </div>
        <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
          {city && <span className="inline-flex items-center gap-1.5"><MapPin className="size-3.5" />{city}</span>}
          <span className="inline-flex items-center gap-1.5"><Users className="size-3.5" />{sleeps(type)}</span>
          {layoutLabel(type) && <span className="inline-flex items-center gap-1.5"><DoorOpen className="size-3.5" />{layoutLabel(type)}</span>}
          {type.beds && <span className="inline-flex items-center gap-1.5"><BedDouble className="size-3.5" />{type.beds}</span>}
        </p>
      </div>
      {stay && <AvailabilityBadge type={type} stay={stay} className="mx-2 mt-2" />}
    </Link>
  )
}

/** A mosaic of the hotel's photos: one large, four small. */
function Gallery({ hotel, photos, links }: { hotel: HotelDetail; photos: string[]; links: Links }) {
  const shown = photos.slice(0, 5)
  return (
    <section id="photos" className={cn(wrap, section, 'scroll-mt-24 space-y-6')}>
      <SectionHead title="Take a look around" text={`${photos.length} photos of ${hotel.name}`} to={links.photos === '#photos' ? undefined : links.photos} more="All photos" />
      <div className="grid h-[420px] grid-cols-2 grid-rows-2 gap-3 sm:h-[520px] sm:gap-4 md:grid-cols-4">
        {shown.map((src, i) => (
          <Img key={src} src={i === 0 ? src : small(src)} alt={`${hotel.name}, photo ${i + 1}`}
            className={cn('size-full rounded-[22px]', i === 0 && 'col-span-2 row-span-1 md:row-span-2', i > 2 && 'max-md:hidden')} />
        ))}
      </div>
    </section>
  )
}

/** Three steps; the middle one stands out with a photo in its corner. */
function HowItWorks({ site, photo, links }: { site: HotelSiteContent; photo: string; links: Links }) {
  const side = 'flex flex-col justify-end gap-5 rounded-[28px] bg-surface-2 p-7 lg:min-h-56'
  const icon = 'grid size-12 place-items-center rounded-full bg-bg text-primary shadow-card'
  return (
    <section className={cn(wrap, section)}>
      <div className="mx-auto max-w-xl text-center">
        <h2 className={heading}>{site.howTitle || 'Booking with us is simple'}</h2>
        <p className="mt-3 text-sm text-muted">{site.howText || 'Book directly with the property: no middlemen, and your room is held while you pay.'}</p>
      </div>
      <div className="mt-10 grid gap-4 lg:grid-cols-3 lg:items-center lg:gap-0">
        <div className={cn(side, 'lg:rounded-r-none')}>
          <span className={icon}><CalendarDays className="size-5" /></span>
          <p className="text-lg font-semibold leading-snug text-strong">Pick your<br />dates</p>
        </div>
        <div className="relative overflow-hidden rounded-[28px] bg-primary p-7 text-white lg:min-h-72 lg:rounded-b-none">
          <Img src={small(photo)} alt="" className="absolute -right-12 -top-12 size-44 rounded-full" />
          <span className="grid size-12 place-items-center rounded-full border border-white/40"><BedDouble className="size-5" /></span>
          <p className="mt-6 text-lg font-semibold leading-snug">Choose<br />your room</p>
          <p className="mt-3 max-w-xs text-sm leading-relaxed text-white/85">See which rooms are free for your stay, compare them and add extras like breakfast.</p>
          <Go to={links.rooms} className="mt-5 inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider hover:underline">See rooms <ChevronRight className="size-4" /></Go>
        </div>
        <div className={cn(side, 'lg:rounded-l-none')}>
          <span className={icon}><CreditCard className="size-5" /></span>
          <p className="text-lg font-semibold leading-snug text-strong">Pay &amp;<br />check in</p>
        </div>
      </div>
    </section>
  )
}

/** The hotel in big type beside two photos, ending in the price and a book button. */
function Story({ hotel, site, photos, from, links }: { hotel: HotelDetail; site: HotelSiteContent; photos: string[]; from: number | null; links: Links }) {
  const place = hotel.city || hotel.name
  const big = 'text-4xl font-bold uppercase leading-[1.05] tracking-tight sm:text-6xl break-words'
  const [a, b] = [photos[1] ?? photos[0], photos[2] ?? photos[0]]
  return (
    <section className={cn(wrap, section)}>
      <div className="grid gap-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-8">
        <div className="grid grid-cols-2 items-start gap-3 sm:gap-4">
          <Img src={a} alt={hotel.name} className="aspect-[3/4] w-full rounded-[28px] lg:size-full lg:aspect-auto" />
          <Img src={small(b)} alt="" className="mt-10 aspect-[3/4] w-full rounded-[28px] lg:size-full lg:aspect-auto" />
        </div>
        <div className="flex flex-col justify-center gap-5 py-2">
          <p className={cn(big, 'text-strong')}>{site.storyLine1 || 'Stay a little'}</p>
          <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
            <p className={cn(big, 'text-strong')}>{site.storyLine2 || 'longer in'}</p>
            <p className="max-w-[16rem] text-sm leading-relaxed text-muted">{site.storyAside || `Rooms made for slow mornings, and a team that knows ${place} inside out.`}</p>
          </div>
          <p className={cn(big, 'text-primary')}>{site.storyLine3 || place}</p>
          {(site.storyText || hotel.description) && <p className="line-clamp-4 max-w-lg text-sm leading-relaxed text-muted">{site.storyText || hotel.description}</p>}
          <div className="mt-2 grid gap-3 sm:grid-cols-[auto_minmax(0,1fr)]">
            <div className="flex items-center gap-3 rounded-[22px] bg-surface-2 px-6 py-4">
              {from != null ? (
                <>
                  <span className="text-2xl font-bold text-primary">{money(from, hotel.currency)}</span>
                  <span className="text-xs leading-tight text-muted">a night,<br />booked direct</span>
                </>
              ) : <span className="text-sm text-muted">Prices coming soon</span>}
            </div>
            <Go to={links.rooms} className="group inline-flex items-center justify-center gap-3 rounded-[22px] bg-primary-soft px-6 py-4 text-lg font-semibold text-primary hover:bg-primary-tint">
              Book your stay now <ArrowRight className="size-5 transition group-hover:translate-x-1" />
            </Go>
          </div>
        </div>
      </div>
    </section>
  )
}

function ReviewsPreview({ hotel }: { hotel: HotelDetail }) {
  return (
    <section className={cn(wrap, section, 'space-y-6')}>
      <SectionHead title="What our guests say"
        text={hotel.rating != null ? `${Number(hotel.rating).toFixed(1)} out of 5 from ${hotel.reviewCount} review${hotel.reviewCount === 1 ? '' : 's'}` : undefined}
        to="/reviews" more="All reviews" />
      <ul className="grid gap-4 md:grid-cols-3">
        {hotel.reviews.slice(0, 3).map((r) => (
          <li key={r.id} className="flex flex-col rounded-[24px] bg-surface p-6 shadow-card">
            <span className="text-warning" aria-label={`${r.rating} out of 5`}>{'★'.repeat(r.rating)}<span className="text-border-strong">{'★'.repeat(5 - r.rating)}</span></span>
            <p className="mt-3 font-semibold text-strong">{r.title || 'Review'}</p>
            {r.body && <p className="mt-2 line-clamp-4 text-sm leading-relaxed text-muted">{r.body}</p>}
            <p className="mt-auto pt-4 text-xs text-subtle">{r.author}{r.roomType ? ` · ${r.roomType.name}` : ''} · {fmtDate(r.createdAt.slice(0, 10), { month: 'long', year: 'numeric' })}</p>
          </li>
        ))}
      </ul>
    </section>
  )
}
