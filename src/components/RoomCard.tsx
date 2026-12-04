import { Link } from '@tanstack/react-router'
import { Bookmark, MapPin, Star } from 'lucide-react'
import type { Room } from '../lib/types'
import { cn, money } from '../lib/utils'
import { Img, Pill, RatingBadge, Stars } from './ui'

/** Vertical card — “The Malta hotel” tile from the concept. */
export function RoomCard({ room, linked = true, className }: { room: Room; linked?: boolean; className?: string }) {
  const body = (
    <>
      <div className="relative overflow-hidden rounded-[22px]">
        <Img src={room.image.replace('w=1200', 'w=700')} alt={room.name} className="aspect-[5/4] w-full transition duration-500 group-hover:scale-[1.04]" />
        <RatingBadge value={room.rating} className="absolute bottom-3 left-3" />
        {room.status === 'maintenance' && (
          <span className="absolute right-3 top-3 rounded-lg bg-slate-950/70 px-2 py-1 text-[11px] font-medium text-white backdrop-blur">Maintenance</span>
        )}
      </div>
      <div className="flex items-end justify-between gap-3 px-2 pb-1 pt-4">
        <div className="min-w-0">
          <h3 className="truncate text-[17px] font-medium text-slate-800">{room.name}</h3>
          <p className="mt-0.5 truncate text-xs text-slate-400">{room.location}</p>
          <p className="mt-2.5 text-lg font-bold text-brand-500">
            {money(room.price)} <span className="text-sm font-normal text-slate-400">/night</span>
          </p>
        </div>
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent-50 text-accent-500">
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
    <div className="flex gap-4 rounded-[24px] border border-slate-200/80 bg-surface p-2.5">
      <Img src={room.image.replace('w=1200', 'w=300')} alt={room.name} className="size-24 shrink-0 rounded-2xl" />
      <div className="flex min-w-0 flex-1 flex-col justify-between py-1 pr-2">
        <div className="flex items-start justify-between gap-2">
          <h3 className="truncate text-lg font-medium text-slate-800">{room.name}</h3>
          <span className="flex shrink-0 items-center gap-1 text-sm text-slate-500">
            <Star className="size-4 fill-amber-400 text-amber-400" /> {room.rating.toFixed(1).replace('.', ',')}
          </span>
        </div>
        <p className="flex items-center gap-1.5 text-xs text-slate-400">
          <MapPin className="size-3.5 text-accent-500" /> {room.location}
        </p>
        <div className="flex items-center justify-between">
          <p className="text-lg font-bold text-brand-500">{money(room.price)}<span className="text-sm font-normal text-slate-400">/night</span></p>
          <Pill onClick={onAction}>{action}</Pill>
        </div>
      </div>
    </div>
  )
}

/** Floating info card overlapping the hero image — “Details” screen. */
export function RoomInfoCard({ room, className }: { room: Pick<Room, 'name' | 'location' | 'price' | 'rating'>; className?: string }) {
  return (
    <div className={cn('rounded-2xl bg-white/95 px-5 py-3.5 shadow-soft backdrop-blur', className)}>
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="truncate text-[15px] font-medium text-slate-800 sm:text-base">{room.name}</h3>
        <p className="shrink-0 text-base font-bold text-brand-500 sm:text-lg">{money(room.price)} <span className="text-xs font-normal text-slate-400">/night</span></p>
      </div>
      <div className="mt-1.5 flex items-center justify-between gap-3">
        <p className="flex items-center gap-1.5 truncate text-xs text-slate-400"><MapPin className="size-3.5 shrink-0 text-accent-500" /> {room.location}</p>
        <Stars value={room.rating} className="shrink-0 text-xs" />
      </div>
    </div>
  )
}
