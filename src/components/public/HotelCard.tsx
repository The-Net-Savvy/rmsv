import { Link } from '@tanstack/react-router'
import { Heart, MapPin, Star } from 'lucide-react'
import { Img } from '../ui'
import { useWishlist } from '../../lib/wishlist'
import { site } from '../../lib/tenant'
import type { StaySearch } from '../../lib/search'
import type { PublicHotel } from '../../lib/types'
import { cn, money } from '../../lib/utils'
import { typeLabel } from '../../lib/property-types'
import { IMG } from '../../lib/seed'

export function WishlistButton({ hotelId, hotelName, className }: { hotelId: string; hotelName: string; className?: string }) {
  const { has, toggle } = useWishlist()
  const saved = has(hotelId)
  if (!site.hotelPages) return null // the wishlist belongs to the guest's hotel pages (single and property sites)
  return (
    <button type="button" aria-pressed={saved} aria-label={saved ? `Remove ${hotelName} from wishlist` : `Save ${hotelName} to wishlist`}
      title={saved ? 'Saved' : 'Save to wishlist'}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); void toggle(hotelId, hotelName) }}
      className={cn('grid size-10 place-items-center rounded-full bg-black/45 text-white backdrop-blur transition hover:bg-black/65', className)}>
      <Heart className={cn('size-5', saved && 'fill-danger text-danger')} />
    </button>
  )
}

/** A hotel in search results, on Home and in the wishlist. Keeps the stay when opened. */
export function HotelCard({ hotel: h, stay, nights }: { hotel: PublicHotel; stay?: StaySearch; nights?: number }) {
  return (
    <article className="group relative isolate flex flex-col overflow-hidden rounded-[28px] bg-surface shadow-card transition hover:-translate-y-0.5 hover:shadow-soft">
      <div className="relative">
        <Img src={(h.coverImage ?? IMG.hotel2).replace('w=1200', 'w=700')} alt={h.name} className="aspect-[4/3] w-full transition duration-500 group-hover:scale-[1.03]" />
        <div className="absolute inset-x-3 top-3 flex items-start justify-between">
          <span className="flex gap-1.5">
            {h.isFeatured && <span className="rounded-lg bg-highlight px-2 py-1 text-[11px] font-bold text-black">Featured</span>}
            {(h.propertyType ?? 'hotel') !== 'hotel' && <span className="rounded-lg bg-black/70 px-2 py-1 text-[11px] font-bold text-white backdrop-blur">{typeLabel(h.propertyType)}</span>}
          </span>
          <WishlistButton hotelId={h.id} hotelName={h.name} className="relative z-10" />
        </div>
        {h.rating != null && (
          <span className="absolute bottom-3 left-3 inline-flex items-center gap-1 rounded-lg bg-black/70 px-2 py-1 text-xs font-semibold text-white backdrop-blur">
            <Star className="size-3.5 fill-warning text-warning" /> {Number(h.rating).toFixed(1)} · {h.reviewCount} review{h.reviewCount === 1 ? '' : 's'}
          </span>
        )}
      </div>
      <div className="flex flex-1 flex-col gap-3 p-5">
        <div>
          <h3 className="text-lg font-semibold text-strong">
            <Link to="/hotels/$slug" params={{ slug: h.slug }} search={stay ?? {}} className="after:absolute after:inset-0">{h.name}</Link>
          </h3>
          <p className="mt-1 flex items-center gap-1.5 text-sm text-muted">
            <MapPin className="size-3.5 shrink-0" /> {h.city}, {h.country}
            {h.starRating && <span className="ml-1 text-warning" aria-label={`${h.starRating} stars`}>{'★'.repeat(h.starRating)}</span>}
          </p>
        </div>
        <div className="mt-auto flex items-end justify-between gap-3">
          {h.availableRooms !== undefined ? (
            <span className={cn('rounded-lg px-2.5 py-1 text-xs font-semibold', h.availableRooms <= 2 ? 'bg-warning-soft text-warning' : 'bg-success-soft text-success')}>
              {h.availableRooms} {h.propertyType === 'shortlet' ? 'unit' : 'room'}{h.availableRooms === 1 ? '' : 's'} left for your dates
            </span>
          ) : <span className="text-xs text-subtle">Add dates to see availability</span>}
          {h.minPrice != null && (
            <p className="text-right">
              <span className="block text-[11px] text-subtle">from</span>
              <span className="text-lg font-bold text-strong">{money(Number(h.minPrice), h.currency)}</span>
              <span className="text-sm text-muted"> / night</span>
              {nights ? <span className="block text-[11px] text-subtle">{money(Number(h.minPrice) * nights, h.currency)} for {nights} night{nights === 1 ? '' : 's'}</span> : null}
            </p>
          )}
        </div>
      </div>
    </article>
  )
}
