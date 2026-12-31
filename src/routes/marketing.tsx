import { useEffect, useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import {
  ArrowRight, BarChart3, BedDouble, BellRing, Building2, CalendarCheck, CalendarDays, Check, ChevronDown, ClipboardList, CreditCard,
  Globe, KeyRound, Mail, Menu, MessageCircle, Plus, Star, Store, X,
} from 'lucide-react'
import { Img, Logo } from '../components/ui'
import { useOwnHeader } from '../components/public/PublicLayout'
import { IMG } from '../lib/seed'
import { hrefOn, site } from '../lib/tenant'
import { cn, money } from '../lib/utils'
import { COUNTRIES, GRACE_DAYS, TRIAL_DAYS, guessCountry, plansFor, type PlanFamily } from '../lib/plans'

/**
 * The Roomsville home for owners of hotels, shortlets, guest houses and hostels (18.9): what Roomsville does, how a property gets its own booking site at
 * {slug}.<root>, how a group adds its branches, plans, and the way in (owner sign-up and staff sign-in on
 * app.<root>). Shown on the root domain, and as the home of a single site that takes owner sign-ups. It brings its
 * own header (useOwnHeader); guests book on the marketplace (/hotels) or each property's own address, and "Find my booking" stays here for them.
 */
const exampleHost = (slug: string) => `${slug}.${site.root ?? 'roomsville.com'}`


const NAV = [
  { href: '#overview', label: 'Overview' },
  { href: '#features', label: 'Features' },
  { href: '#pricing', label: 'Pricing' },
  { href: '#support', label: 'Support' },
]

export function MarketingPage() {
  useOwnHeader()
  const signup = hrefOn('app', '/signup')
  return (
    <div>
      <MarketingNav signup={signup} />

      {/* Hero: a clear sky photo, the phone showing a hotel's own site */}
      <section id="overview" className="relative isolate -mt-20 scroll-mt-0 overflow-hidden bg-primary pt-32 sm:pt-40">
        <Img src={IMG.sky} alt="" className="absolute inset-0 -z-10 size-full object-[center_bottom]" />
        <div aria-hidden className="absolute inset-0 -z-10 bg-gradient-to-b from-black/25 via-black/5 to-transparent" />
        <div aria-hidden className="absolute inset-x-0 bottom-0 -z-10 h-48 bg-gradient-to-b from-transparent to-bg" />
        <div className="mx-auto max-w-5xl px-4 text-center sm:px-8">
          <p className="inline-flex items-center gap-2 rounded-full bg-white/20 px-4 py-1.5 text-xs font-semibold text-white backdrop-blur">
            <Building2 className="size-3.5" /> For hotels, shortlets, guest houses and hostels
          </p>
          <h1 className="mx-auto mt-5 max-w-3xl text-4xl font-bold tracking-tight text-white [text-shadow:0_2px_24px_rgb(0_0_0/0.25)] sm:text-6xl">
            Your Property Online,<br className="max-sm:hidden" /> Run From One Desk
          </h1>
          <p className="mx-auto mt-5 max-w-xl text-base text-white/90 sm:text-lg">
            Your own booking site at an address like <span className="font-semibold text-white">{exampleHost('hotellife')}</span>,
            and one dashboard for bookings, rooms, payments and your team.
          </p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <a href={signup} className="inline-flex h-12 items-center gap-2 rounded-full bg-white px-6 font-semibold text-black shadow-soft hover:bg-white/90">
              Start your free trial <ArrowRight className="size-4" />
            </a>
            <a href={signup} className="inline-flex h-12 items-center rounded-full border border-white/50 bg-white/10 px-6 font-semibold text-white backdrop-blur hover:bg-white/20">
              Request a demo
            </a>
          </div>
          <p className="mt-4 text-sm text-white/90">{TRIAL_DAYS} days free · No card needed</p>
        </div>

        <div className="relative mx-auto mt-14 h-[400px] max-w-4xl px-4 sm:h-[460px]">
          <PhoneMock />
          <div aria-hidden className="absolute inset-x-0 bottom-0 z-10 h-28 bg-gradient-to-b from-transparent to-bg" />
          {/* Floating cards around the phone, as in the hotel's day */}
          <div aria-hidden className="absolute left-[4%] top-20 hidden -rotate-6 rounded-2xl bg-surface p-4 text-left shadow-soft md:block">
            <p className="text-xs text-muted">New booking</p>
            <p className="text-lg font-bold text-strong">Deluxe King</p>
            <p className="flex items-center gap-1 text-xs font-medium text-success"><Check className="size-3.5" /> 2 nights · Confirmed</p>
          </div>
          <div aria-hidden className="absolute bottom-24 left-0 hidden items-center gap-3 text-left lg:flex">
            <span className="text-4xl font-bold text-strong">24/7</span>
            <span className="text-xs font-semibold uppercase leading-tight text-strong">Bookings<br />while you<br />sleep</span>
          </div>
          <div aria-hidden className="absolute right-[3%] top-36 hidden rotate-6 items-center gap-3 rounded-2xl bg-surface px-4 py-3 shadow-soft md:flex">
            <span className="grid size-9 place-items-center rounded-xl bg-primary-soft text-primary"><Globe className="size-4" /></span>
            <span className="text-left">
              <span className="block text-sm font-semibold text-strong">{exampleHost('hotellife')}</span>
              <span className="block text-xs text-success">Your address · Live</span>
            </span>
          </div>
        </div>
      </section>

      {/* What's inside, in one line */}
      <section className="mx-auto max-w-6xl px-4 pt-14 sm:px-8">
        <p className="text-center text-sm font-medium text-strong">Everything your property runs on, in one place</p>
        <ul className="mt-6 flex flex-wrap items-center justify-center gap-x-10 gap-y-4 text-muted">
          {[
            [Globe, 'Booking site'], [CalendarCheck, 'Availability'], [ClipboardList, 'Front desk'], [CalendarDays, 'Calendar sync'],
            [CreditCard, 'Payments'], [Star, 'Reviews'], [BarChart3, 'Earnings'],
          ].map(([Icon, label]) => {
            const I = Icon as typeof Globe
            return <li key={label as string} className="flex items-center gap-2 text-base font-semibold"><I className="size-5 text-primary" />{label as string}</li>
          })}
        </ul>
      </section>

      {/* How it works */}
      <section id="how" className="mx-auto max-w-6xl scroll-mt-28 px-4 pt-24 sm:px-8">
        <SectionHead tag="How it works" title={<>Your Booking Site,<br />Live in Three Steps</>}
          text="No developers and no design work. Tell us about your property and we build the site around it." />
        <ol className="mt-12 grid gap-5 md:grid-cols-3">
          <StepCard title="Create your account" text={`Your details, your first property and the address guests will use, like ${exampleHost('hotellife')}.`}>
            <div className="space-y-2">
              <p className="text-sm font-semibold text-strong">Sign up</p>
              {['Your name', 'Email', 'hotellife'].map((v) => <div key={v} className="rounded-lg bg-surface px-3 py-2 text-xs text-subtle">{v}</div>)}
            </div>
          </StepCard>
          <StepCard title="Set up your rooms or units" text="A guided checklist: details and policies, the rooms or apartments you let, prices, photos and extras.">
            <div className="space-y-2">
              {[['Deluxe King', '12 rooms'], ['2-bed apartment', '3 units']].map(([r, n]) => (
                <div key={r} className="flex items-center gap-3 rounded-lg bg-surface px-3 py-2.5">
                  <BedDouble className="size-4 text-primary" />
                  <span className="flex-1 text-left text-xs font-semibold text-strong">{r}</span>
                  <span className="text-xs text-muted">{n}</span>
                </div>
              ))}
              <div className="flex items-center justify-center gap-1 rounded-lg border border-dashed border-primary/40 py-2 text-xs font-medium text-primary"><Plus className="size-3.5" /> Room type</div>
            </div>
          </StepCard>
          <StepCard title="Go live and take bookings" text="Submit when it's ready. We check it, switch your site on and tell you the moment guests can book.">
            <div className="rounded-xl bg-surface p-4 text-left">
              <span className="inline-flex items-center gap-1 rounded-full bg-success-soft px-2 py-0.5 text-xs font-semibold text-success"><Check className="size-3" /> Live</span>
              <p className="mt-3 truncate text-lg font-bold text-strong">{exampleHost('hotellife')}</p>
              <p className="text-xs text-muted">Guests can book now</p>
            </div>
          </StepCard>
        </ol>
      </section>

      {/* Branches */}
      <section id="branches" className="mx-auto max-w-6xl scroll-mt-28 px-4 pt-24 sm:px-8">
        <div className="grid items-center gap-12 lg:grid-cols-2 [&>*]:min-w-0">
          <div>
            <Tag>More than one</Tag>
            <h2 className="mt-4 text-3xl font-semibold tracking-tight text-strong sm:text-4xl">Several properties?<br />Add every one of them</h2>
            <p className="mt-4 max-w-md text-muted">
              Sign up once with your first property, then add the others from your dashboard. Each hotel branch or
              shortlet has its own address, rooms, prices and currency.
            </p>
            <div className="mt-6 inline-block rounded-3xl bg-primary-soft p-5">
              <p className="text-sm font-semibold text-strong">One account, every property</p>
              <div className="mt-3 flex -space-x-2">
                {[IMG.exterior, IMG.hotel2, IMG.hotel3, IMG.resort].map((src) => (
                  <Img key={src} src={src} alt="" className="size-10 rounded-full border-2 border-surface" />
                ))}
              </div>
              <a href={signup} className="mt-4 inline-flex h-9 items-center rounded-full bg-text px-4 text-xs font-semibold text-surface hover:opacity-90">Get started</a>
            </div>
          </div>
          <div className="relative isolate overflow-hidden rounded-[32px] p-5 sm:p-8">
            <Img src={IMG.hotel2} alt="" className="absolute inset-0 -z-10 size-full" />
            <div className="absolute inset-0 -z-10 bg-black/20" />
            <div className="space-y-3 rounded-3xl bg-surface p-5 shadow-soft">
              <div className="flex items-center justify-between">
                <p className="text-sm font-semibold text-strong">Your properties</p>
                <span className="rounded-full bg-primary px-2.5 py-1 text-xs font-semibold text-white">3 properties</span>
              </div>
              {[
                { slug: 'hotellife', name: 'Hotel Life · Victoria Island', status: 'Live', tone: 'text-success bg-success-soft' },
                { slug: 'hotellife-ikeja', name: 'Hotel Life · Ikeja', status: 'Live', tone: 'text-success bg-success-soft' },
                { slug: 'hotellife-apartments', name: 'Hotel Life · Lekki Apartments', status: 'Setting up', tone: 'text-warning bg-warning-soft' },
              ].map((b) => (
                <div key={b.slug} className="flex items-center gap-3 rounded-2xl border border-border p-3">
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary-soft text-primary"><Building2 className="size-4" /></span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-strong">{b.name}</p>
                    <p className="truncate text-xs text-muted">{exampleHost(b.slug)}</p>
                  </div>
                  <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold ${b.tone}`}>{b.status}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Features */}
      <section id="features" className="mx-auto max-w-6xl scroll-mt-28 px-4 pt-24 sm:px-8">
        <div className="grid items-center gap-12 lg:grid-cols-2 [&>*]:min-w-0">
          <div className="relative isolate overflow-hidden rounded-[32px] max-lg:order-last">
            <Img src={IMG.room2} alt="" className="aspect-[4/3.4] w-full" />
            <div aria-hidden className="absolute bottom-5 left-5 w-48 rounded-2xl bg-surface p-4 shadow-soft">
              <p className="text-xs text-muted">Tonight</p>
              <div className="mt-2 flex items-center gap-3">
                <svg viewBox="0 0 36 36" className="size-14 -rotate-90">
                  <circle cx="18" cy="18" r="14" fill="none" strokeWidth="5" className="stroke-surface-3" />
                  <circle cx="18" cy="18" r="14" fill="none" strokeWidth="5" strokeLinecap="round" pathLength="100" strokeDasharray="82 100" className="stroke-primary" />
                </svg>
                <div><p className="text-xl font-bold text-strong">82%</p><p className="text-xs text-muted">rooms sold</p></div>
              </div>
            </div>
          </div>
          <div>
            <Tag>Features</Tag>
            <h2 className="mt-4 text-3xl font-semibold tracking-tight text-strong sm:text-4xl">Smart Features Built<br />for Places to Stay</h2>
            <p className="mt-4 max-w-md text-muted">Built for the way hotels and shortlets actually run, from the first search to the last check-out.</p>
            <ul className="mt-6 space-y-3 text-sm">
              <Bullet>A room or unit is held while the guest pays and is never sold twice</Bullet>
              <Bullet>Owner, manager and front desk logins, each seeing only what they need</Bullet>
              <Bullet>Guests view or cancel their stay from a private link in their email</Bullet>
            </ul>
            <a href={signup} className="mt-8 inline-flex h-11 items-center gap-2 rounded-full bg-text px-5 text-sm font-semibold text-surface hover:opacity-90">
              Start your free trial <ArrowRight className="size-4" />
            </a>
          </div>
        </div>
        <div className="mt-14 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Point icon={<Globe className="size-5" />} title="Your own booking site" text="Only your rooms, prices and policies on your own address. No other properties next to yours." />
          <Point icon={<Store className="size-5" />} title="Listed on the marketplace" text="Guests searching Roomsville find your hotel or shortlet by place, dates and price, and book it there." />
          <Point icon={<CalendarDays className="size-5" />} title="Calendar sync" text="On Airbnb or Booking.com too? Link the calendars, so a night sold on one closes on the others." />
          <Point icon={<KeyRound className="size-5" />} title="Made for shortlets too" text="Every apartment on one calendar, with bookings, blocked nights and how each unit is doing." />
          <Point icon={<BedDouble className="size-5" />} title="Rooms and prices" text="Room types, real room numbers, nightly rates, child fees, taxes and extras. Block a room in a click." />
          <Point icon={<ClipboardList className="size-5" />} title="Front desk" text="Arrivals and departures, check-in and check-out, walk-in bookings and payments taken at the desk." />
          <Point icon={<Star className="size-5" />} title="Real reviews" text="Only guests who stayed can review, once per stay. You approve what shows on your site." />
          <Point icon={<BellRing className="size-5" />} title="Instant notifications" text="New bookings, cancellations and reviews reach the right people as they happen." />
          <Point icon={<BarChart3 className="size-5" />} title="Earnings at a glance" text="Takings and refunds by day, month and property, in each property's own currency." />
        </div>
      </section>

      {/* Pricing */}
      <Pricing signup={signup} />

      {/* Support */}
      <section id="support" className="mx-auto max-w-3xl scroll-mt-28 px-4 pt-24 sm:px-8">
        <SectionHead tag="Support" title="Frequently Asked Questions" text="Can't find your answer? Our team is a message away." />
        <div className="mt-10 space-y-3">
          <Faq open q="How soon can guests book?">
            As soon as your property is set up and Roomsville has approved it. The checklist shows what's missing, and you can submit
            the moment it's complete.
          </Faq>
          <Faq q="What address do guests use?">
            Each property gets its own address on Roomsville, like {exampleHost('hotellife')}. You choose it when you sign up or add the property.
          </Faq>
          <Faq q="How does the free trial work?">
            Sign up without paying and use everything for {TRIAL_DAYS} days. We email you before it ends. If you haven't subscribed by
            then, your booking site and dashboard are paused, and after {GRACE_DAYS} more days the property and its details are removed.
          </Faq>
          <Faq q="Can I see Roomsville before I sign up?">
            Yes. Start the free trial (no card needed), then book a free demo call from your dashboard and we'll show you how it
            works for your property. For Enterprise, contact us first.
          </Faq>
          <Faq q="I already have a website. Can I still use Roomsville?">
            Yes. Add our booking widget to the website or page you already have, so guests book with you directly. It comes with
            every plan except Basic.
          </Faq>
          <Faq q="Can I list a shortlet?">
            Yes. Choose Shortlet when you sign up. Your dashboard then works with units instead of rooms, and shortlets have their
            own plans, from one apartment on the marketplace to a whole portfolio.
          </Faq>
          <Faq q="What is the marketplace?">
            It's where guests search every live property on Roomsville. Once yours is approved it is listed there, on every plan.
          </Faq>
          <Faq q="I run several properties. Do I need several accounts?">
            No. Sign up once with your first property, then use Properties → Add a property for each of the others. They share one dashboard and team.
          </Faq>
          <Faq q="How do guests pay?">
            Guests reserve online and pay at the property. You call them to confirm, and your desk records what was paid. Online card payments for new properties are on the way.
          </Faq>
          <Faq q="Can my staff have their own logins?">
            Yes. Add them as managers or front desk, for every property or only some. Shortlet plans say how many people you can add. Owners stay in control of the team.
          </Faq>
          <Faq q="Is my data kept apart from other properties'?">
            Yes. Every property is walled off: your team sees only your properties and guests see only your public pages. Prices and
            availability are worked out on our servers, never trusted from a browser.
          </Faq>
        </div>
        <div className="mt-6 flex flex-col items-center gap-3 rounded-3xl bg-surface p-5 text-center sm:flex-row sm:justify-between sm:text-left">
          <p className="flex items-center gap-3 text-sm text-text"><MessageCircle className="size-5 shrink-0 text-primary" /> Still have a question about Roomsville?</p>
          <Link to="/contact" className="font-semibold text-primary hover:underline">Contact us →</Link>
        </div>
      </section>

      {/* Call to action band */}
      <section className="mx-auto max-w-6xl px-4 pt-24 sm:px-8">
        <div className="relative isolate grid items-center gap-8 overflow-hidden rounded-[32px] bg-primary px-6 pt-12 sm:px-12 lg:grid-cols-[1.2fr_1fr]">
          <div aria-hidden className="absolute inset-0 -z-10 bg-gradient-to-r from-black/30 to-transparent" />
          <div className="pb-12">
            <p className="inline-flex rounded-full bg-white/20 px-3 py-1 text-xs font-semibold text-white">{TRIAL_DAYS} days free</p>
            <h2 className="mt-4 text-3xl font-semibold tracking-tight text-white sm:text-4xl">Ready to take bookings on your own address?</h2>
            <p className="mt-3 max-w-md text-white/90">Create your account and set up your first property today. Add the others whenever you're ready.</p>
            <div className="mt-8 flex flex-wrap gap-3">
              <a href={signup} className="inline-flex h-12 items-center gap-2 rounded-full bg-white px-6 font-semibold text-black hover:bg-white/90">
                Start your free trial <ArrowRight className="size-4" />
              </a>
              <a href={hrefOn('app', '/admin/login')} className="inline-flex h-12 items-center rounded-full border border-white/50 px-6 font-semibold text-white hover:bg-white/10">
                Sign in
              </a>
            </div>
          </div>
          <div className="relative h-72 max-lg:hidden"><PhoneMock small /></div>
        </div>
      </section>

      {/* Guests */}
      <section className="mx-auto max-w-6xl px-4 pt-12 sm:px-8">
        <div className="flex flex-col items-center gap-3 rounded-[28px] border border-border p-6 text-center sm:flex-row sm:justify-between sm:text-left">
          <div>
            <h2 className="font-semibold text-strong">Looking for a place to stay?</h2>
            <p className="text-sm text-muted">Browse hotels, shortlets, guest houses and hostels, or find a booking you already made.</p>
          </div>
          <div className="flex shrink-0 gap-4">
            {site.catalogue && <Link to="/hotels" className="font-semibold text-primary hover:underline">Browse properties</Link>}
            <Link to="/booking" search={{}} className="font-semibold text-primary hover:underline">Find my booking →</Link>
          </div>
        </div>
      </section>
    </div>
  )
}

/** The marketing header: white over the sky, a floating pill once the page scrolls. */
function MarketingNav({ signup }: { signup: string }) {
  const [scrolled, setScrolled] = useState(false)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24)
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])
  const solid = scrolled || open
  const link = cn('rounded-full px-3 py-2 text-sm font-medium transition', solid ? 'text-muted hover:bg-hover hover:text-strong' : 'text-white/90 hover:bg-white/15 hover:text-white')
  return (
    <header className="sticky top-0 z-30 h-20 px-3 pt-3">
      <div className={cn('mx-auto flex max-w-6xl items-center gap-2 rounded-full px-3 py-2 transition sm:px-4',
        solid ? 'border border-border bg-surface/90 shadow-card backdrop-blur-xl' : 'border border-transparent')}>
        <a href="#overview" className="mr-auto rounded-full" onClick={() => setOpen(false)}><Logo light={!solid} /></a>
        <nav aria-label="Main" className="hidden items-center gap-1 md:flex">
          {NAV.map((n) => <a key={n.href} href={n.href} className={link}>{n.label}</a>)}
        </nav>
        <div className="ml-auto flex items-center gap-1 md:ml-4">
          {site.catalogue && <Link to="/hotels" className={cn(link, 'max-lg:hidden')}>Find a stay</Link>}
          <a href={hrefOn('app', '/admin/login')} className={cn(link, 'max-sm:hidden')}>Sign in</a>
          <a href={signup} className={cn('inline-flex h-10 shrink-0 items-center whitespace-nowrap rounded-full px-4 text-sm font-semibold transition',
            solid ? 'bg-primary text-white hover:bg-primary-hover' : 'bg-white text-black hover:bg-white/90')}>
            <span className="sm:hidden">Free trial</span><span className="max-sm:hidden">Start your free trial</span>
          </a>
          <button type="button" aria-label={open ? 'Close menu' : 'Open menu'} aria-expanded={open} onClick={() => setOpen((o) => !o)}
            className={cn('grid size-10 place-items-center rounded-full md:hidden', solid ? 'text-strong hover:bg-hover' : 'text-white hover:bg-white/15')}>
            {open ? <X className="size-5" /> : <Menu className="size-5" />}
          </button>
        </div>
      </div>
      {open && (
        <nav aria-label="Main" className="mx-auto mt-2 max-w-6xl rounded-3xl border border-border bg-surface p-2 shadow-soft md:hidden">
          {NAV.map((n) => (
            <a key={n.href} href={n.href} onClick={() => setOpen(false)} className="block rounded-2xl px-4 py-3 font-medium text-strong hover:bg-hover">{n.label}</a>
          ))}
          {site.catalogue && <Link to="/hotels" className="block rounded-2xl px-4 py-3 font-medium text-strong hover:bg-hover">Find a stay</Link>}
          <a href={hrefOn('app', '/admin/login')} className="block rounded-2xl px-4 py-3 font-medium text-strong hover:bg-hover">Sign in</a>
        </nav>
      )}
    </header>
  )
}

function Pricing({ signup }: { signup: string }) {
  const [code, setCode] = useState(guessCountry)
  const [family, setFamily] = useState<PlanFamily>('hotel')
  const country = COUNTRIES.find((c) => c.code === code) ?? COUNTRIES[0]
  const plans = plansFor(family)
  return (
    <section id="pricing" className="mx-auto max-w-6xl scroll-mt-28 px-4 pt-24 sm:px-8">
      <div className="flex flex-col gap-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <Tag>Pricing</Tag>
          <h2 className="mt-4 text-3xl font-semibold tracking-tight text-strong sm:text-4xl">Pick the plan that fits</h2>
          <p className="mt-2 text-muted">Every plan but Enterprise begins with {TRIAL_DAYS} days free. No card needed to try it.</p>
        </div>
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="font-medium text-strong">Prices for</span>
          <span className="relative">
            <Globe aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted" />
            <select value={country.code} onChange={(e) => setCode(e.target.value)}
              className="h-11 w-full min-w-56 appearance-none rounded-full border border-border bg-surface pl-10 pr-10 font-semibold text-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus">
              {COUNTRIES.map((c) => <option key={c.code} value={c.code}>{c.name} ({c.currency})</option>)}
            </select>
            <ChevronDown aria-hidden className="pointer-events-none absolute right-3.5 top-1/2 size-4 -translate-y-1/2 text-muted" />
          </span>
        </label>
      </div>
      <div role="group" aria-label="What do you run?" className="mt-8 inline-flex rounded-full border border-border bg-surface p-1">
        {([['hotel', 'Hotels', Building2], ['shortlet', 'Shortlets', KeyRound]] as const).map(([id, label, Icon]) => (
          <button key={id} type="button" aria-pressed={family === id} onClick={() => setFamily(id)}
            className={cn('inline-flex h-10 items-center gap-2 rounded-full px-5 text-sm font-semibold transition', family === id ? 'bg-primary text-white' : 'text-muted hover:text-strong')}>
            <Icon className="size-4" /> {label}
          </button>
        ))}
      </div>
      <p className="mt-3 text-sm text-muted">{family === 'hotel' ? 'For hotels, guest houses and hostels.' : 'For apartments and homes let by the night.'}</p>
      <div className={cn('mt-6 grid gap-5', plans.length === 4 ? 'sm:grid-cols-2 xl:grid-cols-4' : 'lg:grid-cols-3')}>
        {plans.map((p) => {
          const amount = p.id === 'enterprise' ? null : country.prices[p.id] ?? null
          return (
            <div key={p.id} className={cn('flex flex-col rounded-[28px] border bg-surface p-6', p.popular ? 'border-primary shadow-soft' : 'border-border')}>
              <div className="flex items-center justify-between gap-2">
                <p className="text-lg font-semibold text-strong">{p.name}</p>
                {p.popular && <span className="inline-flex items-center gap-1 rounded-full bg-primary-soft px-2.5 py-1 text-xs font-semibold text-primary"><Star className="size-3 fill-current" /> Popular</span>}
              </div>
              <p className="mt-1 text-xs font-semibold uppercase tracking-wide text-primary">{p.kind}</p>
              <p className="mt-3 text-sm text-muted">{p.forWho}</p>
              <p className="mt-6">
                {amount == null
                  ? <span className="text-3xl font-bold text-strong">Let's talk</span>
                  : <><span className="text-4xl font-bold text-strong">{money(amount, country.currency)}</span><span className="text-sm text-muted"> /month</span></>}
              </p>
              {amount == null
                ? <Link to="/contact" className="mt-6 inline-flex h-11 items-center justify-center rounded-full bg-surface-3 text-sm font-semibold text-strong hover:bg-border">Contact us</Link>
                : <a href={signup} className={cn('mt-6 inline-flex h-11 items-center justify-center rounded-full text-sm font-semibold',
                    p.popular ? 'bg-text text-surface hover:opacity-90' : 'bg-surface-3 text-strong hover:bg-border')}>Start {TRIAL_DAYS}-day free trial</a>}
              <ul className="mt-6 space-y-3 border-t border-border pt-6 text-sm">
                {p.points.map((t) => <Bullet key={t}>{t.replace('.roomsville.com', `.${site.root ?? 'roomsville.com'}`)}</Bullet>)}
              </ul>
            </div>
          )
        })}
      </div>
      {country.placeholder && family === 'hotel' && <p className="mt-4 text-center text-xs text-subtle">Prices for {country.name} are a guide and may change.</p>}
    </section>
  )
}

/** A phone showing a hotel's own booking site, built from the theme (no screenshot to go stale). */
function PhoneMock({ small }: { small?: boolean }) {
  return (
    <div aria-hidden className={cn('absolute left-1/2 top-0 -translate-x-1/2 rounded-t-[44px] border-[6px] border-b-0 border-black bg-surface shadow-soft',
      small ? 'w-60' : 'w-[290px] sm:w-[320px]')}>
      <div className="mx-auto mt-2 h-5 w-24 rounded-full bg-black" />
      <div className="px-4 pb-6 pt-3">
        <div className="flex items-center gap-2 rounded-full bg-surface-2 px-3 py-1.5 text-[11px] text-muted">
          <Globe className="size-3" /><span className="truncate">{exampleHost('hotellife')}</span>
        </div>
        <Img src={IMG.exterior} alt="" className="mt-3 aspect-[16/9] w-full rounded-2xl" />
        <div className="mt-3 flex items-start justify-between text-left">
          <div>
            <p className="font-bold text-strong">Hotel Life</p>
            <p className="text-xs text-muted">Victoria Island, Lagos</p>
          </div>
          <span className="flex items-center gap-1 text-xs font-semibold text-strong"><Star className="size-3.5 fill-warning text-warning" /> 4.8</span>
        </div>
        {[['Deluxe King', '2 left tonight'], ['Family Suite', 'Free for your dates']].map(([room, note]) => (
          <div key={room} className="mt-3 flex items-center justify-between rounded-2xl border border-border p-3 text-left">
            <div><p className="text-sm font-semibold text-strong">{room}</p><p className="text-xs text-success">{note}</p></div>
            <span className="rounded-full bg-primary px-3 py-1.5 text-xs font-semibold text-white">Reserve</span>
          </div>
        ))}
        <div className="mt-3 flex items-center gap-2 rounded-2xl bg-primary-soft p-3 text-left">
          <Mail className="size-4 text-primary" /><p className="text-xs text-text">Manage your stay from the link in your email</p>
        </div>
      </div>
    </div>
  )
}

function Tag({ children }: { children: ReactNode }) {
  return <p className="inline-flex rounded-full bg-primary-soft px-3 py-1 text-xs font-semibold text-primary">{children}</p>
}

function SectionHead({ tag, title, text }: { tag: string; title: ReactNode; text?: string }) {
  return (
    <div className="text-center">
      <Tag>{tag}</Tag>
      <h2 className="mt-4 text-3xl font-semibold tracking-tight text-strong sm:text-4xl">{title}</h2>
      {text && <p className="mx-auto mt-3 max-w-lg text-muted">{text}</p>}
    </div>
  )
}

/** A step card with a tab-shaped top holding a small picture of that step. */
function StepCard({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <li className="relative pt-5">
      <span aria-hidden className="absolute left-0 top-0 h-8 w-28 rounded-t-3xl bg-primary-tint" />
      <div className="relative rounded-[28px] rounded-tl-none bg-primary-tint p-3">
        <div aria-hidden className="h-44 rounded-2xl bg-primary-soft p-4">{children}</div>
        <div className="mt-3 rounded-2xl bg-surface p-4">
          <p className="font-semibold text-strong">{title}</p>
          <p className="mt-1 text-sm text-muted">{text}</p>
        </div>
      </div>
    </li>
  )
}

function Point({ icon, title, text }: { icon: ReactNode; title: string; text: string }) {
  return (
    <div className="rounded-[28px] border border-border bg-surface p-6">
      <div className="grid size-10 place-items-center rounded-2xl bg-primary-soft text-primary">{icon}</div>
      <p className="mt-4 font-semibold text-strong">{title}</p>
      <p className="mt-1 text-sm text-muted">{text}</p>
    </div>
  )
}

function Bullet({ children }: { children: ReactNode }) {
  return (
    <li className="flex gap-2.5 text-text">
      <span className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full bg-primary text-white"><Check className="size-3" strokeWidth={3} /></span>
      <span>{children}</span>
    </li>
  )
}

function Faq({ q, open, children }: { q: string; open?: boolean; children: ReactNode }) {
  return (
    <details open={open} className="group rounded-2xl border border-border bg-surface px-5 py-4 open:border-primary/30 open:bg-primary-soft">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 rounded-xl text-sm font-semibold text-strong focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-focus">
        {q}<ChevronDown className="size-4 shrink-0 text-muted transition group-open:rotate-180" />
      </summary>
      <p className="mt-3 text-sm text-muted">{children}</p>
    </details>
  )
}
