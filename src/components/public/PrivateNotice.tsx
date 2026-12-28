import { EyeOff } from 'lucide-react'
import { privateViewOf } from '../../lib/private-view'
import { cn } from '../../lib/utils'

/** On every page of a hotel seen through its private link: who made it, and that booking is off. */
export function PrivateNotice({ slug, name, className }: { slug: string; name: string; className?: string }) {
  const view = privateViewOf(slug)
  if (!view) return null
  return (
    <aside role="note" aria-label="Private view" className={cn('bg-strong px-4 py-3 text-center text-sm text-bg', className)}>
      <p className="mx-auto max-w-4xl">
        <EyeOff className="mr-1.5 inline size-4 align-text-bottom" />
        <strong>Private view.</strong>{' '}
        {view.awaitingOwner
          ? <>Roomsville made this site for {name} and it is waiting for the owner to say yes. Rooms, prices, photos and texts are examples, and nobody can book.</>
          : <>{name} is getting this site ready. Rooms, prices and photos may still change, and booking opens when it goes live.</>}
      </p>
    </aside>
  )
}

/** Where the booking controls would be. */
export function BookingOff({ className }: { className?: string }) {
  return (
    <p className={cn('rounded-[24px] bg-surface-2 px-5 py-4 text-sm text-muted', className)}>
      Guests will pick their dates and book here. Booking is off until the hotel goes live.
    </p>
  )
}
