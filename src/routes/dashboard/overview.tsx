import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowRight, BedDouble, DoorOpen, LogIn, LogOut, TrendingUp, type LucideIcon } from 'lucide-react'
import { RoomRow } from '../../components/RoomCard'
import { EarningsChart } from '../../components/admin/EarningsChart'
import { LoadingSpinner } from '../../components/shared/LoadingSpinner'
import { earningsQuery } from '../../lib/team-queries'
import { Avatar, Button, Card, StatusBadge } from '../../components/ui'
import { BannerButtonInner, PageBanner, bannerButtonClass } from '../../components/PageBanner'
import { IMG } from '../../lib/seed'
import { useStaffAuth } from '../../lib/auth'
import { useStaffPermissions } from '../../lib/permissions'
import { bookingsQuery, roomsQuery, useUpdateBookingStatus } from '../../lib/queries'
import type { BookingWithRelations } from '../../lib/types'
import { addDays, cn, fmtRange, money, moneyTotals, parseISO, toISO, todayISO } from '../../lib/utils'
import { toast } from '../../lib/toast'
import { SetupPrompt } from '../../components/admin/SetupPrompt'

const isActive = (b: BookingWithRelations) => b.status !== 'cancelled' && b.status !== 'checked_out'

export function OverviewPage() {
  const { user } = useStaffAuth()
  const can = useStaffPermissions()
  const { data: rooms } = useSuspenseQuery(roomsQuery())
  const { data: bookings } = useSuspenseQuery(bookingsQuery())
  const today = todayISO()

  const bookable = rooms.filter((r) => r.status === 'available')
  const occupiedOn = (iso: string) =>
    new Set(bookings.filter((b) => isActive(b) && b.checkIn <= iso && iso < b.checkOut).map((b) => b.roomId)).size
  const occupiedToday = occupiedOn(today)
  const occupancy = bookable.length ? Math.round((occupiedToday / bookable.length) * 100) : 0

  const arrivals = bookings.filter((b) => b.checkIn === today && (b.status === 'pending' || b.status === 'confirmed'))
  const departures = bookings.filter((b) => b.checkOut === today && b.status === 'checked_in')
  const inHouse = bookings.filter((b) => b.status === 'checked_in')

  const monthKey = today.slice(0, 7)
  const revenue = moneyTotals(bookings
    .filter((b) => b.status !== 'cancelled' && b.checkIn.startsWith(monthKey))
    .map((b) => ({ amount: Number(b.total), currency: b.currency })))

  const forecast = Array.from({ length: 14 }, (_, i) => {
    const iso = toISO(addDays(new Date(), i))
    return { iso, pct: bookable.length ? occupiedOn(iso) / bookable.length : 0 }
  })

  const recent = [...bookings].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 5)
  const topRooms = [...rooms].sort((a, b) => b.rating - a.rating || b.price - a.price).slice(0, 2)

  return (
    <div className="space-y-6">
      <SetupPrompt />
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
        <Stat icon={TrendingUp} label="Revenue this month" value={revenue} hint="by check-in date" tone="violet" />
      </div>

      {/* Earnings are for owners and managers (Stage 18.3). */}
      {can.canSeeEarnings && <RevenueCard />}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <Card className="p-6">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold text-strong">Occupancy forecast</h2>
            <span className="text-xs text-subtle">Next 14 days</span>
          </div>
          <div className="mt-6 flex h-44 items-end gap-1.5 sm:gap-2.5">
            {forecast.map(({ iso, pct }, i) => (
              <div key={iso} className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-2">
                <span className="text-[10px] font-semibold text-muted opacity-0 transition group-hover:opacity-100">{Math.round(pct * 100)}%</span>
                <div
                  className={cn('w-full rounded-lg transition-all', i === 0 ? 'bg-primary' : 'bg-primary-tint group-hover:bg-primary')}
                  style={{ height: `${Math.max(pct * 100, 4)}%` }}
                />
                <span className={cn('text-[10px]', i === 0 ? 'font-bold text-primary' : 'text-subtle')}>
                  {parseISO(iso).toLocaleDateString('en-US', { weekday: 'narrow' })}
                </span>
              </div>
            ))}
          </div>
        </Card>

        <Card className="p-6">
          <h2 className="text-lg font-semibold text-strong">Today at the desk</h2>
          <div className="mt-4 space-y-3">
            {arrivals.length === 0 && departures.length === 0 && (
              <p className="rounded-2xl bg-surface-2 p-4 text-sm text-muted">No arrivals or departures today. Enjoy the quiet.</p>
            )}
            {arrivals.map((b) => <DeskRow key={b.id} booking={b} kind="arrival" />)}
            {departures.map((b) => <DeskRow key={b.id} booking={b} kind="departure" />)}
          </div>
        </Card>
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <Card className="p-6">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold text-strong">Recent bookings</h2>
            <Link to="/dashboard/bookings" className="flex items-center gap-1.5 text-sm font-medium text-accent">View all <ArrowRight className="size-4" /></Link>
          </div>
          <ul className="mt-4 divide-y divide-border">
            {recent.map((b) => (
              <li key={b.id} className="flex items-center gap-3 py-3">
                <Avatar name={b.guest.fullName} className="size-10 rounded-xl" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-text">{b.guest.fullName}</p>
                  <p className="truncate text-xs text-subtle">{b.room.name} · {fmtRange(b.checkIn, b.checkOut)}</p>
                </div>
                <span className="hidden text-sm font-semibold text-text sm:block">{money(Number(b.total), b.currency ?? 'USD')}</span>
                <StatusBadge status={b.status} />
              </li>
            ))}
          </ul>
        </Card>
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold text-strong">Top rated</h2>
            <Link to="/dashboard/rooms" className="flex items-center gap-1.5 text-sm font-medium text-accent">View all <ArrowRight className="size-4" /></Link>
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

/** Last 30 days of booked value and money collected, from the same source as the Earnings page. */
function RevenueCard() {
  const to = todayISO()
  const from = toISO(addDays(new Date(), -29))
  const { data, error, isPending } = useQuery(earningsQuery({ from, to }))
  const totals = data?.totals[0]
  return (
    <Card className="p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-strong">Revenue</h2>
          <p className="text-xs text-subtle">Last 30 days, by confirmation date{data && data.totals.length > 1 ? ` · ${totals?.currency} shown, other currencies on Earnings` : ''}</p>
        </div>
        <Link to="/dashboard/earnings" className="flex items-center gap-1.5 text-sm font-medium text-accent">Earnings <ArrowRight className="size-4" /></Link>
      </div>
      {isPending ? (
        <div className="grid h-40 place-items-center"><LoadingSpinner /></div>
      ) : error ? (
        <p className="mt-4 rounded-2xl bg-danger-soft p-4 text-sm text-danger">Couldn't load revenue: {error.message}</p>
      ) : !totals ? (
        <p className="mt-4 rounded-2xl bg-surface-2 p-4 text-sm text-muted">No confirmed bookings in the last 30 days.</p>
      ) : (
        <>
          <dl className="mt-4 grid grid-cols-3 gap-3">
            {([['Booked', totals.booked], ['Collected', totals.net], ['To collect', totals.toCollect]] as const).map(([label, v]) => (
              <div key={label} className="rounded-2xl bg-surface-2 p-3">
                <dt className="text-xs text-muted">{label}</dt>
                <dd className="mt-1 truncate text-base font-semibold text-strong sm:text-lg">{money(v, totals.currency)}</dd>
              </div>
            ))}
          </dl>
          <div className="mt-4"><EarningsChart daily={data.daily} currency={totals.currency} from={from} to={to} /></div>
        </>
      )}
    </Card>
  )
}

function OccupancyRing({ pct, label }: { pct: number; label: string }) {
  const r = 52
  const c = 2 * Math.PI * r
  return (
    <div className="flex animate-rise items-center gap-4 self-start rounded-[28px] border border-white/20 bg-white/10 p-4 pr-6 text-white backdrop-blur-xl [animation-delay:.12s] md:self-end">
      <svg viewBox="0 0 120 120" className="size-24 -rotate-90 sm:size-28" aria-hidden>
        <circle cx="60" cy="60" r={r} fill="none" className="stroke-white/15" strokeWidth="12" />
        <circle
          cx="60" cy="60" r={r} fill="none" stroke="var(--color-highlight)" strokeWidth="12" strokeLinecap="round"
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
  brand: 'bg-primary-soft text-primary',
  mint: 'bg-success-soft text-success',
  accent: 'bg-accent-soft text-accent',
  violet: 'bg-chart-4/15 text-chart-4',
}
function Stat({ icon: Icon, label, value, hint, tone }: { icon: LucideIcon; label: string; value: string | number; hint: string; tone: keyof typeof TONES }) {
  return (
    <Card className="p-5">
      <span className={cn('grid size-11 place-items-center rounded-2xl', TONES[tone])}><Icon className="size-5" /></span>
      <p className="mt-4 text-2xl font-bold tracking-tight text-strong sm:text-[28px]">{value}</p>
      <p className="mt-1 text-sm font-medium text-muted">{label}</p>
      <p className="text-xs text-subtle">{hint}</p>
    </Card>
  )
}

function DeskRow({ booking: b, kind }: { booking: BookingWithRelations; kind: 'arrival' | 'departure' }) {
  const update = useUpdateBookingStatus()
  return (
    <div className="flex items-center gap-3 rounded-2xl border border-border/80 p-3">
      <Avatar name={b.guest.fullName} className="size-10 rounded-xl" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-text">{b.guest.fullName}</p>
        <p className="truncate text-xs text-subtle">{kind === 'arrival' ? 'Arriving' : 'Departing'} · {b.room.name}</p>
      </div>
      <Button
        size="sm"
        variant={kind === 'arrival' ? 'success' : 'outline'}
        loading={update.isPending}
        onClick={() => update.mutate({ id: b.id, status: kind === 'arrival' ? 'checked_in' : 'checked_out' }, {
          onSuccess: () => toast.success(`${b.guest.fullName} ${kind === 'arrival' ? 'checked in' : 'checked out'}`, { description: b.room.name }),
          onError: (err) => toast.fromError(err, kind === 'arrival' ? 'Check-in failed' : 'Check-out failed'),
        })}
      >
        {kind === 'arrival' ? <><LogIn className="size-4" /> Check in</> : <><LogOut className="size-4" /> Check out</>}
      </Button>
    </div>
  )
}
