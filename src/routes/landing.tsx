import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowRight, Heart, MapPin, Rows3, ShieldCheck } from 'lucide-react'
import { Img, Skeleton } from '../components/ui'
import { HotelCard } from '../components/public/HotelCard'
import { SearchBar } from '../components/public/SearchBar'
import { ErrorNote } from '../components/ui'
import { featuredHotelsQuery, locationsQuery } from '../lib/public-queries'
import { IMG } from '../lib/seed'

/** Home: search first, then featured hotels and places to go. */
export function LandingPage() {
  return (
    <div>
      <Hero />
      <div className="mx-auto max-w-7xl space-y-16 px-4 sm:px-8">
        <Featured />
        <Destinations />
        <Why />
      </div>
    </div>
  )
}

function Hero() {
  return (
    <section className="relative isolate z-10">
      <Img src={IMG.santorini} alt="" className="absolute inset-0 -z-10 size-full" />
      <div className="absolute inset-0 -z-10 bg-gradient-to-b from-black/60 via-black/35 to-bg" />
      <div className="mx-auto max-w-7xl px-4 pb-16 pt-20 sm:px-8 sm:pt-28">
        <p className="text-sm font-semibold uppercase tracking-[0.2em] text-highlight">Roomsville</p>
        <h1 className="mt-3 max-w-3xl text-4xl font-extrabold tracking-tight text-white sm:text-6xl">Find the room that makes the trip.</h1>
        <p className="mt-4 max-w-xl text-base text-white/80 sm:text-lg">Search hand-picked hotels, see what is actually free for your dates, and compare rooms side by side.</p>
        <SearchBar className="mt-8" />
      </div>
    </section>
  )
}

function SectionHead({ title, to, link }: { title: string; to: '/hotels'; link: string }) {
  return (
    <div className="mb-6 flex items-end justify-between gap-4">
      <h2 className="text-2xl font-bold tracking-tight text-strong sm:text-3xl">{title}</h2>
      <Link to={to} className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary">{link} <ArrowRight className="size-4" /></Link>
    </div>
  )
}

function Featured() {
  const { data, isPending, error } = useQuery(featuredHotelsQuery())
  return (
    <section aria-labelledby="featured">
      <SectionHead title="Featured stays" to="/hotels" link="All properties" />
      <span id="featured" className="sr-only">Featured stays</span>
      {error ? <ErrorNote>Featured hotels could not be loaded: {error.message}</ErrorNote>
        : isPending ? (
          <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-80 rounded-[28px]" />)}</div>
        ) : data.items.length === 0 ? (
          <p className="rounded-3xl bg-surface p-8 text-center text-muted">No featured hotels right now. <Link to="/hotels" className="font-semibold text-primary">Browse them all</Link>.</p>
        ) : (
          <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">{data.items.map((h) => <HotelCard key={h.id} hotel={h} />)}</div>
        )}
    </section>
  )
}

const PLACE_IMAGES = [IMG.santoriniStreet, IMG.santoriniDome, IMG.maldives, IMG.exterior, IMG.resort, IMG.hotel3, IMG.pool, IMG.hotel2]

function Destinations() {
  const { data: places = [], isPending } = useQuery(locationsQuery(''))
  return (
    <section>
      <SectionHead title="Where to next" to="/hotels" link="Search all" />
      {isPending ? <Skeleton className="h-48 rounded-[28px]" /> : (
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          {places.slice(0, 8).map((p, i) => (
            <Link key={`${p.city}-${p.country}`} to="/hotels" search={{ q: p.city }}
              className="group relative isolate overflow-hidden rounded-[24px]">
              <Img src={PLACE_IMAGES[i % PLACE_IMAGES.length]!.replace('w=1200', 'w=500')} alt="" className="aspect-[4/3] w-full transition duration-500 group-hover:scale-105" />
              <div className="absolute inset-0 bg-gradient-to-t from-black/75 to-transparent" />
              <div className="absolute inset-x-3 bottom-3 text-white">
                <p className="flex items-center gap-1 font-semibold"><MapPin className="size-4" /> {p.city}</p>
                <p className="text-xs text-white/75">{p.country} · {p.hotels} hotel{p.hotels === 1 ? '' : 's'}</p>
              </div>
            </Link>
          ))}
        </div>
      )}
    </section>
  )
}

function Why() {
  const items = [
    { icon: ShieldCheck, title: 'Real availability', body: 'Rooms shown for your dates are worked out from live bookings, so what you see is what is free.' },
    { icon: Rows3, title: 'Compare side by side', body: 'Pick up to four rooms and see price, space, beds and amenities in one table.' },
    { icon: Heart, title: 'Save for later', body: 'Heart a property to keep it. Sign in and your wishlist follows you to any device.' },
  ]
  return (
    <section className="grid gap-4 md:grid-cols-3">
      {items.map(({ icon: Icon, title, body }) => (
        <div key={title} className="rounded-[28px] bg-surface p-6 shadow-card">
          <span className="grid size-11 place-items-center rounded-2xl bg-primary-soft text-primary"><Icon className="size-5" /></span>
          <h3 className="mt-4 font-semibold text-strong">{title}</h3>
          <p className="mt-1.5 text-sm leading-relaxed text-muted">{body}</p>
        </div>
      ))}
    </section>
  )
}
