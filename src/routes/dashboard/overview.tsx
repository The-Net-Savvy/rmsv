import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowRight, BedDouble, CalendarDays, DoorOpen, KeyRound, LogIn, LogOut, Phone, Plus, TrendingUp, type LucideIcon } from 'lucide-react'
import { RoomRow } from '../../components/RoomCard'
import { EarningsChart } from '../../components/admin/EarningsChart'
import { LoadingSpinner } from '../../components/shared/LoadingSpinner'
import { earningsQuery } from '../../lib/team-queries'
import { Avatar, Button, Card, StatusBadge } from '../../components/ui'
import { BannerButtonInner, PageBanner, bannerButtonClass } from '../../components/PageBanner'
import { IMG } from '../../lib/seed'
import { useStaffAuth } from '../../lib/auth'
import { useStaffPermissions } from '../../lib/permissions'
import { bookingSearchQuery, deskOverviewQuery, roomsQuery } from '../../lib/queries'
import { confirmByLabel } from '../../components/admin/CallGuest'
import { useStatusChange } from '../../components/admin/StatusChange'
import type { BookingWithRelations, DeskOverview } from '../../lib/types'
import { addDays, cn, fmtRange, money, moneyTotals, parseISO, toISO, todayISO } from '../../lib/utils'
import { SetupPrompt } from '../../components/admin/SetupPrompt'
import { UnitBoard } from '../../components/admin/UnitBoard'
import { UnitPerformanceCard } from '../../components/admin/UnitPerformanceCard'
import { UpgradeCard } from '../../components/admin/UpgradeCard'

/** A shortlet's day is its units: the calendar comes first, then who arrives and leaves. */
export function OverviewPage() {
  return useStaffPermissions().shortlet ? <ShortletOverview /> : <HotelOverview />
}

function ShortletOverview() {
  const { user } = useStaffAuth()
  const can = useStaffPermissions()
  const { data: rooms } = useSuspenseQuery(roomsQuery())
  const { data: desk } = useSuspenseQuery(deskOverviewQuery())
  const units = rooms.filter((r) => r.isActive !== false)
  const bookable = units.filter((r) => r.status === 'available').length
  const tonight = desk.occupancy[0]?.rooms ?? 0
  const nights = desk.occupancy.reduce((s, d) => s + d.rooms, 0)
  const ahead = bookable ? Math.round((nights / (bookable * desk.occupancy.length)) * 100) : 0
  const to = todayISO()
  return (
    <div className="space-y-6">
      <SetupPrompt />
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-semibold text-primary">Good {greeting()}, {user?.name?.split(' ')[0] ?? 'there'}</p>
          <h1 className="mt-1 text-3xl font-bold tracking-tight text-strong">Your units today</h1>
          <p className="mt-1 text-muted">{desk.arrivals === 0 && desk.departures === 0 ? 'Nobody arrives or leaves today.' : `${desk.arrivals} arriving, ${desk.departures} leaving.`}</p>
        </div>
        <Link to="/dashboard/rooms" className="inline-flex h-11 items-center gap-2 rounded-full bg-primary px-5 text-sm font-semibold text-white hover:bg-primary-hover"><Plus className="size-4" /> New booking</Link>
      </header>
      <ToConfirm />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat icon={KeyRound} label="Occupied tonight" value={`${tonight} of ${bookable}`} hint={units.length > bookable ? `${units.length - bookable} under maintenance` : 'units'} tone="brand" />
        <Stat icon={LogIn} label="Arriving today" value={desk.arrivals} hint="hand over the keys" tone="mint" />
        <Stat icon={LogOut} label="Leaving today" value={desk.departures} hint="then clean the unit" tone="accent" />
        <Stat icon={CalendarDays} label="Next 14 nights" value={`${ahead}%`} hint="booked with you" tone="violet" />
      </div>
      <UnitBoard />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 xl:grid-cols-2">
        <Card className="p-6">
          <h2 className="text-lg font-semibold text-strong">Check-ins and check-outs</h2>
          <div className="mt-4 space-y-3">
            {desk.arrivals + desk.departures === 0 && <p className="rounded-2xl bg-surface-2 p-4 text-sm text-muted">Nothing to do today.</p>}
            {desk.arriving.map((b) => <DeskRow key={b.id} booking={b} kind="arrival" />)}
            {desk.departing.map((b) => <DeskRow key={b.id} booking={b} kind="departure" />)}
            {desk.arrivals + desk.departures > desk.arriving.length + desk.departing.length && (
              <Link to="/dashboard/bookings" className="flex items-center gap-1.5 text-sm font-medium text-accent">The rest are in Bookings <ArrowRight className="size-4" /></Link>
            )}
          </div>
        </Card>
        <RecentBookings desk={desk} />
      </div>
      {can.canSeeEarnings && (can.has('analytics')
        ? <UnitPerformanceCard from={toISO(addDays(new Date(), -29))} to={to} top={5} />
        : <UpgradeCard title="See how each unit is doing" text="Occupancy, average night and earnings, unit by unit." />)}
    </div>
  )
}

function HotelOverview() {
  const { user } = useStaffAuth()
  const can = useStaffPermissions()
  const { data: rooms } = useSuspenseQuery(roomsQuery())
  const { data: desk } = useSuspenseQuery(deskOverviewQuery())

  const bookable = rooms.filter((r) => r.status === 'available')
  const occupiedToday = desk.occupancy[0]?.rooms ?? 0
  const occupancy = bookable.length ? Math.round((occupiedToday / bookable.length) * 100) : 0

  const atDesk = desk.arrivals + desk.departures
  const forecast = desk.occupancy.map((d) => ({ ...d, pct: bookable.length ? d.rooms / bookable.length : 0 }))
  const topRooms = [...rooms].sort((a, b) => b.rating - a.rating || b.price - a.price).slice(0, 2)

  return (
    <div className="space-y-6">
      <SetupPrompt />
      <PageBanner
        image={IMG.santoriniBay}
        eyebrow={`Good ${greeting()}`}
        title="Welcome back,"
        accent={`${user?.name?.split(' ')[0] ?? 'there'}.`}
        subtitle={`${desk.inHouse} guests in house, ${desk.arrivals} arriving and ${desk.departures} departing today.${atDesk > 0 ? ' The desk is waiting for you below.' : ' A quiet day at the desk.'}`}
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
        <Stat icon={LogIn} label="Arrivals today" value={desk.arrivals} hint="awaiting check-in" tone="mint" />
        <Stat icon={DoorOpen} label="In house" value={desk.inHouse} hint={`${desk.departures} departing today`} tone="accent" />
        <Stat icon={TrendingUp} label="Revenue this month" value={moneyTotals(desk.month)} hint="by check-in date" tone="violet" />
      </div>

      <ToConfirm />

      {/* Earnings are for owners and managers (Stage 18.3). */}
      {can.canSeeEarnings && <RevenueCard />}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <Card className="p-6">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold text-strong">Occupancy forecast</h2>
            <span className="text-xs text-subtle">Next 14 days</span>
          </div>
          <div className="mt-6 flex h-44 items-end gap-1.5 sm:gap-2.5">
            {forecast.map(({ date: iso, pct }, i) => (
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
            {atDesk === 0 && (
              <p className="rounded-2xl bg-surface-2 p-4 text-sm text-muted">No arrivals or departures today. Enjoy the quiet.</p>
            )}
            {desk.arriving.map((b) => <DeskRow key={b.id} booking={b} kind="arrival" />)}
            {desk.departing.map((b) => <DeskRow key={b.id} booking={b} kind="departure" />)}
            {atDesk > desk.arriving.length + desk.departing.length && (
              <Link to="/dashboard/bookings" className="flex items-center gap-1.5 text-sm font-medium text-accent">
                {atDesk - desk.arriving.length - desk.departing.length} more in Bookings <ArrowRight className="size-4" />
              </Link>
            )}
          </div>
        </Card>
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <RecentBookings desk={desk} />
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

function RecentBookings({ desk }: { desk: DeskOverview }) {
  return (
    <Card className="p-6">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-strong">Recent bookings</h2>
        <Link to="/dashboard/bookings" className="flex items-center gap-1.5 text-sm font-medium text-accent">View all <ArrowRight className="size-4" /></Link>
      </div>
      {desk.recent.length === 0 && <p className="mt-4 rounded-2xl bg-surface-2 p-4 text-sm text-muted">No bookings yet.</p>}
      <ul className="mt-4 divide-y divide-border">
        {desk.recent.map((b) => (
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
  )
}

/** Guests who reserved to pay at the property and are waiting for a call; nothing when there are none. */
function ToConfirm() {
  const { data } = useQuery(bookingSearchQuery({ filter: 'to_confirm', page: 1, pageSize: 8 }))
  if (!data?.total) return null
  const first = data.items.map((b) => b.confirmBy).filter((d): d is string => !!d).sort()[0]
  return (
    <Link to="/dashboard/bookings" search={{ show: 'to_confirm' }} className="flex items-center gap-4 rounded-3xl border border-warning bg-warning-soft p-5 transition hover:-translate-y-0.5">
      <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-surface text-warning"><Phone className="size-5" /></span>
      <span className="min-w-0 flex-1">
        <span className="block font-semibold text-strong">{data.total} booking{data.total === 1 ? '' : 's'} to confirm</span>
        <span className="block text-sm text-text">Call the guest{data.total === 1 ? '' : 's'}, then confirm or release the room{data.total === 1 ? '' : 's'}.{first && <> Next one {confirmByLabel(first)}.</>}</span>
      </span>
      <ArrowRight className="size-5 shrink-0 text-text" />
    </Link>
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
  const change = useStatusChange(b)
  return (
    <div className="flex items-center gap-3 rounded-2xl border border-border/80 p-3">
      {change.modal}
      <Avatar name={b.guest.fullName} className="size-10 rounded-xl" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-text">{b.guest.fullName}</p>
        <p className="truncate text-xs text-subtle">{kind === 'arrival' ? 'Arriving' : 'Departing'} · {b.room.name}</p>
      </div>
      <Button
        size="sm"
        variant={kind === 'arrival' ? 'success' : 'outline'}
        loading={change.pending}
        onClick={() => change.open(kind === 'arrival' ? 'checked_in' : 'checked_out')}
      >
        {kind === 'arrival' ? <><LogIn className="size-4" /> Check in</> : <><LogOut className="size-4" /> Check out</>}
      </Button>
    </div>
  )
}
