/**
 * A hotel preview (/preview#<code>): what a hotel's booking site could look like, sent to its owner before they sign up.
 * Always plain that Roomsville made it, that it isn't the hotel's website and that rooms, prices and photos are examples.
 * Nothing here holds a room or takes a booking, and search engines are asked not to list it.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowRight, BedDouble, CalendarDays, CreditCard, Info, Link2Off, MapPin, MessageCircle, Phone, Users } from 'lucide-react'
import { LoadingSpinner } from '../components/shared'
import { Button, Img, Logo, Modal } from '../components/ui'
import { ApiRequestError } from '../lib/http'
import { previewsApi } from '../lib/preview-api'
import { COUNTRIES, TRIAL_DAYS } from '../lib/plans'
import { IMG } from '../lib/seed'
import { useDocumentTitle, useSite } from '../lib/site'
import { hrefOn, site as address } from '../lib/tenant'
import type { HotelPreviewPage } from '../lib/types'
import { cn, money, telHref, whatsappHref } from '../lib/utils'

const wrap = 'mx-auto max-w-7xl px-4 sm:px-8'
const heading = 'text-3xl font-bold tracking-tight text-strong sm:text-4xl'
const small = (src: string) => src.replace('w=1200', 'w=800')
const goTo = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' })

/** The same example rooms and naira prices a new property starts with (app.sample_prices), plus a suite. */
const ROOMS = [
  { name: 'Standard Room', price: 35_000, beds: '1 queen bed', sleeps: 'Sleeps 2', photo: IMG.room1 },
  { name: 'Deluxe Room', price: 55_000, beds: '1 king bed', sleeps: 'Sleeps 4', photo: IMG.room3 },
  { name: 'Family Suite', price: 80_000, beds: '2 queen beds', sleeps: 'Sleeps 5', photo: IMG.room5 },
]
const STEPS = [
  { icon: CalendarDays, title: 'Pick dates', text: 'Guests see which rooms are free, day or night.' },
  { icon: BedDouble, title: 'Choose a room', text: 'Your rooms, your prices and your photos.' },
  { icon: CreditCard, title: 'Pay or reserve', text: 'They pay online, or reserve and pay when they arrive.' },
]

const codeFromAddress = () => window.location.hash.slice(1).trim().toLowerCase()

export function PreviewPage() {
  const [code, setCode] = useState(codeFromAddress)
  useEffect(() => {
    const onHash = () => setCode(codeFromAddress())
    window.addEventListener('hashchange', onHash)
    const robots = document.createElement('meta')
    robots.name = 'robots'
    robots.content = 'noindex, nofollow'
    document.head.append(robots)
    return () => { window.removeEventListener('hashchange', onHash); robots.remove() }
  }, [])
  const complete = /^[0-9a-f]{16}$/.test(code)
  const { data, error, isPending, refetch } = useQuery({
    queryKey: ['preview', code], queryFn: () => previewsApi.open(code), enabled: complete, staleTime: Infinity,
    retry: (n, e) => n < 2 && !(e instanceof ApiRequestError && [400, 404, 410].includes(e.status)),
  })

  if (complete && isPending) return <div className="grid min-h-screen place-items-center"><LoadingSpinner label="Opening the preview" /></div>
  if (data) return <Preview hotel={data} />
  const status = error instanceof ApiRequestError ? error.status : null
  const gone = !complete || status === 404 || status === 410
  return (
    <main className="grid min-h-screen place-items-center bg-bg p-6 text-center">
      <div className="max-w-md">
        <div className="flex justify-center"><Logo /></div>
        <span className="mx-auto mt-10 grid size-16 place-items-center rounded-3xl bg-primary-soft text-primary"><Link2Off className="size-7" /></span>
        <h1 className="mt-6 text-3xl font-extrabold tracking-tight text-strong">
          {!complete ? "This link isn't complete" : status === 410 ? 'This preview has expired' : gone ? "This preview isn't here" : "We couldn't open the preview"}
        </h1>
        <p className="mt-3 text-muted">
          {!complete ? 'Part of the link is missing. Copy the whole link from the message we sent you.'
            : status === 410 ? 'Ask us for a new link, and we will send you one.' : error instanceof Error ? error.message : 'Check your connection, then try again.'}
        </p>
        <div className="mt-8 flex justify-center gap-4">
          {!gone && <Button onClick={() => void refetch()}>Try again</Button>}
          <a href={hrefOn('marketing')} className="self-center text-sm font-semibold text-primary hover:underline">Go to Roomsville →</a>
        </div>
      </div>
    </main>
  )
}

function Preview({ hotel }: { hotel: HotelPreviewPage }) {
  const { site } = useSite()
  useDocumentTitle(`Preview for ${hotel.name}`)
  const [notice, setNotice] = useState(false)
  const from = Math.min(...ROOMS.map((r) => r.price))
  const book = () => setNotice(true)

  return (
    <div className="min-h-screen bg-bg pb-16">
      <div role="note" className="sticky top-0 z-30 border-b border-border bg-primary-soft">
        <p className={cn(wrap, 'flex items-start justify-center gap-2 py-2.5 text-sm text-text sm:items-center')}>
          <Info className="mt-0.5 size-4 shrink-0 text-primary sm:mt-0" />
          <span><strong className="text-strong">Preview made by {site.siteName}.</strong> This is not the website of {hotel.name}. Rooms, prices and photos are examples, and booking is off.</span>
        </p>
      </div>

      <header className={cn(wrap, 'flex items-center justify-between gap-4 py-4')}>
        <p className="min-w-0 truncate text-lg font-bold text-strong">{hotel.name}</p>
        <nav aria-label="Preview" className="flex shrink-0 items-center gap-5 text-sm font-semibold text-muted">
          <button type="button" onClick={() => goTo('rooms')} className="hover:text-strong max-sm:hidden">Rooms</button>
          <button type="button" onClick={() => goTo('how')} className="hover:text-strong max-sm:hidden">How it works</button>
          <button type="button" onClick={() => goTo('yours')} className="rounded-full bg-primary px-4 py-2 text-white hover:bg-primary-hover">Make it yours</button>
        </nav>
      </header>

      <main>
        <section className="mx-auto max-w-[88rem] px-2 sm:px-4">
          <div className="relative isolate flex min-h-[520px] items-center overflow-hidden rounded-[32px] px-6 py-14 sm:rounded-[40px] sm:px-16 lg:min-h-[600px]">
            <Img src={IMG.exterior} alt="An example hotel photo" eager className="absolute inset-0 -z-10 size-full" />
            <div className="absolute inset-0 -z-10 bg-gradient-to-r from-black/75 via-black/45 to-black/15" />
            <div className="max-w-2xl text-white">
              <p className="text-xs font-semibold uppercase tracking-[0.2em] text-white/85">Welcome to</p>
              <h1 className="mt-4 break-words text-4xl font-bold leading-[1.05] tracking-tight sm:text-6xl">{hotel.name}</h1>
              <p className="mt-5 max-w-xl text-base text-white/90 sm:text-lg">Your own words go here: what makes your hotel worth the trip.</p>
              <p className="mt-4 inline-flex items-center gap-2 text-white/90"><MapPin className="size-5" />{hotel.area}</p>
              <div className="mt-9">
                <button type="button" onClick={() => goTo('rooms')} className="inline-flex h-12 items-center gap-2 rounded-full bg-primary px-7 text-sm font-semibold text-white shadow-lg hover:bg-primary-hover">
                  See the rooms <ArrowRight className="size-4" />
                </button>
              </div>
            </div>
          </div>
        </section>

        <Section id="rooms" title="Our rooms" text={`Example rooms, from ${money(from, 'NGN')} a night. Yours replace them.`}>
          <ul className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {ROOMS.map((r) => (
              <li key={r.name} className="flex flex-col">
                <div className="relative overflow-hidden rounded-[26px]">
                  <Img src={small(r.photo)} alt={`Example photo of a ${r.name.toLowerCase()}`} className="aspect-[4/3] w-full" />
                  <span className="absolute left-3 top-3 rounded-full bg-black/60 px-3 py-1.5 text-xs font-semibold text-white">Example</span>
                  <span className="absolute right-3 top-3 rounded-full bg-primary px-3 py-1.5 text-xs font-semibold text-white">{money(r.price, 'NGN')} /night</span>
                </div>
                <div className="flex items-end justify-between gap-3 px-2 pt-3">
                  <div>
                    <h3 className="text-lg font-semibold text-strong">{r.name}</h3>
                    <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
                      <span className="inline-flex items-center gap-1.5"><Users className="size-3.5" />{r.sleeps}</span>
                      <span className="inline-flex items-center gap-1.5"><BedDouble className="size-3.5" />{r.beds}</span>
                    </p>
                  </div>
                  <Button size="sm" onClick={book} aria-label={`Book the ${r.name}`}>Book</Button>
                </div>
              </li>
            ))}
          </ul>
        </Section>

        <Section id="how" title="How your guests would book" text="At any hour, from any phone.">
          <ol className="grid gap-4 md:grid-cols-3">
            {STEPS.map((s, i) => (
              <li key={s.title} className="rounded-[28px] bg-surface-2 p-7">
                <span className="grid size-12 place-items-center rounded-full bg-bg text-primary shadow-card"><s.icon className="size-5" /></span>
                <p className="mt-5 text-lg font-semibold text-strong">{i + 1}. {s.title}</p>
                <p className="mt-1 text-sm text-muted">{s.text}</p>
              </li>
            ))}
          </ol>
        </Section>

        <MakeItYours hotel={hotel} />
      </main>

      <Modal open={notice} onClose={() => setNotice(false)} title="Booking is off in this preview">
        <p className="text-sm text-muted">On your real site, your guest would pick dates here and pay or reserve. You and your front desk would see the booking straight away.</p>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="outline" onClick={() => setNotice(false)}>Keep looking</Button>
          <Button onClick={() => { setNotice(false); goTo('yours') }}>Make it yours</Button>
        </div>
      </Modal>
    </div>
  )
}

function Section({ id, title, text, children }: { id: string; title: string; text: string; children: ReactNode }) {
  return (
    <section id={id} className={cn(wrap, 'scroll-mt-16 space-y-6 pt-14')}>
      <div>
        <h2 className={heading}>{title}</h2>
        <p className="mt-2 text-sm text-muted">{text}</p>
      </div>
      {children}
    </section>
  )
}

/** For the owner: the address, the price, and how to reach us (or ask for the preview to be taken down). */
function MakeItYours({ hotel }: { hotel: HotelPreviewPage }) {
  const { site } = useSite()
  const { phone, email } = site.contact
  const nigeria = COUNTRIES.find((c) => c.code === 'NG')!
  const chat = phone ? whatsappHref(phone, 'NGN') : null
  const hello = encodeURIComponent(`Hello, I saw the ${site.siteName} preview for ${hotel.name}.`)
  const outline = 'inline-flex h-12 items-center gap-2 rounded-full border border-border-strong bg-surface px-6 text-sm font-semibold text-text hover:bg-hover'
  return (
    <section id="yours" className={cn(wrap, 'scroll-mt-16 pt-14')}>
      <div className="rounded-[32px] border border-border bg-surface p-7 shadow-card sm:p-12">
        <h2 className={heading}>Do you run {hotel.name}?</h2>
        <p className="mt-3 max-w-2xl text-muted">
          We can set this up with you, using your rooms, prices, logo and photos.
          {hotel.slug && <> Your address could be <strong className="break-all text-strong">{hotel.slug}.{address.root ?? 'roomsville.com'}</strong>, which is free right now.</>}
          {' '}It goes live only when you say so.
        </p>
        <ul className="mt-5 list-disc space-y-1 pl-5 text-sm text-text">
          <li>Free for {TRIAL_DAYS} days, no card needed</li>
          <li>Then {money(nigeria.prices.starter!, nigeria.currency)} a month for one property</li>
          <li>No commission to {site.siteName}. Paystack's fee applies to online payments</li>
        </ul>
        <div className="mt-8 flex flex-wrap gap-3">
          {chat && (
            <a href={`${chat}?text=${hello}`} target="_blank" rel="noreferrer" className="inline-flex h-12 items-center gap-2 rounded-full bg-primary px-6 text-sm font-semibold text-white hover:bg-primary-hover">
              <MessageCircle className="size-4" /> Chat on WhatsApp
            </a>
          )}
          {phone && <a href={telHref(phone)} className={outline}><Phone className="size-4" /> Call {phone}</a>}
          <a href={hrefOn('app', '/signup')} className={outline}>Start the free trial <ArrowRight className="size-4" /></a>
        </div>
        <p className="mt-8 text-sm text-muted">
          Only people with this link can open this page. Don't want it?{' '}
          {email ? <a href={`mailto:${email}?subject=${encodeURIComponent(`Remove the preview for ${hotel.name}`)}`} className="font-semibold text-primary hover:underline">Ask us to remove it</a>
            : <a href={hrefOn('marketing', '/contact')} className="font-semibold text-primary hover:underline">Ask us to remove it</a>}.
        </p>
      </div>
    </section>
  )
}
