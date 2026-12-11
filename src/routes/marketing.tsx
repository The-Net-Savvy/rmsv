import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { BedDouble, CalendarCheck, Globe, LayoutDashboard } from 'lucide-react'
import { Img } from '../components/ui'
import { IMG } from '../lib/seed'
import { hrefOn } from '../lib/tenant'

/**
 * Stage 18.6: the root domain in SaaS mode. A simple placeholder for the marketing site: what Roomsville is,
 * and the way in for hotel owners and staff (app.<root>). Guests book on each hotel's own address.
 */
export function MarketingPage() {
  const signup = hrefOn('app', '/signup')
  const signIn = hrefOn('app', '/admin/login')
  return (
    <div>
      <section className="relative isolate">
        <Img src={IMG.santorini} alt="" className="absolute inset-0 -z-10 size-full" />
        <div className="absolute inset-0 -z-10 bg-gradient-to-b from-black/65 via-black/40 to-bg" />
        <div className="mx-auto max-w-7xl px-4 pb-20 pt-20 sm:px-8 sm:pt-28">
          <p className="text-sm font-semibold uppercase tracking-[0.2em] text-highlight">Roomsville for hotels</p>
          <h1 className="mt-3 max-w-3xl text-4xl font-extrabold tracking-tight text-white sm:text-6xl">Your own booking site, ready this week.</h1>
          <p className="mt-4 max-w-xl text-base text-white/80 sm:text-lg">
            List your rooms, take bookings on your own address and run the front desk from one dashboard.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <a href={signup} className="inline-flex h-12 items-center rounded-2xl bg-primary px-6 font-semibold text-white hover:bg-primary-hover">List your property</a>
            <a href={signIn} className="inline-flex h-12 items-center rounded-2xl border border-white/40 bg-white/10 px-6 font-semibold text-white backdrop-blur hover:bg-white/20">Staff sign-in</a>
          </div>
        </div>
      </section>

      <section className="mx-auto grid max-w-7xl gap-4 px-4 pt-12 sm:grid-cols-2 sm:px-8 lg:grid-cols-4">
        <Point icon={<Globe className="size-5" />} title="Your own address" text="Guests book at yourhotel.roomsville.com: only your rooms, your prices, your policies." />
        <Point icon={<BedDouble className="size-5" />} title="Rooms and prices" text="Room types, real room numbers, nightly rates, child fees and taxes, set up step by step." />
        <Point icon={<CalendarCheck className="size-5" />} title="Live availability" text="Holds and bookings are checked as they happen, so a room is never sold twice." />
        <Point icon={<LayoutDashboard className="size-5" />} title="One dashboard" text="Bookings, guests, payments, reviews and your team, with a role for everyone." />
      </section>

      <section className="mx-auto max-w-7xl px-4 pt-12 sm:px-8">
        <div className="rounded-[32px] bg-surface p-8 text-center sm:p-12">
          <h2 className="text-2xl font-bold tracking-tight text-strong">Looking for a place to stay?</h2>
          <p className="mx-auto mt-2 max-w-xl text-muted">
            Each hotel on Roomsville has its own booking site. Use the link the hotel gave you, or find a booking you already made.
          </p>
          <Link to="/booking" search={{}} className="mt-6 inline-block font-semibold text-primary hover:underline">Find my booking →</Link>
        </div>
      </section>
    </div>
  )
}

function Point({ icon, title, text }: { icon: ReactNode; title: string; text: string }) {
  return (
    <div className="rounded-[28px] bg-surface p-6">
      <div className="grid size-10 place-items-center rounded-2xl bg-primary-soft text-primary">{icon}</div>
      <p className="mt-4 font-semibold text-strong">{title}</p>
      <p className="mt-1 text-sm text-muted">{text}</p>
    </div>
  )
}
