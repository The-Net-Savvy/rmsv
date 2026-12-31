import { Link } from '@tanstack/react-router'
import { BedDouble, Check, DoorOpen, MapPin, Maximize2, Plus, Rows3, Star, Users } from 'lucide-react'
import { Img, Modal } from '../ui'
import { ImageSlider } from '../shared'
import { useCompare } from '../../lib/compare'
import { site } from '../../lib/tenant'
import type { StaySearch } from '../../lib/search'
import type { PublicRoomType, Stay } from '../../lib/types'
import { layoutLabel } from '../../lib/property-types'
import { cn, money, nightsBetween } from '../../lib/utils'

export const sleeps = (t: Pick<PublicRoomType, 'maxAdults' | 'maxChildren'>) =>
  `Sleeps ${t.maxAdults} adult${t.maxAdults === 1 ? '' : 's'}${t.maxChildren ? ` + ${t.maxChildren} child${t.maxChildren === 1 ? '' : 'ren'}` : ''}`

/** "3 rooms available for your stay" / "Sold out for your dates" / "Too small for your party" / no dates. */
export function AvailabilityBadge({ type, stay, className }: { type: PublicRoomType; stay: Stay | null; className?: string }) {
  let tone = 'bg-surface-3 text-muted'
  let text = 'Add dates to see availability'
  if (stay && type.availableRooms !== undefined) {
    if (type.fitsParty === false) { tone = 'bg-warning-soft text-warning'; text = `Too small for ${Math.ceil(stay.adults / stay.rooms)} adults${stay.children ? ' and children' : ''} per room` }
    else if (type.availableRooms === 0) { tone = 'bg-danger-soft text-danger'; text = 'Sold out for your dates' }
    else if (type.availableRooms < stay.rooms) { tone = 'bg-warning-soft text-warning'; text = `Only ${type.availableRooms} room${type.availableRooms === 1 ? '' : 's'} left, you need ${stay.rooms}` }
    else { tone = 'bg-success-soft text-success'; text = `${type.availableRooms} room${type.availableRooms === 1 ? '' : 's'} available for your stay` }
  }
  return <span className={cn('inline-flex rounded-lg px-2.5 py-1 text-xs font-semibold', tone, className)}>{text}</span>
}

export function CompareToggle({ type, className }: { type: Pick<PublicRoomType, 'id' | 'name'>; className?: string }) {
  const { has, toggle } = useCompare()
  const on = has(type.id)
  if (!site.hotelPages) return null // comparing belongs to the guest's hotel pages (single and property sites)
  return (
    <button type="button" aria-pressed={on} onClick={() => toggle(type.id, type.name)}
      className={cn('inline-flex h-9 items-center gap-1.5 rounded-xl border px-3 text-sm font-medium transition',
        on ? 'border-primary bg-primary-soft text-primary' : 'border-border text-muted hover:border-border-strong hover:text-strong', className)}>
      {on ? <Check className="size-4" /> : <Plus className="size-4" />} {on ? 'Comparing' : 'Compare'}
    </button>
  )
}

/**
 * A room's stars: the average of its approved reviews, or 5.0 marked "New" until the first review is approved
 * (so a guest can tell a fresh room from a reviewed one).
 */
export function RoomRating({ type, className, light }: { type: Pick<PublicRoomType, 'rating' | 'reviewCount'>; className?: string; light?: boolean }) {
  const count = type.reviewCount ?? 0
  const rated = type.rating != null && count > 0
  return (
    <span className={cn('inline-flex items-center gap-1 text-sm', light ? 'text-white' : 'text-text', className)}
      aria-label={rated ? `Rated ${Number(type.rating).toFixed(1)} out of 5 from ${count} review${count === 1 ? '' : 's'}` : 'New room, no reviews yet'}>
      <Star className="size-4 fill-current text-warning" />
      <span className="font-semibold">{rated ? Number(type.rating).toFixed(1) : '5.0'}</span>
      <span className={light ? 'text-white/80' : 'text-muted'}>{rated ? `(${count})` : '· New'}</span>
    </span>
  )
}

export function RoomTypeCard({ type, currency, stay, search, onQuickLook, city }: {
  type: PublicRoomType; currency: string; stay: Stay | null; search: StaySearch; onQuickLook: () => void; city?: string | null
}) {
  const nights = stay ? nightsBetween(stay.checkIn, stay.checkOut) : 0
  return (
    <article className="grid gap-4 rounded-[28px] bg-surface p-3 shadow-card sm:grid-cols-[240px_minmax(0,1fr)]">
      <button type="button" onClick={onQuickLook} className="group relative overflow-hidden rounded-[22px]" aria-label={`Quick look at ${type.name}`}>
        <Img src={(type.images[0] ?? '').replace('w=1200', 'w=600')} alt={type.name} className="aspect-[4/3] size-full transition duration-500 group-hover:scale-105" />
        {type.images.length > 1 && <span className="absolute bottom-2 right-2 rounded-lg bg-black/70 px-2 py-0.5 text-[11px] text-white">{type.images.length} photos</span>}
      </button>
      <div className="flex min-w-0 flex-col gap-3 p-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-lg font-semibold text-strong">{type.name}</h3>
            <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
              <RoomRating type={type} />
              {city && <span className="inline-flex items-center gap-1 text-sm text-muted"><MapPin className="size-3.5" />{city}</span>}
            </p>
          </div>
          <AvailabilityBadge type={type} stay={stay} />
        </div>
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted">
          <span className="inline-flex items-center gap-1.5"><Users className="size-4" /> {sleeps(type)}</span>
          {layoutLabel(type) && <span className="inline-flex items-center gap-1.5"><DoorOpen className="size-4" /> {layoutLabel(type)}</span>}
          {type.beds && <span className="inline-flex items-center gap-1.5"><BedDouble className="size-4" /> {type.beds}</span>}
          {type.sizeSqm && <span className="inline-flex items-center gap-1.5"><Maximize2 className="size-4" /> {type.sizeSqm} m²</span>}
        </p>
        {type.amenities.length > 0 && (
          <p className="flex flex-wrap gap-1.5">{type.amenities.slice(0, 5).map((a) => <span key={a.code} className="rounded-lg bg-surface-2 px-2 py-0.5 text-xs text-muted">{a.name}</span>)}</p>
        )}
        <div className="mt-auto flex flex-wrap items-end justify-between gap-3">
          <p>
            <span className="text-xl font-bold text-strong">{money(Number(type.basePrice), currency)}</span><span className="text-sm text-muted"> / night</span>
            {stay && <span className="block text-xs text-subtle">{money(Number(type.basePrice) * nights * stay.rooms, currency)} for {nights} night{nights === 1 ? '' : 's'}{stay.rooms > 1 ? ` × ${stay.rooms} rooms` : ''}, before taxes</span>}
          </p>
          <div className="flex flex-wrap gap-2">
            <CompareToggle type={type} />
            <Link to="/rooms/$roomTypeId" params={{ roomTypeId: type.id }} search={search}
              className="inline-flex h-9 items-center rounded-xl bg-primary px-4 text-sm font-semibold text-white hover:bg-primary-hover">View room</Link>
          </div>
        </div>
      </div>
    </article>
  )
}

/** Quick look without leaving the hotel page. */
export function RoomDetailModal({ type, currency, stay, search, onClose }: { type: PublicRoomType | null; currency: string; stay: Stay | null; search: StaySearch; onClose: () => void }) {
  return (
    <Modal open={!!type} onClose={onClose} title={type?.name ?? 'Room'}>
      {type && (
        <div className="space-y-4">
          <ImageSlider images={type.images} alt={type.name} />
          <AvailabilityBadge type={type} stay={stay} />
          {type.description && <p className="text-sm leading-relaxed text-muted">{type.description}</p>}
          <ul className="grid grid-cols-2 gap-2 text-sm text-text">
            <li className="flex items-center gap-2"><Users className="size-4 text-primary" /> {sleeps(type)}</li>
            {layoutLabel(type) && <li className="flex items-center gap-2"><DoorOpen className="size-4 text-primary" /> {layoutLabel(type)}</li>}
            {type.beds && <li className="flex items-center gap-2"><BedDouble className="size-4 text-primary" /> {type.beds}</li>}
            {type.sizeSqm && <li className="flex items-center gap-2"><Maximize2 className="size-4 text-primary" /> {type.sizeSqm} m²</li>}
            {type.amenities.map((a) => <li key={a.code} className="flex items-center gap-2"><Check className="size-4 text-success" /> {a.name}</li>)}
          </ul>
          <div className="flex items-center justify-between gap-3 border-t border-border pt-4">
            <p><span className="text-xl font-bold text-strong">{money(Number(type.basePrice), currency)}</span><span className="text-sm text-muted"> / night</span></p>
            <div className="flex gap-2">
              <CompareToggle type={type} />
              <Link to="/rooms/$roomTypeId" params={{ roomTypeId: type.id }} search={search}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-primary px-4 text-sm font-semibold text-white hover:bg-primary-hover">
                <Rows3 className="size-4" /> Full details
              </Link>
            </div>
          </div>
        </div>
      )}
    </Modal>
  )
}
