import { useState, type ReactNode } from 'react'
import { useSuspenseQuery } from '@tanstack/react-query'
import { Link, useSearch } from '@tanstack/react-router'
import { ChevronRight, Clock, ExternalLink, MapPin, Star } from 'lucide-react'
import { Card, Img } from '../../components/ui'
import { RoomDetailModal, RoomTypeCard } from '../../components/public/RoomType'
import { publicHotelQuery } from '../../lib/public-queries'
import { IMG } from '../../lib/seed'
import { guestsLabel, nightsLabel, stayFromSearch, staySearch, type StaySearch } from '../../lib/search'
import { site } from '../../lib/tenant'
import type { PublicRoomType } from '../../lib/types'
import { cn, fmtRange, fmtTime, nightsBetween } from '../../lib/utils'
import { Amenities, Extras, GoodToKnow, HotelMap, Reviews, StayPicker, type HotelDetail } from './hotel'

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
            : hotel.roomTypes.map((t) => <RoomTypeCard key={t.id} type={t} currency={hotel.currency} stay={stay} search={s} onQuickLook={() => setQuick(t)} />)}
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

export function PropertyAboutPage() {
  const { hotel } = useHotel()
  const photos = hotelPhotos(hotel)
  return (
    <div className="pb-4">
      <PageHero title={`About ${hotel.name}`} photo={photos[0] ?? IMG.exterior}
        text={<span className="inline-flex items-center gap-1.5"><MapPin className="size-4" />{[hotel.city, hotel.country].filter(Boolean).join(', ')}</span>} />
      <div className={cn(wrap, 'grid gap-8 pt-10 lg:grid-cols-[minmax(0,1fr)_380px]')}>
        <div className="min-w-0 space-y-8">
          {hotel.description && <p className="text-lg leading-relaxed text-text sm:text-xl">{hotel.description}</p>}
          {hotel.amenities.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-xl font-semibold text-strong">What we offer</h2>
              <Amenities hotel={hotel} className="[&>li]:rounded-full" />
            </section>
          )}
        </div>
        <aside className="space-y-6">
          <GoodToKnow hotel={hotel} className="rounded-[28px]" />
          <Extras hotel={hotel} className="rounded-[28px]" />
        </aside>
      </div>
      {photos.length > 0 && (
        <section id="photos" className={cn(wrap, 'scroll-mt-24 space-y-5 pt-12')}>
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
  const directions = hotel.latitude != null && hotel.longitude != null
    ? `https://www.google.com/maps/dir/?api=1&destination=${hotel.latitude},${hotel.longitude}`
    : where ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(where)}` : null
  return (
    <div className="pb-4">
      <PageHero title="Location" photo={photos[0] ?? IMG.exterior}
        text={<span className="inline-flex items-center gap-1.5"><MapPin className="size-4" />{where}</span>} />
      <div className={cn(wrap, 'grid gap-6 pt-10 lg:grid-cols-[340px_minmax(0,1fr)]')}>
        <div className="space-y-4">
          <Card className="space-y-4 rounded-[28px] p-6">
            <h2 className="text-lg font-semibold text-strong">{hotel.name}</h2>
            <p className="flex gap-3 text-sm text-text"><MapPin className="size-4 shrink-0 text-primary" />{where}</p>
            {settings && <p className="flex gap-3 text-sm text-text"><Clock className="size-4 shrink-0 text-primary" />Check-in from {fmtTime(settings.checkInTime)}, check-out by {fmtTime(settings.checkOutTime)}</p>}
            {directions && (
              <a href={directions} target="_blank" rel="noreferrer"
                className="inline-flex h-11 items-center gap-2 rounded-full bg-primary px-5 text-sm font-semibold text-white hover:bg-primary-hover">
                Get directions <ExternalLink className="size-4" />
              </a>
            )}
          </Card>
          <Link to="/rooms" className="block rounded-[28px] bg-primary-soft p-6 font-semibold text-primary hover:bg-primary-tint">
            Ready to stay? See our rooms →
          </Link>
        </div>
        <Card className="overflow-hidden rounded-[28px] p-3"><HotelMap hotel={hotel} /></Card>
      </div>
    </div>
  )
}
