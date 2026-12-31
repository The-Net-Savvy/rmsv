import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getRouteApi } from '@tanstack/react-router'
import { BedDouble, CalendarSearch, Clock, ExternalLink, PauseCircle, Search, Users, WifiOff } from 'lucide-react'
import { DateRangeField, GuestPicker, type Party } from '../components/public/SearchFields'
import { ApiRequestError } from '../lib/http'
import { publicApi } from '../lib/public-api'
import { publicHotelQuery } from '../lib/public-queries'
import { DEFAULT_PARTY, nightsLabel, staySearch, stayProblem, type StaySearch } from '../lib/search'
import { hrefOn, site } from '../lib/tenant'
import { theme } from '../lib/theme'
import type { PublicRoomType, Stay } from '../lib/types'
import { cn, money } from '../lib/utils'

const routeApi = getRouteApi('/widget')
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/

export interface WidgetSearch extends StaySearch {
  /** The property's address: only read in single-site mode (a property site is always its own property). */
  hotel?: string
  theme?: 'light' | 'dark'
  /** 'same' opens the booking in the embedding page itself instead of a new tab. */
  open?: 'same'
  /** The loader's id for this frame, echoed in resize messages so several widgets can share a page. */
  frame?: string
}

export function parseWidgetSearch(s: Record<string, unknown>, stay: StaySearch): WidgetSearch {
  return {
    ...stay,
    hotel: typeof s.hotel === 'string' && SLUG.test(s.hotel) && s.hotel.length <= 63 ? s.hotel : undefined,
    theme: s.theme === 'light' || s.theme === 'dark' ? s.theme : undefined,
    open: s.open === 'same' ? 'same' : undefined,
    frame: typeof s.frame === 'string' && /^[a-z0-9-]{1,40}$/i.test(s.frame) ? s.frame : undefined,
  }
}

/**
 * Stage 18.13: the embeddable booking widget. A hotel's own website loads /widget.js, which puts this page in an
 * iframe. Guests pick dates and guests and see which room types are free; Book opens the room on the property's
 * booking site (a new tab by default), where holds, checkout and payment happen as usual. The widget itself never
 * holds a room or takes money, so it needs no session and works on any website.
 */
export function WidgetPage() {
  const search = routeApi.useSearch()
  const slug = site.kind === 'property' ? site.slug : site.kind === 'single' ? search.hotel ?? null : null

  useLayoutEffect(() => {
    if (search.theme) theme.force(search.theme)
    document.documentElement.classList.add('rv-widget')
    return () => document.documentElement.classList.remove('rv-widget')
  }, [search.theme])

  return (
    <Resizing frame={search.frame}>
      {slug ? <WidgetBody slug={slug} search={search} /> : (
        <Message icon={<BedDouble className="size-5" />} title="Booking widget"
          text={site.kind === 'single' ? 'This widget needs a property: add data-hotel="your-address" to the script tag.'
            : "Load the widget from your property's own address (your-hotel.roomsville.com/widget.js)."} />
      )}
    </Resizing>
  )
}

function WidgetBody({ slug, search }: { slug: string; search: WidgetSearch }) {
  const status = useQuery({
    queryKey: ['site-status', slug],
    queryFn: () => publicApi.siteStatus(slug),
    staleTime: 5 * 60_000,
    retry: (n, e) => !(e instanceof ApiRequestError && e.status === 404) && n < 2,
  })
  if (status.isPending) return <Loading />
  if (status.isError) {
    if (status.error instanceof ApiRequestError && status.error.status === 404) {
      return <Message icon={<BedDouble className="size-5" />} title="Property not found" text={`There is no property at the address "${slug}". Check the widget's code.`} />
    }
    return <Message icon={<WifiOff className="size-5" />} title="Couldn't load the booking form" text="Check your connection, then try again."
      action={<button type="button" onClick={() => status.refetch()} className="font-semibold text-primary hover:underline">Try again</button>} />
  }
  const s = status.data
  if (s.status === 'pending') {
    return <Message icon={<Clock className="size-5" />} title={`${s.name}: online booking opens soon`} text="The property is getting its booking site ready. Check back soon." />
  }
  if (s.status !== 'active' || s.locked) {
    return <Message icon={<PauseCircle className="size-5" />} title={`${s.name} isn't taking online bookings right now`} text="Contact the property directly to book or ask about your stay." />
  }
  // Basic (shortlets) is a marketplace listing only.
  if (s.website === false) {
    return <Message icon={<PauseCircle className="size-5" />} title={`${s.name} takes bookings on Roomsville`} text="Its plan doesn't include a booking widget." />
  }
  return <Booking slug={slug} search={search} />
}

function Booking({ slug, search }: { slug: string; search: WidgetSearch }) {
  const ages = search.ages ? search.ages.split(',').map(Number) : []
  const [dates, setDates] = useState({ checkIn: search.checkIn, checkOut: search.checkOut })
  const [party, setParty] = useState<Party>({
    rooms: search.rooms ?? DEFAULT_PARTY.rooms,
    adults: search.adults ?? DEFAULT_PARTY.adults,
    children: search.children ?? ages.length,
    childAges: ages,
  })
  const [stay, setStay] = useState<Stay | null>(() => search.checkIn && search.checkOut ? { checkIn: search.checkIn, checkOut: search.checkOut, ...party } : null)
  const [problem, setProblem] = useState<string | null>(null)
  const hotel = useQuery({ ...publicHotelQuery(slug, stay), placeholderData: (prev) => prev })

  function submit(e: FormEvent) {
    e.preventDefault()
    const next = { ...dates, rooms: party.rooms, adults: party.adults, children: party.children, childAges: party.childAges.filter((a) => a >= 0) }
    const issue = stayProblem(next)
    if (issue) return setProblem(issue)
    if (!next.checkIn || !next.checkOut) return setProblem('Pick your check-in and check-out dates.')
    setProblem(null)
    setStay(next as Stay)
  }

  const h = hotel.data
  const nights = stay ? Math.round((Date.parse(stay.checkOut) - Date.parse(stay.checkIn)) / 86_400_000) : 0
  const target = search.open === 'same' ? '_top' : '_blank'
  const qs = (extra = '') => {
    const p = new URLSearchParams(Object.entries(staySearch(stay)).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]))
    const str = p.toString()
    return (str ? `?${str}` : '') + extra
  }
  // A property site is its own home page; a single site has the hotel at /hotels/{slug}.
  const hotelHref = (site.kind === 'property' ? '/' : `/hotels/${slug}`) + qs()
  const roomHref = (t: PublicRoomType) => `/rooms/${t.id}${qs()}`
  const types = h?.roomTypes ?? []

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-subtle">Book direct</p>
          <h1 className="truncate text-lg font-bold text-strong">{h?.name ?? ' '}</h1>
        </div>
        {h?.minPrice != null && <p className="shrink-0 text-right text-xs text-muted">from <span className="text-base font-bold text-strong">{money(h.minPrice, h.currency)}</span> / night</p>}
      </div>

      <form onSubmit={submit} className="grid gap-2 sm:grid-cols-[1.3fr_1fr_auto]" role="search" aria-label="Check availability">
        <DateRangeField checkIn={dates.checkIn} checkOut={dates.checkOut} onChange={(d) => { setProblem(null); setDates(d) }} />
        <GuestPicker party={party} onChange={(p) => { setProblem(null); setParty(p) }} align="right" />
        <button type="submit" className="inline-flex h-14 items-center justify-center gap-2 rounded-2xl bg-primary px-5 font-semibold text-white transition hover:bg-primary-hover">
          <Search className="size-5" /> Check
        </button>
      </form>
      {problem && <p role="alert" className="text-sm font-medium text-danger">{problem}</p>}

      {hotel.isPending ? <Loading /> : hotel.isError ? (
        <p role="alert" className="rounded-2xl bg-danger-soft p-3 text-sm text-strong">{hotel.error.message}</p>
      ) : (
        <section aria-live="polite" aria-busy={hotel.isFetching} className={cn('space-y-2 transition-opacity', hotel.isFetching && 'opacity-60')}>
          <p className="flex items-center gap-1.5 text-xs text-subtle">
            {stay ? <><CalendarSearch className="size-3.5" /> {nightsLabel(nights)} · {stay.adults + stay.children} guest{stay.adults + stay.children === 1 ? '' : 's'} · {stay.rooms} room{stay.rooms === 1 ? '' : 's'}</>
              : <><BedDouble className="size-3.5" /> Pick dates to see what's free</>}
          </p>
          {types.length === 0 ? <p className="rounded-2xl bg-surface-2 p-4 text-center text-sm text-muted">No rooms to book online yet.</p> : (
            <ul className="divide-y divide-border rounded-2xl border border-border">
              {types.map((t) => <RoomRow key={t.id} type={t} currency={h!.currency} stay={stay} href={roomHref(t)} target={target} />)}
            </ul>
          )}
        </section>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <a href={hotelHref} target={target} rel="noopener" className="inline-flex items-center gap-1 font-semibold text-primary hover:underline">
          See photos, reviews and policies <ExternalLink className="size-3" />
        </a>
        <a href={hrefOn('marketing')} target="_blank" rel="noopener" className="text-subtle hover:text-muted">Powered by Roomsville</a>
      </div>
    </div>
  )
}

function RoomRow({ type: t, currency, stay, href, target }: { type: PublicRoomType; currency: string; stay: Stay | null; href: string; target: string }) {
  const free = t.availableRooms ?? null
  const fits = t.fitsParty !== false
  const bookable = !stay || (fits && free !== null && free >= stay.rooms)
  const note = !stay ? null
    : !fits ? 'Too many guests for one room: add a room'
      : free === 0 ? 'Sold out for these dates'
        : free !== null && free < stay.rooms ? `Only ${free} left`
          : free !== null && free <= 3 ? `${free} left` : 'Available'
  return (
    <li className="flex items-center gap-3 px-3 py-3">
      {t.images[0]
        ? <img src={t.images[0]} alt="" className="size-14 shrink-0 rounded-xl object-cover" loading="lazy" />
        : <span className="grid size-14 shrink-0 place-items-center rounded-xl bg-surface-2 text-subtle"><BedDouble className="size-5" /></span>}
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium text-text">{t.name}</p>
        <p className="flex items-center gap-1 text-xs text-subtle"><Users className="size-3" /> Sleeps {t.maxAdults + t.maxChildren}{t.beds ? ` · ${t.beds}` : ''}</p>
        {note && <p className={cn('text-xs font-medium', bookable ? 'text-success' : 'text-danger')}>{note}</p>}
      </div>
      <div className="shrink-0 text-right">
        <p className="text-sm font-bold text-strong">{money(Number(t.basePrice), currency)}</p>
        <p className="text-[11px] text-subtle">per night</p>
      </div>
      {bookable
        ? <a href={href} target={target} rel="noopener" className="shrink-0 rounded-xl bg-primary px-3 py-2 text-sm font-semibold text-white hover:bg-primary-hover">{stay ? 'Book' : 'View'}</a>
        : <span className="shrink-0 rounded-xl bg-surface-3 px-3 py-2 text-sm font-semibold text-subtle">Book</span>}
    </li>
  )
}

/** Tells the embedding page how tall the widget is (popovers included), so the iframe never scrolls. */
function Resizing({ frame, children }: { frame?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el || window.parent === window) return
    let last = 0
    const send = () => {
      let bottom = el.getBoundingClientRect().bottom
      el.querySelectorAll('[role="dialog"]').forEach((d) => { bottom = Math.max(bottom, d.getBoundingClientRect().bottom + 12) })
      const height = Math.ceil(bottom + window.scrollY)
      if (height === last) return
      last = height
      // Only a height is sent, so any origin may read it: the loader checks that it came from this site.
      window.parent.postMessage({ type: 'roomsville:resize', frame, height }, '*')
    }
    const resize = new ResizeObserver(send)
    resize.observe(el)
    const mutate = new MutationObserver(() => requestAnimationFrame(send))
    mutate.observe(el, { childList: true, subtree: true })
    send()
    return () => { resize.disconnect(); mutate.disconnect() }
  }, [frame])
  return <div ref={ref} className="rounded-3xl border border-border bg-surface p-4 text-text sm:p-5">{children}</div>
}

function Loading() {
  return (
    <div className="grid place-items-center py-8" role="status" aria-label="Loading">
      <span className="size-6 animate-spin rounded-full border-[3px] border-focus border-t-primary" />
    </div>
  )
}

function Message({ icon, title, text, action }: { icon: ReactNode; title: string; text: string; action?: ReactNode }) {
  return (
    <div className="flex items-start gap-3 py-2">
      <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-primary-soft text-primary">{icon}</span>
      <div className="min-w-0 text-sm">
        <p className="font-semibold text-strong">{title}</p>
        <p className="mt-0.5 text-muted">{text}</p>
        {action && <div className="mt-2">{action}</div>}
      </div>
    </div>
  )
}
