import { useSuspenseQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowRight, BedDouble, DoorOpen, LogIn, LogOut, TrendingUp, type LucideIcon } from 'lucide-react'
import { RoomRow } from '../../components/RoomCard'
import { Avatar, Button, Card, StatusBadge } from '../../components/ui'
import { BannerButtonInner, PageBanner, bannerButtonClass } from '../../components/PageBanner'
import { IMG } from '../../lib/seed'
import { useAuth } from '../../lib/auth'
import { bookingsQuery, roomsQuery, useUpdateBookingStatus } from '../../lib/queries'
import type { BookingWithRelations } from '../../lib/types'
import { addDays, cn, fmtRange, money, parseISO, toISO, todayISO } from '../../lib/utils'

const isActive = (b: BookingWithRelations) => b.status !== 'cancelled' && b.status !== 'checked_out'

export function OverviewPage() {
  const { user } = useAuth()
  const { data: rooms } = useSuspenseQuery(roomsQuery())
  const { data: bookings } = useSuspenseQuery(bookingsQuery())
  const today = todayISO()

  const bookable = rooms.filter((r) => r.status === 'available')
  const occupiedOn = (iso: string) =>
    new Set(bookings.filter((b) => isActive(b) && b.check_in <= iso && iso < b.check_out).map((b) => b.room_id)).size
  const occupiedToday = occupiedOn(today)
  const occupancy = bookable.length ? Math.round((occupiedToday / bookable.length) * 100) : 0

  const arrivals = bookings.filter((b) => b.check_in === today && (b.status === 'pending' || b.status === 'confirmed'))
  const departures = bookings.filter((b) => b.check_out === today && b.status === 'checked_in')
  const inHouse = bookings.filter((b) => b.status === 'checked_in')

  const monthKey = today.slice(0, 7)
  const revenue = bookings
    .filter((b) => b.status !== 'cancelled' && b.check_in.startsWith(monthKey))
    .reduce((s, b) => s + Number(b.total), 0)

  const forecast = Array.from({ length: 14 }, (_, i) => {
    const iso = toISO(addDays(new Date(), i))
    return { iso, pct: bookable.length ? occupiedOn(iso) / bookable.length : 0 }
  })

  const recent = [...bookings].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 5)
  const topRooms = [...rooms].sort((a, b) => b.rating - a.rating || b.price - a.price).slice(0, 2)

  return (
    <div className="space-y-6">
      <PageBanner
        image={IMG.santoriniBay}
        eyebrow={`Good ${greeting()}`}
        title="Welcome back,"
        accent={`${user?.name?.split(' ')[0] ?? 'there'}.`}
        subtitle={`${inHouse.length} guests in house, ${arrivals.length} arriving and ${departures.length} departing today.${arrivals.length + departures.length > 0 ? ' The desk is waiting for you below.' : ' A quiet day at the desk.'}`}
        action={
          <Link to="/dashboard/rooms" className={bannerButtonClass}>
            <BannerButtonInner><span className="hidden sm:inline">New booking</span><span className="sm:hidden">Book</span></BannerButtonInner>
          </Link>
        }
        aside={<OccupancyRing pct={occupancy} label={`${occupiedToday} of ${bookable.length} rooms`} />}
        overlap
      />

      <div className="relative z-10 -mt-20 grid grid-cols-2 gap-3 px-2 sm:gap-4 sm:px-5 lg:grid-cols-4">
        <Stat icon={BedDouble} label="Occupancy today" value={`${occupancy}%`} hint={`${occupiedToday} of ${bookable.length} rooms`} tone="brand" />
        <Stat icon={LogIn} label="Arrivals today" value={arrivals.length} hint="awaiting check-in" tone="mint" />
        <Stat icon={DoorOpen} label="In house" value={inHouse.length} hint={`${departures.length} departing today`} tone="accent" />
        <Stat icon={TrendingUp} label="Revenue this month" value={money(revenue)} hint="by check-in date" tone="violet" />
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <Card className="p-6">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold text-slate-900">Occupancy forecast</h2>
            <span className="text-xs text-slate-400">Next 14 days</span>
          </div>
          <div className="mt-6 flex h-44 items-end gap-1.5 sm:gap-2.5">
            {forecast.map(({ iso, pct }, i) => (
              <div key={iso} className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-2">
                <span className="text-[10px] font-semibold text-slate-500 opacity-0 transition group-hover:opacity-100">{Math.round(pct * 100)}%</span>
                <div
                  className={cn('w-full rounded-lg transition-all', i === 0 ? 'bg-brand-500' : 'bg-brand-200 group-hover:bg-brand-400')}
                  style={{ height: `${Math.max(pct * 100, 4)}%` }}
                />
                <span className={cn('text-[10px]', i === 0 ? 'font-bold text-brand-500' : 'text-slate-400')}>
                  {parseISO(iso).toLocaleDateString('en-US', { weekday: 'narrow' })}
                </span>
              </div>
            ))}
          </div>
        </Card>

        <Card className="p-6">
          <h2 className="text-lg font-semibold text-slate-900">Today at the desk</h2>
          <div className="mt-4 space-y-3">
            {arrivals.length === 0 && departures.length === 0 && (
              <p className="rounded-2xl bg-slate-50 p-4 text-sm text-slate-500">No arrivals or departures today. Enjoy the quiet.</p>
            )}
            {arrivals.map((b) => <DeskRow key={b.id} booking={b} kind="arrival" />)}
            {departures.map((b) => <DeskRow key={b.id} booking={b} kind="departure" />)}
          </div>
        </Card>
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <Card className="p-6">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold text-slate-900">Recent bookings</h2>
            <Link to="/dashboard/bookings" className="flex items-center gap-1.5 text-sm font-medium text-accent-500">View all <ArrowRight className="size-4" /></Link>
          </div>
          <ul className="mt-4 divide-y divide-slate-100">
            {recent.map((b) => (
              <li key={b.id} className="flex items-center gap-3 py-3">
                <Avatar name={b.guest.full_name} className="size-10 rounded-xl" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-slate-800">{b.guest.full_name}</p>
                  <p className="truncate text-xs text-slate-400">{b.room.name} · {fmtRange(b.check_in, b.check_out)}</p>
                </div>
                <span className="hidden text-sm font-semibold text-slate-700 sm:block">{money(Number(b.total))}</span>
                <StatusBadge status={b.status} />
              </li>
            ))}
          </ul>
        </Card>
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold text-slate-900">Top rated</h2>
            <Link to="/dashboard/rooms" className="flex items-center gap-1.5 text-sm font-medium text-accent-500">View all <ArrowRight className="size-4" /></Link>
          </div>
          {topRooms.map((r) => (
            <Link key={r.id} to="/dashboard/rooms/$roomId" params={{ roomId: r.id }} className="block transition hover:-translate-y-0.5">
              <RoomRow room={r} action="Book" />
            </Link>
          ))}
        </div>
      </div>
    </div>
  )
}

function OccupancyRing({ pct, label }: { pct: number; label: string }) {
  const r = 52
  const c = 2 * Math.PI * r
  return (
    <div className="flex animate-rise items-center gap-4 self-start rounded-[28px] border border-white/20 bg-white/10 p-4 pr-6 text-white backdrop-blur-xl [animation-delay:.12s] md:self-end">
      <svg viewBox="0 0 120 120" className="size-24 -rotate-90 sm:size-28" aria-hidden>
        <circle cx="60" cy="60" r={r} fill="none" stroke="rgb(255 255 255 / 0.15)" strokeWidth="12" />
        <circle
          cx="60" cy="60" r={r} fill="none" stroke="var(--color-lime-glow)" strokeWidth="12" strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c * (1 - pct / 100)} className="transition-[stroke-dashoffset] duration-1000"
        />
      </svg>
      <div>
        <p className="text-4xl font-extrabold tracking-tight sm:text-5xl">{pct}%</p>
        <p className="mt-1 text-xs font-medium uppercase tracking-wider text-white/60">Occupied tonight</p>
        <p className="text-sm text-white/80">{label}</p>
      </div>
    </div>
  )
}

function greeting() {
  const h = new Date().getHours()
  return h < 12 ? 'morning' : h < 18 ? 'afternoon' : 'evening'
}

const TONES = {
  brand: 'bg-brand-50 text-brand-500',
  mint: 'bg-emerald-50 text-mint-500',
  accent: 'bg-accent-50 text-accent-500',
  violet: 'bg-violet-50 text-violet-500',
}
function Stat({ icon: Icon, label, value, hint, tone }: { icon: LucideIcon; label: string; value: string | number; hint: string; tone: keyof typeof TONES }) {
  return (
    <Card className="p-5">
      <span className={cn('grid size-11 place-items-center rounded-2xl', TONES[tone])}><Icon className="size-5" /></span>
      <p className="mt-4 text-2xl font-bold tracking-tight text-slate-900 sm:text-[28px]">{value}</p>
      <p className="mt-1 text-sm font-medium text-slate-600">{label}</p>
      <p className="text-xs text-slate-400">{hint}</p>
    </Card>
  )
}

function DeskRow({ booking: b, kind }: { booking: BookingWithRelations; kind: 'arrival' | 'departure' }) {
  const update = useUpdateBookingStatus()
  return (
    <div className="flex items-center gap-3 rounded-2xl border border-slate-200/80 p-3">
      <Avatar name={b.guest.full_name} className="size-10 rounded-xl" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-slate-800">{b.guest.full_name}</p>
        <p className="truncate text-xs text-slate-400">{kind === 'arrival' ? 'Arriving' : 'Departing'} · {b.room.name}</p>
      </div>
      <Button
        size="sm"
        variant={kind === 'arrival' ? 'success' : 'outline'}
        loading={update.isPending}
        onClick={() => update.mutate({ id: b.id, status: kind === 'arrival' ? 'checked_in' : 'checked_out' })}
      >
        {kind === 'arrival' ? <><LogIn className="size-4" /> Check in</> : <><LogOut className="size-4" /> Check out</>}
      </Button>
    </div>
  )
}
