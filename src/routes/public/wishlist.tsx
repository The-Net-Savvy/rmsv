import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Heart } from 'lucide-react'
import { ErrorNote, Skeleton } from '../../components/ui'
import { HotelCard } from '../../components/public/HotelCard'
import { useAuth } from '../../lib/auth'
import { hotelsByIdsQuery } from '../../lib/public-queries'
import { useDocumentTitle, useSite } from '../../lib/site'
import { useWishlist } from '../../lib/wishlist'
import { usePropertySite } from '../../lib/property-site'

/** "Browse hotels", or on a one-hotel property site "See our rooms" (it has no hotels list). */
export function BrowseLink({ className }: { className?: string }) {
  const property = usePropertySite()
  return property && !property.several
    ? <Link to="/rooms" className={className}>See our rooms</Link>
    : <Link to="/hotels" className={className}>Browse hotels</Link>
}

/** The public /wishlist page, or (`embedded`) the Wishlist tab of the guest's account. */
export function WishlistPage({ embedded }: { embedded?: boolean } = {}) {
  const { ids, ready } = useWishlist()
  const { user } = useAuth()
  const { data, isPending, isPlaceholderData, error } = useQuery({ ...hotelsByIdsQuery(ids), enabled: ready && ids.length > 0, placeholderData: keepPreviousData })
  // Hide a hotel the moment it is un-hearted, without waiting for the refetch.
  const property = usePropertySite()
  // On a property site, only its own organization's hotels (a signed-in guest's list may hold others).
  const hotels = (data ?? []).filter((h) => ids.includes(h.id) && (!property || property.owns(h.slug)))
  const count = property && data ? hotels.length : ids.length
  const heading = useSite().page('wishlist', { title: 'Your wishlist' })
  useDocumentTitle(embedded ? undefined : heading.title)

  return (
    <div className={embedded ? 'space-y-6' : 'mx-auto max-w-7xl space-y-6 px-4 pt-8 sm:px-8'}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          {embedded
            ? <h2 className="text-2xl font-bold tracking-tight text-strong">Wishlist</h2>
            : <h1 className="text-3xl font-extrabold tracking-tight text-strong">{heading.title}</h1>}
          <p className="mt-1 text-sm text-muted">
            {!embedded && heading.subtitle && <>{heading.subtitle} </>}{count} saved propert{count === 1 ? 'y' : 'ies'}
          </p>
        </div>
      </div>

      {!user && ids.length > 0 && (
        <p className="rounded-2xl bg-primary-soft p-4 text-sm text-text">
          These are saved on this device. <Link to="/login" search={{ redirect: '/wishlist' }} className="font-semibold text-primary">Sign in</Link> to keep them on your account; they'll be added automatically.
        </p>
      )}

      {!ready ? (
        <div className={embedded ? 'grid gap-6 sm:grid-cols-2' : 'grid gap-6 sm:grid-cols-2 xl:grid-cols-3'}>{[0, 1, 2].map((i) => <Skeleton key={i} className="h-80 rounded-[28px]" />)}</div>
      ) : ids.length === 0 || (property && data && !isPlaceholderData && hotels.length === 0) ? (
        <div className="mx-auto max-w-xl py-16 text-center">
          <Heart className="mx-auto size-10 text-primary" />
          <h2 className="mt-4 text-2xl font-bold text-strong">No saved properties yet</h2>
          <p className="mt-2 text-muted">Tap the heart on any property to keep it here.</p>
          <BrowseLink className="mt-6 inline-block rounded-xl bg-primary px-5 py-2.5 font-semibold text-white hover:bg-primary-hover" />
        </div>
      ) : error ? (
        <ErrorNote>{error.message}</ErrorNote>
      ) : isPending && !data ? (
        <div className="grid gap-6 sm:grid-cols-2 xl:grid-cols-3">{ids.map((id) => <Skeleton key={id} className="h-80 rounded-[28px]" />)}</div>
      ) : (
        <>
          {!data || isPlaceholderData || property || hotels.length >= ids.length ? null : (
            <p className="text-sm text-muted">{ids.length - hotels.length} saved propert{ids.length - hotels.length === 1 ? 'y is' : 'ies are'} no longer listed.</p>
          )}
          <div className={embedded ? 'grid gap-6 sm:grid-cols-2' : 'grid gap-6 sm:grid-cols-2 xl:grid-cols-3'}>
            {hotels.map((h) => <HotelCard key={h.id} hotel={h} />)}
          </div>
        </>
      )}
    </div>
  )
}
