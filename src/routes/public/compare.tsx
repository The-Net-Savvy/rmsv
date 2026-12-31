import { useEffect, type ReactNode } from 'react'
import { useQueries } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { usePropertySite } from '../../lib/property-site'
import { BrowseLink } from './wishlist'
import { Check, Minus, Scale, X } from 'lucide-react'
import { Img, Skeleton } from '../../components/ui'
import { ApiRequestError } from '../../lib/http'
import { COMPARE_MAX, useCompare } from '../../lib/compare'
import { roomTypeQuery } from '../../lib/public-queries'
import type { RoomTypePage } from '../../lib/types'
import { layoutLabel } from '../../lib/property-types'
import { money } from '../../lib/utils'
import { useDocumentTitle, useSite } from '../../lib/site'
import { sleeps } from '../../components/public/RoomType'

/** CompareRoomTypes: up to four room types side by side, kept in localStorage. */
export function ComparePage() {
  const { ids, remove, clear } = useCompare()
  const heading = useSite().page('compare', { title: 'Compare rooms' })
  useDocumentTitle(heading.title)
  const results = useQueries({ queries: ids.map((id) => ({ ...roomTypeQuery(id), retry: false })) })

  // A room type that was removed or whose hotel went offline drops out of the list.
  const isGone = (e: unknown) => e instanceof ApiRequestError && (e.status === 400 || e.status === 404)
  const gone = ids.filter((_, i) => isGone(results[i]?.error))
  const goneKey = gone.join(',')
  useEffect(() => { if (goneKey) goneKey.split(',').forEach((id) => remove(id)) }, [goneKey, remove])

  const property = usePropertySite()
  // On a property site, only its own organization's rooms (each address keeps its own list anyway).
  const rooms = results.map((r) => r.data).filter((r): r is RoomTypePage => !!r && (!property || property.owns(r.hotel.slug)))
  const loading = results.some((r) => r.isPending)
  const failed = results.filter((r) => r.error && !isGone(r.error))

  if (ids.length === 0) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-20 text-center">
        <Scale className="mx-auto size-10 text-primary" />
        <h1 className="mt-4 text-2xl font-bold text-strong">Nothing to compare yet</h1>
        <p className="mt-2 text-muted">Press “Compare” on up to {COMPARE_MAX} rooms and they will line up here.</p>
        <BrowseLink className="mt-6 inline-block rounded-xl bg-primary px-5 py-2.5 font-semibold text-white hover:bg-primary-hover" />
      </div>
    )
  }

  const allAmenities = [...new Map(rooms.flatMap((r) => r.amenities).map((a) => [a.code, a])).values()]
    .sort((a, b) => a.name.localeCompare(b.name))
  const cheapest = rooms.length > 1 ? Math.min(...rooms.map((r) => Number(r.basePrice))) : null

  const row = (label: string, cell: (r: RoomTypePage) => ReactNode) => (
    <tr key={label} className="border-t border-border">
      <th scope="row" className="sticky left-0 bg-surface px-4 py-3 text-left text-sm font-medium text-muted">{label}</th>
      {rooms.map((r) => <td key={r.id} className="px-4 py-3 text-sm text-text">{cell(r)}</td>)}
    </tr>
  )

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 pt-8 sm:px-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight text-strong">{heading.title}</h1>
          <p className="mt-1 text-sm text-muted">{heading.subtitle && <>{heading.subtitle} </>}{ids.length} of {COMPARE_MAX} slots used</p>
        </div>
        <button type="button" onClick={clear} className="text-sm font-semibold text-primary">Clear all</button>
      </div>

      {failed.length > 0 && <p role="alert" className="rounded-2xl bg-danger-soft p-3 text-sm text-danger">{failed.length} room{failed.length === 1 ? '' : 's'} couldn't load: {(failed[0].error as Error).message}</p>}

      {loading && rooms.length === 0 ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{ids.map((id) => <Skeleton key={id} className="h-72 rounded-[24px]" />)}</div>
      ) : (
        <div className="overflow-x-auto rounded-[28px] bg-surface shadow-card">
          <table className="w-full min-w-[640px] border-collapse">
            <thead>
              <tr>
                <td className="sticky left-0 w-40 bg-surface" />
                {rooms.map((r) => (
                  <th key={r.id} scope="col" className="min-w-[200px] p-4 text-left align-top">
                    <div className="relative">
                      <Img src={(r.images[0] ?? '').replace('w=1200', 'w=600')} alt={r.name} className="aspect-[4/3] w-full rounded-2xl" />
                      <button type="button" onClick={() => remove(r.id)} aria-label={`Remove ${r.name} from compare`}
                        className="absolute right-2 top-2 grid size-8 place-items-center rounded-full bg-black/60 text-white hover:bg-black/80">
                        <X className="size-4" />
                      </button>
                    </div>
                    <Link to="/rooms/$roomTypeId" params={{ roomTypeId: r.id }} className="mt-3 block font-semibold text-strong hover:text-primary">{r.name}</Link>
                    <Link to="/hotels/$slug" params={{ slug: r.hotel.slug }} className="text-sm font-normal text-muted hover:text-primary">{r.hotel.name}, {r.hotel.city}</Link>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {row('Price per night', (r) => (
                <span className="font-semibold text-strong">
                  {money(Number(r.basePrice), r.hotel.currency)}
                  {cheapest === Number(r.basePrice) && <span className="ml-2 rounded-md bg-success-soft px-1.5 py-0.5 text-xs text-success">Lowest</span>}
                </span>
              ))}
              {row('Sleeps', (r) => sleeps(r))}
              {row('Bedrooms and bathrooms', (r) => layoutLabel(r) || '—')}
              {row('Beds', (r) => r.beds ?? '—')}
              {row('Size', (r) => (r.sizeSqm ? `${r.sizeSqm} m²` : '—'))}
              {row('Star rating', (r) => (r.hotel.starRating ? <span className="text-warning">{'★'.repeat(r.hotel.starRating)}</span> : '—'))}
              {row('Check-in / out', (r) => (r.hotel.settings ? `${r.hotel.settings.checkInTime.slice(0, 5)} / ${r.hotel.settings.checkOutTime.slice(0, 5)}` : '—'))}
              {allAmenities.map((a) => row(a.name, (r) => (r.amenities.some((x) => x.code === a.code)
                ? <Check className="size-4 text-success" aria-label="Yes" />
                : <Minus className="size-4 text-subtle" aria-label="No" />)))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
