import { useState, type ReactNode } from 'react'
import { useSuspenseQuery } from '@tanstack/react-query'
import { Link, useSearch } from '@tanstack/react-router'
import { ArrowRight, BedDouble, Building2, ChevronRight, Clock, ExternalLink, Headphones, MapPin, Sparkles, Star } from 'lucide-react'
import { Card, Img } from '../../components/ui'
import { RoomDetailModal, RoomTypeCard } from '../../components/public/RoomType'
import { directionsUrl, GoogleMap } from '../../components/public/MapLocation'
import { usePropertySite } from '../../lib/property-site'
import { publicHotelQuery } from '../../lib/public-queries'
import { IMG } from '../../lib/seed'
import { guestsLabel, nightsLabel, stayFromSearch, staySearch, type StaySearch } from '../../lib/search'
import { site } from '../../lib/tenant'
import type { HotelSiteContent, PublicRoomType } from '../../lib/types'
import { typeLabel } from '../../lib/property-types'
import { cn, fmtRange, fmtTime, nightsBetween } from '../../lib/utils'
import { Amenities, Extras, GoodToKnow, Reviews, StayPicker, type HotelDetail } from './hotel'

/**
 * The sub-pages of a property's own site (Stage 18.6): Rooms, About, Reviews and Location for the hotel at this
 * address. The home page previews each of them and links here.
 */

export const wrap = 'mx-auto max-w-7xl px-4 sm:px-8'
export const heading = 'text-3xl font-bold tracking-tight text-strong sm:text-4xl'

/** Every photo the hotel has: its cover, then each room type's, without repeats. */
export function hotelPhotos(hotel: HotelDetail): string[] {
  return [...new Set([hotel.coverImage, ...hotel.roomTypes.flatMap((t) => t.images)].filter((x): x is string => !!x))]
}

export const addressOf = (hotel: HotelDetail) => hotel.formattedAddress ?? [hotel.address, hotel.city, hotel.country].filter(Boolean).join(', ')

function useHotel() {
  const search = useSearch({ strict: false }) as StaySearch
  const stay = stayFromSearch(search)
  const { data: hotel } = useSuspenseQuery(publicHotelQuery(site.slug!, stay))
  return { hotel, search, stay }
}

/** A photo banner with the page's title, under the header. */
function PageHero({ title, text, photo, children }: { title: string; text?: ReactNode; photo: string; children?: ReactNode }) {
  return (
    <section className="mx-auto max-w-[88rem] px-2 pt-3 sm:px-4">
      <div className="relative isolate flex min-h-64 items-end overflow-hidden rounded-[32px] sm:min-h-80 sm:rounded-[40px]">
        <Img src={photo} alt="" eager className="absolute inset-0 -z-10 size-full" />
        <div className="absolute inset-0 -z-10 bg-gradient-to-t from-black/75 via-black/30 to-black/10" />
        <div className="w-full px-6 py-8 text-white sm:px-12 sm:py-10">
          <nav aria-label="Breadcrumb" className="flex items-center gap-1 text-xs font-medium text-white/80">
            <Link to="/" className="hover:text-white hover:underline">Home</Link><ChevronRight className="size-3.5" /><span>{title}</span>
          </nav>
          <h1 className="mt-3 text-4xl font-bold tracking-tight sm:text-5xl">{title}</h1>
          {text && <p className="mt-3 max-w-2xl text-sm text-white/85 sm:text-base">{text}</p>}
          {children}
        </div>
      </div>
    </section>
  )
}

export function PropertyRoomsPage() {
  const { hotel, search, stay } = useHotel()
  const [quick, setQuick] = useState<PublicRoomType | null>(null)
  const s = staySearch(stay)
  const photo = hotel.roomTypes.find((t) => t.images.length)?.images[0] ?? hotel.coverImage ?? IMG.room1
  return (
    <div className="pb-4">
      <PageHero title="Rooms" photo={photo}
        text={stay ? <>{fmtRange(stay.checkIn, stay.checkOut)} · {nightsLabel(nightsBetween(stay.checkIn, stay.checkOut))} · {guestsLabel(stay)}</> : `${hotel.roomTypes.length} room type${hotel.roomTypes.length === 1 ? '' : 's'} at ${hotel.name}. Pick your dates to see what is free.`} />
      <div className={cn(wrap, 'relative z-10 -mt-8')}><StayPicker key={JSON.stringify(s)} search={search} /></div>
      <div className={cn(wrap, 'grid gap-8 pt-8 lg:grid-cols-[minmax(0,1fr)_340px]')}>
        <div className="min-w-0 space-y-4">
          {hotel.roomTypes.length === 0
            ? <p className="rounded-[24px] bg-surface p-6 text-center text-muted">No rooms are listed yet.</p>
            : hotel.roomTypes.map((t) => <RoomTypeCard key={t.id} type={t} currency={hotel.currency} city={hotel.city} stay={stay} search={s} onQuickLook={() => setQuick(t)} />)}
        </div>
        <aside className="space-y-6">
          <Extras hotel={hotel} className="rounded-[28px]" />
          <GoodToKnow hotel={hotel} className="rounded-[28px]" />
        </aside>
      </div>
      <RoomDetailModal type={quick} currency={hotel.currency} stay={stay} search={s} onClose={() => setQuick(null)} />
    </div>
  )
}

/** Two columns: words on one side, a photo on the other (`flip` puts the photo first on wide screens). */
function Split({ photo, alt, flip, children }: { photo: string; alt: string; flip?: boolean; children: ReactNode }) {
  return (
    <div className="grid items-center gap-8 lg:grid-cols-2 lg:gap-14">
      <div className={cn('space-y-4', flip && 'lg:order-2')}>{children}</div>
      <Img src={photo} alt={alt} className={cn('aspect-[4/3] w-full rounded-[28px]', flip && 'lg:order-1')} />
    </div>
  )
}
const eyebrow = 'text-xs font-semibold uppercase tracking-[0.2em] text-primary'
const body = 'leading-relaxed text-muted'

export function PropertyAboutPage() {
  const { hotel } = useHotel()
  const property = usePropertySite()
  const photos = hotelPhotos(hotel)
  const pick = (i: number) => photos[i % Math.max(photos.length, 1)] ?? IMG.exterior
  const place = [hotel.city, hotel.country].filter(Boolean).join(', ')
  const rooms = hotel.roomTypes.reduce((n, t) => n + (t.roomCount ?? 0), 0)
  const stars = hotel.starRating ? `${hotel.starRating}-star ` : ''
  // The owner's own words and photos (dashboard → Website); empty fields keep the defaults.
  const site: HotelSiteContent = hotel.siteContent ?? {}
  const paragraphs = (s: string) => s.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean)
  const stats = [
    { icon: BedDouble, value: String(rooms || hotel.roomTypes.length), label: rooms ? 'Rooms' : 'Room types' },
    { icon: Sparkles, value: String(hotel.roomTypes.length), label: `Room type${hotel.roomTypes.length === 1 ? '' : 's'}` },
    { icon: Building2, value: String(Math.max(property?.properties.length ?? 1, 1)), label: (property?.properties.length ?? 1) > 1 ? 'Properties' : 'Property' },
    { icon: Headphones, value: site.supportLabel || '24/7', label: 'Guest support' },
  ]
  return (
    <div className="pb-4">
      <PageHero title={`About ${hotel.name}`} photo={pick(0)}
        text={<span className="inline-flex items-center gap-1.5"><MapPin className="size-4" />{place}</span>} />

      <section className={cn(wrap, 'pt-14')}>
        <Split photo={site.aboutImage ?? pick(1)} alt={hotel.name}>
          <p className={eyebrow}>Our story</p>
          <h2 className={heading}>{site.aboutTitle || `Welcome to ${hotel.name}`}</h2>
          {(site.aboutLead || hotel.description) && <p className="text-lg leading-relaxed text-text">{site.aboutLead || hotel.description}</p>}
          {site.aboutStory ? paragraphs(site.aboutStory).map((para, i) => <p key={i} className={body}>{para}</p>) : (
            <>
              <p className={body}>
                {hotel.name} is a {stars}{typeLabel(hotel.propertyType).toLowerCase()} in {place || 'the heart of the city'}, run by a team that cares about the small things: a warm
                welcome at the door, a quiet room at night and help with anything you need during your stay.
              </p>
              <p className={body}>
                Whether you are here for business, a weekend away or a longer stay, you book directly with us: our own rates,
                no middlemen, and a team you can call at any time.
              </p>
            </>
          )}
        </Split>
      </section>

      <section className={cn(wrap, 'pt-14')} aria-label="At a glance">
        <ul className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {stats.map((s) => (
            <li key={s.label} className="rounded-[28px] bg-surface-2 p-6">
              <s.icon className="size-6 text-primary" />
              <p className="mt-4 text-4xl font-bold tracking-tight text-strong">{s.value}</p>
              <p className="mt-1 text-sm text-muted">{s.label}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className={cn(wrap, 'pt-14')}>
        <Split photo={site.aboutRoomsImage ?? pick(2)} alt={`A room at ${hotel.name}`} flip>
          <p className={eyebrow}>Rooms</p>
          <h2 className={heading}>{site.aboutRoomsTitle || 'Rooms made for rest'}</h2>
          {site.aboutRoomsText ? paragraphs(site.aboutRoomsText).map((para, i) => <p key={i} className={body}>{para}</p>) : <><p className={body}>
            Choose from {hotel.roomTypes.length} room type{hotel.roomTypes.length === 1 ? '' : 's'}
            {hotel.roomTypes.length ? `: ${hotel.roomTypes.map((t) => t.name).join(', ')}` : ''}. Every room is cleaned and
            prepared before you arrive, with fresh linen, good beds and the comforts you expect.
          </p>
          <p className={body}>Pick your dates to see which rooms are free, compare them side by side and add extras like breakfast when you book.</p></>}
          <Link to="/rooms" className="inline-flex h-12 items-center gap-2 rounded-full bg-primary px-6 text-sm font-semibold text-white hover:bg-primary-hover">
            See our rooms <ArrowRight className="size-4" />
          </Link>
        </Split>
      </section>

      {hotel.amenities.length > 0 && (
        <section className={cn(wrap, 'pt-14')}>
          <Split photo={site.aboutFacilitiesImage ?? pick(3)} alt={hotel.name}>
            <p className={eyebrow}>Facilities</p>
            <h2 className={heading}>What we offer</h2>
            <p className={body}>{site.aboutFacilitiesText || 'Everything is on site, so you can spend less time planning and more time enjoying your stay.'}</p>
            <Amenities hotel={hotel} className="[&>li]:rounded-full" />
          </Split>
        </section>
      )}

      <section className={cn(wrap, 'space-y-6 pt-14')}>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className={eyebrow}>Location</p>
            <h2 className={cn(heading, 'mt-2')}>Where to find us</h2>
          </div>
          <Link to="/location" className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:underline">Directions <ArrowRight className="size-4" /></Link>
        </div>
        <LocationBlock hotel={hotel} photo={site.locationImage ?? pick(4)} />
      </section>

      {photos.length > 0 && (
        <section id="photos" className={cn(wrap, 'scroll-mt-24 space-y-5 pt-14')}>
          <h2 className={heading}>Photos</h2>
          <div className="columns-2 gap-3 sm:gap-4 md:columns-3 [&>*]:mb-3 sm:[&>*]:mb-4">
            {photos.map((src, i) => (
              <Img key={src} src={src} alt={`${hotel.name}, photo ${i + 1}`}
                className={cn('w-full break-inside-avoid rounded-[22px]', i % 3 === 0 ? 'aspect-[4/5]' : 'aspect-[4/3]')} />
            ))}
          </div>
        </section>
      )}
    </div>
  )
}

/** The Google map with a photo of the hotel beside it, its address and a directions button. */
export function LocationBlock({ hotel, photo }: { hotel: HotelDetail; photo: string }) {
  const where = addressOf(hotel)
  const directions = directionsUrl(hotel.latitude, hotel.longitude, where)
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <GoogleMap name={hotel.name} latitude={hotel.latitude} longitude={hotel.longitude} address={where}
        className="min-h-80 w-full rounded-[28px] border border-border lg:h-full" />
      <div className="relative isolate flex min-h-80 flex-col justify-end overflow-hidden rounded-[28px] p-6 text-white">
        <Img src={photo} alt={hotel.name} className="absolute inset-0 -z-10 size-full" />
        <div className="absolute inset-0 -z-10 bg-gradient-to-t from-black/80 via-black/30 to-transparent" />
        <p className="text-xl font-semibold">{hotel.name}</p>
        <p className="mt-1 flex items-start gap-1.5 text-sm text-white/85"><MapPin className="mt-0.5 size-4 shrink-0" />{where}</p>
        {directions && (
          <a href={directions} target="_blank" rel="noreferrer noopener"
            className="mt-4 inline-flex h-11 w-fit items-center gap-2 rounded-full bg-white px-5 text-sm font-semibold text-black hover:bg-white/90">
            Get directions <ExternalLink className="size-4" />
          </a>
        )}
      </div>
    </div>
  )
}

export function PropertyReviewsPage() {
  const { hotel } = useHotel()
  const photos = hotelPhotos(hotel)
  return (
    <div className="pb-4">
      <PageHero title="Guest reviews" photo={photos[1] ?? photos[0] ?? IMG.room2}
        text={hotel.rating != null
          ? <span className="inline-flex items-center gap-1.5"><Star className="size-4 fill-current text-warning" />{Number(hotel.rating).toFixed(1)} from {hotel.reviewCount} review{hotel.reviewCount === 1 ? '' : 's'}</span>
          : 'What guests say after their stay.'} />
      <div className={cn(wrap, 'pt-10')}><Reviews hotel={hotel} /></div>
    </div>
  )
}

export function PropertyLocationPage() {
  const { hotel } = useHotel()
  const photos = hotelPhotos(hotel)
  const where = addressOf(hotel)
  const settings = hotel.settings
  const phone = hotel.phone?.trim()
  return (
    <div className="pb-4">
      <PageHero title="Location" photo={photos[0] ?? IMG.exterior}
        text={<span className="inline-flex items-center gap-1.5"><MapPin className="size-4" />{where}</span>} />
      <div className={cn(wrap, 'space-y-6 pt-10')}>
        <LocationBlock hotel={hotel} photo={hotel.siteContent?.locationImage ?? photos[1] ?? photos[0] ?? IMG.exterior} />
        <div className="grid gap-4 md:grid-cols-3">
          <Card className="space-y-2 rounded-[28px] p-6">
            <MapPin className="size-5 text-primary" />
            <p className="font-semibold text-strong">Address</p>
            <p className="text-sm text-muted">{where}</p>
          </Card>
          {settings && (
            <Card className="space-y-2 rounded-[28px] p-6">
              <Clock className="size-5 text-primary" />
              <p className="font-semibold text-strong">Check-in and check-out</p>
              <p className="text-sm text-muted">Check-in from {fmtTime(settings.checkInTime)}, check-out by {fmtTime(settings.checkOutTime)}.</p>
            </Card>
          )}
          <Card className="space-y-2 rounded-[28px] p-6">
            <Headphones className="size-5 text-primary" />
            <p className="font-semibold text-strong">Talk to us</p>
            {phone
              ? <a href={`tel:${phone.replace(/[^+\d]/g, '')}`} className="text-sm font-semibold text-primary hover:underline">{phone}</a>
              : <p className="text-sm text-muted">Our team is here for you around the clock.</p>}
          </Card>
        </div>
        <Link to="/rooms" className="flex items-center justify-between gap-3 rounded-[28px] bg-primary-soft p-6 font-semibold text-primary hover:bg-primary-tint">
          Ready to stay? See our rooms <ArrowRight className="size-5" />
        </Link>
      </div>
    </div>
  )
}
