import { Link } from '@tanstack/react-router'
import { Bookmark, MapPin, Star } from 'lucide-react'
import type { Room } from '../lib/types'
import { layoutLabel } from '../lib/property-types'
import { cn, fmtDate, money } from '../lib/utils'
import { Img, Pill, RatingBadge, Stars } from './ui'

/** Vertical card — “The Malta hotel” tile from the concept. */
export function RoomCard({ room, linked = true, className }: { room: Room; linked?: boolean; className?: string }) {
  const body = (
    <>
      <div className="relative overflow-hidden rounded-[22px]">
        <Img src={room.image.replace('w=1200', 'w=700')} alt={room.name} className="aspect-[5/4] w-full transition duration-500 group-hover:scale-[1.04]" />
        <RatingBadge value={room.rating} className="absolute bottom-3 left-3" />
        {room.status === 'maintenance' && (
          <span className="absolute right-3 top-3 rounded-lg bg-black/70 px-2 py-1 text-[11px] font-medium text-white backdrop-blur">{room.reopensOn ? `Reopens ${fmtDate(room.reopensOn)}` : 'Maintenance'}</span>
        )}
      </div>
      <div className="flex items-end justify-between gap-3 px-2 pb-1 pt-4">
        <div className="min-w-0">
          <h3 className="truncate text-[17px] font-medium text-text">{room.name}</h3>
          <p className="mt-0.5 truncate text-xs text-subtle">{[room.bedrooms != null && room.roomNumber, layoutLabel(room), room.location].filter(Boolean).join(' · ')}</p>
          <p className="mt-2.5 text-lg font-bold text-primary">
            {money(room.price, room.currency ?? 'USD')} <span className="text-sm font-normal text-subtle">/night</span>
          </p>
        </div>
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent">
          <Bookmark className="size-4 fill-current" />
        </span>
      </div>
    </>
  )
  const cls = cn('group block rounded-[28px] bg-surface p-3 shadow-card transition hover:-translate-y-0.5 hover:shadow-soft', className)
  return linked ? (
    <Link to="/dashboard/rooms/$roomId" params={{ roomId: room.id }} className={cls}>{body}</Link>
  ) : (
    <div className={cls}>{body}</div>
  )
}

/** Horizontal card — “Popular Destination / Maldives” row. */
export function RoomRow({ room, action = 'Save', onAction }: { room: Room; action?: string; onAction?: () => void }) {
  return (
    <div className="flex gap-4 rounded-[24px] border border-border/80 bg-surface p-2.5">
      <Img src={room.image.replace('w=1200', 'w=300')} alt={room.name} className="size-24 shrink-0 rounded-2xl" />
      <div className="flex min-w-0 flex-1 flex-col justify-between py-1 pr-2">
        <div className="flex items-start justify-between gap-2">
          <h3 className="truncate text-lg font-medium text-text">{room.name}</h3>
          <span className="flex shrink-0 items-center gap-1 text-sm text-muted">
            <Star className="size-4 fill-warning text-warning" /> {room.rating.toFixed(1).replace('.', ',')}
          </span>
        </div>
        <p className="flex items-center gap-1.5 text-xs text-subtle">
          <MapPin className="size-3.5 text-accent" /> {room.location}
        </p>
        <div className="flex items-center justify-between">
          <p className="text-lg font-bold text-primary">{money(room.price, room.currency ?? 'USD')}<span className="text-sm font-normal text-subtle">/night</span></p>
          <Pill onClick={onAction}>{action}</Pill>
        </div>
      </div>
    </div>
  )
}

/** Floating info card overlapping the hero image — “Details” screen. */
export function RoomInfoCard({ room, className }: { room: Pick<Room, 'name' | 'location' | 'price' | 'currency' | 'rating'>; className?: string }) {
  return (
    <div className={cn('rounded-2xl bg-white/95 px-5 py-3.5 shadow-soft backdrop-blur', className)}>
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="truncate text-[15px] font-medium text-text sm:text-base">{room.name}</h3>
        <p className="shrink-0 text-base font-bold text-primary sm:text-lg">{money(room.price, room.currency ?? 'USD')} <span className="text-xs font-normal text-subtle">/night</span></p>
      </div>
      <div className="mt-1.5 flex items-center justify-between gap-3">
        <p className="flex items-center gap-1.5 truncate text-xs text-subtle"><MapPin className="size-3.5 shrink-0 text-accent" /> {room.location}</p>
        <Stars value={room.rating} className="shrink-0 text-xs" />
      </div>
    </div>
  )
}
