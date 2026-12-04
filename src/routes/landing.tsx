import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import {
  ArrowRight, BedDouble, Bell, Bookmark, CalendarDays, ChartNoAxesColumn, CircleUser, Compass, Ellipsis,
  MapPin, Search, ShieldCheck, Star, Users,
} from 'lucide-react'
import { RoomCard, RoomRow } from '../components/RoomCard'
import { Avatar, Img, Logo, Pill, TierBadge, ThemeToggle } from '../components/ui'
import { IMG, seedRooms } from '../lib/seed'
import { CATEGORIES, type RoomCategory } from '../lib/types'
import { addDays, cn, fmtDate, money, toISO } from '../lib/utils'

export function LandingPage() {
  return (
    <div className="overflow-x-hidden">
      <Nav />
      <Hero />
      <Showcase />
      <Features />
      <Destinations />
      <Cta />
      <Footer />
    </div>
  )
}

function Nav() {
  return (
    <header className="sticky top-0 z-40 border-b border-white/60 bg-canvas/80 dark:border-slate-200/50 backdrop-blur-xl">
      <div className="mx-auto flex h-18 max-w-7xl items-center justify-between px-4 py-3 sm:px-6">
        <Link to="/"><Logo /></Link>
        <nav className="hidden items-center gap-8 text-sm font-medium text-slate-500 md:flex">
          <a href="#rooms" className="hover:text-slate-900">Rooms</a>
          <a href="#features" className="hover:text-slate-900">Features</a>
          <a href="#destinations" className="hover:text-slate-900">Destinations</a>
        </nav>
        <div className="flex items-center gap-2">
          <ThemeToggle className="border-transparent bg-transparent hover:bg-surface" />
          <Link to="/login" className="hidden rounded-2xl px-4 py-2.5 text-sm font-semibold text-slate-600 hover:bg-surface sm:block">Sign in</Link>
          <Link to="/login" className="inline-flex items-center gap-2 rounded-2xl bg-brand-500 px-4 py-2.5 text-sm font-semibold text-white shadow-[0_10px_24px_-12px_var(--color-brand-500)] transition hover:bg-brand-600">
            Try the demo <ArrowRight className="size-4" />
          </Link>
        </div>
      </div>
    </header>
  )
}

function Hero() {
  const suite = seedRooms[0]!
  const day = (n: number) => fmtDate(toISO(addDays(new Date(), n)), { weekday: 'short', month: 'short', day: 'numeric' })
  return (
    <section className="px-3 pt-3 sm:px-4">
      <div className="relative isolate overflow-hidden rounded-[32px] bg-slate-950 sm:rounded-[44px]">
        {/* Photo + overlays */}
        <Img src={IMG.santorini} alt="Whitewashed Santorini hotels at dusk" className="animate-kenburns absolute inset-0 -z-10 size-full" />
        <div className="absolute inset-0 -z-10 bg-gradient-to-r from-slate-950/85 via-slate-950/45 to-slate-950/5" />
        <div className="absolute inset-0 -z-10 bg-gradient-to-t from-slate-950/70 via-transparent to-slate-950/30" />

        <div className="mx-auto flex min-h-[640px] max-w-7xl flex-col px-5 pb-36 pt-6 sm:px-10 lg:min-h-[min(860px,calc(100vh-96px))] lg:pb-40">
          {/* top row */}
          <div className="flex items-center justify-between gap-3">
            <span className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/10 px-4 py-2 text-xs font-medium text-white backdrop-blur-md sm:text-sm">
              <span className="relative flex size-2">
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-lime-glow opacity-75" />
                <span className="relative inline-flex size-2 rounded-full bg-lime-glow" />
              </span>
              Live availability · 3 rooms open tonight
            </span>
            <a href="#rooms" aria-label="Browse rooms" className="grid size-11 shrink-0 place-items-center rounded-full bg-surface text-slate-900 shadow-lg transition hover:scale-105">
              <Ellipsis className="size-5" />
            </a>
          </div>

          {/* headline block */}
          <div className="mt-auto grid items-end gap-10 pt-16 lg:grid-cols-[minmax(0,1fr)_340px]">
            <div className="animate-rise">
              <p className="flex items-center gap-3 text-xs font-bold uppercase tracking-[0.28em] text-lime-glow sm:text-sm">
                <span className="h-px w-10 bg-lime-glow/70" /> Valletta · Oia · Malé
              </p>
              <h1 className="mt-5 text-[clamp(3rem,8.4vw,7.6rem)] font-extrabold leading-[0.9] tracking-[-0.045em] text-white">
                Every stay,
                <br />
                <span className="inline-flex items-center gap-[0.2em]">
                  <Img src={IMG.maldives.replace('w=1200', 'w=500')} alt="" className="hidden h-[0.72em] w-[1.6em] rounded-full ring-4 ring-white/25 sm:inline-block" />
                  <span>beautifully</span>
                </span>
                <br />
                <span className="text-lime-glow">run.</span>
              </h1>
              <p className="mt-7 max-w-lg text-base leading-relaxed text-white/75 sm:text-lg">
                Rooms, availability, bookings and guests in one calm workspace — built for boutique hotels that care how things feel.
              </p>
              <div className="mt-8 flex flex-wrap items-center gap-3">
                <Link to="/login" className="group inline-flex h-14 items-center gap-3 rounded-full bg-lime-glow pl-7 pr-2 font-bold text-slate-950 transition hover:brightness-105">
                  Open the demo
                  <span className="grid size-10 place-items-center rounded-full bg-slate-950 text-lime-glow transition group-hover:translate-x-0.5">
                    <ArrowRight className="size-5" />
                  </span>
                </Link>
                <a href="#features" className="inline-flex h-14 items-center rounded-full border border-white/25 bg-white/10 px-7 font-semibold text-white backdrop-blur-md transition hover:bg-white/20">
                  See features
                </a>
              </div>
              <ul className="mt-8 flex flex-wrap gap-2">
                {[`${seedRooms.length} signature rooms`, '4,9 guest rating', 'Open year-round'].map((t) => (
                  <li key={t} className="rounded-full border border-white/15 bg-white/10 px-4 py-2 text-xs font-medium text-white/90 backdrop-blur-md sm:text-sm">{t}</li>
                ))}
              </ul>
            </div>

            {/* floating product card */}
            <div className="hidden animate-rise rounded-[28px] border border-white/20 bg-white/10 p-4 text-white shadow-2xl backdrop-blur-xl [animation-delay:.15s] lg:block">
              <div className="flex items-center justify-between">
                <p className="text-sm font-medium text-white/70">Tonight</p>
                <span className="rounded-full bg-lime-glow px-2.5 py-1 text-[11px] font-bold text-slate-950">87% full</span>
              </div>
              <div className="mt-3 overflow-hidden rounded-2xl">
                <Img src={IMG.santoriniDome.replace('w=1200', 'w=700')} alt="" className="aspect-[16/10] w-full" />
              </div>
              <div className="mt-4 flex items-baseline justify-between gap-2">
                <p className="truncate font-semibold">{suite.name}</p>
                <p className="shrink-0 font-bold">{money(suite.price)}<span className="text-xs font-normal text-white/60"> /night</span></p>
              </div>
              <p className="mt-1 flex items-center gap-1.5 text-xs text-white/60">
                <MapPin className="size-3.5 text-accent-500" /> {suite.location}
                <Star className="ml-auto size-3.5 fill-amber-400 text-amber-400" /> 4,9
              </p>
              <div className="mt-4 flex items-center gap-3 rounded-2xl bg-surface p-2.5 text-slate-800">
                <div className="flex -space-x-2">
                  {['Amara Okafor', 'Luca Bianchi', 'Sofia Marín'].map((n) => (
                    <Avatar key={n} name={n} className="size-8 rounded-full text-[10px] ring-2 ring-surface" />
                  ))}
                </div>
                <p className="flex-1 text-xs leading-tight text-slate-500"><span className="font-semibold text-slate-800">3 arrivals</span><br />before 4 pm</p>
                <span className="grid size-9 place-items-center rounded-xl bg-mint-500 text-white"><ArrowRight className="size-4" /></span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* availability bar overlapping the banner */}
      <div className="relative z-10 mx-auto -mt-20 max-w-5xl px-2 sm:-mt-14 sm:px-6">
        <div className="grid grid-cols-2 gap-1 rounded-[28px] bg-surface p-2 shadow-soft md:grid-cols-[1.3fr_1fr_1fr_0.8fr_auto]">
          {[
            { icon: MapPin, label: 'Property', value: 'All destinations' },
            { icon: CalendarDays, label: 'Check in', value: day(2) },
            { icon: CalendarDays, label: 'Check out', value: day(5) },
            { icon: Users, label: 'Guests', value: '2 adults' },
          ].map(({ icon: Icon, label, value }) => (
            <Link key={label} to="/login" className="flex items-center gap-3 rounded-2xl px-4 py-3 transition hover:bg-slate-50">
              <span className="hidden size-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-500 sm:grid"><Icon className="size-4" /></span>
              <span className="min-w-0">
                <span className="block text-[11px] font-medium uppercase tracking-wider text-slate-400">{label}</span>
                <span className="block truncate text-sm font-semibold text-slate-800">{value}</span>
              </span>
            </Link>
          ))}
          <Link to="/login" className="col-span-2 inline-flex h-14 items-center justify-center gap-2 rounded-[20px] bg-brand-500 px-7 font-semibold text-white transition hover:bg-brand-600 md:col-span-1 md:h-auto">
            <Search className="size-4" /> Check availability
          </Link>
        </div>
      </div>
    </section>
  )
}

function Showcase() {
  const [cat, setCat] = useState<RoomCategory | 'all'>('all')
  const rooms = seedRooms.filter((r) => cat === 'all' || r.category === cat)
  return (
    <section id="rooms" className="mx-auto max-w-7xl scroll-mt-24 px-4 pt-20 sm:px-6">
      <div className="flex items-end justify-between">
        <div>
          <p className="text-sm font-semibold text-accent-500">Room inventory</p>
          <h2 className="mt-2 text-3xl font-bold tracking-tight text-slate-900">Category</h2>
        </div>
        <Link to="/login" className="flex items-center gap-1.5 text-sm font-medium text-accent-500">View all <ArrowRight className="size-4" /></Link>
      </div>
      <div className="no-scrollbar -mx-4 mt-6 flex gap-3 overflow-x-auto px-4 sm:mx-0 sm:px-0">
        {[{ value: 'all' as const, label: 'All rooms' }, ...CATEGORIES].map((c) => (
          <button
            key={c.value}
            onClick={() => setCat(c.value)}
            className={cn(
              'inline-flex shrink-0 items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium transition',
              cat === c.value ? 'bg-brand-500 text-white shadow-[0_10px_20px_-10px_var(--color-brand-500)]' : 'bg-surface text-slate-500 hover:text-slate-800',
            )}
          >
            <BedDouble className="size-4" /> {c.label}
          </button>
        ))}
      </div>
      <div className="no-scrollbar -mx-4 mt-6 flex snap-x gap-5 overflow-x-auto px-4 pb-6 sm:mx-0 sm:px-0">
        {rooms.map((r) => (
          <RoomCard key={r.id} room={r} linked={false} className="w-[270px] shrink-0 snap-start" />
        ))}
      </div>
    </section>
  )
}

const FEATURES = [
  { icon: CalendarDays, title: 'Availability at a glance', body: 'A schedule calendar per room. Booked nights are blocked automatically, so double-bookings simply can’t happen.' },
  { icon: Users, title: 'Guest profiles', body: 'Every guest, their stays and lifetime spend. Flag your Superstar members and greet them properly.' },
  { icon: ChartNoAxesColumn, title: 'Live occupancy', body: 'Arrivals, departures, in-house guests and revenue — the morning briefing, already written.' },
  { icon: ShieldCheck, title: 'Backed by Supabase', body: 'Postgres with row-level security and an exclusion constraint that guarantees no overlapping stays.' },
]

function Features() {
  return (
    <section id="features" className="mx-auto max-w-7xl scroll-mt-24 px-4 pt-20 sm:px-6">
      <div className="grid gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
        <div>
          <p className="text-sm font-semibold text-accent-500">Why Roomsville</p>
          <h2 className="mt-2 text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">Everything the front desk needs. Nothing it doesn’t.</h2>
          <p className="mt-4 text-slate-500">Built with TanStack Router &amp; Query for instant, cached navigation, and Supabase for auth and data.</p>
          <div className="mt-8 rounded-[28px] bg-surface p-5 shadow-card">
            <p className="text-sm font-medium text-slate-500">Order details</p>
            <div className="mt-3 flex items-center gap-3 rounded-2xl border border-slate-200 p-4">
              <Avatar name="Mateo Rossi" />
              <div className="min-w-0">
                <p className="font-medium text-slate-800">Mateo Rossi</p>
                <p className="text-xs text-slate-400">mateo@example.com</p>
                <div className="mt-2"><TierBadge tier="superstar" /></div>
              </div>
            </div>
            <p className="mt-3 rounded-2xl bg-rose-note px-4 py-3 text-sm leading-relaxed text-rose-500">
              With this account you can book a room for exactly the dates you’ve selected.
            </p>
          </div>
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          {FEATURES.map(({ icon: Icon, title, body }) => (
            <div key={title} className="rounded-[28px] bg-surface p-6 shadow-card">
              <span className="grid size-12 place-items-center rounded-2xl bg-brand-50 text-brand-500"><Icon className="size-5" /></span>
              <h3 className="mt-5 text-lg font-semibold text-slate-900">{title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-500">{body}</p>
            </div>
          ))}
          <div className="flex items-center justify-around rounded-[28px] bg-surface p-5 shadow-card sm:col-span-2">
            {[Compass, Bookmark, Bell, CircleUser].map((Icon, i) => (
              <span key={i} className={cn('grid size-11 place-items-center rounded-full', i === 0 ? 'bg-brand-500 text-white' : 'text-slate-300')}>
                <Icon className="size-5" strokeWidth={2.2} />
              </span>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}

function Destinations() {
  const picks = [seedRooms[3]!, seedRooms[1]!, seedRooms[6]!]
  return (
    <section id="destinations" className="mx-auto max-w-7xl scroll-mt-24 px-4 pt-20 sm:px-6">
      <div className="flex items-end justify-between">
        <h2 className="text-3xl font-bold tracking-tight text-slate-900">Popular Destination</h2>
        <Link to="/login" className="flex items-center gap-1.5 text-sm font-medium text-accent-500">View all <ArrowRight className="size-4" /></Link>
      </div>
      <div className="mt-6 grid gap-4 md:grid-cols-3">
        {picks.map((r) => <RoomRow key={r.id} room={r} />)}
      </div>
      <div className="mt-6 grid gap-4 sm:grid-cols-4">
        {[IMG.santoriniBay, IMG.santoriniDome, IMG.santoriniStreet, IMG.maldivesVilla].map((src, i) => (
          <Img key={i} src={src} alt="Property preview" className="aspect-square w-full rounded-[24px]" />
        ))}
      </div>
    </section>
  )
}

function Cta() {
  return (
    <section className="mx-auto max-w-7xl px-4 pt-20 sm:px-6">
      <div className="relative overflow-hidden rounded-[36px] bg-brand-500 px-6 py-14 text-center text-white sm:px-12">
        <Img src={IMG.santoriniBay} alt="" className="absolute inset-0 size-full opacity-20 mix-blend-luminosity" />
        <div className="relative">
          <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">See it with real data in one click.</h2>
          <p className="mx-auto mt-3 max-w-lg text-brand-100">No sign-up needed — the demo account comes with rooms, guests and a full booking calendar.</p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <Link to="/login" className="inline-flex h-14 items-center gap-2 rounded-2xl bg-surface px-7 font-semibold text-brand-600 transition hover:bg-brand-50">
              Launch demo <ArrowRight className="size-5" />
            </Link>
            <span className="inline-flex h-14 items-center gap-2 rounded-2xl bg-white/15 px-5 text-sm backdrop-blur">
              <Search className="size-4" /> TanStack · Supabase · Tailwind
            </span>
          </div>
        </div>
      </div>
    </section>
  )
}

function Footer() {
  return (
    <footer className="mx-auto mt-20 flex max-w-7xl flex-col items-center justify-between gap-4 border-t border-slate-200 px-4 py-10 text-sm text-slate-400 sm:flex-row sm:px-6">
      <Logo />
      <p>© {new Date().getFullYear()} Roomsville. A demo hotel management app.</p>
      <Pill>Made for beautiful places</Pill>
    </footer>
  )
}
