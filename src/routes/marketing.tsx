import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import {
  ArrowRight, BarChart3, BedDouble, BellRing, Building2, CalendarCheck, Check, ChevronDown, ClipboardList, Globe,
  Mail, ShieldCheck, Sparkles, Star, Users,
} from 'lucide-react'
import { Img } from '../components/ui'
import { IMG } from '../lib/seed'
import { hrefOn, site } from '../lib/tenant'

/**
 * The Roomsville home for hotel owners (Stage 18.6 placeholder, filled in by 18.9): what Roomsville does, how a
 * hotel gets its own booking site at {slug}.<root>, how a group adds its branches, and the way in (owner sign-up
 * and staff sign-in on app.<root>). Shown on the root domain, and as the home page of a single site that takes
 * owner sign-ups. Guests book on each hotel's own address; "Find my booking" stays here for them.
 */
const exampleHost = (slug: string) => `${slug}.${site.root ?? 'roomsville.com'}`

export function MarketingPage() {
  const signup = hrefOn('app', '/signup')
  const signIn = hrefOn('app', '/admin/login')
  return (
    <div>
      {/* Hero */}
      <section className="relative isolate overflow-hidden">
        <Img src={IMG.santorini} alt="" className="absolute inset-0 -z-10 size-full" />
        <div className="absolute inset-0 -z-10 bg-gradient-to-b from-black/75 via-black/60 to-black/70" />
        <div className="mx-auto grid max-w-7xl items-center gap-12 px-4 pb-20 pt-16 sm:px-8 sm:pt-24 lg:grid-cols-[1.1fr_1fr]">
          <div>
            <p className="inline-flex items-center gap-2 rounded-full border border-white/25 bg-white/10 px-4 py-1.5 text-xs font-semibold uppercase tracking-[0.18em] text-white backdrop-blur">
              <Sparkles className="size-3.5 text-highlight" /> Roomsville for hotels
            </p>
            <h1 className="mt-5 max-w-2xl text-4xl font-extrabold tracking-tight text-white sm:text-6xl">
              Your hotel's own booking site, and the desk to run it.
            </h1>
            <p className="mt-5 max-w-xl text-base text-white/85 sm:text-lg">
              Guests book your rooms on your own address. You run bookings, rooms, payments and your team from one
              dashboard, for one hotel or every branch you have.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <a href={signup} className="inline-flex h-12 items-center gap-2 rounded-2xl bg-primary px-6 font-semibold text-white hover:bg-primary-hover">
                List your property <ArrowRight className="size-4" />
              </a>
              <a href="#how" className="inline-flex h-12 items-center rounded-2xl border border-white/40 bg-white/10 px-6 font-semibold text-white backdrop-blur hover:bg-white/20">
                See how it works
              </a>
            </div>
            <ul className="mt-8 flex flex-wrap gap-x-6 gap-y-2 text-sm text-white/80">
              {['Your own web address', 'Every branch in one account', 'A room is never sold twice'].map((t) => (
                <li key={t} className="flex items-center gap-2"><Check className="size-4 text-highlight" /> {t}</li>
              ))}
            </ul>
          </div>
          <SitePreview />
        </div>
      </section>

      {/* How it works */}
      <section id="how" className="mx-auto max-w-7xl scroll-mt-24 px-4 pt-16 sm:px-8">
        <SectionHead eyebrow="How it works" title="From sign-up to your first booking" text="No developers, no design work. Fill in what you know about your hotel and we build the site around it." />
        <ol className="mt-10 grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          <Step n={1} title="Create your account" text={`Your details, your first property and its address, like ${exampleHost('hotellife')}.`} />
          <Step n={2} title="Set up your property" text="A guided checklist: details and policies, room types and prices, real room numbers, photos and extras." />
          <Step n={3} title="We review it" text="Submit when it's ready. Roomsville checks it and switches your booking site on. You're told the moment it's live." />
          <Step n={4} title="Take bookings" text="Guests book on your address and get a link to manage their stay. You see every booking on the desk at once." />
        </ol>
      </section>

      {/* Branches */}
      <section id="branches" className="mx-auto max-w-7xl scroll-mt-24 px-4 pt-20 sm:px-8">
        <div className="grid items-center gap-10 rounded-[32px] bg-surface p-6 sm:p-10 lg:grid-cols-2 [&>*]:min-w-0">
          <div>
            <p className="text-sm font-semibold uppercase tracking-[0.18em] text-primary">Hotel groups</p>
            <h2 className="mt-2 text-3xl font-bold tracking-tight text-strong sm:text-4xl">Got branches? Add every one of them.</h2>
            <p className="mt-3 text-muted">
              Sign up once with your first property, then add the others from your dashboard. Each branch has its own address,
              rooms, prices and currency. You see them all in one place.
            </p>
            <ul className="mt-6 space-y-3 text-sm">
              <Bullet>Owners see every branch; managers and front desk only the ones you give them.</Bullet>
              <Bullet>Each branch goes live on its own, once it's set up and approved.</Bullet>
              <Bullet>Earnings, bookings and reviews for each branch or all of them together.</Bullet>
            </ul>
          </div>
          <div className="space-y-3">
            {[
              { slug: 'hotellife', name: 'Hotel Life · Victoria Island', status: 'Live', tone: 'text-success bg-success-soft' },
              { slug: 'hotellife-ikeja', name: 'Hotel Life · Ikeja', status: 'Live', tone: 'text-success bg-success-soft' },
              { slug: 'hotellife-abuja', name: 'Hotel Life · Abuja', status: 'Setting up', tone: 'text-warning bg-warning-soft' },
            ].map((b) => (
              <div key={b.slug} className="flex items-center gap-4 rounded-2xl border border-border bg-bg p-4">
                <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-primary-soft text-primary"><Building2 className="size-5" /></span>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold text-strong">{b.name}</p>
                  <p className="truncate text-sm text-muted"><Globe className="mr-1 inline size-3.5" />{exampleHost(b.slug)}</p>
                </div>
                <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold ${b.tone}`}>{b.status}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Features */}
      <section id="features" className="mx-auto max-w-7xl scroll-mt-24 px-4 pt-20 sm:px-8">
        <SectionHead eyebrow="Everything in one place" title="Built for the way a hotel actually runs" />
        <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Point icon={<Globe className="size-5" />} title="Your own booking site" text="Only your rooms, prices and policies on your own address. No other hotels next to yours." />
          <Point icon={<CalendarCheck className="size-5" />} title="Live availability" text="A room is held while the guest checks out and is never sold twice, even when two people book at once." />
          <Point icon={<BedDouble className="size-5" />} title="Rooms and prices" text="Room types, real room numbers, nightly rates, child fees, taxes and extras. Block a room for maintenance in a click." />
          <Point icon={<ClipboardList className="size-5" />} title="Front desk" text="Arrivals and departures, check-in and check-out, walk-in bookings and payments taken at the desk." />
          <Point icon={<Users className="size-5" />} title="Your team, your rules" text="Owner, manager and front desk roles, each with only what they need, for one branch or all of them." />
          <Point icon={<Mail className="size-5" />} title="Guests manage their own stay" text="Every confirmation email carries a private link to view or cancel the booking. No account needed." />
          <Point icon={<Star className="size-5" />} title="Real reviews" text="Only guests who stayed can review, once per stay. You approve what shows on your site." />
          <Point icon={<BellRing className="size-5" />} title="Instant notifications" text="New bookings, cancellations and reviews reach the right people as they happen." />
          <Point icon={<BarChart3 className="size-5" />} title="Earnings at a glance" text="Takings and refunds by day, month and branch, in each property's own currency." />
        </div>
      </section>

      {/* Trust */}
      <section className="mx-auto max-w-7xl px-4 pt-20 sm:px-8">
        <div className="grid gap-6 rounded-[32px] border border-border p-6 sm:p-10 md:grid-cols-[auto_1fr] md:items-center">
          <span className="grid size-14 place-items-center rounded-2xl bg-success-soft text-success"><ShieldCheck className="size-7" /></span>
          <div>
            <h2 className="text-xl font-bold tracking-tight text-strong">Your hotel's data stays your hotel's</h2>
            <p className="mt-1 text-muted">
              Every property is walled off from every other: your team sees only your branches, and guests see only your public
              pages. Prices and availability are worked out on our servers, never trusted from a browser.
            </p>
          </div>
        </div>
      </section>

      {/* FAQ */}
      <section id="faq" className="mx-auto max-w-3xl scroll-mt-24 px-4 pt-20 sm:px-8">
        <SectionHead eyebrow="Questions" title="Before you sign up" center />
        <div className="mt-8 space-y-3">
          <Faq q="How soon can guests book?">
            As soon as your property is set up and Roomsville has approved it. The checklist shows what's missing, and you can submit
            the moment it's complete.
          </Faq>
          <Faq q="What address do guests use?">
            Each property gets its own address on Roomsville, like {exampleHost('hotellife')}. You choose it when you sign up or add the property.
          </Faq>
          <Faq q="I run several hotels. Do I need several accounts?">
            No. Sign up once with your first property, then use Hotels → Add a property for each branch. They share one dashboard and team.
          </Faq>
          <Faq q="How do guests pay?">
            Guests reserve online and pay at the hotel, and your desk records what was paid. Online card payments for new hotels are on the way.
          </Faq>
          <Faq q="Can my staff have their own logins?">
            Yes. Add them as managers or front desk, for every branch or only some. Owners stay in control of the team.
          </Faq>
        </div>
      </section>

      {/* Call to action */}
      <section className="mx-auto max-w-7xl px-4 pt-20 sm:px-8">
        <div className="relative isolate overflow-hidden rounded-[32px] px-6 py-14 text-center sm:px-12">
          <Img src={IMG.resort} alt="" className="absolute inset-0 -z-10 size-full" />
          <div className="absolute inset-0 -z-10 bg-black/65" />
          <h2 className="text-3xl font-bold tracking-tight text-white sm:text-4xl">Ready to take bookings on your own address?</h2>
          <p className="mx-auto mt-3 max-w-xl text-white/80">Create your account and set up your first property today. Add your branches whenever you're ready.</p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <a href={signup} className="inline-flex h-12 items-center gap-2 rounded-2xl bg-primary px-6 font-semibold text-white hover:bg-primary-hover">
              List your property <ArrowRight className="size-4" />
            </a>
            <a href={signIn} className="inline-flex h-12 items-center rounded-2xl border border-white/40 bg-white/10 px-6 font-semibold text-white backdrop-blur hover:bg-white/20">
              Staff sign-in
            </a>
          </div>
        </div>
      </section>

      {/* Guests */}
      <section className="mx-auto max-w-7xl px-4 pt-12 sm:px-8">
        <div className="flex flex-col items-center gap-3 rounded-[28px] bg-surface p-6 text-center sm:flex-row sm:justify-between sm:text-left">
          <div>
            <h2 className="font-semibold text-strong">Looking for a place to stay?</h2>
            <p className="text-sm text-muted">Each hotel has its own booking site: use the link the hotel gave you, or find a booking you already made.</p>
          </div>
          <div className="flex shrink-0 gap-4">
            {site.catalogue && <Link to="/hotels" className="font-semibold text-primary hover:underline">Browse hotels</Link>}
            <Link to="/booking" search={{}} className="font-semibold text-primary hover:underline">Find my booking →</Link>
          </div>
        </div>
      </section>
    </div>
  )
}

/** A small picture of a hotel's own booking site, built from the theme (no screenshot to go stale). */
function SitePreview() {
  return (
    <div aria-hidden className="mx-auto w-full max-w-md rotate-1 overflow-hidden rounded-[28px] border border-white/15 bg-surface shadow-2xl max-lg:hidden">
      <div className="flex items-center gap-2 border-b border-border bg-surface-2 px-4 py-3">
        <span className="size-2.5 rounded-full bg-danger" /><span className="size-2.5 rounded-full bg-warning" /><span className="size-2.5 rounded-full bg-success" />
        <span className="ml-3 flex-1 truncate rounded-full bg-bg px-3 py-1 text-xs text-muted">{exampleHost('hotellife')}</span>
      </div>
      <Img src={IMG.exterior} alt="" className="aspect-[16/8] w-full" />
      <div className="space-y-4 p-5">
        <div>
          <p className="text-lg font-bold text-strong">Hotel Life</p>
          <p className="text-sm text-muted">Victoria Island, Lagos · <Star className="inline size-3.5 fill-warning text-warning" /> 4.8</p>
        </div>
        {[['Deluxe King', '2 left tonight'], ['Family Suite', 'Free for your dates']].map(([room, note]) => (
          <div key={room} className="flex items-center justify-between rounded-2xl border border-border p-3">
            <div><p className="text-sm font-semibold text-strong">{room}</p><p className="text-xs text-success">{note}</p></div>
            <span className="rounded-xl bg-primary px-3 py-1.5 text-xs font-semibold text-white">Reserve</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function SectionHead({ eyebrow, title, text, center }: { eyebrow: string; title: string; text?: string; center?: boolean }) {
  return (
    <div className={center ? 'text-center' : 'max-w-2xl'}>
      <p className="text-sm font-semibold uppercase tracking-[0.18em] text-primary">{eyebrow}</p>
      <h2 className="mt-2 text-3xl font-bold tracking-tight text-strong sm:text-4xl">{title}</h2>
      {text && <p className="mt-3 text-muted">{text}</p>}
    </div>
  )
}

function Step({ n, title, text }: { n: number; title: string; text: string }) {
  return (
    <li className="rounded-[28px] bg-surface p-6">
      <span className="grid size-10 place-items-center rounded-2xl bg-primary text-sm font-bold text-white">{n}</span>
      <p className="mt-4 font-semibold text-strong">{title}</p>
      <p className="mt-1 text-sm text-muted">{text}</p>
    </li>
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

function Bullet({ children }: { children: ReactNode }) {
  return <li className="flex gap-2.5 text-text"><Check className="mt-0.5 size-4 shrink-0 text-success" /><span>{children}</span></li>
}

function Faq({ q, children }: { q: string; children: ReactNode }) {
  return (
    <details className="group rounded-2xl border border-border bg-surface px-5 py-4 open:bg-surface-2">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 rounded-xl font-semibold text-strong focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-focus">
        {q}<ChevronDown className="size-4 shrink-0 text-muted transition group-open:rotate-180" />
      </summary>
      <p className="mt-3 text-sm text-muted">{children}</p>
    </details>
  )
}
