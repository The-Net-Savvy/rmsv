import { useQuery } from '@tanstack/react-query'
import { getRouteApi, Link } from '@tanstack/react-router'
import { SlidersHorizontal, X } from 'lucide-react'
import { ErrorNote, Select, Skeleton } from '../../components/ui'
import { ListPagination } from '../../components/shared'
import { HotelCard } from '../../components/public/HotelCard'
import { SearchBar } from '../../components/public/SearchBar'
import { hotelAmenitiesQuery, hotelSearchQuery, hotelsByIdsQuery } from '../../lib/public-queries'
import { usePropertySite } from '../../lib/property-site'
import { useDocumentTitle } from '../../lib/site'
import { guestsLabel, hotelQueryFrom, nightsLabel, stayFromSearch, staySearch, type HotelsSearch } from '../../lib/search'
import { PROPERTY_TYPES } from '../../lib/property-types'
import { site as tenant } from '../../lib/tenant'
import type { HotelSort, PropertyType } from '../../lib/types'
import { cn, fmtRange, money, nightsBetween } from '../../lib/utils'

const routeApi = getRouteApi('/_public/hotels')
const PAGE_SIZE = 9

const SORT_LABEL: Record<HotelSort, string> = {
  name: 'Name (A–Z)', price_asc: 'Price: low to high', price_desc: 'Price: high to low', rating: 'Guest rating',
}
/** Price caps per filter currency: hotels price in their own currency, so a filter compares within one. */
const PRICE_CAPS: Record<string, number[]> = {
  USD: [150, 250, 400, 700, 1000],
  EUR: [150, 250, 400, 700, 1000],
  NGN: [50_000, 100_000, 200_000, 400_000, 800_000],
  GHS: [2_000, 4_000, 6_000, 10_000, 15_000],
  KES: [20_000, 35_000, 50_000, 90_000, 130_000],
  ZAR: [2_500, 4_500, 7_000, 12_000, 18_000],
}
const FILTER_CURRENCIES = Object.keys(PRICE_CAPS)
/** The marketplace is mostly Nigerian for now; a single site keeps dollars, as its sample hotels do. */
const DEFAULT_CURRENCY = tenant.kind === 'marketing' ? 'NGN' : 'USD'
const typePlural = (id: PropertyType) => PROPERTY_TYPES.find((t) => t.id === id)!.plural

export function HotelsPage() {
  const search = routeApi.useSearch()
  const navigate = routeApi.useNavigate()
  const query = hotelQueryFrom(search, PAGE_SIZE)
  const { data, isPending, isFetching, error } = useQuery(hotelSearchQuery(query))
  const stay = stayFromSearch(search)
  const nights = stay ? nightsBetween(stay.checkIn, stay.checkOut) : undefined

  /** Change filters; any change goes back to page 1. */
  const update = (patch: Partial<HotelsSearch>) =>
    navigate({ search: (prev: HotelsSearch) => ({ ...prev, ...patch, page: 'page' in patch ? patch.page : undefined }) })

  const active = [
    search.q && { label: `“${search.q}”`, clear: { q: undefined } },
    search.maxPrice && { label: `Up to ${money(search.maxPrice, search.currency ?? DEFAULT_CURRENCY)}`, clear: { maxPrice: undefined } },
    search.type && { label: typePlural(search.type), clear: { type: undefined } },
    search.minStars && { label: `${search.minStars}+ stars`, clear: { minStars: undefined } },
    ...(search.amenities?.split(',') ?? []).map((code) => ({
      label: code.charAt(0).toUpperCase() + code.slice(1).replace(/-/g, ' '),
      clear: { amenities: search.amenities!.split(',').filter((a) => a !== code).join(',') || undefined },
    })),
  ].filter(Boolean) as { label: string; clear: Partial<HotelsSearch> }[]

  return (
    <div className="mx-auto max-w-7xl px-4 pt-6 sm:px-8">
      <SearchBar key={JSON.stringify(staySearch(stay)) + (search.q ?? '')} initial={search} compact />

      <div className="mt-8 grid gap-8 lg:grid-cols-[260px_minmax(0,1fr)]">
        <Filters search={search} update={update} />

        <section aria-live="polite" aria-busy={isFetching}>
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-strong">
                {isPending ? 'Searching…' : `${data?.total ?? 0} propert${data?.total === 1 ? 'y' : 'ies'}`}
                {search.q ? <span className="font-normal text-muted"> for “{search.q}”</span> : null}
              </h1>
              {stay && (
                <p className="mt-1 text-sm text-muted">
                  {fmtRange(stay.checkIn, stay.checkOut)} · {nightsLabel(nights!)} · {guestsLabel(stay)} · with free rooms for your party
                </p>
              )}
            </div>
            <label className="flex items-center gap-2 text-sm text-muted">
              Sort
              <Select wrapperClassName="w-48" value={search.sort ?? 'name'} onChange={(e) => update({ sort: e.target.value as HotelSort })}>
                {Object.entries(SORT_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </Select>
            </label>
          </div>

          {active.length > 0 && (
            <div className="mb-5 flex flex-wrap gap-2">
              {active.map((f) => (
                <button key={f.label} type="button" onClick={() => update(f.clear)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-1.5 text-sm text-text hover:border-border-strong">
                  {f.label} <X className="size-3.5" />
                </button>
              ))}
              <button type="button" className="px-2 text-sm font-semibold text-primary"
                onClick={() => update({ q: undefined, type: undefined, maxPrice: undefined, currency: undefined, minStars: undefined, amenities: undefined })}>Clear all</button>
            </div>
          )}

          {error ? (
            <ErrorNote>{error.message}</ErrorNote>
          ) : isPending ? (
            <div className="grid gap-6 sm:grid-cols-2 xl:grid-cols-3">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-80 rounded-[28px]" />)}</div>
          ) : data.items.length === 0 ? (
            <div className="rounded-[28px] bg-surface p-10 text-center">
              <p className="text-lg font-semibold text-strong">No properties match</p>
              <p className="mt-1 text-sm text-muted">
                {stay ? 'Nothing has enough free rooms for your party on those dates. Try other dates, fewer rooms or fewer filters.' : 'Try a different place or remove a filter.'}
              </p>
              <Link to="/hotels" className="mt-4 inline-block text-sm font-semibold text-primary">See every property</Link>
            </div>
          ) : (
            <>
              <div className={cn('grid gap-6 sm:grid-cols-2 xl:grid-cols-3 transition-opacity', isFetching && 'opacity-60')}>
                {data.items.map((h) => <HotelCard key={h.id} hotel={h} stay={staySearch(stay)} nights={nights} />)}
              </div>
              <ListPagination className="mt-8" page={data.page} pageSize={data.pageSize} total={data.total} noun="properties"
                onPageChange={(page) => { update({ page }); window.scrollTo({ top: 0, behavior: 'smooth' }) }} />
            </>
          )}
        </section>
      </div>
    </div>
  )
}

function Filters({ search, update }: { search: HotelsSearch; update: (p: Partial<HotelsSearch>) => void }) {
  const currency = search.currency ?? DEFAULT_CURRENCY
  const { data: amenities = [] } = useQuery(hotelAmenitiesQuery())
  const chosen = search.amenities?.split(',') ?? []
  const toggleAmenity = (code: string) => {
    const next = chosen.includes(code) ? chosen.filter((c) => c !== code) : [...chosen, code]
    update({ amenities: next.length ? next.join(',') : undefined })
  }
  const box = 'rounded-[24px] bg-surface p-5 shadow-card'
  return (
    <aside className="space-y-4" aria-label="Filters">
      <p className="flex items-center gap-2 text-sm font-semibold text-strong"><SlidersHorizontal className="size-4" /> Filters</p>
      <div className={box}>
        <p className="mb-3 text-sm font-semibold text-strong">Property type</p>
        <div className="flex flex-wrap gap-2">
          {PROPERTY_TYPES.map((t) => (
            <button key={t.id} type="button" aria-pressed={search.type === t.id} onClick={() => update({ type: search.type === t.id ? undefined : t.id })}
              className={cn('rounded-full border px-3 py-1.5 text-sm transition', search.type === t.id ? 'border-primary bg-primary text-white' : 'border-border text-text hover:border-border-strong')}>
              {t.plural}
            </button>
          ))}
        </div>
      </div>
      <div className={box}>
        <div className="mb-3 flex items-center justify-between gap-2">
          <p className="text-sm font-semibold text-strong">Price per night</p>
          <Select aria-label="Currency of the price filter" value={currency} wrapperClassName="w-24 shrink-0" className="h-8 py-0 text-xs"
            onChange={(e) => update({ currency: e.target.value, maxPrice: undefined })}>
            {FILTER_CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </Select>
        </div>
        <div className="flex flex-wrap gap-2">
          {(PRICE_CAPS[currency] ?? PRICE_CAPS.USD!).map((cap) => (
            <button key={cap} type="button" aria-pressed={search.maxPrice === cap}
              onClick={() => update({ maxPrice: search.maxPrice === cap ? undefined : cap, currency })}
              className={cn('rounded-full border px-3 py-1.5 text-sm transition', search.maxPrice === cap ? 'border-primary bg-primary text-white' : 'border-border text-text hover:border-border-strong')}>
              ≤ {money(cap, currency)}
            </button>
          ))}
        </div>
        {search.maxPrice !== undefined && <p className="mt-2 text-xs text-subtle">Only properties that price in {currency} are shown while this is on.</p>}
      </div>
      <div className={box}>
        <p className="mb-3 text-sm font-semibold text-strong">Star rating</p>
        <div className="flex flex-wrap gap-2">
          {[3, 4, 5].map((n) => (
            <button key={n} type="button" aria-pressed={search.minStars === n}
              onClick={() => update({ minStars: search.minStars === n ? undefined : n })}
              className={cn('rounded-full border px-3 py-1.5 text-sm transition', search.minStars === n ? 'border-primary bg-primary text-white' : 'border-border text-text hover:border-border-strong')}>
              {n}★ & up
            </button>
          ))}
        </div>
      </div>
      {amenities.length > 0 && (
        <fieldset className={box}>
          <legend className="sr-only">Amenities</legend>
          <p className="mb-3 text-sm font-semibold text-strong">Amenities</p>
          <div className="space-y-2">
            {amenities.map((a) => (
              <label key={a.code} className="flex cursor-pointer items-center gap-2.5 text-sm text-text">
                <input type="checkbox" checked={chosen.includes(a.code)} onChange={() => toggleAmenity(a.code)} className="size-4 accent-[var(--color-primary)]" />
                {a.name}
              </label>
            ))}
          </div>
        </fieldset>
      )}
    </aside>
  )
}

/**
 * Hotels on a group's own property site: only its organization's live properties (from site_status), with no
 * search or filters. Their pages stay on this site. A one-hotel site never gets here (its Rooms are on its home).
 */
export function PropertyHotelsPage() {
  const property = usePropertySite()
  const slugs = property?.properties.map((p) => p.slug) ?? []
  const { data, isPending, error } = useQuery({ ...hotelsByIdsQuery(slugs), enabled: slugs.length > 0 })
  useDocumentTitle('Our properties')
  return (
    <div className="mx-auto max-w-7xl px-4 pt-8 sm:px-8">
      <h1 className="text-3xl font-extrabold tracking-tight text-strong sm:text-4xl">Our properties</h1>
      <p className="mt-2 text-muted">Choose one to see its rooms and book your stay.</p>
      <div className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {error ? <div className="sm:col-span-2 lg:col-span-3"><ErrorNote>{error.message}</ErrorNote></div>
          : isPending || !data ? slugs.map((s) => <Skeleton key={s} className="aspect-[4/3] rounded-[28px]" />)
          : data.map((h) => <HotelCard key={h.id} hotel={h} />)}
      </div>
    </div>
  )
}
